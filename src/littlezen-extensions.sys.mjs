// ==UserScript==
// @name        Little Zen pinned extension order
// @description Reorders pinned extensions by dragging them
// @version     0.1.0
// ==/UserScript==

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  CustomizableUI:
    "moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs",
});

const PREF = "littlezen.extensions.drag-reorder";
const THRESHOLD = 5;
const SETTLE = "transform 150ms ease";
const enabled = () => Services.prefs.getBoolPref(PREF, true);

// Pinned extensions are web extension widgets placed in a toolbar area. Zen and
// Little Zen may show them outside that toolbar, but the placement stays there.
function pinnedPlacement(node) {
  const CUI = lazy.CustomizableUI;
  if (!node?.classList?.contains("unified-extensions-item") || !node.id ||
      !CUI.isWebExtensionWidget(node.id)) return null;
  const placement = CUI.getPlacementOfWidget(node.id);
  return placement && CUI.getAreaType(placement.area) === CUI.TYPE_TOOLBAR
    ? placement : null;
}

const visible = node => node.getBoundingClientRect().width > 0;

// Visible pinned neighbors of the same toolbar, up to the nearest visible
// item that isn't one. Dragging stays within this run of buttons.
function dragGroup(node) {
  const area = pinnedPlacement(node).area;
  const member = child => pinnedPlacement(child)?.area === area;
  const group = [node];
  for (const step of ["previousElementSibling", "nextElementSibling"]) {
    for (let child = node[step]; child; child = child[step]) {
      if (!visible(child)) continue;
      if (!member(child)) break;
      if (step === "previousElementSibling") group.unshift(child);
      else group.push(child);
    }
  }
  return group;
}

const listsIn = doc => [
  doc.getElementById("zen-overflow-extensions-list"),
  ...doc.querySelectorAll("#overflowed-extensions-list"),
  doc.getElementById("page-action-buttons")?.parentNode,
].filter(Boolean);

// Zen's single-toolbar list and the overflow menu add buttons in whatever
// order they overflowed. Show them in the profile's pinned order instead.
export function sortPinned(parent) {
  const nodes = [...parent.children].filter(pinnedPlacement);
  const key = node => {
    const { area, position } = pinnedPlacement(node);
    return [area, position];
  };
  const sorted = [...nodes].sort((a, b) => {
    const [areaA, positionA] = key(a);
    const [areaB, positionB] = key(b);
    return areaA === areaB ? positionA - positionB : areaA < areaB ? -1 : 1;
  });
  if (sorted.every((node, i) => node === nodes[i])) return;
  const marks = nodes.map(node => {
    const mark = parent.ownerDocument.createComment("");
    node.before(mark);
    return mark;
  });
  marks.forEach((mark, i) => mark.replaceWith(sorted[i]));
}

function sortAllWindows() {
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    if (!win.closed) listsIn(win.document).forEach(sortPinned);
  }
}

// Saves the new order as the profile's pinned order, so every window updates.
function savePosition(node, order) {
  const CUI = lazy.CustomizableUI;
  const index = order.indexOf(node);
  const next = order[index + 1];
  const position = next
    ? CUI.getPlacementOfWidget(next.id).position
    : CUI.getPlacementOfWidget(order[index - 1].id).position + 1;
  CUI.moveWidgetWithinArea(node.id, position);
  sortAllWindows();
}

