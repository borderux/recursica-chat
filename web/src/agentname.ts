// SPDX-License-Identifier: AGPL-3.0-only
// How the chat shows an agent's name and job. The name line over an agent's message carries the job
// in brackets, such as "Ada (Researcher)". Everywhere else the chat shows the name alone, and the job
// is its tooltip.

type Named = { name: string; roleTitle?: string };

/**
 * The name line over an agent's message: "Ada (Researcher)", or the name alone when there is no job.
 * A name that already holds a part in brackets shows as it is, so a job is never shown twice, such as
 * a name set before the job was.
 */
export function nameLine(a: Named): string {
  const job = (a.roleTitle ?? "").trim();
  return job && !/\(.*\)/.test(a.name) ? `${a.name} (${job})` : a.name;
}

/** The job, as the tooltip on a name shown alone, or undefined when there is none. */
export function jobTip(a: Named | undefined): string | undefined {
  return (a?.roleTitle ?? "").trim() || undefined;
}
