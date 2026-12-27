# JoyShift window switcher handoff for a Windows trackpad app

Reference implementation at JoyShift commit `0426312`. Paths below are relative to the repository root. The switcher runs in native Rust with Win32, Windows Graphics Capture, Direct3D 11, DirectComposition and HLSL. It shows one card per eligible top-level HWND. The list is fixed for the session. The foreground window shrinks into the row, stays live while browsing, and the chosen window expands into its original desktop bounds.

## What to port

| Source | Responsibility |
| --- | --- |
| [src/switcher.rs](src/switcher.rs) | Input timing, discrete selection, spring, perspective, inverse projection, haptic events and unit tests |
| [src/win/switcher/mod.rs](src/win/switcher/mod.rs) | Session thread, messages, capture workers, cache, timing, animation and scene composition |
| [src/win/switcher/windows.rs](src/win/switcher/windows.rs) | Enumeration, geometry, GDI captures, shell icons, titles and activation |
| [src/win/switcher/live.rs](src/win/switcher/live.rs) | Foreground capture session and frame pool |
| [src/win/switcher/draw.rs](src/win/switcher/draw.rs) and [card.hlsl](src/win/switcher/card.hlsl) | Device, textures, projection paths, shaders, overlay and presentation |
| [src/win/pads.rs](src/win/pads.rs) and [src/taps.rs](src/taps.rs) | Controller adapter, pointer suppression and vibration |

For a Rust port, keep the first five rows together and replace `Changer` in the last row with the trackpad adapter. Register the portable module at crate root and the native module under `win`. The native module imports `super::log::log`. Supply the host logger or replace those calls. Use the relevant `windows` 0.62 features from [Cargo.toml](Cargo.toml), including Graphics Capture, Direct3D interop, WinRT, COM, DWM, GDI, XPS for PrintWindow, DXGI, DirectComposition, FXC, shell properties, threading, DPI, keyboard input and window messaging. Keep the shader alongside the Rust renderer. The `simulate` feature enables test inputs and frame dumps. The switcher itself needs no SDL, tray, WebView or audio engine.

## Input contract

Create one `Switcher::start()` at app startup. The input loop sends ordered commands over an unbounded channel. A separate thread owns all rendering and activation. Poll `news()` regularly even when a gesture ends. The open flag is set immediately by `open()` and cleared only when `news()` drains `Closed`. This includes startup, the entire exit animation and failure cleanup.

| Command | Effect |
| --- | --- |
| `open()` | Start a session at index 0. A duplicate during a session does nothing to selection. |
| `step(-1)` / `step(1)` | Move one index left / right. Positive selects the next window and moves the row left. |
| `pick()` | Commit the integer selection immediately, even while the row is moving. |
| `cancel()` | Abandon selection and return visually to the starting window when available. |

The renderer drains commands in arrival order before updating the frame. The first terminal command wins. It ignores subsequent commands while closing. Idle accepts only Open. Each received command refreshes the inactivity clock. More than 20 seconds without a command cancels, as does a left, right or middle mouse button down on the overlay. A click anywhere cancels. There is no card hit test. `Moved(direction)` and `End(direction)` report accepted moves and edge bumps. `Closed` follows every session, including empty lists and errors.

### Suggested trackpad adapter

JoyShift has no trackpad gesture thresholds. Use the host's existing gesture recognition and calibrate the distance per step there. The following mapping is a proposed adapter. It preserves the original renderer and selection behavior.

```text
gesture recognized: if idle, open once, reset horizontal remainder to zero
horizontal update:  remainder += signed horizontal delta
                    while abs(remainder) >= distancePerStep:
                        direction = sign(remainder)
                        step(direction)
                        remainder -= direction * distancePerStep
gesture completed:  send any final steps first, then pick once
gesture aborted:    cancel once
every input tick:   drain news, return to idle on Closed
```

