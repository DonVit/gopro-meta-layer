# gopro-meta-layer requirements

Release v0.1.9

Read one original GoPro MP4 and produce a separate playable MP4 with a GPS dashboard synchronized to the footage. The [initial requirements](requirements-initial.md) record the first draft. See the [README](../README.md) for installation, commands, troubleshooting, and examples.

## Input and processing

| Area | Requirement |
| --- | --- |
| Setup | Run from Windows PowerShell with Node.js 22 or newer and FFmpeg 7 or newer. Include FFprobe and the `ass` filter, `libx264`, and the encoders and filters needed for the selected features. The CLI runs directly from the extracted project. |
| Input | Accept one normal-speed original GoPro MP4 with H.264 or HEVC SDR video and usable embedded GPS5 or GPS9 telemetry. Accept absolute or relative paths, including paths with spaces. Process GoPro chapters as individual clips. |
| Telemetry | Read position, camera-reported elevation, ground speed, and available GPS time from the MP4's GPMF data. Choose a consistent GPS stream using its usable coverage. Respect fix quality and align the dashboard with the video timeline. |
| GPS continuity | Interpolate among nearby usable samples within a two-second window. An invalid fix or a gap greater than two seconds splits the recorded path into segments. Maintain the display behavior below across each gap. |
| Output | Write a separate MP4 with the source dimensions, display orientation, aspect ratio, and frame timing. Encode 8-bit SDR as H.264 and 10-bit SDR as HEVC. |
| Audio | Standard renders copy the primary AAC track or encode other primary audio as AAC. Silent clips render silently by default. With background music enabled, encode the generated soundtrack or its mix with the primary audio as stereo AAC. Preserve camera audio timing in the mix. |
| File handling | Report progress and the final output path. Protect the original and reject an existing output unless `--force` is supplied. Publish the output after a successful render and clean up the temporary workspace on a handled failure or cancellation. Report invalid inputs, missing tools, unusable GPS, and failed renders with a nonzero exit status. |

## Dashboard

| Widget | Requirement |
| --- | --- |
| Current speed and elevation | Show whole-number readings in `km/h` and metres by default or `mph` and feet in imperial mode. Display a valid zero as zero. Show `WAITING` before the first reading, `LAST GPS` while holding a reading, and `NO DATA` when a metric is unavailable throughout the clip. Label elevation from a 2D fix as `2D GPS` or `LAST 2D` until a fuller reading is available. |
| Date, time, and position | Show the recording date and advancing time in UTC, labelled `GPS UTC` when derived from telemetry or `MP4 UTC` when derived from the MP4 creation-time tag. Show `TIME UNAVAILABLE` without either source. Display latitude and longitude to five decimal places with hemisphere letters. Place Current Speed immediately beside Date & Time, with Current Elevation below Current Speed. |
| Route | Draw a fixed, north-up outline of the clip's GPS path. Join fixes across gaps with straight lines and highlight recorded portions as the clip advances. The position marker has a high-contrast ring and stays visible throughout clips with a usable fix. Show the first known position as `FIRST GPS` before the first fix. Show the latest known position as `LAST GPS` in gaps and after the final fix. Both held states are amber. The coordinate readout follows the same held-position states. |
| Speed and elevation charts | Use the full clip's elapsed time on both charts and move a cursor as the video plays. Draw muted straight lines between readings on either side of a GPS gap and show 2D elevation as a dimmer trace. Use the selected metric or imperial units. |
| Optional terrain map | With `--terrain-map`, add a translucent OpenTopoMap basemap with a north-up Web Mercator view framed around the route. Show the position marker and its held states. Place the terrain map at the far left and above the readouts on narrow clips. Credit the map and data providers on the render. |
| Layout | Use translucent panels and fit the widgets inside the frame. Place the charts alongside or above the route according to available width. Keep Date & Time and Current Speed side by side on landscape and portrait footage. |

The standard dashboard and music work offline. Enabling the terrain map fetches tiles for the displayed area from OpenTopoMap. The clip and GPS processing stay local.

## Command options

```powershell
node .\src\cli.js "C:\tmp\100GOPRO\GH011667.MP4" --terrain-map --music rock -o "C:\tmp\100GOPRO\GH011667-rock.mp4"
```

| Option | Requirement |
| --- | --- |
| `-o`, `--output <path>` | Write to an existing output directory. Default to `<input-stem>-overlay.mp4` beside the source. |
| `--units <metric\|imperial>` | Select the units for numeric readouts and charts. Default to metric. |
| `--terrain-map` | Enable online terrain tiles. Report a tile retrieval error if the map cannot be prepared. |
| `--music <style>` | Generate an instrumental from `rock`, `electronic`, `hip-hop`, or `ambient`. Loop the track to fit the clip, fade it in and out, and mix it below the camera audio when a primary track is present. |
| `--ffprobe <path>`, `--ffmpeg <path>` | Select explicit executable paths. Report the requested executable and operating-system error on launch failure. |
| `--force` | Replace a separate existing output after a successful render. |
| `-h`, `--help` | Show command syntax and options. |

## Checks for release v0.1.9

| Check | Passing result |
| --- | --- |
| Input and output | A supported clip with a usable GPS fix produces a playable MP4. A source path with spaces works. Full-frame dimensions, displayed orientation, video timestamps, and camera audio alignment match the input. |
| Known readings | A ground speed of `12.5 m/s` displays as `45 km/h` or `28 mph`. An altitude of `100 m` displays as `100 m` or `328 ft`. |
| GPS gaps | Before the first fix and across a later outage, both maps and the coordinate readout show the appropriate held-position label. The route and chart lines remain connected, and the UTC clock continues. |
| Layout | Sample landscape and portrait renders show the clock beside Current Speed, with the terrain and chart panels clear of adjacent widgets. |
| Music | Each style generates a distinct stereo track. A clip beyond the loop length carries music through to the fade-out. A mix with delayed camera audio retains its alignment and video frame timestamps. |
| Failures | A clip without usable GPS or an unavailable requested dependency exits with an actionable message. A failed or cancelled render leaves an existing output intact. |
| Documentation | Include Windows setup and dependency links, CLI flags and styles, the before/after screenshots, the 12-second rock demo, and the linked YouTube example. |

Representative renders used public GoPro samples and simulated GPS fixtures. The Windows example paths are for local use. Follow-up candidates include batch rendering, chapter joining, custom layouts, external GPX/FIT, HDR, and TimeWarp or time-lapse support.
