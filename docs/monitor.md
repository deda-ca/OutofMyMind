# Machine monitor

One card on Admin → Maintenance, **System monitor**, shows the machine now: a small card for every NVIDIA and AMD graphics card (memory, utilization, then temperature, power and PCIe link spread across one line), and below them a small **System** card (CPU overall and per core, RAM, the data folder's disk with read and write speed). Ported from the llama.cpp config GUI, with AMD added.

## The mini monitor in the menu

The open side menu ends with a small version of the same figures, above the version line (`MiniMonitor.vue`, put there through the `footer` slot of `SideNavLayout` / `SideNav`). It shows bars only, no figures: for each graphics card a heading (the card's name, with a `NVIDIA 0` / `AMD 0` pill at the right) with **Mem** (memory) and **Util** (utilization), then a line with temperature, power and PCIe link; then **System** with **CPU**, the per-core strip, **Ram** and **Disk**. In the icon strip it is not rendered, and it polls (`use-monitor.ts`) only while it is on screen.

## Route

`GET /system/monitor` (signed in) returns `{ system, gpus }` (`MonitorView`, `api.monitor.get()`). `gpus` is empty when the host has no card or driver the server can read. The page asks every 2 seconds (`use-monitor.ts`), pauses while the tab is hidden, and never has two reads in flight.

`MonitorModel` keeps only its last reading and reuses it for 900 ms, so several open pages cost one read and the CPU figure is always the change over a real interval. The first reading is taken at start-up, so the first request already has something to compare with.

## Where the figures come from

| Figure | Source |
| ------ | ------ |
| CPU, RAM | `os.cpus()` tick counts (usage is the change between two samples), `os.totalmem()` / `freemem()` |
| Disk space | `statfs` of the data folder |
| Disk speed | `/proc/diskstats`, whole disks only (Linux; none elsewhere and on the first sample) |
| NVIDIA | `nvidia-smi --query-gpu=…` (5 s timeout) |
| AMD | the amdgpu driver's sysfs files under `/sys/class/drm/card*/device`: `mem_info_vram_*`, `gpu_busy_percent`, `current_link_speed` / `_width`, and `hwmon/*/temp1_input` and `power1_average` (else `power1_input`) |

AMD needs **no ROCm tools**, only the amdgpu kernel driver. A card is read only when its vendor is `0x1002` and it has `mem_info_vram_total`. Its name is `product_name` when the card has one, else `lspci -mm` for its PCI slot, else `AMD GPU (<device id>)`; asked once per slot.

A figure a card doesn't report is `null` and its row is left out. Cards are `nvidia:<n>` and `amd:<n>`, NVIDIA first.

## Files

`utility/gpu.ts`, `utility/system-stats.ts`, `models/monitor.ts`, `types/monitor.ts`; on the client `MonitorCard.vue` (the card and the graphics cards in it), `SystemCard.vue` (the small system card inside it), `CoreStrip.vue` (the per-core bars), `MiniMonitor.vue` and `MiniMeter.vue` (the menu's version), `MeterBar.vue`, `common/monitor.ts` (text and thresholds) and `common/use-monitor.ts` (polling). The cards take their data as props, so they can be reused smaller elsewhere.
