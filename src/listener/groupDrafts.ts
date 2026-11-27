// Owner confirmation of a group post that a tainted DM run asked for.
//
// A DM run whose context holds outside content (an email, a doc, an agent's screen) can't post
// to the group: send-message stores the exact text as a draft and shows it to the owner
// (src/skill/commands/sendMessage.ts). This module, which runs before the engine sees the
// owner's next DM message, posts that stored text if the message is an explicit yes. The post
// is made by code, not by the engine, so nothing the engine read can change what goes out.
// Anything else from the owner discards the draft and is handled as usual. A draft is
// single-use and lapses after DRAFT_TTL_S.
import type { Update } from 'grammy/types';
import type { AppConfig } from '../config.js';
import type { Repos } from '../db/repos/index.js';
import type { GroupDraft } from '../db/repos/groupDrafts.js';
import { childLogger } from '../logger.js';
import type { Api } from '../telegram/client.js';
import { isFromOwnerDm } from './agentReplies.js';

const log = childLogger('group-drafts');

/** How long a draft waits for the owner's yes. */
export const DRAFT_TTL_S = 15 * 60;

/** What the owner is shown: the draft verbatim, and what a yes does. */
export function draftPreview(text: string, teamName: string): string {
  return `📝 Draft for the ${teamName} group, not posted yet:\n\n${text}\n\nReply "yes" to post exactly this. Anything else discards it.`;
}

const YES = new Set([
  'yes',
  'y',
  'yep',
  'yeah',
  'yup',
  'ok',
  'okay',
  'sure',
  'confirm',
  'confirmed',
  'send',
  'send it',
  'post',
  'post it',
  'go ahead',
  'do it',
  'yes please',
  'yes send it',
  'yes post it',
  '👍',
]);

/** Is this the owner's explicit yes to a draft? Only a short, plain affirmative counts: "yes",
 *  "ok", "send it", "post it", "👍" and a few more, ignoring case, a comma and trailing "." or
 *  "!". "yes but…", "sure, change X" and everything else is not a yes. */
export function isExplicitYes(text: string | undefined): boolean {
  if (!text) return false;
  const t = text
    .toLowerCase()
    .replace(/\uFE0F/g, '') // emoji variation selector
    .replace(/[\u{1F3FB}-\u{1F3FF}]/gu, '') // skin tones
    .replace(/,/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!]+$/, '')
    .trim();
  return YES.has(t);
}

export interface DraftDeps {
  cfg: AppConfig;
  repos: Repos;
  api: Api;
}

async function tell(api: Api, chatId: number, text: string, replyTo: number): Promise<void> {
  try {
    await api.sendMessage(chatId, text, { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } });
  } catch (err) {
    log.warn({ err: err instanceof Error ? err.message : String(err) }, 'draft notice send failed');
  }
}

/** Post a confirmed draft to the group, exactly as stored. Never throws. */
async function post(deps: DraftDeps, draft: GroupDraft, yesMessageId: number): Promise<void> {
  const { cfg, repos, api } = deps;
  if (!repos.groupDrafts.transition(draft.id, 'pending', 'posting')) return; // already decided
  const group = cfg.telegramChatId;
  const reasoning = `owner-confirmed group draft #${draft.id} (taint: ${draft.taint || 'none'})`;
  try {
    if (cfg.muteSends) {
      repos.posts.insert({ type: 'reply', text: draft.text, reasoning: `MUTE_SENDS=true: suppressed (${reasoning})`, chat_id: group });
    } else {
      // One attempt only: a retry after an unclear failure could post twice.
      await api.sendMessage(group, draft.text, {
        ...(draft.parse_mode ? { parse_mode: draft.parse_mode } : {}),
        link_preview_options: { is_disabled: true },
      });
      try {
        repos.posts.insert({ type: 'reply', text: draft.text, reasoning, chat_id: group });
      } catch (err) {
        log.error({ err: err instanceof Error ? err.message : String(err), draft: draft.id }, 'audit write failed after posting a draft');
      }
    }
    repos.groupDrafts.transition(draft.id, 'posting', 'posted');
    log.info({ draft: draft.id, muted: cfg.muteSends }, 'posted an owner-confirmed draft to the group');
    await tell(api, draft.dm_chat_id, `✅ Posted to the ${cfg.muteSends ? 'group (muted: logged only)' : 'group'}.`, yesMessageId);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    repos.groupDrafts.transition(draft.id, 'posting', 'failed');
    log.error({ error, draft: draft.id }, 'posting a confirmed draft failed');
    await tell(api, draft.dm_chat_id, `⚠️ Couldn't post the draft to the group (${error}). It may not have gone through; ask me again if it didn't.`, yesMessageId);
  }
}

/** Build the update filter. It returns the updates the rest of the listener should still see:
 *  an owner "yes" that posted a draft is consumed; everything else passes through. */
export function makeDraftConfirmer(deps: DraftDeps) {
  return async function confirmDrafts(updates: Update[]): Promise<Update[]> {
    const dm = deps.cfg.telegramDmChatId;
    if (dm === undefined || deps.cfg.mute) return updates;
    const out: Update[] = [];
    for (const u of updates) {
      const m = u.message;
      if (!m || !isFromOwnerDm(m, dm)) {
        out.push(u);
        continue;
      }
      const draft = deps.repos.groupDrafts.pending(dm);
      // Sent before the draft existed: it can't be an answer to it.
      if (!draft || m.date < draft.created_at) {
        out.push(u);
        continue;
      }
      if (m.date - draft.created_at > DRAFT_TTL_S) {
        deps.repos.groupDrafts.transition(draft.id, 'pending', 'expired');
        out.push(u);
        continue;
      }
      // A forward is someone else's "yes".
      const yes = m.forward_origin === undefined && isExplicitYes(m.text);
      if (yes) {
        await post(deps, draft, m.message_id);
        continue;
      }
      deps.repos.groupDrafts.transition(draft.id, 'pending', 'discarded');
      log.info({ draft: draft.id }, 'owner did not confirm; draft discarded');
      out.push(u);
    }
    return out;
  };
}
