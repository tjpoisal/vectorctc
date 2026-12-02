#!/usr/bin/env python3
"""Build deterministic, text-only partner archives; never publish them."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import zipfile
root = Path(__file__).resolve().parents[1]
out = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else root / 'release-artifacts'
out.mkdir(parents=True, exist_ok=True)
version = json.loads((root / 'package.json').read_text())['version']
commit = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=root, text=True).strip()
manifest = {'coreVersion': version, 'sourceCommit': commit, 'publication': 'not submitted', 'archives': []}
for skill in sorted((root / 'skills').iterdir()):
    if not skill.is_dir():
        continue
    files = [p for p in sorted(skill.rglob('*')) if p.is_file()]
    if not (skill / 'SKILL.md').is_file():
        raise SystemExit(f'Missing SKILL.md: {skill.name}')
    dest = out / f'{skill.name}-{version}.zip'
    with zipfile.ZipFile(dest, 'w', zipfile.ZIP_DEFLATED) as archive:
        for file in files:
            if file.is_symlink() or file.suffix not in {'.md', '.json', '.txt'}:
                raise SystemExit(f'Unexpected partner asset: {file}')
            info = zipfile.ZipInfo(file.relative_to(skill).as_posix(), (2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o100644 << 16
            archive.writestr(info, file.read_bytes())
        for name in ['LICENSE', 'NOTICE']:
            info = zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, (root / name).read_bytes())
    with zipfile.ZipFile(dest) as archive:
        assert archive.testzip() is None
        assert 'SKILL.md' in archive.namelist()
    manifest['archives'].append({'file': dest.name, 'sha256': hashlib.sha256(dest.read_bytes()).hexdigest(), 'bytes': dest.stat().st_size})
(out / 'distribution-manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
print(json.dumps(manifest, indent=2))
