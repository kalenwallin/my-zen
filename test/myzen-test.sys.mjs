// ==UserScript==
// @name        my-zen test harness
// @description Drives my-zen end to end, then quits Zen
// ==/UserScript==

// This harness opens test links and quits Zen when it finishes, so it only runs
// when test/run.sh asks for it. Copied into a real profile, it does nothing.
const PHASE = Services.env.get("MY_ZEN_PHASE");
const RESULTS_DIR = Services.env.get("MY_ZEN_RESULTS");
const VISIBLE = Services.env.get("MY_ZEN_VISIBLE") === "1";
const resultPath = name => PathUtils.join(RESULTS_DIR, name);

const url = name => `https://example.com/?${name}`;
const ROUTE_DEFAULT = "most-recent-space";
const EXTENSION_ID = "myzen-test@example.invalid";

const checks = [];
const lines = () =>
  checks.map(c => `${c.pass ? "PASS" : "FAIL"} ${c.name}${c.detail}`).join("\n");
const save = (done = false) =>
  IOUtils.writeUTF8(
    resultPath(`checks-phase${PHASE}.txt`),
    `${lines()}\n${done ? "DONE\n" : ""}`
  );

function check(name, pass, detail = "") {
  checks.push({
    name,
    pass: !!pass,
    detail: pass || detail === "" ? "" : ` (${JSON.stringify(detail)})`,
  });
}

async function scenario(name, fn) {
  try {
    await fn();
  } catch (e) {
    check(`${name}: no exception`, false, `${e}\n${e?.stack}`);
  }
  await save();
}

async function snapshot(win, path) {
  const rect = new win.DOMRect(0, 0, win.innerWidth, win.innerHeight);
  const bitmap = await win.browsingContext.currentWindowGlobal.drawSnapshot(
    rect,
    1,
    "white"
  );
  const canvas = win.document.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "canvas"
  );
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d").drawImage(bitmap, 0, 0);
  const b64 = canvas.toDataURL("image/png").split(",")[1];
  await IOUtils.write(
    path,
    Uint8Array.from(atob(b64), c => c.charCodeAt(0))
  );
}

function modules() {
  return {
    ...ChromeUtils.importESModule(
      "chrome://userscripts/content/myzen.sys.mjs"
    ),
    ...ChromeUtils.importESModule(
      "resource:///modules/BrowserWindowTracker.sys.mjs"
    ),
    ...ChromeUtils.importESModule(
      "resource:///modules/zen/spacerouting/ZenSpaceRoutingManager.sys.mjs"
    ),
    ...ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs"),
    ...ChromeUtils.importESModule(
      "moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs"
    ),
    ...ChromeUtils.importESModule(
      "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs"
    ),
    ...ChromeUtils.importESModule("chrome://browser/content/urlbar/UrlbarShared.mjs"),
    ...ChromeUtils.importESModule("moz-src:///toolkit/components/search/SearchService.sys.mjs"),
    ...ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs"),
    ...ChromeUtils.importESModule("resource:///modules/ExtensionPopups.sys.mjs"),
    ...ChromeUtils.importESModule("moz-src:///browser/components/customkeys/CustomKeys.sys.mjs"),
    ...ChromeUtils.importESModule("resource:///modules/zen/kbs/ZenKeyboardShortcuts.sys.mjs"),
  };
}

// The same simulated external link Zen's own tests use.
function externalOpen(link) {
  const cmdLine = Cu.createCommandLine(
    [link],
    null,
    Ci.nsICommandLine.STATE_REMOTE_EXPLICIT
  );
  Cc["@mozilla.org/browser/final-clh;1"]
    .getService(Ci.nsICommandLineHandler)
    .handle(cmdLine);
}

// What macOS sends for a link clicked in another app: -url <link>, through
// every command-line handler in name order, as nsCommandLine.run does.
function appleEventOpen(link) {
  const cmdLine = Cu.createCommandLine(["-url", link], null, Ci.nsICommandLine.STATE_REMOTE_EXPLICIT);
  const handlers = [...Services.catMan.enumerateCategory("command-line-handler")]
    .map(entry => [entry.entry, entry.value]).sort();
  for (const [, contract] of handlers) {
    Cc[contract].getService(Ci.nsICommandLineHandler).handle(cmdLine);
  }
}

// A real second process handing over a link. Remoting is off in headless mode,
// so this needs visible windows. Apps use Apple Events rather than this, but
// both end up in handURIToExistingBrowser.
function externalOpenFromProcess(link) {
  const process = Cc["@mozilla.org/process/util;1"].createInstance(Ci.nsIProcess);
  process.init(Services.dirsvc.get("XREExeF", Ci.nsIFile));
  process.runAsync(["--profile", PathUtils.profileDir, link], 3);
}

const browserWindows = () =>
  [...Services.wm.getEnumerator("navigator:browser")].filter(w => !w.closed);

const urlsIn = win =>
  win.gBrowser.tabs.map(t => t.linkedBrowser.currentURI.spec);

const tabFor = (win, link) =>
  win.gBrowser.tabs.find(t => t.linkedBrowser.currentURI.spec === link);

// gBrowser.tabs only has the active space, so a restored tab can hide from it.
function savedTabs(mods, windows) {
  return windows.flatMap(win =>
    (win.gZenWorkspaces.allStoredTabs ?? win.gBrowser.tabs).map(tab => {
      const state = JSON.parse(mods.SessionStore.getTabState(tab));
      return {
        url: state.entries?.[(state.index || 1) - 1]?.url,
        container: tab.userContextId,
        space: tab.getAttribute("zen-workspace-id"),
      };
    })
  );
}

function killThisProcess() {
  const process = Cc["@mozilla.org/process/util;1"].createInstance(Ci.nsIProcess);
  const kill = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  kill.initWithPath("/bin/kill");
  process.init(kill);
  process.run(false, ["-9", `${Services.appinfo.processID}`], 2);
}

const documentId = browser =>
  browser.browsingContext?.currentWindowGlobal?.innerWindowId;

// macOS virtual key codes, and the widget flag for the left command key.
const NATIVE_KEY_O = 31;
const NATIVE_KEY_T = 17;
const NATIVE_COMMAND = 0x4000;

// Pages that open things as soon as they load, with popup blocking turned off.
const pageUrl = script =>
  `data:text/html,<title>start</title><script>${encodeURIComponent(script)}</script>`;

const clickBlankLink = target =>
  `const a = document.createElement("a"); a.href = "${target}"; a.target = "_blank"; document.documentElement.append(a); a.click();`;

