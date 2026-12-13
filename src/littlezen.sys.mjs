// ==UserScript==
// @name        Little Zen
// @description Opens links from other apps in a small self-contained window
// @version     0.11.3
// ==/UserScript==

import { AppConstants } from "resource://gre/modules/AppConstants.sys.mjs";
import "./littlezen-performance.sys.mjs";
import { sortPinned } from "./littlezen-extensions.sys.mjs";
import { floatFindBar } from "./littlezen-findbar.sys.mjs";
import { getDeferredTabs, restoreSpace } from "./littlezen-spaces.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  AddonManager: "resource://gre/modules/AddonManager.sys.mjs",
  BrowserDOMWindow: "resource:///modules/BrowserDOMWindow.sys.mjs",
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  CustomKeys: "moz-src:///browser/components/customkeys/CustomKeys.sys.mjs",
  ExtensionParent: "resource://gre/modules/ExtensionParent.sys.mjs",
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
  UrlbarUtils: "moz-src:///browser/components/urlbar/UrlbarUtils.sys.mjs",
  UrlbarPrefs: "moz-src:///browser/components/urlbar/UrlbarPrefs.sys.mjs",
  ZenSessionStore: "resource:///modules/zen/ZenSessionManager.sys.mjs",
  ZenWindowSync: "resource:///modules/zen/ZenWindowSync.sys.mjs",
});

const ENABLED_PREF = "littlezen.enabled";
const SESSION_MARK = "littleZen";
const MOST_RECENT_SPACE = "most-recent-space";
const PREVIOUS_TAB_COMMAND = "littlezen:previous-tab";
const CURRENT_SPACE_TAB_COMMAND = "littlezen:current-space-tab";
const CLIPBOARD_COMMAND = "littlezen:clipboard";
const CLOSE_ON_BACK_PREF = "zen.tabs.close-on-back-with-no-history";
const PAGE_COLOR_PREF = "littlezen.toolbar.page-color";
const SPACE_COLOR_PREF = "littlezen.space-theme.page-color";
const SHORT_TAB_MENU_PREF = "littlezen.tabs.short-context-menu";
const DUPLICATE_KEY_PREF = "littlezen.tabs.duplicate-shortcut";
const BOOKMARKS_SIDEBAR_KEY_PREF = "littlezen.bookmarks.unbind-sidebar-shortcut";
const PAGE_BORDER_PREF = "littlezen.page-border";
// Tab context menu items that are left out: for any selection, for a single
// tab, and for several selected tabs.
const TAB_MENU_EXTRAS = [
  "#context_openANewTab",
  "#context_zenMoveToFolder",
  "#context_moveTabToGroup",
  "#context_moveTabToNewGroup",
  "#context_zenSplitTabs",
  "#context_zen-add-essential",
  "#context_zen-remove-essential",
  "#context_zen-edit-tab-title",
  "#context_zen-edit-tab-icon",
  "#context_unloadTab",
  ".share-tab-url-item",
  "#context_shareSelectedTabs",
  "#context_selectAllTabs",
  "#context_sendTabToDevice",
  "#context_closeTabOptions",
  "#context_undoCloseTab",
  "#context_zen-add-domain-to-routing",
];
const SINGLE_TAB_MENU_EXTRAS = [
  "#context_reloadTab",
  "#context_pinTab",
  "#context_unpinTab",
  "#context_askChat",
  "#context_bookmarkTab",
  "#context_moveTabOptions",
  "#context_zen-reset-pinned-tab",
];
const MULTI_TAB_MENU_EXTRAS = [
  "#context_reloadSelectedTabs",
  "#context_pinSelectedTabs",
  "#context_unpinSelectedTabs",
  "#context_bookmarkSelectedTabs",
  "#context_closeDuplicateTabs",
];
const FOLDER_MENU_EXTRAS = [
  "#context_zenFolderChangeIcon",
  "#context_zenShareFolder",
  "#context_zenFolderUnpack",
];
// The menu for the sidebar's empty space, which toolbars share.
const SIDEBAR_MENU_EXTRAS = [
  "#zen-panel-ui-live-folder-create",
  "#toolbar-context-reloadSelectedTab",
  "#toolbar-context-reloadSelectedTabs",
  "#toolbar-context-bookmarkSelectedTab",
  "#toolbar-context-bookmarkSelectedTabs",
  "#toolbar-context-selectAllTabs",
  "#toolbar-context-undoCloseTab",
  "#zen-toolbar-context-tabs-right",
];
const TINT_ACTOR = "LittleZenTint";
const WIDTH = 900;
const HEIGHT = 640;
const FEATURES = `titlebar,close,resizable,minimizable,scrollbars,status,width=${WIDTH},height=${HEIGHT}`;
// How far below the pointer a torn-off tab's little window starts, so the
// pointer lands on its toolbar.
const TOOLBAR_GRAB = 20;
// How long to hold the promote button before its space menu opens, as for
// Firefox's back and forward buttons.
const SPACE_MENU_HOLD_MS = 500;
const LINK_HANDLER_CONTRACT = "@littlezen/link-handler;1";
const LINK_HANDLER_CID = Components.ID("{f531cbf5-025c-49b1-8c6c-f08cb6efc076}");
// Window options Firefox reads to hide an extension popup's toolbar, and to
// mark windows it opens for a purpose of its own, such as a Mac app's sign-in.
const EXTENSION_POPUP_OPTION = "web-extension-popup-window";
const SPECIAL_WINDOW_OPTIONS = [
  "aswebauth",
  "chromeless-window",
  "ai-window",
  "aiwindow-immersive-view",
  "taskbartab",
];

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
// Little windows that a site or an extension opened as a popup.
const requestedPopups = new WeakSet();

const paletteQueries = new WeakMap();
// The color along the top edge of each page that follows it, as [r, g, b], or
// null for a page that can't report one.
const pageColors = new WeakMap();
// How long a selected tab can be without a page before its window stops
// keeping the last page's color.
const NO_PAGE_MS = 1000;
// Main windows whose space theme follows the page they show, each with the
// function that starts following the selected page.
const spaceColorWindows = new WeakMap();
const promotingTabs = new WeakSet();
const titlebarsHidden = new WeakSet();

let getNormalWindow = null;
// The space the last closed main window was showing, for links that arrive
// while no main window is open.
let lastActiveSpace = null;
// The window whose new tab Zen's window sync is copying into the others.
let copyingTabFrom = null;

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
    !(fallback && lazy.PrivateBrowsingUtils.isWindowPrivate(fallback)) &&
    // A URL rule is a deliberate choice, so it beats the little window.
    !manager
      .getAllRoutes()
      .some(route => manager.isRouteMatching(uri.spec, route))
  );
}

// Without a main window, the spaces come from Zen's saved sidebar instead.
function openLittleWindow(manager, uri, main) {
  const route = manager.routeUri(uri.spec, { fromExternal: true });
  // Use the routed space's container so the page sees the same logins it
  // would in a normal tab.
  let space;
  if (main) {
    const spaces = main.gZenWorkspaces;
    space =
      spaces.getWorkspaceFromId(route) ?? spaces.getActiveWorkspaceFromCache();
  } else {
    const id = route === MOST_RECENT_SPACE ? lastActiveSpace : route;
    space = lazy.ZenSessionStore.getClonedSpaces().find(s => s.uuid === id);
  }
  openWindowForLittle(
    buildArgs(uri.spec, space?.containerTabId ?? 0),
    route === MOST_RECENT_SPACE ? null : route
  );
}

// Opens a little window that loads args, or adopts the tab in them. Promoting
// its page later moves it into spaceId, or the active space when null.
function openWindowForLittle(args, spaceId, features = FEATURES) {
  // No openerWindow: with one, Zen starts an unsynced window in the opener's
  // container, which leaves a blank tab behind when the routed space differs.
  const win = lazy.BrowserWindowTracker.openWindow({
    all: false,
    features,
    args,
    zenSyncedWindow: false,
  });
  littleWindows.set(win, spaceId);
  // Before the first layout, so the window never shows its title bar.
  win.addEventListener("MozBeforeInitialXULLayout", () => hideTitlebar(win), {
    once: true,
  });
  return win;
}

// Dropping a tab outside the main window puts it in a little window, where
// Zen would open a new normal window. The page moves without reloading, and
// promoting it returns it to its space. Pinned tabs, Essentials, split views
// and several selected tabs keep Zen's behavior, as does Move to New Window.
function tearOffIntoLittleWindow(win) {
  const { gBrowser } = win;
  // Firefox detaches the tab from its dragend handler. Note where the drop
  // was, for that call only.
  let drop = null;
  win.addEventListener(
    "dragend",
    event => {
      drop = event;
      win.setTimeout(() => (drop = null));
    },
    true
  );
  const replaceTabsWithWindow = gBrowser.replaceTabsWithWindow;
  gBrowser.replaceTabsWithWindow = function (tab, ...args) {
    if (
      drop &&
      Services.prefs.getBoolPref(ENABLED_PREF, true) &&
      this.isTab(tab) &&
      !tab.multiselected &&
      !tab.splitview &&
      !tab.pinned &&
      !tab.hasAttribute("zen-empty-tab") &&
      this.tabs.length > 1
    ) {
      try {
        return adoptIntoLittleWindow(win, tab, drop);
      } catch (e) {
        console.error("[LittleZen] Opening the dropped tab normally:", e);
      }
    }
    return replaceTabsWithWindow.call(this, tab, ...args);
  };
}

// Centers the little window on the pointer with its toolbar under it, kept on
// the screen the tab was dropped on. This follows Firefox's own detach math.
function adoptIntoLittleWindow(win, tab, drop) {
  const { screen } = drop;
  const ourCssToDesktop = win.devicePixelRatio / win.desktopToDeviceScale;
  const screenCssToDesktop = screen
    ? screen.defaultCSSScaleFactor / screen.contentsScaleFactor
    : ourCssToDesktop;
  const width = WIDTH * screenCssToDesktop;
  const height = HEIGHT * screenCssToDesktop;
  let left = drop.screenX * ourCssToDesktop - width / 2;
  let top = drop.screenY * ourCssToDesktop - TOOLBAR_GRAB * screenCssToDesktop;
  // A synthesized drop has no screen to keep the window on.
  if (screen) {
    const available = [{}, {}, {}, {}];
    screen.GetAvailRectDisplayPix(...available);
    const [availX, availY, availWidth, availHeight] = available.map(
      out => out.value
    );
    const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
    left = clamp(left, availX, availX + availWidth - width);
    top = clamp(top, availY, availY + availHeight - height);
  }

  // Fade the tab out right away, as Firefox does, while the window opens.
  if (!win.gReduceMotion) {
    tab.style.maxWidth = "";
    tab.removeAttribute("fadein");
  }
  const args = Cc["@mozilla.org/array;1"].createInstance(Ci.nsIMutableArray);
  args.appendElement(tab);
  return openWindowForLittle(
    args,
    tab.getAttribute("zen-workspace-id") || null,
    `${FEATURES},screenX=${Math.round(left / ourCssToDesktop)},screenY=${Math.round(top / ourCssToDesktop)}`
  );
}

