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
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import mysql from 'serverless-mysql';
import { serviceTokenProvider } from './keycloakServiceToken';
import { countEventStatuses, quizLmpTrackingFiles, QuizTracking } from './quizLmpTrackingFile';

const DRY_RUN = true;

const LOCK = 'syncQuizResultsToLmp';
const DAY_MS = 24 * 60 * 60 * 1000;
const REQUEST_INTERVAL_MS = 1_000;
const REQUEST_TIMEOUT_MS = 30_000;
const RESPONSE_LOG_INTERVAL_MS = 60_000;

let syncInProgress = false;

type Grade = {
  gradingId: number;
  userId: string;
  problemId: string;
  points: number | null;
  postedTimestamp: Date | null;
};

type Delivery = { endpoint: URL; getToken: (signal?: AbortSignal) => Promise<string> };
type Query = <T>(sql: string, parameters?: string[]) => Promise<T>;
type TrackingFiles = ReturnType<typeof quizLmpTrackingFiles>;
const manualReleaseTimes = new WeakMap<QuizWithStatus, number | undefined>();

function loadDotenv() {
  loadEnv({ path: join(process.cwd(), 'packages/alea-frontend/.env.local') });
  loadEnv({ path: join(process.cwd(), 'packages/nodejs-scripts/.env.local') });
}

function deliveryConfig(): Delivery {
  const baseUrl = process.env.NEXT_PUBLIC_LMP_URL;
  if (!baseUrl || !URL.canParse(baseUrl)) {
    throw new Error('Set NEXT_PUBLIC_LMP_URL to the LMP base URL');
  }
  const base = new URL(baseUrl);
  if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password) {
    throw new Error('NEXT_PUBLIC_LMP_URL must be an HTTP(S) URL without credentials');
  }
  const { KEYCLOAK_ISSUER, LMP_SYNC_CLIENT_ID, LMP_SYNC_CLIENT_SECRET } = process.env;
  if (!KEYCLOAK_ISSUER || !LMP_SYNC_CLIENT_ID || !LMP_SYNC_CLIENT_SECRET) {
    throw new Error('Set KEYCLOAK_ISSUER, LMP_SYNC_CLIENT_ID and LMP_SYNC_CLIENT_SECRET');
  }
  return {
    endpoint: new URL('/lmp/input/events', base),
    getToken: serviceTokenProvider(KEYCLOAK_ISSUER, LMP_SYNC_CLIENT_ID, LMP_SYNC_CLIENT_SECRET),
  };
}

