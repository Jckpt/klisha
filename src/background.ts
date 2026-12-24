// Puts the picker in every frame of the tab, and vouches for the panels it started.
import { hotReload } from "./dev.ts";
import { download } from "./engine/download.ts";

if (process.env.DEV) void hotReload();

chrome.action.onClicked.addListener(async (tab) => {
  const tabId = tab.id!;
  try {
    // Where it runs already, the icon starts or ends the picking.
    const toggle = () => {
      const { klisha } = globalThis as { klisha?: () => void };
      klisha?.();
      return Boolean(klisha);
    };
    const frames = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: toggle });
    const frameIds = frames.filter((f) => !f.result).map((f) => f.frameId);
    if (frameIds.length) await chrome.scripting.executeScript({ target: { tabId, frameIds }, files: ["page.js"] });
    await chrome.action.setTitle({ tabId, title: "Pick a video to trim" });
  } catch {
    // The browser's own pages and its store never let extensions in.
    await chrome.action.setTitle({ tabId, title: "Extensions cannot run on this page" });
    await chrome.action.setBadgeText({ tabId, text: "!" });
  }
});

chrome.runtime.onMessage.addListener((m, from, reply) => {
  if (from.id !== chrome.runtime.id) return;
  const key = `t${m.token}`, { session } = chrome.storage;
  if (m.kind === "picked") {
    // One frame has a film, so the others stop looking.
    if (from.tab?.id) chrome.tabs.sendMessage(from.tab.id, { kind: "stop", except: m.me }).catch(() => {});
  } else if (m.kind === "token") {
    void session.set({ [key]: true }).then(() => reply(true));
    return true;
  } else if (m.kind === "check") {
    // Each token opens one engine. A page cannot send these messages, so it cannot get one.
    void session.get(key).then(async (o) => { await session.remove(key); reply(o[key] === true); });
    return true;
  } else if (m.kind === "save") {
    // Only in Firefox, see `save` in `engine/page.ts`. The answer is what went wrong.
    download(m).then(() => reply(""), (e) => reply(e instanceof Error ? e.message : String(e)));
    return true;
  }
});
