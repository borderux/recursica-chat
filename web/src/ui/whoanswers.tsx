// SPDX-License-Identifier: AGPL-3.0-only
// Who may answer a question that waits, on its Board card and in its window: the work roles it is for, or
// anyone in the chat.
import { mayAnswer, shownRoles } from "../workroles.ts";
import { useMyRoles } from "./workroles.tsx";
import { Icon } from "./ui.tsx";

export function WhoAnswers({ roles }: { roles: string[] }) {
  const mine = useMyRoles();
  const shown = shownRoles(roles);
  const you = mine !== null && mine.length > 0 && mayAnswer({ workRoles: roles }, mine);
  return (
    <span className="board-name bt-next" data-who-answers>
      <Icon n="users" size="sm" />
      <span>
        {shown.length ? shown.join(" or ") : "Anyone in the chat"}
        {you && <span className="muted"> (you can answer)</span>}
      </span>
    </span>
  );
}
