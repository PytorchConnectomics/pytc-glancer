import asyncio
import io
import json
import os
import unittest
import urllib.error
import urllib.parse
import urllib.request
from types import SimpleNamespace
from unittest import mock

import numpy as np
from PIL import Image

from scripts import shoot_views as shot


class CameraTests(unittest.TestCase):
    def test_camera_anisotropic_bounds(self):
        state = {'dimensions': {'z': [2e-9, 'm'], 'y': [1e-9, 'm'], 'x': [1e-9, 'm']}, 'position': [0, 0, 0]}
        info = {'scales': [{'size': [10, 20, 30], 'voxel_offset': [1, 2, 3], 'resolution': [1, 1, 2]}]}
        camera = shot.camera_for(state, info)
        self.assertEqual(camera['position'], [18, 12, 6])
        self.assertAlmostEqual(np.linalg.norm(camera['projectionOrientation']), 1)
        self.assertGreater(camera['projectionScale'], 30)

    def test_bad_dimensions_and_transform(self):
        with self.assertRaises(ValueError): shot.camera_for({'dimensions': {'q': [1, 'm']}}, {})
        with self.assertRaises(ValueError): shot.segmentation_root({'layers': [{'type': 'segmentation', 'name': 'seg', 'transform': {'matrix': [1]}}]}, 'seg')

    def test_stats(self):
        report = {'total_voxels': 10, 'classes': [{'id': 'a', 'label': 'A', 'segment_ids': ['1', '2'], 'segments': [{'id': '2'}], 'voxels': 10}]}
        self.assertEqual(shot.stats_for(report), {'total_voxels': 10, 'total_objects': 2, 'classes': [{'id': 'a', 'label': 'A', 'objects': 2, 'voxels': 10, 'volume_um3': None}]})


class ProxyTests(unittest.TestCase):
    def setUp(self):
        self.proxy = shot.Proxy('https://example.test', fetch=lambda path: (200, path.encode()))
        self.proxy.roots = {'bucket/root'}
    def tearDown(self): self.proxy.close()
    def url(self, path): return f'http://127.0.0.1:{self.proxy.port}/{path}'
    def status(self, path, method='GET', headers=None):
        try:
            with urllib.request.urlopen(urllib.request.Request(self.url(path), method=method, headers=headers or {})) as response:
                return response.status, response.read(), response.headers
        except urllib.error.HTTPError as error: return error.code, error.read(), error.headers
    def test_proxy_access_and_rewrite(self):
        source = 'precomputed://gs+ngauth+https://auth.test/bucket/root|neuroglancer-precomputed:foo'
        rewritten = shot.rewrite_source(source, self.proxy.port, self.proxy.secret)
        self.assertTrue(rewritten.startswith('precomputed://http://127.0.0.1:'))
        self.assertTrue(rewritten.endswith('|neuroglancer-precomputed:foo'))
        source_url = rewritten.removeprefix('precomputed://').split('|')[0] + '/info'
        with urllib.request.urlopen(source_url) as response: self.assertEqual(response.read(), b'bucket/root/info')
        for path in ('bad/bucket/root/info', f'{self.proxy.secret}/bucket/root-other/info', f'{self.proxy.secret}/bucket/root/../private'):
            self.assertEqual(self.status(path)[0], 403)
        path = f'{self.proxy.secret}/bucket/root/info'
        self.assertEqual(self.status(path, 'POST')[0], 403)
        self.assertEqual(self.status(path, headers={'Origin':'https://evil.test'})[0], 403)
        status, _, headers = self.status(path, 'OPTIONS', {'Origin':'https://example.test'})
        self.assertEqual(status, 204)
        self.assertEqual(headers['Access-Control-Allow-Private-Network'], 'true')
        self.assertEqual(headers['Access-Control-Allow-Origin'], 'https://example.test')
    def test_zarr_suffix_and_hidden_layers(self):
        src = 'zarr2://gs+ngauth+https://auth.test/bucket/root|format:zarr'
        self.assertTrue(shot.rewrite_source(src, self.proxy.port, self.proxy.secret).startswith('zarr2://http://'))
        state = {'layers': [{'source': src}, {'source': 'unsupported', 'visible': False}, {'source': src, 'visible': False}]}
        result, roots = shot.rewrite_state(state, self.proxy.port, self.proxy.secret)
        self.assertEqual(roots, {'bucket/root'})
        self.assertEqual(len(result['layers']), 1)
        self.assertTrue(result['layers'][0]['source'].startswith('zarr2://http://'))
        self.assertEqual(state['layers'][0]['source'], src)
        self.assertEqual(len(state['layers']), 3)

    def test_capture_copy_closes_layer_side_panel(self):
        src = 'gs+ngauth+https://auth.test/bucket/root'
        state = {'layers': [{'source': src, 'name': 'seg'}], 'selectedLayer': {'layer': 'seg', 'visible': True}}
        result, _ = shot.rewrite_state(state, self.proxy.port, self.proxy.secret)
        self.assertEqual(result['selectedLayer'], {'layer': 'seg', 'visible': False})
        self.assertTrue(state['selectedLayer']['visible'])

    def test_proxy_responses_disallow_http_caching(self):
        self.proxy.fetch = lambda path: (404, b'') if path.endswith('/missing') else (200, b'data')
        root = f'{self.proxy.secret}/bucket/root'
        for path, method, expected in ((f'{root}/mesh/1:0', 'GET', 200),
                                       (f'{root}/missing', 'GET', 404),
                                       (f'{root}/info', 'HEAD', 200),
                                       (f'{root}/info', 'OPTIONS', 204),
                                       ('bad/bucket/root/info', 'GET', 403)):
            with self.subTest(path=path, method=method):
                status, _, headers = self.status(path, method)
                self.assertEqual(status, expected)
                self.assertEqual(headers['Cache-Control'], 'no-store')


