#!/usr/bin/env node
// `foundry-agents <command>` — Brokk's view into the owner's herdr agents, used by the engine
// ONLY on turns from the owner's own DM (the allowlist is added per-run in runClaude.ts, and this
// CLI re-checks the run's target chat as a second lock).
//
//   list                                  every agent pane: label, pane id, status, cwd
//   peek    --agent <ref> [--lines N]     recent terminal output of one agent
//   tap     --agent <ref> --text <msg>    type the owner's words (from a message that triggered
//                                         this run) into an agent's pane; one tap per message
//   waiting                               open agent questions + agents stuck at a prompt
//
// <ref> is a pane id (w1:pBA) or any substring of the agent's label / title / cwd. A ref that
// matches several agents returns {ok:false, ambiguous:[...]} — ask the owner which one.
// stdout = one JSON line.
import '../env.js'; // first: see src/env.ts
import { loadSkillConfig } from '../config.js';
import { emit, parseFlags } from './args.js';
import { openDb } from '../db/index.js';
import { migrate } from '../db/migrate.js';
import { AgentRelayRepo } from '../db/repos/agentRelay.js';
import { herdr, loadDirectory, type HerdrAgent, type HerdrDirectory } from '../herdr/client.js';
import { markTainted, taintedThisRun } from '../engine/runState.js';
import { ownersWordsRefusal } from '../herdr/ownerWords.js';
import { agentLabel, attemptDelivery, formatTapForPane, matchAgents } from '../herdr/relay.js';
import { MessagesRepo } from '../db/repos/messages.js';
import { getProfile, poss } from '../profile.js';

function summarize(a: HerdrAgent, dir: HerdrDirectory) {
  return { agent: agentLabel(a, dir), pane: a.paneId, status: a.status, kind: a.agent, cwd: a.cwd };
}

function ageText(createdAtS: number): string {
  const m = Math.max(0, Math.round((Date.now() / 1000 - createdAtS) / 60));
  return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
}

/** Drop blank lines and the Claude Code status footer noise; keep the tail. */
function tidy(screen: string, maxChars = 6000): string {
  const lines = screen
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => l.trim() !== '' && !/^[─━]+$/.test(l.trim()));
  const out = lines.join('\n');
  return out.length > maxChars ? `…${out.slice(-maxChars)}` : out;
}

