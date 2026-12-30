/**
 * @jest-environment node
 */
import axios from 'axios';
import { getTokenToForward } from '../pages/api/comment-utils';
import handler from '../pages/api/public/lmp-redirect';

jest.mock('../pages/api/comment-utils', () => ({
  checkIfPostOrSetError: () => true,
  getTokenToForward: jest.fn(),
}));

const tokenToForward = getTokenToForward as jest.Mock;
let post: jest.SpyInstance;

async function call(server: 'lmp' | 'auth') {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  const body = { server, apiUrl: 'x', requestType: 'POST', defaultVal: 'nothing', data: {} };
  await handler({ method: 'POST', body } as any, res as any);
  return res.json.mock.calls[0][0];
}

beforeEach(() => {
  jest.restoreAllMocks();
  tokenToForward.mockReset().mockResolvedValue('the-token');
  post = jest.spyOn(axios, 'post').mockResolvedValue({ data: 'from LMP' });
});

test('the user token goes to LMP as a Bearer token', async () => {
  await expect(call('lmp')).resolves.toBe('from LMP');
  expect(post.mock.calls[0][2]).toEqual({ headers: { Authorization: 'Bearer the-token' } });
});

test('without a usable user nothing is sent', async () => {
  tokenToForward.mockResolvedValue(undefined);
  await expect(call('lmp')).resolves.toBe('nothing');
  expect(post).not.toHaveBeenCalled();
});

test('the old auth server never gets the token', async () => {
  await expect(call('auth')).resolves.toBe('nothing');
  expect(post).not.toHaveBeenCalled();
});
