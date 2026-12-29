//! What the user can change in config.json.

use std::{collections::BTreeMap, fmt, fs, io, path::Path};

use serde::{Deserialize, Serialize};

pub const BUTTONS: &[&str] = &[
    "a", "b", "x", "y", "lb", "rb", "lt", "rt", "up", "down", "left", "right", "view", "menu", "home", "ls", "rs",
];

#[derive(Clone, Debug, PartialEq)]
pub enum Action {
    None,
    PlayPause,
    NextTrack,
    PreviousTrack,
    VolumeUp,
    VolumeDown,
    Mute,
    BrightnessUp,
    BrightnessDown,
    NextWindow,
    PreviousWindow,
    ShowDesktop,
    /// Turns mouse mode on or off.
    MouseMode,
    /// A program, file or web address.
    Open(String),
    /// Windows key codes, pressed together.
    Keys(Vec<u16>),
}

const SIMPLE_ACTIONS: &[(&str, Action)] = &[
    ("none", Action::None),
    ("play_pause", Action::PlayPause),
    ("next_track", Action::NextTrack),
    ("previous_track", Action::PreviousTrack),
    ("volume_up", Action::VolumeUp),
    ("volume_down", Action::VolumeDown),
    ("mute", Action::Mute),
    ("brightness_up", Action::BrightnessUp),
    ("brightness_down", Action::BrightnessDown),
    ("next_window", Action::NextWindow),
    ("previous_window", Action::PreviousWindow),
    ("show_desktop", Action::ShowDesktop),
    ("mouse_mode", Action::MouseMode),
];

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SoundMode {
    #[default]
    Music,
    Movie,
}

/// Vibration that follows the sound.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Vibration {
    pub on: bool,
    /// In percent.
    #[serde(deserialize_with = "strength")]
    pub strength: u8,
    #[serde(default)]
    pub mode: SoundMode,
}

impl Default for Vibration {
    fn default() -> Self {
        Self {
            on: false,
            strength: 65,
            mode: SoundMode::Music,
        }
    }
}

/// Accepts a percentage, or the words that the first version used.
fn strength<'de, D: serde::Deserializer<'de>>(from: D) -> Result<u8, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Strength {
        Percent(u8),
        Word(String),
    }
    match Strength::deserialize(from)? {
        Strength::Percent(p) if p <= 100 => Ok(p),
        Strength::Word(w) if w == "light" => Ok(35),
        Strength::Word(w) if w == "medium" => Ok(65),
        Strength::Word(w) if w == "strong" => Ok(100),
        _ => Err(serde::de::Error::custom("strength must be a number from 0 to 100")),
    }
}

/// The controllers that the window can show. `ui/src/looks.js` describes them.
pub const LOOKS: &[&str] = &["light", "dark", "dualsense", "dualsense-grid", "series", "series-grid"];

/// Which look the window switches to when a controller connects, by the kind of controller.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct Looks {
    pub xbox: String,
    pub playstation: String,
    pub other: String,
}

impl Default for Looks {
    fn default() -> Self {
        Self {
            xbox: "series".into(),
            playstation: "dualsense".into(),
            other: "dark".into(),
        }
    }
}

impl Looks {
    fn check(&self) -> Result<(), String> {
        match [&self.xbox, &self.playstation, &self.other]
            .into_iter()
            .find(|l| !LOOKS.contains(&l.as_str()))
        {
            Some(l) => Err(format!(
                "There is no look called \"{l}\". Use one of: {}",
                LOOKS.join(", ")
            )),
            None => Ok(()),
        }
    }
}

/// How mouse mode feels. Everything is in percent.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct MouseSettings {
    /// How fast the pointer moves, with either stick or only the left one.
    pub speed: u8,
    /// Whether the right stick has its own speed.
    pub split: bool,
    pub speed_right: u8,
    /// How strong the taps are while scrolling and moving.
    pub haptics: u8,
}

impl Default for MouseSettings {
    fn default() -> Self {
        Self {
            speed: 50,
            split: false,
            speed_right: 20,
            haptics: 50,
        }
    }
}

impl MouseSettings {
    /// The speed of the left and the right stick.
    pub fn speeds(&self) -> [u8; 2] {
        [self.speed, if self.split { self.speed_right } else { self.speed }]
    }

