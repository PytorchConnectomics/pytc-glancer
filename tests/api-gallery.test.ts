import { TestD1 } from './d1';
import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_ACTOR } from '../lib/accounts';
import { handleApi, packBody } from '../lib/api';
import { parseConfig } from '../lib/config';

const tile = (id: string) => ({id,index:0,voxels:1,volume_um3:1,length_um:null,quality:'unknown',centroid_um:null,um_per_px:null,mesh:true});
const manifest = (ids = ['axon','glia']) => ({version:1,generated_at:'2026-01-01T00:00:00Z',renderer:{name:'test',version:'1',view:'oblique'},segmentation:'seg',tile_px:128,columns:5,source:{report_updated_at:1,review_updated_at:1},total_voxels:2,total_objects:2,classes:ids.map((id,i)=>({id,label:id,objects:1,voxels:1,volume_um3:1,tiles_rendered:1,rows:1,tiles:[tile(String(i+1))]}))});
// Minimal structurally valid VP8L container, sized to the one-row sheet.
function webp(size = 26) { const b = Buffer.alloc(size); b.write('RIFF',0); b.writeUInt32LE(size-8,4); b.write('WEBPVP8L',8); b.writeUInt32LE(size-20,16); b[20]=0x2f; b.writeUInt32LE((640-1)|((128-1)<<14),21); return b.toString('base64'); }
function api(db: TestD1,path:string,method='GET',body?:unknown,actor=DEFAULT_ACTOR) { return handleApi(new Request(`https://example.test${path}`,{method,body:body===undefined?undefined:JSON.stringify(body)}),db.db,parseConfig({}),actor); }
function setup() { const db=new TestD1(7).seed(); db.sqlite.prepare('INSERT INTO glance_reports VALUES (?,?,?,?)').run('glance-id',JSON.stringify({segmentation:'seg'}),1,1); db.sqlite.prepare('INSERT INTO glance_reviews VALUES (?,?,?,?)').run('glance-id','{}',1,1); return db; }
const upload = (db: TestD1, ids=['axon','glia']) => api(db,'/api/glances/key/gallery','PUT',{manifest:manifest(ids),sheets:Object.fromEntries(ids.map(id=>[id,webp()]))});

test('gallery upload, atomic replacement, revision race and account scope', async () => {
  const db=setup(); let result=await upload(db); assert.equal(result.status,200); const old=(await result.json() as any).revision;
  const first=await api(db,`/api/glances/key/gallery/sheets/axon?rev=${old}`); assert.equal(first.status,200); assert.equal(first.headers.get('cdn-cache-control'),'no-store'); assert.equal(first.headers.get('content-type'),'image/webp'); assert.equal(first.headers.get('x-content-type-options'),'nosniff'); assert.equal(first.headers.get('content-security-policy'),"default-src 'none'"); assert.equal(first.headers.get('cache-control'),'private, max-age=31536000, immutable');
  db.failOn(sql=>sql.includes('INSERT INTO glance_gallery_sheets')); result=await upload(db,['axon']); assert.equal(result.status,500); db.failOn(null);
  assert.equal((await api(db,`/api/glances/key/gallery/sheets/glia?rev=${old}`)).status,200);
  // Simulate a replacement immediately before the single joined read. Both
  // classes must see the new revision, even the class removed by replacement.
  const original=db.execute.bind(db); let replace=true;
  db.execute=((sql,values,read)=> { if (replace && sql.includes('SELECT g.revision AS current')) { replace=false; db.sqlite.prepare('UPDATE glance_galleries SET revision=? WHERE glance_id=?').run('new','glance-id'); db.sqlite.prepare('UPDATE glance_gallery_sheets SET revision=? WHERE glance_id=? AND class_id=?').run('new','glance-id','axon'); db.sqlite.prepare('DELETE FROM glance_gallery_sheets WHERE glance_id=? AND class_id=?').run('glance-id','glia'); } return original(sql,values,read); }) as typeof db.execute;
  for (const cls of ['axon','glia']) assert.equal((await api(db,`/api/glances/key/gallery/sheets/${cls}?rev=${old}`)).status,409);
  assert.equal((await api(db,'/api/glances/key/gallery/sheets/glia?rev=new')).status,404);
  const other={...DEFAULT_ACTOR,id:'other'}; assert.equal((await api(db,'/api/glances/key/gallery','PUT',{},other)).status,404);
  assert.deepEqual((await (await api(db,'/api/gallery','GET',undefined,other)).json() as any).entries,[]);
});

test('gallery index eligibility and validation', async () => {
 const db=setup(); assert.equal((await api(db,'/api/glances/key/gallery/sheets/axon')).status,400); const absent=await api(db,'/api/glances/key/gallery/sheets/axon?rev=old'); assert.equal(absent.status,404); assert.equal((await absent.json() as any).error,'no_gallery'); const result=await api(db,'/api/gallery'); const data=await result.json() as any; assert.equal(data.entries.length,1); assert.equal(data.entries[0].gallery,null);
 assert.equal((await api(db,'/api/glances/key/gallery','PUT',{manifest:manifest(),sheets:{}})).status,400);
 db.sqlite.prepare('DELETE FROM glance_reviews').run(); assert.equal((await upload(db)).status,409); assert.deepEqual((await (await api(db,'/api/gallery')).json() as any).entries,[]);
});

test('gallery upload requires a matching stored report segmentation', async () => {
 const db=setup();
 const wrong={...manifest(),segmentation:'another layer'};
 const result=await api(db,'/api/glances/key/gallery','PUT',{manifest:wrong,sheets:{axon:webp(),glia:webp()}});
 assert.equal(result.status,400); assert.equal((await result.json() as any).error,'invalid_gallery');
 assert.equal((await upload(db)).status,200);
 db.sqlite.prepare('UPDATE glance_reports SET body=? WHERE glance_id=?').run(await packBody(JSON.stringify({segmentation:' seg '})),'glance-id');
 assert.equal((await upload(db)).status,200);
 db.sqlite.prepare('DELETE FROM glance_reports').run();
 const missing=await upload(db); assert.equal(missing.status,409); assert.equal((await missing.json() as any).error,'no_report');
});

test('gallery index reflects review updates and excludes archived entries', async () => {
 const db=setup(); assert.equal((await upload(db)).status,200);
 const entries=async () => (await (await api(db,'/api/gallery')).json() as any).entries;
 assert.equal((await entries())[0].stale,false);
 const review=await api(db,'/api/glances/key/review','PUT',{class_review:{'5':{verdict:'keep'}}});
 assert.equal(review.status,200); assert.equal((await entries())[0].stale,true);
 db.sqlite.prepare('UPDATE glances SET archived_at=1 WHERE id=?').run('glance-id');
 assert.deepEqual(await entries(),[]);
 db.sqlite.prepare('UPDATE glances SET archived_at=NULL WHERE id=?').run('glance-id');
 db.sqlite.prepare('UPDATE studies SET archived_at=1 WHERE id=?').run('study');
 assert.deepEqual(await entries(),[]);
});

test('gallery upload rejects aggregate sheets over ten million bytes', async () => {
 const db=setup(), ids=Array.from({length:11},(_,i)=>`class${i}`), sheet=webp(909092);
 const result=await api(db,'/api/glances/key/gallery','PUT',{manifest:manifest(ids),sheets:Object.fromEntries(ids.map(id=>[id,sheet]))});
 assert.equal(result.status,400); const body=await result.json() as any;
 assert.equal(body.error,'invalid_gallery'); assert.match(body.detail,/Gallery sheets exceed size limit/);
});
