// ==UserScript==
// @name        Little Zen PoC
// @description Throwaway test of the external link seam
// ==/UserScript==

// This harness opens test links and quits Zen when it finishes, so it only runs
// when poc/run.sh asks for it. Copied into a real profile, it does nothing.
const PHASE = Services.env.get("LITTLE_ZEN_PHASE");
const RESULTS_DIR = Services.env.get("LITTLE_ZEN_RESULTS");
const resultPath = name => PathUtils.join(RESULTS_DIR, name);

const FEATURES =
  "titlebar,close,resizable,minimizable,scrollbars,status,width=900,height=640";

const URL_A = "https://example.com/?little-a";
const URL_B = "https://example.com/?normal-b";
const URL_C = "https://example.com/?promote-c";
const URL_E = "https://example.com/?left-open-e";
const URL_D = "https://example.com/?promote-delayed-d";
const URL_D2 = "https://example.com/?navigated-after-promote";

const result = { phase: PHASE, loaderRan: true, scenarios: {}, errors: [] };
const save = () =>
  IOUtils.writeJSON(resultPath(`result-phase${PHASE}.json`), result);

let hookEnabled = true;
let hookCalls = 0;
let lastLittle = null;
const littleWindows = new Set();

function closeLittleWindowsAtQuit() {
  result.quitHookRan = true;
  result.quitHookClosed = 0;
  for (const win of littleWindows) {
    if (!win.closed) {
      win.close();
      result.quitHookClosed++;
    }
  }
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
  return { width: bitmap.width, height: bitmap.height };
}

function buildArgs(url) {
  const args = Cc["@mozilla.org/array;1"].createInstance(Ci.nsIMutableArray);
  const spec = Cc["@mozilla.org/supports-string;1"].createInstance(
    Ci.nsISupportsString
  );
  spec.data = url;
  args.appendElement(spec);
  args.appendElement(null); // extraOptions
  args.appendElement(null); // referrerInfo
  args.appendElement(null); // postData
  args.appendElement(null); // allowThirdPartyFixup
  args.appendElement(null); // userContextId
  args.appendElement(null); // originPrincipal
  args.appendElement(null); // originStoragePrincipal
  args.appendElement(Services.scriptSecurityManager.getSystemPrincipal());
  args.appendElement(
    Cc["@mozilla.org/supports-PRBool;1"].createInstance(Ci.nsISupportsPRBool)
  ); // allowInheritPrincipal
  args.appendElement(null); // csp
  return args;
}

function modules() {
  return {
    ...ChromeUtils.importESModule(
      "resource:///modules/BrowserWindowTracker.sys.mjs"
    ),
    ...ChromeUtils.importESModule(
      "resource:///modules/zen/spacerouting/ZenSpaceRoutingManager.sys.mjs"
    ),
    ...ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs"),
  };
}

function installHook({ BrowserWindowTracker, gZenSpaceRoutingManager }) {
  Services.obs.addObserver(closeLittleWindowsAtQuit, "quit-application-granted");
  const original = gZenSpaceRoutingManager.getWindowForExternalUri;
  gZenSpaceRoutingManager.getWindowForExternalUri = function (uri, fallback) {
    if (!hookEnabled) {
      return original.call(this, uri, fallback);
    }
    hookCalls++;
    lastLittle = BrowserWindowTracker.openWindow({
      openerWindow: fallback,
      all: false,
      features: FEATURES,
      args: buildArgs(uri.spec),
      zenSyncedWindow: false,
    });
    littleWindows.add(lastLittle);
    // handURIToExistingBrowser only calls browserDOMWindow.openURI on this.
    return { browserDOMWindow: { openURI: () => null } };
  };
}

function externalOpen(url) {
  const cmdLine = Cu.createCommandLine(
    [url],
    null,
    Ci.nsICommandLine.STATE_REMOTE_EXPLICIT
  );
  Cc["@mozilla.org/browser/final-clh;1"]
    .getService(Ci.nsICommandLineHandler)
    .handle(cmdLine);
}

function browserWindows() {
  return [...Services.wm.getEnumerator("navigator:browser")].filter(
    w => !w.closed
  );
}

const SessionStoreRef = () =>
  ChromeUtils.importESModule(
    "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs"
  ).SessionStore;

function describeTabs(win) {
  const ss = SessionStoreRef();
  return win.gBrowser.tabs.map(t => {
    let state = {};
    try {
      state = JSON.parse(ss.getTabState(t));
    } catch {}
    const entries = state.entries || [];
    return {
      currentURI: t.linkedBrowser.currentURI.spec,
      savedUrl: entries[(state.index || 1) - 1]?.url,
      entryCount: entries.length,
      selected: t.selected,
      pending: t.hasAttribute("pending"),
      pinned: t.pinned,
      empty: t.hasAttribute("zen-empty-tab"),
      essential: t.hasAttribute("zen-essential"),
      space: t.getAttribute("zen-workspace-id"),
      syncId: t.id,
      visible: t.visible,
    };
  });
}

