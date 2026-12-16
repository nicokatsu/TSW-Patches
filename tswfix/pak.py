"""Narrow UE4 pak reader and deterministic v11 DLC writer, for local TSW inputs."""

from hashlib import sha1
from io import BytesIO
from struct import calcsize, pack, unpack, unpack_from
import zlib

MOUNT = "../../../TS2Prototype/Plugins/DLC/"
MAGIC = 0x5A6F12E1
BLOCK_SIZE = 65536
# Empty, plugin-local asset registry. Do not mask an existing top-level registry.
REGISTRY = pack("<13I", 0x717F9EE7, 0xE9B0493A, 0x88B39132, 0x1B388107,
                7, 48, 0, 0, 4, 0, 0, 0, 0)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read(stream, fmt):
    return unpack("<" + fmt, stream.read(calcsize("<" + fmt)))


def integer(stream):
    return read(stream, "i")[0]


def string(stream):
    length = integer(stream)
    require(abs(length) <= 65536, "Unexpected UE string length")
    if length < 0:
        return stream.read(-2 * length)[:-2].decode("utf-16-le")
    return stream.read(length)[:-1].decode("utf-8")


def encode(value):
    raw = value.encode("ascii") + b"\0"
    return pack("<I", len(raw)) + raw


def path_hash(path, seed):
    value = 14695981039346656037 + seed
    for c in path.lower().encode("utf-16-le"):
        value = ((c ^ value) * 1099511628211) & 0xFFFF_FFFF_FFFF_FFFF
    return value


def descriptor(offset, data):
    return pack("<IQQ20s", 1, offset, len(data), sha1(data).digest())


class Pak:
    """The caller owns the seekable stream. Never extract paths to disk."""

    def __init__(self, stream):
        self.stream = stream
        stream.seek(-221, 2)
        footer = stream.read(221)
        magic, version, pos, size, digest = unpack_from("<IIQQ20s", footer, 17)
        require(magic == MAGIC and version in (10, 11) and not footer[16],
                "Expected an unencrypted v10/v11 pak index")
        self.version = version
        index = BytesIO(self._checked(pos, size, digest))
        self.mount = string(index)
        self.count, self.seed = read(index, "iQ")
        self.hash_index = read(index, "QQ20s") if integer(index) else None
        require(integer(index), "Pak needs a full directory index")
        dirs = BytesIO(self._checked(*read(index, "QQ20s")))
        self.entries = index.read(integer(index))
        self.files = {}
        for _ in range(integer(dirs)):
            directory = string(dirs)
            for _ in range(integer(dirs)):
                key = (directory + string(dirs)).lstrip("/")
                offset = integer(dirs)
                if offset >= 0:
                    self.files[key] = offset

    def _checked(self, pos, size, digest):
        self.stream.seek(pos)
        data = self.stream.read(size)
        require(len(data) == size and sha1(data).digest() == digest,
                f"Pak index checksum mismatch at {pos}")
        return data

    def get(self, key, *, strict=False):
        """Read a single file. In strict mode check both encodings of our own entries."""
        entry = self.files[key]
        bits, = unpack_from("<I", self.entries, entry)
        offset, = unpack_from("<I" if bits >> 31 else "<Q", self.entries, entry + 4)
        stream = self.stream
        stream.seek(offset)
        start, size, raw_size, method, digest = read(stream, "QQQI20s")
        require(method in (0, 1), f"Unsupported compression method {method} in {key}")
        blocks = [read(stream, "QQ") for _ in range(integer(stream))] if method else []
        flags, width = read(stream, "BI")
        require(not flags & 1, f"Encrypted entry {key}")
        if strict:
            require(start == flags == 0 and method == 1 and offset % 2048 == 0,
                    f"Unexpected output header for {key}")
            count = len(blocks)
            require(count > 0 and width == min(BLOCK_SIZE, raw_size), key)
            require(bits == (0xE0800000 | count << 6 | width >> 11), f"Bad bitfield in {key}")
            require(unpack_from("<II", self.entries, entry + 8) == (raw_size, size), key)
            lengths = (size,) if count == 1 else unpack_from(f"<{count}I", self.entries, entry + 16)
            pos = stream.tell() - offset
            for (left, right), length in zip(blocks, lengths):
                require(left == pos and right == pos + length, f"Bad block in {key}")
                pos = right
            require(sum(lengths) == size and sha1(stream.read(size)).digest() == digest,
                    f"Bad payload checksum for {key}")
        if not method:
            data = stream.read(size)
        else:
            data = bytearray()
            for left, right in blocks:
                stream.seek(offset + left)
                data.extend(zlib.decompress(stream.read(right - left)))
            data = bytes(data)
        require(len(data) == raw_size, f"Unexpected decoded length for {key}")
        return data

    def verify(self, expected, seed):
        require(self.mount == MOUNT and self.version == 11 and self.seed == seed,
                "Wrong mount, format, or seed")
        require(self.count == len(expected) and self.files.keys() == expected.keys(),
                "Unexpected, duplicate, or missing pak entries")
        require(self.hash_index is not None, "Missing path hash index")
        hashes = BytesIO(self._checked(*self.hash_index))
        require(integer(hashes) == self.count, "Wrong path hash count")
        offsets = dict(read(hashes, "Qi") for _ in range(self.count))
        for key, data in expected.items():
            require(offsets.get(path_hash(key, seed)) == self.files[key], f"Wrong index for {key}")
            require(self.get(key, strict=True) == data, f"Round trip failed for {key}")