// Popups that a site or an extension opens, such as a sign-in, payment or
// password manager window, become little windows too. Each keeps its size
// and its opener, so the page that opened it still hears back from it.
// Private windows, picture-in-picture and windows Firefox opens for its own
// features keep Zen's popup.
function onWindowOpened(win) {
  win.addEventListener(
    "MozBeforeInitialXULLayout",
    () => {
      try {
        takePopup(win);
      } catch (e) {
        console.error("[LittleZen] Leaving the popup as it is:", e);
      }
      try {
        bindDuplicateTabKey(win);
      } catch (e) {
        console.error("[LittleZen] ⌘⇧K not bound to Duplicate Tab:", e);
      }
      try {
        unbindBookmarksSidebarKey(win);
      } catch (e) {
        console.error("[LittleZen] ⌘B still opens the bookmarks sidebar:", e);
      }
    },
    { once: true }
  );
}

// ⌘⇧K duplicates the selected tab. Zen ships its Duplicate Tab key unbound and
// gives ⌘⇧K to Close All Unpinned Tabs, so move it over. This runs before
// Firefox applies about:keyboard, which takes the bindings it finds then as
// the defaults, so a binding set there still wins and Reset returns to these.
// A key about:keyboard has already customized in this session is its to keep.
// The key is reserved, as ⌘W and ⌘T are, so pages can't take it. Many catch
// ⌘K for a search box and take ⌘⇧K with it.
function bindDuplicateTabKey(win) {
  if (
    win.location.href !== AppConstants.BROWSER_CHROME_URL ||
    !Services.prefs.getBoolPref(DUPLICATE_KEY_PREF, true)
  ) {
    return;
  }
  const doc = win.document;
  const duplicate = doc.getElementById("zen-duplicate-tab");
  if (duplicate?.localName !== "key") {
    throw new Error("Zen's Duplicate Tab key is gone");
  }
  const customized = key => !!lazy.CustomKeys.getDefaultKey(key.id);
  const closeUnpinned = doc.getElementById("zen-close-all-unpinned-tabs");
  if (
    closeUnpinned?.getAttribute("key")?.toUpperCase() === "K" &&
    closeUnpinned.getAttribute("modifiers") === "accel,shift" &&
    !customized(closeUnpinned)
  ) {
    closeUnpinned.removeAttribute("key");
    closeUnpinned.removeAttribute("modifiers");
  }
  if (!customized(duplicate)) {
    duplicate.removeAttribute("keycode");
    duplicate.setAttribute("key", "K");
    duplicate.setAttribute("modifiers", "accel,shift");
  }
  duplicate.setAttribute("reserved", "true");
  reinsertKeyset(duplicate.parentElement);
}

// ⌘B opens and closes Firefox's bookmarks sidebar. Leave it without a key, so
// ⌘B does nothing unless the page uses it. Fluent fills in the letter from
// data-l10n-id, so that goes too. Like bindDuplicateTabKey, this runs before
// about:keyboard applies its bindings, so a key set there still wins and Reset
// returns to none. A key about:keyboard has already customized in this session
// is its to keep.
function unbindBookmarksSidebarKey(win) {
  if (
    win.location.href !== AppConstants.BROWSER_CHROME_URL ||
    !Services.prefs.getBoolPref(BOOKMARKS_SIDEBAR_KEY_PREF, true)
  ) {
    return;
  }
  const key = win.document.getElementById("viewBookmarksSidebarKb");
  if (key?.localName !== "key") {
    throw new Error("Firefox's bookmarks sidebar key is gone");
  }
  if (lazy.CustomKeys.getDefaultKey(key.id)) {
    return;
  }
  for (const attr of ["data-l10n-id", "key", "keycode", "modifiers"]) {
    key.removeAttribute(attr);
  }
  reinsertKeyset(key.parentElement);
}

// Gecko reads a keyset's keys only when the keyset is inserted.
function reinsertKeyset(keyset) {
  const { parentNode, nextSibling } = keyset;
  keyset.remove();
  parentNode.insertBefore(keyset, nextSibling);
}

// This runs before Firefox sets up the window and lays it out, so the popup
// never shows its title bar, and an extension's popup never hides its toolbar.
function takePopup(win) {
  if (
    littleWindows.has(win) ||
    win.location.href !== AppConstants.BROWSER_CHROME_URL ||
    win.toolbar.visible ||
    !Services.prefs.getBoolPref(ENABLED_PREF, true) ||
    lazy.PrivateBrowsingUtils.isWindowPrivate(win) ||
    win.browsingContext.isDocumentPiP ||
    win.arguments?.[0]?.hasAttribute?.("mini-window")
  ) {
    return;
  }
  const options = win.arguments?.[1];
  if (options instanceof Ci.nsIPropertyBag2) {
    if (SPECIAL_WINDOW_OPTIONS.some(key => options.hasKey(key))) {
      return;
    }
    // Firefox hides the toolbar of an extension's popup and puts the
    // extension's name in its title instead. Show the toolbar as a site's
    // popup does, URL included.
    if (options.hasKey(EXTENSION_POPUP_OPTION)) {
      if (!(options instanceof Ci.nsIWritablePropertyBag)) {
        return;
      }
      options.deleteProperty(EXTENSION_POPUP_OPTION);
    }
  }
  littleWindows.set(win, null);
  requestedPopups.add(win);
  hideTitlebar(win);
}

// Popups keep the native title bar. Lift only that popup rule so the toolbar
// takes its place, as in a normal window, and drop the native window controls
// that would sit on top of it. The toolbar has a close button instead, and the
// window moves by dragging its URL while it isn't being edited.
function hideTitlebar(win) {
  if (titlebarsHidden.has(win)) {
    return;
  }
  const titlebar = win.CustomTitlebar;
  const allowedBy = titlebar.allowedBy;
  titlebar.allowedBy = function (condition, allow) {
    return allowedBy.call(this, condition, allow || condition === "non-popup");
  };
  titlebar.allowedBy("non-popup", true);

  const style = win.document.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "style"
  );
  style.textContent = `
    .titlebar-buttonbox-container { display: none !important; }
    #urlbar-container,
    #urlbar:not([focused]) .urlbar-input-box > input { -moz-window-dragging: drag; }
    #urlbar[focused],
    .urlbar-input-container > :not(.urlbar-input-box) { -moz-window-dragging: no-drag; }
  `;
  win.document.documentElement.appendChild(style);
  titlebarsHidden.add(win);
}

// Both window types use the same icon, toolbar styling and normal close flow,
// including Firefox's checks for pages that ask before closing.
function createCloseButton(win) {
  const { document } = win;
  const button = document.createXULElement("toolbarbutton");
  button.id = "little-zen-close";
  button.className = "toolbarbutton-1 little-zen-window-button";
  button.setAttribute("tooltiptext", "Close");
  button.setAttribute("aria-label", "Close");
  button.setAttribute("image", "chrome://browser/skin/zen-icons/close.svg");
  button.addEventListener("command", () => win.BrowserCommands.tryToCloseWindow());
  return button;
}

// A close button before the address bar, matching the buttons after it.
function addCloseButton(win) {
  const button = createCloseButton(win);
  win.document.getElementById("urlbar-container").before(button);
  insetCloseButton(win, button);
}

// Keep Zen's window-controls container: it moves between the sidebar and
// toolbar as layouts change, and already handles compact mode and fullscreen.
// Only its native traffic lights are replaced, so those rules keep working.
function replaceMacWindowControls(win) {
  if (AppConstants.platform !== "macosx") {
    return;
  }
  const { document } = win;
  const container = win.gZenVerticalTabsManager.actualWindowButtons;
  container.append(createCloseButton(win));
  const style = document.createElementNS("http://www.w3.org/1999/xhtml", "style");
  style.textContent = `
    .titlebar-buttonbox { display: none !important; }
    .titlebar-buttonbox-container {
      /* Zen's monochrome controls also draw three dots on the container. */
      background-image: none !important;
    }
    .titlebar-buttonbox-container > #little-zen-close {
      margin-inline-start: var(--zen-toolbox-padding);
      -moz-window-dragging: no-drag;
    }
  `;
  document.documentElement.appendChild(style);
  fillMainToolbar(win);
}

// The separate toolbar normally starts at the page's edge, leaving the rest
// of the sidebar's top row unused. Let it start after the sidebar's buttons
// instead, and give that space to the address bar. Measure the buttons so
// sidebar resizing and customized toolbar items keep their normal spacing.
function fillMainToolbar(win) {
  const { document } = win;
  const root = document.documentElement;
  const toolbox = document.getElementById("navigator-toolbox");
  const buttons = document.getElementById("zen-sidebar-top-buttons");
  const wrapper = document.getElementById("zen-appcontent-navbar-wrapper");
  const style = document.createElementNS("http://www.w3.org/1999/xhtml", "style");
  style.textContent = `
    :root[little-zen-wide-toolbar] {
      & #zen-sidebar-top-buttons {
        max-width: fit-content;
        flex: 0 0 auto;
      }
      & #zen-appcontent-navbar-container {
        margin-left: calc(-1 * var(--little-zen-toolbar-overlap, 0px));
        width: calc(100% + var(--little-zen-toolbar-overlap, 0px));
      }
    }
    :root:not([zen-single-toolbar="true"], [customizing])
      #nav-bar-customization-target > toolbarspring {
      display: none;
    }
  `;
  root.appendChild(style);
  const update = () => {
    const expand = root.getAttribute("zen-sidebar-expanded") === "true" &&
      !["zen-single-toolbar", "zen-compact-mode", "zen-right-side", "inDOMFullscreen"]
        .some(name => root.getAttribute(name) === "true") &&
      !root.hasAttribute("customizing") && buttons.parentElement === toolbox;
    root.toggleAttribute("little-zen-wide-toolbar", expand);
    if (expand) {
      const overlap = Math.max(0,
        wrapper.getBoundingClientRect().left - buttons.getBoundingClientRect().right);
      root.style.setProperty("--little-zen-toolbar-overlap", `${overlap}px`);
    } else {
      root.style.removeProperty("--little-zen-toolbar-overlap");
    }
  };
  const resize = new win.ResizeObserver(update);
  for (const node of [toolbox, buttons, wrapper]) resize.observe(node);
  const layout = new win.MutationObserver(update);
  layout.observe(root, { attributes: true, attributeFilter: [
    "zen-sidebar-expanded", "zen-single-toolbar", "zen-compact-mode",
    "zen-right-side", "inDOMFullscreen", "customizing",
  ] });
  win.addEventListener("unload", () => {
    resize.disconnect();
    layout.disconnect();
  }, { once: true });
  update();
}

