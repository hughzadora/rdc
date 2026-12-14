/**
 * The duration and truncation rules shared by every renderer.
 *
 * Durations use a single unit and never a bare number, so a column of timings
 * reads as one column. Values over 50 characters are truncated because the
 * detail line must stay on one terminal row.
 */

/** The longest single value shown before truncation. */
const MAX_VALUE_LENGTH = 50;

/** `<1ms`, `42ms`, `1.4s`. */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 1) return "<1ms";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/**
 * Truncate to `MAX_VALUE_LENGTH` characters. The ellipsis is included in the
 * budget so the rendered line never exceeds the limit.
 */
export function truncate(value: string, limit: number = MAX_VALUE_LENGTH): string {
  const characters = Array.from(value.replaceAll(/\s+/g, " ").trim());
  if (characters.length <= limit) return characters.join("");
  return `${characters.slice(0, limit - 3).join("")}...`;
}

/** `42 行`. */
export function formatLines(count: number): string {
  return `${count} 行`;
}
