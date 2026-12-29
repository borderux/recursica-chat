// SPDX-License-Identifier: AGPL-3.0-only
// The same question in other words: its title is often its text's first sentence too, and the title of its
// task. A long title may be cut with "…" before its "?", where the text has the full words. By the words
// alone. The web app and the server hold this file each, the same to the letter: a test compares them.

/** The words alone: no bold marks, quotes or spaces that differ. A file name's underscores go on both sides. */
export const plain = (s: string): string =>
  s
    .replace(/[*_`"“”]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** A cut title's words before the "…", and its marks after it; null for a whole one, or one cut too short to tell. */
function cutOf(words: string): { head: string; tail: string } | null {
  const at = words.lastIndexOf("…");
  if (at < 12) return null;
  const tail = words.slice(at + 1).trim();
  return /^[?!.]*$/.test(tail) ? { head: words.slice(0, at).trimEnd(), tail } : null;
}

/** Whether a title is cut with "…" before its end. */
export const isCut = (title: string): boolean => !!cutOf(plain(title));

const covers = (cut: string, whole: string): boolean => {
  const c = cutOf(cut);
  return !!c && whole.length > c.head.length && whole.startsWith(c.head) && whole.endsWith(c.tail);
};

/** Whether two titles ask the same, one of them perhaps cut. */
export function sameQuestion(a: string, b: string): boolean {
  const [x, y] = [plain(a), plain(b)];
  return x === y || covers(x, y) || covers(y, x);
}

const bare = (words: string) => words.replace(/[\s.:?!]+$/, "");

/**
 * Where the text goes on after it says the title once more, 0 when it doesn't start with the title. The
 * title counts as said only as a sentence, a line or a paragraph of its own: "Which theme" isn't said by
 * "Which theme should the page use?".
 */
export function afterTitle(title: string, text: string): number {
  const t = plain(title);
  if (!t) return 0;
  const cut = cutOf(t);
  const first = text.length - text.trimStart().length;
  for (let i = first + 1; i <= text.length; i++) {
    if (i < text.length && !/\s/.test(text[i])) continue;
    const before = text.slice(first, i);
    const words = plain(before);
    // the title is over long ago, or its paragraph is
    if (words.length > t.length + (cut ? 500 : 2) || /\n\s*\n/.test(before)) return 0;
    const ends = i === text.length || text[i] === "\n" || /[.:?!]$/.test(words);
    const whole = ends && bare(words) === bare(t);
    const uncut = cut && words.length > cut.head.length && words.startsWith(cut.head) && (cut.tail ? words.endsWith(cut.tail) : /[.?!]$/.test(words));
    // a bold mark that closes later would be left alone in the rest
    if (whole || uncut) return before.split("**").length % 2 ? i : 0;
  }
  return 0;
}
