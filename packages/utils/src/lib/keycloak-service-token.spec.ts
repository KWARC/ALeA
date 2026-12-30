/**
 * @jest-environment node
 */
import { serviceTokenProvider } from './keycloak-service-token';

let fetchMock: jest.SpyInstance;
const answer = (body: object) => ({ ok: true, json: async () => body }) as Response;
const provider = () => serviceTokenProvider('https://kc.example/realms/r', 'id', 'secret');

beforeEach(() => {
  jest.restoreAllMocks();
  fetchMock = jest.spyOn(global, 'fetch');
});

test('a token is reused until shortly before it expires', async () => {
  fetchMock.mockResolvedValue(answer({ access_token: 't', expires_in: 900 }));
  const getToken = provider();
  await getToken();
  await expect(getToken()).resolves.toBe('t');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test.each([{}, { access_token: '' }, { access_token: 7 }])('rejects %j', async (body) => {
  fetchMock.mockResolvedValue(answer(body));
  await expect(provider()()).rejects.toThrow('without an access token');
});

test.each([undefined, 'soon', 30])('expires_in %j: the token is not reused', async (expires_in) => {
  fetchMock.mockResolvedValue(answer({ access_token: 't', expires_in }));
  const getToken = provider();
  await getToken();
  await getToken();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
