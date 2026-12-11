import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export type SyncStatus = 'pending' | 'failed' | 'completed';
export type QuizTracking = {
  quizId: string;
  title: string;
  status: SyncStatus;
  expectedEvents: number;
  eventStatus: Record<string, Record<string, SyncStatus>>;
  createdAt: string;
  lastUpdateAt: string;
};

const statuses: SyncStatus[] = ['pending', 'failed', 'completed'];

export function countEventStatuses(eventStatus: QuizTracking['eventStatus']) {
  const counts = { pending: 0, failed: 0, completed: 0 };
  for (const events of Object.values(eventStatus)) {
    if (!events || typeof events !== 'object' || Array.isArray(events)) {
      throw new Error('Invalid student event map');
    }
    for (const status of Object.values(events)) {
      if (!statuses.includes(status)) throw new Error('Invalid quiz event status');
      counts[status]++;
    }
  }
  return counts;
}

export function quizLmpTrackingFiles(directory: string) {
  function filePath(quizId: string) {
    if (!/^quiz-[a-z\d_-]+$/i.test(quizId)) throw new Error('Invalid quiz ID');
    return join(directory, `${quizId}.json`);
  }

  async function get(quizId: string): Promise<QuizTracking | undefined> {
    const file = filePath(quizId);
    let data: string;
    try {
      data = await readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    const tracker: QuizTracking &
      Partial<Record<'startTime' | 'endTime' | 'feedbackReleaseTime', unknown>> = JSON.parse(data);
    if (
      !tracker ||
      tracker.quizId !== quizId ||
      !statuses.includes(tracker.status) ||
      !tracker.eventStatus ||
      typeof tracker.eventStatus !== 'object' ||
      Array.isArray(tracker.eventStatus)
    ) {
      throw new Error(`Invalid tracker for ${quizId}`);
    }
    const counts = countEventStatuses(tracker.eventStatus);
    if (counts.pending + counts.failed + counts.completed !== tracker.expectedEvents) {
      throw new Error(`Invalid expected event count for ${quizId}`);
    }
    delete tracker.startTime;
    delete tracker.endTime;
    delete tracker.feedbackReleaseTime;
    return tracker;
  }

  async function save(tracker: QuizTracking, create: boolean) {
    const file = filePath(tracker.quizId);
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(tracker, null, 2) + '\n', {
        mode: 0o600,
        flag: 'wx',
      });
      // Linking a new tracker fails if another file already owns the quiz path.
      if (create) await link(temporary, file);
      else await rename(temporary, file);
    } finally {
      await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
  }

  async function create(tracker: QuizTracking) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await save(tracker, true);
  }

  async function updateEventStatus(
    quizId: string,
    userId: string,
    uri: string,
    status: SyncStatus | 'ignored'
  ) {
    const tracker = await get(quizId);
    const events = tracker?.eventStatus[userId];
    if (!events || !Object.prototype.hasOwnProperty.call(events, uri)) {
      throw new Error(`Missing tracked event for ${quizId}`);
    }
    if (events[uri] === 'completed' || events[uri] === status) return;
    if (status === 'ignored') {
      delete events[uri];
      if (!Object.keys(events).length) delete tracker.eventStatus[userId];
      tracker.expectedEvents--;
    } else {
      events[uri] = status;
    }
    tracker.lastUpdateAt = new Date().toISOString();
    await save(tracker, false);
  }

  async function updateQuizStatus(quizId: string) {
    const tracker = await get(quizId);
    if (!tracker) throw new Error(`Missing tracker for ${quizId}`);
    const counts = countEventStatuses(tracker.eventStatus);
    const status =
      counts.completed === tracker.expectedEvents
        ? 'completed'
        : counts.failed
        ? 'failed'
        : 'pending';
    if (tracker.status !== status) {
      tracker.status = status;
      tracker.lastUpdateAt = new Date().toISOString();
      await save(tracker, false);
    }
    return tracker;
  }

  return { get, create, updateEventStatus, updateQuizStatus };
}
