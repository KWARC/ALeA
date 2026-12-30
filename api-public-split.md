I# Public vs. protected API routes (`/api-public` split)

**Status:** implemented on branch `api-public-split`, uncommitted. Needs a CI build run before merge.

This document records the split of the Next.js API surface into two disjoint URL prefixes so that the
reverse proxy (Traefik + oauth2-proxy) can put an auth gate in front of `/api/` only, while leaving
anonymous-access routes reachable under `/api-public/`.

## Why

The proxy is configured to protect a whole host/path prefix. Routes like
`pages/api/get-slides.ts` serve public course data and must **not** force a sign-in, but the vast
majority of routes do require a user. Rather than protecting an ever-growing allowlist of public
paths, we moved the public routes to their own prefix.

No path subtraction is possible in the proxy config, so the two prefixes are made disjoint by
construction:

| Prefix | Served from | Auth |
| --- | --- | --- |
| `/api/**` | `packages/alea-frontend/pages/api/**` | protected (proxy gate) |
| `/api-public/**` | `packages/alea-frontend/pages/api/public/**` | open |

`/api-public/...` does not begin with `/api/`, so a single `PathPrefix('/api/')` rule covers every
protected route and nothing else. No regex is needed, and no per-route allowlist has to be
maintained.

## Mechanism

The Next.js pages router only treats `pages/api/**` as API routes, so files cannot live in a
`pages/api-public/` folder. Instead the files stay physically under `pages/api/public/**` and a
rewrite exposes them:

```js
async rewrites() {
  const publicApi = (prefix) => ({
    source: `${prefix}/api-public/:path*`,
    destination: '/api/public/:path*',
    locale: false,
  });
  return [publicApi(''), ...LOCALES.map((l) => publicApi(`/${l}`))];
},
```

The app has `i18n` configured (`en`, `de`). With `locale: false`, a single `/api-public/:path*` rule
did NOT match on the real app (404), so the rule is registered once without a prefix and once per
locale (`/en/api-public/...`, `/de/api-public/...`). Verified on the real app via `nx serve`.

`middleware.ts` was updated so its legacy-redirect and FAU-domain logic skips `/api-public/` the same
way it already skipped `/api/`, and its IDM allowlist entry
`/api/cross-domain-auth` became `/api-public/cross-domain-auth`.

The old direct URL `/api/public/x` also resolves, but it sits under the protected prefix, so it
simply requires a login. That is harmless.

### Proxy rule

