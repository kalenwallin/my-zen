// ==UserScript==
// @name        Little Zen floating find bar
// @description Shows ⌘F as a floating card in the top right of the page
// @version     0.1.0
// ==/UserScript==

const PREF = "littlezen.find-bar.floating";
// The page is sampled this many pixels wide for its accent color.
const ACCENT_SAMPLE_WIDTH = 160;
// Grays and near grays aren't accents: the gap between a pixel's strongest and
// weakest channel has to be at least this.
const ACCENT_MIN_CHROMA = 48;
// A hue has to cover this share of the page, so a single highlighted match or
// a small badge doesn't count.
const ACCENT_MIN_SHARE = 0.0025;
// How far the accent has to stand out from the card, as a WCAG contrast ratio.
const ACCENT_MIN_CONTRAST = 3;

// Firefox's own find bar, restyled, so ⌘F, ⌘G, Enter and Shift+Enter, Escape,
// quick find and PDFs all work as before. Each tab's bar sits in its browser
// container, in a row below the page. This takes it out of that row and floats
// it over the page's top right corner instead, so opening it doesn't resize
// the page. It's laid out on the page's own grid area, so it stays clear of
// notification bars and docked DevTools, and each page in a split view gets
// its own.
//
// The card wears the sidebar and toolbar's colors. When Little Zen has given
// them the page's color, it takes that too, with the same text color, and
// follows it as it changes. Otherwise it shows Zen's own background for the
// space, laid out as it is across the window, with the card at the window's
// top right corner, which it sits close to. Its accent, for the outline while
// you type and for the toggles that are on, is the page's own: the most
// prominent vivid color on screen when it opens, such as a site's brand color.
// A page without one keeps Zen's accent.
//
// The row reads: search field, match count, previous and next, the options as
// small toggles, and close. The options stay Firefox's checkboxes, so their
// tooltips, keyboard focus and saved settings don't change. A narrow page
// drops the toggles first. Quick find (/ and ') shows only the field.
const CSS = `
  :root[little-zen-find-bar] .browserContainer > findbar {
    --little-zen-find-inset: 10px;
    --little-zen-find-control: 26px;
    --little-zen-find-radius: 7px;
    --little-zen-find-accent: var(--zen-primary-color, AccentColor);
    --little-zen-find-text: var(--toolbox-textcolor);
    --little-zen-find-divider: color-mix(in srgb, var(--little-zen-find-text) 15%, transparent);
    --little-zen-find-error: light-dark(rgb(196, 43, 28), rgb(255, 123, 114));

    grid-area: browserstack;
    position: absolute;
    top: var(--little-zen-find-inset);
    inset-inline-end: var(--little-zen-find-inset);
    z-index: 3;
    /* The toggles drop out when the card can't fit them. */
    container-type: inline-size;
    box-sizing: border-box;
    width: 440px;
    max-width: calc(100% - 2 * var(--little-zen-find-inset));
    min-width: 0;
    min-height: 0;
    margin: 0;
    padding: 5px;
    gap: 2px;
    align-items: center;

    border: none;
    border-radius: 12px;
    overflow: clip;
    color-scheme: var(--little-zen-find-zen-scheme, var(--toolbar-color-scheme));
    /* Zen's background can be see-through on macOS, so under it is the solid
       base Zen uses for themed toolbars: here the page would show through,
       not the desktop. */
    background-color: light-dark(#e2e2e2, #171717);
    color: var(--little-zen-find-text);
    box-shadow:
      0 10px 30px -8px light-dark(rgba(0, 0, 0, 0.28), rgba(0, 0, 0, 0.6)),
      0 1px 3px light-dark(rgba(0, 0, 0, 0.08), rgba(0, 0, 0, 0.3));
    outline: 0.5px solid color-mix(in srgb, var(--little-zen-find-text) 20%, transparent);
    outline-offset: 0;
    font-size: 13px;

    /* Drops in from just above its spot, and lifts away on close. A change of
       color fades like the sidebar's. */
    transform-origin: top right;
    transition-property: opacity, translate, scale, visibility, background-color, color;
    transition-duration: 140ms, 200ms, 200ms, 0s, 250ms, 250ms;
    transition-timing-function: ease-out, cubic-bezier(0.2, 0.9, 0.3, 1.1), cubic-bezier(0.2, 0.9, 0.3, 1.1), linear, ease-out, ease-out;
    transition-delay: 0s;

    &:dir(rtl) {
      transform-origin: top left;
    }

    /* Zen's background is sized to the window, and a gradient is split into
       strips across it, so it gets a window-sized layer of its own. */
    &::before {
      content: "";
      position: absolute;
      z-index: -1;
      top: 0;
      inset-inline-end: 0;
      width: 100vw;
      height: 100vh;
      pointer-events: none;
      background: var(--little-zen-find-zen-background,
        linear-gradient(var(--zen-main-browser-background), var(--zen-main-browser-background)));
      transition: opacity 250ms ease-out;
    }

    :root[little-zen-page-color] & {
      --little-zen-find-text: var(--little-zen-page-text);
      color-scheme: var(--little-zen-page-scheme);
      background-color: var(--little-zen-page-color);
      &::before {
        opacity: 0;
      }
    }

    &:has(.findbar-textbox:focus) {
      outline: 1px solid color-mix(in srgb, var(--little-zen-find-accent) 75%, transparent);
    }
    &:has(.findbar-textbox[status="notfound"]) {
      outline: 1px solid color-mix(in srgb, var(--little-zen-find-error) 60%, transparent);
    }

    &[hidden] {
      margin: 0;
      opacity: 0;
      translate: 0 -6px;
      scale: 0.97;
      visibility: hidden;
      pointer-events: none;
      transition-duration: 110ms, 110ms, 110ms, 0s, 0s, 0s;
      transition-timing-function: ease-in;
      transition-delay: 0s, 0s, 0s, 110ms, 0s, 0s;
    }

    &[noanim] {
      transition: none;
    }
    @media (prefers-reduced-motion: reduce) {
      &[hidden] {
        translate: none;
        scale: none;
      }
    }

    & > .findbar-container {
      flex: 1;
      min-width: 0;
      height: auto;
      margin: 0;
      padding: 0;
      gap: 2px;
      align-items: center;
      opacity: 1;

      /* Dividers between the arrows, the toggles and close. */
      &::before,
      &::after {
        content: "";
        flex: none;
        width: 1px;
        height: 16px;
        margin-inline: 3px;
        background-color: var(--little-zen-find-divider);
      }
      &::before {
        order: 3;
      }
      &::after {
        order: 5;
      }

      & > [anonid="findbar-textbox-wrapper"] {
        display: contents;
      }
    }
    &:has(.findbar-textbox.minimal) > .findbar-container {
      &::before,
      &::after {
        display: none;
      }
    }

    & .findbar-textbox {
      order: 0;
      flex: 1;
      width: auto;
      min-width: 60px;
      min-height: var(--little-zen-find-control);
      margin: 0;
      padding-block: 0;
      padding-inline: 26px 4px;
      border: none;
      border-radius: var(--little-zen-find-radius);
      outline: none;
      box-shadow: none;
      background-color: transparent;
      background-image: url("chrome://browser/skin/zen-icons/search-glass.svg");
      background-repeat: no-repeat;
      background-position: left 6px center;
      background-size: 14px;
      -moz-context-properties: fill, fill-opacity;
      fill: currentColor;
      fill-opacity: 0.5;
      color: inherit;
      font: inherit;

      &:dir(rtl) {
        background-position: right 6px center;
      }
      &::placeholder {
        color: inherit;
        opacity: 0.5;
      }
      /* Firefox flashes the field the first time it opens. */
      &[flash="true"] {
        background-color: color-mix(in srgb, var(--little-zen-find-accent) 25%, transparent);
      }
    }

    /* The count, as 3/12, and Firefox's quick find notes. */
    & .findbar-label,
    & .little-zen-find-count {
      order: 1;
      margin: 0 4px;
      font-size: 11.5px;
      font-weight: normal;
      white-space: nowrap;
      opacity: 0.6;
    }
    & .little-zen-find-count {
      font-variant-numeric: tabular-nums;
    }
    & .found-matches {
      display: none;
    }
    & .found-matches[hidden] + .little-zen-find-count {
      display: none;
    }
    /* Shows "Phrase not found" in place of the count. Wrapping around the
       page needs no note: the count shows where the match is. */
    & .findbar-find-status {
      max-width: 130px;
      overflow: hidden;
      text-overflow: ellipsis;
      &:not([status="notfound"]) {
        display: none;
      }
      &[status="notfound"] {
        color: var(--little-zen-find-error);
        font-weight: 500;
        opacity: 1;
      }
    }

    & :is(.findbar-find-previous, .findbar-find-next, .findbar-closebutton, .findbar-container > checkbox) {
      appearance: none;
      box-sizing: border-box;
      flex: none;
      width: var(--little-zen-find-control);
      height: var(--little-zen-find-control);
      min-width: 0;
      min-height: 0;
      margin: 0;
      padding: 0;
      border: none;
      border-radius: var(--little-zen-find-radius);
      justify-content: center;
      align-items: center;
      background-color: transparent;
      color: inherit;
      fill: currentColor;
      -moz-context-properties: fill, fill-opacity;

      &:not([disabled]):hover {
        background-color: color-mix(in srgb, currentColor 10%, transparent);
      }
      &:not([disabled]):hover:active {
        background-color: color-mix(in srgb, currentColor 16%, transparent);
      }
      &:focus-visible {
        outline: var(--focus-outline);
        outline-offset: -2px;
      }
      & > .toolbarbutton-icon {
        width: 14px;
        height: 14px;
        margin: 0;
        padding: 0;
      }
    }
    & :is(.findbar-find-previous, .findbar-find-next) {
      order: 2;
    }
    & > .findbar-closebutton {
      order: 1;
    }

    /* Highlight All, Match Case, Match Diacritics and Whole Words. */
    & .findbar-container > checkbox {
      order: 4;
      opacity: 0.7;

      & > .checkbox-check,
      & .checkbox-label,
      & .checkbox-icon {
        display: none;
      }
      & > .checkbox-label-box {
        flex: none;
        justify-content: center;
        align-items: center;
      }
      & > .checkbox-label-box::before {
        font-size: 12px;
        font-weight: 600;
        line-height: 1;
      }
      &:hover {
        opacity: 1;
      }
      &[checked] {
        opacity: 1;
        background-color: color-mix(in srgb, var(--little-zen-find-accent) 22%, transparent);
        color: color-mix(in srgb, var(--little-zen-find-accent) 65%, var(--little-zen-find-text));
      }
    }
    & .findbar-highlight > .checkbox-label-box::before {
      content: "";
      width: 15px;
      height: 15px;
      background: url("chrome://global/skin/icons/highlighter-24.svg") center / 15px no-repeat;
      -moz-context-properties: fill;
      fill: currentColor;
    }
    & .findbar-case-sensitive > .checkbox-label-box::before {
      content: "Aa";
    }
    & .findbar-match-diacritics > .checkbox-label-box::before {
      content: "é";
      font-size: 13px;
    }
    & .findbar-entire-word > .checkbox-label-box::before {
      content: "ab";
      text-decoration: underline 1.5px;
      text-underline-offset: 2.5px;
    }

    @container (max-width: 360px) {
      & .findbar-container > checkbox,
      & > .findbar-container::after {
        display: none;
      }
    }
  }

  :root:not([little-zen-find-bar]) .little-zen-find-count {
    display: none;
  }
`;

