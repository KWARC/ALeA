import {
  getAllQuizzes,
  getBackupQuizFilePath,
  getQuiz,
  invalidateQuizCache,
} from '@alea/node-utils';
import { getQuizPhase } from '@alea/quiz-utils';
import { ALL_DIMENSIONS, Phase, ProblemAnswerEvent, QuizWithStatus } from '@alea/spec';
import { config as loadEnv } from 'dotenv';
import { convert } from 'html-to-text';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import mysql from 'serverless-mysql';
import { countEventStatuses, QuizTracking, quizLmpTrackingFiles } from './quizLmpTrackingFile';

const LOCK = 'syncQuizResultsToLmp';
const DAY_MS = 24 * 60 * 60 * 1000;
const REQUEST_INTERVAL_MS = 200;
const REQUEST_TIMEOUT_MS = 15_000;

type Grade = {
  gradingId: number;
  userId: string;
  problemId: string;
  points: number | null;
  postedTimestamp: Date | null;
};

type Delivery = { endpoint: URL; authorization: string };
type Query = <T>(sql: string, parameters?: string[]) => Promise<T>;
type TrackingFiles = ReturnType<typeof quizLmpTrackingFiles>;
type BuildPayload = (
  quiz: QuizWithStatus,
  title: string,
  grade: Grade
) => ProblemAnswerEvent | string;
const manualReleaseTimes = new WeakMap<QuizWithStatus, number | undefined>();

