import {
  Ban, Check, ChevronDown, ChevronLeft, ChevronRight, LoaderCircle, Pause, Play, RotateCcw, RotateCw, Volume2, VolumeX, X, ZoomIn, ZoomOut,
} from "lucide";

type Kid = Node | string;
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
}
/** Marks an element as one of UI SDK's, for its stylesheet. */
export function slot<T extends HTMLElement>(name: string, n: T, variant?: string): T {
  n.dataset.slot = name;
  if (variant) n.dataset.variant = variant;
  return n;
}

// ---- icons: Lucide, some with a dotted line or a number added ----

// Built by hand, for a page may forbid scripts to parse markup.
function svg(tag: string, props: Record<string, string | number | undefined>, ...kids: Kid[]) {
  const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(props)) n.setAttribute(k, String(v));
  n.append(...kids);
  return n;
}
const shapes = (icon: typeof Play) => icon.map(([tag, props]) => svg(tag, props));
const drawing = (width: number, ...kids: Kid[]) =>
  svg("svg", { viewBox: `0 0 ${width} 24`, width, height: 24, fill: "none", stroke: "currentColor", "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" }, ...kids);
const dots = () => svg("path", { d: "M2 2v20", "stroke-dasharray": "2.5 3.5", "stroke-linecap": "butt" });
const ten = () => svg("text", { x: 12, y: 15.2, "text-anchor": "middle", "font-size": 8.5, "font-weight": 700, stroke: "none", fill: "currentColor", "font-family": "system-ui, sans-serif" }, "10");
// Scissors cutting along the dotted line: one blade runs down beside it, the other ends at it.
const scissors = () => [dots(), svg("circle", { cx: 10.5, cy: 4.5, r: 2.5 }), svg("path", { d: "M10.5 7v14.5" }), svg("circle", { cx: 19, cy: 9, r: 2.5 }), svg("path", { d: "M16.6 9.9 6 14" })];

const PLAIN = {
  ban: Ban, check: Check, "chevron-down": ChevronDown, "chevron-left": ChevronLeft, "chevron-right": ChevronRight, loading: LoaderCircle, pause: Pause, play: Play,
  sound: Volume2, muted: VolumeX, x: X, "zoom-in": ZoomIn, "zoom-out": ZoomOut,
};
const DRAWN = {
  back10: () => drawing(24, ...shapes(RotateCcw), ten()),
  on10: () => drawing(24, ...shapes(RotateCw), ten()),
  // A mouse with its right button filled in.
  "right-click": () => drawing(24, svg("rect", { x: 5, y: 2, width: 14, height: 20, rx: 7 }), svg("path", { d: "M5 10h7V2a7 7 0 0 1 7 7v1h-7", fill: "currentColor" })),
  "cut-replay": () => drawing(28, dots(), svg("g", { transform: "translate(5 0)" }, ...shapes(RotateCcw))),
  "cut-start": () => drawing(24, ...scissors()),
  "cut-end": () => drawing(24, svg("g", { transform: "matrix(-1 0 0 1 24 0)" }, ...scissors())),
};
export type Icon = keyof typeof PLAIN | keyof typeof DRAWN;

export const icon = (name: Icon) => (name in DRAWN ? DRAWN[name as keyof typeof DRAWN]() : drawing(24, ...shapes(PLAIN[name as keyof typeof PLAIN])));
/** Puts an icon into an element, unless it is there already. */
export function setIcon(n: HTMLElement, name: Icon) {
  if (n.dataset.icon === name) return;
  n.dataset.icon = name;
  n.replaceChildren(icon(name));
}
