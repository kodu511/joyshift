//! The JoyShift window: a web page inside a native window.

use std::borrow::Cow;

use serde::{Deserialize, Serialize};
use tao::{
    dpi::LogicalSize,
    event_loop::{EventLoopProxy, EventLoopWindowTarget},
    platform::windows::WindowBuilderExtWindows,
    window::{Icon, Theme, Window, WindowBuilder},
};
use wry::{
    WebContext, WebView, WebViewBuilder, WebViewBuilderExtWindows,
    http::{Response, header::CONTENT_TYPE},
};

use super::{Event, NAME};
use crate::config::{Config, Looks, MouseSettings, SoundMode, Vibration};

/// What the window is told.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Show {
    Frame {
        maximized: bool,
    },
    Pad {
        connected: bool,
        name: String,
        kind: &'static str,
        /// When it connected, so that the window can tell a new connection from one it knows.
        since: u64,
    },
    Input {
        buttons: u32,
        axes: [f32; 6],
    },
    Shift {
        on: bool,
    },
    Motors {
        low: f32,
        high: f32,
    },
    /// How the controller is held, in radians: forward and back, then side to side.
    Turn {
        angles: [f32; 2],
    },
    Action {
        action: String,
    },
    /// Whether mouse mode is on.
    Mouse {
        on: bool,
    },
    Config {
        config: ShownConfig,
        paused: bool,
    },
    Rejected {
        error: String,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ShownConfig {
    activate: &'static str,
    buttons: std::collections::BTreeMap<&'static str, String>,
    vibration: Vibration,
    mouse: MouseSettings,
    looks: Looks,
}

impl From<&Config> for ShownConfig {
    fn from(config: &Config) -> Self {
        let buttons = config.buttons.iter().map(|(b, a)| (*b, a.to_string())).collect();
        Self {
            activate: config.activate,
            buttons,
            vibration: config.vibration,
            mouse: config.mouse,
            looks: config.looks.clone(),
        }
    }
}

/// What the window asks for.
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Ask {
    Ready,
    Drag,
    Minimize,
    Maximize,
    Close,
    Pause {
        on: bool,
    },
    Mouse {
        on: bool,
    },
    MouseSettings {
        mouse: MouseSettings,
        /// False while a slider is still being dragged.
        save: bool,
    },
    Vibration {
        on: bool,
        strength: u8,
        #[serde(default)]
        mode: SoundMode,
        /// False while the slider is still being dragged.
        save: bool,
    },
    Button {
        button: String,
        action: String,
    },
    Looks {
        looks: Looks,
    },
}

pub struct View {
    // Dropped in this order: the page has to go before its window.
    page: WebView,
    pub window: Window,
}

fn file(path: &str) -> Option<(&'static str, &'static [u8])> {
    Some(match path {
        "/" => ("text/html; charset=utf-8", include_bytes!("../../ui/dist/index.html")),
        "/app.js" => ("text/javascript; charset=utf-8", include_bytes!("../../ui/dist/app.js")),
        "/app.css" => ("text/css; charset=utf-8", include_bytes!("../../ui/dist/app.css")),
        "/xbox.bin" => ("application/octet-stream", include_bytes!("../../ui/dist/xbox.bin")),
        "/series.bin" => ("application/octet-stream", include_bytes!("../../ui/dist/series.bin")),
        "/dualsense.bin" => (
            "application/octet-stream",
            include_bytes!("../../ui/dist/dualsense.bin"),
        ),
        "/dualsense-color.webp" => ("image/webp", include_bytes!("../../ui/dist/dualsense-color.webp")),
        "/dualsense-normal.webp" => ("image/webp", include_bytes!("../../ui/dist/dualsense-normal.webp")),
        "/dualsense-finish.webp" => ("image/webp", include_bytes!("../../ui/dist/dualsense-finish.webp")),
        "/archivo.woff2" => ("font/woff2", include_bytes!("../../ui/dist/archivo.woff2")),
        _ => return None,
    })
}

impl View {
    pub fn open(
        target: &EventLoopWindowTarget<Event>,
        proxy: EventLoopProxy<Event>,
        context: &mut WebContext,
    ) -> Result<Self, String> {
        let (pixels, size) = super::icon(256);
        let window = WindowBuilder::new()
            .with_title(NAME)
            .with_theme(Some(Theme::Dark))
            .with_decorations(false)
            .with_undecorated_shadow(true)
            .with_window_icon(Icon::from_rgba(pixels, size, size).ok())
            .with_inner_size(LogicalSize::new(1180.0, 760.0))
            .with_min_inner_size(LogicalSize::new(900.0, 640.0))
            .with_background_color((43, 43, 43, 255))
            .with_drag_and_drop(false)
            .build(target)
            .map_err(|e| format!("Could not open the window: {e}"))?;
        let page = WebViewBuilder::new_with_web_context(context)
            .with_custom_protocol("joyshift".into(), |_, request| {
                let (kind, bytes, status) = match file(request.uri().path()) {
                    Some((kind, bytes)) => (kind, bytes, 200),
                    None => ("text/plain", &b""[..], 404),
                };
                let response = Response::builder().status(status).header(CONTENT_TYPE, kind);
                response.body(Cow::Borrowed(bytes)).expect("the response is valid")
            })
            .with_url("joyshift://localhost/")
            // The page never leaves the program, so links and dropped files go nowhere.
            .with_navigation_handler(|url| url.starts_with("joyshift:") || url.starts_with("http://joyshift."))
            .with_background_color((43, 43, 43, 255))
            .with_browser_accelerator_keys(false)
            .with_devtools(cfg!(debug_assertions))
            .with_ipc_handler(move |request| {
                let _ = proxy.send_event(Event::Asked(request.into_body()));
            })
            .build(&window)
            .map_err(|e| {
                format!("Could not show the window. JoyShift needs Microsoft Edge WebView2, which Windows 11 includes.\n\n{e}")
            })?;
        Ok(Self { page, window })
    }

    pub fn show_frame(&self) {
        self.show(&Show::Frame {
            maximized: self.window.is_maximized(),
        });
    }

    pub fn show(&self, message: &Show) {
        let json = serde_json::to_string(message).expect("messages can be written");
        // Fails only while the page is closing.
        let _ = self.page.evaluate_script(&format!("window.joyshift?.({json})"));
    }
}
