import { paint, symbols, type Tone } from "./theme.js";
import { toolTitle } from "./tool-summary.js";

export type JournalRow = {
  timestamp: string;
  level: string;
  message: string;
  tunnel?: Record<string, unknown>;
};

function severity(level: string): Tone {
  if (["ERROR", "CRIT", "ALERT", "EMERG"].includes(level)) return "failure";
  if (level === "WARN") return "warning";
  if (level === "DEBUG" || level === "TRACE") return "muted";
  return "accent";
}

/** 同一日期和时区共用标题。只处理已经脱敏的字段。 */
export function journalView(): (row: JournalRow) => string {
  let previous = "";
  return ({ timestamp, level, message, tunnel }) => {
    const day = `${timestamp.slice(0, 10)}  UTC${timestamp.slice(19)}`;
    const heading = day === previous ? "" : `${paint(`─ ${day}`, "muted")}\n`;
    previous = day;
    const tone = severity(level);
    const prefix = `${paint(timestamp.slice(11, 19), "muted")}  ${paint(level.padEnd(6), tone)} `;
    const tool = /^rdc-mcp: tool=([A-Za-z0-9_-]{1,64}) (ok|failed) elapsed=(\d+ms)$/.exec(message);
    let body = message;
    if (tool) {
      const name = tool[1]!;
      const title = toolTitle(name);
      const ok = tool[2] === "ok";
      const result = ok
        ? paint(`${symbols.success} ok`, "success")
        : paint(`${symbols.failure} failed`, "failure");
      body = `${result}  ${title}${title === name ? "" : ` (${name})`}  ${paint(tool[3]!, "muted")}`;
    } else if (tunnel && typeof tunnel.msg === "string") {
      const { level: _level, msg, ...context } = tunnel;
      body = `${paint("Tunnel", "accent")}  ${msg}`;
      if (Object.keys(context).length) body += `\n${paint(JSON.stringify(context), "muted")}`;
    } else if (tone === "failure" || tone === "warning") {
      body = `${paint(tone === "failure" ? symbols.failure : symbols.warning, tone)}  ${message}`;
    }
    return `${heading}${prefix}${body.replaceAll(/\r\n?|\n/g, `\n${" ".repeat(15)}${paint(symbols.last, "muted")} `)}\n`;
  };
}
