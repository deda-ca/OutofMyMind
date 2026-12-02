# Machine monitor

The machine now, as a small monitor at the bottom of the open side menu (below). Ported from the llama.cpp config GUI, with AMD added. The large version, a **System monitor** card on Admin → Maintenance, was removed in favour of the mini one; it is kept in the git tag `monitor-full-view` (`git show monitor-full-view`; its files were `MonitorCard.vue`, `SystemCard.vue` and `MeterBar.vue`).

## The mini monitor in the menu

The open side menu ends with a small version of the same figures, above the version line (`MiniMonitor.vue`, put there through the `footer` slot of `SideNavLayout` / `SideNav`). It shows bars only, no figures: for each graphics card a heading (the card's name, with a `NVIDIA 0` / `AMD 0` pill at the right) with **Mem** (memory) and **Util** (utilization), then a line with temperature, power and PCIe link; then **System** with **CPU**, the per-core strip, **Ram** and **Disk**. In the icon strip it is not rendered, and it polls (`use-monitor.ts`) only while it is on screen.

It has three states, remembered in this browser (`jarvis.monitor.mode`); a **double click** anywhere on it goes to the next (full → mini → docked), and the docked icon is a button that a **single click** turns back into full: **full** (as above), **mini** (as full without the temperature/power/PCIe line, the per-core strip and the disk: each card's name, **Mem** and **Util**, then **System** with **CPU** and **Ram**) and **docked** (one small gauge icon button). `MiniMonitor.vue` holds the state and `MonitorPanel.vue` the bars; the panel polls only while it is mounted, so a docked monitor makes no requests.

## Route

`GET /system/monitor` (signed in) returns `{ system, gpus }` (`MonitorView`, `api.monitor.get()`). `gpus` is empty when the host has no card or driver the server can read. The mini monitor asks every 2 seconds (`use-monitor.ts`), pauses while the tab is hidden, and never has two reads in flight.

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

`utility/gpu.ts`, `utility/system-stats.ts`, `models/monitor.ts`, `types/monitor.ts`; on the client `MiniMonitor.vue`, `MonitorPanel.vue` and `MiniMeter.vue` (the menu's monitor), `CoreStrip.vue` (the per-core bars), `common/monitor.ts` (text and thresholds) and `common/use-monitor.ts` (polling).
