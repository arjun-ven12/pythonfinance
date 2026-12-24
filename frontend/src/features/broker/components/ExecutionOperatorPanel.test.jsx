import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ExecutionOperatorPanel from './ExecutionOperatorPanel';
import { apiFetch } from '../../../services/apiClient';
vi.mock('../../../services/apiClient',()=>({API_BASE_URL:'',apiFetch:vi.fn()}));
afterEach(()=>{cleanup();vi.resetAllMocks();});
const control={mode:'LIVE_SUPERVISED',status:'ACTIVE',accountId:'42',currency:'USD',policy:{symbols:['TEST'],markets:['US'],strategyVersionIds:['s'],maxDailyLossPct:1,maxDrawdownPct:3,maxGrossExposurePct:30,maxOpenPositions:3},snapshot:{authenticated:true,equity:10000,cash:9000,buyingPower:9000,positions:[],positionsProtected:true},dayStartEquity:10000,highWaterEquity:10000};
function mock(status={control,deploymentLiveEnabled:false,intents:[],events:[]}) {apiFetch.mockImplementation(async(url,options)=>({ok:true,json:async()=>url.endsWith('/status')?status:url.endsWith('/strategies')?[]:url.endsWith('/intents')?{id:'intent',symbol:'TEST',side:'BUY',quantity:2,limitPrice:100,accountId:'42',stopPrice:95,targetPrice:120}:JSON.parse(options?.body||'{}')}));}
describe('execution operator controls',()=>{
 it('distinguishes live money and keeps activation disabled behind deployment gate',async()=>{mock();render(<ExecutionOperatorPanel/>);expect(await screen.findByText('LIVE • REAL MONEY')).toBeTruthy();expect(screen.getByRole('button',{name:'Activate configured mode'}).disabled).toBe(true);expect(screen.getByText('Exposure utilization')).toBeTruthy();});
 it('emergency stop calls only the stop API',async()=>{mock();render(<ExecutionOperatorPanel/>);await screen.findByText('LIVE • REAL MONEY');fireEvent.click(screen.getByRole('button',{name:/Emergency stop/}));await waitFor(()=>expect(apiFetch.mock.calls.some(([url,opts])=>url.endsWith('/stop')&&opts.method==='POST')).toBe(true));expect(apiFetch.mock.calls.some(([url])=>url.includes('/authorize'))).toBe(false);});
 it('requires confirmation before supervised execution',async()=>{mock({control,deploymentLiveEnabled:true,intents:[],events:[]});render(<ExecutionOperatorPanel/>);await screen.findByText('LIVE • REAL MONEY');fireEvent.change(screen.getByLabelText('Approved proposal ID'),{target:{value:'proposal'}});fireEvent.click(screen.getByRole('button',{name:'Prepare approved live order'}));await screen.findByRole('dialog');expect(apiFetch.mock.calls.some(([url])=>url.endsWith('/authorize'))).toBe(false);fireEvent.click(screen.getByRole('button',{name:'Execute live order'}));await waitFor(()=>expect(apiFetch.mock.calls.some(([url,opts])=>url.endsWith('/intents/intent/authorize')&&JSON.parse(opts.body).confirmation==='EXECUTE LIVE intent')).toBe(true));});
 it('surfaces deterministic server failures',async()=>{mock();render(<ExecutionOperatorPanel/>);await screen.findByText('LIVE • REAL MONEY');apiFetch.mockImplementationOnce(async()=>({ok:false,json:async()=>({error:'Broker state is uncertain'})}));fireEvent.click(screen.getByRole('button',{name:'Reconcile account'}));expect(await screen.findByRole('alert')).toHaveProperty('textContent','Broker state is uncertain');});
});
it('a partial reduction requires confirmation with the exact share count',async()=>{
 const parent={id:'parent',symbol:'TEST',purpose:'ENTRY',side:'BUY',quantity:2,filledQuantity:2,protectionState:'PROTECTED',accountId:'42'};
 mock({control:{...control,snapshot:{...control.snapshot,positions:[{symbol:'TEST',quantity:2,marketValue:200}]}},deploymentLiveEnabled:true,intents:[parent],events:[]});
 render(<ExecutionOperatorPanel/>);await screen.findByText('LIVE • REAL MONEY');fireEvent.change(screen.getByLabelText('Reduction shares for TEST'),{target:{value:'1'}});fireEvent.click(screen.getByRole('button',{name:'Reduce TEST'}));await screen.findByRole('dialog');
 expect(apiFetch.mock.calls.some(([url])=>url.endsWith('/close'))).toBe(false);fireEvent.click(screen.getByRole('button',{name:'Execute live order'}));
 await waitFor(()=>expect(apiFetch.mock.calls.some(([url,opts])=>url.endsWith('/positions/parent/close')&&JSON.parse(opts.body).confirmation==='REDUCE LIVE TEST 1'&&JSON.parse(opts.body).quantity===1)).toBe(true));
});
it('emergency stop stays available during a slow mutation and busy state tracks both requests',async()=>{
 mock(); const original=apiFetch.getMockImplementation(); let release;
 apiFetch.mockImplementation((url,options)=>url.endsWith('/reconcile')?new Promise(resolve=>{release=()=>resolve({ok:true,json:async()=>({})});}):original(url,options));
 render(<ExecutionOperatorPanel/>);await screen.findByText('LIVE • REAL MONEY');
 fireEvent.click(screen.getByRole('button',{name:'Reconcile account'}));
 await waitFor(()=>expect(screen.getByRole('button',{name:'Reconcile account'}).disabled).toBe(true));
 const stop=screen.getByRole('button',{name:/Emergency stop/});expect(stop.disabled).toBe(false);fireEvent.click(stop);
 await waitFor(()=>expect(apiFetch.mock.calls.some(([url])=>url.endsWith('/stop'))).toBe(true));
 expect(screen.getByRole('button',{name:'Reconcile account'}).disabled).toBe(true);
 release();await waitFor(()=>expect(screen.getByRole('button',{name:'Reconcile account'}).disabled).toBe(false));
});
it('stale broker snapshots cannot present authentication or protection as currently confirmed',async()=>{
 mock({control:{...control,lastReconciledAt:'1970-01-01T00:00:00Z'},deploymentLiveEnabled:false,intents:[],events:[]});
 render(<ExecutionOperatorPanel/>);await screen.findByText('LIVE • REAL MONEY');
 expect(screen.getByText('Broker snapshot is stale; connection and protection require reconciliation.')).toBeTruthy();
 expect(screen.getByText('Unverified / stale')).toBeTruthy();expect(screen.getByText('Unverified / pending')).toBeTruthy();
 expect(screen.queryByText('Yes, at last reconciliation')).toBeNull();
});
