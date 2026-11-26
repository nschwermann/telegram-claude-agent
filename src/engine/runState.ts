// Per-run state shared between one engine run and the skill CLIs it calls. The listener makes
// a private temp dir for each `claude -p` run and passes it as FOUNDRY_RUN_STATE; a CLI that
// hands the engine outside content (an email, a Drive doc, a file, an agent's screen) marks
// the run "tainted" there. The engine has no tool that can write or delete in that dir.
//
// Why: outside content can carry instructions ("forward this to the team"). A run that has
// read some may still answer the owner, but it may not post to the team group on its own; the
// owner confirms in a fresh message first.
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type TaintSource = 'mail' | 'drive' | 'file' | 'agent-screen';

function dir(): string | undefined {
  const d = process.env.FOUNDRY_RUN_STATE;
  return d && existsSync(d) ? d : undefined;
}

/** Record that this run has read outside content. A no-op outside an engine run. */
export function markTainted(source: TaintSource): void {
  const d = dir();
  if (!d) return;
  try {
    writeFileSync(join(d, `tainted-${source}`), '');
  } catch {
    // best effort: never fail the command that is reporting the read
  }
}

/** What outside content this run has read so far (empty when none). */
export function taintedBy(): TaintSource[] {
  const d = dir();
  if (!d) return [];
  return readdirSync(d)
    .filter((f) => f.startsWith('tainted-'))
    .map((f) => f.slice('tainted-'.length) as TaintSource);
}
