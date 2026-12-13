#!/bin/zsh
# Checks that a profile installed with --auto-update runs the folder's latest
# scripts after Zen quits and starts again. Uses a copy of this clone and a
# throwaway profile, with three headless launches.
set -eu
setopt NULL_GLOB
HERE=${0:A:h}
APP=${ZEN_APP:-"/Applications/Zen Browser.app"}
SUPPORT="$HOME/Library/Application Support/zen"
RESULTS="$HERE/results"
UTILS=${FX_AUTOCONFIG_UTILS:-}
if [[ -z "$UTILS" ]]; then
  boots=("$SUPPORT"/Profiles/*/chrome/utils/boot.sys.mjs)
  UTILS=${boots[1]:h}
fi
# Resolved, as install.sh resolves its own folder: TMPDIR is under a symlink.
WORK=${$(mktemp -d "${TMPDIR:-/tmp}/little-zen-update.XXXXXX"):A}
trap 'rm -rf "$WORK"' EXIT
CLONE="$WORK/clone"
PROFILE="$WORK/little-zen-update-test"
JS="$PROFILE/chrome/JS"
mkdir -p "$CLONE" "$JS" "$RESULTS"
rm -f "$RESULTS"/*
cp -R "$HERE/../../install.sh" "$HERE/../../src" "$CLONE/"
cp -R "$UTILS" "$PROFILE/chrome/utils"
cp "$HERE/../user.js" "$PROFILE/user.js"
cp "$HERE/update-test.sys.mjs" "$JS/"
print -r -- $'// ==UserScript==\n// @name Left over from an older Little Zen\n// ==/UserScript==' > "$JS/littlezen-stale.sys.mjs"

CHECKS="$RESULTS/checks.txt"
: > "$CHECKS"
check() {
  local name=$1
  shift
  if "$@"; then print -r -- "PASS $name" >> "$CHECKS"; else print -r -- "FAIL $name" >> "$CHECKS"; fi
}
not() { ! "$@" }
copied() { cmp -s "$CLONE/src/$1" "$JS/$1" }
invalidated() { /usr/bin/grep -qx "InvalidateCaches=1" "$PROFILE/compatibility.ini" 2>/dev/null }
has_source() { /usr/bin/grep -q '"littlezen.auto-update.source"' "$PROFILE/prefs.js" 2>/dev/null }
launch() {
  local code=0
  LITTLE_ZEN_UPDATE_PHASE=$1 LITTLE_ZEN_UPDATE_RESULTS="$RESULTS" LITTLE_ZEN_UPDATE_SOURCE="$CLONE/src" \
    perl -e 'alarm 150; exec @ARGV' "$APP/Contents/MacOS/zen" \
    --profile "$PROFILE" --no-remote --headless > "$RESULTS/run$1.log" 2>&1 || code=$?
  echo "phase $1 exit: $code"
  if /usr/bin/grep -qx DONE "$RESULTS/checks-$1.txt" 2>/dev/null; then
    /usr/bin/grep -vx DONE "$RESULTS/checks-$1.txt" >> "$CHECKS" || true
  else
    print -r -- "FAIL phase $1 did not finish" >> "$CHECKS"
  fi
}

"$CLONE/install.sh" --auto-update --profile "$PROFILE" > "$RESULTS/install.log"
launch 1
check "an edited script is copied when Zen quits" copied littlezen.sys.mjs
check "a script added to the folder is copied" copied littlezen-added.sys.mjs
check "a script no longer in the folder is removed" not test -e "$JS/littlezen-stale.sys.mjs"
check "other scripts are left alone" test -e "$JS/update-test.sys.mjs"
check "nothing is left half copied" test -z "$(print -l "$JS"/*.tmp)"
check "an update clears the startup cache" invalidated
launch 2
check "a quit with no changes keeps the startup cache" not invalidated
launch 3
check "with the setting reset, a quit copies nothing" not /usr/bin/grep -q "turned off" "$JS/littlezen.sys.mjs"
check "a reset setting stays off" not has_source
"$CLONE/install.sh" --auto-update --profile "$PROFILE" > /dev/null
"$CLONE/install.sh" --uninstall --profile "$PROFILE" > /dev/null
check "uninstalling turns updates off" not has_source
check "uninstalling removes the updater and the scripts it added" test -z "$(print -l "$JS"/littlezen*)"

cat "$CHECKS"
not /usr/bin/grep -q '^FAIL' "$CHECKS"
