// What a run answering the team group may ask the `foundry-google` CLI for. The engine passes
// FOUNDRY_RUN_SCOPE per run; anything but `dm` counts as the group.
//
// - Mail is the owner's alone: in the group, anyone could ask the bot to search it.
// - Drive: a group run may open only a file the group itself was given, i.e. one whose id
//   appears in a message stored for the group chat. The OAuth token can open everything the
//   owner can, and a group run could otherwise read any file id it finds or is fed.
// - Calendar commands are allowed; src/google/calendar.ts limits what they return.
import type { DB } from '../db/index.js';
import { runScope } from './calendar.js';

type Flags = Record<string, string | boolean>;

const GROUP_COMMANDS = new Set(['cal-agenda', 'cal-find', 'drive-resolve', 'drive-read']);
const DRIVE_COMMANDS = new Set(['drive-resolve', 'drive-read']);

/** Drive ids are long base64url strings; a short one could match any message as a substring. */
const DRIVE_ID = /^[\w-]{20,}$/;

export function fileIdFromUrl(url: string): string | null {
  return /\/d\/([\w-]+)/.exec(url)?.[1] ?? /[?&]id=([\w-]+)/.exec(url)?.[1] ?? null;
}

/** The file id a drive command targets (`--id`, else parsed from `--url`). */
export function driveIdFrom(flags: Flags): string | null {
  if (typeof flags.id === 'string' && flags.id) return flags.id;
  return fileIdFromUrl(typeof flags.url === 'string' ? flags.url : '');
}

/** True if `fileId` appears in a message stored for `chatId` (text, entities or the raw update,
 *  which carries captions and hidden link URLs). */
export function sharedInChat(db: DB, chatId: number, fileId: string): boolean {
  if (!DRIVE_ID.test(fileId)) return false;
  const row = db
    .prepare(
      `SELECT 1 FROM messages
        WHERE chat_id = @chat
          AND (instr(raw, @id) > 0 OR instr(text, @id) > 0 OR instr(entities, @id) > 0)
        LIMIT 1`,
    )
    .get({ chat: chatId, id: fileId });
  return row !== undefined;
}

export interface ScopeDeps {
  env?: NodeJS.ProcessEnv;
  /** Opens the message cache; defaults to FOUNDRY_DB_PATH. Injected by tests. */
  openDb?: (path: string) => DB | Promise<DB>;
}

/** Why `command` is refused for this run, or null when it may proceed. */
export async function groupRefusal(
  command: string | undefined,
  flags: Flags,
  deps: ScopeDeps = {},
): Promise<{ ok: false; error: string } | null> {
  const env = deps.env ?? process.env;
  if (runScope(env) === 'dm' || !command) return null;
  if (!GROUP_COMMANDS.has(command)) {
    return { ok: false, error: `${command} is only available in the owner's private DM` };
  }
  if (!DRIVE_COMMANDS.has(command)) return null;

  const refuse = {
    ok: false as const,
    error:
      `${command} in the group only opens a Drive file that was shared in the group (its link or id ` +
      'in a group message). Ask whoever has it to post the link here.',
  };
  const id = driveIdFrom(flags);
  const chatId = Number(env.TELEGRAM_CHAT_ID);
  const dbPath = env.FOUNDRY_DB_PATH;
  if (!id || !Number.isFinite(chatId) || !dbPath) return refuse;

  const open = deps.openDb ?? (async (p: string) => (await import('../db/index.js')).openDb(p));
  const db = await open(dbPath);
  try {
    return sharedInChat(db, chatId, id) ? null : refuse;
  } finally {
    db.close();
  }
}
