// The tap check (S6): owner's words on word boundaries, no stripped negation, one-word taps only
// as the whole message, bound to the triggering message, single use, and refused in a turn that
// has read outside content. The CLI cases run the real `foundry-agents` against a fake herdr.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { openDb } from '../db/index.js';
import { migrate } from '../db/migrate.js';
import { makeRepos } from '../db/repos/index.js';
import { isOwnersWords, ownersWordsRefusal } from './ownerWords.js';

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));

// --- the word rule ------------------------------------------------------------------------

test('a tap span starts and ends on word boundaries', () => {
  assert.equal(isOwnersWords('yes', 'yesterday it shipped, tell acme'), false);
  assert.equal(isOwnersWords('ship it', 'tell acme to reship it'), false);
  assert.equal(isOwnersWords('ship', 'tell acme to shipping'), false);
  assert.equal(isOwnersWords('e', 'tell acme to delete the branch'), false, 'a single letter is not a span');
  assert.equal(isOwnersWords('t delete the branch', "don't delete the branch"), false);
  assert.equal(isOwnersWords('ship it', 'Tell acme to ship it.'), true);
  assert.equal(isOwnersWords('merge it then ship it', 'tell acme:\nmerge it\nthen ship it'), true, 'a span may cross lines');
});

test('negation earlier in the sentence cannot be stripped', () => {
  for (const said of [
    "don't delete the branch",
    'do not delete the branch',
    'Tell acme to never delete the branch',
    'tell acme not to delete the branch',
    'acme shouldn’t delete the branch',
    'you cannot delete the branch',
  ]) {
    assert.match(ownersWordsRefusal('delete the branch', said) ?? '', /negated/, said);
  }
  assert.equal(isOwnersWords("don't delete the branch", "tell acme don't delete the branch"), true, 'the negation may be sent');
  assert.equal(isOwnersWords('delete the branch', "Don't push yet. Delete the branch."), true, 'a new sentence is a new clause');
  assert.equal(isOwnersWords('delete the branch', "don't delete the branch! ok fine. delete the branch"), true, 'one clean occurrence is enough');
});

test('a one-word tap must be the whole message, give or take the addressing', () => {
  for (const said of ['yes', 'Yes!', 'tell acme yes', 'Tell the acme agent: yes', 'acme: yes', 'yes to acme', 'send yes to acme', 'reply to acme with yes', 'tell brokk dev yes please']) {
    assert.equal(isOwnersWords('yes', said), true, said);
  }
  assert.equal(isOwnersWords('2', 'tell acme 2'), true, 'answering a numbered question');
  for (const said of ['is acme asking yes or no?', 'tell acme yes and tell invoices no', 'yes, and delete the branch', 'tell acme not yes']) {
    assert.equal(isOwnersWords('yes', said), false, said);
  }
  assert.equal(isOwnersWords('ok', 'ok'), true);
  assert.equal(isOwnersWords('go', 'tell acme go'), true);
  assert.equal(isOwnersWords('go ahead', 'acme can go ahead now'), true, 'two words are enough on their own');
});

// --- the CLI: bound to the trigger, single use, refused in a tainted turn ------------------

const REPO = resolve(import.meta.dirname, '../..');
const TSX = join(REPO, 'node_modules/tsx/dist/cli.mjs');
const CLI = join(REPO, 'src/skill/agents.ts');

/** A fake herdr with two idle agents (acme, invoices) that logs every prompt it types. */
function fakeHerdr(d: string): { bin: string; typed: () => string[] } {
  const log = join(d, 'typed.log');
  const agent = (id: string, title: string) =>
    ({ pane_id: id, workspace_id: 'w1', tab_id: `t-${title}`, agent: 'claude', agent_status: 'idle', agent_session: { value: `s-${id}` }, terminal_title_stripped: title, cwd: `/work/${title}` });
  const agents = [agent('w1:p1', 'acme'), agent('w1:p2', 'invoices')];
  const json = (v: unknown) => `'${JSON.stringify(v)}'`;
  const bin = join(d, 'herdr');
  writeFileSync(
    bin,
    [
      '#!/bin/sh',
      'case "$1 $2" in',
      `  "agent list") printf %s ${json({ result: { agents } })} ;;`,
      `  "workspace list") printf %s ${json({ result: { workspaces: [{ workspace_id: 'w1', label: 'Work', number: 1 }] } })} ;;`,
      `  "tab list") printf %s ${json({ result: { tabs: agents.map((a) => ({ tab_id: a.tab_id, workspace_id: 'w1', label: a.terminal_title_stripped })) } })} ;;`,
      `  "agent get") case "$3" in w1:p1) printf %s ${json({ result: { agent: agents[0] } })} ;; *) printf %s ${json({ result: { agent: agents[1] } })} ;; esac ;;`,
      '  "agent read") printf "screen text" ;;',
      `  "agent prompt") printf '%s\\t%s\\n' "$3" "$4" >> '${log}'; printf '{"result":{}}' ;;`,
      'esac',
    ].join('\n'),
  );
  chmodSync(bin, 0o755);
  return { bin, typed: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []) };
}

