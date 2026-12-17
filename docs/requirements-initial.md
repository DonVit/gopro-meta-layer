# gopro-meta-layer requirements

Draft v0.1

## Goal

Build a Node.js command-line application that reads a GoPro MP4 and produces a separate MP4 of the same footage with a synchronized, visible overlay for ground speed, elevation, and route. The output plays in an ordinary video player. The original file stays untouched.

## First release

| Area | Requirement |
| --- | --- |
| Platform | Windows PowerShell is the first supported environment. Run locally with Node.js and documented FFmpeg and FFprobe prerequisites. Rendering works offline after installation. |
| Input | Accept one original GoPro `.MP4` per invocation, including quoted absolute or relative Windows paths with spaces. Target standard-speed H.264 and HEVC recordings with embedded GoPro GPS telemetry. Each GoPro chapter can be processed as a separate clip. |
| Telemetry | Read timestamped position, altitude, and 2D ground speed from embedded GoPro GPMF telemetry. Target GPS5 and GPS9 and use a single consistent track when both are present. Validate position and fix quality where the format provides it. |
| Speed | Show GPS ground speed as a whole number with its unit. Default to `km/h`. A valid stationary reading displays `0`. |
| Elevation | Show GPS altitude as a whole number with its unit. Default to metres. Use the camera-reported altitude reference and document it when known. |
| Route | Draw the clip’s GPS path in a fixed-scale, north-up inset. Show the entire valid route in a muted color, highlight the part already travelled, and move a marker with the current position. The inset requires no map tiles or API key. A stationary clip can display a point. |
| Layout | Place speed and elevation in a compact translucent panel at the lower left and the route at the lower right. Keep values readable on light and dark footage, scale to the frame, and leave the centre clear. |
| Output | Burn the overlay into a new MP4. Preserve displayed dimensions, aspect ratio, orientation, frame timing, and audio synchronization. Preserve the primary audio track, copying it when compatible. Clips without audio stay silent. Re-encode the video at a quality suitable for playback and sharing. |

The reference project’s dashboard and map examples are visual references for the widgets. [GoPro Dashboard Overlay examples](https://github.com/time4tea/gopro-dashboard-overlay#examples). GoPro documents the GPS5 and GPS9 fields in its [GPMF parser reference](https://github.com/gopro/gpmf-parser#hero11-changes-otherwise-supports-all-hero10-metadata).

## CLI

Proposed PowerShell invocation:

```powershell
gopro-meta-layer "C:\tmp\100GOPRO\GH011667.MP4"
gopro-meta-layer "C:\tmp\100GOPRO\GH011667.MP4" --output "C:\tmp\GoPro exports\GH011667-overlay.mp4" --units metric
```

| Argument | Behavior |
| --- | --- |
| `<input.mp4>` | Required source path. |
| `--output <path>` | Defaults to `<input-stem>-overlay.mp4` alongside the source. |
| `--units metric\|imperial` | Metric shows `km/h` and `m`. Imperial shows `mph` and `ft`. Metric is the default. |
| `--force` | Allows replacing a separate, existing output after a successful render. The source is protected even with this option. |
| `--help` | Shows usage, defaults, and prerequisites. |

Report render progress in the terminal and print the output path on success. Use exit code `0` on success and a nonzero code on failure, with a clear message for unreadable input, unsupported media, missing prerequisites, unusable GPS, or a failed write. Cancel cleanly with Ctrl+C. Publish the final output only after a successful render and clean up partial files after a handled failure or cancellation.

## Synchronization and GPS gaps

- Align telemetry and video on the MP4 media timeline. Select readings from each displayed frame’s presentation time and account for stream offsets.
- Interpolate between nearby valid samples. Use a proposed maximum gap of two seconds and validate it with real footage. Show `—` for unavailable readings and hide the current-position marker before the first fix, after the last fix, and during longer gaps. Keep the route segments visible with breaks across long gaps.
- If the clip has no usable position samples, exit with a message that identifies missing or unusable GPS before starting the render. If an individual metric is unavailable while location remains valid, render with that metric marked `—`.
- Handle ordinary multi-minute clips without loading the entire video or all rendered frames into memory.

## Acceptance checks

| Check | Passing result |
| --- | --- |
| Windows workflow | A run on the original `GH011667.MP4` or another original GoPro file with valid GPS produces a playable MP4 at the expected path. A path containing spaces works. The source remains unchanged. |
| Overlay values | With known telemetry, `12.5 m/s` displays as `45 km/h` or `28 mph`, and `100 m` displays as `100 m` or `328 ft`. A valid zero stays visible. |
| Sync and route | In a fixture with known presentation timestamps, the overlay matches the expected readings and marker position at sampled frames near the start and end of the clip. A measurable audio cue retains its offset relative to the video within one source frame. |
| Footage | Output matches source dimensions, displayed orientation, and frame cadence, with video duration within one source frame. Visually check that each widget is readable and stays inside the frame on representative 1080p and 4K clips. |
| GPS gaps | A clip with an initial period without a fix and a later gap shows unavailable readings and no marker during both periods. The route breaks across the gap and resumes at the next valid position. |
| Failure protection | A clip with no usable GPS exits nonzero before creating the output. An existing output is protected unless `--force` is supplied. A failed or cancelled render leaves the source and any previous output intact. |

## Decisions to confirm

1. **Route appearance.** The draft assumes the path line and moving dot are enough for v1. A street or terrain background would add map data and a provider or offline tile source.
2. **GPS fallback.** The draft requires usable embedded GPS. Add GPX input and a way to synchronize it with the footage if clips without camera GPS need to work in v1.
3. **Sample compatibility.** Inspect the original `GH011667.MP4` to confirm codec, recording mode, orientation, colour format, and GPS availability. The Windows path serves as the CLI example and the file has not been inspected in this workspace.

Folder batch processing, joining GoPro chapters, custom dashboard layouts, and TimeWarp or time-lapse handling are candidates for later releases.
