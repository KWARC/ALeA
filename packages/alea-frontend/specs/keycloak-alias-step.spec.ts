/**
 * @jest-environment node
 */
import { aliasStep } from '../pages/api/keycloak-alias-step';

let fetchMock: jest.SpyInstance;
let lmpStatus: number;

beforeAll(() => {
  process.env.KEYCLOAK_ISSUER = 'https://kc.example/realms/r';
  process.env.ALEA_BACKEND_CLIENT_SECRET = 'secret';
  process.env.NEXT_PUBLIC_LMP_URL = 'https://lmp.example';
  delete process.env.KEYCLOAK_SKIP_SET_ALIAS;
});

beforeEach(() => {
  jest.restoreAllMocks();
  lmpStatus = 200;
  fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async (url) =>
    String(url).endsWith('/token')
      ? new Response(JSON.stringify({ access_token: 'service-token', expires_in: 900 }))
      : new Response('', { status: lmpStatus })
  );
});

test('sends both ids with the service token', async () => {
  await expect(aliasStep.setAlias('old', 'new')).resolves.toBe('ok');
  const [url, init] = fetchMock.mock.calls.at(-1);
  expect(String(url)).toBe('https://lmp.example/lmp/set-mapping');
  expect(init.headers.Authorization).toBe('Bearer service-token');
  expect(JSON.parse(init.body)).toEqual({ oldId: 'old', newId: 'new' });
});

test.each([400, 409])('HTTP %i is a conflict', async (status) => {
  lmpStatus = status;
  await expect(aliasStep.setAlias('old', 'new')).resolves.toBe('conflict');
});

test.each([401, 403, 404, 429, 500, 503])('HTTP %i is retried later', async (status) => {
  lmpStatus = status;
  await expect(aliasStep.setAlias('old', 'new')).rejects.toThrow(`HTTP ${status}`);
});
