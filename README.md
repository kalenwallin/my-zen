# Little Zen

Little Arc-style windows for [Zen Browser](https://github.com/zen-browser/desktop). Links from other apps open in a small one-tab window that you can close without touching your main window, or promote into a normal tab.

It runs as a chrome script in your Zen profile, so it doesn't need a Zen rebuild, and Zen's updater leaves it alone.

## Status

Proof of concept, with nothing to install yet. `poc/littlezenpoc.sys.mjs` holds the feature logic and a test harness in one file. The harness stays inactive unless `poc/run.sh` starts it.

Last tested on Zen 1.24b (Firefox 159) on macOS with fx-autoconfig 0.10.8.

## Requirements

- Zen Browser on macOS
- [fx-autoconfig](https://github.com/MrOtherGuy/fx-autoconfig) installed in the Zen app and in a profile

## Run the test

```sh
./poc/run.sh
```

This runs your installed Zen in headless mode with a throwaway profile, and loads a few `example.com` pages. Results and a rendered image of the window go to `poc/results/`.

The test simulates an external link the same way Zen's own tests do, then checks that:

- The link opens in a one-tab window and the main window gets no new tab.
- Later links skip the little window.
- Closing the little window leaves the main window alone.
- A promoted page doesn't reload, and it survives a restart.
- A little window left open at quit doesn't come back.

## How it works

Zen passes external links through `gZenSpaceRoutingManager.getWindowForExternalUri`, then calls `browserDOMWindow.openURI` on whatever that returns. The script overrides that method at runtime, opens its own popup window, and returns a stub so no tab gets created.

Two details matter:

- **Quit:** Zen's session store keeps popup windows, so little windows have to close at `quit-application-granted`.
- **Promote:** flush the tab with `TabStateFlusher` before `adoptTab`. A tab promoted right after loading otherwise has no session history and is lost on restart.

## Known gaps

- It hasn't been tried with a real click from another app, or in a visible window.
- Links open in a normal window if Zen isn't running or has no windows open.
- A little window will probably come back after a crash, because the quit step doesn't run.
- Signing in through a space's container is untested.
- The address bar in the little window is read-only.
- The script relies on Zen internals, so a Zen update can break it. It needs a fallback to normal link behaviour.
- A fresh Zen install will probably remove fx-autoconfig's two files from the app, so they'd need restoring.
