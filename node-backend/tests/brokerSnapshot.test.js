const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeOrders } = require('../features/execution/services/brokerSnapshot');
test('current broker state replaces older history while preserving class-share symbols and string IDs', () => {
 const old={order_id:'9007199254740993123',remark:'intent',code:'US.BRK.B',order_status:'SUBMITTED',updated_time:'2026-11-03T10:00:00Z'};
 const current={...old,order_status:'FILLED_ALL',updated_time:'2026-11-03T10:01:00Z'};
 assert.deepEqual(normalizeOrders([old,current,old]),[current]);
});
test('one broker ID cannot silently change its client identity',()=>{
 assert.throws(()=>normalizeOrders([{order_id:'id',remark:'one'},{order_id:'id',remark:'two'}]),e=>e.code==='RECONCILIATION_MISMATCH');
 assert.throws(()=>normalizeOrders([{}]),e=>e.code==='RECONCILIATION_MISMATCH');
});
test('SDK failure and pending submission states cannot be normalized as accepted broker orders',async()=>{
 const create=require('../features/broker/adapters/moomoo/moomooAdapter');
 for(const [status,expected] of [['SUBMIT_FAILED','REJECTED'],['SUBMITTING','SUBMITTING'],['WAITING_SUBMIT','SUBMITTING']]){
  const adapter=create({bridgeRunner:async()=>({order:{order_id:'id',code:'US.TEST',qty:2,order_status:status}})});
  const response=await adapter.getOrderStatus('u',{brokerOrderId:'id'},{tradeEnv:'SIMULATE'});
  assert.equal(response.order.status,expected);
 }
});
