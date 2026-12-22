import { APP_SCHEMA } from "../contracts/status.js";
import { z } from "zod";

const poll = z.object({
  state: z.literal("polling"),
  status: z.literal("ok"),
  details: z.object({
    last_success: z
      .string()
      .datetime()
      .refine((value) => Date.parse(value) > 0),
    consecutive_failures: z.literal(0),
    configured_wait_seconds: z.number().positive(),
  }),
});

// A local listener is not evidence that the first control-plane poll finished.
export async function pollConfirmed(base: URL, started: number): Promise<boolean> {
  try {
    const response = await fetch(new URL(APP_SCHEMA.paths["control-plane"], base), {
      redirect: "error",
      signal: AbortSignal.timeout(800),
    });
    if (!response.ok) return false;
    const data = poll.safeParse(await response.json()).data;
    if (!data) return false;
    const success = Date.parse(data.details.last_success);
    // Require a poll beyond one normal long-poll window, not just the initial short poll.
    return (
      success <= Date.now() + 1000 &&
      success >= started + 1000 * data.details.configured_wait_seconds
    );
  } catch {
    return false;
  }
}
