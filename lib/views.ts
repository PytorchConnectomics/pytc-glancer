import type { AppConfig } from './config';
import type { ErrorReport } from './report';

export const TOP_K = 20;
// Bump when capture changes require existing screenshots to be regenerated.
// The shooter round-trips these opaque inputs from the API on upload.
export const CAPTURE_VERSION = 2;
export const NG_3D_LAYOUT = {type: '3d', orthographicProjection: true};
export function canonical(value: any): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}
export async function viewHash(value: unknown) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(value)))), b => b.toString(16).padStart(2, '0')).join('');
}
export function validateUserView(state: any, config: AppConfig) {
  if (new TextEncoder().encode(JSON.stringify(state)).length > 256 * 1024) throw new Error('View state exceeds 256 KiB.');
  let nonempty = false;
  for (const layer of state.layers) {
    if (!layer || layer.type !== 'segmentation' || layer.visible === false) continue;
    const sources = Array.isArray(layer.source) ? layer.source : [layer.source];
    if (sources.length !== 1 || sources.some((v: any) => {
      const source = typeof v === 'string' ? v : v?.url;
      const match = typeof source === 'string' && /^(?:precomputed:\/\/)?gs\+ngauth\+https:\/\/[^/\s|]+\/([^/\s|]+)\/([^\s|]+?)(?:\|neuroglancer-precomputed:)?$/.exec(source);
      return !match || !config.sources.some(s => s.bucket === match[1] && (!s.prefix || match[2] === s.prefix || match[2].startsWith(s.prefix + '/'))) || match[2].split('/').includes('..');
    })) throw new Error('Every visible segmentation layer needs a configured gs+ngauth precomputed source.');
    if (!Array.isArray(layer.segments) || layer.segments.length > 200 || layer.segments.some((id: unknown) => typeof id !== 'string' || !/^\d{1,20}$/.test(id))) throw new Error('Every visible segmentation layer needs at most 200 listed segment ids.');
    if (layer.segments.length) nonempty = true;
  }
  if (!nonempty) throw new Error('At least one visible segmentation layer must list segments.');
}
export function viewInputs(kind: 'class' | 'user', stamps: {report_updated_at:number|null; review_updated_at:number|null; glance_updated_at:number}, frame: any, viewUpdatedAt?: number) {
  const f = frame ? [frame.camera_hash, frame.report_updated_at, frame.review_updated_at, frame.glance_updated_at] : ['-', '-', '-', '-'];
  return (kind === 'class' ? [`c${CAPTURE_VERSION}`, stamps.report_updated_at, stamps.review_updated_at, stamps.glance_updated_at, ...f] : [`u${CAPTURE_VERSION}`, viewUpdatedAt, ...f]).map(x => x ?? '-').join('|');
}
export function frameCurrent(frame: any, stamps: {report_updated_at:number|null; review_updated_at:number|null; glance_updated_at:number}) {
  return !!frame && frame.report_updated_at === stamps.report_updated_at && frame.review_updated_at === stamps.review_updated_at && frame.glance_updated_at === stamps.glance_updated_at;
}
export async function resolveViews({glanceState, report, frame, userViews}: {glanceState:any; report:ErrorReport|null; frame:any; userViews:any[]}) {
  const result: any[] = [];
  function overlay(state: any) {
    state.layout = NG_3D_LAYOUT; state.showSlices = false;
    if (frame?.camera) for (const key of ['position','projectionOrientation','projectionScale']) state[key] = structuredClone(frame.camera[key]);
    return state;
  }
  for (const cls of report?.classes ?? []) {
    if (!cls.segment_ids.length) continue;
    const byId = new Map(cls.segments.map(s => [s.id,s]));
    const ids = [...cls.segment_ids].sort((a,b) => {
      const x=byId.get(a)?.voxels ?? null, y=byId.get(b)?.voxels ?? null;
      if (x === null && y !== null) return 1; if (x !== null && y === null) return -1;
      if (x !== null && y !== null && x !== y) return y-x;
      return a.length-b.length || a.localeCompare(b);
    }).slice(0, TOP_K);
    const state = structuredClone(glanceState);
    for (const layer of state.layers) if (layer && typeof layer === 'object') { layer.visible = layer.type === 'segmentation' && layer.name === report?.segmentation; if (layer.visible) layer.segments = ids; }
    state.selectedLayer = {layer: report?.segmentation, visible:false}; overlay(state);
    result.push({id:`class:${cls.id}`,kind:'class',class_id:cls.id,name:cls.label,caption:cls.segment_ids.length <= TOP_K ? `all ${cls.segment_ids.length}` : `${TOP_K} largest of ${cls.segment_ids.length.toLocaleString('en-US')}`,state,hash:await viewHash(state)});
  }
  for (const view of userViews) {
    const state = typeof view.state === 'string' ? JSON.parse(view.state) : structuredClone(view.state);
    for (const layer of state.layers) if (layer && layer.type !== 'segmentation') layer.visible = false;
    overlay(state);
    result.push({id:view.id,kind:'user',name:view.name,caption:view.caption,position:view.position,state,hash:await viewHash(state),updated_at:view.updated_at});
  }
  return result;
}
