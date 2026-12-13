#!/bin/zsh
# Tests Little Zen against the installed Zen, using a throwaway profile. Neither
# the app nor your real profiles are modified.
#
# Overrides:
#   ZEN_APP              Path to the Zen app bundle
#   FX_AUTOCONFIG_UTILS  Path to an fx-autoconfig chrome/utils folder
#   LITTLE_ZEN_VISIBLE   Set to 1 to show real windows and check focus, which
#                        takes over the screen for about a minute
set -eu
setopt NULL_GLOB

HERE=${0:A:h}
RESULTS="$HERE/results"
APP=${ZEN_APP:-"/Applications/Zen Browser.app"}
RESOURCES="$APP/Contents/Resources"
SUPPORT="$HOME/Library/Application Support/zen"
VISIBLE=${LITTLE_ZEN_VISIBLE:-0}

if [[ ! -f "$RESOURCES/config.js" ]]; then
  echo "fx-autoconfig is not installed in $APP" >&2
  exit 1
fi

UTILS=${FX_AUTOCONFIG_UTILS:-}
if [[ -z "$UTILS" ]]; then
  boot_files=("$SUPPORT"/Profiles/*/chrome/utils/boot.sys.mjs)
  if (( ! $#boot_files )); then
    echo "No fx-autoconfig utils found. Set FX_AUTOCONFIG_UTILS." >&2
    exit 1
  fi
  UTILS=${boot_files[1]:h}
fi

PROFILE=$(mktemp -d "${TMPDIR:-/tmp}/little-zen.XXXXXX")
trap 'rm -rf "$PROFILE"' EXIT

mkdir -p "$PROFILE/chrome/JS" "$RESULTS"
cp -R "$UTILS" "$PROFILE/chrome/utils"
cp "$HERE/../src/littlezen.sys.mjs" "$HERE/../src/littlezen-extensions.sys.mjs" \
  "$HERE/../src/littlezen-findbar.sys.mjs" "$HERE/../src/littlezen-performance.sys.mjs" \
  "$HERE/../src/littlezen-spaces.sys.mjs" "$HERE/../src/littlezen-tint-child.mjs" \
  "$HERE/../src/littlezen-update.sys.mjs" \
  "$HERE/littlezen-test.sys.mjs" "$PROFILE/chrome/JS/"
cp "$HERE/user.js" "$PROFILE/user.js"
cp -R "$HERE/extension" "$PROFILE/littlezen-test-extension"
rm -f "$RESULTS"/*

snapshot() {
  shasum "$SUPPORT/profiles.ini" "$SUPPORT/installs.ini" \
    "$RESOURCES/config.js" "$RESOURCES/defaults/pref/config-prefs.js"
}

flags=(--profile "$PROFILE")
if [[ "$VISIBLE" == 1 ]]; then
  # Keeps the launch from being forwarded to a running Zen. The test still needs
  # remoting to accept its own second process, which --no-remote would turn off.
  flags+=(--new-instance)
else
  flags+=(--headless --no-remote)
fi

before=$(snapshot)
# Phase 3 ends by killing Zen, so phase 4 starts from a real crash.
for phase in 1 2 3 4; do
  code=0
  # Perl's alarm survives exec, so a hung run gets killed.
  LITTLE_ZEN_PHASE=$phase LITTLE_ZEN_RESULTS=$RESULTS LITTLE_ZEN_VISIBLE=$VISIBLE \
    perl -e 'alarm 150; exec @ARGV' \
    "$APP/Contents/MacOS/zen" $flags > "$RESULTS/run$phase.log" 2>&1 || code=$?
  echo "phase $phase exit: $code"
done

if [[ "$before" != "$(snapshot)" ]]; then
  echo "Warning: the real profile list or loader files changed during the run" >&2
  exit 1
fi

failed=0
for phase in 1 2 3 4; do
  file="$RESULTS/checks-phase$phase.txt"
  if [[ ! -f "$file" ]] || ! /usr/bin/grep -qx DONE "$file"; then
    echo "FAIL phase $phase did not finish"
    failed=1
  fi
  [[ -f "$file" ]] && /usr/bin/grep -v -x DONE "$file"
done
if /usr/bin/grep -qh '^FAIL' "$RESULTS"/checks-phase*.txt; then
  failed=1
fi

echo "Results: $RESULTS"
exit $failed
