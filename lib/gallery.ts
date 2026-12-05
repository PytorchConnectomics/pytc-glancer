import { CELL_CATEGORIES, CELL_VERDICTS, pipelineQuality, qualityOf, type CellVerdictId, type GlanceReview } from './review';
import type { ErrorReport, ReportSegment } from './report';

export interface GalleryTile { id: string; index: number; voxels: number | null; volume_um3: number | null; length_um: number | null; quality: CellVerdictId; centroid_um: [number, number, number] | null; um_per_px: number | null; mesh: boolean }
export interface GalleryClass { id: string; label: string; objects: number; voxels: number; volume_um3: number | null; tiles_rendered: number; rows: number; tiles: GalleryTile[] }
export interface GalleryManifest { version: 1; generated_at: string; renderer: { name: string; version: string; view: string }; segmentation: string; tile_px: number; columns: number; source: { report_updated_at: number; review_updated_at: number }; total_voxels: number; total_objects: number; classes: GalleryClass[] }
export const MAX_SHEET_BYTES = 1_000_000;
export const MAX_GALLERY_BYTES = 10_000_000;
export const MAX_MANIFEST_BYTES = 512 * 1024;
const fail = (message: string): never => { throw new Error(message); };
const obj = (v: unknown, name: string): Record<string, any> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : fail(`${name} must be an object`);
const string = (v: unknown, name: string) => typeof v === 'string' && v.length > 0 && v.length <= 512 && !/[\u0000-\u001f\u007f]/.test(v) ? v : fail(`${name} must be a non-empty string`);
const number = (v: unknown, name: string, integer = false) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && (!integer || Number.isSafeInteger(v)) ? v : fail(`${name} must be a non-negative ${integer ? 'integer' : 'number'}`);
const optionalNumber = (v: unknown, name: string) => v === null ? null : number(v, name);

export function parseGallery(raw: unknown): GalleryManifest {
  let value = raw;
  if (typeof raw === 'string') { if (new TextEncoder().encode(raw).length > MAX_MANIFEST_BYTES) fail('manifest exceeds size limit'); try { value = JSON.parse(raw); } catch { fail('manifest is not JSON'); } }
  else if (new TextEncoder().encode(JSON.stringify(raw)).length > MAX_MANIFEST_BYTES) fail('manifest exceeds size limit');
  const m = obj(value, 'manifest');
  if (m.version !== 1) fail('version must be 1');
  if (!Number.isFinite(Date.parse(string(m.generated_at, 'generated_at')))) fail('generated_at must be a date');
  const renderer = obj(m.renderer, 'renderer'); for (const key of ['name', 'version', 'view']) string(renderer[key], `renderer.${key}`);
  string(m.segmentation, 'segmentation');
  if (![128,160,192,256].includes(m.tile_px)) fail('tile_px is invalid');
  if (m.columns !== 5) fail('columns must be 5');
  const source = obj(m.source, 'source'); number(source.report_updated_at, 'source.report_updated_at', true); number(source.review_updated_at, 'source.review_updated_at', true);
  number(m.total_voxels, 'total_voxels'); number(m.total_objects, 'total_objects', true);
  if (!Array.isArray(m.classes) || m.classes.length > 32) fail('classes must be an array of at most 32 classes');
  const seen = new Set<string>();
  for (const [i, cls] of m.classes.entries()) {
    const c = obj(cls, `classes[${i}]`); const id = string(c.id, 'class id');
    if (id.length > 64 || seen.has(id)) fail('class id invalid or duplicated'); seen.add(id); string(c.label, 'class label');
    number(c.objects, 'objects', true); number(c.voxels, 'voxels'); optionalNumber(c.volume_um3, 'volume_um3'); number(c.tiles_rendered, 'tiles_rendered', true);
    if (c.tiles_rendered > 50 || c.objects < c.tiles_rendered) fail('tiles_rendered exceeds limit or objects');
    if (c.rows !== Math.ceil(c.tiles_rendered / 5)) fail('rows does not match tiles');
    if (!Array.isArray(c.tiles) || c.tiles.length !== c.tiles_rendered) fail('tiles length does not match tiles_rendered');
    const ids = new Set<string>(), indices = new Set<number>();
    for (const tile of c.tiles) {
      const t = obj(tile, 'tile'); if (typeof t.id !== 'string' || !/^\d{1,20}$/.test(t.id)) fail('tile id invalid');
      t.id = t.id.replace(/^0+(?=\d)/, ''); if (ids.has(t.id)) fail('duplicate tile id'); ids.add(t.id);
      if (!Number.isInteger(t.index) || t.index < 0 || t.index >= c.tiles_rendered || indices.has(t.index)) fail('tile index invalid or duplicate'); indices.add(t.index);
      for (const field of ['voxels','volume_um3','length_um','um_per_px']) optionalNumber(t[field], `tile.${field}`);
      if (!(CELL_VERDICTS as readonly string[]).includes(t.quality)) fail('tile quality invalid');
      if (typeof t.mesh !== 'boolean') fail('tile mesh must be boolean');
      if (t.centroid_um !== null && (!Array.isArray(t.centroid_um) || t.centroid_um.length !== 3 || t.centroid_um.some((n: unknown) => typeof n !== 'number' || !Number.isFinite(n)))) fail('tile centroid invalid');
    }
  }
  return m as unknown as GalleryManifest;
}

