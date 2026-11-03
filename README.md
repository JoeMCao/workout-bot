# Workout Bot API

A lightweight workout memory layer for a conversational coach.

The private ChatGPT plugin rollout uses the existing Auth0 account with a separate Workout Buddy application. See [setup and migration plan](docs/WORKOUT_PLUGIN_SETUP.md).

Workout Bot API lets you talk to a GPT from your phone during training while the API quietly stores the data that matters: sessions, exercises, sets, readiness, pain signals, fatigue, soreness, and WHOOP-style recovery metrics. The goal is simple: give an AI coach enough structured history to prescribe better workouts than a stateless chat ever could.

## What It Does

- Logs workout sessions from a Custom GPT Action.
- Captures every completed set with exercise name, load, reps, RPE, RIR, rest time, pain flags, and notes.
- Stores session-level readiness signals such as low back pain, elbow irritation, neck tightness, fatigue, motivation, and soreness areas.
- Supports WHOOP-related recovery fields for sleep, HRV, resting heart rate, strain, and raw payloads.
- Retrieves recent sessions and exercise history so a GPT can adjust training based on real history.
- Stores a lightweight weekly training plan with dated focus slots and planned exercise names, while keeping actual reps and weights in the existing set log.
- Logs **activity sessions** separately from strength work: cardio, endurance, sports, recovery (sauna, cold plunge), and mobility, with optional WHOOP-style metrics and an optional link to a workout session.
- Exposes a public OpenAPI `3.1.0` schema for easy Custom GPT Action import.
- Protects legacy workout routes with a private bearer API key and the private plugin with owner-scoped OAuth.

## Why This Exists

Most workout trackers are built for screens, dashboards, and manual taps. This project is built for conversation. You can tell your GPT coach what you just did between sets, ask what to do next, and let the API preserve the structured training record behind the scenes.

That makes the GPT useful across sessions. It can see recent performance, avoid exercises that bothered your back or elbows, adjust volume when fatigue is high, and reference previous loads before prescribing the next set.

## Tech Stack

- Next.js App Router API routes under `app/api`
- PostgreSQL on Railway
- Prisma ORM
- TypeScript
- Zod validation
- Vercel deployment
- Bearer API key auth with `WORKOUT_API_KEY`

## Core Endpoints

- `POST /api/sessions`: create a workout session, including optional readiness signals.
- `PATCH /api/sessions/:id`: update session details, notes, end time, and signals.
- `POST /api/sessions/:id/signals`: update only readiness/recovery signals mid-workout.
- `GET /api/sessions/:id/signals`: fetch only readiness/recovery signals.
- `POST /api/sets/batch`: save confirmed sets together at exercise completion with atomic writes and retry receipts.
- `POST /api/sets`: legacy single-set logging; exercise names must already be approved.
- `GET /api/sessions/recent?limit=10`: fetch recent sessions with exercises, sets, and signals.
- `POST /api/activity-sessions`: create a standalone activity (cardio, sport, recovery, mobility).
- `GET /api/activity-sessions/recent?limit=20&type=run`: list recent activities; `type` filter is optional.
- `GET /api/activity-sessions/:id`, `PATCH /api/activity-sessions/:id`, `DELETE /api/activity-sessions/:id`: read, update, or delete one activity.
- `POST /api/activity-sessions/from-whoop`: **legacy/manual fallback**—create an activity from GPT-parsed WHOOP metrics (e.g. screenshot); prefer WHOOP OAuth + `POST /api/whoop/sync` for normal use (`source` defaults to `whoop_screenshot`).
- `GET /api/exercises/history?name=lat%20pulldown&limit=10`: fetch recent set history for an exercise.
- `GET /api/training-plan`: fetch the current weekly plan, next uncompleted slot, and workouts logged that week.
- `PUT /api/training-plan`: create or update a weekly plan. Slots store focus and exercise names only; loads and reps are chosen on the training day.
- `GET /api/openapi`: public OpenAPI schema for GPT Actions.

## Security Model

Legacy workout data routes use:

```http
Authorization: Bearer $WORKOUT_API_KEY
```

The separate `/api/plugin/mcp` endpoint requires an Auth0 access token for the Workout audience and pinned owner. Its public OAuth discovery endpoint contains no workout data.

Use a long random value for `WORKOUT_API_KEY` and set the same value in Vercel and your Custom GPT Action authentication settings.

## Local Setup