async function readSessionFile(name) {
  const path = PathUtils.join(PathUtils.profileDir, name);
  try {
    const data = await IOUtils.readJSON(path, { decompress: true });
    const tabs = data.tabs || data.windows?.flatMap(w => w.tabs || []) || [];
    return tabs.map(t => ({
      url: (t.entries || [])[(t.index || 1) - 1]?.url,
      zenSyncId: t.zenSyncId,
      workspace: t.zenWorkspace,
      pinned: t.pinned,
      zenIsEmpty: t.zenIsEmpty,
      essential: t.zenEssential,
    }));
  } catch (e) {
    return `unreadable: ${e}`;
  }
}

const urlsIn = win =>
  win.gBrowser.tabs.map(t => t.linkedBrowser.currentURI.spec);

async function waitFor(setTimeout, condition, label, ms = 12000) {
  const started = Date.now();
  while (Date.now() - started < ms) {
    try {
      if (condition()) {
        return true;
      }
    } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  result.errors.push(`timed out: ${label}`);
  return false;
}

async function scenario(name, fn) {
  try {
    result.scenarios[name] = await fn();
  } catch (e) {
    result.errors.push(`${name}: ${e}\n${e?.stack}`);
  }
  await save();
}

async function phaseOne(mods) {
  const { BrowserWindowTracker, setTimeout } = mods;
  const wait = (c, l, ms) => waitFor(setTimeout, c, l, ms);
  installHook(mods);
  result.seamIsFunction =
    typeof mods.gZenSpaceRoutingManager.getWindowForExternalUri === "function";

  const main = BrowserWindowTracker.getTopWindow();
  await main.gZenWorkspaces.promiseInitialized;

  let littleA;
  await scenario("A_external_link_goes_to_little_window", async () => {
    const urlsBefore = urlsIn(main);
    externalOpen(URL_A);
    await wait(() => lastLittle, "little window A");
    littleA = lastLittle;
    await wait(
      () => littleA.gBrowser?.currentURI?.spec === URL_A,
      "URL A loaded in little window"
    );
    const root = littleA.document.documentElement;
    return {
      hookCalls,
      littleUrl: littleA.gBrowser.currentURI.spec,
      littleTabCount: littleA.gBrowser.tabs.length,
      toolbarVisible: littleA.toolbar.visible,
      popupWindowAttr: root.getAttribute("popup-window"),
      sidebarHidden: littleA.document.getElementById("navigator-toolbox")
        ?.getBoundingClientRect().width,
      contentWidth: littleA.gBrowser.selectedBrowser.getBoundingClientRect()
        .width,
      windowInnerWidth: littleA.innerWidth,
      containerId: littleA.gBrowser.selectedTab.userContextId,
      openerContainerId: main.gZenWorkspaces.getCurrentSpaceContainerId(),
      zenUnsynced: root.getAttribute("zen-unsynced-window"),
      urlbarReadOnly: littleA.gURLBar?.readOnly,
      mainGotUrl: urlsIn(main).includes(URL_A),
      mainTabsUnchanged: urlsIn(main).length === urlsBefore.length,
      topWindowIsStillMain: BrowserWindowTracker.getTopWindow() === main,
    };
  });

  await scenario("A2_rendered_image", async () => {
    await new Promise(r => setTimeout(r, 2500));
    return snapshot(littleA, resultPath("little.png"));
  });

  await scenario("B_normal_path_avoids_open_little_window", async () => {
    hookEnabled = false;
    externalOpen(URL_B);
    await wait(() => urlsIn(main).includes(URL_B), "URL B in main window");
    hookEnabled = true;
    return {
      mainGotUrl: urlsIn(main).includes(URL_B),
      littleTabCount: littleA.gBrowser.tabs.length,
      littleStillShows: littleA.gBrowser.currentURI.spec,
    };
  });

  await scenario("C_promote_without_reload", async () => {
    externalOpen(URL_C);
    await wait(
      () => lastLittle !== littleA && lastLittle.gBrowser?.currentURI?.spec === URL_C,
      "URL C loaded in little window"
    );
    const littleC = lastLittle;
    const browser = littleC.gBrowser.selectedBrowser;
    await wait(
      () =>
        browser.browsingContext?.currentWindowGlobal?.documentURI?.spec ===
        URL_C,
      "URL C committed"
    );
    const idBefore = browser.browsingContext.currentWindowGlobal.innerWindowId;
    const { TabStateFlusher } = ChromeUtils.importESModule(
      "moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs"
    );
    await TabStateFlusher.flush(browser);
    const spaceId = main.gZenWorkspaces.activeWorkspace;
    const sourceTabId = littleC.gBrowser.selectedTab.id;
    const sourceSpace =
      littleC.gBrowser.selectedTab.getAttribute("zen-workspace-id");
    const adopted = main.gBrowser.adoptTab(littleC.gBrowser.selectedTab, {
      selectTab: true,
      spaceId,
    });
    await wait(() => urlsIn(main).includes(URL_C), "URL C adopted into main");
    await wait(() => littleC.closed, "little window C closed after promote");
    const idAfter =
      adopted?.linkedBrowser?.browsingContext?.currentWindowGlobal
        ?.innerWindowId;
    return {
      mainGotUrl: urlsIn(main).includes(URL_C),
      adoptedReturnedTab: !!adopted,
      littleClosed: littleC.closed,
      sameDocumentNoReload: idBefore === idAfter,
      spaceId,
      sourceTabId,
      sourceSpace,
      adoptedId: adopted?.id,
      adoptedSpace: adopted?.getAttribute("zen-workspace-id"),
      adoptedVisible: adopted?.visible,
      adoptedHidden: adopted?.hidden,
      adoptedIsSelected: main.gBrowser.selectedTab === adopted,
      adoptedEmptyFlag: adopted?.hasAttribute("zen-empty-tab"),
      adoptedContainer: adopted?.userContextId,
      idBefore,
      idAfter,
    };
  });

  await scenario("D_close_little_leaves_main_alone", async () => {
    const urlsBefore = urlsIn(main);
    littleA.close();
    await wait(() => littleA.closed, "little window A closed");
    return {
      littleClosed: littleA.closed,
      mainOpen: !main.closed,
      mainTabsUnchanged: urlsIn(main).length === urlsBefore.length,
    };
  });

  await scenario("C1b_promote_after_delay_no_flush_then_navigate", async () => {
    const previous = lastLittle;
    externalOpen(URL_D);
    await wait(
      () => lastLittle !== previous && lastLittle?.gBrowser?.currentURI?.spec === URL_D,
      "URL D loaded in little window"
    );
    const littleD = lastLittle;
    await new Promise(r => setTimeout(r, 4000));
    const adopted = main.gBrowser.adoptTab(littleD.gBrowser.selectedTab, {
      selectTab: true,
      spaceId: main.gZenWorkspaces.activeWorkspace,
    });
    await wait(() => littleD.closed, "little window D closed");
    await new Promise(r => setTimeout(r, 1500));
    const ss = SessionStoreRef();
    const entriesAfterPromote = JSON.parse(ss.getTabState(adopted)).entries?.length;
    adopted.linkedBrowser.fixupAndLoadURIString(URL_D2, {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    });
    await wait(
      () => adopted.linkedBrowser.currentURI.spec === URL_D2,
      "URL D2 loaded after promote"
    );
    await new Promise(r => setTimeout(r, 3000));
    const state = JSON.parse(ss.getTabState(adopted));
    return {
      entriesAfterPromote,
      entriesAfterNavigate: state.entries?.length,
      savedUrl: state.entries?.[state.index - 1]?.url,
    };
  });

  await scenario("C2_session_view_before_quit", async () => {
    await new Promise(r => setTimeout(r, 3000));
    return describeTabs(main);
  });

  await scenario("E_left_open_at_quit", async () => {
    externalOpen(URL_E);
    const before = lastLittle;
    await wait(
      () => lastLittle?.gBrowser?.currentURI?.spec === URL_E,
      "URL E loaded in little window"
    );
    return { open: !lastLittle.closed, wasNewWindow: !!before };
  });

  result.finished = true;
  await save();
}

async function phaseTwo(mods) {
  const { setTimeout } = mods;
  await new Promise(r => setTimeout(r, 7000));
  await scenario("F_after_restart", async () => {
    const windows = browserWindows();
    const details = windows.flatMap(describeTabs);
    const allUrls = details.flatMap(d => [d.currentURI, d.savedUrl]);
    return {
      details,
      zenSessionFile: await readSessionFile("zen-sessions.jsonlz4"),
      windowCount: windows.length,
      popupWindows: windows.filter(w => !w.toolbar.visible).length,
      littleEReturned: allUrls.includes(URL_E),
      littleAReturned: allUrls.includes(URL_A),
      mainKeptNormalTab: allUrls.includes(URL_B),
      mainKeptPromotedTab: allUrls.includes(URL_C),
      mainKeptDelayedPromotedTab: allUrls.includes(URL_D2),
      allUrls,
    };
  });
  result.finished = true;
  await save();
}

let started = false;
const onReady = async () => {
  if (started) {
    return;
  }
  started = true;
  try {
    await (PHASE === "1" ? phaseOne : phaseTwo)(modules());
  } catch (e) {
    result.errors.push(`fatal: ${e}\n${e?.stack}`);
    await save();
  }
  Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit);
};

if (PHASE && RESULTS_DIR) {
  save();
  Services.obs.addObserver(onReady, "browser-delayed-startup-finished");
}
