import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Update } from 'grammy/types';
import { openDb } from '../db/index.js';
import { migrate } from '../db/migrate.js';
import { makeRepos, type Repos } from '../db/repos/index.js';
import { makeAgentReplyRouter } from '../listener/agentReplies.js';
import { getProfile } from '../profile.js';
import type { Api } from '../telegram/client.js';
import { HerdrError, type Herdr, type HerdrAgent } from './client.js';
import { agentLabel, attemptDelivery, formatForTelegram, matchAgents } from './relay.js';

const OWNER = 5550001;
const WS = [
  { workspaceId: 'w1', label: 'Acme Game', number: 2 },
  { workspaceId: 'w3', label: 'Brain', number: 1 },
];
const TABS = [
  { tabId: 'w1:t1', workspaceId: 'w1', label: 'game server' },
  { tabId: 'w3:tN', workspaceId: 'w3', label: 'outreach' },
  { tabId: 'w3:tW', workspaceId: 'w3', label: 'brokk dev' },
];
const DIR0 = { workspaces: WS, tabs: TABS };

function agent(over: Partial<HerdrAgent> = {}): HerdrAgent {
  return {
    paneId: 'w1:pBA',
    workspaceId: 'w1',
    tabId: 'w1:t1',
    agent: 'claude',
    status: 'idle',
    session: 'sess-1',
    name: null,
    title: 'Claude Code',
    cwd: '/home/dev/projects/acme/acme-game',
    focused: false,
    ...over,
  };
}

function fakeHerdr(agents: HerdrAgent[], opts: { promptError?: HerdrError } = {}) {
  const prompts: { pane: string; text: string }[] = [];
  const hd: Herdr = {
    listAgents: async () => agents,
    getAgent: async (p) => agents.find((a) => a.paneId === p) ?? null,
    listWorkspaces: async () => WS,
    listTabs: async () => TABS,
    readAgent: async () => '',
    promptAgent: async (pane, text) => {
      if (opts.promptError) throw opts.promptError;
      prompts.push({ pane, text });
    },
  };
  return { hd, prompts };
}

function fakeApi() {
  const sent: { chatId: number; text: string }[] = [];
  const reactions: { chatId: number; messageId: number; emoji: string }[] = [];
  const api = {
    sendMessage: async (chatId: number, text: string) => {
      sent.push({ chatId, text });
      return { message_id: 1, date: 0 };
    },
    setMessageReaction: async (chatId: number, messageId: number, r: { emoji: string }[]) => {
      reactions.push({ chatId, messageId, emoji: r[0]!.emoji });
      return true;
    },
  } as unknown as Api;
  return { api, sent, reactions };
}

function freshRepos(): Repos {
  const db = openDb(':memory:');
  migrate(db);
  return makeRepos(db);
}

function seedAsk(repos: Repos, tgMessageId = 900, pane = 'w1:pBA'): number {
  const id = repos.agentRelay.insertMessage({
    kind: 'ask',
    pane_id: pane,
    agent_session: 'sess-1',
    label: 'Acme Game › acme-game',
    cwd: '/x',
    text: 'Deploy to prod?',
  });
  repos.agentRelay.setSent(id, OWNER, tgMessageId);
  return id;
}

function dmUpdate(over: { fromId?: number; chatId?: number; replyTo?: number; text?: string; id?: number }): Update {
  const chatId = over.chatId ?? OWNER;
  return {
    update_id: over.id ?? 1,
    message: {
      message_id: 1000 + (over.id ?? 1),
      date: 0,
      chat: { id: chatId, type: chatId > 0 ? 'private' : 'group', first_name: 'N' },
      from: { id: over.fromId ?? OWNER, is_bot: false, first_name: 'N' },
      text: over.text ?? 'yes, ship it',
      ...(over.replyTo
        ? { reply_to_message: { message_id: over.replyTo, date: 0, chat: { id: chatId, type: 'private', first_name: 'N' } } }
        : {}),
    },
  } as unknown as Update;
}

