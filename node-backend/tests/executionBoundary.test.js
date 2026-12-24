const test=require('node:test');const assert=require('node:assert/strict');const crypto=require('node:crypto');
const {signActivation}=require('../scripts/sign-live-activation.cjs');
const {REQUIRED_CHECKS,verifyAuthorization,issuePermit,consumePermit}=require('../features/execution/services/liveAuthorization');
const {policy}=require('./helpers/liveHarness.cjs');const {validatePolicy,policyHash}=require('../features/execution/services/executionPolicy');
test('offline activation signing rejects fixture/short soak and binds exact policy/revision',()=>{
 const p=validatePolicy(policy(),'LIVE_AUTONOMOUS');const status={control:{userId:'u',accountId:p.accountId,mode:'LIVE_AUTONOMOUS',policy:p}};
 const keys=crypto.generateKeyPairSync('ed25519');const privateKey=keys.privateKey.export({type:'pkcs8',format:'pem'});
 const evidence={accountId:p.accountId,revision:'revision',realBrokerVerified:true,checks:Object.fromEntries(REQUIRED_CHECKS.map(k=>[k,'PASSED'])),artifacts:Object.fromEntries(REQUIRED_CHECKS.map(k=>[k,['fixture-test-only']])),paperSoak:{status:'PASSED',externalMarketFeedVerified:true,actualDurationMs:86400000}};
 const args={status,evidence,privateKey,confirmation:`ACTIVATE LIVE_AUTONOMOUS ${p.accountId}`};
 assert.throws(()=>signActivation({...args,evidence:{...evidence,realBrokerVerified:false}}));assert.throws(()=>signActivation({...args,evidence:{...evidence,paperSoak:{...evidence.paperSoak,actualDurationMs:180000}}}));
 const envelope=signActivation(args);const context={userId:'u',mode:'LIVE_AUTONOMOUS',policy:p,env:{LIVE_TRADING_ENABLED:'true',LIVE_OPERATOR_PUBLIC_KEY:keys.publicKey.export({type:'spki',format:'pem'}),RENDER_GIT_COMMIT:'revision'}};
 assert.equal(verifyAuthorization(envelope,context).policyHash,policyHash(p));assert.throws(()=>verifyAuthorization(envelope,{...context,policy:{...p,maxOrderNotional:999}}));assert.throws(()=>verifyAuthorization(envelope,{...context,env:{...context.env,RENDER_GIT_COMMIT:'new-deploy'}}));
 assert.throws(()=>verifyAuthorization(envelope,{...context,env:{...context.env,LIVE_TRADING_ENABLED:'false'}}));
});
test('live dispatch permits are one-use and account/action-bound',()=>{
 const p=issuePermit({accountId:'42',action:'place_order',intentId:'i'});assert.equal(consumePermit(p,{accountId:'42',action:'place_order'}).intentId,'i');assert.throws(()=>consumePermit(p,{accountId:'42',action:'place_order'}));
 assert.throws(()=>consumePermit(issuePermit({accountId:'42',action:'cancel_order'}),{accountId:'43',action:'place_order'}));
});
test('execution routes restrict mutations to owner and human exact confirmation',async()=>{
 const express=require('express');const {createExecutionRouter}=require('../features/execution/routes/execution.routes');const app=express();app.use(express.json());
 let role='LEVEL_1_USER';let dispatches=0;
 app.use((req,_res,next)=>{req.user={id:'owner',role};next();});
 app.use('/api/execution',createExecutionRouter({controller:{status:async id=>({userId:id}),dispatch:async()=>{dispatches++;return{ok:true};}},lifecycle:{},prisma:{}}));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const url=`http://127.0.0.1:${server.address().port}/api/execution`;
 try{assert.equal((await fetch(url+'/intents/i/authorize',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,403);
 role='LEVEL_3_OWNER_ADMIN';assert.equal((await fetch(url+'/intents/i/authorize',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,400);assert.equal(dispatches,0);
 assert.equal((await fetch(url+'/intents/i/authorize',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({confirmation:'EXECUTE LIVE i'})})).status,200);assert.equal(dispatches,1);
 }finally{await new Promise(r=>server.close(r));}
});
test('legacy paper synchronization rejects REAL overrides before accessing a broker',async()=>{
 const service=require('../features/broker/services/brokerPaperExecution.service')({readResolvedBrokerConfigForUser:async()=>({config:{tradeEnv:'SIMULATE'}})});
 await assert.rejects(service.synchronizeOrders('u',{runtimeInput:{tradeEnv:'REAL'}}),/Live orders/);
 await assert.rejects(service.executeApproval('u','a',{runtimeInput:{defaultTrdEnv:'REAL'}}),/Live orders/);
 await assert.rejects(service.importExternalOrder('u',{runtimeInput:{tradeEnv:'real'}}),/Live orders/);
});
test('legacy paper synchronization cannot consume an old persisted live order after config changes',async()=>{
 const service=require('../features/broker/services/brokerPaperExecution.service')({readResolvedBrokerConfigForUser:async()=>({config:{tradeEnv:'SIMULATE'}}),brokerOrdersRepository:{getOrderById:async()=>({id:'i',mode:'LIVE_AUTONOMOUS'})}});
 await assert.rejects(service.syncOrder('u','i'),/Live orders/);
});
