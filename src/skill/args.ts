// Argument parsing and output for the engine-facing skill CLIs (foundry-tg, foundry-google,
// foundry-agents). Each prints exactly one line of JSON to stdout; logs go to stderr.

export type Flags = Record<string, string | boolean>;

/** `--key value` pairs; a `--key` followed by another flag (or nothing) is `true`. Anything that
 *  isn't a flag or a flag's value is ignored. */
export function parseFlags(argv: string[]): Flags {
  const flags: Flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined || !arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i++;
    }
  }
  return flags;
}

/** Write the command's result: one JSON line on stdout. */
export function emit(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}
