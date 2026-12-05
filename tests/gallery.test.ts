import test from 'node:test';
import assert from 'node:assert/strict';
import { parseGallery, validateSheet, scaleBar, segmentViewerState, tileQuality, galleryStats } from '../lib/gallery';
import { emptyReview } from '../lib/review';
import { mergeEdits } from '../lib/edits';

const tile = {id:'001',index:0,voxels:1,volume_um3:1,length_um:null,quality:'unknown',centroid_um:null,um_per_px:null,mesh:true};
const manifest = () => ({version:1,generated_at:'2026-01-01T00:00:00Z',renderer:{name:'test',version:'1',view:'oblique'},segmentation:'seg',tile_px:128,columns:5,source:{report_updated_at:1,review_updated_at:1},total_voxels:2,total_objects:1,classes:[{id:'axon',label:'Axon',objects:1,voxels:1,volume_um3:1,tiles_rendered:1,rows:1,tiles:[{...tile}]}]});
const chunk=(type:string,data:Buffer) => { const b=Buffer.alloc(data.length+12); b.writeUInt32BE(data.length); b.write(type,4); data.copy(b,8); return b; };
const png=(parts:Buffer[])=>Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),...parts]);
const ihdr=Buffer.alloc(13); ihdr.writeUInt32BE(640,0); ihdr.writeUInt32BE(128,4);
const image=chunk('IDAT',Buffer.from([1])), end=chunk('IEND',Buffer.alloc(0));
function webpChunk(type:string,data:Buffer) { const b=Buffer.alloc(8+data.length+(data.length%2)); b.write(type); b.writeUInt32LE(data.length,4); data.copy(b,8); return b; }
function webp(...parts:Buffer[]) { const b=Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBP'),...parts]); b.writeUInt32LE(b.length-8,4); return b; }
const vp8l=Buffer.alloc(5); vp8l[0]=0x2f; vp8l.writeUInt32LE(639|(127<<14),1);
const vp8=Buffer.alloc(10); vp8.set([0,0,0,0x9d,1,0x2a]); vp8.writeUInt16LE(640,6); vp8.writeUInt16LE(128,8);
const vp8x=Buffer.alloc(10); vp8x[4]=127; vp8x[5]=2; vp8x[7]=127;
const expect={width:640,height:128};
test('manifest validates IDs, tile counts and indices',()=>{
 const valid=manifest(); assert.equal(parseGallery(valid).classes[0].tiles[0].id,'1');
 for (const mutate of [(m:any)=>m.tile_px=32,(m:any)=>m.classes[0].objects=0,(m:any)=>m.classes[0].tiles[0].quality='bad',(m:any)=>m.classes[0].tiles[0].index=1,(m:any)=>m.classes.push({...m.classes[0]}),(m:any)=>m.classes[0].tiles_rendered=51]) { const m=manifest(); mutate(m); assert.throws(()=>parseGallery(m)); }
 assert.throws(()=>parseGallery(' '.repeat(512*1024+1)));
});
test('sheet structure requires complete PNG and WebP payloads',()=>{
 assert.equal(validateSheet(png([chunk('IHDR',ihdr),image,end]),expect).mime,'image/png');
 for (const b of [png([chunk('IHDR',ihdr),end]),png([chunk('IHDR',ihdr),image,chunk('tEXt',Buffer.from('a')),image,end]),png([chunk('IHDR',ihdr),image,end,Buffer.from([0])])]) assert.throws(()=>validateSheet(b,expect));
 for (const b of [webp(webpChunk('VP8L',vp8l)),webp(webpChunk('VP8 ',vp8)),webp(webpChunk('VP8X',vp8x),webpChunk('ALPH',Buffer.from([0])),webpChunk('VP8 ',vp8))]) assert.equal(validateSheet(b,expect).mime,'image/webp');
 for (const b of [webp(webpChunk('VP8X',vp8x)),webp(webpChunk('VP8X',vp8x),webpChunk('ALPH',Buffer.from([0]))),webp(webpChunk('VP8X',vp8x),webpChunk('ALPH',Buffer.from([0])),webpChunk('VP8L',vp8l)),webp(webpChunk('VP8X',vp8x),webpChunk('VP8 ',vp8),webpChunk('VP8L',vp8l)),Buffer.from('<svg/>')]) assert.throws(()=>validateSheet(b,expect));
 assert.throws(()=>validateSheet(webp(webpChunk('VP8L',vp8l)),{width:1,height:1})); assert.throws(()=>validateSheet(new Uint8Array(1_000_001),expect));
});
test('scale bars and viewer coordinate mapping',()=>{
 assert.deepEqual(scaleBar(.05,192),{um:2,px:40,label:'2 µm'}); assert.equal(scaleBar(.002,192)?.um,.1); assert.equal(scaleBar(2,192)?.um,100); assert.equal(scaleBar(20,192),null); assert.equal(scaleBar(null,192),null);
 const state={dimensions:{x:[10.15625e-9,'m'],y:[10.15625e-9,'m'],z:[12.5e-9,'m']},position:[1,2,3],layers:[{type:'segmentation',name:'seg',segments:['9']},{type:'segmentation',name:'other'}]};
 const view=segmentViewerState(state,'seg','7',[1.25,1.015625,2.03125]); assert.ok(view.position.every((v:number,i:number)=>Math.abs(v-[200,100,100][i])<1e-9)); assert.deepEqual(view.layers[0].segments,['7']); assert.equal(view.layers[1].visible,false); assert.deepEqual(state.layers[0].segments,['9']); assert.deepEqual(segmentViewerState(state,'seg','7',null).position,state.position);
});
test('quality resolution uses category then latest then report and class',()=>{
 const review=emptyReview(); review.cell_review.axon['1']={verdict:'complete',at:1}; review.cell_review.glia['1']={verdict:'false_merge',at:2}; const s={id:'1',quality:'false_split'} as any;
 assert.equal(tileQuality(review,s,'axon'),'complete'); assert.equal(tileQuality(review,s,'neuron_with_soma'),'false_merge'); assert.equal(tileQuality(review,{id:'2',quality:'false_split'} as any,'axon'),'false_split'); assert.equal(tileQuality(review,{id:'2',quality:null} as any,'broken_axon'),'false_split');
});
test('statistics use the merged classes and foreground denominator',()=>{
 const segment=(id:string,voxels:number)=>({id,voxels,volume_um3:null,centroid_um:null,radius_um:null,length_um:null,margin:null,quality:null});
 const cls=(id:string,ids:string[])=>({id,label:id,voxels:ids.length*10,volume_um3:null,labels:null,note:null,margin_label:null,segment_ids:ids,segments:ids.map(x=>segment(x,10))});
 const report={dataset:'d',generated_at:null,segmentation:'s',voxel_volume_um3:null,notes:null,total_voxels:30,classes:[cls('axon',['1','2']),cls('glia',['3'])],figures:[],axons:[]};
 const merged=mergeEdits(report,{ '1':{verdict:'reject',class:'axon',to:null,at:1},'2':{verdict:'reassign',class:'axon',to:'glia',at:1} }).report; const stats=galleryStats(merged); assert.equal(stats[0].objects,0); assert.equal(stats[1].objects,2); assert.equal(stats[1].share_objects,1); assert.equal(stats[1].share_volume,1);
});

test('Python and TypeScript use the same tile quality examples', async () => {
 const { readFileSync } = await import('node:fs');
 const fixture = JSON.parse(readFileSync('tests/fixtures/gallery/quality.json', 'utf8'));
 const review = emptyReview();
 for (const [category, calls] of Object.entries(fixture.review.cell_review)) Object.assign((review.cell_review as any)[category], calls);
 for (const example of fixture.cases) {
   assert.equal(tileQuality(review, {quality: null, ...example.segment}, example.class_id, example.label), example.expected);
 }
});
