// Per-run state shared between one engine run and the skill CLIs it calls. The listener makes
// a private temp dir for each `claude -p` run and passes it as FOUNDRY_RUN_STATE; a CLI that
// hands the engine outside content (an email, a Drive doc, a file, an agent's screen) marks
// the run "tainted" there. The engine has no tool that can write or delete in that dir.
//
// Why: outside content can carry instructions ("forward this to the team"). A run that has
// read some may still answer the owner, but it may not post to the team group on its own:
// send-message stores the draft, and code posts it only on the owner's explicit "yes"
// (src/listener/groupDrafts.ts).
//
// Taint outlives the run. The chat's claude session is resumed on the next turn with that
// content still in context, so the listener stores the run's taint on the chat session
// (chat_sessions.taint) and seeds the next run with it as "inherited" marks. taintedBy()
// counts both; taintedThisRun() counts only what this turn read, which is what gates a tap.
//
// The dir also carries a `sent` marker (markSent), written when a send CLI delivers a message,
// so the listener knows the run spoke even if the posts row couldn't be written.
//
// Fails closed: when FOUNDRY_RUN_STATE is set but the dir is gone or unreadable (the run timed
// out and the listener cleaned up while a CLI was still running), the run counts as tainted,
// and a CLI that can't record a mark refuses to read the content.
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type TaintSource =
  | 'mail'
  | 'drive'
  | 'file'
  | 'agent-screen'
  | 'agent-list'
  | 'agent-questions'
  | 'group-messages'
  | 'forward'
  | 'run-state-missing';

const THIS_RUN = 'tainted-';
const SENT = 'sent';
const INHERITED = 'inherited-';
const SOURCE = /^[a-z-]+$/;

/** Record that this run has read outside content. A no-op outside an engine run. Throws if
 *  the mark can't be recorded, so the caller fails before it fetches the content. */
export function markTainted(source: TaintSource): void {
  const d = process.env.FOUNDRY_RUN_STATE;
  if (!d) return;
  if (!existsSync(d)) throw new Error('run state is missing; refusing to read outside content');
  writeFileSync(join(d, `${THIS_RUN}${source}`), '');
}

/** Listener side: write the marks a run starts with. `inherited` is the chat session's stored
 *  taint (content already in the resumed context); `turn` is taint of the triggering message
 *  itself (a forward), which counts as read by this run. */
export function seedRunState(dir: string, seed: { inherited?: readonly string[]; turn?: readonly string[] }): void {
  for (const s of seed.inherited ?? []) if (SOURCE.test(s)) writeFileSync(join(dir, `${INHERITED}${s}`), '');
  for (const s of seed.turn ?? []) if (SOURCE.test(s)) writeFileSync(join(dir, `${THIS_RUN}${s}`), '');
}

function marks(dir: string, prefixes: string[]): TaintSource[] {
  const out = new Set<TaintSource>();
  for (const f of readdirSync(dir)) {
    const p = prefixes.find((x) => f.startsWith(x));
    if (p) out.add(f.slice(p.length) as TaintSource);
  }
  return [...out].sort();
}

/** Listener side: every mark in a run's state dir, inherited or new. Read it before the dir is
 *  removed; an unreadable dir counts as tainted. */
export function readRunTaint(dir: string): TaintSource[] {
  try {
    return marks(dir, [THIS_RUN, INHERITED]);
  } catch {
    return ['run-state-missing'];
  }
}

/** What outside content this run's context holds: read this turn or inherited from the
 *  resumed session (empty when none). */
export function taintedBy(): TaintSource[] {
  const d = process.env.FOUNDRY_RUN_STATE;
  if (!d) return [];
  return readRunTaint(d);
}

/** Only what this turn itself read (plus a forwarded triggering message). */
export function taintedThisRun(): TaintSource[] {
  const d = process.env.FOUNDRY_RUN_STATE;
  if (!d) return [];
  try {
    return marks(d, [THIS_RUN]);
  } catch {
    return ['run-state-missing'];
  }
}

/** Record that this run delivered a message. The posts row (tagged with FOUNDRY_RUN_ID) is the
 *  main record; this marker covers a send whose audit write failed, so the listener still
 *  knows the run spoke and doesn't deliver a fallback reply on top. Best effort, never throws. */
export function markSent(): void {
  const d = process.env.FOUNDRY_RUN_STATE;
  if (!d) return;
  try {
    writeFileSync(join(d, SENT), '');
  } catch {
    // The run state is gone (the run timed out); the listener doesn't use a timed-out run's text.
  }
}

/** Listener side: did a skill CLI mark this run as having sent? */
export function readRunSent(dir: string): boolean {
  return existsSync(join(dir, SENT));
}

/** Merge taint lists (sorted, de-duplicated). */
export function mergeTaint(...lists: (readonly string[] | undefined)[]): TaintSource[] {
  return [...new Set(lists.flatMap((l) => l ?? []))].sort() as TaintSource[];
}
