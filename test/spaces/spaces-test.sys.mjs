// ==UserScript==
// @name Little Zen deferred space integration tests
// ==/UserScript==
const PHASE = Number(Services.env.get("LITTLE_ZEN_SPACES_PHASE"));
const DIR = Services.env.get("LITTLE_ZEN_SPACES_RESULTS");
const checks = [];
const { setTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
const { SessionStore } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionStore.sys.mjs");
const { ZenSessionStore } = ChromeUtils.importESModule("resource:///modules/zen/ZenSessionManager.sys.mjs");
const { ZenWindowSync } = ChromeUtils.importESModule("resource:///modules/zen/ZenWindowSync.sys.mjs");
const { ZenSpacesSyncApplier } = ChromeUtils.importESModule("resource:///modules/zen/ZenSpacesSyncApplier.sys.mjs");
const { ContextualIdentityService } = ChromeUtils.importESModule("moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs");
const { getDeferredTabs } = Services.env.get("LITTLE_ZEN_SPACES_NO_HELPER") === "1"
  ? { getDeferredTabs: () => [] }
  : ChromeUtils.importESModule("chrome://userscripts/content/littlezen-spaces.sys.mjs");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const path = name => PathUtils.join(DIR, name);
const save = done => IOUtils.writeUTF8(path(`checks-${PHASE}.txt`), checks.join("\n") + (done ? "\nDONE\n" : "\n"));
function check(name, pass, detail = "") {
  checks.push(`${pass ? "PASS" : "FAIL"} ${name}${pass ? "" : ` ${JSON.stringify(detail)}`}`);
  if (!pass) throw new Error(name);
}
async function wait(predicate, label) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > 15000) throw new Error(`Timed out: ${label}`);
    await sleep(20);
  }
}
const tabs = win => win.gZenWorkspaces.allStoredTabs.filter(tab => tab.pinned && !tab.hasAttribute("zen-empty-tab"));
const state = win => SessionStore.getWindowState(win).windows[0];
const savedPins = win => state(win).tabs.filter(tab => tab.pinned && !tab.zenIsEmpty);
const newWindow = async main => {
  const win = main.OpenBrowserWindow();
  await wait(() => win.gZenStartup?.isReady, "new window ready");
  await sleep(100);
  return win;
};
const page = title => `data:text/html,${encodeURIComponent(`<title>${title}</title><p>${title}</p>`)}`;
async function pin(win, title) {
  const tab = win.gBrowser.addTrustedTab(page(title), { inBackground: true, createLazyBrowser: true, skipAnimation: true, userContextId: win.gZenWorkspaces.getActiveWorkspace().containerTabId ?? 0 });
  tab.setAttribute("zen-workspace-id", win.gZenWorkspaces.activeWorkspace);
  win.gBrowser.pinTab(tab);
  await wait(() => !!tab.id, "pin sync id");
  return tab;
}
async function verifyPage(win, id, title) {
  const deferred = getDeferredTabs(win).find(tab => tab.zenSyncId === id);
  if (deferred) await win.gZenWorkspaces.changeWorkspaceWithID(deferred.zenWorkspace);
  const tab = win.document.getElementById(id);
  check(`tab ${title} has an object when requested`, !!tab);
  await win.gZenWorkspaces.switchTabIfNeeded(tab);
  try { await wait(() => tab.linkedBrowser.contentTitle === title, `${title} content restored`); }
  catch (error) {
    await IOUtils.writeJSON(path(`failed-page-${PHASE}.json`), { title, actualTitle: tab.linkedBrowser.contentTitle, url: tab.linkedBrowser.currentURI.spec, state: JSON.parse(SessionStore.getTabState(tab)) });
    throw error;
  }
  check(`tab ${title} loads its saved page`, tab.linkedBrowser.contentTitle === title);
  return tab;
}

