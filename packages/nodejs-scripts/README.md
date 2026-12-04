# Daily quiz results sync

The script reads the quiz definitions from `QUIZ_INFO_DIR` and the latest grades from MySQL. Set `waitfordays` to `0`, `1`, or `2` elapsed days after feedback release. For a manual release, the job uses quiz version backups to find when the override took effect. If that history is missing, live delivery requires zero delay and an explicit quiz allowlist.

Each event requires a finite `grading.points` score, an explicit positive `total_points` maximum, and a valid `grading.postedTimestamp` in UTC. Missing or invalid values leave the event unsent for review. The job groups objectives by concept, deduplicates dimensions, and clamps each quotient to 0–1 after dividing the score by the maximum.

## Dry run

From the workspace root, build the scripts and preview a quiz with the local ALeA database configuration.

```sh
pnpm exec nx build nodejs-scripts
SCRIPT_NAME=syncQuizResultsToLmp waitfordays=0 LMP_QUIZ_DRY_RUN=true LMP_QUIZ_IDS=quiz-4bc61e05 node dist/packages/nodejs-scripts/main.js
```

The dry run reports the expected, ready, completed, and review counts, along with the reasons for review. If an event is ready, it prints a payload with a redacted learner ID. It runs with a read-only database session.

## Live configuration

- A stored zero can also represent unavailable grading feedback. After verifying zero grades, supply their comma-separated `gradingId` values in `LMP_QUIZ_VERIFIED_ZERO_GRADING_IDS`.
- Set `LMP_QUIZ_EVENTS_URL` and `LMP_QUIZ_AUTHORIZATION` to the approved service endpoint and its full authorization header value. The endpoint must accept the payload's learner ID, recognize `Idempotency-Key` on retries, reject reuse with different payloads, and return HTTP `200` for accepted or replayed events. The current student `/lmp/input/events` route takes the learner from the JWT.
- Set `LMP_QUIZ_IDS` to a comma-separated allowlist or `LMP_QUIZ_RELEASE_FROM` to an ISO rollout cutoff. Set `LMP_QUIZ_INFO_DIR` to a private, persistent directory. It defaults to `LMPquizInfo` in the workspace and stores one `<quizId>.json` per quiz.
- Supply the usual `MYSQL_*` settings and the quiz directory to the scheduler or in `.env.local`. The script checks `packages/nodejs-scripts/.env.local` before falling back to the frontend settings. Set the scheduler's timezone to `Asia/Kolkata` and run at 8 a.m. IST:

```cron
CRON_TZ=Asia/Kolkata
0 8 * * * cd /path/to/ALeA && SCRIPT_NAME=syncQuizResultsToLmp node dist/packages/nodejs-scripts/main.js
```

Set `waitfordays` in the scheduler environment or script configuration. A tracker marks an event `completed` on HTTP `200`, which means queue acceptance for the current LMP event contract.
