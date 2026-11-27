// The Bash gate for every engine run (the PreToolUse hook in src/skill/boundary.ts asks it).
// The engine needs Bash only to call this repo's skill launchers (bin/foundry-*). Claude Code
// also auto-allows "read-only" shell commands (cat, grep -r, head, ls…) inside the working
// directory, which is the whole vault, so without this gate a group run could `cat` any note.
//
// A command passes only if it is ONE invocation of one of the run's launchers, by absolute
// path, followed by plain arguments. The tokenizer below is deliberately stricter than the
// shell: outside quotes only a small set of plain characters is accepted, so pipes,
// redirects, `;`, `&`, globs, `~`, `$VAR`, `$(…)`, backticks, braces, comments and newlines
// never reach the shell. Anything it can't parse is refused (fail closed).
import type { GateDecision } from '../vault/readGate.js';

export type Tokens = { ok: true; words: string[] } | { ok: false; reason: string };

/** Characters allowed outside quotes. Everything else (| & ; < > ( ) $ ` * ? [ ] { } ~ # ! %
 *  ^ and any non-ASCII) is refused. */
const PLAIN = /^[A-Za-z0-9_\-./:=,@+]$/;

/** Split a command into words the way bash and zsh would, for the subset this gate accepts:
 *  plain words, '…' (all literal), "…" (literal except \" \\ \$ \`; no $ or ` expansion), and
 *  a backslash escaping one character outside quotes. Newlines are fine inside quotes (a
 *  multi-line message) and refused outside (a second command). */
export function tokenize(cmd: string): Tokens {
  const fail = (reason: string): Tokens => ({ ok: false, reason });
  if (cmd.includes('\0')) return fail('NUL byte');
  const words: string[] = [];
  let cur = '';
  let inWord = false;
  let i = 0;
  while (i < cmd.length) {
    const c = cmd[i]!;
    if (c === ' ' || c === '\t') {
      if (inWord) words.push(cur);
      cur = '';
      inWord = false;
      i++;
      continue;
    }
    if (c === "'") {
      const end = cmd.indexOf("'", i + 1);
      if (end === -1) return fail('unterminated single quote');
      cur += cmd.slice(i + 1, end);
      inWord = true;
      i = end + 1;
      continue;
    }
    if (c === '"') {
      inWord = true;
      i++;
      for (;;) {
        if (i >= cmd.length) return fail('unterminated double quote');
        const d = cmd[i]!;
        if (d === '"') {
          i++;
          break;
        }
        if (d === '$' || d === '`') return fail(`"${d}" inside double quotes (expansion)`);
        if (d === '\\') {
          const e = cmd[i + 1];
          if (e === undefined || e === '\n' || e === '\r') return fail('line continuation');
          if (e === '"' || e === '\\' || e === '$' || e === '`') {
            cur += e;
            i += 2;
          } else {
            cur += '\\'; // the shell keeps a backslash before any other character
            i++;
          }
          continue;
        }
        cur += d;
        i++;
      }
      continue;
    }
    if (c === '\\') {
      const e = cmd[i + 1];
      if (e === undefined || e === '\n' || e === '\r') return fail('line continuation');
      if (e < ' ' || e > '~') return fail('a backslash before a control or non-ASCII character');
      cur += e;
      inWord = true;
      i += 2;
      continue;
    }
    if (c === '\n' || c === '\r') return fail('a newline outside quotes (a second command)');
    // zsh expands a word that starts with an unquoted `=` (=ls → /bin/ls).
    if (c === '=' && !inWord) return fail('a word may not start with "="');
    if (!PLAIN.test(c)) return fail(`"${c}" outside quotes`);
    cur += c;
    inWord = true;
    i++;
  }
  if (inWord) words.push(cur);
  return { ok: true, words };
}

/** Allow a Bash command only if it is exactly one call of an allowlisted launcher. */
export function decideBash(command: unknown, launchers: readonly string[]): GateDecision {
  if (typeof command !== 'string' || command.trim() === '') return { allow: false, reason: 'empty command' };
  const t = tokenize(command);
  if (!t.ok) return { allow: false, reason: `not a plain command: ${t.reason}` };
  const [prog] = t.words;
  if (!prog || !launchers.includes(prog)) {
    return { allow: false, reason: `only the skill CLIs may run (${launchers.join(', ') || 'none this run'})` };
  }
  return { allow: true, reason: 'a skill CLI with plain arguments' };
}
