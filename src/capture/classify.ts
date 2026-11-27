// Capture classification: turn a message burst into structured items via the engine.
// The engine returns JSON only (run with no tools at all, so no sends, reads or vault writes;
// see makeCaptureRunner) — parsing/validation lives here
// so a malformed model response can't crash the capture path.
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import { buildCapturePrompt, type BurstMessage, type CaptureDoc } from '../engine/prompts.js';
import { runClaude, type EngineResult, type RunClaudeOptions } from '../engine/runClaude.js';

export const captureSchema = z.object({
  worthCapturing: z.boolean(),
  summary: z.string().default(''),
  decisions: z.array(z.string()).default([]),
  actions: z
    .array(z.object({ title: z.string(), detail: z.string().default('') }))
    .default([]),
  docs: z.array(z.object({ title: z.string(), link: z.string().default('') })).default([]),
  insights: z.array(z.string()).default([]),
  questions: z.array(z.string()).default([]),
  followups: z
    .array(z.object({ owed: z.string(), who: z.string().default(''), due: z.string().default('') }))
    .default([]),
  /** Triage's verdict on whether Brokk should speak up in the channel, unprompted. Defaults
   *  to silent: a malformed or missing verdict must never make him talk. */
  respond: z
    .object({ warranted: z.boolean().default(false), why: z.string().default('') })
    .default({ warranted: false, why: '' }),
});

export type CaptureResult = z.infer<typeof captureSchema>;

const EMPTY: CaptureResult = {
  worthCapturing: false,
  summary: '',
  decisions: [],
  actions: [],
  docs: [],
  insights: [],
  questions: [],
  followups: [],
  respond: { warranted: false, why: '' },
};

/** Extract a JSON object from model text that may include prose or a code fence. */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // fall through
  }
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(trimmed);
  if (fenced?.[1]) {
    try {
      return JSON.parse(fenced[1].trim());
    } catch {
      // fall through
    }
  }
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first !== -1 && last > first) {
    try {
      return JSON.parse(trimmed.slice(first, last + 1));
    } catch {
      // fall through
    }
  }
  return null;
}

/** Parse + validate a model response into a CaptureResult. Returns EMPTY (worthCapturing
 *  false) if the response can't be parsed — capture must never throw into the loop. */
export function parseCaptureResult(text: string): CaptureResult {
  const raw = extractJson(text);
  if (raw === null) return { ...EMPTY };
  const parsed = captureSchema.safeParse(raw);
  return parsed.success ? parsed.data : { ...EMPTY };
}

export type EngineRunner = (prompt: string) => Promise<EngineResult>;

/** Classify a burst. `runner` is injectable for tests; in production it wraps runClaude. */
export async function classifyBurst(
  messages: BurstMessage[],
  runner: EngineRunner,
  docs: CaptureDoc[] = [],
): Promise<CaptureResult> {
  if (messages.length === 0) return { ...EMPTY };
  const result = await runner(buildCapturePrompt(messages, docs));
  if (!result.ok || !result.text) return { ...EMPTY };
  return parseCaptureResult(result.text);
}

/** Production runner: Haiku triage for classification (cheap; escalate later only when
 *  composing a substantive post). No tools at all: the prompt carries untrusted group text and
 *  document excerpts, which must not be able to make triage send, read or run anything. */
export function makeCaptureRunner(cfg: AppConfig, signal?: AbortSignal): EngineRunner {
  return (prompt) => runClaude(cfg, { ...captureRunOptions(cfg, prompt), signal });
}

export function captureRunOptions(cfg: AppConfig, prompt: string): RunClaudeOptions {
  return { prompt, model: cfg.claudeModelTriage, tools: 'none' };
}
