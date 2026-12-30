# Daily quiz results sync

The script reads each quiz's `id` from its JSON definition in `QUIZ_INFO_DIR` and uses it to look up the latest grades in MySQL. Set `waitfordays` to the number of elapsed days to wait after feedback release. For a manual release, the job uses quiz version backups to find when the override took effect. When that history is missing, a dry run can preview the quiz with zero delay and no rollout cutoff. Live delivery requires a known release time.

The job ignores questions whose `total_points` is explicitly `0` or whose learning objectives are missing. It sends eligible earned scores as stored in `grading.points`, including zero, and defaults a missing `total_points` maximum to `1`, matching quiz grading. A null or invalid score, an invalid maximum, or missing or invalid required metadata blocks the result for review. The job groups objectives by concept, deduplicates dimensions, and clamps each quotient to 0–1 after dividing the score by the maximum.

The event's `comment` contains the course ID, semester ID, quiz ID, quiz name, and scheduled start in UTC, in that order and separated by ` · `. The semester comes from the quiz's course term. The start time is omitted when unavailable.

## Dry run

The sync uses `const DRY_RUN = true` in `src/syncQuizResultsToLmp.ts`, like `updateGradingDatabase`. From the workspace root, build the scripts and preview eligible quizzes in `QUIZ_INFO_DIR` with the local ALeA database configuration. To preview one quiz, point `QUIZ_INFO_DIR` at a directory containing its JSON definition and any version backups.

The sync loads `packages/alea-frontend/.env.local` and `packages/nodejs-scripts/.env.local` when available. Values set in the launch environment take precedence, followed by the frontend file and then the scripts file.

```sh
pnpm exec nx build nodejs-scripts
SCRIPT_NAME=syncQuizResultsToLmp waitfordays=0 node dist/packages/nodejs-scripts/main.js
```

The dry run shows whether saved sync progress would be created or reused. It counts the results still to sync, breaks that count into ready and blocked results, and shows how many were previously accepted. For each quiz, it reports the total ignored grades and a count per reason. A grade with multiple reasons counts once toward the total. Live delivery logs the grade IDs and reasons for events it skips. The dry run uses a read-only database session.

## Live configuration

- The sync posts to `/lmp/input/events` on `NEXT_PUBLIC_LMP_URL`. The script signs in as a Keycloak service account: set `KEYCLOAK_ISSUER`, `LMP_SYNC_CLIENT_ID` and `LMP_SYNC_CLIENT_SECRET` (never commit the secret). The client needs "Service accounts roles" only and the audience `learner-model`. Verify that LMP lets this client (`azp`) write events for the learner named in each one.
- Once learner attribution is verified, set `DRY_RUN` to `false` in `src/syncQuizResultsToLmp.ts` and rebuild the scripts to enable live delivery.
- Set `LMP_QUIZ_RELEASE_FROM` to the earliest feedback release date or timestamp to include in the live rollout. Set `LMP_QUIZ_INFO_DIR` to a private, persistent directory. It defaults to `LMPquizInfo` in the workspace and stores one `<quizId>.json` per quiz.
- Supply the usual `MYSQL_*` settings and the quiz directory through the launch environment or the local env files. Set the scheduler's timezone to `Asia/Kolkata` and run at 8 a.m. IST.

```cron
CRON_TZ=Asia/Kolkata
0 8 * * * cd /path/to/ALeA && SCRIPT_NAME=syncQuizResultsToLmp node dist/packages/nodejs-scripts/main.js
```

Set `waitfordays` in the scheduler environment or script configuration. Live delivery waits one second after each request and logs cumulative HTTP response counts about once a minute and at the end of each quiz. The `noResponse` count includes timeouts and other request errors. A tracker marks an event `completed` on HTTP `200`, which means queue acceptance for the current LMP event contract. If LMP accepts an event and the script misses the acknowledgement, a later run may submit it again.

The `latencyMs` field reports the median and p95 time to receive HTTP `200` response headers since the previous log entry. It also shows the number of successful samples. A window with zero successful responses reports `latencyMs: null`.
