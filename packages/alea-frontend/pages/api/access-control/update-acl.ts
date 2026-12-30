import { NextApiRequest, NextApiResponse } from 'next';
import {
  checkIfPostOrSetError,
  executeAndEndSet500OnError,
  executeTxnAndEndSet500OnError,
} from '../comment-utils';
import {
  isCurrentUserMemberOfAClupdater,
  validateMemberAndAclIds,
} from '../acl-utils/acl-common-utils';
import { recomputeMemberships } from './recompute-memberships';
import { unknownUserIds } from '../person-utils';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!checkIfPostOrSetError(req, res)) return;

  const { id, description, isOpen, memberUserIds, memberACLIds, updaterACLId } = req.body;
  if (!id || !updaterACLId || isOpen === null || isOpen === undefined) {
    return res.status(422).send('Missing required fields.');
  }
  if (!(await isCurrentUserMemberOfAClupdater(id,res, req))) return res.status(403).end();
  if (!(await validateMemberAndAclIds(memberUserIds, memberACLIds))) {
    return res.status(422).send('Invalid items');
  }
  // Only NEW members must have an account: older entries may not have one, and must not block an edit.
  const current = await executeAndEndSet500OnError<{ memberUserId: string | null }[]>(
    'SELECT memberUserId FROM ACLMembership WHERE parentACLId=?',
    [id],
    res
  );
  if (!current) return;
  const members = new Set(current.map((m) => m.memberUserId));
  if ((await unknownUserIds(memberUserIds.filter((m: string) => !members.has(m)))).length) {
    return res.status(422).send({ message: 'Some new members have no account.' });
  }
  const result = await executeTxnAndEndSet500OnError(
    res,
    'UPDATE AccessControlList SET description=?, updaterACLId=?, isOpen=? WHERE id=?',
    [description, updaterACLId, !!isOpen, id],
    'DELETE FROM ACLMembership WHERE parentACLId=?',
    [id]
  );
  if (!result) return;
  const numMembershipRows = memberUserIds.length + memberACLIds.length;
  if (numMembershipRows > 0) {
    const values = new Array(numMembershipRows).fill('(?, ?, ?)');
    const memberQueryParams = [];
    for (const userId of memberUserIds) memberQueryParams.push(id, null, userId);
    for (const aclId of memberACLIds) memberQueryParams.push(id, aclId, null);
    const memberQuery = `INSERT INTO ACLMembership (parentACLId, memberACLId, memberUserId) VALUES 
    ${values.join(', ')}`;
    const resp = await executeAndEndSet500OnError(memberQuery, memberQueryParams, res);
    if (!resp) return;
  }
  await recomputeMemberships();
  return res.status(204).end();
}