class ReadinessTests(unittest.TestCase):
    def test_manifest_missing_and_complete(self):
        now = [0]
        tracker = shot.Readiness({'b/r/mesh/1:0':'1', 'b/r/mesh/2:0':'2'}, lambda: now[0])
        self.assertIsNone(tracker.check(True, None, 1))
        tracker.record('b/r/mesh/1:0', 200, json.dumps({'fragments':['1:0:a', '1:0:b']}).encode())
        tracker.record('b/r/mesh/1:0:a', 200, b'')
        tracker.record('b/r/mesh/2:0', 404, b'')
        now[0] = 2
        self.assertIsNone(tracker.check(True, None, 1))
        tracker.record('b/r/mesh/1:0:b', 200, b'')
        now[0] = 4
        self.assertEqual(tracker.check(True, None, 1), ['2'])
        self.assertIsNone(tracker.check(False, None, 1))
    def test_errors_fail(self):
        for status in (403, 500):
            tracker = shot.Readiness({'m/1:0':'1'})
            tracker.record('m/1:0', status, b'')
            with self.assertRaises(ValueError): tracker.check(True, None, 0)
        with self.assertRaises(ValueError): shot.Readiness({}).check(True, 'bad source', 0)

    def test_inflight_request_blocks_quiet(self):
        now = [0]
        tracker = shot.Readiness({'m/1:0':'1'}, lambda: now[0])
        tracker.record('m/1:0', 404, b'')
        tracker.begin()
        now[0] = 20
        self.assertIsNone(tracker.check(True, None, 3))
        tracker.end('m/info', 200, b'')
        now[0] = 24
        self.assertEqual(tracker.check(True, None, 3), ['1'])

    def test_capture_timeout_and_errors_with_fake_clock(self):
        state = {'layers':[{'name':'seg', 'type':'segmentation', 'segments':['1']}]}
        for scenario in ('no_request', 'partial', 'server', 'unexpected', 'layer_error'):
            now = [0.0]
            tracker = shot.Readiness({'m/1:0':'1'}, lambda: now[0])
            if scenario == 'partial':
                tracker.record('m/1:0', 200, b'{"fragments":["1:0:a"]}')
            elif scenario in ('server', 'unexpected'):
                tracker.record('m/1:0', 500 if scenario == 'server' else 403, b'')
            browser = object.__new__(shot.Browser)
            browser.command = mock.AsyncMock(return_value={})
            browser.evaluate = mock.AsyncMock(side_effect=lambda expr: True if expr.startswith('location.href') else {'ready':True, 'error':'bad layer' if scenario == 'layer_error' else ''})
            async def advance(seconds): now[0] += seconds
            error = TimeoutError if scenario in ('no_request', 'partial') else ValueError
            with self.subTest(scenario=scenario), self.assertRaises(error):
                asyncio.run(browser.capture(state, 'https://example.test', tracker, 1, 0, clock=lambda: now[0], sleep=advance))
            self.assertFalse(any(c.args[0] == 'Page.captureScreenshot' for c in browser.command.await_args_list))

    def test_auth_prompt_prevents_capture_even_after_readiness(self):
        state = {'layers': [{'name': 'seg', 'type': 'segmentation', 'segments': ['1']}]}
        for message in ('ngauth server requires authentication', 'LOGIN REQUIRED'):
            for phase in ('readiness', 'after_layout'):
                now = [0.0]
                tracker = shot.Readiness({'m/1:0': '1'}, lambda: now[0])
                tracker.record('m/1:0', 404, b'')
                browser = object.__new__(shot.Browser)
                browser.command = mock.AsyncMock(return_value={})
                ready = {'ready': True, 'message': ''}
                prompt = {'ready': True, 'message': message}
                browser.evaluate = mock.AsyncMock(side_effect=[True, prompt] if phase == 'readiness' else [True, ready, None, prompt])
                async def advance(seconds): now[0] += seconds
                with self.subTest(message=message, phase=phase), self.assertRaisesRegex(ValueError, 'authentication'):
                    asyncio.run(browser.capture(state, 'https://example.test', tracker, 2, 0, clock=lambda: now[0], sleep=advance))
                self.assertFalse(any(c.args[0] == 'Page.captureScreenshot' for c in browser.command.await_args_list))

    def test_overlapping_views_get_a_fresh_document(self):
        browser = object.__new__(shot.Browser)
        now = [0.0]
        navigations = []
        cached = set()
        active = [None]
        blank_ready = [False]
        async def command(method, **params):
            if method == 'Page.navigate':
                url = params['url']
                navigations.append(url)
                if url == 'about:blank':
                    blank_ready[0] = False
                else:
                    self.assertTrue(blank_ready[0], 'viewer navigated before blank document committed')
                    state = json.loads(urllib.parse.unquote(url.split('#!', 1)[1]))
                    for segment in state['layers'][0]['segments']:
                        if segment not in cached:
                            active[0].record(f'm/{segment}:0', 404, b'')
                            cached.add(segment)
            return {'data': ''} if method == 'Page.captureScreenshot' else {}
        async def evaluate(expression):
            if expression.startswith('location.href'):
                # First poll models navigation still in flight; the second
                # commits a fresh document and clears the viewer's cache.
                if not blank_ready[0]:
                    blank_ready[0] = True
                    cached.clear()
                    return False
                return True
            return None if expression.startswith('new Promise') else {'ready': True}
        async def advance(seconds): now[0] += seconds
        browser.command = command
        browser.evaluate = evaluate
        async def run():
            for segments in (['1', '2'], ['1']):
                active[0] = shot.Readiness({f'm/{segment}:0': segment for segment in segments}, lambda: now[0])
                state = {'layers': [{'name': 'seg', 'type': 'segmentation', 'segments': segments}]}
                await browser.capture(state, 'https://example.test', active[0], 2, 0, clock=lambda: now[0], sleep=advance)
        with mock.patch.object(shot, 'encode_image', return_value=b'image'):
            asyncio.run(run())
        self.assertEqual(len(navigations), 4)
        self.assertEqual(navigations[::2], ['about:blank', 'about:blank'])
        self.assertTrue(all(url.startswith('https://example.test/#!') for url in navigations[1::2]))