function setUpWindow(win) {
  if (!win.gUnifiedExtensions || win.closed) return;
  const doc = win.document;
  let press = null;
  let drag = null;
  let suppressClick = false;

  const observer = new win.MutationObserver(records => {
    if (drag || !enabled()) return;
    new Set(records.map(record => record.target)).forEach(sortPinned);
  });
  const observeLists = () => {
    for (const list of listsIn(doc)) {
      observer.observe(list, { childList: true });
      if (enabled()) sortPinned(list);
    }
  };
  observeLists();
  // Firefox's own Extensions menu is created on first use. Watch its list too.
  doc.addEventListener("popupshowing", event => {
    if (event.target.querySelector?.("#overflowed-extensions-list")) observeLists();
  }, true);

  const start = () => {
    const { node } = press;
    const items = dragGroup(node);
    if (items.length < 2) return false;
    // Measure layout slots without hover or press scaling.
    for (const item of items) {
      item.style.transition = "none";
      item.style.transform = "none";
    }
    const slots = items.map(item => item.getBoundingClientRect());
    const centers = slots.map(rect => ({
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    }));
    const from = items.indexOf(node);
    drag = {
      node,
      items,
      slots,
      centers,
      from,
      to: from,
      minX: Math.min(...centers.map(c => c.x)),
      maxX: Math.max(...centers.map(c => c.x)),
      minY: Math.min(...centers.map(c => c.y)),
      maxY: Math.max(...centers.map(c => c.y)),
    };
    press.dragged = true;
    try {
      node.setPointerCapture(press.pointerId);
    } catch {}
    for (const item of items) {
      if (item === node) continue;
      item.style.transition = SETTLE;
      item.style.removeProperty("transform");
    }
    node.style.zIndex = "1";
    node.setAttribute("little-zen-dragging", "true");
    return true;
  };

  const order = () => {
    const rest = drag.items.filter(item => item !== drag.node);
    rest.splice(drag.to, 0, drag.node);
    return rest;
  };

  const move = (dx, dy) => {
    const { node, centers, from } = drag;
    if (!node.isConnected || drag.items.some(item => item.parentNode !== node.parentNode)) {
      finish(false);
      return;
    }
    const origin = centers[from];
    // Keep the button within its row or grid, like other toolbar reordering.
    const x = Math.min(drag.maxX, Math.max(drag.minX, origin.x + dx));
    const y = Math.min(drag.maxY, Math.max(drag.minY, origin.y + dy));
    node.style.transform = `translate(${x - origin.x}px, ${y - origin.y}px)`;
    let to = 0;
    centers.forEach((center, i) => {
      const best = centers[to];
      if (Math.hypot(center.x - x, center.y - y) < Math.hypot(best.x - x, best.y - y)) to = i;
    });
    if (to === drag.to) return;
    drag.to = to;
    order().forEach((item, slot) => {
      if (item === node) return;
      const was = drag.items.indexOf(item);
      const offsetX = drag.slots[slot].left - drag.slots[was].left;
      const offsetY = drag.slots[slot].top - drag.slots[was].top;
      item.style.transform = offsetX || offsetY ? `translate(${offsetX}px, ${offsetY}px)` : "";
    });
  };

  const clean = items => {
    win.setTimeout(() => {
      if (drag) return;
      for (const item of items) {
        item.style.removeProperty("transition");
        item.style.removeProperty("z-index");
      }
    }, 200);
  };

  const finish = commit => {
    if (!drag) return;
    const { node, items } = drag;
    const changed = commit && drag.to !== drag.from && node.isConnected;
    const newOrder = order();
    drag = null;
    try {
      node.releasePointerCapture(press?.pointerId);
    } catch {}
    node.removeAttribute("little-zen-dragging");
    if (!changed) {
      for (const item of items) {
        item.style.transition = SETTLE;
        item.style.removeProperty("transform");
      }
      clean(items);
      return;
    }
    // Siblings already sit in their new slots, so drop their offsets at once.
    // The dragged button glides from the pointer into its slot.
    const before = node.getBoundingClientRect();
    for (const item of items) {
      item.style.transition = "none";
      item.style.removeProperty("transform");
    }
    node.style.transform = "none";
    try {
      savePosition(node, newOrder);
    } catch (e) {
      console.error("[LittleZen] Pinned extension order not saved:", e);
    }
    const after = node.getBoundingClientRect();
    if (after.width) {
      node.style.transform = `translate(${before.left - after.left}px, ${before.top - after.top}px)`;
      node.getBoundingClientRect();
      node.style.transition = SETTLE;
    }
    node.style.removeProperty("transform");
    clean(items);
  };

  win.addEventListener("pointerdown", event => {
    suppressClick = false;
    if (drag) finish(false);
    press = null;
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey ||
        event.shiftKey || !enabled() || doc.documentElement.hasAttribute("customizing")) return;
    const node = event.target.closest?.(".unified-extensions-item");
    if (!node || !pinnedPlacement(node)) return;
    press = {
      node,
      pointerId: event.pointerId,
      x: event.screenX,
      y: event.screenY,
      // Some synthesized input reports no buttons even while pressed.
      tracksButtons: !!(event.buttons & 1),
    };
  }, true);

  win.addEventListener("pointermove", event => {
    if (!press || event.pointerId !== press.pointerId) return;
    if (press.tracksButtons && !(event.buttons & 1)) {
      finish(false);
      press = null;
      return;
    }
    const dx = event.screenX - press.x;
    const dy = event.screenY - press.y;
    if (!drag) {
      if (press.dragged || Math.hypot(dx, dy) < THRESHOLD) return;
      if (!start()) {
        press = null;
        return;
      }
    }
    move(dx, dy);
  }, true);

  const release = commit => event => {
    if (!press || event.pointerId !== press.pointerId) return;
    finish(commit);
    // A drag isn't a click, so don't open the extension's popup afterwards.
    suppressClick = !!press.dragged;
    press = null;
    if (suppressClick) win.setTimeout(() => (suppressClick = false), 0);
  };
  win.addEventListener("pointerup", release(true), true);
  win.addEventListener("pointercancel", release(false), true);
  win.addEventListener("lostpointercapture", event => {
    if (event.target === drag?.node) finish(false);
  }, true);

  for (const type of ["click", "command"]) {
    win.addEventListener(type, event => {
      if (!suppressClick) return;
      event.preventDefault();
      event.stopPropagation();
    }, true);
  }
  // Native drag and drop would cancel the pointer, so keep it out of the way.
  win.addEventListener("dragstart", event => {
    if (press?.node.contains(event.target)) event.preventDefault();
  }, true);
  win.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !drag) return;
    event.preventDefault();
    event.stopPropagation();
    finish(false);
  }, true);
  win.addEventListener("blur", () => finish(false));
  win.addEventListener("unload", () => observer.disconnect(), { once: true });
}

Services.obs.addObserver(setUpWindow, "browser-delayed-startup-finished");
