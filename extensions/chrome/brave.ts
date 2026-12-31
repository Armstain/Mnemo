import { scope } from '../../packages/sync-core/drive';

type WebIdentity = {
  getRedirectURL(): string;
  launchWebAuthFlow(options: { url: string; interactive: boolean; abortOnLoadForNonInteractive?: boolean; timeoutMsForNonInteractive?: number }): Promise<string | undefined>;
};

// Browser-only development clients use this flow with a registered redirect.
// The identity API intercepts the callback. Never forward its URL to the UI.
export async function authorizeBrave(identity: WebIdentity, extensionId: string, client: string, firefox = false, silent = false, expected = '') {
  const redirect = identity.getRedirectURL();
  const allowed = firefox
    ? /^https:\/\/[a-z0-9-]+\.extensions\.allizom\.org\/$/.test(redirect)
    : redirect === 'https://' + extensionId + '.chromiumapp.org/';
  if (!allowed || (expected && redirect !== expected)) {
    throw Error('Unexpected extension redirect. Check the installed extension ID.');
  }
  const state = crypto.randomUUID();
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: client, redirect_uri: redirect, response_type: 'token',
    scope, state, prompt: silent ? 'none' : 'select_account',
  }).toString();

  let response: URL;
  try {
    const result = await identity.launchWebAuthFlow({
      url: url.href, interactive: !silent,
      ...(silent && !firefox ? { abortOnLoadForNonInteractive: false, timeoutMsForNonInteractive: 12000 } : {}),
    });
    response = new URL(result ?? '');
  } catch {
    throw Error('Google sign-in did not finish. Check the Web client, redirect URI and test account, then retry.');
  }
  const fields = new URLSearchParams(response.hash.slice(1));
  response.hash = '';
  if (response.href !== redirect || fields.getAll('state').length !== 1 || fields.get('state') !== state) {
    throw Error('Unable to verify the Google sign-in response. Start again.');
  }
  if (fields.has('error')) throw Error('Google did not grant access. Check the test account and consent.');
  const token = fields.get('access_token');
  if (!token || !/^[!-~]+$/.test(token) || fields.getAll('access_token').length !== 1 ||
      fields.getAll('token_type').length !== 1 ||
      fields.get('token_type')?.toLowerCase() !== 'bearer' ||
      fields.getAll('scope').length !== 1 || fields.get('scope') !== scope) {
    throw Error('Expected permission for Drive app data only. Check your Google authorization.');
  }
  return token;
}
