// SPDX-License-Identifier: AGPL-3.0-only
// An @mention in a message. A mention of an agent shows the agent's job as its tooltip (agentname.ts).
// An old mention shows as it was typed, and its tooltip names the agent it reached, by the name it has
// now: MentionedAgents gives the message's or comment's record of that (server/src/agentkeys.ts) to its mentions.
import { createContext, useContext, type ReactNode } from "react";
import { mentionedAgent, mentionTip } from "../agentname.ts";
import { useStore } from "../store.tsx";

export const MentionedAgents = createContext<Record<string, string> | undefined>(undefined);

export function Mention({ handle, children }: { handle: string; children: ReactNode }) {
  const { agents } = useStore();
  const mentioned = useContext(MentionedAgents);
  const h = handle.replace(/^@/, "").toLowerCase();
  return (
    <span className="mention" title={mentionTip(mentionedAgent(agents, h, mentioned), h)}>
      {children}
    </span>
  );
}
