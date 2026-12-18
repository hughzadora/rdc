import { z } from "zod";

const StatusSchema = z.object({
  installed: z.boolean(),
  /** The version of the selected CLI. */
  version: z.string().nullable(),
  /** The version the registered service runs; null when it cannot be verified. */
  serviceVersion: z.string().nullable(),
  profile: z.string().nullable(),
  profileManagedByRdc: z.boolean(),
  service: z.enum(["running", "stopped", "not-installed", "failed", "absent", "unknown"]),
  autostart: z.enum(["enabled", "disabled", "unknown"]),
  ready: z.boolean(),
  tunnelPoll: z.string(),
  tunnelPollStatus: z.string(),
  mcpDiscovery: z.string(),
  discoveredTools: z.array(z.string()),
  /**
   * Completed tool calls in the bounded private activity window. This count is
   * retained evidence, not a lifetime total. A stdio channel skips the startup
   * `tools/list` probe, so `discoveredTools` can stay empty while calls succeed.
   */
  observedToolCalls: z
    .object({
      names: z.array(z.string()),
      retainedCount: z.number().int().nonnegative(),
      last: z
        .object({
          name: z.string(),
          ok: z.boolean(),
          elapsedMs: z.number().int().nonnegative(),
          at: z.string(),
        })
        .nullable(),
    })
    .nullable(),
});
export type Status = z.infer<typeof StatusSchema>;

export const APP_SCHEMA = {
  openapi: {
    enabled: true,
    title: "RDC local contracts",
    version: "1.0.0",
    artifact: "docs/openapi.json",
  },
  paths: {
    health: "/healthz",
    ready: "/readyz",
    "control-plane": "/health/control-plane",
    mcp: "/health/mcp",
    "response-delivery": "/health/response-delivery",
    dispatcher: "/health/dispatcher",
    queue: "/health/queue",
  },
  status: StatusSchema.meta({ id: "Status", description: "rdc status --json" }),
  profileName: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)
    .meta({ id: "ProfileName" }),
  health: z
    .object({
      state: z.string().optional(),
      status: z.string().optional(),
      details: z
        .object({ tools_list: z.object({ tool_names: z.array(z.string()).optional() }).optional() })
        .optional(),
    })
    .meta({ id: "TunnelHealth" }),
} as const;
