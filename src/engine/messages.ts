// What the panel asks of the engine, and what it gets back.
import type { Codec, Plan, Source } from "../logic/plan.ts";
import type { Caught } from "./pieces.ts";

/** Where the film is. `offset` turns the times of a recording into the player's. */
export type Way = { url: string } | { blob: Blob; offset?: number } | { lists: string[] } | { caught: Caught[] };

/** The clip, and how long the film is. */
export interface Clip {
  start: number;
  end: number;
  seconds: number;
}
/** `fps` is the film's own. */
export interface Export {
  plan: Plan;
  start: number;
  end: number;
  fps: number;
}

/** The worker's jobs. */
export interface Jobs {
  /** `missing` is the first time that is not among the pieces that were caught. */
  open(m: Clip & { way: Way }): Promise<{ source: Source } | { missing: number }>;
  /** Looks through the pieces in advance. */
  scan(m: Clip & { caught: Caught[] }): Promise<void>;
  encode(m: Export): Promise<{ size: number }>;
  /** How big the clip will come out, in bytes a second. */
  measure(m: Export): Promise<{ pace: number }>;
  /** The codecs this browser can encode such a film with. */
  codecs(m: { width: number; height: number }): Promise<Codec[]>;
  /** Hands over the file that was made. */
  result(m: object): Promise<Blob | null>;
  cancel(m: object): Promise<void>;
}

/** What the engine's page does itself. The rest it leaves to the worker. */
export interface Engine extends Omit<Jobs, "result" | "cancel"> {
  save(m: { name: string; ask: boolean }): Promise<void>;
  /** Whether the engine had to be started anew and knows nothing of the film. */
  cancel(m: object): Promise<{ fresh: boolean }>;
}

export type Ask<T> = <K extends keyof T>(kind: K, m: T[K] extends (m: infer M) => unknown ? M : never) => T[K] extends (m: never) => infer R ? R : never;
export type Reply = { id: number; answer?: unknown; error?: string } | { progress: number };

/** Sends questions through `post` and hands `heard` their answers. */
export function caller<T>(post: (m: object) => void, progress: (at: number) => void) {
  const calls = new Map<number, { done: (answer: never) => void; fail: (e: Error) => void }>();
  let next = 1;
  return {
    ask: ((kind, m) => new Promise((done, fail) => { calls.set(next, { done, fail }); post({ ...(m as object), kind, id: next++ }); })) as Ask<T>,
    heard(r: Reply) {
      if ("progress" in r) return progress(r.progress);
      const call = calls.get(r.id);
      calls.delete(r.id);
      if (r.error === undefined) call?.done(r.answer as never); else call?.fail(new Error(r.error));
    },
    failAll(why: string) { for (const c of calls.values()) c.fail(new Error(why)); calls.clear(); },
  };
}
/** Answers a question with what `work` gives, or with its error. */
export async function answer(id: number, work: Promise<unknown>, post: (r: Reply) => void) {
  try { post({ id, answer: await work }); } catch (e) { post({ id, error: e instanceof Error ? e.message : String(e) }); }
}
