//! The Windows side: tray icon, window, controllers and actions.

mod audio;
mod brightness;
mod games;
mod log;
mod output;
mod pads;
mod switcher;
mod window;

use std::{
    path::{Path, PathBuf},
    ptr::null,
    sync::mpsc::{self, Sender},
    thread::{self, JoinHandle},
};

use tao::{
    event::{Event as LoopEvent, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy},
};
use tray_icon::{
    Icon, MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent,
    menu::{CheckMenuItem, Menu, MenuEvent, MenuId, MenuItem, PredefinedMenuItem},
};
use windows_sys::Win32::{
    Foundation::{ERROR_ALREADY_EXISTS, GetLastError},
    System::Threading::CreateMutexW,
    UI::WindowsAndMessaging::{MB_ICONWARNING, MB_OK, MB_SETFOREGROUND, MessageBoxW},
};
use wry::WebContext;

use crate::config::{self, Config, MouseSettings, Vibration};
use log::log;
use pads::Command;
use window::{Ask, Show, View};

const NAME: &str = "JoyShift";

/// What wakes the main thread.
pub enum Event {
    Menu(MenuId),
    TrayClicked,
    Show(Show),
    /// A message from the window's page.
    Asked(String),
    ControllersFailed(String),
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

fn message(text: &str) {
    let (text, title) = (wide(text), wide(NAME));
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            title.as_ptr(),
            MB_OK | MB_ICONWARNING | MB_SETFOREGROUND,
        );
    }
}

pub fn run() {
    // Two copies would both react to every press. The handle stays open until the program ends.
    let already_running = unsafe {
        CreateMutexW(null(), 0, wide("Local\\JoyShiftRunning").as_ptr());
        GetLastError() == ERROR_ALREADY_EXISTS
    };
    if already_running {
        return message("JoyShift is already running. Click its icon near the clock to open it.");
    }
    #[cfg(feature = "simulate")]
    if std::env::args().any(|a| a == "switcher") {
        // The window library makes sizes exact on screens with scaling. This makes it do that.
        let _events = EventLoopBuilder::<Event>::with_user_event().build();
        log::start(Path::new("switcher-log.txt"));
        return switcher::try_out();
    }
    if let Err(e) = start() {
        log!("{e}");
        message(&e);
    }
}

fn start() -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let folder = exe.parent().map(PathBuf::from).unwrap_or_default();
    log::start(&folder.join("joyshift-log.txt"));
    let path = folder.join("config.json");
    let config = config::load(&path).unwrap_or_else(|e| {
        message(&format!("{e}\n\nThe standard buttons are used until this is fixed."));
        Config::default()
    });

    let events = EventLoopBuilder::<Event>::with_user_event().build();
    let proxy = events.create_proxy();
    let tray = Tray::new(&config, &proxy)?;
    let (commands, inbox) = mpsc::channel();
    let controllers = {
        let (config, proxy) = (config.clone(), proxy.clone());
        thread::spawn(move || {
            // Sending fails only when the program is closing.
            let show = |message| drop(proxy.send_event(Event::Show(message)));
            if let Err(e) = pads::read(config, inbox, &show) {
                log!("{e}");
                let _ = proxy.send_event(Event::ControllersFailed(e));
            }
        })
    };
    // The web view keeps its cache here instead of next to the program.
    let cache = std::env::var_os("LOCALAPPDATA").map(|dir| Path::new(&dir).join(NAME));
    let mut app = App {
        path,
        config,
        paused: false,
        tray,
        view: None,
        context: WebContext::new(cache),
        commands: Some(commands),
        controllers: Some(controllers),
        proxy,
    };
    events.run(move |event, target, flow| {
        *flow = ControlFlow::Wait;
        match event {
            LoopEvent::NewEvents(tao::event::StartCause::Init) => app.open(target),
            LoopEvent::UserEvent(Event::TrayClicked) => app.open(target),
            LoopEvent::UserEvent(Event::Menu(id)) if id == *app.tray.open.id() => app.open(target),
            LoopEvent::UserEvent(Event::Menu(id)) if id == *app.tray.quit.id() => {
                app.stop();
                *flow = ControlFlow::Exit;
            }
            LoopEvent::UserEvent(Event::Menu(id)) => app.menu(&id),
            LoopEvent::UserEvent(Event::Show(message)) => app.show(&message),
            LoopEvent::UserEvent(Event::Asked(text)) => app.asked(&text),
            LoopEvent::UserEvent(Event::ControllersFailed(e)) => {
                message(&format!("Could not read controllers: {e}"));
                *flow = ControlFlow::Exit;
            }
            LoopEvent::WindowEvent {
                event: WindowEvent::Resized(_),
                window_id,
                ..
            } => {
                if let Some(view) = &app.view
                    && view.window.id() == window_id
                {
                    view.show_frame();
                }
            }
            LoopEvent::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => app.close(),
            _ => {}
        }
    })
}

