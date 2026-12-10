# Daily quiz results sync

The script reads each quiz's `id` from its JSON definition in `QUIZ_INFO_DIR` and uses it to look up the latest grades in MySQL. Set `waitfordays` to the number of elapsed days to wait after feedback release. For a manual release, the job uses quiz version backups to find when the override took effect. When that history is missing, a dry run can preview the quiz with zero delay and no rollout cutoff. Live delivery requires a known release time.

Each event requires a finite `grading.points` score, an explicit positive `total_points` maximum, and a valid `grading.postedTimestamp` in UTC. The job sends the stored score as-is, including zero. Missing or invalid values leave the event unsent for review. The job groups objectives by concept, deduplicates dimensions, and clamps each quotient to 0–1 after dividing the score by the maximum.

## Dry run

The sync uses `const DRY_RUN = true` in `src/syncQuizResultsToLmp.ts`, like `updateGradingDatabase`. From the workspace root, build the scripts and preview eligible quizzes in `QUIZ_INFO_DIR` with the local ALeA database configuration. To preview one quiz, point `QUIZ_INFO_DIR` at a directory containing its JSON definition and any version backups.

```sh
pnpm exec nx build nodejs-scripts
SCRIPT_NAME=syncQuizResultsToLmp waitfordays=0 \
  node --env-file=packages/alea-frontend/.env.local dist/packages/nodejs-scripts/main.js
```

The dry run reports the expected, ready, completed, and review counts, along with the reasons for review. If an event is ready, it prints a payload with a redacted learner ID. It runs with a read-only database session.

## Live configuration

- Set `DRY_RUN` to `false` in `src/syncQuizResultsToLmp.ts` and rebuild the scripts to enable live delivery.
- Set `LMP_QUIZ_EVENTS_URL` and `LMP_QUIZ_AUTHORIZATION` to the approved service endpoint and its full authorization header value. The endpoint must accept the payload's learner ID and return HTTP `200` for accepted events. The current student `/lmp/input/events` route takes the learner from the JWT.
- Set `LMP_QUIZ_RELEASE_FROM` to the earliest feedback release date or timestamp to include in the live rollout. Set `LMP_QUIZ_INFO_DIR` to a private, persistent directory. It defaults to `LMPquizInfo` in the workspace and stores one `<quizId>.json` per quiz.
- Supply the usual `MYSQL_*` settings and the quiz directory through the launch environment or an env file loaded with Node's `--env-file` flag. When using both local files, pass `--env-file=packages/nodejs-scripts/.env.local` before `--env-file=packages/alea-frontend/.env.local`. The launch environment takes precedence, followed by the frontend file and then the scripts file. Set the scheduler's timezone to `Asia/Kolkata` and run at 8 a.m. IST.

```cron
CRON_TZ=Asia/Kolkata
0 8 * * * cd /path/to/ALeA && SCRIPT_NAME=syncQuizResultsToLmp node --env-file=packages/alea-frontend/.env.local dist/packages/nodejs-scripts/main.js
```

Set `waitfordays` in the scheduler environment or script configuration. A tracker marks an event `completed` on HTTP `200`, which means queue acceptance for the current LMP event contract. If LMP accepts an event and the script misses the acknowledgement, a later run may submit it again.
