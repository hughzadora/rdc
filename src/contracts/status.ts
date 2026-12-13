import { z } from "zod";

export const StatusSchema = z.object({
  installed: z.boolean(),
  version: z.string().nullable(),
  profile: z.string().nullable(),
  profileManagedByRdc: z.boolean(),
  service: z.enum(["running", "stopped", "not-installed", "failed", "absent", "unknown"]),
  autostart: z.enum(["enabled", "disabled", "unknown"]),
  ready: z.boolean(),
  tunnelPoll: z.string(),
  tunnelPollStatus: z.string(),
  mcpDiscovery: z.string(),
  discoveredTools: z.array(z.string()),
});
export type Status = z.infer<typeof StatusSchema>;

export const ProfileNameSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
