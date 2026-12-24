const crypto = require('node:crypto');
const { createExecutionController } = require('../../features/execution/services/executionController');
const { createLiveLifecycle } = require('../../features/execution/services/liveLifecycle');
const { createExecutionRunner } = require('../../features/execution/services/executionRunner');
const { consumePermit, REQUIRED_CHECKS } = require('../../features/execution/services/liveAuthorization');
const { canonical, policyHash } = require('../../features/execution/services/executionPolicy');
function policy(accountId = 'test-account') { return { accountId, currency:'USD', symbols:['TEST','NEXT'], markets:['US'], strategyVersionIds:['strategy'],
 maxOrderNotional:2000,maxPositionNotional:3000,maxDailyNotional:5000,maxDailyOrders:10,maxOpenPositions:3,maxDailyLossPct:2,maxDrawdownPct:5,maxGrossExposurePct:50,
 maxQuoteAgeMs:15000,maxSpreadBps:30,maxSlippageBps:20,maxRiskPerTradePct:1,
 acceptProtectionGap:true,acceptMonitoredTarget:true,acceptMarketExit:true,protection:'BROKER_STOP_MONITORED_TARGET' }; }
function fakeBroker(clock) {
 const state={ cash:10000,buyingPower:10000,equity:10000,positions:[],orders:[],fills:[],fees:[],feeStatus:'NOT_APPLICABLE',markets:['US'],sdkOrderTypes:['NORMAL','MARKET','STOP'],authenticated:true,environment:'REAL',currency:'USD',accountId:'test-account' };
 const flags={ timeout:false,reject:false,closed:false,stale:false,halted:false,partial:0,disconnected:false }; const writes=[]; let price=100;
 function fill(order,qty) {
   order.dealt_qty+=qty;order.order_status=order.dealt_qty>=order.qty?'FILLED_ALL':'FILLED_PART';
   let position=state.positions.find(p=>p.symbol===order.symbol);
   if(!position){position={symbol:order.symbol,quantity:0,availableQuantity:0,marketValue:0,currency:'USD'};state.positions.push(position);}
   const delta=order.trd_side==='BUY'?qty:-qty;position.quantity+=delta;position.availableQuantity=position.quantity;position.marketValue=position.quantity*price;
   state.cash-=delta*price;state.buyingPower=state.cash;state.equity=state.cash+state.positions.reduce((sum,p)=>sum+p.marketValue,0);
   state.fills.push({deal_id:crypto.randomUUID(),order_id:order.order_id,qty,price,create_time:new Date(clock()).toISOString(),commission:0});
 }
 return {state,flags,writes,fill,setPrice:(value)=>{price=value;state.positions.forEach(p=>p.marketValue=p.quantity*price);state.equity=state.cash+state.positions.reduce((s,p)=>s+p.marketValue,0);},
   getLiveSnapshot:async()=>{if(flags.disconnected)throw new Error('OpenD unavailable');return structuredClone({...state,positions:state.positions.filter(p=>p.quantity!==0),timestamp:new Date(clock()).toISOString()});},
   getLiveQuote:async()=>({bid:price,ask:price,last:price,timestamp:new Date(clock()-(flags.stale?120000:0)).toISOString(),halted:flags.halted,tradable:!flags.halted,lotSize:1,tickSize:0.01}),
   dispatchLive:async(_user,action,request,input,permit)=>{
     consumePermit(permit,{accountId:input.accountId,action});writes.push({action,...request});
     if(flags.disconnected)throw new Error('OpenD unavailable');
     if(action==='cancel_order') {const order=state.orders.find(o=>o.order_id===request.brokerOrderId);if(flags.fillStopOnCancel&&order.order_type==='STOP'){flags.fillStopOnCancel=false;fill(order,order.qty-order.dealt_qty);return{order:{...order,status:'FILLED',brokerOrderId:order.order_id,quantity:order.qty,filledQuantity:order.dealt_qty}};}order.order_status='CANCELLED_ALL';return{order:{...order,brokerOrderId:order.order_id,status:'CANCELLED',quantity:order.qty,filledQuantity:order.dealt_qty}};}
     if(action==='modify_order'){const order=state.orders.find(o=>o.order_id===request.brokerOrderId);order.qty=request.quantity;return{order:{...order,brokerOrderId:order.order_id,status:'SUBMITTED',quantity:order.qty,filledQuantity:order.dealt_qty}};}
     const order={order_id:`9000000000000${state.orders.length+1}`,remark:request.clientOrderId,code:`US.${request.symbol}`,symbol:request.symbol,trd_side:request.side,order_type:request.orderType,
       qty:request.quantity,dealt_qty:0,price:request.limitPrice||0,aux_price:request.stopPrice,order_status:flags.reject?'FAILED':'SUBMITTED'};
     state.orders.push(order);
     if(!flags.reject&&request.orderType!=='STOP') fill(order,flags.partial?Math.min(flags.partial,request.quantity):request.quantity);
     if(flags.timeout){flags.timeout=false;throw new Error('Timeout after send');}
     return{order:{brokerOrderId:order.order_id,status:order.order_status,quantity:order.qty,filledQuantity:order.dealt_qty}};
   }};
}
async function harness(prisma,{mode='LIVE_AUTONOMOUS'}={}) {
 const {createRuntimeLeaseService}=require('../../services/runtimeLease');let timestamp=Date.now();const clock=()=>timestamp;
 const user=await prisma.user.create({data:{name:'Execution fixture',email:`${crypto.randomUUID()}@example.invalid`,passwordHash:'LOGIN_DISABLED',verificationStatus:'PENDING_VERIFICATION',role:'LEVEL_3_OWNER_ADMIN'}});
 const keys=crypto.generateKeyPairSync('ed25519'); const env={LIVE_TRADING_ENABLED:'true',LIVE_OPERATOR_PUBLIC_KEY:keys.publicKey.export({type:'spki',format:'pem'}),RENDER_GIT_COMMIT:'TEST_ONLY_REVISION'};
 const broker=fakeBroker(clock);const accountId=`test-${user.id}`;broker.state.accountId=accountId;const leaseService=createRuntimeLeaseService({prisma});const notifications=[];
 const controllerOptions={prisma,leaseService,env,now:clock,getAdapter:async()=>broker,getBrokerInput:async()=>({provider:mode==='PAPER_AUTONOMOUS'?'INTERNAL_PAPER':'MOOMOO',accountId,tradeEnv:'REAL'}),
 getApprovedStrategy:async(_id,id)=>id==='strategy',getPortfolioForUser:async()=>({ledgerState:{cash:10000,equity:10000,positions:{}}}),
 getQuote:async()=>({quote:{last:100,bid:100,ask:100},lastUpdated:new Date(clock()).toISOString()}),marketSessionOpen:async()=>!broker.flags.closed,
 startPaperScheduler:async()=>{},writeUserSetting:async()=>{},readUserSetting:async()=>({}),notify:async(_id,message)=>notifications.push(message)};
 const ctl=createExecutionController(controllerOptions);
 const lifecycle=createLiveLifecycle({controller:ctl,prisma,leaseService,marketSessionOpen:async()=>!broker.flags.closed,env,now:clock});
 const runner=createExecutionRunner({controller:ctl,lifecycle,prisma,readEngineStatus:async()=>({is_running:true}),startScheduler:async()=>{},now:clock});
 await ctl.configure(user.id,{mode,policy:policy(mode==='PAPER_AUTONOMOUS'?'INTERNAL_PAPER':accountId)});
 const c=await ctl.control(user.id);
 const claims={userId:user.id,accountId:c.accountId,mode,policyHash:policyHash(c.policy),revision:env.RENDER_GIT_COMMIT,issuedAt:new Date(clock()).toISOString(),expiresAt:new Date(clock()+3600000).toISOString(),
 explicitActivation:`ACTIVATE ${mode} ${c.accountId}`,acceptanceEvidenceHash:crypto.createHash('sha256').update('TEST_ONLY_SYNTHETIC_EVIDENCE').digest('hex'),acceptance:{...Object.fromEntries(REQUIRED_CHECKS.map(k=>[k,'PASSED'])),realBrokerVerified:true,soakDurationMs:86400000}};
 const authorization={claims,signature:crypto.sign(null,Buffer.from(canonical(claims)),keys.privateKey).toString('base64')};
 await ctl.activate(user.id,authorization);
 async function proposal(overrides={}) {
   const approval=await prisma.approvalRequest.create({data:{userId:user.id,symbol:'TEST',side:'BUY',quantity:2,entryPrice:100,stopLoss:95,takeProfit:120,confidence:95,status:mode==='LIVE_SUPERVISED'?'APPROVED':'PENDING',approvalMode:'FULL_AUTOMATION',createdAt:new Date(clock()),raw:{strategyVersionId:'strategy',auto_execute_eligible:true},...overrides}});
   return ctl.prepare(user.id,{idempotencyKey:`test:${approval.id}`,approvalId:approval.id,symbol:approval.symbol,side:approval.side,quantity:approval.quantity,limitPrice:approval.entryPrice,stopPrice:approval.stopLoss,targetPrice:approval.takeProfit,strategyVersionId:'strategy'});
 }
 return{user,env,broker,ctl,lifecycle,runner,notifications,proposal,authorization,controllerOptions,leaseService,restart:()=>{const fresh=createExecutionController(controllerOptions);return{ctl:fresh,lifecycle:createLiveLifecycle({controller:fresh,prisma,leaseService,marketSessionOpen:async()=>!broker.flags.closed,env,now:clock})};},advance:(ms)=>{timestamp+=ms;},clock,
 cleanup:async()=>{await prisma.runtimeLease.deleteMany({where:{key:{contains:user.id}}});await prisma.user.delete({where:{id:user.id}});}};
}
module.exports={policy,fakeBroker,harness};
