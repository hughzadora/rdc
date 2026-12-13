import { spawn } from "node:child_process";
const ENTRY =
  process.env.RDC_SPIKE_SERVER ??
  new URL("../../node_modules/@wonderwhy-er/desktop-commander/dist/index.js", import.meta.url).pathname;
const proxy = spawn(process.execPath, ["proxy.mjs", ENTRY, "--no-onboarding"], { stdio: ["pipe","pipe","pipe"] });
let rawOut = Buffer.alloc(0), evts = [];
proxy.stdout.on("data", d => rawOut = Buffer.concat([rawOut, d]));
let eb = "";
proxy.stderr.on("data", d => { eb += d.toString(); let i; while ((i = eb.indexOf("\n")) >= 0) { const l = eb.slice(0,i); eb = eb.slice(i+1); if (l.trim()) try { evts.push(JSON.parse(l)); } catch { evts.push({event:"BAD_EVENT"}); } } });
const send = (o) => proxy.stdin.write(JSON.stringify(o) + "\n");
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
send({jsonrpc:"2.0",id:1,method:"initialize",params:{protocolVersion:"2025-06-18",capabilities:{},clientInfo:{name:"h",version:"0"}}});
await sleep(400); send({jsonrpc:"2.0",method:"notifications/initialized"}); await sleep(500);
send({jsonrpc:"2.0",id:20,method:"tools/call",params:{name:"start_process",arguments:{command:"sleep 2; echo long-done",timeout_ms:10000}}});
send({jsonrpc:"2.0",id:21,method:"tools/call",params:{name:"start_process",arguments:{command:"sleep 15; echo cancelled-target",timeout_ms:20000}}});
await sleep(500); send({jsonrpc:"2.0",method:"notifications/cancelled",params:{requestId:21,reason:"spike cancel"}});
await sleep(4000);
// oversize: 10001 paths (guard budget scenario)
send({jsonrpc:"2.0",id:22,method:"tools/call",params:{name:"read_multiple_files",arguments:{paths:Array.from({length:10001},(_,i)=>"/tmp/x"+i)}}});
await sleep(4000);
proxy.stdin.end(); await sleep(400); proxy.kill();
const lines = rawOut.toString("utf8").split("\n").filter(l=>l.trim());
// Parse a stdout line, or null when it is not JSON. The caller counts the nulls,
// so the failure path is preserved rather than discarded.
const parseLine = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};
let parsed=0; for(const l of lines){ if (parseLine(l) !== null) parsed++; }
const byId = new Map();
for (const l of lines) { const m = parseLine(l); if (m && m.id !== undefined && ("result" in m || "error" in m)) byId.set(m.id, m); }
console.log("stdout lines:",lines.length,"parsed:",parsed);
const r20=byId.get(20), r21=byId.get(21), r22=byId.get(22);
console.log("id20:", r20 ? JSON.stringify(r20.result?.isError ?? r20.error?.message ?? "ok") : "none");
console.log("id21:", r21 ? JSON.stringify(r21.result?.isError ?? r21.error?.message ?? "ok") : "none", r21?.result?.content?.[0]?.text?.slice(0,120));
console.log("id22:", r22 ? JSON.stringify((r22.error?.message ?? r22.result?.content?.[0]?.text ?? "ok")).slice(0,160) : "none");
for (const e of evts.filter(e=>["tool.started","response.completed","request.cancelled","child.exit"].includes(e.event))) console.log(JSON.stringify(e));
console.log("child.stderr:", evts.filter(e=>e.event==="child.stderr").length);
