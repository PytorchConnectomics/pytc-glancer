import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveViews,viewHash,viewInputs,frameCurrent,validateUserView} from '../lib/views';
import {parseConfig} from '../lib/config';
const config=parseConfig({PYTC_GLANCER_SOURCES:JSON.stringify([{id:'t',label:'T',bucket:'test-bucket',prefix:'',ngauth_base:'https://auth.example'}])});
const source='gs+ngauth+https://auth.example/test-bucket/seg';
const camera={position:[5,5,5],projectionOrientation:[0,0,0,1],projectionScale:10};
const frame={camera,camera_hash:'hash',report_updated_at:1,review_updated_at:2,glance_updated_at:3};
test('resolution chooses deterministic top 20 and overlays the same camera on all views',async()=>{
  const state={position:[1,2,3],layers:[{name:'image',type:'image'},{name:'seg',type:'segmentation',source,segments:['100']},{name:'other',type:'segmentation',segments:['2']}]};
  const ids=Array.from({length:25},(_,i)=>String(i+1));const report:any={segmentation:'seg',classes:[{id:'axon',label:'Axon',segment_ids:ids,segments:ids.map(id=>({id,voxels:Number(id)}))},{id:'empty',segment_ids:[],segments:[]}]};
  const user={id:'u',name:'User',caption:null,updated_at:8,state:JSON.stringify({...state,position:[100,100,100]})};const original=JSON.stringify(state);
  const result=await resolveViews({glanceState:state,report,frame,userViews:[user]});assert.equal(result.length,2);assert.deepEqual(result[0].state.layers[1].segments,ids.slice(5).reverse());assert.equal(result[0].state.layers[2].visible,false);assert.equal(result[0].state.layers[0].visible,false);assert.deepEqual(result[1].state.position,camera.position);assert.deepEqual(result[0].state.layout,{type:'3d',orthographicProjection:true});assert.equal(JSON.stringify(state),original);
  assert.equal(await viewHash({b:2,a:1}),await viewHash({a:1,b:2}));
});
test('inputs and frame currentness include all provenance stamps',()=>{const stamps={report_updated_at:1,review_updated_at:2,glance_updated_at:3};assert.equal(frameCurrent(frame,stamps),true);assert.equal(frameCurrent(frame,{...stamps,review_updated_at:9}),false);assert.notEqual(viewInputs('class',stamps,frame),viewInputs('class',stamps,{...frame,review_updated_at:9}));assert.notEqual(viewInputs('user',stamps,frame,8),viewInputs('user',stamps,{...frame,review_updated_at:9},8));});
test('top 20 sorts ties numerically and unknown sizes after known sizes',async()=>{
  const ids=['22','3','10','2','1',...Array.from({length:18},(_,i)=>String(i+30))];
  const report:any={segmentation:'seg',classes:[{id:'axon',label:'Axon',segment_ids:ids,segments:ids.map(id=>({id,voxels:id==='22'||id==='3'?null:100}))}]};
  const [view]=await resolveViews({glanceState:{layers:[{type:'segmentation',name:'seg'}]},report,frame,userViews:[]});
  assert.deepEqual(view.state.layers[0].segments,['1','2','10',...Array.from({length:17},(_,i)=>String(i+30))]);
  report.classes[0].segment_ids=['22','3','10','2','1'];
  const [small]=await resolveViews({glanceState:{layers:[{type:'segmentation',name:'seg'}]},report,frame,userViews:[]});
  assert.deepEqual(small.state.layers[0].segments,['1','2','10','3','22']);
});
test('reject unsupported visible layers and oversized segment lists',()=>{const good={layers:[{type:'segmentation',source,segments:['1']}]};validateUserView(good,config);assert.throws(()=>validateUserView({layers:[...good.layers,{type:'segmentation',source:'https://bad',segments:['2']}]},config));validateUserView({layers:[...good.layers,{type:'segmentation',source:'https://bad',segments:['2'],visible:false}]},config);assert.throws(()=>validateUserView({layers:[{type:'segmentation',source,segments:Array.from({length:201},(_,i)=>String(i))}]},config));});
