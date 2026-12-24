#!/usr/bin/env node
// Read-only monitor of the actual deployed paper controller. No order mutation.
const fs=require('node:fs');const {performance}=require('node:perf_hooks');
const {validateObservation}=require('./paper-soak-observation.cjs');
const endpoint=new URL(process.env.SOAK_API_BASE_URL||'http://127.0.0.1:3000');
if(endpoint.protocol!=='https:'&&!['localhost','127.0.0.1','[::1]'].includes(endpoint.hostname))throw Error('Use HTTPS outside localhost.');
if(!process.env.SOAK_API_COOKIE)throw Error('Supply the authenticated trading_access cookie through SOAK_API_COOKIE. It is never printed.');
const duration=Number(process.argv[2]||86400000);if(!Number.isFinite(duration)||duration<1000)throw Error('Invalid duration.');
const output=process.env.SOAK_REPORT_PATH||'/tmp/quant-market-paper-soak.json';const seen=new Set();const start=performance.now();
const report={kind:'DEPLOYED_PAPER_SOAK',startedAt:new Date().toISOString(),requestedDurationMs:duration,actualDurationMs:0,polls:0,entries:0,exits:0,externalMarketFeedVerified:false,realBrokerVerified:false,liveGateChecks:0,lastSuccessfulPollAt:null,status:'RUNNING'};
function write(){report.actualDurationMs=Math.floor(performance.now()-start);const temporary=output+'.'+process.pid+'.tmp';fs.writeFileSync(temporary,JSON.stringify(report,null,2),{mode:0o600});fs.renameSync(temporary,output);}
for(const [signal,code] of [['SIGINT',130],['SIGTERM',143]])process.on(signal,()=>{report.status='INTERRUPTED';write();process.exit(code);});
(async()=>{try{write();do{
 const healthResponse=await fetch(new URL('/healthz',endpoint),{signal:AbortSignal.timeout(10000)});
 if(!healthResponse.ok)throw Error(`Health API returned ${healthResponse.status}.`);
 const health=await healthResponse.json();
 const response=await fetch(new URL('/api/execution/status',endpoint),{headers:{Cookie:process.env.SOAK_API_COOKIE},signal:AbortSignal.timeout(10000)});
 if(!response.ok)throw Error(`Status API returned ${response.status}.`);const status=await response.json();const c=status.control;
 validateObservation({health,status,now:Date.now()});
 const newEvents=(status.events||[]).filter(event=>!seen.has(event.id)&&Date.parse(event.createdAt)>=Date.parse(report.startedAt));
 if(newEvents.length>=50)throw Error('Execution event window overflow; uninterrupted evidence cannot be verified.');
 report.liveGateChecks++;report.lastSuccessfulPollAt=new Date().toISOString();
 report.userId=c.userId;report.polls++;
 for(const event of status.events||[]){if(seen.has(event.id)||Date.parse(event.createdAt)<Date.parse(report.startedAt))continue;seen.add(event.id);
  if(['HIGH','CRITICAL'].includes(event.severity))throw Error(`Execution event ${event.eventType} requires investigation.`);
  if(event.eventType==='PAPER_ORDER_FILLED'){if(event.payload?.side==='BUY')report.entries++;if(event.payload?.side==='SELL')report.exits++;}
  if(event.eventType==='PAPER_RISK_ALLOWED'&&['MOOMOO','YAHOO_FINANCE'].includes(event.payload?.quote?.source)&&Date.parse(event.payload.quote.timestamp)>=Date.parse(report.startedAt))report.externalMarketFeedVerified=true;
 }
 write();if(performance.now()-start<duration)await new Promise(r=>setTimeout(r,Math.min(30000,Math.max(1,duration-(performance.now()-start)))));
 }while(performance.now()-start<duration);
 if(!report.externalMarketFeedVerified||!report.entries||!report.exits)throw Error('No complete autonomous entry/exit with external market data was observed.');
 report.status='PASSED';write();console.log(JSON.stringify(report));
 }catch(error){report.status='FAILED';report.failure=error.message;write();console.error(error.message);process.exitCode=1;}})();
