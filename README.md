# **Easy Device Integration (EDI) for Videogames**

Easy Device Integration (EDI) is a Windows application developed in C# that synchronizes game events with interactive sex toys. Running as a standalone program, it can be controlled through a REST API from any game. Its modular and simple architecture makes it a powerful, flexible, and easy-to-integrate tool for any game.

EDI operates as an independent service that:
- Runs as a Windows application separate from your game
- Exposes a REST API for complete control of device playback and settings
- Handles all device communication, funscripts and synchronization
- Can be integrated with any game engine or framework that supports HTTP requests

### Download and requirements

Download `Edi.exe` from
[GitHub Releases](https://github.com/NoGRo/Edi/releases/latest) and run it.

The published build requires:

- Windows 10/11 x64 (build 19041 or newer).
- A Bluetooth LE adapter enabled in Windows for local Handy Bluetooth connections.

The executable is self-contained, so users do not need to install .NET separately. Developers who
intentionally make a framework-dependent build can install the
[.NET 8 Desktop Runtime (x64)](https://dotnet.microsoft.com/en-us/download/dotnet/8.0/runtime?cid=getdotnetcore&runtime=desktop&os=windows&arch=x64)
and the
[ASP.NET Core Runtime 8 (x64)](https://dotnet.microsoft.com/en-us/download/dotnet/8.0/runtime?cid=getdotnetcore&runtime=aspnetcore&os=windows&arch=x64).

---

### Why Use EDI?

- Compatible with Buttplug.io, Lovense, OSR (including UDP), eStim via mp3 file, Handy, AutoBlow, and more.
- SOLID architecture decoupled from the game engine.
- Simple HTTP API control (`Play`, `Stop`, `Pause`, etc.).
- Expandable galleries synced to a single video.
- Multi-device, multi-axis support, and customizable variants.
- Smooth and synchronized funscript playback within your game.
- Multi-channel support for independent playback streams.
- Game-specific configuration support.

---



### HTTP API Control
This API lets your game control playback, intensity, and device settings using simple HTTP commands. All endpoints accept both POST and GET requests.

#### Playback

- `POST /Edi/Play/{name}?seek=0`: plays a gallery by name, optionally from a specific point (milliseconds)
- `POST /Edi/Pause?untilResume=true`: pauses device output. With `untilResume=true`, ignores all play commands until Resume in Sync with last received play event
- `POST /Edi/Resume?AtCurrentTime=false`: resumes from pause. With `AtCurrentTime=true`, syncs to current video time.

- `POST /Edi/Intensity/{max}` (0–100%): sets global intensity across devices.

#### Channel Selection
Channels can be specified for any Playback endpoint in two ways:
- Query string parameter: `?Channels=player1` or `?Channels=player1,player2`
- HTTP header: `Channels: player1` or `Channels: player1,player2`
- (no channel specified) affects all channels

#### Devices

- `GET /Devices`: lists connected devices.
- `POST /Devices/{deviceName}/Variant/{variantName}`: assigns a variant to a device. Using `None` stops that device.
- `POST /Devices/{deviceName}/Range/{min}-{max}`: sets device intensity range. If both values are 0, the device is stopped.
- `POST /Devices/{deviceName}/Channel/{channelName}`: assigns a device to a specific channel.
- `POST /Devices/{deviceName}/Offset/{offsetMilliseconds}`: sets the saved
  playback offset for any device that advertises the generic offset capability.

#### Content

- `GET /Edi/Definitions`: returns all available galleries.
- `GET /Edi/Assets`: lists files from the active gallery and the temporary upload set.
  Gallery URLs use `/Edi/Assets/...`; uploaded-file URLs use `/Edi/Upload/...`.
- `POST /Edi/Assets`: accepts a `multipart/form-data` request whose `files` field may contain
  `.funscript`, `.mp3`, `Definitions.csv`, `Definitions_auto.csv`, and
  `BundleDefinition*.txt` files (case-insensitive). Unsupported files are ignored; the request
  returns `400 Bad Request` if it is empty or contains no compatible assets. A successful upload
  stops playback, replaces the complete temporary upload set, rebuilds the gallery definitions
  from it without changing the configured game path, and returns those definitions.
- `PUT /Edi/Assets`: accepts the same multipart asset set, adds it to the existing temporary
  upload set (overwriting only files with the same sanitized name), reloads the repositories,
  and returns the updated definitions without stopping the current playback or changing the
  configured game path.
- `DELETE /Edi/Assets`: stops playback, removes all temporary uploaded assets, reloads with an
  empty upload set, and returns `204 No Content`. It does not delete assets from the configured
  game gallery or change the configured game path.

---

### Gallery Types in EDI

This section describes how EDI handles different types of galleries, which represent key game moments that trigger device actions.

- **Gallery:** main type. Plays immediately with `Play`, used for primary or long scenes.
- **Reaction:** short events or quick responses (e.g., clicks, hits). Plays instantly and then EDI resyncs with the previous gallery.
- **Filler:** plays when no other gallery is active, simulating background or passive motion.

All types support the `loop` property as `true` or `false`.

---

### Key Integration Features

#### Gallery Definition

- Galleries are defined using a `Definitions.csv` file, chapters in OFS, or can be auto-generated as `Definitions_auto.csv` based on filenames.
- Auto-generation can be enabled in the config file (`EdiConfig.json` ).
- Supported types: `gallery`, `reaction`, `filler`.
- If no type or loop is specified, EDI assumes `gallery` with `loop = true`.
- You can also define gallery types using tags in the file name to avoid editing the CSV manually.

##### Chapters or Filename Tag Examples:

- `filler_3[filler].funscript` → type `filler`, loop `true`
- `golpe_critico[reaction][nonLoop].funscript` → type `reaction`, loop `false`
- `go_home[filler][nonLoop]` → chapter of type `filler`, loop `false`

Tags can be placed in any order and override default behavior.

#### Gallery Variants

Variants allow for different versions of the same gallery to accommodate different devices, connection types, or gameplay preferences:

##### Device-Specific Variants
- `vibrator`: Optimized for vibration-based devices
- `linear`: For linear motion devices
- `simple`: Basic motion patterns, lower resource usage
- `detailed`: Complex patterns with fine-grained control

##### Intensity or Body part Variants
- `easy`: Gentler patterns for casual play
- `hard`: More intense patterns for experienced users
- `penis`: For devices targeting penile stimulation
- `anal`: For devices targeting anal stimulation

Variants can be defined in two ways:
- In the filename: `enemy_attack2.intense.funscript`
- In the containing folder: `intense/enemy_attack2.funscript`

Multiple variants can be combined:
- `enemy_attack2.anal-vibrator.funscript` → variant for buttplug vibration devices
- `enemy_attack2.easy-lineal.funscript` → easy variant for Stroker

This flexible variant system allows you to:
- Optimize performance based on connection type
- Balance detail vs response time
- Provide different intensity levels for player preferences
- Target specific body parts and device types

#### Multi-Axis Support

EDI allows full use of multi-axis or multi-motor devices via naming conventions in funscript files.

- Axes are declared in the filename: `.linear`, `.twist`, `.roll`, `.vibrate`, etc.
- EDI auto-detects and applies these axes for compatible devices like OSR.

##### Examples:

- `ataque_fuerte.intense.linear.funscript` → variant `intense`, axis `linear`
- `ataque_fuerte.intense.twist.funscript` → axis `twist`

##### DG-Lab PowerBox 2.0 axes

EDI exposes the PowerBox outputs as two independent devices, suffixed `A` and
`B`. A normal funscript maps movement speed to pulse frequency. For explicit
control, use the three reserved axes:

- `scene.frequency.funscript`: pulse frequency within the configured Hz range.
- `scene.volume.funscript`: exact output power within the channel's calibrated
  0-2047 range.
- `scene.pulsewidth.funscript`: pulse width from zero to the configured safe
  maximum.

Each output must be calibrated separately for the current electrodes and
placement. New channels start with a zero power range and cannot energize until
configured.

##### Native Lovense Bluetooth (Windows x64)

Enable **Lovense → Detect BLE** in Connection Settings and select **Reconnect Devices**. EDI includes the [official Lovense Windows BLE DLL](https://developer.lovense.com/docs/game-engine-plugins/windows_ble), version 1.2, and the manufacturer's capability catalog, version 1.6. Power on the toys and close other applications using their Bluetooth connections before discovering them.

Supported functions come from the vendor's device catalog. Independent vibration motors (such as Gemini's two motors) appear as separate EDI devices with their own variants, channels and ranges. Vibration, suction and rotation prefer their corresponding funscript axes. A default-axis funscript can drive any of these functions.

Solace Pro follows timed funscripts by streaming interpolated positions within the configured range. Each seek starts at the corresponding position in the script. The original Solace approximates strokes with its speed and three depth settings. EDI derives the depth from the travel between reversals and the speed from the duration of that movement. Its hardware controls the direction and phase. Other thrusting toys use the script's movement speed where the SDK exposes speed control.

The `Lovense` section of `UserConfig.json` controls discovery and reconnection (`Enabled`, `DiscoverySeconds`, `ReconnectSeconds`). `CommandIntervalMilliseconds` defaults to 60 for scalar functions, and `PositionCommandIntervalMilliseconds` defaults to 100 for position control. Discovery and SDK notifications are reported in the existing EDI log.

To update the SDK and capability catalog from Lovense, run `./scripts/Update-LovenseSdk.ps1` from the repository root and rebuild EDI.

---
### Multi-Channel System (Beta)

EDI now supports multiple independent playback channels, allowing different device groups to operate independently:

- Configure channels in `EdiConfig.json`: `UseChannels": true, "Channels": ["player1", "player2"]`
- Assign devices to specific channels
- Each channel works as an independent EDI playback: gallery, filler, reaction
- Control independently via API endpoints with channel parameter
- Default behavior (no channel specified) affects all channels

---
### Bundle Management for Handy and AutoBlow

EDI groups all galleries into bundles for efficient loading into devices like Handy and AutoBlow.

- Bundles reduce latency by grouping related galleries.
- Defined in `BundleDefinition.txt` (or `BundleDefinition.{variant}.txt`) alongside the gallery assets.
- The `default` bundle contains all galleries not explicitly grouped.
- When a gallery from another bundle is needed, EDI uploads that bundle dynamically.
- A gallery can be in multiple bundles (useful for `filler` or `reaction`).
- If a bundle exceeds 1MB, split it into smaller ones.

Example:
```
-Intro
intro1
intro2

-Missions
attack1
attack2
reaction_click
```

---

### Configuration File (`EdiConfig.json`)

#### `Gallery` Section

- `GalleryPath`: folder path containing funscripts.
- `GenerateDefinitionFromChapters`: `true` to generate `Definitions.csv` from chapters.
- `GenerateChaptersFromDefinition`: generates chapters from `Definitions.csv`.

#### `GalleryBundler` Section

- `BundlePerGallery`: when `true`, creates one bundle per gallery containing all its variants (including `default`). Takes precedence over `BundleDefinition*.txt` and implies `DisableBundler` for existing on-demand device loading. Gallery reloads regenerate these bundles and remove obsolete files; content changes update the bundle identifier so devices upload the new script on playback. Missing variants fall back to `default`. Defaults to `false`.

This section controls auto-repeat and timing between galleries. All values are in milliseconds.

- `MinRepeatDuration`: minimum time before a command is resent to the device (e.g., Handy) during loop (increases bundle size).
- `RepeatDuration`: extra duration to offset lag between commands (increases bundle size).
- `SpacerDuration`: pause between one gallery ending and the next starting (does NOT increase bundle size).

#### `Edi` Section

- Toggle active gallery types: `Filler`, `Gallery`, `Reactive`
- `ExecuteOnReady`: game executable or URL. Relative executable paths are resolved from the
  folder containing that game's `EdiConfig.json`.
- `AutoLaunch`: automatically launches `ExecuteOnReady` when a device is ready. Defaults to
  `false`, so each game must first be launched manually or explicitly opted into auto launch.
  Core checks readiness after its API starts, launches once per game selection and retries
  failed shell launches while ready. HTTP/HTTPS URLs open in the default browser;
  the WPF launch button uses the same Core mechanism. Upload reloads do not relaunch.
- `UseHttps`, `UseLogs`: debugging and security options.

#### `Devices` Section

- Devices are configured individually by name.
- You can assign a `Variant`, and define `Min` and `Max` intensity.

### Configuration System

EDI uses a layered configuration system to manage settings at different levels:

#### Main Configuration Files

- `EdiConfig.json`: Main configuration file for game-specific settings
  - Gallery and device settings
  - Channel configuration
  - Game selection
  - AI features configuration (Beta)
- `UserConfig.json`: User-specific preferences (located in AppData)
  - Personal device settings (keys, ports, ranges, Selected Games)
  - Interface preferences (e.g., "Always on top" window setting)

---


### Graphical Interface (EDI Launcher)

![EDI Launcher Interface](https://raw.githubusercontent.com/NoGRo/Edi/master/Edi.Wpf/screen.png)

EDI includes a user-friendly GUI to manage essential functions easily.

- Select Game by EdiConfig.json or Definitions.csv.
- Select connected devices and assign variants.
- Open the settings button for any device to edit its non-crossing minimum and
  maximum intensity handles. Devices with additional capabilities expose their
  extra controls in the same window.
- Toggle active gallery types: Gallery, Filler, Reaction.
- Adjust intensity with slider.
- Manual playback controls.
- Live preview of device response, useful for testing without hardware.
- Link to API Swagger for testing and debugging.

### Device Control Model in EDI

All interaction with devices in EDI is handled through pre-written galleries. When a command is sent to a device, it's almost always the name of a gallery, such as `sex_scene_mari-1` , `final_boss_fight-3` , or `filler-5` . Each device implementation within EDI knows how to retrieve and play that gallery.

Raw device commands like `vibrate` or `linear movement` are isolated inside the device implementation. The game never needs to issue low-level commands—just the gallery name.

This architecture makes the control layer entirely independent from the game itself. For example, one can add a full set of galleries in a `FullGalleries.mp3` file to support an eStim device without touching the integration or modifying any code.

he same principle allows adding future devices (e.g., a brainwave stimulator) by simply preparing galleries and placing files in the folder—no code changes needed.

EDI also solves common funscript playback issues like overly persistent strokes or inconsistent behavior across devices. Since devices all use the same unified player, improvements benefit all integrations automatically.

Limitation: EDI cannot play dynamic content. Everything must be pre-scripted. However, this can be worked around by preparing multiple gallery variants with varying intensities, such as:

* Lori_Attack-level-1
* Lori_Attack-level-2
* Lori_Attack-level-3

### Static EDI Player

The browser player is an [independent repository](https://github.com/NoGRo/Edi.Player),
including the VR player from
`VrFirstTest`. Check out `Edi.Player` beside this EDI repository (`../Edi.Player`).
Select that folder as a game in WPF and open `http://127.0.0.1:5000/`.
The embedded API serves the selected folder as a static website; `Edi.Mvc` is no
longer required. Game assets under `/Edi/Assets/` and temporary files under
`/Edi/Upload/` remain accessible together after uploads. Upload operations still
replace/reload the active playback repositories without changing the selected
site folder. See `../Edi.Player/README.md` for testing and VR requirements.
