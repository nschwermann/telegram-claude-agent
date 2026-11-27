import type { DB } from '../index.js';

export type AgentMessageKind = 'ask' | 'notify';

export interface AgentMessageRow {
  id: number;
  kind: AgentMessageKind;
  pane_id: string | null;
  agent_session: string | null;
  label: string;
  cwd: string | null;
  text: string;
  chat_id: number | null;
  tg_message_id: number | null;
  status: 'open' | 'answered' | 'muted';
  in_conversation: number;
  created_at: number;
}

export interface AgentDeliveryRow {
  id: number;
  source: 'reply' | 'tap';
  agent_message_id: number | null;
  pane_id: string;
  agent_session: string | null;
  label: string;
  text: string;
  chat_id: number | null;
  tg_message_id: number | null;
  status: 'pending' | 'sending' | 'delivered' | 'failed';
  attempts: number;
  claimed_at: number | null;
  last_error: string | null;
  blocked_notified: number;
  created_at: number;
  delivered_at: number | null;
}

export interface NewAgentMessage {
  kind: AgentMessageKind;
  pane_id: string | null;
  agent_session: string | null;
  label: string;
  cwd: string | null;
  text: string;
  /** Sent while the owner is mid-conversation with this pane — exempt from the global cap. */
  in_conversation?: boolean;
}

export interface NewDelivery {
  source: 'reply' | 'tap';
  agent_message_id?: number | null;
  pane_id: string;
  agent_session: string | null;
  label: string;
  text: string;
  chat_id?: number | null;
  tg_message_id?: number | null;
}

/** The herdr agent relay: agents texting the owner (agent_messages) and text queued to be typed
 *  into agent panes (agent_deliveries). Shared by three processes — the `brokk` agent CLI,
 *  the listener, and Brokk's `foundry-agents` skill — over the WAL'd SQLite file. */
export class AgentRelayRepo {
  constructor(private readonly db: DB) {}

  insertMessage(m: NewAgentMessage): number {
    const info = this.db
      .prepare(
        `INSERT INTO agent_messages (kind, pane_id, agent_session, label, cwd, text, in_conversation)
         VALUES (@kind, @pane_id, @agent_session, @label, @cwd, @text, @in_conversation)`,
      )
      .run({ ...m, in_conversation: m.in_conversation ? 1 : 0 });
    return Number(info.lastInsertRowid);
  }

  /** Record which Telegram message carried an agent message (what a swipe-reply points at). */
  setSent(id: number, chatId: number, tgMessageId: number): void {
    this.db
      .prepare(`UPDATE agent_messages SET chat_id = ?, tg_message_id = ? WHERE id = ?`)
      .run(chatId, tgMessageId, id);
  }

  setMuted(id: number): void {
    this.db.prepare(`UPDATE agent_messages SET status = 'muted' WHERE id = ?`).run(id);
  }

  findByTelegram(chatId: number, tgMessageId: number): AgentMessageRow | undefined {
    return this.db
      .prepare(`SELECT * FROM agent_messages WHERE chat_id = ? AND tg_message_id = ?`)
      .get(chatId, tgMessageId) as AgentMessageRow | undefined;
  }

  markAnswered(id: number): void {
    this.db
      .prepare(`UPDATE agent_messages SET status = 'answered' WHERE id = ? AND kind = 'ask'`)
      .run(id);
  }

  /** Questions agents are still waiting on the owner for, oldest first. */
  openAsks(limit = 50): AgentMessageRow[] {
    return this.db
      .prepare(
        `SELECT * FROM agent_messages WHERE kind = 'ask' AND status = 'open'
         ORDER BY created_at ASC LIMIT ?`,
      )
      .all(limit) as AgentMessageRow[];
  }

  /** When the owner last sent this pane something (a swipe-reply or a tap), epoch s — or null.
   *  Failed deliveries don't count: the agent never heard from them. */
  lastOwnerMessageAt(paneId: string): number | null {
    const row = this.db
      .prepare(
        `SELECT MAX(created_at) AS t FROM agent_deliveries WHERE pane_id = ? AND status != 'failed'`,
      )
      .get(paneId) as { t: number | null };
    return row.t;
  }