const enhanced = new WeakSet();

// Shows the match count as "3/12", or "1000+" past Firefox's limit. Firefox's
// own "3 of 12 matches" label stays in place, hidden, and the count shows
// whenever it would.
function compactCount(findbar) {
  const label = findbar._foundMatches;
  if (!label) {
    return;
  }
  const count = findbar.ownerDocument.createXULElement("label");
  count.className = "little-zen-find-count";
  label.after(count);
  const onMatchesCountResult = findbar.onMatchesCountResult;
  findbar.onMatchesCountResult = function (result) {
    onMatchesCountResult.call(this, result);
    if (!result.total) {
      count.removeAttribute("value");
    } else if (result.total === -1) {
      count.setAttribute("value", `${result.limit}+`);
    } else {
      count.setAttribute("value", `${result.current}/${result.total}`);
    }
  };
}

// Relative luminance, as in WCAG.
function luminance(rgb) {
  const [r, g, b] = rgb.map(value => {
    value /= 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

// The page's most prominent vivid color. Pixels are grouped by hue, in 15°
// slices, and each counts by how vivid it is, so a large muted area doesn't
// beat a smaller bright one. The color is the winning slice's average.
function accentColor(data) {
  const pixels = data.length / 4;
  const slices = [];
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const max = Math.max(r, g, b);
    const chroma = max - Math.min(r, g, b);
    if (chroma < ACCENT_MIN_CHROMA) {
      continue;
    }
    const hue =
      max === r ? (g - b) / chroma + 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
    const slice = (slices[Math.floor((hue % 6) * 4)] ??= [0, 0, 0, 0, 0]);
    slice[0] += r * chroma;
    slice[1] += g * chroma;
    slice[2] += b * chroma;
    slice[3] += chroma;
    slice[4]++;
  }
  let best = null;
  for (const slice of slices) {
    if (slice && slice[4] >= pixels * ACCENT_MIN_SHARE && (!best || slice[3] > best[3])) {
      best = slice;
    }
  }
  return best && best.slice(0, 3).map(sum => Math.round(sum / best[3]));
}

// Lightens the accent on a dark card, or darkens it on a light one, until
// it stands out.
function readableOn(background, color) {
  const toward = luminance(background) > 0.179 ? 0 : 255;
  for (let step = 0; step < 12 && contrast(color, background) < ACCENT_MIN_CONTRAST; step++) {
    color = color.map(value => Math.round(value + (toward - value) * 0.15));
  }
  return color;
}

// Samples what the page shows each time the bar opens. The sample is drawn
// small, from the page's own process, and stays in the browser.
function followPageAccent(win, findbar) {
  let latest = 0;
  findbar.addEventListener("findbaropen", async () => {
    const request = ++latest;
    let accent = null;
    try {
      if (win.document.documentElement.hasAttribute("little-zen-find-bar")) {
        accent = await sampleAccent(findbar.browser);
      }
    } catch (e) {
      // A page that can't be drawn, such as one still loading, keeps Zen's.
    }
    if (request !== latest || !findbar.isConnected) {
      return;
    }
    const background = win
      .getComputedStyle(findbar)
      .backgroundColor.match(/[\d.]+/g)
      ?.slice(0, 3)
      .map(Number);
    if (accent && background?.length === 3) {
      accent = readableOn(background, accent);
      findbar.style.setProperty("--little-zen-find-accent", `rgb(${accent.join(", ")})`);
      findbar.setAttribute("little-zen-page-accent", "");
    } else {
      findbar.style.removeProperty("--little-zen-find-accent");
      findbar.removeAttribute("little-zen-page-accent");
    }
  });
}

async function sampleAccent(browser) {
  const page = browser?.browsingContext?.currentWindowGlobal;
  const width = browser?.getBoundingClientRect().width;
  if (!page || !width) {
    return null;
  }
  const bitmap = await page.drawSnapshot(
    null,
    Math.min(1, ACCENT_SAMPLE_WIDTH / width),
    "white"
  );
  try {
    const canvas = browser.ownerDocument.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "canvas"
    );
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0);
    return accentColor(context.getImageData(0, 0, bitmap.width, bitmap.height).data);
  } finally {
    bitmap.close();
  }
}

