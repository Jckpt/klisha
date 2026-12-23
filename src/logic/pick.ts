// Pointing at the page: what an element is called and which film inside it is meant.

/** One `<video>` found among an element's children. `w` and `h` are the part of it that is on screen. */
export interface Film {
  w: number;
  h: number;
  playing?: boolean;
  ready?: boolean;
  /** The pointer is over it. */
  hit?: boolean;
}

const plainName = (s: string) => /^[a-z_-][\w-]{0,39}$/i.test(s);

/** A short CSS selector: the tag, then its id, or else up to two classes. */
export function selector(tag: string, id: string, classes: string[]): string {
  if (plainName(id)) return `${tag}#${id}`;
  return [tag, ...classes.filter(plainName).slice(0, 2)].join(".");
}

const worth = (f: Film) => f.w * f.h + (f.hit ? 1e9 : 0) + (f.playing ? 1e7 : 0) + (f.ready ? 1e6 : 0);

/** The places of the films, best first. Films nobody could mean are left out. */
export const order = (films: Film[]) =>
  films
    .map((film, i) => ({ film, i }))
    .filter(({ film }) => film.playing || film.w * film.h >= 400)
    .sort((a, b) => worth(b.film) - worth(a.film))
    .map(({ i }) => i);