function styleSidebar(win) {
  const { document } = win;
  const style = document.createElementNS("http://www.w3.org/1999/xhtml", "style");
  style.textContent = `
    @media (forced-colors: none) and -moz-pref("zen.theme.essentials-favicon-bg") {
      .tabbrowser-tab[zen-essential="true"][visuallyselected][image]:not([image=""]) {
        /* Let the favicon layer that colors the outline show through the fill. */
        & > .tab-stack > .tab-background {
          --zen-essential-tab-selected-bg: rgb(255 255 255 / 12%);
          --zen-essential-tab-selected-bg-hover: rgb(255 255 255 / 18%);
        }

        /* Give the favicon an edge when it blends into its own color. */
        & .tab-icon-image {
          filter: drop-shadow(0 0 1px rgb(0 0 0 / 80%));
        }
      }
    }

    /* Restyle Zen's folder SVG, keeping its custom symbol and active dots. */
    zen-folder > .tab-group-label-container > .tab-group-folder-icon > svg {
      filter: none;
      transform: translate(-1px, -1px) !important;
      & .back:first-of-type {
        d: path("M5 8a2 2 0 0 1 2-2h4.2a2 2 0 0 1 1.4.6L14 8h6a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2Z");
        fill: none !important;
        stroke: currentColor !important;
        stroke-width: 1.5px !important;
        stroke-linecap: round;
        stroke-linejoin: round;
        transform: none !important;
      }
      & .back + .back,
      & .front { display: none; }
      &[state="open"] .back:first-of-type {
        d: path("M5 13V8a2 2 0 0 1 2-2h4.2a2 2 0 0 1 1.4.6L14 8h5a2 2 0 0 1 2 2v2M5 12h17a1 1 0 0 1 1 1.3l-2.1 7.2A2 2 0 0 1 19 22H6a2 2 0 0 1-2-2.4Z");
      }
      & :is(.icon, .dots) { transform: none !important; }
      & .dots { fill: currentColor !important; }
    }
  `;
  document.documentElement.appendChild(style);
}

// The tab context menu leaves out the items in TAB_MENU_EXTRAS, and those
// listed for a single tab or for several selected tabs. A folder's menu leaves
// out FOLDER_MENU_EXTRAS, and Rename Folder while the sidebar is collapsed,
// since Zen edits the name in place and there's no name to edit then. The
// sidebar's own menu leaves out SIDEBAR_MENU_EXTRAS.
// macOS shows these menus natively, which follows the
// hidden attribute rather than CSS. Firefox and Zen set that
// attribute on some items every time the menu opens, some of them late, so the
// items are hidden again whenever one changes while the menu is open. Items
// hidden here are shown again on close, so turning this off brings them back.
function shortenTabMenus(win) {
  const { gBrowser } = win;
  shortenMenu(win, "tabContextMenu", menu => {
    const trigger = menu.triggerNode;
    const tab = trigger?.tab || trigger?.closest?.("tab") || gBrowser.selectedTab;
    return [...TAB_MENU_EXTRAS, ...(tab?.multiselected ? MULTI_TAB_MENU_EXTRAS : SINGLE_TAB_MENU_EXTRAS)];
  });
  shortenMenu(win, "zenFolderActions", () =>
    win.document.documentElement.hasAttribute("zen-sidebar-expanded")
      ? FOLDER_MENU_EXTRAS
      : [...FOLDER_MENU_EXTRAS, "#context_zenFolderRename"]);
  shortenMenu(win, "toolbar-context-menu", () => SIDEBAR_MENU_EXTRAS);
}

// Zen's folders are tab groups underneath, so Firefox's item for taking a tab
// out of one says "Remove from Group". Firefox's localization writes that label
// again whenever the menu opens, so it's replaced whenever it changes while the
// menu is open, and handed back to the localization for tabs outside folders.
function nameFolderRemoval(win) {
  const { document, gBrowser } = win;
  const menu = document.getElementById("tabContextMenu");
  const item = document.getElementById("context_ungroupTab");
  if (!menu || !item) return;
  let label = null;
  let renamed = false;
  const apply = () => {
    if (label && item.getAttribute("label") !== label) item.setAttribute("label", label);
  };
  const observer = new win.MutationObserver(apply);
  menu.addEventListener("popupshowing", event => {
    if (event.target !== menu) return;
    const trigger = menu.triggerNode;
    const tab = trigger?.tab || trigger?.closest?.("tab") || gBrowser.selectedTab;
    const tabs = tab?.multiselected ? gBrowser.selectedTabs : [tab];
    const folders = new Set(tabs.map(each => each?.group));
    if (![...folders].every(folder => folder?.isZenFolder)) {
      label = null;
      if (renamed) document.l10n.translateElements([item]);
      renamed = false;
      return;
    }
    label = folders.size > 1 ? "Remove from Folders" : "Remove from Folder";
    renamed = true;
    apply();
    observer.observe(item, { attributes: true, attributeFilter: ["label"] });
  });
  menu.addEventListener("popuphidden", event => {
    if (event.target === menu) observer.disconnect();
  });
}

// Zen renames a folder in place only from its menu, because one click on the
// name already opens or closes the folder. A double click on the name renames
// it too. Its two clicks still open and close the folder, which leaves it as
// it was. Zen's rename does nothing while the sidebar is collapsed.
function renameFolderOnDoubleClick(win) {
  const tabs = win.document.getElementById("tabbrowser-tabs");
  if (!tabs) return;
  tabs.addEventListener("dblclick", event => {
    const folder = event.target.closest?.(".tab-group-label")?.group;
    if (event.button === 0 && folder?.isZenFolder) folder.rename();
  });
}

// The short menu leaves out Zen's Move to Folder submenu, so with several tabs
// selected it offers one item that puts them in a new folder, as that
// submenu's New Folder does. Firefox lays this menu out on first show and gives
// up if it finds an item it doesn't know, so the item is only in the menu while
// it's open.
function addNewFolderItem(win) {
  const { document, gBrowser, gZenFolders } = win;
  const menu = document.getElementById("tabContextMenu");
  if (!menu || !gZenFolders || !document.getElementById("context_zenMoveToFolder")) return;
  const item = document.createXULElement("menuitem");
  item.id = "context_littleZenNewFolder";
  item.setAttribute("label", "Add Tabs to New Folder");
  let trigger = null;
  let tabs = [];
  item.addEventListener("command", () => {
    // Like Zen, put the folder where the right-clicked tab is, or after its
    // split view, or after its folder if that can't hold another level.
    const inPlace = !trigger.group?.hasAttribute("split-view-group") &&
      gZenFolders.canDropElement({ isZenFolder: true }, trigger);
    gZenFolders.createFolder(tabs, {
      insertBefore: inPlace ? trigger : null,
      insertAfter: inPlace ? null : trigger.group,
      renameFolder: true,
    });
  });
  menu.addEventListener("popupshowing", event => {
    if (event.target !== menu) return;
    const node = menu.triggerNode;
    trigger = node?.tab || node?.closest?.("tab") || gBrowser.selectedTab;
    tabs = trigger?.multiselected ? gBrowser.selectedTabs : [];
    const anchor = document.getElementById("context_zenMoveToFolder");
    // Zen keeps Essentials and Live Folder tabs out of folders.
    const fits = Services.prefs.getBoolPref(SHORT_TAB_MENU_PREF, true) &&
      tabs.length > 1 && anchor?.parentNode === menu && !tabs.some(tab =>
        tab.hasAttribute("zen-essential") || tab.hasAttribute("zen-live-folder-item-id"));
    if (fits) anchor.before(item);
    else item.remove();
  });
  menu.addEventListener("popuphidden", event => {
    if (event.target !== menu) return;
    // A picked item's command can come after popuphidden, as macOS's native
    // menus send it, so the item stays until that's done.
    win.setTimeout(() => {
      if (menu.state === "closed") item.remove();
    });
  });
}

function shortenMenu(win, id, extrasFor) {
  const menu = win.document.getElementById(id);
  if (!menu) return;
  const hiddenHere = new Set();
  let extras = "";
  const hide = node => {
    if (node.hidden) return;
    node.hidden = true;
    hiddenHere.add(node);
  };
  const trim = () => {
    for (const node of menu.querySelectorAll(`:scope > :is(${extras})`)) hide(node);
    // Keep one separator between groups that still have items.
    let hasItems = false;
    let trailing = null;
    for (const node of menu.children) {
      if (node.hidden) continue;
      if (node.localName !== "menuseparator") {
        hasItems = true;
        trailing = null;
      } else if (hasItems) {
        hasItems = false;
        trailing = node;
      } else {
        hide(node);
      }
    }
    if (trailing) hide(trailing);
  };
  const observer = new win.MutationObserver(() => {
    trim();
    observer.takeRecords();
  });
  menu.addEventListener("popupshowing", event => {
    if (event.target !== menu || !Services.prefs.getBoolPref(SHORT_TAB_MENU_PREF, true)) return;
    extras = extrasFor(menu).join(", ");
    trim();
    observer.observe(menu, { attributes: true, attributeFilter: ["hidden"], childList: true, subtree: true });
  });
  menu.addEventListener("popuphidden", event => {
    if (event.target !== menu) return;
    observer.disconnect();
    for (const node of hiddenHere) node.hidden = false;
    hiddenHere.clear();
  });
}

// Back, forward and reload follow the close button. They're Firefox's own
// buttons, with their history menu, tooltips and disabled states. Popup chrome
// only hides them.
function showNavigationButtons(win) {
  const { document } = win;
  const buttons = ["back-button", "forward-button", "stop-reload-button"]
    .map(id => document.getElementById(id))
    .filter(Boolean);
  for (const button of buttons) {
    button.classList.remove("chromeclass-toolbar-additional");
  }
  document.getElementById("little-zen-close").after(...buttons);
  // Firefox swaps reload for stop while a page loads, and Zen draws stop as
  // the same × as the close button beside it. Keep reload; ⌘. still stops.
  const style = document.createElementNS("http://www.w3.org/1999/xhtml", "style");
  style.textContent = `
    #stop-reload-button > #reload-button { display: flex !important; }
    #stop-reload-button > #stop-button { display: none !important; }
  `;
  document.documentElement.appendChild(style);
}

// Inset the × from the toolbar's left edge as far as the ••• menu button is
// from its right edge. That gap depends on Zen's layout and spacing settings,
// so measure it, and again whenever the toolbar changes size.
function insetCloseButton(win, button) {
  const navbar = win.document.getElementById("nav-bar");
  const iconEdge = (node, side) => {
    const icon = node?.querySelector(".toolbarbutton-icon");
    const box = icon?.getBoundingClientRect();
    if (!box?.width) {
      return null;
    }
    const style = win.getComputedStyle(icon);
    return side === "left"
      ? box.left + parseFloat(style.paddingLeft)
      : box.right - parseFloat(style.paddingRight);
  };
  const update = () => {
    const edges = navbar.parentElement.getBoundingClientRect();
    const menu = iconEdge(win.document.getElementById("PanelUI-menu-button"), "right");
    const close = iconEdge(button, "left");
    if (menu === null || close === null) {
      return;
    }
    const margin = parseFloat(win.getComputedStyle(button).marginInlineStart) || 0;
    // The close icon's artwork has 1px more empty space than the menu's.
    const inset = edges.right - menu - (close - margin - edges.left) - 1;
    button.style.marginInlineStart = `${Math.max(0, Math.round(inset))}px`;
  };
  new win.ResizeObserver(update).observe(navbar);
}