test('agentLabel is "<workspace> - <tab name>", no pane id', () => {
  assert.equal(agentLabel(agent(), DIR0), 'Acme Game - game server');
  const brokk = agent({ paneId: 'w3:p36', workspaceId: 'w3', tabId: 'w3:tW', title: 'Brok texting' });
  assert.equal(agentLabel(brokk, DIR0), 'Brain - brokk dev');
});

test('agentLabel disambiguates agents sharing a tab; falls back to title/cwd without a tab', () => {
  const invoices = agent({ paneId: 'w3:p2N', workspaceId: 'w3', tabId: 'w3:tN', title: 'invoices' });
  const fork = agent({ paneId: 'w3:p32', workspaceId: 'w3', tabId: 'w3:tN', name: 'fork-2' });
  const dir = { ...DIR0, agents: [invoices, fork] };
  assert.equal(agentLabel(invoices, dir), 'Brain - outreach (invoices)');
  assert.equal(agentLabel(fork, dir), 'Brain - outreach (fork-2)');
  assert.equal(agentLabel(agent({ tabId: 'nope' }), DIR0), 'Acme Game - acme-game');
});

test('formatForTelegram shows [workspace - tab] and tells the owner how to answer', () => {
  const t = formatForTelegram('ask', 'Brain - brokk dev', 'File now?');
  assert.match(t, /^❓ \[Brain - brokk dev\]\n/);
  assert.doesNotMatch(t, /w3:p/);
  assert.match(t, /Swipe-reply to answer/);
});

test('matchAgents: exact pane id wins; substring (incl. tab name) otherwise; can be ambiguous', () => {
  const a = [agent(), agent({ paneId: 'w3:p36', workspaceId: 'w3', tabId: 'w3:tW', title: 'x', cwd: '/vault' })];
  const dir = { ...DIR0, agents: a };
  assert.deepEqual(matchAgents('w3:p36', dir).map((x) => x.paneId), ['w3:p36']);
  assert.deepEqual(matchAgents('Brokk Dev', dir).map((x) => x.paneId), ['w3:p36']);
  assert.equal(matchAgents('a', dir).length, 2);
  assert.equal(matchAgents('  ', dir).length, 0);
});

test('attemptDelivery types into an idle pane and marks delivered', async () => {
  const repos = freshRepos();
  const { hd, prompts } = fakeHerdr([agent()]);
  const id = repos.agentRelay.enqueueDelivery({ source: 'tap', pane_id: 'w1:pBA', agent_session: 'sess-1', label: 'L', text: 'hi' });
  const out = await attemptDelivery(repos.agentRelay, hd, repos.agentRelay.getDelivery(id)!);
  assert.equal(out.status, 'delivered');
  assert.deepEqual(prompts, [{ pane: 'w1:pBA', text: 'hi' }]);
  assert.equal(repos.agentRelay.getDelivery(id)!.status, 'delivered');
  // A second attempt on a settled row does nothing (no double-typing).
  assert.equal((await attemptDelivery(repos.agentRelay, hd, repos.agentRelay.getDelivery(id)!)).status, 'skipped');
  assert.equal(prompts.length, 1);
});

test('attemptDelivery queues (pending) when the agent is at a permission prompt', async () => {
  const repos = freshRepos();
  const { hd, prompts } = fakeHerdr([agent({ status: 'blocked' })]);
  const id = repos.agentRelay.enqueueDelivery({ source: 'tap', pane_id: 'w1:pBA', agent_session: 'sess-1', label: 'L', text: 'hi' });
  assert.equal((await attemptDelivery(repos.agentRelay, hd, repos.agentRelay.getDelivery(id)!)).status, 'blocked');
  assert.equal(prompts.length, 0);
  assert.equal(repos.agentRelay.getDelivery(id)!.status, 'pending');
  assert.equal(repos.agentRelay.pendingDeliveries().length, 1);
});