export function galleryStats(report: ErrorReport) {
  const total_objects = report.classes.reduce((n, c) => n + c.segment_ids.length, 0);
  return report.classes.map(c => ({ id: c.id, objects: c.segment_ids.length, voxels: c.voxels, share_volume: report.total_voxels ? c.voxels / report.total_voxels : 0, share_objects: total_objects ? c.segment_ids.length / total_objects : 0 }));
}
export function tileQuality(review: GlanceReview, segment: ReportSegment, classId: string, label = ''): CellVerdictId {
  const category = (CELL_CATEGORIES as readonly string[]).includes(classId) ? classId as typeof CELL_CATEGORIES[number] : undefined;
  const call = category ? qualityOf(review, segment.id, category) : CELL_CATEGORIES.flatMap(c => review.cell_review[c]?.[segment.id] ? [review.cell_review[c][segment.id]] : []).sort((a,b) => (b.at ?? 0) - (a.at ?? 0))[0];
  return call?.verdict ?? segment.quality ?? pipelineQuality(classId, label);
}
export function isStale(entry: { gallery: (GalleryManifest & {revision?: string}) | null; report_updated_at: number | null; review_updated_at: number | null }) { return !!entry.gallery && (entry.gallery.source.report_updated_at !== entry.report_updated_at || entry.gallery.source.review_updated_at !== entry.review_updated_at); }
export function scaleBar(umPerPx: number | null, tilePx: number) {
  if (!umPerPx || !Number.isFinite(umPerPx) || umPerPx <= 0) return null;
  for (const um of [100,50,20,10,5,2,1,0.5,0.2,0.1]) { const px = um / umPerPx; if (px >= 12 && px <= 0.4 * tilePx) return { um, px, label: `${um} µm` }; }
  return null;
}
export function segmentViewerState(state: any, layerName: string, id: string, centroid: [number,number,number] | null) {
  const copy = structuredClone(state);
  if (Array.isArray(copy?.layers)) for (const layer of copy.layers) if (layer?.type === 'segmentation') { layer.visible = layer.name === layerName; if (layer.name === layerName) layer.segments = [id]; }
  const dims = copy?.dimensions;
  if (centroid && dims && typeof dims === 'object') {
    const axes = Object.keys(dims); const offsets = ['z','y','x'];
    if (offsets.every(a => axes.includes(a)) && Array.isArray(copy.position)) {
      const pos = [...copy.position]; let valid = true;
      for (let i = 0; i < 3; i++) { const index = axes.indexOf(offsets[i]); const dim = dims[offsets[i]]; const scale = Array.isArray(dim) ? Number(dim[0]) : NaN; const unit = Array.isArray(dim) ? dim[1] : ''; const multiplier = unit === 'm' ? 1e6 : unit === 'nm' ? 0.001 : unit === 'µm' || unit === 'um' ? 1 : NaN; if (!Number.isFinite(scale * multiplier) || scale <= 0) { valid = false; break; } pos[index] = centroid[i] / (scale * multiplier); }
      if (valid) copy.position = pos;
    }
  }
  return copy;
}

