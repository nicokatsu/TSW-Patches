"""The cooked split-package layout used by the pinned TSW blueprints only."""

from io import BytesIO
from struct import pack, pack_into, unpack_from

from .pak import require, string

IMPORT_BYTES = 28
EXPORT_BYTES = 104


def table_offset(data):
    # Skip the custom version records before the package summary fields.
    return 41 + 20 * unpack_from("<i", data, 20)[0]


def name_table(data):
    count, offset = unpack_from("<ii", data, table_offset(data))
    stream = BytesIO(data)
    stream.seek(offset)
    rows = {}
    for _ in range(count):
        start = stream.tell()
        value = string(stream)
        stream.read(4)  # preserve both original UE name hashes
        rows[value] = data[start:stream.tell()]
    require(len(rows) == count, "Duplicate name table entry")
    return rows


def word(value):
    return pack("<i", value)


class Asset:
    def __init__(self, header, body):
        self.header, self.body = header, body
        self.rows = name_table(header)
        self.names = list(self.rows)
        (_, self.names_at, _, _, count, self.exports_at, imports,
         self.imports_at, self.dependencies_at) = unpack_from("<9i", header, table_offset(header))
        require(self.names_at + sum(map(len, self.rows.values())) == self.imports_at,
                "Unexpected name map layout")
        require(self.imports_at + imports * IMPORT_BYTES == self.exports_at and
                self.exports_at + count * EXPORT_BYTES == self.dependencies_at,
                "Unexpected import/export layout")
        self.imports = {}
        for i in range(imports):
            pos = self.imports_at + i * IMPORT_BYTES + 20
            self.imports[-1 - i] = self.name(*unpack_from("<ii", header, pos))
        self.exports, self.raw, offsets = {}, {}, {}
        for i in range(1, count + 1):
            pos = self.export_offset(i)
            self.exports[i] = self.name(*unpack_from("<ii", header, pos + 16))
            size, start = unpack_from("<qq", header, pos + 28)
            start -= len(header)
            offsets[i] = start
            self.raw[i] = body[start:start + size]
            require(size >= 0 and len(self.raw[i]) == size, f"Truncated export {i}")
        self.order = sorted(offsets, key=offsets.get)
        at = 0
        for i in self.order:
            require(at == offsets[i], f"Non-contiguous export {i}")
            at += len(self.raw[i])
        require(at == len(body) - 4, "Unexpected end of export data")
        self.objects = {0: "null", **self.imports, **self.exports}

    def export_offset(self, index):
        return self.exports_at + (index - 1) * EXPORT_BYTES

    def name(self, index, suffix=0):
        return self.names[index] + (f"_{suffix - 1}" if suffix else "")

    def call(self, function, *args):
        index = next(k for k, name in self.imports.items() if name == function)
        return b"\x68" + word(index) + b"".join(args) + b"\x16"

    def check_summary(self):
        at = self.names_at
        for offset, value in [(-169, len(self.header)), (-152, len(self.names)),
                              (-76, len(self.names)), (-132, self.exports_at),
                              (-124, self.imports_at), (-120, self.dependencies_at)]:
            require(unpack_from("<i", self.header, at + offset)[0] == value,
                    f"Unexpected package field {offset}")
        require(unpack_from("<q", self.header, at - 24)[0] == len(self.header) + len(self.body) - 4,
                "Unexpected bulk data offset")

    def rebuild(self, names, extra_rows, changes):
        """Keep object indices stable and move the name table and payload boundaries."""
        self.check_summary()
        require(len(names) == len(set(names)), "Duplicate replacement name")
        rows = {**extra_rows, **self.rows}
        encoded = b"".join(rows[name] for name in names)
        at = self.names_at
        header = bytearray(self.header[:at] + encoded + self.header[self.imports_at:])
        delta = len(header) - len(self.header)
        for field in (-132, -124, -120, -28, -4):
            old, = unpack_from("<i", self.header, at + field)
            pack_into("<i", header, at + field, old + delta)
        for field in (-152, -76):
            pack_into("<i", header, at + field, len(names))
        pack_into("<i", header, at - 169, len(header))
        body = bytearray()
        for i in self.order:
            piece = changes.get(i, self.raw[i])
            pack_into("<qq", header, self.export_offset(i) + delta + 28,
                      len(piece), len(header) + len(body))
            body.extend(piece)
        pack_into("<q", header, at - 24, len(header) + len(body))
        body.extend(self.body[-4:])
        rebuilt = Asset(bytes(header), bytes(body))
        rebuilt.check_summary()
        require(rebuilt.names == names and rebuilt.exports == self.exports,
                "Name or export ordering changed unexpectedly")
        require(self.header[self.imports_at:self.exports_at] ==
                rebuilt.header[rebuilt.imports_at:rebuilt.exports_at], "Imports changed")
        require(self.header[self.dependencies_at:] == rebuilt.header[rebuilt.dependencies_at:],
                "Dependencies changed")
        for i in self.exports:
            old, new = self.export_offset(i), rebuilt.export_offset(i)
            for left, right in ((0, 28), (44, EXPORT_BYTES)):
                require(self.header[old + left:old + right] == header[new + left:new + right],
                        f"Export metadata changed for {i}")
        require({i for i in self.raw if self.raw[i] != rebuilt.raw[i]} == set(changes),
                "Unexpected changed exports")
        return rebuilt
