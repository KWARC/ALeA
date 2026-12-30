import { NextApiRequest, NextApiResponse } from 'next';
import { requireCurrentUserIsAclUpdater } from '../acl-utils/acl-common-utils';
import {
  checkIfGetOrSetError,
  executeAndEndSet500OnError,
} from '../comment-utils';
import { getPeople } from '../person-utils';
import { ACLMembership } from './acl-membership';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!checkIfGetOrSetError(req, res)) return;
  const id = req.query.id as string;
  if (!id) return res.status(422).send(`Missing param id.`);
  if (!(await requireCurrentUserIsAclUpdater(id, req, res))) return;
  const acls: any[] = await executeAndEndSet500OnError(
    `SELECT id FROM AccessControlList where id = ?`,
    [id],
    res
  );
  if (!acls?.[0]) return res.status(404).send(`No ACL with id [${id}].`);

  const members: ACLMembership[] = await executeAndEndSet500OnError(
    'SELECT memberUserId FROM ACLMembership WHERE parentACLId = ? AND memberUserId IS NOT NULL',
    [id],
    res
  );
  const directMembers = members.map((m) => m.memberUserId).filter((u) => u);
  if (directMembers.length === 0) {
    return res.status(200).send([]);
  }
  const people = await getPeople(directMembers);
  const result = directMembers.map((userId) => {
    const person = people.get(userId);
    return { userId, fullName: person?.fullName ?? '', email: person?.email ?? '' };
  });
  res.status(200).send(result);
}
