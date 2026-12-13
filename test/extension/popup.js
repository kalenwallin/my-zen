browser.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  document.title = `my-zen popup: ${tab.url}`;
  document.getElementById("target").textContent = tab.url;
});
