// ==UserScript==
// @name        Little Zen test harness
// @description Drives Little Zen end to end, then quits Zen
// ==/UserScript==

// This harness opens test links and quits Zen when it finishes, so it only runs
// when test/run.sh asks for it. Copied into a real profile, it does nothing.
const PHASE = Services.env.get("LITTLE_ZEN_PHASE");
const RESULTS_DIR = Services.env.get("LITTLE_ZEN_RESULTS");
const VISIBLE = Services.env.get("LITTLE_ZEN_VISIBLE") === "1";
const resultPath = name => PathUtils.join(RESULTS_DIR, name);

const url = name => `https://example.com/?${name}`;
const ROUTE_DEFAULT = "most-recent-space";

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
      "chrome://userscripts/content/littlezen.sys.mjs"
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
  win.gURLBar.inputField.dispatchEvent(
    new win.KeyboardEvent("keydown", {
      key: "Enter",
      keyCode: 13,
      bubbles: true,
      cancelable: true,
      ...options,
    })
  );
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
        win.document.getElementById("little-zen-promote"),
      `${link} loaded in its little window`
    );
    return win;
  };

  return { sleep, wait, openLittle };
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
    Services.prefs.setBoolPref("littlezen.enabled", false);
    externalOpen(url("turned-off"));
    await wait(() => urlsIn(main).includes(url("turned-off")), "link in main window");
    Services.prefs.clearUserPref("littlezen.enabled");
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

    check("non-web links open normally", direct("file:///tmp/little-zen", main) === main);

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
    win.document.getElementById("little-zen-promote").doCommand();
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

  await scenario("routed space", async () => {
    const identity = ContextualIdentityService.create("Little Zen test", "fingerprint", "blue");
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

  await scenario("palette opens", async () => {
    const win = await openLittle(url("palette"));
    const tabsBefore = urlsIn(main).length;
    check("the address bar is editable", !win.gURLBar.readOnly);
    runCommand(win, "cmd_newNavigatorTab");
    await wait(() => win.gURLBar.view.isOpen, "palette opened");
    check("command-T opens the palette", win.gURLBar.view.isOpen && win.gURLBar.focused, { open: win.gURLBar.view.isOpen, focused: win.gURLBar.focused });
    check("command-T opens no tab", win.gBrowser.tabs.length === 1 && urlsIn(main).length === tabsBefore);
    check("the palette starts empty", win.gURLBar.value === "", win.gURLBar.value);

    runCommand(win, "cmd_newNavigatorTab");
    await wait(() => !win.gURLBar.view.isOpen, "palette closed");
    check("command-T again closes the palette", !win.gURLBar.view.isOpen);
    await wait(() => win.gURLBar.value.includes("example.com"), "address restored");
    check("closing the palette restores the address", win.gURLBar.value.includes("example.com"), win.gURLBar.value);
    win.close();
    await wait(() => win.closed, "palette window closed");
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

    const terms = "little zen navigation test";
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
    const space = (await search(win, "new space")).filter(r => r.provider === "ZenUrlbarProviderGlobalActions");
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
    check("a popup with features stays a popup", !!real && !real.toolbar.visible, before);
    check("that popup isn't a little window", !littleWindows.has(real));
    real.close();
    await wait(() => real.closed, "real popup closed");
    win.close();
    await wait(() => win.closed, "opener window closed");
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
  const { littleWindows, promote } = mods;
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
}

async function phaseThree(mods) {
  const { BrowserWindowTracker } = mods;
  const { sleep, openLittle } = harness(mods);
  const main = BrowserWindowTracker.getTopWindow();
  await main.gZenWorkspaces.promiseInitialized;

  await scenario("crash", async () => {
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
  const { sleep } = harness(mods);
  await sleep(7000);

  await scenario("after crash", async () => {
    const windows = browserWindows();
    const urls = savedTabs(mods, windows).map(t => t.url);
    check("no little window comes back after a crash", windows.length === 1 && windows[0].toolbar.visible && !urls.includes(url("crash-left-open")), urls);
    check("main window tabs survive a crash", urls.includes(url("turned-off")), urls);
  });
}

let started = false;
const onReady = async () => {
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
