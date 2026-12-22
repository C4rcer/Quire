// Quire's background page: the toolbar button opens the library, and the
// "Open EPUB in Quire" link menu asks for that one site and hands the link to
// the library page, which downloads it. Nothing else runs here.

const APP = browser.runtime.getURL("app/app.html");

export function originPattern(url) {
  const u = new URL(url);
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  return `*://${u.hostname}/*`;
}

async function openApp(hash, tab) {
  if (!hash) {
    let open = [];
    try {
      open = await browser.tabs.query({ url: APP + "*" });
    } catch {
      open = [];
    }
    const mine = open.find((t) => tab && t.windowId === tab.windowId) || open[0];
    if (mine) {
      await browser.tabs.update(mine.id, { active: true });
      if (browser.windows) await browser.windows.update(mine.windowId, { focused: true }).catch(() => {});
      return mine;
    }
  }
  const props = { url: APP + (hash ? "#" + hash : "") };
  if (tab && Number.isInteger(tab.index)) props.index = tab.index + 1;
  try {
    return await browser.tabs.create(props);
  } catch {
    delete props.index;
    return browser.tabs.create(props);
  }
}

browser.action.onClicked.addListener((tab) => {
  openApp("", tab);
});

function createMenus() {
  if (!browser.menus) return;
  browser.menus.removeAll().then(() => {
    browser.menus.create({
      id: "open-epub",
      title: "Open EPUB in Quire",
      contexts: ["link"],
      targetUrlPatterns: ["*://*/*.epub*", "*://*/*.EPUB*", "*://*/*.Epub*"],
    });
  }, () => {});
}

browser.runtime.onInstalled.addListener(createMenus);
browser.runtime.onStartup.addListener(createMenus);

if (browser.menus) {
  browser.menus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== "open-epub" || !info.linkUrl) return;
    const pattern = originPattern(info.linkUrl);
    if (!pattern) return;
    // Asked straight away, while Firefox still counts the menu click as the user's.
    browser.permissions.request({ origins: [pattern] }).then(
      (granted) => {
        if (granted) openApp("url=" + encodeURIComponent(info.linkUrl), tab);
      },
      () => openApp("url=" + encodeURIComponent(info.linkUrl), tab),
    );
  });
}
