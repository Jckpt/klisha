import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const SAMPLES = path.resolve(import.meta.dirname, "../../.samples");
export const sample = (name: string) => path.join(SAMPLES, name);

/** What ffprobe says about a film. */
export function probe(file: string) {
  const args = ["-v", "error", "-show_format", "-show_streams", "-of", "json", file];
  const { format, streams } = JSON.parse(execFileSync("ffprobe", args).toString()) as {
    format: { duration: string };
    streams: { codec_type: string; codec_name: string; width?: number; height?: number }[];
  };
  const video = streams.find((s) => s.codec_type === "video");
  const audio = streams.find((s) => s.codec_type === "audio");
  return {
    video: video?.codec_name,
    audio: audio?.codec_name,
    width: video?.width,
    height: video?.height,
    seconds: Number(format.duration),
    bytes: fs.statSync(file).size,
  };
}

/** Everything ffmpeg has to complain about when it decodes the whole film. */
export function decodingErrors(file: string) {
  const args = ["-v", "error", "-nostdin", "-i", file, "-f", "null", "-"];
  return execFileSync("sh", ["-c", 'ffmpeg "$@" 2>&1', "sh", ...args]).toString();
}

/** A checksum of every picture as it is shown, in order. */
export function pictures(file: string, { from, seconds }: { from?: number; seconds?: number } = {}) {
  const cut = from === undefined ? [] : ["-ss", String(from), "-t", String(seconds)];
  const args = ["-v", "error", "-nostdin", "-i", file, "-map", "0:v:0", ...cut, "-f", "framemd5", "-"];
  const lines = execFileSync("ffmpeg", args, { maxBuffer: 1e8 }).toString().split("\n");
  return lines.filter((line) => line && !line.startsWith("#")).map((line) => line.split(",").at(-1)!.trim());
}

const samples = (file: string, cut: string[] = []) => {
  const args = ["-v", "error", "-nostdin", "-i", file, ...cut, "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "s16le", "-"];
  const bytes = execFileSync("ffmpeg", args, { maxBuffer: 1e8 });
  return new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + (bytes.length & ~1)));
};
/** How many milliseconds the clip's sound is ahead of the film's, whose part from `from` on it is. */
export function soundAhead(clip: string, film: string, { from, seconds }: { from: number; seconds: number }) {
  const a = samples(film, ["-ss", String(from), "-t", String(seconds)]);
  const b = samples(clip);
  let best: [number, number] = [-Infinity, 0];
  for (let shift = -2400; shift <= 2400; shift += 4) {
    let sum = 0;
    for (let i = 12000; i < 48000; i += 5) sum += (a[i + shift] ?? 0) * (b[i] ?? 0);
    if (sum > best[0]) best = [sum, shift];
  }
  return best[1] / 48;
}
