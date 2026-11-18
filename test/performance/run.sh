#!/bin/zsh
# Benchmarks native Cmd+N with synthetic session data; real profiles stay untouched.
set -eu
setopt NULL_GLOB
HERE=${0:A:h}
APP=${ZEN_APP:-"/Applications/Zen Browser.app"}
SUPPORT="$HOME/Library/Application Support/zen"
RESULTS="$HERE/results/${LITTLE_ZEN_BENCHMARK_LABEL:-native}"
UTILS=${FX_AUTOCONFIG_UTILS:-}
if [[ -z "$UTILS" ]]; then
  boot_files=("$SUPPORT"/Profiles/*/chrome/utils/boot.sys.mjs)
  UTILS=${boot_files[1]:h}
fi
PROFILE=$(mktemp -d "${TMPDIR:-/tmp}/little-zen-perf.XXXXXX")
trap 'rm -rf "$PROFILE"' EXIT
mkdir -p "$PROFILE/chrome/JS" "$RESULTS"
rm -f "$RESULTS/windows.json"
cp -R "$UTILS" "$PROFILE/chrome/utils"
cp "$HERE/window-startup.sys.mjs" "$PROFILE/chrome/JS/"
cp "$HERE/../user.js" "$PROFILE/user.js"
if [[ ${LITTLE_ZEN_BENCHMARK_SCRIPT:-0} == 1 ]]; then
  cp "$HERE/../../src/littlezen.sys.mjs" "$HERE/../../src/littlezen-extensions.sys.mjs" \
    "$HERE/../../src/littlezen-findbar.sys.mjs" "$HERE/../../src/littlezen-performance.sys.mjs" \
    "$HERE/../../src/littlezen-spaces.sys.mjs" "$PROFILE/chrome/JS/"
fi
if [[ ${LITTLE_ZEN_BENCHMARK_OPTIMIZE:-0} == 1 ]]; then
  cp "$HERE/../../src/littlezen-performance.sys.mjs" "$PROFILE/chrome/JS/"
fi
flags=(--profile "$PROFILE" --new-instance)
if [[ ${LITTLE_ZEN_BENCHMARK_HEADLESS:-0} == 1 ]]; then
  flags=(--profile "$PROFILE" --no-remote --headless)
fi
LITTLE_ZEN_BENCHMARK_RESULTS="$RESULTS" perl -e 'alarm 240; exec @ARGV' \
  "$APP/Contents/MacOS/zen" $flags > "$RESULTS/run.log" 2>&1
python3 - "$RESULTS/windows.json" <<'PY'
import json, sys
d=json.load(open(sys.argv[1]))
for sample in d['samples']:
 print(json.dumps(sample))
if not d.get('done'):
 raise SystemExit(d.get('error','Benchmark did not finish'))
PY
