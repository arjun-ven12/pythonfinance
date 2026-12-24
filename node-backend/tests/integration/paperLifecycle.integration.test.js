const test=require('node:test');const assert=require('node:assert/strict');
test('unattended paper cycles keep Python payload bounded and ledger consistent',{skip:!process.env.INTEGRATION_DATABASE_URL},async()=>{
 process.env.DATABASE_URL=process.env.INTEGRATION_DATABASE_URL;
 const db=require('../../services/prisma');const {paperHarness}=require('../helpers/paperHarness.cjs');let h;
 try{h=await paperHarness(db);for(let i=0;i<16;i++)await h.cycle();
 assert.equal(await db.paperTrade.count({where:{userId:h.user.id}}),32);
 const trades=await db.paperTrade.findMany({where:{userId:h.user.id}});
 const visible=await require('../../repositories/tradeRepository').listPaper(h.user.id);
 assert.equal(visible.length,trades.length);
 assert.ok(visible.every(t=>t.status==='FILLED'&&t.entryPrice===t.fillPrice));
 assert.ok(trades.every(t=>JSON.stringify(t.raw).length<10000),'Raw execution must not nest prior histories');
 await h.ctl.stop(h.user.id);assert.equal(await h.ctl.shouldRunPaper(h.user.id),false);
 const verification=await h.ledger.verifyUserLedger(h.user.id);assert.equal(verification.valid,true);
 }finally{if(h)await h.ctl.stop(h.user.id);await db.$disconnect();}
});
test('paper stop fences a Python fill awaiting ledger commit, including later reactivation',{skip:!process.env.INTEGRATION_DATABASE_URL},async()=>{
 process.env.DATABASE_URL=process.env.INTEGRATION_DATABASE_URL;
 const db=require('../../services/prisma');const {paperHarness}=require('../helpers/paperHarness.cjs');let h;
 try{
  h=await paperHarness(db);
  const approval=await db.approvalRequest.create({data:{userId:h.user.id,symbol:'TEST',side:'BUY',quantity:2,entryPrice:100,stopLoss:95,takeProfit:120,confidence:95,status:'APPROVED',approvalMode:'FULL_AUTOMATION',raw:{strategyVersionId:'strategy'}}});
  const filled=await h.paper.runPaperOrder(h.getRequestOrderPayload(approval),h.user.id);
  assert.equal(filled.filled,true);assert.equal(typeof filled.executionGeneration,'number');
  await h.ctl.stop(h.user.id);
  await assert.rejects(h.paper.persistPaperExecutionResult(h.user.id,approval.id,filled),e=>e.code==='ACTIVATION_CHANGED');
  await assert.rejects(h.paper.runPaperOrder(h.getRequestOrderPayload(approval),h.user.id),/stopped/);
  await h.ctl.activate(h.user.id);
  await assert.rejects(h.paper.persistPaperExecutionResult(h.user.id,approval.id,filled),e=>e.code==='ACTIVATION_CHANGED');
  h.setQuoteAge(60000);
  await assert.rejects(h.paper.runPaperOrder(h.getRequestOrderPayload(approval),h.user.id),/fresh execution quote/);
  assert.equal(await db.paperTrade.count({where:{userId:h.user.id}}),0);
  assert.equal((await h.ledger.getPortfolioForUser(h.user.id)).ledgerState.cash,10000);
  assert.equal((await h.ledger.verifyUserLedger(h.user.id)).valid,true);
 }finally{if(h)await h.ctl.stop(h.user.id);await db.$disconnect();}
});
