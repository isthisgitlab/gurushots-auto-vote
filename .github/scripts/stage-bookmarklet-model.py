import hashlib
import json
import os
import pathlib
import shutil
import sys
import tarfile
import tempfile

NAMES = [
    'vision-model/config.json',
    'vision-model/preprocessor_config.json',
    'vision-model/onnx/model_quantized.onnx',
    'vision-model/tokenizer.json',
    'vision-model/tokenizer_config.json',
    'vision-model/special_tokens_map.json',
    'vision-model/spiece.model',
    'ort-wasm-simd-threaded.asyncify.mjs',
    'ort-wasm-simd-threaded.asyncify.wasm',
]


def stage(archive, target):
    target = pathlib.Path(target)
    target.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target) as temporary, tarfile.open(archive, 'r:gz') as source:
        root = pathlib.Path(temporary)
        seen = {}
        for member in source:
            name = member.name.removeprefix('./')
            if name in ('', '.') or member.isdir():
                continue
            parts = name.split('/', 1)
            if (not member.isfile() or len(parts) != 2 or len(parts[0]) != 64
                    or any(c not in '0123456789abcdef' for c in parts[0]) or parts[1] not in NAMES
                    or name in seen or member.size < 1 or member.size > 300_000_000):
                raise ValueError('Invalid model archive entry')
            dest = root / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            digest = hashlib.sha256()
            with source.extractfile(member) as reader, dest.open('wb') as writer:
                while chunk := reader.read(1024 * 1024):
                    digest.update(chunk)
                    writer.write(chunk)
            seen[name] = {'sha256': digest.hexdigest(), 'size': member.size}
        digests = {name.split('/', 1)[0] for name in seen}
        if not digests:
            raise ValueError('Empty model archive')
        for digest in digests:
            manifest = {name: seen[f'{digest}/{name}'] for name in NAMES}
            encoded = json.dumps(manifest, separators=(',', ':'), ensure_ascii=False).encode()
            if hashlib.sha256(encoded).hexdigest() != digest:
                raise ValueError('Model archive digest mismatch')
            dest = target / digest
            if dest.exists():
                raise ValueError('Model asset directory already exists')
            shutil.move(os.fspath(root / digest), dest)


if __name__ == '__main__':
    stage(sys.argv[1], sys.argv[2])
