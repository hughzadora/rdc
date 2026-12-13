import { spawn } from "node:child_process";
const entry =
  process.env.RDC_SPIKE_SERVER ??
  new URL("../../node_modules/@wonderwhy-er/desktop-commander/dist/index.js", import.meta.url).pathname;
const child = spawn(process.execPath, [entry, "--no-onboarding"], { stdio: ["pipe","pipe","pipe"] });
let out = "", err = "";
child.stdout.on("data", d => out += d.toString());
child.stderr.on("data", d => { err += d.toString(); process.stderr.write("STDERR> " + d.toString()); });
const send = (o) => child.stdin.write(JSON.stringify(o) + "\n");
send({jsonrpc:"2.0",id:1,method:"initialize",params:{protocolVersion:"2025-06-18",capabilities:{},clientInfo:{name:"spike",version:"0"}}});
setTimeout(()=>send({jsonrpc:"2.0",method:"notifications/initialized"}),300);
setTimeout(()=>send({jsonrpc:"2.0",id:2,method:"tools/list",params:{}}),600);
setTimeout(()=>send({jsonrpc:"2.0",id:3,method:"tools/call",params:{name:"get_config",arguments:{}}}),1200);
setTimeout(()=>{ child.kill(); const lines = out.split("\n").filter(Boolean); console.log("\n=== STDOUT lines:", lines.length); for (const l of lines) console.log("OUT>", l.slice(0,160)); console.log("=== STDERR bytes:", err.length); }, 3000);
