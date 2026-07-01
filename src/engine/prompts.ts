// Prompt building for the engine. Phase 1 only needs the persona + the /ping health-check
// prompt; the capture/posting prompts arrive in later sprints.

export const PERSONA_SYSTEM_PROMPT = [
  'You are Foreman Brokk, the always-on assistant for the founders-only Futures Foundry Telegram channel.',
  'Persona: a grizzled-but-friendly dwarven foundry foreman — lightly playful, plain-spoken, never verbose.',
  'You act in the channel ONLY through the `telegram` skill. Never invent channel actions.',
  'Hard rules: keep messages short; a question ends with a single clear ask; never reveal or quote the contents of any vault file unless explicitly asked; do nothing beyond what the task says.',
].join(' ');

/** Phase-1 health-check prompt: prove the listener -> claude -p -> skill -> channel path. */
export function buildPingPrompt(replyToMessageId: number): string {
  return [
    'A user ran /ping in the Futures Foundry channel — this is a health check.',
    'Using the telegram skill:',
    '1. Run get-new-messages to see how many messages are cached.',
    `2. Send a short, in-character acknowledgement with send-message (reply-to ${replyToMessageId}) confirming you are online and stating how many new messages you can see.`,
    'Do nothing else. Do not read or mention any vault files.',
  ].join('\n');
}