Use positive distancePerStep in the same units as the deltas. For cumulative positions, subtract the previous position first. Choose the sign once. A leftward finger swipe selects the next card if the row follows the fingers. Consume the recognized gesture so ordinary scrolling, clicks and inertia do not also reach the foreground app. Ignore momentum after release. Keep a gesture active through brief contact changes only if the input source requires it. A clean end event can commit immediately. For rapid re-entry, latch a new begin during closing and reopen after Closed only if the new gesture is still held. Keep the adapter polling even if the contact stream stops. A held gesture with no steps can time out.

### Original controller behavior

- Each trigger becomes pressed above 16000 and released below 8000 on the SDL 0–32767 scale. Keep the previous state between thresholds. Use the pair from the pad with the most pressed triggers. Both must start within 300 ms inclusive. Track first and most recent down times. A trigger expires only after **more than 120 ms** since last down. This bridges turbo gaps. Fire once and rearm only after both expire.
- Block opening while the remote activation button is held, paused or a game is detected. While open, consume button presses. A picks and B cancels. Each update sends the stick step first, then cancels for pause or no pads, otherwise picks when either trigger expires. A new chord during closing is latched while held. Suppress mouse mode while open or while the used chord still has a held trigger.
- Take the horizontal axis of greatest absolute magnitude across both sticks on all pads, divided by 32767. From rest, require absolute value strictly above 0.5. While moving, require above 0.35. A direction change emits immediately and resets the repeat deadline to 360 ms later. Neutral emits nothing. A stick already beyond 0.35 at opening starts in that direction with the 360 ms wait. Each repeat schedules from now using `260 - 160 * clamp((abs(x) - 0.5) / 0.5, 0, 1)` ms. Emit at most one repeat per poll.
- On Moved clear pending sweep taps. Pulse the opposite side at 0.35 now and the destination side at 0.6 after 55 ms. End adds a single 0.85 pulse on the blocked side immediately. Multiply by mouse haptics percentage divided by 50, clamp to 0–1 and multiply by 0.5 left or 0.7 right. Each pulse lasts 35 ms. A single-actuator trackpad can use one tick per Moved and a stronger tick per End.

## Session startup and window list

Initialize WinRT multithreaded on the switcher thread. Precreate the painter, using D3D11 hardware first and WARP on failure. Compile the embedded HLSL with D3DCompile optimization level 3, vertex shader `corner` at vs_5_0 and pixel shaders `card`, `shadow`, `backdrop` at ps_5_0. Keep the painter and preview cache across sessions. On a show error log it, clear cached textures and recreate the painter on the next Open.

1. Call EnumWindows once, retaining enumeration order. Require IsWindowVisible. Unless WS_EX_APPWINDOW is set, exclude WS_EX_TOOLWINDOW, WS_EX_NOACTIVATE and windows with a GW_OWNER. Exclude nonzero DWMWA_CLOAKED and classes Progman, WorkerW, Shell_TrayWnd and Shell_SecondaryTrayWnd. Require a nonempty GetWindowTextW title (256 UTF-16 buffer), valid process and thread IDs, and positive dimensions. Include minimized windows. There is no per-process grouping or separate history.
2. Find GetForegroundWindow in the filtered list. Rotate the prefix through that entry right by one so it becomes index 0. Preserve all other relative order. Set `in_front` only when found. For a desktop or excluded foreground, keep the first eligible window selected without treating it as the original foreground. Close immediately if empty.
3. Use MonitorFromWindow on the foreground with MONITOR_DEFAULTTONEAREST and GetMonitorInfoW.rcMonitor for the overlay. Keep windows from every monitor. Store desktop pixel coordinates, including negative origins. Subtract the overlay origin for drawing. Use `s = GetDpiForSystem() / 96` for UI details.
4. For normal windows use GetWindowRect with DWMWA_EXTENDED_FRAME_BOUNDS preferred for visible edges. Read IsZoomed. For IsIconic use GetWindowPlacement. If WPF_RESTORETOMAXIMIZED is set, mark maximized and use that window's monitor work area. Otherwise use rcNormalPosition directly. Freeze the bounds and card sizes at opening.
5. Capture the entire monitor **before** making the overlay. Use a top-down 32-bit BGRA DIB, GetDC(NULL), BitBlt with SRCCOPY | CAPTUREBLT, ReleaseDC and GdiFlush. Make the pixels opaque. Upload directly to the backdrop texture. If the actual foreground fits inside the monitor with one pixel of slack, copy its clamped rectangle on the GPU into a separate texture via CopySubresourceRegion. This provides the immediate first card. A failed desktop capture aborts the session.
6. Create the overlay, start workers, transfer cached pictures into the items and replace item 0 with the fresh crop if present. Start live capture when eligible. Start the animation clock after setup. The first-frame log measures from before enumeration.

