#!/usr/bin/env python3
"""Capture saved Neuroglancer views inside a Slurm allocation.

The proxy is loopback-only and restricted to the current view's source roots.
A shot is uploaded only after every listed mesh has been accounted for.
"""
import argparse
import asyncio
import base64
import copy
import html
import io
import json
import math
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import aiohttp
import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from add_glances import DEFAULT_BASE, DEFAULT_ENV, api, open_session, read_credentials

CHROME = os.environ.get('CHROME', shutil.which('chromium') or shutil.which('google-chrome') or 'chromium')
VIEWER = 'https://neuroglancer-demo.appspot.com'
SOURCE = re.compile(r'^(?P<prefix>(?:(?:precomputed|zarr|zarr2)://)?)(?P<base>gs\+ngauth\+https://[^/|\s]+/(?P<bucket>[^/|\s]+)/(?P<object>[^|\s]+))(?P<suffix>\|.*)?$')
SCRATCH = Path(__file__).resolve().parents[1] / '.agent/design/gallery-views/scratch'


def source_parts(source):
    match = SOURCE.fullmatch(source) if isinstance(source, str) else None
    if not match:
        raise ValueError(f'unsupported visible source: {source!r}')
    obj = match['object'].strip('/')
    if not obj or any(part in ('.', '..') for part in obj.split('/')):
        raise ValueError('invalid source root')
    return match, match['bucket'] + '/' + obj


def rewrite_source(source, port, token):
    match, root = source_parts(source)
    return f"{match['prefix']}http://127.0.0.1:{port}/{token}/{root}{match['suffix'] or ''}"


def map_sources(value, transform):
    if isinstance(value, str):
        return transform(value)
    if isinstance(value, list):
        return [map_sources(v, transform) for v in value]
    if isinstance(value, dict) and isinstance(value.get('url'), str):
        result = dict(value)
        result['url'] = transform(value['url'])
        return result
    raise ValueError('unsupported source descriptor')


def rewrite_state(state, port, token):
    result = copy.deepcopy(state)
    roots = set()
    def rewrite(src):
        _, root = source_parts(src)
        roots.add(root)
        return rewrite_source(src, port, token)
    # Neuroglancer initializes even hidden sources, which can trigger an
    # authentication prompt over an otherwise correctly rendered screenshot.
    # This copy is only used for capture; the saved click-through state is intact.
    result['layers'] = [layer for layer in result.get('layers', []) if layer.get('visible', True)]
    for layer in result['layers']:
        layer['source'] = map_sources(layer.get('source'), rewrite)
    result['showAxisLines'] = False
    # A pasted view may have been saved with the layer side panel open; in a
    # screenshot that panel covers part of the 3D view. Class views already
    # close it, so the capture copy closes it for every view.
    if isinstance(result.get('selectedLayer'), dict):
        result['selectedLayer'] = {**result['selectedLayer'], 'visible': False}
    return result, roots


def check_auth_message(text):
    message = (text or '').casefold()
    if 'ngauth' in message or 'login required' in message:
        raise ValueError('viewer displayed an authentication or login-required message')


def quaternion(matrix):
    # Stable conversion of the prototype's right-handed rotation matrix.
    m = matrix
    t = np.trace(m)
    if t > 0:
        s = math.sqrt(t + 1) * 2
        q = [(m[2, 1]-m[1, 2])/s, (m[0, 2]-m[2, 0])/s, (m[1, 0]-m[0, 1])/s, s/4]
    else:
        i = int(np.argmax(np.diag(m)))
        if i == 0:
            s = math.sqrt(1+m[0, 0]-m[1, 1]-m[2, 2])*2
            q = [s/4, (m[0, 1]+m[1, 0])/s, (m[0, 2]+m[2, 0])/s, (m[2, 1]-m[1, 2])/s]
        elif i == 1:
            s = math.sqrt(1+m[1, 1]-m[0, 0]-m[2, 2])*2
            q = [(m[0, 1]+m[1, 0])/s, s/4, (m[1, 2]+m[2, 1])/s, (m[0, 2]-m[2, 0])/s]
        else:
            s = math.sqrt(1+m[2, 2]-m[0, 0]-m[1, 1])*2
            q = [(m[0, 2]+m[2, 0])/s, (m[1, 2]+m[2, 1])/s, s/4, (m[1, 0]-m[0, 1])/s]
    q = np.array(q)
    return (q / np.linalg.norm(q)).tolist()


