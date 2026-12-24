import { Action, ResourceName } from '@alea/utils';
import { NextApiRequest, NextApiResponse } from 'next';
import { getUserIdIfAuthorizedOrSetError } from '../access-control/resource-utils';
import {
  checkIfPostOrSetError,
  executeAndEndSet500OnError,
  executeDontEndSet500OnError,
  isFauIdmUser,
} from '../comment-utils';

export async function checkIfUserExistsOnJPOrSet500OnError(userId: string, req: NextApiRequest, res) {
  let tableToCheck;
  if (await isFauIdmUser(req)) {
    tableToCheck = 'studentProfile';
  } else {
    tableToCheck = 'recruiterProfile';
  }
  const query = `
    SELECT userId
    FROM ${tableToCheck}
    WHERE userId = ?
  `;
  const results: any[] = await executeDontEndSet500OnError(query, [userId], res);
  return results && results.length > 0;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!checkIfPostOrSetError(req, res)) return;
  const { name, email, position, mobile, altMobile, organizationId, about, socialLinks } = req.body;
  const userId = await getUserIdIfAuthorizedOrSetError(
    req,
    res,
    ResourceName.JOB_PORTAL_ORG,
    Action.MANAGE_JOB_POSTS,
    { orgId: organizationId }
  );
  if (!userId) return;
  const userExists = await checkIfUserExistsOnJPOrSet500OnError(userId, req, res);
  if (!userExists) return;
  const result = await executeAndEndSet500OnError(
    `UPDATE recruiterProfile 
     SET name = ?, email = ?, position = ?, mobile = ?, altMobile = ?,organizationId=?,about=?,socialLinks=?
     WHERE userId = ?`,
    [name, email, position, mobile, altMobile, organizationId, about, socialLinks, userId],
    res
  );
  if (!result) return;
  res.status(200).end();
}