struct Tray {
    _icon: TrayIcon,
    open: MenuItem,
    vibrate: CheckMenuItem,
    mouse: CheckMenuItem,
    pause: CheckMenuItem,
    edit: MenuItem,
    reload: MenuItem,
    quit: MenuItem,
}

impl Tray {
    fn new(config: &Config, proxy: &EventLoopProxy<Event>) -> Result<Self, String> {
        let item = |text| MenuItem::new(text, true, None);
        let open = item("Open JoyShift");
        let vibrate = CheckMenuItem::new("Vibrate with sound", true, config.vibration.on, None);
        let mouse = CheckMenuItem::new("Mouse mode", true, false, None);
        let pause = CheckMenuItem::new("Pause", true, false, None);
        let edit = item("Open settings file");
        let reload = item("Reload settings file");
        let quit = item("Quit");
        let line = PredefinedMenuItem::separator;
        let menu = Menu::with_items(&[
            &open,
            &line(),
            &mouse,
            &vibrate,
            &pause,
            &line(),
            &edit,
            &reload,
            &line(),
            &quit,
        ])
        .map_err(|e| format!("Could not make the menu: {e}"))?;
        let (pixels, size) = icon(32);
        let icon = TrayIconBuilder::new()
            .with_tooltip(NAME)
            .with_icon(Icon::from_rgba(pixels, size, size).expect("the icon has the right size"))
            .with_menu(Box::new(menu))
            .with_menu_on_left_click(false)
            .build()
            .map_err(|e| format!("Could not add the icon near the clock: {e}"))?;
        let menu_proxy = proxy.clone();
        MenuEvent::set_event_handler(Some(std::sync::Arc::new(move |event: MenuEvent| {
            let _ = menu_proxy.send_event(Event::Menu(event.id));
        })));
        let tray_proxy = proxy.clone();
        TrayIconEvent::set_event_handler(Some(move |event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let _ = tray_proxy.send_event(Event::TrayClicked);
            }
        }));
        Ok(Self {
            _icon: icon,
            open,
            vibrate,
            mouse,
            pause,
            edit,
            reload,
            quit,
        })
    }
}

struct App {
    path: PathBuf,
    config: Config,
    paused: bool,
    tray: Tray,
    /// The window uses memory and graphics power, so it exists only while open.
    view: Option<View>,
    context: WebContext,
    commands: Option<Sender<Command>>,
    controllers: Option<JoinHandle<()>>,
    proxy: EventLoopProxy<Event>,
}

impl App {
    fn open(&mut self, target: &tao::event_loop::EventLoopWindowTarget<Event>) {
        if let Some(view) = &self.view {
            view.window.set_minimized(false);
            view.window.set_focus();
            return;
        }
        match View::open(target, self.proxy.clone(), &mut self.context) {
            Ok(view) => self.view = Some(view),
            Err(e) => {
                log!("{e}");
                message(&format!(
                    "{e}\n\nThe controller still works. Use the icon near the clock."
                ));
            }
        }
    }

    fn close(&mut self) {
        self.tell(Command::WindowClosed);
        self.view = None;
    }

    fn stop(&mut self) {
        self.view = None;
        self.commands = None; // the controller thread lets go of all keys and stops
        if let Some(thread) = self.controllers.take() {
            let _ = thread.join();
        }
    }

    fn tell(&self, command: Command) {
        if let Some(commands) = &self.commands {
            // Fails only if the controller thread has stopped, which it reports itself.
            let _ = commands.send(command);
        }
    }

    fn show(&self, message: &Show) {
        // The controller can switch this too.
        if let Show::Mouse { on } = message {
            self.tray.mouse.set_checked(*on);
        }
        if let Some(view) = &self.view {
            view.show(message);
        }
    }

    /// Brings the tray menu and the window in line with the settings.
    fn show_settings(&self) {
        self.tray.vibrate.set_checked(self.config.vibration.on);
        self.tray.pause.set_checked(self.paused);
        self.show(&Show::Config {
            config: (&self.config).into(),
            paused: self.paused,
        });
    }

