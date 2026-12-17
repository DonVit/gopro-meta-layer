# gopro-meta-layer

A Node.js CLI that adds a GPS dashboard to a GoPro MP4. It uses the original video's telemetry to show speed, elevation, a route, and recording time. The CLI can generate background music offline and optionally fetch tiles for a terrain map.

[Current requirements](docs/requirements.md) · [Initial requirements](docs/requirements-initial.md)

## Video example

[![Video example thumbnail](https://i.ytimg.com/vi/WgX1DCqY0fk/maxresdefault.jpg)](https://youtu.be/WgX1DCqY0fk)

[Watch on YouTube](https://youtu.be/WgX1DCqY0fk)

## Before and after

These screenshots show the same frame from a Val Thorens demo clip with simulated GPS telemetry.

### Before

![Val Thorens ski slopes before the dashboard is applied](docs/screenshots/before.jpg)

### After

![The same frame with the translucent terrain map, speed and elevation, recording time and coordinates, timeline charts, and route marker](docs/screenshots/after.jpg)

The background is a cropped public-domain photograph by Dimitri Neyt. The map artwork is from OpenTopoMap under CC BY-SA 3.0. [Original photograph](https://commons.wikimedia.org/wiki/File:Val_Thorens.jpg) · [Map credits](#terrain-map) · [Map license](https://creativecommons.org/licenses/by-sa/3.0/)

## Windows setup

### 1. Install Node.js

Install the Windows LTS release of Node.js 22 or newer. Select the Windows installer for your PC's architecture and open a fresh PowerShell window after setup. [Node.js downloads](https://nodejs.org/en/download)

### 2. Install FFmpeg and FFprobe

Use FFmpeg 7 or newer. The same Windows build supplies `ffmpeg.exe` and `ffprobe.exe`. The dashboard uses the `ass` filter and `libx264`. Terrain rendering uses `overlay` and `xstack`. Background music uses `aloop`, `afade`, `amix`, and `alimiter` with AAC output. For 10-bit SDR output, use a build with `libx265`. [FFmpeg downloads](https://ffmpeg.org/download.html)

**WinGet.** Install the Gyan build in PowerShell, then open a fresh PowerShell window. [WinGet installation guide](https://learn.microsoft.com/en-us/windows/package-manager/winget/) · [Gyan WinGet package](https://github.com/microsoft/winget-pkgs/tree/master/manifests/g/Gyan/FFmpeg)

```powershell
winget install --id Gyan.FFmpeg --exact --source winget
```

**Manual install on Windows x64.** Download and extract the Essentials ZIP. Find the extracted `bin` folder containing both executables, then run the commands below and enter that folder's actual path. This adds it to `PATH` for the current PowerShell window. To use it from future windows, add the folder to your user `Path` in Windows Environment Variables. [Gyan Windows builds](https://www.gyan.dev/ffmpeg/builds/#release-builds) · [Essentials ZIP](https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip) · [PowerShell environment variables](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_environment_variables)

```powershell
$ffmpegBin = Read-Host 'Enter the path to the extracted FFmpeg bin folder'
$ffmpegBin = (Resolve-Path -LiteralPath $ffmpegBin -ErrorAction Stop).Path
$env:Path = "$ffmpegBin;$env:Path"
```

### 3. Verify the tools

```powershell
node --version
ffmpeg.exe -version
ffprobe.exe -version
ffmpeg.exe -hide_banner -filters | Select-String '^\s+\S+\s+(ass|overlay|xstack|aloop|afade|amix|alimiter)\s'
ffmpeg.exe -hide_banner -encoders | Select-String '^\s+\S+\s+(libx264|libx265|aac)\s'
```

Check that all three version commands succeed and that your FFmpeg build lists the filters and encoders you need.

### 4. Extract the project and render a clip

Extract the project ZIP and open PowerShell in the inner `gopro-meta-layer` folder containing `package.json` and `src`. Run the CLI directly from the extracted files. Use an original GoPro H.264 or HEVC SDR MP4 with embedded GPS5 or GPS9 telemetry and at least one usable fix. [GoPro telemetry documentation](https://github.com/gopro/gpmf-parser)

Substitute your clip's full path in the examples. Quote paths that contain spaces.

```powershell
node .\src\cli.js "C:\tmp\100GOPRO\GH011667.MP4"
```

This writes `GH011667-overlay.mp4` beside the original. To choose another output or use miles per hour and feet, run:

```powershell
node .\src\cli.js "C:\tmp\100GOPRO\GH011667.MP4" --output "C:\tmp\GH011667-overlay.mp4" --units imperial
```

To install the command globally from the extracted folder, run `npm install --global .` and then use `gopro-meta-layer` in place of `node .\src\cli.js`.

## CLI options

```powershell
node .\src\cli.js --help
```

| Option | Behavior |
| --- | --- |
| `-o`, `--output <path>` | Write to the specified MP4 in an existing folder. The default is `<input-stem>-overlay.mp4` beside the source. |
| `--units <metric\|imperial>` | Show `km/h` and `m` by default, or `mph` and `ft` with `imperial`. |
| `--terrain-map` | Add a translucent map. [Terrain map requirements](#terrain-map) |
| `--music <style>` | Generate an instrumental background track. [Music styles and example](#background-music) |
| `--ffprobe <path>` | Use the specified FFprobe executable. |
| `--ffmpeg <path>` | Use the specified FFmpeg executable. |
| `--force` | Replace a separate existing output after a successful render. |
| `-h`, `--help` | Show the command syntax and options. |

## Terrain map

Add `--terrain-map` to place a translucent topographic map at the far left, before the current speed and elevation readouts. On narrow videos the left-hand map sits above the readouts. The fixed, north-up Web Mercator view is framed to the clip's route.

```powershell
node .\src\cli.js "C:\tmp\100GOPRO\GH011667.MP4" --terrain-map --output "C:\tmp\100GOPRO\GH011667-terrain.mp4"
```

This option requires internet access during rendering. The tile requests identify the displayed area. The video and telemetry samples are processed locally. The rendered map credits OpenTopoMap, OpenStreetMap contributors, SRTM, and Sonny. [OpenTopoMap](https://opentopomap.org/) · [OpenStreetMap attribution](https://www.openstreetmap.org/copyright) · [CC BY-SA 3.0 map tile license](https://creativecommons.org/licenses/by-sa/3.0/)

## Background music

Set `--music <style>` to generate a stereo instrumental backing track locally. The track loops to fit the clip and fades in and out. On clips with camera audio, the CLI mixes the music at a lower level. On silent clips, the music supplies the audio track.

| `--music` value | Sound |
| --- | --- |
| `rock` | Distorted guitar riffs, bass, and a backbeat |
| `electronic` | Four-on-the-floor drums, synth bass, and a bright melody |
| `hip-hop` | Swung hats, punchy drums, low bass, and plucked keys |
| `ambient` | Slow sustained pads and soft keys |

Generate a rock soundtrack in PowerShell.

```powershell
node .\src\cli.js "C:\tmp\100GOPRO\GH011667.MP4" --music rock --output "C:\tmp\100GOPRO\GH011667-rock.mp4"
```

Add `--terrain-map` to render the map alongside the music. The bundled 12-second demo uses both options and the simulated GPS data from the screenshots above. [Watch the rock demo](docs/examples/gopro-meta-layer-rock-demo.mp4)

## Troubleshooting

| Error | What to check |
| --- | --- |
| `node`, `ffmpeg.exe`, or `ffprobe.exe` is missing | Open a fresh PowerShell window after installation. For a manually extracted FFmpeg build, add its `bin` folder to `PATH` in that window. |
| `ENOENT` with `--ffmpeg` or `--ffprobe` | Use the full path to a real executable. Run `Get-Command ffmpeg.exe, ffprobe.exe -CommandType Application -All` to see the paths PowerShell can find. |
| `EPERM` or `EACCES` when starting FFmpeg or FFprobe | Run `-version` on the exact executable named in the error. If Windows also refuses that command, check the executable permissions or ask your administrator about application controls on a managed PC. |
| `No such filter` or `Unknown encoder` | Check the filter and encoder lists above. Install a build that includes the missing capability. |
| `No usable GPS position samples` | Use the original camera MP4 and a recording where the GoPro captured usable GPS fixes. |
| `Could not load terrain from OpenTopoMap` | Check internet access to `tile.opentopomap.org` and retry. The standard dashboard renders offline when you omit `--terrain-map`. |

You can explicitly select the executable pair that PowerShell resolves. This also works for paths containing spaces.

```powershell
$probe = (Get-Command ffprobe.exe -CommandType Application -ErrorAction Stop).Source
$ffmpeg = (Get-Command ffmpeg.exe -CommandType Application -ErrorAction Stop).Source
& $probe -version
& $ffmpeg -version
node .\src\cli.js "C:\tmp\100GOPRO\GH011667.MP4" --ffprobe "$probe" --ffmpeg "$ffmpeg"
```

## Output and GPS behavior

- The north-up route connects all usable positions. Straight lines bridge GPS gaps, and the bright trail marks sections with usable fixes. Both maps keep their position markers visible. They show the first known position as `FIRST GPS` before the first fix, and hold the latest known position as `LAST GPS` during gaps and after the last fix. Held markers are amber.
- Speed and elevation charts share the clip's elapsed-time axis. A white cursor marks the current video time. Dimmer straight lines connect the readings on either side of a GPS gap. 2D elevation readings also appear dimmer. On narrow videos the charts sit above the route.
- The **Current Speed** and **Current Elevation** readouts hold their latest readings during GPS gaps and show `LAST GPS`. They display `WAITING` before their first reading and `NO DATA` if that measurement is absent for the entire clip.
- The Date & Time panel sits beside Current Speed and Current Elevation. It shows the recording date and time in UTC, along with latitude and longitude. `GPS UTC` comes from the embedded telemetry. `MP4 UTC` uses the file's creation-time tag as a fallback. The clock advances with the video. The coordinates show `FIRST GPS` or `LAST GPS` whenever they display a held position.
- Until a full altitude reading is available, camera-reported elevations from 2D fixes are marked `2D GPS`, or `LAST 2D` when held during a gap. The altitude reference can vary by camera and recording.
- The command exits without rendering when the clip has no usable position samples. Rerender from the original GoPro MP4 to apply these overlay changes to an existing video.
- The output keeps the source dimensions, frame timestamps, and orientation. Video is re-encoded as H.264 for 8-bit SDR or HEVC for 10-bit SDR. Standard renders copy AAC audio and encode other primary audio as AAC. Music renders encode the soundtrack as stereo AAC.
- The CLI processes one normal-speed clip per run. HDR, TimeWarp/time-lapse, external GPX/FIT, and chapter joining are outside this release.

## Tests

Run `npm test` from the project folder. If PowerShell blocks `npm.ps1`, run `npm.cmd test`. For an input to try with the CLI, the GoPro GPMF repository provides `Fusion.mp4` and `hero5.mp4`. [GoPro sample clips](https://github.com/gopro/gpmf-parser/tree/main/samples)
