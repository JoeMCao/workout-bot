import { READ_SCOPE, WRITE_SCOPE } from "@/lib/plugin-auth";
import { createMcpHandler } from "mcp-handler";
import { z } from "zod";
import { ServiceError, WriteConflictError } from "@/lib/services/errors";
import {
  createActivitySession,
  deleteActivitySession,
  getActivitySession,
  listRecentActivitySessions,
  updateActivitySession
} from "@/lib/services/activity";
import {
  getRecoveryContext,
  getTrainingContext
} from "@/lib/services/planning";
import { getTrainingPlan, saveTrainingPlan } from "@/lib/services/training-plan";
import { getWeeklyTrainingReview } from "@/lib/services/weekly-training-review";
import {
  createApprovedExercise,
  listApprovedExercises
} from "@/lib/services/exercise-catalog";
import {
  createCompletedSet,
  createCompletedSets,
  createWorkoutSession,
  getDatabaseTime,
  getExerciseHistory,
  getWorkoutSession,
  getWorkoutSignals,
  patchSessionExerciseSets,
  updateExerciseSet,
  updateWorkoutSession,
  updateWorkoutSignals
} from "@/lib/services/workout";
import { DEFAULT_USER_TIMEZONE } from "@/lib/time";
import { recordSensationCheckInSchema, updateSensationCheckInSchema, sensationHistorySchema } from "@/lib/sensation-validation";
import { createSensationCheckIn, updateSensationCheckIn, deleteSensationCheckIn, getSensationHistory } from "@/lib/services/sensation";
import {
  activityTypeSchema,
  createActivitySessionSchema,
  createApprovedExerciseSchema,
  createSessionSchema,
  createSetSchema,
  createSetsBatchSchema,
  patchSessionExerciseSetsSchema,
  sessionSignalsSchema,
  updateActivitySessionSchema,
  updateSetSchema,
  updateSessionSchema,
  saveTrainingPlanSchema
} from "@/lib/validation";
import {
  getWhoopStatus,
  syncWhoopWorkouts
} from "@/lib/whoop/sync";
import { syncWhoopHealthContext } from "@/lib/whoop/health-context-sync";
import { getHealthMeasurements } from "@/lib/services/health-measurements";
import { saveCoachingContext, saveBodyCompositionScan } from "@/lib/services/coaching-context";
import { saveCoachingContextSchema, saveBodyCompositionScanSchema } from "@/lib/coaching-context-validation";
import { getBodyWeight } from "@/lib/services/body-weight";
import { getWhoopBodyMeasurement } from "@/lib/whoop/body-measurement";
import { WhoopSyncError } from "@/lib/whoop/sync-error";
import { createWhoopSyncLogger } from "@/lib/whoop/sync-log";

const clientEventId = z.string().trim().min(1).max(200);
const id = z.string().trim().min(1);
const limit = z.number().int().min(1).max(50).optional();
const syncInput = {
  start: z.string().datetime({ offset: true }).optional(),
  end: z.string().datetime({ offset: true }).optional(),
  maxPages: z.number().int().min(1).max(20).optional()
};

function jsonText(value: unknown) {
  return JSON.stringify(value);
}

function ok(value: unknown) {
  return {
    content: [{ type: "text" as const, text: jsonText(value) }]
  };
}

function updatedReceipt(operation: string, entityType: string, entityId: string) {
  return { status: "updated" as const, operation, entityType, entityId };
}

function deletedReceipt(operation: string, entityType: string, entityId: string) {
  return { status: "deleted" as const, operation, entityType, entityId };
}

function errorResult(error: unknown) {
  if (error instanceof z.ZodError) {
    return { isError: true, content: [{ type: "text" as const,
      text: jsonText({ error: "Invalid tool input", code: "VALIDATION_ERROR", details: error.flatten() }) }] };
  }
  if (error instanceof WriteConflictError) {
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: jsonText({
            error: error.message,
            code: error.code
          })
        }
      ]
    };
  }

  if (error instanceof ServiceError) {
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: jsonText({
            error: error.message,
            code: error.code
          })
        }
      ]
    };
  }

  if (error instanceof WhoopSyncError) {
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: jsonText({ error: error.message, code: error.code })
        }
      ]
    };
  }

  console.error(error);
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: jsonText({ error: "Internal server error" })
      }
    ]
  };
}

