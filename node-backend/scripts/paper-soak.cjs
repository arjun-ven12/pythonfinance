// Fixture market data, actual Python paper fills and PostgreSQL ledger. Never live.
const fs=require('node:fs');
if(!process.env.INTEGRATION_DATABASE_URL)throw Error('Use an expendable INTEGRATION_DATABASE_URL; never the production database.');
process.env.DATABASE_URL=process.env.INTEGRATION_DATABASE_URL;
process.env.LIVE_TRADING_ENABLED='false';
const prisma=require('../services/prisma');
const {paperHarness}=require('../tests/helpers/paperHarness.cjs');
const duration=Number(process.argv[2]||180000);if(!Number.isFinite(duration)||duration<0)throw Error('Invalid duration');
(async()=>{const h=await paperHarness(prisma);const start=Date.now();let cycles=0;let last;
 try{do{last=await h.cycle();cycles++;if(Date.now()-start<duration)await new Promise(r=>setTimeout(r,1000));}while(Date.now()-start<duration);
 const report={kind:'FIXTURE_PAPER_SOAK',liveBrokerVerified:false,externalMarketFeedVerified:false,requestedDurationMs:duration,actualDurationMs:Date.now()-start,cycles,userId:h.user.id,last,status:'PASSED'};
 fs.writeFileSync(process.env.SOAK_REPORT_PATH||'/tmp/quant-paper-soak.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report));
 }finally{await h.ctl.stop(h.user.id);await prisma.$disconnect();}})().catch(e=>{console.error(e.message);process.exitCode=1;});
