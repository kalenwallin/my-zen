// ==UserScript==
// @name Little Zen native window startup benchmark
// @description Measures native Zen window creation in an isolated profile
// ==/UserScript==

const output = Services.env.get("LITTLE_ZEN_BENCHMARK_RESULTS");
let started = false;

async function benchmark(main) {
  const { SessionStore } = ChromeUtils.importESModule(
    "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs"
  );
  const { ZenSessionStore } = ChromeUtils.importESModule(
    "resource:///modules/zen/ZenSessionManager.sys.mjs"
  );
  const { setTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const wait = async (condition, label, timeout = 60000) => {
    const start = Date.now();
    while (!condition()) {
      if (Date.now() - start > timeout) throw new Error(`Timed out: ${label}`);
      await sleep(20);
    }
  };
  const report = {
    version: Services.appinfo.version,
    build: Services.appinfo.appBuildID,
    defaultLazyPinned: Services.prefs.getDefaultBranch("").getBoolPref("browser.sessionstore.restore_pinned_tabs_on_demand"),
    samples: [],
  };
  const save = () => IOUtils.writeJSON(PathUtils.join(output, "windows.json"), report);
  await main.gZenStartup.promiseInitialized;
  await sleep(1000);
  const originalRestore = ZenSessionStore.restoreNewWindow;
  const records = new Map();
  ZenSessionStore.restoreNewWindow = function (win, internal, ...args) {
    const record = records.get(win);
    if (!record) return originalRestore.call(this, win, internal, ...args);
    const start = Date.now();
    const initialize = internal.initializeWindow;
    internal.initializeWindow = function (...params) {
      record.prepareState = Date.now() - start;
      const begin = Date.now();
      try { return initialize.apply(this, params); }
      finally { record.initializeState = Date.now() - begin; }
    };
    try { return originalRestore.call(this, win, internal, ...args); }
    finally {
      internal.initializeWindow = initialize;
      record.restoreTotal = Date.now() - start;
    }
  };
  const beforeShow = win => {
    const record = records.get(win);
    if (record) record.beforeShow = Date.now() - record.started;
  };
  const delayed = win => {
    const record = records.get(win);
    if (record) record.delayedStartup = Date.now() - record.started;
  };
  Services.obs.addObserver(beforeShow, "browser-window-before-show");
  Services.obs.addObserver(delayed, "browser-delayed-startup-finished");
  try {
    const counts = (Services.env.get("LITTLE_ZEN_BENCHMARK_TABS") || "0,100,551").split(",").map(Number);
    const samples = Number(Services.env.get("LITTLE_ZEN_BENCHMARK_SAMPLES") || 3);
    for (let index = main.gZenWorkspaces.getWorkspaces().length; index < 19; index++) {
      await main.gZenWorkspaces.createAndSaveWorkspace(`Benchmark Space ${index + 1}`);
    }
    const spaces = main.gZenWorkspaces.getWorkspaces().map(space => space.uuid);
    for (const count of counts) {
      for (const tab of [...main.gZenWorkspaces.allStoredTabs].filter(tab => tab.pinned)) {
        main.gBrowser.removeTab(tab, { animate: false });
      }
      const perSpace = Math.ceil(count / spaces.length);
      for (let index = 0; index < count; index++) {
        if (index % perSpace === 0) {
          await main.gZenWorkspaces.changeWorkspaceWithID(spaces[Math.floor(index / perSpace)]);
        }
        const tab = main.gBrowser.addTrustedTab(`data:text/html,<title>Benchmark ${index}</title>`, {
          inBackground: true, createLazyBrowser: true, skipAnimation: true,
        });
        tab.setAttribute("zen-workspace-id", main.gZenWorkspaces.activeWorkspace);
        main.gBrowser.pinTab(tab);
        if (index % 25 === 0) await sleep(0);
      }
      await main.gZenWorkspaces.changeWorkspaceWithID(spaces[0]);
      await wait(() => main.gZenWorkspaces.allStoredTabs.filter(tab => tab.pinned).length === count, `restoring ${count} pins`);
      await sleep(1000);
      for (let sample = 0; sample < samples; sample++) {
        const paired = Services.env.get("LITTLE_ZEN_BENCHMARK_PAIRED") === "1";
        // ABBA ordering reduces drift from warmup, load and thermal changes.
        if (paired) Services.prefs.setBoolPref("littlezen.window-performance.enabled", [1, 2].includes(sample % 4));
        if (Services.env.get("LITTLE_ZEN_BENCHMARK_PAIRED_SPACES") === "1") {
          Services.prefs.setBoolPref("littlezen.spaces.restore-on-demand", [1, 2].includes(sample % 4));
        }
        const profileMode = Services.env.get("LITTLE_ZEN_BENCHMARK_PROFILE");
        const profile = profileMode === "all" || (profileMode === "1" && sample === 0);
        if (profile) Services.profiler.StartProfiler(1000000, 1, ["js", "stackwalk"], ["GeckoMain"]);
        const record = { pinned: count, spaces: spaces.length, sample, started: Date.now() };
        report.samples.push(record);
        const win = main.OpenBrowserWindow();
        record.openCall = Date.now() - record.started;
        records.set(win, record);
        for (const [event, field] of [["DOMContentLoaded", "domContentLoaded"], ["load", "load"], ["MozAfterPaint", "firstPaint"]]) {
          win.addEventListener(event, () => { record[field] = Date.now() - record.started; }, { once: true });
        }
        await wait(() => win.gZenStartup?.isReady, "new window ready");
        record.ready = Date.now() - record.started;
        record.restoredPins = win.gZenWorkspaces.allStoredTabs.filter(tab => tab.pinned).length;
        record.restoredSpaces = win.gZenWorkspaces.getWorkspaces().length;
        const { getDeferredTabs, installed } = Services.env.get("LITTLE_ZEN_BENCHMARK_SCRIPT") === "1"
          ? ChromeUtils.importESModule("chrome://userscripts/content/littlezen-spaces.sys.mjs")
          : { getDeferredTabs: () => [] };
        record.deferredPins = getDeferredTabs(win).filter(tab => tab.pinned).length;
        record.deferralInstalled = installed;
        record.lazySpaces = !!installed && Services.prefs.getBoolPref("littlezen.spaces.restore-on-demand", true);
        record.savedPins = SessionStore.getWindowState(win).windows[0].tabs.filter(tab => tab.pinned).length;
        record.loadedPins = win.gZenWorkspaces.allStoredTabs.filter(tab => tab.pinned && tab.linkedPanel).length;
        record.lazyPinned = Services.prefs.getBoolPref("browser.sessionstore.restore_pinned_tabs_on_demand", false);
        record.unsynced = win.document.documentElement.hasAttribute("zen-unsynced-window");
        record.cacheActive = Object.hasOwn(win.customElements.get("zen-workspace").prototype, "querySelector");
        if (record.restoredPins + record.deferredPins !== count || record.savedPins !== count || record.restoredSpaces !== spaces.length || record.unsynced) {
          throw new Error("New window did not preserve the synced pins and spaces");
        }
        if (record.lazySpaces && record.restoredPins !== Math.min(count, perSpace)) throw new Error("Other spaces' tab rows were not deferred");
        if (profile) {
          await IOUtils.writeJSON(PathUtils.join(output, `profile-${count}-${sample}.json`), await Services.profiler.getProfileDataAsync());
          Services.profiler.StopProfiler();
        }
        if (count && sample >= samples - 2) {
          const title = `Benchmark ${count - 1}`;
          const deferred = getDeferredTabs(win).find(tab => decodeURIComponent(tab.entries?.[(tab.index || 1) - 1]?.url ?? "").includes(`<title>${title}</title>`));
          if (deferred) await win.gZenWorkspaces.changeWorkspaceWithID(deferred.zenWorkspace);
          const tab = win.gZenWorkspaces.allStoredTabs.find(tab => {
            if (!tab.pinned) return false;
            const state = JSON.parse(SessionStore.getTabState(tab));
            return decodeURIComponent(state.entries?.[(state.index || 1) - 1]?.url ?? "").includes(`<title>${title}</title>`);
          });
          if (!tab) throw new Error("Missing last benchmark pin");
          const state = JSON.parse(SessionStore.getTabState(tab));
          const expectedURL = Services.io.newURI(state.entries[(state.index || 1) - 1].url).spec;
          await win.gZenWorkspaces.changeWorkspaceWithID(tab.getAttribute("zen-workspace-id"));
          await win.gZenWorkspaces.switchTabIfNeeded(tab);
          try {
            await wait(() => tab.linkedBrowser.browsingContext?.currentWindowGlobal?.documentURI?.spec === expectedURL && tab.linkedBrowser.contentTitle === title, "deferred pin content restored", 10000);
          } finally {
            record.pinSelection = { expectedURL, actualURL: tab.linkedBrowser.currentURI.spec, title: tab.linkedBrowser.contentTitle, label: tab.label, selected: win.gBrowser.selectedTab === tab };
          }
          record.selectedPinRestored = win.gBrowser.selectedTab === tab && !!tab.linkedPanel;
          if (!record.selectedPinRestored) throw new Error("Deferred pin selection failed");
        }
        dump(`WINDOW ${JSON.stringify(record)}\n`);
        await save();
        win.close();
        await wait(() => win.closed, "benchmark window closed");
        records.delete(win);
        await sleep(500);
      }
    }
    report.done = true;
  } catch (error) {
    report.error = `${error}\n${error.stack}`;
  } finally {
    await save();
    Services.obs.removeObserver(beforeShow, "browser-window-before-show");
    Services.obs.removeObserver(delayed, "browser-delayed-startup-finished");
    ZenSessionStore.restoreNewWindow = originalRestore;
    Services.startup.quit(Ci.nsIAppStartup.eForceQuit);
  }
}

if (output) {
  Services.obs.addObserver(win => {
    if (started) return;
    started = true;
    benchmark(win).catch(error => Cu.reportError(error));
  }, "browser-delayed-startup-finished");
}
