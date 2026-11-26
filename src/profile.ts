// The deployment's identity: who owns the bot, which team it serves, the bot's persona, what
// counts as the owner's private material, and the vault layout capture writes to. Everything
// here comes from the environment (.env) with generic defaults, so prompts, vault writers and
// the F10 share gate never hard-code one deployment's people, team or folders.
//
// Deliberately free of side effects (no dotenv import): entry points load .env through
// config.ts, and the skill CLIs inherit these variables from the listener's environment.

export interface VaultLayout {
  /** Team folder (vault-relative). Notes under it are natively shareable with the group. */
  teamDir: string;
  /** Frontmatter key + value that mark a note outside teamDir as the team's own. */
  teamKey: string;
  teamValue: string;
  /** Boolean frontmatter flag that opts any other note into sharing (`<flag>: true`). */
  shareFlag: string;
  /** Where capture stages one note per finding for a curator to ingest (vault-relative). */
  inboxDir: string;
  /** The bot's daily activity log; one `YYYY-MM-DD.md` per day (vault-relative). */
  logDir: string;
  /** Task notes folder (vault-relative), used by writeTaskNote. */
  tasksDir: string;
  /** The note a curator registers follow-ups in. Named in Inbox entries; never written here. */
  followupsNote: string;
}

export interface Profile {
  /** How prompts and messages refer to the owner (the person whose DM the bot serves). */
  ownerName: string;
  /** The team whose Telegram group the bot sits in. */
  teamName: string;
  /** The bot's short name: what people call it, and a word that triggers a reply. */
  botName: string;
  /** One-line persona the system prompt opens with ("You are <botPersona>"). */
  botPersona: string;
  /** The owner's material that must never reach the group, as a phrase for the prompt. */
  privateCategories: string;
  vault: VaultLayout;
}

export const DEFAULT_BOT_PERSONA =
  'Foreman Brokk, a grizzled-but-friendly dwarven foundry foreman: lightly playful, plain-spoken, never verbose';

export const DEFAULT_PRIVATE_CATEGORIES =
  "the owner's other businesses and projects, health/fitness, finances, personal life, and unrelated contacts";

type Env = Record<string, string | undefined>;

function pick(env: Env, name: string, def: string): string {
  const v = env[name]?.trim();
  return v ? v : def;
}

/** Build a profile from an env record. Pure; pass `{}` for the generic defaults. */
export function loadProfile(env: Env = process.env): Profile {
  const teamName = pick(env, 'TEAM_NAME', 'Team');
  const teamDir = pick(env, 'VAULT_TEAM_DIR', teamName);
  const botDir = `${teamDir}/Foundry Bot`;
  return {
    ownerName: pick(env, 'OWNER_NAME', 'the owner'),
    teamName,
    botName: pick(env, 'BOT_NAME', 'Brokk'),
    botPersona: pick(env, 'BOT_PERSONA', DEFAULT_BOT_PERSONA),
    privateCategories: pick(env, 'PRIVATE_CATEGORIES', DEFAULT_PRIVATE_CATEGORIES),
    vault: {
      teamDir,
      teamKey: pick(env, 'VAULT_TEAM_KEY', 'team'),
      teamValue: pick(env, 'VAULT_TEAM_VALUE', teamName),
      shareFlag: pick(env, 'VAULT_SHARE_FLAG', 'team_share'),
      inboxDir: pick(env, 'VAULT_INBOX_DIR', `${botDir}/Inbox`),
      logDir: pick(env, 'VAULT_LOG_DIR', `${botDir}/Foreman's Log`),
      tasksDir: pick(env, 'VAULT_TASKS_DIR', 'Tasks'),
      followupsNote: pick(env, 'VAULT_FOLLOWUPS_NOTE', 'Follow-ups.md'),
    },
  };
}

let cached: Profile | undefined;

/** The process-wide profile, read once from process.env. */
export function getProfile(): Profile {
  cached ??= loadProfile(process.env);
  return cached;
}

/** Capitalize the first letter, for a profile value that starts a sentence ("The owner …"). */
export function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Possessive form: "Sam" -> "Sam's", "the owner" -> "the owner's", "James" -> "James'". */
export function poss(s: string): string {
  return s.endsWith('s') ? `${s}'` : `${s}'s`;
}
