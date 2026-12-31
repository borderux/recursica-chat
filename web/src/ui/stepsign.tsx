// SPDX-License-Identifier: AGPL-3.0-only
// The small sign before a step of an agent's work, or before a page: what it says is its word for a screen reader.
import "../stepsign.css";

export type Sign = "done" | "running" | "waiting" | "paused" | "stopped" | "failed";

const DRAWN: Record<Sign, React.ReactNode> = {
  done: <path d="M3 8.5 6.5 12 13 4.5" />,
  running: (
    <>
      <circle cx="8" cy="8" r="6" className="sign-track" />
      <path d="M8 2a6 6 0 0 1 6 6" />
    </>
  ),
  waiting: <circle cx="8" cy="8" r="6" />,
  paused: <path d="M5.5 3.5v9M10.5 3.5v9" />,
  stopped: <rect x="3.5" y="3.5" width="9" height="9" rx="1.5" />,
  failed: <path d="m4 4 8 8M12 4l-8 8" />,
};

export function StepSign({ sign, says }: { sign: Sign; says: string }) {
  return (
    <span className={"step-sign " + sign} role={says ? "img" : undefined} aria-label={says || undefined} title={says || undefined} aria-hidden={says ? undefined : true} data-sign={sign}>
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        {DRAWN[sign]}
      </svg>
    </span>
  );
}
