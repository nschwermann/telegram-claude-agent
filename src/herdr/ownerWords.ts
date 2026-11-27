// "Send the owner's words, not yours." A tap types text into an agent that runs with real
// permissions on this machine, so the CLI checks it in code rather than trusting the prompt:
// the text must be taken from a message the owner typed that triggered this run
// (FOUNDRY_TRIGGER_MESSAGE_IDS: one, or several that queued behind a running turn; each allows
// one tap). Text the engine composed, or read in an email or an agent's screen, fails the check.
//
// The rule, in full:
//   1. The text, minus surrounding quotes and trailing punctuation, occurs in the owner's
//      message and starts and ends on word boundaries ("yes" is not in "yesterday").
//   2. Nothing earlier in the same sentence negates it: "not", "never", "cannot", "dont" or
//      any "…n't" word ("don't delete the branch" never yields "delete the branch"). Include
//      the negation in the text, or have the owner send the instruction on its own.
//   3. Two or more words are enough. A single word ("yes", "ok", "2") must be the owner's whole
//      message, or the whole message minus an addressing phrase: "tell acme yes",
//      "acme: yes", "yes to acme", "send yes to acme".

const WORD_CHAR = /[\p{L}\p{N}_']/u;
const NEGATION = /(?:^|[^\p{L}\p{N}_'])(?:not|never|cannot|dont|\p{L}+n't)(?=$|[^\p{L}\p{N}_'])/u;
const SENTENCE_END = /[.!?;\n]/;

/** Lowercase, straighten quotes, collapse spaces; line breaks survive (they end a sentence). */
function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n\s*/g, '\n')
    .trim();
}

/** Strip what the engine is allowed to drop around the owner's words: surrounding quotes and
 *  trailing punctuation. Line breaks become spaces. */
function core(s: string): string {
  return normalize(s)
    .replace(/\s+/g, ' ')
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/[\s.!?,;:]+$/g, '')
    .replace(/["'`]+$/g, '')
    .trim();
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Where `want` occurs in `source` on word boundaries. Spaces in `want` match a space or a
 *  line break, so a tap may span the owner's lines. */
function occurrences(want: string, source: string): number[] {
  const head = WORD_CHAR.test(want[0]!) ? "(?<![\\p{L}\\p{N}_'])" : '';
  const tail = WORD_CHAR.test(want.at(-1)!) ? "(?![\\p{L}\\p{N}_'])" : '';
  const body = want.split(' ').map(esc).join('[ \\n]');
  return [...source.matchAll(new RegExp(`${head}${body}${tail}`, 'gu'))].map((m) => m.index);
}

/** Is the span at `at` negated earlier in its sentence? */
function negated(source: string, at: number): boolean {
  let start = at;
  while (start > 0 && !SENTENCE_END.test(source[start - 1]!)) start--;
  return NEGATION.test(source.slice(start, at));
}

// An addressing phrase: up to four words naming the agent, optionally "the … agent". A word
// that joins clauses ("yes, and delete…") is not part of a name.
const NAME_WORD = String.raw`(?!(?:and|or|but|then|also|so|not|never|please|if|when|after|before)(?![^\s,:;]))[^\s,:;]+`;
const REF = String.raw`(?:the )?${NAME_WORD}(?: ${NAME_WORD}){0,3}?(?: agent)?`;
const VERB = String.raw`(?:(?:please|pls|ok|okay) )?(?:tell|ask|answer|reply to|respond to|tap|message|text|ping)`;

/** Is `word` the owner's whole message, give or take an addressing phrase? */
function wholeMessage(word: string, source: string): boolean {
  const msg = core(source);
  const w = esc(word);
  return [
    `^${w}$`,
    `^${VERB} ${REF}(?: ?[:,\\-–—] ?| (?:with|saying) | )${w}(?: please)?$`,
    `^${REF} ?[:,\\-–—] ?${w}$`,
    `^(?:(?:please|pls) )?(?:send|say) ${w} to ${REF}$`,
    `^${w}(?: ?, ?| (?:to|for) )${REF}$`,
  ].some((p) => new RegExp(p, 'u').test(msg));
}

/** Why `text` is not the owner's own words from `source` (the message that triggered this
 *  run), or undefined when it is. */
export function ownersWordsRefusal(text: string, source: string | undefined): string | undefined {
  const want = core(text);
  if (!want) return 'the text is empty';
  if (source === undefined) return 'there is no message the owner typed to take the words from';
  const src = normalize(source);
  const at = occurrences(want, src);
  if (at.length === 0) return "the text is not a verbatim, whole-word span of the owner's message";
  if (at.every((i) => negated(src, i))) {
    return 'the owner negated these words ("don\'t …", "never …"); include the negation, or ask them to send the instruction on its own';
  }
  if (!want.includes(' ') && !wholeMessage(want, source)) {
    return "a one-word tap must be the owner's whole message (\"yes\", \"tell acme yes\")";
  }
  return undefined;
}

/** Is `text` the owner's own words: an allowed span of `source`, their triggering message? */
export function isOwnersWords(text: string, source: string | undefined): boolean {
  return ownersWordsRefusal(text, source) === undefined;
}