Install dependencies:

```bash
npm install
```

Create your local env file:

```bash
cp .env.example .env
```

Fill in:

```bash
DATABASE_URL="postgresql://USER:PASSWORD@HOST:PORT/DATABASE?schema=public"
WORKOUT_API_KEY="replace-with-a-long-random-secret"
WHOOP_CLIENT_ID="replace-with-whoop-client-id"
WHOOP_CLIENT_SECRET="replace-with-whoop-client-secret"
WHOOP_REDIRECT_URI="http://localhost:3000/api/auth/whoop/callback"
WHOOP_TOKEN_ENCRYPTION_KEY="replace-with-a-long-random-encryption-secret"
```

Apply migrations:

```bash
npx prisma migrate dev
```

Start the app:

```bash
npm run dev
```

### WHOOP OAuth on localhost

WHOOP allows multiple redirect URLs on one app. Add **`http://localhost:3000/api/auth/whoop/callback`** in the WHOOP developer console (in addition to your production `https://…/callback` if you use both).

For local testing, set **`WHOOP_REDIRECT_URI=http://localhost:3000/api/auth/whoop/callback`** in `.env`. If this variable still points at production, the authorize request will send the production URL while you are on `localhost`, and WHOOP will reject it unless that URL is the only one registered.

Then open **`http://localhost:3000/api/auth/whoop/start`**, sign in with WHOOP, and you should return to **`http://localhost:3000/dashboard`**. Tokens are written to whatever database **`DATABASE_URL`** uses (local Postgres or a shared cloud DB).

On Vercel, either set **`WHOOP_REDIRECT_URI`** to your real **`https://…/callback`**, or omit it and rely on the request host plus **`x-forwarded-proto`** so the default callback uses HTTPS behind the proxy.

## Deployment

Deploy to Vercel and set these environment variables:

- `DATABASE_URL`: Railway PostgreSQL public connection string.
- `WORKOUT_API_KEY`: private bearer token for your Custom GPT Action.
- `WHOOP_CLIENT_ID`: WHOOP OAuth client ID.
- `WHOOP_CLIENT_SECRET`: WHOOP OAuth client secret.
- `WHOOP_REDIRECT_URI`: exact WHOOP callback URL registered in the WHOOP dashboard. Production uses `https://workout-bot-virid.vercel.app/api/auth/whoop/callback`; local development uses `http://localhost:3000/api/auth/whoop/callback`.
- `WHOOP_TOKEN_ENCRYPTION_KEY`: long random secret used to encrypt stored WHOOP access and refresh tokens.

Run production migrations when needed:

```bash
npx prisma migrate deploy
```

One-time **Phase 1** backfill: create `ActivitySession` shells linked to existing `WorkoutSession` rows that do not have one yet (idempotent):

```bash
npm run backfill:strength-activities
```

See `docs/WHOOP_DATA_MODEL_PLAN.md` for context.

## Custom GPT Action Setup

1. Deploy the app to Vercel.
2. Open `https://YOUR_VERCEL_DOMAIN/api/openapi`.
3. Paste the returned JSON into the Custom GPT Action schema editor.
4. Configure Action authentication as bearer/API key auth using `WORKOUT_API_KEY`.
5. In your GPT instructions, tell it to read `/api/training-plan` before recommending a workout, select the next uncompleted slot, pass its `planSlotId` when creating the session, check exercise history before prescribing loads, adjust exercises and loads for current recovery, update readiness signals when pain or fatigue changes, and end the session when done. If no plan exists, have it propose one and save it only after approval. For non-strength work, prefer **WHOOP OAuth + sync** (`/api/whoop/status`, `/api/whoop/sync`, recent activities); use **`/api/activity-sessions/from-whoop`** only as a legacy fallback (e.g. screenshot parse). See `GPT/gpt-instructions.txt` and `GPT/coach-mcp-instructions.txt`.

## Session start recovery

Use the exact `slot.id` returned by the current training plan as `planSlotId`. A missing ID returns 409 with `error.details.code: PLAN_SLOT_NOT_FOUND` and instructions to refresh the plan. An occupied slot returns `PLAN_SLOT_IN_USE`; resume its existing workout instead of replacing it. If no slot matches the intended workout, omit `planSlotId`. Session creation and slot status changes are atomic, including requests without an idempotency key.

## Guided sets and saving

