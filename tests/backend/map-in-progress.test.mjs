/* THE MAP OF A DAY IN PROGRESS (5.0H.57, Parts 50-51).
 *
 * The Operator map drew a Saturday as one line from the barn through every
 * customer, with finished stops shaded. That is a picture of the PLAN, and at
 * eight in the morning it is the right one. At half past eleven the useful
 * picture is a different one entirely — what has been done, where the truck
 * actually is, and what is left — and nothing on the map knew the middle one.
 *
 * THREE STATES, AND ONLY ONE ANSWER TO "WHERE IS HE GOING".
 *
 * The map already marked stops COMPLETED or UPCOMING and promoted the first
 * remaining one to NEXT. Adding the customer a driver is AT or DRIVING TO
 * exposed a contradiction that had been latent: with CURRENT on customer 2, the
 * old rule still promoted customer 3 to NEXT, so one screen gave two answers to
 * the same question. The stop he is driving to IS the next stop.
 *
 * And the anchor is the same evidence the mid-day repair plans from, so the map
 * and the plan cannot disagree about where somebody is.
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
let f=0,p=0; const ok=(l,c,x)=>{ if(c){p++;console.log('PASS '+l);} else {f++;console.log('FAIL '+l+(x!==undefined?'  '+JSON.stringify(x):''));} };
async function req(path,o={}){const r=await fetch(API+path,{method:o.method||(o.body?'POST':'GET'),
  headers:{Authorization:'Bearer '+(o.token||OP),'Content-Type':'application/json'},
  body:o.body?JSON.stringify(o.body):undefined}); let d=null; try{d=await r.json();}catch{} return {status:r.status,data:d};}
const { emptyDays } = await import('../fixture-day.mjs');
const stamp=String(Date.now()).slice(-6);
const [DAY]=await emptyDays(x=>req(x).then(r=>r.data),{seed:5705,count:1});

const dv=await req('/api/operator/drivers',{body:{display_name:'Map Anchor '+stamp,
  phone:'(555) 098-'+stamp.slice(-4),training_status:'READY',driver_tier:1,issue_device:true}});
const DID=dv.data.driver_id, TOKEN=dv.data.device_token;
await req('/api/operator/trucks',{body:{driver_id:DID,truck_type:'PICKUP',truck_size:'HALF_TON',
  stacking_method:'STACKED',capacity_evidence:'OBSERVED',capacity_juniors:3,
  evidence_note:'Map fixture. Not a real measurement.'}});
await req('/api/operator/availability',{body:{date:DAY,driver_id:DID,response:'YES'}});
for (const [who,addr] of [['Alpha','1025 Univeter Rd, Canton, GA 30115'],
                          ['Bravo','2020 Sixes Rd, Canton, GA 30114'],
                          ['Chester','600 Marietta Hwy, Canton, GA 30114']]) {
  const o=await req('/api/operator/orders',{body:{customer_name:who+' '+stamp,
    phone:'(555) 099-'+String(Date.now()%10000),address:addr,service:'STACKED',
    requested_date:DAY,expected_home:'YES',source_timestamp:new Date().toISOString(),
    items:[{package:'JUNIOR',quantity:1}]}});
  await req('/api/operator/assign',{body:{order_id:o.data.order_id,driver_id:DID,date:DAY}});
}
const off=await req('/api/operator/plan?date='+DAY);
await req('/api/operator/plan',{method:'POST',body:{date:DAY,action:'APPROVE_ALL',
  plan_id:off.data.plan_id,server_plan_token:off.data.server_plan_token,
  input_hash:off.data.input_hash,plan_fingerprint:off.data.plan_fingerprint,
  source:off.data.source||'OPTIMIZER',idempotency_key:'mapanchor-'+stamp,
  assignments:(off.data.plan.assignments||[]).map(a=>({driver_id:a.driver_id,
    stops:a.stops.map(s=>({order_id:s.order_id}))}))}});

const rt=await req('/api/driver/route/current?date='+DAY,{token:TOKEN});
const stops=rt.data.stops||[];
const routeId=rt.data.route.route_id;
await req('/api/driver/load',{token:TOKEN,method:'POST',
  body:{route_id:routeId,load_index:1,event:'LEFT_BARN',write_key:'ma-'+stamp}});

/* First delivered, second being driven to. */
await req('/api/driver/events',{token:TOKEN,method:'POST',body:{events:[
  {event_id:'a1-'+stamp,route_stop_id:stops[0].stop_id,event_type:'ARRIVED',payload:{},client_created_at:new Date().toISOString()},
  {event_id:'a2-'+stamp,route_stop_id:stops[0].stop_id,event_type:'COMPLETE',payload:{},client_created_at:new Date().toISOString()},
  {event_id:'a3-'+stamp,route_stop_id:stops[1].stop_id,event_type:'STARTED_DRIVING',payload:{},client_created_at:new Date().toISOString()}
]}});

const map=await req('/api/operator/route-map?date='+DAY);
ok('the map answers', map.status===200, map.status);
const d=(map.data.drivers||[]).find(x=>x.driver_id===DID);
ok('the driver is on the map', !!d, (map.data.drivers||[]).length);

ok('the map says where his truck is', !!(d&&d.anchor), d&&d.anchor);
ok('  and NOT at the barn, because he has left it', d&&d.anchor&&d.anchor.kind!=='BARN', d&&d.anchor&&d.anchor.kind);
ok('  in words a person reads', !!(d&&d.anchor&&d.anchor.says), d&&d.anchor&&d.anchor.says);
if (d&&d.anchor) console.log('   anchor: '+d.anchor.kind+' — "'+d.anchor.says+'"');

const all=(d.legs||[]).flatMap(l=>l.stops||[]);
const states=all.map(s=>s.status);
ok('the delivered customer reads as done', states.includes('COMPLETED'), states);
ok('the one he is driving to reads as happening now', states.includes('CURRENT'), states);
ok('and the rest read as still to come',
   states.includes('UPCOMING') || states.includes('NEXT'), states);
/* AND NOTHING ELSE CLAIMS TO BE THE NEXT STOP. The map marked the first
   remaining stop as NEXT regardless, so a driver on his way to customer 2 had
   customer 2 drawn as CURRENT and customer 3 drawn as NEXT — two answers to one
   question, on one screen. */
ok('  and nothing else is also called the next stop',
   !(states.includes('CURRENT') && states.includes('NEXT')), states);
ok('  three different states on one day', new Set(states).size>=3, states);
console.log('   stops: '+all.map(s=>s.seq+':'+s.status).join('  '));
console.log('\nPASSED '+p+'   FAILED '+f);
process.exit(f?1:0);
