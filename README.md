![MyZen cover art](.github/readme/cover.png)

# my-zen

Little Arc-style windows for [Zen Browser](https://github.com/zen-browser/desktop). Links from other apps open in a small window that you can navigate and close without touching your main window, or promote into a normal tab.

![MyZen screenshots](.github/readme/screenshots.png)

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

This uses your most recently launched profile and prints which one. Pass `--profile <path>` to pick another. Run it again after changing the script. To remove my-zen:

```sh
./install.sh --uninstall
```

To turn it off without uninstalling, set `myzen.enabled` to `false` in `about:config`. This takes effect immediately.

**Update when Zen quits:** to skip running the script after each change, install with `--auto-update`:

```sh
./install.sh --auto-update
```

From then on, each time Zen quits, it copies the scripts in this clone's `src` folder into the profile, so the next launch runs them. It copies whatever the folder holds, committed or not, and leaves the profile alone if nothing changed. A crash or Force Quit skips the copy, so the scripts update at the next normal quit instead. On macOS, the first launch afterward may ask whether Zen can access files in the folder the clone is in, such as Documents. Allow it, or Zen can't read the scripts. If a change stops my-zen from loading, fix it and quit Zen again: the updater is a separate script, so it still runs. To stop updating, reset `myzen.auto-update.source` in `about:config`, which takes effect immediately, or uninstall. Running `./install.sh` without the flag leaves the setting as it is.

## Use

- **Navigate:** ⌘T opens Zen's floating command palette. URLs and searches load in the little window, including modified picks such as ⌘Enter and Shift+Enter. ⌘T again dismisses the palette.
- **Close:** ⌘W closes the current page. If a link opened a page on top of another, this returns to the page underneath; closing the last page closes the little window.
- **Promote:** ⌘O or the button next to the address bar moves the page into a normal tab without reloading it.
- **Open in another space:** right-click or hold the button next to the address bar to list your spaces, and pick one to move the page there instead. The space ⌘O would use is checked, and the button's tooltip names it. In the ⌘T palette, typing a space's name offers “Open in” that space, the way the main window's palette offers “Focus on” it, and the palette's spaces mode lists every space.
- **Window:** there's no title bar. A close (×) button sits on the toolbar before the address bar, followed by back, forward and reload buttons, all styled like the buttons after the address bar. They're Firefox's own, so right-clicking or holding back or forward shows the page's history. Reload stays reload while a page loads rather than turning into a second ×; press ⌘. to stop loading. Drag the URL to move the window; click it to edit the address as usual.
- **Drag a tab out:** drop a tab from the main window outside it, and it opens in a little window under the pointer instead of in a new normal window. The page moves without reloading, and ⌘O returns it to its space. Pinned tabs, Essentials, split views and several selected tabs keep Zen's behavior, and so does Move to New Window.
- **Popups:** a window that a site or an extension opens as a popup, such as a sign-in, payment or password manager window, is a little window too, with the same toolbar and shortcuts. It keeps the size it asked for, and the page that opened it still hears back from it, so sign-ins finish as usual. An extension's popup gets the toolbar too, where Firefox would hide it, and shows the page's address. Popups from private windows, picture-in-picture, and sign-in windows that Mac apps open through macOS keep Zen's look.
- **Toolbar color:** the toolbar takes on the color along the top edge of the page below it, and follows it as the page changes and when you stop scrolling, so a site's header seems to run up into the toolbar. While the page scrolls, the toolbar keeps its color, so bands of color passing the top edge don't make it flicker. While a page loads, the toolbar keeps the last page's color until the new one has something on it, so it doesn't flash white in between. If no single color covers at least half of that edge, such as with a photo or a gradient, the toolbar uses the edge's average color. Text and buttons switch between light and dark to stay readable. The page's top corners are square, so it meets the toolbar in a straight line even if a `userChrome.css` rule rounds the page. The same color fills in behind the page, so its rounded bottom corners don't show Zen's background. An open address bar or ⌘T palette keeps Zen's colors. Set `myzen.toolbar.page-color` to `false` in `about:config` to keep Zen's toolbar colors. This takes effect immediately.

Links requesting a new tab stay in the little window. Pages that need a fresh browser, such as `target="_blank"` links and `window.open()`, open a local page on top of the current one. An explicit change of container also gets a local page so its login context is preserved. A site can still open a separate popup with window features, for example a sign-in dialog, and it opens as a little window of its own.

The little-window palette keeps page actions such as reload, find, print, and copy URL. Actions for the main window's sidebar, spaces, and settings are excluded, and each space is offered as a place to open the page instead. A normal “Switch to Tab” suggestion for a main-window tab loads its URL locally; the previous-tab option below switches between existing local pages.

The following Cmd+T behavior applies to both the main Zen window and little windows:

- In compact mode, the top toolbar stays hidden while the floating palette is open, including when you hover over it. Toggling the palette preserves the page's viewport and scroll position in both window types.
- With an empty input and a copied web link, the first row offers to visit the clipboard link (Paste and Go). It uses Zen's native clipboard row; Enter or a click opens the link through the palette's normal navigation.
- The previously viewed different tab in that window is pinned second when a clipboard link is available, or first otherwise. It uses Zen's native Switch to Tab row, with the page title, favicon and standard switch arrow. Enter or a click selects that exact tab without reloading it. A little window needs at least two local pages to have a previous-tab option.
- Typing hides both pinned options; clearing the input restores them.
- Cmd+T shows at most one Switch to Tab result, including the previous-tab option and tabs in unopened spaces. While typing, matching titles in the current space (including renamed tabs and Essentials) take priority over tabs in other spaces. Other spaces remain searchable when there is no current-space match. The matching tab ranks above suggestions that open a fresh page, leaving those suggestions visible. Enter uses that tab unless you select another result or enter a search mode. Explicit search modes keep their normal results. Existing local pages in a little window are reused; matches from a main window still load locally.
- Each opening starts with an empty input and the first result selected. Enter activates that result. Typing, pasting, or composing text returns to the input. Arrow keys still select results.

**Back closes tabs:** In the main window and in a little window, going back from a page with no history closes it and switches to the tab you used before it in the current space. This applies to ⌘←, ⌘[, the back button and swipe gestures. Zen does this by itself only while a tab still has its opener; my-zen also covers other tabs, such as ones opened from ⌘T or another app, or restored after a restart. Pinned tabs, Essentials and a space's last tab stay open, and so does a little window's last page. To turn this off together with Zen's own version, turn off Zen's “Close tab and switch to its owner tab (or most recently used tab) when going back with no history” setting (`zen.tabs.close-on-back-with-no-history`).

**Each window has its own history:** with several main windows open, closing a tab (⌘W, the close button, or Back with no history) returns to the tab you used before it in that window. Zen copies each new tab into every window, so without this, a tab another window just opened would count as the one you used most recently. A page opened from a link still returns to the page that opened it, even if another window opens tabs in the meantime.

**Main window controls:** on macOS, a single close (×) button replaces the red, yellow and green window controls. It uses the same icon and toolbar styling as the little window and follows Zen's window-control placement in normal and compact layouts. The separate toolbar starts directly after the sidebar buttons, and the address bar fills the remaining space. Clicking × closes the window through Firefox's usual close flow. Minimize and fullscreen remain available from the menu bar and keyboard shortcuts.

**Duplicate a tab:** ⌘⇧K duplicates the selected tab, with its history, and switches to the copy. In a little window, the copy opens there as a page on top. Like ⌘W and ⌘T, it's reserved for the browser, so a site that catches ⌘K for its own search box can't take ⌘⇧K too. Zen leaves its Duplicate Tab shortcut unset and uses ⌘⇧K for Close All Unpinned Tabs, so that action no longer has a shortcut; the Clear button above a space's unpinned tabs still does it. The ⌘T palette shows ⌘⇧K next to Duplicate Tab. You can still change either shortcut in `about:keyboard`, and there Reset returns Duplicate Tab to ⌘⇧K. Set `myzen.tabs.duplicate-shortcut` to `false` in `about:config` to keep Zen's shortcuts. This takes effect after restarting Zen.

**No ⌘B:** ⌘B no longer opens or closes the bookmarks sidebar, in main windows and little windows, so it does nothing unless the page uses it. Menus that list the bookmarks sidebar stop showing ⌘B too. ⌘⇧B still shows or hides the bookmarks toolbar. You can give the sidebar a shortcut again in `about:keyboard`, and there Reset leaves it with none. Set `myzen.bookmarks.unbind-sidebar-shortcut` to `false` in `about:config` to get ⌘B back. This takes effect after restarting Zen.

**Folder icons:** sidebar folders use rounded outline icons that follow the sidebar's text color, with distinct open and closed shapes. Custom folder symbols and the dots indicating an active page are preserved.

**Rename a folder by double-clicking:** double-click a folder's name in the sidebar to edit it in place, as Rename Folder… in its menu does: type a new name and press Enter, or press Escape to keep the old one. The two clicks still open and close the folder, so it ends up as it was. While the sidebar is collapsed, a double click does nothing, since there's no name to edit.

**Shorter tab menu:** right-clicking a tab shows only Mute or Unmute Tab, Duplicate Tab, Move Tab, Open in New Container Tab, Close Tab and Close Duplicate Tabs, plus Edit Pinned URL on a pinned tab. With several tabs selected, it shows Add Tabs to New Folder, Mute or Unmute Tabs, Duplicate Tabs, Move Tabs, Open in New Container Tab and Close Tabs. Add Tabs to New Folder puts the selected tabs in a new folder named “New Folder”, where the tab you right-clicked was, and pins them, as Zen's own New Folder does. With the sidebar expanded, the name is ready to edit, so you can type one and press Enter. The item is in English whatever Zen's language, and it's left out if the selection includes an Essential or a Live Folder tab. Split view actions for tabs already in a split, and any items your extensions add, stay in both. For a tab in a folder, Firefox's “Remove from Group” reads “Remove from Folder”, in English whatever Zen's language. A folder's menu shows Rename Folder…, Unload All Tabs, New Subfolder, Change Space, Convert folder to Space and Delete Folder. Rename Folder… turns the folder's name in the sidebar into a field: type a new one and press Enter, or press Escape to keep the old one. It's left out while the sidebar is collapsed, since that shows no folder names. The menu for the sidebar's empty space leaves out Live Folder, Reload Selected Tab, Bookmark Selected Tab, Select All Tabs, Reopen Closed Tab and Tabs on the right. Set `myzen.tabs.short-context-menu` to `false` in `about:config` to get Zen's full menus back. This takes effect the next time the menu opens.

**Move a tab to any space:** right-click a tab, or one of several selected tabs, open Move Tab, and pick a space, then Pinned, Unpinned or one of its folders. The window switches to that space. This is Zen's own submenu, which lists every space from Zen 1.27 on, and the shorter tab menu keeps it.

**Space theme follows the page:** in a main window, the space's theme takes on the color along the top edge of the selected page, the same way a little window's toolbar does. The sidebar and toolbar fade to the new color when you switch tabs, hold their color while you scroll, and follow the page once it stops. While a page loads, including in a new tab, they keep the last page's color until the new page has something on it. Text and buttons switch between light and dark to stay readable, and the space keeps its accent color. Your space's saved theme doesn't change: it shows again on an empty tab, on pages that report no color, and when this is turned off. An open address bar or ⌘T palette keeps Zen's colors, and private windows keep Zen's private-browsing theme. Set `myzen.space-theme.page-color` to `false` in `about:config` to turn this off. This takes effect immediately.

**Page border:** in a main window, a thin line runs around the page, so it stays apart from the sidebar and toolbar even when they take on its color. The line is a faint shade of the sidebar's text color, light on a dark page and dark on a light one. It follows the page's rounded corners. With Zen's element separation set to 0, Zen leaves the page square, so the line runs just inside the page's edge and follows whatever rounds it, such as a `userChrome.css` rule. Compact mode and fullscreen leave it out, and Zen's own page outlines, such as split view's around the active page, still show in its place. Little windows don't get it, because their toolbar is meant to run into the page. Set `myzen.page-border` to `false` in `about:config` to turn it off. This takes effect immediately.

**Floating find bar:** ⌘F opens the find bar as a card floating in the top right corner of the page, instead of a strip below it, so the page doesn't move. From left to right it shows the search field, the match count (such as 3/12), previous and next, toggles for Highlight All, Match Case (Aa), Match Diacritics (é) and Whole Words (ab), and close. It's Firefox's own find bar with a new look, so Enter and Shift+Enter, ⌘G and ⌘⇧G, Escape and quick find (/ and ') work as before, and the toggles keep their tooltips and saved settings. If the phrase isn't on the page, “Phrase not found” replaces the count. On a narrow page the toggles are left out. It works in main windows and little windows. It takes on the color of the sidebar and toolbar: the page's color when my-zen gives it to them, and otherwise your space's theme, as it looks at the window's top right corner. Its text switches between light and dark along with theirs. The outline while you type, and the toggles that are on, take an accent color from the page: the most prominent vivid color on screen when the bar opens, such as a site's brand color. It's lightened or darkened if needed so it stands out on the card, and a page with no vivid color uses Zen's accent. Set `myzen.find-bar.floating` to `false` in `about:config` to get Firefox's find bar back. This takes effect immediately.

**Extensions:** Zen's site button at the right end of the address bar opens your profile's Extensions menu, as in your main window, including extensions pinned there. If you've turned Zen's separate Extensions button back on (`zen.theme.hide-unified-extensions-button` set to `false`), the little window shows that button on its toolbar instead. You can also search for an extension by name in the ⌘T palette. Its popup opens for the current little-window page. Extensions see a little window as a normal browser window, so one that looks for your current tab, such as Dark Reader, finds the little window's page rather than the main window's. A popup that a site or an extension opened is still a popup to extensions, so an extension doesn't take its own pop-out window for the page you're on. my-zen uses the same installed extensions, permissions, and settings as the profile it runs in; no separate installation or copy is needed. Opening a little window leaves your main window's pins where they are.

**Pinned extension order:** in the main window and in a little window's Extensions menu, you can drag a pinned extension to a new spot. The other pins slide aside as you drag. Release to keep the new order, or press Escape to cancel. A drag doesn't open the extension's popup; a normal click still does. The order is saved as your profile's pin order, so every open window updates. Pins are shown in that order in Zen's sidebar list and in the Extensions menu too. If Zen shows some pins in the address bar and others in the sidebar, each group reorders separately. Set `myzen.extensions.drag-reorder` to `false` in `about:config` to turn this off. This takes effect immediately.

The little window uses the same container a normal tab would, so you stay signed in. If your external links route to a space, a promoted tab lands in that space. Otherwise it joins the active space. A space you pick from the button's menu or the palette comes first. The page keeps its container wherever it goes, so it stays signed in even in a space that uses a different container. A main window that already shows the space takes the tab, so no other window switches space. With no main window open, promoting opens one, and the tab moves into the space it was headed for: the one you picked, the routed space, or the one your last main window showed.

These links keep opening the normal way:

- Links matching a Space Routing URL rule
- Links that aren't `http` or `https`, such as local files
- Links opened in a private window
- Links that start Zen because it isn't running

If Zen is running with every window closed, or with only little windows open, a link still opens in a little window. Its space's container comes from Zen's saved spaces, and with external links following the most recent space, from the space your last main window showed.

A little window, popups included, doesn't come back after a restart or a crash.

## Window startup

Cmd+N creates tabs for the current space and Essentials immediately. Other spaces stay visible in the sidebar; their tabs are created when you first visit them. Cmd+T can find and switch to a tab in an unopened space. Once created, a space's tabs remain available for that window's lifetime.

Tab changes from another window can also create the affected space when Zen needs its tab objects to apply the change. Closing a window that owns a live page can create that space in a remaining window so the page keeps running. Deferred tabs retain their full session data, including history, containers, folders and split layouts, and survive restart or crash recovery. Session files contain all tabs, so removing the helper restores them normally.

Extensions see a new window's tabs once their space has been created; page extensions run normally on those tabs.

Set `myzen.spaces.restore-on-demand` to `false` in `about:config` to create all spaces' tabs in future windows. Restarting with it disabled restores all tabs in existing windows too.

my-zen also speeds up a repeated sidebar lookup in Zen's native startup.

Set `myzen.window-performance.enabled` to `false` in `about:config` to disable this optimization for windows opened afterward. See [the isolated startup benchmark](test/performance/README.md) for measurements and reproduction instructions.

## Test

```sh
./test/run.sh
```

This runs your installed Zen in headless mode with a throwaway profile, loads a few `example.com` pages and a temporary fixture extension, and prints a pass or fail for each check. It exits non-zero if anything fails, so it's how to check whether a Zen update broke my-zen. The run ends with a deliberate crash of that throwaway Zen. Results and rendered images go to `test/results/`.

`MY_ZEN_VISIBLE=1 ./test/run.sh` also checks focus, a link handed over by a second process, native keyboard shortcuts, and extension popups opened from the menu and palette. It shows real windows for about two minutes.

`zsh test/spaces/run.sh` checks deferred space creation, Cmd+T, cross-window edits, nested folders, split layouts, containers, session history, closing the original window, restart/crash recovery, disabling the feature, and removing/reinstalling the helper. It uses six launches of a separate throwaway profile with local synthetic pages.

`zsh test/update/run.sh` checks `--auto-update`: a quit copies edited and added scripts and removes ones the folder no longer has, the next launch runs them, a quit with no changes keeps the startup cache, resetting the setting stops updates, and uninstalling removes everything. It uses three launches of a throwaway profile and a copy of the clone.

## How it works

Zen passes external links through `gZenSpaceRoutingManager.getWindowForExternalUri`, then calls `browserDOMWindow.openURI` on whatever that returns. The script overrides that method at runtime, opens its own popup window, and returns a stub so no tab gets created. Any error falls back to Zen's normal behaviour.

That method is only asked when a main window is open. Otherwise Firefox opens the link in a new normal window directly, so the script also registers a command-line handler that runs before Firefox's own. A link from another app arrives as a command line: `-url <link>` from macOS, or the bare link from a second process. When no main window is open, the handler opens the link in a little window and consumes the command line. It leaves the startup command line alone, because session restore puts the saved session into the first window that opens.

A few details matter:

- **Restart:** session restore brings popup windows back, and closing them at quit is too late because `window.close()` is deferred. Each little window gets a session mark instead, and a wrapper around `ZenSessionStore.onFileRead` drops marked windows before they're restored. This has to install at `profile-after-change`, before the session file is read.
- **Opener:** don't pass `openerWindow` to `BrowserWindowTracker.openWindow`. Zen would start the window in the opener's container, and when the routed space's container differs, the page opens in a second tab beside a blank first one.
- **Promote:** flush the tab with `TabStateFlusher` before `adoptTab`. A tab promoted right after loading otherwise has no session history and is lost on restart. With no main window, Firefox won't move a window's only tab into a new one, so the little window opens a main window with the tab as its argument, as a torn-off tab gets. That window picks its own space, so once its spaces are ready, my-zen finds the tab by its browser's `permanentKey`, which the swap carries over, and moves it into the target space.
- **Tabs in tests:** `gBrowser.tabs` only lists the active space. Use `gZenWorkspaces.allStoredTabs` to see the rest.
- **Toolbar color:** a window actor reads the page's top row of pixels in the page's own process, drawing what's on screen, so fixed headers and scrolling inside elements count. my-zen only starts it for pages in a little window and for the selected page in each main window. It samples again after paints, at most every 100 ms, and reports only changes. Scrolling holds off sampling until the page has been still for 200 ms, paints included. A new page is white before its first layout, and often for its first paints too, so until the page's first contentful paint a sample in Firefox's default page color (light or dark) isn't reported. Any other color is reported right away. A page that never draws text or an image, and one that's still blank, report that default color 2 seconds after loading, unless they're on their way to another page. A tab that still has no page a second after it's selected, such as `about:blank` or a stopped load, goes back to Zen's colors. Firefox runs actors in web content processes only when they declare `safeForUntrustedWebProcess`, so the main process accepts nothing but an RGB triple from the page that's showing. The actor's child half is `myzen-tint-child.mjs`; without `.sys.mjs` in its name, fx-autoconfig doesn't also load it as a script.
- **Space theme:** Zen paints a space's theme through CSS variables on `#zen-browser-background` and `#zen-toolbar-background`, and colors each space's tabs on its own `zen-workspace` element. my-zen adds a layer to each of those backgrounds, above Zen's gradient and grain, that fades in the page's color. It overrides the text color variables on the sidebar, the toolbar and each `zen-workspace` element. It never writes Zen's variables or the space's theme, so Zen's space switching and theme editing keep working underneath.
- **Title bar:** Firefox keeps a native title bar on single-tab popups. A little window lifts only that rule, before its first layout, so the toolbar takes the title bar's place, and hides the native window buttons. macOS still delivers the press that starts a window drag, so a press on the URL is held back until its click and replayed only if the window didn't move. Otherwise every drag would focus the address bar and open its suggestions.
- **Palette:** popup windows normally have a read-only URL bar. Making it editable reconnects its event listeners, so Zen's normal ⌘T command works. Query filtering hides main-window actions only for little windows.
- **Navigation:** a customized `BrowserDOMWindow` keeps content-created pages local and preserves their opener. A scoped `URILoadingHelper.openLinkIn` wrapper keeps URL-bar and browser-chrome requests local while normal windows retain their own behavior.
- **Popups:** an observer of `domwindowopened` listens for the new window's `MozBeforeInitialXULLayout`, which comes before Firefox sets up the window and lays it out. A browser window without toolbars becomes a little window then, so its title bar never shows, unless it's private, picture-in-picture, or one Firefox opens for a feature of its own, which the options in `window.arguments[1]` mark. An extension's popup has a `web-extension-popup-window` option there, which makes Firefox hide the toolbar. my-zen removes it, so the window opens like a site's popup.
- **Tab tear-off:** Firefox detaches a tab dropped outside the window by calling `gBrowser.replaceTabsWithWindow` from its `dragend` handler. A capturing `dragend` listener notes the drop, and the wrapped method opens a little window with the tab as its argument instead. The window adopts the tab the same way Firefox's own tear-off windows do. Calls outside a drop, such as Move to New Window, are left alone.
- **Extension window type:** Firefox tells extensions a window without toolbars is a `popup`, and extensions that query `{ active: true, lastFocusedWindow: true, windowType: "normal" }` then fall back to the main window's tab. my-zen overrides the `type` getter of the extension API's `Window` class for little windows only, once the first extension has started. Windows that a site or an extension asked for as popups still report `popup`. Firefox's own window choices, such as where `tabs.create` puts a new tab, still treat a little window as a popup.
- **Close history:** Zen's window sync copies a tab one window opens into the others. A new copy looks freshly used, and adding it clears the owner of the tab each other window shows. A wrapper around `ZenWindowSync.on_TabOpen` notes the copies and restores those owners. Each window's `_findTabToBlurTo` ranks copies it hasn't selected below the tabs it has used, only while Zen picks the next tab, so tab data and the session file keep Zen's own values.
- **Updates:** `install.sh --auto-update` writes the clone's `src` path to `myzen.auto-update.source` in `prefs.js`. `myzen-update.sys.mjs` adds an `AsyncShutdown.appShutdownConfirmed` blocker, which runs once quitting is certain and before the profile closes. If that pref is set, it mirrors the folder's `myzen*.mjs` files into the profile's script folder, writing only files that differ. If anything changed, it calls `Services.appinfo.invalidateCachesOnRestart()`, as fx-autoconfig's "Restart and clear startup cache" does. In a test on Zen 1.26b, an edited script ran on the next launch even without that, so it's only a precaution. The updater imports nothing from the other scripts, so a broken one can't stop it. It leaves the profile alone if the folder has no `myzen.sys.mjs`, such as after the clone moves. It reads the folder once at startup too, so a macOS permission prompt comes while you're using Zen rather than while it quits.

## Known gaps

- It hasn't been tried with a real click from another app. macOS delivers those through Apple Events, and a running Zen on the real profile would receive them, so the test uses a second process and the `-url <link>` command line macOS builds for a click instead. All of them go through the same command-line handlers.
- Resizing the window is untested. Moving it by the URL was checked by hand with real mouse input; the test only simulates the window moving during a press.
- The toolbar color leaves out frames from another site at the very top of a page, such as an embedded ad, because the page's process can't draw them. It counts whatever the page has behind them instead.
- The script relies on Zen internals. If Zen changes what it does with the stub, a link could get lost instead of falling back, so run the test after Zen updates.
- A fresh Zen install will probably remove fx-autoconfig's two files from the app, so they'd need restoring.
