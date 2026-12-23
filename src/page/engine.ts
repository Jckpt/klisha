// The extension's own page, which encodes out of the site's reach.
import { type Ask, type Engine, type Reply, caller } from "../engine/messages.ts";
import { el } from "./dom.ts";
import { root, secret } from "./layer.ts";

export interface Connection {
  ask: Ask<Engine>;
  close(): Promise<void>;
}

export async function connect(progress: (at: number) => void): Promise<Connection> {
  const token = secret();
  await chrome.runtime.sendMessage({ kind: "token", token });
  const frame = el("iframe", { src: chrome.runtime.getURL("engine.html"), title: "" });
  frame.style.cssText = "position:fixed;width:1px;height:1px;border:0;opacity:0;pointer-events:none";
  const { port1: port, port2 } = new MessageChannel();
  const calls = caller<Engine>((m) => port.postMessage(m), progress);
  await new Promise<void>((done, fail) => {
    port.onmessage = ({ data }: MessageEvent<Reply | "ready">) => (data === "ready" ? done() : calls.heard(data));
    setTimeout(() => fail(new Error("The page blocked the extension's engine")), 15000);
    frame.onload = () => frame.contentWindow?.postMessage({ token }, "*", [port2]);
    root.append(frame);
  });
  return {
    ask: calls.ask,
    async close() {
      await calls.ask("cancel", {});
      port.close();
      frame.remove();
    },
  };
}
