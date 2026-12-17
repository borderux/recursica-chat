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

/**
 * The handle a name gives, as the server makes it (server/src/agentnames.ts handleFor): what people
 * will mention an agent by once it has this name.
 */
export const handleFor = (name: string): string =>
  name
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-$/, "");

type Mentioned = Named & { id: string; handle: string };

/**
 * The agent a mention names: the one it named when the message was sent, by `mentioned` (the message's
 * or comment's own record), or where there is no record, such as instructions, the one with that handle now.
 */
export function mentionedAgent<A extends Mentioned>(agents: A[], handle: string, mentioned?: Record<string, string>): A | undefined {
  return mentioned ? agents.find((a) => a.id === mentioned[handle]) : agents.find((a) => a.handle === handle);
}

/** A mention's tooltip: the agent's job, and its name first when the agent has another handle now. */
export function mentionTip(a: Mentioned | undefined, handle: string): string | undefined {
  return a && a.handle !== handle ? nameLine(a) : jobTip(a);
}

/** The job, as the tooltip on a name shown alone, or undefined when there is none. */
export function jobTip(a: Named | undefined): string | undefined {
  return (a?.roleTitle ?? "").trim() || undefined;
}
