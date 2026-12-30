/**
 * @jest-environment node
 */
import axios from 'axios';
import { isLoggedInViaCookie } from '@alea/utils';
import { publicRouteRequest } from '../../../spec/src/lib/public-route';

jest.mock('@alea/utils', () => ({ isLoggedInViaCookie: jest.fn() }));

const loggedIn = isLoggedInViaCookie as jest.Mock;
let request: jest.SpyInstance;

const httpError = (status: number) =>
  Object.assign(new Error(`${status}`), { isAxiosError: true, response: { status } });
const urls = () => request.mock.calls.map(([config]) => config.url);

beforeEach(() => {
  jest.restoreAllMocks();
  request = jest.spyOn(axios, 'request').mockResolvedValue({ data: 'ok' });
});

test('anonymous visitors use the open address', async () => {
  loggedIn.mockReturnValue(false);
  await expect(publicRouteRequest('x')).resolves.toBe('ok');
  expect(urls()).toEqual(['/api-public/x']);
});

test('logged-in users use the address that carries their token', async () => {
  loggedIn.mockReturnValue(true);
  await publicRouteRequest('x', { method: 'POST', data: { a: 1 } });
  expect(request.mock.calls).toEqual([[{ method: 'POST', data: { a: 1 }, url: '/api/public/x' }]]);
});

test.each([401, 403])('falls back to the open address on %i', async (status) => {
  loggedIn.mockReturnValue(true);
  request.mockRejectedValueOnce(httpError(status));
  await expect(publicRouteRequest('x')).resolves.toBe('ok');
  expect(urls()).toEqual(['/api/public/x', '/api-public/x']);
});

test('other errors are not retried', async () => {
  loggedIn.mockReturnValue(true);
  request.mockRejectedValueOnce(httpError(404));
  await expect(publicRouteRequest('x')).rejects.toThrow('404');
  expect(urls()).toEqual(['/api/public/x']);
});
