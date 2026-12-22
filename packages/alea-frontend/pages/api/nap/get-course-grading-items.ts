import { GetCourseGradingItemsResponse } from '@alea/spec';
import { Action, ResourceName } from '@alea/utils';
import { getCurrentTermForCourseId } from '../public/get-current-term';
import { NextApiRequest, NextApiResponse } from 'next';
import { isUserIdAuthorizedForAny } from '../access-control/resource-utils';
import {
  checkIfGetOrSetError,
  executeDontEndSet500OnError,
  getUserIdOrSetError,
} from '../comment-utils';
import { getGradingItemsOrSetError } from '../common-homework-utils';
import { getAllHomeworksOrSetError } from '../homework/get-homework-list';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!checkIfGetOrSetError(req, res)) return;
  const courseId = req.query.courseId as string;
  if (!courseId) return res.status(422).send('Missing params.');
  const instanceId =
    (req.query.courseInstance as string) ?? (await getCurrentTermForCourseId(courseId));
  const userId = await getUserIdOrSetError(req, res);
  if (!userId) return;
  const isInstructor = await isUserIdAuthorizedForAny(userId, [
    {
      name: ResourceName.COURSE_HOMEWORK,
      action: Action.INSTRUCTOR_GRADING,
      variables: { courseId: courseId, instanceId: instanceId },
    },
  ]);
  if (!isInstructor) {
    const isStudent = await isUserIdAuthorizedForAny(userId, [
      {
        name: ResourceName.COURSE_HOMEWORK,
        action: Action.TAKE,
        variables: {
          courseId,
          instanceId,
        },
      },
    ]);
    if (!isStudent) return res.status(403).end();
  }

  let homeworks = await getAllHomeworksOrSetError(courseId, instanceId, true, res);

  if (!homeworks) return res.status(404).end();

  const gradingItems = await getGradingItemsOrSetError(courseId, instanceId, !isInstructor, res);
  if (!gradingItems) return res.status(404).end();

  const knownIds = new Set(homeworks.map((h) => h.id));
  const missingIds = [
    ...new Set(
      gradingItems.map((g) => g.homeworkId).filter((id): id is number => id != null && id > 0 && !knownIds.has(id))
    ),
  ];
  if (missingIds.length) {
    const placeholders = missingIds.map(() => '?').join(',');
    const extra = await executeDontEndSet500OnError<typeof homeworks>(
      `SELECT id, title, givenTs, dueTs, feedbackReleaseTs, courseId, courseInstance, problems
       FROM homework WHERE id IN (${placeholders})`,
      missingIds,
      res
    );
    if (extra?.length) homeworks = [...homeworks, ...extra];
  }

  let studentDisplayNames: Record<string, string> | undefined;
  if (isInstructor && gradingItems.length) {
    const studentIds = [...new Set(gradingItems.map((g) => g.studentId))];
    const placeholders = studentIds.map(() => '?').join(',');
    const rows = await executeDontEndSet500OnError<
      { userId: string; firstName: string; lastName: string }[]
    >(
      `SELECT userId, firstName, lastName FROM userInfo WHERE userId IN (${placeholders})`,
      studentIds,
      res
    );
    if (rows?.length) {
      studentDisplayNames = Object.fromEntries(
        rows.map((r) => [r.userId, `${r.firstName ?? ''} ${r.lastName ?? ''}`.trim() || r.userId])
      );
    }
  }

  res.status(200).json({ homeworks, gradingItems, studentDisplayNames } as GetCourseGradingItemsResponse);
}