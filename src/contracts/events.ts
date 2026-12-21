import { z } from "zod";

const JsonRpcIdSchema = z.union([z.string().max(128), z.number().int().safe()]);

export const ActivityEventSchema = z
  .object({
    schemaVersion: z.literal(1),
    timestamp: z.string().datetime({ offset: true }),
    source: z.enum(["mcp", "tunnel", "systemd", "rdc"]),
    generation: z.string().min(1).max(64),
    seq: z.number().int().positive(),
    callId: z.string().min(1).max(64).optional(),
    jsonRpcId: JsonRpcIdSchema.optional(),
    tool: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/)
      .optional(),
    phase: z.enum(["received", "rejected", "running", "completed", "delivery"]),
    outcome: z.enum([
      "received",
      "rejected",
      "running",
      "local_succeeded",
      "local_failed",
      "cancelled",
      "interrupted_unknown",
      "accepted",
      "delivery_rejected",
      "delivery_unknown",
    ]),
    elapsedMs: z.number().int().nonnegative().optional(),
    target: z.string().max(512).optional(),
    processHandle: z.union([z.string().max(128), z.number().int().nonnegative()]).optional(),
    errorCode: z
      .string()
      .regex(/^[A-Za-z0-9_.-]{1,64}$/)
      .optional(),
    progressCount: z.number().int().nonnegative().optional(),
    deliveryEvidence: z.enum(["none", "tunnel_http_2xx", "tunnel_http_404", "unobserved"]),
  })
  .strict();

export type ActivityEvent = z.infer<typeof ActivityEventSchema>;
