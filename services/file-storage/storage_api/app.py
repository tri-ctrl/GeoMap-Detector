"""Authenticated catalog; binary transfers use short-lived S3 URLs exclusively."""
import hmac
import json
import os
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import quote
from uuid import UUID, uuid4

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

MAX_FILE = 128 * 1048576
MAX_ARTIFACTS = 256 * 1048576
KINDS = {'vector', 'raster', 'image', 'video', 'document', 'pointcloud', 'package'}
EXTENSIONS = json.loads((Path(__file__).resolve().parents[3] / 'frontend/file-formats.json').read_text())['extensions']


class Model(BaseModel):
    model_config = ConfigDict(extra='forbid', allow_inf_nan=False)


class Source(Model):
    id: UUID
    name: str = Field(min_length=1, max_length=255)
    size: int = Field(gt=0, le=MAX_FILE, strict=True)
    media_type: str = Field(default='application/octet-stream', max_length=100)
    folder_id: UUID | None = None

    @field_validator('name')
    @classmethod
    def filename(cls, value):
        if any(c in value for c in '/\\') or any(ord(c) < 32 for c in value) or not value.lower().endswith(tuple(EXTENSIONS)):
            raise ValueError('Unsupported filename or extension')
        return value


class Folder(Model):
    id: UUID
    name: str = Field(min_length=1, max_length=80)
    parent_id: UUID | None = None

    @field_validator('name')
    @classmethod
    def folder_name(cls, value):
        value = value.strip()
        if not value or value in ('.', '..') or any(c in value for c in '/\\') or any(ord(c) < 32 for c in value):
            raise ValueError('Invalid directory name')
        return value


class Move(Model):
    folder_id: UUID | None


class Artifact(Model):
    role: str = Field(pattern=r'^(data|preview)$')
    size: int = Field(gt=0, le=MAX_FILE, strict=True)
    media_type: str = Field(min_length=1, max_length=100)


class Layer(Model):
    name: str = Field(min_length=1, max_length=255)
    kind: str
    bbox: list[float] | None = Field(default=None, min_length=4, max_length=4)
    feature_count: int | None = Field(default=None, ge=0, le=100000)
    message: str | None = Field(default=None, max_length=1000)
    artifacts: list[Artifact] = Field(min_length=1, max_length=2)

    @field_validator('kind')
    @classmethod
    def kind_name(cls, value):
        if value not in KINDS:
            raise ValueError('Unsupported layer kind')
        return value

    @field_validator('bbox')
    @classmethod
    def bounds(cls, value):
        if value is not None and not (-180 <= value[0] <= value[2] <= 180 and -90 <= value[1] <= value[3] <= 90):
            raise ValueError('Invalid geographic bounds')
        return value

    @field_validator('artifacts')
    @classmethod
    def roles(cls, values):
        if len({a.role for a in values}) != len(values) or not any(a.role == 'data' for a in values):
            raise ValueError('Layer needs unique artifact roles including data')
        return values


class Plan(Model):
    attempt: int = Field(ge=1, strict=True)
    layers: list[Layer] = Field(min_length=1, max_length=20)


class Attempt(Model):
    attempt: int = Field(ge=1, strict=True)


class Failure(Attempt):
    error: str = Field(max_length=1000)