class ImageAndGuardTests(unittest.TestCase):
    def test_blank_guard(self):
        image = Image.new('RGB', (256, 256), 'black'); output = io.BytesIO(); image.save(output, 'PNG')
        with self.assertRaises(ValueError): shot.encode_image(output.getvalue())
        for x in range(20):
            for y in range(20): image.putpixel((x, y), (255,255,255))
        output = io.BytesIO(); image.save(output, 'PNG')
        self.assertTrue(shot.encode_image(output.getvalue()))
    def test_slurm_guard_and_default_base(self):
        with mock.patch.dict(os.environ, {}, clear=True), self.assertRaises(SystemExit): shot.parse_args(['--glance','x'])
        with mock.patch.dict(os.environ, {'SLURM_JOB_ID':'1'}, clear=True):
            self.assertEqual(shot.parse_args(['--glance','x']).base, shot.DEFAULT_BASE)
        with mock.patch.dict(os.environ, {'SLURM_JOB_ID':'1'}, clear=True), self.assertRaises(SystemExit): shot.parse_args(['--glance','x', '--dry-run', '--out','/tmp/unsafe'])


class OrchestrationTests(unittest.TestCase):
    def test_dry_run_previews_without_writes_and_failed_capture_is_not_uploaded(self):
        args = SimpleNamespace(base='http://127.0.0.1:3199', all_reviewed=False, glance=['key'], dry_run=True, skip_existing=False, out=str(shot.SCRATCH / 'preview'), viewer='https://example.test', wait=1, quiet=0)
        state = {'dimensions': {'z': [1e-9, 'm'], 'y': [1e-9, 'm'], 'x': [1e-9, 'm']}, 'position': [0, 0, 0], 'layers': [{'type':'segmentation', 'name':'seg', 'segments':['1'], 'source':'gs+ngauth+https://host/bucket/root'}]}
        view = {'id':'class:a', 'name':'A', 'state':state, 'hash':'hash', 'inputs':'inputs'}
        data = {'glance_state': state, 'views': [view], 'report_updated_at':1, 'review_updated_at':2, 'glance_updated_at':3}
        report = {'segmentation':'seg', 'total_voxels':1, 'classes':[]}
        calls = []
        def request(_opener, _base, path, method='GET', body=None):
            calls.append((path, method))
            return report if path.endswith('/report') else data
        class Proxy:
            port = 1234
            secret = 'token'
            tracker = None
            def get(self, root, suffix): return {'scales':[{'size':[1,1,1], 'resolution':[1,1,1]}]}
        class Browser:
            async def capture(self, *args): raise TimeoutError('partial mesh')
        with mock.patch.object(shot, 'api', return_value={'entries':[{'glance':{'key':'key'}}]}), mock.patch.object(shot, 'request_json', side_effect=request), mock.patch.object(shot, 'mesh_expectations', return_value={'bucket/root/mesh/1:0':'1'}), mock.patch.object(shot, 'write_preview'):
            failures = asyncio.run(shot.shoot(args, None, Browser(), Proxy()))
        self.assertEqual(failures, ['key/class:a'])
        self.assertIn(('/api/glances/key/views/preview', 'POST'), calls)
        self.assertFalse(any(method == 'PUT' for _, method in calls))

        # A failed capture in upload mode may update the frame but never uploads a shot.
        args.dry_run = False
        calls.clear()
        with mock.patch.object(shot, 'api', return_value={'entries':[{'glance':{'key':'key'}}]}), mock.patch.object(shot, 'request_json', side_effect=request), mock.patch.object(shot, 'mesh_expectations', return_value={'bucket/root/mesh/1:0':'1'}):
            failures = asyncio.run(shot.shoot(args, None, Browser(), Proxy()))
        self.assertEqual(failures, ['key/class:a'])
        self.assertIn(('/api/glances/key/views/frame', 'PUT'), calls)
        self.assertFalse(any(path.endswith('/shot') for path, _ in calls))


if __name__ == '__main__': unittest.main()
