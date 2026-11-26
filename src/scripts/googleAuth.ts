// `pnpm google:auth` — one-time flow to mint a Google refresh token (as the owner) for the
// read-only Calendar/Gmail/Drive scopes. Prereq: create a Google Cloud "Desktop app" OAuth
// client, enable the Calendar/Gmail/Drive APIs, and put GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET
// in .env. Then run this, open the printed URL, approve, and copy the refresh token into .env.
import 'dotenv/config';
import { createServer } from 'node:http';
import { DEFAULT_REDIRECT_URI, GOOGLE_SCOPES, makeOAuthClient } from '../google/auth.js';

const clientId = process.env.GOOGLE_CLIENT_ID;
const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  console.error(
    'Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env first (from your Google Cloud OAuth "Desktop app" client).',
  );
  process.exit(1);
}

const PORT = 4571;
const client = makeOAuthClient({ clientId, clientSecret });
const authUrl = client.generateAuthUrl({
  access_type: 'offline',
  prompt: 'consent', // force a refresh_token even if previously granted
  scope: [...GOOGLE_SCOPES],
});

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '', `http://localhost:${PORT}`);
  if (!url.pathname.startsWith('/callback')) {
    res.writeHead(404);
    res.end();
    return;
  }
  const code = url.searchParams.get('code');
  if (!code) {
    res.writeHead(400);
    res.end('missing ?code');
    return;
  }
  client
    .getToken(code)
    .then(({ tokens }) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('Foundry Bot: Google authorized. You can close this tab.');
      if (tokens.refresh_token) {
        console.log('\n✅ Add this to .env:\n');
        console.log(`GOOGLE_REFRESH_TOKEN=${tokens.refresh_token}\n`);
        server.close();
        process.exit(0);
      } else {
        console.error(
          '\nNo refresh_token returned. Revoke prior access at https://myaccount.google.com/permissions and re-run.',
        );
        server.close();
        process.exit(1);
      }
    })
    .catch((e: unknown) => {
      res.writeHead(500);
      res.end('token exchange failed');
      console.error('token exchange failed:', e instanceof Error ? e.message : String(e));
      server.close();
      process.exit(1);
    });
});

server.listen(PORT, () => {
  console.log('1) Open this URL and approve access:\n');
  console.log(authUrl);
  console.log(`\n2) Waiting for the redirect on ${DEFAULT_REDIRECT_URI} ...`);
});
