# Joyshift

Hold one controller button and use the others to control the PC. Written in Rust, for Windows.

## Use it

1. Open `joyshift.exe`. A blue controller icon appears near the clock.
2. Hold **View** (Share or Create on PlayStation) and press another button:

| Button | Action |
|---|---|
| A / Cross | Play or pause |
| LB, RB | Previous, next track |
| D-pad up, down | Volume (hold to keep going) |
| D-pad right, left | Brightness up, down (hold to keep going) |
| RT, LT | Next, previous window. Let go of View to pick it |
| B / Circle | Mute |
| X / Square | Open File Explorer |
| Y / Triangle | Open YouTube |
| Menu / Options | Show the desktop |

The remote ignores the controller while a full-screen program is in front, unless it is a known browser or video player. Right-click the icon to pause it.

## Feel the music

Right-click the icon and turn on **Vibrate with sound**. The controller then follows the bass of whatever the PC is playing. **Vibration strength** has Light, Medium and Strong. It stops during games, while paused, and when nothing plays. It is off until you turn it on, because it uses more battery.

## Change the buttons

Right-click the icon, choose **Edit buttons**, save the file, then choose **Reload buttons**.

- Buttons: `a b x y lb rb lt rt up down left right view menu home ls rs` (`ls` and `rs` are stick clicks)
- Actions: `play_pause next_track previous_track volume_up volume_down mute brightness_up brightness_down next_window previous_window show_desktop none`
- `open:` starts a program, file or web address, such as `open:spotify:` or `open:C:\\Windows\\notepad.exe` (write each `\` twice)
- `keys:` presses a shortcut, such as `keys:ctrl+shift+esc`
- `games` lists programs that always switch the remote off, such as `"game.exe"`. Use it for games that run in a window.
- `video_apps` lists programs that keep it on when full screen.

## Code

- `src/engine.rs` decides what a press means. It has no Windows code, and its tests run anywhere.
- `src/rumble.rs` turns sound into vibration strength. It has no Windows code either, and is tested with made-up drums and speech.
- `src/config.rs` reads `config.json`.
- `src/win/` has the tray icon, controller reading (SDL3), key presses, brightness, game detection and listening to the speakers.

`cargo test` runs the tests. `cargo build --release` builds the program. On Windows that needs Rust, CMake and the Visual Studio C++ build tools, because SDL3 is built from source. The released file was built on Linux with `--target x86_64-pc-windows-gnu`. Building on Windows itself has not been tried yet.

`cargo run --features simulate` plugs in a simulated controller that plays fixed presses and logs its motors. It listens to the recording device instead of the speakers, because Wine cannot listen to speakers. `joyshift-log.txt`, next to the program, records what each press did.