def camera_for(state, info):
    dimensions = state.get('dimensions', {})
    display = state.get('displayDimensions', list(dimensions))
    if len(display) != 3 or set(display) != {'x', 'y', 'z'} or any(dimensions.get(x, [None, None])[1] != 'm' for x in display):
        raise ValueError('display dimensions must be x/y/z in metres')
    scales = info.get('scales') or []
    if not scales:
        raise ValueError('segmentation info has no scales')
    scale = scales[0]
    size = np.asarray(scale['size'], dtype=float)  # precomputed order x,y,z
    offset = np.asarray(scale.get('voxel_offset', [0, 0, 0]), dtype=float)
    resolution = np.asarray(scale['resolution'], dtype=float) * 1e-9
    if len(size) != 3 or len(offset) != 3 or len(resolution) != 3 or not np.isfinite(np.r_[size, offset, resolution]).all() or np.any(size <= 0) or np.any(resolution <= 0):
        raise ValueError('invalid segmentation bounds')
    global_scales = {k: float(dimensions[k][0]) for k in dimensions}
    if any(not math.isfinite(v) or v <= 0 for v in global_scales.values()):
        raise ValueError('invalid global dimension scale')
    centre = (offset + size / 2) * resolution
    position = [float(centre['xyz'.index(k)] / global_scales[k]) if k in 'xyz' else float(state['position'][i]) for i, k in enumerate(dimensions)]
    f = np.ones(3) / math.sqrt(3)
    e = np.array([0., 1., 0.]); b = e - (e @ f) * f; b /= np.linalg.norm(b)
    r = np.cross(b, f); rotation = np.stack([r, b, f], axis=1)
    canonical = min(global_scales[k] for k in display)
    spans = np.array([size['xyz'.index(k)] * resolution['xyz'.index(k)] / canonical for k in display])
    corners = np.array([[a, b_, c] for a in (-.5, .5) for b_ in (-.5, .5) for c in (-.5, .5)]) * spans
    projected = corners @ rotation
    extent = max(np.ptp(projected[:, 0]), np.ptp(projected[:, 1])) * 1.08
    return {'position': position, 'projectionOrientation': quaternion(rotation), 'projectionScale': float(extent)}


def stats_for(report):
    classes = []
    for cls in report['classes']:
        ids = set(map(str, cls.get('segment_ids', []))) | {str(s['id']) for s in cls.get('segments', [])}
        classes.append({'id': cls['id'], 'label': cls['label'], 'objects': len(ids), 'voxels': cls.get('voxels', 0), 'volume_um3': cls.get('volume_um3')})
    return {'total_voxels': report['total_voxels'], 'total_objects': sum(c['objects'] for c in classes), 'classes': classes}


class Readiness:
    """Record complete manifests and fragments, and reject unexpected response errors."""
    def __init__(self, expected, clock=time.monotonic):
        self.expected = dict(expected)  # manifest path -> segment id
        self.status = {}
        self.fragments = {}
        self.error = None
        self.clock = clock
        self.last_request = clock()
        self.inflight = 0
        self.lock = threading.Lock()

    def begin(self):
        with self.lock:
            self.inflight += 1
            self.last_request = self.clock()

    def end(self, path, status, data):
        self.record(path, status, data)
        with self.lock:
            self.inflight -= 1
            self.last_request = self.clock()

    def record(self, path, status, data):
        with self.lock:
            self.last_request = self.clock()
            self.status[path] = status
            if path in self.expected:
                if status == 200:
                    try:
                        fragments = json.loads(data)['fragments']
                        if not isinstance(fragments, list) or any(not isinstance(x, str) or not x or '/' in x or x in ('.', '..') for x in fragments):
                            raise ValueError('bad fragments')
                        self.fragments[path] = [path.rsplit('/', 1)[0] + '/' + x for x in fragments]
                    except (ValueError, KeyError, TypeError):
                        self.error = f'invalid mesh manifest {path}'
                elif status != 404:
                    self.error = f'mesh manifest {path}: HTTP {status}'
            elif status >= 400:
                self.error = f'{path}: HTTP {status}'

    def check(self, layers_ready, layer_error, quiet):
        with self.lock:
            if self.error or layer_error:
                raise ValueError(self.error or f'viewer layer error: {layer_error}')
            if not layers_ready or self.inflight or self.clock() - self.last_request < quiet:
                return None
            missing = []
            for path, segment in self.expected.items():
                status = self.status.get(path)
                if status == 404:
                    missing.append(segment)
                elif status != 200 or path not in self.fragments or any(self.status.get(f) != 200 for f in self.fragments[path]):
                    return None
            return list(dict.fromkeys(missing))