def create_app(*, database=None, token=None, storage=None, signer=None, bucket=None, origins=None):
    token = token or os.environ.get('FILES_API_TOKEN', '')
    if len(token) < 32:
        raise ValueError('Set FILES_API_TOKEN to a generated secret of at least 32 characters')
    database = Path(database or os.environ.get('FILES_DATABASE', '.runtime/file-storage/catalog.sqlite3')).resolve()
    database.parent.mkdir(parents=True, exist_ok=True)
    bucket = bucket or os.environ.get('S3_BUCKET', 'geomap-files')
    origins = origins or os.environ.get('UPLOAD_CORS_ORIGIN', 'https://tri-ctrl.github.io').split(',')

    def client(endpoint):
        return boto3.client('s3', endpoint_url=endpoint,
            aws_access_key_id=os.environ['S3_ACCESS_KEY'], aws_secret_access_key=os.environ['S3_SECRET_KEY'], region_name='us-east-1',
            config=Config(signature_version='s3v4', connect_timeout=5, read_timeout=60, retries={'max_attempts': 3}, s3={'addressing_style': 'path'}))

    storage = storage or client(os.environ['S3_ENDPOINT'])
    signer = signer or client(os.environ['S3_PUBLIC_ENDPOINT'])

    @contextmanager
    def catalog(write=False):
        conn = sqlite3.connect(database, timeout=60)
        conn.row_factory = sqlite3.Row
        try:
            if write:
                conn.execute('BEGIN IMMEDIATE')
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    with catalog() as conn:
        conn.execute('PRAGMA journal_mode=WAL')
        conn.executescript('''CREATE TABLE IF NOT EXISTS folders (id TEXT PRIMARY KEY, parent_id TEXT, name TEXT);
            CREATE UNIQUE INDEX IF NOT EXISTS sibling ON folders(coalesce(parent_id,''),lower(name));
            CREATE TABLE IF NOT EXISTS uploads (id TEXT PRIMARY KEY, payload TEXT NOT NULL);''')

    def auth(request: Request):
        if request.url.path != '/api/ingestion/health' and not hmac.compare_digest(request.headers.get('authorization', '').encode(), ('Bearer ' + token).encode()):
            raise HTTPException(401, 'Enter the shared storage access token')

    app = FastAPI(title='GeoMap shared file storage', dependencies=[Depends(auth)])
    app.add_middleware(CORSMiddleware, allow_origins=[s.strip() for s in origins],
        allow_methods=['GET', 'POST', 'PATCH', 'DELETE'], allow_headers=['Authorization', 'Content-Type'])

    @app.exception_handler(ClientError)
    @app.exception_handler(BotoCoreError)
    async def storage_error(_request, _error):
        return JSONResponse(status_code=503, content={'detail': 'Object storage is unavailable; retry the operation'})

    def public(item):
        return {k: v for k, v in item.items() if not k.startswith('_')}

    def save(conn, item):
        conn.execute('INSERT OR REPLACE INTO uploads VALUES (?,?)', (item['id'], json.dumps(item, allow_nan=False)))
        return public(item)

    def row(conn, id):
        record = conn.execute('SELECT payload FROM uploads WHERE id=?', (str(id),)).fetchone()
        if not record:
            raise HTTPException(404, 'File not found')
        return json.loads(record[0])

    def folder_exists(conn, id):
        if id is not None and not conn.execute('SELECT id FROM folders WHERE id=?', (str(id),)).fetchone():
            raise HTTPException(404, 'Directory not found')

    def check_attempt(item, attempt):
        if item['attempt'] != attempt or item['status'] != 'processing':
            raise HTTPException(409, 'This processing attempt is no longer current')

    def signed(key, size=None, media_type=None, filename=None):
        params = {'Bucket': bucket, 'Key': key}
        if size is not None:
            params.update(ContentLength=size, ContentType=media_type)
        elif filename:
            params['ResponseContentDisposition'] = "attachment; filename*=UTF-8''" + quote(filename, safe='')
        return signer.generate_presigned_url('put_object' if size is not None else 'get_object', Params=params, ExpiresIn=300)

    def promote(staged, target, size, media_type):
        head = storage.head_object(Bucket=bucket, Key=staged)
        if head['ContentLength'] != size or head['ContentType'] != media_type:
            raise HTTPException(409, 'Uploaded object does not match its declared size/type')
        # Completed bytes never retain a live presigned write URL.
        storage.copy_object(Bucket=bucket, Key=target, CopySource={'Bucket': bucket, 'Key': staged})

    @app.get('/api/ingestion/health')
    def health():
        storage.head_bucket(Bucket=bucket)
        return {'ok': True, 'mode': 'seaweedfs', 'processing': 'browser', 'max_upload_bytes': MAX_FILE, 'extensions': EXTENSIONS}

    @app.get('/api/directories')
    def directories():
        with catalog() as conn:
            return {'items': [dict(r) for r in conn.execute('SELECT * FROM folders ORDER BY lower(name)')]}

    @app.post('/api/directories', status_code=201)
    def create_folder(body: Folder):
        value = body.model_dump(mode='json')
        with catalog(True) as conn:
            old = conn.execute('SELECT * FROM folders WHERE id=?', (value['id'],)).fetchone()
            if old:
                if dict(old) != value:
                    raise HTTPException(409, 'Directory ID already exists')
                return value
            folder_exists(conn, body.parent_id)
            depth, ancestor = 1, value['parent_id']
            while ancestor:
                depth += 1
                if depth > 12:
                    raise HTTPException(409, 'Directory nesting exceeds 12 levels')
                ancestor = conn.execute('SELECT parent_id FROM folders WHERE id=?', (ancestor,)).fetchone()[0]
            if conn.execute('SELECT count(*) FROM folders').fetchone()[0] >= 1000:
                raise HTTPException(409, 'Directory limit reached')
            try:
                conn.execute('INSERT INTO folders VALUES (?,?,?)', (value['id'], value['parent_id'], value['name']))
            except sqlite3.IntegrityError as error:
                raise HTTPException(409, 'Directory already exists here') from error
        return value

    @app.get('/api/uploads')
    def listing(folder: str = 'root', q: str = '', limit: int = 25, offset: int = 0):
        if not 1 <= limit <= 100 or offset < 0 or len(q) > 255:
            raise HTTPException(422, 'Invalid catalog query')
        with catalog(True) as conn:
            items = [json.loads(r[0]) for r in conn.execute('SELECT payload FROM uploads')]
            for item in items:
                if item['status'] == 'processing' and item['_lease'] < time.time():
                    item.update(status='failed', error='Processing was interrupted. Retry using the saved original.')
                    save(conn, item)
            items = [public(i) for i in items if (i['folder_id'] or 'root') == folder and q.lower() in i['name'].lower()]
        return {'items': sorted(items, key=lambda i: i['created_at'], reverse=True)[offset:offset + limit]}

    @app.post('/api/uploads', status_code=201)
    def start(body: Source):
        item = body.model_dump(mode='json')
        with catalog(True) as conn:
            old = conn.execute('SELECT payload FROM uploads WHERE id=?', (item['id'],)).fetchone()
            if old:
                existing = json.loads(old[0])
                if any(existing[k] != item[k] for k in ('name', 'size', 'media_type', 'folder_id')):
                    raise HTTPException(409, 'Upload ID belongs to another file')
                item = existing
            else:
                folder_exists(conn, body.folder_id)
                if conn.execute('SELECT count(*) FROM uploads').fetchone()[0] >= 1000:
                    raise HTTPException(409, 'Catalog limit reached (1000 files)')
                item.update(status='uploading', attempt=1, error=None, processed_files=[], created_at=time.time(),
                    _source=f"uploads/{body.id}/source", _staged=f"staging/{body.id}/source/{uuid4()}", _lease=0)
                save(conn, item)
        result = public(item)
        if item['status'] == 'uploading':
            result['upload_url'] = signed(item['_staged'], item['size'], item['media_type'])
        return result

    @app.get('/api/uploads/{id}')
    def get(id: UUID):
        with catalog() as conn:
            return public(row(conn, id))

    @app.post('/api/uploads/{id}/source-complete')
    def source_complete(id: UUID):
        with catalog(True) as conn:
            item = row(conn, id)
            if item['status'] != 'uploading':
                return public(item)
            promote(item['_staged'], item['_source'], item['size'], item['media_type'])
            item.update(status='processing', _lease=time.time() + 600)
            return save(conn, item)

    @app.patch('/api/uploads/{id}/directory')
    def move(id: UUID, body: Move):
        with catalog(True) as conn:
            item = row(conn, id)
            folder_exists(conn, body.folder_id)
            item['folder_id'] = str(body.folder_id) if body.folder_id else None
            return save(conn, item)

    @app.get('/api/uploads/{id}/source')
    def source(id: UUID):
        with catalog() as conn:
            item = row(conn, id)
        if item['status'] == 'uploading':
            raise HTTPException(409, 'Original upload is not complete')
        return {'url': signed(item['_source'], filename=item['name']), 'size': item['size']}

    @app.post('/api/uploads/{id}/artifacts')
    def plan(id: UUID, body: Plan):
        layers = [l.model_dump(mode='json') for l in body.layers]
        if sum(a['size'] for layer in layers for a in layer['artifacts']) > MAX_ARTIFACTS:
            raise HTTPException(413, 'Processed artifacts exceed 256 MiB')
        with catalog(True) as conn:
            item = row(conn, id)
            check_attempt(item, body.attempt)
            if item.get('_plan') and item['_plan']['layers'] != layers:
                raise HTTPException(409, 'Artifact plan already exists for this attempt')
            if not item.get('_plan'):
                item['_plan'] = {'layers': layers, 'nonce': str(uuid4())}
                save(conn, item)
            uploads = []
            for i, layer in enumerate(layers):
                for j, artifact in enumerate(layer['artifacts']):
                    key = f"staging/{id}/{body.attempt}/{item['_plan']['nonce']}/{i}/{j}"
                    uploads.append({'layer': i, 'artifact': j, 'url': signed(key, artifact['size'], artifact['media_type'])})
            return {'uploads': uploads}

    @app.post('/api/uploads/{id}/complete')
    def complete(id: UUID, body: Attempt):
        with catalog(True) as conn:
            item = row(conn, id)
            if item['attempt'] == body.attempt and item['status'] in ('completed', 'stored'):
                return public(item)
            check_attempt(item, body.attempt)
            if not item.get('_plan'):
                raise HTTPException(409, 'No artifact plan')
            files = []
            for i, layer in enumerate(item['_plan']['layers']):
                layer = dict(layer, id=f'layer-{i}', artifacts=[dict(a) for a in layer['artifacts']])
                for j, artifact in enumerate(layer['artifacts']):
                    staged = f"staging/{id}/{body.attempt}/{item['_plan']['nonce']}/{i}/{j}"
                    artifact['key'] = f'processed/{id}/{body.attempt}/{i}/{j}'
                    promote(staged, artifact['key'], artifact['size'], artifact['media_type'])
                files.append(layer)
            item.update(status='completed' if any(f['bbox'] for f in files) else 'stored', processed_files=files, error=None)
            return save(conn, item)

    @app.post('/api/uploads/{id}/fail')
    def failed(id: UUID, body: Failure):
        with catalog(True) as conn:
            item = row(conn, id)
            if item['status'] == 'processing' and item['attempt'] == body.attempt:
                item.update(status='failed', error=body.error)
                save(conn, item)
            return public(item)

    @app.post('/api/uploads/{id}/retry')
    def retry(id: UUID):
        with catalog(True) as conn:
            item = row(conn, id)
            if item['status'] != 'failed':
                raise HTTPException(409, 'Only failed processing can be retried')
            item.update(status='processing', attempt=item['attempt'] + 1, error=None, processed_files=[], _lease=time.time() + 600)
            item.pop('_plan', None)
            return save(conn, item)

    @app.get('/api/uploads/{id}/files/{file_id}/{role}')
    def artifact(id: UUID, file_id: str, role: str):
        with catalog() as conn:
            item = row(conn, id)
        value = next((a for f in item['processed_files'] if f['id'] == file_id for a in f['artifacts'] if a['role'] == role), None)
        if not value:
            raise HTTPException(404, 'Artifact not found')
        return {'url': signed(value['key']), 'size': value['size'], 'media_type': value['media_type']}

    @app.delete('/api/uploads/{id}')
    def remove(id: UUID):
        with catalog(True) as conn:
            row(conn, id)
            for prefix in (f'uploads/{id}/', f'processed/{id}/', f'staging/{id}/'):
                for page in storage.get_paginator('list_objects_v2').paginate(Bucket=bucket, Prefix=prefix):
                    objects = [{'Key': o['Key']} for o in page.get('Contents', [])]
                    if objects:
                        result = storage.delete_objects(Bucket=bucket, Delete={'Objects': objects})
                        if result.get('Errors'):
                            raise HTTPException(503, 'Some objects could not be deleted; retry')
            conn.execute('DELETE FROM uploads WHERE id=?', (str(id),))
        return {'ok': True}

    return app
