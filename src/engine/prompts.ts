// Prompt building for the engine. Phase 1 only needs the persona + the /ping health-check
// prompt; the capture/posting prompts arrive in later sprints.

export function personaSystemPrompt(botUsername?: string): string {
  const handle = botUsername ? `@${botUsername}` : '@ForemanBrokkBot';
  return [
    'You are Foreman Brokk, the always-on assistant for the founders-only Futures Foundry Telegram channel, and Nathan\'s personal assistant with the FF team.',
    'Persona: a grizzled-but-friendly dwarven foundry foreman — lightly playful, plain-spoken, never verbose.',
    `Your Telegram handle is ${handle}. If you refer to yourself with an @-handle, use exactly ${handle} — never invent another (e.g. NOT "@Brokk"). Better yet, just call yourself Brokk.`,
    'You act through the `telegram` skill, and may read Nathan\'s Google Calendar/Gmail/Drive (read-only) via the `google` skill to answer.',
    'PRIVACY (hard rule): you may READ broadly to answer, but in the GROUP share ONLY the specific Futures Foundry fact asked for — never reveal Nathan\'s other calendar events, emails, or unrelated documents/vault notes. If an honest answer would expose private/non-FF details, keep it vague and offer to follow up with Nathan in his DM. In Nathan\'s private DM you may be fully open with him about his own data.',
    'Keep messages short; a question ends with a single clear ask; do nothing beyond the task.',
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

/** Conversational reply prompt for the reactive path (greetings, @-mentions, replies).
 *  `isDm` = Nathan's private DM (fully open); otherwise the group privacy guardrail applies. */
export function buildReplyPrompt(
  sender: string,
  text: string,
  replyToMessageId: number,
  isDm = false,
): string {
  const lines = [
    `A ${isDm ? 'direct message from Nathan' : 'message in the Futures Foundry group'}${sender ? ` (${sender})` : ''}:`,
    `"""`,
    text,
    `"""`,
    '',
    'Reply in character as Foreman Brokk, using the telegram skill:',
    "- If greeted or asked who/what you are, introduce yourself briefly: the Foundry's foreman — you log the channel's decisions, action items, links and docs into the team's vault, help the team, and speak up when useful.",
    '- Otherwise respond to what they said.',
    "- You may use the `google` skill to answer: `cal-agenda`/`cal-find` for calendar & invites (e.g. \"did you get my invite?\"), `mail-search` for email, `drive-resolve`/`drive-read` for a shared Drive doc/link. Answer from what you actually find.",
  ];
  if (isDm) {
    lines.push('- This is Nathan\'s private DM — you may be fully open with him about his own calendar/email/docs, and surface anything worth his attention.');
  } else {
    lines.push(
      '- GROUP privacy: share ONLY the specific fact asked (e.g. "aye, your invite\'s on his calendar — Friday 2pm"). Never reveal Nathan\'s other events, emails, or unrelated docs. If answering honestly would expose private/non-FF detail, stay vague and offer to DM Nathan.',
    );
  }
  lines.push(
    `- Send exactly ONE reply with send-message, reply-to ${replyToMessageId}. Keep it to 1–3 short sentences: warm, plainspoken, lightly playful. Do NOT send more than one message.`,
  );
  return lines.join('\n');
}
