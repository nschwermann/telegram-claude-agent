// Google OAuth for the headless bot. Brokk authenticates AS Nathan (a stored refresh
// token) with read-only scopes, so it sees exactly what Nathan can (Alex's shares included).
// The claude.ai connectors don't work headless — hence our own credential.
import { google } from 'googleapis';

export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/drive.readonly',
] as const;

/** Loopback redirect for the one-time auth flow. Register this in the OAuth client (a
 *  "Desktop app" client accepts localhost redirects). */
export const DEFAULT_REDIRECT_URI = 'http://localhost:4571/callback';

export interface OAuthOptions {
  clientId: string;
  clientSecret: string;
  refreshToken?: string;
  redirectUri?: string;
}

export function makeOAuthClient(opts: OAuthOptions) {
  const client = new google.auth.OAuth2(
    opts.clientId,
    opts.clientSecret,
    opts.redirectUri ?? DEFAULT_REDIRECT_URI,
  );
  if (opts.refreshToken) client.setCredentials({ refresh_token: opts.refreshToken });
  return client;
}

export type OAuthClient = ReturnType<typeof makeOAuthClient>;

export function makeGoogleClients(auth: OAuthClient) {
  return {
    calendar: google.calendar({ version: 'v3', auth }),
    gmail: google.gmail({ version: 'v1', auth }),
    drive: google.drive({ version: 'v3', auth }),
  };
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

/** An authorized client set from env, ready for the skill commands. */
export function authorizedClients() {
  const env = loadGoogleEnv();
  const auth = makeOAuthClient(env);
  return makeGoogleClients(auth);
}
