import { spawn } from "node:child_process";
const ENTRY = process.env.RDC_SPIKE_SERVER;
const proxy = spawn(process.execPath, ["proxy.mjs", ENTRY, "--no-onboarding"], { stdio:["pipe","pipe","pipe"], env:{...process.env, RDC_VERIFY_CHALLENGE:"chal-xyz"} });
let out="", ev=[]; proxy.stdout.on("data",d=>out+=d); let eb="";
proxy.stderr.on("data",d=>{eb+=d;let i;while((i=eb.indexOf("\n"))>=0){const l=eb.slice(0,i);eb=eb.slice(i+1);if(l.trim())ev.push(JSON.parse(l));}});
const send=o=>proxy.stdin.write(JSON.stringify(o)+"\n"); const sleep=ms=>new Promise(r=>setTimeout(r,ms));
send({jsonrpc:"2.0",id:1,method:"initialize",params:{protocolVersion:"2025-06-18",capabilities:{},clientInfo:{name:"d",version:"0"}}});
await sleep(400); send({jsonrpc:"2.0",method:"notifications/initialized"}); await sleep(600);
send({jsonrpc:"2.0",id:14,method:"tools/call",params:{name:"start_process",arguments:{command:"sleep 20",timeout_ms:30000}}});
await sleep(300); send({jsonrpc:"2.0",method:"notifications/cancelled",params:{requestId:14}});
await sleep(1500);
send({jsonrpc:"2.0",id:17,method:"tools/call",params:{name:"read_multiple_files",arguments:{paths:Array.from({length:10001},(_,i)=>"/tmp/x"+i)}}});
await sleep(2500); proxy.stdin.end(); await sleep(400); proxy.kill();
console.log("=== EVENTS ==="); for(const e of ev) if(!["child.stderr"].includes(e.event)) console.log(JSON.stringify(e));
console.log("=== STDOUT responses for 14/17 ===");
for(const l of out.split("\n")){let m; try { m = JSON.parse(l); } catch { continue; } if(m.id===14||m.id===17) console.log(JSON.stringify(m).slice(0,300));}