def build_pak(files, seed):
    """Order matters for byte reproducibility. Input keys are relative to MOUNT."""
    body, entries = bytearray(), bytearray()
    directories = {"/": {}}
    hashes = []
    for key, data in files.items():
        parts = key.split("/")
        require(not set(parts).intersection({"", ".", ".."}) and "\\" not in key, key)
        for n in range(1, len(parts)):
            directories.setdefault("/".join(parts[:n]) + "/", {})
        directories[key.rpartition("/")[0] + "/"][parts[-1]] = len(entries)
        hashes.append(pack("<Qi", path_hash(key, seed), len(entries)))
        chunks = [zlib.compress(data[i:i + BLOCK_SIZE], 6)
                  for i in range(0, len(data), BLOCK_SIZE)]
        compressed = b"".join(chunks)
        count = len(chunks)
        require(0 < count < 64 and len(compressed) < len(data),
                f"Unsupported size or incompressible payload: {key}")
        start = 57 + 16 * count
        offsets = bytearray()
        for chunk in chunks:
            offsets += pack("<QQ", start, start + len(chunk))
            start += len(chunk)
        body += bytes(-len(body) % 2048)
        width = min(BLOCK_SIZE, len(data))
        bits = 0xE0800000 | (count << 6) | (width >> 11)
        entries += pack("<IIII", bits, len(body), len(data), len(compressed))
        if count > 1:
            entries += b"".join(pack("<I", len(chunk)) for chunk in chunks)
        body += pack("<QQQI20sI", 0, len(compressed), len(data), 1,
                     sha1(compressed).digest(), count)
        body += offsets + pack("<BI", 0, width) + compressed

    dirs = bytearray(pack("<i", len(directories)))
    pruned = bytearray(dirs)
    for folder, contents in directories.items():
        dirs += encode(folder) + pack("<i", len(contents))
        for name, offset in contents.items():
            dirs += encode(name) + pack("<i", offset)
        pruned += encode(folder) + pack("<i", 0)
    hash_index = pack("<i", len(hashes)) + b"".join(hashes) + pruned

    def primary(start):
        return (encode(MOUNT) + pack("<iQ", len(files), seed)
                + descriptor(start, hash_index) + descriptor(start + len(hash_index), dirs)
                + pack("<i", len(entries)) + entries + pack("<i", 0))

    index = primary(len(body) + len(primary(0)))
    footer = (bytes(17) + pack("<IIQQ20s", MAGIC, 11, len(body), len(index), sha1(index).digest())
              + b"Zlib".ljust(160, b"\0"))
    result = bytes(body + index + hash_index + dirs + footer)
    Pak(BytesIO(result)).verify(files, seed)
    return result
