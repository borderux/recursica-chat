// SPDX-License-Identifier: AGPL-3.0-only
// What the add-an-agent form (screens/Agent.tsx) and the provider dialog (screens/Settings.tsx) check
// before Save, apart from React so the tests can reach it. Each check names the field it belongs to, so
// the form can say what's missing next to it and keep the dialog open. The server checks again
// (server/src/api.ts: POST /api/agents, PUT /api/providers/:id); its refusal is shown the same way.
import { handleFor } from "./agentname.ts";

/** Field name to the message shown next to it. Empty when Save can go ahead. */
export type Problems<K extends string> = Partial<Record<K, string>>;

/** True when there is nothing to fix. */
export const noProblems = (p: Problems<string>) => Object.keys(p).length === 0;

/** The short line at the top of a form: the one problem, or a count when there are more. */
export function problemsSummary(p: Problems<string>): string {
  const list = Object.values(p).filter(Boolean) as string[];
  if (list.length === 0) return "";
  return list.length === 1 ? list[0] : `Fix the ${list.length} fields marked below.`;
}

/** An error from a failed save, as a message for the top of the form. */
export const saveError = (e: unknown) => (e instanceof Error ? e.message : String(e)) || "Couldn't save. Try again.";

// ---------------------------------------------------------------- provider dialog
export type ProviderKind = "openai-compatible" | "anthropic" | "openai";

export interface ProviderDraft {
  id: string;
  label: string;
  kind: ProviderKind;
  apiKey: string;
  /** as typed: names separated by commas or spaces */
  models: string;
}

/** The provider's ID as Save sends it: the ID field, or else the name, in lowercase letters, digits, - and _. */
export const providerId = (f: Pick<ProviderDraft, "id" | "label">) => (f.id || f.label).toLowerCase().replace(/[^a-z0-9_-]/g, "");

/** The model names as Save sends them. */
export const providerModels = (models: string) => models.split(/[\s,]+/).filter(Boolean);

/** Kinds whose service always needs a key. An OpenAI-compatible server often runs locally without one. */
export const KEY_NEEDED: ProviderKind[] = ["anthropic", "openai"];

/**
 * What stops the provider dialog's Save. `hasKey`: a key is already saved for this provider, so an
 * empty key field keeps it.
 */
export function providerProblems(f: ProviderDraft, hasKey = false): Problems<"label" | "apiKey" | "models"> {
  const out: Problems<"label" | "apiKey" | "models"> = {};
  if (!(f.id || f.label).trim()) out.label = "Enter a name.";
  else if (!providerId(f)) out.label = "Use at least one letter or number in the name.";
  if (KEY_NEEDED.includes(f.kind) && !hasKey && !f.apiKey.trim()) out.apiKey = "Enter the API key.";
  if (providerModels(f.models).length === 0) out.models = "Add at least one model.";
  return out;
}

// ---------------------------------------------------------------- add an agent
/** Handles kept for mentioning every agent in a chat (server/src/services.ts MENTION_ALL). */
export const MENTION_ALL_HANDLES = ["all", "everyone", "agents", "here"];

export interface AgentDraft {
  name: string;
  /** the handle Save sends: typed, or made from the name */
  handle: string;
  engine: string;
}

export interface EngineState {
  id: string;
  name: string;
  installed: boolean;
  installing: boolean;
}

/**
 * What stops the add-an-agent form's Save. `taken`: handles already in use. `names`: the other
 * agents' names, since two names that give the same mention are refused. `engine`: the picked engine,
 * when the list has loaded. `canInstall`: the person may install engines (an admin).
 */
export function agentProblems(f: AgentDraft, opts: { taken?: string[]; names?: string[]; engine?: EngineState; canInstall?: boolean } = {}): Problems<"name" | "handle" | "engine"> {
  const out: Problems<"name" | "handle" | "engine"> = {};
  if (!f.name.trim()) out.name = "Enter a name.";
  const same = /^[a-z]/.test(handleFor(f.name)) && opts.names?.find((n) => handleFor(n) === handleFor(f.name));
  if (same) out.name = `Another agent is named ${same}. Pick another name.`;
  const h = f.handle;
  if (!h) {
    if (f.name.trim()) out.handle = "Pick a handle. Use letters, numbers, - or _.";
  } else if (!/^[a-z][a-z0-9_-]{1,29}$/.test(h)) out.handle = "The handle must start with a letter and be 2 to 30 characters.";
  else if (MENTION_ALL_HANDLES.includes(h)) out.handle = `@${h} is kept for mentioning every agent. Pick another handle.`;
  else if (opts.taken?.includes(h)) out.handle = `@${h} is taken. Pick another handle.`;
  if (!f.engine) out.engine = "Pick an engine.";
  else if (opts.engine && !opts.engine.installed && !opts.engine.installing)
    out.engine = opts.canInstall ? `Install ${opts.engine.name} first, or pick another engine.` : `Ask an admin to install ${opts.engine.name}, or pick another engine.`;
  return out;
}
