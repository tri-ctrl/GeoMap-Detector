"""Exercise the actual SeaweedFS S3 API; no object-storage emulation."""
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from uuid import uuid4

import httpx
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / 'services/file-storage'), str(ROOT / 'scripts')]
from storage_api.app import create_app
from seaweed_storage import environment, s3


@unittest.skipUnless(os.environ.get('FILES_TEST_ENV'), 'Set FILES_TEST_ENV to a dedicated SeaweedFS configuration')
class StorageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.values = environment(os.environ['FILES_TEST_ENV'])
        cls.storage = s3(cls.values)
        cls.bucket = cls.values['S3_BUCKET']

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.database = Path(self.directory.name) / 'catalog.sqlite3'
        self.ids = []
        self.token = 'test-' + uuid4().hex
        self.app = self.make_app()
        self.client = TestClient(self.app, headers={'Authorization': 'Bearer ' + self.token})

    def make_app(self):
        return create_app(database=self.database, token=self.token, storage=self.storage, signer=self.storage, bucket=self.bucket, origins=['https://tri-ctrl.github.io'])

    def tearDown(self):
        for id in self.ids:
            for prefix in (f'uploads/{id}/', f'processed/{id}/', f'staging/{id}/'):
                for page in self.storage.get_paginator('list_objects_v2').paginate(Bucket=self.bucket, Prefix=prefix):
                    objects = [{'Key': o['Key']} for o in page.get('Contents', [])]
                    if objects:
                        self.storage.delete_objects(Bucket=self.bucket, Delete={'Objects': objects})
        self.client.close()
        self.directory.cleanup()

    def put(self, url, data, media_type='application/geo+json'):
        response = httpx.put(url, content=data, headers={'Content-Type': media_type}, trust_env=False)
        self.assertEqual(response.status_code, 200, response.text[:100])

    def source(self):
        id = str(uuid4())
        self.ids.append(id)
        data = b'{"type":"FeatureCollection","features":[]}'
        body = {'id': id, 'name': 'source.geojson', 'size': len(data), 'media_type': 'application/geo+json'}
        response = self.client.post('/api/uploads', json=body)
        self.assertEqual(response.status_code, 201, response.text)
        row = response.json()
        self.assertNotIn('_staged', row)
        self.put(row['upload_url'], data)
        completed = self.client.post(f'/api/uploads/{id}/source-complete')
        self.assertEqual(completed.status_code, 200, completed.text)
        self.assertEqual(completed.json()['status'], 'processing')
        return id, data, row['upload_url'], body

    def plan(self, id, data=b'{"type":"FeatureCollection","features":[]}', attempt=1):
        layer = {'name': 'output', 'kind': 'vector', 'bbox': [10, 20, 11, 21], 'feature_count': 0,
                 'artifacts': [{'role': 'data', 'size': len(data), 'media_type': 'application/geo+json'}]}
        body = {'attempt': attempt, 'layers': [layer]}
        response = self.client.post(f'/api/uploads/{id}/artifacts', json=body)
        self.assertEqual(response.status_code, 200, response.text)
        url = response.json()['uploads'][0]['url']
        self.put(url, data)
        return body, url

    def test_access_token_and_cors(self):
        anonymous = TestClient(self.app)
        self.assertEqual(anonymous.get('/api/directories').status_code, 401)
        self.assertEqual(anonymous.post('/api/uploads', json={}).status_code, 401)
        self.assertTrue(anonymous.get('/api/ingestion/health').json()['ok'])
        response = anonymous.options('/api/directories', headers={'Origin': 'https://tri-ctrl.github.io', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'Authorization'})
        self.assertEqual(response.headers['access-control-allow-origin'], 'https://tri-ctrl.github.io')
        response = anonymous.options('/api/directories', headers={'Origin': 'https://untrusted.example', 'Access-Control-Request-Method': 'GET'})
        self.assertNotIn('access-control-allow-origin', response.headers)
        anonymous.close()

    def test_original_and_artifacts_are_sealed_from_upload_url_replay(self):
        id, original, original_url, body = self.source()
        self.assertEqual(self.client.post('/api/uploads', json=body).json()['status'], 'processing')
        _, output_url = self.plan(id)
        path = f'/api/uploads/{id}'
        result = self.client.post(path + '/complete', json={'attempt': 1})
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(result.json()['status'], 'completed')
        self.assertEqual(self.client.post(path + '/complete', json={'attempt': 1}).json(), result.json())
        self.put(original_url, b'x' * len(original))
        self.put(output_url, b'y' * len(original))
        for endpoint in ('source', 'files/layer-0/data'):
            signed = self.client.get(path + '/' + endpoint).json()
            self.assertEqual(httpx.get(signed['url'], trust_env=False).content, original)

    def test_anonymous_clients_cannot_read_or_write_storage_objects(self):
        id, _, upload_url, _ = self.source()
        original = self.client.get(f'/api/uploads/{id}/source').json()['url'].split('?', 1)[0]
        self.assertEqual(httpx.get(original, trust_env=False).status_code, 403)
        self.assertEqual(httpx.put(upload_url.split('?', 1)[0], content=b'unauthorized', trust_env=False).status_code, 403)

    def test_failed_attempt_cannot_publish_over_retry(self):
        id, original, _, _ = self.source()
        path = f'/api/uploads/{id}'
        self.plan(id)
        self.client.post(path + '/fail', json={'attempt': 1, 'error': 'stopped'})
        self.assertEqual(self.client.post(path + '/retry').json()['attempt'], 2)
        self.assertEqual(self.client.post(path + '/complete', json={'attempt': 1}).status_code, 409)
        self.client.post(path + '/fail', json={'attempt': 1, 'error': 'stale'})
        self.assertEqual(self.client.get(path).json()['status'], 'processing')
        self.plan(id, attempt=2)
        self.assertEqual(self.client.post(path + '/complete', json={'attempt': 2}).json()['status'], 'completed')
        signed = self.client.get(path + '/source').json()
        self.assertEqual(httpx.get(signed['url'], trust_env=False).content, original)

    def test_invalid_size_cannot_complete_original(self):
        id = str(uuid4())
        self.ids.append(id)
        result = self.client.post('/api/uploads', json={'id': id, 'name': 'data.csv', 'size': 10, 'media_type': 'text/csv'}).json()
        # Write with privileged SDK to simulate corrupt storage; signed URLs bind size.
        key = result['upload_url'].split('?', 1)[0].split('/' + self.bucket + '/', 1)[1]
        self.storage.put_object(Bucket=self.bucket, Key=key, Body=b'bad', ContentType='text/csv')
        self.assertEqual(self.client.post(f'/api/uploads/{id}/source-complete').status_code, 409)
        self.assertEqual(self.client.get(f'/api/uploads/{id}').json()['status'], 'uploading')

    def test_manifest_limits_and_fixed_attempt_plan(self):
        id, _, _, _ = self.source()
        body, _ = self.plan(id)
        body['layers'][0]['name'] = 'changed'
        self.assertEqual(self.client.post(f'/api/uploads/{id}/artifacts', json=body).status_code, 409)
        body['layers'][0]['bbox'] = [400, 0, 500, 1]
        self.assertEqual(self.client.post(f'/api/uploads/{id}/artifacts', json=body).status_code, 422)
        huge = {'name': 'data', 'kind': 'package', 'artifacts': [{'role': 'data', 'size': 128 * 1048576, 'media_type': 'application/octet-stream'}]}
        self.assertEqual(self.client.post(f'/api/uploads/{id}/artifacts', json={'attempt': 1, 'layers': [huge] * 3}).status_code, 413)

    def test_catalog_restart_and_file_deletion_preserve_other_files(self):
        id, _, _, _ = self.source()
        other, _, _, _ = self.source()
        self.plan(id)
        self.client.post(f'/api/uploads/{id}/complete', json={'attempt': 1})
        restored = TestClient(self.make_app(), headers={'Authorization': 'Bearer ' + self.token})
        self.assertEqual(restored.get(f'/api/uploads/{id}').json()['status'], 'completed')
        self.assertEqual(restored.delete(f'/api/uploads/{id}').status_code, 200)
        self.assertEqual(restored.get(f'/api/uploads/{id}').status_code, 404)
        self.assertEqual(restored.get(f'/api/uploads/{other}').status_code, 200)
        for prefix in (f'uploads/{id}/', f'processed/{id}/', f'staging/{id}/'):
            self.assertFalse(self.storage.list_objects_v2(Bucket=self.bucket, Prefix=prefix).get('Contents'))
        restored.close()

    def test_directory_validation_move_and_duplicate_names(self):
        id = str(uuid4())
        body = {'id': id, 'name': 'Shared'}
        self.assertEqual(self.client.post('/api/directories', json=body).status_code, 201)
        self.assertEqual(self.client.post('/api/directories', json=body).status_code, 201)
        self.assertEqual(self.client.post('/api/directories', json={'id': str(uuid4()), 'name': 'shared'}).status_code, 409)
        self.assertEqual(self.client.post('/api/directories', json={'id': str(uuid4()), 'name': '../escape'}).status_code, 422)
        upload, _, _, _ = self.source()
        self.assertEqual(self.client.patch(f'/api/uploads/{upload}/directory', json={'folder_id': id}).status_code, 200)
        self.assertEqual(len(self.client.get('/api/uploads?folder=' + id).json()['items']), 1)
        self.assertEqual(self.client.patch(f'/api/uploads/{upload}/directory', json={'folder_id': str(uuid4())}).status_code, 404)


if __name__ == '__main__':
    unittest.main()
