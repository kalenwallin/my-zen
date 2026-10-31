#!/bin/zsh
# Runs the proof of concept against the installed Zen in headless mode, using a
# throwaway profile. Neither the app nor your real profiles are modified.
#
# Overrides:
#   ZEN_APP              Path to the Zen app bundle
#   FX_AUTOCONFIG_UTILS  Path to an fx-autoconfig chrome/utils folder
set -eu
setopt NULL_GLOB

HERE=${0:A:h}
RESULTS="$HERE/results"
APP=${ZEN_APP:-"/Applications/Zen Browser.app"}
RESOURCES="$APP/Contents/Resources"
SUPPORT="$HOME/Library/Application Support/zen"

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
cp "$HERE/littlezenpoc.sys.mjs" "$PROFILE/chrome/JS/"
cp "$HERE/user.js" "$PROFILE/user.js"
rm -f "$RESULTS"/result-phase*.json "$RESULTS"/little.png "$RESULTS"/run*.log

snapshot() {
  shasum "$SUPPORT/profiles.ini" "$SUPPORT/installs.ini" \
    "$RESOURCES/config.js" "$RESOURCES/defaults/pref/config-prefs.js"
}

before=$(snapshot)
for phase in 1 2; do
  code=0
  # Perl's alarm survives exec, so a hung run gets killed.
  LITTLE_ZEN_PHASE=$phase LITTLE_ZEN_RESULTS=$RESULTS \
    perl -e 'alarm 100; exec @ARGV' \
    "$APP/Contents/MacOS/zen" --headless --no-remote --profile "$PROFILE" \
    > "$RESULTS/run$phase.log" 2>&1 || code=$?
  echo "phase $phase exit: $code"
done

if [[ "$before" != "$(snapshot)" ]]; then
  echo "Warning: the real profile list or loader files changed during the run" >&2
  exit 1
fi
echo "Results: $RESULTS"
