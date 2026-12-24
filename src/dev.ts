// Only in `npm run dev`: puts what has just been built into the open pages. The browser reads an unpacked
// extension's files from the disk every time, so it is enough to look whether they have changed.
const PAGE = ["page.js", "engine.js", "worker.js"], REST = ["background.js", "capture.js", "manifest.json"];
const read = (names: string[]) =>
  Promise.all(names.map((name) => fetch(chrome.runtime.getURL(name)).then((r) => r.text(), () => ""))).then(String);

/** Gives the frames that have the extension's script the new one, which takes over from the old, see `page/main.ts`. */
async function swap() {
  for (const { id: tabId = 0 } of await chrome.tabs.query({})) {
    try {
      const frames = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: () => "klisha" in globalThis });
      const frameIds = frames.filter((f) => f.result).map((f) => f.frameId);
      if (frameIds.length) await chrome.scripting.executeScript({ target: { tabId, frameIds }, files: ["page.js"] });
    } catch {} // a page of the browser's own
  }
}

export async function hotReload() {
  const { reload } = await chrome.storage.local.get("reload");
  await chrome.storage.local.remove("reload");
  if (reload) await chrome.tabs.reload(reload as number).catch(() => {});

  let page = await read(PAGE), rest = await read(REST);
  for (;;) {
    await new Promise((r) => setTimeout(r, 300));
    await chrome.runtime.getPlatformInfo(); // keeps this script from being put to sleep
    const now = [await read(PAGE), await read(REST)] as const;
    if (now[0] === page && now[1] === rest) continue;
    await new Promise((r) => setTimeout(r, 100));
    if ((await read(PAGE)) !== now[0] || (await read(REST)) !== now[1]) continue; // still being written
    if (now[1] !== rest) {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      await chrome.storage.local.set({ reload: tab?.id });
      return chrome.runtime.reload();
    }
    [page, rest] = now;
    await swap();
  }
}
