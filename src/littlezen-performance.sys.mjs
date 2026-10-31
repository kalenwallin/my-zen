// ==UserScript==
// @name        Little Zen window startup performance
// @description Avoids repeated workspace DOM scans during native window startup
// @version     0.1.0
// ==/UserScript==

const patched = new WeakSet();
const SCROLL_BUTTON = ".zen-workspace-scroll-to-tab";

export function cacheWorkspaceButton(win) {
  if (!Services.prefs.getBoolPref("littlezen.window-performance.enabled", true)) return;
  const Workspace = win.customElements.get("zen-workspace");
  if (!Workspace || patched.has(Workspace)) return;
  patched.add(Workspace);
  const querySelector = Workspace.prototype.querySelector;
  const buttons = new WeakMap();
  // Zen asks for this trailing child on every overflow/underflow event, even
  // when its scroll-to-tab pill is already hidden. Scanning through hundreds
  // of tab subtrees each time adds measurable work during window restoration.
  Object.defineProperty(Workspace.prototype, "querySelector", {
    configurable: true,
    writable: true,
    value(selector) {
      if (selector !== SCROLL_BUTTON) return querySelector.call(this, selector);
      let matches = buttons.get(this);
      if (!matches) {
        matches = this.getElementsByClassName("zen-workspace-scroll-to-tab");
        buttons.set(this, matches);
      }
      // A live collection preserves the selector's first-match behavior when
      // buttons are inserted, replaced, reordered or removed by Zen.
      return matches[0] ?? null;
    },
  });
}

Services.obs.addObserver(win => {
  win.addEventListener("DOMContentLoaded", () => {
    if (win.document.documentElement.getAttribute("windowtype") === "navigator:browser") {
      win.customElements.whenDefined("zen-workspace").then(() => {
        if (!win.closed) cacheWorkspaceButton(win);
      });
    }
  }, { capture: true, once: true });
}, "domwindowopened");

Services.obs.addObserver(cacheWorkspaceButton, "browser-delayed-startup-finished");
