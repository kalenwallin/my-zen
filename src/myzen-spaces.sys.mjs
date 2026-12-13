// ==UserScript==
// @name        my-zen deferred spaces
// @description Creates other spaces' tab rows when those spaces are needed
// @version     0.1.0
// ==/UserScript==

// Saved in session files under the project's old name, Little Zen. Renaming
// it would lose the tabs of spaces that hadn't been opened before an update.
const KEY = "littleZenDeferredSpaces";
const PREF = "myzen.spaces.restore-on-demand";
const STRUCTURAL_SYNC = [
  "on_TabMove", "on_TabClose", "on_TabHide", "on_TabShow",
  "on_TabGroupCreate", "on_TabGroupRemoved", "on_TabGroupUpdate", "on_TabGroupMoved",
  "on_ZenTabRemovedFromSplit", "on_ZenSplitViewTabsSplit",
];
const records = new WeakMap();
const initialSpaces = new WeakMap();
export let installed = false;
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  ZenSessionStore: "resource:///modules/zen/ZenSessionManager.sys.mjs",
  ZenWindowSync: "resource:///modules/zen/ZenWindowSync.sys.mjs",
  ZenSpacesSyncApplier: "resource:///modules/zen/ZenSpacesSyncApplier.sys.mjs",
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  TabStateFlusher: "moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs",
});

const copy = value => structuredClone(value);
const windows = () => [...Services.wm.getEnumerator("navigator:browser")].filter(win =>
  !win.closed && win.toolbar.visible && win.gZenWorkspaces && !win.gZenWorkspaces.privateWindowOrDisabled
);
const metadata = data => Object.fromEntries(
  ["groups", "folders", "splitViews", "splitViewData"].map(key => [key, copy(data[key] ?? [])])
);
const mergeByID = (current = [], extra = [], key = "id") => {
  const ids = new Set(current.map(item => item[key]));
  return [...current, ...extra.filter(item => !ids.has(item[key]))];
};

function read(data) {
  const raw = data.extData?.[KEY];
  if (!raw) return null;
  const saved = JSON.parse(raw);
  if (saved.version !== 1 || !Array.isArray(saved.tabs)) throw new Error("Unknown deferred-space session format");
  return saved;
}

function mergeSaved(data) {
  const saved = read(data);
  if (!saved) return data;
  data.tabs = mergeByID(data.tabs, saved.tabs, "zenSyncId");
  const extra = relatedMetadata(saved, saved.tabs);
  for (const key of ["groups", "folders", "splitViews", "splitViewData"]) {
    data[key] = mergeByID(data[key], extra[key], key === "splitViewData" ? "groupId" : "id");
  }
  return data;
}

function relatedMetadata(record, tabs) {
  const groups = new Set(tabs.map(tab => tab.groupId).filter(Boolean));
  let size;
  do {
    size = groups.size;
    for (const folder of record.folders) {
      if (groups.has(folder.id) && folder.parentId) groups.add(folder.parentId);
    }
  } while (groups.size !== size);
  const ids = new Set(tabs.map(tab => tab.zenSyncId));
  const splits = new Set(tabs.map(tab => tab.splitViewId).filter(Boolean));
  return {
    groups: record.groups.filter(group => groups.has(group.id)),
    folders: record.folders.filter(folder => groups.has(folder.id)),
    splitViews: record.splitViews.filter(split => splits.has(split.id)),
    splitViewData: record.splitViewData.filter(split => groups.has(split.groupId) || split.tabs?.some(id => ids.has(id))),
  };
}

function mergeRoot(root) {
  for (const data of [...(root?.windows ?? []), ...(root?._closedWindows ?? [])]) mergeSaved(data);
  if (root?.deferredInitialState) mergeRoot(root.deferredInitialState);
  if (root?.lastSessionState) mergeRoot(root.lastSessionState);
  return root;
}

function saveRecord(win, record) {
  const existing = new Set(win.gZenWorkspaces.allStoredTabs.map(tab => tab.id));
  record.tabs = record.tabs.filter(tab => !existing.has(tab.zenSyncId));
  if (!record.tabs.length) {
    lazy.SessionStore.deleteCustomWindowValue(win, KEY);
    records.delete(win);
    return;
  }
  lazy.SessionStore.setCustomWindowValue(win, KEY, JSON.stringify(record));
}

export function getDeferredTabs(win) {
  return copy(records.get(win)?.tabs ?? []);
}

