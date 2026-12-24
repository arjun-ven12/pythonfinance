const test=require('node:test');const assert=require('node:assert/strict');
const connection=process.env.INTEGRATION_DATABASE_URL;
async function withHarness(options,work){process.env.DATABASE_URL=connection;const prisma=require('../../services/prisma');const {harness}=require('../helpers/liveHarness.cjs');let h;try{h=await harness(prisma,options);await work(h,prisma);}finally{if(h)await h.cleanup();await prisma.$disconnect();}}
const liveTest=(name,work,options={})=>test(name,{skip:!connection},()=>withHarness(options,work));
liveTest('live supervised requires human authorization and never touches paper accounting',async(h,db)=>{
 const intent=await h.proposal();await assert.rejects(h.ctl.dispatch(h.user.id,intent.id),e=>e.code==='HUMAN_AUTHORIZATION_REQUIRED');assert.equal(h.broker.writes.length,0);
 await h.ctl.dispatch(h.user.id,intent.id,{authorizedByHuman:true});await h.lifecycle.tickUser(h.user.id);await h.lifecycle.tickUser(h.user.id);
 assert.equal((await h.ctl.control(h.user.id)).status,'ACTIVE');
 assert.equal((await db.executionIntent.findUnique({where:{id:intent.id}})).protectionState,'PROTECTED');
 assert.equal(await db.paperTrade.count({where:{userId:h.user.id}}),0);assert.equal(await db.brokerFill.count({where:{userId:h.user.id}}),1);
},{mode:'LIVE_SUPERVISED'});
liveTest('autonomous entry, native stop, monitored target and next cycle complete end to end',async(h,db)=>{
 const intent=await h.proposal();await h.lifecycle.tickUser(h.user.id);await h.lifecycle.tickUser(h.user.id);await h.lifecycle.tickUser(h.user.id);
 assert.equal((await db.executionIntent.findUnique({where:{id:intent.id}})).protectionState,'PROTECTED');
 h.broker.setPrice(121);await h.lifecycle.tickUser(h.user.id);await h.lifecycle.tickUser(h.user.id);await h.lifecycle.tickUser(h.user.id);
 assert.equal((await db.executionIntent.findUnique({where:{id:intent.id}})).protectionState,'CLOSED');
 assert.equal(h.broker.writes.filter(o=>o.side==='BUY'&&o.action==='place_order').length,1);
 assert.equal(h.broker.writes.filter(o=>o.side==='SELL'&&o.orderType==='MARKET'&&o.action==='place_order').length,1);
 await h.lifecycle.tickUser(h.user.id);assert.equal(h.broker.state.positions[0].quantity,0);
});
liveTest('unknown submission reconciles by client id without retry after backend recovery',async(h,db)=>{
 const intent=await h.proposal();h.broker.flags.timeout=true;await assert.rejects(h.ctl.dispatch(h.user.id,intent.id),e=>e.code==='UNCERTAIN_SUBMISSION');
 assert.equal((await h.ctl.control(h.user.id)).status,'SUSPENDED');await h.lifecycle.tickUser(h.user.id);await h.lifecycle.tickUser(h.user.id);
 assert.equal((await db.executionIntent.findUnique({where:{id:intent.id}})).protectionState,'PROTECTED');assert.equal(h.broker.writes.filter(o=>o.side==='BUY').length,1);
 await assert.rejects(h.ctl.dispatch(h.user.id,intent.id),e=>e.code==='ACTIVATION_CHANGED');
});
liveTest('partial entry fills resize the broker-held stop without duplicate entries',async(h,db)=>{
 const intent=await h.proposal();h.broker.flags.partial=1;await h.ctl.dispatch(h.user.id,intent.id);await h.lifecycle.tickUser(h.user.id);
 h.broker.fill(h.broker.state.orders.find(o=>o.trd_side==='BUY'),1);h.broker.flags.partial=0;await h.lifecycle.tickUser(h.user.id);await h.lifecycle.tickUser(h.user.id);
 const stops=await db.executionIntent.findMany({where:{parentIntentId:intent.id,purpose:'STOP'}});assert.equal(stops.length,1);assert.equal(stops[0].quantity,2);assert.equal(h.broker.writes.filter(o=>o.action==='modify_order').length,1);
});
liveTest('distributed dispatch claims prevent duplicate submissions',async(h)=>{
 const intent=await h.proposal();await Promise.allSettled([h.ctl.dispatch(h.user.id,intent.id),h.ctl.dispatch(h.user.id,intent.id)]);assert.equal(h.broker.writes.filter(o=>o.side==='BUY').length,1);
});
liveTest('kill switch blocks entries and preserves an acknowledged stop',async(h)=>{
 const intent=await h.proposal();await h.ctl.dispatch(h.user.id,intent.id);await h.lifecycle.tickUser(h.user.id);await h.lifecycle.tickUser(h.user.id);
 await h.ctl.stop(h.user.id);await h.lifecycle.tickUser(h.user.id);assert.equal((await h.ctl.control(h.user.id)).status,'SUSPENDED');assert.equal(h.broker.state.orders.find(o=>o.order_type==='STOP').order_status,'SUBMITTED');
});
for(const [name,flag,value] of [['stale quote','stale',true],['OpenD restart','disconnected',true],['exchange halt','halted',true]])liveTest(`${name} blocks live dispatch and alerts the operator`,async(h)=>{
 const intent=await h.proposal();h.broker.flags[flag]=value;await assert.rejects(h.ctl.dispatch(h.user.id,intent.id));assert.equal(h.broker.writes.length,0);assert.equal((await h.ctl.control(h.user.id)).status,'SUSPENDED');assert.ok(h.notifications.length);
});
liveTest('market closure preserves a prepared decision and reopening can execute it',async(h)=>{
 const intent=await h.proposal();h.broker.flags.closed=true;await assert.rejects(h.ctl.dispatch(h.user.id,intent.id),e=>e.code==='MARKET_CLOSED');assert.equal((await h.ctl.control(h.user.id)).status,'ACTIVE');
 h.broker.flags.closed=false;await h.ctl.dispatch(h.user.id,intent.id);assert.equal(h.broker.writes.length,1);
});
liveTest('unknown broker orders suspend recovery instead of treating reconciliation as clean',async(h)=>{
 h.broker.state.orders.push({order_id:'external',remark:'outside-platform',order_status:'SUBMITTED',code:'US.TEST'});await h.lifecycle.tickUser(h.user.id);assert.equal((await h.ctl.control(h.user.id)).status,'SUSPENDED');assert.equal(h.broker.writes.length,0);
});
liveTest('expired authorization cannot submit even with an active persisted control',async(h)=>{
 const intent=await h.proposal();h.advance(3600001);await assert.rejects(h.ctl.dispatch(h.user.id,intent.id));assert.equal(h.broker.writes.length,0);
});
liveTest('paper mode uses the same approved-policy risk boundary',async(h)=>{
 assert.equal((await h.ctl.reconcile(h.user.id)).environment,'SIMULATE');await h.ctl.paperRisk(h.user.id,{symbol:'TEST',side:'BUY',quantity:2,confidence:95,stopLoss:95,takeProfit:120,raw:{strategyVersionId:'strategy'}});
 await h.ctl.stop(h.user.id);await assert.rejects(h.ctl.paperRisk(h.user.id,{symbol:'TEST'}));
},{mode:'PAPER_AUTONOMOUS'});
liveTest('broker rejection suspends without resubmission',async(h,db)=>{
 const i=await h.proposal();h.broker.flags.reject=true;await h.ctl.dispatch(h.user.id,i.id);
 assert.equal((await h.ctl.control(h.user.id)).status,'SUSPENDED');await h.lifecycle.tickUser(h.user.id);
 assert.equal(h.broker.writes.filter(w=>w.side==='BUY').length,1);assert.equal((await db.executionIntent.findUnique({where:{id:i.id}})).state,'REJECTED');
});
liveTest('native stop failure suspends further entries and raises a critical alert',async(h)=>{
 const i=await h.proposal();await h.ctl.dispatch(h.user.id,i.id);h.broker.flags.reject=true;await h.lifecycle.tickUser(h.user.id);
 assert.equal((await h.ctl.control(h.user.id)).status,'SUSPENDED');assert.ok(h.notifications.length);
 const count=h.broker.writes.length;await h.lifecycle.tickUser(h.user.id);assert.equal(h.broker.writes.length,count,'No blind protective retry');
});
liveTest('insufficient buying power and loss limits block actual dispatch',async(h)=>{
 const i=await h.proposal();h.broker.state.buyingPower=1;await assert.rejects(h.ctl.dispatch(h.user.id,i.id),e=>e.code==='BUYING_POWER');assert.equal(h.broker.writes.length,0);
});
liveTest('live account changes cannot be accepted during recovery',async(h)=>{
 h.broker.state.accountId='wrong';await h.lifecycle.tickUser(h.user.id);assert.equal((await h.ctl.control(h.user.id)).status,'SUSPENDED');assert.equal(h.broker.writes.length,0);
});
liveTest('unexpected same-symbol position changes suspend recovery',async(h)=>{
 const i=await h.proposal();await h.ctl.dispatch(h.user.id,i.id);h.broker.state.positions[0].quantity=1;await h.lifecycle.tickUser(h.user.id);
 assert.equal((await h.ctl.control(h.user.id)).status,'SUSPENDED');assert.match((await h.ctl.control(h.user.id)).lastError,/tracked executions/);
});
liveTest('stale prepared decisions expire without blocking the next decision',async(h,db)=>{
 const i=await h.proposal();h.advance(300001);await assert.rejects(h.ctl.dispatch(h.user.id,i.id),e=>e.code==='STALE_SIGNAL');
 assert.equal((await db.executionIntent.findUnique({where:{id:i.id}})).state,'EXPIRED');assert.equal((await h.ctl.control(h.user.id)).status,'ACTIVE');
 const next=await h.proposal();await h.ctl.dispatch(h.user.id,next.id);assert.equal(h.broker.writes.length,1);
});
liveTest('pending partial entry remainder expires while protection is retained',async(h)=>{
 const i=await h.proposal();h.broker.flags.partial=1;await h.ctl.dispatch(h.user.id,i.id);await h.lifecycle.tickUser(h.user.id);h.advance(60001);await h.lifecycle.tickUser(h.user.id);await h.lifecycle.tickUser(h.user.id);
 assert.equal(h.broker.state.orders.find(o=>o.trd_side==='BUY').order_status,'CANCELLED_ALL');assert.equal(h.broker.state.orders.find(o=>o.order_type==='STOP').order_status,'SUBMITTED');
});
liveTest('deployment live gate turning off stops persisted autonomous dispatch',async(h)=>{
 const i=await h.proposal();h.env.LIVE_TRADING_ENABLED='false';await h.lifecycle.tickUser(h.user.id);assert.equal(h.broker.writes.length,0);assert.equal((await h.ctl.control(h.user.id)).status,'SUSPENDED');
 await assert.rejects(h.ctl.dispatch(h.user.id,i.id));
});
liveTest('a fresh backend reconstructs protection from durable fills without resubmitting entry',async(h,db)=>{
 const i=await h.proposal();await h.ctl.dispatch(h.user.id,i.id);const restarted=h.restart();await restarted.lifecycle.tickUser(h.user.id);await restarted.lifecycle.tickUser(h.user.id);
 assert.equal((await db.executionIntent.findUnique({where:{id:i.id}})).protectionState,'PROTECTED');assert.equal(h.broker.writes.filter(w=>w.side==='BUY').length,1);
});
liveTest('stop filling during target cancellation cannot cause a second sell',async(h,db)=>{
 const i=await h.proposal();await h.ctl.dispatch(h.user.id,i.id);await h.lifecycle.tickUser(h.user.id);await h.lifecycle.tickUser(h.user.id);
 h.broker.flags.fillStopOnCancel=true;h.broker.setPrice(121);await h.lifecycle.tickUser(h.user.id);await h.lifecycle.tickUser(h.user.id);
 assert.equal((await db.executionIntent.findUnique({where:{id:i.id}})).protectionState,'CLOSED');assert.equal(h.broker.writes.filter(w=>w.orderType==='MARKET'&&w.action==='place_order').length,0);
});
liveTest('failed target exit restores a native stop and suspends target retries',async(h,db)=>{
 const i=await h.proposal();await h.ctl.dispatch(h.user.id,i.id);await h.lifecycle.tickUser(h.user.id);await h.lifecycle.tickUser(h.user.id);h.broker.setPrice(121);
 await h.lifecycle.tickUser(h.user.id);h.broker.flags.reject=true;await h.lifecycle.tickUser(h.user.id);h.broker.flags.reject=false;
 await h.lifecycle.tickUser(h.user.id);await h.lifecycle.tickUser(h.user.id);
 const parent=await db.executionIntent.findUnique({where:{id:i.id}});assert.equal(parent.request.targetSuspended,true);
 assert.equal(h.broker.state.orders.filter(o=>o.order_type==='STOP'&&o.order_status==='SUBMITTED').length,1);
 assert.equal(h.broker.writes.filter(w=>w.orderType==='MARKET'&&w.action==='place_order').length,1);
});
liveTest('quote outage after entry cannot prevent native stop placement',async(h)=>{
 const i=await h.proposal();await h.ctl.dispatch(h.user.id,i.id);h.broker.getLiveQuote=async()=>{throw Error('quote feed down');};await h.lifecycle.tickUser(h.user.id);
 assert.equal(h.broker.state.orders.filter(o=>o.order_type==='STOP'&&o.order_status==='SUBMITTED').length,1);
});
liveTest('compressed sessions preserve decisions across market closures and recover on restart',async(h,db)=>{
 for(let session=0;session<3;session++){
  if(session)h.advance(30001);
  const i=await h.proposal();h.broker.flags.closed=true;await assert.rejects(h.ctl.dispatch(h.user.id,i.id),e=>e.code==='MARKET_CLOSED');h.broker.flags.closed=false;
  const fresh=h.restart();await fresh.lifecycle.tickUser(h.user.id);await fresh.lifecycle.tickUser(h.user.id);await fresh.lifecycle.tickUser(h.user.id);
  h.broker.setPrice(121);await fresh.lifecycle.tickUser(h.user.id);await fresh.lifecycle.tickUser(h.user.id);await fresh.lifecycle.tickUser(h.user.id);
  assert.equal((await db.executionIntent.findUnique({where:{id:i.id}})).protectionState,'CLOSED');h.broker.setPrice(100);
 }
 assert.equal(h.broker.writes.filter(w=>w.side==='BUY'&&w.action==='place_order').length,3);
});
liveTest('autonomous runner turns an eligible approved-strategy signal into one durable broker entry',async(h,db)=>{
 const approval=await db.approvalRequest.create({data:{userId:h.user.id,symbol:'TEST',side:'BUY',quantity:50,entryPrice:100,stopLoss:95,takeProfit:120,confidence:95,approvalMode:'FULL_AUTOMATION',createdAt:new Date(h.clock()),raw:{strategyVersionId:'strategy',auto_execute_eligible:true}}});
 await h.runner.tickUser(h.user.id);await h.runner.tickUser(h.user.id);await h.runner.tickUser(h.user.id);await h.runner.tickUser(h.user.id);
 const intents=await db.executionIntent.findMany({where:{userId:h.user.id,approvalId:approval.id}});assert.equal(intents.length,1);assert.equal(intents[0].quantity,20,'Position and order limits cap allocation');assert.equal(intents[0].protectionState,'PROTECTED');assert.equal(h.broker.writes.filter(w=>w.side==='BUY').length,1);
});
liveTest('unexpected cash movement suspends until explicit funding acknowledgement',async(h)=>{
 h.broker.state.cash+=100;h.broker.state.buyingPower+=100;h.broker.state.equity+=100;await h.lifecycle.tickUser(h.user.id);
 assert.equal((await h.ctl.control(h.user.id)).status,'SUSPENDED');assert.match((await h.ctl.control(h.user.id)).lastError,/cash/);
 await h.ctl.reconcile(h.user.id,{acknowledgeCash:true});assert.equal((await h.ctl.control(h.user.id)).status,'SUSPENDED');assert.equal((await h.ctl.control(h.user.id)).dayStartEquity,10100);
});
liveTest('paper allocation reduces proposals to the approved capital cap before analysis',async(h,db)=>{
 const approval=await db.approvalRequest.create({data:{userId:h.user.id,symbol:'TEST',side:'BUY',quantity:100,entryPrice:100,stopLoss:95,takeProfit:120,confidence:95,raw:{strategyVersionId:'strategy'}}});
 const allocated=await h.ctl.allocatePaper(h.user.id,approval);assert.equal(allocated.quantity,20);assert.equal(allocated.raw.allocation.proposedQuantity,100);assert.equal((await db.approvalRequest.findUnique({where:{id:approval.id}})).quantity,20);
 await assert.rejects(h.ctl.paperRisk(h.user.id,{...allocated,confidence:20}));
},{mode:'PAPER_AUTONOMOUS'});
liveTest('broker-reported fees reconcile cash and remain attached to the live order',async(h,db)=>{
 const i=await h.proposal();await h.ctl.dispatch(h.user.id,i.id);const order=h.broker.state.orders.find(o=>o.trd_side==='BUY');
 h.broker.state.feeStatus='AVAILABLE';h.broker.state.fees=[{order_id:order.order_id,fee_amount:1}];h.broker.state.cash-=1;h.broker.state.buyingPower-=1;h.broker.state.equity-=1;
 await h.lifecycle.tickUser(h.user.id);assert.equal((await h.ctl.control(h.user.id)).status,'ACTIVE');
 const stored=await db.brokerOrder.findUnique({where:{userId_clientOrderId:{userId:h.user.id,clientOrderId:i.id}}});assert.equal(stored.metadata.brokerFee.fee_amount,1);
 h.broker.state.fees[0].fee_amount=1.5;h.broker.state.cash-=0.5;h.broker.state.buyingPower-=0.5;h.broker.state.equity-=0.5;
 await h.lifecycle.tickUser(h.user.id);assert.equal((await h.ctl.control(h.user.id)).status,'ACTIVE');
});
liveTest('partial position reduction restores a native stop on remaining shares',async(h,db)=>{
 const i=await h.proposal();await h.ctl.dispatch(h.user.id,i.id);await h.lifecycle.tickUser(h.user.id);await h.lifecycle.tickUser(h.user.id);
 await h.ctl.queueExit(h.user.id,i.id,{quantity:1});for(let k=0;k<5;k++){h.advance(30001);await h.lifecycle.tickUser(h.user.id);}
 assert.equal(h.broker.state.positions[0].quantity,1);assert.equal(h.broker.state.orders.filter(o=>o.order_type==='STOP'&&o.order_status==='SUBMITTED')[0].qty,1);
 assert.equal((await db.executionIntent.findUnique({where:{id:i.id}})).protectionState,'PROTECTED');assert.equal(h.broker.writes.filter(w=>w.orderType==='MARKET'&&w.action==='place_order').length,1);
});
liveTest('approved strategy SELL signals use the protected reduction lifecycle',async(h,db)=>{
 const entry=await h.proposal();await h.ctl.dispatch(h.user.id,entry.id);await h.lifecycle.tickUser(h.user.id);await h.lifecycle.tickUser(h.user.id);
 const a=await db.approvalRequest.create({data:{userId:h.user.id,symbol:'TEST',side:'SELL',quantity:1,entryPrice:100,confidence:95,approvalMode:'FULL_AUTOMATION',createdAt:new Date(h.clock()),raw:{strategyVersionId:'strategy',auto_execute_eligible:true}}});
 for(let k=0;k<8;k++){h.advance(30001);await h.runner.tickUser(h.user.id);}
 assert.equal(h.broker.state.positions[0].quantity,1);assert.equal((await db.approvalRequest.findUnique({where:{id:a.id}})).status,'EXECUTED');
 assert.equal(h.broker.state.orders.filter(o=>o.order_type==='STOP'&&o.order_status==='SUBMITTED').length,1);
});
liveTest('explicit operator retry can close a position after a failed target exit',async(h,db)=>{
 const i=await h.proposal();await h.ctl.dispatch(h.user.id,i.id);await h.lifecycle.tickUser(h.user.id);await h.lifecycle.tickUser(h.user.id);h.broker.setPrice(121);await h.lifecycle.tickUser(h.user.id);
 h.broker.flags.reject=true;await h.lifecycle.tickUser(h.user.id);h.broker.flags.reject=false;h.advance(30001);await h.lifecycle.tickUser(h.user.id);await h.lifecycle.tickUser(h.user.id);
 await h.ctl.queueExit(h.user.id,i.id);for(let k=0;k<4;k++){h.advance(30001);await h.lifecycle.tickUser(h.user.id);}
 assert.equal((await db.executionIntent.findUnique({where:{id:i.id}})).protectionState,'CLOSED');assert.equal(h.broker.state.positions[0].quantity,0);
});
liveTest('unreleased sellable shares restore protection instead of sending an unsafe exit',async(h)=>{
 const i=await h.proposal();await h.ctl.dispatch(h.user.id,i.id);await h.lifecycle.tickUser(h.user.id);await h.lifecycle.tickUser(h.user.id);
 await h.ctl.queueExit(h.user.id,i.id,{quantity:1});await h.lifecycle.tickUser(h.user.id);h.broker.state.positions[0].availableQuantity=0;
 await h.lifecycle.tickUser(h.user.id);assert.equal(h.broker.writes.filter(w=>w.orderType==='MARKET'&&w.action==='place_order').length,0);
 assert.equal(h.broker.state.orders.filter(o=>o.order_type==='STOP'&&o.order_status==='SUBMITTED').length,1);assert.equal((await h.ctl.control(h.user.id)).status,'SUSPENDED');
});
liveTest('quote failure after stop cancellation restores native protection before suspension',async(h)=>{
 const i=await h.proposal();await h.ctl.dispatch(h.user.id,i.id);await h.lifecycle.tickUser(h.user.id);await h.lifecycle.tickUser(h.user.id);h.broker.setPrice(121);await h.lifecycle.tickUser(h.user.id);
 h.broker.getLiveQuote=async()=>{throw Error('quote outage after cancellation');};await h.lifecycle.tickUser(h.user.id);
 assert.equal(h.broker.state.orders.filter(o=>o.order_type==='STOP'&&o.order_status==='SUBMITTED').length,1);assert.equal((await h.ctl.control(h.user.id)).status,'SUSPENDED');
});
liveTest('external changes to an owned native stop trigger suspend execution',async(h)=>{
 const i=await h.proposal();await h.ctl.dispatch(h.user.id,i.id);await h.lifecycle.tickUser(h.user.id);await h.lifecycle.tickUser(h.user.id);
 h.broker.state.orders.find(o=>o.order_type==='STOP').aux_price=1;await h.lifecycle.tickUser(h.user.id);assert.equal((await h.ctl.control(h.user.id)).status,'SUSPENDED');assert.match((await h.ctl.control(h.user.id)).lastError,/stop trigger/);
});
liveTest('uncertain fees/cash cannot prevent a known filled position receiving its native stop',async(h)=>{
 const i=await h.proposal();await h.ctl.dispatch(h.user.id,i.id);h.broker.state.feeStatus='UNAVAILABLE';h.broker.state.cash-=1;h.broker.state.buyingPower-=1;h.broker.state.equity-=1;
 await h.lifecycle.tickUser(h.user.id);assert.equal(h.broker.state.orders.filter(o=>o.order_type==='STOP'&&o.order_status==='SUBMITTED').length,1);
 assert.equal((await h.ctl.control(h.user.id)).status,'SUSPENDED');await h.lifecycle.tickUser(h.user.id);
 assert.equal((await h.ctl.control(h.user.id)).snapshot.accountChanged,true);await assert.rejects(h.ctl.reconcile(h.user.id),e=>e.code==='CASH_RECONCILIATION_MISMATCH');
});
