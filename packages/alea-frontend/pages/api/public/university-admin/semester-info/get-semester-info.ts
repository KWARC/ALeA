import { NextApiRequest, NextApiResponse } from 'next';
import { executeQuery, checkIfGetOrSetError } from '../../../comment-utils';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!checkIfGetOrSetError(req, res)) return;

  const { universityId, instanceId } = req.query;

  const data = (await executeQuery(
    `
    SELECT semesterStart, semesterEnd, lectureStartDate, lectureEndDate
    FROM semesterInfo
    WHERE universityId = ? AND instanceId = ?
    `,
    [universityId, instanceId]
  )) as any[] | { error: any };

  if ('error' in data) {
    return res.status(500).end('Database error');
  }

  res.status(200).send({ semesterInfo: data });
}