// Keep groups and split views intact if a tab in the unit must be present.
function partition(data, active) {
  const tabs = data.tabs ?? [];
  const keep = new Set(tabs.filter(tab => tab.zenEssential || !tab.zenWorkspace || tab.zenWorkspace === active));
  let changed;
  do {
    changed = false;
    const groups = new Set([...keep].map(tab => tab.groupId).filter(id => data.groups?.some(group => group.id === id)));
    const splits = new Set([...keep].map(tab => tab.splitViewId).filter(id => data.splitViews?.some(split => split.id === id)));
    for (const tab of tabs) {
      if (!keep.has(tab) && (groups.has(tab.groupId) || splits.has(tab.splitViewId))) {
        keep.add(tab); changed = true;
      }
    }
  } while (changed);
  return [tabs.filter(tab => keep.has(tab)), tabs.filter(tab => !keep.has(tab))];
}

function deferState(data, active) {
  const [immediate, deferred] = partition(data, active);
  if (!deferred.length) {
    if (data.extData) delete data.extData[KEY];
    return;
  }
  const saved = { version: 1, tabs: copy(deferred), ...metadata(data) };
  const selected = data.tabs[(data.selected || 1) - 1];
  data.tabs = immediate;
  if (data.selected) data.selected = Math.max(1, immediate.indexOf(selected) + 1);
  data.activeZenSpace = active;
  data.extData = { ...data.extData, [KEY]: JSON.stringify(saved) };
}

let restoring = 0;
let lookupNeedsRows = 0;
let closingOwner = null;

export function restoreSpace(win, spaceID) {
  const record = records.get(win);
  if (!record || restoring) return;
  const wanted = partition(record, spaceID)[0]
    .filter(tab => !win.document.getElementById(tab.zenSyncId));
  if (!wanted.length) return;
  const sources = new Map();
  // Pick up newer content from a loaded counterpart before creating a copy.
  for (let i = 0; i < wanted.length; i++) {
    for (const other of Services.prefs.getBoolPref("zen.window-sync.enabled", true) ? windows() : []) {
      if (other === win) continue;
      const tab = other.document.getElementById(wanted[i].zenSyncId);
      if (tab && !tab.closing && tab._zenContentsVisible) {
        wanted[i] = JSON.parse(lazy.SessionStore.getTabState(tab));
        sources.set(tab.id, tab);
        break;
      }
    }
  }
  restoring++;
  const priorClosing = Object.getOwnPropertyDescriptor(win, "_zenClosingWindow");
  // The native builder fires tab/group events. Suppress outbound sync until
  // every restored tab has its identity and session state.
  win._zenClosingWindow = true;
  try {
    const states = copy(wanted);
    const details = relatedMetadata(record, states);
    const tabs = win.gBrowser.createTabsForSessionRestore(true, 0, states, copy(details.groups), copy(details.splitViews));
    win.gZenFolders.restoreDataFromSessionStore(copy(details.folders));
    win.gZenViewSplitter.restoreDataFromSessionStore(copy(details.splitViewData));
    win.gBrowser.tabContainer._invalidateCachedTabs();
    win.gZenWorkspaces.allStoredTabs.forEach((tab, index) => { tab._index = index; });
    lazy.SessionStore.getCurrentState(true);
    tabs.forEach((tab, index) => lazy.SessionStore.setTabState(tab, states[index]));
    const ids = new Set(states.map(tab => tab.zenSyncId));
    record.tabs = record.tabs.filter(tab => !ids.has(tab.zenSyncId));
    saveRecord(win, record);
    for (const tab of tabs) {
      const source = sources.get(tab.id);
      if (!source?.linkedPanel || source.closing || source.documentGlobal._zenClosingWindow) continue;
      lazy.TabStateFlusher.flush(source.linkedBrowser).then(() => {
        if (!win.closed && !tab.closing && !tab.linkedPanel && !source.closing && !source.documentGlobal._zenClosingWindow) {
          lazy.SessionStore.setTabState(tab, lazy.SessionStore.getTabState(source));
        }
      }).catch(error => console.error("[MyZen] Deferred tab state refresh failed:", error));
    }
  } catch (error) {
    // Keep the saved payload authoritative if native construction fails.
    // Remove only rows this attempt created, with sync still suppressed.
    for (const state of wanted) {
      const tab = win.document.getElementById(state.zenSyncId);
      if (tab && win.gBrowser.isTab(tab)) win.gBrowser.removeTab(tab, { animate: false, skipPermitUnload: true });
    }
    throw error;
  } finally {
    if (priorClosing) Object.defineProperty(win, "_zenClosingWindow", priorClosing);
    else delete win._zenClosingWindow;
    restoring--;
  }
}

function spaceForItem(record, id) {
  return record.tabs.find(tab => tab.zenSyncId === id || tab.groupId === id || tab.splitViewId === id)?.zenWorkspace ??
    record.folders.find(folder => folder.id === id)?.workspaceId;
}

