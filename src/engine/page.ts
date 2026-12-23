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

async function save({ name, ask }: { name: string; ask: boolean }) {
  const file = await calls.ask("result", {});
  if (!file) throw new Error("The file is gone. Export it again");
  const url = URL.createObjectURL(file);
  try {
    // Done only when the file is: a chosen place comes later, and closing this page would cut it short.
    const id = await chrome.downloads.download({ url, filename: name, saveAs: ask });
    for (;;) {
      const [d] = await chrome.downloads.search({ id });
      if (!d || d.state === "complete") return;
      if (d.state === "interrupted") throw new Error(d.error || "interrupted");
      await new Promise((r) => setTimeout(r, 200));
    }
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    throw new Error(/cancel/i.test(why) ? "Saving was cancelled" : `The file could not be saved: ${why}`);
  } finally { URL.revokeObjectURL(url); }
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
