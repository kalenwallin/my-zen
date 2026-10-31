// ==UserScript==
// @name        Little Zen
// @description Opens links from other apps in a small self-contained window
// @version     0.2.0
// ==/UserScript==

import { AppConstants } from "resource://gre/modules/AppConstants.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserDOMWindow: "resource:///modules/BrowserDOMWindow.sys.mjs",
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  gZenSpaceRoutingManager:
    "resource:///modules/zen/spacerouting/ZenSpaceRoutingManager.sys.mjs",
  globalActions: "resource:///modules/ZenUBGlobalActions.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  ProvidersManager:
    "moz-src:///browser/components/urlbar/UrlbarProvidersManager.sys.mjs",
  SessionStore:
    "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  TabStateFlusher:
    "moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs",
  URILoadingHelper: "resource:///modules/URILoadingHelper.sys.mjs",
  UrlbarResult: "chrome://browser/content/urlbar/UrlbarResult.mjs",
  UrlbarShared: "chrome://browser/content/urlbar/UrlbarShared.mjs",
  ZenSessionStore: "resource:///modules/zen/ZenSessionManager.sys.mjs",
});

const ENABLED_PREF = "littlezen.enabled";
const SESSION_MARK = "littleZen";
const MOST_RECENT_SPACE = "most-recent-space";
const FEATURES =
  "titlebar,close,resizable,minimizable,scrollbars,status,width=900,height=640";

// Zen's palette lists actions for the main window. These are the ones that
// still mean something in a window with no sidebar, spaces or tab bar.
const PALETTE_ACTIONS = new Set([
  "Browser:Reload",
  "Browser:ReloadSkipCache",
  "Browser:Screenshot",
  "cmd_close",
  "cmd_find",
  "cmd_print",
  "cmd_zenCopyCurrentURL",
]);

// Maps each open little window to the space its link routes to, or null when
// it follows the most recent space.
export const littleWindows = new Map();

const paletteQueries = new WeakMap();
const promotingTabs = new WeakSet();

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
  const tab = win.gBrowser.selectedTab;
  if (promotingTabs.has(tab)) {
    return null;
  }
  promotingTabs.add(tab);
  try {
    const spaceId = littleWindows.get(win);
    const browser = tab.linkedBrowser;
    // Flush before moving so a newly loaded page survives session restore.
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
  } finally {
    promotingTabs.delete(tab);
  }
}

// Popups get a read-only address bar. Unlocking it is all Zen's ⌘T needs.
function unlockPalette(win) {
  win.gURLBar.readOnly = false;
  const controller = win.gURLBar.parentController;
  const startQuery = controller.startQuery;
  controller.startQuery = function (queryContext) {
    paletteQueries.set(queryContext, win);
    return startQuery.call(this, queryContext);
  };
}

function limitPaletteProviders() {
  const manager = lazy.ProvidersManager.getInstanceForSap("urlbar");

  const actions = manager.getProvider("ZenUrlbarProviderGlobalActions");
  const startActions = actions.startQuery;
  actions.startQuery = function (queryContext, addCallback) {
    const win = paletteQueries.get(queryContext);
    if (!win) {
      return startActions.call(this, queryContext, addCallback);
    }
    // Zen checks availability against the main window. Build the small set of
    // page actions against this window, reusing Zen's labels, icons and picker.
    const { RESULT_SOURCE, RESULT_TYPE } = lazy.UrlbarShared;
    if (queryContext.searchMode?.source === RESULT_SOURCE.WORKSPACES) {
      return;
    }
    const query = queryContext.trimmedLowerCaseSearchString;
    const commandsMode =
      queryContext.searchMode?.source === RESULT_SOURCE.ZEN_ACTIONS;
    let index = 0;
    for (const action of lazy.globalActions) {
      if (
        !PALETTE_ACTIONS.has(action.command) ||
        !action.isAvailable(win) ||
        !action.label ||
        (!query && !commandsMode) ||
        !query.split(/\s+/).every(word => action.label.toLowerCase().includes(word))
      ) {
        continue;
      }
      const result = new lazy.UrlbarResult({
        type: RESULT_TYPE.DYNAMIC,
        source: RESULT_SOURCE.ZEN_ACTIONS,
        payload: {
          title: action.label,
          suggestion: action.label,
          zenCommand: action.command,
          dynamicType: "zen-actions",
          zenAction: true,
          query: commandsMode ? action.label : queryContext.searchString,
          icon: action.icon,
          shortcutContent: "",
          keywords: action.label.split(" "),
        },
        heuristic: commandsMode && index === 0 && query.length > 1,
        suggestedIndex: index + 1,
      });
      result.commandId = action.commandId;
      addCallback(this, result);
      index++;
    }
  };

  // This lists the main window's sidebar, which a little window can't reach.
  const sidebar = manager.getProvider("ZenUrlbarProviderSidebar");
  const isSidebarActive = sidebar.isActive;
  sidebar.isActive = async function (queryContext) {
    return (
      !paletteQueries.has(queryContext) &&
      isSidebarActive.call(this, queryContext)
    );
  };
}

