//! What the user can change in config.json.

use std::{collections::BTreeMap, fs, io, path::Path};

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
];

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Strength {
    Light,
    #[default]
    Medium,
    Strong,
}

/// Vibration that follows the sound.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Vibration {
    pub on: bool,
    pub strength: Strength,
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
}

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
        "ApplicationFrameHost.exe",
    ];
    File {
        activate: "view".into(),
        buttons: buttons.map(|(b, a)| (b.into(), a.into())).into(),
        video_apps: video_apps.map(String::from).into(),
        games: vec![],
        vibration: Vibration::default(),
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
        Ok(Config {
            activate: button(&file.activate)?,
            buttons,
            video_apps: file.video_apps,
            games: file.games,
            vibration: file.vibration,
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
        return Ok(0x6F + n);
    }
    Ok(match name.as_str() {
        "ctrl" => 0x11,
        "shift" => 0x10,
        "alt" => 0x12,
        "win" => 0x5B,
        "enter" => 0x0D,
        "esc" => 0x1B,
        "tab" => 0x09,
        "space" => 0x20,
        "backspace" => 0x08,
        "pageup" => 0x21,
        "pagedown" => 0x22,
        "end" => 0x23,
        "home" => 0x24,
        "left" => 0x25,
        "up" => 0x26,
        "right" => 0x27,
        "down" => 0x28,
        "printscreen" => 0x2C,
        "insert" => 0x2D,
        "delete" => 0x2E,
        _ => return Err(format!("there is no key called \"{name}\"")),
    })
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
    serde_json::from_str(text.trim_start_matches('\u{feff}'))
        .map_err(|e| format!("config.json has a mistake in it: {e}"))
}

/// Changes only the vibration settings in the file. A file with a mistake is left alone.
pub fn save_vibration(path: &Path, vibration: Vibration) -> Result<(), String> {
    let text = fs::read_to_string(path).map_err(|e| format!("Could not read config.json: {e}"))?;
    let mut file = parse(&text)?;
    file.vibration = vibration;
    let text = serde_json::to_string_pretty(&file).expect("the config can be written");
    fs::write(path, text + "\n").map_err(|e| format!("Could not save config.json: {e}"))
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
    fn saves_vibration_and_keeps_the_rest() {
        let path = std::env::temp_dir().join(format!("remote-vibration-{}.json", std::process::id()));
        fs::write(&path, with_buttons(r#"{"a":"mute"}"#)).unwrap();
        assert_eq!(
            load(&path).unwrap().vibration,
            Vibration::default(),
            "older files still work"
        );
        let vibration = Vibration {
            on: true,
            strength: Strength::Strong,
        };
        save_vibration(&path, vibration).unwrap();
        let config = load(&path).unwrap();
        assert_eq!(config.vibration, vibration);
        assert_eq!(config.buttons, BTreeMap::from([("a", Action::Mute)]));
        fs::write(&path, "{ oops").unwrap();
        assert!(save_vibration(&path, vibration).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "{ oops");
        fs::remove_file(path).unwrap();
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
