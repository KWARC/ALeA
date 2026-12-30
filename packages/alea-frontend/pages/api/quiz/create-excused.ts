import { Action, ResourceName } from '@alea/utils';
import { getCurrentTermForCourseId } from '../public/get-current-term';
import { NextApiRequest, NextApiResponse } from 'next';
import { getUserIdIfAuthorizedOrSetError } from '../access-control/resource-utils';
import { checkIfPostOrSetError, executeAndEndSet500OnError } from '../comment-utils';
import { findByEmail } from '../person-utils';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!checkIfPostOrSetError(req, res)) return;
  const { quizId, email, courseId, institutionId } = req.body;
  let courseInstance = req.body.courseInstance as string;
  if (!courseInstance) courseInstance = await getCurrentTermForCourseId(courseId);
  if (!quizId || !email || !courseId || !courseInstance) {
    return res
      .status(422)
      .send('Missing required fields: quizId, email, courseId, or courseInstance.');
  }
  const instructorId = await getUserIdIfAuthorizedOrSetError(
    req,
    res,
    ResourceName.COURSE_QUIZ,
    Action.MUTATE,
    { courseId, instanceId: courseInstance }
  );
  if (!instructorId) return;
  // An id typed by hand could be an old one, which would excuse nobody.
  const userId = (await findByEmail(String(email)))?.userId;
  if (!userId) return res.status(404).send('No account with this email.');

  const checkQuery = 'SELECT 1 FROM excused WHERE userId = ? AND quizId = ? LIMIT 1';
  const checkResult = await executeAndEndSet500OnError(checkQuery, [userId, quizId], res);
  if (!checkResult) return res.status(500).send('Failed to check existing excused entries.');
  if (Array.isArray(checkResult) && checkResult.length > 0) {
    return res.status(409).send('Student is already excused for this quiz.');
  }

  const query =
    'INSERT INTO excused (userId, quizId, courseId, courseInstance, institutionId) VALUES (?, ?, ?, ?, ?)';
  const result = await executeAndEndSet500OnError(
    query,
    [userId, quizId, courseId, courseInstance, institutionId],
    res
  );
  if (!result) return;
  res.status(200).end();
}
