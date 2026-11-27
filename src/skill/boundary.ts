#!/usr/bin/env node
// PreToolUse hook for every engine run (registered per run by runClaude.ts via --settings).
// Reads the hook event on stdin and:
//   - Bash (all runs): allows only one call of a launcher named on this hook's argv (the
//     run's allowlisted bin/foundry-* CLIs) with plain arguments (src/engine/bashGate.ts).
//   - Read / Grep / Glob (group runs only; the DM run's matcher is Bash alone): blocks calls
//     that would reach notes not shared with the team (src/vault/readGate.ts).
// Exit 2 = block; stderr goes back to the engine as the reason. Any failure blocks too: this
// is a gate, so it fails closed.
import { decideBash } from '../engine/bashGate.js';
import { getProfile } from '../profile.js';
import { decideGroupRead } from '../vault/readGate.js';

async function readStdin(): Promise<string> {
  let data = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) data += String(chunk);
  return data;
}

async function main(): Promise<number> {
  const event = JSON.parse(await readStdin()) as { tool_name?: string; tool_input?: Record<string, unknown> };
  const tool = event.tool_name ?? '';
  const input = event.tool_input ?? {};

  if (tool === 'Bash') {
    const d = decideBash(input.command, process.argv.slice(2));
    if (d.allow) return 0;
    process.stderr.write(
      `Blocked: ${d.reason}. Bash runs only the skill CLIs: one command, by its absolute path, ` +
        'with quoted arguments (no pipes, redirects, $VARs or chained commands).\n',
    );
    return 2;
  }

  const vault = process.env.VAULT_PATH;
  if (!vault) {
    process.stderr.write('boundary: VAULT_PATH not set; blocking\n');
    return 2;
  }
  const d = decideGroupRead(tool, input, vault, getProfile().vault);
  if (d.allow) return 0;
  process.stderr.write(`Blocked in the team group: ${d.reason}. Only notes shared with the team can be read here.\n`);
  return 2;
}

main()
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    process.stderr.write(`boundary: ${err instanceof Error ? err.message : String(err)}; blocking\n`);
    process.exit(2);
  });