function attach(win) {
  if (records.has(win) || !win.gZenWorkspaces || win.gZenWorkspaces.privateWindowOrDisabled) return;
  const raw = lazy.SessionStore.getCustomWindowValue(win, KEY);
  if (!raw) return;
  const record = read({ extData: { [KEY]: raw } });
  const present = new Set(win.gZenWorkspaces.allStoredTabs.map(tab => tab.id));
  record.tabs = record.tabs.filter(tab => !present.has(tab.zenSyncId));
  if (!record.tabs.length) {
    lazy.SessionStore.deleteCustomWindowValue(win, KEY);
    return;
  }
  records.set(win, record);
  const spaces = win.gZenWorkspaces;
  const change = spaces.changeWorkspace;
  spaces.changeWorkspace = function (space, ...args) {
    if (space) restoreSpace(win, space.uuid);
    return change.call(this, space, ...args);
  };
  const remove = spaces.removeWorkspace;
  spaces.removeWorkspace = function (id, ...args) {
    restoreSpace(win, id);
    return remove.call(this, id, ...args);
  };
  const switchTo = win.switchToTabHavingURI;
  if (typeof switchTo === "function") {
    win.switchToTabHavingURI = function (uri, ...args) {
      const spec = typeof uri === "string" ? uri : uri.spec;
      const state = records.get(win)?.tabs.find(tab => tab.entries?.[(tab.index || 1) - 1]?.url === spec);
      if (state) restoreSpace(win, state.zenWorkspace);
      return switchTo.call(this, uri, ...args);
    };
  }
}

function syncDeferredState(tab) {
  if (restoring || !tab?.id || !tab.documentGlobal?.gBrowser?.isTab(tab) || tab.documentGlobal.gZenWorkspaces.privateWindowOrDisabled) return;
  for (const win of windows()) {
    const record = records.get(win);
    const index = record?.tabs.findIndex(state => state.zenSyncId === tab.id) ?? -1;
    if (index < 0) continue;
    record.tabs[index] = JSON.parse(lazy.SessionStore.getTabState(tab));
    saveRecord(win, record);
  }
}

