// ==UserScript==
// @name Little Zen updater tests
// ==/UserScript==
const PHASE = Number(Services.env.get("LITTLE_ZEN_UPDATE_PHASE"));
const DIR = Services.env.get("LITTLE_ZEN_UPDATE_RESULTS");
// The folder install.sh --auto-update named, in a copy of the clone.
const SOURCE = Services.env.get("LITTLE_ZEN_UPDATE_SOURCE");
const SOURCE_PREF = "littlezen.auto-update.source";
// Set by the copies of the scripts that only the folder has.
const EDITED_PREF = "littlezen.update-test.edited";
const ADDED_PREF = "littlezen.update-test.added";
const { setTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const checks = [];
const check = (name, pass, detail = "") =>
  checks.push(`${pass ? "PASS" : "FAIL"} ${name}${pass ? "" : ` ${JSON.stringify(detail)}`}`);
const append = async (name, line) => {
  const path = PathUtils.join(SOURCE, name);
  await IOUtils.writeUTF8(path, `${await IOUtils.readUTF8(path)}\n${line}\n`);
};

async function beforeUpdate() {
  check("install.sh --auto-update names the clone's src", Services.prefs.getStringPref(SOURCE_PREF, "") === SOURCE,
    Services.prefs.getStringPref(SOURCE_PREF, ""));
  check("the installed scripts run", !Services.prefs.prefHasUserValue(EDITED_PREF));
  // An update only shows it gets past the cache once Firefox has cached the
  // installed scripts.
  const cache = PathUtils.join(Services.dirsvc.get("ProfLD", Ci.nsIFile).path, "startupCache", "scriptCache.bin");
  const start = Date.now();
  while (!(await IOUtils.exists(cache)) && Date.now() - start < 90000) await sleep(500);
  check("Firefox caches the installed scripts", await IOUtils.exists(cache), cache);
  await append("littlezen.sys.mjs", `Services.prefs.setBoolPref("${EDITED_PREF}", true);`);
  await IOUtils.writeUTF8(PathUtils.join(SOURCE, "littlezen-added.sys.mjs"),
    `// ==UserScript==\n// @name Added to the folder\n// ==/UserScript==\nServices.prefs.setBoolPref("${ADDED_PREF}", true);\n`);
}

function afterUpdate() {
  check("an edited script runs after Zen quits and starts again", Services.prefs.getBoolPref(EDITED_PREF, false));
  check("a script added to the folder runs too", Services.prefs.getBoolPref(ADDED_PREF, false));
}

async function turnedOff() {
  Services.prefs.clearUserPref(SOURCE_PREF);
  await append("littlezen.sys.mjs", "// Edited after updates were turned off");
}

let started = false;
if (PHASE && DIR) Services.obs.addObserver(async () => {
  if (started) return;
  started = true;
  try {
    if (PHASE === 1) await beforeUpdate();
    if (PHASE === 2) afterUpdate();
    if (PHASE === 3) await turnedOff();
  } catch (error) {
    checks.push(`FAIL exception ${error}\n${error.stack}`);
  }
  await IOUtils.writeUTF8(PathUtils.join(DIR, `checks-${PHASE}.txt`), [...checks, "DONE\n"].join("\n"));
  Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit);
}, "browser-delayed-startup-finished");