## Pictures, titles and lifetime

Each item has its window record, fixed size, optional picture, icon and title textures, optional first-photo arrival timestamp and previous corners. The GPU cache stores one full-size picture per HWND plus PID and thread ID. Prune owner mismatches at opening and every 500 ms while idle with a nonempty cache. Sleep indefinitely when empty. A hidden or minimized window keeps its picture while its owner still matches. Move matching textures out of the cache into the session and return all available pictures on normal close. There is no byte cap or disk persistence. A 1920 × 1080 BGRA texture takes about 7.9 MiB before mipmaps. The owner check protects cache reuse. Activation checks IsWindow separately.

Use three photo workers sharing an atomic next index. Start at 1 when a screen crop exists, otherwise 0. Each worker skips minimized and hung windows, allocates a DIB for GetWindowRect and calls PrintWindow with PW_RENDERFULLCONTENT (2). Recheck visible bounds, flush GDI, crop relative to the original rectangle, clamp to the bitmap and pack rows in place from top to bottom. Set alpha to 255. Deselect the bitmap and delete the DC before transferring ownership to the renderer. Reject a photo if every 97th pixel starting at zero has black RGB. A failed grab leaves the old picture or icon available.

A fourth worker renders all titles first, then initializes COM MTA and resolves icons. Titles use Segoe UI weight 600, negative font height of `int(19*s)`, antialiasing, single line, no mnemonic processing and end ellipsis. Measure and cap width at 45% of the screen. Draw white on black and use the green channel as alpha for white text. Request `int(96*s)` square icons from the shell by AppUserModelID under AppsFolder, then executable path, then WM_GETICON with ICON_BIG and a 100 ms timeout, then GCLP_HICON. Preserve transparency.

All workers send indexed results through a shared bounded channel of capacity two. Process at most one result per frame, including during exit. Upload only on the renderer thread. Reuse same-size photo textures. A first still photo fades over the placeholder using `settle(age,22)`. Cached pictures and replacements appear immediately. A minimized app with no previous picture uses the icon. Drop the receiver on exit so late results cannot enter another session.

### Live preview

Only the original foreground at index 0 gets a live stream, even after the selection moves elsewhere. Require `in_front`, a non-minimized window, GraphicsCaptureSession support and positive size. Use IGraphicsCaptureItemInterop.CreateForWindow. Enable ID3D11Multithread protection and wrap the painter's DXGI device as a WinRT device. Create a free-threaded frame pool with two B8G8R8A8UIntNormalized buffers, request cursor capture off and start the session. Windows may show a capture border.

Poll TryGetNextFrame once per browsing frame without waiting. Keep the last texture when no frame arrives or size is invalid. On size change release the frame, recreate the pool and skip that update. Extract the D3D11 surface, unbind the previous shader resource, copy the content into a persistent texture and regenerate mipmaps. Reallocate only on dimension changes. Once a live frame succeeds, discard late stills for index 0. Stop on error, pick or cancel. Close the session and pool and retain the last frame. A live update does not start a new fade.

## Selection and physics

Use seconds, floating-point pixels and monotonic time. Initialize `chosen = 0, at = 0, speed = 0`. The integer target changes instantly. The fractional position controls layout. Never round the animated position to decide which app to activate.

