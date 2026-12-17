// SPDX-License-Identifier: AGPL-3.0-only
// A chat's story (server/src/chatstory.ts): its agents' status messages, oldest first, in the Story
// panel beside the chat (ui/storypanel.tsx). Which messages belong in it is the thread's own rule:
// a message is in the story exactly when the thread shows it as a status message (agentvoice.ts's
// voiceOf), so whatever the chat hides from a person, a quiet line above all, the story hides too.

import { agentVoiceOn, answered, voiceOf } from "./agentvoice.ts";

type Msg = { id: string; kind: string; body: string; meta: Record<string, any>; ts: number };

const NO_PLANS = new Set<string>();

/** Whether the thread shows a message as a status message, or one that ended as the agent's answer, and so whether it is in the story. */
export const inStory = (m: Pick<Msg, "kind" | "body" | "meta">, on?: boolean): boolean => voiceOf(m, NO_PLANS, on)?.as === "status" || ((on ?? agentVoiceOn()) && answered(m) && m.meta?.quiet !== true);

/** The story of a list of messages: its status messages, oldest first (posting order among equal times). */
export const storyList = <M extends Msg>(msgs: M[], on?: boolean): M[] =>
  msgs
    .filter((m) => inStory(m, on))
    .map((m, i) => [m, i] as const)
    .sort((a, b) => a[0].ts - b[0].ts || a[1] - b[1])
    .map(([m]) => m);

/** The story after a live message or update in its chat: a status message is added or takes its old place with its new rows; anything else leaves it be. */
export function storyUpdate<M extends Msg>(list: M[], m: M, on?: boolean): M[] {
  const at = list.findIndex((x) => x.id === m.id);
  if (!inStory(m, on)) return at < 0 ? list : list.filter((x) => x.id !== m.id);
  if (at >= 0) return list.map((x) => (x.id === m.id ? m : x));
  return storyList([...list, m], on);
}

/** Whether a day label goes above a story item: the first one, and each one on a new day. */
export const newDay = (ts: number, prev?: number): boolean => prev === undefined || new Date(ts).toDateString() !== new Date(prev).toDateString();
