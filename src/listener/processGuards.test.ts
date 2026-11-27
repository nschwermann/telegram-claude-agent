import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { installProcessGuards, type GuardTarget } from './processGuards.js';

function fakeLog() {
  const errors: string[] = [];
  const fatals: string[] = [];
  return {
    errors,
    fatals,
    log: {
      error: (_o: unknown, msg?: string) => void errors.push(msg ?? ''),
      fatal: (_o: unknown, msg?: string) => void fatals.push(msg ?? ''),
    } as never,
  };
}

test('installProcessGuards: an unhandled rejection is logged and does not exit', () => {
  const em = new EventEmitter();
  const exits: number[] = [];
  const { log, errors } = fakeLog();
  installProcessGuards(log, em as unknown as GuardTarget, (c) => exits.push(c));
  em.emit('unhandledRejection', new Error('EPERM'));
  assert.equal(errors.length, 1);
  assert.deepEqual(exits, []);
});

test('installProcessGuards: an uncaught exception is logged and exits 1', () => {
  const em = new EventEmitter();
  const exits: number[] = [];
  const { log, fatals } = fakeLog();
  installProcessGuards(log, em as unknown as GuardTarget, (c) => exits.push(c));
  em.emit('uncaughtException', new Error('boom'));
  assert.equal(fatals.length, 1);
  assert.deepEqual(exits, [1]);
});

test('installProcessGuards: on the real process, a stray rejection leaves the process alive', async () => {
  // Subprocess: with the guard installed, the rejection is logged and the script reaches its end.
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const mod = fileURLToPath(new URL('./processGuards.ts', import.meta.url));
  const tsx = fileURLToPath(new URL('../../node_modules/tsx/dist/cli.mjs', import.meta.url));
  const script = `
    import(${JSON.stringify(mod)}).then(({ installProcessGuards }) => {
      installProcessGuards({ error: () => console.log('logged'), fatal: () => {} });
      void Promise.reject(new Error('stray'));
      setTimeout(() => console.log('alive'), 20);
    });
  `;
  const r = spawnSync(process.execPath, [tsx, '--eval', script], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /logged[\s\S]*alive/);
});
