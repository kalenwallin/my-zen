// ==UserScript==
// @name        Little Zen updater
// @description Copies Little Zen's scripts from a folder each time Zen quits
// ==/UserScript==

// When littlezen.auto-update.source names a folder, such as a clone's src,
// Little Zen's scripts in it replace those in the profile each time Zen quits,
// so the next launch runs them. This script imports nothing from the others,
// so if an update breaks them it still runs, and a fixed copy can replace them.

const SOURCE_PREF = "littlezen.auto-update.source";
const SCRIPT = /^littlezen[\w.-]*\.mjs$/;

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  AsyncShutdown: "resource://gre/modules/AsyncShutdown.sys.mjs",
});

// fx-autoconfig serves the profile's script folder as chrome://userscripts.
const scriptDir = Cc["@mozilla.org/chrome/chrome-registry;1"]
  .getService(Ci.nsIChromeRegistry)
  .convertChromeURL(Services.io.newURI(import.meta.url))
  .QueryInterface(Ci.nsIFileURL).file.parent.path;

const scripts = async dir =>
  (await IOUtils.getChildren(dir)).map(path => PathUtils.filename(path)).filter(name => SCRIPT.test(name));

async function update() {
  const source = Services.prefs.getStringPref(SOURCE_PREF, "");
  if (!source) return;
  const wanted = await scripts(source);
  // A folder that was moved or misnamed would otherwise remove Little Zen.
  if (!wanted.includes("littlezen.sys.mjs")) {
    throw new Error(`No littlezen.sys.mjs in ${source}`);
  }
  let changed = false;
  for (const name of wanted) {
    const text = await IOUtils.readUTF8(PathUtils.join(source, name));
    const path = PathUtils.join(scriptDir, name);
    if (text === await IOUtils.readUTF8(path).catch(() => null)) continue;
    await IOUtils.writeUTF8(path, text, { tmpPath: `${path}.tmp` });
    changed = true;
  }
  for (const name of await scripts(scriptDir)) {
    if (wanted.includes(name)) continue;
    await IOUtils.remove(PathUtils.join(scriptDir, name));
    changed = true;
  }
  // A precaution so an old copy can't run from the startup cache, as with
  // install.sh and fx-autoconfig's "Restart and clear startup cache".
  if (changed) {
    Services.appinfo.invalidateCachesOnRestart();
    console.info(`[LittleZen] Updated from ${source}`);
  }
}

lazy.AsyncShutdown.appShutdownConfirmed.addBlocker("Little Zen: copy the latest scripts", () =>
  update().catch(e => console.error("[LittleZen] Not updated:", e)));

// macOS asks before Zen reads some folders, such as Documents. Reading the
// folder now asks while you're using Zen, rather than while it quits.
const source = Services.prefs.getStringPref(SOURCE_PREF, "");
if (source) {
  IOUtils.getChildren(source).catch(e => console.error(`[LittleZen] Can't read ${source}:`, e));
}