// macOS moves the window from the URL but still sends the press, which would
// focus the address bar and open its suggestions for the whole drag. Hold the
// press back until the click, then drop it if the window moved, or replay it.
function moveWindowFromUrl(win) {
  const bar = win.gURLBar;
  let press = null;
  let replaying = false;
  bar.inputField.addEventListener("mousedown", event => {
    press = null;
    if (replaying || bar.focused || event.button !== 0 ||
        event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) {
      return;
    }
    press = {
      x: event.clientX,
      y: event.clientY,
      screenX: win.screenX,
      screenY: win.screenY,
    };
    event.preventDefault();
    event.stopPropagation();
  }, true);
  bar.inputField.addEventListener("click", event => {
    if (!press || replaying) {
      return;
    }
    const { x, y, screenX, screenY } = press;
    press = null;
    event.preventDefault();
    event.stopPropagation();
    if (win.screenX !== screenX || win.screenY !== screenY) {
      return;
    }
    win.setTimeout(() => {
      replaying = true;
      try {
        for (const type of ["mousedown", "mouseup"]) {
          win.synthesizeMouseEvent(type, x, y, { button: 0, clickCount: 1 });
        }
      } finally {
        replaying = false;
      }
    });
  }, true);
}

// A little window's toolbar, and a main window's space theme, take on the
// color along the top edge of the page they show, and follow it as the page
// changes and once it stops scrolling. The page reports that color from its
// own process, in littlezen-tint-child.mjs.
export class LittleZenTintParent extends JSWindowActorParent {
  receiveMessage({ name, data }) {
    const browser = this.browsingContext.embedderElement;
    const win = this.browsingContext.topChromeWindow;
    // Page processes are untrusted, so only take an RGB triple from the
    // page that's showing.
    if (
      name !== "LittleZenTint:Color" ||
      !(littleWindows.has(win) || spaceColorWindows.has(win)) ||
      this.manager !== this.browsingContext.currentWindowGlobal ||
      !Array.isArray(data) ||
      data.length !== 3 ||
      !data.every(value => Number.isInteger(value) && value >= 0 && value <= 255)
    ) {
      return;
    }
    pageColors.set(browser, data);
    if (browser === win.gBrowser.selectedBrowser) {
      showPageColor(win);
    }
  }
}

function registerTintActor() {
  ChromeUtils.registerWindowActor(TINT_ACTOR, {
    parent: { esModuleURI: import.meta.url },
    child: {
      esModuleURI: new URL("littlezen-tint-child.mjs", import.meta.url).href,
    },
    // Firefox treats web content processes as untrusted, and only runs actors
    // there that opt in.
    safeForUntrustedWebProcess: true,
  });
  Services.prefs.addObserver(PAGE_COLOR_PREF, () => {
    for (const win of littleWindows.keys()) {
      if (win.gBrowser) {
        for (const browser of win.gBrowser.browsers) {
          watchPageColor(browser);
        }
        showPageColor(win);
      }
    }
  });
  Services.prefs.addObserver(SPACE_COLOR_PREF, () => {
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      spaceColorWindows.get(win)?.();
    }
  });
}

// Whether this window's toolbar or space theme follows its page's color.
function followsPageColor(win) {
  return Services.prefs.getBoolPref(
    littleWindows.has(win) ? PAGE_COLOR_PREF : SPACE_COLOR_PREF,
    true
  );
}

// Starts or stops a page reporting its top edge color. Starting again makes
// it report the color it has now.
function watchPageColor(
  browser,
  watch = Services.prefs.getBoolPref(PAGE_COLOR_PREF, true)
) {
  const page = browser.browsingContext?.currentWindowGlobal;
  // A new window's first, blank page would only flash white.
  if (!page || page.isInitialDocument) {
    return;
  }
  try {
    if (watch) {
      page.getActor(TINT_ACTOR).sendAsyncMessage("LittleZenTint:Watch");
    } else {
      page.getExistingActor(TINT_ACTOR)?.sendAsyncMessage("LittleZenTint:Unwatch");
    }
  } catch {
    // The page can't report a color, so give the toolbar Zen's.
    pageColors.set(browser, null);
  }
}

