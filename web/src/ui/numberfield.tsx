// SPDX-License-Identifier: AGPL-3.0-only
// The field for a whole number (../numberfield.ts), with its small words behind it: on a card (questiongroups.tsx)
// and in a task's window (tasknumbers.tsx).
import { useId } from "react";
import { numberTyped, type NumberLimits } from "../numberfield.ts";
import "../numberfield.css";

export function NumberField({ limits, text, label, disabled, invalid, onText }: { limits: NumberLimits; text: string; label: string; disabled?: boolean; invalid?: boolean; onText: (t: string) => void }) {
  const id = useId();
  return (
    <span className="nf">
      <input
        className="input nf-in"
        type="text"
        inputMode="numeric"
        autoComplete="off"
        aria-label={label}
        aria-describedby={limits.after ? id : undefined}
        aria-invalid={invalid || undefined}
        value={text}
        disabled={disabled}
        onFocus={(e) => e.target.select()}
        onChange={(e) => onText(numberTyped(limits, text, e.target.value))}
      />
      {limits.after && (
        <span id={id} className="small muted">
          {limits.after}
        </span>
      )}
    </span>
  );
}
