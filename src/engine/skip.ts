// Detecting the engine's "say nothing" verdict.
//
// The composer prompt offers SKIP as an always-acceptable outcome, but the engine rarely emits
// it as bare `SKIP`. It reasons first — "Nothing here needs me. SKIP" — or decorates it
// (`**SKIP**`, `SKIP.`, `SKIP — already answered`). A strict startsWith() check missed every one
// of those, and the prose-fallback delivery paths then transmitted the whole deliberation into
// the channel: exactly the failure this guards against.
//
// So: bias toward silence. A missed SKIP posts the bot's internal monologue to the founders'
// channel; a false positive merely drops one message that the next burst can raise again.

/** Strip markdown emphasis and trailing punctuation so `**SKIP**.` reads as `SKIP`. */
function bare(line: string): string {
  return line
    .trim()
    .replace(/^[*_`>\s-]+/, '')
    .replace(/[*_`\s.!:;,]+$/, '')
    .trim();
}

/**
 * True when `text` is the engine declining to speak, rather than a message for the channel.
 *
 * Matches a standalone SKIP on any line — including one trailing its own reasoning — and the
 * `SKIP — because…` form where the rest of the line only explains the decision.
 */
export function isSkipDecision(text: string | null | undefined): boolean {
  const trimmed = (text ?? '').trim();
  if (!trimmed) return false;

  for (const line of trimmed.split('\n')) {
    const b = bare(line);
    if (b.toUpperCase() === 'SKIP') return true;
    // `SKIP — nothing here warrants interrupting`: the verdict leads, the rest is rationale.
    if (/^SKIP\b/.test(b) && /^SKIP[\s]*[-–—:(]/.test(b)) return true;
  }
  return false;
}
