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
const MAX_WIDTH = 4096;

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
    if (this.#timer) {
      win?.clearTimeout(this.#timer);
      this.#timer = null;
    }
    if (this.#scrolling) {
      win?.clearTimeout(this.#scrolling);
      this.#scrolling = null;
    }
    this.#pending = false;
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
    if (color.join() !== this.#sent) {
      this.#sent = color.join();
      this.sendAsyncMessage("LittleZenTint:Color", color);
    }
  }
}