function requiredEnv(name: string) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Set ${name}`);
  return value;
}

function deliveryConfig(): Delivery {
  let endpoint: URL;
  try {
    endpoint = new URL(requiredEnv('LMP_QUIZ_EVENTS_URL'));
  } catch {
    throw new Error('Set LMP_QUIZ_EVENTS_URL to the LMP service ingestion URL');
  }
  if (
    !['https:', 'http:'].includes(endpoint.protocol) ||
    endpoint.username ||
    endpoint.password ||
    decodeURIComponent(endpoint.pathname)
      .replace(/\/+/g, '/')
      .replace(/\/$/, '')
      .endsWith('/lmp/input/events')
  ) {
    throw new Error(
      'LMP_QUIZ_EVENTS_URL must identify an LMP service route that accepts the target learner'
    );
  }
  return { endpoint, authorization: requiredEnv('LMP_QUIZ_AUTHORIZATION') };
}

function findManualRelease(quiz: QuizWithStatus): number | undefined {
  if (!Number.isInteger(quiz.version) || quiz.version < 0) return undefined;
  let released = quiz;
  // The first version of the current manual release has an unambiguous update time.
  for (let version = quiz.version - 1; version >= 0; version--) {
    let previous: QuizWithStatus;
    try {
      previous = JSON.parse(readFileSync(getBackupQuizFilePath(quiz.id, version), 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    if (previous?.id !== quiz.id || previous.version !== version) return undefined;
    if (previous.manuallySetPhase !== Phase.FEEDBACK_RELEASED) {
      if (!previous.manuallySetPhase || previous.manuallySetPhase === Phase.UNSET) {
        const automatic = Math.max(
          previous.quizStartTs,
          previous.quizEndTs,
          previous.feedbackReleaseTs
        );
        if (Number.isFinite(automatic) && automatic <= released.updatedAt) return automatic;
      }
      break;
    }
    released = previous;
  }
  return Number.isFinite(released.updatedAt) ? released.updatedAt : undefined;
}

function releaseTime(quiz: QuizWithStatus): number | undefined {
  if (quiz.manuallySetPhase !== Phase.FEEDBACK_RELEASED) return quiz.feedbackReleaseTs;
  if (!manualReleaseTimes.has(quiz)) manualReleaseTimes.set(quiz, findManualRelease(quiz));
  return manualReleaseTimes.get(quiz);
}

function eligible(quiz: QuizWithStatus, delayMs: number, releaseFrom: number | undefined) {
  if (getQuizPhase(quiz) !== Phase.FEEDBACK_RELEASED) return false;
  const releasedAt = releaseTime(quiz);
  if (releasedAt === undefined || !Number.isFinite(releasedAt)) {
    return (
      quiz.manuallySetPhase === Phase.FEEDBACK_RELEASED &&
      delayMs === 0 &&
      releaseFrom === undefined
    );
  }
  return (
    Date.now() >= releasedAt + delayMs && (releaseFrom === undefined || releasedAt >= releaseFrom)
  );
}

function latestGrades(query: Query, quizId: string, userId?: string) {
  return query<Grade[]>(
    `SELECT gradingId, userId, problemId, points, postedTimestamp
     FROM (
       SELECT g.gradingId, g.userId, g.problemId, g.points, g.postedTimestamp,
              ROW_NUMBER() OVER (
                PARTITION BY g.userId, g.problemId
                ORDER BY g.browserTimestamp_ms DESC, g.gradingId DESC
              ) AS rn
       FROM grading g
       WHERE g.quizId = ?${userId === undefined ? '' : ' AND g.userId = ?'}
     ) ranked
     WHERE rn = 1
     ORDER BY userId, problemId`,
    userId === undefined ? [quizId] : [quizId, userId]
  );
}

function gradePayload(
  quiz: QuizWithStatus,
  title: string,
  grade: Grade,
  verifiedZeroGrades: Set<number>
): ProblemAnswerEvent | string {
  const problem = quiz.problems[grade.problemId]?.problem;
  if (!problem || !grade.userId || !/^https?:\/\//i.test(grade.problemId)) {
    return 'Missing learner or question metadata';
  }
  if (grade.points === null || !Number.isFinite(grade.points)) {
    return 'Grading did not produce a valid score';
  }
  const maxPoints = problem.total_points;
  if (typeof maxPoints !== 'number' || !Number.isFinite(maxPoints) || maxPoints <= 0) {
    return 'Missing or invalid maximum points';
  }
  const postedTimestamp = grade.postedTimestamp;
  if (!(postedTimestamp instanceof Date) || !Number.isFinite(postedTimestamp.getTime())) {
    return 'Missing or invalid server save timestamp';
  }
  if (grade.points === 0 && !verifiedZeroGrades.has(grade.gradingId))
    return 'Unverified zero score';
  if (!problem.objectives?.length) return 'Missing learning objectives';
  const dimensionsByConcept = new Map<string, Set<string>>();
  for (const objective of problem.objectives) {
    if (!Array.isArray(objective)) return 'Invalid learning objective';
    const [rawDimension, uri] = objective;
    if (typeof rawDimension !== 'string' || typeof uri !== 'string')
      return 'Invalid learning objective';
    const name = rawDimension.toLowerCase();
    const dimension = ALL_DIMENSIONS.find(
      (value) => value.toLowerCase() === (name === 'analyze' ? 'analyse' : name)
    );
    if (!dimension) return 'Invalid learning objective';
    let concept: string;
    try {
      concept = decodeURIComponent(uri);
    } catch {
      return 'Invalid learning objective URI';
    }
    if (!/^https?:\/\//i.test(concept)) return 'Invalid learning objective URI';
    if (!dimensionsByConcept.has(concept)) dimensionsByConcept.set(concept, new Set());
    dimensionsByConcept.get(concept).add(dimension);
  }
  const quotient = Math.max(0, Math.min(1, grade.points / maxPoints));
  return {
    type: 'problem-answer',
    learner: grade.userId,
    uri: grade.problemId,
    score: grade.points,
    'max-points': maxPoints,
    updates: Array.from(dimensionsByConcept, ([concept, dimensions]) => ({
      concept,
      dimensions: [...dimensions],
      quotient,
    })),
    time: postedTimestamp.toISOString(),
    comment: title,
  };
}

function newTracker(quiz: QuizWithStatus, grades: Grade[]): QuizTracking {
  const eventStatus: QuizTracking['eventStatus'] = Object.create(null);
  for (const { userId, problemId } of grades) {
    eventStatus[userId] ??= Object.create(null);
    eventStatus[userId][problemId] = 'pending';
  }
  const now = new Date().toISOString();
  return {
    quizId: quiz.id,
    title: convert(quiz.title, { wordwrap: false }).replace(/\s+/g, ' ').trim(),
    status: 'pending',
    expectedEvents: grades.length,
    eventStatus,
    createdAt: now,
    lastUpdateAt: now,
  };
}

function preview(
  quiz: QuizWithStatus,
  tracker: QuizTracking,
  grades: Grade[],
  existing: boolean,
  buildPayload: BuildPayload
) {
  const counts = countEventStatuses(tracker.eventStatus);
  const reviewReasons: Record<string, number> = {};
  let ready = 0;
  let example: ProblemAnswerEvent | undefined;
  let trackedGrades = 0;
  for (const grade of grades) {
    const status = tracker.eventStatus[grade.userId]?.[grade.problemId];
    if (!status) continue;
    if (status === 'completed') continue;
    trackedGrades++;
    const payload = buildPayload(quiz, tracker.title, grade);
    if (typeof payload === 'string') reviewReasons[payload] = (reviewReasons[payload] ?? 0) + 1;
    else {
      ready++;
      example ??= { ...payload, learner: '<redacted>' };
    }
  }
  const missing = counts.pending + counts.failed - trackedGrades;
  if (missing > 0) reviewReasons['Tracked grade is missing'] = missing;
  console.log(
    JSON.stringify(
      {
        quizId: quiz.id,
        title: tracker.title,
        tracker: existing ? 'reuse' : 'create',
        expectedEvents: tracker.expectedEvents,
        completed: counts.completed,
        ready,
        needsReview: counts.pending + counts.failed - ready,
        reviewReasons,
        example,
      },
      null,
      2
    )
  );
}

async function deliverQuiz(
  tracker: QuizTracking,
  files: TrackingFiles,
  readGrades: (quizId: string, userId: string) => Promise<Grade[]>,
  buildPayload: BuildPayload,
  delivery: Delivery,
  signal: AbortSignal,
  isEligible: (quiz: QuizWithStatus) => boolean
) {
  for (const [userId, events] of Object.entries(tracker.eventStatus)) {
    signal.throwIfAborted();
    const quiz = getQuiz(tracker.quizId);
    if (!quiz || !isEligible(quiz)) {
      console.log(`[${tracker.quizId}] Quiz is no longer eligible`);
      break;
    }
    if (Object.values(events).every((status) => status === 'completed')) continue;
    const grades = new Map(
      (await readGrades(quiz.id, userId)).map((grade) => [grade.problemId, grade])
    );
    for (const [uri, status] of Object.entries(events)) {
      if (status === 'completed') continue;
      signal.throwIfAborted();
      const current = getQuiz(quiz.id);
      if (!current || !isEligible(current)) break;
      const grade = grades.get(uri);
      const payload = grade
        ? buildPayload(current, tracker.title, grade)
        : 'Tracked grade is missing';
      if (typeof payload === 'string') {
        console.log(`[${quiz.id}] ${payload}`);
        continue;
      }
      const eventKey = createHash('sha256')
        .update(JSON.stringify([quiz.id, userId, uri]))
        .digest('hex');
      let statusCode: number | undefined;
      try {
        const response = await fetch(delivery.endpoint, {
          method: 'POST',
          headers: {
            Authorization: delivery.authorization,
            'Content-Type': 'application/json',
            'Idempotency-Key': `"${eventKey}"`,
          },
          body: JSON.stringify(payload),
          redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
        });
        statusCode = response.status;
        await response.body?.cancel().catch(() => undefined);
      } catch {
        signal.throwIfAborted();
      }
      signal.throwIfAborted();
      if (statusCode !== 200) {
        console.log(
          `[${quiz.id}] Grade ${grade.gradingId}: ${
            statusCode ? `HTTP ${statusCode}` : 'delivery outcome unknown'
          }`
        );
      }
      await files.updateEventStatus(
        quiz.id,
        userId,
        uri,
        statusCode === 200 ? 'completed' : 'failed'
      );
      if (statusCode === 401 || statusCode === 403) {
        await files.updateQuizStatus(quiz.id);
        throw new Error('LMP service authorization was rejected');
      }
      await sleep(REQUEST_INTERVAL_MS, undefined, { signal });
    }
  }
  signal.throwIfAborted();
  const updated = await files.updateQuizStatus(tracker.quizId);
  console.log(
    JSON.stringify({
      quizId: tracker.quizId,
      status: updated.status,
      expectedEvents: updated.expectedEvents,
      ...countEventStatuses(updated.eventStatus),
    })
  );
}

export async function syncQuizResultsToLmp() {
  loadEnv({ path: join(process.cwd(), 'packages/nodejs-scripts/.env.local'), quiet: true });
  loadEnv({ path: join(process.cwd(), 'packages/alea-frontend/.env.local'), quiet: true });
  const wait = requiredEnv('waitfordays');
  if (!/^[0-2]$/.test(wait)) throw new Error('waitfordays must be 0, 1, or 2');
  if (
    process.env.LMP_QUIZ_DRY_RUN !== undefined &&
    !/^(true|false)$/.test(process.env.LMP_QUIZ_DRY_RUN)
  ) {
    throw new Error('LMP_QUIZ_DRY_RUN must be true or false');
  }
  const dryRun = process.env.LMP_QUIZ_DRY_RUN === 'true';
  const verifiedIds = process.env.LMP_QUIZ_VERIFIED_ZERO_GRADING_IDS?.trim();
  const verifiedZeroGrades = new Set(
    verifiedIds ? verifiedIds.split(',').map((value) => Number(value.trim())) : []
  );
  if ([...verifiedZeroGrades].some((id) => !Number.isSafeInteger(id) || id <= 0)) {
    throw new Error('LMP_QUIZ_VERIFIED_ZERO_GRADING_IDS must contain positive grading IDs');
  }
  const buildPayload: BuildPayload = (quiz, title, grade) =>
    gradePayload(quiz, title, grade, verifiedZeroGrades);
  const quizIds = process.env.LMP_QUIZ_IDS?.split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  const releaseFrom = process.env.LMP_QUIZ_RELEASE_FROM
    ? Date.parse(process.env.LMP_QUIZ_RELEASE_FROM)
    : undefined;
  if (releaseFrom !== undefined && !Number.isFinite(releaseFrom)) {
    throw new Error('LMP_QUIZ_RELEASE_FROM must be an ISO date or timestamp');
  }
  if (!dryRun && !quizIds?.length && releaseFrom === undefined) {
    throw new Error('Set LMP_QUIZ_IDS or LMP_QUIZ_RELEASE_FROM for live sending');
  }
  const quizDirectory = resolve(requiredEnv('QUIZ_INFO_DIR'));
  const trackerDirectory = resolve(process.env.LMP_QUIZ_INFO_DIR || 'LMPquizInfo');
  if (quizDirectory === trackerDirectory)
    throw new Error('Use separate quiz and tracking directories');
  const files = quizLmpTrackingFiles(trackerDirectory);
  const delivery = dryRun ? undefined : deliveryConfig();
  const controller = new AbortController();
  const db = mysql({
    config: {
      host: requiredEnv('MYSQL_HOST'),
      port: Number(process.env.MYSQL_PORT || 3306),
      user: requiredEnv('MYSQL_USER'),
      password: process.env.MYSQL_PASSWORD,
      database: requiredEnv('MYSQL_GRADING_DATABASE'),
      timezone: 'Z',
      connectTimeout: 5000,
    },
    maxRetries: 0,
    manageConns: false,
    onError: () => controller.abort(new Error('Lost the grading database connection')),
  });
  let releaseLock: (() => Promise<unknown>) | undefined;
  try {
    await db.connect();
    const client = db.getClient();
    // Use the original session for every query so reconnects cannot lose the run lock.
    const query: Query = <T>(sql: string, parameters: string[] = []) =>
      new Promise<T>((resolve, reject) => {
        client.query(sql, parameters, (error, rows) =>
          error ? reject(error) : resolve(rows as T)
        );
      });
    if (dryRun) {
      await query('SET SESSION TRANSACTION READ ONLY');
    } else {
      const [lock] = await query<{ acquired: number | null }[]>(
        'SELECT GET_LOCK(?, 0) AS acquired',
        [LOCK]
      );
      if (lock.acquired === 0) {
        console.log('Another quiz sync is in progress');
        return;
      }
      if (lock.acquired !== 1) throw new Error('Could not acquire the quiz sync lock');
      releaseLock = () => query('SELECT RELEASE_LOCK(?)', [LOCK]);
    }
    await query("SET SESSION time_zone = '+00:00'");
    const readGrades = (quizId: string, userId?: string) => latestGrades(query, quizId, userId);
    const isEligible = (quiz: QuizWithStatus) => eligible(quiz, Number(wait) * DAY_MS, releaseFrom);
    const quizzes = getAllQuizzes().filter((quiz) => !quizIds?.length || quizIds.includes(quiz.id));
    for (const id of quizIds ?? []) {
      if (!quizzes.some((quiz) => quiz.id === id)) throw new Error(`Quiz not found: ${id}`);
    }
    for (const quiz of quizzes) {
      controller.signal.throwIfAborted();
      if (!isEligible(quiz)) {
        console.log(`[${quiz.id}] Skipped: feedback release or waitfordays condition is unmet`);
        continue;
      }
      const existing = await files.get(quiz.id);
      if (existing?.status === 'completed' && !dryRun) continue;
      const grades = dryRun || !existing ? await readGrades(quiz.id) : [];
      const tracker = existing ?? newTracker(quiz, grades);
      if (dryRun) {
        preview(quiz, tracker, grades, Boolean(existing), buildPayload);
        continue;
      }
      invalidateQuizCache();
      const current = getQuiz(quiz.id);
      if (!current || !isEligible(current)) continue;
      controller.signal.throwIfAborted();
      if (!existing) await files.create(tracker);
      await deliverQuiz(
        tracker,
        files,
        readGrades,
        buildPayload,
        delivery,
        controller.signal,
        isEligible
      );
    }
  } finally {
    try {
      if (!controller.signal.aborted) await releaseLock?.();
    } finally {
      db.quit();
    }
  }
}
