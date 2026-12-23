// The layer over the page. Its shadow root is closed, so the page cannot look inside.
import { el } from "./dom.ts";
import style from "./style.css";
import { css, seeInside } from "./ui.ts";

export const host = document.createElement("clip-trimmer-layer");
host.style.cssText = "all:initial;position:fixed;inset:0;width:100%;height:100%;margin:0;padding:0;border:0;background:none;overflow:visible;pointer-events:none;color-scheme:light dark;z-index:2147483647";
host.popover = "manual";
export const root = host.attachShadow({ mode: "closed" });
root.append(el("style", { textContent: css + style }));
seeInside(root);

export function show() {
  document.documentElement.append(host);
  try { host.showPopover(); } catch {}
}

/** Takes the layer away, unless something is still using it. */
export function hide() {
  if (!root.querySelector("dialog, iframe, .target")) host.remove();
}

/** The events a click is made of, which the page must not get. */
export const PRESS = ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "dblclick", "contextmenu", "touchstart", "touchend", "touchmove", "wheel"];

// Pages without https have no crypto.randomUUID().
export const secret = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