class Proxy:
    def __init__(self, origin, fetch=None):
        self.origin = origin.rstrip('/')
        self.secret = secrets.token_urlsafe(32)
        self.roots = set()
        self.tracker = None
        self.fetch = fetch or self.gcs_fetch
        self.token = None
        self.token_at = 0
        self.lock = threading.Lock()
        outer = self
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_): pass
            def serve(self): outer.handle(self)
            do_GET = do_HEAD = do_OPTIONS = do_POST = do_PUT = do_PATCH = do_DELETE = serve
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.port = self.server.server_port

    def close(self):
        self.server.shutdown(); self.server.server_close(); self.thread.join()

    def gcs_fetch(self, path):
        with self.lock:
            if not self.token or time.monotonic() - self.token_at > 1800:
                self.token = subprocess.run(['gcloud', 'auth', 'print-access-token'], check=True, capture_output=True, text=True).stdout.strip()
                self.token_at = time.monotonic()
            token = self.token
        bucket, obj = path.split('/', 1)
        url = 'https://storage.googleapis.com/storage/v1/b/' + urllib.parse.quote(bucket, safe='') + '/o/' + urllib.parse.quote(obj, safe='') + '?alt=media'
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'Authorization': 'Bearer ' + token}), timeout=60) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as exc:
            return exc.code, b''

    def handle(self, req):
        origin = req.headers.get('Origin')
        path = urllib.parse.unquote(urllib.parse.urlsplit(req.path).path).lstrip('/')
        secret, sep, obj = path.partition('/')
        allowed = sep and secrets.compare_digest(secret, self.secret) and all(p not in ('', '.', '..') for p in obj.split('/')) and any(obj == root or obj.startswith(root + '/') for root in self.roots)
        if req.command not in ('GET', 'HEAD', 'OPTIONS') or (origin and origin != self.origin) or not allowed:
            req.send_response(403); req.send_header('Cache-Control', 'no-store'); req.end_headers(); return
        if req.command == 'OPTIONS':
            status, data = 204, b''
        else:
            tracker = self.tracker if req.command == 'GET' else None
            if tracker: tracker.begin()
            try:
                status, data = self.fetch(obj)
            except Exception:
                status, data = 502, b''
            if tracker: tracker.end(obj, status, data)
        req.send_response(status)
        if origin:
            req.send_header('Access-Control-Allow-Origin', self.origin)
            req.send_header('Vary', 'Origin')
        req.send_header('Access-Control-Allow-Headers', '*')
        req.send_header('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS')
        req.send_header('Access-Control-Allow-Private-Network', 'true')
        # The readiness tracker must observe requests again for every view,
        # including missing manifests; a new document alone does not clear the
        # browser's HTTP cache.
        req.send_header('Cache-Control', 'no-store')
        req.send_header('Content-Length', str(len(data)))
        req.end_headers()
        if req.command == 'GET': req.wfile.write(data)

    def get(self, root, suffix):
        self.roots = {root}
        with urllib.request.urlopen(f'http://127.0.0.1:{self.port}/{self.secret}/{root}/{suffix}', timeout=60) as response:
            return json.load(response)


def mesh_expectations(state, proxy):
    expected = {}
    for layer in state.get('layers', []):
        if layer.get('type') != 'segmentation' or not layer.get('visible', True): continue
        sources = layer.get('source')
        if isinstance(sources, list):
            if len(sources) != 1: raise ValueError('multiple sources per segmentation layer are unsupported')
            sources = sources[0]
        if isinstance(sources, dict): sources = sources.get('url')
        _, root = source_parts(sources)
        info = proxy.get(root, 'info')
        mesh = info.get('mesh')
        if not isinstance(mesh, str) or not mesh or '/' in mesh or mesh in ('.', '..'):
            raise ValueError('unsupported or missing legacy mesh source')
        for sid in layer.get('segments', []):
            sid = str(sid).lstrip('!')
            expected[f'{root}/{mesh}/{sid}:0'] = sid
    if not expected: raise ValueError('no listed visible segments')
    return expected


