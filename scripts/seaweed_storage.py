"""Pinned native SeaweedFS and shared-storage API, without Docker."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import secrets
import shlex
import signal
import socket
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
VERSION = '4.55'
ARCHIVES = {
    ('Darwin', 'arm64'): ('darwin_arm64.tar.gz', 'f2cc8368d4dc50265390803efd70e6ba77c242962902bd81a5e9520f0d262eca'),
    ('Linux', 'x86_64'): ('linux_amd64.tar.gz', 'f156c609eeaf9e5fcfeea33fd70411222005f83760aa95893c9d58eff006b45c'),
    ('Linux', 'aarch64'): ('linux_arm64.tar.gz', 'ced87c09a2a5e87c7c94fd25e36c421670b97fded064026738a69f13ee8c7b96'),
}


def install():
    name, expected = ARCHIVES[(platform.system(), platform.machine())]
    target = ROOT / '.runtime/seaweedfs'
    target.mkdir(parents=True, exist_ok=True)
    archive = target / name
    if not archive.exists() or hashlib.sha256(archive.read_bytes()).hexdigest() != expected:
        with urllib.request.urlopen(f'https://github.com/seaweedfs/seaweedfs/releases/download/{VERSION}/{name}', timeout=120) as response:
            with archive.open('wb') as output:
                while chunk := response.read(1048576):
                    output.write(chunk)
    if hashlib.sha256(archive.read_bytes()).hexdigest() != expected:
        raise ValueError('SeaweedFS archive SHA-256 differs from the pinned release')
    with tarfile.open(archive) as package:
        member = next(m for m in package.getmembers() if m.isfile() and Path(m.name).name == 'weed')
        binary = target / 'weed'
        binary.write_bytes(package.extractfile(member).read())
        binary.chmod(0o755)
    print(f'Installed verified SeaweedFS {VERSION}: {binary}')


def init(path):
    values = {
        'SEAWEED_BINARY': str(ROOT / '.runtime/seaweedfs/weed'),
        'SEAWEED_DATA': str(ROOT / '.runtime/seaweedfs/data'),
        'FILES_DATABASE': str(ROOT / '.runtime/file-storage/catalog.sqlite3'),
        'FILES_API_TOKEN': secrets.token_hex(32),
        'FILES_API_PORT': '8128',
        'S3_ENDPOINT': 'http://127.0.0.1:18333',
        'S3_PUBLIC_ENDPOINT': 'http://127.0.0.1:18333',
        'S3_ACCESS_KEY': 'geomap-' + secrets.token_hex(8),
        'S3_SECRET_KEY': secrets.token_hex(32),
        'S3_BUCKET': 'geomap-files',
        'UPLOAD_CORS_ORIGIN': 'https://tri-ctrl.github.io,http://127.0.0.1:8127',
    }
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, 'w') as output:
        output.write('\n'.join(f'{k}={shlex.quote(v)}' for k, v in values.items()) + '\n')
    print(f'Created {path} with generated credentials; existing configuration is never overwritten.')


def environment(path):
    values = dict(os.environ)
    for line in Path(path).read_text().splitlines():
        line = line.strip()
        if line and not line.startswith('#'):
            key, value = line.split('=', 1)
            parsed = shlex.split(value, comments=True)
            values[key.strip()] = parsed[0] if parsed else ''
    values['PYTHONPATH'] = str(ROOT / 'services/file-storage')
    return values


def s3(values):
    import boto3
    from botocore.config import Config
    return boto3.client('s3', endpoint_url=values['S3_ENDPOINT'], region_name='us-east-1',
        aws_access_key_id=values['S3_ACCESS_KEY'], aws_secret_access_key=values['S3_SECRET_KEY'],
        config=Config(signature_version='s3v4', connect_timeout=2, read_timeout=5, retries={'max_attempts': 0}, s3={'addressing_style': 'path'}))


def bootstrap(values):
    from botocore.exceptions import BotoCoreError, ClientError
    client, bucket = s3(values), values['S3_BUCKET']
    deadline = time.monotonic() + 90
    while True:
        try:
            client.head_bucket(Bucket=bucket)
            break
        except ClientError as error:
            if error.response['Error']['Code'] in ('404', 'NoSuchBucket', 'NotFound'):
                client.create_bucket(Bucket=bucket)
                break
            if time.monotonic() >= deadline:
                raise
        except BotoCoreError:
            if time.monotonic() >= deadline:
                raise
        time.sleep(.5)
    client.put_bucket_cors(Bucket=bucket, CORSConfiguration={'CORSRules': [{
        'AllowedOrigins': [s.strip() for s in values['UPLOAD_CORS_ORIGIN'].split(',')],
        'AllowedMethods': ['GET', 'HEAD', 'PUT'], 'AllowedHeaders': ['*'],
        'ExposeHeaders': ['ETag', 'Content-Length', 'Content-Type'], 'MaxAgeSeconds': 300,
    }]})
    client.put_bucket_lifecycle_configuration(Bucket=bucket, LifecycleConfiguration={'Rules': [{
        'ID': 'expire-staged-uploads', 'Status': 'Enabled', 'Filter': {'Prefix': 'staging/'}, 'Expiration': {'Days': 1},
    }]})


def weed_command(values):
    ports = service_ports(values)
    return [values['SEAWEED_BINARY'], 'mini', '-dir=' + values['SEAWEED_DATA'], '-ip=127.0.0.1', '-ip.bind=127.0.0.1',
        *[f'-{name}.port={port}' for name, port in ports.items()],
        '-s3.port.iceberg=0', '-s3.port.lance=0', '-webdav=false', '-admin.ui=false',
        '-s3.externalUrl=' + values['S3_PUBLIC_ENDPOINT']]


def service_ports(values):
    return {'master': int(values.get('SEAWEED_MASTER_PORT', '19333')), 'volume': int(values.get('SEAWEED_VOLUME_PORT', '19340')),
        'filer': int(values.get('SEAWEED_FILER_PORT', '18888')), 's3': urlsplit(values['S3_ENDPOINT']).port or 18333}


def run(values, mode):
    if mode == 'weed':
        Path(values['SEAWEED_DATA']).mkdir(parents=True, exist_ok=True)
        values.update(AWS_ACCESS_KEY_ID=values['S3_ACCESS_KEY'], AWS_SECRET_ACCESS_KEY=values['S3_SECRET_KEY'])
        command = weed_command(values)
        os.execvpe(command[0], command, values)
    if mode == 'api':
        bootstrap(values)
        command = [sys.executable, '-m', 'uvicorn', 'storage_api.app:create_app', '--factory',
            '--host', '127.0.0.1', '--port', values.get('FILES_API_PORT', '8128'), '--no-access-log']
        os.chdir(ROOT)
        os.execvpe(command[0], command, values)


def start(values, env_file):
    # Probe all listeners, including derived gRPC ports, before starting owned children.
    sockets = []
    try:
        ports = list(service_ports(values).values())
        for port in ports + [p + 10000 for p in ports] + [int(values.get('FILES_API_PORT', '8128'))]:
            probe = socket.socket()
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                probe.bind(('127.0.0.1', port))
            except OSError as error:
                probe.close()
                raise RuntimeError(f'Port {port} is already in use; choose different service ports') from error
            sockets.append(probe)
    finally:
        for probe in sockets:
            probe.close()
    children, stopping = [], False
    def stop(_signal=None, _frame=None):
        nonlocal stopping
        stopping = True
        for child in children:
            if child.poll() is None:
                child.terminate()
    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)
    try:
        for name in ('weed', 'api'):
            children.append(subprocess.Popen([sys.executable, str(Path(__file__).resolve()), '--env-file', str(env_file), name], env=values))
        while all(child.poll() is None for child in children):
            time.sleep(.5)
        return 0 if stopping else next((child.returncode for child in children if child.poll() is not None), 1)
    finally:
        stop()
        for child in children:
            try:
                child.wait(timeout=15)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--env-file', type=Path, default=ROOT / '.env.seaweedfs')
    parser.add_argument('command', choices=['install', 'init', 'start', 'weed', 'api', 'bootstrap'])
    args = parser.parse_args()
    if args.command == 'install':
        install()
        return 0
    if args.command == 'init':
        init(args.env_file)
        return 0
    values = environment(args.env_file)
    if args.command == 'bootstrap':
        bootstrap(values)
        return 0
    return start(values, args.env_file) if args.command == 'start' else run(values, args.command)


if __name__ == '__main__':
    sys.exit(main())
