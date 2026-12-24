// UI SDK's behaviours on plain elements. Its own web components cannot be used here: a content script
// has no customElements. The look is UI SDK's own default stylesheet.
import { menu as menuParts } from "@ui-sdk/core/menu";
import { applyRenderAttrs, attrs, bind, conditional, connect, present, subscribe } from "@ui-sdk/core/renderer";
import { segmentedControl } from "@ui-sdk/core/segmented-control";
import { select as selectParts } from "@ui-sdk/core/select";
import { slider as sliderParts } from "@ui-sdk/core/slider";
import { tooltip } from "@ui-sdk/core/tooltip";
import sheet from "@ui-sdk/core/web.css";
import { el } from "./dom.ts";

// UI SDK calls this one without its window, which Firefox refuses in an extension's scripts. The page keeps its own.
window.requestIdleCallback &&= window.requestIdleCallback.bind(window);

// UI SDK types each of its parts on its own, which code that wires any of them cannot use.
// oxlint-disable-next-line no-explicit-any
type Any = any;
type Options = Record<string, unknown>;
interface Part { slot: string; el: HTMLElement; props: Options; record?: Any; unwatch?: () => void; unbind?: (() => void) | null; off?: () => void }

export interface Control {
  el: HTMLElement;
  /** Only once the elements are in the page. */
  start(): void;
  stop(): void;
  set(options: Options): void;
}
/** One with a list that opens. `close` tells whether it was open. */
export interface Opening extends Control {
  isOpen(): boolean;
  close(): boolean;
}
export interface Choice { value: string; label: string }

let count = 0;

function wire(primitive: Any, first: Options) {
  const id = `klisha-${++count}`, parts = new Set<Part>();
  let options: Options = { ...first, id }, live = false;
  const instance = primitive(options);

  function sync(p: Part) {
    p.off ??= connect(p.record, p.el) as () => void;
    const shows = present(p.record), a: Any = attrs(p.record);
    if (shows && a.hidden === undefined && conditional(p.record)) p.el.hidden = false;
    applyRenderAttrs(p.el, a, id);
    if (!shows) p.el.hidden = true;
    if (shows && !p.unbind) {
      let cleanup: Any;
      p.unbind = () => cleanup?.();
      cleanup = bind(p.record, p.el);
    } else if (!shows && p.unbind) {
      const { unbind } = p;
      p.unbind = null;
      unbind();
    }
  }
  function wake(p: Part) {
    p.record = instance.part(p.slot, p.props);
    p.unwatch = subscribe(p.record, () => sync(p)) as () => void;
    sync(p);
  }
  function drop(p: Part) {
    p.unwatch?.();
    p.unbind?.();
    p.off?.();
    parts.delete(p);
  }

  return {
    part<T extends HTMLElement>(slot: string, n: T, props: Options = {}): T {
      const p = { slot, el: n, props };
      parts.add(p);
      if (live) wake(p);
      return n;
    },
    remove(n: HTMLElement) {
      for (const p of parts) if (p.el === n) drop(p);
      n.remove();
    },
    set(patch: Options) {
      if (Object.keys(patch).every((k) => patch[k] === options[k])) return;
      instance.setOptions((options = { ...options, ...patch }));
      if (live) parts.forEach(sync);
    },
    start() { live = true; parts.forEach(wake); },
    stop() {
      if (!live) return;
      [...parts].forEach(drop);
      instance.destroy();
      live = false;
    },
    isOpen: (): boolean => instance.get().open,
    close(): boolean {
      const { open } = instance.get();
      if (open) instance.api.setOpen(false);
      return open;
    },
  };
}

/** The sheet for the panel. Pages set their own size for `rem`, which must not change the panel's. */
export const css = sheet.replace(/(-?[\d.]+)rem\b/g, (_, n) => `${n * 16}px`);

/**
 * Listeners on the document see only the host of a closed shadow root, so to UI SDK every press inside
 * would be one outside an open list. This changes events only for the extension, never for the page.
 */
export function seeInside(root: ShadowRoot) {
  const path = Event.prototype.composedPath;
  Event.prototype.composedPath = function () {
    const seen = path.call(this);
    if (seen[0] !== root.host) return seen;
    const inside: EventTarget[] = [];
    for (let n: Node | null = this instanceof MouseEvent ? root.elementFromPoint(this.clientX, this.clientY) : root.activeElement; n; n = n.parentNode) inside.push(n);
    return [...inside, ...seen];
  };
}

export function segmented<T extends string>(label: string, items: Record<T, string>, onChange: (value: T) => void): Control {
  const w = wire(segmentedControl, { value: null, onValueChange: (v: T | null) => v && onChange(v) });
  const buttons = Object.entries<string>(items).map(([value, textContent]) => w.part("item", el("button", { type: "button", textContent }), { value }));
  return { ...w, el: w.part("root", el("div", { ariaLabel: label }, w.part("indicator", el("div")), ...buttons)) };
}

export function slider(label: string, max: number, onChange: (value: number) => void): Control {
  const w = wire(sliderParts, { value: 0, min: 0, max, step: 1, onValueChange: onChange }), first = { index: 0, id: "0" };
  const thumb = w.part("thumb", el("div", {}, w.part("thumb-input", el("input", { ariaLabel: label }), first)), first);
  const track = w.part("track", el("div", {}, w.part("indicator", el("div")), thumb));
  return { ...w, el: w.part("root", el("div", { className: "slider" }, w.part("control", el("div", {}, track)))) };
}

export function select(label: string, onChange: (value: string) => void): Opening & { fill(items: Choice[]): void } {
  const w = wire(selectParts, { value: null, items: [], loop: true, modal: false, onValueChange: (v: string | null) => v !== null && onChange(v) });
  const name = w.part("label", el("span", { textContent: label })), list = w.part("content", el("div"), { side: "bottom", align: "start", sideOffset: 4 });
  const trigger = w.part("trigger", el("button", { type: "button" }, w.part("value", el("span"), { text: true })));
  let shown = "", rows: HTMLElement[] = [];
  return {
    ...w,
    el: w.part("root", el("div", { className: "select" }, name, trigger, list)),
    fill(items) {
      const key = JSON.stringify(items);
      if (key === shown) return;
      shown = key;
      rows.forEach(w.remove);
      w.set({ items });
      rows = items.map(({ value, label }, index) => {
        const sign = el("span"), n = el("div", {}, el("span", { textContent: label }), sign);
        sign.dataset.slot = "select-item-indicator";
        list.append(n);
        return w.part("item", n, { value, label, index });
      });
    },
  };
}

/** A button that opens a list of actions: `{ name: text }`. */
export function menu(trigger: HTMLElement, items: Record<string, string>, onAction: (name: string) => void): Opening {
  const w = wire(menuParts, { loop: true, modal: false, onAction });
  w.part("trigger", trigger);
  const list = w.part("content", el("div"), { side: "bottom", align: "end", sideOffset: 4 });
  for (const [value, textContent] of Object.entries(items)) list.append(w.part("item", el("div", { textContent }), { value }));
  return { ...w, el: list };
}

/** Names a button. It shows sooner than the browser's own tooltip. */
export function tip(trigger: HTMLElement, text: string): Control & { say(text: string): void } {
  const w = wire(tooltip, { delay: 350, type: "label" }), words = el("div", { textContent: text });
  w.part("trigger", trigger);
  w.part("content", words, { side: "top", sideOffset: 6 });
  return { ...w, el: words, say: (t) => { if (words.textContent !== t) words.textContent = t; } };
}