    fn menu(&mut self, id: &MenuId) {
        if id == self.tray.vibrate.id() {
            self.vibrate(
                Vibration {
                    on: self.tray.vibrate.is_checked(),
                    ..self.config.vibration
                },
                true,
            );
            self.show_settings();
        } else if id == self.tray.mouse.id() {
            self.tell(Command::Mouse(self.tray.mouse.is_checked()));
        } else if id == self.tray.pause.id() {
            self.pause(self.tray.pause.is_checked());
            self.show_settings();
        } else if id == self.tray.edit.id() {
            output::open("notepad.exe", Some(&self.path.to_string_lossy()));
        } else if id == self.tray.reload.id() {
            match config::load(&self.path) {
                Ok(config) => self.use_config(config),
                Err(e) => message(&format!("{e}\n\nYour previous settings are still in use.")),
            }
        }
    }

    fn asked(&mut self, text: &str) {
        let Some(view) = &self.view else { return };
        match serde_json::from_str(text) {
            Ok(Ask::Drag) => {
                let _ = view.window.drag_window();
            }
            Ok(Ask::Minimize) => view.window.set_minimized(true),
            Ok(Ask::Maximize) => view.window.set_maximized(!view.window.is_maximized()),
            Ok(Ask::Close) => self.close(),
            Ok(Ask::Ready) => {
                log!("window ready");
                view.show_frame();
                self.show_settings();
                self.tell(Command::WindowOpened);
            }
            Ok(Ask::Pause { on }) => {
                self.pause(on);
                self.tray.pause.set_checked(on);
            }
            Ok(Ask::Mouse { on }) => self.tell(Command::Mouse(on)),
            Ok(Ask::MouseSettings { mouse, save }) => self.set_mouse(mouse, save),
            Ok(Ask::Vibration {
                on,
                strength,
                mode,
                save,
            }) => {
                self.vibrate(
                    Vibration {
                        on,
                        strength: strength.min(100),
                        mode,
                    },
                    save,
                );
                self.tray.vibrate.set_checked(on);
            }
            Ok(Ask::Button { button, action }) => match config::save_button(&self.path, &button, &action) {
                Ok(config) => self.use_config(config),
                Err(error) => self.show(&Show::Rejected { error }),
            },
            Ok(Ask::Looks { looks }) => match config::save_looks(&self.path, looks) {
                Ok(config) => self.use_config(config),
                Err(e) => {
                    log!("{e}");
                    message(&format!("{e}\n\nThe default looks were not changed."));
                    self.show_settings();
                }
            },
            Err(e) => log!("the window sent something unknown: {e}"),
        }
    }

    fn use_config(&mut self, config: Config) {
        self.config = config;
        self.tell(Command::Config(self.config.clone()));
        self.show_settings();
    }

    fn pause(&mut self, on: bool) {
        self.paused = on;
        self.tell(Command::Pause(on));
    }

    fn set_mouse(&mut self, mouse: MouseSettings, save: bool) {
        self.config.mouse = mouse;
        self.tell(Command::MouseSettings(mouse));
        if save && let Err(e) = config::save_mouse(&self.path, mouse) {
            log!("{e}");
            message(&format!("{e}\n\nThe mouse settings work until you quit."));
        }
    }

    fn vibrate(&mut self, vibration: Vibration, save: bool) {
        self.config.vibration = vibration;
        self.tell(Command::Vibration(vibration));
        if save && let Err(e) = config::save_vibration(&self.path, vibration) {
            log!("{e}");
            message(&format!("{e}\n\nThe vibration setting works until you quit."));
        }
    }
}

/// The tray and window use the same white silhouette as the executable.
fn icon(size: u32) -> (Vec<u8>, u32) {
    let ico = include_bytes!("../../joyshift.ico");
    let count = u16::from_le_bytes([ico[4], ico[5]]) as usize;
    let entry = ico[6..6 + count * 16]
        .chunks_exact(16)
        .find(|entry| entry[0] == size as u8) // ICO encodes 256 as zero.
        .expect("requested icon size");
    let offset = u32::from_le_bytes(entry[12..16].try_into().unwrap()) as usize;
    // Each image is a 32-bit DIB with a 40-byte header and bottom-up BGRA rows.
    let row = size as usize * 4;
    let start = offset + 40;
    let mut pixels = Vec::with_capacity(row * size as usize);
    for line in ico[start..start + row * size as usize].chunks_exact(row).rev() {
        for pixel in line.chunks_exact(4) {
            pixels.extend([pixel[2], pixel[1], pixel[0], pixel[3]]);
        }
    }
    (pixels, size)
}