function setup() {
  const d = tmp('tap-');
  const dbPath = join(d, 'bot.db');
  const db = openDb(dbPath);
  migrate(db);
  const repos = makeRepos(db);
  const say = (id: number, text: string, forwarded = false) =>
    repos.messages.insertOrIgnore({
      update_id: id, message_id: id, chat_id: 42, from_user: 'owner', from_id: 42, ts: Math.floor(Date.now() / 1000),
      text, reply_to: null, entities: null,
      raw: JSON.stringify({ message: forwarded ? { forward_origin: { type: 'hidden_user' } } : {} }),
    });
  const herdr = fakeHerdr(d);
  const run = (args: string[], opts: { trigger?: number | number[]; state?: string } = {}) =>
    new Promise<{ code: number; out: Record<string, unknown> }>((res) => {
      const state = opts.state ?? tmp('tap-run-');
      execFile(
        process.execPath,
        [TSX, CLI, ...args],
        {
          cwd: d, // no .env here
          env: {
            PATH: process.env.PATH,
            HOME: d,
            TELEGRAM_BOT_TOKEN: 't',
            TELEGRAM_CHAT_ID: '-100',
            TELEGRAM_DM_CHAT: '42',
            TELEGRAM_TARGET_CHAT: '42',
            FOUNDRY_DB_PATH: dbPath,
            FOUNDRY_RUN_STATE: state,
            HERDR_BIN_PATH: herdr.bin,
            LOG_LEVEL: 'silent',
            ...(opts.trigger ? { FOUNDRY_TRIGGER_MESSAGE_IDS: [opts.trigger].flat().join(',') } : {}),
          },
        },
        (err, stdout) => {
          const line = stdout.trim().split('\n').at(-1) ?? '{}';
          res({ code: err ? 1 : 0, out: JSON.parse(line) as Record<string, unknown> });
        },
      );
    });
  return { say, run, typed: herdr.typed, close: () => db.close() };
}

test('tap: words come from the triggering message only, and each message taps once', async () => {
  const t = setup();
  t.say(1, 'tell acme to delete the branch');
  t.say(2, 'tell acme to ship it');
  t.say(3, 'tell acme to ship it', true);
  try {
    let r = await t.run(['tap', '--agent', 'acme', '--text', 'delete the branch'], { trigger: 2 });
    assert.equal(r.out.ok, false, 'an older message’s words are refused');
    r = await t.run(['tap', '--agent', 'acme', '--text', 'ship it'], { trigger: 3 });
    assert.equal(r.out.ok, false, 'a forward is not the owner’s words');
    r = await t.run(['tap', '--agent', 'acme', '--text', 'ship it']);
    assert.equal(r.out.ok, false, 'no trigger message, no tap');

    r = await t.run(['tap', '--agent', 'acme', '--text', 'ship it'], { trigger: 2 });
    assert.equal(r.out.ok, true, JSON.stringify(r.out));
    assert.equal(r.out.status, 'delivered');
    r = await t.run(['tap', '--agent', 'invoices', '--text', 'ship it'], { trigger: 2 });
    assert.equal(r.out.ok, false);
    assert.match(String(r.out.error), /already been used/);
    assert.equal(t.typed().length, 1, 'exactly one prompt was typed');
    assert.match(t.typed()[0]!, /^w1:p1\t.*ship it/);
  } finally {
    t.close();
  }
});

test('tap: a combined turn may tap with words from any of its messages, one tap per message', async () => {
  const t = setup();
  t.say(11, 'tell acme to ship it');
  t.say(12, 'and tell invoices to rebase');
  t.say(13, 'tell acme to delete the branch', true); // a forward in the same turn
  try {
    const turn = { trigger: [11, 12, 13] };
    let r = await t.run(['tap', '--agent', 'acme', '--text', 'ship it'], turn);
    assert.equal(r.out.ok, true, JSON.stringify(r.out));
    r = await t.run(['tap', '--agent', 'invoices', '--text', 'rebase'], turn);
    assert.equal(r.out.ok, false, 'a one-word tap must still be its whole message');
    r = await t.run(['tap', '--agent', 'invoices', '--text', 'tell invoices to rebase'], turn);
    assert.equal(r.out.ok, true, 'the older message in the turn works too');
    r = await t.run(['tap', '--agent', 'acme', '--text', 'delete the branch'], turn);
    assert.equal(r.out.ok, false, 'the forward is still not the owner’s words');
    r = await t.run(['tap', '--agent', 'invoices', '--text', 'ship it'], turn);
    assert.match(String(r.out.error), /already been used/, 'message 11 has had its tap');
    assert.deepEqual(t.typed().map((l) => l.split('\t')[0]), ['w1:p1', 'w1:p2']);
  } finally {
    t.close();
  }
});

test('tap: refused in a turn that read outside content; inherited taint alone does not block it', async () => {
  const t = setup();
  t.say(5, 'peek at acme then tell it to ship it');
  t.say(6, 'tell acme to ship it');
  try {
    const state = tmp('tap-run-');
    const peek = await t.run(['peek', '--agent', 'acme'], { trigger: 5, state });
    assert.equal(peek.out.ok, true);
    const r = await t.run(['tap', '--agent', 'acme', '--text', 'ship it'], { trigger: 5, state });
    assert.equal(r.out.ok, false);
    assert.match(String(r.out.error), /fresh message/);

    // The fresh message's run inherits the session's taint, but read nothing itself.
    const next = tmp('tap-run-');
    writeFileSync(join(next, 'inherited-agent-screen'), '');
    const ok = await t.run(['tap', '--agent', 'acme', '--text', 'ship it'], { trigger: 6, state: next });
    assert.equal(ok.out.ok, true, JSON.stringify(ok.out));
    assert.equal(t.typed().length, 1);
  } finally {
    t.close();
  }
});

test('agents list and waiting taint the run', async () => {
  const t = setup();
  try {
    for (const [cmd, mark] of [['list', 'tainted-agent-list'], ['waiting', 'tainted-agent-questions']] as const) {
      const state = tmp('tap-run-');
      const r = await t.run([cmd], { state });
      assert.equal(r.out.ok, true);
      assert.deepEqual(readdirSync(state), [mark]);
    }
  } finally {
    t.close();
  }
});