/** Check container structure and dimensions before storing image bytes. */
export function validateSheet(bytes: Uint8Array, expected: {width: number; height: number}) {
  if (bytes.length > MAX_SHEET_BYTES) fail('sheet exceeds size limit');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (offset: number, length: number) => String.fromCharCode(...bytes.subarray(offset, offset + length));
  const u32be = (p: number) => v.getUint32(p, false), u32le = (p: number) => v.getUint32(p, true);
  let width = 0, height = 0, mime = '';
  if (bytes.length >= 8 && [137,80,78,71,13,10,26,10].every((x,i) => bytes[i] === x)) {
    mime = 'image/png'; let p = 8, first = true, idat = false, afterIdat = false, ended = false;
    while (p + 12 <= bytes.length) {
      const n = u32be(p), type = ascii(p+4,4), end = p + 12 + n;
      if (end > bytes.length) fail('truncated PNG chunk');
      if (first) { if (type !== 'IHDR' || n !== 13) fail('PNG must begin with IHDR'); width = u32be(p+8); height = u32be(p+12); first = false; }
      else if (type === 'IHDR') fail('duplicate PNG IHDR');
      if (type === 'IDAT') { if (!n || afterIdat) fail('PNG IDAT invalid'); idat = true; }
      else if (idat && type !== 'IEND') afterIdat = true;
      if (type === 'IEND') { if (n || !idat || end !== bytes.length) fail('invalid PNG IEND'); ended = true; break; }
      p = end;
    }
    if (!ended) fail('PNG missing IEND');
  } else if (bytes.length >= 12 && ascii(0,4) === 'RIFF' && ascii(8,4) === 'WEBP') {
    mime = 'image/webp'; if (u32le(4) !== bytes.length - 8) fail('WebP RIFF size mismatch');
    const chunks: {type:string; start:number; length:number}[] = []; let p = 12;
    while (p < bytes.length) { if (p + 8 > bytes.length) fail('truncated WebP chunk'); const n = u32le(p+4), end = p + 8 + n + (n % 2); if (end > bytes.length) fail('truncated WebP chunk'); chunks.push({type:ascii(p,4),start:p+8,length:n}); p = end; }
    const dimensions = (chunk: typeof chunks[number]) => {
      const {type,start:s,length:n} = chunk;
      if (type === 'VP8 ') { if (n < 10 || bytes[s+3] !== 0x9d || bytes[s+4] !== 1 || bytes[s+5] !== 0x2a || (bytes[s] & 1)) fail('invalid VP8 frame'); return [v.getUint16(s+6,true) & 0x3fff, v.getUint16(s+8,true) & 0x3fff]; }
      if (type === 'VP8L') { if (n < 5 || bytes[s] !== 0x2f) fail('invalid VP8L frame'); const bits = u32le(s+1); return [(bits & 0x3fff)+1, ((bits >>> 14) & 0x3fff)+1]; }
      return fail('missing WebP payload');
    };
    if (chunks.length === 1 && ['VP8 ','VP8L'].includes(chunks[0].type)) [width,height] = dimensions(chunks[0]);
    else {
      const header = chunks[0]; if (!header || header.type !== 'VP8X' || header.length !== 10 || (bytes[header.start] & 2)) fail('invalid WebP extended header');
      const s = header.start; width = 1 + bytes[s+4] + (bytes[s+5]<<8) + (bytes[s+6]<<16); height = 1 + bytes[s+7] + (bytes[s+8]<<8) + (bytes[s+9]<<16);
      let i = 1; while (i < chunks.length && ['ICCP','EXIF','XMP '].includes(chunks[i].type)) { if (!chunks[i].length) fail('empty WebP metadata'); i++; }
      if (chunks[i]?.type === 'ALPH') { if (!chunks[i].length || chunks[i+1]?.type !== 'VP8 ') fail('invalid WebP alpha'); i++; }
      if (!chunks[i] || i !== chunks.length - 1) fail('invalid WebP payload order');
      const [w,h] = dimensions(chunks[i]); if (w !== width || h !== height) fail('WebP canvas dimensions differ from payload');
    }
  } else fail('unsupported sheet format');
  if (!width || !height || width !== expected.width || height !== expected.height) fail('sheet dimensions do not match manifest');
  return { mime, width, height };
}
