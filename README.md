# Little Zen

Little Arc-style windows for [Zen Browser](https://github.com/zen-browser/desktop). Links from other apps open in a small one-tab window that you can close without touching your main window, or promote into a normal tab.

It runs as a chrome script in your Zen profile, so it doesn't need a Zen rebuild, and Zen's updater leaves it alone.

Last tested on Zen 1.24b (Firefox 159) on macOS with fx-autoconfig 0.10.8.

## Requirements

- Zen Browser on macOS
- [fx-autoconfig](https://github.com/MrOtherGuy/fx-autoconfig) installed in the Zen app and in your profile

## Install

Quit Zen first, then run:

```sh
./install.sh
```

This uses your most recently launched profile and prints which one. Pass `--profile <path>` to pick another. Run it again after changing the script. To remove Little Zen:

```sh
./install.sh --uninstall
```

To turn it off without uninstalling, set `littlezen.enabled` to `false` in `about:config`. This takes effect immediately.

## Use

- **Close:** ⌘W closes the little window and leaves your main window alone.
- **Promote:** ⌘O or the button next to the address bar moves the page into a normal tab without reloading it.

The little window uses the same container a normal tab would, so you stay signed in. If your external links route to a space, a promoted tab lands in that space. Otherwise it joins the active space.

These links keep opening the normal way:

- Links matching a Space Routing URL rule
- Links that aren't `http` or `https`, such as local files
- Links opened in a private window
- Links opened when Zen isn't running or has no windows open

A little window doesn't come back after a restart or a crash.

## Test

```sh
./test/run.sh
```

This runs your installed Zen in headless mode with a throwaway profile, loads a few `example.com` pages, and prints a pass or fail for each check. It exits non-zero if anything fails, so it's how to check whether a Zen update broke Little Zen. The run ends with a deliberate crash of that throwaway Zen. Results and a rendered image of the window go to `test/results/`.

`LITTLE_ZEN_VISIBLE=1 ./test/run.sh` also checks focus, a link handed over by a second process, and a native ⌘O key press. It shows real windows for about two minutes.

## How it works

Zen passes external links through `gZenSpaceRoutingManager.getWindowForExternalUri`, then calls `browserDOMWindow.openURI` on whatever that returns. The script overrides that method at runtime, opens its own popup window, and returns a stub so no tab gets created. Any error falls back to Zen's normal behaviour.

A few details matter:

- **Restart:** session restore brings popup windows back, and closing them at quit is too late because `window.close()` is deferred. Each little window gets a session mark instead, and a wrapper around `ZenSessionStore.onFileRead` drops marked windows before they're restored. This has to install at `profile-after-change`, before the session file is read.
- **Opener:** don't pass `openerWindow` to `BrowserWindowTracker.openWindow`. Zen would start the window in the opener's container, and when the routed space's container differs, the page opens in a second tab beside a blank first one.
- **Promote:** flush the tab with `TabStateFlusher` before `adoptTab`. A tab promoted right after loading otherwise has no session history and is lost on restart.
- **Tabs in tests:** `gBrowser.tabs` only lists the active space. Use `gZenWorkspaces.allStoredTabs` to see the rest.

## Known gaps

- It hasn't been tried with a real click from another app. macOS delivers those through Apple Events, and a running Zen on the real profile would receive them, so the test uses a second process instead. Both go through `handURIToExistingBrowser`.
- Dragging and resizing the window are untested.
- The address bar in the little window is read-only.
- The script relies on Zen internals. If Zen changes what it does with the stub, a link could get lost instead of falling back, so run the test after Zen updates.
- A fresh Zen install will probably remove fx-autoconfig's two files from the app, so they'd need restoring.
