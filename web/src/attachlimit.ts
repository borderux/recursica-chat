// SPDX-License-Identifier: AGPL-3.0-only
// The files a message box keeps when a person picks more than one message takes. The server takes
// at most MESSAGE_FILES files a message (UPLOAD.messageFiles in server/src/uploads.ts) and refuses
// more. The box keeps the files already attached, adds the picked ones in order up to the limit,
// and says which files it left out and why, so no file goes missing without a word.

/** The most files one message takes: the server's UPLOAD.messageFiles. */
export const MESSAGE_FILES = 10;

/** The most names the notice lists; the rest are counted. */
const NAMES_SHOWN = 5;

/** The files to keep, and the picked ones left out over the limit, in the order picked. */
export function addFiles<F>(have: readonly F[], picked: readonly F[], max = MESSAGE_FILES): { files: F[]; left: F[] } {
  const room = Math.max(0, max - have.length);
  return { files: [...have, ...picked.slice(0, room)], left: picked.slice(room) };
}

/** What the box says when it leaves files out, or "" when it left none out. */
export function leftOutNotice(left: readonly { name: string }[], max = MESSAGE_FILES): string {
  if (!left.length) return "";
  const names = left.slice(0, NAMES_SHOWN).map((f) => f.name);
  const more = left.length - names.length;
  const list = more > 0 ? `${names.join(", ")} and ${more} more` : names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
  const these = left.length === 1 ? "This file wasn't attached" : `These ${left.length} files weren't attached`;
  return `Only ${max} files can go in one message. ${these}: ${list}. Send ${left.length === 1 ? "it" : "them"} in another message.`;
}