function isNewTabLocation(where) {
  return (
    where === Ci.nsIBrowserDOMWindow.OPEN_NEWTAB ||
    where === Ci.nsIBrowserDOMWindow.OPEN_NEWTAB_BACKGROUND ||
    where === Ci.nsIBrowserDOMWindow.OPEN_NEWTAB_FOREGROUND
  );
}

// From a popup, these requests would otherwise become tabs in the main window.
// Windows opened with features aren't tabs, so sign-in popups stay as they are.
function keepNewPagesInWindow(win) {
  // The window getter returns a read-only XPCOM wrapper. Customize a fresh JS
  // instance before handing it to the window instead.
  const handler = new lazy.BrowserDOMWindow(win);
  const { gBrowser } = win;
  const { createContentWindowInFrame, openURIInFrame } = handler;

  // With no opener, nothing needs the old page, so this works like a normal link.
  handler.openURIInFrame = function (uri, params, where, flags, name) {
    if (!isNewTabLocation(where)) {
      return openURIInFrame.call(this, uri, params, where, flags, name);
    }
    gBrowser.fixupAndLoadURIString(uri?.spec ?? "about:blank", {
      triggeringPrincipal: params.triggeringPrincipal,
      policyContainer: params.policyContainer,
      referrerInfo: params.referrerInfo,
    });
    return gBrowser.selectedBrowser;
  };

  // Creating a content window needs a fresh browser, even for a noopener link.
  // Keep that browser here; closing it returns to the page underneath. Passing
  // openWindowInfo also preserves live openers used by sign-in flows.
  handler.createContentWindowInFrame = function (uri, params, where, flags, name) {
    if (!isNewTabLocation(where)) {
      return createContentWindowInFrame.call(this, uri, params, where, flags, name);
    }
    const tab = gBrowser.addTab("about:blank", {
      triggeringPrincipal: params.triggeringPrincipal,
      referrerInfo: params.referrerInfo,
      userContextId: params.openerOriginAttributes?.userContextId,
      openWindowInfo: params.openWindowInfo,
      openerBrowser: params.openerBrowser,
      policyContainer: params.policyContainer,
      name,
      skipLoad: true,
    });
    gBrowser.selectedTab = tab;
    return tab.linkedBrowser;
  };
  win.browserDOMWindow = handler;

  // The result still says "Switch to Tab", but this stays in the window.
  win.switchToTabHavingURI = uri => {
    win.openTrustedLinkIn(typeof uri === "string" ? uri : uri.spec, "current", {});
    return true;
  };
}

function scopeOpenLinkIn() {
  const helper = lazy.URILoadingHelper;
  const openLinkIn = helper.openLinkIn;
  helper.openLinkIn = function (win, url, where, params) {
    const scoped =
      littleWindows.has(win) &&
      ["current", "tab", "tabshifted", "window"].includes(where) &&
      !params.private;
    if (scoped) {
      // A loaded browser can't change containers. Give an explicit container
      // request its own local tab instead of allowing Firefox to use main.
      const browser = params.targetBrowser ?? win.gBrowser.selectedBrowser;
      if (
        params.userContextId != null &&
        params.userContextId !==
          browser.browsingContext.originAttributes.userContextId
      ) {
        const tab = win.gBrowser.addTab("about:blank", {
          userContextId: params.userContextId,
          triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
        });
        win.gBrowser.selectedTab = tab;
        params = { ...params, targetBrowser: tab.linkedBrowser };
      }
      where = "current";
    }
    return openLinkIn.call(this, win, url, where, params);
  };
}

function setUpLittleWindow(win) {
  lazy.SessionStore.setCustomWindowValue(win, SESSION_MARK, "true");
  unlockPalette(win);
  keepNewPagesInWindow(win);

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
  scopeOpenLinkIn();
  limitPaletteProviders();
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
    try {
      setUpLittleWindow(win);
    } catch (e) {
      console.error("[LittleZen] Window setup failed:", e);
      Cu.reportError(e);
    }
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
