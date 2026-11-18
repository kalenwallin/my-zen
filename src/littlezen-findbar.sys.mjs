// ==UserScript==
// @name        Little Zen floating find bar
// @description Shows ⌘F as a floating card in the top right of the page
// @version     0.1.0
// ==/UserScript==

const PREF = "littlezen.find-bar.floating";

// Firefox's own find bar, restyled, so ⌘F, ⌘G, Enter and Shift+Enter, Escape,
// quick find and PDFs all work as before. Each tab's bar sits in its browser
// container, in a row below the page. This takes it out of that row and floats
// it over the page's top right corner instead, so opening it doesn't resize
// the page. It's laid out on the page's own grid area, so it stays clear of
// notification bars and docked DevTools, and each page in a split view gets
// its own. The colors match Zen's ⌘T palette rather than the toolbar, which
// may have taken on the page's color.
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
    --little-zen-find-background: light-dark(rgb(255, 255, 255), rgb(30, 30, 30));
    --little-zen-find-text: light-dark(rgb(28, 28, 30), rgb(236, 236, 238));
    --little-zen-find-divider: light-dark(rgba(0, 0, 0, 0.1), rgba(255, 255, 255, 0.12));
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
    background-image: none;
    background-color: var(--little-zen-find-background);
    color: var(--little-zen-find-text);
    box-shadow:
      0 10px 30px -8px light-dark(rgba(0, 0, 0, 0.28), rgba(0, 0, 0, 0.6)),
      0 1px 3px light-dark(rgba(0, 0, 0, 0.08), rgba(0, 0, 0, 0.3));
    outline: 0.5px solid light-dark(rgba(0, 0, 0, 0.18), rgb(75, 75, 75));
    outline-offset: 0;
    font-size: 13px;

    /* Drops in from just above its spot, and lifts away on close. */
    transform-origin: top right;
    transition-property: opacity, translate, scale, visibility;
    transition-duration: 140ms, 200ms, 200ms, 0s;
    transition-timing-function: ease-out, cubic-bezier(0.2, 0.9, 0.3, 1.1), cubic-bezier(0.2, 0.9, 0.3, 1.1), linear;
    transition-delay: 0s;

    &:dir(rtl) {
      transform-origin: top left;
    }

    /* Like Zen's palette, see-through when Zen's acrylic address bar is on. */
    @media -moz-pref("zen.theme.acrylic-urlbar") and (not (prefers-reduced-transparency: reduce)) {
      &:not(:-moz-window-inactive) {
        --little-zen-find-background: light-dark(rgba(255, 255, 255, 0.9), rgba(24, 24, 24, 0.88));
        backdrop-filter: blur(30px) saturate(1.4);
      }
    }

    &:has(.findbar-textbox:focus) {
      outline: 1px solid color-mix(in srgb, var(--little-zen-find-accent) 55%, transparent);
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
      transition-duration: 110ms, 110ms, 110ms, 0s;
      transition-timing-function: ease-in;
      transition-delay: 0s, 0s, 0s, 110ms;
    }

    &[noanim] {
      transition: none;
    }
    @media (prefers-reduced-motion: reduce) {
      transition-property: opacity, visibility;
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

// Shows the match count as "3/12", or "1000+" past Firefox's limit. Firefox's
// own "3 of 12 matches" label stays in place, hidden, and the count shows
// whenever it would.
function compactCount(findbar) {
  const label = findbar._foundMatches;
  if (!label || findbar.querySelector(".little-zen-find-count")) {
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

  const enhance = tab => {
    try {
      const findbar = gBrowser.getCachedFindBar(tab);
      if (findbar) {
        compactCount(findbar);
      }
    } catch (e) {
      console.error("[LittleZen] Find bar count not shortened:", e);
    }
  };
  // Tabs can sit outside the tab strip in Zen, so listen on the window. A tab
  // adopted while the window opened may already have its find bar.
  win.addEventListener("TabFindInitialized", event => enhance(event.target));
  for (const tab of gBrowser.tabs) {
    enhance(tab);
  }
}