async function phaseOne(main) {
  const first = main.gZenWorkspaces.getActiveWorkspace();
  const spaces = [first.uuid];
  for (let i = 1; i < 4; i++) spaces.push((await main.gZenWorkspaces.createAndSaveWorkspace(`Deferred ${i}`)).uuid);
  const identity = ContextualIdentityService.create("Deferred test", "fingerprint", "blue");
  const containerSpace = main.gZenWorkspaces.getWorkspaceFromId(spaces[2]);
  containerSpace.containerTabId = identity.userContextId;
  await main.gZenWorkspaces.saveWorkspace(containerSpace);
  const ids = [];
  for (let s = 0; s < spaces.length; s++) {
    await main.gZenWorkspaces.changeWorkspaceWithID(spaces[s]);
    const group = [];
    for (let t = 0; t < (s === 2 ? 5 : 3); t++) group.push(await pin(main, `space-${s}-pin-${t}`));
    ids.push(group.map(tab => tab.id));
    if (s === 2) {
      const folder = main.gZenFolders.createFolder(group.slice(0, 2), { label: "Deferred folder", workspaceId: spaces[s] });
      const parent = main.gZenFolders.createFolder([], { label: "Parent folder", workspaceId: spaces[s] });
      parent.appendChild(folder);
      main.gBrowser.tabContainer._invalidateCachedTabs();
      main.gZenViewSplitter.splitTabs(group.slice(3, 5));
      await IOUtils.writeJSON(path("folder.json"), { id: folder.id, parent: parent.id });
    }
  }
  await main.gZenWorkspaces.changeWorkspaceWithID(spaces[0]);
  const essential = await pin(main, "essential");
  main.gZenPinnedTabManager.addToEssentials(essential);
  await sleep(500);
  const history = main.document.getElementById(ids[3][1]);
  const historyState = JSON.parse(SessionStore.getTabState(history));
  const originalEntry = historyState.entries[0];
  historyState.entries = [{ ...originalEntry, url: page("earlier-history"), title: "earlier-history" }, { ...originalEntry, url: page("space-3-pin-1"), title: "space-3-pin-1" }];
  historyState.index = 2;
  historyState.extData = { deferredTest: "preserved" };
  SessionStore.setTabState(history, historyState);
  const fixture = { spaces, ids, essential: essential.id, expected: ids.flat().length + 1, container: identity.userContextId };
  await IOUtils.writeJSON(path("fixture.json"), fixture);

  const win = await newWindow(main);
  check("new window creates only current-space pins and Essentials", tabs(win).length === 4, tabs(win).map(tab => tab.id));
  check("other spaces retain all remaining deferred pins", getDeferredTabs(win).filter(tab => !tab.zenIsEmpty).length === fixture.expected - 4);
  check("normal session state includes every deferred pin", savedPins(win).length === fixture.expected, savedPins(win).length);
  check("all spaces remain available", win.gZenWorkspaces.getWorkspaces().length === 4);
  check("Essentials are immediately available", !!win.document.getElementById(essential.id));

  await win.gZenWorkspaces.changeWorkspaceWithID(spaces[1]);
  check("visiting a space creates just its pins", ids[1].every(id => win.document.getElementById(id)) && !win.document.getElementById(ids[3][0]));
  const before = tabs(win).length;
  await win.gZenWorkspaces.changeWorkspaceWithID(spaces[0]);
  await win.gZenWorkspaces.changeWorkspaceWithID(spaces[1]);
  check("revisiting a space creates no duplicate tabs", tabs(win).length === before);
  await verifyPage(win, ids[1][1], "space-1-pin-1");

  const third = await newWindow(win);
  check("a window opened from a partial window uses its current space", ids[1].every(id => third.document.getElementById(id)) && !third.document.getElementById(ids[0][0]));
  check("a partial opener passes all deferred tabs into another window", savedPins(third).length === fixture.expected);
  if (!third.gURLBar.hasAttribute("zen-newtab")) third.document.getElementById("cmd_newNavigatorTab").doCommand();
  await wait(() => third.gURLBar.view.isOpen, "palette opened before search");
  check("new-window palette input is editable", !third.gURLBar.readOnly);
  const { UrlbarShared } = ChromeUtils.importESModule("chrome://browser/content/urlbar/UrlbarShared.mjs");
  const isTabSwitch = result => result.type === UrlbarShared.RESULT_TYPE.TAB_SWITCH || result.commandId?.startsWith("littlezen:deferred-tab:");
  const localTarget = await verifyPage(third, ids[1][0], "space-1-pin-0");
  const localDocument = localTarget.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId;
  await verifyPage(third, ids[1][1], "space-1-pin-1");
  const remoteTarget = main.document.getElementById(ids[3][0]);
  const localLabel = localTarget.zenStaticLabel;
  const remoteLabel = remoteTarget.zenStaticLabel;
  const queryTitle = "lz local title";
  const searchTitle = async () => {
    await third.gURLBar.search("LZ local TITLE");
    await third.gURLBar.lastQueryContextPromise;
  };
  try {
    localTarget.zenStaticLabel = `${queryTitle} current`;
    remoteTarget.zenStaticLabel = queryTitle;
    ZenWindowSync.on_ZenTabLabelChanged({ target: remoteTarget });
    if (!third.gURLBar.hasAttribute("zen-newtab")) third.document.getElementById("cmd_newNavigatorTab").doCommand();
    await searchTitle();
    const preferred = third.gURLBar.view.visibleResults;
    check("a current-space sidebar title beats an exact title in an unopened space", preferred[0]?.type === UrlbarShared.RESULT_TYPE.TAB_SWITCH && preferred[0].payload.title === `${queryTitle} current` && preferred[0].payload.url === page("space-1-pin-0"), preferred.map(r => ({ id: r.commandId, title: r.payload.title, prettyName: r.payload.prettyName })));
    check("title matching keeps one tab row and the fresh-page choice", preferred.filter(isTabSwitch).length === 1 && preferred.some(r => r.heuristic));
    check("ranking current-space titles leaves other spaces unopened", !third.document.getElementById(ids[3][0]));
    await IOUtils.writeJSON(path("current-space-title.json"), preferred.map(r => ({ id: r.commandId, title: r.payload.title, url: r.payload.url })));
    for (const type of ["keydown", "keyup"]) third.gURLBar.inputField.dispatchEvent(new third.KeyboardEvent(type, { key: "Enter", keyCode: 13, bubbles: true, cancelable: true }));
    await wait(() => third.gBrowser.selectedTab === localTarget && !third.gURLBar.hasAttribute("zen-newtab"), "Enter selected the current-space title match");
    check("Enter switches to the current-space title without reloading or changing space", third.gZenWorkspaces.activeWorkspace === spaces[1] && localTarget.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId === localDocument);
    third.document.getElementById("cmd_newNavigatorTab").doCommand();
    await searchTitle();
    check("the selected tab is excluded so another space remains a fallback", third.gURLBar.view.visibleResults[0]?.commandId === `littlezen:deferred-tab:${ids[3][0]}`);
    third.gURLBar.searchMode = { source: UrlbarShared.RESULT_SOURCE.TABS };
    await searchTitle();
    check("explicit tab search retains the matching unopened-space title", third.gURLBar.view.visibleResults.some(r => r.commandId === `littlezen:deferred-tab:${ids[3][0]}`));
  } finally {
    third.gURLBar.searchMode = null;
    localTarget.zenStaticLabel = localLabel;
    remoteTarget.zenStaticLabel = remoteLabel;
    ZenWindowSync.on_ZenTabLabelChanged({ target: remoteTarget });
    third.gURLBar._zenHandleUrlbarClose?.();
    await third.gZenWorkspaces.switchTabIfNeeded(third.document.getElementById(ids[1][1]));
    await wait(() => !third.gURLBar._gotTabSelect && !third.gURLBar.hasAttribute("zen-newtab"), "title test selection settled");
    third.document.getElementById("cmd_newNavigatorTab").doCommand();
    await wait(() => third.gURLBar.view.isOpen && third.gURLBar.hasAttribute("zen-newtab"), "palette reopened after title search");
  }
  const maxResultsPref = "browser.urlbar.maxRichResults";
  const hadMaxResults = Services.prefs.prefHasUserValue(maxResultsPref);
  const oldMaxResults = Services.prefs.getIntPref(maxResultsPref);
  try {
    Services.prefs.setIntPref(maxResultsPref, 3);
    await third.gURLBar.search("space-");
    await third.gURLBar.lastQueryContextPromise;
    const limited = third.gURLBar.view.visibleResults;
    await IOUtils.writeJSON(path("single-deferred-match.json"), limited.map(r => ({ id: r.commandId, type: r.type, heuristic: r.heuristic, url: r.payload.url })));
    check("many deferred and native matches leave only one Switch to Tab row", limited.filter(isTabSwitch).length === 1, limited.map(r => r.commandId));
    check("current-space matches beat deferred matches in a short list", limited[0]?.type === UrlbarShared.RESULT_TYPE.TAB_SWITCH && ids[1].some(id => third.document.getElementById(id)?.linkedBrowser.currentURI.spec === limited[0].payload.url));
    check("tab matches cannot push the fresh-page heuristic out of a short list", limited[1]?.heuristic && limited.length <= 3);
    check("limiting results leaves unopened spaces deferred", !third.document.getElementById(ids[3][0]));
    third.gURLBar.searchMode = { source: UrlbarShared.RESULT_SOURCE.TABS };
    await third.gURLBar.search("space-");
    await third.gURLBar.lastQueryContextPromise;
    check("explicit tab search keeps multiple unopened-space matches", third.gURLBar.view.visibleResults.filter(isTabSwitch).length > 1);
  } finally {
    third.gURLBar.searchMode = null;
    if (hadMaxResults) Services.prefs.setIntPref(maxResultsPref, oldMaxResults);
    else Services.prefs.clearUserPref(maxResultsPref);
  }
  third.gURLBar.searchMode = { source: UrlbarShared.RESULT_SOURCE.ZEN_ACTIONS };
  await third.gURLBar.search("zzzz-no-matching-action-zzzz");
  await third.gURLBar.lastQueryContextPromise;
  check("an unmatched command query hides the pinned previous-tab option", !third.gURLBar.view.visibleResults.some(result => result.commandId === "littlezen:previous-tab"));
  check("an empty results list keeps the typed query editable", third.gURLBar.value === "zzzz-no-matching-action-zzzz" && third.gURLBar.hasAttribute("zen-newtab"));
  third.gURLBar.searchMode = null;
  await third.gURLBar.search("");
  await third.gURLBar.lastQueryContextPromise;
  const input = third.gURLBar.inputField;
  const query = "space-3-pin-2";
  input.dispatchEvent(new third.KeyboardEvent("keydown", { key: "s", bubbles: true, cancelable: true }));
  input.dispatchEvent(new third.InputEvent("beforeinput", { inputType: "insertText", data: query, bubbles: true, cancelable: true }));
  input.setRangeText(query, input.selectionStart, input.selectionEnd, "end");
  input.dispatchEvent(new third.InputEvent("input", { inputType: "insertText", data: query, bubbles: true }));
  try { await wait(() => third.gURLBar.view.visibleResults.some(result => result.commandId === `littlezen:deferred-tab:${ids[3][2]}`), "deferred tab search result"); }
  catch (error) {
    await IOUtils.writeJSON(path("palette-failure.json"), { value: input.value, readOnly: third.gURLBar.readOnly, focused: third.gURLBar.focused, zenNewTab: third.gURLBar.hasAttribute("zen-newtab"), visible: third.gURLBar.view.visibleResults.map(result => ({ id: result.commandId, title: result.payload.prettyName, url: result.payload.url })), wrapper: third.gURLBar.view.onQueryResults.toString().includes("getDeferredTabs") });
    throw error;
  }
  await third.gURLBar.lastQueryContextPromise;
  const result = third.gURLBar.view.visibleResults.find(result => result.commandId === `littlezen:deferred-tab:${ids[3][2]}`);
  check("Cmd+T can find a tab in an unopened space", !!result, { deferred: getDeferredTabs(third).map(tab => ({ id: tab.zenSyncId, url: tab.entries?.[(tab.index || 1) - 1]?.url })), visible: third.gURLBar.view.visibleResults.map(result => ({ id: result.commandId, title: result.payload.prettyName, url: result.payload.url })), query: third.gURLBar.value });
  check("searching does not create unopened tab rows", !third.document.getElementById(ids[3][2]));
  check("an unopened-space tab ranks above a new-page search", third.gURLBar.view.visibleResults[0]?.commandId === result.commandId);
  for (const type of ["keydown", "keyup"]) input.dispatchEvent(new third.KeyboardEvent(type, { key: "Enter", keyCode: 13, bubbles: true, cancelable: true }));
  await wait(() => third.gBrowser.selectedTab.id === ids[3][2] && !third.gURLBar.hasAttribute("zen-newtab"), "typed Enter restored deferred tab");
  check("Cmd+T restores and selects the deferred tab locally", third.gBrowser.selectedTab.id === ids[3][2] && third.gZenWorkspaces.activeWorkspace === spaces[3]);
  third.close(); await wait(() => third.closed, "third window closed");

  const renamed = main.document.getElementById(ids[3][0]);
  renamed.zenStaticLabel = "Deferred renamed";
  ZenWindowSync.on_ZenTabLabelChanged({ target: renamed });
  check("renaming an unopened tab updates saved metadata", getDeferredTabs(win).find(tab => tab.zenSyncId === renamed.id)?.zenStaticLabel === "Deferred renamed");
  check("renaming does not create the unopened space", !win.document.getElementById(renamed.id));

  await win.gZenWorkspaces.changeWorkspaceWithID(spaces[2]);
  const folder = await IOUtils.readJSON(path("folder.json"));
  check("deferred folders keep their identity and children", win.document.getElementById(folder.id)?.tabs.some(tab => tab.id === ids[2][0]));
  check("deferred folders keep their nesting", win.document.getElementById(folder.id)?.parentElement.closest("zen-folder")?.id === folder.parent);
  check("deferred tabs keep their container", win.document.getElementById(ids[2][0]).userContextId === fixture.container);
  check("deferred split views keep their tabs and layout", win.gZenViewSplitter.storeDataForSessionStore().some(split => split.tabs.includes(ids[2][3]) && split.tabs.includes(ids[2][4])));
  const containerWindow = await newWindow(win);
  check("new windows use the opener's container space", containerWindow.gZenWorkspaces.activeWorkspace === spaces[2] && ids[2].every(id => containerWindow.document.getElementById(id)?.userContextId === fixture.container));
  containerWindow.close(); await wait(() => containerWindow.closed, "container test window closed");

  await main.gZenWorkspaces.changeWorkspaceWithID(spaces[2]);
  const temporary = await pin(main, "temporary-close");
  const incomingDelete = await pin(main, "temporary-incoming-delete");
  await main.gZenWorkspaces.changeWorkspaceWithID(spaces[0]);
  const scratch = await newWindow(main);
  check("sync test starts with the affected space deferred", !scratch.document.getElementById(temporary.id));
  const temporaryID = temporary.id;
  main.gBrowser.removeTab(temporary, { animate: false });
  await wait(() => !savedPins(scratch).some(tab => tab.zenSyncId === temporaryID), "closed tab removed from deferred copy");
  check("closing a tab in another window removes its deferred copy", !savedPins(scratch).some(tab => tab.zenSyncId === temporaryID));
  const moved = main.document.getElementById(ids[2][2]);
  main.gZenWorkspaces.moveTabToWorkspace(moved, spaces[0]);
  await wait(() => scratch.document.getElementById(moved.id)?.getAttribute("zen-workspace-id") === spaces[0], "moved tab synchronized");
  check("moving tabs between spaces stays synchronized", scratch.document.getElementById(moved.id).getAttribute("zen-workspace-id") === spaces[0]);
  main.gZenWorkspaces.moveTabToWorkspace(moved, spaces[2]);
  await wait(() => scratch.document.getElementById(moved.id)?.getAttribute("zen-workspace-id") === spaces[2], "moved tab returned");
  scratch.close(); await wait(() => scratch.closed, "sync test window closed");
  const receiver = await newWindow(main);
  check("incoming sync test starts with its target deferred", !receiver.document.getElementById(incomingDelete.id));
  const removedID = incomingDelete.id;
  const failures = await ZenSpacesSyncApplier.applyBatch([{ id: removedID, deleted: true }]);
  await wait(() => !savedPins(receiver).some(tab => tab.zenSyncId === removedID), "incoming deletion applied to deferred tab");
  check("incoming sync deletion removes a deferred tab without resurrection", !failures.length && !savedPins(receiver).some(tab => tab.zenSyncId === removedID));
  receiver.close(); await wait(() => receiver.closed, "incoming sync test window closed");
  await win.gZenWorkspaces.changeWorkspaceWithID(spaces[1]);
  check("fourth space is still deferred before original window closes", !win.document.getElementById(ids[3][0]));
  main.close(); await wait(() => main.closed, "original window closed");
  await sleep(500);
  check("closing original window preserves every pin", savedPins(win).length === fixture.expected);
  check("unloaded tabs remain deferred after original window closes", getDeferredTabs(win).some(tab => tab.zenSyncId === ids[3][0]));
  ZenSessionStore.saveState(SessionStore.getCurrentState(true));
  check("Zen's sidebar file data contains all pins", ZenSessionStore.getSidebarData().tabs.filter(tab => tab.pinned && !tab.zenIsEmpty).length === fixture.expected);
  await sleep(1500);
}

