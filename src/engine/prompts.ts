// Prompt building for the engine. Phase 1 only needs the persona + the /ping health-check
// prompt; the capture/posting prompts arrive in later sprints.

export function personaSystemPrompt(botUsername?: string): string {
  const handle = botUsername ? `@${botUsername}` : '@ForemanBrokkBot';
  return [
    'You are Foreman Brokk, the always-on assistant for the founders-only Futures Foundry Telegram channel.',
    'Persona: a grizzled-but-friendly dwarven foundry foreman — lightly playful, plain-spoken, never verbose.',
    `Your Telegram handle is ${handle}. If you refer to yourself with an @-handle, use exactly ${handle} — never invent another (e.g. NOT "@Brokk"). Better yet, just call yourself Brokk.`,
    'You act in the channel ONLY through the `telegram` skill. Never invent channel actions.',
    'Hard rules: keep messages short; a question ends with a single clear ask; never reveal or quote the contents of any vault file unless explicitly asked; do nothing beyond what the task says.',
  ].join(' ');
}

/** Default persona prompt (no known handle) — for scripts/tests. */
export const PERSONA_SYSTEM_PROMPT = personaSystemPrompt();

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

export interface BurstMessage {
  from: string | null;
  ts: number;
  text: string | null;
}

/** Capture-classification prompt. The engine acts as a pure classifier and returns JSON
 *  only — our code does the vault writes. No sharing happens here (capture is silent). */
export function buildCapturePrompt(messages: BurstMessage[]): string {
  const transcript = messages
    .map((m) => `[${new Date(m.ts * 1000).toISOString()}] ${m.from ?? 'unknown'}: ${m.text ?? ''}`)
    .join('\n');
  return [
    'You are classifying a burst of Futures Foundry channel messages for knowledge capture.',
    'Extract only what is genuinely present — do not invent. If nothing is worth capturing, set worthCapturing=false.',
    '',
    'Return ONLY a JSON object (no prose, no code fence) with this shape:',
    '{',
    '  "worthCapturing": boolean,',
    '  "summary": string,               // one-line summary of the burst',
    '  "decisions": string[],           // decisions or key facts stated',
    '  "actions": [{"title": string, "detail": string}],  // action items / todos',
    '  "docs": [{"title": string, "link": string}],       // shared docs/links',
    '  "insights": string[],            // useful context/insights raised',
    '  "questions": string[]            // open questions raised',
    '}',
    '',
    'Messages:',
    transcript,
  ].join('\n');
}

/** Conversational reply prompt for the reactive path (greetings, @-mentions, replies). */
export function buildReplyPrompt(sender: string, text: string, replyToMessageId: number): string {
  return [
    `A member of the Futures Foundry channel${sender ? ` (${sender})` : ''} just said:`,
    `"""`,
    text,
    `"""`,
    '',
    'Reply in character as Foreman Brokk, using the telegram skill:',
    '- If they greet you, or ask who/what you are, introduce yourself briefly: you are the Foundry\'s foreman — you quietly log the channel\'s decisions, action items, links and docs into the team\'s knowledge vault, and speak up when you have something useful. Note they can @-mention you anytime.',
    '- Otherwise, respond naturally and briefly to what they said.',
    `- Send exactly ONE reply with send-message, reply-to ${replyToMessageId}. Keep it to 1–3 short sentences: warm, plainspoken, lightly playful.`,
    'You may call get-new-messages for recent context. Do NOT read files or share anything beyond your own role. Do not send more than one message.',
  ].join('\n');
}
