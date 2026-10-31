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

// macOS's virtual key code for O, and the widget flag for the left command key.
const NATIVE_KEY_O = 31;
const NATIVE_COMMAND = 0x4000;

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
