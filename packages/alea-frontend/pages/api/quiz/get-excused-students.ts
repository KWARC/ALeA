import { Action, ResourceName } from '@alea/utils';
import { NextApiRequest, NextApiResponse } from 'next';
import { getUserIdIfAuthorizedOrSetError } from '../access-control/resource-utils';
import { executeAndEndSet500OnError } from '../comment-utils';
import { getPeople } from '../person-utils';
import { getCurrentTermForCourseId } from '../public/get-current-term';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).send('Method Not Allowed');
  }

  const quizId = req.query.quizId as string;
  const courseId = req.query.courseId as string;
  let courseInstance = req.query.courseInstance as string;
  if (!courseInstance) courseInstance = await getCurrentTermForCourseId(courseId);

  if (!quizId || !courseId || !courseInstance) {
    return res.status(422).send('Missing required fields: quizId, courseId, or courseInstance.');
  }
  const instructorId = await getUserIdIfAuthorizedOrSetError(
    req,
    res,
    ResourceName.COURSE_QUIZ,
    Action.MUTATE,
    { courseId, instanceId: courseInstance }
  );
  if (!instructorId) return;

  const query = `SELECT userId FROM excused WHERE quizId = ? AND courseId = ? AND courseInstance = ?`;
  const result = await executeAndEndSet500OnError<{ userId: string }[]>(
    query,
    [quizId, courseId, courseInstance],
    res
  );
  if (!result) return;
  const people = await getPeople(result.map((r) => r.userId));
  return res.status(200).json(
    result.map(({ userId }) => {
      const person = people.get(userId);
      return { userId, fullName: person?.fullName ?? '', email: person?.email ?? '' };
    })
  );
}