function loadInLittle(win, page) {
  win.gBrowser.selectedBrowser.fixupAndLoadURIString(page, {
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
}

function runCommand(win, id) {
  win.document.getElementById(id).doCommand();
}

function resultsFor(win) {
  return win.gURLBar.view.visibleResults.map(result => ({
    provider: result.providerName,
    command: result.payload.zenCommand,
    url: result.payload.url,
  }));
}

function pressEnter(win, options = {}) {
  for (const type of ["keydown", "keyup"]) {
    win.gURLBar.inputField.dispatchEvent(new win.KeyboardEvent(type, {
      key: "Enter",
      keyCode: 13,
      bubbles: true,
      cancelable: true,
      ...options,
    }));
  }
}

function typeCharacter(win, key) {
  const input = win.gURLBar.inputField;
  input.dispatchEvent(new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  input.dispatchEvent(new win.InputEvent("beforeinput", { inputType: "insertText", data: key, bubbles: true, cancelable: true }));
  input.setRangeText(key, input.selectionStart, input.selectionEnd, "end");
  input.dispatchEvent(new win.InputEvent("input", { inputType: "insertText", data: key, bubbles: true }));
}

function pressCommandO(win) {
  win.document.documentElement.dispatchEvent(
    new win.KeyboardEvent("keydown", {
      key: "o",
      code: "KeyO",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    })
  );
}

// A trusted ⌘← through the widget, so it reaches the focused page first and
// then the window's key bindings, like a real key press. Works headless.
function pressCommandLeft(win) {
  const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
  if (!tip.beginInputTransactionForTests(win)) {
    throw new Error("No input transaction for ⌘←");
  }
  const meta = new win.KeyboardEvent("", { key: "Meta", code: "MetaLeft", keyCode: win.KeyboardEvent.DOM_VK_META });
  const left = new win.KeyboardEvent("", { key: "ArrowLeft", code: "ArrowLeft", keyCode: win.KeyboardEvent.DOM_VK_LEFT });
  tip.keydown(meta);
  tip.keydown(left);
  tip.keyup(left);
  tip.keyup(meta);
}

// A trusted ⌘⇧K, the same way.
function pressCommandShiftK(win) {
  const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
  if (!tip.beginInputTransactionForTests(win)) {
    throw new Error("No input transaction for ⌘⇧K");
  }
  const meta = new win.KeyboardEvent("", { key: "Meta", code: "MetaLeft", keyCode: win.KeyboardEvent.DOM_VK_META });
  const shift = new win.KeyboardEvent("", { key: "Shift", code: "ShiftLeft", keyCode: win.KeyboardEvent.DOM_VK_SHIFT });
  const k = new win.KeyboardEvent("", { key: "K", code: "KeyK", keyCode: win.KeyboardEvent.DOM_VK_K });
  tip.keydown(meta);
  tip.keydown(shift);
  tip.keydown(k);
  tip.keyup(k);
  tip.keyup(shift);
  tip.keyup(meta);
}

// A trusted ⌘B, the same way.
function pressCommandB(win) {
  const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
  if (!tip.beginInputTransactionForTests(win)) {
    throw new Error("No input transaction for ⌘B");
  }
  const meta = new win.KeyboardEvent("", { key: "Meta", code: "MetaLeft", keyCode: win.KeyboardEvent.DOM_VK_META });
  const b = new win.KeyboardEvent("", { key: "b", code: "KeyB", keyCode: win.KeyboardEvent.DOM_VK_B });
  tip.keydown(meta);
  tip.keydown(b);
  tip.keyup(b);
  tip.keyup(meta);
}

// A <key>'s binding as "modifiers+key", or "+" when it has none.
function keyBinding(win, id) {
  const key = win.document.getElementById(id);
  return `${key.getAttribute("modifiers") ?? ""}+${key.getAttribute("key") ?? ""}`;
}

function harness(mods) {
  const { littleWindows, setTimeout } = mods;
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  const wait = async (condition, label, ms = 15000) => {
    const started = Date.now();
    while (Date.now() - started < ms) {
      try {
        if (condition()) {
          return true;
        }
      } catch {}
      await sleep(100);
    }
    check(`timed out: ${label}`, false);
    return false;
  };

  const openLittle = async (link, open = externalOpen) => {
    const before = new Set(littleWindows.keys());
    open(link);
    await wait(
      () => [...littleWindows.keys()].some(w => !before.has(w)),
      `little window for ${link}`
    );
    const win = [...littleWindows.keys()].find(w => !before.has(w));
    await wait(
      () =>
        win.gBrowser?.selectedBrowser.browsingContext?.currentWindowGlobal
          ?.documentURI?.spec === link &&
        win.document.getElementById("my-zen-promote"),
      `${link} loaded in its little window`
    );
    return win;
  };

  return { sleep, wait, openLittle };
}

const PIN_IDS = [EXTENSION_ID, "myzen-red@example.invalid", "myzen-blue@example.invalid"];

// Installs the test extension plus two more pins next to it. Zen's single
// toolbar only lays out pins consistently when they arrive together.
async function installPins(mods, win) {
  const install = async dir => {
    const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    file.initWithPath(dir);
    return mods.AddonManager.installTemporaryAddon(file);
  };
  const addons = [];
  if (!win.WebExtensionPolicy.getByID(EXTENSION_ID)) {
    addons.push(await install(PathUtils.join(PathUtils.profileDir, "myzen-test-extension")));
  }
  for (const id of PIN_IDS.slice(1)) {
    if (win.WebExtensionPolicy.getByID(id)) continue;
    const color = id.split(/[-@]/)[1];
    const dir = PathUtils.join(PathUtils.profileDir, `pinned-${color}`);
    await IOUtils.makeDirectory(dir, { ignoreExisting: true });
    await IOUtils.writeJSON(PathUtils.join(dir, "manifest.json"), {
      manifest_version: 2,
      name: `my-zen ${color} pin`,
      version: "1.0",
      browser_specific_settings: { gecko: { id } },
      browser_action: { default_title: `${color} pin`, default_area: "navbar", default_icon: "icon.svg" },
    });
    await IOUtils.writeUTF8(PathUtils.join(dir, "icon.svg"),
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="${color}"/></svg>`);
    addons.push(await install(dir));
  }
  return addons;
}

// Real mouse input drags the pins, so pointer capture, clicks and commands
// behave natively.
async function pinTools(mods, wait, main) {
  const CUI = main.CustomizableUI;
  await installPins(mods, main);
  const widgets = PIN_IDS.map(id =>
    main.gUnifiedExtensions.browserActionFor(main.WebExtensionPolicy.getByID(id)).widget.id);
  const nodeIn = (win, widget) => CUI.getWidget(widget).forWindow(win).node;
  const pinned = () => CUI.getWidgetIdsInArea("nav-bar").filter(id => widgets.includes(id));
  // Our pins in the same container as this one, in the order shown.
  const shown = (win, widget) =>
    [...nodeIn(win, widget).parentNode.children].map(node => node.id).filter(id => widgets.includes(id));
  const settled = win => widgets.every(widget => !nodeIn(win, widget).style.transform && !nodeIn(win, widget).style.transition);
  await wait(() => widgets.slice(1).every(widget => nodeIn(main, widget).getBoundingClientRect().width > 0) &&
    shown(main, widgets[1]).includes(widgets[2]), "new pins shown together");

  // Count commands at the buttons and stop them there, so no popup opens.
  let commands = 0;
  const counted = new WeakSet();
  const countCommands = win => {
    for (const widget of widgets) {
      const button = nodeIn(win, widget).querySelector(".unified-extensions-item-action-button");
      if (counted.has(button)) continue;
      counted.add(button);
      button.addEventListener("command", event => {
        commands++;
        event.stopPropagation();
      });
    }
  };
  countCommands(main);

  const mouse = (win, element, x, y, type) => new Promise(resolve => {
    const utils = win.windowUtils;
    const message = {
      down: utils.NATIVE_MOUSE_MESSAGE_BUTTON_DOWN,
      move: utils.NATIVE_MOUSE_MESSAGE_MOVE,
      up: utils.NATIVE_MOUSE_MESSAGE_BUTTON_UP,
    }[type];
    // Headless widgets may never call back, so don't wait on them forever.
    mods.setTimeout(resolve, 150);
    utils.sendNativeMouseEvent((win.mozInnerScreenX + x) * win.devicePixelRatio,
      (win.mozInnerScreenY + y) * win.devicePixelRatio, message, 0, 0, element, { observe: resolve });
  });
  const center = element => {
    const rect = element.getBoundingClientRect();
    return [rect.left + rect.width / 2, rect.top + rect.height / 2];
  };
  const click = async (win, widget) => {
    const node = nodeIn(win, widget);
    const [x, y] = center(node);
    await mouse(win, node, x, y, "move");
    await mouse(win, node, x, y, "down");
    await mouse(win, node, x, y, "up");
  };
  const drag = async (win, widget, target, { cancel = false, during } = {}) => {
    const node = nodeIn(win, widget);
    const [x0, y0] = center(node);
    const [x1, y1] = center(nodeIn(win, target));
    await mouse(win, node, x0, y0, "move");
    await mouse(win, node, x0, y0, "down");
    for (let step = 1; step <= 8; step++) {
      await mouse(win, node, x0 + (x1 - x0) * step / 8, y0 + (y1 - y0) * step / 8, "move");
    }
    await during?.();
    if (cancel) {
      win.document.documentElement.dispatchEvent(
        new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    }
    await mouse(win, node, x1, y1, "up");
    await wait(() => settled(win), "pinned buttons settled");
  };
  return { widgets, nodeIn, pinned, shown, click, drag, countCommands, commands: () => commands };
}

async function phaseOne(mods) {
  const {
    BrowserWindowTracker,
    ContextualIdentityService,
    gZenSpaceRoutingManager: manager,
    littleWindows,
  } = mods;
  const { sleep, wait, openLittle } = harness(mods);

  const main = BrowserWindowTracker.getTopWindow();
  await main.gZenWorkspaces.promiseInitialized;
  const firstSpace = main.gZenWorkspaces.getActiveWorkspace();

  await scenario("workspace lookup optimization", async () => {
    const workspace = main.document.createXULElement("zen-workspace");
    const selector = ".zen-workspace-scroll-to-tab";
    const createButton = () => {
      const button = main.document.createXULElement("toolbarbutton");
      button.className = selector.slice(1);
      return button;
    };
    check("workspace startup optimization is installed", Object.hasOwn(Object.getPrototypeOf(workspace), "querySelector"));
    check("missing workspace button returns null", workspace.querySelector(selector) === null);
    const first = createButton();
    workspace.append(first);
    check("workspace lookup sees inserted buttons", workspace.querySelector(selector) === first);
    const second = createButton();
    workspace.prepend(second);
    check("workspace lookup keeps first-match order", workspace.querySelector(selector) === second);
    second.removeAttribute("class");
    check("workspace lookup tracks class changes", workspace.querySelector(selector) === first);
    const replacement = createButton();
    first.replaceWith(replacement);
    check("workspace lookup tracks replaced buttons", workspace.querySelector(selector) === replacement);
    const nested = main.document.createXULElement("vbox");
    nested.append(replacement);
    workspace.prepend(nested);
    check("workspace lookup finds nested buttons", workspace.querySelector(selector) === replacement);
    check("other workspace selectors keep native behavior", workspace.querySelector("vbox > toolbarbutton") === replacement);
    replacement.remove();
    check("workspace lookup tracks removed buttons", workspace.querySelector(selector) === null);
  });

  await scenario("load test extension", async () => {
    const [addon] = await installPins(mods, main);
    check("test extension is active in the throwaway profile", addon.id === EXTENSION_ID && addon.isActive && addon.temporarilyInstalled);
  });

  let little;
  await scenario("open", async () => {
    const tabsBefore = urlsIn(main).length;
    little = await openLittle(url("opened"));
    const root = little.document.documentElement;
    check("link opens in a little window", little.gBrowser.currentURI.spec === url("opened"));
    check("little window has one tab", little.gBrowser.tabs.length === 1);
    check("little window is a popup", root.hasAttribute("popup-window"));
    check("main window gets no new tab", urlsIn(main).length === tabsBefore);
    check("main window stays the link target", BrowserWindowTracker.getTopWindow() === main);
    check("little window uses the space's container", little.gBrowser.selectedTab.userContextId === 0);
  });

  await scenario("render", async () => {
    await sleep(2500);
    await snapshot(little, resultPath("little.png"));
  });

  await scenario("turned off", async () => {
    Services.prefs.setBoolPref("myzen.enabled", false);
    externalOpen(url("turned-off"));
    await wait(() => urlsIn(main).includes(url("turned-off")), "link in main window");
    Services.prefs.clearUserPref("myzen.enabled");
    check("turning the pref off opens links normally", urlsIn(main).includes(url("turned-off")));
    check("later links skip an open little window", little.gBrowser.tabs.length === 1 && little.gBrowser.currentURI.spec === url("opened"));
  });

  await scenario("url rule", async () => {
    const route = manager.createNewRoute();
    manager.updateRoute({ ...route, reference: "url-rule", matchType: "contains", openIn: ROUTE_DEFAULT });
    const count = littleWindows.size;
    externalOpen(url("url-rule"));
    await wait(() => urlsIn(main).includes(url("url-rule")), "rule link in main window");
    manager.removeRoute(route.id);
    check("a URL rule beats the little window", littleWindows.size === count && urlsIn(main).includes(url("url-rule")));
  });

  await scenario("bypass", async () => {
    const direct = (link, win) =>
      manager.getWindowForExternalUri(Services.io.newURI(link), win);
    const count = littleWindows.size;

    check("non-web links open normally", direct("file:///tmp/my-zen", main) === main);

    const privateWin = main.OpenBrowserWindow({ private: true });
    await wait(() => privateWin.gZenStartup?.isReady, "private window ready");
    check("private window links stay private", direct(url("private"), privateWin) === privateWin);
    privateWin.close();
    await wait(() => privateWin.closed, "private window closed");

    main.gZenWorkspaces.getWorkspaceFromId = () => {
      throw new Error("simulated Zen change");
    };
    const result = direct(url("broken"), main);
    delete main.gZenWorkspaces.getWorkspaceFromId;
    check("a failure falls back to normal behaviour", result === main);
    check("bypassed links open no little window", littleWindows.size === count);
  });

  await scenario("promote with keyboard", async () => {
    const win = await openLittle(url("promote-key"));
    const browser = win.gBrowser.selectedBrowser;
    const idBefore = documentId(browser);
    // Immediately after load, which is when the session history can be missing.
    pressCommandO(win);
    await wait(() => tabFor(main, url("promote-key")), "promoted tab in main");
    await wait(() => win.closed, "little window closed after promote");
    const adopted = tabFor(main, url("promote-key"));
    check("command-O promotes to a main window tab", !!adopted);
    check("promoting closes the little window", win.closed);
    check("promoting doesn't reload the page", documentId(adopted.linkedBrowser) === idBefore);
    check("promoted tab is selected", main.gBrowser.selectedTab === adopted);
    check("promoted tab joins the active space", adopted.getAttribute("zen-workspace-id") === firstSpace.uuid);
  });

  await scenario("promote with button", async () => {
    const win = await openLittle(url("promote-button"));
    await sleep(1500);
    win.document.getElementById("my-zen-promote").doCommand();
    await wait(() => tabFor(main, url("promote-button")), "button promoted tab in main");
    await wait(() => win.closed, "little window closed after button");
    const adopted = tabFor(main, url("promote-button"));
    check("button promotes to a main window tab", !!adopted && win.closed);
    adopted.linkedBrowser.fixupAndLoadURIString(url("navigated-after-promote"), {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    });
    await wait(
      () => adopted.linkedBrowser.currentURI.spec === url("navigated-after-promote"),
      "navigation after promote"
    );
  });

  await scenario("window controls", async () => {
    const win = await openLittle(url("controls"));
    const doc = win.document;
    const bar = win.gURLBar;
    const close = doc.getElementById("my-zen-close");
    check("the toolbar replaces the title bar", doc.documentElement.hasAttribute("customtitlebar"));
    check("native window controls are hidden", [...doc.querySelectorAll(".titlebar-buttonbox-container")]
      .every(node => win.getComputedStyle(node).display === "none"));
    const closeBox = close.getBoundingClientRect();
    const urlbarBox = doc.getElementById("urlbar-container").getBoundingClientRect();
    check("x sits left of the address bar", closeBox.width > 0 && closeBox.right <= urlbarBox.left, [closeBox.left, closeBox.right, urlbarBox.left]);
    check("x is the only window button", doc.querySelectorAll(".my-zen-window-button").length === 1);
    const promoteButton = doc.getElementById("my-zen-promote");
    check("x sits on the toolbar, outside the address bar", close.parentNode === promoteButton.parentNode && !bar.contains(close));
    const looks = button => {
      const icon = win.getComputedStyle(button.querySelector(".toolbarbutton-icon"));
      const box = button.getBoundingClientRect();
      return [box.top, box.width, box.height, icon.width, icon.height, icon.padding, icon.fill, icon.color, icon.backgroundColor].join(" ");
    };
    check("x looks like the buttons after the address bar", looks(close) === looks(promoteButton), [close, promoteButton].map(looks));
    const mainClose = main.document.getElementById("my-zen-close");
    check("the main window has one x in Zen's window-control position",
      main.document.querySelectorAll(".my-zen-window-button").length === 1 &&
      mainClose.parentNode === main.gZenVerticalTabsManager.actualWindowButtons &&
      mainClose.getBoundingClientRect().width > 0);
    check("the main window hides the native traffic lights", [...main.document.querySelectorAll(".titlebar-buttonbox")]
      .every(node => main.getComputedStyle(node).display === "none"));
    const iconSize = (target, button) => {
      const icon = target.getComputedStyle(button.querySelector(".toolbarbutton-icon"));
      return [icon.width, icon.height, icon.padding, button.getAttribute("image")].join();
    };
    check("main and little windows use the same x icon and size", iconSize(main, mainClose) === iconSize(win, close),
      [iconSize(main, mainClose), iconSize(win, close)]);
    await snapshot(main, resultPath("main-window-controls.png"));
    const iconEdge = (button, side) => {
      const icon = button.querySelector(".toolbarbutton-icon");
      const style = win.getComputedStyle(icon);
      const box = icon.getBoundingClientRect();
      return side === "left" ? box.left + parseFloat(style.paddingLeft) : box.right - parseFloat(style.paddingRight);
    };
    // The close icon's artwork has 1px more empty space than the menu's, so
    // the icon boxes sit 1px apart when the drawn icons match.
    const insets = () => [iconEdge(close, "left") + 1, win.innerWidth - iconEdge(doc.getElementById("PanelUI-menu-button"), "right")];
    const matched = () => { const [left, right] = insets(); return Math.abs(left - right) <= 0.5; };
    check("x is as far from the left edge as the menu button is from the right", matched(), insets());
    const separation = "zen.theme.content-element-separation";
    const defaultMargin = close.style.marginInlineStart;
    Services.prefs.setIntPref(separation, 0);
    try {
      await wait(() => close.style.marginInlineStart !== defaultMargin, "x inset followed the spacing setting");
      check("x keeps matching the menu button with no element separation", matched(), insets());
    } finally {
      Services.prefs.clearUserPref(separation);
    }
    await wait(() => close.style.marginInlineStart === defaultMargin, "x inset restored");

    // macOS moves the window from the URL. A press there only edits the
    // address once it turns out to be a click.
    const input = bar.inputField.getBoundingClientRect();
    const press = (x, y) => win.synthesizeMouseEvent("mousedown", x, y, { button: 0, clickCount: 1 });
    const release = (x, y) => win.synthesizeMouseEvent("mouseup", x, y, { button: 0, clickCount: 1 });
    const [x, y] = [input.left + 40, input.top + input.height / 2];
    const { screenX } = win;
    press(x, y);
    win.moveBy(60, 0);
    await wait(() => win.screenX !== screenX, "little window moved");
    release(x, y);
    await sleep(500);
    check("dragging the window by its URL leaves the address bar alone", !bar.focused && !bar.view.isOpen,
      { focused: bar.focused, open: bar.view.isOpen });
    press(x, y);
    release(x, y);
    await wait(() => bar.focused, "URL click focused the address bar");
    const field = bar.inputField;
    check("clicking the URL still edits it", bar.focused && field.selectionStart === 0 && field.selectionEnd === field.value.length,
      [bar.focused, field.selectionStart, field.selectionEnd, field.value.length]);
    check("x stays put while editing", close.getBoundingClientRect().width > 0);
    win.gBrowser.selectedBrowser.focus();
    await wait(() => !bar.focused, "address bar blurred");

    const back = doc.getElementById("back-button");
    const forward = doc.getElementById("forward-button");
    const span = node => { const box = node.getBoundingClientRect(); return [box.left, box.right, box.width]; };
    check("back and forward sit right of the x, before the address bar",
      close.nextElementSibling === back && back.nextElementSibling === forward &&
      span(back)[2] > 0 && span(forward)[2] > 0 &&
      span(close)[1] <= span(back)[0] && span(back)[1] <= span(forward)[0] && span(forward)[1] <= urlbarBox.left,
      [close, back, forward].map(span));
    check("back and forward look like the other toolbar buttons",
      looks(back) === looks(promoteButton) && looks(forward) === looks(promoteButton), [back, forward, promoteButton].map(looks));
    check("back and forward start disabled with no history", back.hasAttribute("disabled") && forward.hasAttribute("disabled"));
    loadInLittle(win, url("controls-next"));
    await wait(() => win.gBrowser.currentURI.spec === url("controls-next") && !back.hasAttribute("disabled"), "back enabled after navigating");
    back.doCommand();
    await wait(() => win.gBrowser.currentURI.spec === url("controls") && !forward.hasAttribute("disabled"), "back button went back");
    check("the back button goes back in the little window", win.gBrowser.currentURI.spec === url("controls") && win.gBrowser.tabs.length === 1,
      win.gBrowser.currentURI.spec);
    forward.doCommand();
    await wait(() => win.gBrowser.currentURI.spec === url("controls-next"), "forward button went forward");
    check("the forward button goes forward", win.gBrowser.currentURI.spec === url("controls-next"), win.gBrowser.currentURI.spec);
    check("back and forward keep their history menu", back.getAttribute("context") === "backForwardMenu" && forward.getAttribute("context") === "backForwardMenu");

    const reload = doc.getElementById("reload-button");
    const stop = doc.getElementById("stop-button");
    check("reload sits right of forward, before the address bar",
      forward.nextElementSibling === doc.getElementById("stop-reload-button") &&
      span(reload)[2] > 0 && span(forward)[1] <= span(reload)[0] && span(reload)[1] <= urlbarBox.left,
      [forward, reload].map(span));
    check("reload looks like the other toolbar buttons", looks(reload) === looks(promoteButton), [reload, promoteButton].map(looks));
    // Firefox marks reload this way while a page loads, to show stop instead.
    reload.setAttribute("displaystop", "true");
    check("reload stays in place of a stop button while a page loads",
      span(reload)[2] > 0 && win.getComputedStyle(stop).display === "none", [span(reload), win.getComputedStyle(stop).display]);
    reload.removeAttribute("displaystop");
    await wait(() => !reload.hasAttribute("disabled"), "reload enabled");
    const beforeReload = documentId(win.gBrowser.selectedBrowser);
    reload.doCommand();
    await wait(() => documentId(win.gBrowser.selectedBrowser) !== beforeReload &&
      win.gBrowser.selectedBrowser.browsingContext.currentWindowGlobal?.documentURI?.spec === url("controls-next"), "reload button reloaded");
    check("the reload button reloads the page in the little window",
      documentId(win.gBrowser.selectedBrowser) !== beforeReload && win.gBrowser.currentURI.spec === url("controls-next") &&
      win.gBrowser.tabs.length === 1, win.gBrowser.currentURI.spec);

    close.click();
    await wait(() => win.closed, "x closed the window");
    check("x closes the little window", win.closed);
    const second = main.OpenBrowserWindow();
    await wait(() => second.gZenStartup?.isReady && second.document.getElementById("my-zen-close"), "second main window ready");
    second.document.getElementById("my-zen-close").click();
    await wait(() => second.closed, "x closed the second main window");
    check("the main window x closes only its own window", second.closed && !main.closed);
    main.focus();
  });

  await scenario("toolbar page color", async () => {
    const win = await openLittle(url("page-color"));
    const doc = win.document;
    const root = doc.documentElement;
    // Holds the toolbar and the page, and is painted behind both.
    const wrapper = doc.getElementById("zen-appcontent-wrapper");
    const close = doc.getElementById("my-zen-close");
    const toolbarColor = () =>
      root.hasAttribute("my-zen-page-color") ? win.getComputedStyle(wrapper).backgroundColor : null;
    const brightness = node => {
      const [r, g, b] = win.getComputedStyle(node).color.match(/[\d.]+/g).map(Number);
      return (r + g + b) / 3;
    };
    // A hash scrolls the page, or the element marked data-scroll.
    const page = (body, script = "") => `data:text/html,${encodeURIComponent(
      `<!doctype html><body style="margin:0">${body}<script>onhashchange = () => ` +
      `(document.querySelector("[data-scroll]") ?? document.scrollingElement).scrollTo(0, +location.hash.slice(1));${script}</script>`
    )}`;
    const show = async (link, color, label) => {
      loadInLittle(win, link);
      await wait(() => toolbarColor() === color, label);
    };
    const scrollTo = async (y, color, label) => {
      loadInLittle(win, `${win.gBrowser.currentURI.spec.split("#")[0]}#${y}`);
      await wait(() => toolbarColor() === color, label);
    };
    const dark = "rgb(21, 28, 35)";
    const white = "rgb(255, 255, 255)";

    await show(page(`<header style="height:80px;background:${dark}"></header><div style="height:3000px;background:#fff"></div>`), dark, "toolbar took the header's color");
    check("the toolbar takes the color along the page's top edge", toolbarColor() === dark, toolbarColor());
    check("buttons and the address turn light on a dark page", brightness(close) > 200 && brightness(win.gURLBar) > 200,
      [win.getComputedStyle(close).color, win.getComputedStyle(win.gURLBar).color]);
    // Rounded page corners, as from a userChrome.css rule, stay square along
    // the toolbar. The bottom ones show what's behind the page, which is
    // white there.
    const roundedSheet = `data:text/css,${encodeURIComponent("browser { border-radius: 11px !important; }")}`;
    win.windowUtils.loadSheetUsingURIString(roundedSheet, win.windowUtils.USER_SHEET);
    try {
      const browser = win.gBrowser.selectedBrowser;
      const radius = win.getComputedStyle(browser);
      check("the page's top corners are square under the toolbar",
        radius.borderTopLeftRadius === "0px" && radius.borderTopRightRadius === "0px" &&
        radius.borderBottomLeftRadius === "11px" && radius.borderBottomRightRadius === "11px",
        [radius.borderTopLeftRadius, radius.borderTopRightRadius, radius.borderBottomLeftRadius, radius.borderBottomRightRadius]);
      const box = browser.getBoundingClientRect();
      const bitmap = await win.browsingContext.currentWindowGlobal.drawSnapshot(new win.DOMRect(box.left, box.bottom - 2, 2, 2), 1, "magenta");
      const canvas = doc.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      context.drawImage(bitmap, 0, 0);
      const corner = `rgb(${Array.from(context.getImageData(0, bitmap.height - 1, 1, 1).data).slice(0, 3).join(", ")})`;
      check("rounded page corners show the page's color, not Zen's background", corner === dark, corner);
    } finally {
      win.windowUtils.removeSheetUsingURIString(roundedSheet, win.windowUtils.USER_SHEET);
    }
    await scrollTo(500, white, "toolbar followed the page past its header");
    check("scrolling past the header follows the page", toolbarColor() === white, toolbarColor());
    check("buttons and the address turn dark on a light page", brightness(close) < 60 && brightness(win.gURLBar) < 60,
      [win.getComputedStyle(close).color, win.getComputedStyle(win.gURLBar).color]);
    check("the address bar uses a light scheme on a light page", win.getComputedStyle(win.gURLBar).colorScheme === "light");
    await scrollTo(0, dark, "toolbar followed the page back up");
    check("scrolling back up restores the header's color", toolbarColor() === dark, toolbarColor());

    // Bands of color pass the top edge while the page scrolls steadily, then
    // it stops on a white band.
    const bands = Array.from({ length: 40 }, (_, i) => `<div style="height:100px;background:${i % 2 ? "#fff" : dark}"></div>`).join("");
    await show(page(bands, `onhashchange = () => { let step = 0; const timer = setInterval(() => {
      scrollBy(0, 25); if (++step === 60) { clearInterval(timer); document.title = "scrolled"; } }, 20); };
      document.title = "bands";`), dark, "toolbar took the first band's color");
    // The page before was dark too, so wait for this one.
    await wait(() => win.gBrowser.selectedBrowser.contentTitle === "bands", "bands page loaded");
    await sleep(500);
    const seen = [toolbarColor()];
    const watcher = new win.MutationObserver(() => {
      if (toolbarColor() !== seen.at(-1)) {
        seen.push(toolbarColor());
      }
    });
    watcher.observe(root, { attributes: true, attributeFilter: ["style", "my-zen-page-color"] });
    try {
      loadInLittle(win, `${win.gBrowser.currentURI.spec}#run`);
      await wait(() => win.gBrowser.selectedBrowser.contentTitle === "scrolled" && toolbarColor() === white, "toolbar followed the page once it stopped");
      check("the toolbar keeps its color while the page scrolls, and follows it once it stops",
        seen.length === 2 && seen[1] === white, seen);
    } finally {
      watcher.disconnect();
    }

    const red = "rgb(200, 30, 30)";
    await show(page(`<header style="position:fixed;inset:0 0 auto;height:40px;background:${red}"></header><div style="height:3000px;background:#fff"></div>`), red, "toolbar took the fixed header's color");
    loadInLittle(win, `${win.gBrowser.currentURI.spec}#1500`);
    await sleep(1000);
    check("a fixed header keeps its color while the page scrolls under it", toolbarColor() === red, toolbarColor());

    const green = "rgb(30, 120, 60)";
    await show(page(`<header id="h" style="height:60px;background:#fff"></header>`, `setTimeout(() => h.style.background = "${green}", 500)`), green, "toolbar followed a page change");
    check("the toolbar follows changes the page makes itself", toolbarColor() === green, toolbarColor());

    const pink = "rgb(255, 221, 238)";
    await show(page(`<style>body { overflow: hidden }</style><main data-scroll style="height:100vh;overflow:auto"><div style="height:70px;background:${dark}"></div><div style="height:3000px;background:${pink}"></div></main>`), dark, "toolbar took the inner scroller's color");
    await scrollTo(400, pink, "toolbar followed an inner scroller");
    check("scrolling inside an element follows the page", toolbarColor() === pink, toolbarColor());

    // Every color the toolbar takes while a page loads, starting with the one
    // it had.
    const during = async (act, color, label) => {
      const colors = [toolbarColor()];
      const observer = new win.MutationObserver(() => {
        if (toolbarColor() !== colors.at(-1)) {
          colors.push(toolbarColor());
        }
      });
      observer.observe(root, { attributes: true, attributeFilter: ["style", "my-zen-page-color"] });
      try {
        await act();
        await wait(() => toolbarColor() === color, label);
      } finally {
        observer.disconnect();
      }
      return colors;
    };
    const kept = (colors, before, after) => colors.join(" ") === `${before} ${after}`;
    const header = color => `<header style="height:80px;background:${color}">Page</header>`;
    const blankFirst = color => page(`<div id="app"></div>`, `setTimeout(() => app.innerHTML = '${header(color)}', 700)`);
    const pinkTop = toolbarColor();
    let colors = await during(() => loadInLittle(win, blankFirst(red)), red, "toolbar took the late page's color");
    check("the toolbar keeps its color while a page is blank", kept(colors, pinkTop, red), colors);

    // This server starts a page, then holds back its body, so the page has no
    // layout until the rest arrives.
    const server = Cc["@mozilla.org/network/server-socket;1"].createInstance(Ci.nsIServerSocket);
    server.init(-1, true, -1);
    const [start, rest] = ["<!doctype html><title>Slow</title>", `<body style="margin:0">${header(green)}`];
    const connections = [];
    server.asyncListen({
      onSocketAccepted(_socket, transport) {
        const input = transport.openInputStream(0, 0, 0).QueryInterface(Ci.nsIAsyncInputStream);
        // Keeps the streams from being collected, which would hang up.
        connections.push({ transport, input });
        const output = transport.openOutputStream(Ci.nsITransport.OPEN_BLOCKING, 0, 0);
        const send = text => output.write(text, text.length);
        input.asyncWait({
          onInputStreamReady() {
            try {
              // Throws for a connection Firefox opened early and dropped.
              const size = input.available();
              const reader = Cc["@mozilla.org/scriptableinputstream;1"].createInstance(Ci.nsIScriptableInputStream);
              reader.init(input);
              reader.read(size);
              send("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n" +
                `Content-Length: ${start.length + rest.length}\r\n\r\n${start}`);
            } catch {
              return;
            }
            mods.setTimeout(() => send(rest), 700);
          },
        }, 0, 0, Services.tm.mainThread);
      },
      onStopListening() {},
    });
    try {
      colors = await during(() => loadInLittle(win, `http://127.0.0.1:${server.port}/`), green, "toolbar took the slow page's color");
      check("the toolbar keeps its color while a page has no layout", kept(colors, red, green), colors);
    } finally {
      server.close();
      connections.forEach(({ transport }) => transport.close(Cr.NS_OK));
    }
    colors = await during(() => loadInLittle(win, page(`<p style="padding-top:40px">White</p>`)), white, "toolbar took a white page's color");
    check("the toolbar still follows a white page", kept(colors, green, white), colors);
    await show(page(header(green)), green, "toolbar back on a color");
    colors = await during(() => loadInLittle(win, page("")), white, "toolbar took an empty page's color");
    check("a page that stays empty counts as white", kept(colors, green, white), colors);
    await show(page(header(pink)), pink, "toolbar back on pink");

    const first = win.gBrowser.selectedTab;
    const blue = "rgb(9, 9, 99)";
    let second;
    colors = await during(() => {
      second = win.gBrowser.addTab(page(`<div style="height:100px;background:${blue}"></div>`), {
        triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
      });
      win.gBrowser.selectedTab = second;
    }, blue, "toolbar took the second page's color");
    check("the toolbar keeps its color until a new tab's page has one", kept(colors, pink, blue), colors);
    win.gBrowser.selectedTab = first;
    check("each page in the window keeps its own color", toolbarColor() === pink, toolbarColor());
    win.gBrowser.removeTab(second);

    runCommand(win, "cmd_newNavigatorTab");
    await wait(() => win.gURLBar.view.isOpen, "palette opened over a tinted toolbar");
    check("the palette keeps Zen's colors", win.getComputedStyle(win.gURLBar).colorScheme === win.getComputedStyle(root).colorScheme,
      [win.getComputedStyle(win.gURLBar).colorScheme, win.getComputedStyle(root).colorScheme]);
    runCommand(win, "cmd_newNavigatorTab");
    await wait(() => !win.gURLBar.view.isOpen, "palette closed");

    Services.prefs.setBoolPref("myzen.toolbar.page-color", false);
    try {
      check("turning the pref off gives the toolbar Zen's colors", toolbarColor() === null &&
        win.getComputedStyle(wrapper).backgroundColor === "rgba(0, 0, 0, 0)" &&
        win.getComputedStyle(close).colorScheme === win.getComputedStyle(root).colorScheme);
    } finally {
      Services.prefs.clearUserPref("myzen.toolbar.page-color");
    }
    await wait(() => toolbarColor() === pink, "page color back on");
    check("turning the pref back on restores the page's color", toolbarColor() === pink, toolbarColor());

    win.close();
    await wait(() => win.closed, "page color window closed");
  });

  await scenario("space theme page color", async () => {
    const doc = main.document;
    const root = doc.documentElement;
    const layer = doc.querySelector("#zen-browser-background > .my-zen-page-background");
    const toolbox = doc.getElementById("navigator-toolbox");
    // The color the window shows, which the layer fades to.
    const frameColor = () => root.hasAttribute("my-zen-page-color") ? root.style.getPropertyValue("--my-zen-page-color") : null;
    const painted = () => [main.getComputedStyle(layer).backgroundColor, main.getComputedStyle(layer).opacity];
    const brightness = node => {
      const [r, g, b] = main.getComputedStyle(node).color.match(/[\d.]+/g).map(Number);
      return (r + g + b) / 3;
    };
    const label = tab => tab.querySelector(".tab-label");
    const page = (color, script = "") => `data:text/html,${encodeURIComponent(
      `<!doctype html><body style="margin:0"><header id="h" style="height:80px;background:${color}"></header>` +
      `<div style="height:3000px;background:#fff">Page</div><script>${script}</script>`)}`;
    const dark = "rgb(21, 28, 35)";
    const white = "rgb(255, 255, 255)";
    const red = "rgb(200, 30, 30)";
    const background = doc.getElementById("zen-browser-background");
    const zenBackground = background.style.getPropertyValue("--zen-main-browser-background");
    const savedTheme = JSON.stringify(main.gZenWorkspaces.getActiveWorkspace().theme);
    const first = main.gBrowser.selectedTab;

    check("Zen's backgrounds get a page color layer", !!layer &&
      !!doc.querySelector("#zen-toolbar-background > .my-zen-page-background"));
    const darkTab = main.gBrowser.addTrustedTab(page(dark));
    main.gBrowser.selectedTab = darkTab;
    await wait(() => painted().join() === `${dark},1`, "space theme took the page's color");
    check("the main window's space theme takes the selected page's color", painted().join() === `${dark},1`, painted());
    check("sidebar text turns light on a dark page", brightness(label(darkTab)) > 200 && main.getComputedStyle(toolbox).colorScheme === "dark",
      [main.getComputedStyle(label(darkTab)).color, main.getComputedStyle(toolbox).colorScheme]);
    check("the main window x turns light on a dark page", brightness(doc.getElementById("my-zen-close")) > 200);
    // The selected page's outline as [style, width, [r, g, b, alpha]].
    const pageBorder = () => {
      const style = main.getComputedStyle(main.gBrowser.selectedBrowser.closest(".browserSidebarContainer"));
      const color = style.outlineColor;
      const [r, g, b, a = 1] = color.match(/[\d.]+/g).map(Number);
      const scale = color.startsWith("color(") ? 255 : 1;
      return [style.outlineStyle, style.outlineWidth, [r * scale, g * scale, b * scale, a]];
    };
    const faint = ([, , [, , , alpha]]) => alpha > 0.05 && alpha < 0.3;
    const level = ([, , [r, g, b]]) => (r + g + b) / 3;
    check("a thin light line sets a dark page apart from the chrome",
      pageBorder()[0] === "solid" && pageBorder()[1] === "1px" && faint(pageBorder()) && level(pageBorder()) > 200, pageBorder());
    await snapshot(main, resultPath("page-border.png"));

    // This page turns its header red while it's in the background.
    const lightTab = main.gBrowser.addTrustedTab(page(white, `setTimeout(() => h.style.background = "${red}", 2500)`));
    main.gBrowser.selectedTab = lightTab;
    await wait(() => frameColor() === white, "space theme followed the next page");
    check("the space theme follows the selected tab", frameColor() === white, frameColor());
    check("sidebar text turns dark on a light page", brightness(label(lightTab)) < 60 && main.getComputedStyle(toolbox).colorScheme === "light",
      [main.getComputedStyle(label(lightTab)).color, main.getComputedStyle(toolbox).colorScheme]);
    check("the main window x turns dark on a light page", brightness(doc.getElementById("my-zen-close")) < 60);
    check("the line around a light page is dark", faint(pageBorder()) && level(pageBorder()) < 60, pageBorder());
    check("the space's own theme stays as it is", JSON.stringify(main.gZenWorkspaces.getActiveWorkspace().theme) === savedTheme &&
      background.style.getPropertyValue("--zen-main-browser-background") === zenBackground);
    main.gBrowser.selectedTab = darkTab;
    check("going back to a tab shows its color right away", frameColor() === dark, frameColor());
    await sleep(3000);
    check("a page in the background doesn't color the window", frameColor() === dark, frameColor());
    main.gBrowser.selectedTab = lightTab;
    await wait(() => frameColor() === red, "space theme caught up with the page");
    check("a selected page reports how it changed in the background", frameColor() === red, frameColor());

    // A new tab keeps the last page's color until its own page has one, and an
    // empty one goes back to the space's theme.
    const seenFrame = [frameColor()];
    const frameWatcher = new main.MutationObserver(() => {
      if (frameColor() !== seenFrame.at(-1)) {
        seenFrame.push(frameColor());
      }
    });
    frameWatcher.observe(root, { attributes: true, attributeFilter: ["style", "my-zen-page-color"] });
    const lateTab = main.gBrowser.addTrustedTab(`data:text/html,${encodeURIComponent(
      `<!doctype html><body style="margin:0"><script>setTimeout(() => document.body.innerHTML = ` +
      `'<header style="height:80px;background:${dark}">Page</header>', 700)</script>`)}`);
    main.gBrowser.selectedTab = lateTab;
    await wait(() => frameColor() === dark, "space theme took the late page's color");
    frameWatcher.disconnect();
    check("the space theme keeps its color while a new tab loads", seenFrame.join(" ") === `${red} ${dark}`, seenFrame);
    const emptyTab = main.gBrowser.addTrustedTab("about:blank");
    main.gBrowser.selectedTab = emptyTab;
    await wait(() => frameColor() === null, "space theme back on an empty tab");
    check("a tab with no page goes back to the space's theme", frameColor() === null, frameColor());
    main.gBrowser.selectedTab = lightTab;
    await wait(() => frameColor() === red, "space theme back on the page");
    main.gBrowser.removeTab(lateTab);
    main.gBrowser.removeTab(emptyTab);

    runCommand(main, "cmd_newNavigatorTab");
    await wait(() => main.gURLBar.view.isOpen, "main palette opened over a page color");
    const tinted = main.getComputedStyle(main.gURLBar.inputField).color;
    runCommand(main, "cmd_newNavigatorTab");
    await wait(() => !main.gURLBar.view.isOpen, "main palette closed");

    Services.prefs.setBoolPref("myzen.space-theme.page-color", false);
    try {
      check("turning the pref off brings back the space's theme", frameColor() === null);
      runCommand(main, "cmd_newNavigatorTab");
      await wait(() => main.gURLBar.view.isOpen, "main palette opened over the space theme");
      check("the palette keeps Zen's colors over a page color", main.getComputedStyle(main.gURLBar.inputField).color === tinted,
        [tinted, main.getComputedStyle(main.gURLBar.inputField).color]);
      runCommand(main, "cmd_newNavigatorTab");
      await wait(() => !main.gURLBar.view.isOpen, "main palette closed again");
    } finally {
      Services.prefs.clearUserPref("myzen.space-theme.page-color");
    }
    await wait(() => frameColor() === red, "page color back on in the main window");
    check("turning the pref back on follows the page again", frameColor() === red, frameColor());

    // Zen ignores a toggle while compact mode is still animating.
    const compact = main.gZenCompactModeManager.preference;
    const settled = () => !root.hasAttribute("zen-compact-animating");
    main.gZenCompactModeManager.preference = true;
    try {
      await wait(() => root.getAttribute("zen-compact-mode") === "true" && settled(), "compact mode on");
      check("compact mode leaves the page without a line", pageBorder()[0] === "none", pageBorder());
    } finally {
      main.gZenCompactModeManager.preference = compact;
      await wait(() => main.gZenCompactModeManager.preference === compact && root.getAttribute("zen-compact-mode") !== "true" && settled(), "compact mode off");
    }
    check("the line comes back with compact mode off", pageBorder()[0] === "solid", pageBorder());
    Services.prefs.setBoolPref("myzen.page-border", false);
    try {
      check("the page line can be turned off", pageBorder()[0] === "none", pageBorder());
    } finally {
      Services.prefs.clearUserPref("myzen.page-border");
    }
    check("turning the page line back on restores it", pageBorder()[0] === "solid", pageBorder());

    // With no element separation, Zen leaves the page's box square, and a
    // userChrome.css rule like this one rounds the browser instead.
    main.gBrowser.selectedTab = darkTab;
    await wait(() => frameColor() === dark, "dark page selected again");
    const separation = "zen.theme.content-element-separation";
    const roundedSheet = `data:text/css,${encodeURIComponent("browser { border-radius: 11px !important; }")}`;
    Services.prefs.setIntPref(separation, 0);
    main.windowUtils.loadSheetUsingURIString(roundedSheet, main.windowUtils.USER_SHEET);
    try {
      await wait(() => root.getAttribute("zen-no-padding") === "true", "no element separation");
      const browser = main.gBrowser.selectedBrowser;
      const style = main.getComputedStyle(browser);
      check("with no element separation, the line follows the browser's own rounding",
        pageBorder()[0] === "none" && style.outlineStyle === "solid" && style.outlineWidth === "1px" &&
        style.outlineOffset === "-1px" && style.borderTopLeftRadius === "11px",
        [pageBorder()[0], style.outlineStyle, style.outlineWidth, style.outlineOffset, style.borderTopLeftRadius]);
      // The line sits inside the browser's edge, so it has to paint over the page.
      const box = browser.getBoundingClientRect();
      const bitmap = await main.browsingContext.currentWindowGlobal.drawSnapshot(new main.DOMRect(box.left, box.top + 40, 3, 1), 1, "magenta");
      const canvas = doc.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      context.drawImage(bitmap, 0, 0);
      const pixel = x => Array.from(context.getImageData(x, 0, 1, 1).data).slice(0, 3);
      const sum = rgb => rgb.reduce((a, b) => a + b);
      check("the line paints over the page's edge", sum(pixel(0)) > sum(pixel(bitmap.width - 1)) + 15,
        [pixel(0), pixel(bitmap.width - 1)]);
      await snapshot(main, resultPath("page-border-no-separation.png"));
    } finally {
      main.windowUtils.removeSheetUsingURIString(roundedSheet, main.windowUtils.USER_SHEET);
      Services.prefs.clearUserPref(separation);
    }
    await wait(() => !root.hasAttribute("zen-no-padding"), "element separation restored");
    check("with element separation back, the line goes around Zen's box again", pageBorder()[0] === "solid", pageBorder());

    main.gZenWorkspaces.selectEmptyTab();
    await wait(() => frameColor() === null, "empty tab shows the space theme");
    check("an empty tab shows the space's own theme", frameColor() === null);

    const privateWin = main.OpenBrowserWindow({ private: true });
    await wait(() => privateWin.gZenStartup?.isReady, "private window ready");
    check("private windows keep Zen's theme", !privateWin.document.querySelector(".my-zen-page-background"));
    privateWin.document.getElementById("my-zen-close").click();
    await wait(() => privateWin.closed, "private window closed");
    check("the x also closes private main windows", privateWin.closed && !main.closed);

    main.gBrowser.selectedTab = first;
    main.gBrowser.removeTab(darkTab);
    main.gBrowser.removeTab(lightTab);
    main.focus();
  });

  // Extensions such as Dark Reader find the current tab among the last
  // focused normal window's tabs.
  await scenario("extension window type", async () => {
    const win = await openLittle(url("extension-window"));
    win.focus();
    await wait(() => Services.wm.getMostRecentWindow("navigator:browser") === win, "little window is the last focused");
    const { windowManager } = WebExtensionPolicy.getByID(EXTENSION_ID).extension;
    check("extensions see a little window as a normal window", windowManager.getWrapper(win).type === "normal",
      windowManager.getWrapper(win).type);
    check("extensions still see main windows as normal", windowManager.getWrapper(main).type === "normal");
    const query = { lastFocusedWindow: true, windowType: "normal", windowId: null, currentWindow: null };
    const found = [...windowManager.query(query, null)].map(wrapper => wrapper.window);
    check("an extension's last focused normal window is the little window", found.length === 1 && found[0] === win,
      found.map(window => window.gBrowser?.currentURI.spec));
    win.close();
    await wait(() => win.closed, "extension window type window closed");
    main.focus();
  });

  // ⌘F floats over the page's top right corner instead of taking a row below it.
  await scenario("floating find bar", async () => {
    const page = `data:text/html,${encodeURIComponent(
      `<!doctype html><title>find</title><body style="margin:0;background:#fff;font:16px sans-serif">` +
      `<p>apple banana apple cherry apple</p><div style="height:3000px"></div>`)}`;
    const loaded = (win, label) => wait(() =>
      win.gBrowser.selectedBrowser.browsingContext?.currentWindowGlobal?.documentURI?.spec === page, label);
    const stackOf = findBar => findBar.browser.closest(".browserStack");
    // Where the bar sits within its page, and the page's own height.
    const measure = findBar => {
      const pageBox = stackOf(findBar).getBoundingClientRect();
      const bar = findBar.getBoundingClientRect();
      return {
        top: Math.round(bar.top - pageBox.top),
        end: Math.round(pageBox.right - bar.right),
        width: Math.round(bar.width),
        pageHeight: Math.round(pageBox.height),
      };
    };
    const inCorner = box => Math.abs(box.top - 10) <= 1 && Math.abs(box.end - 10) <= 1;
    const count = findBar => findBar.querySelector(".my-zen-find-count");
    const shown = (win, node) => win.getComputedStyle(node).display !== "none";
    const settled = (win, findBar, open) => {
      const style = win.getComputedStyle(findBar);
      return open
        ? !findBar.hidden && style.opacity === "1" && style.visibility === "visible"
        : findBar.hidden && style.opacity === "0" && style.visibility === "hidden";
    };
    const search = (win, findBar, text) => {
      findBar._findField.value = text;
      findBar._findField.dispatchEvent(new win.Event("input"));
    };
    const openFind = async (win, label) => {
      runCommand(win, "cmd_find");
      await wait(() => settled(win, win.gBrowser.getCachedFindBar(), true), label);
      return win.gBrowser.getCachedFindBar();
    };

    const tab = main.gBrowser.addTrustedTab(page);
    main.gBrowser.selectedTab = tab;
    await loaded(main, "find page loaded");
    const pageHeight = Math.round(tab.linkedBrowser.closest(".browserStack").getBoundingClientRect().height);
    const findBar = await openFind(main, "find bar opened");
    const box = measure(findBar);
    check("the find bar floats over the page", main.getComputedStyle(findBar).position === "absolute",
      main.getComputedStyle(findBar).position);
    check("the find bar sits in the page's top right corner", inCorner(box), box);
    check("opening the find bar leaves the page's size alone", box.pageHeight === pageHeight, [box.pageHeight, pageHeight]);
    await sleep(1000);
    check("a page with no vivid color keeps Zen's accent", !findBar.hasAttribute("my-zen-page-accent") &&
      !findBar.style.getPropertyValue("--my-zen-find-accent"), findBar.style.getPropertyValue("--my-zen-find-accent"));

    // The card wears the sidebar and toolbar's colors, here the page's.
    const root = main.document.documentElement;
    const toolbox = main.document.getElementById("navigator-toolbox");
    const colors = (win, node) => [win.getComputedStyle(node).backgroundColor, win.getComputedStyle(node).color];
    const pageColored = (win, bar) => colors(win, bar)[0] === win.document.documentElement.style.getPropertyValue("--my-zen-page-color");
    await wait(() => root.hasAttribute("my-zen-page-color") && pageColored(main, findBar), "find bar took the sidebar's page color");
    await sleep(400);
    check("the find bar takes the sidebar's color and text color",
      pageColored(main, findBar) && colors(main, findBar)[1] === main.getComputedStyle(toolbox).color,
      [colors(main, findBar), root.style.getPropertyValue("--my-zen-page-color"), main.getComputedStyle(toolbox).color]);

    // With the page's color off, the sidebar shows Zen's theme, here a
    // gradient across the window. The card shows it as it is at the window's
    // top right corner.
    const zenBackground = main.document.getElementById("zen-browser-background");
    const savedBackground = zenBackground.style.getPropertyValue("--zen-main-browser-background");
    Services.prefs.setBoolPref("myzen.space-theme.page-color", false);
    try {
      await wait(() => !root.hasAttribute("my-zen-page-color"), "sidebar back on Zen's theme");
      zenBackground.style.setProperty("--zen-main-browser-background",
        "linear-gradient(90deg, rgb(255, 0, 0), rgb(0, 0, 255)) 0 0 / 100% 100% no-repeat");
      await wait(() => main.getComputedStyle(findBar, "::before").backgroundImage.startsWith("linear-gradient(90deg"), "find bar took Zen's gradient");
      await sleep(400);
      const bar = findBar.getBoundingClientRect();
      const x = Math.round(bar.left + 3);
      const y = Math.round(bar.top + bar.height / 2);
      const bitmap = await main.browsingContext.currentWindowGlobal.drawSnapshot(new main.DOMRect(x, y, 1, 1), 1, "white");
      const canvas = main.document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext("2d").drawImage(bitmap, 0, 0);
      const pixel = Array.from(canvas.getContext("2d").getImageData(0, 0, 1, 1).data).slice(0, 3);
      const along = (x + 0.5 - (bar.right - main.innerWidth)) / main.innerWidth;
      const expected = [255 * (1 - along), 0, 255 * along];
      check("the card shows Zen's gradient as it is at the window's top right corner",
        pixel.every((value, i) => Math.abs(value - expected[i]) < 16), [pixel, expected.map(Math.round)]);
      await snapshot(main, resultPath("find-bar-zen-theme.png"));
    } finally {
      if (savedBackground) {
        zenBackground.style.setProperty("--zen-main-browser-background", savedBackground);
      } else {
        zenBackground.style.removeProperty("--zen-main-browser-background");
      }
      Services.prefs.clearUserPref("myzen.space-theme.page-color");
    }
    await wait(() => pageColored(main, findBar), "find bar back on the page's color");

    search(main, findBar, "apple");
    await wait(() => count(findBar).getAttribute("value") === "1/3", "find bar counted the matches");
    check("the count reads 1/3 in place of Firefox's label",
      count(findBar).getAttribute("value") === "1/3" && shown(main, count(findBar)) && !shown(main, findBar._foundMatches),
      count(findBar).getAttribute("value"));
    findBar.onFindAgainCommand(false);
    await wait(() => count(findBar).getAttribute("value") === "2/3", "find next moved the count");
    check("find next moves to the second match", count(findBar).getAttribute("value") === "2/3",
      count(findBar).getAttribute("value"));
    await snapshot(main, resultPath("find-bar-main.png"));

    const matchCase = findBar.getElement("find-case-sensitive");
    matchCase.click();
    check("the Match Case toggle still works", matchCase.hasAttribute("checked") && findBar._typeAheadCaseSensitive === 1,
      [matchCase.hasAttribute("checked"), findBar._typeAheadCaseSensitive]);
    matchCase.click();
    check("the Match Case toggle turns back off", !matchCase.hasAttribute("checked") && findBar._typeAheadCaseSensitive === 0);

    search(main, findBar, "zebra");
    await wait(() => findBar._findField.getAttribute("status") === "notfound", "find bar reported no match");
    check("a missing phrase shows in place of the count",
      !shown(main, count(findBar)) && shown(main, findBar._findStatusDesc),
      [shown(main, count(findBar)), shown(main, findBar._findStatusDesc)]);
    await snapshot(main, resultPath("find-bar-not-found.png"));

    findBar.close();
    await wait(() => settled(main, findBar, false), "find bar faded out");
    check("a closed find bar is hidden and lets clicks through",
      settled(main, findBar, false) && main.getComputedStyle(findBar).pointerEvents === "none");

    Services.prefs.setBoolPref("myzen.find-bar.floating", false);
    try {
      findBar.open();
      await wait(() => measure(findBar).pageHeight < pageHeight, "Firefox's find bar took its row");
      check("turning the pref off brings back Firefox's find bar below the page",
        main.getComputedStyle(findBar).position !== "absolute" && measure(findBar).pageHeight < pageHeight &&
        !shown(main, count(findBar)), measure(findBar));
      findBar.close(true);
    } finally {
      Services.prefs.clearUserPref("myzen.find-bar.floating");
    }
    check("turning the pref back on floats it again", main.getComputedStyle(findBar).position === "absolute");
    main.gBrowser.removeTab(tab);

    const little = await openLittle(url("find"));
    loadInLittle(little, page);
    await loaded(little, "find page loaded in the little window");
    const littleBar = await openFind(little, "little window find bar opened");
    check("a little window's find bar sits in its page's top right corner", inCorner(measure(littleBar)), measure(littleBar));
    search(little, littleBar, "apple");
    await wait(() => count(littleBar).getAttribute("value") === "1/3", "little window find bar counted the matches");
    check("a little window's find bar counts matches", count(littleBar).getAttribute("value") === "1/3");
    await wait(() => pageColored(little, littleBar), "little window find bar took the toolbar's page color");
    check("a little window's find bar takes the toolbar's color", pageColored(little, littleBar), colors(little, littleBar));
    await snapshot(little, resultPath("find-bar-little.png"));
    little.close();
    await wait(() => little.closed, "find bar little window closed");
    main.focus();

    // A big purple shape is the page's accent. The tiny red dot is too small.
    const accentPage = `data:text/html,${encodeURIComponent(
      `<!doctype html><body style="margin:0;background:#1e1e2e;color:#ccc;font:16px sans-serif"><p>apple</p>` +
      `<div style="width:240px;height:240px;margin:120px;border-radius:50%;background:#6d4bd8"></div>` +
      `<div style="width:6px;height:6px;background:#f00"></div>`)}`;
    const accentTab = main.gBrowser.addTrustedTab(accentPage);
    main.gBrowser.selectedTab = accentTab;
    await wait(() => accentTab.linkedBrowser.browsingContext?.currentWindowGlobal?.documentURI?.spec === accentPage, "accent page loaded");
    await sleep(500);
    const accentBar = await openFind(main, "find bar opened on the accent page");
    await wait(() => accentBar.hasAttribute("my-zen-page-accent"), "find bar took the page's accent");
    // Mixed colors come back as color(srgb r g b / a), with channels from 0 to 1.
    const rgb = value => value.match(/[\d.]+/g).slice(0, 3)
      .map(channel => Math.round(Number(channel) * (value.startsWith("color(") ? 255 : 1)));
    const accent = rgb(accentBar.style.getPropertyValue("--my-zen-find-accent"));
    const [r, g, b] = accent;
    check("the find bar's accent is the page's purple", b > r && r > g && b - g > 60, accent);
    const card = rgb(main.getComputedStyle(accentBar).backgroundColor);
    const lum = ([red, green, blue]) => [red, green, blue].map(v => {
      v /= 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const ratio = (Math.max(lum(accent), lum(card)) + 0.05) / (Math.min(lum(accent), lum(card)) + 0.05);
    check("the page's accent is lightened to stand out on a dark card", ratio >= 3, [accent, card, ratio]);
    const accentCase = accentBar.getElement("find-case-sensitive");
    accentCase.click();
    const toggle = rgb(main.getComputedStyle(accentCase).backgroundColor);
    check("a toggle that's on uses the page's accent", toggle.every((value, i) => Math.abs(value - accent[i]) <= 1),
      [main.getComputedStyle(accentCase).backgroundColor, accent]);
    accentCase.click();
    search(main, accentBar, "apple");
    await wait(() => count(accentBar).getAttribute("value") === "1/1", "accent page search");
    await snapshot(main, resultPath("find-bar-accent.png"));
    accentBar.close(true);
    main.gBrowser.removeTab(accentTab);
  });

  await scenario("tear off a tab", async () => {
    const loaded = (tab, link) => wait(() => tab.linkedBrowser.browsingContext?.currentWindowGlobal?.documentURI?.spec === link, `${link} loaded`);
    // Firefox detaches a tab dropped outside the window from its dragend
    // handler. This synthesizes that call with a drop at the given point.
    const dropOutside = (tab, screenX, screenY) => {
      let opened;
      main.addEventListener("dragend", () => {
        opened = main.gBrowser.replaceTabsWithWindow(tab, { screenX: 0, screenY: 0 });
      }, { once: true });
      main.dispatchEvent(new main.DragEvent("dragend", { bubbles: true, screenX, screenY }));
      return opened;
    };
    const closeNormal = async win => {
      await wait(() => win.gBrowserInit?.delayedStartupFinished, "new window ready");
      win.close();
      await wait(() => win.closed, "new window closed");
    };

    const tab = main.gBrowser.addTrustedTab(url("tear-off"));
    await loaded(tab, url("tear-off"));
    const space = tab.getAttribute("zen-workspace-id");
    const idBefore = documentId(tab.linkedBrowser);
    const win = dropOutside(tab, 1000, 300);
    check("dropping a tab outside the window opens a little window", littleWindows.has(win));
    await wait(() => win.document?.getElementById("my-zen-promote") &&
      documentId(win.gBrowser.selectedBrowser) === idBefore, "dropped tab adopted");
    check("the dropped page moves without reloading", documentId(win.gBrowser.selectedBrowser) === idBefore &&
      win.gBrowser.tabs.length === 1, urlsIn(win));
    check("the main window lets go of the dropped tab", !tab.isConnected && !urlsIn(main).includes(url("tear-off")));
    // Centered on the pointer with the toolbar under it, but kept on screen.
    const { availLeft, availTop, availWidth, availHeight } = main.screen;
    const expected = [
      Math.max(availLeft, Math.min(1000 - 450, availLeft + availWidth - 900)),
      Math.max(availTop, Math.min(300 - 20, availTop + availHeight - 640)),
    ];
    check("the little window opens under the pointer, toolbar first, on screen",
      Math.abs(win.screenX - expected[0]) <= 1 && Math.abs(win.screenY - expected[1]) <= 1,
      { actual: [win.screenX, win.screenY], expected });
    const adopted = await mods.promote(win);
    check("promoting the dropped page returns it to its space without reloading",
      adopted?.getAttribute("zen-workspace-id") === space && documentId(adopted.linkedBrowser) === idBefore);
    main.gBrowser.removeTab(adopted);

    const moved = main.gBrowser.addTrustedTab(url("move-to-window"));
    await loaded(moved, url("move-to-window"));
    const normal = main.gBrowser.replaceTabsWithWindow(moved);
    check("Move to New Window still opens a normal window", !!normal && !littleWindows.has(normal));
    await closeNormal(normal);

    const pinned = main.gBrowser.addTrustedTab(url("tear-off-pinned"));
    main.gBrowser.pinTab(pinned);
    await loaded(pinned, url("tear-off-pinned"));
    const pinnedWindow = dropOutside(pinned, 500, 300);
    check("a dropped pinned tab still opens a normal window", !!pinnedWindow && !littleWindows.has(pinnedWindow));
    await closeNormal(pinnedWindow);

    Services.prefs.setBoolPref("myzen.enabled", false);
    try {
      const plain = main.gBrowser.addTrustedTab(url("tear-off-disabled"));
      await loaded(plain, url("tear-off-disabled"));
      const plainWindow = dropOutside(plain, 500, 300);
      check("with my-zen off, a dropped tab opens a normal window", !!plainWindow && !littleWindows.has(plainWindow));
      await closeNormal(plainWindow);
    } finally {
      Services.prefs.clearUserPref("myzen.enabled");
    }
    main.focus();
  });

  await scenario("tab context menu", async () => {
    const menu = main.document.getElementById("tabContextMenu");
    const loaded = (tab, link) => wait(() => tab.linkedBrowser.browsingContext?.currentWindowGlobal?.documentURI?.spec === link, `${link} loaded`);
    const first = main.gBrowser.addTrustedTab(url("multi-menu-first"));
    const second = main.gBrowser.addTrustedTab(url("multi-menu-second"));
    await Promise.all([loaded(first, url("multi-menu-first")), loaded(second, url("multi-menu-second"))]);
    const show = async tabs => {
      main.gBrowser.selectedTab = tabs[0];
      main.gBrowser.clearMultiSelectedTabs();
      if (tabs.length > 1) main.gBrowser.selectedTabs = tabs;
      const shown = new Promise(resolve => menu.addEventListener("popupshown", resolve, { once: true }));
      menu.openPopup(tabs[0], "after_start");
      await shown;
      // Late updates, such as the device list, have had time to land.
      await new Promise(resolve => main.setTimeout(resolve, 300));
      return [...menu.children].filter(node => !node.hidden)
        .map(node => node.localName === "menuseparator" ? "---" : node.id || node.className);
    };
    const hide = async () => {
      const hidden = new Promise(resolve => menu.addEventListener("popuphidden", resolve, { once: true }));
      menu.hidePopup();
      await hidden;
    };
    const items = shown => shown.filter(id => id !== "---").join(" ");
    const tidy = shown => shown[0] !== "---" && shown.at(-1) !== "---" &&
      !shown.some((id, i) => id === "---" && shown[i + 1] === "---");
    const single = await show([first]);
    await hide();
    check("a single tab gets the short context menu",
      items(single) === "context_toggleMuteTab context_duplicateTab context_moveTabOptions context_reopenInContainer context_closeTab context_closeDuplicateTabs" && tidy(single),
      single);
    const several = await show([first, second]);
    await hide();
    check("several selected tabs get the short context menu",
      items(several) === "context_myZenNewFolder context_toggleMuteSelectedTabs context_duplicateTabs context_moveTabOptions context_reopenInContainer context_closeTab" &&
      several[1] === "---" && tidy(several),
      several);
    await wait(() => !main.document.getElementById("context_myZenNewFolder"), "new folder item removed");
    check("the new folder item leaves the menu when it closes",
      !main.document.getElementById("context_myZenNewFolder"));
    const again = await show([first]);
    await hide();
    check("the single-tab menu is the same after the multi-tab one", again.join(" ") === single.join(" "), { single, again });
    main.gBrowser.pinTab(first);
    const pinned = await show([first]);
    await hide();
    check("a pinned tab keeps Edit Pinned URL",
      items(pinned) === "context_toggleMuteTab context_duplicateTab context_moveTabOptions context_reopenInContainer context_closeTab context_closeDuplicateTabs context_zen-edit-pinned-page" && tidy(pinned),
      pinned);
    main.gBrowser.unpinTab(first);
    Services.prefs.setBoolPref("myzen.tabs.short-context-menu", false);
    try {
      const full = await show([first, second]);
      await hide();
      const fullSingle = await show([first]);
      await hide();
      check("the short menu can be turned off",
        full.includes("context_openANewTab") && full.includes("context_reloadSelectedTabs") &&
        fullSingle.includes("context_reloadTab") && fullSingle.includes("context_pinTab") && fullSingle.includes("context_undoCloseTab"),
        { full, fullSingle });
      check("the full menu has Zen's Move to Folder instead of the new folder item",
        full.includes("context_zenMoveToFolder") && !full.includes("context_myZenNewFolder"), full);
    } finally {
      Services.prefs.clearUserPref("myzen.tabs.short-context-menu");
    }
    const folderMenu = main.document.getElementById("zenFolderActions");
    // Without a folder's name to open on, the menu opens on a tab, which shows
    // its items but leaves Zen without a folder for them to act on.
    const openFolder = async name => {
      const shown = new Promise(resolve => folderMenu.addEventListener("popupshown", resolve, { once: true }));
      if (name) {
        // A right-click on the folder's name, without the mouse.
        const click = new main.MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
        name.addEventListener("contextmenu", event => event.preventDefault(), { once: true });
        name.dispatchEvent(click);
        folderMenu.openPopup(name, "after_start", 0, 0, true, false, click);
      } else {
        folderMenu.openPopup(first, "after_start");
      }
      await shown;
      return [...folderMenu.children].filter(node => !node.hidden)
        .map(node => node.localName === "menuseparator" ? "---" : node.id);
    };
    const hideFolder = async () => {
      const hidden = new Promise(resolve => folderMenu.addEventListener("popuphidden", resolve, { once: true }));
      folderMenu.hidePopup();
      await hidden;
    };
    const showFolder = async name => {
      const visible = await openFolder(name);
      await hideFolder();
      return visible;
    };
    const folder = await showFolder();
    check("a folder gets the short context menu",
      folder.join(" ") === "context_zenFolderRename --- context_zenFolderUnloadAll context_zenFolderNewSubfolder --- context_zenChangeFolderSpace context_zenFolderToSpace --- context_zenFolderDelete",
      folder);
    Services.prefs.setBoolPref("myzen.tabs.short-context-menu", false);
    try {
      const fullFolder = await showFolder();
      check("the short folder menu can be turned off",
        fullFolder.includes("context_zenFolderRename") && fullFolder.includes("context_zenFolderUnpack"), fullFolder);
    } finally {
      Services.prefs.clearUserPref("myzen.tabs.short-context-menu");
    }
    const sidebarMenu = main.document.getElementById("toolbar-context-menu");
    const showSidebar = async () => {
      // A right-click on the tab strip, without the mouse.
      const strip = main.document.getElementById("tabbrowser-tabs");
      const click = new main.MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
      strip.addEventListener("contextmenu", event => event.preventDefault(), { once: true });
      strip.dispatchEvent(click);
      const shown = new Promise(resolve => sidebarMenu.addEventListener("popupshown", resolve, { once: true }));
      sidebarMenu.openPopupAtScreen(main.screenX + 40, main.screenY + 300, true, click);
      await shown;
      const visible = [...sidebarMenu.children].filter(node => !node.hidden)
        .map(node => node.localName === "menuseparator" ? "---" : node.id);
      const hidden = new Promise(resolve => sidebarMenu.addEventListener("popuphidden", resolve, { once: true }));
      sidebarMenu.hidePopup();
      await hidden;
      return visible;
    };
    const sidebar = await showSidebar();
    check("the sidebar gets the short context menu",
      sidebar.includes("toolbar-context-openANewTab") && sidebar.includes("zen-context-menu-new-folder-toolbar") &&
      !sidebar.some(id => /live-folder|reloadSelected|bookmarkSelected|selectAllTabs|undoCloseTab|tabs-right/.test(id)) && tidy(sidebar),
      sidebar);
    Services.prefs.setBoolPref("myzen.tabs.short-context-menu", false);
    try {
      const fullSidebar = await showSidebar();
      check("the short sidebar menu can be turned off",
        fullSidebar.includes("toolbar-context-reloadSelectedTab") && fullSidebar.includes("zen-panel-ui-live-folder-create") && fullSidebar.includes("toolbar-context-undoCloseTab") &&
        fullSidebar.includes("zen-toolbar-context-tabs-right"), fullSidebar);
    } finally {
      Services.prefs.clearUserPref("myzen.tabs.short-context-menu");
    }
    main.gBrowser.clearMultiSelectedTabs();
    const ungroup = main.document.getElementById("context_ungroupTab");
    const tabFolder = main.gZenFolders.createFolder([first], { label: "Menu folder" });
    const onFolder = await openFolder(tabFolder.labelElement);
    folderMenu.activateItem(main.document.getElementById("context_zenFolderRename"));
    await wait(() => folderMenu.state === "closed", "folder menu closed");
    await wait(() => main.document.getElementById("tab-label-input")?.previousElementSibling === tabFolder.labelElement,
      "folder name ready to edit");
    const nameField = main.document.getElementById("tab-label-input");
    nameField.value = "Renamed folder";
    nameField.dispatchEvent(new main.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await wait(() => tabFolder.label === "Renamed folder", "folder renamed");
    check("Rename Folder renames the folder in place",
      onFolder[0] === "context_zenFolderRename" && tabFolder.label === "Renamed folder" &&
      !main.document.getElementById("tab-label-input"),
      { onFolder, label: tabFolder.label });
    Services.prefs.setBoolPref("zen.view.sidebar-expanded", false);
    try {
      await wait(() => !main.document.documentElement.hasAttribute("zen-sidebar-expanded"), "sidebar collapsed");
      const collapsed = await showFolder(tabFolder.labelElement);
      check("a collapsed sidebar leaves Rename Folder out of the folder menu",
        !collapsed.includes("context_zenFolderRename") && collapsed.includes("context_zenFolderDelete") && tidy(collapsed),
        collapsed);
      tabFolder.labelElement.dispatchEvent(new main.MouseEvent("dblclick", { bubbles: true, button: 0 }));
      check("a collapsed sidebar doesn't rename a folder on a double click",
        !main.document.getElementById("tab-label-input"));
    } finally {
      Services.prefs.clearUserPref("zen.view.sidebar-expanded");
    }
    await wait(() => main.document.documentElement.hasAttribute("zen-sidebar-expanded"), "sidebar expanded");
    // A real double click, so Zen's own clicks open and close the folder too.
    for (const startCollapsed of [false, true]) {
      tabFolder.collapsed = startCollapsed;
      await new Promise(resolve => main.setTimeout(resolve, 500));
      const toggles = [];
      const onToggle = event => { if (event.target === tabFolder) toggles.push(event.type); };
      for (const type of ["TabGroupCollapse", "TabGroupExpand"]) main.addEventListener(type, onToggle);
      const box = tabFolder.labelElement.getBoundingClientRect();
      const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
      for (const clickCount of [1, 2]) {
        for (const type of ["mousedown", "mouseup"]) main.synthesizeMouseEvent(type, x, y, { button: 0, clickCount });
      }
      for (const type of ["TabGroupCollapse", "TabGroupExpand"]) main.removeEventListener(type, onToggle);
      await wait(() => main.document.getElementById("tab-label-input")?.previousElementSibling === tabFolder.labelElement,
        "folder name ready to edit after a double click");
      const doubleField = main.document.getElementById("tab-label-input");
      const state = startCollapsed ? "closed" : "open";
      const name = `Double-clicked ${state} folder`;
      doubleField.value = name;
      doubleField.dispatchEvent(new main.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await wait(() => tabFolder.label === name, "folder renamed by a double click");
      check(`double-clicking a folder's name renames it and leaves it ${state}`,
        tabFolder.collapsed === startCollapsed && toggles.length === 2 && !main.document.getElementById("tab-label-input"),
        { collapsed: tabFolder.collapsed, toggles, label: tabFolder.label });
    }
    tabFolder.collapsed = false;
    // Zen turns Firefox's tab groups off by default, which hides this item.
    Services.prefs.setBoolPref("browser.tabs.groups.enabled", true);
    try {
      const inFolder = await show([first]);
      check("a tab in a folder offers Remove from Folder",
        inFolder.includes("context_ungroupTab") && !inFolder.includes("context_moveTabToGroup") &&
        !inFolder.includes("context_moveTabToNewGroup") && ungroup.getAttribute("label") === "Remove from Folder",
        { inFolder, label: ungroup.getAttribute("label") });
      await hide();
    } finally {
      Services.prefs.clearUserPref("browser.tabs.groups.enabled");
    }
    tabFolder.delete();
    for (const tab of [first, second]) if (tab.isConnected) main.gBrowser.removeTab(tab);

    const third = main.gBrowser.addTrustedTab(url("multi-menu-third"));
    const fourth = main.gBrowser.addTrustedTab(url("multi-menu-fourth"));
    await Promise.all([loaded(third, url("multi-menu-third")), loaded(fourth, url("multi-menu-fourth"))]);
    main.gZenPinnedTabManager.addToEssentials(third);
    await wait(() => third.hasAttribute("zen-essential"), "tab added to Essentials");
    const withEssential = await show([third, fourth]);
    await hide();
    check("a selection with an Essential gets no new folder item",
      !withEssential.includes("context_myZenNewFolder") && tidy(withEssential), withEssential);
    main.gZenPinnedTabManager.removeEssentials(third);
    await wait(() => !third.hasAttribute("zen-essential") && !third.pinned, "tab out of Essentials");

    await show([fourth, third]);
    const space = main.gZenWorkspaces.activeWorkspace;
    menu.activateItem(main.document.getElementById("context_myZenNewFolder"));
    await wait(() => third.group?.isZenFolder && third.group === fourth.group, "selected tabs in a new folder");
    const newFolder = third.group;
    await wait(() => menu.state === "closed", "tab menu closed");
    const rename = main.document.getElementById("tab-label-input");
    check("the new folder item puts the selected tabs in a new folder in the space",
      newFolder !== tabFolder && newFolder.tabs.includes(third) && newFolder.tabs.includes(fourth) &&
      third.pinned && fourth.pinned && newFolder.getAttribute("zen-workspace-id") === space &&
      newFolder.parentElement === main.gZenWorkspaces.pinnedTabsContainer,
      { tabs: newFolder.tabs.length, space: newFolder.getAttribute("zen-workspace-id"), expected: space });
    check("the new folder starts with its name ready to edit", rename?.closest("zen-folder") === newFolder,
      rename?.parentElement?.localName ?? "no rename field");
    rename?.dispatchEvent(new main.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await newFolder.delete();
    for (const tab of [third, fourth]) if (tab.isConnected) main.gBrowser.removeTab(tab);
  });

  await scenario("move a tab to another space", async () => {
    const spaces = main.gZenWorkspaces;
    const menu = main.document.getElementById("tabContextMenu");
    const moveItem = main.document.getElementById("context_moveTabOptions");
    const movePopup = main.document.getElementById("moveTabOptionsMenu");
    const loaded = (tab, link) => wait(() => tab.linkedBrowser.browsingContext?.currentWindowGlobal?.documentURI?.spec === link, `${link} loaded`);
    const openMenu = async () => {
      main.gBrowser.clearMultiSelectedTabs();
      const shown = new Promise(resolve => menu.addEventListener("popupshown", resolve, { once: true }));
      menu.openPopup(tab, "after_start");
      await Promise.race([shown, sleep(3000)]);
      if (menu.state !== "open") throw new Error(`tab menu didn't open: ${menu.state}`);
      await sleep(300);
    };
    const closeMenu = async () => {
      if (menu.state === "closed") return;
      menu.hidePopup();
      await wait(() => menu.state === "closed", "tab menu closed", 3000);
    };
    // A failure in an earlier scenario can leave the menu open.
    await closeMenu();
    const lone = await spaces.createAndSaveWorkspace("Lone");
    const tab = main.gBrowser.addTrustedTab(url("lone-tab"));
    try {
      await wait(() => spaces.activeWorkspace === lone.uuid, "new space shown");
      main.gBrowser.selectedTab = tab;
      await loaded(tab, url("lone-tab"));
      await openMenu();
      check("a space's only tab offers Move Tab", !moveItem.hidden && !moveItem.disabled,
        { hidden: moveItem.hidden, disabled: moveItem.disabled });
      const subShown = new Promise(resolve => movePopup.addEventListener("popupshown", resolve, { once: true }));
      moveItem.openMenu(true);
      await Promise.race([subShown, sleep(3000)]);
      const spaceMenus = [...movePopup.children].filter(node => node.localName === "menu" && !node.hidden);
      const labels = spaceMenus.map(node => node.getAttribute("label"));
      check("Move Tab lists every space", labels.length === spaces.getWorkspaces().length &&
        spaces.getWorkspaces().every(space => labels.some(label => label?.endsWith(space.name))), labels);
      const unpinned = spaceMenus.find(node => node.getAttribute("label")?.endsWith(firstSpace.name))
        ?.querySelector('[data-l10n-id="zen-move-tab-unpinned"]');
      if (!unpinned) throw new Error(`no Unpinned item for ${firstSpace.name} in ${JSON.stringify(labels)}`);
      unpinned.doCommand();
      await wait(() => tab.getAttribute("zen-workspace-id") === firstSpace.uuid && spaces.activeWorkspace === firstSpace.uuid,
        "tab moved to the first space");
      check("picking a space in Move Tab moves a space's only tab there",
        tab.getAttribute("zen-workspace-id") === firstSpace.uuid && !tab.pinned, tab.getAttribute("zen-workspace-id"));
      check("the window follows the tab to its new space",
        spaces.activeWorkspace === firstSpace.uuid && main.gBrowser.selectedTab === tab);
      await closeMenu();
    } finally {
      if (tab.isConnected) main.gBrowser.removeTab(tab);
      if (spaces.activeWorkspace !== firstSpace.uuid) await spaces.changeWorkspace(firstSpace);
      await Promise.race([spaces.removeWorkspace(lone.uuid), sleep(3000)]);
    }
  });

  await scenario("duplicate tab shortcut", async () => {
    const { CustomKeys, ZenKeyboardShortcuts } = mods;
    const loaded = (tab, link) => wait(() => tab.linkedBrowser.browsingContext?.currentWindowGlobal?.documentURI?.spec === link, `${link} loaded`);
    check("⌘⇧K is bound to Duplicate Tab", keyBinding(main, "zen-duplicate-tab") === "accel,shift+K", keyBinding(main, "zen-duplicate-tab"));
    check("Close All Unpinned Tabs gives up ⌘⇧K", keyBinding(main, "zen-close-all-unpinned-tabs") === "+", keyBinding(main, "zen-close-all-unpinned-tabs"));
    const shown = ZenKeyboardShortcuts.getShortcutDisplayFromCommand(main, "Browser:DuplicateTab");
    check("the ⌘T palette shows ⌘⇧K for Duplicate Tab", /⇧.*⌘.*K|⌘.*⇧.*K/.test(shown ?? ""), shown);

    const other = main.gBrowser.addTrustedTab(url("duplicate-other"));
    const tab = main.gBrowser.addTrustedTab(url("duplicate-me"));
    main.gBrowser.selectedTab = tab;
    await Promise.all([loaded(other, url("duplicate-other")), loaded(tab, url("duplicate-me"))]);
    pressCommandShiftK(main);
    await wait(() => main.gBrowser.selectedTab !== tab, "duplicate selected");
    const copy = main.gBrowser.selectedTab;
    await loaded(copy, url("duplicate-me"));
    check("⌘⇧K duplicates the selected tab and selects the copy",
      copy !== tab && tab.isConnected && copy.linkedBrowser.currentURI.spec === url("duplicate-me"),
      copy.linkedBrowser.currentURI.spec);
    check("⌘⇧K leaves the other unpinned tabs open", other.isConnected && !other.closing);

    // Like a site's ⌘K search box, which catches ⌘⇧K too.
    const greedy = main.gBrowser.addTrustedTab(`data:text/html,${encodeURIComponent(
      `<title>greedy</title><script>addEventListener("keydown", e => { if (e.metaKey && e.key.toLowerCase() === "k") e.preventDefault(); }, true)</script>`)}`);
    main.gBrowser.selectedTab = greedy;
    await wait(() => greedy.linkedBrowser.browsingContext?.currentWindowGlobal?.documentTitle === "greedy", "greedy page loaded");
    greedy.linkedBrowser.focus();
    pressCommandShiftK(main);
    await wait(() => main.gBrowser.selectedTab !== greedy, "duplicate of a page that catches ⌘K");
    const greedyCopy = main.gBrowser.selectedTab;
    check("a page that catches ⌘K can't stop ⌘⇧K", greedyCopy !== greedy &&
      main.document.getElementById("zen-duplicate-tab").getAttribute("reserved") === "true");
    for (const t of [greedy, greedyCopy]) if (t.isConnected) main.gBrowser.removeTab(t);
    main.gBrowser.selectedTab = tab;

    const win = await openLittle(url("duplicate-little"));
    win.focus();
    pressCommandShiftK(win);
    await wait(() => win.gBrowser.tabs.length === 2 &&
      win.gBrowser.tabs.every(t => t.linkedBrowser.currentURI.spec === url("duplicate-little")), "duplicate in the little window");
    check("⌘⇧K in a little window duplicates the page there",
      win.gBrowser.tabs.length === 2 && win.gBrowser.selectedTab !== win.gBrowser.tabs[0] &&
      win.gBrowser.tabs.every(t => t.linkedBrowser.currentURI.spec === url("duplicate-little")) &&
      !tabFor(main, url("duplicate-little")),
      win.gBrowser.tabs.map(t => t.linkedBrowser.currentURI.spec));
    win.close();
    await wait(() => win.closed, "little window closed");
    main.focus();

    Services.prefs.setBoolPref("myzen.tabs.duplicate-shortcut", false);
    try {
      const plain = main.OpenBrowserWindow();
      await wait(() => plain.gBrowserInit?.delayedStartupFinished, "window without the shortcut ready");
      check("with the pref off, new windows keep Zen's keys",
        keyBinding(plain, "zen-duplicate-tab") === "+" && keyBinding(plain, "zen-close-all-unpinned-tabs") === "accel,shift+K",
        [keyBinding(plain, "zen-duplicate-tab"), keyBinding(plain, "zen-close-all-unpinned-tabs")]);
      plain.close();
      await wait(() => plain.closed, "window without the shortcut closed");
    } finally {
      Services.prefs.clearUserPref("myzen.tabs.duplicate-shortcut");
    }

    // Phase two checks that this survives a restart, then resets it.
    CustomKeys.changeKey("zen-duplicate-tab", { modifiers: "accel,shift", key: "J" });
    check("about:keyboard can rebind Duplicate Tab", keyBinding(main, "zen-duplicate-tab") === "accel,shift+J", keyBinding(main, "zen-duplicate-tab"));
    check("about:keyboard shows ⌘⇧K as Duplicate Tab's default",
      JSON.stringify(CustomKeys.getDefaultKey("zen-duplicate-tab")) === JSON.stringify({ modifiers: "accel,shift", key: "K" }),
      CustomKeys.getDefaultKey("zen-duplicate-tab"));
    const rebound = main.OpenBrowserWindow();
    await wait(() => rebound.gBrowserInit?.delayedStartupFinished && keyBinding(rebound, "zen-duplicate-tab") === "accel,shift+J", "new window takes the about:keyboard binding");
    check("a new window keeps the about:keyboard binding", keyBinding(rebound, "zen-duplicate-tab") === "accel,shift+J", keyBinding(rebound, "zen-duplicate-tab"));
    rebound.close();
    await wait(() => rebound.closed, "rebound window closed");
    for (const t of [tab, copy, other]) if (t.isConnected) main.gBrowser.removeTab(t);
    main.focus();
  });

  await scenario("bookmarks sidebar shortcut", async () => {
    const { CustomKeys } = mods;
    const id = "viewBookmarksSidebarKb";
    const bookmarksOpen = w => w.SidebarController.isOpen && w.SidebarController.currentID === "viewBookmarksSidebar";
    check("⌘B has no key", keyBinding(main, id) === "+" && !main.document.getElementById(id).hasAttribute("data-l10n-id"),
      keyBinding(main, id));
    main.focus();
    pressCommandB(main);
    await sleep(1000);
    check("⌘B leaves the bookmarks sidebar closed", !bookmarksOpen(main), main.SidebarController.currentID);

    const win = await openLittle(url("bookmarks-little"));
    check("⌘B has no key in a little window", keyBinding(win, id) === "+", keyBinding(win, id));
    win.close();
    await wait(() => win.closed, "little window closed");
    main.focus();

    Services.prefs.setBoolPref("myzen.bookmarks.unbind-sidebar-shortcut", false);
    try {
      const plain = main.OpenBrowserWindow();
      await wait(() => plain.gBrowserInit?.delayedStartupFinished && keyBinding(plain, id).toLowerCase() === "accel+b", "window with ⌘B ready");
      check("with the pref off, new windows keep ⌘B", keyBinding(plain, id).toLowerCase() === "accel+b", keyBinding(plain, id));
      plain.focus();
      await wait(() => Services.focus.activeWindow === plain, "window with ⌘B focused");
      pressCommandB(plain);
      await wait(() => bookmarksOpen(plain), "⌘B opens the bookmarks sidebar with the pref off");
      check("with the pref off, ⌘B still opens the bookmarks sidebar", bookmarksOpen(plain), plain.SidebarController.currentID);
      plain.close();
      await wait(() => plain.closed, "window with ⌘B closed");
    } finally {
      Services.prefs.clearUserPref("myzen.bookmarks.unbind-sidebar-shortcut");
    }
    main.focus();

    CustomKeys.changeKey(id, { modifiers: "accel,alt", key: "B" });
    check("about:keyboard can give the bookmarks sidebar a key", keyBinding(main, id) === "accel,alt+B", keyBinding(main, id));
    check("about:keyboard shows no default key for the bookmarks sidebar",
      JSON.stringify(CustomKeys.getDefaultKey(id)) === "{}", CustomKeys.getDefaultKey(id));
    CustomKeys.resetKey(id);
    check("Reset in about:keyboard leaves the bookmarks sidebar without a key", keyBinding(main, id) === "+", keyBinding(main, id));
  });

  await scenario("routed space", async () => {
    const identity = ContextualIdentityService.create("my-zen test", "fingerprint", "blue");
    const routed = await main.gZenWorkspaces.createAndSaveWorkspace("Routed");
    routed.containerTabId = identity.userContextId;
    await main.gZenWorkspaces.saveWorkspace(routed);
    await main.gZenWorkspaces.changeWorkspace(firstSpace);
    manager.setDefaultExternalRoute(routed.uuid);

    const win = await openLittle(url("routed"));
    const browser = win.gBrowser.selectedBrowser;
    const idBefore = documentId(browser);
    check("little window uses the routed space's container", win.gBrowser.selectedTab.userContextId === identity.userContextId, win.gBrowser.selectedTab.userContextId);
    check("routing doesn't switch the active space yet", main.gZenWorkspaces.activeWorkspace === firstSpace.uuid);

    check("routed little window has one tab", win.gBrowser.tabs.length === 1, urlsIn(win));

    pressCommandO(win);
    await wait(() => tabFor(main, url("routed")), "routed tab in main");
    await wait(() => win.closed, "routed little window closed");
    check("routed promote closes the little window", win.closed, urlsIn(win));
    const adopted = tabFor(main, url("routed"));
    await wait(() => main.gZenWorkspaces.activeWorkspace === routed.uuid, "main shows routed space");
    check("promoted tab lands in the routed space", adopted?.getAttribute("zen-workspace-id") === routed.uuid, adopted?.getAttribute("zen-workspace-id"));
    check("main window switches to the routed space", main.gZenWorkspaces.activeWorkspace === routed.uuid);
    check("routed promote keeps the container", adopted?.userContextId === identity.userContextId, adopted?.userContextId);
    check("routed promote doesn't reload", documentId(adopted?.linkedBrowser) === idBefore);
    check("routed promote selects the tab", main.gBrowser.selectedTab === adopted);

    manager.setDefaultExternalRoute(ROUTE_DEFAULT);
    await main.gZenWorkspaces.changeWorkspace(firstSpace);
    await IOUtils.writeJSON(resultPath("routed.json"), { space: routed.uuid, container: identity.userContextId });
  });

  await scenario("open in a chosen space", async () => {
    const spaces = main.gZenWorkspaces;
    const chosen = await spaces.createAndSaveWorkspace("Chosen");
    await spaces.changeWorkspace(firstSpace);
    const inMain = link => spaces.allStoredTabs.find(tab => tab.linkedBrowser.currentURI.spec === link);
    const spaceOf = tab => tab?.getAttribute("zen-workspace-id");

    const win = await openLittle(url("chosen-space"));
    const doc = win.document;
    const button = doc.getElementById("my-zen-promote");
    const menu = doc.getElementById("my-zen-space-menu");
    const box = button.getBoundingClientRect();
    const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];

    button.dispatchEvent(new win.MouseEvent("mouseover", { bubbles: true }));
    const tooltip = button.getAttribute("tooltiptext");
    check("the promote tooltip names the space ⌘O uses and how to choose another",
      tooltip === `Open in ${firstSpace.name} (⌘O)\nRight-click or hold to choose a space`, tooltip);

    const shown = new Promise(resolve => menu.addEventListener("popupshown", resolve, { once: true }));
    win.synthesizeMouseEvent("contextmenu", x, y, { button: 2 });
    await Promise.race([shown, sleep(3000)]);
    check("right-clicking the promote button opens the space menu", menu.state === "open", menu.state);
    const items = () => [...menu.children];
    const ids = items().map(item => item.getAttribute("zen-workspace-id"));
    check("the space menu lists every space, in sidebar order",
      ids.join() === spaces.getWorkspaces().map(space => space.uuid).join(), ids);
    check("the space menu names spaces the way Zen does", items().at(-1)?.getAttribute("label") === "Chosen",
      items().map(item => item.getAttribute("label")));
    const checked = items().filter(item => item.getAttribute("checked") === "true").map(item => item.getAttribute("zen-workspace-id"));
    check("the space ⌘O uses is checked", checked.join() === firstSpace.uuid, checked);
    menu.hidePopup();
    await wait(() => menu.state === "closed", "space menu closed");

    win.synthesizeMouseEvent("mousedown", x, y, { button: 0, clickCount: 1 });
    await wait(() => menu.state === "open", "space menu opened by holding the button", 3000);
    win.synthesizeMouseEvent("mouseup", x, y, { button: 0, clickCount: 1 });
    await sleep(500);
    check("holding the promote button opens the space menu", menu.state === "open", menu.state);
    check("releasing the hold doesn't promote", !win.closed && !inMain(url("chosen-space")));

    const idBefore = documentId(win.gBrowser.selectedBrowser);
    menu.activateItem(items().find(item => item.getAttribute("zen-workspace-id") === chosen.uuid));
    await wait(() => win.closed && inMain(url("chosen-space")), "page promoted into the chosen space");
    const adopted = inMain(url("chosen-space"));
    check("choosing a space promotes the page into it", spaceOf(adopted) === chosen.uuid, spaceOf(adopted));
    await wait(() => spaces.activeWorkspace === chosen.uuid, "main shows the chosen space");
    check("the main window switches to the chosen space", spaces.activeWorkspace === chosen.uuid);
    check("the promoted page is selected there", main.gBrowser.selectedTab === adopted);
    check("promoting into a chosen space doesn't reload", documentId(adopted?.linkedBrowser) === idBefore);

    // The palette offers the same choice, as Zen's "Focus on" a space does.
    await spaces.changeWorkspace(firstSpace);
    const paletteWin = await openLittle(url("palette-space"));
    const bar = paletteWin.gURLBar;
    const shownSpaces = async (mode, text) => {
      bar.searchMode = mode ? { source: mods.UrlbarShared.RESULT_SOURCE[mode] } : null;
      await bar.search(text);
      await bar.lastQueryContextPromise;
      return bar.view.visibleResults.filter(result => result.commandId?.startsWith("myzen:open-in-space-"));
    };
    const listed = (await shownSpaces("WORKSPACES", "")).map(result => result.payload.prettyName);
    check("the palette's spaces mode lists every space to open the page in",
      listed.join() === spaces.getWorkspaces().map(space => space.name).join(), listed);
    const typed = await shownSpaces(null, "chosen");
    check("typing a space's name offers to open the page there",
      typed.length === 1 && typed[0].payload.title === "Open in" && typed[0].payload.prettyName === "Chosen",
      typed.map(result => [result.payload.title, result.payload.prettyName]));
    const others = await shownSpaces(null, "pen");
    check("other text doesn't offer spaces", others.length === 0, others.map(result => result.payload.prettyName));
    await shownSpaces(null, "chosen");
    const index = bar.view.visibleResults.findIndex(result => result.commandId === `myzen:open-in-space-${chosen.uuid}`);
    if (index < 0) {
      throw new Error("Open in Chosen is missing from the rendered results");
    }
    bar.view.selectedRowIndex = index;
    pressEnter(paletteWin);
    await wait(() => paletteWin.closed && inMain(url("palette-space")), "palette promoted the page");
    check("picking Open in from the palette promotes into that space",
      spaceOf(inMain(url("palette-space"))) === chosen.uuid, spaceOf(inMain(url("palette-space"))));

    await spaces.changeWorkspace(firstSpace);
    for (const link of [url("chosen-space"), url("palette-space")]) {
      if (inMain(link)) main.gBrowser.removeTab(inMain(link));
    }
  });

  await scenario("palette opens", async () => {
    const win = await openLittle(url("palette"));
    const tabsBefore = urlsIn(main).length;
    check("the address bar is editable", !win.gURLBar.readOnly);
    runCommand(win, "cmd_newNavigatorTab");
    await wait(() => win.gURLBar.view.isOpen, "palette opened");
    check("command-T opens the palette", win.gURLBar.view.isOpen && win.gURLBar.focused, { open: win.gURLBar.view.isOpen, focused: win.gURLBar.focused });
    check("command-T opens no tab", win.gBrowser.tabs.length === 1 && urlsIn(main).length === tabsBefore);
    check("the palette starts empty", win.gURLBar.value === "", win.gURLBar.value);
    check("the first available result is automatically selected", win.gURLBar.view.selectedRowIndex === 0, win.gURLBar.view.selectedRowIndex);

    runCommand(win, "cmd_newNavigatorTab");
    await wait(() => !win.gURLBar.view.isOpen, "palette closed");
    check("command-T again closes the palette", !win.gURLBar.view.isOpen);
    await wait(() => win.gURLBar.value.includes("example.com"), "address restored");
    check("closing the palette restores the address", win.gURLBar.value.includes("example.com"), win.gURLBar.value);
    win.close();
    await wait(() => win.closed, "palette window closed");
  });

  await scenario("previous tabs in both windows", async () => {
    const verify = async (win, label) => {
      const restore = win.gBrowser.selectedTab;
      const first = win.gBrowser.addTrustedTab(url(`${label}-first`));
      const second = win.gBrowser.addTrustedTab(url(`${label}-second`));
      let typedTab;
      let duplicate;
      try {
        win.gBrowser.selectedTab = first;
        await wait(() => documentId(first.linkedBrowser) && first.linkedBrowser.browsingContext.currentWindowGlobal?.documentURI?.spec === url(`${label}-first`), `${label} first page committed`);
        win.gBrowser.selectedTab = second;
        await wait(() => second.linkedBrowser.browsingContext.currentWindowGlobal?.documentURI?.spec === url(`${label}-second`), `${label} second page committed`);
        first.zenStaticLabel = "Pinned tab fixture";
        await save();
        const firstDocument = documentId(first.linkedBrowser);
        const count = win.gBrowser.tabs.length;
        runCommand(win, "cmd_newNavigatorTab");
        const selected = await wait(() => win.gURLBar.view.visibleResults[0]?.commandId === "myzen:previous-tab" && win.gURLBar.view.selectedRowIndex === 0, `${label} previous tab selected`, 5000);
        await IOUtils.writeJSON(resultPath(`previous-${label}.json`), {
          url: win.gBrowser.currentURI.spec, open: win.gURLBar.view.isOpen,
          active: win.gURLBar.hasAttribute("zen-newtab"), selected: win.gURLBar.view.selectedRowIndex,
          results: win.gURLBar.view.visibleResults.map(r => ({ command: r.commandId, title: r.payload.title })),
          firstPresent: win.gBrowser.tabs.includes(first), secondPresent: win.gBrowser.tabs.includes(second),
        });
        check(`${label}: previous tab is first and selected`, win.gURLBar.view.visibleResults[0]?.commandId === "myzen:previous-tab" && win.gURLBar.view.selectedRowIndex === 0);
        check(`${label}: the pinned previous tab is the only tab-switch result`, win.gURLBar.view.visibleResults.filter(r => r.type === mods.UrlbarShared.RESULT_TYPE.TAB_SWITCH).length === 1);
        check(`${label}: selection keeps the input empty`, win.gURLBar.value === "", win.gURLBar.value);
        const result = win.gURLBar.view.visibleResults[0];
        const row = [...win.gURLBar.panel.querySelectorAll(".urlbarView-row")].find(row => row.result === result);
        check(`${label}: previous tab uses the native tab-switch row`, result.type === mods.UrlbarShared.RESULT_TYPE.TAB_SWITCH && row?.getAttribute("type") === "switchtab");
        check(`${label}: native row shows the page title and favicon`, result.payload.title === first.linkedBrowser.contentTitle && !!row?.querySelector(".urlbarView-title") && !!row?.querySelector(".urlbarView-favicon"));
        check(`${label}: native row includes the standard Switch to Tab action`, !!row?.querySelector(".urlbarView-switchToTab"));
        check(`${label}: native row includes Zen's switch arrow`, win.getComputedStyle(row.querySelector(".urlbarView-switchToTab"), "::after").content === '\"\"');
        await IOUtils.writeJSON(resultPath(`previous-native-row-${label}.json`), { html: row.outerHTML, actionArrow: win.getComputedStyle(row.querySelector(".urlbarView-switchToTab"), "::after").content });
        await snapshot(win, resultPath(`previous-native-${label}.png`));
        await save();
        if (!selected) return;
        if (VISIBLE) win.windowUtils.sendNativeKeyEvent(0, 36, 0, "\r", "\r");
        else pressEnter(win);
        await wait(() => win.gBrowser.selectedTab === first && !win.gURLBar.hasAttribute("zen-newtab"), `${label} switched to previous tab`);
        check(`${label}: Enter switches without loading or creating a tab`, win.gBrowser.selectedTab === first && documentId(first.linkedBrowser) === firstDocument && win.gBrowser.tabs.length === count);

        const secondDocument = documentId(second.linkedBrowser);
        runCommand(win, "cmd_newNavigatorTab");
        await wait(() => win.gURLBar.view.visibleResults[0]?.payload.url === url(`${label}-second`), `${label} mouse target ready`);
        const mouseResult = win.gURLBar.view.visibleResults[0];
        const mouseRow = [...win.gURLBar.panel.querySelectorAll(".urlbarView-row")].find(row => row.result === mouseResult);
        const mouseTarget = mouseRow.querySelector(".urlbarView-row-inner");
        for (const type of ["mousedown", "mouseup"]) mouseTarget.dispatchEvent(new win.MouseEvent(type, { button: 0, bubbles: true, cancelable: true }));
        await wait(() => win.gBrowser.selectedTab === second && !win.gURLBar.hasAttribute("zen-newtab"), `${label} mouse switched tab`);
        check(`${label}: clicking the native row switches without reloading`, win.gBrowser.selectedTab === second && documentId(second.linkedBrowser) === secondDocument && win.gBrowser.tabs.length === count);

        duplicate = win.gBrowser.addTrustedTab(url(`${label}-first`));
        win.gBrowser.selectedTab = duplicate;
        await wait(() => duplicate.linkedBrowser.browsingContext.currentWindowGlobal?.documentURI?.spec === url(`${label}-first`), `${label} duplicate page committed`);
        const duplicateDocument = documentId(duplicate.linkedBrowser);
        win.gBrowser.selectedTab = second;
        runCommand(win, "cmd_newNavigatorTab");
        await wait(() => win.gURLBar.view.visibleResults[0]?.commandId === "myzen:previous-tab" && win.gURLBar.view.visibleResults[0]?.payload.url === url(`${label}-first`) && win.gURLBar.view.selectedRowIndex === 0, `${label} duplicate previous tab ready`);
        pressEnter(win);
        await wait(() => win.gBrowser.selectedTab === duplicate && !win.gURLBar.hasAttribute("zen-newtab"), `${label} exact duplicate tab selected`);
        await IOUtils.writeJSON(resultPath(`previous-duplicate-${label}.json`), { expected: duplicate.id, first: first.id, selected: win.gBrowser.selectedTab.id, uri: win.gBrowser.currentURI.spec, palette: win.gURLBar.hasAttribute("zen-newtab") });
        check(`${label}: identical URLs still switch to the exact previous tab`, win.gBrowser.selectedTab === duplicate && documentId(duplicate.linkedBrowser) === duplicateDocument);
        win.gBrowser.selectedTab = second;
        win.gBrowser.removeTab(duplicate, { animate: false });
        duplicate = null;

        runCommand(win, "cmd_newNavigatorTab");
        await wait(() => win.gURLBar.view.selectedRowIndex === 0, `${label} reopened with a selection`);
        if (VISIBLE) {
          win.windowUtils.sendNativeKeyEvent(0, 12, 0, "q", "q");
          await wait(() => win.gURLBar.value === "q", `${label} native typing reached the input`);
        } else typeCharacter(win, "q");
        await win.gURLBar.lastQueryContextPromise;
        check(`${label}: typing returns to the input`, win.gURLBar.focused && win.gURLBar.value === "q" && win.gURLBar.view.selectedRowIndex === -1, { value: win.gURLBar.value, selected: win.gURLBar.view.selectedRowIndex });
        check(`${label}: typing hides the pinned previous-tab option`, !win.gURLBar.view.visibleResults.some(result => result.commandId === "myzen:previous-tab"));
        if (VISIBLE) {
          win.windowUtils.sendNativeKeyEvent(0, 125, 0, "", "");
          await wait(() => win.gURLBar.view.selectedRowIndex >= 0, `${label} native arrow selected a result`);
          win.windowUtils.sendNativeKeyEvent(0, 6, 0, "z", "z");
          await wait(() => win.gURLBar.value === "qz", `${label} native typing resumed the draft`);
        } else {
          win.gURLBar.inputField.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowDown", keyCode: 40, bubbles: true, cancelable: true }));
          typeCharacter(win, "z");
        }
        await win.gURLBar.lastQueryContextPromise;
        check(`${label}: typing after row navigation preserves the draft`, win.gURLBar.value === "qz" && win.gURLBar.view.selectedRowIndex === -1, win.gURLBar.value);
        check(`${label}: row navigation keeps the pinned option hidden while typing`, !win.gURLBar.view.visibleResults.some(result => result.commandId === "myzen:previous-tab"));
        await win.gURLBar.search("");
        await win.gURLBar.lastQueryContextPromise;
        await wait(() => win.gURLBar.view.visibleResults[0]?.commandId === "myzen:previous-tab", `${label} previous tab restored after clearing`);
        check(`${label}: clearing the input restores the pinned previous-tab option`, win.gURLBar.value === "" && win.gURLBar.view.visibleResults[0]?.commandId === "myzen:previous-tab");
        typeCharacter(win, " ");
        await win.gURLBar.lastQueryContextPromise;
        await wait(() => !win.gURLBar.view.visibleResults.some(result => result.commandId === "myzen:previous-tab"), `${label} whitespace hides previous tab`);
        check(`${label}: whitespace also hides the pinned option`, !win.gURLBar.view.visibleResults.some(result => result.commandId === "myzen:previous-tab"));
        const target = url(`${label}-typed`);
        await win.gURLBar.search(target);
        await win.gURLBar.lastQueryContextPromise;
        pressEnter(win);
        await wait(() => win.gBrowser.currentURI.spec === target, `${label} typed URL loaded`);
        typedTab = tabFor(win, target);
        check(`${label}: typed Enter uses the input instead of switching tabs`, win.gBrowser.currentURI.spec === target, win.gBrowser.currentURI.spec);
      } finally {
        win.gURLBar._zenHandleUrlbarClose?.();
        await wait(() => !win.gURLBar.hasAttribute("zen-newtab"), `${label} palette closed`);
        win.gBrowser.selectedTab = restore;
        for (const tab of new Set([first, second, typedTab, duplicate])) {
          if (tab && tab !== restore && win.gBrowser.tabs.includes(tab)) win.gBrowser.removeTab(tab);
        }
      }
    };
    await verify(main, "main");
    const win = await openLittle(url("previous-local"));
    const mainTabs = urlsIn(main).length;
    try {
      await verify(win, "little");
      check("previous-tab switching stays in the little window", urlsIn(main).length === mainTabs && !win.closed);
    } finally {
      win.close();
      await wait(() => win.closed, "previous-tab little window closed");
    }
  });

  await scenario("clipboard links in both palettes", async () => {
    const pref = "browser.urlbar.clipboard.featureGate";
    const hadPref = Services.prefs.prefHasUserValue(pref);
    const oldPref = Services.prefs.getBoolPref(pref, false);
    // Also exercise deduplication when Zen's optional native provider is on.
    Services.prefs.setBoolPref(pref, true);
    const verify = async (win, label) => {
      const restore = win.gBrowser.selectedTab;
      const readClipboard = win.readFromClipboard;
      const added = new Set();
      let copied = "";
      win.readFromClipboard = () => copied;
      const close = async () => {
        win.gURLBar._zenHandleUrlbarClose?.();
        await wait(() => !win.gURLBar.hasAttribute("zen-newtab"), `${label} clipboard palette closed`);
      };
      const open = async () => {
        // Async tab switching restores focus after the page has committed.
        // Let that finish before focusing the palette in this test.
        await wait(() => !win.gURLBar._gotTabSelect, `${label} tab-switch focus settled`);
        runCommand(win, "cmd_newNavigatorTab");
        await wait(() => win.gURLBar.view.isOpen, `${label} clipboard palette opened`);
        await win.gURLBar.lastQueryContextPromise;
      };
      const pinned = () => win.gURLBar.view.visibleResults.filter(r =>
        ["myzen:clipboard", "myzen:previous-tab"].includes(r.commandId));
      try {
        copied = url(`${label}-clipboard`);
        if (label === "little") {
          Services.prefs.setBoolPref(pref, false);
          await open();
          check("a single-page little window offers the clipboard link", pinned()[0]?.commandId === "myzen:clipboard" && !pinned().some(r => r.commandId === "myzen:previous-tab"));
          await close();
          Services.prefs.setBoolPref(pref, true);
        }
        const first = win.gBrowser.addTrustedTab(url(`${label}-clipboard-previous`));
        const second = win.gBrowser.addTrustedTab(url(`${label}-clipboard-current`));
        added.add(first); added.add(second);
        win.gBrowser.selectedTab = first;
        await wait(() => first.linkedBrowser.browsingContext.currentWindowGlobal?.documentURI?.spec === url(`${label}-clipboard-previous`), `${label} clipboard previous page loaded`);
        const firstDocument = documentId(first.linkedBrowser);
        win.gBrowser.selectedTab = second;
        await wait(() => second.linkedBrowser.browsingContext.currentWindowGlobal?.documentURI?.spec === url(`${label}-clipboard-current`) && !second.linkedBrowser.webProgress.isLoadingDocument, `${label} clipboard current page loaded`);

        await open();
        const result = win.gURLBar.view.visibleResults[0];
        const clipboardRow = [...win.gURLBar.panel.querySelectorAll(".urlbarView-row")].find(row => row.result === result);
        check(`${label}: clipboard link is first and previous tab is second`, pinned()[0]?.commandId === "myzen:clipboard" && win.gURLBar.view.visibleResults[1]?.commandId === "myzen:previous-tab");
        check(`${label}: clipboard results leave only one tab-switch row`, win.gURLBar.view.visibleResults.filter(r => r.type === mods.UrlbarShared.RESULT_TYPE.TAB_SWITCH).length === 1);
        check(`${label}: clipboard row is selected with an empty input`, win.gURLBar.view.selectedRowIndex === 0 && win.gURLBar.value === "");
        check(`${label}: clipboard uses Zen's native URL row`, result.type === mods.UrlbarShared.RESULT_TYPE.URL && result.providerName === "UrlbarProviderClipboard" && result.payload.url === copied && result.payload.icon.endsWith("clipboard.svg"));
        check(`${label}: native clipboard row shows its destination and action`, clipboardRow?.getAttribute("type") === "clipboard" && clipboardRow.querySelector(".urlbarView-title")?.textContent === copied && !!clipboardRow.querySelector(".urlbarView-action"));
        await snapshot(win, resultPath(`clipboard-${label}.png`));
        check(`${label}: native clipboard suggestions are not duplicated`, win.gURLBar.view.visibleResults.filter(r => r.providerName === "UrlbarProviderClipboard").length === 1);

        typeCharacter(win, "q");
        await win.gURLBar.lastQueryContextPromise;
        check(`${label}: typing hides both pinned options`, pinned().length === 0 && win.gURLBar.value === "q");
        await win.gURLBar.search("");
        await win.gURLBar.lastQueryContextPromise;
        check(`${label}: clearing restores clipboard first and previous tab second`, pinned()[0]?.commandId === "myzen:clipboard" && win.gURLBar.view.visibleResults[1]?.commandId === "myzen:previous-tab");
        typeCharacter(win, " ");
        await win.gURLBar.lastQueryContextPromise;
        check(`${label}: whitespace hides both pinned options`, pinned().length === 0);
        await close();
        Services.prefs.setBoolPref(pref, false);

        await open();
        win.gURLBar.inputField.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowDown", keyCode: 40, bubbles: true, cancelable: true }));
        await wait(() => win.gURLBar.view.selectedRowIndex === 1, `${label} previous tab selected in second row`);
        pressEnter(win);
        await wait(() => win.gBrowser.selectedTab === first && !win.gURLBar.hasAttribute("zen-newtab"), `${label} second row switched tab`);
        check(`${label}: second-row previous tab switches without reloading`, win.gBrowser.selectedTab === first && documentId(first.linkedBrowser) === firstDocument);

        await open();
        const shownLink = copied;
        copied = url(`${label}-clipboard-changed`);
        pressEnter(win);
        await wait(() => win.gBrowser.currentURI.spec === shownLink && !win.gURLBar.hasAttribute("zen-newtab"), `${label} clipboard Enter navigated`);
        added.add(win.gBrowser.selectedTab);
        check(`${label}: Enter opens the displayed clipboard link`, win.gBrowser.currentURI.spec === shownLink);

        await open();
        check(`${label}: reopening refreshes the clipboard link`, pinned()[0]?.payload.url === copied);
        const mouseResult = win.gURLBar.view.visibleResults[0];
        const row = [...win.gURLBar.panel.querySelectorAll(".urlbarView-row")].find(row => row.result === mouseResult);
        const target = row.querySelector(".urlbarView-row-inner");
        for (const type of ["mousedown", "mouseup"]) target.dispatchEvent(new win.MouseEvent(type, { button: 0, bubbles: true, cancelable: true }));
        await wait(() => win.gBrowser.currentURI.spec === copied && !win.gURLBar.hasAttribute("zen-newtab"), `${label} clipboard click navigated`);
        added.add(win.gBrowser.selectedTab);
        check(`${label}: clicking opens the clipboard link`, win.gBrowser.currentURI.spec === copied);

        for (const text of ["plain clipboard text", "javascript:alert(1)", "https://example.com/ https://example.org/"]) {
          copied = text;
          await open();
          check(`${label}: non-link clipboard content keeps previous tab first (${text.startsWith("javascript:") ? "script" : text.startsWith("https:") ? "multiple links" : "text"})`, !pinned().some(r => r.commandId === "myzen:clipboard") && pinned()[0]?.commandId === "myzen:previous-tab");
          await close();
        }
      } finally {
        await close();
        win.readFromClipboard = readClipboard;
        win.gBrowser.selectedTab = restore;
        for (const tab of added) if (tab !== restore && win.gBrowser.tabs.includes(tab)) win.gBrowser.removeTab(tab);
      }
    };
    let little;
    try {
      await verify(main, "main");
      little = await openLittle(url("clipboard-local"));
      const mainTabs = urlsIn(main);
      await verify(little, "little");
      check("clipboard navigation stays in the little window", !little.closed && JSON.stringify(urlsIn(main)) === JSON.stringify(mainTabs));
    } finally {
      if (little && !little.closed) {
        little.close();
        await wait(() => little.closed, "clipboard little window closed");
      }
      if (hadPref) Services.prefs.setBoolPref(pref, oldPref);
      else Services.prefs.clearUserPref(pref);
    }
  });

  await scenario("matching tabs outrank new pages", async () => {
    const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
    const verify = async (win, label) => {
      const term = `lzrankcrown${label}`;
      const completion = `https://${term}.invalid/`;
      const newPage = url(`${term}-newpage`);
      await PlacesUtils.history.insertMany([completion, newPage].map(link => ({
        url: link, title: `${term} history`,
        visits: [{ transition: PlacesUtils.history.TRANSITIONS.TYPED }],
      })));
      const restore = win.gBrowser.selectedTab;
      const target = win.gBrowser.addTrustedTab(url(term));
      const current = win.gBrowser.addTrustedTab(url(`${label}-ranking-current`));
      const extraTabs = [];
      let fresh;
      let opened;
      const search = async () => {
        await wait(() => !win.gURLBar._gotTabSelect, `${label} ranking tab-switch focus settled`);
        runCommand(win, "cmd_newNavigatorTab");
        await wait(() => win.gURLBar.view.isOpen, `${label} ranking palette opened`);
        for (const char of term) typeCharacter(win, char);
        await win.gURLBar.lastQueryContextPromise;
      };
      try {
        win.gBrowser.selectedTab = target;
        await wait(() => target.linkedBrowser.browsingContext.currentWindowGlobal?.documentURI?.spec === url(term), `${label} ranked tab loaded`);
        const originalDocument = documentId(target.linkedBrowser);
        win.gBrowser.selectedTab = current;
        await wait(() => current.linkedBrowser.browsingContext.currentWindowGlobal?.documentURI?.spec === url(`${label}-ranking-current`), `${label} ranking current page loaded`);
        await search();
        const results = win.gURLBar.view.visibleResults;
        await IOUtils.writeJSON(resultPath(`ranked-${label}.json`), results.map(r => ({ type: r.type, provider: r.providerName, heuristic: r.heuristic, url: r.payload.url })));
        check(`${label}: matching tab ranks above the native new-page heuristic`, results[0]?.type === mods.UrlbarShared.RESULT_TYPE.TAB_SWITCH && results[0].payload.url === url(term) && results.slice(1).some(r => r.heuristic));
        check(`${label}: a matching tab outranks the site's URL completion`, results.some(r => r.type === mods.UrlbarShared.RESULT_TYPE.URL && r.payload.url === completion) && results[0].payload.url !== completion);
        check(`${label}: ranking preserves editable typed text`, win.gURLBar.focused && win.gURLBar.value === term && win.gURLBar.view.selectedRowIndex === -1);
        await snapshot(win, resultPath(`ranked-${label}.png`));
        win.gURLBar.searchMode = { engineName: mods.SearchService.defaultEngine.name };
        await win.gURLBar.search(term);
        await win.gURLBar.lastQueryContextPromise;
        check(`${label}: an explicit search-engine mode keeps its search first`, win.gURLBar.view.visibleResults[0]?.type === mods.UrlbarShared.RESULT_TYPE.SEARCH);
        win.gURLBar.searchMode = null;
        await win.gURLBar.search(term);
        await win.gURLBar.lastQueryContextPromise;
        const count = win.gBrowser.tabs.length;
        pressEnter(win);
        await wait(() => win.gBrowser.selectedTab === target && !win.gURLBar.hasAttribute("zen-newtab"), `${label} Enter switched to ranked tab`);
        check(`${label}: typed Enter reuses the existing tab without a reload`, win.gBrowser.selectedTab === target && documentId(target.linkedBrowser) === originalDocument && win.gBrowser.tabs.length === count);

        // More matching tabs than fit in Zen's palette must still leave the
        // exact address available as a fresh-page choice.
        for (let i = 0; i < 6; i++) extraTabs.push(win.gBrowser.addTrustedTab(url(`${term}-match-${i}`), { inBackground: true }));
        await wait(() => extraTabs.every(tab => tab.linkedBrowser.currentURI.spec.includes(`${term}-match-`)), `${label} extra matching tabs loaded`);
        win.gBrowser.selectedTab = current;
        await search();
        win.gURLBar.searchMode = { source: mods.UrlbarShared.RESULT_SOURCE.TABS };
        await win.gURLBar.search(term);
        await win.gURLBar.lastQueryContextPromise;
        check(`${label}: explicit tab search still shows multiple matching tabs`, win.gURLBar.view.visibleResults.filter(r => r.type === mods.UrlbarShared.RESULT_TYPE.TAB_SWITCH).length > 1);
        win.gURLBar.searchMode = null;
        await win.gURLBar.search(url(term));
        await win.gURLBar.lastQueryContextPromise;
        const limited = win.gURLBar.view.visibleResults;
        check(`${label}: many matching tabs produce only one Switch to Tab row`, limited.filter(r => r.type === mods.UrlbarShared.RESULT_TYPE.TAB_SWITCH).length === 1);
        const freshIndex = limited.findIndex(r => r.heuristic && r.type === mods.UrlbarShared.RESULT_TYPE.URL && r.payload.url === url(term));
        check(`${label}: the exact address remains the second result for a fresh page`, freshIndex === 1, limited.map(r => ({ type: r.type, heuristic: r.heuristic, url: r.payload.url })));
        await snapshot(win, resultPath(`single-tab-match-${label}.png`));
        if (freshIndex > 0) {
          const beforeFresh = win.gBrowser.tabs.length;
          win.gURLBar.inputField.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowDown", keyCode: 40, bubbles: true, cancelable: true }));
          win.gURLBar.view.selectedRowIndex = freshIndex;
          pressEnter(win);
          await wait(() => win.gBrowser.currentURI.spec === url(term) && win.gBrowser.selectedTab !== target && !win.gURLBar.hasAttribute("zen-newtab"), `${label} existing address opened as a fresh page`);
          fresh = win.gBrowser.selectedTab;
          check(`${label}: a fresh-page choice preserves the existing matching tab`, documentId(target.linkedBrowser) === originalDocument && win.gBrowser.tabs.length === beforeFresh + (label === "main" ? 1 : 0));
        }
        win.gURLBar._zenHandleUrlbarClose?.();
        win.gBrowser.selectedTab = current;
        await search();
        const index = win.gURLBar.view.visibleResults.findIndex(r => r.type === mods.UrlbarShared.RESULT_TYPE.URL && r.payload.url === newPage);
        check(`${label}: new-page results remain available`, index > 0);
        if (index > 0) {
          win.gURLBar.inputField.dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowDown", keyCode: 40, bubbles: true, cancelable: true }));
          win.gURLBar.view.selectedRowIndex = index;
          pressEnter(win);
          await wait(() => win.gBrowser.currentURI.spec === newPage, `${label} explicit new-page choice opened`);
          opened = win.gBrowser.selectedTab;
          check(`${label}: choosing a different result overrides the preferred tab`, win.gBrowser.currentURI.spec === newPage && win.gBrowser.selectedTab !== target);
        }
      } finally {
        win.gURLBar._zenHandleUrlbarClose?.();
        win.gURLBar.searchMode = null;
        win.gBrowser.selectedTab = restore;
        for (const tab of new Set([target, current, opened, fresh, ...extraTabs])) if (tab && tab !== restore && win.gBrowser.tabs.includes(tab)) win.gBrowser.removeTab(tab);
      }
    };
    await verify(main, "main");
    const little = await openLittle(url("ranking-local"));
    const mainTabs = urlsIn(main);
    try {
      await verify(little, "little");
      check("ranked tab navigation stays in the little window", JSON.stringify(urlsIn(main)) === JSON.stringify(mainTabs));
    } finally {
      little.close();
      await wait(() => little.closed, "ranking little window closed");
    }
  });

  await scenario("compact palette toolbar", async () => {
    const compact = main.gZenCompactModeManager.preference;
    const originalTab = main.gBrowser.selectedTab;
    const prefNames = ["zen.view.compact.hide-toolbar", "zen.view.hide-window-controls", "zen.view.shift-down-site-on-hover", "zen.view.use-single-toolbar"];
    const oldPrefs = prefNames.map(name => [name, Services.prefs.prefHasUserValue(name), Services.prefs.getBoolPref(name)]);
    let win;
    let fixture;
    try {
      for (const [name, value] of prefNames.map((name, i) => [name, i < 2])) Services.prefs.setBoolPref(name, value);
      main.gZenCompactModeManager.preference = true;
      await wait(() => main.gZenCompactModeManager.preference && !main.document.documentElement.hasAttribute("zen-compact-animating"), "compact mode enabled");
      fixture = main.gBrowser.addTrustedTab(url("compact-palette&compact-scroll=main"));
      main.gBrowser.selectedTab = fixture;
      win = await openLittle(url("compact-palette&compact-scroll=little"));
      for (const [target, label] of [[main, "main"], [win, "little"]]) {
        const browser = target.gBrowser.selectedBrowser;
        const probe = () => {
          const title = browser.contentTitle;
          return title?.startsWith("my-zen scroll probe ") ? JSON.parse(title.slice("my-zen scroll probe ".length)) : null;
        };
        await wait(() => probe()?.current.y === 800, `${label} scrolled fixture ready`);
        if (target.gURLBar.hasAttribute("zen-newtab")) runCommand(target, "cmd_newNavigatorTab");
        const wrapper = target.document.getElementById("zen-appcontent-navbar-wrapper");
        for (const attr of ["zen-has-hover", "has-popup-menu", "zen-compact-mode-active"]) target.gZenCompactModeManager._setElementExpandAttribute(wrapper, false, attr);
        browser.focus();
        await sleep(500);
        const before = { top: browser.getBoundingClientRect().top, viewportHeight: browser.getBoundingClientRect().height, ...probe().current };
        const started = Date.now();
        const frames = [];
        let sampling = true;
        const sample = () => {
          if (!sampling) return;
          const rect = browser.getBoundingClientRect();
          frames.push({ top: rect.top, height: rect.height });
          target.requestAnimationFrame(sample);
        };
        sample();
        runCommand(target, "cmd_newNavigatorTab");
        await wait(() => target.gURLBar.view.isOpen && target.document.documentElement.hasAttribute("my-zen-compact-palette"), `${label} compact palette opened`);
        target.gZenCompactModeManager._setElementExpandAttribute(wrapper, true, "zen-has-hover");
        await sleep(350);
        const navbar = target.document.getElementById("nav-bar");
        check(`${label}: compact palette hides the top toolbar even on hover`, target.getComputedStyle(navbar).visibility === "hidden");
        check(`${label}: compact palette also hides extension controls`, target.getComputedStyle(target.document.getElementById("unified-extensions-button")).visibility === "hidden");
        check(`${label}: compact palette also hides the close button`, [...target.document.querySelectorAll(".my-zen-window-button")].every(button => target.getComputedStyle(button).visibility === "hidden"));
        check(`${label}: each opening starts empty with the first result selected`, target.gURLBar.value === "" && target.gURLBar.view.selectedRowIndex === 0, { value: target.gURLBar.value, selected: target.gURLBar.view.selectedRowIndex });
        check(`${label}: compact palette stays visible and focused`, target.gURLBar.view.isOpen && target.gURLBar.focused && target.getComputedStyle(target.gURLBar).visibility === "visible");
        await snapshot(target, resultPath(`compact-${label}.png`));
        target.gZenCompactModeManager._setElementExpandAttribute(wrapper, false, "zen-has-hover");
        runCommand(target, "cmd_newNavigatorTab");
        await wait(() => !target.gURLBar.hasAttribute("zen-newtab") && !target.document.documentElement.hasAttribute("my-zen-compact-palette"), `${label} compact palette closed`);
        check(`${label}: closing restores normal toolbar styling`, target.getComputedStyle(navbar).visibility !== "hidden");
        target.gZenCompactModeManager._setElementExpandAttribute(wrapper, false, "zen-has-hover");
        await sleep(500);
        sampling = false;
        const after = probe();
        const changes = after.trace.filter(sample => sample.time >= started);
        check(`${label}: toggling Cmd+T keeps the page viewport stationary`, frames.every(frame => Math.abs(frame.top - before.top) < 1 && Math.abs(frame.height - before.viewportHeight) < 1), { before, frames: frames.filter(frame => Math.abs(frame.top - before.top) >= 1 || Math.abs(frame.height - before.viewportHeight) >= 1).slice(0, 5) });
        check(`${label}: toggling Cmd+T never scrolls or resizes the page`, [after.current, ...changes].every(sample => sample.x === before.x && sample.y === before.y && sample.height === before.height && sample.marker === before.marker), { before, after });
      }
    } finally {
      if (win && !win.closed) {
        win.close();
        await wait(() => win.closed, "compact little window closed");
      }
      if (fixture && !fixture.closing) main.gBrowser.removeTab(fixture, { animate: false });
      main.gBrowser.selectedTab = originalTab;
      for (const [name, hadValue, value] of oldPrefs) {
        if (hadValue) Services.prefs.setBoolPref(name, value);
        else Services.prefs.clearUserPref(name);
      }
      main.gZenCompactModeManager.preference = compact;
      await wait(() => main.gZenCompactModeManager.preference === compact && !main.document.documentElement.hasAttribute("zen-compact-animating"), "compact mode restored");
    }
  });

  await scenario("palette navigates in place", async () => {
    const win = await openLittle(url("palette-nav"));
    const tabsBefore = urlsIn(main).length;
    const windowsBefore = browserWindows().length;
    const history = win.gBrowser.selectedBrowser.browsingContext.sessionHistory;
    runCommand(win, "cmd_newNavigatorTab");
    await wait(() => win.gURLBar.view.isOpen, "palette opened for navigation");
    await win.gURLBar.search(url("palette-target"));
    await win.gURLBar.lastQueryContextPromise;
    pressEnter(win);
    await wait(() => win.gBrowser.currentURI.spec === url("palette-target"), "palette pick loaded");
    check("a palette pick loads in the little window", win.gBrowser.currentURI.spec === url("palette-target"), win.gBrowser.currentURI.spec);
    check("a palette pick opens no tab", win.gBrowser.tabs.length === 1 && urlsIn(main).length === tabsBefore, urlsIn(win));
    await wait(() => history.count === 2, "history grew");
    check("a palette pick is a normal history step", history.count === 2, history.count);
    await wait(() => !win.gURLBar.hasAttribute("zen-newtab") && win.gURLBar.value.includes("palette-target"), "address updated");
    check("the address shows the new page", win.gURLBar.value.includes("palette-target"), win.gURLBar.value);

    runCommand(win, "cmd_newNavigatorTab");
    await wait(() => win.gURLBar.view.isOpen, "palette opened for modified pick");
    await win.gURLBar.search(url("palette-new-tab"));
    await win.gURLBar.lastQueryContextPromise;
    pressEnter(win, { metaKey: true });
    await wait(() => win.gBrowser.currentURI.spec === url("palette-new-tab"), "modified pick loaded");
    check("command-Enter stays in the little window", win.gBrowser.currentURI.spec === url("palette-new-tab") && win.gBrowser.tabs.length === 1 && urlsIn(main).length === tabsBefore, urlsIn(win));

    runCommand(win, "cmd_newNavigatorTab");
    await win.gURLBar.search(url("palette-new-window"));
    await win.gURLBar.lastQueryContextPromise;
    pressEnter(win, { shiftKey: true });
    await wait(() => win.gBrowser.currentURI.spec === url("palette-new-window"), "shift-Enter pick loaded");
    check("shift-Enter stays in the little window", win.gBrowser.tabs.length === 1 && urlsIn(main).length === tabsBefore && browserWindows().length === windowsBefore, urlsIn(win));

    const terms = "my zen navigation test";
    const expected = mods.SearchService.defaultEngine.getSubmission(terms).uri.spec;
    runCommand(win, "cmd_newNavigatorTab");
    await win.gURLBar.search(terms);
    await win.gURLBar.lastQueryContextPromise;
    pressEnter(win);
    await wait(() => win.gBrowser.currentURI.spec === expected, "search loaded locally");
    check("a web search stays in the little window", win.gBrowser.currentURI.spec === expected && win.gBrowser.tabs.length === 1 && urlsIn(main).length === tabsBefore, urlsIn(win));
    win.close();
    await wait(() => win.closed, "navigation window closed");
  });

  await scenario("palette contents", async () => {
    const win = await openLittle(url("palette-actions"));
    const search = async (target, text) => {
      target.gURLBar.searchMode = { source: mods.UrlbarShared.RESULT_SOURCE.ZEN_ACTIONS };
      await target.gURLBar.search(text);
      await target.gURLBar.lastQueryContextPromise;
      return resultsFor(target);
    };
    const commands = results => results.map(r => r.command).filter(Boolean);
    const reload = commands(await search(win, "reload"));
    check("useful actions stay in the palette", reload.includes("Browser:Reload"), reload);
    await snapshot(win, resultPath("palette-actions.png"));
    const pin = commands(await search(win, "pin tab"));
    check("sidebar actions leave the palette", !pin.includes("cmd_zenTogglePinTab"), pin);
    const space = (await search(win, "new space")).filter(r => r.provider === "ZenUrlbarProviderGlobalActions" && typeof r.command === "string");
    check("space actions leave the palette", space.length === 0, space);
    win.gURLBar.handleRevert();
    win.gURLBar.view.close();

    const mainSpace = commands(await search(main, "new space"));
    check("the main window keeps its space actions", mainSpace.includes("cmd_zenOpenWorkspaceCreation"), mainSpace);
    main.gURLBar.handleRevert();
    main.gURLBar.view.close();

    const browser = win.gBrowser.selectedBrowser;
    const idBefore = documentId(browser);
    await search(win, "reload");
    const index = win.gURLBar.view.visibleResults.findIndex(r => r.payload.zenCommand === "Browser:Reload");
    if (index < 0) {
      throw new Error("Reload command is missing from the rendered results");
    }
    win.gURLBar.view.selectedRowIndex = index;
    pressEnter(win);
    await wait(() => documentId(browser) !== idBefore, "reload action ran");
    check("a palette action runs in the little window", documentId(browser) !== idBefore && browser.currentURI.spec === url("palette-actions"));
    win.close();
    await wait(() => win.closed, "actions window closed");
  });

  await scenario("profile extensions", async () => {
    const win = await openLittle(url("extensions"));
    try {
      const browser = win.gBrowser.selectedBrowser;
      await wait(() => browser.contentTitle === "my-zen extension active", "content script ran in the little window");
      check("profile content scripts run in the little window", browser.contentTitle === "my-zen extension active");
      const button = win.gUnifiedExtensions.button;
      check("the Extensions menu opens from the address bar's site button", button.id === "zen-site-data-icon-button" && win.gURLBar.contains(button) &&
        !button.hidden && button.getBoundingClientRect().width > 0 && win.getComputedStyle(button).visibility === "visible", button.id);
      check("no separate Extensions button sits on the toolbar", win.document.getElementById("unified-extensions-button").getBoundingClientRect().width === 0);
      const policy = win.WebExtensionPolicy.getByID(EXTENSION_ID);
      const action = win.gUnifiedExtensions.browserActionFor(policy);
      const mainNode = action.widget.forWindow(main).node;
      const mainParent = mainNode.parentNode;
      const node = action.widget.forWindow(win).node;
      const popupTitle = `my-zen popup: ${url("extensions")}`;
      const popupForWindow = () => [...win.document.querySelectorAll("browser")].find(b => b.contentTitle === popupTitle);
      runCommand(win, "cmd_newNavigatorTab");
      win.gURLBar.searchMode = { source: mods.UrlbarShared.RESULT_SOURCE.ZEN_ACTIONS };
      await win.gURLBar.search("my-zen Test Extension");
      await win.gURLBar.lastQueryContextPromise;
      const index = win.gURLBar.view.visibleResults.findIndex(r => r.payload.extensionId === EXTENSION_ID);
      check("profile extension actions appear in the palette", index >= 0);
      await snapshot(win, resultPath("extensions-palette.png"));
      if (VISIBLE && index >= 0) {
        win.gURLBar.view.selectedRowIndex = index;
        pressEnter(win);
        await wait(popupForWindow, "extension popup opened from the palette");
        check("the palette opens the extension for the little window tab", !!popupForWindow());
        mods.ViewPopup.for(policy.extension, win)?.closePopup();
        await wait(() => !mods.ViewPopup.for(policy.extension, win), "palette extension popup closed");
      }
      if (!VISIBLE) {
        runCommand(win, "cmd_newNavigatorTab");
      }
      await wait(() => !win.gURLBar.hasAttribute("zen-newtab"), "extension palette dismissed");

      button.dispatchEvent(new win.MouseEvent("click", { bubbles: true, button: 0 }));
      await wait(() => win.gUnifiedExtensions.panel.state === "open", "Extensions menu opened");
      check("pinned extensions appear in the little window menu", node.closest("#overflowed-extensions-list") && node.getBoundingClientRect().height > 0);
      check("pinned extension popups anchor to the site button", node.getAttribute("cui-anchorid") === button.id, node.getAttribute("cui-anchorid"));
      check("main window extension pins stay in place", mainNode.parentNode === mainParent && !mainNode.hasAttribute("artificallyOverflowed"));
      await snapshot(win, resultPath("extensions.png"));

      if (VISIBLE) {
        node.querySelector(".unified-extensions-item-action-button").doCommand();
        await wait(popupForWindow, "extension popup opened from the menu");
        check("the menu opens the extension for the little window tab", !!popupForWindow());
        mods.ViewPopup.for(policy.extension, win)?.closePopup();
        await wait(() => !mods.ViewPopup.for(policy.extension, win), "menu extension popup closed");
      }
      win.gUnifiedExtensions.panel.hidePopup();
      await wait(() => win.gUnifiedExtensions.panel.state === "closed", "Extensions menu closed");

    } finally {
      win.close();
      await wait(() => win.closed, "extension window closed");
    }
  });

  await scenario("pinned extension order", async () => {
    const pins = await pinTools(mods, wait, main);
    const { widgets, nodeIn, pinned, shown, click, drag, commands } = pins;
    // Zen's single toolbar can split pins between the address bar and the
    // sidebar. The two new pins share a container, so drag within that one.
    const group = () => shown(main, widgets[1]);
    check("the main window shows pins in pinned order", widgets.every(widget =>
      shown(main, widget).join() === pinned().filter(id => shown(main, widget).includes(id)).join()),
    widgets.map(widget => shown(main, widget)));
    await click(main, widgets[1]);
    await wait(() => commands() === 1, "plain click ran the extension");
    check("a plain click still runs a pinned extension", commands() === 1, commands());

    let before = pinned();
    let ids = group();
    let following = false;
    await drag(main, ids[0], ids.at(-1), {
      during: async () => {
        following = nodeIn(main, ids[0]).hasAttribute("my-zen-dragging") &&
          ids.slice(1).every(id => nodeIn(main, id).style.transform);
        await snapshot(main, resultPath("pinned-order-dragging.png"));
      },
    });
    const expected = before.filter(id => id !== ids[0]);
    expected.splice(expected.indexOf(ids.at(-1)) + 1, 0, ids[0]);
    check("the dragged pin follows the pointer and the others make room", following);
    check("dragging a pin to the end saves it last", pinned().join() === expected.join(), [before, pinned()]);
    check("the main window shows the new order", group().join() === pinned().filter(id => group().includes(id)).join(), group());
    check("dragging a pin doesn't run it", commands() === 1, commands());
    await snapshot(main, resultPath("pinned-order.png"));

    before = pinned();
    ids = group();
    await drag(main, ids.at(-1), ids[0], { cancel: true });
    check("Escape cancels a pin drag", pinned().join() === before.join() && group().join() === ids.join(), pinned());
    check("a cancelled drag doesn't run the pin", commands() === 1, commands());

    const win = await openLittle(url("pinned-order"));
    try {
      pins.countCommands(win);
      win.gUnifiedExtensions.button.dispatchEvent(new win.MouseEvent("click", { bubbles: true, button: 0 }));
      await wait(() => win.gUnifiedExtensions.panel.state === "open" &&
        widgets.every(widget => nodeIn(win, widget).getBoundingClientRect().height > 0), "little window menu shows pins");
      check("the little window menu shows pins in pinned order", shown(win, widgets[0]).join() === pinned().join(), [shown(win, widgets[0]), pinned()]);
      before = pinned();
      await drag(win, before[1], before[0]);
      check("dragging in the little window menu saves the order", pinned().join() === [before[1], before[0], before[2]].join(), [before, pinned()]);
      check("the little window menu shows the new order", shown(win, widgets[0]).join() === pinned().join() &&
        widgets.every(widget => nodeIn(win, widget).closest("#overflowed-extensions-list")), shown(win, widgets[0]));
      check("the main window follows the little window's order", group().join() === pinned().filter(id => group().includes(id)).join(), group());
      check("the menu stays open after a pin drag", win.gUnifiedExtensions.panel.state === "open");
      check("dragging in the menu doesn't run the pin", commands() === 1, commands());
      await snapshot(win, resultPath("pinned-order-little.png"));
      win.gUnifiedExtensions.panel.hidePopup();
      await wait(() => win.gUnifiedExtensions.panel.state === "closed", "pinned order menu closed");

      ids = group();
      await drag(main, ids[0], ids[1]);
      check("the little window menu follows the main window's order", shown(win, widgets[0]).join() === pinned().join() &&
        widgets.every(widget => nodeIn(win, widget).closest("#overflowed-extensions-list")), [shown(win, widgets[0]), pinned()]);
    } finally {
      win.close();
      await wait(() => win.closed, "pinned order window closed");
    }
  });

  await scenario("back closes tabs with no history", async () => {
    const { gBrowser } = main;
    const backDisabled = win => win.document.getElementById("Browser:Back").hasAttribute("disabled");
    const committed = (tab, link) =>
      tab.linkedBrowser.browsingContext?.currentWindowGlobal?.documentURI?.spec === link;
    const select = async (win, tab, link) => {
      win.gBrowser.selectedTab = tab;
      await wait(() => committed(tab, link), `${link} committed`);
      tab.linkedBrowser.focus();
      // Distinct last-used times, so the previous tab is unambiguous.
      await sleep(20);
    };
    const links = ["first", "second", "third"].map(name => url(`back-${name}`));
    const restore = gBrowser.selectedTab;
    const opened = links.map(link => gBrowser.addTrustedTab(link));
    const [first, second, third] = opened;
    let extra;
    try {
      // Zen already closes a tab that still has its owner. These have none,
      // like tabs from the palette, other apps, or after the owner moved on.
      for (const tab of opened) tab.owner = null;
      // Visit third, first, then second: the tab used before second is first,
      // not its neighbor third.
      await select(main, third, links[2]);
      await select(main, first, links[0]);
      await select(main, second, links[1]);
      await wait(() => !backDisabled(main), "back enabled on an ownerless tab");
      check("back is enabled on an ownerless tab with no history",
        !gBrowser.webNavigation.canGoBack && !second.owner && !backDisabled(main));
      pressCommandLeft(main);
      await wait(() => !gBrowser.tabs.includes(second), "command-left closed the tab");
      check("command-left with no history closes the tab", !gBrowser.tabs.includes(second));
      check("closing returns to the previously used tab, not the neighbor",
        gBrowser.selectedTab === first, gBrowser.currentURI.spec);

      first.linkedBrowser.focus();
      loadInLittle(main, url("back-history"));
      await wait(() => committed(first, url("back-history")) && gBrowser.webNavigation.canGoBack, "history entry added");
      const count = gBrowser.tabs.length;
      pressCommandLeft(main);
      await wait(() => committed(first, links[0]), "command-left went back");
      check("command-left with history goes back instead",
        gBrowser.selectedTab === first && committed(first, links[0]) && gBrowser.tabs.length === count,
        gBrowser.currentURI.spec);

      extra = gBrowser.addTrustedTab(url("back-pinned"));
      extra.owner = null;
      await select(main, extra, url("back-pinned"));
      gBrowser.pinTab(extra);
      await wait(() => backDisabled(main), "back disabled once pinned");
      pressCommandLeft(main);
      await sleep(500);
      check("command-left leaves a pinned tab open", gBrowser.tabs.includes(extra) && gBrowser.selectedTab === extra);
      gBrowser.unpinTab(extra);
      await wait(() => !backDisabled(main), "back enabled once unpinned");
      check("unpinning makes the tab closable again", !backDisabled(main));

      Services.prefs.setBoolPref("zen.tabs.close-on-back-with-no-history", false);
      main.UpdateBackForwardCommands(gBrowser.webNavigation);
      check("Zen's setting turns it off", backDisabled(main));
      pressCommandLeft(main);
      await sleep(500);
      check("with Zen's setting off, command-left leaves the tab open", gBrowser.tabs.includes(extra));
    } finally {
      Services.prefs.clearUserPref("zen.tabs.close-on-back-with-no-history");
      gBrowser.selectedTab = restore;
      for (const tab of [...opened, extra]) {
        if (tab && gBrowser.tabs.includes(tab)) gBrowser.removeTab(tab);
      }
    }

    const win = await openLittle(url("back-little"));
    const mainTabs = urlsIn(main).length;
    try {
      const only = win.gBrowser.selectedTab;
      only.linkedBrowser.focus();
      await wait(() => backDisabled(win), "nothing to go back to");
      check("a little window's only page has nothing to go back to", backDisabled(win));
      pressCommandLeft(win);
      await sleep(500);
      check("command-left leaves the only page and the window open", !win.closed && win.gBrowser.tabs.length === 1);

      const other = win.gBrowser.addTrustedTab(url("back-little-other"), { inBackground: true });
      await wait(() => !backDisabled(win), "a second page enables back");
      check("opening another page enables back", !backDisabled(win) && win.gBrowser.selectedTab === only);
      pressCommandLeft(win);
      await wait(() => !win.gBrowser.tabs.includes(only), "command-left closed the little page");
      check("command-left closes a little page and shows the other one",
        !win.closed && win.gBrowser.selectedTab === other && win.gBrowser.tabs.length === 1, urlsIn(win));
      check("closing a little page leaves the main window alone", urlsIn(main).length === mainTabs);
    } finally {
      win.close();
      await wait(() => win.closed, "back little window closed");
    }
  });

  await scenario("each main window keeps its own close history", async () => {
    const committed = (tab, link) =>
      tab.linkedBrowser.browsingContext?.currentWindowGlobal?.documentURI?.spec === link;
    const restore = main.gBrowser.selectedTab;
    const second = main.OpenBrowserWindow();
    // Window sync gives each main window its own copy of every tab, under the
    // same id. Wait for the copy, so the other window has really seen the tab.
    const ids = new Set();
    const copied = async (win, tab, name) => {
      const otherWin = win === main ? second : main;
      await wait(() => !!tab.id && otherWin.gBrowser.tabs.some(t => t.id === tab.id), `${name} copied`);
      ids.add(tab.id);
    };
    const openIn = async (win, name, options) => {
      const tab = win.gBrowser.addTrustedTab(url(`own-history-${name}`), options);
      await wait(() => committed(tab, url(`own-history-${name}`)), `${name} loaded`);
      await copied(win, tab, name);
      return tab;
    };
    try {
      await wait(() => second.gZenStartup?.isReady, "second main window ready");
      await second.gZenWorkspaces.promiseInitialized;
      check("window sync copies every tab between main windows",
        Services.prefs.getBoolPref("zen.window-sync.enabled") &&
        !Services.prefs.getBoolPref("zen.window-sync.sync-only-pinned-tabs"));

      // Each window shows a page, then opens a link from it, first window first.
      const start = await openIn(main, "first", { inBackground: false });
      const other = await openIn(second, "second", { inBackground: false });
      const followLink = async (win, name) => {
        loadInLittle(win, pageUrl(clickBlankLink(url(`own-history-${name}-link`))));
        await wait(() => win.gBrowser.currentURI.spec === url(`own-history-${name}-link`), `${name} link opened`);
        const tab = win.gBrowser.selectedTab;
        await copied(win, tab, `${name} link`);
        return tab;
      };
      const linked = await followLink(main, "first");
      check("a link's tab is owned by the page that opened it", linked.owner === start);
      const otherLinked = await followLink(second, "second");
      check("another window's link leaves this window's link tab its owner", linked.owner === start, linked.owner?.linkedBrowser.currentURI.spec);

      runCommand(main, "cmd_close");
      await wait(() => !main.gBrowser.tabs.includes(linked), "command-W closed the link tab");
      check("command-W returns to the page that opened the link, not another window's tab",
        main.gBrowser.selectedTab === start, main.gBrowser.currentURI.spec);
      check("command-W in one window leaves the other window's tab alone",
        second.gBrowser.selectedTab === otherLinked && second.gBrowser.currentURI.spec === url("own-history-second-link"));

      // Tabs from the palette or other apps have no owner, so Zen returns to
      // the most recently used tab. That's this window's, not the newest copy.
      const ownerless = await openIn(main, "first-palette", { inBackground: false });
      ownerless.owner = null;
      await openIn(second, "second-palette", { inBackground: false });
      runCommand(main, "cmd_close");
      await wait(() => !main.gBrowser.tabs.includes(ownerless), "command-W closed the ownerless tab");
      check("command-W on a tab with no owner returns to this window's previous tab",
        main.gBrowser.selectedTab === start, main.gBrowser.currentURI.spec);

      // A tab this window opened in the background still counts as recent here.
      const background = await openIn(main, "first-background", { inBackground: true });
      await openIn(second, "second-later", { inBackground: false });
      start.owner = null;
      runCommand(main, "cmd_close");
      await wait(() => !main.gBrowser.tabs.includes(start), "command-W closed the first page");
      check("a background tab this window opened still counts as recently used",
        main.gBrowser.selectedTab === background, main.gBrowser.currentURI.spec);
      check("closing tabs in the first window leaves the second on its page",
        !second.closed && second.gBrowser.currentURI.spec === url("own-history-second-later"), second.gBrowser.currentURI.spec);
      check("the second window's first page is still open", second.gBrowser.tabs.includes(other));
    } finally {
      second.close();
      await wait(() => second.closed, "second main window closed");
      main.gBrowser.selectedTab = restore;
      for (const tab of main.gZenWorkspaces.allStoredTabs.filter(tab => ids.has(tab.id))) {
        main.gBrowser.removeTab(tab);
      }
    }
  });

  await scenario("links stay in the window", async () => {
    const win = await openLittle(url("links"));
    const tabsBefore = urlsIn(main).length;
    const stayed = () => urlsIn(main).length === tabsBefore;

    loadInLittle(win, pageUrl(clickBlankLink(url("blank-link"))));
    await wait(() => win.gBrowser.currentURI.spec === url("blank-link"), "target=_blank in the window");
    check("a target=_blank link opens a local page", win.gBrowser.currentURI.spec === url("blank-link") && win.gBrowser.tabs.length === 2, urlsIn(win));
    check("a target=_blank link leaves the main window alone", stayed(), urlsIn(main));
    win.BrowserCommands.closeTabOrWindow();
    await wait(() => win.gBrowser.tabs.length === 1, "return to the previous page");
    check("closing the linked page returns to its source", !win.closed && win.gBrowser.currentURI.spec.startsWith("data:"));

    win.openLinkIn(url("background"), "tabshifted", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    await wait(() => win.gBrowser.currentURI.spec === url("background"), "new tab request in place");
    check("a new tab request loads in place", win.gBrowser.currentURI.spec === url("background") && win.gBrowser.tabs.length === 1 && stayed(), urlsIn(win));

    check("the tab was already open in main", !!tabFor(main, url("turned-off")));
    const selected = main.gBrowser.selectedTab;
    win.switchToTabHavingURI(Services.io.newURI(url("turned-off")), true, {});
    await wait(() => win.gBrowser.currentURI.spec === url("turned-off"), "switch to tab in place");
    check("switch to tab loads in place", win.gBrowser.currentURI.spec === url("turned-off") && win.gBrowser.tabs.length === 1, urlsIn(win));
    check("switch to tab leaves the main window alone", main.gBrowser.selectedTab === selected && stayed());

    main.openTrustedLinkIn(url("normal-new-tab"), "tab");
    await wait(() => tabFor(main, url("normal-new-tab")), "normal window opens a tab");
    check("new tabs in the main window still work", !!tabFor(main, url("normal-new-tab")) && urlsIn(main).length === tabsBefore + 1);
    main.gBrowser.removeTab(tabFor(main, url("normal-new-tab")));

    const identity = ContextualIdentityService.create("Other", "fingerprint", "red");
    win.openLinkIn(url("other-container"), "tab", {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
      userContextId: identity.userContextId,
    });
    await wait(() => win.gBrowser.currentURI.spec === url("other-container"), "other container in the little window");
    check("a different container stays in the little window", win.gBrowser.tabs.length === 2 && win.gBrowser.selectedTab.userContextId === identity.userContextId && stayed(), urlsIn(win));

    win.close();
    await wait(() => win.closed, "links window closed");
  });

  await scenario("openers", async () => {
    const win = await openLittle(url("opener"));
    const tabsBefore = urlsIn(main).length;
    const reply = `<script>opener.postMessage("hello","*");window.close();</script>`;
    loadInLittle(win, pageUrl(`
      addEventListener("message", e => { document.title = e.data; });
      window.popup = window.open();
      document.title = window.popup ? "opened" : "blocked";
      window.popup.document.write(${JSON.stringify(reply).replaceAll("</", "<\\/")});
    `));
    const first = win.gBrowser.tabs[0].linkedBrowser;
    await wait(() => first.contentTitle === "hello", "opened page reported back");
    check("window.open keeps a live opener", first.contentTitle === "hello", first.contentTitle);
    await wait(() => win.gBrowser.tabs.length === 1, "opened page closed itself");
    check("a stacked page can close itself", win.gBrowser.tabs.length === 1 && !win.closed, urlsIn(win));
    check("the opener page comes back", win.gBrowser.selectedBrowser === first);
    check("window.open leaves the main window alone", urlsIn(main).length === tabsBefore, urlsIn(main));

    loadInLittle(win, pageUrl(`window.open("${url("stacked")}");`));
    await wait(() => win.gBrowser.tabs.length === 2 && win.gBrowser.currentURI.spec === url("stacked"), "stacked page");
    check("a stacked page is selected", win.gBrowser.currentURI.spec === url("stacked"), urlsIn(win));
    await wait(() => documentId(win.gBrowser.selectedBrowser) && win.gBrowser.selectedBrowser.browsingContext.currentWindowGlobal?.documentURI?.spec === url("stacked"), "stacked page committed");
    pressCommandO(win);
    await wait(() => tabFor(main, url("stacked")), "stacked page promoted");
    await wait(() => win.gBrowser.tabs.length === 1, "stacked page left the window");
    check("promoting a stacked page leaves the window open", !!tabFor(main, url("stacked")) && !win.closed && win.gBrowser.tabs.length === 1);
    check("that window stays scoped", littleWindows.has(win));
    main.gBrowser.removeTab(tabFor(main, url("stacked")));

    loadInLittle(win, pageUrl(`window.open("${url("real-popup")}", "_blank", "width=400,height=300");`));
    const before = browserWindows().length;
    await wait(() => browserWindows().some(w => w !== win && w !== main && w.gBrowser?.currentURI.spec === url("real-popup")), "real popup");
    const real = browserWindows().find(w => w !== win && w !== main && w.gBrowser?.currentURI.spec === url("real-popup"));
    check("a popup with features gets its own window", !!real && !real.toolbar.visible, before);
    check("that popup is a little window too", littleWindows.has(real) && littleWindows.has(win));
    real.close();
    await wait(() => real.closed, "real popup closed");
    win.close();
    await wait(() => win.closed, "opener window closed");
  });

  await scenario("popups", async () => {
    const { windowManager } = WebExtensionPolicy.getByID(EXTENSION_ID).extension;
    const newWindow = async (open, label) => {
      const before = new Set(browserWindows());
      open();
      await wait(() => browserWindows().some(w => !before.has(w)), label);
      return browserWindows().find(w => !before.has(w));
    };
    const shown = (win, id) => win.document.getElementById(id)?.getBoundingClientRect().width > 0;
    const littleLook = win => {
      const doc = win.document;
      return doc.documentElement.hasAttribute("customtitlebar") &&
        [...doc.querySelectorAll(".titlebar-buttonbox-container")].every(node => win.getComputedStyle(node).display === "none") &&
        ["my-zen-close", "back-button", "forward-button", "reload-button", "urlbar-container", "my-zen-promote"]
          .every(id => shown(win, id));
    };
    // A page in the main window that opens a popup the way a sign-in or
    // payment button does.
    const openPopup = async (link, from = main) => {
      let opener;
      const popup = await newWindow(() => {
        opener = from.gBrowser.addTrustedTab(pageUrl(`
          addEventListener("message", e => { document.title = e.data; });
          window.open("${link}", "_blank", "width=500,height=400");
        `));
        from.gBrowser.selectedTab = opener;
      }, `popup for ${link}`);
      await wait(() => popup.gBrowserInit?.delayedStartupFinished &&
        popup.gBrowser.selectedBrowser.browsingContext?.currentWindowGlobal?.documentURI?.spec === link, `${link} loaded in its popup`);
      return { popup, opener };
    };

    const { popup, opener } = await openPopup(url("site-popup"));
    check("a site's popup opens as a little window", littleWindows.has(popup) && !popup.toolbar.visible);
    check("the popup has the little window's toolbar instead of a title bar", littleLook(popup));
    check("the popup keeps the width the site asked for", Math.abs(popup.innerWidth - 500) <= 1, popup.innerWidth);
    check("extensions still see the site's popup as a popup", windowManager.getWrapper(popup).type === "popup",
      windowManager.getWrapper(popup).type);
    check("the popup leaves the main window alone", tabFor(main, url("site-popup")) === undefined);
    loadInLittle(popup, pageUrl(`opener.postMessage("signed in", "*"); window.close();`));
    await wait(() => popup.closed && opener.linkedBrowser.contentTitle === "signed in", "popup reported back and closed");
    check("the popup still reports back to the page that opened it", opener.linkedBrowser.contentTitle === "signed in",
      opener.linkedBrowser.contentTitle);
    check("the popup can still close itself", popup.closed);
    main.gBrowser.removeTab(opener);

    const promoted = await openPopup(url("promote-popup"));
    await sleep(500);
    pressCommandO(promoted.popup);
    await wait(() => tabFor(main, url("promote-popup")) && promoted.popup.closed, "popup promoted");
    check("command-O moves a popup's page into a normal tab", !!tabFor(main, url("promote-popup")) && promoted.popup.closed);
    main.gBrowser.removeTab(tabFor(main, url("promote-popup")));
    main.gBrowser.removeTab(promoted.opener);

    let asker;
    const extension = await newWindow(() => (asker = main.gBrowser.addTrustedTab(url("open-extension-window"))), "extension popup");
    await wait(() => extension.gBrowserInit?.delayedStartupFinished &&
      extension.gBrowser.currentURI.spec.endsWith("/window.html") && extension.gBrowser.selectedBrowser.contentTitle, "extension popup loaded");
    check("an extension's popup opens as a little window", littleWindows.has(extension));
    check("the extension's popup shows the little window's toolbar", littleLook(extension) &&
      !extension.document.documentElement.hasAttribute("web-extension-popup-window"));
    check("the extension's popup keeps the size it asked for",
      Math.abs(extension.outerWidth - 380) <= 1 && Math.abs(extension.outerHeight - 630) <= 1, [extension.outerWidth, extension.outerHeight]);
    check("extensions still see their own popup as a popup", windowManager.getWrapper(extension).type === "popup",
      windowManager.getWrapper(extension).type);
    await wait(() => extension.document.documentElement.hasAttribute("my-zen-page-color"), "extension popup toolbar color");
    check("the extension's popup toolbar takes on its page's color",
      extension.document.documentElement.style.getPropertyValue("--my-zen-page-color") === "rgb(0, 0, 42)",
      extension.document.documentElement.style.getPropertyValue("--my-zen-page-color"));
    extension.close();
    await wait(() => extension.closed, "extension popup closed");
    main.gBrowser.removeTab(asker);

    Services.prefs.setBoolPref("myzen.enabled", false);
    try {
      const plain = await openPopup(url("popup-turned-off"));
      check("with my-zen off, a popup keeps Zen's look", !littleWindows.has(plain.popup) &&
        !plain.popup.document.getElementById("my-zen-close"));
      plain.popup.close();
      await wait(() => plain.popup.closed, "plain popup closed");
      main.gBrowser.removeTab(plain.opener);
    } finally {
      Services.prefs.clearUserPref("myzen.enabled");
    }

    const privateWin = main.OpenBrowserWindow({ private: true });
    await wait(() => privateWin.gZenStartup?.isReady, "private window ready");
    const privatePopup = await openPopup(url("private-popup"), privateWin);
    check("a private window's popup keeps Zen's look", !littleWindows.has(privatePopup.popup) &&
      !privatePopup.popup.document.getElementById("my-zen-close"));
    privatePopup.popup.close();
    privateWin.close();
    await wait(() => privatePopup.popup.closed && privateWin.closed, "private windows closed");
    main.focus();
  });

  await scenario("close", async () => {
    const tabsBefore = urlsIn(main).length;
    little.BrowserCommands.closeTabOrWindow();
    await wait(() => little.closed, "little window closed");
    check("command-W closes the little window", little.closed);
    check("closing leaves the main window alone", !main.closed && urlsIn(main).length === tabsBefore);
  });

  if (VISIBLE) {
    await scenario("visible window", async () => {
      const win = await openLittle(url("second-process"), externalOpenFromProcess);
      await sleep(1000);
      check("a real second process reaches the little window", win.gBrowser.currentURI.spec === url("second-process"));
      check("little window takes focus", Services.focus.activeWindow === win, Services.focus.activeWindow?.location?.href);
      check("little window has the requested size", Math.abs(win.outerWidth - 900) < 30, win.outerWidth);
      win.windowUtils.sendNativeKeyEvent(0, NATIVE_KEY_T, NATIVE_COMMAND, "t", "t");
      await wait(() => win.gURLBar.view.isOpen && win.gURLBar.focused, "native command-T opened the palette");
      check("a real command-T key press opens the palette", win.gURLBar.view.isOpen && win.gURLBar.focused && win.gBrowser.tabs.length === 1);
      await snapshot(win, resultPath("palette.png"));
      win.windowUtils.sendNativeKeyEvent(0, NATIVE_KEY_T, NATIVE_COMMAND, "t", "t");
      await wait(() => !win.gURLBar.view.isOpen, "native command-T dismissed the palette");
      win.windowUtils.sendNativeKeyEvent(0, NATIVE_KEY_O, NATIVE_COMMAND, "o", "o");
      await wait(() => win.closed, "real command-O closed the little window");
      check("a real command-O key press promotes", !!tabFor(main, url("second-process")), urlsIn(main));
      check("main window takes focus after promoting", Services.focus.activeWindow === main, Services.focus.activeWindow?.location?.href);
    });
  }

  await scenario("left open", async () => {
    await openLittle(url("left-open"));
    // Long enough for the session store to record the open window.
    await sleep(3000);
  });
}

async function phaseTwo(mods) {
  const { BrowserWindowTracker, gZenSpaceRoutingManager: manager, littleWindows, promote } = mods;
  const { sleep, wait, openLittle } = harness(mods);
  await sleep(7000);

  await scenario("after restart", async () => {
    const windows = browserWindows();
    const saved = savedTabs(mods, windows);
    const urls = saved.map(t => t.url);
    check("no little window comes back after quit", windows.length === 1 && !urls.includes(url("left-open")), urls);
    check("normal tabs survive a restart", urls.includes(url("turned-off")), urls);
    check("a tab promoted right after load survives a restart", urls.includes(url("promote-key")), urls);
    check("a promoted tab keeps later navigation", urls.includes(url("navigated-after-promote")), urls);

    const routed = await IOUtils.readJSON(resultPath("routed.json"));
    const tab = saved.find(t => t.url === url("routed"));
    check("a tab promoted into a routed space survives a restart", !!tab, urls);
    check("it stays in that space and container", tab?.space === routed.space && tab?.container === routed.container, tab);
  });

  await scenario("duplicate tab shortcut after restart", async () => {
    const { CustomKeys } = mods;
    const [main] = browserWindows();
    await wait(() => keyBinding(main, "zen-duplicate-tab") === "accel,shift+J", "about:keyboard binding applied");
    check("an about:keyboard binding for Duplicate Tab survives a restart",
      keyBinding(main, "zen-duplicate-tab") === "accel,shift+J", keyBinding(main, "zen-duplicate-tab"));
    check("⌘⇧K is still Duplicate Tab's default after a restart",
      JSON.stringify(CustomKeys.getDefaultKey("zen-duplicate-tab")) === JSON.stringify({ modifiers: "accel,shift", key: "K" }),
      CustomKeys.getDefaultKey("zen-duplicate-tab"));
    CustomKeys.resetKey("zen-duplicate-tab");
    check("Reset in about:keyboard returns Duplicate Tab to ⌘⇧K",
      keyBinding(main, "zen-duplicate-tab") === "accel,shift+K" && keyBinding(main, "zen-close-all-unpinned-tabs") === "+",
      [keyBinding(main, "zen-duplicate-tab"), keyBinding(main, "zen-close-all-unpinned-tabs")]);
  });

  await scenario("promote with no main window", async () => {
    const [main] = browserWindows();
    await main.gZenWorkspaces.promiseInitialized;
    const win = await openLittle(url("no-main"));
    const idBefore = documentId(win.gBrowser.selectedBrowser);
    main.close();
    await wait(() => main.closed, "main window closed");
    await promote(win);
    await wait(() => win.closed, "little window closed");
    const opened = browserWindows().find(w => w.toolbar.visible);
    await wait(() => opened && tabFor(opened, url("no-main")), "new main window has the tab");
    check("promoting with no main window opens one", !!opened && !!tabFor(opened, url("no-main")));
    check("that promote doesn't reload", documentId(tabFor(opened, url("no-main"))?.linkedBrowser) === idBefore);
    await wait(() => littleWindows.size === 0, "little window forgotten");
    check("every little window is accounted for", littleWindows.size === 0, littleWindows.size);
  });

  await scenario("open in a chosen space with no main window", async () => {
    const main = browserWindows().find(w => w.toolbar.visible);
    await main.gZenWorkspaces.promiseInitialized;
    const chosen = main.gZenWorkspaces.getWorkspaces().find(space => space.uuid !== main.gZenWorkspaces.activeWorkspace);
    const win = await openLittle(url("no-main-chosen"));
    const idBefore = documentId(win.gBrowser.selectedBrowser);
    main.close();
    await wait(() => main.closed, "main window closed");

    const menu = win.document.getElementById("my-zen-space-menu");
    const shown = new Promise(resolve => menu.addEventListener("popupshown", resolve, { once: true }));
    menu.openPopup(win.document.getElementById("my-zen-promote"), "after_end");
    await Promise.race([shown, sleep(3000)]);
    const ids = [...menu.children].map(item => item.getAttribute("zen-workspace-id"));
    check("with no main window, the space menu lists the saved spaces", ids.includes(chosen?.uuid) && ids.length > 1, ids);
    menu.activateItem([...menu.children].find(item => item.getAttribute("zen-workspace-id") === chosen?.uuid));

    let opened;
    const inOpened = () => opened?.gZenWorkspaces?.allStoredTabs?.find(tab => tab.linkedBrowser.currentURI.spec === url("no-main-chosen"));
    await wait(() => (opened = browserWindows().find(w => w.toolbar.visible)) && inOpened() &&
      opened.gZenWorkspaces.activeWorkspace === chosen?.uuid, "new main window shows the chosen space");
    const adopted = inOpened();
    check("choosing a space with no main window opens one in that space",
      adopted?.getAttribute("zen-workspace-id") === chosen?.uuid && opened.gZenWorkspaces.activeWorkspace === chosen?.uuid,
      [adopted?.getAttribute("zen-workspace-id"), opened?.gZenWorkspaces.activeWorkspace, chosen?.uuid]);
    check("the page is selected there", opened?.gBrowser.selectedTab === adopted);
    check("that promote doesn't reload either", documentId(adopted?.linkedBrowser) === idBefore);
    await wait(() => littleWindows.size === 0, "chosen-space little window forgotten");
  });

  await scenario("links with no main window", async () => {
    const main = browserWindows().find(w => w.toolbar.visible);
    await main.gZenWorkspaces.promiseInitialized;
    // macOS keeps Zen running with no windows. Headless mode would quit.
    Services.startup.enterLastWindowClosingSurvivalArea();
    try {
      main.close();
      await wait(() => main.closed, "main window closed");
      check("no main window is open", !BrowserWindowTracker.getTopWindow({ private: false }));

      const first = await openLittle(url("no-main-link"), appleEventOpen);
      check("a link from another app opens a little window with no main window", first?.gBrowser.currentURI.spec === url("no-main-link"));
      check("it opens no main window", browserWindows().every(w => !w.toolbar.visible), browserWindows().length);
      const second = await openLittle(url("no-main-second"), appleEventOpen);
      check("with only little windows open, the next link gets its own", second && second !== first && littleWindows.size === 2, littleWindows.size);

      const routed = await IOUtils.readJSON(resultPath("routed.json"));
      manager.setDefaultExternalRoute(routed.space);
      const routedWin = await openLittle(url("no-main-routed"), appleEventOpen);
      manager.setDefaultExternalRoute(ROUTE_DEFAULT);
      check("it still uses the routed space's container", routedWin?.gBrowser.selectedTab.userContextId === routed.container,
        routedWin?.gBrowser.selectedTab.userContextId);

      // A URL rule still opens normally, which also brings back a main window.
      const route = manager.createNewRoute();
      manager.updateRoute({ ...route, reference: "no-main-rule", matchType: "contains", openIn: ROUTE_DEFAULT });
      const count = littleWindows.size;
      appleEventOpen(url("no-main-rule"));
      await wait(() => browserWindows().some(w => w.toolbar.visible && tabFor(w, url("no-main-rule"))), "rule link in a main window");
      manager.removeRoute(route.id);
      check("a URL rule still opens a main window", littleWindows.size === count &&
        browserWindows().some(w => w.toolbar.visible && tabFor(w, url("no-main-rule"))));
    } finally {
      for (const win of littleWindows.keys()) win.close();
      Services.startup.exitLastWindowClosingSurvivalArea();
    }
    await wait(() => littleWindows.size === 0, "little windows closed");
  });
}

async function phaseThree(mods) {
  const { BrowserWindowTracker } = mods;
  const { sleep, openLittle } = harness(mods);
  const main = BrowserWindowTracker.getTopWindow();
  await main.gZenWorkspaces.promiseInitialized;

  await scenario("crash", async () => {
    // Phase four starts with separate toolbars, where pins sit in the nav bar.
    const prefs = PathUtils.join(PathUtils.profileDir, "user.js");
    await IOUtils.writeUTF8(prefs, `${await IOUtils.readUTF8(prefs)}user_pref("zen.view.use-single-toolbar", false);\n`);
    await openLittle(url("crash-left-open"));
    // Long enough for the recovery file to pick up the window.
    await sleep(4000);
    const recovery = await IOUtils.readJSON(
      PathUtils.join(PathUtils.profileDir, "sessionstore-backups", "recovery.jsonlz4"),
      { decompress: true }
    );
    check("the recovery file records the little window", recovery.windows.some(win => win.extData?.littleZen), recovery.windows.length);
  });
  await save(true);
  killThisProcess();
}

async function phaseFour(mods) {
  const { sleep, wait } = harness(mods);
  await sleep(7000);

  await scenario("after crash", async () => {
    const windows = browserWindows();
    const urls = savedTabs(mods, windows).map(t => t.url);
    check("no little window comes back after a crash", windows.length === 1 && windows[0].toolbar.visible && !urls.includes(url("crash-left-open")), urls);
    check("main window tabs survive a crash", urls.includes(url("turned-off")), urls);
  });

  await scenario("pinned extensions in the nav bar", async () => {
    const [main] = browserWindows();
    check("separate toolbars are on", !Services.prefs.getBoolPref("zen.view.use-single-toolbar"));
    const close = main.document.getElementById("my-zen-close");
    check("the main window x survives restarting with separate toolbars", close?.getBoundingClientRect().width > 0 &&
      close.parentNode === main.gZenVerticalTabsManager.actualWindowButtons &&
      [...main.document.querySelectorAll(".titlebar-buttonbox")].every(node => main.getComputedStyle(node).display === "none"));
    const { widgets, nodeIn, pinned, shown, click, drag, commands } = await pinTools(mods, wait, main);
    await wait(() => widgets.every(widget => nodeIn(main, widget).parentNode.id === "nav-bar-customization-target" &&
      nodeIn(main, widget).getBoundingClientRect().width > 0), "pins shown in the nav bar");
    check("the nav bar shows pins in pinned order", shown(main, widgets[0]).join() === pinned().join(), [shown(main, widgets[0]), pinned()]);
    await click(main, widgets[0]);
    await wait(() => commands() === 1, "plain click ran the nav bar extension");
    check("a plain click still runs a nav bar pin", commands() === 1, commands());
    const before = pinned();
    await drag(main, before[2], before[0]);
    check("dragging a nav bar pin saves the order", pinned().join() === [before[2], before[0], before[1]].join(), [before, pinned()]);
    check("the nav bar shows the new order", shown(main, widgets[0]).join() === pinned().join(), shown(main, widgets[0]));
    check("dragging a nav bar pin doesn't run it", commands() === 1, commands());
    await snapshot(main, resultPath("pinned-order-nav-bar.png"));

    Services.prefs.setBoolPref("myzen.extensions.drag-reorder", false);
    try {
      const kept = pinned();
      await drag(main, kept[0], kept[2]);
      check("turning reordering off stops pin drags", pinned().join() === kept.join() &&
        widgets.every(widget => !nodeIn(main, widget).hasAttribute("my-zen-dragging")), pinned());
    } finally {
      Services.prefs.clearUserPref("myzen.extensions.drag-reorder");
    }
  });
}

let started = false;
const onReady = async win => {
  // Use fixtures rather than reading or changing the system clipboard.
  win.readFromClipboard = () => "";
  if (started) {
    return;
  }
  started = true;
  try {
    await [phaseOne, phaseTwo, phaseThree, phaseFour][PHASE - 1](modules());
  } catch (e) {
    check("fatal", false, `${e}\n${e?.stack}`);
  }
  await save(true);
  Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit);
};

if (PHASE && RESULTS_DIR) {
  Services.obs.addObserver(onReady, "browser-delayed-startup-finished");
}