The coach proposes one exact set at a time. “Done” confirms that proposal; a completed deviation changes only the reported fields. Confirmed sets stay pending in the conversation until the exercise ends, the user says “save now,” or the workout ends. Superset transitions do not end an exercise. Pending sets are not durable until a batch succeeds.

Sets support optional `restSeconds`: the reported rest **before** that set, in whole seconds (zero is allowed). Unknown rest remains null; do not derive it from completion/save timestamps or backfill prescribed rests as actuals. Create requests can omit it; set updates accept null to clear it. Logging, recent sessions, exercise history, and coach context return the field.

`POST /api/sets/batch` (`logExerciseSets` in GPT Actions, `log_completed_sets` in MCP) accepts `{ sessionId, sets }`. Each of 1–100 sets contains `exerciseName`, a distinct stable `clientEventId`, and the existing optional set fields. All new sets and write receipts commit together. The response contains `sets` and `receipts` in request order (201 when any row is new, 200 when all are replayed). Retry unchanged IDs and payloads after uncertainty; an ID reused with changed data fails with 409. Corrections after saving use existing update operations. Supply actual completion timestamps when known; otherwise `completedAt` uses the database save time.

`GPT/workout-buddy-live-instructions.txt` is the compact live Custom GPT configuration. The other GPT files document REST/MCP coaching workflows. Deploy the batch endpoint first, refresh the existing Action schema from `/api/openapi`, then publish the GPT instructions. The guided workflow takes precedence over older per-turn retrieval/logging rules in uploaded `routing.md`.

Run batch integration tests against a disposable local PostgreSQL database named `workout_bot_batch_test`, after applying existing migrations:

```bash
TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55439/workout_bot_batch_test npm run test:sets
```

The suite refuses a remote database or a differently named database. It creates synthetic fixtures and tests the real REST handler, transactions, retries, corrections, validation, and OpenAPI. See `docs/GUIDED_SETS_VERIFICATION.md` for conversational acceptance checks.

## Example Requests

Create a session with readiness signals:

```bash
curl -X POST http://localhost:3000/api/sessions \
  -H "Authorization: Bearer $WORKOUT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "sessionType": "Pull",
    "goal": "Moderate volume back day",
    "readinessScore": 7,
    "energy": 7,
    "sleepQuality": "good",
    "lowBackPain": false,
    "elbowIrritation": "mild",
    "neckTightness": "moderate",
    "fatigueLevel": "high",
    "sorenessAreas": ["mid-back", "hamstrings"],
    "readinessNotes": "Slept poorly, low back feels okay"
  }'
```

Log a completed set:

```bash
curl -X POST http://localhost:3000/api/sets \
  -H "Authorization: Bearer $WORKOUT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "sessionId": "SESSION_ID",
    "exerciseName": "Lat Pulldown",
    "setNumber": 1,
    "weight": 120,
    "reps": 10,
    "rpe": 8
  }'
```

Update signals mid-workout:

```bash
curl -X POST http://localhost:3000/api/sessions/SESSION_ID/signals \
  -H "Authorization: Bearer $WORKOUT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "lowBackPain": true,
    "lowBackPainSeverity": "mild",
    "elbowIrritation": "none",
    "fatigueLevel": "high",
    "readinessNotes": "Back felt tight during warmup"
  }'
```

Fetch recent sessions with signals:

```bash
curl "http://localhost:3000/api/sessions/recent?limit=10" \
  -H "Authorization: Bearer $WORKOUT_API_KEY"
```

Fetch exercise history:

```bash
curl "http://localhost:3000/api/exercises/history?name=lat%20pulldown&limit=10" \
  -H "Authorization: Bearer $WORKOUT_API_KEY"
```

Fetch the OpenAPI schema:

```bash
curl "http://localhost:3000/api/openapi"
```

### Activity sessions (cardio, sport, recovery, WHOOP)

Activity data lives in its own table and API. It never nests under `WorkoutSession` payloads. You may set `relatedWorkoutSessionId` when an activity belongs to the same day or block as a strength session.

Pace and elevation are normalized at the API boundary. The database stores `paceSecondsPerKm` and `elevationGainMeters`; requests may send `paceMinutesPerMile`, `paceMinutesPerKm`, `paceSecondsPerMile`, `paceSecondsPerKm`, `elevationGainFeet`, or `elevationGainMeters`. `elevationLossMeters` is only stored when descent/loss data is explicitly provided.

**1. Run**

