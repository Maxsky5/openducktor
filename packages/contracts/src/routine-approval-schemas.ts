import { z } from "zod";

const textSchema = z.string();

/** What a new or resumed Routine will do. Each value is text that the user can read. */
export const routineApprovalDetailsSchema = z.strictObject({
  prompt: textSchema,
  scheduleText: textSchema,
  nextRunAt: z.iso.datetime(),
  timeZone: textSchema,
  model: textSchema,
  runner: textSchema,
  workLocation: textSchema,
  targetBranch: textSchema,
  role: textSchema.nullable(),
  sessionsToKeep: textSchema,
});
export type RoutineApprovalDetails = z.infer<typeof routineApprovalDetailsSchema>;

/** The change of a Routine that an agent asks for. A permission request of the host carries it. */
export const routineApprovalReviewSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.enum(["create", "resume"]),
    name: textSchema,
    details: routineApprovalDetailsSchema,
  }),
  z.strictObject({
    action: z.literal("update"),
    name: textSchema,
    changes: z.array(
      z.strictObject({ setting: textSchema, before: textSchema, after: textSchema }),
    ),
  }),
  z.strictObject({ action: z.enum(["pause", "delete"]), name: textSchema }),
]);
export type RoutineApprovalReview = z.infer<typeof routineApprovalReviewSchema>;