export function createWorkoutMcpHandler(scopes: readonly string[], oauthResource?: string) {
  // The legacy key-based endpoint must not advertise OAuth to existing clients.
  const secure = (scope: string) => oauthResource
    ? { _meta: { securitySchemes: [{ type: "oauth2", scopes: [scope] }] } }
    : {};
  async function callTool<T>(callback: () => Promise<T>, scope = WRITE_SCOPE) {
    if (!scopes.includes(scope)) {
      return {
        isError: true,
        ...(oauthResource ? { _meta: { "mcp/www_authenticate": [
          `Bearer resource_metadata="${new URL("/.well-known/oauth-protected-resource", oauthResource)}", scope="${scope}", error="insufficient_scope"`
        ] } } : {}),
        content: [{ type: "text" as const,
          text: jsonText({ error: "Missing Workout Buddy permission", code: "INSUFFICIENT_SCOPE", requiredScope: scope }) }]
      };
    }
    try { return ok(await callback()); } catch (error) { return errorResult(error); }
  }
  const readTool = <T>(callback: () => Promise<T>) => callTool(callback, READ_SCOPE);
  return createMcpHandler(
  (server) => {
    server.registerTool("record_sensation_check_in", {
      title: "Record Sensation Check-in",
      description: "Save a clear personal report of finger sensations and any neck/forearm context, in the user's own words. No required score or category. Never save hypothetical reports. Reuse clientEventId and payload on retries.",
      inputSchema: recordSensationCheckInSchema.shape,
      ...secure(WRITE_SCOPE),
      annotations: { idempotentHint: true, openWorldHint: false }
    }, ({ clientEventId, ...body }) => callTool(async () => {
      const result = await createSensationCheckIn(body, { clientEventId, source: "mcp" });
      return { checkIn: result.value, receipt: result.receipt };
    }));

    server.registerTool("update_sensation_check_in", {
      title: "Correct Sensation Check-in",
      description: "Correct one saved observation, preserving unspecified fields and the original observation time.",
      inputSchema: { checkInId: id, ...updateSensationCheckInSchema.shape },
      ...secure(WRITE_SCOPE),
      annotations: { idempotentHint: true, openWorldHint: false }
    }, ({ checkInId, ...body }) => callTool(async () => ({
      checkIn: await updateSensationCheckIn(checkInId, body),
      receipt: updatedReceipt("update_sensation_check_in", "SensationCheckIn", checkInId)
    })));

    server.registerTool("delete_sensation_check_in", {
      title: "Delete Sensation Check-in",
      description: "Delete one observation only at the user's explicit request. Requires confirm=true.",
      inputSchema: { checkInId: id, confirm: z.literal(true) },
      ...secure(WRITE_SCOPE),
      annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: false }
    }, ({ checkInId }) => callTool(() => deleteSensationCheckIn(checkInId)));

    server.registerTool("get_sensation_history", {
      title: "Get Finger Sensations and Iron Neck History",
      description: "Retrieve observations and completed Iron Neck sessions, newest first. Defaults to 28 Los Angeles calendar days including today. Explicit startDate/endDate are inclusive. Missing entries are unknown; respect truncation flags. No causal inference.",
      inputSchema: sensationHistorySchema.shape,
      ...secure(READ_SCOPE),
      annotations: { readOnlyHint: true, openWorldHint: false }
    }, (input) => readTool(() => getSensationHistory(input)));

    server.registerTool(
      "get_current_time",
      {
        title: "Get Current Time",
        description: "Return database time and the user's configured timezone.",
        ...secure(READ_SCOPE),
        annotations: { readOnlyHint: true, openWorldHint: false }
      },
      () => readTool(async () => ({
        dbNow: await getDatabaseTime(),
        timezone: DEFAULT_USER_TIMEZONE
      }))
    );

    server.registerTool(
      "get_training_context",
      {
        title: "Get Training Context",
        description:
          "Load at the start of every Workout Buddy coaching conversation and refresh on a new Los Angeles day or relevant saves. Returns approved objectives/briefing, weekly plan, recent actuals, dated health measurements and weight trend, DEXA baselines, finger/Iron Neck history, WHOOP sleep/recovery and explicit freshness/gaps. Read-only; does not sync WHOOP. Unavailable is not empty, and sync time is not measurement time.",
        inputSchema: {
          sessionLimit: z.number().int().min(1).max(10).optional(),
          activityLimit: z.number().int().min(1).max(20).optional(),
          exerciseNames: z.array(z.string().trim().min(1)).max(5).optional(),
          recoveryDays: z.number().int().min(1).max(14).optional()
        },
        ...secure(READ_SCOPE),
        annotations: { readOnlyHint: true, openWorldHint: false }
      },
      (args) => readTool(() => getTrainingContext(args))
    );

    server.registerTool("save_coaching_context", {
      title: "Save Approved Coaching Context",
      description: "Save a complete briefing, objectives and constraints only after the user approves the exact content. Read get_training_context first; preserve unrelated goals and restrictions. expectedVersion=0 creates, otherwise use the current version. Keep measurements in their own records. approvedOn is the actual approval date, never assumed from import time. Reuse clientEventId and payload on retries; re-read after saving.",
      inputSchema: saveCoachingContextSchema.shape,
      ...secure(WRITE_SCOPE),
      annotations: { idempotentHint: true, openWorldHint: false }
    }, (input) => callTool(async () => {
      const result = await saveCoachingContext(input);
      return { coachingContext: result.value, receipt: result.receipt };
    }));

    server.registerTool("save_body_composition_scan", {
      title: "Save Body Composition Scan",
      description: "Save a user-requested DEXA scan with provider identity, source and actual scan date. Use expectedVersion=0 for a new scan; use the saved version for an explicitly requested correction. Keep home-scale readings separate; never invent timezone or exact time. Lean tissue is not muscle alone and RMR is estimated. Reuse the same clientEventId and payload on retries; re-read get_training_context to verify.",
      inputSchema: saveBodyCompositionScanSchema.shape,
      ...secure(WRITE_SCOPE),
      annotations: { idempotentHint: true, openWorldHint: false }
    }, (input) => callTool(async () => {
      const result = await saveBodyCompositionScan(input);
      return { scan: result.value, receipt: result.receipt };
    }));

    server.registerTool(
      "get_weekly_training_review",
      {
        title: "Get Weekly Training Review",
        description:
          "Summarize one week of actual strength, intentional cardio, walks, Zone 2, heat, surf, sleep, and recovery data. Defaults to the prior week and keeps walks and surf separate from prescribed training targets.",
        inputSchema: {
          weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
        },
        ...secure(READ_SCOPE),
        annotations: { readOnlyHint: true, openWorldHint: false }
      },
      (args) => readTool(() => getWeeklyTrainingReview(args))
    );

    server.registerTool(
      "list_approved_exercises",
      {
        title: "List Approved Exercises",
        description:
          "Read the canonical exercise catalog, aliases, usage counts, and last-performed dates. Use this before proposing a training plan.",
        ...secure(READ_SCOPE),
        annotations: { readOnlyHint: true, openWorldHint: false }
      },
      () => readTool(async () => ({ exercises: await listApprovedExercises() }))
    );

    server.registerTool(
      "create_approved_exercise",
      {
        title: "Create Approved Exercise",
        description:
          "Create one genuinely new canonical exercise only after the user explicitly approves it. Never use this to bypass an unknown or ambiguous exercise error.",
        inputSchema: { ...createApprovedExerciseSchema.shape, clientEventId },
        ...secure(WRITE_SCOPE),
        annotations: { idempotentHint: true, openWorldHint: false }
      },
      ({ clientEventId: eventId, ...body }) => callTool(async () => {
        const parsed = createApprovedExerciseSchema.parse(body);
        const result = await createApprovedExercise(parsed, {
          clientEventId: eventId,
          source: "mcp"
        });
        return {
          exercise: {
            id: result.value.id,
            name: result.value.name,
            aliases: result.value.aliases.map((alias) => alias.name)
          },
          receipt: result.receipt
        };
      })
    );

    server.registerTool(
      "get_current_week_plan",
      {
        title: "Get Current Week Plan",
        description:
          "Read the current weekly plan, planned exercise names, slot progress, and workouts logged in the same week.",
        inputSchema: {
          weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
        },
        ...secure(READ_SCOPE),
        annotations: { readOnlyHint: true, openWorldHint: false }
      },
      (args) => readTool(() => getTrainingPlan(args))
    );

    server.registerTool(
      "save_training_plan",
      {
        title: "Save Training Plan",
        description:
          "Create or update one weekly plan with aggregate strength/cardio/Zone 2/heat targets plus dated strength slots. Store exercise names only; choose loads and substitutions from current recovery and logged history on the training day.",
        inputSchema: { ...saveTrainingPlanSchema.shape, clientEventId },
        ...secure(WRITE_SCOPE),
        annotations: { idempotentHint: true, openWorldHint: false }
      },
      ({ clientEventId: eventId, ...body }) => callTool(async () => {
        const parsed = saveTrainingPlanSchema.parse(body);
        const result = await saveTrainingPlan(parsed, {
          clientEventId: eventId,
          source: "mcp"
        });
        return { plan: result.value, receipt: result.receipt };
      })
    );

    server.registerTool(
      "get_workout_session",
      {
        title: "Get Workout Session",
        description: "Read one workout session and its logged sets.",
        inputSchema: { sessionId: id },
        ...secure(READ_SCOPE),
        annotations: { readOnlyHint: true, openWorldHint: false }
      },
      ({ sessionId }) => readTool(async () => ({ session: await getWorkoutSession(sessionId) }))
    );

    server.registerTool(
      "get_exercise_history",
      {
        title: "Get Exercise History",
        description: "Read recent logged sets matching an exercise name.",
        inputSchema: { name: z.string().trim().min(1), limit },
        ...secure(READ_SCOPE),
        annotations: { readOnlyHint: true, openWorldHint: false }
      },
      ({ name, limit: requestedLimit }) => readTool(async () => ({
        query: name.trim(),
        sets: (await getExerciseHistory(name, requestedLimit)).map((set) => ({
          id: set.id,
          exerciseName: set.exercise.name,
          session: set.session,
          setNumber: set.setNumber,
          weight: set.weight,
          reps: set.reps,
          rpe: set.rpe,
          rir: set.rir,
          restSeconds: set.restSeconds,
          painFlag: set.painFlag,
          painNotes: set.painNotes,
          notes: set.notes,
          completedAt: set.completedAt
        }))
      }))
    );

    server.registerTool(
      "start_workout_session",
      {
        title: "Start Workout Session",
        description:
          "Create a workout session with the exact slot.id from get_current_week_plan. If PLAN_SLOT_NOT_FOUND, refresh the plan and retry with a real ID, or omit planSlotId if no slot matches. If PLAN_SLOT_IN_USE, resume the existing session. Supply a new clientEventId for each logical session and retain the receipt.",
        inputSchema: { ...createSessionSchema.shape, clientEventId },
        ...secure(WRITE_SCOPE),
        annotations: { idempotentHint: true, openWorldHint: false }
      },
      ({ clientEventId: eventId, ...body }) => callTool(async () => {
        const result = await createWorkoutSession(body, {
          clientEventId: eventId,
          source: "mcp"
        });
        return { session: result.value, receipt: result.receipt };
      })
    );

    server.registerTool(
      "log_completed_sets",
      {
        title: "Save Completed Sets Together",
        description: "Save confirmed sets in one atomic batch when an exercise ends, the workout ends, or the user asks to save now. Do not call between sets. Supply one stable clientEventId per set; retry unchanged IDs and data after uncertainty. Never save an unconfirmed prescription.",
        inputSchema: createSetsBatchSchema,
        ...secure(WRITE_SCOPE),
        annotations: { idempotentHint: true, openWorldHint: false }
      },
      (body) => callTool(() => createCompletedSets(body, "mcp"))
    );

    server.registerTool(
      "log_completed_set",
      {
        title: "Log Completed Set",
        description:
          "Legacy single-set write; prefer log_completed_sets at exercise completion. Persist one completed exercise set. exerciseName must describe the movement actually performed, even when it differs from the weekly plan; keep mechanically distinct variations such as chest-supported and one-arm rows separate. Supply a unique clientEventId and retain the receipt.",
        inputSchema: { ...createSetSchema.shape, clientEventId },
        ...secure(WRITE_SCOPE),
        annotations: { idempotentHint: true, openWorldHint: false }
      },
      ({ clientEventId: eventId, ...body }) => callTool(async () => {
        const result = await createCompletedSet(body, {
          clientEventId: eventId,
          source: "mcp"
        });
        return { set: result.value, receipt: result.receipt };
      })
    );

    server.registerTool(
      "update_workout_session",
      {
        title: "Update Workout Session",
        description: "Update workout metadata, signals, or completion time.",
        inputSchema: { sessionId: id, ...updateSessionSchema.shape },
        ...secure(WRITE_SCOPE),
        annotations: { idempotentHint: true, openWorldHint: false }
      },
      ({ sessionId, ...body }) => callTool(async () => {
        const session = await updateWorkoutSession(sessionId, body);
        return {
          session,
          receipt: updatedReceipt("update_workout_session", "WorkoutSession", session.id)
        };
      })
    );

    server.registerTool(
      "update_workout_signals",
      {
        title: "Update Workout Signals",
        description: "Update readiness, pain, soreness, fatigue, and WHOOP signal fields.",
        inputSchema: { sessionId: id, ...sessionSignalsSchema.shape },
        ...secure(WRITE_SCOPE),
        annotations: { idempotentHint: true, openWorldHint: false }
      },
      ({ sessionId, ...body }) => callTool(async () => {
        const signals = await updateWorkoutSignals(sessionId, body);
        return {
          signals,
          receipt: updatedReceipt("update_workout_signals", "WorkoutSession", signals.id)
        };
      })
    );

    server.registerTool(
      "update_exercise_set",
      {
        title: "Update Exercise Set",
        description: "Correct an existing set, including exercise name and execution notes.",
        inputSchema: { setId: id, ...updateSetSchema.shape },
        ...secure(WRITE_SCOPE),
        annotations: { idempotentHint: true, openWorldHint: false }
      },
      ({ setId, ...body }) => callTool(async () => {
        const set = await updateExerciseSet(setId, body);
        return {
          set,
          receipt: updatedReceipt("update_exercise_set", "ExerciseSet", set.id)
        };
      })
    );

    server.registerTool(
      "patch_session_exercise_sets",
      {
        title: "Patch Session Exercise Sets",
        description: "Correct an exercise name or append qualitative notes to all matching sets in a session.",
        inputSchema: {
          sessionId: id,
          exerciseId: id,
          ...patchSessionExerciseSetsSchema.shape
        },
        ...secure(WRITE_SCOPE),
        annotations: { idempotentHint: true, openWorldHint: false }
      },
      ({ sessionId, exerciseId, ...body }) => callTool(async () => {
        const sets = await patchSessionExerciseSets(sessionId, exerciseId, body);
        return {
          sessionId,
          exerciseId: sets[0]?.exerciseId ?? exerciseId,
          sets,
          receipt: updatedReceipt(
            "patch_session_exercise_sets",
            "ExerciseSet",
            sets[0]?.exerciseId ?? exerciseId
          )
        };
      })
    );

    server.registerTool(
      "finish_workout_session",
      {
        title: "Finish Workout Session",
        description: "Set the workout's endedAt timestamp; defaults to the current server time.",
        inputSchema: { sessionId: id, endedAt: z.string().datetime({ offset: true }).optional() },
        ...secure(WRITE_SCOPE),
        annotations: { idempotentHint: true, openWorldHint: false }
      },
      ({ sessionId, endedAt }) => callTool(async () => {
        const session = await updateWorkoutSession(sessionId, {
          endedAt: endedAt ?? new Date().toISOString()
        });
        return {
          session,
          receipt: updatedReceipt("finish_workout_session", "WorkoutSession", session.id)
        };
      })
    );

    server.registerTool(
      "get_recent_activity_sessions",
      {
        title: "Get Recent Activity Sessions",
        description: "Read recent standalone activity sessions, optionally filtered by canonical type.",
        inputSchema: { limit, type: activityTypeSchema.optional() },
        ...secure(READ_SCOPE),
        annotations: { readOnlyHint: true, openWorldHint: false }
      },
      ({ limit: requestedLimit, type }) => readTool(async () => ({
        activities: await listRecentActivitySessions({ limit: requestedLimit, type })
      }))
    );

    server.registerTool(
      "get_activity_session",
      {
        title: "Get Activity Session",
        description: "Read one activity session and its related workout summary, if linked.",
        inputSchema: { activityId: id },
        ...secure(READ_SCOPE),
        annotations: { readOnlyHint: true, openWorldHint: false }
      },
      ({ activityId }) => readTool(async () => ({ activity: await getActivitySession(activityId) }))
    );

    server.registerTool(
      "record_activity_session",
      {
        title: "Record Activity Session",
        description:
          "Save completed Iron Neck reports automatically as type=mobility, modality=iron_neck, with the user's routine description in notes and optional minutes. Other manual activities require a log/save request; prefer WHOOP sync. Never save plans as completed. Reuse clientEventId and payload on retries.",
        inputSchema: { ...createActivitySessionSchema.shape, clientEventId },
        ...secure(WRITE_SCOPE),
        annotations: { idempotentHint: true, openWorldHint: false }
      },
      ({ clientEventId: eventId, ...body }) => callTool(async () => {
        const result = await createActivitySession(body, {
          clientEventId: eventId,
          source: "mcp",
          mode: "manual"
        });
        return { activity: result.value, receipt: result.receipt };
      })
    );

    server.registerTool(
      "update_activity_session",
      {
        title: "Update Activity Session",
        description: "Correct or enrich an existing activity session.",
        inputSchema: { activityId: id, ...updateActivitySessionSchema.shape },
        ...secure(WRITE_SCOPE),
        annotations: { idempotentHint: true, openWorldHint: false }
      },
      ({ activityId, ...body }) => callTool(async () => {
        const activity = await updateActivitySession(activityId, body);
        return {
          activity,
          receipt: updatedReceipt("update_activity_session", "ActivitySession", activity.id)
        };
      })
    );

    server.registerTool(
      "delete_activity_session",
      {
        title: "Delete Activity Session",
        description: "Delete one activity session. Requires confirm=true and should require explicit client approval.",
        inputSchema: { activityId: id, confirm: z.literal(true) },
        ...secure(WRITE_SCOPE),
        annotations: { destructiveHint: true, openWorldHint: false }
      },
      ({ activityId }) => callTool(async () => {
        await deleteActivitySession(activityId);
        return {
          ok: true,
          activityId,
          receipt: deletedReceipt("delete_activity_session", "ActivitySession", activityId)
        };
      })
    );

    server.registerTool(
      "get_recovery_context",
      {
        title: "Get Recovery Context",
        description: "Read persisted WHOOP sleep and recovery rows by Los Angeles calendar date. Does not sync WHOOP.",
        inputSchema: {
          anchorDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
          days: z.number().int().min(1).max(14).optional()
        },
        ...secure(READ_SCOPE),
        annotations: { readOnlyHint: true, openWorldHint: false }
      },
      (args) => readTool(() => getRecoveryContext(args))
    );

    server.registerTool(
      "get_whoop_status",
      {
        title: "Get WHOOP Status",
        description: "Read WHOOP connection, scopes, and persisted sync status without exposing tokens.",
        ...secure(READ_SCOPE),
        annotations: { readOnlyHint: true, openWorldHint: false }
      },
      () => readTool(async () => ({ whoop: await getWhoopStatus() }))
    );

    server.registerTool(
      "get_health_measurements",
      {
        title: "Get Weight, Body Fat, Blood Pressure and Pulse",
        description: "Read dated Apple Health weight and body-fat percentage plus OMRON blood pressure and spot pulse. Use measuredAt, never import time. Each latest may be stale or null. BP pairs match exact source/time; unmatched components are counted. Do not equate spot pulse with WHOOP resting heart rate or assume it belongs to the latest BP reading.",
        inputSchema: { limit: z.number().int().min(1).max(30).optional() },
        ...secure(READ_SCOPE),
        annotations: { readOnlyHint: true, openWorldHint: false }
      },
      (args) => readTool(async () => getHealthMeasurements(args.limit))
    );

    server.registerTool(
      "get_body_weight",
      {
        title: "Get Dated Body Weight",
        description: "Read the latest and recent Apple Health weight readings synced from the user's iPhone. Use measuredAt for weigh-in time; receivedAt and fetchedAt are not measurement dates. latest is null if nothing has synced. Report stale readings with their actual date.",
        inputSchema: { limit: z.number().int().min(1).max(30).optional() },
        ...secure(READ_SCOPE),
        annotations: { readOnlyHint: true, openWorldHint: false }
      },
      (args) => readTool(async () => getBodyWeight(args.limit))
    );

    server.registerTool(
      "get_whoop_body_measurement",
      {
        title: "Get WHOOP Body Measurements",
        description: "Fetch the current weight (kg and lb), height, and max heart rate saved in WHOOP. Requires body measurement permission; reconnect if missing. fetchedAt is retrieval time, not measurement time. WHOOP supplies no measurement date or weight history.",
        ...secure(READ_SCOPE),
        annotations: { readOnlyHint: true, openWorldHint: true }
      },
      () => readTool(async () => ({ bodyMeasurement: await getWhoopBodyMeasurement() }))
    );

    server.registerTool(
      "sync_whoop_workouts",
      {
        title: "Sync WHOOP Workouts",
        description: "Explicitly synchronize WHOOP workouts into idempotent ActivitySession records. Never creates exercise sets.",
        inputSchema: syncInput,
        ...secure(WRITE_SCOPE),
        annotations: { idempotentHint: true, openWorldHint: true }
      },
      (args) => callTool(async () => ({
        result: await syncWhoopWorkouts({
          ...args,
          log: createWhoopSyncLogger({ userId: null })
        })
      }))
    );

    server.registerTool(
      "sync_whoop_recovery",
      {
        title: "Sync WHOOP Recovery",
        description: "Explicitly synchronize WHOOP sleep and recovery context. Call get_recovery_context afterward.",
        inputSchema: syncInput,
        ...secure(WRITE_SCOPE),
        annotations: { idempotentHint: true, openWorldHint: true }
      },
      (args) => callTool(async () => ({
        result: await syncWhoopHealthContext({
          ...args,
          log: createWhoopSyncLogger({ userId: null })
        }),
        whoop: await getWhoopStatus()
      }))
    );

    server.registerTool(
      "import_whoop_activity_fallback",
      {
        title: "Import WHOOP Activity Fallback",
        description:
          "Fallback for screenshot or historical WHOOP activity import when OAuth sync is unavailable. Never creates exercise sets.",
        inputSchema: { ...createActivitySessionSchema.shape, clientEventId },
        ...secure(WRITE_SCOPE),
        annotations: { idempotentHint: true, openWorldHint: false }
      },
      ({ clientEventId: eventId, ...rawBody }) => callTool(async () => {
        const body = createActivitySessionSchema.parse({
          ...rawBody,
          source: rawBody.source ?? "whoop_screenshot"
        });
        const result = await createActivitySession(body, {
          clientEventId: eventId,
          source: "mcp",
          mode: "whoop"
        });
        return { activity: result.value, receipt: result.receipt };
      })
    );
  },
  {
    serverInfo: { name: "workout-bot", version: "0.1.0" },
    instructions: oauthResource
      ? "Use the installed Workout Buddy skill for coaching. Default to one exact full exercise block with labeled warm-up and working sets. Done confirms only the uniquely active block, never a daily preview or next exercise. Save confirmed blocks immediately with log_completed_sets and stable event IDs; require successful receipts before claiming saved. Offer one-set mode when requested; save pending confirmations at exercise completion, save now, or workout end. Clear personal finger observations use record_sensation_check_in; completed Iron Neck routines use record_activity_session. Read history when planning; never invent completed work or silently reschedule the plan. WHOOP is advisory and never proves a strength set."
      : "Propose one exact set at a time. Done confirms only that set; completed deviations override stated fields. Keep set confirmations pending without routine tools between sets; clear finger sensation reports are saved immediately with record_sensation_check_in. Completed Iron Neck reports use record_activity_session with type=mobility, modality=iron_neck and notes in the user's words. Read get_sensation_history before workouts; offer an optional finger check-in unless today's update exists. Save with log_completed_sets at exercise completion, explicit save now, or workout end; require successful receipts before claiming saved. Use history when planning. WHOOP recovery is advisory and never proves a strength set.",
    capabilities: { logging: {} }
  }
);

}
