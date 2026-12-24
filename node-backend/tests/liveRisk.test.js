const test=require('node:test');const assert=require('node:assert/strict');
const {validatePolicy,riskDecision}=require('../features/execution/services/executionPolicy');
const {policy}=require('./helpers/liveHarness.cjs');
function input(){const p=validatePolicy(policy(),'LIVE_AUTONOMOUS');return{policy:p,order:{symbol:'TEST',market:'US',strategyVersionId:'strategy',side:'BUY',orderType:'LIMIT',quantity:2,limitPrice:100,stopPrice:95,targetPrice:120},
 snapshot:{accountId:'test-account',currency:'USD',reconciled:true,authenticated:true,timestamp:new Date().toISOString(),equity:10000,dayStartEquity:10000,highWaterEquity:10000,cash:10000,buyingPower:10000,positions:[],markets:['US'],protectionVerified:true,positionsProtected:true},
 quote:{bid:100,ask:100,timestamp:new Date().toISOString(),lotSize:1,tickSize:0.01,halted:false,tradable:true},marketOpen:true,approvedStrategy:true};}
test('deterministic risk accepts an approved bounded entry',()=>assert.equal(riskDecision(input()).allowed,true));
for(const [name,mutate,code] of [
 ['market closure',i=>i.marketOpen=false,'MARKET_CLOSED'],['stale quote',i=>i.quote.timestamp=new Date(0).toISOString(),'STALE_MARKET_DATA'],
 ['halt',i=>i.quote.halted=true,'STALE_MARKET_DATA'],['cash',i=>i.snapshot.cash=1,'BUYING_POWER'],['daily loss',i=>i.snapshot.equity=9700,'LOSS_LIMIT'],
 ['drawdown',i=>i.snapshot.highWaterEquity=12000,'LOSS_LIMIT'],['exposure',i=>i.snapshot.positions=[{symbol:'NEXT',quantity:49,marketValue:4900}],'EXPOSURE_LIMIT'],
 ['order cap',i=>i.order.quantity=21,'ORDER_LIMIT'],['stop risk',i=>i.order.stopPrice=1,'STOP_RISK_LIMIT'],
 ['account change',i=>i.snapshot.accountId='other','ACCOUNT_UNVERIFIED'],['strategy',i=>i.approvedStrategy=false,'STRATEGY_NOT_APPROVED'],
 ['protection',i=>i.snapshot.positionsProtected=false,'PROTECTION_UNAVAILABLE'],['daily budget',i=>i.dailyOrders=Array.from({length:10},()=>({reservedNotional:1})),'DAILY_LIMIT'],
 ['duplicate',i=>i.pending=[{symbol:'TEST',state:'UNKNOWN'}],'DUPLICATE_ORDER'],['quote spread',i=>i.quote.ask=101,'SPREAD_LIMIT'],
 ['lot size',i=>i.quote.lotSize=100,'INSTRUMENT_RULES']]) test(`risk blocks ${name}`,()=>{const i=input();mutate(i);assert.throws(()=>riskDecision(i),e=>e.code===code);});
