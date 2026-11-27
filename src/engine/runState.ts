// Per-run state shared between one engine run and the skill CLIs it calls. The listener makes
// a private temp dir for each `claude -p` run and passes it as FOUNDRY_RUN_STATE; a CLI that
// hands the engine outside content (an email, a Drive doc, a file, an agent's screen) marks
// the run "tainted" there. The engine has no tool that can write or delete in that dir.
//
// Why: outside content can carry instructions ("forward this to the team"). A run that has
// read some may still answer the owner, but it may not post to the team group on its own; the
// owner confirms in a fresh message first.
//
// Fails closed: when FOUNDRY_RUN_STATE is set but the dir is gone or unreadable (the run timed
// out and the listener cleaned up while a CLI was still running), the run counts as tainted,
// and a CLI that can't record a mark refuses to read the content.
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type TaintSource = 'mail' | 'drive' | 'file' | 'agent-screen' | 'run-state-missing';

/** Record that this run has read outside content. A no-op outside an engine run. Throws if
 *  the mark can't be recorded, so the caller fails before it fetches the content. */
export function markTainted(source: TaintSource): void {
  const d = process.env.FOUNDRY_RUN_STATE;
  if (!d) return;
  if (!existsSync(d)) throw new Error('run state is missing; refusing to read outside content');
  writeFileSync(join(d, `tainted-${source}`), '');
}

/** What outside content this run has read so far (empty when none). */
export function taintedBy(): TaintSource[] {
  const d = process.env.FOUNDRY_RUN_STATE;
  if (!d) return [];
  try {
    return readdirSync(d)
      .filter((f) => f.startsWith('tainted-'))
      .map((f) => f.slice('tainted-'.length) as TaintSource);
  } catch {
    return ['run-state-missing'];
  }
}
