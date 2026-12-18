# Cat-Printer

Open-source web app, standalone PWA, native Android APK, and Python/Bleak server for Bluetooth LE thermal “Cat Printers” (`0x51 0x78` protocol).

**Live PWA:** [https://tiskarna.vojtykanus.hair](https://tiskarna.vojtykanus.hair)

## Supported Models

`SC03h`, `GB01`, `GB02`, `GB03`, `GT01`, `MX05`, `MX06`, `MX08`, `MX09`, `MX10`, `MX11`, `PD01`, `YT01`, `MXTP`

Other compatible BLE thermal printers can be tested via **Settings → Test Unknown Device**.

## Features

- **Printing & Image Editing**
  - Dithering modes: Picture (Floyd-Steinberg), Pattern (Halftone), Text (Threshold)
  - Brightness, contrast, invert, rotation, alignment, and non-cropping width/height stretch (up to 800%)
  - Multiple copies, automatic trimming of trailing blank white rows, and paper feed / retract controls
  - Thermal strength (`energy`) and motor speed (`4–48`) with quick presets (`Turbo (4)`, `Loud (8)`, `Fast (14)`, `Normal (20)`, `Dark (36)`)
  - Image vs. Text drawing mode (`0xbe`)
- **Noise & Audio Tab**
  - Stepper-motor noise patterns (Buzz, Siren, Rattle, Melody) with `energy = 0` and optional paper oscillation so paper stays in place
  - Browser-side MP3/WAV/OGG melody extraction (FFT harmonic salience + Viterbi tracking), waveform range selection, PC 8-bit preview, and calibration scale
- **Three Ways to Connect**
  - **Standalone PWA (Web Bluetooth):** runs directly in Chrome / Brave / Edge over HTTPS with offline caching (`www/sw.js`)
  - **Native Android APK (`android/`):** offline WebView + native Kotlin `BluetoothGatt` driver (recommended for Android / Pixel devices, works without Chrome Web Bluetooth)
  - **Local Python Backend (`server.py` / `printer.py`):** connects via `bleak` on Linux, macOS, and Windows
- **Languages:** English (`en-US`) and Czech (`cs-CZ`), light/dark theme, live in-app BLE log and diagnostics

## Usage

### 1. Web App / PWA (No Install Required)

Open [https://tiskarna.vojtykanus.hair](https://tiskarna.vojtykanus.hair) in **Chrome**, **Brave**, or **Edge**, click **Connect BT**, and pick your printer. You can install it to your home screen / desktop as an offline PWA.

### 2. Native Android APK

Download the latest `Cat-Printer-debug-apk` artifact from GitHub Actions (`Build Cat-Printer Android APK`), or build it locally:

```bash
cd android
ANDROID_HOME=/opt/android-sdk ./gradlew assembleDebug
```

Output APK: `android/app/build/outputs/apk/debug/app-debug.apk`

To build and install directly to a connected device over USB:

```bash
cd android
ANDROID_HOME=/opt/android-sdk ./gradlew installDebug
```

> The Gradle build automatically syncs the latest files from `www/` into the APK assets before compiling.

### 3. Local Python Server & CLI

Requires Python 3 and [`bleak`](https://bleak.readthedocs.io/) (see `requirements.txt`):

```bash
# Run web UI on http://127.0.0.1:8095
uv run server.py

# Expose to LAN (e.g. control from a phone on the same Wi-Fi)
uv run server.py -a

# CLI printing
uv run printer.py --help
```

Optional environment variables for `server.py` / `printer.py`:
- `CAT_PRINTER_MTU` — BLE write chunk size in bytes (default `180`)
- `CAT_PRINTER_DELAY` — delay between BLE write chunks in seconds (default `0.012`)

#### Linux BlueZ Note (`SC03h` / `br-connection-refused`)

Some `SC03h` printers advertise a BR/EDR flag (`0x0a`), causing BlueZ in dual-mode to fail with `br-connection-refused`. Temporarily switching the adapter to BLE-only fixes both `server.py` and desktop Chrome Web Bluetooth:

```bash
# Switch to BLE-only for printing
sudo btmgmt power off && sleep 1 && sudo btmgmt bredr off && sudo btmgmt le on && sudo btmgmt power on

# Restore normal Bluetooth (headphones, speakers, etc.)
sudo btmgmt power off && sleep 1 && sudo btmgmt bredr on && sudo btmgmt le on && sudo btmgmt power on
```

## Project Structure

```text
www/                  Static frontend & PWA (HTML/CSS/JS, Web Bluetooth + native APK bridge, Web Audio engine, EN/CZ i18n)
android/              Native Android Gradle/Kotlin WebView + BluetoothGatt wrapper
printer.py            Python BLE printer driver & CLI (bleak)
server.py             Local HTTP API server for the web UI
printer_lib/          Protocol commander, model definitions, i18n, and text renderer
.github/workflows/    GitHub Pages PWA deploy (pages.yml) & Android APK build (android-apk.yml)
```

## License & Credits

Based on [NaitLee/Cat-Printer](https://github.com/NaitLee/Cat-Printer) (Copyright © 2021–2024 NaitLee Soft).

Licensed under the **GNU General Public License v3.0 or later** (`GPL-3.0-or-later`) — see [LICENSE](LICENSE) and [www/jslicense.html](www/jslicense.html).