    fn check(&self) -> Result<(), String> {
        if [self.speed, self.speed_right, self.haptics].iter().any(|p| *p > 100) {
            return Err("The numbers under \"mouse\" must be from 0 to 100".into());
        }
        Ok(())
    }
}

/// The file as written on disk.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct File {
    activate: String,
    buttons: BTreeMap<String, String>,
    video_apps: Vec<String>,
    games: Vec<String>,
    /// Missing from files made before vibration was added.
    #[serde(default)]
    vibration: Vibration,
    /// Missing from files made before mouse mode was added.
    #[serde(default)]
    mouse: MouseSettings,
    /// Where the first version of mouse mode kept the speed. Read, but no longer written.
    #[serde(default, skip_serializing)]
    mouse_sensitivity: Option<u8>,
    /// Missing from files made before version 1.0.
    #[serde(default)]
    looks: Looks,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Config {
    /// The button to hold. The others do nothing without it.
    pub activate: &'static str,
    pub buttons: BTreeMap<&'static str, Action>,
    /// These keep the remote working when they are full screen.
    pub video_apps: Vec<String>,
    /// These switch the remote off whenever they are in front.
    pub games: Vec<String>,
    pub vibration: Vibration,
    pub mouse: MouseSettings,
    pub looks: Looks,
}

/// The button for mouse mode, unless the file says otherwise.
const MOUSE_MODE_BUTTON: &str = "rs";

fn default_file() -> File {
    let buttons = [
        ("a", "play_pause"),
        ("b", "mute"),
        ("x", "open:explorer.exe"),
        ("y", "open:https://www.youtube.com"),
        ("lb", "previous_track"),
        ("rb", "next_track"),
        ("lt", "previous_window"),
        ("rt", "next_window"),
        ("up", "volume_up"),
        ("down", "volume_down"),
        ("left", "brightness_down"),
        ("right", "brightness_up"),
        ("menu", "show_desktop"),
        (MOUSE_MODE_BUTTON, "mouse_mode"),
    ];
    let video_apps = [
        "chrome.exe",
        "msedge.exe",
        "firefox.exe",
        "brave.exe",
        "opera.exe",
        "vivaldi.exe",
        "vlc.exe",
        "mpv.exe",
        "mpc-hc64.exe",
        "mpc-be64.exe",
        "PotPlayerMini64.exe",
        "Spotify.exe",
        "Microsoft.Media.Player.exe",
        "ChatGPT.exe",
        "ApplicationFrameHost.exe",
    ];
    File {
        activate: "view".into(),
        buttons: buttons.map(|(b, a)| (b.into(), a.into())).into(),
        video_apps: video_apps.map(String::from).into(),
        games: vec![],
        vibration: Vibration::default(),
        mouse: MouseSettings::default(),
        mouse_sensitivity: None,
        looks: Looks::default(),
    }
}

impl Default for Config {
    fn default() -> Self {
        default_file().try_into().expect("the default config is valid")
    }
}

impl TryFrom<File> for Config {
    type Error = String;

    fn try_from(file: File) -> Result<Self, String> {
        let mut buttons = BTreeMap::new();
        for (name, action) in &file.buttons {
            let action = parse_action(action).map_err(|e| format!("Button \"{name}\": {e}"))?;
            buttons.insert(button(name)?, action);
        }
        file.looks.check()?;
        file.mouse.check()?;
        // Files made before mouse mode was added do not mention it. A button that the file does mention is left alone.
        if !buttons.values().any(|a| *a == Action::MouseMode) {
            buttons.entry(MOUSE_MODE_BUTTON).or_insert(Action::MouseMode);
        }
        Ok(Config {
            activate: button(&file.activate)?,
            buttons,
            video_apps: file.video_apps,
            games: file.games,
            vibration: file.vibration,
            mouse: file.mouse,
            looks: file.looks,
        })
    }
}

fn button(name: &str) -> Result<&'static str, String> {
    BUTTONS.iter().find(|b| **b == name).copied().ok_or_else(|| {
        format!(
            "There is no button called \"{name}\". Use one of: {}",
            BUTTONS.join(", ")
        )
    })
}

