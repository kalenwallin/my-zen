#!/bin/zsh
# Installs Little Zen into a Zen profile, or removes it with --uninstall. Zen has
# to be closed, because it only loads scripts at startup.
#
# Usage: ./install.sh [--uninstall] [--profile <path>]
#
# Without --profile this uses the most recently launched profile.
#
# Overrides:
#   ZEN_APP  Path to the Zen app bundle
set -eu
setopt NULL_GLOB

HERE=${0:A:h}
APP=${ZEN_APP:-"/Applications/Zen Browser.app"}
SUPPORT="$HOME/Library/Application Support/zen"
SCRIPTS=(littlezen.sys.mjs littlezen-extensions.sys.mjs littlezen-findbar.sys.mjs littlezen-performance.sys.mjs littlezen-spaces.sys.mjs littlezen-tint-child.mjs)

uninstall=0
profile=""
while (( $# )); do
  case $1 in
    --uninstall) uninstall=1 ;;
    --profile) profile=${2:?--profile needs a path}; shift ;;
    *) echo "Usage: $0 [--uninstall] [--profile <path>]" >&2; exit 1 ;;
  esac
  shift
done

if [[ -z "$profile" ]]; then
  locks=("$SUPPORT"/Profiles/*/.parentlock(om[1]))
  if (( ! $#locks )); then
    echo "No Zen profile found. Pass --profile." >&2
    exit 1
  fi
  profile=${locks[1]:h}
fi

if [[ ! -d "$profile" ]]; then
  echo "No profile at $profile" >&2
  exit 1
fi
if /usr/sbin/lsof -t "$profile/.parentlock" > /dev/null 2>&1; then
  echo "Zen is using this profile. Quit it and try again: $profile" >&2
  exit 1
fi

if (( uninstall )); then
  for script in "${SCRIPTS[@]}"; do
    rm -f "$profile/chrome/JS/$script"
  done
else
  if [[ ! -f "$APP/Contents/Resources/config.js" ]]; then
    echo "fx-autoconfig is not installed in $APP" >&2
    echo "See https://github.com/MrOtherGuy/fx-autoconfig" >&2
    exit 1
  fi
  if [[ ! -f "$profile/chrome/utils/boot.sys.mjs" ]]; then
    echo "fx-autoconfig is not installed in $profile" >&2
    echo "See https://github.com/MrOtherGuy/fx-autoconfig" >&2
    exit 1
  fi
  mkdir -p "$profile/chrome/JS"
  for script in "${SCRIPTS[@]}"; do
    cp "$HERE/src/$script" "$profile/chrome/JS/"
  done
fi

# A precaution so an old copy can't run from the cache, like fx-autoconfig's own
# "clear startup cache" item. Normal profiles keep it under Caches.
rm -rf "$profile/startupCache" "$HOME/Library/Caches/zen/Profiles/${profile:t}/startupCache"

if (( uninstall )); then
  echo "Removed Little Zen from $profile"
else
  echo "Installed Little Zen in $profile"
fi
