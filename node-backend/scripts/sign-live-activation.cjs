#!/usr/bin/env node
// Offline only. This script never connects to a broker or changes application state.
const fs=require('node:fs');const crypto=require('node:crypto');
const {canonical,policyHash}=require('../features/execution/services/executionPolicy');
const {REQUIRED_CHECKS}=require('../features/execution/services/liveAuthorization');
function signActivation({status,evidence,privateKey,confirmation,ttlMs=3600000,now=Date.now()}) {
 const c=status.control;if(!c||!['LIVE_SUPERVISED','LIVE_AUTONOMOUS'].includes(c.mode))throw Error('Export a configured live execution status first.');
 if(confirmation!==`ACTIVATE ${c.mode} ${c.accountId}`)throw Error('The exact explicit activation phrase is required.');
 if(evidence.accountId!==c.accountId||!evidence.revision||evidence.realBrokerVerified!==true||REQUIRED_CHECKS.some(k=>evidence.checks?.[k]!=='PASSED'))throw Error('Real account acceptance evidence is incomplete. Read-only probes and fixtures cannot satisfy acceptance.');
 if(evidence.paperSoak?.status!=='PASSED'||evidence.paperSoak?.externalMarketFeedVerified!==true||!(evidence.paperSoak.actualDurationMs>=86400000))throw Error('A completed 24-hour paper soak with real market data is required.');
 if(REQUIRED_CHECKS.some(k=>!Array.isArray(evidence.artifacts?.[k])||!evidence.artifacts[k].length))throw Error('Each acceptance check requires retained evidence references.');
 if(!Number.isFinite(ttlMs)||ttlMs<60000||ttlMs>86400000)throw Error('Authorization lifetime must be 1 minute to 24 hours.');
 const claims={userId:c.userId,mode:c.mode,accountId:c.accountId,policyHash:policyHash(c.policy),revision:evidence.revision,issuedAt:new Date(now).toISOString(),expiresAt:new Date(now+ttlMs).toISOString(),explicitActivation:confirmation,
 acceptanceEvidenceHash:crypto.createHash('sha256').update(canonical(evidence)).digest('hex'),acceptance:{...evidence.checks,realBrokerVerified:true,soakDurationMs:evidence.paperSoak.actualDurationMs}};
 const key=crypto.createPrivateKey(privateKey);if(key.asymmetricKeyType!=='ed25519')throw Error('Use an Ed25519 operator key.');
 return{claims,signature:crypto.sign(null,Buffer.from(canonical(claims)),key).toString('base64')};
}
if(require.main===module){try{
 const [statusFile,evidenceFile,keyFile,outputFile,confirmation,ttl]=process.argv.slice(2);
 if(!confirmation)throw Error('Usage: node scripts/sign-live-activation.cjs status.json evidence.json /private/operator.pem activation.json "ACTIVATE MODE ACCOUNT" [ttl-ms]');
 const result=signActivation({status:JSON.parse(fs.readFileSync(statusFile)),evidence:JSON.parse(fs.readFileSync(evidenceFile)),privateKey:fs.readFileSync(keyFile),confirmation,ttlMs:ttl===undefined?3600000:Number(ttl)});
 fs.writeFileSync(outputFile,JSON.stringify(result,null,2),{mode:0o600,flag:'wx'});console.log('Signed activation written. No execution mode was changed.');
 }catch(e){console.error(e.message);process.exitCode=1;}}
module.exports={signActivation};