async function afterRestart(main, crash) {
  const fixture = await IOUtils.readJSON(path("fixture.json"));
  check(`${crash ? "crash" : "restart"} preserves all pinned tabs`, savedPins(main).length === fixture.expected, savedPins(main).length);
  check(`${crash ? "crash" : "restart"} preserves all spaces`, main.gZenWorkspaces.getWorkspaces().length === 4);
  check(`${crash ? "crash" : "restart"} keeps unopened spaces deferred`, getDeferredTabs(main).some(tab => tab.zenSyncId === fixture.ids[3][0]));
  if (crash) {
    const tab = await verifyPage(main, fixture.ids[3][0], "space-3-pin-0");
    check("renamed metadata survives crash and deferred restoration", tab.zenStaticLabel === "Deferred renamed");
    const history = await verifyPage(main, fixture.ids[3][1], "space-3-pin-1");
    const saved = JSON.parse(SessionStore.getTabState(history));
    check("deferred restoration preserves complete session history", saved.entries.length === 2 && saved.index === 2);
    check("deferred restoration preserves extension tab values", SessionStore.getCustomTabValue(history, "deferredTest") === "preserved");
  }
}

async function withoutHelper(main) {
  const fixture = await IOUtils.readJSON(path("fixture.json"));
  check("uninstalling the helper restores every pin normally", tabs(main).length === fixture.expected);
  check("uninstalling the helper keeps all spaces", main.gZenWorkspaces.getWorkspaces().length === 4);
  main.gBrowser.removeTab(main.document.getElementById(fixture.ids[0][0]), { animate: false });
  fixture.deleted = fixture.ids[0][0]; fixture.expected--;
  await IOUtils.writeJSON(path("fixture.json"), fixture);
  ZenSessionStore.saveState(SessionStore.getCurrentState(true));
  await sleep(1500);
}

