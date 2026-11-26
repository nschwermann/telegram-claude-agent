#!/usr/bin/env node
// PreToolUse hook for engine runs that answer the team group (registered per run by
// runClaude.ts via --settings). Reads the hook event on stdin and blocks Read / Grep / Glob
// calls that would reach notes not shared with the team. Exit 2 = block; stderr goes back to
// the engine as the reason. Any failure blocks too: this is a gate, so it fails closed.
import { getProfile } from '../profile.js';
import { decideGroupRead } from '../vault/readGate.js';

async function readStdin(): Promise<string> {
  let data = '';
  for await (const chunk of process.stdin) data += String(chunk);
  return data;
}

async function main(): Promise<number> {
  const vault = process.env.VAULT_PATH;
  if (!vault) {
    process.stderr.write('boundary: VAULT_PATH not set; blocking\n');
    return 2;
  }
  const event = JSON.parse(await readStdin()) as { tool_name?: string; tool_input?: Record<string, unknown> };
  const d = decideGroupRead(event.tool_name ?? '', event.tool_input ?? {}, vault, getProfile().vault);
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
