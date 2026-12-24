// Pointing at the page: shows which element is meant and how many films are inside.
import { order, selector } from "../logic/pick.ts";
import { el, icon } from "./dom.ts";
import { PRESS, hide, root, secret, show } from "./layer.ts";
import { type Left, closePanel, leavePanel, openPanel } from "./panel.ts";

const me = secret(); // which frame this is
const SCROLL = [" ", "PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];

// Firefox has it on the element.
const inner = (n: HTMLElement & { openOrClosedShadowRoot?: ShadowRoot | null }): ShadowRoot | null =>
  chrome.dom?.openOrClosedShadowRoot(n) ?? n.openOrClosedShadowRoot ?? n.shadowRoot;
function filmsIn(n: Element | ShadowRoot): HTMLVideoElement[] {
  const s = n instanceof HTMLElement ? inner(n) : null;
  return [...(n instanceof HTMLVideoElement ? [n] : []), ...(s ? filmsIn(s) : []), ...[...n.children].flatMap(filmsIn)];
}
// Players may keep a spare, empty video on top of the one that plays.
const isUsed = (v: HTMLVideoElement) => v.networkState !== v.NETWORK_EMPTY;
function usedIn(n: Element) {
  const all = filmsIn(n), used = all.filter(isUsed);
  return used.length ? used : all;
}
const up = (n: Element) => {
  const parent = n.parentNode;
  return parent instanceof ShadowRoot ? parent.host : parent instanceof Element ? parent : null;
};

const box = el("div", { className: "target" }), tag = el("div", { className: "tag" }), marks = el("div");
const help = el("div", { className: "help" }, el("kbd", { textContent: "Esc" }), "/", icon("right-click"), "to cancel");
let picking = false, spot: Element | null = null, target: Element | null = null, found: HTMLVideoElement[] = [], point = { x: 0, y: 0 };

const over = (n: Element) => {
  const r = n.getBoundingClientRect();
  return point.x >= r.left && point.x <= r.right && point.y >= r.top && point.y <= r.bottom;
};
const lay = (n: HTMLElement, { left, top, width, height }: DOMRect) => Object.assign(n.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });

function mark(n: Element | null) {
  target = n;
  box.hidden = tag.hidden = !n;
  const films = n ? usedIn(n) : [];
  found = order(films.map((v) => {
    const r = v.getBoundingClientRect(), seen = (a: number, b: number, most: number) => Math.max(0, Math.min(b, most) - Math.max(a, 0));
    return { w: seen(r.left, r.right, innerWidth), h: seen(r.top, r.bottom, innerHeight), playing: !v.paused, ready: v.readyState > 0, hit: over(v) };
  })).map((i) => films[i]!);
  marks.replaceChildren(...found.map((v) => { const m = el("div", { className: "film" }); lay(m, v.getBoundingClientRect()); return m; }));
  if (!n) return;
  const r = n.getBoundingClientRect(), more = found.length ? " found" : "";
  box.className = `target${more}`;
  lay(box, r);
  tag.className = `tag${more}`;
  tag.replaceChildren(el("b", { textContent: selector(n.localName, n.id, [...n.classList]) }), found.length ? ` ${found.length} video${found.length > 1 ? "s" : ""}` : " no video here");
  Object.assign(tag.style, { left: `${Math.max(4, Math.min(r.left, innerWidth - 300))}px`, top: `${r.top > 30 ? r.top - 28 : Math.max(4, r.top + 4)}px` });
}

function deepest(x: number, y: number) {
  let n = document.elementFromPoint(x, y);
  for (;;) {
    const next: Element | null | undefined = n instanceof HTMLElement ? inner(n)?.elementFromPoint(x, y) : null;
    if (!next || next === n) return n;
    n = next;
  }
}

function aim(x: number, y: number) {
  point = { x, y };
  const n = deepest(x, y);
  if (!n || n === spot) return;
  spot = n;
  // Players lay their buttons beside the film, not around it. If nothing inside this element is a
  // film, the nearest wrapper with a film under the pointer is what was meant.
  let best = n, sure = false;
  for (let a: Element | null = n; a && a !== document.body && a !== document.documentElement; a = up(a)) {
    const films = usedIn(a), hit = films.filter(over), full = hit.some(isUsed);
    if (!films.length) continue;
    // Above an empty one only a wrapper with a real one in the same place is worth taking.
    if (full || (!sure && (a === n || hit.length))) best = a;
    if (films.some(isUsed)) break;
    sure = true;
  }
  mark(best);
}

const swallow = (e: Event) => { e.preventDefault(); e.stopImmediatePropagation(); };
const onMove = (e: MouseEvent) => aim(e.clientX, e.clientY);
const onLeave = (e: MouseEvent) => { if (!e.relatedTarget) { spot = null; mark(null); } };
const onPress = (e: Event) => {
  swallow(e);
  if (e.type === "contextmenu") return cancel();
  if (e.type !== "click") return;
  onMove(e as MouseEvent);
  choose();
};
const onKey = (e: KeyboardEvent) => {
  if (e.key === "Escape") cancel();
  else if (e.key === "Enter" && target) choose();
  else if (e.key === "ArrowUp" && target) mark(up(target) ?? target);
  else if (e.key === "ArrowDown" && target) mark([...target.children].find((k) => filmsIn(k).length) ?? target.firstElementChild ?? target);
  else if (!SCROLL.includes(e.key)) return;
  swallow(e);
};

function start() {
  // The click on the icon may have left the keyboard with the browser's own bar, where Esc would go.
  if (top === self) window.focus();
  picking = true;
  spot = null;
  show();
  root.append(box, tag, marks, ...(top === self ? [help] : []));
  mark(null);
  addEventListener("mousemove", onMove, true);
  document.addEventListener("mouseout", onLeave, true);
  addEventListener("keydown", onKey, true);
  for (const p of PRESS) addEventListener(p, onPress, { capture: true, passive: false });
}
function stop() {
  if (!picking) return;
  picking = false;
  removeEventListener("mousemove", onMove, true);
  document.removeEventListener("mouseout", onLeave, true);
  removeEventListener("keydown", onKey, true);
  for (const p of PRESS) removeEventListener(p, onPress, { capture: true });
  for (const n of [box, tag, marks, help]) n.remove();
  hide();
}
/** Has the other frames stop. That fails once the extension has been reloaded. */
const tellOthers = () => { try { void chrome.runtime.sendMessage({ kind: "picked", me }); } catch {} };
function cancel() {
  stop();
  tellOthers();
}
function choose() {
  if (!found.length) {
    box.classList.remove("refuse");
    void box.offsetWidth;
    box.classList.add("refuse");
    return;
  }
  cancel();
  openPanel(found);
}

chrome.runtime.onMessage.addListener((m) => { if (m.kind === "stop" && m.except !== me) stop(); });
export function toggle() {
  if (closePanel()) return;
  if (picking) stop(); else start();
}

/** For `npm run dev`: ends this script's work, and has a newer one go on from there. */
export function leave() {
  const was = { picking, panel: leavePanel() };
  stop();
  return was;
}
export function takeOver({ picking, panel }: { picking: boolean; panel: Left | null }) {
  if (panel) openPanel(panel.films, panel.state);
  else if (picking) start();
}