A valid step changes chosen by one, preserving speed. No wrapping. A step beyond either end leaves chosen unchanged and sets speed to `direction * 3` cards per second. Emit End only if the previous blocked attempt was at least 450 ms ago or absent. Update the blocked-attempt timestamp even when suppressed, so holding against the edge produces one bump.

```text
passed = clamp(frameElapsed, 0.0005, 0.05)
n = max(1, ceil(passed / 0.002))
dt = passed / n
repeat n times:
    speed += ((chosen - at) * 17 * 17 - 2 * 0.92 * 17 * speed) * dt
    at += speed * dt
```

This semi-implicit spring uses small substeps at any refresh rate. Keep overshoot. Clamp only the spring timestep. Use actual elapsed time for animation progress. Present with vsync. If the previous frame took under 2 ms, sleep 3 ms before measuring the next timestamp.

## Layout math

Let W,H be monitor dimensions. `mix(a,b,t) = a + (b-a)*t`. Use corner order top-left, top-right, bottom-right, bottom-left. For each window with dimensions u,v, clamp each to at least 1, then compute its centered size.

```text
k = min(1, 0.56*W/u, 0.58*H/v)
w = u*k
h = v*k
middle[0] = 0
middle[i] = middle[i-1] + 0.45*(w[i-1] + w[i]) + 0.012*W
left = clamp(floor(at), 0, count-1)
right = min(left+1, count-1)
view = mix(middle[left], middle[right], at-left)
if at < 0 or left == right:
    view = middle[left] + (at-left)*0.3*W
```

For each index i, calculate the projected corners independently. The outer edge comes toward the viewer.

```text
away = i - at
side = clamp(away, -1, 1)
q = abs(side)
turned = q*q*(3-2*q)
near = 1-turned
alpha = clamp(4-abs(away), 0, 1)
scale = mix(1, 0.8, turned) * (1 - 0.05*clamp(abs(away)-1, 0, 4))
angle = 0.3 * turned * sign(side)
eye = 1.5 * W
for (sx,sy) in [(-1,-1),(1,-1),(1,1),(-1,1)]:
    x = sx*w*scale/2
    y = sy*h*scale/2
    depth = eye / (eye - x*sin(angle))
    corner = (W/2 + middle[i] - view + x*cos(angle)*depth,
              0.47*H + y*depth)
```

At 1920 × 1080, a full-screen 16:9 window becomes 1075.2 × 604.8 centered at (960, 507.6). The next equally sized window has center spacing 990.72 pixels, scale 0.8 and angle 0.3 radians. A 640 × 480 app stays 640 × 480 in the center. Sort farthest to nearest by absolute index distance from at, preserving index order on ties. Draw the closing destination last.

## Opening, browsing and exit

Use `settle(t,k) = 1 - (1 + z)*exp(-z)` with `z = max(0,t*k)`. Set `opened = settle(secondsSinceStart,15)`. Before exit, closed is zero. During exit use `closed = settle(secondsSinceExit,21)`. Continue advancing the row and opening clock during exit.

- Build the real rectangle from the stored visible bounds relative to the screen origin. For index 0 with a picture, no first-photo timestamp and a non-minimized window, interpolate each real corner toward the projected corner by opened. Use layout alpha. This condition is independent of in_front. For other cards shift all corners right by `(1-opened)*W*0.16` and multiply alpha by opened.
- During exit, interpolate the destination's current corners toward its real rectangle and its alpha toward 1 by closed. For every other card shift horizontally by `side*closed*W*0.12` and multiply alpha by `max(0,1-1.4*closed)`.
- Set `rowPart = opened*(1-closed)`. Store the current corners for the next frame even when invisible. Skip drawing alpha ≤ 0.002. Use projected width and the larger vertical edge height for the shrinking first card and during exit. Otherwise use the fixed card size. Clamp both dimensions to at least 1.
- Radius is `8*s` pixels, multiplied by rowPart for maximized windows. Brightness is `mix(1, mix(0.6,1,near), rowPart)`. The thin white edge strength is `0.16*near*rowPart`. Draw shadow, placeholder and icon if needed, picture, then title.
- On pick stop live capture and activate the selected HWND immediately behind the overlay. Animate to that index even if activation fails. On cancel set chosen to 0 and use destination 0 only if in_front. Otherwise fade the entire row away. Cancel makes no activation call.
- At 0.22 seconds into exit begin a linear DirectComposition opacity fade to zero at 0.34 seconds. Present the final frame, save the pictures, release the overlay and send Closed. Without DirectComposition the overlay disappears at teardown.

