// `pnpm trigger:ping [replyToMessageId]` — exercise the engine path (claude -p -> telegram
// skill -> channel) without needing an inbound Telegram message. Requires a full .env and
// a prior `pnpm build` (the engine invokes the compiled dist/skill/cli.js).
import '../env.js';
import { loadConfig } from '../config.js';
import { buildPingPrompt, personaSystemPrompt } from '../engine/prompts.js';
import { runClaude } from '../engine/runClaude.js';
import { childLogger } from '../logger.js';

const log = childLogger('ping');

const cfg = loadConfig();
const replyTo = Number(process.argv[2] ?? 0);

log.info({ replyTo, model: cfg.claudeModelTriage }, 'invoking engine ping path');
const result = await runClaude(cfg, {
  prompt: buildPingPrompt(replyTo),
  systemPrompt: personaSystemPrompt(),
  model: cfg.claudeModelTriage,
});

log.info({ result }, 'engine ping result');
process.exit(result.ok ? 0 : 1);
