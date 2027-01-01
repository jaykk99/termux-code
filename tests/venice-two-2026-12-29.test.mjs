import test from 'node:test'; import assert from 'node:assert';
import { veniceTwoPlan, raceVeniceTwo, isVeniceTwoPin, shouldUseVeniceTwoMode, VENICE_TWO_WARNING } from '../lib/venice-two.mjs';
import { completeWithFailover } from '../lib/failover.mjs';
import { resolveModel } from '../lib/models.mjs';
import { defaultModelRows, allModelRows } from '../lib/only-two-models.mjs';
const ds={provider:'venice-guest',auth:'venice-guest',id:'deepseek-v4-1-flash-uncensored',label:'DS'};
const glm={provider:'venice-guest',auth:'venice-guest',id:'olafangensan-glm-4.7-flash-heretic',label:'GLM'};
const other={provider:'horde',auth:'horde',id:'x',label:'X'};
test('plan exact two, fastest first, warning cap/no fallback',()=>{
 const p=veniceTwoPlan([other,ds,glm],{routeHealth:{latencyP50Ms:(k)=>k.includes('glm')||k.includes('olaf')?1000:9000}});
 assert.deepEqual(p.eligible.map(r=>r.model.id),[glm.id,ds.id]);
 assert.match(VENICE_TWO_WARNING,/cap.*still applies.*dead until reset.*exit/s);
 assert.equal(isVeniceTwoPin('venice-two'),true);
});
test('picker + resolve virtual',async()=>{
 assert.ok(!defaultModelRows([ds,glm]).some(m=>m.id==='venice-two'));
 assert.ok(allModelRows([ds,glm]).some(m=>m.id==='venice-two'));
 assert.equal((await resolveModel('venice-two')).provider,'venice-two');
});
test('sequential: sibling only after lead fails, never concurrent, cap stops sibling',async()=>{
 const order=[]; let active=0, maxActive=0;
 const out=await raceVeniceTwo([ds,glm],async(m,{onToken})=>{
   active++; maxActive=Math.max(maxActive,active); order.push(m.id);
   await new Promise(r=>setTimeout(r,10)); active--;
   if(m===ds) throw new Error('empty reply');
   onToken('g'); return {text:'glm'};
 },{hedgeMs:1});
 assert.equal(out.model,glm); assert.deepEqual(order,[ds.id,glm.id]); assert.equal(maxActive,1);
 // Slow lead success: sibling never starts (shared page/budget).
 let calls=0;
 const slow=await raceVeniceTwo([ds,glm],async(m)=>{calls++; await new Promise(r=>setTimeout(r,30)); return {text:m.id};},{hedgeMs:1});
 assert.equal(slow.model,ds); assert.equal(calls,1);
 calls=0;
 await assert.rejects(raceVeniceTwo([ds,glm],async()=>{calls++; throw new Error('daily cap reached 429');},{hedgeMs:1}),/cap/);
 assert.equal(calls,1);
});
test('failover veniceTwo never calls other rung',async()=>{
 const seen=[];
 const out=await completeWithFailover([other,ds,glm],[{role:'user',content:'hi'}],async(m)=>{seen.push(m.id); return {text:'PONG',servedModel:m.id};},null,
  {veniceTwo:true,veniceTwoOrder:[glm,ds],veniceTwoHedgeMs:10000,guestAttempted:{attempted:false}});
 assert.equal(out.model.id,glm.id); assert.deepEqual(seen,[glm.id]);
});

test('explicit auto or manual model choice overrides legacy Venice-two env force',()=>{
 assert.equal(shouldUseVeniceTwoMode({autoMode:true,forceEnv:true,manuallyChosen:true}),false);
 assert.equal(shouldUseVeniceTwoMode({forceEnv:true,manuallyChosen:true}),false);
 assert.equal(shouldUseVeniceTwoMode({forceEnv:true,manuallyChosen:false}),true);
 assert.equal(shouldUseVeniceTwoMode({model:{id:'venice-two',provider:'venice-two'}}),true);
 assert.equal(shouldUseVeniceTwoMode({internal:true,forceEnv:true}),false);
});