```
Host(`...) && PathPrefix(`/api/`)
```

Two things to confirm with the admin:

1. Routers can be **path-scoped** (`Host(...) && PathPrefix(...)`), not just host-scoped.
2. The proxy returns **401 for** `Accept: application/json` (or via oauth2-proxy `api_routes`)

   rather than a 302 to an HTML login page. A 302 breaks the frontend's axios JSON handling.

## Update (Keycloak staging test): 3 routes moved back to `/api/`

Public routes never pass through the oauth2-proxy ForwardAuth check, so they never receive the
`X-Auth-Request-Access-Token` header and cannot tell who the caller is. Consequences, applied on the
Keycloak test branch (see [keycloak-test-limitations.md](keycloak-test-limitations.md)):

- `get-user-information` and `update-user-info-from-token` moved back to `pages/api/` (now
  `/api/get-user-information`, `/api/update-user-info-from-token`). Anonymous callers get a 401
  (oauth2-proxy `--api-route=^/api/`), and the frontend swallows it.
- `is-logged-in` is **deleted**. The frontend asks `GET /oauth2/userinfo` (200 = logged in, 401 = not).
- `login`, `cross-domain-auth/*` stay under `api/public/` but are dead in the Keycloak flow (login is
  `/oauth2/start?rd=...`). `fake-login` is the old LMP-based route and is dead. Locally, a fake oauth2-proxy lives under
  `pages/api/public/oauth2/*` (served at `/oauth2/*` via rewrite, 404 unless NEXT_PUBLIC_SITE_VERSION=development); see
  `keycloak-test-limitations.md`.
- The "mixed" public routes (`get-comments`, `get-comments-for-thread`, `get-course-instance-threads`,
  `course-metadata/get-course-info-metadata`) cannot see the user any more, so they always return the
  anonymous payload.
- `UserContextProvider` is now driven by `/api/get-user-information`, not LMP `getuserinfo`.

The tables below describe the original split; the three routes above are the exception.

## What moved: 47 routes

Each was verified by reading the handler — none calls `getUserId*`, `getUserInfo`,
`getJwtUserInfo`, or an ACL helper.

### Bootstrap / session

| Route | Note |
| --- | --- |
| `build-id` | Polled every 60s from `_app.tsx` |
| `is-logged-in` | `IsLoggedInProvider`, every page load |
| `get-user-information` | `UserContextProvider`, every page load |
| `update-user-info-from-token` | Called from `pages/index.tsx` on mount |

These four are load-bearing: behind auth they would redirect-loop the login page on every visit.

### Auth flows

`login`, `logout`, `signup`, `reset-password`, `send-forgot-email`, `send-verification-email`,
`verify-email`, `fake-login/[fakeIdSuffix]`, `cross-domain-auth/generate-otp`,
`cross-domain-auth/exchange-otp`.

These must be open or no one can ever authenticate.

### Course / content data

`get-all-courses`, `get-current-term`, `get-slides`, `get-slide-counts`,
`get-slide-uri-to-index-mapping`, `get-slide-details/[courseId]/[videoId]`,
`get-section-info/[courseId]`, `get-coverage-timeline`, `get-problems-per-section`,
`get-course-problem-counts`, `get-historical-syllabus/[courseId]`,
`get-cards-with-smileys/[courseId]`, `get-fau-clip-info/[clipId]`,
`get-fau-series-clips/[seriesId]`.

`get-all-courses` and `get-current-term` are called by `CourseProvider` and `CurrentTermProvider`
on every page load, so they are equally load-bearing.

### `course-metadata`

`course-metadata/get-lecture`, `course-metadata/get-lecture-schedule`,
`course-metadata/get-homework-and-quiz`, `course-metadata/get-course-info-metadata`.

### Content pages

`course-material/get-materials`, `course-material/get-material-file-by-id`,
`announcement/get-active-announcements`, `blog/get-post-by-id`, `blog/get-post-snippets`,
`blog/get-cdn-images`.

### Comments (read paths)

`get-comments`, `get-comments-for-thread/[threadId]`, `get-course-instance-threads`,
`get-latest-updated-sections`.

### Mixed (public, but less data when anonymous)

These return a reduced payload rather than 401 for anonymous callers:

- `get-user-information`
- `get-comments`, `get-comments-for-thread/[threadId]`, `get-course-instance-threads`
- `course-metadata/get-course-info-metadata` (strips tutor name/email/comments)

### Miscellaneous

`calendar/create-calendar`,
`quiz/get-course-quiz-list/[courseId]`, `get-student-count-in-course`, `lmp-redirect`,
`university-admin/semester-info/get-semester-info`.

## Ambiguous cases (re-reviewed against the handler code)

Each verdict below comes from reading the handler and its callers. The first version of this section
contained errors: it called `lmp-redirect` an "open proxy" (it is not) and missed two path-traversal
bugs (see 2).

| # | Route | Verdict | Action |
| --- | --- | --- | --- |
| 1 | `lmp-redirect` | Keep public | None needed for the split |
| 2 | `set-concept-positions`, `get-concept-position` | **Removed** | Feature deleted entirely (see 2) |
| 3 | `calendar/create-calendar` | Keep public | None |
| 4 | `get-student-count-in-course` | Keep public | Optional: product decision |
| 5 | `course-material/get-material-file-by-id` | Keep public, but check | Confirm all materials are meant to be public |
| 6 | `quiz/get-course-quiz-list/[courseId]` | Keep public | None |
| 7 | `blog/*` | Keep public | None |
| 8 | `course-metadata/get-course-info-metadata` | Keep public | None |

### 1. `lmp-redirect` - keep public, risk is lower than first stated

- The target host comes from env (`NEXT_PUBLIC_LMP_URL` / `NEXT_PUBLIC_AUTH_SERVER_URL`), not from the
request. Only the path (`apiUrl`) is caller-controlled, so it is not an open proxy or SSRF.
- It forwards only the caller's own `access_token` cookie. Without one, it returns `defaultVal`
without contacting any server. So a caller can do nothing they could not do against LMP directly.
- It must stay public: anonymous visitors hit it (for example smileys) and rely on `defaultVal`.
If it were behind the proxy gate they would be redirected to login instead.
- Optional hardening: validate `server` is `'lmp'` or `'auth'`, and reject an `apiUrl` that contains
`..` or starts with `/` or a scheme.

### 2. `set-concept-positions` / `get-concept-position` - removed

Both handlers built file paths from unvalidated `deviceId` / `recordingId` (path traversal, with no
login required), and the feature was unused. The whole "concept position tracking" feature was
deleted rather than moved: both API routes, the `/positiondata` page and its link on `/exp`,
`PositionProvider` / `PositionContext` (renderer and `_app.tsx`), the recording UI in
`MainLayout.tsx`, and the `BASE_POSITION_PATH` env usage. The `BASE_POSITION_PATH` env var and any
`position-data` directory on servers can be deleted.

### 3. `calendar/create-calendar` - keep public

Auth is the `calendarSecret` (UUIDv4, regex-checked, looked up in `userInfo`). Calendar clients
cannot send cookies or complete an oauth2-proxy login, so it has to be outside the gate. Unknown
secrets return 404 with no detail. Acceptable. Make sure the secret is never logged by the proxy.

### 4. `get-student-count-in-course` - keep public

Returns only a count, and the UI (`CoverageTable`, course home) shows it to everyone. If the
enrolment number should not be public, restrict it, but that changes the UI. Product decision, not a
security defect.

### 5. `course-material/get-material-file-by-id` - confirm intent

The handler has a proper path-traversal check and only serves rows with `materialType = 'FILE'`.
The IDs are DB integers or similar, so they are enumerable. `get-materials` (the listing) is public
as well, so the files are effectively public already. If some materials are meant to be restricted
(for example to enrolled students), neither route can enforce that today. Confirm with the product
owner. If restriction is needed, that is new work, not a move issue.

### 6. `quiz/get-course-quiz-list/[courseId]` - keep public

Returns only id, title, start/end timestamps and css for a course. The quiz content is not served
here. Low sensitivity. (I did not check which page calls it.)

### 7. `blog/*` - keep public

Reads (`get-post-by-id`, `get-post-snippets`, `get-cdn-images`) are public content. `upload-cdn-image`
correctly stayed under `/api/`.

### 8. `course-metadata/get-course-info-metadata` - keep public

Instructor ids are returned only to users with `MUTATE` on the course metadata resource;
tutor name, email and comments are stripped for everyone. The schedule itself is public information.

## Routes that never had auth and now rely on the proxy

These 22 handlers stay under `/api/` but contain **no** in-handler auth check. They were already
reachable by anyone; after this change their only protection is the proxy. None of them is called
from a public page, which is why they stayed.

`access-control/get-specific-aclids`, `access-control/is-valid`,
`access-control/recompute-memberships`, `blog/upload-cdn-image`,
`course-metadata/check-lecture-entries`, `course-metadata/generate-lecture-entry`,
`course-metadata/get-course-ids-by-university`, `generate-apfel-token`,
`get-teaching-duration-per-section`, `get-video-matching`, `gpt-redirect`,
`homework/get-homework-list`, `homework/get-homework-stats`, `old-quiz/file`, `old-quiz/files`,
`old-quiz/semesters`, `safe-flams-query`, `sentry-example-api`,
`system-alert/get-system-alert`, `test-redis/index`,
`university-admin/semester-info/get-holidays-info`,
`university-admin/semester-info/get-instances`.

`generate-apfel-token` in particular mints a signed JWT from an unauthenticated `userId` in the
body and deserves its own review.

## Two login systems

> Keycloak test branch: the app's own JWT cookie is no longer used for identity. The only session is
> oauth2-proxy; the app verifies `X-Auth-Request-Access-Token` itself (`getJwtUserInfo`). The text
> below describes the situation before that.

Traefik/oauth2-proxy is a **second** session in front of the app's own JWT (`access_token` cookie,
read by `getUserInfo`). The app's login endpoints (`/api-public/login`, `fake-login`,
`cross-domain-auth/*`) must remain open or users can never reach them. Confirm with the admin that
the proxy's identity is consistent with the JWT that LMP issues.

Note: this interacts with the identity work in [idm-to-keycloak-migration.md](./idm-to-keycloak-migration.md).

## Verification performed

- **Typecheck:** clean, except one error in `specs/create-quiz.spec.tsx` (missing `css` property).
That file is untouched and the error reproduces on clean `main`.
- **Relative imports:** 0 unresolved across `packages/` and `spec/`.
- **Stale URLs:** 0 remaining references to a moved route under `/api/`.
- **Rewrite proven end-to-end** in a minimal Next app: `/api-public/hello` → 200,
`/api/hello` → 404, `/api/protected` → 200, `/api-public/protected` → 404, plus nested paths and
a `[courseId]` dynamic segment.
- **Dynamic URLs:** the first rewrite pass missed template URLs such as
`/api/get-section-info/${courseId}`; a second pass fixed 10 further files.

**Not verified: a full production build.** `nx build` died with `NX Failed to start plugin worker`
after ~52 minutes, and both `next build` and `next build --no-lint` fail **identically on clean**
`main` (28 pre-existing lint errors; `@alea/*` workspace packages are not transpiled outside Nx).
The red build predates this branch. A CI run on `api-public-split` is required.

## Known pre-existing dead references

Not introduced here, worth cleaning up separately:

- `spec/src/lib/comments-api.ts` calls `/api/get-comments-for-course-instance`, which does not
exist on disk.
- `spec/src/lib/nap-api.ts` references `get-review-requests`,
`get-answer-with-review-id`, `get-answers-with-grading` — none exist on disk.
- `packages/alea-frontend/components/university-admin/CourseManagement.tsx` imports
`packages/utils/src/lib/semester-helper` by absolute path, violating
`@nx/enforce-module-boundaries`.

## If a route needs to change side later

Moving a route between the two sets is two edits:

1. `git mv` the file between `pages/api/` and `pages/api/public/` (preserving relative depth), and

   fix relative imports.
2. Update callers: `/api/<x>` → `/api-public/<x>` or the reverse. Dynamic template URLs

   (``/api/x/${id}``) are the easy ones to miss.

No proxy config change is needed — the prefixes are the contract.