## Rendering details

Create a WS_POPUP at the monitor bounds with WS_EX_TOPMOST, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW and WS_EX_NOREDIRECTIONBITMAP. Use a two-buffer BGRA8 UNORM flip-discard swap chain, stretch scaling, ignored alpha, one sample and maximum frame latency 1. Prefer a composition swap chain on a DirectComposition visual with an effect group. Fall back to an HWND swap chain. Present(1,0) before showing the first frame with SW_SHOWNOACTIVATE and topmost SetWindowPos with SWP_NOACTIVATE. Pump messages on the owner thread. Return HTCLIENT for hit tests and MA_NOACTIVATE for mouse activation. Hide the cursor on WM_SETCURSOR. Destroy the target on exit.

Use sRGB texture views and an sRGB render target for linear-light blending. Allocate full mip chains with shader resource and render target bindings and generate mips after upload or copy. Use linear min/mag/mip filtering and premultiplied blending ONE, INV_SRC_ALPHA. Draw four-vertex triangle strips covering the union of previous and current bounds plus two pixels, clipped to the screen. The shader evaluates the actual card inside that rectangle.

### Background and decorations

The backdrop is the frozen desktop image. Set `amount = opened*(1-closed)`, `lod = amount*(log2(H/1080)+4.9)`, and brightness `1-0.68*amount`. At lod ≤ 0.01 use level zero. Otherwise use cubic B-spline sampling with four bilinear fetches per mip, interpolate adjacent levels and blend from the original by `saturate(2*lod)`. Multiply by the vignette `1-0.8*amount*dot(uv-0.5,uv-0.5)`. Add centered noise divided by 400. See `soft_sample` in card.hlsl for the exact weights.

Shadow softness is `mix(30,56,near)*s`. Shift down by 0.28 times softness, pad bounds by softness plus two pixels, evaluate the midpoint of the motion path and use black with alpha `0.5*cardAlpha*max(rowPart,0.3)` times the shader's smooth falloff. The placeholder is linear RGBA (0.1, 0.102, 0.108, 1). Center the icon by bilinear interpolation of the four corners, limiting each icon dimension to half the corresponding card dimension. Draw the placeholder until the picture fade reaches 0.99. Multiply picture alpha by the fade.

Label opacity is `near²*rowPart`. Center the combined title and optional 24*s icon horizontally on the average of all four corner x coordinates. Gap is 0.42 times icon width. Center vertically 34*s below the lower bottom corner. Round positions to whole pixels. Apply only horizontal motion blur to the label based on the change in card center. Omit the label if no title texture arrived.

### Motion blur and sharp expansion

The renderer integrates the card's movement over a short exposure. This keeps the blur aligned with perspective, scale and rotation. For a destination during exit set `before = current` on every frame, including cancellation back to the foreground. This is essential for readable text throughout the zoom. For everything else use the last drawn corners, defaulting to current on the first frame.

```text
before = mix(current, previous, min(1.3, 0.017/passed))
moved = maximum Euclidean distance between corresponding before/current corners
samples = clamp(ceil(moved/2.5), 1, 16)
height = max(abs(bottomLeft.y-topLeft.y), abs(bottomRight.y-topRight.y), 1)
step = max(1, moved/samples*0.5)
detail = 0.5 if samples == 1 else 0
lod = max(0, log2(textureHeight/height * step) - detail)
```

