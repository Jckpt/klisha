// Times, numbers and names as the panel shows them.

export const clamp = (x: number, low: number, high: number) => Math.min(Math.max(x, low), high);

/** A number for reading: at most `places` decimals. */
export const decimal = (x: number, places: number) => String(Number(x.toFixed(places)));

const two = (n: number) => String(n).padStart(2, "0");

/** `1:02:03.4`, `2:03.4` or `0:03.4`, with as many decimals as asked for. */
export function clock(seconds: number, places = 1): string {
  const unit = 10 ** places;
  const n = Math.round(Math.max(seconds, 0) * unit);
  const [h, m, s] = [Math.floor(n / unit / 3600), Math.floor(n / unit / 60) % 60, Math.floor(n / unit) % 60];
  const tail = two(s) + (places ? `.${String(n % unit).padStart(places, "0")}` : "");
  return h ? `${h}:${two(m)}:${tail}` : `${m}:${tail}`;
}

/** Reads a number written with a dot or a comma. */
export function number(text: string): number | null {
  const t = text.trim().replace(",", ".");
  return t.length <= 12 && /^(\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : null;
}

/** The page's title as a file name every system accepts. */
export function titleName(title: string): string {
  let short = "";
  // oxlint-disable-next-line no-control-regex
  for (const word of title.replace(/[/:\\\n\r\t\0*?"<>|~]/g, " ").split(/\s+/)) {
    if (short.length + word.length > 100) break;
    short += (short && " ") + word;
  }
  return short.replace(/^[. ]+|[. ]+$/g, "") || "video";
}

export const fileName = (name: string, start: number, end: number) =>
  `${titleName(name)} (${clock(start).replaceAll(":", ".")}-${clock(end).replaceAll(":", ".")}).mp4`;
