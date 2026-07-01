// `pnpm chat-id` — discover the chat id(s) the bot can see. Add the bot to the group,
// send a message there, then run this. Non-destructive: it polls getUpdates without
// confirming an offset, so it won't steal updates from the listener. Do NOT run while
// the listener is already polling (only one getUpdates consumer at a time).
import 'dotenv/config';
import { makeApi } from '../telegram/client.js';

const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) {
  console.error('Set TELEGRAM_BOT_TOKEN in .env first.');
  process.exit(1);
}

const api = makeApi(token);
const updates = await api.getUpdates({ timeout: 0, allowed_updates: ['message'] });

if (updates.length === 0) {
  console.log(
    'No recent messages. Add the bot to the group, send a message in it, then re-run `pnpm chat-id`.',
  );
  process.exit(0);
}

const chats = new Map<number, string>();
for (const u of updates) {
  const c = u.message?.chat;
  if (!c) continue;
  const name =
    'title' in c && c.title
      ? c.title
      : 'username' in c && c.username
        ? `@${c.username}`
        : '(private)';
  chats.set(c.id, `${c.type} — ${name}`);
}

console.log('Chats the bot can currently see:\n');
for (const [id, label] of chats) {
  console.log(`  ${id}   ${label}`);
}
console.log('\nPut the group id (a negative number) into TELEGRAM_CHAT_ID in .env');
