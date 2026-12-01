# Machine monitor

Two cards on Admin → Maintenance show the machine now: **System** (CPU overall and per core, RAM, the data folder's disk with read and write speed) and **Graphics cards** (every NVIDIA and AMD card: memory, utilization, temperature, power, PCIe link). Ported from the llama.cpp config GUI, with AMD added.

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

`utility/gpu.ts`, `utility/system-stats.ts`, `models/monitor.ts`, `types/monitor.ts`; on the client `SystemCard.vue`, `GpuCard.vue`, `MeterBar.vue`, `common/monitor.ts` (text and thresholds) and `common/use-monitor.ts` (polling). The cards take their data as props, so they can be reused smaller elsewhere.