test('attemptDelivery treats herdr agent_blocked rejection as blocked, not failure', async () => {
  const repos = freshRepos();
  const { hd } = fakeHerdr([agent()], { promptError: new HerdrError('blocked', 'agent_blocked') });
  const id = repos.agentRelay.enqueueDelivery({ source: 'tap', pane_id: 'w1:pBA', agent_session: null, label: 'L', text: 'hi' });
  assert.equal((await attemptDelivery(repos.agentRelay, hd, repos.agentRelay.getDelivery(id)!)).status, 'blocked');
  assert.equal(repos.agentRelay.getDelivery(id)!.status, 'pending');
});

test('attemptDelivery fails when the pane is gone or now hosts a different session', async () => {
  const repos = freshRepos();
  const gone = repos.agentRelay.enqueueDelivery({ source: 'reply', pane_id: 'w9:pZZ', agent_session: 'sess-1', label: 'L', text: 'x' });
  const swapped = repos.agentRelay.enqueueDelivery({ source: 'reply', pane_id: 'w1:pBA', agent_session: 'old-sess', label: 'L', text: 'x' });
  const { hd, prompts } = fakeHerdr([agent()]);
  assert.equal((await attemptDelivery(repos.agentRelay, hd, repos.agentRelay.getDelivery(gone)!)).status, 'failed');
  assert.equal((await attemptDelivery(repos.agentRelay, hd, repos.agentRelay.getDelivery(swapped)!)).status, 'failed');
  assert.equal(prompts.length, 0);
});

test('attemptDelivery gives up on a delivery older than 24h', async () => {
  const repos = freshRepos();
  const { hd } = fakeHerdr([agent({ status: 'blocked' })]);
  const id = repos.agentRelay.enqueueDelivery({ source: 'tap', pane_id: 'w1:pBA', agent_session: null, label: 'L', text: 'x' });
  const row = repos.agentRelay.getDelivery(id)!;
  const out = await attemptDelivery(repos.agentRelay, hd, row, row.created_at + 25 * 3600);
  assert.equal(out.status, 'failed');
});

test('router: an owner swipe-reply to an agent ask goes to the pane, not to Brokk', async () => {
  const repos = freshRepos();
  const askId = seedAsk(repos, 900);
  const { hd, prompts } = fakeHerdr([agent()]);
  const { api, reactions } = fakeApi();
  const route = makeAgentReplyRouter({ repos, api, herdr: hd, dmChatId: OWNER });

  const rest = await route([dmUpdate({ replyTo: 900, text: 'yes, ship it' }), dmUpdate({ id: 2, text: 'hey brokk' })]);
  assert.equal(rest.length, 1, 'only the non-reply message continues to Brokk');
  assert.equal(rest[0]!.message!.text, 'hey brokk');
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0]!.pane, 'w1:pBA');
  assert.ok(prompts[0]!.text.includes(`${getProfile().ownerName}: yes, ship it`));
  assert.ok(!prompts[0]!.text.includes('\n'), 'pane text is one line (multi-line becomes a paste)');
  assert.match(prompts[0]!.text, /You sent: "Deploy to prod\?"/);
  assert.equal(repos.agentRelay.openAsks().find((q) => q.id === askId), undefined, 'ask marked answered');
  assert.deepEqual(reactions.map((r) => r.emoji), ['👍']);
});

test('router: ignores replies from anyone but the owner, and replies to non-agent messages', async () => {
  const repos = freshRepos();
  seedAsk(repos, 900);
  const { hd, prompts } = fakeHerdr([agent()]);
  const { api } = fakeApi();
  const route = makeAgentReplyRouter({ repos, api, herdr: hd, dmChatId: OWNER });

  const imposter = dmUpdate({ fromId: 777, replyTo: 900 });
  const otherReply = dmUpdate({ id: 3, replyTo: 12345 });
  const rest = await route([imposter, otherReply]);
  assert.equal(rest.length, 2);
  assert.equal(prompts.length, 0);
});

