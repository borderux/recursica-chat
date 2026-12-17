// SPDX-License-Identifier: AGPL-3.0-only
// The training choice under a question's answer controls (ui/questioncard.tsx): a checkbox with the
// agent's label, checked by default; once answered, what the person chose, without a change.
// What shows is trainingchoice.ts's.
import { useId } from "react";
import type { TrainingView } from "../trainingchoice.ts";
import "../trainingchoice.css";

export function TrainingChoice({ view, busy, onChange }: { view: TrainingView | null; busy: boolean; onChange: (checked: boolean) => void }) {
  const id = useId();
  if (!view) return null;
  return (
    <div className="q-training" data-training={view.checked ? "on" : "off"}>
      <input id={id} type="checkbox" checked={view.checked} disabled={view.answered || busy} onChange={(e) => onChange(e.target.checked)} />
      <label htmlFor={id}>{view.label}</label>
    </div>
  );
}
