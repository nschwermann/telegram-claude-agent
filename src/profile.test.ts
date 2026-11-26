import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCapturePrompt, personaSystemPrompt } from './engine/prompts.js';
import { cap, DEFAULT_BOT_PERSONA, loadProfile, poss } from './profile.js';

test('loadProfile: generic defaults when nothing is configured', () => {
  const p = loadProfile({});
  assert.equal(p.ownerName, 'the owner');
  assert.equal(p.teamName, 'Team');
  assert.equal(p.botName, 'Brokk');
  assert.equal(p.botPersona, DEFAULT_BOT_PERSONA);
  assert.deepEqual(p.vault, {
    teamDir: 'Team',
    teamKey: 'team',
    teamValue: 'Team',
    shareFlag: 'team_share',
    inboxDir: 'Team/Foundry Bot/Inbox',
    logDir: "Team/Foundry Bot/Foreman's Log",
    tasksDir: 'Tasks',
    followupsNote: 'Follow-ups.md',
  });
});

test('loadProfile: TEAM_NAME flows into the vault defaults; explicit keys win; blanks are unset', () => {
  const p = loadProfile({
    TEAM_NAME: 'Acme Studio',
    VAULT_TEAM_KEY: 'studio',
    VAULT_LOG_DIR: '  ',
    OWNER_NAME: 'Sam',
  });
  assert.equal(p.vault.teamDir, 'Acme Studio');
  assert.equal(p.vault.teamValue, 'Acme Studio');
  assert.equal(p.vault.teamKey, 'studio');
  assert.equal(p.vault.inboxDir, 'Acme Studio/Foundry Bot/Inbox');
  assert.equal(p.vault.logDir, "Acme Studio/Foundry Bot/Foreman's Log");
  assert.equal(p.ownerName, 'Sam');
});

test('cap / poss', () => {
  assert.equal(cap('the owner'), 'The owner');
  assert.equal(poss('Sam'), "Sam's");
  assert.equal(poss('James'), "James'");
});

test('prompts take every identity detail from the profile', () => {
  const p = loadProfile({
    OWNER_NAME: 'Sam',
    TEAM_NAME: 'Acme Studio',
    BOT_NAME: 'Gimli',
    BOT_PERSONA: 'Gimli, a cheerful dwarf',
    PRIVATE_CATEGORIES: 'the side bakery',
  });
  const persona = personaSystemPrompt('GimliBot', p);
  assert.ok(persona.startsWith('You are Gimli, a cheerful dwarf.'));
  assert.ok(persona.includes('@GimliBot'));
  assert.ok(persona.includes("Sam's DM"));
  assert.ok(persona.includes('Acme Studio group'));
  assert.ok(persona.includes('(the side bakery)'));
  assert.ok(!/Brokk|Foreman/.test(persona), 'no default persona leaks into a custom one');

  const capture = buildCapturePrompt([{ from: 'x', ts: 0, text: 'hi' }], [], p);
  assert.ok(capture.includes('Acme Studio group messages'));
  assert.ok(capture.includes('directly asked Gimli'));
  assert.ok(capture.includes("Sam's calendar"));
});
