import { Action, LectureEntry } from '@alea/utils';
import ical, { ICalEventData } from 'ical-generator';
import { NextApiRequest, NextApiResponse } from 'next';
import { checkIfGetOrSetError, executeQuery } from '../../comment-utils';
import { getAllCoursesFromDb } from '../get-all-courses';
import { getCoverageData } from '../get-coverage-timeline';
import {
  filterNamedInstructorResources,
  getAuthorizedCourseResources,
} from '../../get-resources-for-user';
interface SemesterInfo {
  semesterStart: string;
  semesterEnd: string;
  lectureStartDate: string;
  lectureEndDate: string;
  holidays: string;
}

function parseDateDDMMYYYY(dateStr: string): Date {
  const [dayStr, monthStr, yearStr] = (dateStr || '').split('/');
  const day = Number(dayStr);
  const month = Number(monthStr);
  const year = Number(yearStr);
  return new Date(year, month - 1, day);
}

export async function getSemesterInfoFromDb(
  universityId: string,
  instanceId: string
): Promise<SemesterInfo | null> {
  try {
    const result = await executeQuery<SemesterInfo[]>(
      `SELECT semesterStart, semesterEnd, lectureStartDate, lectureEndDate, holidays
       FROM semesterInfo
       WHERE universityId = ? AND instanceId = ?`,
      [universityId, instanceId]
    );
    if ('error' in result) {
      console.error('Database error fetching semester info:', result.error);
      return null;
    }
    return result.length > 0 ? result[0] : null;
  } catch (error) {
    console.error('Error fetching semester info from database:', error);
    return null;
  }
}

function generateCalendarEvents(
  coverageData: Record<string, LectureEntry[]>,
  accessibleCourseIds: Set<string>
): ICalEventData[] {
  const events: ICalEventData[] = [];
  for (const [courseId, entries] of Object.entries(coverageData)) {
    if (!accessibleCourseIds.has(courseId)) {
      continue;
    }

    for (const entry of entries) {
      const type = (entry as any).type || 'Lecture';
      const lectureInfo = entry.isQuizScheduled ? `📝 ${type} and Quiz` : `📚 ${type}`;
      const location = entry.venue || undefined;
      const summary = `${courseId} - ${lectureInfo}`;
      let description = `Course: ${courseId}\n${lectureInfo}`;
      if (location) description += `\nLocation: ${location}`;
      if (entry.comments) description += `\nComments: ${entry.comments}`;
      if (entry.lectureEndTimestamp_ms) {
        events.push({
          start: new Date(entry.timestamp_ms),
          end: new Date(entry.lectureEndTimestamp_ms),
          summary,
          description,
          location,
        });
      } else {
        const start = new Date(entry.timestamp_ms);
        start.setHours(0, 0, 0, 0);
        events.push({
          start,
          allDay: true,
          summary,
          description,
          location,
        });
      }
    }
  }
  return events;
}

async function generateSemesterAndHolidayEvents(
  universityId: string,
  instanceId: string
): Promise<ICalEventData[]> {
  const events: ICalEventData[] = [];
  const semesterInfo = await getSemesterInfoFromDb(universityId, instanceId);
  if (!semesterInfo) {
    console.log(
      'No semester info found in database for universityId:',
      universityId,
      'instanceId:',
      instanceId
    );
    return events;
  }
  events.push({
    start: new Date(semesterInfo.semesterStart),
    allDay: true,
    summary: `Semester Start : ${instanceId}`,
    description: `Start of ${instanceId}`,
  });
  events.push({
    start: new Date(semesterInfo.semesterEnd),
    allDay: true,
    summary: `Semester End : ${instanceId}`,
    description: `End of ${instanceId}`,
  });
  events.push({
    start: new Date(semesterInfo.lectureStartDate),
    allDay: true,
    summary: `Lecture Period Start for Semester : ${instanceId}`,
    description: `Start of lectures for ${instanceId}`,
  });
  events.push({
    start: new Date(semesterInfo.lectureEndDate),
    allDay: true,
    summary: `Lecture Period End for Semester : ${instanceId}`,
    description: `End of lectures for ${instanceId}`,
  });

  try {
    const parsed = semesterInfo.holidays;
    const holidaysArray: { date: string; name: string }[] = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as any)?.holidays)
      ? (parsed as any).holidays
      : [];

    holidaysArray.forEach((holiday) => {
      const date = parseDateDDMMYYYY(holiday.date);
      if (isNaN(date.getTime())) return;
      events.push({
        start: date,
        allDay: true,
        summary: `Holiday: ${holiday.name}`,
        description: `${holiday.name}`,
      });
    });
  } catch (error) {
    console.error('Error parsing holidays from database:', error);
  }
  return events;
}

