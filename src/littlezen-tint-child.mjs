// Runs in the page's own process and reports the color along the page's top
// edge, so a little window's toolbar can take it on. LittleZenTintParent in
// littlezen.sys.mjs applies it. Little Zen only starts this for pages in a
// little window, so other windows don't pay for it.

// What's on screen, scrolled and with fixed headers in place, without forcing
// a layout. The paint that follows a layout change brings a fresh sample.
const DRAW_VIEW = 0x04;
const DO_NOT_FLUSH = 0x02;
// Sample at most this often while the page paints.
const INTERVAL_MS = 100;
// How long scrolling has to stay still before the toolbar follows the page.
// Bands of color passing the top edge would otherwise flash in the toolbar.
const SCROLL_SETTLE_MS = 200;
// How long a loaded page can stay blank before its blank color counts. Some
// pages draw nothing until a script has fetched what to show.
const BLANK_SETTLE_MS = 2000;
const MAX_WIDTH = 4096;

// What a page with no background shows until it draws something: Firefox's
// light or dark page color, or, before its first layout, the white that
// sampling draws over.
const BLANK_COLORS = new Set(["255,255,255"]);
for (const pref of ["browser.display.background_color", "browser.display.background_color.dark"]) {
  const color = InspectorUtils.colorToRGBA(Services.prefs.getStringPref(pref, ""));
  if (color) BLANK_COLORS.add([color.r, color.g, color.b].join());
}

// The color covering at least half of the row, or the row's average when no
// color does, such as for a photo or a gradient. Nearly equal colors count as
// one, so text antialiasing and dithering don't split them.
function edgeColor(data) {
  const pixels = data.length / 4;
  const total = [0, 0, 0, pixels];
  const groups = new Map();
  let top = null;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    total[0] += r;
    total[1] += g;
    total[2] += b;
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    let group = groups.get(key);
    if (!group) groups.set(key, (group = [0, 0, 0, 0]));
    group[0] += r;
    group[1] += g;
    group[2] += b;
    group[3]++;
    if (!top || group[3] > top[3]) top = group;
  }
  const [r, g, b, count] = top[3] * 2 >= pixels ? top : total;
  return [r, g, b].map(value => Math.round(value / count));
}

export class LittleZenTintChild extends JSWindowActorChild {
  #paints = null;
  #timer = null;
  #pending = false;
  #scrolling = null;
  #blank = null;
  #shown = false;
  #canvas = null;
  #sent = null;

  receiveMessage({ name }) {
    if (name === "LittleZenTint:Watch") {
      this.#watch();
      this.#sent = null;
      // A new page that hasn't painted yet is still blank, while the old one
      // stays on screen. Its first paint brings the first sample instead.
      if (!this.contentWindow.windowUtils.paintingSuppressed) {
        this.#sample();
      }
    } else if (name === "LittleZenTint:Unwatch") {
      this.#unwatch();
    }
  }

  handleEvent(event) {
    if (event.type === "pagehide") {
      this.#unwatch();
    } else if (event.type === "scroll") {
      this.#waitForScrolling();
    } else if (event.type === "load") {
      this.#sample();
    } else if (!this.#scrolling) {
      this.#throttle();
    }
  }

  // Hold the color while the page scrolls, and sample once it stops.
  #waitForScrolling() {
    const win = this.contentWindow;
    win.clearTimeout(this.#scrolling);
    this.#scrolling = win.setTimeout(() => {
      this.#scrolling = null;
      this.#sample();
    }, SCROLL_SETTLE_MS);
  }

  // Sample right away, then at most once per interval, with a last sample
  // once paints stop.
  #throttle() {
    if (this.#timer) {
      this.#pending = true;
      return;
    }
    this.#sample();
    this.#timer = this.contentWindow.setTimeout(() => {
      this.#timer = null;
      if (this.#pending) {
        this.#pending = false;
        this.#throttle();
      }
    }, INTERVAL_MS);
  }

  didDestroy() {
    this.#unwatch();
  }

  #watch() {
    if (this.#paints) {
      return;
    }
    const win = this.contentWindow;
    // Paint events only go to the tab's chrome event handler.
    this.#paints = this.docShell.chromeEventHandler;
    this.#paints.addEventListener("MozAfterPaint", this);
    // Capturing also sees scrolling inside an element, which doesn't bubble.
    win.addEventListener("scroll", this, { capture: true, passive: true });
    win.addEventListener("pagehide", this);
    win.addEventListener("load", this);
  }

  #unwatch() {
    if (!this.#paints) {
      return;
    }
    this.#paints.removeEventListener("MozAfterPaint", this);
    this.#paints = null;
    const win = this.contentWindow;
    win?.removeEventListener("scroll", this, { capture: true });
    win?.removeEventListener("pagehide", this);
    win?.removeEventListener("load", this);
    if (this.#timer) {
      win?.clearTimeout(this.#timer);
      this.#timer = null;
    }
    if (this.#scrolling) {
      win?.clearTimeout(this.#scrolling);
      this.#scrolling = null;
    }
    if (this.#blank) {
      win?.clearTimeout(this.#blank);
      this.#blank = null;
    }
    this.#pending = false;
  }

  // Whether the page has yet to draw anything, so the window should keep the
  // last page's color. A page's own background color counts right away. A
  // blank color counts once the page has text or an image on it, or has stayed
  // blank for a while after loading.
  #isBlank(color) {
    if (this.#shown || !BLANK_COLORS.has(color.join())) {
      return false;
    }
    const win = this.contentWindow;
    if (win.performance?.getEntriesByName("first-contentful-paint").length) {
      return false;
    }
    if (this.document.readyState === "complete") {
      this.#blank ??= win.setTimeout(() => {
        this.#blank = null;
        // A page that's on its way to another, such as a redirect, stays blank.
        this.#shown = this.docShell?.busyFlags === Ci.nsIDocShell.BUSY_FLAGS_NONE;
        this.#sample();
      }, BLANK_SETTLE_MS);
    }
    return true;
  }

  #sample() {
    const win = this.contentWindow;
    if (!this.#paints || !win || this.#scrolling) {
      return;
    }
    const doc = this.document;
    // Leave out a classic scrollbar.
    const width = Math.min(
      doc.scrollingElement?.clientWidth || win.innerWidth,
      MAX_WIDTH
    );
    if (!width) {
      return;
    }
    this.#canvas ??= doc.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
    this.#canvas.width = width;
    this.#canvas.height = 1;
    const context = this.#canvas.getContext("2d", { willReadFrequently: true });
    context.drawWindow(win, 0, 0, width, 1, "white", DRAW_VIEW | DO_NOT_FLUSH);
    const color = edgeColor(context.getImageData(0, 0, width, 1).data);
    if (this.#isBlank(color)) {
      return;
    }
    this.#shown = true;
    if (color.join() !== this.#sent) {
      this.#sent = color.join();
      this.sendAsyncMessage("LittleZenTint:Color", color);
    }
  }
}
