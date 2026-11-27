// `pnpm capture:dryrun` — run the real capture path (classify via the engine) against a
// throwaway SCRATCH vault and print what it would write. Never touches the real vault.
// Uses one Haiku classification call.
import '../env.js';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyBurst, makeCaptureRunner } from '../capture/classify.js';
import { writeCaptureToVault } from '../capture/writeCapture.js';
import { loadConfig } from '../config.js';
import { foremanLogPath, foundryBotInboxDir } from '../vault/writer.js';

const cfg = loadConfig();
const scratch = mkdtempSync(join(tmpdir(), 'foundry-dryrun-'));

// A representative burst of team channel chatter.
const sample = [
  { from: 'alex', ts: 1782860000, text: 'Just got off with Chris Lee at Northwind — they want a API sandbox demo Friday.' },
  { from: 'sam', ts: 1782860060, text: 'Nice. I can wire up the sandbox creds, but someone needs to own the deck.' },
  { from: 'jordan', ts: 1782860120, text: 'I shared the draft deck here: https://drive.google.com/file/d/abc123/view' },
  { from: 'alex', ts: 1782860180, text: 'Decision: we demo the live sandbox, not slides. Sam, can you prep it by Thursday EOD?' },
  { from: 'jordan', ts: 1782860240, text: 'Open question — do we loop in Robin Hayes on this or keep it internal for now?' },
  { from: 'alex', ts: 1782860300, text: '@ForemanBrokkBot can you review the deck and send me your feedback before the July 8 meeting?' },
];

console.log(`Scratch vault: ${scratch}\n`);
console.log('Classifying sample burst via the engine (Haiku)...\n');

const result = await classifyBurst(sample, makeCaptureRunner(cfg));
console.log('=== classification ===');
console.log(JSON.stringify(result, null, 2));

const dateStr = '2026-06-30';
const written = writeCaptureToVault(scratch, result, { dateStr, timeStr: '14:30', sources: sample });
console.log('\n=== notes written ===');
console.log(JSON.stringify(written, null, 2));

console.log("\n=== Foreman's Log ===");
try {
  console.log(readFileSync(foremanLogPath(scratch, dateStr), 'utf8'));
} catch {
  console.log('(none written — burst not worth capturing)');
}

const inboxDir = foundryBotInboxDir(scratch);
try {
  for (const f of readdirSync(inboxDir)) {
    console.log(`=== Inbox/${f} ===`);
    console.log(readFileSync(join(inboxDir, f), 'utf8'));
  }
} catch {
  /* no inbox entries */
}

process.exit(0);
