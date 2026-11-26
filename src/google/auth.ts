// Google OAuth for the headless bot. Brokk authenticates AS the owner (a stored refresh
// token) with read-only scopes. To keep startup cheap, this module imports only the small
// google-auth-library; the heavy per-API clients (calendar/gmail/drive) are loaded LAZILY
// via dynamic import, so a calendar query never loads the gmail/drive libraries.
import { OAuth2Client } from 'google-auth-library';

export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/drive.readonly',
] as const;

/** Loopback redirect for the one-time auth flow (a "Desktop app" client accepts localhost). */
export const DEFAULT_REDIRECT_URI = 'http://localhost:4571/callback';

export interface OAuthOptions {
  clientId: string;
  clientSecret: string;
  refreshToken?: string;
  redirectUri?: string;
}

export function makeOAuthClient(opts: OAuthOptions): OAuth2Client {
  const client = new OAuth2Client({
    clientId: opts.clientId,
    clientSecret: opts.clientSecret,
    redirectUri: opts.redirectUri ?? DEFAULT_REDIRECT_URI,
  });
  if (opts.refreshToken) client.setCredentials({ refresh_token: opts.refreshToken });
  return client;
}

export interface GoogleEnv {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

/** Full Google env for the skill CLI (all required). Throws with guidance if missing. */
export function loadGoogleEnv(): GoogleEnv {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const refreshToken = process.env.GOOGLE_REFRESH_TOKEN;
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error(
      'Google not configured: set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN in .env (run `pnpm google:auth` to mint the refresh token).',
    );
  }
  return { clientId, clientSecret, refreshToken };
}

/** An authorized OAuth client from env — cheap (no API library loaded yet). */
export function authorizedOAuthClient(): OAuth2Client {
  return makeOAuthClient(loadGoogleEnv());
}

// --- Lazy per-API clients: each dynamic-imports ONLY its own package on first use. --------
//
// `auth as never`: our google-auth-library may differ by a patch version from the copy
// bundled inside each @googleapis/* package, which TypeScript treats as a nominally distinct
// (yet runtime-identical) OAuth2Client. The cast bridges that gap.

export async function calendarClient(auth: OAuth2Client) {
  const { calendar } = await import('@googleapis/calendar');
  return calendar({ version: 'v3', auth: auth as never });
}

export async function gmailClient(auth: OAuth2Client) {
  const { gmail } = await import('@googleapis/gmail');
  return gmail({ version: 'v1', auth: auth as never });
}

export async function driveClient(auth: OAuth2Client) {
  const { drive } = await import('@googleapis/drive');
  return drive({ version: 'v3', auth: auth as never });
}
