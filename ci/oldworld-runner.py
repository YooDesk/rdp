"""Cargo runner: execute ABI 1.0 tests with their real foreign filesystem."""
import os
from pathlib import Path
import subprocess
import sys

from package import load_product

product = load_product(Path(__file__).resolve().parents[1]).id.replace('-', '_')
prefixes = ('DESK_ENGINE_', product + '_ENGINE_', product + '_TEST_')

if sys.argv[1:2] == ['--inside']:
    root, workdir, *arguments = sys.argv[2:]
    environment = {
        'PATH': '/usr/bin:/bin', 'HOME': '/tmp', 'TMPDIR': '/tmp',
        'LANG': 'C.UTF-8', 'QEMU_LD_PREFIX': '/',
    }
    for key, value in os.environ.items():
        if key in ('RUST_BACKTRACE', 'RUST_LOG') or key.startswith(prefixes):
            environment[key] = value
    os.chroot(root)
    os.chdir(workdir)
    os.execve('/tmp/component-qemu', ['/tmp/component-qemu', *arguments], environment)
else:
    root = os.environ['OLDWORLD_ROOT']
    names = [key for key in os.environ
             if key.isascii() and key.isidentifier() and (key in ('RUST_BACKTRACE', 'RUST_LOG', 'PRODUCT_BRAND_FILE') or key.startswith(prefixes))]
    preserve = ['--preserve-env=' + ','.join(names)] if names else []
    command = ['sudo', *preserve, sys.executable, str(Path(__file__).resolve()), '--inside', root, os.getcwd(), *sys.argv[1:]]
    sys.exit(subprocess.run(command).returncode)