def encode_image(png):
    image = Image.open(io.BytesIO(png)).convert('RGB')
    pixels = np.asarray(image)
    background = pixels[0, 0].astype(int)
    if np.mean(np.max(np.abs(pixels.astype(int) - background), axis=2) > 8) < .001:
        raise ValueError('blank screenshot')
    out = io.BytesIO()
    try:
        image.save(out, 'WEBP', quality=85)
        result = out.getvalue()
    except (OSError, ValueError):
        result = png
    if len(result) > 1_000_000: raise ValueError('screenshot exceeds 1 MB')
    return result


def request_json(opener, base, path, method='GET', body=None):
    data = None if body is None else json.dumps(body, separators=(',', ':')).encode()
    request = urllib.request.Request(base.rstrip('/') + path, data=data, method=method, headers={'Content-Type': 'application/json'} if data else {})
    with opener.open(request) as response:
        return json.load(response)


def segmentation_root(state, name):
    layer = next((x for x in state.get('layers', []) if x.get('type') == 'segmentation' and x.get('name') == name), None)
    if not layer: raise ValueError(f'report segmentation layer {name!r} is absent')
    if layer.get('transform') not in (None, {}): raise ValueError('segmentation transforms are unsupported')
    source = layer.get('source')
    if isinstance(source, list):
        if len(source) != 1: raise ValueError('multiple segmentation sources unsupported')
        source = source[0]
    if isinstance(source, dict):
        if source.get('transform') not in (None, {}): raise ValueError('segmentation transforms are unsupported')
        source = source.get('url')
    return source_parts(source)[1]


