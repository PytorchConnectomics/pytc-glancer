import assert from 'node:assert/strict';
import test from 'node:test';
import {TestD1} from './d1';
import {DEFAULT_ACTOR} from '../lib/accounts';
import {handleApi} from '../lib/api';
import {parseConfig} from '../lib/config';
const config=parseConfig({PYTC_GLANCER_SOURCES:JSON.stringify([{id:'t',label:'T',bucket:'test-bucket',prefix:'',ngauth_base:'https://auth.example'}])});
const source='gs+ngauth+https://auth.example/test-bucket/seg';
const state={position:[1,2,3],layers:[{type:'image',source:'gs+ngauth+https://auth.example/test-bucket/sample.zarr'},{type:'segmentation',name:'seg',source,segments:['1']}]};
const report={dataset:'sample',segmentation:'seg',total_voxels:10,classes:[{id:'axon',label:'Axon',voxels:10,labels:1,volume_um3:1,segments:[{id:'1',voxels:10,volume_um3:1}]}]};
const camera={position:[1,2,3],projectionOrientation:[0,0,0,1],projectionScale:4};
const stats={total_voxels:10,total_objects:1,classes:[{id:'axon',label:'Axon',objects:1,voxels:10,volume_um3:1}]};
const api=(db:TestD1,path:string,method='GET',body?:unknown,actor=DEFAULT_ACTOR)=>handleApi(new Request(`https://mind.example/api/${path}`,{method,body:body===undefined?undefined:JSON.stringify(body)}),db.db,config,actor);
async function ok(res:Promise<Response>, status=200):Promise<any> {const r=await res,b=await r.json(); assert.equal(r.status,status,JSON.stringify(b));return b;}
async function fixture(){const db=new TestD1(7).seed(state);await ok(api(db,'glances/key/report','PUT',report));await ok(api(db,'glances/key/review','PUT',{class_review:{'1':{verdict:'keep',class:'axon',to:null,at:1}}}));return db;}
function png(){const b=Buffer.alloc(26);b.write('RIFF',0);b.writeUInt32LE(18,4);b.write('WEBPVP8L',8);b.writeUInt32LE(6,16);b[20]=0x2f;b.writeUInt32LE(255|(255<<14),21);return b.toString('base64');}
const frameBody=(v:any)=>({segmentation:'seg',camera,stats,report_updated_at:v.report_updated_at,review_updated_at:v.review_updated_at,glance_updated_at:v.glance_updated_at});
test('provisional classes are available before frames without report decompression',async()=>{const db=await fixture();const g=await ok(api(db,'gallery'));assert.equal(g.entries[0].views[0].id,'class:axon');assert.equal(g.entries[0].views[0].provisional,true);assert.equal(g.entries[0].views[0].shot,null);});
test('every visible segmentation source is checked; invisible layers remain hidden',async()=>{const db=await fixture();const extra={type:'segmentation',source:'https://bad.example/seg',segments:['2']};const make=(visible:boolean)=>({...state,layers:[...state.layers,{...extra,visible}]});let b=await ok(api(db,'glances/key/views','POST',{name:'bad',state:make(true)}),400);assert.equal(b.error,'unsupported_view');assert.equal(b.detail,'Every visible segmentation layer needs a configured gs+ngauth precomputed source.');const view=await ok(api(db,'glances/key/views','POST',{name:'good',state:make(false)}),201);assert.equal(view.state.layers[2].visible,false);assert.equal((await api(db,'glances/key/views','GET',undefined,{id:'other',label:'Other'})).status,404);});
test('frames and shots reject stale source stamps; missing meshes reach both responses',async()=>{const db=await fixture();let v=await ok(api(db,'glances/key/views'));const fb=frameBody(v);await ok(api(db,'glances/key/views/frame','PUT',fb));v=await ok(api(db,'glances/key/views'));let view=v.views[0];assert.equal(view.id,'class:axon');await ok(api(db,`glances/key/views/${view.id}/shot`,'PUT',{hash:view.hash,inputs:view.inputs,image:png(),missing_meshes:['1']}));v=await ok(api(db,'glances/key/views'));assert.equal(v.views[0].current,true);assert.deepEqual(v.views[0].shot.missing_meshes,['1']);let g=await ok(api(db,'gallery'));assert.deepEqual(g.entries[0].views[0].shot.missing_meshes,['1']);db.sqlite.exec('UPDATE glance_reviews SET updated_at=updated_at+1');v=await ok(api(db,'glances/key/views'));assert.equal(v.views[0].current,false);assert.equal((await api(db,`glances/key/views/${view.id}/shot`,'PUT',{hash:v.views[0].hash,inputs:v.views[0].inputs,image:png(),missing_meshes:[]})).status,409);assert.equal((await api(db,'glances/key/views/frame','PUT',fb)).status,409);});
test('shots from the previous capture version are no longer current in either listing',async()=>{
 const db=await fixture();let v=await ok(api(db,'glances/key/views'));await ok(api(db,'glances/key/views/frame','PUT',frameBody(v)));
 const user=await ok(api(db,'glances/key/views','POST',{name:'user',state}),201);v=await ok(api(db,'glances/key/views'));
 for(const view of v.views) await ok(api(db,`glances/key/views/${view.id}/shot`,'PUT',{hash:view.hash,inputs:view.inputs,image:png(),missing_meshes:[]}));
 v=await ok(api(db,'glances/key/views'));assert.ok(v.views.every((view:any)=>view.current));
 // Simulate persisted screenshots created with the pre-fix capture implementation.
 db.sqlite.exec("UPDATE glance_view_shots SET inputs = CASE WHEN view_id LIKE 'class:%' THEN 'c1' || substr(inputs, 3) ELSE 'u1' || substr(inputs, 3) END");
 v=await ok(api(db,'glances/key/views'));assert.equal(v.views.find((view:any)=>view.id==='class:axon').current,false);assert.equal(v.views.find((view:any)=>view.id===user.id).current,false);
 const gallery=await ok(api(db,'gallery'));assert.ok(gallery.entries[0].views.every((view:any)=>!view.current));
});
test('idempotent frame writes nothing and races cannot mark shots current',async()=>{
  const db=await fixture(); let v=await ok(api(db,'glances/key/views')); const fb=frameBody(v);
  await ok(api(db,'glances/key/views/frame','PUT',fb)); db.statements=[];
  await ok(api(db,'glances/key/views/frame','PUT',fb)); assert.equal(db.statements.some(sql=>/^(INSERT|UPDATE|DELETE)\s/i.test(sql.trim())),false);
  v=await ok(api(db,'glances/key/views')); const view=v.views[0]; const execute=db.execute.bind(db); let raced=false;
  db.execute=(sql,values,read)=>{if(!raced && sql.includes('INSERT INTO glance_view_shots')){raced=true;db.sqlite.exec('UPDATE glances SET updated_at=updated_at+1');}return execute(sql,values,read);};
  const result=await api(db,`glances/key/views/${view.id}/shot`,'PUT',{hash:view.hash,inputs:view.inputs,image:png(),missing_meshes:[]}); assert.equal(result.status,409);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM glance_view_shots').get()!.n,0);
});
test('account isolation covers every views route and user metadata does not stale its screenshot',async()=>{
 const db=await fixture();let v=await ok(api(db,'glances/key/views'));await ok(api(db,'glances/key/views/frame','PUT',frameBody(v)));
 const created=await ok(api(db,'glances/key/views','POST',{name:'user',state}),201);v=await ok(api(db,'glances/key/views'));const user=v.views.find((x:any)=>x.id===created.id);
 const shot=await ok(api(db,`glances/key/views/${user.id}/shot`,'PUT',{hash:user.hash,inputs:user.inputs,image:png(),missing_meshes:[]}));
 await ok(api(db,`glances/key/views/${user.id}`,'PATCH',{name:'renamed',caption:'new',position:8}));v=await ok(api(db,'glances/key/views'));assert.equal(v.views.find((x:any)=>x.id===user.id).current,true);
 const foreign={id:'other',label:'Other'};
 for(const [route,method,body] of [['views','GET',undefined],['views','POST',{name:'x',state}],['views/preview','POST',{camera}],['views/frame','PUT',frameBody(v)],[`views/${user.id}`,'PATCH',{name:'x'}],[`views/${user.id}/shot`,'PUT',{hash:user.hash,inputs:user.inputs,image:png(),missing_meshes:[]}],[`views/${user.id}/shot?rev=${shot.revision}`,'GET',undefined]] as const) assert.equal((await api(db,`glances/key/${route}`,method,body,foreign)).status,404,route);
 assert.deepEqual((await ok(api(db,'gallery','GET',undefined,foreign))).entries,[]);
 await ok(api(db,`glances/key/views/${user.id}`,'PATCH',{archived:true}));assert.equal((await api(db,`glances/key/views/${user.id}/shot?rev=${shot.revision}`)).status,404);
});
test('conditional shot insert rejects frame changes and view archives during upload',async()=>{
 for(const change of ["UPDATE glance_view_frames SET camera_hash='different'","UPDATE glance_views SET archived_at=99"]){
  const db=await fixture();let v=await ok(api(db,'glances/key/views'));await ok(api(db,'glances/key/views/frame','PUT',frameBody(v)));const user=await ok(api(db,'glances/key/views','POST',{name:'user',state}),201);v=await ok(api(db,'glances/key/views'));const view=v.views.find((x:any)=>x.id===user.id);
  const execute=db.execute.bind(db);let raced=false;db.execute=(sql,values,read)=>{if(!raced && sql.includes('INSERT INTO glance_view_shots')){raced=true;db.sqlite.exec(change);}return execute(sql,values,read);};
  assert.equal((await api(db,`glances/key/views/${view.id}/shot`,'PUT',{hash:view.hash,inputs:view.inputs,image:png(),missing_meshes:[]})).status,409);assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM glance_view_shots').get()!.n,0);
 }
});
test('preview is read-only, frame provenance changes update stamps, and invalid submissions are refused',async()=>{
 const db=await fixture();let v=await ok(api(db,'glances/key/views'));const before=Number(db.sqlite.prepare('SELECT COUNT(*) AS n FROM glance_view_frames').get()!.n);const preview=await ok(api(db,'glances/key/views/preview','POST',{camera}));assert.deepEqual(preview.views[0].state.position,camera.position);assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM glance_view_frames').get()!.n,before);
 let fb=frameBody(v);await ok(api(db,'glances/key/views/frame','PUT',fb));const original=db.sqlite.prepare('SELECT * FROM glance_view_frames').get()!;db.sqlite.exec('UPDATE glance_reviews SET updated_at=updated_at+1');v=await ok(api(db,'glances/key/views'));fb=frameBody(v);await ok(api(db,'glances/key/views/frame','PUT',fb));const next=db.sqlite.prepare('SELECT * FROM glance_view_frames').get()!;assert.equal(next.camera_hash,original.camera_hash);assert.notEqual(next.review_updated_at,original.review_updated_at);
 v=await ok(api(db,'glances/key/views'));const view=v.views[0];assert.equal((await api(db,`glances/key/views/${view.id}/shot`,'PUT',{hash:view.hash,inputs:view.inputs,image:png(),missing_meshes:['999']})).status,400);assert.equal((await api(db,'glances/key/views/class:axon','PATCH',{name:'x'})).status,409);assert.equal((await api(db,'glances/key/views','POST',{name:'x',link:'https://evil.example/#!%7B%7D'})).status,400);
});
test('a pasted Neuroglancer link creates a named view with its selected segments',async()=>{
 const db=await fixture();const pasted={...state,layers:[state.layers[0],{...state.layers[1],segments:['8','9']}]};
 const link=`https://neuroglancer-demo.appspot.com/#!${encodeURIComponent(JSON.stringify(pasted))}`;
 const created=await ok(api(db,'glances/key/views','POST',{name:'Pasted',caption:'two segments',link}),201);
 assert.equal(created.name,'Pasted');assert.equal(created.caption,'two segments');assert.deepEqual(created.state.layers[1].segments,['8','9']);
 const listed=await ok(api(db,'glances/key/views'));assert.ok(listed.views.some((v:any)=>v.id===created.id && v.name==='Pasted'));
});
test('source changes during frame and shot writes are rejected atomically',async()=>{
 for(const table of ['glance_reports','glance_reviews','glances']) for(const target of ['frame','shot']) {
  const db=await fixture();let v=await ok(api(db,'glances/key/views'));const fb=frameBody(v);
  if(target==='shot'){await ok(api(db,'glances/key/views/frame','PUT',fb));v=await ok(api(db,'glances/key/views'));}
  const view=v.views[0], execute=db.execute.bind(db);let raced=false;
  db.execute=(sql,values,read)=>{if(!raced && sql.includes(target==='frame'?'INSERT INTO glance_view_frames':'INSERT INTO glance_view_shots')){raced=true;db.sqlite.exec(`UPDATE ${table} SET updated_at=updated_at+1`);}return execute(sql,values,read);};
  const response=target==='frame' ? await api(db,'glances/key/views/frame','PUT',fb) : await api(db,`glances/key/views/${view.id}/shot`,'PUT',{hash:view.hash,inputs:view.inputs,image:png(),missing_meshes:[]});
  assert.equal(raced,true,`${table} ${target}`);assert.equal(response.status,409,`${table} ${target}`);
  assert.equal(db.sqlite.prepare(`SELECT COUNT(*) AS n FROM glance_view_${target==='frame'?'frames':'shots'}`).get()!.n,0);
 }
});
test('idempotent frame check rejects changes between reading and the guarded check',async()=>{
 for(const change of ['UPDATE glance_reports SET updated_at=updated_at+1','UPDATE glance_reviews SET updated_at=updated_at+1','UPDATE glances SET updated_at=updated_at+1',"UPDATE glance_view_frames SET camera_hash='changed'"]){
  const db=await fixture();const v=await ok(api(db,'glances/key/views'));const fb=frameBody(v);await ok(api(db,'glances/key/views/frame','PUT',fb));
  const execute=db.execute.bind(db);let raced=false;db.execute=(sql,values,read)=>{if(!raced && sql.includes('SELECT 1 AS ok FROM glances')){raced=true;db.sqlite.exec(change);}return execute(sql,values,read);};
  assert.equal((await api(db,'glances/key/views/frame','PUT',fb)).status,409,change);assert.equal(raced,true,change);
 }
});
test('shot GET rejects a revision changed after the view listing',async()=>{
 const db=await fixture();let v=await ok(api(db,'glances/key/views'));await ok(api(db,'glances/key/views/frame','PUT',frameBody(v)));v=await ok(api(db,'glances/key/views'));const view=v.views[0];
 const shot=await ok(api(db,`glances/key/views/${view.id}/shot`,'PUT',{hash:view.hash,inputs:view.inputs,image:png(),missing_meshes:[]}));
 const execute=db.execute.bind(db);let raced=false;db.execute=(sql,values,read)=>{if(!raced && sql.includes('SELECT revision,mime,body FROM glance_view_shots')){raced=true;db.sqlite.exec("UPDATE glance_view_shots SET revision='new-revision'");}return execute(sql,values,read);};
 const response=await api(db,`glances/key/views/${view.id}/shot?rev=${shot.revision}`);assert.equal(raced,true);assert.equal(response.status,409);assert.equal((await response.json() as any).error,'stale_revision');
});
