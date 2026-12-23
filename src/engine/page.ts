// A hidden page of the extension inside the site's page. It owns the worker that encodes, may read films
// from any address and saves the result. It obeys only a panel the background script vouches for.
import { type Engine, type Jobs, type Reply, answer, caller } from "./messages.ts";

let port: MessagePort | null = null;
let worker: Worker | null = null;
const post = (r: Reply) => port?.postMessage(r);
const calls = caller<Jobs>((m) => worker?.postMessage(m), (progress) => post({ progress }));

function start() {
  worker?.terminate();
  calls.failAll("stopped");
  worker = new Worker("worker.js");
  worker.onmessage = ({ data }: MessageEvent<Reply>) => calls.heard(data);
  worker.onerror = (e) => calls.failAll(e.message || "the encoder did not start");
}

async function cancel() {
  // Killed only when it does not stop by itself, as when it waits for a dead server.
  let clock: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((done) => { clock = setTimeout(done, 2500, true); });
  const fresh = await Promise.race([calls.ask("cancel", {}).then(() => false), late]);
  clearTimeout(clock);
  if (fresh) start();
  return { fresh };
}

// Firefox lets only the background script save files, and unlike Chrome it can send that one the file.
// Asking how it goes also keeps the script from being put to sleep.
async function viaBackground<T>(message: object): Promise<T> {
  const { error, answer } = (await chrome.runtime.sendMessage(message)) as { error?: string; answer: T };
  if (error) throw new Error(error);
  return answer;
}

async function save({ name, ask }: { name: string; ask: boolean }) {
  const file = await calls.ask("result", {});
  if (!file) throw new Error("The file is gone. Export it again");
  const own = Boolean(chrome.downloads), url = own ? URL.createObjectURL(file) : "";
  try {
    // Done only when the file is: a chosen place comes later, and closing this page would cut it short.
    const id = own
      ? await chrome.downloads.download({ url, filename: name, saveAs: ask })
      : await viaBackground<number>({ kind: "download", file, name, ask });
    for (;;) {
      const [d] = own
        ? await chrome.downloads.search({ id })
        : await viaBackground<chrome.downloads.DownloadItem[]>({ kind: "downloading", id });
      if (!d || d.state === "complete") return;
      if (d.state === "interrupted") throw new Error(d.error || "interrupted");
      await new Promise((r) => setTimeout(r, 200));
    }
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    throw new Error(/cancel/i.test(why) ? "Saving was cancelled" : `The file could not be saved: ${why}`);
  } finally { if (own) URL.revokeObjectURL(url); }
}

addEventListener("message", async (e) => {
  const mine = e.ports[0];
  if (port || !e.data?.token || !mine) return;
  if (!(await chrome.runtime.sendMessage({ kind: "check", token: e.data.token })) || port) return;
  port = mine;
  start();
  port.onmessage = ({ data }) => {
    const { id, kind, ...m } = data as { id: number; kind: keyof Engine } & Record<string, never>;
    void answer(id, kind === "cancel" ? cancel() : kind === "save" ? save(m as never) : calls.ask(kind, m as never), post);
  };
  port.postMessage("ready");
});
