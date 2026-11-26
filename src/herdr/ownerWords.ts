// "Send the owner's words, not yours." A tap types text into an agent that runs with real
// permissions on this machine, so the CLI checks it in code rather than trusting the prompt:
// the text must appear in something the owner typed in their DM recently. Text the engine
// composed, or read in an email or an agent's screen, fails the check.

function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Strip what the engine is allowed to drop around the owner's words: surrounding quotes and
 *  trailing punctuation. */
function core(s: string): string {
  return normalize(s)
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/[\s.!?,;:]+$/g, '')
    .trim();
}

/** Is `text` the owner's own words: a verbatim span of one of their recent messages? */
export function isOwnersWords(text: string, ownerTexts: string[]): boolean {
  const want = core(text);
  if (!want) return false;
  return ownerTexts.some((t) => normalize(t).includes(want));
}
