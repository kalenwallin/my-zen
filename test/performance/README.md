# Native window startup benchmark

## Deferred spaces (Little Zen 0.6.0)

With 551 pins assigned explicitly across 19 spaces, the 2026-10-31 paired run produced these medians (eight windows per condition). The sidebar lookup helper was enabled in both conditions:

| Measurement | Clone all spaces | Clone current space | Reduction |
| --- | ---: | ---: | ---: |
| First paint | 501.5 ms | 235.5 ms | 53.0% |
| Zen ready | 638.5 ms | 291.5 ms | 54.3% |
| Pin rows created immediately | 551 | 29 | 94.7% |

The other 522 pins remained deferred. Every window retained all 551 pins in its serialized session and all 19 spaces. Selecting a pin in another space passed in both conditions. [Saved timing samples](spaces-2026-10-31.json).

```sh
LITTLE_ZEN_BENCHMARK_LABEL=deferred-spaces-paired \
LITTLE_ZEN_BENCHMARK_SCRIPT=1 \
LITTLE_ZEN_BENCHMARK_PAIRED_SPACES=1 \
LITTLE_ZEN_BENCHMARK_TABS=551 \
LITTLE_ZEN_BENCHMARK_SAMPLES=16 \
zsh test/performance/run.sh
```

The fixture now assigns a workspace ID to every synthetic pin before pinning it, and verifies that only the active space's rows are created. Earlier lookup-helper measurements below used the previous fixture, whose pins could restore into a single space; compare conditions within a run rather than comparing absolute times across those fixtures.

## Sidebar lookup helper (Little Zen 0.5.0)

On 2026-10-31, Zen 1.24b with Little Zen loaded in both conditions produced these medians for 551 pins across 19 spaces (eight windows per condition):

| Measurement | Helper off | Helper on | Reduction |
| --- | ---: | ---: | ---: |
| First paint | 556 ms | 467.5 ms | 15.9% |
| Zen ready | 816 ms | 694.5 ms | 14.9% |

All 16 windows preserved all pins and spaces. Deferred pin selection passed with the helper both on and off. The automated suite passed 119 checks. Native keyboard and extension palette popup checks in the visible suite remain inconclusive because the test instance could not retain macOS focus. [Saved timing samples](startup-2026-10-31.json).

This opens normal, synced Zen windows through the same `OpenBrowserWindow()` path as Cmd+N. It creates 19 synthetic spaces and tests 0, 100 and 551 pinned tabs. Each pin uses a local `data:` page; the benchmark never reads or copies real tabs, history, cookies, or extensions.

Run the native baseline:

```sh
zsh test/performance/run.sh
```

Compare the startup helper on and off while keeping the rest of Little Zen loaded:

```sh
LITTLE_ZEN_BENCHMARK_LABEL=paired \
LITTLE_ZEN_BENCHMARK_SCRIPT=1 \
LITTLE_ZEN_BENCHMARK_PAIRED=1 \
LITTLE_ZEN_BENCHMARK_TABS=551 \
LITTLE_ZEN_BENCHMARK_SAMPLES=16 \
zsh test/performance/run.sh
```

Paired runs use off/on/on/off ordering to reduce warmup and timing drift. Results go to `results/<label>/windows.json`. `firstPaint` measures the first `MozAfterPaint` after opening the window. `ready` waits for `gZenStartup.isReady`, polled every 20 ms. Every sample checks the created plus deferred pin count, full serialized pin count, space count and synced-window state. The final two samples also select a deferred pin in another space and verify that its page loads.

`LITTLE_ZEN_BENCHMARK_OPTIMIZE=1` loads only the startup helper, without the rest of Little Zen. `LITTLE_ZEN_BENCHMARK_PROFILE=1` records a Gecko profile for the first sample; `all` records every sample. Headless mode is available with `LITTLE_ZEN_BENCHMARK_HEADLESS=1`, but visible windows should be used for display timing.

The runner copies fx-autoconfig's loader into a throwaway profile, then removes that profile on exit. It leaves the installed app and real profiles untouched. The test process quits itself after finishing.

The native profile showed repeated `.zen-workspace-scroll-to-tab` searches in `ZenSpace.mjs` while restoring tabs. The helper uses a live class collection for that exact selector, which preserves first-match behavior as nodes change and leaves other selectors to Zen. It waits for the workspace custom element to be defined so it takes effect before the first paint.

Zen 1.24b already enables `browser.sessionstore.restore_pinned_tabs_on_demand` by default. Changing that preference is not part of this optimization. These synthetic results exclude user extensions and custom styling, so they estimate the improvement to the native path rather than predict an exact time for a real profile.
