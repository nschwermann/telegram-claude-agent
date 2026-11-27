// The herdr agent relay — Claude agents running in herdr panes text the owner through Brokk's
// Telegram DM, and the owner's answers (or "taps" they ask Brokk to relay) get typed back into
// those panes as a new prompt.
//
// Trust: this is a remote-control channel into agents that run with real permissions on this
// Mac. Inbound text is only ever accepted from the owner's own DM (chat id == their user id, and the
// sender id must match). Outbound only ever goes to that DM.
import type { AgentDeliveryRow, AgentMessageRow, AgentRelayRepo } from '../db/repos/agentRelay.js';
import type { Herdr, HerdrAgent, HerdrDirectory } from './client.js';
import { HerdrError } from './client.js';
import { getProfile, type Profile } from '../profile.js';

/** Everything typed into a pane is ONE line. herdr submits multi-line text as a bracketed
 *  paste, and Claude Code then wraps it as <pasted_content>, which its harness treats as
 *  material rather than the user speaking (verified 2026-11-25). A single line arrives as an
 *  ordinary typed user message. The owner's own line breaks are kept visible as " ↵ ". */
export function oneLine(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join(' ↵ ');
}

/** Banner on everything typed into a pane, so the agent knows the provenance and that
 *  The owner is remote (not watching the terminal). */
export function formatReplyForPane(
  question: AgentMessageRow,
  answer: string,
  profile: Profile = getProfile(),
): string {
  const { ownerName: owner, botName: bot } = profile;
  const kindLine =
    question.kind === 'ask'
      ? `[Telegram — ${owner} answered your question via ${bot}]`
      : `[Telegram — ${owner} replied to your update via ${bot}]`;
  const asked = oneLine(question.text);
  const quoted = asked.length > 200 ? `${asked.slice(0, 200)}…` : asked;
  return oneLine(
    `${kindLine} You sent: "${quoted}" — ${owner}: ${oneLine(answer)} ` +
      `(They're away from the terminal; to ask them something else, use \`brokk ask\`.)`,
  );
}

export function formatTapForPane(text: string, profile: Profile = getProfile()): string {
  return oneLine(
    `[Telegram — message from ${profile.ownerName}, relayed by ${profile.botName}] ${oneLine(text)} ` +
      `(They're away from the terminal; to reply or ask them something, use \`brokk ask\` / \`brokk notify\`.)`,
  );
}

/** Human label for a pane, as the owner sees it in herdr: "<workspace> - <tab name>", e.g.
 *  "Brain - brokk dev". When several agents share the tab, the agent's own name / session
 *  title is appended to tell them apart. Pane ids (w3:p36) mean nothing to them. */
export function agentLabel(
  agent: Pick<HerdrAgent, 'paneId' | 'workspaceId' | 'tabId' | 'title' | 'name' | 'cwd'>,
  dir: Pick<HerdrDirectory, 'workspaces' | 'tabs'> & { agents?: HerdrAgent[] },
): string {
  const ws = dir.workspaces.find((w) => w.workspaceId === agent.workspaceId)?.label;
  const tab = dir.tabs.find((t) => t.tabId === agent.tabId)?.label;
  const cwdBase = agent.cwd ? agent.cwd.split('/').filter(Boolean).at(-1) : undefined;
  const own = agent.name ?? (agent.title && agent.title !== 'Claude Code' ? agent.title : cwdBase ?? agent.title);
  const shared = (dir.agents ?? []).filter((a) => a.tabId === agent.tabId && a.paneId !== agent.paneId).length > 0;
  const where = tab ? (shared && own && own !== tab ? `${tab} (${own})` : tab) : own;
  return [ws, where].filter(Boolean).join(' - ') || 'agent';
}

/** The text the owner sees in Telegram. Plain text (no parse mode) so nothing needs escaping. */
export function formatForTelegram(kind: 'ask' | 'notify', label: string, text: string): string {
  const head = kind === 'ask' ? `❓ [${label}]` : `📣 [${label}]`;
  const foot =
    kind === 'ask'
      ? '↩️ Swipe-reply to answer.'
      : '↩️ Swipe-reply to send it a follow-up.';
  return `${head}\n\n${text}\n\n${foot}`;
}

export type DeliveryOutcome =
  | { status: 'delivered' }
  | { status: 'blocked' } // pane at a permission/approval prompt — retried later
  | { status: 'retry'; error: string } // transient — retried later
  | { status: 'failed'; error: string } // permanent — pane gone / different session
  | { status: 'skipped' }; // another process holds the claim

/** Deliveries older than this are given up on (the owner is told). */
export const DELIVERY_TTL_S = 24 * 60 * 60;

/** Try once to type a queued delivery into its pane. Safe to call from several processes:
 *  the row is claimed atomically first, so only one of them types it. */
export async function attemptDelivery(
  relay: AgentRelayRepo,
  hd: Herdr,
  row: AgentDeliveryRow,
  nowS = Math.floor(Date.now() / 1000),
): Promise<DeliveryOutcome> {
  if (!relay.claim(row.id)) return { status: 'skipped' };

  const fail = (error: string): DeliveryOutcome => {
    relay.markFailed(row.id, error);
    return { status: 'failed', error };
  };
  const giveBack = (error: string, outcome: DeliveryOutcome): DeliveryOutcome => {
    if (nowS - row.created_at > DELIVERY_TTL_S) return fail(`gave up after 24h: ${error}`);
    relay.release(row.id, error);
    return outcome;
  };

  let agent: HerdrAgent | null;
  try {
    agent = await hd.getAgent(row.pane_id);
  } catch (err) {
    return giveBack(errText(err), { status: 'retry', error: errText(err) });
  }
  if (!agent) return fail(`pane ${row.pane_id} is gone (closed, or herdr restarted)`);
  // The pane was reused by a different Claude session (/clear, or a fresh `claude`): the
  // context that asked the question is gone, so typing the answer there would land on a
  // stranger. The owner can still tap the new session deliberately.
  if (row.agent_session && agent.session && agent.session !== row.agent_session) {
    return fail(`pane ${row.pane_id} is now a different Claude session`);
  }
  if (agent.status === 'blocked') return giveBack('agent is at a prompt', { status: 'blocked' });

  try {
    await hd.promptAgent(row.pane_id, row.text);
  } catch (err) {
    if (err instanceof HerdrError && err.code === 'agent_blocked') {
      return giveBack('agent is at a prompt', { status: 'blocked' });
    }
    if (err instanceof HerdrError && err.code === 'agent_not_found') {
      return fail(`pane ${row.pane_id} is gone`);
    }
    // A timeout leaves it unknown whether the text was typed. Retrying could type it twice into
    // an agent that acts on it, so give up and let the owner check.
    if (err instanceof HerdrError && err.code === 'timeout') {
      return fail('herdr timed out typing it; it may or may not have arrived');
    }
    return giveBack(errText(err), { status: 'retry', error: errText(err) });
  }
  relay.markDelivered(row.id);
  return { status: 'delivered' };
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Resolve a free-text agent reference ("brokk dev", "invoices", "w1:pBA") to candidate panes.
 *  Exact pane id wins; otherwise case-insensitive substring over label, tab, title, name, cwd. */
export function matchAgents(query: string, dir: HerdrDirectory): HerdrAgent[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const exact = dir.agents.filter((a) => a.paneId.toLowerCase() === q);
  if (exact.length > 0) return exact;
  return dir.agents.filter((a) => {
    const hay = [agentLabel(a, dir), a.title, a.name ?? '', a.cwd ?? '']
      .join(' \u0000 ')
      .toLowerCase();
    return hay.includes(q);
  });
}
