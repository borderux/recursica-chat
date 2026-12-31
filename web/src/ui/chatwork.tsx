// SPDX-License-Identifier: AGPL-3.0-only
// The open chat's messages, tasks and groups, for a bubble or a card that shows its agent's work, or names its plan group.
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { api, type Message, type Task } from "../api.ts";
import type { PlanGroupInfo } from "../board.ts";
import { groupAbove } from "../groupabove.ts";
import { useBus } from "../store.tsx";

export const ChatWork = createContext<{ msgs: Message[]; tasks: Task[]; groups?: PlanGroupInfo[]; /** agents that still work though their work was stopped (agentsnow.ts) */ winding?: Set<string> }>({ msgs: [], tasks: [] });

/** The groups the open chat's plans belong to, kept up with the live events. */
export function useChatGroups(chatId: string): PlanGroupInfo[] {
  const [groups, setGroups] = useState<PlanGroupInfo[]>([]);
  const load = useCallback(() => void api.get<{ planGroups?: PlanGroupInfo[] }>(`/api/board?chat=${encodeURIComponent(chatId)}`).then((r) => setGroups(r.planGroups ?? [])).catch(() => {}), [chatId]);
  useEffect(load, [load]);
  useBus((e) => {
    if (e.type === "hello" || (e.type === "plan_group" && e.chatId === chatId)) load();
  });
  return groups;
}

/** The plan group a message is about, above its bubble (../groupabove.ts). */
export function GroupAbove({ m }: { m: Message }) {
  const { tasks, groups } = useContext(ChatWork);
  const name = groupAbove(m, groups ?? [], tasks);
  return name ? (
    <div className="voice-group" data-plan-group>
      {name}
    </div>
  ) : null;
}