function install() {
  const store = lazy.SessionStore;
  const zen = lazy.ZenSessionStore;
  const sync = lazy.ZenWindowSync;
  const methods = [
    [store, ["getCurrentState", "getWindowState", "setTabState", "setCustomWindowValue"]],
    [zen, ["saveState", "onCrashCheckpoints", "restoreNewWindow", "onRestoringClosedWindow"]],
    [sync, ["getItemFromWindow", "on_TabOpen", "on_SSWindowClosing", "propagateWorkspacesToAllWindows", "on_ZenTabIconChanged", "on_ZenTabLabelChanged", "setPinnedInitialState", ...STRUCTURAL_SYNC]],
    [lazy.BrowserWindowTracker, ["openWindow"]],
    [lazy.ZenSpacesSyncApplier, ["applyBatch"]],
  ];
  for (const [object, names] of methods) {
    for (const name of names) if (typeof object[name] !== "function") throw new Error(`Missing Zen method ${name}`);
  }
  const openWindow = lazy.BrowserWindowTracker.openWindow;
  lazy.BrowserWindowTracker.openWindow = function (options = {}) {
    const win = openWindow.call(this, options);
    const active = options.openerWindow?.gZenWorkspaces?.activeWorkspace;
    if (active) initialSpaces.set(win, active);
    return win;
  };
  const current = store.getCurrentState;
  store.getCurrentState = function (...args) { return mergeRoot(current.apply(this, args)); };
  const windowState = store.getWindowState;
  store.getWindowState = function (...args) { return mergeRoot(windowState.apply(this, args)); };
  const save = zen.saveState;
  zen.saveState = function (state, ...args) { return save.call(this, mergeRoot(state), ...args); };

  const checkpoints = zen.onCrashCheckpoints;
  zen.onCrashCheckpoints = function (state, ...args) {
    const result = checkpoints.call(this, state, ...args);
    for (const data of state?.windows ?? []) {
      if (!data.extData?.[KEY]) continue;
      // Disk saves already contain the full tab list. Trust that canonical
      // list, including edits made while this helper was disabled/uninstalled.
      if (Services.prefs.getBoolPref(PREF, true)) deferState(data, data.activeZenSpace);
      else delete data.extData[KEY];
    }
    for (const data of state?._closedWindows ?? []) {
      if (data.extData) delete data.extData[KEY];
    }
    return result;
  };
  const closed = zen.onRestoringClosedWindow;
  zen.onRestoringClosedWindow = function (data, ...args) {
    mergeSaved(data);
    if (data.extData) delete data.extData[KEY];
    return closed.call(this, data, ...args);
  };

  const restore = zen.restoreNewWindow;
  zen.restoreNewWindow = function (win, internal, ...args) {
    if (!Services.prefs.getBoolPref(PREF, true) || win.gZenWorkspaces?.privateWindowOrDisabled) {
      return restore.call(this, win, internal, ...args);
    }
    const initialize = internal.initializeWindow;
    internal.initializeWindow = function (target, state) {
      const data = state?.windows?.[0];
      if (target === win && data) {
        const active = initialSpaces.get(win) ?? win.opener?.gZenWorkspaces?.activeWorkspace ?? data.activeZenSpace;
        deferState(data, active);
      }
      return initialize.call(this, target, state);
    };
    try { return restore.call(this, win, internal, ...args); }
    finally { internal.initializeWindow = initialize; }
  };

  const item = sync.getItemFromWindow;
  sync.getItemFromWindow = function (win, id) {
    let found = item.call(this, win, id);
    if (!found && lookupNeedsRows && records.has(win)) {
      const closingTab = closingOwner?.document.getElementById(id);
      if (closingTab && !closingTab.linkedPanel) return null;
      const space = spaceForItem(records.get(win), id);
      if (space) restoreSpace(win, space);
      found = item.call(this, win, id);
    }
    return found;
  };
  for (const name of STRUCTURAL_SYNC) {
    const original = sync[name];
    sync[name] = function (...args) {
      lookupNeedsRows++;
      try { return original.apply(this, args); }
      finally { lookupNeedsRows--; }
    };
  }
  const close = sync.on_SSWindowClosing;
  sync.on_SSWindowClosing = function (event) {
    const previous = closingOwner;
    closingOwner = event.target.documentGlobal ?? event.target;
    for (const tab of closingOwner.gZenWorkspaces.allStoredTabs) syncDeferredState(tab);
    lookupNeedsRows++;
    try { return close.call(this, event); }
    finally { lookupNeedsRows--; closingOwner = previous; }
  };
  const propagate = sync.propagateWorkspacesToAllWindows;
  sync.propagateWorkspacesToAllWindows = function (spaces, ...args) {
    const ids = new Set(spaces.map(space => space.uuid));
    for (const win of windows()) {
      const record = records.get(win);
      if (!record) continue;
      record.tabs = record.tabs.filter(tab => ids.has(tab.zenWorkspace));
      saveRecord(win, record);
    }
    return propagate.call(this, spaces, ...args);
  };
  const open = sync.on_TabOpen;
  sync.on_TabOpen = function (event, ...args) {
    const tab = event.target;
    if (tab.id && !args[0]?.ignoreExistingId) return open.call(this, event, ...args);
    const synced = tab.pinned || !Services.prefs.getBoolPref("zen.window-sync.sync-only-pinned-tabs", false);
    if (!restoring && synced && !tab.hasAttribute("zen-essential") && tab.documentGlobal.gZenStartup?.isReady) {
      for (const win of windows()) {
        if (win !== tab.documentGlobal) restoreSpace(win, tab.getAttribute("zen-workspace-id"));
      }
    }
    return open.call(this, event, ...args);
  };
  for (const name of ["on_ZenTabIconChanged", "on_ZenTabLabelChanged", "setPinnedInitialState"]) {
    const original = sync[name];
    sync[name] = function (first, ...args) {
      const result = original.call(this, first, ...args);
      syncDeferredState(first.target ?? first);
      return result;
    };
  }

  const apply = lazy.ZenSpacesSyncApplier.applyBatch;
  lazy.ZenSpacesSyncApplier.applyBatch = function (incoming, ...args) {
    for (const win of windows()) {
      const record = records.get(win);
      if (!record) continue;
      for (const entry of incoming) {
        const space = spaceForItem(record, entry.id) ??
          (record.tabs.some(tab => tab.zenWorkspace === entry.id) ? entry.id : null);
        if (space) restoreSpace(win, space);
      }
    }
    return apply.call(this, incoming, ...args);
  };
  Services.obs.addObserver(win => {
    Promise.resolve(win.gZenStartup?.promiseInitialized).then(() => attach(win))
      .catch(error => console.error("[MyZen] Deferred space setup failed:", error));
  }, "browser-delayed-startup-finished");
  installed = true;
}

Services.obs.addObserver(function ready() {
  Services.obs.removeObserver(ready, "profile-after-change");
  try { install(); }
  catch (error) { console.error("[MyZen] Deferred spaces unavailable:", error); }
}, "profile-after-change");
