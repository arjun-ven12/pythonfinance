const path=require('node:path');const crypto=require('node:crypto');
async function paperHarness(prisma){
 const ledger=require('../../services/portfolioLedgerService');const repo=require('../../repositories/transactionLedgerRepository');
 const {createRuntimeLeaseService}=require('../../services/runtimeLease');const leaseService=createRuntimeLeaseService({prisma});
 const user=await prisma.user.create({data:{name:'Fixture paper soak',email:`${crypto.randomUUID()}@example.invalid`,passwordHash:'LOGIN_DISABLED'}});
 await prisma.$transaction(tx=>repo.appendEvents(tx,user.id,[{eventType:'CASH_DEPOSIT',cashDelta:10000,metadata:{startingCash:10000}}]));
 let price=100;let open=true;let quoteAge=0;
 const settings={execution_mode:'FULL_AUTOMATION',auto_execute_confidence_threshold:85,max_trade_size_for_auto_execution:2000,max_auto_trades_per_cycle:5,max_auto_trades_per_day:1000};
 const getQuote=async()=>({quote:{last:price,bid:price,ask:price},lastUpdated:new Date(Date.now()-quoteAge).toISOString()});
 const getRequestOrderPayload=require('../../features/approvals/services/approvalRecords.service')({}).getRequestOrderPayload;
 const pythonEngineDir=path.resolve(__dirname,'../../../python-engine');
 const paper=require('../../features/paperExecution/services/paperExecution.service')({prisma,...ledger,getQuote,requireUserId:id=>id,spawn:require('../../services/managedProcess').spawn,
 appendOutput:(text,chunk)=>(text+chunk).slice(-100000),getProcessFailureMessage:(label,stderr)=>`${label}: ${stderr}`,getPythonPath:()=>process.env.PYTHON_ENGINE_PYTHON||path.join(pythonEngineDir,'.venv/bin/python'),
 parseJsonOutput:JSON.parse,paperExecutionPath:path.join(pythonEngineDir,'paper_execution.py'),pythonEngineDir});
 const {createExecutionController}=require('../../features/execution/services/executionController');
 const p={...require('./liveHarness.cjs').policy('INTERNAL_PAPER'),maxDailyNotional:1000000,maxDailyOrders:1000};
 const ctl=createExecutionController({prisma,leaseService,getAdapter:async()=>{throw Error('No broker in paper fixture');},getBrokerInput:async()=>({provider:'INTERNAL_PAPER'}),
 getPortfolioForUser:ledger.getPortfolioForUser,getQuote,marketSessionOpen:async()=>open,getApprovedStrategy:async(_id,id)=>id==='strategy',
 startPaperScheduler:async()=>{},writeUserSetting:async()=>{},readUserSetting:async()=>settings});
 await ctl.configure(user.id,{mode:'PAPER_AUTONOMOUS',policy:p});await ctl.activate(user.id);
 const auto=require('../../features/automation/services/autonomousPaperTrading.service')({prisma,leaseService,readResolvedBrokerConfig:async()=>({provider:'INTERNAL_PAPER'}),getDefaultExecutionSettings:()=>settings,
 readUserSetting:async()=>settings,getRequestOrderPayload,...paper,shouldRun:id=>ctl.shouldRunPaper(id),beforeOrder:(id,a)=>ctl.paperRisk(id,a),allocateOrder:(id,a)=>ctl.allocatePaper(id,a),
 getSignalCutoff:async()=>new Date(Date.now()-300000),runPreTradeAnalysis:async()=>({allow_trade:true,recommendation:'EXECUTE',validated_price:price}),
 transitionApprovalRequest:async({id,toStatus,updates,decisionNote})=>prisma.approvalRequest.update({where:{id},data:{...updates,status:toStatus,decisionNote}})});
 const {createPositionProtectionService}=require('../../features/automation/services/positionProtection.service');
 const protection=createPositionProtectionService({prisma,leaseService,...paper,getPortfolioForUser:ledger.getPortfolioForUser,getQuote,
 readUserSetting:async()=>settings,readResolvedBrokerConfig:async()=>({provider:'INTERNAL_PAPER'}),getRequestOrderPayload,
 appendMark:(id,symbol,price)=>prisma.$transaction(tx=>repo.appendEvents(tx,id,[{eventType:'POSITION_MARK_TO_MARKET',symbol,price,metadata:{lastPrice:price}}]))});
 async function cycle(){price=100;const approval=await prisma.approvalRequest.create({data:{userId:user.id,symbol:'TEST',side:'BUY',quantity:2,entryPrice:100,stopLoss:95,takeProfit:120,confidence:95,approvalMode:'FULL_AUTOMATION',
 raw:{strategyVersionId:'strategy',auto_execute_eligible:true,order:{confidence:95,execution_route:{route:'READY_FOR_AUTO_EXECUTION'}}}}});
 const entries=await auto.processEligibleApprovals({userId:user.id});if(entries.executed!==1)throw Error(`Paper entry failed: ${JSON.stringify(entries)}`);
 price=121;const exits=await protection.processUser(user.id);if(exits.some(e=>e.error))throw Error(JSON.stringify(exits));
 const result=await ledger.getPortfolioForUser(user.id);if(Object.keys(result.ledgerState.positions).length)throw Error('Position failed to close');
 if(!(await ledger.verifyUserLedger(user.id)).valid)throw Error('Ledger hash chain invalid');
 const repeated=await auto.processEligibleApprovals({userId:user.id});if(repeated.executed)throw Error('Duplicate paper entry');
 return{approvalId:approval.id,equity:result.ledgerState.equity};}
 return{user,ctl,auto,protection,cycle,setOpen:value=>{open=value;},setQuoteAge:value=>{quoteAge=value;},ledger,paper,getRequestOrderPayload};
}
module.exports={paperHarness};
