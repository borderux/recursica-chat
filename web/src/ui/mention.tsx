// SPDX-License-Identifier: AGPL-3.0-only
// An @mention in a message. A mention of an agent shows the agent's job as its tooltip (agentname.ts).
import type { ReactNode } from "react";
import { jobTip } from "../agentname.ts";
import { useStore } from "../store.tsx";

export function Mention({ handle, children }: { handle: string; children: ReactNode }) {
  const { agents } = useStore();
  const h = handle.replace(/^@/, "").toLowerCase();
  return (
    <span className="mention" title={jobTip(agents.find((a) => a.handle === h))}>
      {children}
    </span>
  );
}