```bash
curl -X POST http://localhost:3000/api/activity-sessions \
  -H "Authorization: Bearer $WORKOUT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "type": "run",
    "modality": "outdoor easy",
    "startedAt": "2026-05-02T07:30:00.000Z",
    "durationMinutes": 40,
    "intensity": "moderate",
    "distanceMeters": 7200,
    "elevationGainFeet": 302,
    "paceMinutesPerMile": 8.94,
    "avgHeartRate": 132,
    "source": "manual",
    "notes": "Easy conversational pace"
  }'
```

**2. Surf**

```bash
curl -X POST http://localhost:3000/api/activity-sessions \
  -H "Authorization: Bearer $WORKOUT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "type": "surf",
    "modality": "ocean session",
    "startedAt": "2026-05-02T14:00:00.000Z",
    "durationMinutes": 90,
    "intensity": "high",
    "source": "manual"
  }'
```

**3. Sauna**

```bash
curl -X POST http://localhost:3000/api/activity-sessions \
  -H "Authorization: Bearer $WORKOUT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "type": "sauna",
    "modality": "dry sauna",
    "startedAt": "2026-05-02T19:00:00.000Z",
    "durationMinutes": 20,
    "intensity": "low",
    "avgHeartRate": 95,
    "source": "manual"
  }'
```

**4. Cold plunge**

```bash
curl -X POST http://localhost:3000/api/activity-sessions \
  -H "Authorization: Bearer $WORKOUT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "type": "cold_plunge",
    "modality": "ice bath",
    "startedAt": "2026-05-02T19:25:00.000Z",
    "durationMinutes": 3,
    "intensity": "moderate",
    "source": "manual"
  }'
```

**5. Zone 2 stairmaster**

```bash
curl -X POST http://localhost:3000/api/activity-sessions \
  -H "Authorization: Bearer $WORKOUT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "type": "zone2",
    "modality": "gym stair climber",
    "startedAt": "2026-05-02T06:00:00.000Z",
    "durationMinutes": 45,
    "intensity": "low",
    "avgHeartRate": 118,
    "source": "manual",
    "notes": "Zone 2 steady; nose breathing"
  }'
```

**6. Manual WHOOP import (legacy / fallback; prefer `/api/whoop/sync` when OAuth is connected)**

```bash
curl -X POST http://localhost:3000/api/activity-sessions/from-whoop \
  -H "Authorization: Bearer $WORKOUT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "type": "run",
    "modality": "outdoor run",
    "startedAt": "2026-05-02T07:15:00.000Z",
    "durationMinutes": 35,
    "avgHeartRate": 138,
    "maxHeartRate": 165,
    "calories": 320,
    "distanceMeters": 5200,
    "elevationGainMeters": 44,
    "elevationLossMeters": 41,
    "paceSecondsPerKm": 404,
    "strain": 8.4,
    "zone0Minutes": 2,
    "zone1Minutes": 6,
    "zone2Minutes": 20,
    "zone3Minutes": 6,
    "zone4Minutes": 1,
    "zone5Minutes": 0,
    "notes": "parsed from screenshot"
  }'
```

Optional link to a strength session (create a workout session first, then pass its `id`):

```bash
curl -X POST http://localhost:3000/api/activity-sessions \
  -H "Authorization: Bearer $WORKOUT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "type": "mobility",
    "startedAt": "2026-05-02T16:45:00.000Z",
    "relatedWorkoutSessionId": "WORKOUT_SESSION_ID",
    "source": "manual"
  }'
```

### WHOOP OAuth and sync

`GET /api/whoop/body-measurement` (API key required), or MCP
`get_whoop_body_measurement`, fetches the weight currently saved in WHOOP in kg
and lb, along with height and max heart rate. Existing connections must reconnect
via `/api/auth/whoop/start` to grant `read:body_measurement`. No weight history is
stored. `fetchedAt` is retrieval time; `measuredAt` is null because WHOOP does not
provide a measurement date.

After adding an Action, re-import `/api/openapi` in the Workout Buddy editor and
publish the update. GPT Actions permits at most 30 operations: this schema omits
the legacy single-set `logExerciseSet` action; use `logExerciseSets` for 1–100 sets.
The legacy REST endpoint remains available. `npm run test:whoop` checks the Action
budget and weight lookup behavior.

Start OAuth in the browser:

```bash
open "http://localhost:3000/api/auth/whoop/start"
```

