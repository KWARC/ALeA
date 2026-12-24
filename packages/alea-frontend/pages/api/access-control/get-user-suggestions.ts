import { NextApiRequest, NextApiResponse } from 'next';
import { isMemberOfAcl } from '../acl-utils/acl-common-utils';
import { checkIfGetOrSetError, getUserIdOrSetError } from '../comment-utils';
import { findByEmail, isUpdaterOfAnyAcl, searchPeople } from '../person-utils';

/**
 * Sys-admins search by part of a name or email. Other ACL updaters (which includes job portal recruiters) must give
 * the exact email, so that they cannot browse other people.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    if (!checkIfGetOrSetError(req, res)) return;
    const userId = await getUserIdOrSetError(req, res);
    if (!userId) return;
    const { q } = req.query;
    if (!q || typeof q !== 'string') {
      return res.status(422).send("Missing or invalid query parameter 'q'.");
    }
    const isSysAdmin = await isMemberOfAcl('sys-admin', userId);
    if (!isSysAdmin && !(await isUpdaterOfAnyAcl(userId))) return res.status(403).end();

    const exact = isSysAdmin ? undefined : await findByEmail(q);
    const people = isSysAdmin ? await searchPeople(q) : exact ? [exact] : [];
    res.status(200).json(people.map(({ userId, fullName, email }) => ({ userId, fullName, email })));
  } catch (error) {
    console.error('Error fetching autocomplete users:', error);
    res.status(500).send('Internal server error.');
  }
}
