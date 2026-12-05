#!/usr/bin/env python3
"""Render proofread gallery sheets offline and optionally upload them.

Run rendering on cajal through Slurm, for example:
 python scripts/render_gallery.py --all-reviewed --jobs 8
"""
import argparse
import base64
import concurrent.futures
import datetime
import html
import io
import json
import math
import os
import re
import struct
import subprocess
import sys
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from add_glances import DEFAULT_BASE, DEFAULT_ENV, api, open_session, read_credentials

CATEGORIES = ('axon', 'dendrite', 'blood_vessel', 'glia', 'unclassified')
# Palette is the 8-class palette in app/study/[slug]/glance/[key]/chart.tsx.
COLORS = ('#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#008300', '#9085e9', '#e66767')
MAX_SHEET = 1_000_000
MAX_TOTAL = 10_000_000


def quality(review, segment, class_id, label=''):
    calls = review.get('cell_review', {})
    segment_id = str(segment['id'])
    if class_id in CATEGORIES and segment_id in calls.get(class_id, {}):
        return calls[class_id][segment_id]['verdict']
    choices = [calls.get(c, {}).get(segment_id) for c in CATEGORIES]
    choices = [c for c in choices if c]
    if choices:
        return max(choices, key=lambda x: x.get('at') or 0)['verdict']
    if segment.get('quality'):
        return segment['quality']
    name = class_id + ' ' + label
    if re.search(r'good|complete|intact', name, re.I) and not re.search(r'incomplete', name, re.I):
        return 'complete'
    if re.search(r'broken|incomplete|truncat|split', name, re.I):
        return 'false_split'
    return 'unknown'


def ordered_segments(entry, top):
    records = {str(s['id']): s for s in entry.get('segments', [])}
    for segment_id in entry.get('segment_ids', []):
        records.setdefault(str(segment_id), {'id': str(segment_id)})
    return sorted(records.values(), key=lambda s: (s.get('voxels') is None, -(s.get('voxels') or 0), int(s['id'])))[:top]


def decode_fragment(data):
    if len(data) < 4:
        raise ValueError('truncated mesh fragment')
    count = struct.unpack_from('<I', data)[0]
    offset = 4 + count * 12
    if offset > len(data) or (len(data) - offset) % 12:
        raise ValueError('invalid mesh fragment length')
    vertices = np.frombuffer(data, dtype='<f4', count=count * 3, offset=4).reshape((-1, 3)).copy()
    faces = np.frombuffer(data, dtype='<u4', offset=offset).reshape((-1, 3)).copy()
    if faces.size and faces.max() >= count:
        raise ValueError('mesh face references nonexistent vertex')
    return vertices, faces