// Relative luminance, as in WCAG and Zen's theme picker.
function luminance(rgb) {
  const [r, g, b] = rgb.map(value => {
    value /= 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// Goes back to Zen's colors if the selected tab still has no page to report one
// after a moment, such as about:blank or a stopped load. The moment covers a
// load that's starting, and window sync moving the page over from another
// window.
function expectPage(win) {
  const browser = win.gBrowser.selectedBrowser;
  win.setTimeout(() => {
    if (
      browser === win.gBrowser.selectedBrowser &&
      !pageColors.has(browser) &&
      browser.browsingContext?.currentWindowGlobal?.isInitialDocument &&
      !browser.webProgress?.isLoadingDocument
    ) {
      win.document.documentElement.removeAttribute("little-zen-page-color");
    }
  }, NO_PAGE_MS);
}

// A load in the selected tab can end without bringing a page.
function noteLoadEnd(win, browser, progress, flags) {
  if (
    browser === win.gBrowser.selectedBrowser &&
    progress.isTopLevel &&
    flags & Ci.nsIWebProgressListener.STATE_STOP &&
    flags & Ci.nsIWebProgressListener.STATE_IS_NETWORK &&
    !pageColors.has(browser)
  ) {
    expectPage(win);
  }
}

function showPageColor(win) {
  const root = win.document.documentElement;
  const { selectedBrowser, selectedTab } = win.gBrowser;
  const color =
    followsPageColor(win) && !selectedTab.hasAttribute("zen-empty-tab")
      ? pageColors.get(selectedBrowser)
      : null;
  // The page in this tab hasn't reported a color yet, so keep the last one.
  if (color === undefined) {
    expectPage(win);
    return;
  }
  if (!color) {
    root.removeAttribute("little-zen-page-color");
    return;
  }
  // Above this, dark text has more contrast than light text. Like Zen's own
  // toolbar text, it's the background color at 12%, mixed into black or white.
  const light = luminance(color) > 0.179;
  const text = color.map(value =>
    Math.round(value * 0.12 + (light ? 0 : 255 * 0.88))
  );
  root.style.setProperty("--little-zen-page-color", `rgb(${color.join(", ")})`);
  root.style.setProperty("--little-zen-page-text", `rgba(${text.join(", ")}, 0.9)`);
  root.style.setProperty("--little-zen-page-scheme", light ? "light" : "dark");
  root.setAttribute("little-zen-page-color", "");
}

// Paints the toolbar in the page's color, with text and buttons that stay
// readable on it. An open address bar or palette keeps Zen's colors. The
// color also fills in behind the page, so its rounded bottom corners don't
// show Zen's background.
function matchPageColor(win) {
  const { document, gBrowser } = win;
  const style = document.createElementNS("http://www.w3.org/1999/xhtml", "style");
  style.textContent = `
    :root[little-zen-page-color] #zen-appcontent-wrapper {
      background-color: var(--little-zen-page-color);
    }
    :root[little-zen-page-color] :is(
      #nav-bar toolbarbutton:not(#urlbar *),
      #urlbar:not([breakout-extend], [open], [zen-newtab])
    ) {
      color: var(--little-zen-page-text);
      color-scheme: var(--little-zen-page-scheme);
    }
  `;
  document.documentElement.appendChild(style);
  gBrowser.addTabsProgressListener({
    onLocationChange(browser, progress, request, location, flags) {
      if (
        progress.isTopLevel &&
        !(flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT)
      ) {
        // Keep the last page's color until the new page reports its own.
        watchPageColor(browser);
        showPageColor(win);
      }
    },
    onStateChange: (browser, progress, request, flags) =>
      noteLoadEnd(win, browser, progress, flags),
  });
  gBrowser.tabContainer.addEventListener("TabSelect", () => showPageColor(win));
  for (const browser of gBrowser.browsers) {
    watchPageColor(browser);
  }
}

// A main window paints its space theme in the color along the top edge of the
// page it shows. Zen's own theme stays as it is underneath: a layer over each
// of Zen's backgrounds fades in the page's color, and fades out again where a
// page has no color, so the space's saved theme never changes. Text and
// buttons on the sidebar and toolbar switch between light and dark to stay
// readable, while the space's accent color stays. An open address bar keeps
// Zen's colors. Only the selected page reports its color.
function matchSpaceToPage(win) {
  const { document, gBrowser } = win;
  const html = name => document.createElementNS("http://www.w3.org/1999/xhtml", name);
  for (const background of document.querySelectorAll(
    "#zen-browser-background, #zen-toolbar-background"
  )) {
    const layer = html("div");
    layer.className = "little-zen-page-background";
    background.append(layer);
  }
  const style = html("style");
  style.textContent = `
    .little-zen-page-background {
      position: absolute;
      inset: 0;
      /* Over Zen's gradient and grain, so the color matches the page. */
      z-index: 2;
      pointer-events: none;
      border-radius: inherit;
      background-color: var(--little-zen-page-color);
      opacity: 0;
      transition: opacity 0.25s ease-out, background-color 0.25s ease-out;
      @media (prefers-reduced-motion: reduce) {
        transition: none;
      }
    }
    :root[little-zen-page-color] {
      --little-zen-zen-text: var(--toolbox-textcolor);
      & .little-zen-page-background {
        opacity: 1;
      }
      /* Zen colors each space's tabs on its own element, so cover those too. */
      & :is(#navigator-toolbox, #navigator-toolbox zen-workspace, #zen-appcontent-navbar-wrapper) {
        --toolbox-textcolor: var(--little-zen-page-text) !important;
        --toolbox-textcolor-inactive: var(--little-zen-page-text) !important;
        --toolbar-color: var(--little-zen-page-text) !important;
        --toolbar-field-color: var(--little-zen-page-text) !important;
        --toolbar-color-scheme: var(--little-zen-page-scheme) !important;
        color-scheme: var(--little-zen-page-scheme) !important;
        /* Inherited text is already resolved for Zen's scheme. */
        color: var(--little-zen-page-text) !important;
      }
      & #urlbar:is([breakout-extend], [open], [zen-newtab]) {
        --toolbox-textcolor: var(--little-zen-zen-text) !important;
        --toolbox-textcolor-inactive: var(--little-zen-zen-text) !important;
        --toolbar-color: var(--little-zen-zen-text) !important;
        --toolbar-field-color: var(--little-zen-zen-text) !important;
      }
    }
  `;
  document.documentElement.appendChild(style);

  let shown = null;
  const follow = () => {
    const browser = gBrowser.selectedBrowser;
    if (shown && shown !== browser) {
      watchPageColor(shown, false);
    }
    shown = browser;
    // Keep the last page's color until the new page reports its own.
    watchPageColor(browser, followsPageColor(win));
    showPageColor(win);
  };
  spaceColorWindows.set(win, follow);
  gBrowser.addTabsProgressListener({
    onLocationChange(browser, progress, request, location, flags) {
      if (
        browser === gBrowser.selectedBrowser &&
        progress.isTopLevel &&
        !(flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT)
      ) {
        follow();
      }
    },
    onStateChange: (browser, progress, request, flags) =>
      noteLoadEnd(win, browser, progress, flags),
  });
  gBrowser.tabContainer.addEventListener("TabSelect", follow);
  follow();
}

// A thin line around the page sets it apart from the sidebar and toolbar,
// which can share its color once the space theme follows the page. Compact
// mode hides them, so the page goes without it there. The line is a shade of
// the sidebar's text color, so it shows on light and dark pages. It's in a
// user sheet, so Zen's own outlines, such as split view's around the active
// page, still win.
//
// Zen rounds the box around the page, so the line goes outside that box. With
// no space around the page, Zen leaves the box square, and whatever rounds
// the page, such as a userChrome.css rule, rounds the browser instead. The
// box clips anything outside the browser, so the line goes just inside its
// edge, where it follows that rounding.
function outlinePage(win) {
  const css = `
    :root {
      --little-zen-page-border: color-mix(in srgb, var(--toolbox-textcolor) 15%, transparent);
    }
    :root[little-zen-page-color] {
      --little-zen-page-border: color-mix(in srgb, var(--little-zen-page-text) 15%, transparent);
    }
    :root[little-zen-page-border]:not([zen-compact-mode="true"], [inDOMFullscreen="true"]) {
      &:not([zen-no-padding="true"]) #tabbrowser-tabpanels
        .browserSidebarContainer:not(.zen-glance-overlay) {
        outline: 1px solid var(--little-zen-page-border);
      }
      &[zen-no-padding="true"] #tabbrowser-tabpanels
        .browserSidebarContainer:not(.zen-glance-overlay, #tabbrowser-tabpanels[zen-split-view="true"] > .deck-selected)
        browser[type="content"] {
        outline: 1px solid var(--little-zen-page-border);
        outline-offset: -1px;
      }
    }
  `;
  win.windowUtils.loadSheetUsingURIString(
    `data:text/css,${encodeURIComponent(css)}`,
    win.windowUtils.USER_SHEET
  );
  const root = win.document.documentElement;
  const sync = () =>
    root.toggleAttribute(
      "little-zen-page-border",
      Services.prefs.getBoolPref(PAGE_BORDER_PREF, true)
    );
  sync();
  Services.prefs.addObserver(PAGE_BORDER_PREF, sync);
  win.addEventListener(
    "unload",
    () => Services.prefs.removeObserver(PAGE_BORDER_PREF, sync),
    { once: true }
  );
}

// Where promoting a little window's page takes it: a main window, its spaces,
// and the space the page lands in. That's the chosen space, then the one the
// window's link routes to, then the main window's active space. A main window
// already showing that space takes the page, so no other window switches
// space. Otherwise it's the window Zen routes the page's address to. With no
// main window open, the spaces come from Zen's saved sidebar.
function promoteTarget(win, chosenSpace = null) {
  const wanted = chosenSpace ?? littleWindows.get(win) ?? null;
  const top = lazy.BrowserWindowTracker.getTopWindow({ private: false });
  if (!top) {
    const spaces = lazy.ZenSessionStore.getClonedSpaces();
    const id = wanted ?? lastActiveSpace;
    return {
      main: null,
      spaces,
      spaceId: spaces.some(space => space.uuid === id) ? id : null,
    };
  }
  const main =
    (wanted &&
      lazy.BrowserWindowTracker.getOrderedWindows({ private: false }).find(
        other =>
          !other.closed &&
          other.toolbar.visible &&
          !littleWindows.has(other) &&
          other.gZenWorkspaces?.activeWorkspace === wanted
      )) ||
    getNormalWindow.call(
      lazy.gZenSpaceRoutingManager,
      win.gBrowser.selectedBrowser.currentURI,
      top
    );
  const spaces = main.gZenWorkspaces;
  return {
    main,
    spaces: spaces.getWorkspaces(),
    spaceId: spaces.getWorkspaceFromId(wanted)
      ? wanted
      : spaces.activeWorkspace,
  };
}

// Moves the little window's page into a normal tab, in chosenSpace if given.
export async function promote(win, chosenSpace = null) {
  if (!littleWindows.has(win)) {
    return null;
  }
  const tab = win.gBrowser.selectedTab;
  if (promotingTabs.has(tab)) {
    return null;
  }
  promotingTabs.add(tab);
  try {
    const browser = tab.linkedBrowser;
    // Flush before moving so a newly loaded page survives session restore.
    await lazy.TabStateFlusher.flush(browser);
    // The main window watches the page again if it shows it.
    watchPageColor(browser, false);

    const { main, spaceId } = promoteTarget(win, chosenSpace);
    if (!main) {
      return openMainWindowWithTab(win, tab, spaceId);
    }
    const adopted = main.gBrowser.adoptTab(tab, { spaceId });
    await main.gZenWorkspaces.switchTabIfNeeded(adopted);
    main.focus();
    return adopted;
  } finally {
    promotingTabs.delete(tab);
  }
}

// replaceTabWithWindow refuses to move a window's only tab, so open a main
// window around it instead, the way a torn-off tab gets one. That window
// starts in a space of its own choosing, so move the tab into spaceId after.
async function openMainWindowWithTab(win, tab, spaceId) {
  const key = tab.linkedBrowser.permanentKey;
  const main = win.openDialog(
    AppConstants.BROWSER_CHROME_URL,
    "_blank",
    "chrome,dialog=no,all",
    tab
  );
  if (!spaceId) {
    return main;
  }
  const topics = ["browser-delayed-startup-finished", "domwindowclosed"];
  await new Promise(resolve => {
    const done = subject => {
      if (subject === main) {
        topics.forEach(topic => Services.obs.removeObserver(done, topic));
        resolve();
      }
    };
    topics.forEach(topic => Services.obs.addObserver(done, topic));
  });
  if (main.closed) {
    return main;
  }
  const spaces = main.gZenWorkspaces;
  await spaces.promiseInitialized;
  // The swap gives the page's browser the key it had in the little window.
  const adopted = (spaces.allStoredTabs ?? main.gBrowser.tabs).find(
    other => other.linkedBrowser?.permanentKey === key
  );
  if (adopted && !main.closed) {
    spaces.moveTabToWorkspace(adopted, spaceId);
    await spaces.switchTabIfNeeded(adopted);
  }
  return main;
}

// Popups get a read-only address bar. Unlocking it is all Zen's ⌘T needs.
function unlockPalette(win) {
  win.gURLBar.readOnly = false;
}

function setUpPalette(win) {
  const { gURLBar: bar, gBrowser, document } = win;
  const root = document.documentElement;
  // A floating palette leaves its current tab underneath. Keep visit history
  // per window, including tabs in other spaces, to find a different last tab.
  const recentTabs = [];
  const tabTargets = new WeakMap();
  let session = null;
  let opening = false;
  const tabs = () => [...new Set([
    ...gBrowser.tabs,
    ...(win.gZenWorkspaces?.allStoredTabs ?? []),
  ])];
  const valid = tab =>
    tab && !tab.closing && tabs().includes(tab) &&
    !tab.hasAttribute("zen-empty-tab");
  const isTabSwitch = result => result?.type === lazy.UrlbarShared.RESULT_TYPE.TAB_SWITCH ||
    result?.commandId?.startsWith("littlezen:deferred-tab:");
  const matchesTab = (result, tab) =>
    result.type === lazy.UrlbarShared.RESULT_TYPE.TAB_SWITCH &&
    tab.linkedBrowser.currentURI.spec === result.payload.url &&
    (tab.userContextId ?? 0) === (result.payload.userContext?.id ?? 0) &&
    (tab.group?.id ?? "") === (result.payload.tabGroup ?? "");
  const tabResult = (tab, title = tab.linkedBrowser.contentTitle || tab.label || tab.linkedBrowser.currentURI.spec) => {
    const result = new lazy.UrlbarResult({
      type: lazy.UrlbarShared.RESULT_TYPE.TAB_SWITCH,
      source: lazy.UrlbarShared.RESULT_SOURCE.TABS,
      payload: {
        title,
        url: tab.linkedBrowser.currentURI.spec,
        icon: tab.image || "chrome://global/skin/icons/defaultFavicon.svg",
        userContext: lazy.UrlbarUtils.getUserContextData(
          lazy.UrlbarShared.normalizedUserContextId(tab.userContextId, lazy.PrivateBrowsingUtils.isWindowPrivate(win))
        ),
        ...(tab.group?.id ? { tabGroup: tab.group.id } : {}),
        ...(lazy.UrlbarPrefs.get("secondaryActions.switchToTab")
          ? { action: lazy.UrlbarUtils.createTabSwitchSecondaryAction(tab.userContextId) } : {}),
      },
    });
    result.providerName = "UrlbarProviderOpenTabs";
    tabTargets.set(result, tab);
    return result;
  };
  const remember = () => {
    const tab = gBrowser.selectedTab;
    if (valid(tab)) {
      const index = recentTabs.indexOf(tab);
      if (index >= 0) recentTabs.splice(index, 1);
      recentTabs.unshift(tab);
    }
  };
  remember();
  gBrowser.tabContainer.addEventListener("TabSelect", remember);
  gBrowser.tabContainer.addEventListener("TabClose", event => {
    const index = recentTabs.indexOf(event.target);
    if (index >= 0) recentTabs.splice(index, 1);
  });
  Promise.resolve(win.gZenWorkspaces?.promiseInitialized).then(() => {
    if (win.closed) return;
    remember();
    for (const tab of [...tabs()].sort((a, b) => b.lastAccessed - a.lastAccessed)) {
      if (valid(tab) && !recentTabs.includes(tab)) recentTabs.push(tab);
    }
  });

  const currentSession = () => {
    if (!bar.hasAttribute("zen-newtab")) {
      session = null;
      return null;
    }
    if (!session) {
      remember();
      const tab = recentTabs.find(t => t !== gBrowser.selectedTab && valid(t));
      session = { tab, mode: "initial", draft: "" };
      // Capture one web link per opening, so the selected row keeps the same
      // destination while providers refresh or the user navigates the list.
      const clipboard = win.readFromClipboard().trim();
      const link = clipboard.length <= 2048 && !/\s/.test(clipboard)
        ? URL.parse(clipboard) : null;
      if (link && ["http:", "https:"].includes(link.protocol)) {
        const result = new lazy.UrlbarResult({
          type: lazy.UrlbarShared.RESULT_TYPE.URL,
          source: lazy.UrlbarShared.RESULT_SOURCE.OTHER_LOCAL,
          payload: {
            title: lazy.UrlbarShared.prepareUrlForDisplay(link.href, { trimURL: false }),
            url: link.href,
            icon: "chrome://global/skin/icons/clipboard.svg",
          },
        });
        result.providerName = "UrlbarProviderClipboard";
        result.commandId = CLIPBOARD_COMMAND;
        session.clipboardResult = result;
      }
      if (tab) {
        const result = tabResult(tab);
        result.commandId = PREVIOUS_TAB_COMMAND;
        session.result = result;
      }
    }
    return session;
  };

  const controller = bar.parentController;
  // Use the native row, picker, modifiers and telemetry. Only resolve this
  // row's switch to the exact local tab, including duplicate-URL pages. Also
  // reuse an existing little-window page when an ordinary tab result matches.
  let pickedTab = null;
  const pickResult = bar.pickResult;
  bar.pickResult = function (options) {
    const previous = pickedTab;
    const result = options.result;
    pickedTab = tabTargets.get(result) ?? (
      littleWindows.has(win) && result.type === lazy.UrlbarShared.RESULT_TYPE.TAB_SWITCH
        ? tabs().find(tab => valid(tab) && matchesTab(result, tab)) : null
    );
    try { return pickResult.call(this, options); }
    finally { pickedTab = previous; }
  };
  const switchToTab = controller.switchToTab;
  controller.switchToTab = function (...args) {
    const tab = pickedTab;
    if (!tab) return switchToTab.apply(this, args);
    if (!valid(tab)) return undefined;
    return Promise.resolve(win.gZenWorkspaces?.switchTabIfNeeded(tab)).then(() => {
      if (!win.closed && valid(tab)) {
        gBrowser.selectedTab = tab;
        tab.linkedBrowser.focus();
      }
    }).catch(e => console.error("[LittleZen] Switch to Tab:", e));
  };
  const startQuery = controller.startQuery;
  controller.startQuery = function (queryContext) {
    if (littleWindows.has(win)) paletteQueries.set(queryContext, win);
    currentSession();
    return startQuery.call(this, queryContext);
  };
  const view = bar.view;
  const syncSelection = () => {
    const state = currentSession();
    if (!state || !view.isOpen || !view.visibleResults.length) return;
    if (state.mode === "initial") {
      if (view.selectedRowIndex !== 0) view.selectedRowIndex = 0;
      bar.inputField.value = state.draft;
      // This is an automatic result selection, not edited URL text. Native
      // tab-switch picking checks this even while we keep the draft empty.
      bar.valueIsTyped = false;
    }
    if (state.mode === "input") {
      if (view.selectedRowIndex >= 0) view.selectedRowIndex = -1;
      bar.inputField.value = state.draft;
    }
  };
  const handleNavigation = bar.handleNavigation;
  bar.handleNavigation = function (options) {
    const state = currentSession();
    // Enter uses the promoted tab while the input keeps its editable draft.
    // Explicit selections, search modes and IME commits use the native path.
    if (state?.mode === "input" && view.isOpen && view.selectedRowIndex === -1 &&
        !this.searchMode && !this.isComposing && !options.oneOffParams &&
        view.queryContext?.searchString === state.draft && this.value === state.draft &&
        isTabSwitch(view.visibleResults[0])) {
      return this.pickElement(view.getFirstSelectableElement(), options.event);
    }
    return handleNavigation.call(this, options);
  };
  const showResults = view.onQueryResults;
  view.onQueryResults = function (context) {
    const state = currentSession();
    context.results = context.results.filter(
      result => result.commandId !== PREVIOUS_TAB_COMMAND && result.commandId !== CLIPBOARD_COMMAND &&
        result.commandId !== CURRENT_SPACE_TAB_COMMAND &&
        !result.commandId?.startsWith("littlezen:deferred-tab:")
    );
    const query = context.searchString.trim().toLocaleLowerCase();
    if (query && !littleWindows.has(win)) {
      const deferred = getDeferredTabs(win).filter(tab => {
        const entry = tab.entries?.[(tab.index || 1) - 1];
        return !tab.zenIsEmpty && entry && [tab.zenStaticLabel, entry.title, entry.url]
          .some(value => value?.toLocaleLowerCase().includes(query));
      }).slice(0, 5).map(tab => {
        const entry = tab.entries[(tab.index || 1) - 1];
        const result = new lazy.UrlbarResult({
          type: lazy.UrlbarShared.RESULT_TYPE.DYNAMIC,
          source: lazy.UrlbarShared.RESULT_SOURCE.ZEN_ACTIONS,
          payload: {
            title: "Switch to Tab", suggestion: "Switch to Tab",
            prettyName: tab.zenStaticLabel || entry.title || entry.url,
            dynamicType: "zen-actions", zenAction: true,
            icon: tab.image || "chrome://global/skin/icons/defaultFavicon.svg",
            query: "", shortcutContent: "",
            zenCommand: () => {
              restoreSpace(win, tab.zenWorkspace);
              const target = win.document.getElementById(tab.zenSyncId);
              return win.gZenWorkspaces.switchTabIfNeeded(target);
            },
          },
        });
        result.providerName = "ZenUrlbarProviderGlobalActions";
        result.commandId = `littlezen:deferred-tab:${tab.zenSyncId}`;
        const provider = lazy.ProvidersManager.getInstanceForSap("urlbar").getProvider(result.providerName);
        result.payload.viewTemplate = provider.getViewTemplate(result);
        result.payload.viewUpdate = provider.getViewUpdate(result);
        return result;
      });
      context.results = [...deferred, ...context.results];
    }
    if (state && query && !context.searchMode) {
      const activeSpace = win.gZenWorkspaces?.activeWorkspace;
      const localTabs = tabs().filter(tab => !tab.closing && tab !== gBrowser.selectedTab &&
        !tab.hasAttribute("zen-empty-tab") && (tab.zenEssential ||
          !tab.getAttribute("zen-workspace-id") || tab.getAttribute("zen-workspace-id") === activeSpace));
      const words = query.split(/\s+/);
      const titleMatches = localTabs.filter(tab => {
        const title = (tab.zenStaticLabel || tab.label || tab.linkedBrowser.contentTitle || "").toLocaleLowerCase();
        return words.every(word => title.includes(word));
      });
      // A renamed sidebar title may be absent from Places or cut off by the
      // native result limit. Find it directly, then retain its exact local tab
      // so a duplicate URL in another space cannot steal the switch.
      const nativeMatch = context.results.find(result => titleMatches.some(tab => matchesTab(result, tab)));
      const target = titleMatches.find(tab => nativeMatch && matchesTab(nativeMatch, tab)) ?? titleMatches[0];
      if (target) {
        const preferred = tabResult(target, target.zenStaticLabel || target.label || target.linkedBrowser.contentTitle || target.linkedBrowser.currentURI.spec);
        preferred.commandId = CURRENT_SPACE_TAB_COMMAND;
        context.results.unshift(preferred);
      }
      const inSpace = result => localTabs.some(tab => matchesTab(result, tab));
      // Preserve native ordering within each group, with current-space titles
      // first, then other current-space matches, then tabs from other spaces.
      const tabMatches = context.results.filter(isTabSwitch);
      context.results = [
        ...tabMatches.filter(inSpace),
        ...tabMatches.filter(result => !inSpace(result)),
        ...context.results.filter(result => !isTabSwitch(result)),
      ];
    }
    if (!context.searchString && !state?.draft) {
      const pinned = [];
      if (state?.clipboardResult) {
        pinned.push(state.clipboardResult);
        context.results = context.results.filter(result => result.providerName !== "UrlbarProviderClipboard");
      }
      if (state?.result && valid(state.tab)) {
        const previous = state.result.payload;
        pinned.push(state.result);
        context.results = context.results.filter(result =>
          result.type !== lazy.UrlbarShared.RESULT_TYPE.TAB_SWITCH ||
          result.payload.url !== previous.url ||
          (result.payload.userContext?.id ?? 0) !== previous.userContext.id ||
          (result.payload.tabGroup ?? "") !== (previous.tabGroup ?? "")
        );
      }
      context.results = [...pinned, ...context.results];
    }
    if (state && !context.searchMode) {
      // Keep only the first tab match, including the pinned previous tab and
      // unopened-space tabs. Do this before capping the combined list so a
      // fresh-page result cannot be displaced by deferred tab matches.
      const tabMatch = context.results.find(isTabSwitch);
      context.results = context.results.filter(result => !isTabSwitch(result) || result === tabMatch);
    }
    context.results = context.results.slice(0, context.maxResults);
    // The native view expects at least one result. Let onQueryFinished clear
    // the old rows when typing leaves no matches after removing our pinned row.
    if (!context.results.length) return undefined;
    const result = showResults.call(this, context);
    syncSelection();
    return result;
  };
  const finishQuery = view.onQueryFinished;
  view.onQueryFinished = function (context) {
    const state = currentSession();
    if (!context.results.length && ((!context.searchString && !state?.draft && (state?.clipboardResult || state?.result)) ||
        (context.searchString && getDeferredTabs(win).length))) this.onQueryResults(context);
    const result = finishQuery.call(this, context);
    syncSelection();
    return result;
  };

  const editInput = () => {
    if (opening) return;
    const state = currentSession();
    if (!state) return;
    state.mode = "input";
    if (view.isOpen && view.selectedRowIndex >= 0) view.selectedRowIndex = -1;
    bar.inputField.value = state.draft;
    bar.inputField.focus();
  };
  bar.addEventListener("keydown", event => {
    const state = currentSession();
    if (!state) return;
    if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Tab"].includes(event.key)) state.mode = "navigation";
    if ((event.key.length === 1 && !event.metaKey && !event.ctrlKey) || event.key === "Backspace" || event.key === "Delete") editInput();
  }, true);
  bar.inputField.addEventListener("beforeinput", editInput, true);
  bar.inputField.addEventListener("input", () => {
    const state = currentSession();
    const draft = bar.inputField.value;
    if (!opening && state && (draft || state.mode !== "initial")) {
      state.draft = draft;
      editInput();
    }
  }, true);
  bar.addEventListener("mousedown", event => {
    const state = currentSession();
    if (state && event.target.closest(".urlbarView-row")) state.mode = "navigation";
  }, true);

  const style = document.createElementNS("http://www.w3.org/1999/xhtml", "style");
  style.textContent = `
    :root[zen-compact-mode="true"] .titlebar-buttonbox-container {
      padding-left: 8px !important;
    }
    :root[little-zen-compact-palette] #zen-appcontent-navbar-wrapper {
      height: var(--little-zen-palette-toolbar-height, var(--zen-element-separation, 0px)) !important;
      min-height: 0 !important;
      overflow: visible !important;
      contain: none !important;
      transition: none !important;
    }
    :root[little-zen-compact-palette] #zen-appcontent-navbar-container { opacity: 1 !important; }
    :root[little-zen-compact-palette] #tabbrowser-tabpanels .browserContainer {
      --margin-top-fix: var(--little-zen-palette-page-margin, 0px) !important;
      margin-top: var(--little-zen-palette-page-margin, 0px) !important;
      transition: none !important;
    }
    :root[little-zen-compact-palette] :is(#nav-bar, #unified-extensions-button, #little-zen-promote, .little-zen-window-button, #zen-appcontent-navbar-wrapper .zen-toolbar-background, #zen-appcontent-navbar-wrapper .titlebar-buttonbox-container) {
      visibility: hidden !important;
      pointer-events: none !important;
      background: transparent !important;
      box-shadow: none !important;
    }
    :root[little-zen-compact-palette] #urlbar[zen-newtab] {
      visibility: visible !important;
      pointer-events: auto !important;
      opacity: 1 !important;
    }
  `;
  root.appendChild(style);
  const isCompact = () => root.getAttribute("zen-compact-mode") === "true" ||
    (littleWindows.has(win) && Services.prefs.getBoolPref("zen.view.compact.enable-at-startup", false));
  const freezeToolbarLayout = () => {
    const wrapper = document.getElementById("zen-appcontent-navbar-wrapper");
    const container = gBrowser.selectedBrowser?.closest(".browserContainer");
    if (wrapper) root.style.setProperty("--little-zen-palette-toolbar-height", win.getComputedStyle(wrapper).height);
    if (container) root.style.setProperty("--little-zen-palette-page-margin", win.getComputedStyle(container).marginTop);
    root.setAttribute("little-zen-compact-palette", "");
  };
  const syncToolbar = () => {
    currentSession();
    if (isCompact() && bar.hasAttribute("zen-newtab")) {
      if (!root.hasAttribute("little-zen-compact-palette")) freezeToolbarLayout();
    } else {
      root.removeAttribute("little-zen-compact-palette");
      root.style.removeProperty("--little-zen-palette-toolbar-height");
      root.style.removeProperty("--little-zen-palette-page-margin");
    }
  };
  const observer = new win.MutationObserver(syncToolbar);
  observer.observe(bar, { attributes: true, attributeFilter: ["zen-newtab"] });
  observer.observe(root, { attributes: true, attributeFilter: ["zen-compact-mode"] });
  const compactPref = "zen.view.compact.enable-at-startup";
  Services.prefs.addObserver(compactPref, syncToolbar);
  win.addEventListener("unload", () => {
    observer.disconnect();
    Services.prefs.removeObserver(compactPref, syncToolbar);
  }, { once: true });
  const handleNewTab = win.gZenUIManager.handleNewTab;
  win.gZenUIManager.handleNewTab = function (...args) {
    const wasOpen = bar.hasAttribute("zen-newtab");
    if (!wasOpen) session = null;
    opening = !wasOpen;
    // Pin both the toolbar and its page-offset compensation before Zen can
    // focus the bar or force layout while opening the palette.
    if (!wasOpen && isCompact()) freezeToolbarLayout();
    try {
      const result = handleNewTab.apply(this, args);
      if (!wasOpen && bar.hasAttribute("zen-newtab")) {
        const state = currentSession();
        state.mode = "initial";
        state.draft = "";
        bar.searchMode = null;
        // Start fresh even when Zen is still retaining the last query.
        bar.search("");
        syncSelection();
      }
      return result;
    } finally {
      opening = false;
      syncToolbar();
    }
  };
  syncToolbar();
}

// Zen closes a tab when Back has no history left, but only while the tab
// still has the owner that opened it. Firefox drops the owner once that tab
// opens another, and tabs from the palette, other apps or a restored session
// never have one. Close those too whenever Zen would land on another tab,
// which is the most recently used one in the space by default. Pinned tabs,
// Essentials and a space's last tab stay. Zen's preference turns all of it off.
function closeTabsOnBack(win) {
  const { gBrowser, gZenCommonActions: actions } = win;
  const shouldClose = actions?.shouldCloseTabOnBack;
  if (typeof shouldClose !== "function") {
    console.error("[LittleZen] Back-to-close hook is gone, Back keeps Zen's rule");
    return;
  }
  actions.shouldCloseTabOnBack = function (...args) {
    if (shouldClose.apply(this, args)) return true;
    const tab = gBrowser.selectedTab;
    if (!Services.prefs.getBoolPref(CLOSE_ON_BACK_PREF, true) ||
        tab.pinned || tab.hasAttribute("zen-empty-tab")) {
      return false;
    }
    const next = gBrowser._findTabToBlurTo(tab);
    return !!next && next !== tab && !next.hasAttribute("zen-empty-tab");
  };
  // Back is only enabled or disabled when the page changes, so look again now
  // and whenever a tab opens, closes, or is pinned or unpinned.
  let pending = false;
  const refresh = () => {
    if (pending) return;
    pending = true;
    win.setTimeout(() => {
      pending = false;
      if (!win.closed) win.UpdateBackForwardCommands(gBrowser.webNavigation);
    });
  };
  for (const type of ["TabOpen", "TabClose", "TabPinned", "TabUnpinned"]) {
    gBrowser.tabContainer.addEventListener(type, refresh);
  }
  refresh();
}

// Window sync copies a tab one window opens into every other main window.
// Adding that copy clears the owner of the tab each other window shows, so a
// tab opened from a link there no longer returns to its page. Note which tabs
// are copies, and give those owners back.
function trackSyncedTabCopies() {
  const sync = lazy.ZenWindowSync;
  const open = sync?.on_TabOpen;
  if (typeof open !== "function") {
    console.error("[LittleZen] Window sync hook is gone, closing a tab may show another window's tab");
    return;
  }
  sync.on_TabOpen = function (event, ...args) {
    const shown = [...Services.wm.getEnumerator("navigator:browser")]
      .filter(win => !win.closed && win.gBrowser)
      .map(win => [win.gBrowser.selectedTab, win.gBrowser.selectedTab.owner]);
    const previous = copyingTabFrom;
    copyingTabFrom = event.target.documentGlobal;
    try {
      return open.call(this, event, ...args);
    } finally {
      copyingTabFrom = previous;
      for (const [tab, owner] of shown) {
        if (owner && !tab.owner) tab.owner = owner;
      }
    }
  };
}

// A copy starts out looking like the most recently used tab, so closing a tab
// here would land on whatever another window just opened. Until this window
// selects a copy, rank it below every tab it has used, so each window returns
// to its own previous tab. Copies keep their order among themselves.
function keepCloseHistoryPerWindow(win) {
  const { gBrowser } = win;
  const findTabToBlurTo = gBrowser._findTabToBlurTo;
  if (typeof findTabToBlurTo !== "function") {
    console.error("[LittleZen] Tab close hook is gone, closing a tab may show another window's tab");
    return;
  }
  const copies = new Set();
  gBrowser.tabContainer.addEventListener("TabOpen", event => {
    if (copyingTabFrom && copyingTabFrom !== win) copies.add(event.target);
  });
  for (const type of ["TabSelect", "TabClose"]) {
    gBrowser.tabContainer.addEventListener(type, event => copies.delete(event.target));
  }
  gBrowser._findTabToBlurTo = function (...args) {
    for (const tab of copies) {
      Object.defineProperty(tab, "lastAccessed", {
        configurable: true,
        value: tab.lastAccessed - Number.MAX_SAFE_INTEGER,
      });
    }
    try {
      return findTabToBlurTo.apply(this, args);
    } finally {
      for (const tab of copies) delete tab.lastAccessed;
    }
  };
}

function limitPaletteProviders() {
  const manager = lazy.ProvidersManager.getInstanceForSap("urlbar");

  const actions = manager.getProvider("ZenUrlbarProviderGlobalActions");
  const startActions = actions.startQuery;
  actions.startQuery = async function (queryContext, addCallback) {
    const win = paletteQueries.get(queryContext);
    if (!win) {
      return startActions.call(this, queryContext, addCallback);
    }
    // Zen checks availability against the main window. Build the small set of
    // page actions against this window, reusing Zen's labels, icons and picker.
    // Zen's "Focus on" a space becomes "Open in" a space, which promotes the
    // page there, and the spaces search mode lists only those.
    const { RESULT_SOURCE, RESULT_TYPE } = lazy.UrlbarShared;
    const query = queryContext.trimmedLowerCaseSearchString;
    const spacesMode =
      queryContext.searchMode?.source === RESULT_SOURCE.WORKSPACES;
    const commandsMode =
      spacesMode || queryContext.searchMode?.source === RESULT_SOURCE.ZEN_ACTIONS;
    const available = spacesMode
      ? []
      : lazy.globalActions.filter(
          action => PALETTE_ACTIONS.has(action.command) && action.isAvailable(win)
        );
    let target = { main: null, spaces: [] };
    try {
      target = promoteTarget(win);
    } catch (e) {
      console.error("[LittleZen] No spaces in the palette:", e);
    }
    for (const space of target.spaces) {
      available.push({
        label: "Open in",
        // Like Zen's "Focus on", match the space's name only.
        matches: space.name,
        icon: "chrome://browser/skin/zen-icons/open.svg",
        commandId: `littlezen:open-in-space-${space.uuid}`,
        command: () =>
          promote(win, space.uuid).catch(e => console.error("[LittleZen]", e)),
        prettyName: space.name,
        prettyIcon: space.icon,
        accentColor: target.main?.gZenWorkspaces
          .workspaceElement(space.uuid)
          ?.style.getPropertyValue("--zen-primary-color"),
      });
    }
    const addons = spacesMode
      ? []
      : await lazy.AddonManager.getAddonsByTypes(["extension"]);
    if (queryContext.canceled || win.closed) {
      return;
    }
    for (const policy of spacesMode ? [] : win.gUnifiedExtensions.getActivePolicies()) {
      if (!win.gUnifiedExtensions.browserActionFor(policy)) {
        continue;
      }
      available.push({
        label: policy.name,
        icon:
          addons.find(addon => addon.id === policy.id)?.iconURL ??
          "chrome://mozapps/skin/extensions/extension.svg",
        commandId: `zen:extension-${policy.id}`,
        extensionId: policy.id,
      });
    }
    let index = 0;
    for (const action of available) {
      const text = (action.matches ?? action.label)?.toLowerCase();
      if (
        !text ||
        (!query && !commandsMode) ||
        !query.split(/\s+/).every(word => text.includes(word))
      ) {
        continue;
      }
      const result = new lazy.UrlbarResult({
        type: RESULT_TYPE.DYNAMIC,
        source: spacesMode ? RESULT_SOURCE.WORKSPACES : RESULT_SOURCE.ZEN_ACTIONS,
        payload: {
          title: action.label,
          suggestion: action.label,
          zenCommand: action.command,
          extensionId: action.extensionId,
          dynamicType: "zen-actions",
          zenAction: true,
          query: spacesMode
            ? action.prettyName
            : commandsMode
              ? action.label
              : queryContext.searchString,
          icon: action.icon,
          shortcutContent: "",
          keywords: action.label.split(" "),
          prettyName: action.prettyName,
          prettyIcon: action.prettyIcon,
          accentColor: action.accentColor,
        },
        heuristic: commandsMode && !spacesMode && index === 0 && query.length > 1,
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
// Windows opened with features aren't tabs, so sign-in popups still get a
// window of their own.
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

function showExtensions(win) {
  const extensions = win.gUnifiedExtensions;
  extensions.init();
  // Zen opens the Extensions menu from its site button in the address bar.
  // Only a profile that switched that off uses the toolbar button, which popup
  // chrome hides. Show this window's button then, without changing the
  // profile's toolbar layout or visibility preference.
  const button = extensions.button;
  if (button.id === "unified-extensions-button") {
    button.classList.remove("chromeclass-toolbar-additional");
    button.style.setProperty("display", "flex", "important");
    Object.defineProperty(extensions, "buttonAlwaysVisible", {
      configurable: true,
      value: true,
    });
    extensions.updateButtonVisibility();
    win.document.getElementById("little-zen-promote").after(button);
  }

  const overflowPinned = () => {
    // Pinned buttons are hidden by popup chrome too. Use the same local DOM
    // overflow as Firefox's collapsed toolbars, keeping main's pins untouched.
    const list = extensions.panel.querySelector("#overflowed-extensions-list");
    for (const policy of extensions.getActivePolicies()) {
      const action = extensions.browserActionFor(policy);
      const widget = action?.widget;
      const node = widget?.forWindow(win).node;
      if (widget?.areaType !== "toolbar" || !node) {
        continue;
      }
      node.setAttribute("overflowedItem", "true");
      node.setAttribute("artificallyOverflowed", "true");
      node.setAttribute("cui-anchorid", button.id);
      node.classList.remove("chromeclass-toolbar-additional");
      list.appendChild(node);
      extensions._updateWidgetClassName(widget.id, true);
    }
    sortPinned(list);
  };
  // Prepare anchors even if the first action comes from the palette or an
  // extension keyboard shortcut rather than opening the Extensions menu.
  overflowPinned();
  // Pinning or reordering puts this window's button back in its hidden
  // toolbar. Return it to the menu in the new pinned order.
  const { CustomizableUI } = win;
  const pinsChanged = id => {
    if (CustomizableUI.isWebExtensionWidget(id)) overflowPinned();
  };
  const listener = { onWidgetAdded: pinsChanged, onWidgetMoved: pinsChanged };
  CustomizableUI.addListener(listener);
  win.addEventListener("unload", () => CustomizableUI.removeListener(listener), { once: true });
  const togglePanel = extensions.togglePanel;
  extensions.togglePanel = function (...args) {
    if (!args[2] || args[2] === this.panel) {
      overflowPinned();
    }
    return togglePanel.apply(this, args);
  };
}

// Extensions call a window without toolbars a popup, and many only look for
// the current tab among normal windows. Dark Reader, for one, then shows and
// changes its settings for the main window's page. A little window browses
// like a normal window, so describe it to extensions as one. One that a site
// or an extension asked for as a popup stays a popup, so an extension doesn't
// take its own popup window for the page you're on.
function describeAsNormalWindow() {
  const manager = lazy.ExtensionParent.apiManager;
  // The window class exists once the first extension starts.
  const describe = () => {
    const Window = manager.global?.Window;
    if (!Window) {
      return false;
    }
    let proto = Window.prototype;
    let type;
    while (proto && !(type = Object.getOwnPropertyDescriptor(proto, "type")?.get)) {
      proto = Object.getPrototypeOf(proto);
    }
    if (!type) {
      console.error("[LittleZen] Extension window type hook is gone, extensions see little windows as popups");
      return true;
    }
    Object.defineProperty(Window.prototype, "type", {
      configurable: true,
      get() {
        return littleWindows.has(this.window) && !requestedPopups.has(this.window)
          ? "normal"
          : type.call(this);
      },
    });
    return true;
  };
  if (!describe()) {
    const onStartup = () => {
      if (describe()) {
        manager.off("startup", onStartup);
      }
    };
    manager.on("startup", onStartup);
  }
}

// Rounded page corners, from Zen or a userChrome.css rule, leave notches at
// the window's edges where the page meets a little window's toolbar, so keep
// the page's top edge straight. userChrome.css is a user sheet, whose
// !important rules beat any in the document, so this is a user sheet too.
function squarePageTop(win) {
  const css = `
    #tabbrowser-tabbox #tabbrowser-tabpanels .browserSidebarContainer:not(.zen-glance-overlay),
    #tabbrowser-tabbox #tabbrowser-tabpanels .browserSidebarContainer:not(.zen-glance-overlay) browser {
      border-top-left-radius: 0 !important;
      border-top-right-radius: 0 !important;
    }
  `;
  win.windowUtils.loadSheetUsingURIString(
    `data:text/css,${encodeURIComponent(css)}`,
    win.windowUtils.USER_SHEET
  );
}

// Right-clicking or holding the promote button lists the spaces the page can
// open in, the way back and forward list history. The space ⌘O would use is
// checked. Dragging down out of the button opens the menu right away.
function addSpaceMenu(win, button) {
  const { document } = win;
  const popup = document.createXULElement("menupopup");
  popup.id = "little-zen-space-menu";
  popup.addEventListener("popupshowing", event => {
    if (event.target === popup) {
      fillSpaceMenu(win, popup);
    }
  });
  popup.addEventListener("command", event => {
    const space = event.target.getAttribute("zen-workspace-id");
    promote(win, space).catch(e => console.error("[LittleZen]", e));
  });
  document.getElementById("mainPopupSet").append(popup);
  button.setAttribute("context", popup.id);

  let timer = null;
  const cancel = () => {
    win.clearTimeout(timer);
    timer = null;
  };
  const open = () => {
    cancel();
    popup.openPopup(button, "after_end");
  };
  button.addEventListener("mousedown", event => {
    // On macOS, a Ctrl-click is a right-click, which opens the menu itself.
    if (event.button === 0 && !event.ctrlKey && popup.state === "closed") {
      timer = win.setTimeout(open, SPACE_MENU_HOLD_MS);
    }
  });
  button.addEventListener("mouseup", cancel);
  button.addEventListener("mouseleave", event => {
    if (!timer) {
      return;
    }
    const box = button.getBoundingClientRect();
    if (
      event.clientY >= box.bottom &&
      event.clientX >= box.left &&
      event.clientX <= box.right
    ) {
      open();
    } else {
      cancel();
    }
  });

  // Name the space ⌘O would use, which changes as main windows switch spaces.
  button.addEventListener("mouseover", () => {
    const { spaces, spaceId } = promoteTarget(win);
    const name = spaces.find(space => space.uuid === spaceId)?.name;
    const action = `Open in ${name ?? "main window"}`;
    button.setAttribute("aria-label", action);
    button.setAttribute(
      "tooltiptext",
      spaces.length > 1
        ? `${action} (⌘O)\nRight-click or hold to choose a space`
        : `${action} (⌘O)`
    );
  });
  return popup;
}

// One item per space, labeled the way Zen's own space menus label them.
function fillSpaceMenu(win, popup) {
  const { spaces, spaceId } = promoteTarget(win);
  popup.replaceChildren(
    ...spaces.map(space => {
      const item = win.document.createXULElement("menuitem");
      item.setAttribute("zen-workspace-id", space.uuid);
      item.setAttribute("type", "radio");
      if (space.uuid === spaceId) {
        item.setAttribute("checked", "true");
      }
      const svg = space.icon?.endsWith(".svg");
      item.setAttribute(
        "label",
        space.icon && !svg ? `${space.icon}  ${space.name}` : space.name
      );
      if (svg) {
        item.classList.add("zen-workspace-context-icon");
        item.setAttribute("image", space.icon);
      }
      return item;
    })
  );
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
  win.document.getElementById("urlbar-container")?.after(button);
  let spaceMenu = null;
  try {
    spaceMenu = addSpaceMenu(win, button);
  } catch (e) {
    console.error("[LittleZen] Space menu not added:", e);
  }
  button.addEventListener("command", () => {
    // Releasing a press that opened the menu isn't a click on the button.
    if (!spaceMenu || spaceMenu.state === "closed") {
      promote(win).catch(e => console.error("[LittleZen]", e));
    }
  });
  showExtensions(win);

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

  // Last, so a Zen change to the window chrome can't stop the setup above.
  hideTitlebar(win);
  addCloseButton(win);
  showNavigationButtons(win);
  moveWindowFromUrl(win);
  matchPageColor(win);
  squarePageTop(win);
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
  try {
    registerTintActor();
  } catch (e) {
    console.error("[LittleZen] Toolbar page color not installed:", e);
  }
  try {
    describeAsNormalWindow();
  } catch (e) {
    console.error("[LittleZen] Extension window type not installed:", e);
  }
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
  handleLinksWithoutMainWindow(manager);
}

// With no main window open, Firefox puts a link from another app straight
// into a new normal window without asking the space router. Take it first as
// a command-line handler, which macOS links and second processes go through.
// A link that starts Zen is left alone: startup restores the session into
// the first window that opens.
function handleLinksWithoutMainWindow(manager) {
  const handler = {
    QueryInterface: ChromeUtils.generateQI(["nsICommandLineHandler"]),
    helpInfo: "",
    handle(cmdLine) {
      if (
        cmdLine.state === Ci.nsICommandLine.STATE_INITIAL_LAUNCH ||
        lazy.PrivateBrowsingUtils.permanentPrivateBrowsing ||
        lazy.BrowserWindowTracker.getTopWindow({ private: false })
      ) {
        return;
      }
      // Only a lone link, as macOS (-url <link>) and a second process send it.
      // Anything else, such as -new-window <link>, keeps its own meaning.
      const args = Array.from({ length: cmdLine.length }, (_, i) =>
        cmdLine.getArgument(i)
      );
      const link =
        args.length === 2 && args[0].toLowerCase() === "-url"
          ? args[1]
          : args.length === 1 && !args[0].startsWith("-")
            ? args[0]
            : null;
      if (!link) {
        return;
      }
      try {
        const uri = cmdLine.resolveURI(link);
        if (shouldOpenLittle(manager, uri, null)) {
          openLittleWindow(manager, uri, null);
          cmdLine.removeArguments(0, cmdLine.length - 1);
          cmdLine.preventDefault = true;
        }
      } catch (e) {
        console.error("[LittleZen] Opening the link normally:", e);
      }
    },
  };
  Components.manager
    .QueryInterface(Ci.nsIComponentRegistrar)
    .registerFactory(LINK_HANDLER_CID, "Little Zen links", LINK_HANDLER_CONTRACT, {
      createInstance: iid => handler.QueryInterface(iid),
    });
  // Handlers run in name order, so this comes before Firefox's own.
  Services.catMan.addCategoryEntry(
    "command-line-handler",
    "l-littlezen",
    LINK_HANDLER_CONTRACT,
    false,
    true
  );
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
  } else if (win.toolbar.visible && win.gZenWorkspaces) {
    try {
      styleSidebar(win);
    } catch (e) {
      console.error("[LittleZen] Sidebar not restyled:", e);
    }
    try {
      replaceMacWindowControls(win);
    } catch (e) {
      console.error("[LittleZen] Window controls not replaced:", e);
    }
    try {
      addNewFolderItem(win);
    } catch (e) {
      console.error("[LittleZen] New folder item not added:", e);
    }
    try {
      shortenTabMenus(win);
    } catch (e) {
      console.error("[LittleZen] Tab menu not shortened:", e);
    }
    try {
      nameFolderRemoval(win);
    } catch (e) {
      console.error("[LittleZen] Folder removal item not renamed:", e);
    }
    try {
      renameFolderOnDoubleClick(win);
    } catch (e) {
      console.error("[LittleZen] Folder double-click rename not added:", e);
    }
    try {
      outlinePage(win);
    } catch (e) {
      console.error("[LittleZen] Page border not added:", e);
    }
  }
  if (
    !littleWindows.has(win) &&
    win.toolbar.visible &&
    win.gZenWorkspaces &&
    !lazy.PrivateBrowsingUtils.isWindowPrivate(win)
  ) {
    win.addEventListener("unload", () => {
      lastActiveSpace = win.gZenWorkspaces.activeWorkspace ?? lastActiveSpace;
    }, { once: true });
    try {
      tearOffIntoLittleWindow(win);
    } catch (e) {
      console.error("[LittleZen] Tab tear-off hook not installed:", e);
    }
    try {
      matchSpaceToPage(win);
    } catch (e) {
      console.error("[LittleZen] Space theme page color not installed:", e);
    }
  }
  if (win.gURLBar && win.gBrowser) setUpPalette(win);
  if (win.gBrowser) {
    try {
      floatFindBar(win);
    } catch (e) {
      console.error("[LittleZen] Floating find bar not installed:", e);
    }
    try {
      closeTabsOnBack(win);
    } catch (e) {
      console.error("[LittleZen] Back-to-close setup failed:", e);
    }
    try {
      keepCloseHistoryPerWindow(win);
    } catch (e) {
      console.error("[LittleZen] Per-window close history setup failed:", e);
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
  try {
    trackSyncedTabCopies();
  } catch (e) {
    console.error("[LittleZen] Window sync hook not installed:", e);
  }
}

Services.obs.addObserver(onProfileReady, "profile-after-change");
Services.obs.addObserver(onWindowOpened, "domwindowopened");
Services.obs.addObserver(onWindowReady, "browser-delayed-startup-finished");