fn parse_action(text: &str) -> Result<Action, String> {
    if let Some(target) = text.strip_prefix("open:") {
        return match target.trim() {
            "" => Err("\"open:\" needs a program or web address after it".into()),
            t => Ok(Action::Open(t.into())),
        };
    }
    if let Some(keys) = text.strip_prefix("keys:") {
        return keys
            .split('+')
            .map(|k| key_code(k.trim()))
            .collect::<Result<_, _>>()
            .map(Action::Keys);
    }
    SIMPLE_ACTIONS
        .iter()
        .find(|(name, _)| *name == text)
        .map(|(_, a)| a.clone())
        .ok_or_else(|| {
            let names: Vec<_> = SIMPLE_ACTIONS.iter().map(|(name, _)| *name).collect();
            format!(
                "there is no action called \"{text}\". Use open:<program>, keys:<shortcut>, or one of: {}",
                names.join(", ")
            )
        })
}

const KEYS: &[(&str, u16)] = &[
    ("ctrl", 0x11),
    ("shift", 0x10),
    ("alt", 0x12),
    ("win", 0x5B),
    ("enter", 0x0D),
    ("esc", 0x1B),
    ("tab", 0x09),
    ("space", 0x20),
    ("backspace", 0x08),
    ("pageup", 0x21),
    ("pagedown", 0x22),
    ("end", 0x23),
    ("home", 0x24),
    ("left", 0x25),
    ("up", 0x26),
    ("right", 0x27),
    ("down", 0x28),
    ("printscreen", 0x2C),
    ("insert", 0x2D),
    ("delete", 0x2E),
];
/// The code before F1.
const F0: u16 = 0x6F;

fn key_code(name: &str) -> Result<u16, String> {
    let name = name.to_ascii_lowercase();
    if let [c @ (b'a'..=b'z' | b'0'..=b'9')] = name.as_bytes() {
        return Ok(c.to_ascii_uppercase().into());
    }
    if let Some(n) = name
        .strip_prefix('f')
        .and_then(|n| n.parse::<u16>().ok())
        .filter(|n| (1..=24).contains(n))
    {
        return Ok(F0 + n);
    }
    let known = KEYS.iter().find(|(key, _)| *key == name);
    known
        .map(|(_, code)| *code)
        .ok_or_else(|| format!("there is no key called \"{name}\""))
}

/// Writes an action the way config.json does.
impl fmt::Display for Action {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Action::Open(target) => write!(f, "open:{target}"),
            Action::Keys(codes) => {
                let name = |code: &u16| match KEYS.iter().find(|(_, c)| c == code) {
                    Some((name, _)) => name.to_string(),
                    None if *code > F0 => format!("f{}", code - F0),
                    None => char::from(*code as u8).to_ascii_lowercase().to_string(),
                };
                write!(f, "keys:{}", codes.iter().map(name).collect::<Vec<_>>().join("+"))
            }
            simple => {
                let entry = SIMPLE_ACTIONS.iter().find(|(_, a)| a == simple);
                f.write_str(entry.expect("every other action is in the list").0)
            }
        }
    }
}

/// Reads the config, creating it with the defaults if it does not exist.
pub fn load(path: &Path) -> Result<Config, String> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            let text = serde_json::to_string_pretty(&default_file()).expect("the default config can be written");
            fs::write(path, text + "\n").map_err(|e| format!("Could not create config.json: {e}"))?;
            return Ok(Config::default());
        }
        Err(e) => return Err(format!("Could not read config.json: {e}")),
    };
    parse(&text)?.try_into()
}

fn parse(text: &str) -> Result<File, String> {
    // Notepad may add a byte order mark, which the JSON reader rejects.
    let mut file: File = serde_json::from_str(text.trim_start_matches('\u{feff}'))
        .map_err(|e| format!("config.json has a mistake in it: {e}"))?;
    if let Some(speed) = file.mouse_sensitivity.take() {
        file.mouse.speed = speed;
    }
    Ok(file)
}

/// Changes part of the file and returns the new settings. A file with a mistake is left alone.
fn change(path: &Path, edit: impl FnOnce(&mut File)) -> Result<Config, String> {
    let text = fs::read_to_string(path).map_err(|e| format!("Could not read config.json: {e}"))?;
    let mut file = parse(&text)?;
    edit(&mut file);
    let text = serde_json::to_string_pretty(&file).expect("the config can be written");
    let config = file.try_into()?;
    fs::write(path, text + "\n").map_err(|e| format!("Could not save config.json: {e}"))?;
    Ok(config)
}