WHOOP redirects back to `/api/auth/whoop/callback`, where the app exchanges the code server-side and stores encrypted access/refresh tokens. The authorization request includes `offline` so refresh tokens are available and safely rotated on refresh.

Sync WHOOP workouts into the existing `ActivitySession` table:

```bash
curl -X POST http://localhost:3000/api/whoop/sync \
  -H "Authorization: Bearer $WORKOUT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "start": "2026-05-01T00:00:00-07:00",
    "maxPages": 3
  }'
```

Check connection status:

```bash
curl http://localhost:3000/api/whoop/status \
  -H "Authorization: Bearer $WORKOUT_API_KEY"
```

List recent runs:

```bash
curl "http://localhost:3000/api/activity-sessions/recent?limit=20&type=run" \
  -H "Authorization: Bearer $WORKOUT_API_KEY"
```

## Data Notes

Exercise names are lightly normalized for lookup: whitespace is trimmed, repeated spaces are collapsed, and matching is lowercase. The original display name is preserved, so `Lat Pulldown` and ` lat   pulldown ` resolve to the same exercise without overwriting historical sets.

Historical sets are append-only through the public API. Logging a new set never overwrites old set data.

## Finger sensation journal and Iron Neck

Clear personal observations are saved in the user's own words, independently of workouts. No score or symptom category is required. Neck and forearm context stays in the description when mentioned. Before workouts the coach offers an optional finger check-in unless a current update already exists. Completed Iron Neck reports use the existing activity log with `type: mobility`, `modality: iron_neck`, `source: manual`, and routine notes such as “small session, eight rounds”; duration is optional.

- `POST /api/sensation-check-ins` (`recordSensationCheckIn` / MCP `record_sensation_check_in`): `{ description, clientEventId, observedAt?, timezone? }`. Current observations default to server time and America/Los_Angeles. Backdated timestamps require an offset. Descriptions preserve whitespace and wording (up to 10,000 characters).
- `PATCH /api/sensation-check-ins/:id` (`updateSensationCheckIn` / `update_sensation_check_in`): replace only provided description/time/timezone fields. Other fields, including observation time, are preserved.
- `DELETE /api/sensation-check-ins/:id` (`deleteSensationCheckIn` / `delete_sensation_check_in`): explicit user-requested deletion. MCP also requires `confirm: true`. Repeated deletion is safe, and old create retries cannot resurrect deleted entries.
- `GET /api/sensation-history` (`getSensationHistory` / `get_sensation_history`): separate newest-first `checkIns` and `ironNeckSessions` lists covering the last 28 LA calendar days including today. Supply both inclusive `startDate` and `endDate` (`YYYY-MM-DD`) for a different range. `limit` defaults to 200 per list (maximum 500); `truncated` flags incomplete lists. Linked and standalone Iron Neck activities both appear; other mobility does not.

All routes require the existing API key. Creates use stable `clientEventId` values and existing transactional write receipts: unchanged retries return 200, new entries return 201, conflicting payloads return 409. `POST /api/activity-sessions` now accepts an optional body `clientEventId` for GPT Actions in addition to its existing `idempotency-key` header; if both are provided they must match. Keep the same ID and payload on uncertain retries. A combined routine-and-sensation report uses two writes; disclose partial success and retry only the uncertain/failed write.

Missing entries mean unknown, not symptom-free days. The coach presents reported changes alongside sessions without inventing a causal relationship. Historical workout neck-tightness fields are not converted into journal entries. The feature adds no dashboard, scheduled reminders, or progression rules.

Run the integration suite only against a disposable local database named `workout_bot_sensation_test`, after applying migrations:

```bash
TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:55441/workout_bot_sensation_test npm run test:sensations
```

Deploy the additive migration and API before refreshing GPT Actions and the live instructions. See `docs/SENSATION_JOURNAL_VERIFICATION.md` for conversational checks and release evidence.

## Apple Health measurements

One iPhone Shortcut imports dated weight and body-fat percentage plus OMRON blood pressure and spot pulse after leaving VeSync or OMRON Connect. Import routes use a dedicated write-only key; the coach reads all four through `GET /api/health-measurements` or MCP `get_health_measurements`. See [setup and verification](docs/APPLE_HEALTH_SYNC.md). Re-import the GPT Action schema to enable `getHealthMeasurements`, which replaces the weight-only Action within the 30-operation budget. Existing weight-only and WHOOP REST/MCP interfaces remain available.
