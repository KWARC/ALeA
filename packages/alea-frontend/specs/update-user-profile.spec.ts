/**
 * @jest-environment node
 */
import { NextApiRequest, NextApiResponse } from 'next';
import { createMocks } from 'node-mocks-http';
import handler from '../pages/api/update-user-profile';
import { executeDontEndSet500OnError, isFauIdmUser } from '../pages/api/comment-utils';

jest.mock('../pages/api/comment-utils', () => ({
  executeDontEndSet500OnError: jest.fn(async () => ({ affectedRows: 1 })),
  getUserIdOrSetError: jest.fn(async () => 'u1'),
  isFauIdmUser: jest.fn(),
}));

const query = executeDontEndSet500OnError as jest.Mock;
const body = { firstName: 'A', lastName: 'B', email: 'other@example.com', semester: 'SS25' };

async function update(isFau: boolean) {
  (isFauIdmUser as jest.Mock).mockResolvedValue(isFau);
  query.mockClear();
  const { req, res } = createMocks<NextApiRequest, NextApiResponse>({ method: 'POST', body });
  await handler(req, res);
  expect(res._getStatusCode()).toBe(200);
  expect(query).toHaveBeenCalledTimes(1);
  const [sql, values] = query.mock.calls[0];
  return { sql, values };
}

test('FAU users cannot change their name or email', async () => {
  const { sql, values } = await update(true);
  expect(sql).not.toMatch(/firstName|lastName|email/);
  expect(values).toEqual([null, 'SS25', null, 'u1']);
});

test('others can change their name, not their email', async () => {
  const { sql, values } = await update(false);
  expect(sql).toMatch(/firstName = \?, lastName = \?/);
  expect(sql).not.toMatch(/email/);
  expect(values).toEqual(['A', 'B', null, 'SS25', null, 'u1']);
});
