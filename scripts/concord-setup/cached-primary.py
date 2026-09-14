"""Read existing Fedora repodata from inherited read-only descriptors only."""
import gzip
import hashlib
import json
import lzma
import os
import sys
import xml.etree.ElementTree as ET

LIMIT = 256 * 1024 * 1024


def read(fd):
    data = os.pread(fd, LIMIT + 1, 0)
    if len(data) > LIMIT:
        raise ValueError('metadata_size_limit')
    return data


def xml(data):
    if b'<!DOCTYPE' in data or b'<!ENTITY' in data:
        raise ValueError('metadata_entity_forbidden')
    return ET.fromstring(data)


def main():
    repomd, compressed = read(3), read(4)
    ns = {'r': 'http://linux.duke.edu/metadata/repo',
          'p': 'http://linux.duke.edu/metadata/common'}
    entries = xml(repomd).findall("r:data[@type='primary']", ns)
    if len(entries) != 1:
        raise ValueError('primary_metadata_ambiguous')
    checksum = entries[0].find('r:checksum', ns)
    if checksum is None or checksum.get('type') != 'sha256' or checksum.text != hashlib.sha256(compressed).hexdigest():
        raise ValueError('primary_metadata_digest_changed')
    if compressed[:2] == b'\x1f\x8b':
        import io
        stream = gzip.GzipFile(fileobj=io.BytesIO(compressed))
        primary = stream.read(LIMIT + 1)
    elif compressed[:6] == b'\xfd7zXZ\x00':
        decoder = lzma.LZMADecompressor()
        primary = decoder.decompress(compressed, max_length=LIMIT + 1)
        if not decoder.eof:
            raise ValueError('primary_expansion_or_truncation')
    elif compressed[:4] == b'\x28\xb5\x2f\xfd':
        from compression import zstd
        decoder = zstd.ZstdDecompressor()
        primary = decoder.decompress(compressed, max_length=LIMIT + 1)
        if not decoder.eof:
            raise ValueError('primary_expansion_or_truncation')
    else:
        primary = compressed
    if len(primary) > LIMIT:
        raise ValueError('primary_expansion_limit')
    packages = []
    for package in xml(primary).findall('p:package', ns):
        name = package.findtext('p:name', namespaces=ns)
        arch = package.findtext('p:arch', namespaces=ns)
        version = package.find('p:version', ns)
        checksum = package.find('p:checksum', ns)
        if version is None or checksum is None or checksum.get('type') != 'sha256':
            raise ValueError('primary_package_identity_missing')
        epoch = version.get('epoch')
        nevra = f"{name}-{epoch + ':' if epoch not in ('0', None) else ''}{version.get('ver')}-{version.get('rel')}.{arch}"
        packages.append({'name': name, 'nevra': nevra, 'sha256': checksum.text})
    print(json.dumps({'repomdSha256': hashlib.sha256(repomd).hexdigest(),
                      'primarySha256': hashlib.sha256(compressed).hexdigest(), 'packages': packages}))


try:
    main()
except Exception:
    sys.stderr.write('cached_metadata_unresolved\n')
    sys.exit(3)