test('router: blocked agent -> queued, the owner told once', async () => {
  const repos = freshRepos();
  seedAsk(repos, 900);
  const { hd } = fakeHerdr([agent({ status: 'blocked' })]);
  const { api, sent } = fakeApi();
  const route = makeAgentReplyRouter({ repos, api, herdr: hd, dmChatId: OWNER });
  await route([dmUpdate({ replyTo: 900 })]);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.text, /permission prompt/);
  assert.equal(repos.agentRelay.pendingDeliveries().length, 1);
});

test('caps: a reply from the owner resets the pane count to 0 and exempts the chat from the global cap', () => {
  const repos = freshRepos();
  const r = repos.agentRelay;
  const db = (r as unknown as { db: import('../db/index.js').DB }).db;
  const now = Math.floor(Date.now() / 1000);
  const hourAgo = now - 3600;
  const ask = (pane: string, at: number, inConversation = false) => {
    const id = r.insertMessage({ kind: 'ask', pane_id: pane, agent_session: null, label: 'L', cwd: null, text: 'q', in_conversation: inConversation });
    db.prepare('UPDATE agent_messages SET created_at = ? WHERE id = ?').run(at, id);
  };

  // Four unprompted texts from one pane: at its cap, and they count globally.
  for (let i = 0; i < 4; i++) ask('w1:pBA', now - 600 + i);
  assert.equal(r.countForPaneCap('w1:pBA', hourAgo), 4);
  assert.equal(r.countUnpromptedSince(hourAgo), 4);
  assert.equal(r.lastOwnerMessageAt('w1:pBA'), null);

  // The owner replies → the pane's count restarts at 0.
  const d = r.enqueueDelivery({ source: 'reply', pane_id: 'w1:pBA', agent_session: null, label: 'L', text: 'a' });
  db.prepare('UPDATE agent_deliveries SET created_at = ? WHERE id = ?').run(now - 300, d);
  assert.equal(r.countForPaneCap('w1:pBA', hourAgo), 0);
  assert.equal(r.lastOwnerMessageAt('w1:pBA'), now - 300);

  // The agent's follow-ups count from their reply, and (in conversation) not globally.
  ask('w1:pBA', now - 200, true);
  ask('w1:pBA', now - 100, true);
  assert.equal(r.countForPaneCap('w1:pBA', hourAgo), 2);
  assert.equal(r.countUnpromptedSince(hourAgo), 4);

  // Another pane is unaffected by their reply to this one.
  ask('w3:p2N', now - 50);
  assert.equal(r.countForPaneCap('w3:p2N', hourAgo), 1);

  // A failed delivery (agent never heard them) does not reset anything.
  const f = r.enqueueDelivery({ source: 'tap', pane_id: 'w3:p2N', agent_session: null, label: 'L', text: 'a' });
  r.markFailed(f, 'gone');
  assert.equal(r.lastOwnerMessageAt('w3:p2N'), null);
});

test('oneLine keeps the owner\'s line breaks visible without newlines', async () => {
  const { oneLine, formatTapForPane } = await import('./relay.js');
  assert.equal(oneLine('first\r\n\n  second  \nthird'), 'first ↵ second ↵ third');
  assert.ok(!formatTapForPane('a\nb').includes('\n'));
});

test('router: a re-driven reply that is already queued is not typed into the pane again', async () => {
  const repos = freshRepos();
  seedAsk(repos, 900);
  const { hd, prompts } = fakeHerdr([agent()]);
  const { api } = fakeApi();
  const route = makeAgentReplyRouter({ repos, api, herdr: hd, dmChatId: OWNER });
  const reply = dmUpdate({ replyTo: 900, text: 'yes, ship it' });

  await route([reply]);
  // The restart re-drive hands the same update in again (the last process died before marking it).
  const rest = await route([reply]);
  assert.equal(rest.length, 0, 'still consumed: it is not meant for Brokk');
  assert.equal(prompts.length, 1, 'typed once');
});
