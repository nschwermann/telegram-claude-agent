// `pnpm build` step — render plugin/ and skills/ into dist/ with this checkout's path and the
// deployment's profile filled in.
//
// The engine pre-approves each skill CLI by absolute path (`Bash(<repo>/bin/foundry-tg:*)`),
// and each SKILL.md has to tell the model that same path, or its Bash calls fall outside the
// allowlist and are denied. SKILL.md files are also prompts, so they name the owner, team and
// bot from the profile (src/profile.ts) rather than hard-coding them. The sources hold
// placeholders; this fills them in, so the repo works from any directory, for any deployment,
// without editing tracked files.
//
//   __REPO_DIR__    absolute path of this checkout
//   __OWNER__       OWNER_NAME          __OWNER_POSS__  its possessive ("Sam's")
//   __OWNER_CAP__   OWNER_NAME, capitalized for a sentence start
//   __TEAM__        TEAM_NAME           __BOT__         BOT_NAME
import { config as loadDotenv } from 'dotenv';
import {
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cap, loadProfile, poss, type Profile } from '../profile.js';

export const REPO_DIR_PLACEHOLDER = '__REPO_DIR__';

/** Placeholder -> value for one checkout + profile. */
export function placeholders(repoDir: string, profile: Profile): Record<string, string> {
  return {
    [REPO_DIR_PLACEHOLDER]: repoDir,
    __OWNER_POSS__: poss(profile.ownerName),
    __OWNER_CAP__: cap(profile.ownerName),
    __OWNER__: profile.ownerName,
    __TEAM__: profile.teamName,
    __BOT__: profile.botName,
  };
}

/** Copy srcDir to outDir (replacing it), substituting every placeholder in every file.
 *  Returns the files that contained at least one placeholder. */
export function renderDir(srcDir: string, outDir: string, vars: Record<string, string>): string[] {
  rmSync(outDir, { recursive: true, force: true });
  cpSync(srcDir, outDir, { recursive: true });
  const rendered: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) {
        walk(p);
        continue;
      }
      const text = readFileSync(p, 'utf8');
      let out = text;
      for (const [key, value] of Object.entries(vars)) out = out.replaceAll(key, value);
      if (out === text) continue;
      writeFileSync(p, out);
      rendered.push(p);
    }
  };
  walk(outDir);
  return rendered;
}

// Run as a script: dist/scripts/renderPlugin.js -> repo root is two levels up.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Physical path, to match process.cwd() in the listener (runClaude builds the allowlist from it).
  const repoDir = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), '../..'));
  const envPath = join(repoDir, '.env');
  if (existsSync(envPath)) loadDotenv({ path: envPath, quiet: true });
  const vars = placeholders(repoDir, loadProfile(process.env));
  for (const dir of ['plugin', 'skills']) {
    const out = join(repoDir, 'dist', dir);
    const files = renderDir(join(repoDir, dir), out, vars);
    console.log(`${dir}/ rendered to ${out} (${files.length} file(s) with placeholders)`);
  }
}
