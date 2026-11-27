// A stand-in `claude` binary for tests of the engine's callers (session, reactive queue,
// proactive path). It is a small Node script, so it can write the posts row a real skill CLI
// would. Behaviour is picked by tokens in the prompt:
//   [sleep:MS]        take MS milliseconds
//   [send]            post like send-message: a posts row tagged FOUNDRY_RUN_ID + the sent marker
//   [mark-sent]       only the run-state sent marker (a send whose audit write failed)
//   [missing-session] with --resume: fail the way claude does when the session is gone
//   [fail]            exit 1 after doing the above (a timeout / crash after sending)
//   [say:TEXT]        answer TEXT instead of SKIP
// Every run appends a JSON line to the log: start/end time, resume id, run id, trigger id,
// target chat, the prompt (read from stdin, as the real CLI does), its argv, and whether another
// run on the same chat was still going.
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AppConfig } from '../config.js';

export interface FakeRun {
  start: number;
  end: number;
  resume: string | null;
  runId: string | null;
  trigger: string | null;
  chat: string;
  prompt: string;
  /** The argv the fake was started with, as JSON. */
  argv: string;
  overlap: boolean;
}

export function fakeClaude(over: Partial<AppConfig> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'fake-claude-'));
  const log = join(dir, 'runs.jsonl');
  const bin = join(dir, 'claude.mjs'); // .mjs: an ES module wherever the temp dir is
  const sqlite = resolve(process.cwd(), 'node_modules/better-sqlite3');
  writeFileSync(
    bin,
    `#!${process.execPath}
import { appendFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const args = process.argv.slice(2);
let prompt = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) prompt += chunk; // runClaude writes the prompt to stdin
const argv = JSON.stringify(args);
const ri = args.indexOf('--resume');
const resume = ri >= 0 ? args[ri + 1] : null;
const env = process.env;
const chat = env.TELEGRAM_TARGET_CHAT;
const busy = join(${JSON.stringify(dir)}, 'busy-' + chat);
const overlap = existsSync(busy);
writeFileSync(busy, '');
const start = Date.now();
const done = (code, out, err) => {
  rmSync(busy, { force: true });
  appendFileSync(${JSON.stringify(log)}, JSON.stringify({ start, end: Date.now(), resume, runId: env.FOUNDRY_RUN_ID ?? null,
    trigger: env.FOUNDRY_TRIGGER_MESSAGE_IDS ?? null, chat, prompt, argv, overlap }) + '\\n');
  if (out) process.stdout.write(out);
  if (err) process.stderr.write(err);
  process.exit(code);
};
if (resume && prompt.includes('[missing-session]')) done(1, '', 'No conversation found with session ID: ' + resume + '\\n');
const sleep = /\\[sleep:(\\d+)\\]/.exec(prompt);
if (sleep) await new Promise((r) => setTimeout(r, Number(sleep[1])));
if (prompt.includes('[send]')) {
  const Database = createRequire(import.meta.url)(${JSON.stringify(sqlite)});
  const db = new Database(env.FOUNDRY_DB_PATH);
  db.pragma('busy_timeout = 5000');
  db.prepare("INSERT INTO posts (run_id, type, text, chat_id) VALUES (?, 'reply', 'hi', ?)").run(env.FOUNDRY_RUN_ID ?? null, Number(chat));
  db.close();
}
if (prompt.includes('[send]') || prompt.includes('[mark-sent]')) writeFileSync(join(env.FOUNDRY_RUN_STATE, 'sent'), '');
if (prompt.includes('[fail]')) done(1, '', 'boom');
const say = /\\[say:([^\\]]*)\\]/.exec(prompt);
done(0, JSON.stringify({ type: 'result', result: say ? say[1] : 'SKIP', session_id: resume ?? 'fresh-' + start }));
`,
  );
  chmodSync(bin, 0o755);
  const cfg = {
    claudeBin: bin,
    claudeModelTriage: 'haiku',
    claudeModelHeavy: 'sonnet',
    claudeAuthMode: 'subscription',
    claudeTimeoutMs: 20_000,
    claudeCallsPerHour: 100,
    telegramChatId: -100,
    telegramDmChatId: 42,
    allowedChatIds: [-100, 42],
    telegramBotToken: 't',
    vaultPath: dir,
    dbPath: join(dir, 'foundry.sqlite'),
    downloadDir: dir,
    muteSends: true,
    mute: false,
    shadowMode: false,
    postsPerDayCap: 8,
    logLevel: 'silent',
    ...over,
  } as unknown as AppConfig;
  const runs = (): FakeRun[] => {
    try {
      return readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as FakeRun);
    } catch {
      return [];
    }
  };
  return { cfg, runs, dir };
}
