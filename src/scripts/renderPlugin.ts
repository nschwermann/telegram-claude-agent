// `pnpm build` step — render plugin/ into dist/plugin/ with this checkout's absolute path.
//
// The engine pre-approves each skill CLI by absolute path (`Bash(<repo>/bin/foundry-tg:*)`),
// and each SKILL.md has to tell the model that same path, or its Bash calls fall outside the
// allowlist and are denied. The sources in plugin/ say `__REPO_DIR__`; this fills it in, so
// the repo works from any directory without editing tracked files.
import {
  cpSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_DIR_PLACEHOLDER = '__REPO_DIR__';

export function renderPlugin(repoDir: string, srcDir: string, outDir: string): string[] {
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
      if (!text.includes(REPO_DIR_PLACEHOLDER)) continue;
      writeFileSync(p, text.replaceAll(REPO_DIR_PLACEHOLDER, repoDir));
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
  const out = join(repoDir, 'dist/plugin');
  const files = renderPlugin(repoDir, join(repoDir, 'plugin'), out);
  console.log(`plugin rendered to ${out} (${files.length} file(s) with ${REPO_DIR_PLACEHOLDER})`);
}