For each card build 17 inverse projective transforms, one per corner interpolation at fractions j/16. Use `screen_to_card` from src/switcher.rs. It builds the unit-square-to-quad homography, takes the adjugate and divides by the homogeneous denominator at the average corner position. This normalization keeps matrix interpolation stable. Skip degenerate quads. Pack each matrix as three padded float4 rows.

For each pixel use `start = 0.5` for one sample, otherwise `frac(52.9829189 * frac(dot(pixel, (0.06711056,0.00583715))))`. For sample j use time `16*(j+start)/samples`. Interpolate neighboring matrices, multiply by (pixel.x,pixel.y,1) and divide xy by z when z > 0.001. Use the rounded rectangle signed distance in card pixels.

```text
q = abs(uv-0.5)*size - size/2 + radius
distance = length(max(q,0)) + min(max(q.x,q.y),0) - radius
coverage = saturate(0.5-distance)
```

Sample the texture at explicit lod. Blend toward white by `edge*saturate(1.5+distance)`. Multiply RGB by brightness and source alpha. Accumulate premultiplied RGBA times coverage, divide by total sample count including misses and multiply by card alpha. At rest and throughout destination expansion, moved is zero and the sharper half-level bias applies. Sideways browsing retains the full exposure.

## Activation and cleanup

`windows::bring_to_front` checks IsWindow and returns false if the handle is gone. If currently minimized call ShowWindowAsync with SW_RESTORE. Send a virtual key 0xE8 down/up pair using SendInput, then call SetForegroundWindow and check GetForegroundWindow. On failure obtain the current foreground thread, attempt AttachThreadInput from the switcher thread, call BringWindowToTop and SetForegroundWindow, then detach if the attach succeeded. Check foreground again. Log the result and finish the animation either way. This is the exact JoyShift sequence. The host should account for the synthetic key pair when handling global input.

After normal close clear D3D context bindings, flush and call IDXGIDevice3.Trim when available. Keep only the persistent painter and cached pictures. Drop all resources on shutdown.

## Verification

Run `cargo test` on Windows. The portable tests cover input, row behavior and projection. Native tests exercise cropped bitmap lifetime, minimized preview reuse, owner mismatch and idle cleanup. Use `cargo run --features simulate -- switcher` for an isolated opening, three right steps, one left and cancellation. See switcher-log.txt. With JOYSHIFT_FRAMES set to an existing output directory the simulator writes raw BGRA frames at fixed 16,667 µs increments. It steps right at frames 30, 62 and 70, left at 92 and **picks** at 122. Use disposable test windows. JOYSHIFT_PICTURES can supply raw stills named `TitleFragment-1280x800.bgra`.

| Exercise | Expected behavior |
| --- | --- |
| Foreground behind a topmost utility | Foreground is index 0. Other eligible entries keep their order. Overlay never takes focus. |
| Quick swipe and release before settling | Commit the last requested index even if the preceding window is still centered. |
| Hold beyond the last card | One outward spring and one End event while attempts stay under 450 ms apart. No wrap. |
| Animated foreground, browse away | Only the original card continues updating. The background stays frozen. |
| Minimize after a previous capture | Reuse the last picture. A never-captured minimized window shows its icon. Picking restores it. |
| Cancel with mouse or gesture | Return to the original window without activation. Desktop start fades all cards. |
| Text or fine stripes during movement | Sideways motion blurs. Destination expansion stays sharp from the first exit frame. |
| Secondary monitor with negative origin | Overlay covers the foreground monitor. Real bounds use desktop coordinates minus that monitor's origin. |
| Close a window while idle | Its cached texture is released on the next cleanup pass. Other previews survive. |
| Capture unavailable or app hangs | Keep browsing with the last picture or icon. No blocking capture on the render thread. |

Compare opening time, slow frames over 25 ms, live frame count, picture/icon/title counts, fade availability and foreground success in the log. These checks describe the reference implementation. Trackpad gesture calibration and hardware testing belong to the receiving project.