function findManualRelease(quiz: QuizWithStatus): number | undefined {
  if (!Number.isInteger(quiz.version) || quiz.version < 0) return undefined;
  let released = quiz;
  // The first version of the current manual release has an unambiguous update time.
  for (let version = quiz.version - 1; version >= 0; version--) {
    const backupPath = getBackupQuizFilePath(quiz.id, version);
    if (!backupPath) return undefined;
    let previous: QuizWithStatus;
    try {
      previous = JSON.parse(readFileSync(backupPath, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    if (previous?.id !== quiz.id || previous.version !== version) return undefined;
    if (previous.manuallySetPhase === Phase.FEEDBACK_RELEASED) {
      released = previous;
      continue;
    }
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
  return Number.isFinite(released.updatedAt) ? released.updatedAt : undefined;
}

function releaseTime(quiz: QuizWithStatus): number | undefined {
  if (quiz.manuallySetPhase !== Phase.FEEDBACK_RELEASED) return quiz.feedbackReleaseTs;
  if (!manualReleaseTimes.has(quiz)) manualReleaseTimes.set(quiz, findManualRelease(quiz));
  return manualReleaseTimes.get(quiz);
}

function isQuizEligible(quiz: QuizWithStatus, delayMs: number, releaseFrom: number | undefined) {
  if (getQuizPhase(quiz) !== Phase.FEEDBACK_RELEASED) return false;
  const releasedAt = releaseTime(quiz);
  if (releasedAt === undefined || !Number.isFinite(releasedAt)) {
    return (
      quiz.manuallySetPhase === Phase.FEEDBACK_RELEASED &&
      delayMs === 0 &&
      releaseFrom === undefined
    );
  }
  if (releaseFrom !== undefined && releasedAt < releaseFrom) return false;
  return Date.now() >= releasedAt + delayMs;
}

function readLatestGrades(query: Query, quizId: string, userId?: string) {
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

function formatQuizTitle(title: string) {
  return convert(title, {
    wordwrap: false,
    selectors: [
      { selector: '.rustex-space-in-hbox', format: 'space' },
      { selector: 'a', options: { ignoreHref: true } },
    ],
    formatters: {
      space: (_element, _walk, builder) => builder.addInline(' '),
    },
  })
    .replace(/\s+/g, ' ')
    .trim();
}

function gradeIgnoreReasons(quiz: QuizWithStatus, problemId: string) {
  const problem = quiz.problems[problemId]?.problem;
  const reasons: string[] = [];
  if (problem?.total_points === 0) reasons.push('Question excluded (maximum set to 0)');
  if (problem && !problem.objectives?.length) reasons.push('Missing learning objectives');
  return reasons;
}

function buildGradePayload(quiz: QuizWithStatus, title: string, grade: Grade) {
  const problem = quiz.problems[grade.problemId]?.problem;
  if (!problem || !grade.userId || !/^https?:\/\//i.test(grade.problemId)) {
    return 'Missing learner or question metadata';
  }
  if (grade.points === null || !Number.isFinite(grade.points)) {
    return 'Grading did not produce a valid score';
  }
  const maxPoints = problem.total_points ?? 1;
  if (typeof maxPoints !== 'number' || !Number.isFinite(maxPoints) || maxPoints <= 0) {
    return 'Missing or invalid maximum points';
  }
  const postedTimestamp = grade.postedTimestamp;
  if (!(postedTimestamp instanceof Date) || !Number.isFinite(postedTimestamp.getTime())) {
    return 'Missing or invalid server save timestamp';
  }
  const dimensionsByConcept = new Map<string, Set<string>>();
  for (const objective of problem.objectives ?? []) {
    if (!Array.isArray(objective)) return 'Invalid learning objective';
    const [rawDimension, uri] = objective;
    if (typeof rawDimension !== 'string' || typeof uri !== 'string') {
      return 'Invalid learning objective';
    }
    const name = rawDimension.toLowerCase();
    const normalizedDimension = name === 'analyze' ? 'analyse' : name;
    const dimension = ALL_DIMENSIONS.find((value) => value.toLowerCase() === normalizedDimension);
    if (!dimension) return 'Invalid learning objective';
    let concept: string;
    try {
      concept = decodeURIComponent(uri);
    } catch {
      return 'Invalid learning objective URI';
    }
    if (!/^https?:\/\//i.test(concept)) return 'Invalid learning objective URI';
    const dimensions = dimensionsByConcept.get(concept) ?? new Set<string>();
    dimensions.add(dimension);
    dimensionsByConcept.set(concept, dimensions);
  }
  const quotient = Math.max(0, Math.min(1, grade.points / maxPoints));
  const quizTime = Number.isFinite(quiz.quizStartTs) ? new Date(quiz.quizStartTs).toJSON() : null;
  const comment = [quiz.courseId, quiz.courseTerm, quiz.id, title, quizTime]
    .filter((value) => value !== null)
    .join(' · ');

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
    comment,
  } satisfies ProblemAnswerEvent;
}

function newTracker(quiz: QuizWithStatus, grades: Grade[]): QuizTracking {
  const eventStatus: QuizTracking['eventStatus'] = Object.create(null);
  let expectedEvents = 0;
  for (const grade of grades) {
    const reasons = gradeIgnoreReasons(quiz, grade.problemId);
    if (reasons.length > 0) {
      console.log(`[${quiz.id}] Ignored grade ${grade.gradingId}: ${reasons.join(' · ')}`);
      continue;
    }
    const { userId, problemId } = grade;
    eventStatus[userId] ??= Object.create(null);
    eventStatus[userId][problemId] = 'pending';
    expectedEvents++;
  }
  const now = new Date().toISOString();
  return {
    quizId: quiz.id,
    title: quiz.title,
    status: 'pending',
    expectedEvents,
    eventStatus,
    createdAt: now,
    lastUpdateAt: now,
  };
}

function previewQuizSync(quiz: QuizWithStatus, tracker: QuizTracking | undefined, grades: Grade[]) {
  const counts = countEventStatuses(tracker?.eventStatus ?? {});
  const title = formatQuizTitle(tracker?.title ?? quiz.title);
  const blockedReasons: Record<string, number> = {};
  const ignoredReasons: Record<string, number> = {};
  let missing = counts.pending + counts.failed;
  let ready = 0;
  let ignored = 0;
  for (const grade of grades) {
    const status = tracker?.eventStatus[grade.userId]?.[grade.problemId];
    if (status === 'completed') continue;
    if (status) missing--;
    const reasons = gradeIgnoreReasons(quiz, grade.problemId);
    if (reasons.length > 0) {
      ignored++;
      for (const reason of reasons) {
        ignoredReasons[reason] = (ignoredReasons[reason] ?? 0) + 1;
      }
      continue;
    }
    if (tracker && !status) continue;
    const payload = buildGradePayload(quiz, title, grade);
    if (typeof payload === 'string') {
      blockedReasons[payload] = (blockedReasons[payload] ?? 0) + 1;
      continue;
    }
    ready++;
  }
  if (missing > 0) blockedReasons['Tracked grade is missing'] = missing;
  const blocked = Object.values(blockedReasons).reduce((total, count) => total + count, 0);

  const lines = [
    '',
    `Dry run · ${title}`,
    `Quiz ID                 ${quiz.id}`,
    `Saved sync progress     ${tracker ? 'Would be reused' : 'Would be created'}`,
    `Results to sync         ${ready + blocked}`,
    `Previously accepted     ${counts.completed}`,
    `Ready to send           ${ready}`,
    `Blocked                 ${blocked}`,
  ];
  for (const [reason, count] of Object.entries(blockedReasons)) {
    lines.push(`  ${count} × ${reason}`);
  }
  if (ignored > 0) lines.push(`Ignored                 ${ignored}`);
  for (const [reason, count] of Object.entries(ignoredReasons)) {
    lines.push(`  ${count} × ${reason}`);
  }
  console.log(lines.join('\n'));
}

async function deliverQuiz(params: {
  tracker: QuizTracking;
  files: TrackingFiles;
  query: Query;
  delivery: Delivery;
  signal: AbortSignal;
  delayMs: number;
  releaseFrom: number | undefined;
}) {
  const { tracker, files, query, delivery, signal, delayMs, releaseFrom } = params;
  const title = formatQuizTitle(tracker.title);
  const responses: Record<string, number> = {};
  const latencies: number[] = [];
  let nextResponseLog = Date.now() + RESPONSE_LOG_INTERVAL_MS;

  function responseStats() {
    const samples = latencies.length;
    if (samples === 0) return { responses, latencyMs: null };
    latencies.sort((a, b) => a - b);
    const lowerMiddle = latencies[Math.floor((samples - 1) / 2)];
    const upperMiddle = latencies[Math.floor(samples / 2)];
    return {
      responses,
      latencyMs: {
        samples,
        median: Math.round((lowerMiddle + upperMiddle) / 2),
        p95: Math.round(latencies[Math.ceil(samples * 0.95) - 1]),
      },
    };
  }

  for (const [userId, events] of Object.entries(tracker.eventStatus)) {
    signal.throwIfAborted();
    const quiz = getQuiz(tracker.quizId);
    if (!quiz || !isQuizEligible(quiz, delayMs, releaseFrom)) {
      console.log(`[${tracker.quizId}] Quiz is no longer eligible`);
      break;
    }
    if (Object.values(events).every((status) => status === 'completed')) continue;
    const grades = new Map(
      (await readLatestGrades(query, quiz.id, userId)).map((grade) => [grade.problemId, grade])
    );
    for (const [uri, status] of Object.entries(events)) {
      if (status === 'completed') continue;
      signal.throwIfAborted();
      const current = getQuiz(quiz.id);
      if (!current || !isQuizEligible(current, delayMs, releaseFrom)) break;
      const grade = grades.get(uri);
      if (!grade) {
        console.log(`[${quiz.id}] Tracked grade is missing`);
        continue;
      }
      const reasons = gradeIgnoreReasons(current, uri);
      if (reasons.length > 0) {
        await files.updateEventStatus(quiz.id, userId, uri, 'ignored');
        console.log(`[${quiz.id}] Ignored grade ${grade.gradingId}: ${reasons.join(' · ')}`);
        continue;
      }
      const payload = buildGradePayload(current, title, grade);
      if (typeof payload === 'string') {
        console.log(`[${quiz.id}] ${payload}`);
        continue;
      }
      // Outside the try: without a token the run stops, and no event is marked as failed.
      const token = await delivery.getToken(signal);
      let statusCode: number | undefined;
      try {
        const startedAt = performance.now();
        const response = await fetch(delivery.endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
          redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
        });
        statusCode = response.status;
        if (statusCode === 200) latencies.push(performance.now() - startedAt);
        await response.body?.cancel().catch(() => undefined);
      } catch {
        signal.throwIfAborted();
      }
      signal.throwIfAborted();
      const responseKey = statusCode ?? 'noResponse';
      responses[responseKey] = (responses[responseKey] ?? 0) + 1;
      const now = Date.now();
      if (now >= nextResponseLog) {
        console.log(JSON.stringify({ quizId: quiz.id, ...responseStats() }));
        latencies.length = 0;
        nextResponseLog = now + RESPONSE_LOG_INTERVAL_MS;
      }
      if (statusCode !== 200) {
        const outcome = statusCode ? `HTTP ${statusCode}` : 'delivery outcome unknown';
        console.log(`[${quiz.id}] Grade ${grade.gradingId}: ${outcome}`);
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
      ...responseStats(),
    })
  );
}

export async function syncQuizResultsToLmp() {
  if (syncInProgress) {
    console.log('Another quiz sync is in progress');
    return;
  }

  loadDotenv();

  const {
    waitfordays: wait,
    LMP_QUIZ_RELEASE_FROM: releaseFromSetting,
    QUIZ_INFO_DIR: quizDirectory,
    LMP_QUIZ_INFO_DIR,
  } = process.env;
  if (!wait) throw new Error('Set waitfordays');

  const delayMs = Number(wait) * DAY_MS;
  const releaseFrom = releaseFromSetting ? Date.parse(releaseFromSetting) : undefined;

  if (releaseFrom !== undefined && !Number.isFinite(releaseFrom)) {
    throw new Error('LMP_QUIZ_RELEASE_FROM must be an ISO date or timestamp');
  }
  if (!DRY_RUN && releaseFrom === undefined) {
    throw new Error('Set LMP_QUIZ_RELEASE_FROM for live sending');
  }

  if (!quizDirectory) throw new Error('Set QUIZ_INFO_DIR');

  const trackerDirectory = resolve(LMP_QUIZ_INFO_DIR || 'LMPquizInfo');
  if (resolve(quizDirectory) === trackerDirectory) {
    throw new Error('Use separate quiz and tracking directories');
  }

  const files = quizLmpTrackingFiles(trackerDirectory);
  const delivery = DRY_RUN ? undefined : deliveryConfig();
  const controller = new AbortController();
  const db = mysql({
    config: {
      host: process.env.MYSQL_HOST,
      port: +(process.env.MYSQL_PORT || 3306),
      database: process.env.MYSQL_GRADING_DATABASE,
      user: process.env.MYSQL_USER,
      password: process.env.MYSQL_PASSWORD,
      timezone: 'Z',
      connectTimeout: 5000,
    },
    maxRetries: 0,
    onError: () => controller.abort(new Error('Lost the grading database connection')),
  });
  const { host, user, database } = db.getConfig();

  if (!host) throw new Error('Set MYSQL_HOST');
  if (!user) throw new Error('Set MYSQL_USER');
  if (!database) throw new Error('Set MYSQL_GRADING_DATABASE');

  let releaseLock: (() => Promise<unknown>) | undefined;
  syncInProgress = true;
  try {
    await db.connect();
    const client = db.getClient();
    // Use the original session for every query so reconnects cannot lose the run lock.
    const query = <T>(sql: string, parameters: string[] = []): Promise<T> => {
      return new Promise((resolve, reject) => {
        client.query(sql, parameters, (error, rows) => {
          if (error) {
            reject(error);
            return;
          }
          resolve(rows as T);
        });
      });
    };
    if (DRY_RUN) {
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
    for (const quiz of getAllQuizzes()) {
      controller.signal.throwIfAborted();
      if (!isQuizEligible(quiz, delayMs, releaseFrom)) {
        console.log(`[${quiz.id}] Skipped: feedback release or waitfordays condition is unmet`);
        continue;
      }
      const existing = await files.get(quiz.id);
      if (!delivery) {
        const grades = await readLatestGrades(query, quiz.id);
        previewQuizSync(quiz, existing, grades);
        continue;
      }
      if (existing?.status === 'completed') continue;
      const tracker = existing ?? newTracker(quiz, await readLatestGrades(query, quiz.id));
      invalidateQuizCache();
      const current = getQuiz(quiz.id);
      if (!current || !isQuizEligible(current, delayMs, releaseFrom)) continue;
      controller.signal.throwIfAborted();
      if (!existing) await files.create(tracker);
      await deliverQuiz({
        tracker,
        files,
        query,
        delivery,
        signal: controller.signal,
        delayMs,
        releaseFrom,
      });
    }
  } finally {
    try {
      if (!controller.signal.aborted) await releaseLock?.();
    } finally {
      syncInProgress = false;
      db.quit();
    }
  }
}
