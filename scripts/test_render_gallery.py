import json
import concurrent.futures
import struct
from pathlib import Path
import unittest
from unittest import mock

import numpy as np
from PIL import Image

from scripts import render_gallery as gallery


class RenderGalleryTest(unittest.TestCase):
    def test_fragment_decoding_and_bad_face(self):
        vertices = np.array([[1, 2, 3], [4, 5, 6], [7, 8, 9]], dtype='<f4')
        faces = np.array([[0, 1, 2]], dtype='<u4')
        raw = struct.pack('<I', 3) + vertices.tobytes() + faces.tobytes()
        actual_vertices, actual_faces = gallery.decode_fragment(raw)
        np.testing.assert_array_equal(actual_vertices, vertices)
        np.testing.assert_array_equal(actual_faces, faces)
        with self.assertRaises(ValueError):
            gallery.decode_fragment(raw[:-1])
        with self.assertRaises(ValueError):
            gallery.decode_fragment(raw[:-4] + struct.pack('<I', 8))

    def test_order_and_layout(self):
        entry = {'segments': [{'id': '10', 'voxels': None}, {'id': '2', 'voxels': 8}, {'id': '1', 'voxels': 8}], 'segment_ids': ['3']}
        self.assertEqual([x['id'] for x in gallery.ordered_segments(entry, 4)], ['1', '2', '3', '10'])
        self.assertEqual([gallery.layout(n, 256) for n in (1, 5, 6, 50)], [(1280, 256), (1280, 256), (1280, 512), (1280, 2560)])

    def test_layer_sources_and_colors(self):
        state = {'layers': [{'type': 'segmentation', 'name': 'proofread', 'source': 'gs+ngauth+https://auth.example/bucket/seg/|neuroglancer-precomputed:'}]}
        self.assertEqual(gallery.layer_root(state, 'proofread'), 'gs://bucket/seg')
        state['layers'][0]['source'] = [{'url': 'precomputed://gs+ngauth+https://auth.example/bucket/seg/|neuroglancer-precomputed:'}]
        self.assertEqual(gallery.layer_root(state, 'proofread'), 'gs://bucket/seg')
        self.assertEqual(gallery.class_color(5, 7), '#9085e9')
        self.assertEqual(gallery.class_color(7, 9), '#6f818d')

    def test_quality(self):
        fixture = json.loads((Path(__file__).parents[1] / 'tests/fixtures/gallery/quality.json').read_text())
        for case in fixture['cases']:
            self.assertEqual(gallery.quality(fixture['review'], case['segment'], case['class_id'], case['label']), case['expected'])

    def test_decimation_and_raster(self):
        vertices = np.array([[0, 0, 0], [1000, 0, 0], [0, 1000, 0]], dtype='f4')
        faces = np.array([[0, 1, 2]], dtype='u4')
        v, f = gallery.decimate(vertices, faces, 128)
        image, scale = gallery.rasterize(v, f, 128, '#3987e5')
        self.assertGreater(np.count_nonzero(np.asarray(image)[:, :, 3]), 0)
        self.assertGreater(scale, 0)

    def test_decimation_keeps_closed_mesh_closed_under_budget(self):
        # Six tessellated cube sides share their edge and corner vertices.
        # The initial 43,200 triangles exceed the renderer's face budget.
        size = 60
        vertices = []
        indices = {}
        faces = []

        def index(point):
            if point not in indices:
                indices[point] = len(vertices)
                vertices.append(point)
            return indices[point]

        for axis in range(3):
            for side in (0, size):
                for i in range(size):
                    for j in range(size):
                        def point(u, v):
                            coords = [u, v]
                            coords.insert(axis, side)
                            return index(tuple(coords))
                        a, b, c, d = point(i, j), point(i + 1, j), point(i + 1, j + 1), point(i, j + 1)
                        faces.extend(((a, b, c), (a, c, d)))

        _, reduced = gallery.decimate(np.asarray(vertices, dtype='f4'), np.asarray(faces, dtype='u4'), 512)
        self.assertGreater(len(reduced), 0)
        self.assertLessEqual(len(reduced), 30000)
        edges = np.sort(np.concatenate((reduced[:, [0, 1]], reduced[:, [1, 2]], reduced[:, [2, 0]])), axis=1)
        _, incidence = np.unique(edges, axis=0, return_counts=True)
        self.assertTrue(np.all(incidence == 2), 'decimation left a boundary or non-manifold edge')

    def test_gcloud_credentials_fallback(self):
        from google.auth.exceptions import DefaultCredentialsError
        from google.cloud import storage
        client = mock.Mock()
        client.bucket.return_value.blob.return_value.download_as_bytes.return_value = b'data'
        gallery._storage_client = None
        with mock.patch.object(storage, 'Client', side_effect=[DefaultCredentialsError('no ADC'), client]) as make_client, mock.patch.object(gallery.subprocess, 'run') as run:
            run.return_value.stdout = 'synthetic-token\n'
            self.assertEqual(gallery.read_gcs('gs://bucket/path'), b'data')
            credentials = make_client.call_args.kwargs['credentials']
            credentials.refresh(None)
            self.assertEqual(credentials.token, 'synthetic-token')
            run.assert_called_once()
        gallery._storage_client = None

    def test_synthetic_gallery_from_legacy_mesh(self):
        vertices = np.array([[0, 0, 0], [1000, 0, 0], [0, 1000, 0]], dtype='<f4')
        faces = np.array([[0, 1, 2]], dtype='<u4')
        fragment = struct.pack('<I', 3) + vertices.tobytes() + faces.tobytes()
        objects = {
            'gs://bucket/seg/info': json.dumps({'mesh': 'mesh'}).encode(),
            'gs://bucket/seg/mesh/1:0': json.dumps({'fragments': ['f']}).encode(),
            'gs://bucket/seg/mesh/f': fragment,
        }
        entry = {'report_updated_at': 1, 'review_updated_at': 2, 'glance': {'state': {'layers': [{'type': 'segmentation', 'name': 'seg', 'source': 'gs://bucket/seg'}]}}}
        report = {'segmentation': 'seg', 'total_voxels': 100, 'classes': [{'id': 'axon', 'label': 'Axon', 'voxels': 100, 'segments': [{'id': '1', 'voxels': 100}], 'segment_ids': ['1']}]}
        with mock.patch.object(gallery, 'read_gcs', side_effect=lambda uri: objects.get(uri)), mock.patch.object(gallery.concurrent.futures, 'ProcessPoolExecutor', concurrent.futures.ThreadPoolExecutor):
            manifest, sheets = gallery.build_gallery(entry, report, {'cell_review': {}}, 50, 128, 1)
        self.assertEqual(manifest['classes'][0]['objects'], 1)
        self.assertTrue(manifest['classes'][0]['tiles'][0]['mesh'])
        self.assertGreater(manifest['classes'][0]['tiles'][0]['um_per_px'], 0)
        self.assertEqual(manifest['source'], {'report_updated_at': 1, 'review_updated_at': 2})
        gallery.check_manifest(manifest, sheets)

    def test_size_ladder_and_manifest(self):
        image = Image.new('RGBA', (640, 128), (1, 2, 3, 255))
        sheets = gallery.encode_sheets({'axon': image})
        cls = {'id': 'axon', 'label': 'Axon', 'objects': 1, 'voxels': 10, 'volume_um3': 1, 'tiles_rendered': 1, 'rows': 1, 'tiles': [{'id': '1', 'index': 0, 'voxels': 10, 'volume_um3': 1, 'length_um': None, 'quality': 'unknown', 'centroid_um': None, 'um_per_px': .1, 'mesh': True}]}
        manifest = {'version': 1, 'generated_at': '2026-01-01T00:00:00Z', 'renderer': {'name': 'test', 'version': '1', 'view': 'fixed'}, 'segmentation': 'seg', 'columns': 5, 'tile_px': 128, 'source': {'report_updated_at': 1, 'review_updated_at': 2}, 'total_voxels': 10, 'total_objects': 1, 'classes': [cls]}
        gallery.check_manifest(manifest, sheets)
        cls['tiles'][0]['index'] = 1
        with self.assertRaises(ValueError):
            gallery.check_manifest(manifest, sheets)
        with mock.patch.object(gallery, 'MAX_SHEET', 1):
            with self.assertRaises(ValueError):
                gallery.encode_sheets({'axon': image})


if __name__ == '__main__':
    unittest.main()
