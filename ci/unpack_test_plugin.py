from pathlib import Path
import hashlib
import json
import sys
from package import extract, load_product, plugin_library_name

root = Path(__file__).resolve().parents[1]
platform = sys.argv[1]
product_id = load_product(root).id
destination = root / 'artifacts/test-vnc'
extract(root / 'artifacts/plugins' / f'{product_id}-vnc-{platform}.zip', destination)
metadata = json.loads((destination / 'plugin.json').read_text(encoding='utf-8'))
library = destination / plugin_library_name(product_id, 'vnc', platform)
if (metadata.get('product_id'), metadata.get('id'), metadata.get('platform'), metadata.get('library')) != (
        product_id, 'vnc', platform, library.name):
    raise ValueError('Unexpected VNC test plugin metadata')
if hashlib.sha256(library.read_bytes()).hexdigest() != metadata['sha256']:
    raise ValueError('Unexpected VNC test plugin checksum')
print(library)
