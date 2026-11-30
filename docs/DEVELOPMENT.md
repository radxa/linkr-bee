# Linkr Bee development guide

> [Project overview](../README.md) | [User guide](USAGE.md) | [Documentation](README.md) | [中文开发指南](DEVELOPMENT.zh-CN.md) | [BLE accessory API guide (Chinese)](LINKR_BLE_API.zh-CN.md)

This guide covers firmware builds, flashing, UART integration, control commands,
test modes, client tooling, protocols, and Kconfig options.

See [Multi-client serial sessions](MULTI_CLIENT.md) for connection capacity,
single-writer ownership and the deferred Linkr integration boundary.

Zephyr application for an ESP32-C3/C5/WROOM BLE serial bridge. The first milestone is a
plain Bluetooth LE UART window:

- BLE peripheral advertising as `Linkr Bee XXXX`, where `XXXX` is the last
  four hex digits of the hardware MAC (all boards; `@n` can replace it)
- Nordic UART Service compatible UUIDs
- BLE RX characteristic writes are forwarded to the selected UART
- UART RX bytes are forwarded through BLE TX notifications

The Linkr product integrates this accessory through the API guide above; this
repository owns the accessory firmware and reference clients.

---

## Table of Contents

- [Quick Start](#quick-start)
- [Supported Environment](#supported-environment)
- [Build](#build)
  - [GitHub Actions Build](#github-actions-build)
- [UART Selection](#uart-selection)
- [SBC UART Settings](#sbc-uart-settings)
  - [On-demand UART Autobaud (ESP32-WROOM)](#on-demand-uart-autobaud-esp32-wroom)
- [WiFi and WebDAV Log Upload](#wifi-and-webdav-log-upload)
  - [UART over WebSocket (LAN Bridge)](#uart-over-websocket-lan-bridge)
  - [Pairing GPIO, Persistence, and Factory Reset](#pairing-gpio-persistence-and-factory-reset)
- [Control Commands Reference](#control-commands-reference)
- [Test Options](#test-options)
- [BLE Protocol](#ble-protocol)
- [BLE Terminal](#ble-terminal)
  - [C Terminal for Linux or Linkr Buildroot](#c-terminal-for-linux-or-linkr-buildroot)
  - [Shell completion](#shell-completion)
- [Web Bluetooth Terminal](#web-bluetooth-terminal)
- [Mobile Apps](#mobile-apps)
- [Watchdog and fault recovery](#watchdog-and-fault-recovery)
- [Validation Status](#validation-status)
- [Configuration Reference](#configuration-reference)

---

## Quick Start

Set up the workspace once, then build, flash and connect:

```sh
# 0. Prerequisites: Python 3, git, cmake and ninja, plus west
python3 -m pip install --user west

# 1. Create the workspace once; the manifest names the app checkout `linkr-bee`
mkdir linkr-workspace && cd linkr-workspace
west init -m https://github.com/radxa/linkr-bee.git --mr main
west update            # Zephyr v4.5.0, hal_espressif, mbedtls, tf-psa-crypto, hostap
python3 -m pip install -r zephyr/scripts/requirements.txt

# 2. Zephyr SDK 1.0.1 with the RISC-V and Xtensa toolchains this repo builds with
west sdk install -t riscv64-zephyr-elf -t xtensa-espressif_esp32_zephyr-elf

# 3. Build the application directory for ESP32-C3 Super Mini (default WiFi + BLE).
#    `west build -b <board> linkr-bee` from the workspace root is equivalent.
cd linkr-bee
west build -b esp32c3_supermini .

# 4. Flash to device
west flash

# 5. Connect via Python terminal
python3 tools/linkr_ble_terminal.py

# 6. Or serve Web terminal locally
tools/serve_web.sh  # Open http://127.0.0.1:8765/
```

> **Note**: Requires Zephyr v4.5.0 west workspace with the Espressif HAL blobs
> from `west.yml`. See [Build](#build) for details, the SDK alternative and the
> other boards.

## Supported environment

- Firmware: ESP32-C3 DevKitM, DevKitC, Super Mini, and ESP32-C5 DevKitC
- Zephyr: **v4.5.0**
- Zephyr SDK: **1.0.1** (the toolchain has its own version; 4.5.0 is the RTOS)
- Build host: Python **3.12+**, CMake **3.28+**
- One firmware source tree with BLE UART bridge, WiFi station control,
  anonymous HTTP WebDAV log upload, and UART-over-WebSocket LAN access.
  WebDAV is enabled in the default C3/C5 builds; the ESP32-WROOM build disables
  it for DRAM (`CONFIG_LINKR_BLE_BRIDGE_WEBDAV=n`), and the host reports the
  device's refusal on that board instead of hiding the command.

## Build

### Updating an existing workspace

After updating this application, run these commands from the west workspace root:

```sh
west update
python3 -m pip install -r zephyr/scripts/requirements.txt
west blobs fetch hal_espressif
west build -p always -b linkr_bee_x1_0 linkr-bee
```

Choose the board target below for other hardware. Recreate the build directory
with `-p always` when moving from 4.4.1. Zephyr 4.5.0 still selects SDK 1.0.1.
The migration updates manual DHCP control to `CONFIG_WIFI_STA_AUTO_DHCPV4=n`,
installs the encryption-event ordering callback in the common HCI driver data,
and uses `ring_buf_consume()` to discard queued WebSocket bytes. The Bee X1.0
board selects the plain ESP32-C3 SoC and declares its 4 MB flash explicitly.

Zephyr 4.5 increases RF and network SRAM use. The default profiles retain the
existing services and client limits with smaller bounded queues:

| Target | 4.5 memory budget |
| --- | --- |
| C3 / Bee X1.0 | 8 dynamic WiFi RX/TX buffers, 40 KiB WiFi heap reservation, 8 chunks per BLE peer, 4 KiB deferred logs, 4 KiB HTTP/system/connect stacks |
| C5 | 6 dynamic WiFi RX/TX buffers, 36 KiB WiFi and 44000 B Bluetooth heap reservations, 12 MSYS-2 blocks, 8 controller ACL buffers of 255 bytes, 20 network buffers and 10 packet descriptors per direction |
| WROOM | Existing 52000 B system heap, 4 KiB UART capture, 4 chunks per BLE peer, 1 KiB LAN rings, 4 KiB HTTP and 3 KiB LAN client stacks |
| YD-ESP32-S3 (default) | No PSRAM assumption: 8 KiB UART capture, 8-chunk BLE peer queues, 32 network buffers per direction, 4 KiB HTTP stack |
| YD-ESP32-S3 N16R8 | 7.68 MiB PSRAM heap; 128 KiB log ring, 64 KiB WebDAV chunk, 64-deep BLE peer queues and 2 × 32 KiB LAN rings in PSRAM; 24 KiB UART capture and the WiFi pools in DRAM; 5 KiB HTTP/connect/mgmt stacks |

![VCC-GND YD-ESP32-S3 (N16R8)](../boards/esp32s3_devkitc_esp32s3_procpu.png)

The VCC-GND YD-ESP32-S3 V1.4 bench build uses UART1 for the target console.
Connect GPIO17 (Bee TX) to the target's RX, GPIO18 (Bee RX) to its TX, and
connect both grounds. Use 3.3 V UART levels. Zephyr logs use the native USB
Serial/JTAG port on GPIO19/20. The ROM boot log, CH343P, and the board's
two TX/RX indicators use UART0 on GPIO43/44. With the default wiring, a Bee
reset leaves the target's serial input quiet.

The V1.4 schematic identifies U1 as an XL-5050RGBC-WS2812B, a 24-bit GRB
pixel on GPIO48. Check the RGB solder link if the pixel stays dark.
The S3 enables `CONFIG_LINKR_BLE_BRIDGE_RGB_LAN_STATUS` at 30% brightness.
The pixel shows idle white, a bare
WiFi association amber, a BLE client blue, a LAN WebSocket client green and
an AI session cyan (AI > LAN > BLE > WiFi > idle); `@l` shows a five-second
preview. When the pairing GPIO check is enabled, the same pixel breathes blue
while the authorization window is open (AI > LAN > pairing > BLE > WiFi > idle).
The driver generates the waveform from IRAM.
[V1.4 schematic](https://github.com/vcc-gnd/YD-ESP32-S3/blob/main/5-public-YD-ESP32-S3-Hardware%20info/YD-ESP32-S3-SCH-V1.4.pdf) · [U1 datasheet](https://www.xinglight.cn/uploadfile/202406/4c1ee57988f3bce.pdf)

The default build makes no PSRAM assumption, so it runs on 8 MB-flash modules
with no PSRAM as well as on an N16R8 module (where the PSRAM then stays
unused); a 2 MB N8R2 module also uses this build, because PSRAM mode, size and
heap placement are compile-time values:

```
west build -p always -b esp32s3_devkitc/esp32s3/procpu linkr-bee
```

The N16R8 build adds the 16 MB flash and 8 MB octal PSRAM sizes plus the
enlarged PSRAM-resident buffers:

```
west build -p always -b esp32s3_devkitc/esp32s3/procpu linkr-bee -- \
    -DEXTRA_CONF_FILE=boards/esp32s3_devkitc_esp32s3_procpu_n16r8.conf \
    -DEXTRA_DTC_OVERLAY_FILE=boards/esp32s3_devkitc_esp32s3_procpu_n16r8.overlay
```

Two independent overlays are available for bench hardware. Include the relevant
paths in `EXTRA_DTC_OVERLAY_FILE` and separate multiple paths with semicolons
inside one quoted argument. For N16R8, retain its memory overlay in that list.

- `boards/yd_esp32s3_uart0.overlay` routes bridge traffic through the CH343P and
  the TX/RX indicators. GPIO43 transmits ROM messages at 115200 baud on reset.
  GPIO44 shares the CH343P TX output. Use the CH343P USB port as the serial
  endpoint or keep its transmitter isolated before attaching another TX driver.
- `boards/yd_esp32s3_rgbw.overlay` selects a 32-bit GRBW replacement pixel.
  The three-channel management command drives RGB and leaves W at zero.

Use `xtensa-espressif_esp32s3_zephyr-elf` SDK 1.0.1 for either. This target is
a bench configuration and is not part of the release matrix.

Both board configurations pin the esptool flash size to the size their Devicetree
declares (8 MB for the default build, 16 MB for N16R8), and `tools/verify.sh`
asserts it, so `west flash` needs no `--flash-size` override.

The S3 also raises Zephyr's Bluetooth long-workqueue stack from 1404 to 2048
bytes: `@k?` measured 1200 bytes in use on this controller, leaving almost no
margin. Run `@k?` after the board has carried traffic before resizing anything
else. The measurement came from the N16R8 bench configuration, which is the one
that enables `CONFIG_LINKR_BLE_BRIDGE_STACK_DIAGNOSTICS`; the default S3 build
keeps the command and its stack fill out.

Bee X1.0 additionally uses a 2 KiB main stack and a 1 KiB logging stack. Its
Zephyr 4.5 diagnostic runs measured 1092 B and 732 B respectively during idle,
BLE management/data traffic, WiFi scans and 1500000-baud UART loopback. The
board enables `trng0` and uses the hardware entropy source. Including the
activity-LED bookkeeping and HTTP poll reservation below, the production
image's available libc arena grows from 13536 B to 15456 B. Other boards keep
their existing stack budgets.

RGB activity updates coalesce into one frame when traffic starts and one frame
after 40 ms without traffic. Each received UART chunk extends the deadline
without redrawing the same color or rescheduling work. This avoids repeatedly
occupying the system workqueue for the WS2812 driver's 300 us latch delay.
On Bee X1.0, the same 60-second onboard FIFO loopback generator improved from
89278 B/s to 150034 B/s, receiving all 9002240 bytes without mismatches or RX-ring
loss. The divider reports 1500586 baud for the nominal 1500000, 8N1 setting;
this is a local TX/RX loopback, not an external measurement of the bit clock.
The generator is diagnostic code; production C3 TX still uses `uart_poll_out()`.

Keep the 16 KiB UART ring and eight chunks per BLE peer on Bee X1.0. Continuous
UART input can exceed a host's BLE drain rate: a separate unpaced run counted
9664576 dropped BLE output bytes while UART RX remained intact. Larger buffers
only absorb bursts; sustained lossless traffic requires upstream pacing, flow
control or a transport with sufficient throughput.

The air link is the other half of that budget, and until now every board left it
at the slowest setting: `prj.conf` shipped `CONFIG_BT_GAP_AUTO_UPDATE_CONN_PARAMS=n`,
so the peripheral never asked for an interval and the central's choice stood
(measured 37.5 ms on the ESP32 board), and no board requested a PHY, so every
link ran 1M. A full-screen program is the worst case for that: one redraw is a
burst of a few KB, and a slower interval multiplies the time the 232-byte
output queue stays full. `prj.conf` now asks for 7.5–15 ms (`PREF_MIN/MAX_INT`
6/12 in 1.25 ms units) and `BT_AUTO_PHY_PERIPHERAL_2M`; the 2M request is
guarded by the controller's feature bit, so the BT 4.2 WROOM board keeps 1M.
`boards/esp32_devkitc_esp32_procpu.conf` keeps the original measurement notes
for that interval. The supervision timeout that C5 and X1.0 already set
(`PREF_TIMEOUT=800`) only takes effect now that the request is actually sent.

Compression of the UART stream was considered and rejected for this link: at
115200 the serial line caps the bridge at 11520 B/s (`src/uart_bulk_tx.c`), and
once the interval above is in force the air link carries more than that, so
compressing the bytes cannot raise the ceiling. It would only pay off above
115200 baud, where the UART stops being the limit — LAN (`ws://`) is the better
answer there.

The HTTP/WebSocket bridge defaults `CONFIG_ZVFS_POLL_MAX` to 5. HTTP/1 polling
needs one wakeup eventfd, one listener per service and one event per client
still in HTTP/upgrade processing: two clients and one service need four events.
This budget is separate from the two-object `CONFIG_ZVFS_EVENTFD_MAX` pool.
`ws_bridge.c` checks the HTTP fd capacity at build time, including additional
HTTP/3 listeners/streams, so custom client or service counts must be accompanied
by a sufficient poll budget. Otherwise simultaneous handshakes can make poll
fail with `ENOMEM` and restart the listener, closing pending HTTP connections.
On the 32-bit ESP32 targets, increasing this budget from three to five adds
16 B to the socket-service poll table and two local `k_poll_event` objects
(40 B before stack-frame alignment) per poll call; thread stack sizes stay fixed.

C5 keeps the measured thread stack budgets, WiFi heap and network buffers in
internal SRAM; application data alone uses PSRAM. Its optional WiFi IRAM speed
optimizations are off and early HAL logging retains warnings/errors. Larger
custom RF pools fall back to the upstream heap reservation. These limits reduce
burst tolerance: validate pairing, scan/connect, two BLE peers, LAN forwarding,
WebDAV uploads, stack watermarks and reported drops on hardware before release.

Use a Zephyr v4.5.0 west workspace. The default WiFi-enabled build also needs
the Espressif HAL blobs (`modules/hal_espressif`) present in the manifest.

The manifest allowlist also pulls in `hostap`. The ESP32-C5 controller
implements its BLE Security Manager crypto with
`CONFIG_ESP32_BT_LE_CRYPTO_STACK_MBEDTLS`, and Zephyr satisfies that from the
legacy mbedTLS modules vendored by hostap
(`zephyr/modules/mbedtls/legacy_support.cmake`). Without the module a C5 build
fails to configure; it never silently loses pairing. `tools/verify.sh` and the
CI workflow assert that the C3 (`ESP32_BT_CTLR_LE_SECURITY_ENABLE`) and C5
(`ESP32_BT_LE_SECURITY_ENABLE`, `…_SM_SC`, `…_LL_CFG_FEAT_LE_ENCRYPTION`,
`…_CRYPTO_STACK_MBEDTLS`) controller security symbols stay enabled.

A fresh clone is only the application half of a workspace. Prepare the
workspace once, from its root:

```sh
python3 -m pip install --user west
mkdir linkr-workspace && cd linkr-workspace
west init -m https://github.com/radxa/linkr-bee.git --mr main
west update            # Zephyr v4.5.0, hal_espressif, mbedtls, tf-psa-crypto, hostap
west zephyr-export
python3 -m pip install -r zephyr/scripts/requirements.txt

# Zephyr SDK 1.0.1: RISC-V for ESP32-C3/C5, Xtensa for ESP32-WROOM
west sdk install -t riscv64-zephyr-elf -t xtensa-espressif_esp32_zephyr-elf
# or download zephyr-sdk-1.0.1_<host>.tar.xz and run its ./setup.sh
```

`west update` pulls `hal_espressif` (the ESP32 HAL blobs the WiFi build needs)
and the mbedTLS/hostap modules the C5 controller's pairing depends on; without
them a C3/C5 build fails to configure instead of silently losing pairing.

Then build the application directory — the board list below is the one
`tools/verify.sh` and CI build:

```sh
cd linkr-bee
```

ESP32-C3 DevKitM:

```sh
west build -b esp32c3_devkitm .
```

ESP32-C3 DevKitC:

```sh
west build -b esp32c3_devkitc .
```

ESP32-C3 Super Mini:

```sh
west build -b esp32c3_supermini .
```

ESP32-C5 DevKitC:

```sh
west build -b esp32c5_devkitc/esp32c5/hpcore .
```

ESP32-WROOM-32 (`esp32_devkitc/esp32/procpu`) is built by CI; its default
configuration disables WebDAV for DRAM, and CI is the reference for that board:

```sh
west build -b esp32_devkitc/esp32/procpu .
```

For the Linkr Bee X1.0 production board (MV013). The board definition lives in
this repository under `boards/radxa/linkr_bee_x1_0`, and `CMakeLists.txt`
registers the application root as a `BOARD_ROOT`, so no extra CMake argument is
needed:

```sh
west build -b linkr_bee_x1_0 .
```

### GitHub Actions build

The workflow in `.github/workflows/build.yml` builds each board's default
WiFi + BLE configuration for `esp32c3_supermini`, `esp32c3_devkitm`,
`esp32c3_devkitc`, `linkr_bee_x1_0`, `esp32c5_devkitc/esp32c5/hpcore`, and
`esp32_devkitc/esp32/procpu` (ESP32-WROOM-32). It runs on pushes to `main`,
pull requests, and manual dispatches using Zephyr v4.5.0 with Zephyr SDK
1.0.1. To keep runner disk usage bounded, each job installs only the
toolchain its board needs — `riscv64-zephyr-elf` for the RISC-V targets and
`xtensa-espressif_esp32_zephyr-elf` for the WROOM — instead of the full Zephyr
CI image.

A project release starts from a `v*` tag. `.github/workflows/release.yml`
reuses this workflow and the desktop matrix, then
`tools/assemble_release.py` checks the version carried by each artifact and
assembles the firmware ZIPs, Web package, APK and desktop archives. A manual
release dispatch can run the same assembly as a dry run from a tag without
touching the GitHub release.

Download the artifact matching the target from the completed GitHub Actions
run. The flashable images are:

```text
linkr-bee-esp32c3-supermini.bin
linkr-bee-esp32c3-devkitm.bin
linkr-bee-esp32c3-devkitc.bin
linkr-bee-linkr-bee-x1-0.bin
linkr-bee-esp32c5-devkitc.bin
linkr-bee-esp32-wroom-32.bin
```

On macOS or Linux, extract the artifact, install
[`esptool`](https://docs.espressif.com/projects/esptool/en/latest/),
connect the ESP32-C3 Super Mini, and run:

```sh
./flash_firmware.sh
```

If more than one serial device is connected, select it explicitly:

```sh
./flash_firmware.sh --port /dev/cu.usbmodemXXXX
```

The script infers the target from the standard image name and writes C3 at
`0x0`, C5 at `0x2000`, or WROOM at `0x1000` without a full-chip erase. Only
image sectors are rewritten, so normal upgrades preserve the BLE identity and
saved configuration. Use the board-specific factory-reset input when those settings
must be cleared. The artifact also contains `FLASHING.txt`,
`firmware.json`, the ELF, linker map, final Kconfig, runner metadata, and
`SHA256SUMS` for debugging and traceability. The workflow fails if the default
WiFi, networking, Bluetooth, or binary-output configuration is absent.


### The browser flashing page

`web/flash.html` writes the same release images over USB from the browser. It
uses esptool-js (Web Serial, so Chrome or Edge on a desktop) and JSZip to read
the release bundles, and it reuses the terminal's `style.css` / `skin-v2.css`
rather than introducing a second design system. It is published with the rest
of the site as `/flash.html`: a repository has one Pages deployment, so this is
a page rather than a second site.

The images are not checked in. `.github/workflows/pages.yml` downloads the
current release's `*firmware-*.zip` and runs:

```sh
python3 tools/build_firmware_manifest.py --source .firmware-release \
    --output web/firmware --tag "$tag" --repo "$GITHUB_REPOSITORY"
```

which writes `web/firmware/<board>/<image>.bin` and one `manifest.json` naming
the chip, flash address, size and SHA-256 of each board. The page fetches that
manifest same-origin, because release assets do not send the CORS headers a
cross-origin fetch would need; if the manifest is absent it falls back to the
GitHub API for the latest release. Boards are listed in the order of
`BOARD_NAMES` in the generator, which puts the Bee itself first. To preview
locally without a release, point `--source` at a directory holding the zips.

## UART selection

The app reads the UART from the devicetree chosen node
`zephyr,linkr-ble-uart`. The provided ESP32-C3 overlays bind it to `uart0`;
the ESP32-C5 DevKitC overlay binds it to `uart1` on GPIO11/12.
If no bridge-specific chosen node is present, the app falls back to
`zephyr,shell-uart`, then `zephyr,console`.

On `esp32c3_supermini`, `uart0` is enabled for bridge traffic:

- RX: GPIO20
- TX: GPIO21
- Activity LED: GPIO8 blue LED, flashed on UART RX and TX activity
- Factory reset: GPIO0, internally pulled up; short it to GND during boot

### Linkr Bee X1.0 board support and auxiliary hardware

`boards/radxa/linkr_bee_x1_0/` is a full out-of-tree Zephyr board (board.yml,
Kconfig, defconfig, pinctrl and DTS). It describes a bare ESP32-C3FH4 with the
USB Serial/JTAG console, UART0 on GPIO20/21 as the bridge port, SW1 (GPIO3) as
the pairing / factory-reset key, and three auxiliary devices that only this PCB
has:

| Devicetree node / alias | Binding | Hardware | App code |
| --- | --- | --- | --- |
| `linkr-rgb` | `radxa,linkr-ws2812` | U1 WS2812-compatible RGBIC on GPIO8 | `src/linkr_ws2812.c`, `src/linkr_status_led.c` |
| `linkr-opto` | `radxa,linkr-opto-switch` | Q1 optocoupler dry contact on GPIO10 | `src/linkr_opto.c` |
| `linkr-ir` | `radxa,linkr-ir` | IR LED on GPIO0 (LEDC 38 kHz carrier), IRM_V538M3 on GPIO1 | `src/linkr_ir.c`, `src/ir_nec.c`, `src/ir_learn.c` |

The bindings live in `dts/bindings/linkr/`. Every auxiliary source compiles to
stubs when the devicetree has no matching node, so one firmware tree still
serves the dev boards and every command below answers `ERR ... unsupported`
instead of disappearing:

| Command | Purpose |
| --- | --- |
| `@l?`, `@l=<r>,<g>,<b>`, `@l off` | status LED query / colour / off |
| `@o?`, `@o on`, `@o off`, `@o pulse <ms>` | optocoupler contact |
| `@r?`, `@r tx <addr>,<cmd>[,<repeats>]`, `@r rx on\|off`, `@r clear` | NEC IR receiver / transmitter |
| `@r learn [<slot>]`, `@r learn stop`, `@r play [<slot>]`, `@r slots`, `@r delete <slot>` | raw IR learning, stored in NVS |

`@l off` is an ordinary colour request, not a persistent switch: on boards
whose pixel doubles as the status LED (X1.0 and the S3 bench build) it previews
black for five seconds and then returns to the idle or connection colour.
Nothing pins the pixel dark while the board is reporting state.

Kconfig options (all default `y` only where the devicetree node exists):
`CONFIG_LINKR_BLE_BRIDGE_RGB_STATUS_LED`,
`CONFIG_LINKR_BLE_BRIDGE_RGB_ACTIVITY_COLOR`,
`CONFIG_LINKR_BLE_BRIDGE_OPTO_SWITCH`, `CONFIG_LINKR_BLE_BRIDGE_IR`,
`CONFIG_LINKR_BLE_BRIDGE_IR_TX`, `CONFIG_LINKR_BLE_BRIDGE_IR_RX`, and the
`CONFIG_LINKR_BLE_BRIDGE_IR_LEARN*` family (raw capture/replay of any remote,
persisted in NVS; sizes and timeouts are tunable there).

The IR transmitter is a cooperative thread that busy-waits a whole NEC frame
(~68 ms); the 38 kHz carrier itself comes from LEDC, so only interrupts can
stretch a mark. The RGB driver bit-bangs the WS2812 waveform under an
interrupt lock (30 µs per pixel) because no in-tree LED-strip driver targets
the ESP32-C3.

Without a board, `/?demo=board` runs the same page against a mock accessory:
`web/demo_mode.js` answers the management channel with firmware-shaped replies
(including a simulated learning capture) and the browser spec
`mobile/browser-test/demo_mode.spec.mjs` keeps it in step with the panel.

Hardware facts that constrain the firmware, and the schematic issues to fix
before a production run, are in
[Linkr Bee X1.0 hardware](BEE_X1.0_HARDWARE.md). The two that bite first:
C31 (100 nF) must be removed from the GPIO8 data line, and GPIO12-17 belong to
the ESP32-C3FH4's in-package flash.

`tools/verify.sh` builds this board and asserts the FH4 SoC selection plus the
RGB/opto/IR Kconfig options.

## SBC UART settings

The bridge applies a picocom/minicom-style UART configuration at startup.  The
default is:

- `115200,8,N,1,none`
- baud rate: `CONFIG_LINKR_BLE_BRIDGE_UART_BAUD_RATE`
- data bits: `CONFIG_LINKR_BLE_BRIDGE_UART_DATA_BITS_*`
- parity: `CONFIG_LINKR_BLE_BRIDGE_UART_PARITY_*`
- stop bits: `CONFIG_LINKR_BLE_BRIDGE_UART_STOP_BITS_*`
- flow control: `CONFIG_LINKR_BLE_BRIDGE_UART_FLOW_CONTROL_*`

The ESP32-C3 Super Mini overlay currently wires only RX/TX, so keep flow control
at `none` for that board.  RTS/CTS needs extra pins and board pinctrl support.

When `CONFIG_LINKR_BLE_BRIDGE_CONTROL_COMMANDS=y`, the Management Service v1
accepts these UART configuration payloads:

```text
@u?
@u=115200,8,n,1,n
@u=1500000,8,n,1,n
@u=115200,7,e,1,n
@u default
@h
```

The longer forms are also accepted:
`@linkr uart?`, `@linkr uart=115200,8,n,1,none`, `@linkr uart default`, and
`@linkr help`.

Responses are returned on the separate Management Response indication with the
same request ID, for example:

```text
OK uart=115200,8,N,1,none
ERR format: @u=115200,8,n,1,n
```

#### Remembering the line settings across reboots

`CONFIG_LINKR_BLE_BRIDGE_PERSIST_UART_CONFIG` stores the settings a host applied
with `@u=` in the settings partition and restores them at boot, before any
bridge thread drains the receive ring. It is a property of the installation,
not of the release: the official boards keep it off and stay on the compile-time
default, and only the WROOM development board turns it on in its board conf
(`boards/esp32_devkitc_esp32_procpu.conf`). A bench whose console runs at
1500000 therefore survives a power cycle instead of printing garbage until
someone sets the rate again.

- `@u default` applies the compile-time default and deletes the saved record.
- A factory reset erases the settings partition, so it clears this too.
- A record that is truncated, of another version, or outside the rates `@u=`
  accepts is ignored, and the board default is used. If the stored record
  decodes but `uart_configure()` rejects it, the default is re-applied.
- The Management Service runs over BLE, so a stored value can never lock a
  host out of the board: `@u=` and `@u default` still answer.


### On-demand UART autobaud (ESP32-WROOM)

The WROOM build supports `CONFIG_LINKR_BLE_BRIDGE_UART_AUTOBAUD`, but its
board default leaves the option off (`=n`) so a release image never rewrites
the UART settings on its own. Enable it explicitly in the build; even then the
detector is idle at boot and does not follow the line rate until asked:

```text
@a?          query: OK autobaud state=idle|running baud=... timeout_ms=5000
@a           start one pass (also @a start)
@a stop      cancel the running pass
```

A pass samples one 400 ms RMT window at a time and requires two agreeing
windows before it calls `uart_configure()`. It ends on a confirmed match
(`applied` or `unchanged`), a failed reconfigure (`error`), no measurable
capture for 5 seconds (`timeout`), or `@a stop` (`stopped`). Every capture,
and every pin sample that finds the line active, resets the 5-second clock,
so a line that is still talking keeps the pass alive even when its gaps are
too short for the receiver to begin a capture. A 60-second hard deadline still
bounds a line that never goes quiet. A completed pass is never restarted
automatically.

The start response is non-final. The result arrives later as a type=3
Management event with the same request ID and `FINAL`:

```text
@event autobaud state=applied old=115200 new=1500000
@event autobaud state=unchanged old=115200 new=115200
@event autobaud state=timeout old=115200 new=115200
@event autobaud state=stopped old=115200 new=115200
@event autobaud state=error old=115200 new=57600
```

The WROOM overlay maps the active-low `linkr-autobaud` key to GPIO13. Pressing
it starts exactly the same one-shot pass, with no request ID; that pass only
logs its result. GPIO2 remains the board's active-low activity LED, so the LED
and key do not share a pin. Do not connect a key from GPIO2 to GND: GPIO2 is an
output, and the LED is still connected, so that would short the output. GPIO13
has no boot strapping function, but do not hold the key during reset: the pass
would start as soon as the firmware boots.

## WiFi and WebDAV log upload

The firmware source includes WiFi, WebDAV, and WebSocket support. WebDAV is
enabled in the default ESP32-C3/C5 builds; the ESP32-WROOM build disables it
because its DRAM budget is too small (`CONFIG_LINKR_BLE_BRIDGE_WEBDAV=n`). The
feature is still part of the protocol, so the host keeps the command and shows
the board's own refusal on a build where it is absent. The WiFi radio stays off
until the user sends `@w=ssid,pass`, so an unprovisioned unit still behaves as a
BLE UART bridge without requiring a separate image.

WiFi credentials are RAM-only by default and are discarded on reboot. Set
`CONFIG_LINKR_BLE_BRIDGE_PERSIST_CREDENTIALS=y` only on production devices
that have both secure boot and flash encryption provisioned: the PSK is stored
in Zephyr settings/NVS and is otherwise recoverable from flash. With that
explicit option, saved credentials reconnect on boot. The anonymous WebDAV URL
and the upload boot counter are persisted independently so upload filenames do
not collide after reboot.

A normal C3 build already includes it:

```sh
west build -b esp32c3_supermini .
```

The ESP32-C3 SoC WiFi driver is `CONFIG_WIFI_ESP32` (defined in
`drivers/wifi/esp32/Kconfig.esp32`), which auto-selects the L2/ethernet/mgmt
layers and MBEDTLS. STA mode is the `CONFIG_WIFI_USAGE_MODE_STA` choice.

Two workspace prerequisites (not Kconfig):

- `modules/hal_espressif` must be in the west manifest — `CONFIG_WIFI_ESP32`
  depends on `ZEPHYR_HAL_ESPRESSIF_MODULE_BLOBS`.
- The board's devicetree must enable the `wifi` node. `esp32c3_devkitm` and
  `esp32c3_devkitc` already do `&wifi { status = "okay"; };` in their board
  DTS; `boards/esp32c3_supermini.overlay` adds it for the Super Mini.

The application code in `src/wifi.c` uses the standard `net_mgmt` /
`wifi_mgmt` APIs (`NET_REQUEST_WIFI_CONNECT`, `NET_EVENT_WIFI_CONNECT_RESULT`)
and starts DHCPv4 itself on connect, so no `CONFIG_NET_CONFIG_AUTO_INIT` is
needed.

The `@w scan` watchdog bound is `CONFIG_LINKR_BLE_BRIDGE_WIFI_SCAN_TIMEOUT_MS`.
ESP32-C5 is dual-band and its WiFi driver ignores the band bitmap in the
request, so a full sweep (measured: 16–18 APs, 5 GHz channels included) takes a
steady ~19.7 s. Asking for 2.4 GHz only and a 60–100 ms per-channel dwell does
not shorten it, and neither does dropping the BLE link, so this is not
coexistence scheduling. The C5 board configuration raises the bound to 30 s; the
15 s default released every scan 4–5 s before the driver reported completion,
which surfaced as `@scan error`. ESP32-C3 sweeps faster and keeps the default.
Both the Python CLI (`WIFI_SCAN_TIMEOUT`) and Rust CLI/TUI
(`device::SCAN_TIMEOUT`) wait 35 s, allowing the 30 s firmware watchdog plus
queued results to arrive. The Rust limit was previously 20 s. Custom firmware
with a longer scan watchdog must also increase the client wait.

### UART over WebSocket (LAN bridge)

When WiFi holds an IP address, the firmware also serves the bridge UART over a
WebSocket endpoint so LAN clients bypass BLE range and MTU limits entirely:

- Endpoint: `ws://<device-ip>/ws` (port from
  `CONFIG_LINKR_BLE_BRIDGE_WS_BRIDGE_PORT`, default 80)
- Protocol: binary WebSocket frames carry raw UART bytes in both directions;
  there is no framing — what you send is written to the UART, what the UART
  receives is broadcast to every connected client
- Clients: up to `CONFIG_LINKR_BLE_BRIDGE_WS_BRIDGE_MAX_CLIENTS` (default 2),
  each with its own TX ring buffer; a slow client drops oldest data instead of
  stalling the bridge
- Runtime control: `@s on|off|?` plus `@s token…`; the enabled flag and the LAN
  access token are persisted in settings.
  `@i?` reports
  `@info ws state=up port=80 clients=N tx=… rx=… dropped=…` (no token)
  (`dropped` is cleared when a client connects)
- Protocol: after the upgrade the bridge sends a text frame announcing whether a
  token is required (`@ws auth=none` / `@ws auth=required`), and `@ws auth=ok`
  once access is granted. UART bytes always travel as binary frames. See
  [BLE accessory API v1](LINKR_BLE_API.zh-CN.md) section 8.
- Access token: a 128-bit token is generated on first boot and stored in
  settings, so the LAN port is not open to the whole network by default.
  `@s?` reports it over the encrypted BLE channel, `@s token` rotates it,
  `@s token=<32 hex>` sets one, and `@s token off` restores unauthenticated
  access. `@i?` never contains the token. The token gates access only: `ws://`
  traffic stays readable on the local network.
- Legacy override: `CONFIG_LINKR_BLE_BRIDGE_WS_BRIDGE_AUTH_TOKEN` pins a
  build-time token (32 lowercase hex) and takes precedence over the generated one
- Disable entirely with `-DCONFIG_LINKR_BLE_BRIDGE_WS_BRIDGE=n`

> **Warning — LAN mode without a token is open to the whole network.** The
> bridge listens on `0.0.0.0` and checks no `Origin` or `Host` header, so any
> page or script that can reach `ws://<device-ip>/ws` can open the socket.
> Setting `@s token off`, or leaving
> `CONFIG_LINKR_BLE_BRIDGE_WS_BRIDGE_AUTH_TOKEN` empty, disables
> authentication entirely: anyone on that network can then **read and write**
> the target's UART. Keep the token on outside a trusted lab network, rotate it
> with `@s token` and re-pair the clients. The bridge speaks plain `ws://`; there
> is no TLS.

The Web Bluetooth terminal (`web/`) has a BLE/LAN switch in the Connection
card; LAN mode connects to `ws://<host>/ws`, keeps terminal input, quick-send
chips and counters working, and disables management controls that require BLE
(`@u`/`@w`/`@d`/`@i?`). When BLE diagnostics report an IP, the LAN address
field is prefilled with it. The WebDAV log upload keeps running in parallel.

The shipped configuration enables
`CONFIG_LINKR_BLE_BRIDGE_UART_RX_DROP_NO_CONN=y` on every board. After a BLE
session disconnects, UART capture continues feeding WebSocket clients and the
log uploader; bytes discarded from BLE delivery are not replayed on reconnect.

### Pairing GPIO, persistence, and factory reset

BLE uses LE Secure Connections Just Works pairing, bonding and encrypted GATT
access. C3/C5 press GPIO1 to open a pairing window: a press authorizes pairing
requests for `CONFIG_LINKR_BLE_BRIDGE_PAIRING_GRACE_MS` (30 s by default; 0
restores the old "held during the request" rule), so the key does not have to
stay held. WROOM ships with `CONFIG_LINKR_BLE_BRIDGE_PAIRING_GPIO_AUTH=n`, so no
GPIO press is needed; if that option is enabled, GPIO4 is the pairing input.
Existing bonds restore encryption without the pairing GPIO; replacing lost host
keys requires a fresh press when the check is enabled. On an RGB board the
status pixel breathes blue while that window is open, so the owner can see that
the board is ready to pair; pairing completion, an accepted LAN or AI session,
or the end of the window ends the animation. The default is eight bonds with no automatic
eviction. A full table requires factory reset before adding more hosts. See
[pairing and recovery](BLE_PAIRING.md).

C5 DevKitC uses an external button or jumper on GPIO1; its onboard BOOT and
RST keys do not authorize pairing. Production builds keep the GPIO check on.
For controlled C5 bench testing only, explicitly add the development fragment
in a separate build directory:

```sh
west build -p always -d build-c5-open-pairing \
  -b esp32c5_devkitc/esp32c5/hpcore . -- \
  -DEXTRA_CONF_FILE=dev_c5_open_pairing.conf
```

This image allows any nearby host to pair and then access the UART and
management services. Encryption, Secure Connections and bonding remain
required, but they do not identify an authorized owner. Do not distribute
this image or leave it powered in a shared space. Normal builds and release
CI do not load this fragment. Use the default build command without it for
production, and do not reuse the development build directory.

| Item | Default / persistence rule | Clear or transfer |
| --- | --- | --- |
| BLE bonds | Up to eight host key records persisted by `CONFIG_BT_SETTINGS` | Board-specific factory reset clears all bonds and other settings |
| BLE identity/address | A random-static Linkr identity is persisted in NVS and reused across normal reboots | Board-specific factory reset generates a new identity/address so hosts do not reuse stale caches; the default `Linkr Bee XXXX` name stays tied to the hardware MAC and does not change |
| WiFi SSID/PSK | RAM-only by default; `CONFIG_LINKR_BLE_BRIDGE_PERSIST_CREDENTIALS=y` saves it and reconnects on boot | `@w off` disables it and disconnects; factory reset erases it |
| WebDAV target | Anonymous URL is persisted independently of WiFi credential persistence | `@d off` disables it; factory reset erases it |
| Upload boot ID | Persisted when the uploader reserves a new boot ID, preventing filename reuse after reboot | Factory reset erases it |

Saved WiFi and WebDAV configurations are single versioned settings records;
invalid or unsafe saved records are ignored at boot. The credential-persistence
Kconfig option is a deployment promise, not a runtime check: enable it only
after secure boot and flash encryption have actually been provisioned. On an
unencrypted device, an SSID/PSK written to NVS can be recovered from flash.
`@w off` is a functional clear, not a validated secure-flash wipe; use factory
reset before disposal or reprovisioning.

To factory-reset a physical unit, reset or power-cycle it with the reset input
shorted to GND and keep the short in place for two seconds: GPIO0 on C3 boards,
or GPIO28/BOOT on the C5 DevKitC. The firmware erases the
entire `storage_partition` before Bluetooth or settings load, clearing Bluetooth
identity data, Linkr WiFi/WebDAV configuration, and the upload boot counter.
The device then advertises with a newly generated random-static BLE
identity/address. This makes macOS, Chrome, and other centrals create a fresh
device record instead of retaining stale cached metadata. Do not tie the reset
input to GND permanently, and treat
access to that pad or switch as access to factory reset. It does not erase
firmware, the test-marker partition, or coredump storage.

The Python, C, and Web Bluetooth clients send management commands directly;
`--pair` is retained only as a deprecated no-op. The current WebDAV uploader
also accepts anonymous HTTP only, so use it solely on a trusted local network.

UART RX bytes are buffered and periodically HTTP-PUT to
`<webdav_url>log-<boot-id>-<sequence>-<uptime>.txt`. Upload waits for an IPv4
address, retries connection failures, keeps a failed batch name stable, and
discards queued bytes if its target is changed or disabled.

## Control Commands Reference

All commands support short form (fits 20-byte BLE write before MTU exchange) and long form (`@linkr ...`).

### Diagnostic Commands

| Short Form | Long Form | Description |
|------------|-----------|-------------|
| `@i?` | `@linkr info?` | Read device diagnostics (firmware version, uptime, UART stats, PSRAM heap check, WiFi state, WebDAV counters) |
| `@k?` | `@linkr stacks?` | Report each thread's stack high-water mark as used/size bytes (opt-in build option) |
| `@h` | `@linkr help` | List available commands |

On PSRAM targets, `ext_ram=ok` in the `sys` frame means the linker heap window
starts after external BSS and fits inside the usable HAL mapping. Zephyr 4.5
registers this window before `main()`, so the check reports placement after
initialization. It cannot prevent a boot failure. Errors are `overlap`,
`overflow`, `unavailable` or `unchecked`. Other targets omit this field.

`@k?` takes a snapshot of up to 64 live threads. Each
`@stack <name> <used>/<size>` line reports peak stack use since thread creation
in bytes, based on the untouched 0xaa fill. Spaces and equals signs in names
become underscores. Measure after running a representative workload.

A 512-byte management reply ends with `@stack done` or `@stack more=<cursor>`.
Send `@k? <cursor>` on the same BLE connection using the decimal value exactly
as returned. A new query without a cursor replaces that connection's snapshot.
Restart with `@k?` after `ERR stacks cursor`. A failed measurement or more than
64 threads returns `ERR stacks capture=<errno>` instead of a partial list.
Storage costs about 2 KiB per BLE slot in PSRAM on N16R8, or internal RAM
if enabled on a board without PSRAM.

The command is a build option, `CONFIG_LINKR_BLE_BRIDGE_STACK_DIAGNOSTICS`,
off by default. A high-water mark is only readable when every stack was filled
with `0xaa` at thread creation, and that fill cannot be added after the fact,
so the option selects `CONFIG_INIT_STACKS` and pays one memset of each thread
stack during boot (tens of KiB, once). The N16R8 bench configuration enables
it. A build without the option omits `@k?` from `@h` and answers
`ERR stacks unsupported`, so a client can distinguish a board that cannot
measure from a typo. Treat it as a measuring instrument, not part of the
product contract: enable it on the boards you are sizing.

### WiFi Commands

| Short Form | Long Form | Description |
|------------|-----------|-------------|
| `@w scan` | `@linkr wifi scan` | Scan nearby 2.4 GHz WiFi networks (encrypted BLE) |
| `@w?` | `@linkr wifi?` | Query WiFi status |
| `@w=SSID,pass` | `@linkr wifi=SSID,pass` | Join WiFi (RAM-only unless persistence enabled) |
| `@w off` | `@linkr wifi off` | Clear WiFi config and disconnect |

### WebDAV Commands

| Short Form | Long Form | Description |
|------------|-----------|-------------|
| `@d?` | `@linkr webdav?` | Query WebDAV status |
| `@d=URL` | `@linkr webdav=URL` | Set anonymous WebDAV target and enable upload |
| `@d off` | `@linkr webdav off` | Disable WebDAV upload |

### WebSocket Commands

| Short Form | Long Form | Description |
|------------|-----------|-------------|
| `@s?` | `@linkr socket?` | Query WebSocket bridge status (includes the LAN token) |
| `@s on` | `@linkr socket on` | Enable WebSocket bridge |
| `@s off` | `@linkr socket off` | Disable WebSocket bridge |
| `@s token` | `@linkr socket token` | Generate and store a new LAN access token |
| `@s token=<32 hex>` | `@linkr socket token=<32 hex>` | Set the LAN access token |
| `@s token off` | `@linkr socket token off` | Disable LAN auth (unauthenticated access) |

### BLE Name Commands (all boards)

| Short Form | Long Form | Description |
|------------|-----------|-------------|
| `@n?` | `@linkr name?` | Query the current advertised name and whether it is custom |
| `@n=<name>` | `@linkr name=<name>` | Set and persist a 1–29 byte UTF-8 name; Chinese and emoji are allowed (emoji are usually 4 bytes each) |
| `@n default` | `@linkr name default` | Delete the custom name and restore `Linkr Bee XXXX` |

`XXXX` is the last four hex digits of the factory hardware MAC (for example
`58:BF:25:33:07:8C` becomes `078C`). Names are limited by UTF-8 bytes, not
characters: Chinese is allowed, and emoji are valid too (a typical emoji uses
four bytes, so seven fit in 28 bytes while eight exceed the 29-byte limit).
The firmware trims only space, tab, CR and LF from the value, and rejects C0,
DEL, C1 and U+2028/U+2029; hosts apply the same rule and byte count before
sending. `@n default` is the reset form only with exactly one space after
`@n`; `@n=default` (and `@n  default` with two spaces) sets a custom name
literally called `default`. A query answers `OK name=<name> custom=yes|no`;
a set or reset answers `OK name=<name>` without the provenance field, so a
client that needs to know where the name came from queries again. For current firmware the
name is display-only: hosts must discover the Management Service UUID and
verify Device ID, never match on the advertised name. The TUI and Web clients
keep one narrow compatibility exception: a pre-service device with the fixed
`Linkr BLE UART...` name and only NUS is treated as a terminal-only legacy
board. A `Linkr Bee...` name without the service is always refused.

**The address identifies a board; the name labels it.** The owner can rename
a board at any time, so a name is never an identity:

- the board is *found* by the Management Service it advertises, and reached by
  its BLE address;
- the board is *named* by its own answer to `@n?`, which is what every client
  shows. The desktop terminal asks the board as soon as a link comes up and
  again after every rename, so a board renamed from another client is named
  correctly on the next connection;
- a client that is given a name that matches nothing says which boards were
  heard and how to reach one of them by address;
- a rename makes the board broadcast the new name: the scan response is
  copied into the controller when advertising starts, so the firmware restarts
  the advertising once the new name is installed.

Every host client exposes the same three operations:

| Host | Read | Set | Restore default |
| --- | --- | --- | --- |
| `bee` (TUI) | Network view → *Read name* | Network view → *Rename* | Network view → *Restore default* |
| `bee-cli` | `--query-ble-name` / `query ble-name` | `--rename-ble NAME` / `set ble-name NAME` | `--reset-ble-name` / `set ble-name default` |
| `bee --serve` | `{"op":"ble-name"}` | `{"op":"ble-name","name":"…"}` | `{"op":"ble-name","default":true}` |
| `linkr_ble_terminal.py` | `--query-ble-name` | `--rename-ble NAME` | `--reset-ble-name` |
| `linkr_ble_terminal_c` | `--query-ble-name` | `--rename-ble NAME` | `--reset-ble-name` |
| Web / mobile | *BLE name* controls next to the device | same | same |

The desktop and mobile clients ask the board first (`@n?`) and show whether the
name is the MAC-derived default or a custom one; a write is confirmed by the
board and read back. The C client prints the board's answer on stdout.

### Paired-device labels

`@linkr bonds?` lists the saved identities; each label is a separate
`@linkr bonds label <type>/<address>` read so the fixed reply buffer never
holds them all.

| Host | List | Rename | Remove |
| --- | --- | --- | --- |
| `bee` (TUI) | Network view → *Refresh paired devices* | same view → the host row | same view → *Remove this pairing* |
| `bee-cli` | `--query-bonds` / `query bonds` | `--rename-bond <id>=<label>` / `bond <id> <label>` | `--remove-bond <id>` / `unbond <id>` |
| `bee --serve` | `{"op":"bonds"}` | `{"op":"bond-label","id":"…","label":"…"}` | `{"op":"bond-remove","id":"…"}` |
| Web / mobile | Connection panel → *Paired devices* | *Rename* on the row | *Remove pairing* |

Labels are display-only, at most 48 UTF-8 bytes, stored in NVS by identity
address and deleted with the pairing. The web and phone editors report the
browser's OS once when the board stores none; the TUI reports the local user
name once for this host. `@linkr bonds name <label>`/`@linkr bonds names?` are
kept as the self-only compatibility form, so a host can name itself without
console ownership; `bonds label <type>/<address>` is the management form for any
pairing. Older firmware without the commands hides the section (web/TUI)
rather than leaving a dead control.

### UART Commands

| Short Form | Long Form | Description |
|------------|-----------|-------------|
| `@u?` | `@linkr uart?` | Query UART settings |
| `@u=baud,data,parity,stop,flow` | `@linkr uart=...` | Set UART mode |
| `@u default` | `@linkr uart default` | Back to the compile-time mode and forget the saved one |

### Autobaud Commands (ESP32-WROOM)

| Short Form | Long Form | Description |
|------------|-----------|-------------|
| `@a?` | `@linkr autobaud?` | Query detector state and current baud |
| `@a` / `@a start` | `@linkr autobaud` / `@linkr autobaud start` | Start one on-demand pass |
| `@a stop` | `@linkr autobaud stop` | Cancel the running pass |

The start response is non-final; the result is a `FINAL` type=3
`@event autobaud ...` on the same request ID. See
[on-demand autobaud](#on-demand-uart-autobaud-esp32-wroom) for the state
machine and GPIO13 trigger.

### Response Format

Responses come back over the Management Response indication:

```text
OK wifi=connected,ssid=MySSID
OK webdav=on,url=http://host/dav/
OK uart=115200,8,N,1,none
ERR format: @u=115200,8,n,1,n
```

The diagnostic command is read-only. It reports the application and Zephyr
versions, uptime, the open BLE access/security state, UART buffer usage and
dropped-byte count, WiFi/IP state, WebSocket clients and drops, and WebDAV
queue, drop, HTTP, failure, and success counters. The queue, peer and Reliable
UART groups expose UART TX drops, BLE output-queue drops, and BLE indication
timing:

```text
@info fw version=0.1.2 zephyr=4.5.0
@info sys uptime_ms=123456 owner=0 links=1 security=1
@info uart dropped=0 dropped_no_conn=0 buffer=0/16384
@info wifi state=connected ip=ready error=0
@info upload state=on queue=0 dropped=0 http=201 failures=0 successes=4
@info ws state=up port=80 clients=1 tx=1234 rx=5678 dropped=0
@info queue dropped=0
@info peer dropped=0
@info rel ind=0 retry=0 busy=0 nomem=0 slept_ms=0 timeout=0 wait_max_ms=0
@info done
```

Buffer sizes and enabled services depend on the board configuration.

The application version comes from
`CONFIG_LINKR_BLE_BRIDGE_FIRMWARE_VERSION`.

From the Python terminal:

```sh
python3 tools/linkr_ble_terminal.py --query-info --no-terminal
python3 tools/linkr_ble_terminal.py --wifi-scan --no-terminal
python3 tools/linkr_ble_terminal.py --wifi MySSID,secret --query-wifi
python3 tools/linkr_ble_terminal.py --webdav http://host/dav/
```

The advertised BLE name is read and changed the same way on every host:

```sh
python3 tools/linkr_ble_terminal.py --query-ble-name --no-terminal
python3 tools/linkr_ble_terminal.py --rename-ble '测试😀' --no-terminal
python3 tools/linkr_ble_terminal.py --reset-ble-name --no-terminal
```

The name is 1–29 UTF-8 bytes and is checked on the host before anything is
sent, so Chinese and emoji are accepted and a name the firmware would refuse
fails without touching the radio. The change is persisted in the board's
settings and survives a reboot; `--reset-ble-name` restores the
MAC-derived `Linkr Bee XXXX`.

Board I/O and one-shot commands:

```sh
python3 tools/linkr_ble_terminal.py --led 1a2b3c --no-terminal    # status LED
python3 tools/linkr_ble_terminal.py --led off --no-terminal
python3 tools/linkr_ble_terminal.py --opto on --no-terminal      # isolated contact
python3 tools/linkr_ble_terminal.py --opto-pulse 500 --no-terminal
python3 tools/linkr_ble_terminal.py --query-led --query-opto --no-terminal
```

`--cmd` sends any management command verbatim and prints the reply on stdout, so a
script captures the answer rather than the transport's own echo. It is repeatable
and the commands run in the order given, which is how a firmware command without a
dedicated flag is reachable:

```sh
python3 tools/linkr_ble_terminal.py --cmd '@linkr bonds?' --no-terminal
python3 tools/linkr_ble_terminal.py --cmd '@r slots' --cmd '@l?' --no-terminal
```

`--monitor` prints the target UART and never reads the keyboard; `--reconnect N`
retries a dropped link N times before giving up:

```sh
python3 tools/linkr_ble_terminal.py --monitor | tee board.log
python3 tools/linkr_ble_terminal.py --reconnect 2
```

Reconnects keep the first selected BLE address and verify the same hardware
Device ID. Dial/setup failures use the remaining retry budget. Startup commands
(including pulses and `--cmd`) run once; reconnecting only restores the transport.
A refused or interrupted startup command fails the invocation and is not replayed.
`--scan` also connects and runs when combined with a command or `--monitor`.

Console control and the saved pairings belong to the board, not to this client:

```sh
python3 tools/linkr_ble_terminal.py --query-control --no-terminal
python3 tools/linkr_ble_terminal.py --claim --bonds --no-terminal
python3 tools/linkr_ble_terminal.py --claim --opto-pulse 500 --release --no-terminal
python3 tools/linkr_ble_terminal.py --bonds-names --no-terminal
python3 tools/linkr_ble_terminal.py --bonds-remove 0/AA:BB:CC:DD:EE:01 --no-terminal
```

`--claim` runs before every other command and `--release` runs after them, so one
invocation can take the console, change something and hand it back. A mutation
from a client that does not own the console is refused by the board
(`ERR control=readonly`), which is the same state the web terminal shows.

`--scan --json` reports one record per device instead of the tab-separated
listing, because a name may itself contain a tab:

```json
{"type": "device", "name": "Linkr Bee 1A2B", "address": "AA:BB:CC:DD:EE:01", "rssi": -52, "management": true}
```

Scripting and safety notes:

- `--json` writes management responses and events to stdout as one JSON object
  per line, e.g.
  `{"type":"response","requestId":1,"ok":true,"lines":["OK fw version=0.1.2"],"command":"@i?"}`.
  `@w=`/`@d=` commands are always reported as `<redacted>` in that field.
- Every command sent from a flag also emits one `result` record that splits the
  reply into its `key=value` pairs, e.g.
  `{"type":"result","command":"@o?","ok":true,"text":"OK opto=closed","fields":{"opto":"closed"}}`.
  A value that contains a comma or a space -- an SSID, a URL with a query string
  -- is only complete in `text`.
- `--quiet` suppresses progress messages (`linkr: …`); errors and
  `loopback PASS/FAIL` still print.
- `--help` and `--version` do not need bleak installed; it is imported only
  when the device is actually accessed.
- Keep the WiFi password out of argv: use `--wifi SSID --wifi-key-file PATH`,
  or `$LINKR_WIFI_PASSWORD`, or the interactive prompt on a terminal.
  `--wifi SSID,PASSWORD` still works but is visible in `ps`.
- `--uart` is validated locally (baud 300–3000000, data 5–8, parity n/o/e,
  stop 1/2, flow n/rtscts) and fails before anything is sent to the device.
- `--rename-ble` is validated locally too: 1–29 UTF-8 bytes, no control
  characters, and the two name flags cannot both be given.
- Exit codes: `0` ok, `1` error, `2` bad arguments, `3` device disconnected
  during the terminal session, or after `--reconnect` runs out of attempts.

Configuration commands use Management Service v1 binary frames with an API
version, request ID, logical payload length, response ID, and confirmed
indication fragmentation. NUS is now raw UART only. See the
[Linkr integration API](LINKR_BLE_API.zh-CN.md) for the wire format,
asynchronous WiFi completion events, Device ID, and Reliable UART sequencing.

The uploader accepts anonymous HTTP endpoints only. It rejects Basic Auth
credentials because sending them over plain HTTP would expose them on the
network. Use this mode only on a trusted local network; authenticated or
internet-facing deployments require a future HTTPS build with a provisioned CA
trust anchor.

The Web Bluetooth terminal exposes structured SSID/password fields, a WiFi
scan list, device diagnostics, and the same WebDAV controls. The Python client
exposes the same Management v1 operations for automation.

## Test options

All test options default to off.

Run the repeatable local regression check with:

```sh
tools/verify.sh
```

It builds every supported firmware board, checks the Python and shell helpers,
and compiles the C reference terminal when `dbus-1` development files are
available. It does not run the web/mobile test suites or the native-project
asset builds: those are covered by CI (`.github/workflows/build.yml`).

Enable UART RX echo loopback:

```sh
west build -b esp32c3_devkitm . -- \
  -DEXTRA_CONF_FILE=test_uart.conf
```

`test_uart.conf` currently enables both UART RX echo loopback and periodic UART
TX frames.  To keep only one test path, copy that file and remove the unwanted
option before building:

- `CONFIG_LINKR_BLE_BRIDGE_TEST_UART_ECHO=y`
- `CONFIG_LINKR_BLE_BRIDGE_TEST_UART_TX=y`
- `CONFIG_LINKR_BLE_BRIDGE_TEST_UART_TX_INTERVAL_MS=1000`
- `CONFIG_LINKR_BLE_BRIDGE_TEST_UART_TX_PAYLOAD="linkr-ble-uart-test\r\n"`

Build the hardware loopback verifier after shorting UART0 TX (GPIO21) to RX
(GPIO20):

```sh
west build -p always -b esp32c3_devkitm . -- \
  -DEXTRA_CONF_FILE=test_loopback.conf
```

For a BLE NUS echo diagnostic using the same full firmware feature set (no
UART wiring required):

```sh
west build -p always -b esp32c3_supermini . -- \
  -DEXTRA_CONF_FILE=test_ble_echo.conf
```

Both diagnostic modes use the dedicated `linkr-test-marker` flash partition;
they do not write the ESP32-C3 coredump sector.

## BLE Protocol

### Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                    Host (Python/Web/C)                       │
├─────────────────────────────────────────────────────────────┤
│  Management Service v1    │    Reliable UART Service v1     │
│  - API versioning         │    - Sequence numbers           │
│  - Device ID (read-only)  │    - Write acknowledgements     │
│  - Request/Response IDs   │    - Confirmed indications      │
│  - Async events           │    - Reconnect deduplication    │
├─────────────────────────────────────────────────────────────┤
│                    BLE GATT (ATT MTU 247)                    │
├─────────────────────────────────────────────────────────────┤
│            ESP32-C3/C5 Firmware (Zephyr v4.5.0)              │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────────────┐ │
│  │  BLE Stack  │  │  UART Bridge│  │  WiFi/WebSocket     │ │
│  └─────────────┘  └─────────────┘  └─────────────────────┘ │
└─────────────────────────────────────────────────────────────┘
```

### Service UUIDs

| Service | UUID | Description |
|---------|------|-------------|
| Management Service v1 | `4c4b0001-9a7e-4f4e-8b8a-3d6f12a0c001` | API versioning, Device ID, config commands |
| Management Protocol | `4c4b0002-9a7e-4f4e-8b8a-3d6f12a0c001` | Read protocol version and capabilities |
| Management Device ID | `4c4b0003-9a7e-4f4e-8b8a-3d6f12a0c001` | Read stable device identifier |
| Management Command | `4c4b0004-9a7e-4f4e-8b8a-3d6f12a0c001` | Write framed requests |
| Management Response | `4c4b0005-9a7e-4f4e-8b8a-3d6f12a0c001` | Indicate framed responses and events |
| Reliable UART Service v1 | `4c4b0010-9a7e-4f4e-8b8a-3d6f12a0c001` | Loss-detecting UART transport |
| Reliable UART RX | `4c4b0011-9a7e-4f4e-8b8a-3d6f12a0c001` | Host → Device framed writes |
| Reliable UART TX | `4c4b0012-9a7e-4f4e-8b8a-3d6f12a0c001` | Device → Host confirmed indications |
| Reliable UART State | `4c4b0013-9a7e-4f4e-8b8a-3d6f12a0c001` | Read sequence and payload limits |
| Legacy Nordic UART Service | `6e400001-b5a3-f393-e0a9-e50e24dcca9e` | Compatibility UART service |
| Legacy Nordic UART RX | `6e400002-b5a3-f393-e0a9-e50e24dcca9e` | Host → Device unframed writes |
| Legacy Nordic UART TX | `6e400003-b5a3-f393-e0a9-e50e24dcca9e` | Device → Host notifications |

### Data Flow

```
┌──────────────┐     BLE Write      ┌──────────────┐     UART TX     ┌──────────────┐
│  BLE Central │ ──────────────────> │  ESP32-C3    │ ──────────────> │  SBC/Device  │
│  (Phone/PC)  │ <────────────────── │  Bridge      │ <────────────── │  (Console)   │
└──────────────┘   BLE Notify       └──────────────┘    UART RX      └──────────────┘
```

### MTU and Frame Format

- **ATT MTU**: 247 bytes (negotiated)
- **LE Data Length**: 251 bytes
- **Reliable UART Frame**: 12-byte header + up to 232 UART bytes
- **Fallback**: 20-byte chunks for smaller MTU negotiations

The host terminal prints the detected write chunk size when it connects.

## BLE terminal

`tools/linkr_ble_terminal.py` is the current host reference client. It connects
to a Linkr Bee, verifies Management API v1 and Device ID, uses Reliable UART for
terminal bytes, and keeps management responses separate. The advertised name is
display-only; the default is `Linkr Bee XXXX`, where `XXXX` is the last four hex
digits of the hardware MAC.

Install the host dependency if needed (`--help`/`--version` do not need it):

```sh
python3 -m pip install bleak
```

- `--scan` lists **all** nearby devices (unnamed ones show `(unknown)`) with
  their RSSI, and exits unless another action or an explicit `--address` was
  given. When it continues, that scan result is reused instead of rescanning.
- In terminal mode the CLI sends `stty rows/cols` to the target when it sees an
  **idle shell prompt** (same rule and same command string as
  `web/terminal_geometry.js`), and re-sends it after a window resize
  (SIGWINCH). It stays quiet while the prompt is busy so the line cannot be fed
  to a running command.
- A device that disappears mid-session exits with code `3`; leaving the
  terminal with the escape key (default `Ctrl-]`, and the hint follows
  `--escape`) exits with `0`.

### C terminal for Linux or Linkr Buildroot

A Linux-only reference implementation written in C is provided in
`tools/linkr_ble_terminal.c`. It talks to BlueZ over the system D-Bus using
`libdbus-1` directly, without GLib. This keeps the userspace dependency small,
but it still requires a working Linux BLE central stack underneath it.
The C program speaks legacy NUS for the terminal, and Management Service v1
for the advertised BLE name: `--query-ble-name`, `--rename-ble NAME`, and
`--reset-ble-name` read Protocol Info and the Device ID first, and are refused
on legacy NUS-only firmware. Use the Python or Web client for the remaining
Management v1 controls (WiFi, WebDAV, UART) and for Reliable UART.

Runtime path:

```text
linkr_ble_terminal_c
  -> libdbus-1
  -> dbus-daemon --system
  -> bluetoothd / org.bluez
  -> hci0
  -> AIC8800D80 BT UART/HCI
```

On a desktop Linux system with BlueZ development files installed:

```sh
cd tools && make
./linkr_ble_terminal_c --help
./linkr_ble_terminal_c
```

Its exit codes match the Python client -- `0` ok, `1` error, `2` bad arguments,
`3` device disconnected mid-session -- so a script can tell the two apart without
reading their output; the *flags* do not match, and the table above is the whole
Management v1 surface it exposes.
- `--version`; `--quiet` suppresses progress only, errors always print.
- Long options also accept `--option=value`; a missing value reports
  `--opt requires a value` instead of the misleading `unknown option`.
- `--help` writes to stdout (errors and the usage hint go to stderr), and
  argument errors point at `--help`.
- An incomplete escape such as `--escape '^'` is rejected (it used to be
  accepted as the literal byte `^`), and the exit hint follows `--escape`
  instead of always claiming `Ctrl-]`.
- `--scan` lists **all** nearby devices (unnamed ones show `(unknown)`) and
  exits unless another action or an explicit `--address` was given.
- A `--log-file` that cannot be opened fails before any Bluetooth work
  (it used to warn and continue, silently losing the log).
- Device matching prefers an exact name over a prefix, and NUS-advertising
  devices over others within each kind.

The tests live in `tests/test_terminal_cli_c.py`: the pure helpers (argument
validation, name prefixing, escape naming, Enter translation) are compiled
straight out of the C source into a host harness with no Bluetooth or D-Bus,
and the argument surface is driven against a real binary built with `-Werror`.

For Linkr Buildroot, do not expect to compile this binary on the target rootfs.
The current Linkr image is uClibc based and does not include `gcc`, `make`,
`pkg-config`, or `dbus/dbus.h`. Build it with the same Buildroot SDK/toolchain
that produced the Linkr rootfs, and link against that sysroot's `libdbus-1`.

Example cross build with a Buildroot staging sysroot:

```sh
cd tools
make clean
make \
  CC=/path/to/buildroot-sdk/bin/arm-linux-gcc \
  SYSROOT=/path/to/buildroot/output/staging
```

If the SDK provides a target-aware `pkg-config`, use it instead:

```sh
cd tools
make clean
make \
  CC=/path/to/buildroot-sdk/bin/arm-linux-gcc \
  PKG_CONFIG=/path/to/buildroot-sdk/bin/pkg-config
```

Minimum Linkr runtime requirements:

- system D-Bus running at `/run/dbus/system_bus_socket`
- `libdbus-1.so` in the target rootfs
- BlueZ `bluetoothd` installed and running on the system bus
- D-Bus name `org.bluez` visible on the system bus
- one usable Bluetooth controller such as `/sys/class/bluetooth/hci0`
- AIC8800D80 Bluetooth firmware loaded and attached through UART HCI

The Linkr image inspected during bring-up already had `dbus-daemon` and
`/usr/lib/libdbus-1.so`, but it did not yet have `bluetoothd`, `org.bluez`, or
`hci0`. In that state the C terminal can start far enough to connect to D-Bus,
then fails with `no BlueZ adapter found`.

Useful target-side checks:

```sh
dbus-send --system --dest=org.freedesktop.DBus \
  --type=method_call --print-reply / org.freedesktop.DBus.ListNames

bluetoothd -n -d
bluetoothctl list
hciconfig -a
ls -l /sys/class/bluetooth
```

The legacy C terminal supports raw NUS terminal and scan/loopback workflows,
and it reads and renames the advertised BLE name over Management Service v1.
Its other management flags are not compatible with API v1; use the Python client
for configuration and diagnostics:

```sh
./linkr_ble_terminal_c --loopback-test A --no-terminal
./linkr_ble_terminal_c --scan
./linkr_ble_terminal_c --query-ble-name --no-terminal
./linkr_ble_terminal_c --rename-ble 'Bench Bee' --no-terminal
python3 tools/linkr_ble_terminal.py --query-info --no-terminal
```

Query the bridge UART settings and exit:

```sh
python3 tools/linkr_ble_terminal.py --query-uart --no-terminal
```

Set the SBC UART mode, then open the terminal:

```sh
python3 tools/linkr_ble_terminal.py --uart 115200,8,n,1,n
```

Open the terminal without changing UART settings:

```sh
python3 tools/linkr_ble_terminal.py
```

Build a standalone macOS executable:

```sh
tools/build_terminal_binary.sh
```

Run the packaged terminal:

```sh
./dist/linkr-bee-terminal --uart 115200,8,n,1,n
```

Capture raw SBC console bytes while viewing them:

```sh
./dist/linkr-bee-terminal --uart 115200,8,n,1,n --log-file sbc-console.log
```

If the target does not echo typed characters, use line mode or local echo while
debugging input:

```sh
./dist/linkr-bee-terminal --uart 115200,8,n,1,n --line-mode --enter cr
./dist/linkr-bee-terminal --uart 115200,8,n,1,n --local-echo --debug-io
```

With GPIO21 shorted to GPIO20, run a BLE-to-UART-to-BLE loopback check:

```sh
./dist/linkr-bee-terminal --loopback-test A --no-terminal
```

Useful options:

- `Ctrl-]`: exit the terminal
- `--query-info --no-terminal`: read firmware and runtime diagnostics
- `--query-ble-name --no-terminal`: read the advertised BLE name
- `--rename-ble NAME --no-terminal`: set the advertised BLE name
- `--reset-ble-name --no-terminal`: restore the MAC-derived BLE name
- `--wifi-scan --no-terminal`: list nearby 2.4 GHz WiFi networks through the bridge
- `--loopback-test A --no-terminal`: send `A` and require `A` back
- `--scan --no-terminal`: list nearby BLE devices
- `--address <BLE-address-or-UUID>`: connect without scanning by name
- `--enter crlf`: translate Enter to CRLF for targets that need it
- `--local-echo`: echo typed bytes locally
- `--line-mode`: send visible lines instead of raw keystrokes
- `--debug-io`: show BLE TX/RX byte traces
- `--log-file <path>`: append raw BLE RX bytes to a file
- `--ble-write-size <n>`: override the auto-detected BLE write chunk size
- `--wifi SSID --wifi-key-file <path>`: connect without the password in argv
  (`$LINKR_WIFI_PASSWORD` and a prompt work too)
- `--json`: write management responses and events as JSON lines, for scripts
- `--quiet`: print errors and results only
- `--print-completion <shell>`: print a bash / fish / zsh completion script,
  see below

### Shell completion

Both clients generate bash, fish and zsh completions. The scripts are produced
from each client's own option definitions, so a new option cannot be missed:

```sh
# bash, current session only
source <(tools/linkr_ble_terminal.py --print-completion bash)

# bash, installed once (needs bash-completion)
tools/linkr_ble_terminal.py --print-completion bash > \
  ~/.local/share/bash-completion/completions/linkr_ble_terminal.py

# zsh: any directory in $fpath, and the file name must be _linkr_ble_terminal
tools/linkr_ble_terminal.py --print-completion zsh > "${fpath[1]}/_linkr_ble_terminal"

# fish: the file is named after the command
tools/linkr_ble_terminal.py --print-completion fish > \
  ~/.config/fish/completions/linkr_ble_terminal.py.fish

# the C client works the same way
source <(./linkr_ble_terminal_c --print-completion zsh)
```

They complete option names, the values of `--enter` and `--print-completion`,
and paths for `--log-file` and `--wifi-key-file`. `--print-completion` does not
load bleak and does not need a device.

**Completion only applies when the client is invoked under that name, so the
command has to be findable** (on `PATH`). Installing a completion script is not
installing a program: `python3 tools/linkr_ble_terminal.py <TAB>` completes
nothing, because that is `python3`'s to complete. Install the client as a
command instead -- the PyInstaller build `linkr-ble-terminal`, a wrapper, or the
script on `PATH`. fish is the strictest of the three: it does not read the
completion file at all while the command is missing from `PATH`.

## Frontend UI review

Every frontend change is reviewed visually before it is finished: render the
demo (`sh tools/serve_web.sh 8090`, open `/?demo=board`) and capture
`cd mobile && node ui-review.mjs`, which writes phone/tablet/desktop screenshots
in both themes and both languages under `build-demo/ui-review/`. Compare them
with [DESIGN.md](../DESIGN.md), fix clipping/alignment/type/colour drift and
missing states, and record what was reviewed in the commit message. See
[AGENTS.md](../AGENTS.md) for the full checklist. UI modules are
capability-driven: when the connected board does not support a feature, hide
its card and, if needed, its section instead of leaving disabled controls.

## Web Bluetooth terminal

The browser terminal is an additional option, not a replacement for the Python
terminal. It uses Management Service v1 for controls and Reliable UART Service
v1 for terminal data; NUS remains available to separate legacy clients.

Serve it from localhost:

```sh
tools/serve_web.sh
```

Then open:

```text
http://127.0.0.1:8765/
```

Use Chrome or another Chromium browser with Web Bluetooth support.  Web
Bluetooth requires a secure context, so use `localhost` or HTTPS.  Device
selection must be triggered from the page's `Connect` button; browsers do not
allow a web page to scan and connect silently.  After the user authorizes a
device once, browsers that implement `navigator.bluetooth.getDevices()` let the
page restore that device after a refresh.  `Connect` or `Reconnect` can then
reuse the authorization without reopening the chooser.  If the saved device is
no longer available, the page clears it and falls back to the normal chooser on
the next attempt.  Browsers without `getDevices()` always use the chooser.

After a link that had been up is lost unexpectedly (the board went out of
range, was power-cycled, or the battery died; the LAN WebSocket closed), the
page redials on its own with a bounded backoff of 1, 2, 4, 8, 16 and 30 seconds
(six attempts). The status line shows the attempt/countdown and the Connect
button becomes **Cancel reconnect**. A successful redial appends
`[reconnect] Link restored automatically` and keeps the transcript, so the gap
stays visible; a successful manual `Disconnect` is never treated as a lost
link, and no input or command is replayed. If all attempts fail the page stops
and asks the user to press Reconnect.

The firmware places the Management Service UUID in the primary advertising
packet and the advertised name in the scan response. The default name is
`Linkr Bee XXXX` on every board, where `XXXX` is the last four hex digits of the
hardware MAC; `@n` can replace it with a custom name. The page filters the
browser device chooser by the Management Service UUID, which is more reliable
than name-only filtering on macOS Chromium browsers.

Plain static hosting has no bundler, so the assistant is shipped prebuilt in
`web/vendor/agent/`. Rebuild it after changing the agent runtime or upgrading the
SDK:

```sh
tools/build_agent_bundle.sh
```

`mobile/test/agent_bundle.test.mjs` fails when the committed bundle no longer
matches `BUILD.json`, the bundled sources or the installed package versions. The
Vite (Capacitor) and ArkWeb builds alias `web/agent_runtime.js` to the source
runtime and ignore this bundle.

A browser calls the configured model endpoint directly, so the endpoint must
answer the page's origin. Verified with an `OPTIONS` preflight from
`http://127.0.0.1:8765` (2026-09): DeepSeek, OpenAI, Moonshot, Zhipu,
SiliconFlow, Gemini and OpenRouter all return `access-control-allow-origin`
(echoing the origin or `*`), so they work without a proxy. Anthropic answers the
preflight only when the request carries
`anthropic-dangerous-direct-browser-access: true`, which the extra-headers field
in the AI settings sends. Groq refused both the preflight and the request from a
browser origin; an endpoint like that needs a proxy. A refusal is reported to the
user as a browser-side failure instead of a silent error.

The page can:

- connect to devices advertising the Linkr Management Service UUID
- restore the last authorized Linkr device after a page refresh for quick
  reconnect, when the browser supports `navigator.bluetooth.getDevices()`
- redial a BLE or LAN link automatically after an unexpected drop, with a
  bounded 1/2/4/8/16/30-second backoff, a visible attempt/countdown, and a
  Cancel action; user-initiated disconnects are never retried
- read API version and stable Device ID, and subscribe to separate management
  indications and Reliable UART indications
- keep firmware/runtime diagnostics collapsed by default; expanding the panel
  queries the device, and the data can also be refreshed on demand
- scan nearby 2.4 GHz WiFi networks and fill separate SSID/password fields
  without writing the password to the application's `localStorage`
- capture input directly inside xterm.js and write each keystroke to the RX
  characteristic; remote shells therefore receive native Tab completion,
  command-history arrows, backspace, Ctrl-C, and pasted text
- query or set UART mode with `@u?` and `@u=...`
- adjust line ending and BLE write chunk size
- switch between the system monospace stack and common locally installed Nerd
  Fonts, with a Powerline/Nerd glyph preview; the selection is persisted for
  the current browser origin, but the Nerd font files themselves are not
  bundled. The only bundled face is a BabelStone Pseudographica subset for the
  Unicode 13/16 legacy-computing blocks (`web/fonts/`), because desktop
  monospace stacks render those ANSI-art glyphs as .notdef
- render terminal control sequences through xterm.js, including cursor movement,
  line erasing, readline redraws, 16-color, 256-color, and truecolor SGR
- expand the terminal to fullscreen and automatically refit its rows and columns
  when the viewport or control-panel width changes
- detect common Bash/BusyBox `$ ` and `# ` prompts and synchronize the remote
  serial TTY with `stty rows <rows> cols <cols>` after login; synchronization
  waits for an empty input line in the normal terminal buffer, including checks
  for pending input and command text to the right of the cursor. Incoming login
  prompts and Linux boot banners invalidate the size cache even if the accessory
  stays connected. Prompt detection is heuristic and supports common plain-text
  Linux consoles; custom prompts may not be recognized. Native phone shells skip
  this remote sync when the soft keyboard changes the local viewport
- show optional local echo and debug I/O traces
- save received bytes as a log file

After connecting, the page focuses the terminal automatically. Click or tap the
terminal whenever it loses focus, then type directly in it; there is no separate
line-input box. BLE writes are serialized so fast typing and paste operations do
not start overlapping GATT writes. The on-screen `Ctrl-C` button remains
available for touch devices.

This is useful for quick access on a machine that already has Chrome. The fixed
xterm.js and addon-fit versions are bundled under `web/vendor`, so the terminal
also works on an offline provisioning network.

---

## Mobile apps

The same terminal UI, Management v1 implementation, and Reliable UART v1
implementation can also be packaged as phone apps. The browser remains an
independent option.

| Platform | Native integration | Current repository state |
| --- | --- | --- |
| Android | Capacitor and native BLE plugin | Project generated; web assets and plugin sync verified |
| iOS | Capacitor and CoreBluetooth plugin | Project generated; web assets and plugin sync verified |
| HarmonyOS NEXT | ArkWeb UI and ArkTS BLE host over `JavaScriptProxy` | API 26 Stage project implemented; ArkTS type check and unsigned HAP build verified, device validation pending |

Terminal layout and touch behavior intentionally differ by surface:

| Surface | Remote tty size | Soft keyboard | History and copy |
| --- | --- | --- | --- |
| Browser Web / Pages | Synchronized with `stty` after login and on layout changes | Follows the browser viewport | Wheel, trackpad, or touch drag; select and copy |
| Desktop Rust TUI | Synchronized with the same `stty rows <rows> cols <cols>` command at the next idle shell prompt; re-sent when the window, the rail or the assistant panel changes the pane's width | The pane follows the terminal window | Pane scrollback, drag selection, and the copy chord; see `tools/linkr-tui/README.md` |
| Android / iOS / HarmonyOS native shell | One `stty` per connection at the first idle prompt, so a full-screen program starts at the size the pane has with the keyboard away; "Automatically sync target size" keeps it following later resizes. The keyboard itself never moves the tty | Local WebView shrinks and refits its rows; restored on close; the settings drawer closes the IME before sliding and composites on the GPU | Swipe scrolls `term.scrollLines()`; tap opens the keyboard; long press selects the word under the finger and shows two draggable handles, one per edge, to adjust the selection character by character or across lines; a floating Copy pill copies it, and a long hold never opens the keyboard. Copy keeps the selected text even when the WebView drops its own DOM selection, and copying does not steal focus. With the keyboard open the same long press/drag still selects and copies, and the same swipe still scrolls. The keyboard button follows the IME actually on screen |

A native shell resizes its own viewport for the soft keyboard, so a keyboard
open/close is local display state and never a request to reflow the remote
console: `onTerminalResize` ignores a pane that shrank while the keyboard is up,
and `scheduleTerminalGeometrySync` holds while it is open. What a native shell
does send is one `stty` per connection, at the first idle prompt — the size a
full-screen program reads when it starts, which is otherwise the tty's boot-time
80x24. Turning on "Automatically sync target size" (Terminal settings, native shells only)
keeps the target following later resizes as well; the switch is hidden in a
browser build, which always syncs. Changing this preference preserves the
confirmed size and any pending readback; turning it off cancels queued automatic
resizes, including the resize normally sent after a full-screen program exits.

Both surfaces offer **Sync to current window** in Terminal settings. It requests
one resize without changing the automatic-sync preference. A busy shell,
alternate-screen program or open soft keyboard holds the request until a safe
idle prompt; disconnect, reboot and ownership changes discard it. Completion is
shown only after the current nonce's `stty size` readback, and an unconfirmed
request is never automatically retried. Another click explicitly requests a
fresh readback, including when the window size itself has not changed.

The desktop TUI sends the same command as the web and Python clients, and only
at an idle shell prompt: local typing, a pending line-mode buffer, or any target
output that is not a prompt clears the gate until the shell returns one. The
pane is sized to the painted centre, so opening or closing the rail or the
assistant panel changes the emulator width and queues the same size for the
target. A target tty that keeps an old width wraps readline's prompt onto the
same row, which is what makes a long `user@host:~$` prompt look overwritten.

If the pane shows `�` or a broken progress bar, inspect the actual diagnostic
counters before attributing it to transport loss or rendering. `@i?` reports
UART RX drops, disconnected BLE drops, UART TX queue drops, and Reliable UART
indication retries, timeouts and maximum wait time. Sustained high-rate output
can fill the UART RX ring when BLE delivery cannot keep up. UART forwarding,
WebSocket and log capture still share the same worker; this firmware does not
include a separate BLE sender or guarantee that a slow central cannot stall
the other sinks. Reduce the target console's baud rate if drops increase;
the TUI's legacy NUS path is best effort and has no retry.

Build the shared assets and synchronize the generated Android/iOS projects:

```sh
cd mobile
npm install
npm run build
npm run cap:sync
npm run build:harmony:hap
```

See [`mobile/README.md`](../mobile/README.md) for Android/iOS requirements and
[`harmonyos/README.md`](../harmonyos/README.md) plus
[`harmonyos/BRIDGE_PROTOCOL.md`](../harmonyos/BRIDGE_PROTOCOL.md) for the HarmonyOS
host contract, debug signing, and host-side tests. The first mobile release is
foreground-only. The firmware requires an encrypted, bonded BLE link. C3/C5 gate
new pairings on GPIO1; WROOM ships with the pairing check off, and uses GPIO4
only when `CONFIG_LINKR_BLE_BRIDGE_PAIRING_GPIO_AUTH=y`. See
[pairing and recovery](BLE_PAIRING.md) for the authorization and recovery rules.

---

## Watchdog and fault recovery

Default firmware enables `CONFIG_LINKR_BLE_BRIDGE_WATCHDOG=y`. Six independent
task-watchdog channels supervise startup, the system workqueue, UART RX/TX, and
management request/TX. A worker that stops reaching progress checkpoints for
60 seconds triggers a cold reboot. Idle queues wake once per second to report
that their worker is alive; UART silence and a disconnected BLE/WiFi link do not
count as failures. Confirmed BLE fragments also report progress during long
transfers. Heartbeats are throttled to once per second to keep UART overhead low.

The board's `watchdog0` is the hardware fallback, with a configured window of
10 seconds (`TASK_WDT_MIN_TIMEOUT=5000` plus `TASK_WDT_HW_FALLBACK_DELAY=5000`).
It resets the chip if the kernel timer/interrupt path stops running; actual reset
timing depends on the SoC driver's watchdog stages. CPU exceptions, kernel
panics and detected stack overflows use a fatal handler that flushes available
logs and reboots. The hardware fallback remains armed if the fatal log path hangs.
Boot logs report the reset-cause bitmask when the hardware supports it.

Recovery does not erase settings, BLE bonds, WiFi credentials, or the bound
target ID. It does interrupt active transfers. This detects stalled supervised
workers, not every possible network or application fault; a live worker does
not prove that a remote service is reachable.

For debugging, disable `CONFIG_LINKR_BLE_BRIDGE_WATCHDOG` in a local extra config.
The task timeout can be changed with
`CONFIG_LINKR_BLE_BRIDGE_WATCHDOG_TIMEOUT_MS` (default `60000`, minimum `30000`).
Host tests cover heartbeat isolation, startup completion, timeout/fatal recovery,
and initialization failures. On 2026-10-23, an ESP32-C3 AZ with 4 MiB flash passed
one-shot physical fault injection: blocking the system workqueue rebooted after
59.0 s, a kernel panic and an illegal CPU instruction each rebooted in about
0.04 s, and disabling interrupts in an infinite loop produced `TG0WDT_SYS_RST`
after 20.0 s. The latter is the observed two-stage hardware reset latency, not
the configured 10 s window. Each case reached bridge-ready again. Production
firmware was restored without injection hooks, its bytes matched flash readback,
and encrypted BLE diagnostics succeeded after more than 75 s of stable operation.
BLE identity, bond keys, and the bound target record retained their original
values; GATT cache metadata and new default settings were updated normally.

C5 hardware recovery is verified on the devkit. With a temporary hook that
blocked the system workqueue 15 s after boot, the hardware watchdog reset the
chip after about 13 s — the ROM reported `rst:0x7 (TG0_WDT_HPSYS)` and
`PRO CPU has been reset by WDT`, and the application logged reset cause
`0x00000010` (`RESET_WATCHDOG`). Four consecutive injections each came back to
bridge-ready within 1.3 s with the same BLE identity, name and bond records.
C5 reaches the hardware fallback before the 60 s task channel fires, so that
task-watchdog path stays covered by the C3 run above. The released image was
reflashed afterwards and ran 75 s without a reset. WROOM reset behaviour still
requires physical verification.

Simple-boot images now include the ROM-visible SHA-256 digest. Zephyr v4.5.0's
`elf2image --ram-only-header` output omits it; Linkr's build module fills existing
zero padding with the digest and adjusts the loader's scan past it. File size
and the addresses of the hidden Flash segments remain unchanged. The module
copies the pinned loader into the build directory, leaving the external Zephyr
checkout untouched, and stops configuration if the expected upstream code changes.
MCUboot and builds without binary output are excluded.

`python3 tools/esp_simpleboot_image.py --check build/zephyr/zephyr.bin` verifies the RAM
checksum and ROM digest; CI checks every packaged firmware image. As specified
in the [ESP image format](https://docs.espressif.com/projects/esptool/en/latest/esp32c3/advanced-topics/firmware-image-format.html),
this simple-boot digest covers the ROM-visible RAM image, not the hidden mapped
Flash segments; release `SHA256SUMS` and flash readback still check the whole
file. Do not apply the formatter alone to an old image without the matching
loader. The earlier C3/C5 startup and fault-recovery checks used 4.4.1.
Bee X1.0 has since exercised 4.5 boot, BLE loopback, WiFi scans and UART
receive at line rate as described above. Other boards and WiFi/LAN/upload
workloads still require hardware validation with the new memory budgets.

## Validation status

What each layer has actually been exercised against. A successful build, a host
test run, or a simulator launch is not end-to-end acceptance on the target
hardware.

The 4.5 migration also rendered the board and About surfaces at 338, 390, 834
and 1440 px in English/Chinese and light/dark themes. The About page displays
4.5.0 without horizontal overflow. Screenshots are in `build-demo/ui-review/`.

| Layer | Verified in this repository | Still requires hardware |
| --- | --- | --- |
| Firmware builds | Six targets including `esp32_devkitc/esp32/procpu` build locally on Zephyr v4.5.0 with controller security, PSRAM placement and ROM image checks; Bee X1.0 also passed boot, BLE binary loopback, WiFi scans and a 60-second UART line-rate RX test with stack watermarks | Other boards' 4.5 runtime acceptance, WiFi association/LAN/uploads, and remote CI on the published revision |
| Host protocol tests | `tests/` compiles and drives the production management, security, target-binding, WebDAV, and HCI-order code paths, including the C3/C5 build guards | Real SMP pairing, NVS persistence, radio behaviour |
| BLE terminal | Web, Python, and C clients, plus the browser regression suite for Reliable UART sequencing, reassembly, and session boundaries | Pairing, MTU negotiation, and reconnect behaviour per platform |
| Browser flasher | Web Streams and browser regressions cover release of the loader reader across baud changes, port reuse, exclusive flash/reset operations, and ROM error reporting. On native USB, an explicit download-mode message permits another EN pulse. A Zephyr banner confirms boot. The X1.0 also offers a C3 watchdog reset on its native USB port. The Chinese flash page was rendered at 338, 390, 834 and 1440 px in light and dark themes | Physical EN timing, USB re-enumeration, and an end-to-end flash on supported boards and browsers |
| Rust TUI | Bee X1.0 ran the Reliable UART path (`link: Reliable UART`, `@i?` sequence counters advancing, line input reaching a live target shell), the wrong-board reconnect fix, the F6/F7/F8 order, and console ownership: read-only and in-control badges, automatic claim of a free console, idle hand-over on typing, and a refused claim while another session was typing. Release, hand-over, the one-question ownership wait, and the LAN `@control …` text-frame path are covered by host tests, as are the reliable-write shutdown when the transmit characteristic disappears and the rule that a session joining a busy console does not claim it when it later frees up. The CLI shares the same session: `--query-control`, `--control …` and the send gate are exercised through `App` by the same tests | A second physical host for a live `yield`/hand-over, because one host adapter can expose both processes as a single session; LAN ownership against a real bridge |
| WiFi, LAN bridge, WebDAV | Host tests and the browser suite; the WS token handshake is covered on both sides | Association, BLE/WiFi coexistence, upload against a real endpoint |
| Assistant (Agent mode) | Node and browser suites cover the execution policy, evidence handling, and task recovery | Command execution and profile recovery on a real target; details in [AGENT_VALIDATION.zh-CN.md](AGENT_VALIDATION.zh-CN.md) |
| Phone apps | Shared web assets build and type-check; Android/iOS/HarmonyOS projects are synchronized with the terminal UI; browser regressions cover Termux-style touch scrolling, tap-to-open keyboard, native-shell long-press selection with two draggable handles (both with the keyboard closed and open), the floating Copy pill, copy surviving a WebView selection clear, native browser selection without custom dots, Copy writing nothing with no selection, selected wrapped lines preserving boundary spaces, a clipboard fallback that keeps focus and selection, a long hold never opening the keyboard, IME-aware keyboard-button state, and local keyboard layout without remote `stty` | Android, iOS, and HarmonyOS Bluetooth LE on physical devices |

---

## Configuration Reference

### UART Configuration

| Config Option | Default | Description |
|---------------|---------|-------------|
| `CONFIG_LINKR_BLE_BRIDGE_UART_BAUD_RATE` | `115200` | UART baud rate |
| `CONFIG_LINKR_BLE_BRIDGE_UART_DATA_BITS_*` | `8` | Data bits (5/6/7/8) |
| `CONFIG_LINKR_BLE_BRIDGE_UART_PARITY_*` | `none` | Parity (none/odd/even) |
| `CONFIG_LINKR_BLE_BRIDGE_UART_STOP_BITS_*` | `1` | Stop bits (1/2) |
| `CONFIG_LINKR_BLE_BRIDGE_UART_FLOW_CONTROL_*` | `none` | Flow control (none/rtscts) |

### WiFi Configuration

| Config Option | Default | Description |
|---------------|---------|-------------|
| `CONFIG_WIFI_ESP32` | `y` | Enable ESP32 WiFi driver |
| `CONFIG_WIFI_USAGE_MODE_STA` | `y` | Station mode |
| `CONFIG_LINKR_BLE_BRIDGE_PERSIST_CREDENTIALS` | `n` | Save WiFi PSK to flash (requires secure boot + flash encryption) |

### WebSocket Bridge Configuration

| Config Option | Default | Description |
|---------------|---------|-------------|
| `CONFIG_LINKR_BLE_BRIDGE_WS_BRIDGE` | `y` | Enable WebSocket bridge |
| `CONFIG_LINKR_BLE_BRIDGE_WS_BRIDGE_PORT` | `80` | WebSocket server port |
| `CONFIG_LINKR_BLE_BRIDGE_WS_BRIDGE_MAX_CLIENTS` | `2` | Max concurrent clients |
| `CONFIG_LINKR_BLE_BRIDGE_WS_BRIDGE_AUTH_TOKEN` | *(empty)* | Optional auth token (first text frame) |

### BLE Configuration

| Config Option | Default | Description |
|---------------|---------|-------------|
| `CONFIG_LINKR_BLE_BRIDGE_CONTROL_COMMANDS` | `y` | Enable management commands (`@u`, `@w`, `@d`, etc.) |
| `CONFIG_LINKR_BLE_BRIDGE_STACK_DIAGNOSTICS` | `n` | Enable `@k?`; selects `CONFIG_INIT_STACKS` (one boot memset of every stack) |
| `CONFIG_LINKR_BLE_BRIDGE_FIRMWARE_VERSION` | `0.1.2` | Reported firmware version |

### Test Configuration

| Config Option | Default | Description |
|---------------|---------|-------------|
| `CONFIG_LINKR_BLE_BRIDGE_TEST_UART_ECHO` | `n` | Enable UART RX echo loopback |
| `CONFIG_LINKR_BLE_BRIDGE_TEST_UART_TX` | `n` | Enable periodic UART TX frames |
| `CONFIG_LINKR_BLE_BRIDGE_TEST_UART_TX_INTERVAL_MS` | `1000` | TX frame interval (ms) |
| `CONFIG_LINKR_BLE_BRIDGE_TEST_UART_TX_PAYLOAD` | `linkr-ble-uart-test\r\n` | TX frame payload |

### Board Pinout (ESP32-C3 Super Mini)

| Function | GPIO | Description |
|----------|------|-------------|
| UART RX | GPIO20 | Receive data |
| UART TX | GPIO21 | Transmit data |
| Activity LED | GPIO8 | Blue LED, flashes on UART activity |
| Factory Reset | GPIO0 | Short to GND during boot to reset |
