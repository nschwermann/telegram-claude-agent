#!/usr/bin/env node
// `foundry-tg <command> [--flags]` — the Telegram CLI the engine drives via the
// `telegram` skill. Prints exactly one line of JSON to STDOUT (the result); all logs go
// to STDERR so they never corrupt the engine-parsed output.
import { childLogger } from '../logger.js';
import { downloadFile } from './commands/downloadFile.js';
import { getNewMessages } from './commands/getNewMessages.js';
import { readFile } from './commands/readFile.js';
import { sendAnimation } from './commands/sendAnimation.js';
import { sendMessage } from './commands/sendMessage.js';
import { errMsg, makeCtx, type Ctx, type Flags } from './context.js';

const log = childLogger('skill');

const COMMANDS = [
  'get-new-messages',
  'read-file',
  'download-file',
  'send-message',
  'send-animation',
] as const;

function parseFlags(argv: string[]): Flags {
  const flags: Flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined || !arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i++;
    }
  }
  return flags;
}

async function dispatch(command: string | undefined, flags: Flags, ctx: Ctx): Promise<unknown> {
  switch (command) {
    case 'get-new-messages':
      return getNewMessages(flags, ctx);
    case 'read-file':
      return readFile(flags, ctx);
    case 'download-file':
      return downloadFile(flags, ctx);
    case 'send-message':
      return sendMessage(flags, ctx);
    case 'send-animation':
      return sendAnimation(flags, ctx);
    default:
      throw new Error(`unknown command: ${command ?? '(none)'}; expected one of ${COMMANDS.join(', ')}`);
  }
}

function emit(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const flags = parseFlags(rest);

  const ctx = makeCtx();
  let exitCode = 0;
  try {
    emit(await dispatch(command, flags, ctx));
  } catch (err) {
    exitCode = 1;
    log.error({ err: errMsg(err), command }, 'skill command failed');
    emit({ ok: false, error: errMsg(err) });
  } finally {
    ctx.db.close();
  }
  process.exit(exitCode);
}

void main();
