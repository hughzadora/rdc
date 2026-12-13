import { spawn } from "node:child_process";
const ENTRY =
  process.env.RDC_SPIKE_SERVER ??
  new URL("../../node_modules/@wonderwhy-er/desktop-commander/dist/index.js", import.meta.url).pathname;
const c = spawn(process.execPath, [ENTRY, "--no-onboarding"], { stdio:["pipe","pipe","pipe"] });
let out=""; c.stdout.on("data",d=>out+=d.toString());
const send=o=>c.stdin.write(JSON.stringify(o)+"\n");
send({jsonrpc:"2.0",id:1,method:"initialize",params:{protocolVersion:"2025-06-18",capabilities:{},clientInfo:{name:"s",version:"0"}}});
setTimeout(()=>send({jsonrpc:"2.0",method:"notifications/initialized"}),300);
setTimeout(()=>send({jsonrpc:"2.0",id:2,method:"tools/list",params:{}}),600);
setTimeout(()=>{c.kill(); const r=out.split("\n").filter(Boolean).map(l=>{try{return JSON.parse(l)}catch{return null}}).find(m=>m?.result?.tools); for(const t of r.result.tools) console.log(t.name, "::", JSON.stringify(t.inputSchema?.properties ? Object.keys(t.inputSchema.properties) : []), "req:", JSON.stringify(t.inputSchema?.required||[]));},2500);