pub fn save_vibration(path: &Path, vibration: Vibration) -> Result<Config, String> {
    change(path, |file| file.vibration = vibration)
}

pub fn save_mouse(path: &Path, mouse: MouseSettings) -> Result<Config, String> {
    change(path, |file| file.mouse = mouse)
}

pub fn save_looks(path: &Path, looks: Looks) -> Result<Config, String> {
    looks.check()?;
    change(path, |file| file.looks = looks)
}

pub fn save_button(path: &Path, name: &str, action: &str) -> Result<Config, String> {
    // Check the action by itself first, for a shorter message.
    parse_action(action).map_err(|e| e[..1].to_uppercase() + &e[1..] + ".")?;
    button(name)?;
    change(path, |file| {
        file.buttons.insert(name.into(), action.into());
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with_buttons(buttons: &str) -> String {
        format!(r#"{{"activate":"view","buttons":{buttons},"video_apps":[],"games":[]}}"#)
    }

    #[test]
    fn creates_reads_and_rejects_files() {
        let dir = std::env::temp_dir().join(format!("remote-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.json");
        assert_eq!(load(&path), Ok(Config::default()));
        assert_eq!(
            load(&path),
            Ok(Config::default()),
            "the written file reads back the same"
        );
        fs::write(&path, format!("\u{feff}{}", fs::read_to_string(&path).unwrap())).unwrap();
        assert_eq!(load(&path), Ok(Config::default()), "a byte order mark is accepted");
        for (text, mention) in [
            ("{".to_string(), "mistake"),
            (with_buttons(r#"{"q":"mute"}"#), "\"q\""),
            (with_buttons(r#"{"a":"dance"}"#), "\"dance\""),
            (with_buttons(r#"{"a":"open: "}"#), "needs a program"),
            (with_buttons(r#"{"a":"keys:ctrl+blah"}"#), "\"blah\""),
            (with_buttons("{}").replace("view", "zz"), "\"zz\""),
        ] {
            fs::write(&path, &text).unwrap();
            let error = load(&path).unwrap_err();
            assert!(error.contains(mention), "{text}: {error}");
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn saves_changes_and_keeps_the_rest() {
        let path = std::env::temp_dir().join(format!("joyshift-change-{}.json", std::process::id()));
        fs::write(&path, with_buttons(r#"{"a":"mute"}"#)).unwrap();
        assert_eq!(
            load(&path).unwrap().vibration,
            Vibration::default(),
            "older files still work"
        );
        let old: Vibration = serde_json::from_str(r#"{"on":true,"strength":40}"#).unwrap();
        assert_eq!(old.mode, SoundMode::Music);
        let vibration = Vibration {
            mode: SoundMode::Movie,
            ..old
        };
        save_vibration(&path, vibration).unwrap();
        let config = save_button(&path, "b", "keys:ctrl+f5").unwrap();
        assert_eq!(load(&path), Ok(config.clone()));
        assert_eq!(config.vibration, vibration);
        assert_eq!(config.mouse, MouseSettings::default(), "older files still work");
        let mouse = MouseSettings {
            speed: 80,
            split: true,
            ..config.mouse
        };
        assert_eq!(save_mouse(&path, mouse).unwrap().mouse, mouse);
        assert!(save_mouse(&path, MouseSettings { haptics: 101, ..mouse }).is_err());
        assert_eq!(load(&path).unwrap().mouse, mouse);
        assert_eq!(
            config.buttons,
            BTreeMap::from([
                ("a", Action::Mute),
                ("b", Action::Keys(vec![0x11, 0x74])),
                ("rs", Action::MouseMode)
            ])
        );

        let before = fs::read_to_string(&path).unwrap();
        assert_eq!(
            save_button(&path, "b", "keys:blah").unwrap_err(),
            "There is no key called \"blah\"."
        );
        assert!(save_button(&path, "zz", "mute").is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), before);
        fs::write(&path, "{ oops").unwrap();
        assert!(save_vibration(&path, vibration).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "{ oops");
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn saves_the_look_for_each_kind_of_controller() {
        let path = std::env::temp_dir().join(format!("joyshift-looks-{}.json", std::process::id()));
        fs::write(&path, with_buttons(r#"{"a":"mute"}"#)).unwrap();
        assert_eq!(load(&path).unwrap().looks, Looks::default(), "older files still work");
        let looks = Looks {
            xbox: "light".into(),
            ..Looks::default()
        };
        let config = save_looks(&path, looks.clone()).unwrap();
        assert_eq!((&config.looks, &config.buttons[&"a"]), (&looks, &Action::Mute));
        assert_eq!(load(&path), Ok(config.clone()));
        let wrong = Looks {
            other: "pink".into(),
            ..Looks::default()
        };
        assert!(save_looks(&path, wrong).unwrap_err().contains("\"pink\""));
        assert_eq!(load(&path), Ok(config), "a wrong look changes nothing");
        fs::write(
            &path,
            with_buttons("{}").replace("\"games\":[]", r#""games":[],"looks":{"playstation":"dark"}"#),
        )
        .unwrap();
        let looks = load(&path).unwrap().looks;
        assert_eq!((looks.playstation.as_str(), looks.xbox.as_str()), ("dark", "series"));
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn the_window_has_every_look() {
        let window = include_str!("../ui/src/looks.js");
        for look in LOOKS {
            assert!(window.contains(&format!("('{look}', ")), "{look}");
        }
    }

    #[test]
    fn older_files_get_mouse_mode_only_where_nothing_is_set() {
        let buttons = |text: &str| Config::try_from(parse(&with_buttons(text)).unwrap()).unwrap().buttons;
        assert_eq!(buttons("{}"), BTreeMap::from([("rs", Action::MouseMode)]));
        for own in ["none", "mute"] {
            let kept = buttons(&format!(r#"{{"rs":"{own}"}}"#));
            assert_eq!(kept, BTreeMap::from([("rs", parse_action(own).unwrap())]));
        }
        let moved = buttons(r#"{"ls":"mouse_mode"}"#);
        assert_eq!(moved, BTreeMap::from([("ls", Action::MouseMode)]));
    }

    #[test]
    fn the_first_mouse_speed_setting_is_kept() {
        let path = std::env::temp_dir().join(format!("joyshift-speed-{}.json", std::process::id()));
        let old = with_buttons("{}").replacen('{', r#"{"mouse_sensitivity":70,"#, 1);
        fs::write(&path, old).unwrap();
        assert_eq!(load(&path).unwrap().mouse.speed, 70);
        save_vibration(&path, Vibration::default()).unwrap();
        assert!(!fs::read_to_string(&path).unwrap().contains("mouse_sensitivity"));
        assert_eq!(load(&path).unwrap().mouse.speed, 70);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn the_right_stick_follows_the_left_unless_split() {
        let mut mouse = MouseSettings {
            speed: 70,
            ..Default::default()
        };
        assert_eq!(mouse.speeds(), [70, 70]);
        mouse.split = true;
        assert_eq!(mouse.speeds(), [70, 20]);
    }

    #[test]
    fn strength_takes_numbers_and_old_words() {
        let read = |s: &str| serde_json::from_str::<Vibration>(&format!(r#"{{"on":true,"strength":{s}}}"#));
        assert_eq!(read("80").unwrap().strength, 80);
        assert_eq!(read("\"strong\"").unwrap().strength, 100);
        assert!(read("101").is_err() && read("\"loud\"").is_err());
    }

    #[test]
    fn actions_write_the_way_they_are_read() {
        for text in [
            "keys:ctrl+shift+a+f12+5+left",
            "open:https://example.com",
            "none",
            "play_pause",
            "show_desktop",
        ] {
            assert_eq!(parse_action(text).unwrap().to_string(), text);
        }
    }

    #[test]
    fn reads_shortcuts() {
        assert_eq!(
            parse_action("keys:Ctrl+Shift + a+F12+5"),
            Ok(Action::Keys(vec![0x11, 0x10, 0x41, 0x7B, 0x35]))
        );
        for bad in ["keys:", "keys:f25", "keys:f0", "keys:f1x", "keys:ctrl++a"] {
            assert!(parse_action(bad).is_err(), "{bad}");
        }
    }
}
