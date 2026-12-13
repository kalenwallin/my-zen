#!/bin/zsh
# Isolated launches exercise recovery, uninstalling and reinstalling the helper.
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
PROFILE=$(mktemp -d "${TMPDIR:-/tmp}/my-zen-spaces.XXXXXX")
trap 'rm -rf "$PROFILE"' EXIT
mkdir -p "$PROFILE/chrome/JS" "$RESULTS"
cp -R "$UTILS" "$PROFILE/chrome/utils"
cp "$HERE/../../src/"*.sys.mjs "$HERE/spaces-test.sys.mjs" "$PROFILE/chrome/JS/"
cp "$HERE/../user.js" "$PROFILE/user.js"
rm -f "$RESULTS"/*
for phase in 1 2 3 4 5 6; do
  no_helper=0
  if [[ $phase == 5 ]]; then
    no_helper=1
    rm "$PROFILE/chrome/JS/myzen-spaces.sys.mjs"
    /usr/bin/sed 's|import { getDeferredTabs, restoreSpace } from "./myzen-spaces.sys.mjs";|const getDeferredTabs = () => [];|' "$HERE/../../src/myzen.sys.mjs" > "$PROFILE/chrome/JS/myzen.sys.mjs"
  elif [[ $phase == 6 ]]; then
    cp "$HERE/../../src/myzen.sys.mjs" "$HERE/../../src/myzen-spaces.sys.mjs" "$PROFILE/chrome/JS/"
  fi
  code=0
  MY_ZEN_SPACES_PHASE=$phase MY_ZEN_SPACES_RESULTS="$RESULTS" MY_ZEN_SPACES_NO_HELPER=$no_helper \
    perl -e 'alarm 150; exec @ARGV' "$APP/Contents/MacOS/zen" \
    --profile "$PROFILE" --no-remote --headless > "$RESULTS/run$phase.log" 2>&1 || code=$?
  echo "phase $phase exit: $code"
  cat "$RESULTS/checks-$phase.txt"
  if ! /usr/bin/grep -qx DONE "$RESULTS/checks-$phase.txt" || \
     /usr/bin/grep -q '^FAIL' "$RESULTS/checks-$phase.txt"; then exit 1; fi
done
