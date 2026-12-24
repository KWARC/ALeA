import { NextApiRequest, NextApiResponse } from 'next';
import { getCacheKey, requireCurrentUserIsAclUpdater } from '../acl-utils/acl-common-utils';
import { checkIfGetOrSetError } from '../comment-utils';
import { getPeople } from '../person-utils';
import { CACHE_STORE } from '../acl-utils/cache-store';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!checkIfGetOrSetError(req, res)) return;
  const aclId = req.query.id as string;
  if (!aclId) return res.status(422).send(`Missing param id.`);
  if (!(await requireCurrentUserIsAclUpdater(aclId, req, res))) return;
  const members = await CACHE_STORE.getFromSet(getCacheKey(aclId));

  if (!members || members.length === 0) {
    return res.status(200).send([]);
  }

  const people = await getPeople(members.map(String));
  res.status(200).send([...people.values()].map(({ userId, fullName, email }) => ({ userId, fullName, email })));
}