async function resolveOne(ref: string): Promise<{ agent: HerdrAgent; ws: HerdrDirectory } | { error: unknown }> {
  const ws = await loadDirectory(herdr);
  const agents = ws.agents;
  const hits = matchAgents(ref, ws);
  if (hits.length === 1) return { agent: hits[0]!, ws };
  // The candidate list carries agent-set titles and cwds: outside content.
  markTainted('agent-list');
  if (hits.length === 0) {
    return { error: { ok: false, error: `no agent matches "${ref}"`, agents: agents.map((a) => summarize(a, ws)) } };
  }
  return { error: { ok: false, ambiguous: hits.map((a) => summarize(a, ws)), error: `"${ref}" matches ${hits.length} agents — ask ${getProfile().ownerName} which one` } };
}

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2);
  const flags = parseFlags(rest);
  const cfg = loadSkillConfig();

  // Second lock (the first is the per-run tool allowlist): only a run answering the owner's DM.
  if (cfg.dmChatId === undefined || cfg.targetChatId !== cfg.dmChatId) {
    emit({ ok: false, error: `agent controls are only available in ${poss(getProfile().ownerName)} private DM` });
    return 1;
  }

  const db = openDb(cfg.dbPath);
  try {
    migrate(db);
    const relay = new AgentRelayRepo(db);

    switch (cmd) {
      case 'list': {
        // Titles and cwds are set by the agents themselves: outside content.
        markTainted('agent-list');
        const ws = await loadDirectory(herdr);
        const agents = ws.agents;
        emit({ ok: true, count: agents.length, agents: agents.map((a) => summarize(a, ws)) });
        return 0;
      }

      case 'peek': {
        const ref = typeof flags.agent === 'string' ? flags.agent : '';
        if (!ref) throw new Error('--agent <ref> is required');
        const r = await resolveOne(ref);
        if ('error' in r) {
          emit(r.error);
          return 1;
        }
        markTainted('agent-screen');
        const lines = Math.min(Math.max(Number(flags.lines) || 60, 10), 300);
        const screen = await herdr.readAgent(r.agent.paneId, lines);
        emit({ ok: true, ...summarize(r.agent, r.ws), output: tidy(screen) });
        return 0;
      }

      case 'tap': {
        const ref = typeof flags.agent === 'string' ? flags.agent : '';
        const text = typeof flags.text === 'string' ? flags.text.trim() : '';
        if (!ref) throw new Error('--agent <ref> is required');
        if (!text) throw new Error('--text <message> is required');
        // Enforced here, not just asked of the engine. A turn that read outside content (a peek,
        // the agent list, mail, a forward…) may be steered by it, so it can't tap at all; the
        // owner sends the tap as a fresh message, whose run starts with nothing read yet.
        const readThisTurn = taintedThisRun();
        if (readThisTurn.length > 0) {
          emit({
            ok: false,
            error:
              `tap refused: this turn already read outside content (${readThisTurn.join(', ')}), which could be steering it. ` +
              `Nothing was sent. Ask ${getProfile().ownerName} to send the tap as a fresh message (e.g. "tell <agent> <words>"), ` +
              'and on that turn tap straight away, without list, peek or waiting first.',
          });
          return 1;
        }
        // The words must come from a message that triggered this run (several, when they queued
        // behind a running turn), and nothing else. Newest first: that's where a tap usually is.
        const messages = new MessagesRepo(db);
        const triggers = [...cfg.triggerMessageIds].reverse();
        const matching: number[] = [];
        let refusal = triggers.length === 0 ? ownersWordsRefusal(text, undefined) : undefined;
        for (const id of triggers) {
          const why = ownersWordsRefusal(text, messages.ownerText(cfg.dmChatId, id));
          if (why === undefined) matching.push(id);
          else refusal ??= why; // report the newest message's reason
        }
        if (matching.length === 0) {
          emit({
            ok: false,
            error:
              `tap refused: ${refusal}. --text must be ${poss(getProfile().ownerName)} own words, copied verbatim from a ` +
              'message that started this turn (you may drop only the addressing, e.g. "tell the taxes agent"). ' +
              'Paraphrases, your own wording, older messages and forwarded text are refused.',
          });
          return 1;
        }
        const r = await resolveOne(ref);
        if ('error' in r) {
          emit(r.error);
          return 1;
        }
        // Single use: one tap per triggering message, whatever the pane. Claim the newest message
        // holding these words that hasn't been used yet.
        const triggerId = matching.find((id) => relay.claimTap(cfg.dmChatId!, id, r.agent.paneId));
        if (triggerId === undefined) {
          emit({
            ok: false,
            error:
              'tap refused: this message has already been used for a tap. Nothing was sent. If ' +
              `${getProfile().ownerName} wants another agent told too, ask them to send that as its own message.`,
          });
          return 1;
        }
        const label = agentLabel(r.agent, r.ws);
        const id = relay.enqueueDelivery({
          source: 'tap',
          pane_id: r.agent.paneId,
          agent_session: r.agent.session,
          label,
          text: formatTapForPane(text),
          chat_id: cfg.dmChatId,
          // The ✅ / 👍 threads to the owner's message that asked for the tap.
          tg_message_id: triggerId,
        });
        const outcome = await attemptDelivery(relay, herdr, relay.getDelivery(id)!);
        const queued = outcome.status === 'blocked' || outcome.status === 'retry' || outcome.status === 'skipped';
        if (outcome.status === 'blocked') relay.markBlockedNotified(id); // you're telling the owner now
        emit({
          ok: outcome.status !== 'failed',
          status: outcome.status,
          queued,
          agent: label,
          pane: r.agent.paneId,
          sent_text: text,
          ...(outcome.status === 'failed' || outcome.status === 'retry' ? { error: outcome.error } : {}),
          note:
            outcome.status === 'blocked'
              ? 'Agent is at a permission prompt; queued — it will be delivered when the prompt clears (the owner gets a ✅ then).'
              : queued
                ? 'Queued; the listener retries every 15s.'
                : undefined,
        });
        return outcome.status === 'failed' ? 1 : 0;
      }

      case 'waiting': {
        // Agent-written questions and agent-set titles: outside content.
        markTainted('agent-questions');
        const ws = await loadDirectory(herdr);
        const agents = ws.agents;
        const alive = new Map(agents.map((a) => [a.paneId, a]));
        const asks = relay.openAsks().map((q) => ({
          agent: q.label,
          pane: q.pane_id,
          asked: ageText(q.created_at),
          question: q.text.length > 400 ? `${q.text.slice(0, 400)}…` : q.text,
          pane_alive: q.pane_id ? alive.has(q.pane_id) : false,
          telegram_message_id: q.tg_message_id,
        }));
        const blocked = agents.filter((a) => a.status === 'blocked').map((a) => summarize(a, ws));
        emit({ ok: true, open_questions: asks, blocked_at_prompt: blocked });
        return 0;
      }

      default:
        throw new Error(`unknown command: ${cmd ?? '(none)'}; expected list | peek | tap | waiting`);
    }
  } finally {
    db.close();
  }
}

main()
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    emit({ ok: false, error: err instanceof Error ? err.message : String(err) });
    process.exit(1);
  });