def decimate(vertices, faces, tile):
    """Cluster vertices, coarsening the grid as needed to meet the face budget."""
    if not len(vertices) or not len(faces):
        return vertices, faces
    extent = np.ptp(vertices, axis=0).max()
    if not extent:
        return vertices, faces
    origin = vertices.min(axis=0)
    resolution = max(tile // 2, 1)
    best = None
    while True:
        grid = np.floor((vertices - origin) / (extent / resolution)).astype(np.int32)
        _, first, inverse = np.unique(grid, axis=0, return_index=True, return_inverse=True)
        mapped = inverse[faces]
        valid = (mapped[:, 0] != mapped[:, 1]) & (mapped[:, 1] != mapped[:, 2]) & (mapped[:, 0] != mapped[:, 2])
        mapped = mapped[valid]
        if len(mapped):
            # Collapsing a dense mesh can map multiple faces to the same triangle.
            # Winding does not affect this renderer's double-sided shading.
            _, unique = np.unique(np.sort(mapped, axis=1), axis=0, return_index=True)
            mapped = mapped[np.sort(unique)]
            best = (vertices[first], mapped)
            if len(mapped) <= 30000:
                return best
        if resolution == 1 or not len(mapped):
            break
        resolution = max(resolution // 2, 1)

    # Preserve a visible mesh if further clustering would collapse it entirely.
    # This fallback is only needed for pathological meshes that remain too dense.
    if best is None:
        return vertices[:0], faces[:0]
    reduced_vertices, reduced_faces = best
    return reduced_vertices, reduced_faces[::math.ceil(len(reduced_faces) / 30000)]


def rasterize(vertices, faces, tile, color):
    """Orthographic fixed oblique camera, z-buffer and Lambert shading; nm units."""
    output = np.zeros((tile, tile, 4), dtype=np.uint8)
    if not len(vertices) or not len(faces):
        return Image.fromarray(output), None
    # Camera looks from (1,-1,1), with z approximately up.
    right = np.array([1., 1., 0.]) / np.sqrt(2)
    up = np.array([-1., 1., 2.]) / np.sqrt(6)
    forward = np.cross(right, up)
    points = np.stack((vertices @ right, vertices @ up, vertices @ forward), axis=1)
    span = max(np.ptp(points[:, 0]), np.ptp(points[:, 1]))
    if not np.isfinite(span) or span <= 0:
        return Image.fromarray(output), None
    scale = (tile * .85) / span
    points[:, :2] = (points[:, :2] - (points[:, :2].min(axis=0) + points[:, :2].max(axis=0)) / 2) * scale + tile / 2
    points[:, 1] = tile - points[:, 1]
    depth = np.full((tile, tile), -np.inf)
    rgb = np.array(tuple(bytes.fromhex(color[1:])), dtype=float)
    for face in faces:
        p = points[face]
        lo = np.maximum(np.floor(p[:, :2].min(axis=0)).astype(int), 0)
        hi = np.minimum(np.ceil(p[:, :2].max(axis=0)).astype(int), tile - 1)
        if np.any(hi < lo):
            continue
        x, y = np.meshgrid(np.arange(lo[0], hi[0] + 1) + .5, np.arange(lo[1], hi[1] + 1) + .5)
        denom = (p[1, 1] - p[2, 1]) * (p[0, 0] - p[2, 0]) + (p[2, 0] - p[1, 0]) * (p[0, 1] - p[2, 1])
        if abs(denom) < 1e-9:
            continue
        a = ((p[1, 1] - p[2, 1]) * (x - p[2, 0]) + (p[2, 0] - p[1, 0]) * (y - p[2, 1])) / denom
        b = ((p[2, 1] - p[0, 1]) * (x - p[2, 0]) + (p[0, 0] - p[2, 0]) * (y - p[2, 1])) / denom
        c = 1 - a - b
        z = a * p[0, 2] + b * p[1, 2] + c * p[2, 2]
        region = depth[lo[1]:hi[1]+1, lo[0]:hi[0]+1]
        mask = (a >= 0) & (b >= 0) & (c >= 0) & (z > region)
        normal = np.cross(vertices[face[1]] - vertices[face[0]], vertices[face[2]] - vertices[face[0]])
        norm = np.linalg.norm(normal)
        shade = .35 + .65 * abs(np.dot(normal / norm, forward)) if norm else .35
        pixels = output[lo[1]:hi[1]+1, lo[0]:hi[0]+1]
        pixels[mask] = [*np.clip(rgb * shade, 0, 255).astype(np.uint8), 255]
        region[mask] = z[mask]
    return Image.fromarray(output), float(1 / scale / 1000)


def layout(count, tile):
    return 5 * tile, math.ceil(count / 5) * tile


def encode_sheets(images):
    qualities = [80, 65, 50]
    steps = {key: 0 for key in images}
    def encode(key):
        buffer = io.BytesIO()
        images[key].save(buffer, 'WEBP', quality=qualities[steps[key]])
        return buffer.getvalue()
    result = {key: encode(key) for key in images}
    for key in result:
        while len(result[key]) > MAX_SHEET and steps[key] < 2:
            steps[key] += 1
            result[key] = encode(key)
    while sum(map(len, result.values())) > MAX_TOTAL and any(v < 2 for v in steps.values()):
        for key in result:
            steps[key] = min(2, steps[key] + 1)
            result[key] = encode(key)
    if any(len(data) > MAX_SHEET for data in result.values()) or sum(map(len, result.values())) > MAX_TOTAL:
        raise ValueError(f'sheet limits exceeded: { {k: len(v) for k, v in result.items()} }')
    return result


def class_color(index, total):
    # buildSlices in chart.tsx folds all classes from the eighth onward.
    if total > 8 and index >= 7:
        return '#6f818d'
    if total == 7 and index in (5, 6):
        return ('#9085e9', '#008300')[index - 5]
    return COLORS[index]


_storage_client = None
_storage_pid = None


def read_gcs(uri):
    global _storage_client, _storage_pid
    from google.cloud import storage
    from google.api_core.exceptions import NotFound
    match = re.match(r'^gs://([^/]+)/(.+)$', uri)
    if not match:
        raise ValueError(f'not a GCS path: {uri}')
    try:
        if _storage_client is None or _storage_pid != os.getpid():
            # gcloud user login and ADC are distinct. Prefer configured ADC;
            # otherwise obtain short-lived tokens from the existing gcloud login.
            from google.auth.exceptions import DefaultCredentialsError
            try:
                _storage_client = storage.Client()
            except DefaultCredentialsError:
                from google.auth import credentials

                class GcloudCredentials(credentials.Credentials):
                    def refresh(self, request):
                        try:
                            token = subprocess.run(['gcloud', 'auth', 'print-access-token'], check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True).stdout.strip()
                        except (OSError, subprocess.CalledProcessError) as error:
                            raise RuntimeError('gcloud could not obtain an access token; check its login and configuration') from error
                        if not token:
                            raise RuntimeError('gcloud returned an empty access token')
                        self.token = token
                        self.expiry = datetime.datetime.utcnow() + datetime.timedelta(minutes=45)

                _storage_client = storage.Client(credentials=GcloudCredentials())
            _storage_pid = os.getpid()
        return _storage_client.bucket(match.group(1)).blob(match.group(2)).download_as_bytes(timeout=60)
    except NotFound:
        return None


def layer_root(state, name):
    layer = next((x for x in state.get('layers', []) if x.get('type') == 'segmentation' and x.get('name') == name), None)
    if layer is None:
        raise ValueError(f'report segmentation layer {name!r} is absent from glance state')
    source = layer.get('source')
    candidates = source if isinstance(source, list) else [source]
    source = next((s if isinstance(s, str) else s.get('url') for s in candidates if isinstance(s, str) or (isinstance(s, dict) and isinstance(s.get('url'), str))), None)
    match = re.match(r'^(?:(?:precomputed|zarr)://)?gs\+ngauth\+https://[^/]+/([^|\s]+)', source or '')
    if match:
        return 'gs://' + match.group(1).rstrip('/')
    if isinstance(source, str) and source.startswith('gs://'):
        return source.rstrip('/')
    raise ValueError(f'unsupported segmentation source: {source!r}')


def render_one(args):
    mesh_root, segment, tile, color = args
    raw = read_gcs(f"{mesh_root}/{segment['id']}:0")
    if raw is None:
        return Image.new('RGBA', (tile, tile)), None, False
    manifest = json.loads(raw)
    vertices, faces, offset = [], [], 0
    for fragment in manifest['fragments']:
        raw = read_gcs(f'{mesh_root}/{fragment}')
        if raw is None:
            raise ValueError(f'missing mesh fragment {fragment}')
        v, f = decode_fragment(raw)
        vertices.append(v)
        faces.append(f + offset)
        offset += len(v)
    if not vertices:
        return Image.new('RGBA', (tile, tile)), None, False
    v, f = decimate(np.concatenate(vertices), np.concatenate(faces), tile)
    image, scale = rasterize(v, f, tile, color)
    return image, scale, True


def check_manifest(manifest, sheets):
    def text(value, name, limit=512):
        if not isinstance(value, str) or not value or len(value) > limit or re.search(r'[\x00-\x1f\x7f]', value):
            raise ValueError(f'invalid {name}')
    def number(value, name, integer=False, nullable=False):
        if nullable and value is None:
            return
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0 or (integer and (not float(value).is_integer() or value > 2**53 - 1)):
            raise ValueError(f'invalid {name}')
    if manifest['version'] != 1 or manifest['columns'] != 5 or manifest['tile_px'] not in (128, 160, 192, 256):
        raise ValueError('invalid gallery manifest header')
    text(manifest['generated_at'], 'generated_at')
    try:
        datetime.datetime.fromisoformat(manifest['generated_at'].replace('Z', '+00:00'))
    except ValueError as error:
        raise ValueError('invalid generated_at') from error
    for key in ('name', 'version', 'view'):
        text(manifest['renderer'][key], 'renderer.' + key)
    text(manifest['segmentation'], 'segmentation')
    for key in ('report_updated_at', 'review_updated_at'):
        number(manifest['source'][key], 'source.' + key, integer=True)
    number(manifest['total_voxels'], 'total_voxels')
    number(manifest['total_objects'], 'total_objects', integer=True)
    if len(json.dumps(manifest).encode()) > 512 * 1024 or len(manifest['classes']) > 32:
        raise ValueError('manifest too large')
    seen = set()
    for cls in manifest['classes']:
        text(cls['id'], 'class id', 64)
        text(cls['label'], 'class label')
        if cls['id'] in seen:
            raise ValueError('duplicate class')
        seen.add(cls['id'])
        number(cls['objects'], 'objects', integer=True)
        number(cls['voxels'], 'voxels')
        number(cls['volume_um3'], 'volume_um3', nullable=True)
        count = cls['tiles_rendered']
        number(count, 'tiles_rendered', integer=True)
        if count > 50 or count > cls['objects'] or len(cls['tiles']) != count or cls['rows'] != math.ceil(count / 5):
            raise ValueError('invalid class tile count')
        ids, indices = set(), set()
        for tile in cls['tiles']:
            if not isinstance(tile['id'], str) or not re.fullmatch(r'[0-9]{1,20}', tile['id']):
                raise ValueError('invalid tile id')
            normalized = tile['id'].lstrip('0') or '0'
            if normalized in ids or not isinstance(tile['index'], int) or isinstance(tile['index'], bool) or tile['index'] < 0 or tile['index'] >= count or tile['index'] in indices:
                raise ValueError('duplicate tile id or invalid index')
            ids.add(normalized)
            indices.add(tile['index'])
            if tile['quality'] not in ('complete', 'false_split', 'false_merge', 'unknown') or not isinstance(tile['mesh'], bool):
                raise ValueError('invalid tile quality or mesh')
            for field in ('voxels', 'volume_um3', 'length_um', 'um_per_px'):
                number(tile[field], 'tile.' + field, nullable=True)
            centroid = tile['centroid_um']
            if centroid is not None and (not isinstance(centroid, list) or len(centroid) != 3 or any(isinstance(n, bool) or not isinstance(n, (int, float)) or not math.isfinite(n) for n in centroid)):
                raise ValueError('invalid centroid')
        if bool(count) != (cls['id'] in sheets):
            raise ValueError('sheet mismatch')
        if count:
            data = sheets[cls['id']]
            if len(data) > MAX_SHEET:
                raise ValueError('sheet too large')
            with Image.open(io.BytesIO(data)) as image:
                if image.size != layout(count, manifest['tile_px']):
                    raise ValueError('sheet dimensions disagree')
                image.verify()
    if set(sheets) - seen or sum(map(len, sheets.values())) > MAX_TOTAL:
        raise ValueError('unexpected sheets or total size exceeded')


def build_gallery(entry, report, review, top, tile, jobs):
    state = entry['glance']['state']
    if isinstance(state, str):
        state = json.loads(state)
    root = layer_root(state, report['segmentation'])
    raw = read_gcs(root + '/info')
    if raw is None:
        raise ValueError(f'no segmentation info at {root}')
    mesh = json.loads(raw).get('mesh')
    if not isinstance(mesh, str):
        raise ValueError(f'no legacy mesh directory at {root}')
    mesh_root = root + '/' + mesh.strip('/')
    mesh_info = read_gcs(mesh_root + '/info')
    if mesh_info and json.loads(mesh_info).get('@type') == 'neuroglancer_multilod_draco':
        raise ValueError('multi-resolution Draco meshes are unsupported')
    classes, images = [], {}
    all_classes = report['classes']
    with concurrent.futures.ProcessPoolExecutor(max_workers=jobs) as pool:
        for ci, cls in enumerate(all_classes):
            segments = ordered_segments(cls, top)
            count = len(set(map(str, cls.get('segment_ids', []))) | {str(s['id']) for s in cls.get('segments', [])})
            results = list(pool.map(render_one, [(mesh_root, s, tile, class_color(ci, len(all_classes))) for s in segments]))
            tiles = []
            if segments:
                sheet = Image.new('RGBA', layout(len(segments), tile))
                for i, (segment, (image, scale, mesh_ok)) in enumerate(zip(segments, results)):
                    sheet.paste(image, ((i % 5) * tile, (i // 5) * tile))
                    tiles.append({'id': str(segment['id']), 'index': i, 'voxels': segment.get('voxels'), 'volume_um3': segment.get('volume_um3'), 'length_um': segment.get('length_um'), 'quality': quality(review, segment, cls['id'], cls['label']), 'centroid_um': segment.get('centroid_um'), 'um_per_px': scale, 'mesh': mesh_ok})
                images[cls['id']] = sheet
            classes.append({'id': cls['id'], 'label': cls['label'], 'objects': count, 'voxels': cls['voxels'], 'volume_um3': cls.get('volume_um3'), 'tiles_rendered': len(tiles), 'rows': math.ceil(len(tiles) / 5), 'tiles': tiles})
    manifest = {'version': 1, 'generated_at': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'renderer': {'name': 'render_gallery.py', 'version': '1', 'view': 'orthographic (1,-1,1)'}, 'segmentation': report['segmentation'], 'tile_px': tile, 'columns': 5, 'source': {'report_updated_at': entry['report_updated_at'], 'review_updated_at': entry['review_updated_at']}, 'total_voxels': report['total_voxels'], 'total_objects': sum(c['objects'] for c in classes), 'classes': classes}
    sheets = encode_sheets(images)
    check_manifest(manifest, sheets)
    return manifest, sheets


def filename(class_id):
    return urllib.parse.quote(class_id, safe='') + '.webp'


def write_output(directory, manifest, sheets):
    directory.mkdir(parents=True, exist_ok=True)
    (directory / 'manifest.json').write_text(json.dumps(manifest, indent=2))
    for class_id, data in sheets.items():
        (directory / filename(class_id)).write_bytes(data)
    sections = ''.join(f'<h2>{html.escape(c["label"])}</h2><img src="{html.escape(urllib.parse.quote(filename(c["id"])), quote=True)}" alt="">' for c in manifest['classes'] if c['tiles_rendered'])
    (directory / 'index.html').write_text('<!doctype html><meta charset="utf-8"><title>Gallery</title>' + sections)


def load_output(directory):
    manifest = json.loads((directory / 'manifest.json').read_text())
    sheets = {c['id']: (directory / filename(c['id'])).read_bytes() for c in manifest['classes'] if c['tiles_rendered']}
    check_manifest(manifest, sheets)
    return manifest, sheets


def main():
    p = argparse.ArgumentParser(description=__doc__)
    selection = p.add_mutually_exclusive_group(required=True)
    selection.add_argument('--glance', action='append')
    selection.add_argument('--all-reviewed', action='store_true')
    p.add_argument('--top', type=int, default=50, choices=range(1, 51))
    p.add_argument('--tile', type=int, default=192, choices=(128, 160, 192, 256))
    p.add_argument('--out')
    p.add_argument('--dry-run', action='store_true')
    p.add_argument('--from', dest='from_dir')
    p.add_argument('--base', default=DEFAULT_BASE)
    p.add_argument('--env', '--env-file', default=DEFAULT_ENV)
    p.add_argument('--account', default='')
    p.add_argument('--jobs', type=int, default=1)
    p.add_argument('--skip-existing', action='store_true',
                   help='skip glances whose uploaded gallery is current (not stale); stale ones still render')
    args = p.parse_args()
    if args.jobs < 1 or (args.dry_run and not args.out) or (args.from_dir and args.all_reviewed):
        p.error('--jobs must be positive; --dry-run requires --out; --from requires --glance')
    opener = open_session(args.base, read_credentials(args.env, args.account))
    index = api(opener, args.base, '/api/gallery')
    if isinstance(index, dict):
        index = index.get('entries', index.get('galleries', []))
    entries = {e['glance']['key']: e for e in index}
    selected = list(entries) if args.all_reviewed else args.glance
    for key in selected:
        if key not in entries:
            raise SystemExit(f'{key} has no review, so it has no proofread classes to show')
    if args.skip_existing:
        current = [key for key in selected if entries[key].get('gallery') and not entries[key].get('stale')]
        for key in current:
            print(f'{key}: skipped, gallery is current (revision {entries[key]["gallery"].get("revision")})', flush=True)
        selected = [key for key in selected if key not in current]
    failures = []
    for key in selected:
        try:
            entry = entries[key]
            quoted = urllib.parse.quote(key, safe='')
            if entry.get('report_updated_at') is None:
                raise ValueError('no stored report for reviewed glance')
            report = api(opener, args.base, f'/api/glances/{quoted}/report')
            if report.get('edits_error'):
                raise ValueError(f"review overlay failed: {report['edits_error']}")
            if not report.get('segmentation'):
                raise ValueError('report does not name a segmentation layer')
            if args.from_dir:
                manifest, sheets = load_output(Path(args.from_dir) / key)
                if report['segmentation'] != manifest['segmentation']:
                    raise ValueError('saved gallery segmentation differs from current report')
            else:
                review = api(opener, args.base, f'/api/glances/{quoted}/review')
                manifest, sheets = build_gallery(entry, report, review, args.top, args.tile, args.jobs)
            if args.out:
                write_output(Path(args.out) / key, manifest, sheets)
            print(f'{key}: ' + ', '.join(f'{k}={len(v)} bytes' for k, v in sheets.items()), flush=True)
            if args.dry_run:
                continue
            body = json.dumps({'manifest': manifest, 'sheets': {k: base64.b64encode(v).decode('ascii') for k, v in sheets.items()}}, separators=(',', ':')).encode()
            if len(body) > 16 * 1024 * 1024:
                raise ValueError('request exceeds 16 MiB')
            req = urllib.request.Request(f'{args.base}/api/glances/{quoted}/gallery', data=body, method='PUT', headers={'Content-Type': 'application/json'})
            result = json.load(opener.open(req))
            fresh = api(opener, args.base, '/api/gallery')
            if isinstance(fresh, dict):
                fresh = fresh.get('entries', fresh.get('galleries', []))
            found = next(e for e in fresh if e['glance']['key'] == key)
            if not found.get('gallery') or found['gallery']['revision'] != result['revision']:
                raise ValueError('read-back revision does not match upload')
            if sheets:
                first = next(iter(sheets))
                url = f'{args.base}/api/glances/{quoted}/gallery/sheets/{urllib.parse.quote(first, safe="")}?rev={urllib.parse.quote(result["revision"], safe="")}'
                with opener.open(url) as response:
                    if response.read() != sheets[first]:
                        raise ValueError('read-back sheet differs from upload')
            print(f'{key}: verified revision {result["revision"]}')
        except Exception as error:
            failures.append(key)
            print(f'{key}: {error}', file=sys.stderr)
    if failures:
        raise SystemExit(f'failed galleries: {", ".join(failures)}')


if __name__ == '__main__':
    main()
