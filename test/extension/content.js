document.title = "Little Zen extension active";

if (new URL(location.href).searchParams.has("compact-scroll")) {
  document.documentElement.style.scrollBehavior = "auto";
  document.body.style.cssText = "margin:0;height:6400px;overflow-anchor:none";
  const marker = document.createElement("div");
  marker.style.cssText = "position:absolute;top:1200px;height:40px;width:100%;background:teal";
  document.body.append(marker);
  const trace = [];
  let previous = "";
  requestAnimationFrame(() => requestAnimationFrame(() => {
    scrollTo(0, 800);
    const sample = () => {
      const current = { x: scrollX, y: scrollY, height: innerHeight, marker: marker.getBoundingClientRect().top };
      const key = JSON.stringify(current);
      if (key !== previous) {
        previous = key;
        trace.push({ time: Date.now(), ...current });
        document.title = `Little Zen scroll probe ${JSON.stringify({ current, trace: trace.slice(-60) })}`;
      }
      requestAnimationFrame(sample);
    };
    sample();
  }));
}
