// Opens a popup window, as a password manager's pop-out does, when the test
// loads a page that asks for one.
const asked = new Set();
browser.tabs.onUpdated.addListener((tabId, { url }) => {
  if (url?.endsWith("?open-extension-window") && !asked.has(tabId)) {
    asked.add(tabId);
    browser.windows.create({ type: "popup", url: "window.html", width: 380, height: 630 });
  }
});
