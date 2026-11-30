"""Pass private test credentials to child processes without printing them."""
import argparse
import os
from pathlib import Path
import subprocess
from uuid import uuid4

from seaweed_storage import ROOT, environment


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--env-file', type=Path, default=ROOT / '.env.seaweedfs')
    parser.add_argument('--persistence-only', action='store_true')
    parser.add_argument('--layer-details', action='store_true')
    args = parser.parse_args()
    values = environment(args.env_file)
    marker = ROOT / '.runtime/file-storage/browser-test-folder'
    folder = marker.read_text() if args.persistence_only and marker.exists() else 'Browser GIS ' + uuid4().hex[:8]
    marker.parent.mkdir(parents=True, exist_ok=True)
    marker.write_text(folder)
    env = dict(os.environ, GMD_FILES_STORAGE_API='http://127.0.0.1:' + values.get('FILES_API_PORT', '8128'),
        GMD_FILES_S3_ORIGIN=values['S3_PUBLIC_ENDPOINT'], GMD_FILES_ACCESS_TOKEN=values['FILES_API_TOKEN'], GMD_FILES_TEST_FOLDER=folder)
    scripts = ['seaweed-persistence.cjs'] if args.persistence_only else ['browser-files.cjs', 'seaweed-persistence.cjs']
    for script in scripts:
        flags = ['--layer-details'] if args.layer_details and script == 'browser-files.cjs' else []
        subprocess.run(['node', str(ROOT / 'tests/browser' / script), *flags], env=env, check=True, cwd=ROOT)


if __name__ == '__main__':
    main()