  /** Unprompted agent texts since `sinceEpochS`, across all agents — the global cap's input.
   *  Texts sent mid-conversation with the owner don't count. */
  countUnpromptedSince(sinceEpochS: number): number {
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM agent_messages
           WHERE created_at >= ? AND status != 'muted' AND in_conversation = 0`,
        )
        .get(sinceEpochS) as { n: number }
    ).n;
  }

  /** This pane's texts that count toward its cap: those in the window AND since the owner last
   *  messaged it. Every reply/tap from them resets the pane's count to 0. */
  countForPaneCap(paneId: string, sinceEpochS: number): number {
    const reset = this.lastOwnerMessageAt(paneId);
    const from = reset !== null ? Math.max(sinceEpochS, reset) : sinceEpochS;
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM agent_messages
           WHERE pane_id = ? AND created_at >= ? AND status != 'muted'`,
        )
        .get(paneId, from) as { n: number }
    ).n;
  }

  enqueueDelivery(d: NewDelivery): number {
    const info = this.db
      .prepare(
        `INSERT INTO agent_deliveries
           (source, agent_message_id, pane_id, agent_session, label, text, chat_id, tg_message_id)
         VALUES (@source, @agent_message_id, @pane_id, @agent_session, @label, @text, @chat_id, @tg_message_id)`,
      )
      .run({
        agent_message_id: null,
        chat_id: null,
        tg_message_id: null,
        ...d,
      });
    return Number(info.lastInsertRowid);
  }

  /** Has this owner message already been queued for a pane? (A restart re-drive must not
   *  type the same reply twice.) */
  hasDeliveryFor(chatId: number, tgMessageId: number): boolean {
    return (
      this.db
        .prepare(`SELECT 1 FROM agent_deliveries WHERE source = 'reply' AND chat_id = ? AND tg_message_id = ? LIMIT 1`)
        .get(chatId, tgMessageId) !== undefined
    );
  }

  /** Claim the one tap a triggering owner message allows. True for the first claim only. */
  claimTap(chatId: number, triggerMessageId: number, paneId: string): boolean {
    return (
      this.db
        .prepare('INSERT OR IGNORE INTO tap_claims (chat_id, trigger_message_id, pane_id) VALUES (?, ?, ?)')
        .run(chatId, triggerMessageId, paneId).changes === 1
    );
  }

  getDelivery(id: number): AgentDeliveryRow | undefined {
    return this.db.prepare(`SELECT * FROM agent_deliveries WHERE id = ?`).get(id) as
      | AgentDeliveryRow
      | undefined;
  }

  pendingDeliveries(limit = 20): AgentDeliveryRow[] {
    return this.db
      .prepare(
        `SELECT * FROM agent_deliveries
         WHERE status = 'pending' OR (status = 'sending' AND claimed_at < unixepoch() - 120)
         ORDER BY created_at ASC LIMIT ?`,
      )
      .all(limit) as AgentDeliveryRow[];
  }

  /** Atomically claim a delivery for one attempt (status -> 'sending'), so the listener's
   *  worker and a skill CLI can't both type the same text into a pane. A claim older than
   *  2 min is treated as abandoned (its process died mid-attempt) and can be re-taken.
   *  Returns false if someone else holds it or it's already settled. */
  claim(id: number): boolean {
    const info = this.db
      .prepare(
        `UPDATE agent_deliveries SET status = 'sending', attempts = attempts + 1, claimed_at = unixepoch()
         WHERE id = ? AND (status = 'pending' OR (status = 'sending' AND claimed_at < unixepoch() - 120))`,
      )
      .run(id);
    return info.changes === 1;
  }

  /** Give a claimed delivery back to the queue (the pane couldn't take it yet). */
  release(id: number, error: string): void {
    this.db
      .prepare(`UPDATE agent_deliveries SET status = 'pending', last_error = ? WHERE id = ?`)
      .run(error, id);
  }

  markDelivered(id: number): void {
    this.db
      .prepare(
        `UPDATE agent_deliveries SET status = 'delivered', delivered_at = unixepoch(), last_error = NULL WHERE id = ?`,
      )
      .run(id);
  }

  markFailed(id: number, error: string): void {
    this.db
      .prepare(`UPDATE agent_deliveries SET status = 'failed', last_error = ? WHERE id = ?`)
      .run(error, id);
  }

  /** Flip the "told the owner it's stuck at a prompt" flag; true only for the first caller. */
  markBlockedNotified(id: number): boolean {
    const info = this.db
      .prepare(`UPDATE agent_deliveries SET blocked_notified = 1 WHERE id = ? AND blocked_notified = 0`)
      .run(id);
    return info.changes === 1;
  }
}