async function getUserEvents(
  userId: string
): Promise<{ events: ICalEventData[]; universityId?: string; instanceIds: string[] }> {
  const resourceAndActions = await getAuthorizedCourseResources(userId, true);

  const resourceAccessToInstructor = resourceAndActions
    .map((item) => ({
      ...item,
      actions: item.actions.filter((action) => action !== Action.TAKE),
    }))
    .filter((resource) => resource.actions.length > 0);
  const namedInstructorResources = await filterNamedInstructorResources(
    userId,
    resourceAccessToInstructor
  );
  const isInstructor = namedInstructorResources.length > 0;

  const accessibleResources = isInstructor
    ? namedInstructorResources
    : resourceAndActions.filter((resource: any) => resource.actions.includes(Action.TAKE));

  const accessibleCourseIds = new Set(
    accessibleResources.map((resource: any) => resource.courseId)
  );
  const instanceIds = Array.from(
    new Set(accessibleResources.map((resource: any) => resource.instanceId))
  );
  const events = instanceIds.flatMap((instanceId) => {
    const courseIdsForInstance = new Set(
      accessibleResources
        .filter((resource: any) => resource.instanceId === instanceId)
        .map((resource: any) => resource.courseId)
    );
    const coverageData = getCoverageData(instanceId);
    const coverageLecturesByCourseId: Record<string, LectureEntry[]> = Object.fromEntries(
      Object.entries(coverageData).map(([courseId, courseData]) => [
        courseId,
        courseData?.lectures ?? [],
      ])
    );
    return generateCalendarEvents(coverageLecturesByCourseId, courseIdsForInstance);
  });

  // Get universityId from the first accessible course
  let universityId: string | undefined;

  if (accessibleCourseIds.size > 0) {
    const firstCourseId = Array.from(accessibleCourseIds)[0];
    try {
      const courses = await getAllCoursesFromDb();
      const courseInfo = courses[firstCourseId] ?? courses[firstCourseId.toLowerCase()];
      if (courseInfo?.universityId) {
        universityId = courseInfo.universityId;
      }
    } catch (error) {
      console.error('Error getting course info for universityId:', error);
    }
  }
  return { events, universityId, instanceIds };
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (!checkIfGetOrSetError(req, res)) return;

  const { calendarSecret } = req.query;
  const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  if (typeof calendarSecret !== 'string' || !uuidV4.test(calendarSecret)) {
    return res.status(404).send('Calendar not found');
  }

  try {
    const rows = await executeQuery<{ userId: string }[]>(
      'SELECT userId FROM userInfo WHERE calendarSecret = ?',
      [calendarSecret]
    );
    if ('error' in rows) throw rows.error;
    if (!rows.length) return res.status(404).send('Calendar not found');

    const { userId } = rows[0];
    const calendar = ical({
      name: 'ALeA Personal Calendar',
      timezone: 'Europe/Berlin',
    });

    const { events, universityId, instanceIds } = await getUserEvents(userId);

    const semesterAndHolidayEvents =
      universityId && instanceIds.length
        ? (
            await Promise.all(
              instanceIds.map((instanceId) =>
                generateSemesterAndHolidayEvents(universityId, instanceId)
              )
            )
          ).flat()
        : [];

    [...events, ...semesterAndHolidayEvents].forEach((event) => {
      calendar.createEvent(event);
    });

    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    return res.status(200).send(calendar.toString());
  } catch {
    console.error('Could not generate personal calendar feed');
    return res.status(500).send('Could not generate personal calendar feed');
  }
}
