# Workout Buddy starting context

`get_training_context` is the read-only starting point for Workout Buddy coaching. Existing fields and input limits remain available. It now also returns:

- `coachingContext`: owner-approved objectives, constraints, current briefing, actual approval date, provenance and version. Null means no context has been imported/approved; it does not mean there are no goals.
- `measurements`: latest and up to seven recent Apple Health weight/body-fat, complete OMRON blood-pressure and independent spot-pulse readings. Each retains its source and measurement time.
- `weightTrend`: up to 30 samples within the last seven Los Angeles calendar days from the latest scale source, averaged per observed day. Missing days are not filled; fewer than two observed days produces no change estimate. DEXA is never inserted into the scale trend.
- `bodyComposition`: latest and up to three dated DEXA scans, preserving provider identity, source, date, reported precision and unknown times/timezones.
- `sensations`: bounded recent finger observations and completed Iron Neck sessions, including truncation information.
- `availability`, `freshness`, `warnings`: distinguish failed reads, missing records, dated evidence and today's scored WHOOP sleep/recovery.

The existing plan, recent workouts/activities, exercise catalog/history and WHOOP records remain separate sources. A failed optional source does not erase other available context. A failed authoritative database-clock read still fails the request. Empty/truncated logs do not establish inactivity.

## Freshness policy

Age is calculated in Los Angeles calendar days from measurement time, never import time. Weight/body-fat readings older than two days and BP/spot pulse older than seven days are labeled stale. These are transparent coaching-context freshness rules, not clinical thresholds. Dates remain visible so the coach can use older evidence appropriately. Future-dated samples are flagged.

DEXA is a dated baseline with an age, not a daily reading subject to automatic expiry. Goals retain the actual approval date and never expire or change automatically. A recent WHOOP sync does not prove today's sleep/recovery is present or scored. The reader never starts a sync, calls a provider, creates a plan or writes records.

## Writes

`save_coaching_context` replaces the complete owner-approved objectives, constraints and briefing. Read first, show the exact changed content and retain unrelated material. Require actual user approval, `confirm=true`, `expectedVersion` (zero only for initial creation), an actual `approvedOn` date, source note and stable event ID. Tentative advice is not an adopted goal. A version conflict requires a fresh read and reconciliation, not changing only the version number.

`save_body_composition_scan` saves a requested DEXA record identified by `(provider, sourceRecordId)`. Use the same provider identity for corrections and the saved version; a different event ID cannot silently duplicate or overwrite the same scan. Preserve a date-only scan as a date: do not manufacture midnight UTC or infer a timezone. The snapshot includes the latest three scans; correcting an older scan requires retrieving its saved version from the database first. Neither write modifies workouts, home-scale readings or the weekly plan. Both use existing transactional write receipts and safe retries.

## Private baseline import

The repository is public. Personal evidence must stay outside tracked files, plugin source and migrations. `private-data/` and the private coaching references are ignored. No personal defaults are embedded in code.

Prepare a private JSON object with optional `coachingContext` (the complete save-tool input) and a `scans` array (complete scan-save inputs). Every logical record needs its own stable `clientEventId`; retain the same file on retries. Dates, source identifiers and contents come from the original approved documents/reports. Importing historical goals does not change their approval date.

Validate without connecting to a database:

```bash
npm run import:coaching-context -- --file=/absolute/private/baseline.json
```

After deploying the additive migration, explicitly select the intended database and apply:

```bash
npm run import:coaching-context -- --file=/absolute/private/baseline.json --apply --expect-host=EXPECTED_DATABASE_HOST
```

Each record and its receipt are transactional; the file is not one atomic batch. A partial failure prints completed record IDs/versions. Retry the identical file to resume safely; do not generate new event IDs. Read `get_training_context` afterward to confirm the current profile version and scans. Import and re-read must use the intended private environment.

## Rollout and verification

1. Apply the additive migration and deploy the backend. Existing clients can continue using their tools.
2. Import the approved private context and scan records, then verify readback.
3. Package/upload the private skill update to the existing registered app. The source registration targets version 1.3.0; local packaging alone does not update the installed plugin.
4. In a new Workout Buddy conversation, verify starting-context retrieval, actual dates, gaps and dated objectives. Refresh on a new local day and relevant saves/syncs; do not repeatedly fetch between sets. Skills cannot guarantee execution in unrelated ChatGPT chats.

## ChatGPT project startup

Use [the project instructions template](../GPT/workout-buddy-project-instructions.txt) in the Workout Buddy ChatGPT project's instructions. This routes new project conversations to the installed private plugin and live context. The template contains behavior only; personal goals, health measurements, the briefing and private project identifiers are not stored in Git.

After live context and scan readback are verified, superseded project attachments can be removed with owner approval. Preserve private backups first. An old PDF or goals snapshot must not remain the authority for current measurements or goals.

December 22, 2026 acceptance: a fresh Workout Buddy project conversation used a natural opening question plus explicit read-only/no-sync restrictions. The prompt did not name a tool or provide expected context values. The visible activity showed Workout Buddy and Health retrieval; the response identified the current saved context version, dated DEXA history, separate stale scale readings, training preferences and missing WHOOP coverage. It reported no record changes or WHOOP sync. This verifies one fresh-conversation startup in that project, not execution in every unrelated chat or a legacy Custom GPT.

To repeat the check, start a new chat inside the configured project and ask what to focus on, explicitly prohibiting saves and synchronization. Inspect the visible tool activity and returned context before calling startup verified. A separately configured legacy Custom GPT still needs its own Action/MCP setup and instructions; the project template does not update it automatically.

Run `test:training-context` against a disposable local `workout_bot_context_test` database after migrations. Tests cover real persistence, retries, competing version writes, scan corrections/order, source separation, read-only behavior, unscored readiness and partial source failure. `test:plugin` checks discovery and read-only denial of the new writes. Also run TypeScript, targeted lint and a production build.

If rolling back the application, retain the additive tables and private records; older code ignores them. Do not drop personal evidence as part of a code rollback.
