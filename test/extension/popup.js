browser.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  document.title = `Little Zen popup: ${tab.url}`;
  document.getElementById("target").textContent = tab.url;
});