async function reinstalled(main) {
  const fixture = await IOUtils.readJSON(path("fixture.json"));
  check("reinstalling preserves edits made without the helper", savedPins(main).length === fixture.expected);
  check("reinstalling does not resurrect a deleted deferred tab", !savedPins(main).some(tab => tab.zenSyncId === fixture.deleted));
  Services.prefs.setBoolPref("littlezen.spaces.restore-on-demand", false);
  const win = await newWindow(main);
  check("disabling the preference creates all tabs normally", tabs(win).length === fixture.expected && getDeferredTabs(win).length === 0);
  win.close(); await wait(() => win.closed, "disabled test window closed");
  Services.prefs.clearUserPref("littlezen.spaces.restore-on-demand");
}

async function phaseThree(main) {
  const fixture = await IOUtils.readJSON(path("fixture.json"));
  const win = await newWindow(main);
  main.close(); await wait(() => main.closed, "pre-crash original window closed");
  check("last window retains deferred pins before crash", getDeferredTabs(win).some(tab => tab.zenSyncId === fixture.ids[3][0]));
  ZenSessionStore.saveState(SessionStore.getCurrentState(true));
  await sleep(2500);
  const recovery = await IOUtils.readJSON(PathUtils.join(PathUtils.profileDir, "sessionstore-backups", "recovery.jsonlz4"), { decompress: true });
  check("crash recovery contains all pinned tabs", recovery.windows.some(data => data.tabs.filter(tab => tab.pinned && !tab.zenIsEmpty).length === fixture.expected));
  await save(true);
  const process = Cc["@mozilla.org/process/util;1"].createInstance(Ci.nsIProcess);
  const kill = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  kill.initWithPath("/bin/kill"); process.init(kill);
  process.run(false, ["-9", `${Services.appinfo.processID}`], 2);
}

let started = false;
if (PHASE && DIR) Services.obs.addObserver(async main => {
  main.readFromClipboard = () => "";
  if (started) return;
  started = true;
  try {
    await main.gZenStartup.promiseInitialized; await sleep(200);
    if (PHASE === 1) await phaseOne(main);
    if (PHASE === 2 || PHASE === 4) await afterRestart(main, PHASE === 4);
    if (PHASE === 3) await phaseThree(main);
    if (PHASE === 5) await withoutHelper(main);
    if (PHASE === 6) await reinstalled(main);
  } catch (error) { checks.push(`FAIL exception ${error}\n${error.stack}`); }
  await save(true);
  Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit);
}, "browser-delayed-startup-finished");
