import { expect, it, vi } from 'vitest';
import { authorizeBrave } from '../extensions/chrome/brave';
import { scope } from '../packages/sync-core/drive';

const id = 'a'.repeat(32);
const redirect = 'https://' + id + '.chromiumapp.org/';
const client = '123456-lab.apps.googleusercontent.com';
function signIn(change: (url: URL) => void = () => {}) {
  const identity = {
    getRedirectURL: () => redirect,
    launchWebAuthFlow: vi.fn(async ({ url }: { url: string; interactive: boolean }) => {
      const target = new URL(url);
      const params = target.searchParams;
      const result = new URL(redirect);
      result.hash = new URLSearchParams({
        state: params.get('state')!, scope, access_token: 'sample-token', token_type: 'Bearer',
      }).toString();
      change(result);
      return result.href;
    }),
  };
  return { identity, run: () => authorizeBrave(identity, id, client) };
}

it('opens the Google account picker with fresh state and only app data access', async () => {
  const { identity, run } = signIn();
  expect(await run()).toBe('sample-token');
  await run();
  const states = identity.launchWebAuthFlow.mock.calls.map(([options]) => {
    const u = new URL(options.url);
    expect(options.interactive).toBe(true);
    expect(u.origin + u.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(u.searchParams)).toEqual({
      client_id: client, scope, prompt: 'select_account', redirect_uri: redirect,
      response_type: 'token', state: expect.any(String),
    });
    return u.searchParams.get('state');
  });
  expect(states[0]).toBeTruthy();
  expect(states[0]).not.toBe(states[1]);
});

it('rejects an unexpected extension redirect before opening any prompt', async () => {
  const { identity } = signIn();
  await expect(authorizeBrave(identity, 'other', client)).rejects.toThrow('Unexpected extension redirect');
  expect(identity.launchWebAuthFlow).not.toHaveBeenCalled();
});

it('rejects wrong origin, path, state, permission and duplicate tokens', async () => {
  const mutations: ((url: URL) => void)[] = [
    u => { u.host = 'other.example'; },
    u => { u.pathname = '/wrong'; },
    u => { u.hash = u.hash.replace('state=', 'state=other'); },
    u => { u.hash += '&state=repeated'; },
    u => { u.hash += '&access_token=extra'; },
    u => { u.hash += '&token_type=Bearer'; },
    u => { u.hash = u.hash.replace('sample-token', 'bad%0Atoken'); },
    u => { u.hash = u.hash.replace('appdata', 'file'); },
    u => { u.hash += '&error=access_denied'; },
  ];
  for (const change of mutations) await expect(signIn(change).run()).rejects.toThrow();
});

it('keeps callback details out of errors when sign-in fails', async () => {
  const { identity, run } = signIn();
  identity.launchWebAuthFlow.mockRejectedValueOnce(Error('private callback'));
  await expect(run()).rejects.toThrow(/^Google sign-in did not finish/);
});

it('requests a noninteractive grant with no consent UI for background sync', async () => {
  const { identity } = signIn();
  await expect(authorizeBrave(identity, id, client, false, true)).resolves.toBe('sample-token');
  const opts = identity.launchWebAuthFlow.mock.calls[0][0];
  expect(opts.interactive).toBe(false);
  expect(new URL(opts.url).searchParams.get('prompt')).toBe('none');
  const denied = signIn(url => { url.hash = 'error=login_required'; });
  await expect(authorizeBrave(denied.identity, id, client, false, true)).rejects.toThrow();
  expect(denied.identity.launchWebAuthFlow).toHaveBeenCalledTimes(1);
});

it('blocks a valid browser redirect for the wrong production item before opening consent', async () => {
  const { identity } = signIn();
  await expect(authorizeBrave(identity, id, client, false, true, 'https://other.chromiumapp.org/')).rejects.toThrow();
  identity.getRedirectURL = () => 'https://other.extensions.allizom.org/';
  await expect(authorizeBrave(identity, id, client, true, true, 'https://expected.extensions.allizom.org/')).rejects.toThrow();
  expect(identity.launchWebAuthFlow).not.toHaveBeenCalled();
});
