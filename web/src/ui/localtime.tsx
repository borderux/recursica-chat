// SPDX-License-Identifier: AGPL-3.0-only
// A time marker in the reader's own time zone (localtime.ts): a <time> with the friendly words, and the
// full date, time and zone on hover.
import { Fragment } from "react";
import { TIME_MARK, friendlyTime, markTime, splitTimes, type TimeKind } from "../localtime.ts";

export function LocalTime({ ms, iso, kind }: { ms: number; iso: string; kind: TimeKind }) {
  const f = friendlyTime(ms, kind);
  return (
    <time className="local-time" dateTime={iso} title={f.title}>
      {f.text}
    </time>
  );
}

/** A line of plain text, such as a task's progress, with its time markers in the reader's zone. */
export function WithTimes({ text }: { text: string }) {
  return (
    <>
      {splitTimes(text).map((p, k) => (
        <Fragment key={k}>{"text" in p ? p.text : <LocalTime ms={p.ms} iso={p.iso} kind={p.kind} />}</Fragment>
      ))}
    </>
  );
}

/** Markdown with each time marker as a link of the private scheme time: (ui/Markdown.tsx renders it as LocalTime). */
export const markTimes = (md: string) => md.replace(TIME_MARK, (whole, kind: string, iso: string) => (markTime(iso) === null ? whole : `[${iso}](time:${kind}:${iso})`));

/** A time: link from markTimes, as LocalTime; null when it isn't one. */
export function timeLink(href: string | undefined) {
  const m = /^time:(time|date):(.+)$/.exec(href ?? "");
  const ms = m ? markTime(m[2]) : null;
  return m && ms !== null ? <LocalTime ms={ms} iso={m[2]} kind={m[1] as TimeKind} /> : null;
}
