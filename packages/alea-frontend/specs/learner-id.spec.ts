/**
 * @jest-environment node
 */
import axios from 'axios';
import { updateLearnerModel } from '../../../spec/src/lib/lmp';
import { publicRouteRequest } from '../../../spec/src/lib/public-route';

jest.mock('../../../spec/src/lib/public-route', () => ({ publicRouteRequest: jest.fn() }));

test('a self-assessment carries the Keycloak id as the learner', async () => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data: { userId: 'the-sub' } });
  await updateLearnerModel({ type: 'self-assessment', concept: 'c' } as any);
  expect((publicRouteRequest as jest.Mock).mock.calls[0][1].data).toMatchObject({
    apiUrl: 'lmp/input/events',
    data: { concept: 'c', learner: 'the-sub' },
  });
});