// Zen sets the sidebar and toolbar's background on the element that paints
// it, not on the root, so copy it to the root for the find bar. A gradient's
// sizes are in vw and vh, which mean the same anywhere in the window. A single
// color becomes a layer, so the value always fits the background shorthand.
function followZenBackground(win) {
  const { document } = win;
  const source = document.getElementById("zen-browser-background");
  if (!source) {
    return;
  }
  const root = document.documentElement;
  const update = () => {
    const style = win.getComputedStyle(source);
    const value = style.getPropertyValue("--zen-main-browser-background").trim();
    if (!value) {
      root.style.removeProperty("--little-zen-find-zen-background");
      root.style.removeProperty("--little-zen-find-zen-scheme");
      return;
    }
    root.style.setProperty(
      "--little-zen-find-zen-background",
      win.CSS.supports("color", value) ? `linear-gradient(${value}, ${value})` : value
    );
    root.style.setProperty("--little-zen-find-zen-scheme", style.colorScheme);
  };
  update();
  // Zen changes it there whenever the space or its theme changes.
  new win.MutationObserver(update).observe(source, {
    attributes: true,
    attributeFilter: ["style"],
  });
}

export function floatFindBar(win) {
  const { document, gBrowser } = win;
  const root = document.documentElement;
  const style = document.createElementNS("http://www.w3.org/1999/xhtml", "style");
  style.textContent = CSS;
  root.appendChild(style);

  const sync = () =>
    root.toggleAttribute(
      "little-zen-find-bar",
      Services.prefs.getBoolPref(PREF, true)
    );
  sync();
  Services.prefs.addObserver(PREF, sync);
  win.addEventListener(
    "unload",
    () => Services.prefs.removeObserver(PREF, sync),
    { once: true }
  );
  try {
    followZenBackground(win);
  } catch (e) {
    console.error("[LittleZen] Find bar won't follow Zen's background:", e);
  }

  const enhance = tab => {
    const findbar = gBrowser.getCachedFindBar(tab);
    if (!findbar || enhanced.has(findbar)) {
      return;
    }
    enhanced.add(findbar);
    try {
      compactCount(findbar);
    } catch (e) {
      console.error("[LittleZen] Find bar count not shortened:", e);
    }
    try {
      followPageAccent(win, findbar);
    } catch (e) {
      console.error("[LittleZen] Find bar won't take the page's accent:", e);
    }
  };
  // Tabs can sit outside the tab strip in Zen, so listen on the window. A tab
  // adopted while the window opened may already have its find bar.
  win.addEventListener("TabFindInitialized", event => enhance(event.target));
  for (const tab of gBrowser.tabs) {
    enhance(tab);
  }
}
