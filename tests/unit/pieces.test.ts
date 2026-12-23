import fs from "node:fs";
import { describe, expect, test } from "vite-plus/test";
import { type Run, cover } from "../../src/engine/pieces.ts";
import { sample } from "../support/media.ts";

// Films cut into 4-second pieces, as a player gets them: `i0` says how to read the pieces `s0-1`, `s0-2`…
const bytes = (folder: string, name: string) => fs.readFileSync(sample(`${folder}/${name}.mp4`));
const run = (folder: string, numbers: number[], type = "video/mp4"): Run => ({
  offset: 0,
  type,
  blob: new Blob([bytes(folder, "i0"), ...numbers.map((n) => bytes(folder, `s0-${n}`))]),
});
type Clip = Parameters<typeof cover>[1];
const clip = (start: number, end: number): Clip => ({ start, end, seconds: 120 });
type Tracks = Parameters<typeof cover>[0];
/** What was found for the first track. */
async function find(tracks: Tracks, wanted: Clip) {
  const found = await cover(tracks, wanted);
  if ("missing" in found) throw new Error(`Missing from ${found.missing}`);
  return found[0]!;
}
async function missing(tracks: Tracks, wanted: Clip) {
  const found = await cover(tracks, wanted);
  return "missing" in found ? found.missing : null;
}

describe("finding a clip in the pieces a page gave its player", () => {
  test("takes the pieces that hold the clip", async () => {
    const found = await find([{ runs: [run("dash", [1, 2, 3])] }], clip(5, 10));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ from: 5, to: 10, offset: 0 });
  });

  test("reads WebM too", async () => {
    const found = await find([{ runs: [run("webm", [1, 2, 3], "video/webm")] }], clip(5, 10));
    expect(found).toHaveLength(1);
    expect(found[0]!.blob.type).toBe("video/webm");
  });

  test("does not mind the order the pieces came in", async () => {
    const found = await find([{ runs: [run("dash", [3]), run("dash", [1, 2])] }], clip(5, 11));
    expect(found[0]!.from).toBe(5);
    expect(found.at(-1)!.to).toBe(11);
  });

  test("tells the first time that is missing", async () => {
    const gap = await missing([{ runs: [run("dash", [1, 2, 4])] }], clip(5, 15));
    expect(gap).toBeCloseTo(8, 1);
  });

  test("keeps qualities apart, because one file cannot hold both", async () => {
    const found = await find([{ runs: [run("dash", [1, 2]), run("dash-low", [3, 4])] }], clip(5, 15));
    expect(found).toHaveLength(2);
    expect(found[0]!.to).toBeCloseTo(8, 1);
    expect(found[1]!.from).toBeCloseTo(8, 1);
  });

  test("ignores a piece that was cut off", async () => {
    const whole = run("dash", [1, 2]);
    const gap = await missing(
      [{ runs: [{ ...whole, blob: whole.blob.slice(0, whole.blob.size - 100) }] }],
      clip(1, 7),
    );
    expect(gap).toBeCloseTo(4, 1);
  });

  // Told of the sound's gap first, the panel loaded that, then took the picture's earlier one for no progress.
  test("tells the earliest gap of all tracks", async () => {
    const sound = { runs: [run("dash", [1, 2, 3])] };
    const picture = { runs: [run("dash", [1, 4])] };
    const gap = await missing([sound, picture], clip(1, 15));
    expect(gap).toBeCloseTo(4, 1);
  });

  test.for([
    ["dash", "video/mp4"],
    ["webm", "video/webm"],
  ] as const)("goes on where it stopped when more of a stream has come: %s", async ([folder, type]) => {
    const grown = (numbers: number[], id?: string) => [{ runs: [{ ...run(folder, numbers, type), id }] }];
    const id = `grows ${folder}`;
    // Cut in the middle of the second piece, as bytes arrive.
    const whole = { ...run(folder, [1, 2], type), id };
    const part = { ...whole, blob: whole.blob.slice(0, whole.blob.size - bytes(folder, "s0-2").length / 2) };
    expect(await missing([{ runs: [part] }], clip(1, 7))).toBeGreaterThan(3);

    const wanted = [clip(1, 11), clip(17, 19), clip(5, 10)];
    const read = await Promise.all(wanted.map((c) => find(grown([1, 2, 3, 4, 5, 6], id), c)));
    for (const [i, c] of wanted.entries()) {
      const [got, fresh] = [read[i]![0]!, (await find(grown([1, 2, 3, 4, 5, 6]), c))[0]!];
      expect(new Uint8Array(await got.blob.arrayBuffer())).toEqual(new Uint8Array(await fresh.blob.arrayBuffer()));
    }
  });
});
