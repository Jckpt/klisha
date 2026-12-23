import { describe, expect } from "vite-plus/test";
import { pickAt, test } from "../support/extension.ts";
import { decodingErrors, probe, sample, soundAhead } from "../support/media.ts";
import { Panel, settle } from "../support/panel.ts";

describe("Custom", () => {
  test.for([
    ["H.264", "h264"],
    ["HEVC", "hevc"],
    ["VP9", "vp9"],
    ["AV1", "av1"],
  ] as const)("encodes %s about as big as it said", async ([name, codec], { open }) => {
    const panel = await open("o-rabbit.html");
    await panel.trim(5, 15);
    await panel.openExport("Custom");
    await panel.estimate();
    await panel.choose("Resolution", "720p");
    await panel.choose("Codec", name);
    const estimate = await panel.estimate();
    const { file } = await panel.export();
    const made = probe(file);
    expect(made).toMatchObject({ video: codec, height: 720 });
    expect(made.seconds).toBeCloseTo(10, 0);
    expect(Math.abs(made.bytes / 1e6 - estimate)).toBeLessThan(estimate * 0.15);
    expect(decodingErrors(file)).toBe("");
  });

  // The export has to stop the measuring first, whatever that is doing.
  test.for([0, 220, 400])("Export works %i ms after the measuring began", async (ms, { open }) => {
    const panel = await open("long.html");
    await panel.openExport("Custom");
    await settle(ms);
    await panel.export();
  });
});

describe("File size", () => {
  test.for([
    // A noisy film is the hardest to fit.
    { film: "noise", from: 0, to: 2.8, limit: 0.3 },
    { film: "long", from: 60, to: 180, limit: 8 },
    { film: "long", from: 0, to: 390, limit: 10 },
  ])("$film, $from–$to s, fits into $limit MB", async ({ film, from, to, limit }, { open }) => {
    const panel = await open(`${film}.html`);
    await panel.trim(from, to);
    await panel.openExport("File size");
    await panel.typeSize(limit);
    const made = probe((await panel.export()).file);
    expect(made.bytes).toBeLessThanOrEqual(limit * 1e6);
    expect(made.seconds).toBeCloseTo(to - from, 0);
  });

  test("a limit above the film's own size makes no bigger file", async ({ open }) => {
    const whole = probe(sample("w-long.mp4"));
    const panel = await open("long.html");
    await panel.trim(0, 60);
    await panel.openExport("File size");
    await panel.typeSize(200);
    expect(probe((await panel.export()).file).bytes).toBeLessThan(((whole.bytes * 60) / whole.seconds) * 1.08);
  });

  test.for(["o-rabbit", "noise"])("the smallest size offered really comes out: %s", async (film, { open }) => {
    const panel = await open(`${film}.html`);
    await panel.openExport("File size");
    await panel.estimate();
    const least = (await panel.sizeMarks())[0]!;
    await panel.typeSize(least);
    expect(probe((await panel.export()).file).bytes).toBeLessThanOrEqual(least * 1e6);
  });
});

describe("films that are harder to get at", () => {
  test.for(["mse.html", "http://film.test/pages/long.html"])("%s", async (address, { open, server }) => {
    const panel = await open(address.replace("film.test", `film.test:${server.port}`));
    await panel.openExport("File size");
    await panel.typeSize(1);
    await panel.export();
  });

  test("one that was loading before the extension was there is recorded, but only when asked", async ({
    visit,
    extension,
  }) => {
    const page = await visit("pieces.html");
    // Cuts the panel off from the pieces that were kept.
    await page.evaluate(() => {
      const real = MessagePort.prototype.postMessage;
      MessagePort.prototype.postMessage = function (message: unknown) {
        return real.call(this, Array.isArray(message) ? null : message);
      };
    });
    await extension.pressIcon(page);
    const panel = new Panel({ page, extension });
    await expect.poll(panel.exists).toBe(true);
    await pickAt(panel, [300, 200]);
    await panel.trim(2, 4);
    await panel.openExport("Original");
    await panel.press("Export");
    expect(await panel.outcome()).toMatch(/Reload the page/);
    expect(await page.evaluate(() => window.plays)).toBe(0);
    await panel.press("Record instead");
    await expect.poll(panel.status, { timeout: 20_000 }).toMatch(/^Done/);
  });
});

// Each of these codecs begins with something that is not heard, and each in its own way.
test.for(["t-51.mov", "t-vorbis.webm", "t-vp9-10.webm", "t-mp3real.mp4"])("the sound stays in step: %s", async (film, { open }) => {
  const panel = await open(`copy.html?f=${film}`);
  await panel.trim(0.5, 2.3);
  await panel.openExport("Custom");
  await panel.choose("Resolution", "240p");
  const { file } = await panel.export();
  expect(Math.abs(soundAhead(file, sample(film), { from: 0.5, seconds: 1.8 }))).toBeLessThan(1);
});
