/**
 * Credential-shaped field detection shared by journal rendering and the
 * verbose session log.
 *
 * The rules are deliberately narrow: they redact values that name themselves
 * as secrets and leave everything else intact, because the journal is the only
 * diagnostic record an operator has.
 */
const secretPatterns = [
  /(CONTROL_PLANE_API_KEY\s*[=:]\s*)[^\s,}"']+/gi,
  /(authorization\s*[:=]\s*bearer\s+)[^\s,}"']+/gi,
  /(bearer\s+)[A-Za-z0-9._~+-]+=*/gi,
  /((?:api[_-]?key|token|secret|password)\s*[=:]\s*)[^\s,}"']+/gi,
];

const secretKey = /(?:api[_-]?key|authorization|credential|password|secret|token)/i;

/**
 * The terminal went away while output was buffered.
 *
 * A closed window surfaces as EPIPE, EIO or ENXIO depending on when the write
 * lands, and a failed raw-mode restore carries the errno in its message. The
 * same test is shared by the renderer and the journal reader so both stop
 * quietly instead of reporting an error nobody can read.
 */
export function isTerminalGone(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error ? String((error as { code: unknown }).code) : "";
  if (["EPIPE", "EIO", "ENXIO", "EBADF", "ERR_STREAM_DESTROYED"].includes(code)) return true;
  const message = "message" in error ? String((error as { message: unknown }).message) : "";
  return /setRawMode failed with errno: (?:5|EIO)\b/.test(message);
}

/** Replace credential-shaped values in a free-form message. */
export function redactMessage(value: string): string {
  let message = value;
  for (const pattern of secretPatterns) message = message.replace(pattern, "$1[REDACTED]");
  return message;
}

/** Replace control characters that would corrupt a terminal line. */
function stripControlCharacters(value: string): string {
  return Array.from(value, (character) => {
    const code = character.codePointAt(0) ?? 0;
    return (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f
      ? "�"
      : character;
  }).join("");
}

/** Redact a message and remove terminal control characters. */
export function safeMessage(value: string): string {
  return stripControlCharacters(redactMessage(value));
}

/** Recursively redact values whose keys name a secret. */
export function redactRecord(value: unknown): unknown {
  if (typeof value === "string") return safeMessage(value);
  if (Array.isArray(value)) return value.map(redactRecord);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      secretKey.test(key) ? "[REDACTED]" : redactRecord(item),
    ]),
  );
}
