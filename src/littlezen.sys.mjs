// ==UserScript==
// @name        Little Zen
// @description Opens links from other apps in a small one-tab window
// @version     0.1.0
// ==/UserScript==

import { AppConstants } from "resource://gre/modules/AppConstants.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  gZenSpaceRoutingManager:
    "resource:///modules/zen/spacerouting/ZenSpaceRoutingManager.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore:
    "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  TabStateFlusher:
    "moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs",
  ZenSessionStore: "resource:///modules/zen/ZenSessionManager.sys.mjs",
});

const ENABLED_PREF = "littlezen.enabled";
const SESSION_MARK = "littleZen";
const MOST_RECENT_SPACE = "most-recent-space";
const FEATURES =
  "titlebar,close,resizable,minimizable,scrollbars,status,width=900,height=640";

// Maps each open little window to the space its link routes to, or null when
// it follows the most recent space.
export const littleWindows = new Map();

let getNormalWindow = null;

function buildArgs(url, userContextId) {
  const args = Cc["@mozilla.org/array;1"].createInstance(Ci.nsIMutableArray);
  const spec = Cc["@mozilla.org/supports-string;1"].createInstance(
    Ci.nsISupportsString
  );
  spec.data = url;
  const container = Cc["@mozilla.org/supports-PRUint32;1"].createInstance(
    Ci.nsISupportsPRUint32
  );
  container.data = userContextId;
  args.appendElement(spec);
  args.appendElement(null); // extraOptions
  args.appendElement(null); // referrerInfo
  args.appendElement(null); // postData
  args.appendElement(null); // allowThirdPartyFixup
  args.appendElement(container);
  args.appendElement(null); // originPrincipal
  args.appendElement(null); // originStoragePrincipal
  args.appendElement(Services.scriptSecurityManager.getSystemPrincipal());
  args.appendElement(
    Cc["@mozilla.org/supports-PRBool;1"].createInstance(Ci.nsISupportsPRBool)
  ); // allowInheritPrincipal
  args.appendElement(null); // csp
  return args;
}

function shouldOpenLittle(manager, uri, fallback) {
  return (
    Services.prefs.getBoolPref(ENABLED_PREF, true) &&
    (uri?.schemeIs("http") || uri?.schemeIs("https")) &&
    !lazy.PrivateBrowsingUtils.isWindowPrivate(fallback) &&
    // A URL rule is a deliberate choice, so it beats the little window.
    !manager
      .getAllRoutes()
      .some(route => manager.isRouteMatching(uri.spec, route))
  );
}

function openLittleWindow(manager, uri, main) {
  const route = manager.routeUri(uri.spec, { fromExternal: true });
  const spaces = main.gZenWorkspaces;
  // Use the routed space's container so the page sees the same logins it
  // would in a normal tab.
  const space =
    spaces.getWorkspaceFromId(route) ?? spaces.getActiveWorkspaceFromCache();
  // No openerWindow: with one, Zen starts an unsynced window in the opener's
  // container, which leaves a blank tab behind when the routed space differs.
  const win = lazy.BrowserWindowTracker.openWindow({
    all: false,
    features: FEATURES,
    args: buildArgs(uri.spec, space?.containerTabId ?? 0),
    zenSyncedWindow: false,
  });
  littleWindows.set(win, route === MOST_RECENT_SPACE ? null : route);
}

export async function promote(win) {
  if (!littleWindows.has(win)) {
    return null;
  }
  const spaceId = littleWindows.get(win);
  littleWindows.delete(win);

  const tab = win.gBrowser.selectedTab;
  const browser = tab.linkedBrowser;
  // A tab promoted right after loading has no session history yet, and would
  // be lost on restart.
  await lazy.TabStateFlusher.flush(browser);

  const top = lazy.BrowserWindowTracker.getTopWindow({ private: false });
  if (!top) {
    // replaceTabWithWindow refuses to move a window's only tab.
    return win.openDialog(
      AppConstants.BROWSER_CHROME_URL,
      "_blank",
      "chrome,dialog=no,all",
      tab
    );
  }

  const main = getNormalWindow.call(
    lazy.gZenSpaceRoutingManager,
    browser.currentURI,
    top
  );
  const adopted = main.gBrowser.adoptTab(tab, {
    spaceId: spaceId ?? main.gZenWorkspaces.activeWorkspace,
  });
  await main.gZenWorkspaces.switchTabIfNeeded(adopted);
  main.focus();
  return adopted;
}

function setUpLittleWindow(win) {
  lazy.SessionStore.setCustomWindowValue(win, SESSION_MARK, "true");

  const button = win.document.createXULElement("toolbarbutton");
  button.id = "little-zen-promote";
  button.className = "toolbarbutton-1";
  button.setAttribute("tooltiptext", "Open in main window (⌘O)");
  button.setAttribute("image", "chrome://browser/skin/zen-icons/open.svg");
  button.addEventListener("command", () =>
    promote(win).catch(e => console.error("[LittleZen]", e))
  );
  win.document.getElementById("urlbar-container")?.after(button);

  win.addEventListener(
    "keydown",
    event => {
      if (
        event.key === "o" &&
        event.metaKey &&
        !event.shiftKey &&
        !event.altKey &&
        !event.ctrlKey
      ) {
        event.preventDefault();
        event.stopPropagation();
        promote(win).catch(e => console.error("[LittleZen]", e));
      }
    },
    true
  );
  win.addEventListener("unload", () => littleWindows.delete(win), {
    once: true,
  });
}

// Session restore brings popup windows back. Closing them at quit is too late,
// because window.close() is deferred and the session is saved first, so drop
// them when the session is read. This covers crashes as well.
function forgetLittleWindows() {
  const store = lazy.ZenSessionStore;
  const onFileRead = store.onFileRead;
  if (typeof onFileRead !== "function") {
    console.error("[LittleZen] Session hook is gone, windows may come back");
    return;
  }
  store.onFileRead = function (state) {
    if (state?.windows) {
      state.windows = state.windows.filter(
        win => !win.extData?.[SESSION_MARK]
      );
    }
    return onFileRead.call(this, state);
  };
}

function installHook() {
  const manager = lazy.gZenSpaceRoutingManager;
  const original = manager.getWindowForExternalUri;
  if (typeof original !== "function") {
    console.error("[LittleZen] External link hook is gone, nothing installed");
    return;
  }
  getNormalWindow = original;
  manager.getWindowForExternalUri = function (uri, fallback) {
    try {
      if (shouldOpenLittle(manager, uri, fallback)) {
        openLittleWindow(manager, uri, fallback);
        // handURIToExistingBrowser only calls browserDOMWindow.openURI on this.
        return { browserDOMWindow: { openURI: () => null } };
      }
    } catch (e) {
      console.error("[LittleZen] Falling back to a normal tab:", e);
    }
    return original.call(this, uri, fallback);
  };
}

let hookAttempted = false;
function onWindowReady(win) {
  if (!hookAttempted) {
    hookAttempted = true;
    try {
      installHook();
    } catch (e) {
      console.error("[LittleZen] Not installed:", e);
    }
  }
  if (littleWindows.has(win)) {
    setUpLittleWindow(win);
  }
}

// This has to beat SessionStartup reading the session file.
function onProfileReady() {
  Services.obs.removeObserver(onProfileReady, "profile-after-change");
  try {
    forgetLittleWindows();
  } catch (e) {
    console.error("[LittleZen] Session hook not installed:", e);
  }
}

Services.obs.addObserver(onProfileReady, "profile-after-change");
Services.obs.addObserver(onWindowReady, "browser-delayed-startup-finished");
