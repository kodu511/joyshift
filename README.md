# JoyShift

Hold one controller button and use the others to control the PC. Written in Rust, for Windows.

[Download JoyShift 2.1 for Windows](https://github.com/kodu511/joyshift/releases/tag/v2.1) · [Release notes](RELEASE_NOTES.md)

## Use it

1. Extract the ZIP and open `joyshift.exe`. Version 2.1 requires 64-bit Windows 10 or 11, Microsoft Edge WebView2 Runtime and the Microsoft Visual C++ x64 Redistributable. The window shows a live 3D copy of your controller: buttons, sticks and triggers move with yours, and it shakes when yours vibrates. Drag it to turn it. The sliders at the top right change which controller it looks like (light grid, dark grid, DualSense, DualSense grid, Xbox or Xbox grid) and the color of the waves.
2. Connect a controller. JoyShift switches to the look for its kind: Xbox, DualSense for PlayStation, or Dark grid for any other. **Default looks** at the top right changes these. Some controllers from other brands report themselves as Xbox, so they get the Xbox look.
3. Hold **View** (Share or Create on PlayStation) and press another button:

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
| Right stick click (R3) | Mouse mode on or off |

While you hold View, the window goes dark and shows what each button does. Closing the window keeps JoyShift running. Click the icon near the clock to open it again, or right-click it to pause or quit.

The remote ignores the controller while a full-screen program is in front, unless it is a known browser or video player.

## Switch windows

Hold **both triggers**. The window in front shrinks into a row of all your open windows.

The window you started from stays live until you pick a window or cancel. A video playing there can keep playing in its card as you scroll. Windows may show a capture border around that window. If Windows can't supply live frames, JoyShift uses a still picture.

| Control | Action |
|---|---|
| Either stick left or right | Move through the row. Hold it to keep going, and push further to go faster |
| Let go of the triggers, or press A / Cross | Go to the chosen window, even while the row still moves |
| B / Circle, or a mouse click | Go back |

Each move taps from one side of the controller to the other, the way the row moves. The end of the row gives one firmer tap. The haptics slider under **Mouse mode** sets how strong the taps are, also while mouse mode is off. The switcher closes by itself after 20 seconds without a move, and stays off during games, like the rest of the remote.

JoyShift keeps one full-resolution picture per open window so the card stays sharp as it expands. For a minimized window, it uses the last picture it captured. If JoyShift has never captured that window, you see its app icon. Closing a window frees its preview even while the switcher is closed. Quitting JoyShift clears the cache.

## Use it as a mouse

Hold **View** and click the right stick to turn mouse mode on or off. **Mouse mode** in the window and the icon near the clock have a switch for it too.

| Control | Mouse |
|---|---|
| Either stick | Move the pointer. It is slow for small pushes and speeds up the further you push |
| LB / L1 | Left button. Hold it to drag |
| RB / R1 | Right button |
| Hold LT or RT, and move a stick | Scroll that way. Push further to scroll faster |

**Mouse mode** in the window opens its settings:

- **Pointer speed** changes far pushes more than small ones, so aiming stays easy.
- **Separate speed for each stick** lets one stick cross the screen while the other makes small adjustments.
- **Haptics** sets how strong the taps are. Scrolling taps on the side of the trigger you hold, and moving the pointer taps more softly on the side of the stick. 0% turns them off.

Holding View still gives the actions above. Mouse mode waits while a game is in front or JoyShift is paused, and is off each time JoyShift starts. It cannot click in programs that run as administrator.

## Feel music and movies

Turn on **Vibrate with sound**. Choose **Music** or **Movie** and set the strength with the slider. In **Movie**, a sudden bass hit gives a punch, a sharp sound at the same time adds a tap, and sustained bass builds into a softer rumble. Steady rain-like sounds can give a gentle low rumble. A bass-heavy score or other steady background noise can also trigger these effects.

In **Music**, the controller follows the beat of whatever the PC is playing. Bass drums punch the heavy motor, bass notes make it hum, and snares and cymbals tap the light one. In the window, each grip fills with light as its motor runs, and every beat sends a wave through the grid. It stops during games, while paused, and when nothing plays. It is off until you turn it on, because it uses more battery.

## Change the buttons

Choose **Change buttons**, then a label. A button can open a program, file or web address, such as `spotify:`, or press a keyboard shortcut, such as `ctrl+shift+esc`.

The rest is in `config.json`. Right-click the icon near the clock, choose **Open settings file**, save it, then choose **Reload settings file**.

- `activate` is the button to hold. Names: `a b x y lb rb lt rt up down left right view menu home ls rs`
- `games` lists programs that always switch the remote off, such as `"game.exe"`. Use it for games that run in a window.
- `video_apps` lists programs that keep it on when full screen.
- `looks` has the default look for `xbox`, `playstation` and `other` controllers. Names: `light dark dualsense dualsense-grid series series-grid` (`series` is the Xbox look)

## Code

- `src/engine.rs` decides what a press means. It has no Windows code, and its tests run anywhere.
- `src/mouse.rs` turns stick positions into pointer movement and scrolling. It has no Windows code either.
- `src/switcher.rs` decides when the window switcher opens, and how the row moves. It has no Windows code either.
- `src/taps.rs` plays the short taps that mouse mode and the window switcher use. It is free of Windows code too.
- `src/rumble.rs` turns sound into vibration strength. It has no Windows code either, and is tested with made-up drums and speech.
- `src/config.rs` reads `config.json`.
- `src/win/switcher/` finds the windows, takes their pictures and draws the row with Direct3D 11. `card.hlsl` has the blur: each window is drawn at up to 16 moments of its movement, like a camera with an open shutter.
- `src/win/` has the window, tray icon, controller reading (SDL3), key presses, brightness, game detection and listening to the speakers.
- `ui/src/` is the page inside the window, with Three.js for the 3D controller. `looks.js` lists the controllers to choose from; a new shape also needs its files in `src/win/window.rs`. `body.js` sculpts the Xbox shape from formulas, and `sculpt.mjs` turns them into triangles during the build. `ui/dist/` is the built page, which goes into the program.
- `ui/models/dualsense/` has the DualSense model, and the script that cut it into moving parts.
- `ui/models/xbox/` has the Xbox Series X|S model, and the script that made it from an Xbox Elite controller.

After changing `ui/src/`, run `npm install` once and then `npm run build` in `ui/`. Rust needs only `ui/dist/`.

`cargo test` runs the tests. `cargo build --release` builds the program. On Windows that needs Rust, CMake and the Visual Studio C++ build tools, because SDL3 is built from source. The Windows build was tested with MSVC and Ninja. The 1.0 release was built on Linux with `--target x86_64-pc-windows-gnu`.

`cargo run --features simulate` plugs in a simulated controller that plays fixed presses and logs its motors. It listens to the recording device instead of the speakers, because Wine cannot listen to speakers. With `JOYSHIFT_FRAMES` set to a folder, it saves every frame of the window switcher there. `cargo run --features simulate -- switcher` only opens the switcher, moves through it and goes back. `joyshift-log.txt`, next to the program, records what each press did.

## Credits

The DualSense is based on ["Dualsense"](https://sketchfab.com/3d-models/dualsense-98bcc300aba0450a83f7a044f616b544) by [Chizuko V](https://sketchfab.com/chizuk0), licensed under [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/). It was cut into moving parts and recolored. DualSense and PlayStation are trademarks of Sony, which has nothing to do with JoyShift.

The Xbox Series X|S controller is based on ["Xbox Elite Controller"](https://sketchfab.com/3d-models/xbox-elite-controller-32aad0ff25f7446b8afe649ea3cc9e43) by [Rusfort](https://sketchfab.com/Rusfort), licensed under [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/). It was reshaped into the standard controller: new D-pad and Share button, one smooth front, no paddles, new colors and textures, and cut into moving parts. Xbox is a trademark of Microsoft, which has nothing to do with JoyShift.
