import { describe, expect } from "vite-plus/test";
import { test } from "../support/extension.ts";
import { pictures, probe, sample } from "../support/media.ts";

/** Checks that every picture of `file` is the film's own, and the first of them the one at `start`. */
function expectCopy(file: string, film: string, { start, end }: { start: number; end: number }, sound?: string) {
  const [source, copy] = [probe(sample(film)), probe(file)];
  expect(copy).toMatchObject({
    video: source.video,
    audio: sound ?? source.audio,
    width: source.width,
    height: source.height,
  });
  expect(copy.seconds).toBeCloseTo(end - start, 0);

  // Only what is around the clip: a long film would take long to read.
  const from = Math.max(0, start - 1);
  const all = pictures(sample(film), { from, seconds: end - from + 1 });
  const made = pictures(file);
  // A still scene has the same picture many times, so all of the clip has to match, not just its beginning.
  const matches = all.flatMap((_, i) => (made.every((picture, k) => picture === all[i + k]) ? [i] : []));
  const each = Math.min(end - from + 1, source.seconds - from) / all.length;
  const off = (i: number) => Math.abs(from + i * each - start);
  expect(matches).not.toEqual([]);
  expect(Math.min(...matches.map(off))).toBeLessThan(each * 1.6);
}

describe("Original copies the film's own data", () => {
  test.for([
    { film: "t-1080.mp4", start: 0.7, end: 2.5 },
    { film: "t-hevc.mp4", start: 0.7, end: 2.5 },
    { film: "t-av1.webm", start: 0.7, end: 2.5 },
    { film: "t-vp9.webm", start: 1, end: 3 },
    { film: "t-vp8.webm", start: 0.5, end: 2.5 },
    { film: "t-turned.mp4", start: 0.5, end: 2.5 },
    { film: "t-vertical.mp4", start: 0.5, end: 2.5 },
    { film: "w-long.mp4", start: 101.3, end: 131.3 },
  ])("$film", async ({ film, ...clip }, { open }) => {
    const panel = await open(`copy.html?f=${film}`);
    await panel.trim(clip.start, clip.end);
    await panel.openExport("Original");
    const estimate = await panel.estimate();
    const { file } = await panel.export();
    expectCopy(file, film, clip);
    expect(probe(file).bytes / 1e6).toBeCloseTo(estimate, 1);
  });

  test.for([
    { from: "MP4 pieces", address: "pieces.html?d=dash", start: 70, end: 95, made: { video: "h264", audio: "aac" } },
    {
      from: "WebM pieces",
      address: "pieces.html?d=webm",
      start: 13.2,
      end: 31.7,
      made: { video: "vp9", audio: "opus" },
    },
    { from: "an HLS playlist", address: "hls.html", start: 41, end: 60, made: { video: "h264", audio: "aac" } },
  ])("from $from, without playing it", async ({ address, start, end, made }, { open }) => {
    const panel = await open(address);
    await panel.trim(start, end);
    await panel.openExport("Original");
    const { file } = await panel.export();
    expect(probe(file)).toMatchObject(made);
    expect(probe(file).seconds).toBeCloseTo(end - start, 0);
    expect(await panel.page.evaluate(() => window.plays)).toBe(0);
  });

  test("a film whose quality changes in the clip is encoded, as well as its best part", async ({ open }) => {
    const panel = await open("pieces.html?d=dash&low=80");
    await panel.trim(70, 95);
    await panel.openExport("Original");
    const made = probe((await panel.export()).file);
    expect(made).toMatchObject({ video: "h264", height: 480 });
    expect(made.seconds).toBeCloseTo(25, 0);
  });
});

test("Custom copies too when nothing in it differs from the film", async ({ open }) => {
  const panel = await open("copy.html?f=t-vp9.webm");
  await panel.trim(1, 3);
  await panel.openExport("Custom");
  await panel.estimate();
  await panel.choose("Codec", "VP9");
  expectCopy((await panel.export()).file, "t-vp9.webm", { start: 1, end: 3 });

  await panel.choose("Codec", "H.264");
  expect(probe((await panel.export()).file).video).toBe("h264");
});

describe("a size the site has ready is copied from there", () => {
  test.for([
    { mode: "Custom", choice: "720p", from: "multi/v1.m3u8" },
    { mode: "Custom", choice: "360p", from: "multi/v3.m3u8" },
    { mode: "File size", choice: "4", from: "multi/v2.m3u8" },
    { page: "multits", mode: "Custom", choice: "480p", from: "multits/v1.m3u8" },
    { page: "multisep", mode: "Custom", choice: "480p", from: "multisep/v1.m3u8", sound: true },
  ])("$page $mode $choice", async ({ page = "multi", mode, choice, from, sound }, { open }) => {
    const panel = await open(`${page}.html`);
    await panel.trim(5.3, 25.3);
    await panel.openExport(mode);
    await panel.estimate();
    if (mode === "Custom") await panel.choose("Resolution", choice);
    else await panel.typeSize(choice);
    const { file } = await panel.export();
    expectCopy(file, from, { start: 5.3, end: 25.3 }, sound ? "aac" : undefined);
    // The film itself is still what "Original" gives.
    await panel.press("Original");
    expect(probe((await panel.export()).file).height).toBe(1080);
  });
});

describe("streams that are not plain", () => {
  test.for([
    { kind: "locked with a key", page: "hlsaes", from: "multits/v1.m3u8" },
    { kind: "whose clock starts again in the clip", page: "hlsgap", from: "hlsgap/all.mp4" },
    { kind: "in H.265", page: "hlshevc", from: "hlshevc/v.m3u8" },
  ])("$kind", async ({ page, from }, { open }) => {
    const panel = await open(`${page}.html`);
    await panel.trim(5.3, 17.3);
    await panel.openExport("Original");
    await panel.estimate();
    expectCopy((await panel.export()).file, from, { start: 5.3, end: 17.3 }, "aac");
  });
});
