import pc from "picocolors";

/**
 * The single source of terminal glyphs and colors.
 *
 * Every symbol the CLI prints comes from here so the vertical guide, the
 * tree branches, and the status marks never drift apart between modules.
 */
export const symbols = {
  /** A step or tool action. */
  action: "◆",
  success: "✔",
  failure: "✖",
  warning: "▲",
  info: "●",
  /** The vertical guide that opens and closes every block. */
  bar: "│",
  branch: "├─",
  last: "└─",
} as const;

export type Tone = "plain" | "muted" | "accent" | "success" | "warning" | "failure";

export function paint(text: string, tone: Tone): string {
  switch (tone) {
    case "muted":
      return pc.dim(text);
    case "accent":
      return pc.cyan(text);
    case "success":
      return pc.green(text);
    case "warning":
      return pc.yellow(text);
    case "failure":
      return pc.red(text);
    default:
      return text;
  }
}

export function toneForSymbol(glyph: string): Tone {
  if (glyph === symbols.success) return "success";
  if (glyph === symbols.failure) return "failure";
  if (glyph === symbols.warning) return "warning";
  if (glyph === symbols.action) return "accent";
  return "plain";
}

/** The guide that prefixes every line inside a block. */
export function guide(): string {
  return paint(symbols.bar, "muted");
}

export function paintLog(text: string, tone: Tone): string {
  return process.stdout.isTTY && process.env.TERM !== "dumb" && process.env.NO_COLOR === undefined
    ? paint(text, tone)
    : text;
}