class Browser:
    def __init__(self, chrome, size):
        sock = socket.socket(); sock.bind(('127.0.0.1', 0)); port = sock.getsockname()[1]; sock.close()
        self.debug_url = f'http://127.0.0.1:{port}'
        env = dict(os.environ)
        SCRATCH.mkdir(parents=True, exist_ok=True)
        self.profile = tempfile.TemporaryDirectory(prefix='chromium-', dir=SCRATCH)
        try:
            self.process = subprocess.Popen([chrome, '--no-sandbox', f'--user-data-dir={self.profile.name}', f'--disk-cache-dir={self.profile.name}/cache', f'--remote-debugging-port={port}', f'--window-size={size},{size}', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-features=BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults,LocalNetworkAccessChecks', '--allow-running-insecure-content', 'about:blank'], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except Exception:
            self.profile.cleanup()
            raise
        self.seq = 0
        self.size = size
        self.session = None

    async def start(self):
        self.session = aiohttp.ClientSession()
        for _ in range(100):
            if self.process.poll() is not None: raise RuntimeError('Chromium exited before connecting')
            try:
                async with self.session.get(self.debug_url + '/json') as response: tabs = await response.json()
                break
            except (aiohttp.ClientError, OSError): await asyncio.sleep(.2)
        else: raise RuntimeError('Chromium debugging endpoint did not start')
        self.ws = await self.session.ws_connect(next(t['webSocketDebuggerUrl'] for t in tabs if t['type'] == 'page'), max_msg_size=0)
        await self.command('Emulation.setDeviceMetricsOverride', width=self.size, height=self.size, deviceScaleFactor=1, mobile=False)

    async def close(self):
        if self.session: await self.session.close()
        self.process.terminate()
        try: self.process.wait(timeout=5)
        except subprocess.TimeoutExpired: self.process.kill(); self.process.wait()
        self.profile.cleanup()

    async def command(self, method, **params):
        self.seq += 1; number = self.seq
        await self.ws.send_json({'id': number, 'method': method, 'params': params})
        async for message in self.ws:
            if message.type != aiohttp.WSMsgType.TEXT: raise RuntimeError('Chromium disconnected')
            result = json.loads(message.data)
            if result.get('id') == number:
                if 'error' in result: raise RuntimeError(str(result['error']))
                return result.get('result', {})
        raise RuntimeError('Chromium disconnected')

    async def evaluate(self, expression):
        result = await self.command('Runtime.evaluate', expression=expression, returnByValue=True, awaitPromise=True)
        if result.get('exceptionDetails'): raise RuntimeError(str(result['exceptionDetails']))
        return result.get('result', {}).get('value')

    async def capture(self, state, viewer, tracker, wait, quiet, clock=time.monotonic, sleep=asyncio.sleep):
        url = viewer.rstrip('/') + '/#!' + urllib.parse.quote(json.dumps(state, separators=(',', ':')))
        # A fragment-only navigation reuses the viewer and its mesh cache.  Wait
        # for a blank document to commit so each view requests its own meshes.
        await self.command('Page.navigate', url='about:blank')
        deadline = clock() + wait
        while clock() < deadline:
            try:
                if await self.evaluate("location.href === 'about:blank' && document.readyState === 'complete'") is True:
                    break
            except RuntimeError as exc:
                if 'context' not in str(exc).lower() and 'navigation' not in str(exc).lower():
                    raise
            await sleep(.05)
        else: raise TimeoutError('blank document did not become ready')
        await self.command('Page.navigate', url=url)
        deadline = clock() + wait
        names = [layer['name'] for layer in state.get('layers', []) if layer.get('type') == 'segmentation' and layer.get('visible', True) and layer.get('segments')]
        expression = """(()=>{const message=document.body?.innerText||'';const v=window.viewer;if(!v||!v.layerManager)return {ready:false,message};const all=Array.from(v.layerManager.managedLayers||[]);const names=NAMES;const layers=names.map(n=>all.find(x=>x.name===n));const errors=layers.flatMap(x=>(x?.layer?.dataSources||[]).map(s=>s.loadState?.error).filter(Boolean).map(String));return {ready:layers.every(x=>x && x.visible && typeof x.isReady==='function' && x.isReady()),error:errors.join('; '),message}})()""".replace('NAMES', json.dumps(names))
        while clock() < deadline:
            await sleep(.5)
            # Fail closed if the live build does not expose a viewer, rather than
            # assuming a fixed sleep means meshes are ready.
            try:
                status = await self.evaluate(expression)
            except RuntimeError as exc:
                if 'context' in str(exc).lower() or 'navigation' in str(exc).lower():
                    continue
                raise
            status = status or {}
            check_auth_message(status.get('message'))
            missing = tracker.check(status.get('ready', False), status.get('error'), quiet)
            if missing is not None: break
        else: raise TimeoutError('viewer or meshes did not become ready')
        await self.evaluate("""new Promise(resolve=>{const st=document.createElement('style');st.textContent='.neuroglancer-viewer-top-row,.neuroglancer-layer-panel,.neuroglancer-display-dimensions-widget,.neuroglancer-display-dimensions-widget-dimension-grid,.neuroglancer-data-panel-layout-controls{display:none!important}';document.head.appendChild(st);window.dispatchEvent(new Event('resize'));requestAnimationFrame(()=>requestAnimationFrame(resolve));})""")
        # Recheck after layout settles, immediately before capturing the image.
        final_status = await self.evaluate(expression) or {}
        check_auth_message(final_status.get('message'))
        missing = tracker.check(final_status.get('ready', False), final_status.get('error'), quiet)
        if missing is None:
            raise ValueError('viewer or meshes became unready before capture')
        result = await self.command('Page.captureScreenshot', format='png')
        return encode_image(base64.b64decode(result['data'])), missing


def output_path(out):
    path = Path(out).resolve()
    if not path.is_relative_to(SCRATCH.resolve()):
        raise ValueError(f'preview output must be within {SCRATCH}')
    return path


def write_preview(directory, camera, stats, shots):
    directory.mkdir(parents=True, exist_ok=True)
    (directory / 'frame.json').write_text(json.dumps({'camera': camera, 'stats': stats}, indent=2))
    content = []
    for view, image, missing in shots:
        name = urllib.parse.quote(view['id'], safe='') + ('.png' if image.startswith(b'\x89PNG') else '.webp')
        (directory / name).write_bytes(image)
        content.append(f'<h2>{html.escape(view["name"])}</h2><p>{html.escape(view.get("caption") or "")}; missing: {html.escape(", ".join(missing))}</p><img width="384" src="{html.escape(urllib.parse.quote(name), quote=True)}" alt="">')
    (directory / 'index.html').write_text('<!doctype html><meta charset="utf-8"><title>Saved views</title>' + ''.join(content))


async def shoot(args, opener, browser, proxy):
    index = api(opener, args.base, '/api/gallery')
    entries = index.get('entries', index.get('galleries', [])) if isinstance(index, dict) else index
    available = {entry['glance']['key']: entry for entry in entries}
    selected = list(available) if args.all_reviewed else args.glance
    failures = []
    for key in selected:
        try:
            if key not in available: raise ValueError('glance has no review')
            path = '/api/glances/' + urllib.parse.quote(key, safe='')
            for attempt in range(2):
                view_data = request_json(opener, args.base, path + '/views')
                report = request_json(opener, args.base, path + '/report')
                if report.get('edits_error'): raise ValueError(f"review overlay failed: {report['edits_error']}")
                state = view_data['glance_state']
                if isinstance(state, str): state = json.loads(state)
                root = segmentation_root(state, report['segmentation'])
                info = proxy.get(root, 'info')
                camera, stats = camera_for(state, info), stats_for(report)
                payload = {'segmentation': report['segmentation'], 'camera': camera, 'stats': stats, **{k: view_data[k] for k in ('report_updated_at', 'review_updated_at', 'glance_updated_at')}}
                try:
                    if args.dry_run:
                        view_data = request_json(opener, args.base, path + '/views/preview', 'POST', {'camera': camera})
                    else:
                        request_json(opener, args.base, path + '/views/frame', 'PUT', payload)
                        view_data = request_json(opener, args.base, path + '/views')
                    break
                except urllib.error.HTTPError as exc:
                    if exc.code != 409 or attempt: raise
            shots = []
            for view in view_data['views']:
                if args.skip_existing and not args.dry_run and view.get('current'):
                    print(f'{key}: {view["name"]}: current, skipped', flush=True); continue
                try:
                    proxy.tracker = None
                    expected = mesh_expectations(view['state'], proxy)
                    rewritten, roots = rewrite_state(view['state'], proxy.port, proxy.secret)
                    proxy.roots = roots
                    tracker = Readiness(expected)
                    proxy.tracker = tracker
                    image, missing = await browser.capture(rewritten, args.viewer, tracker, args.wait, args.quiet)
                    proxy.tracker = None
                    if args.dry_run:
                        shots.append((view, image, missing))
                    else:
                        payload = {'hash': view['hash'], 'inputs': view['inputs'], 'image': base64.b64encode(image).decode(), 'missing_meshes': missing}
                        shot_path = path + '/views/' + urllib.parse.quote(view['id'], safe='') + '/shot'
                        request_json(opener, args.base, shot_path, 'PUT', payload)
                    print(f'{key}: {view["name"]}: captured ({len(missing)} missing meshes)', flush=True)
                except Exception as exc:
                    failures.append(f'{key}/{view["id"]}')
                    print(f'{key}/{view["id"]}: {exc}', file=sys.stderr, flush=True)
                finally:
                    proxy.tracker = None
            if args.dry_run:
                write_preview(output_path(args.out) / key, camera, stats, shots)
        except Exception as exc:
            failures.append(key)
            print(f'{key}: {exc}', file=sys.stderr, flush=True)
    return failures


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--glance', action='append')
    group.add_argument('--all-reviewed', action='store_true')
    parser.add_argument('--skip-existing', action='store_true')
    parser.add_argument('--size', type=int, default=768)
    parser.add_argument('--wait', type=float, default=90)
    parser.add_argument('--quiet', type=float, default=3)
    parser.add_argument('--dry-run', action='store_true')
    parser.add_argument('--out')
    parser.add_argument('--base', default=DEFAULT_BASE)
    parser.add_argument('--env', '--env-file', default=DEFAULT_ENV)
    parser.add_argument('--account', default='')
    parser.add_argument('--chrome', default=CHROME)
    parser.add_argument('--viewer', default=VIEWER)
    args = parser.parse_args(argv)
    if not os.environ.get('SLURM_JOB_ID'): parser.error('must run in a Slurm allocation (srun -p cpu -n 1 ...)')
    if not 256 <= args.size <= 2048 or args.wait <= 0 or args.quiet < 0: parser.error('invalid size, wait or quiet')
    if args.dry_run != bool(args.out): parser.error('--dry-run and --out are required together')
    if args.out:
        try: output_path(args.out)
        except ValueError as exc: parser.error(str(exc))
    viewer = urllib.parse.urlsplit(args.viewer)
    if viewer.scheme != 'https' or not viewer.netloc or viewer.path not in ('', '/') or viewer.query or viewer.fragment: parser.error('--viewer must be an HTTPS origin')
    return args


async def run(args):
    opener = open_session(args.base, read_credentials(args.env, args.account))
    proxy = Proxy(args.viewer)
    browser = Browser(args.chrome, args.size)
    try:
        await browser.start()
        return await shoot(args, opener, browser, proxy)
    finally:
        await browser.close()
        proxy.close()


def main(argv=None):
    args = parse_args(argv)
    failures = asyncio.run(run(args))
    if failures: raise SystemExit('failed views: ' + ', '.join(failures))


if __name__ == '__main__': main()
