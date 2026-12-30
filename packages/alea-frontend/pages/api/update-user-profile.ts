import { NextApiRequest, NextApiResponse } from 'next';
import {
  executeDontEndSet500OnError,
  getUserIdOrSetError,
  isFauIdmUser,
} from './comment-utils';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const userId = await getUserIdOrSetError(req, res);
  if (!userId) return;

  // The email is not editable here: it belongs to keycloak (see keycloak-provision.ts).
  const { firstName, lastName, studyProgram, semester, languages } = req.body;

  if (!firstName && !lastName && !studyProgram && !semester && !languages) {
    return res.status(400).json({ error: 'At least one field must be provided' });
  }

  // FAU users' names come from FAU IdM and stay as they are.
  const namesLocked = await isFauIdmUser(req);
  const columns = {
    ...(namesLocked ? {} : { firstName, lastName }),
    studyProgram: studyProgram ?? null,
    semester: semester ?? null,
    languages: languages ?? null,
  };

  const result = await executeDontEndSet500OnError(
    `UPDATE userInfo SET ${Object.keys(columns)
      .map((c) => `${c} = ?`)
      .join(', ')} WHERE userId = ?`,
    [...Object.values(columns), userId],
    res
  );
  if (!result) return;

  res.status(200).json({ message: 'User profile updated successfully' });
}
