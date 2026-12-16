"""Subset of Kismet instructions needed to read the patched functions and replay tests."""

import struct


class Reader:
    """Track serialized bytes (pos) separately from virtual memory offsets (ip)."""

    def __init__(self, asset, code):
        self.asset = asset
        self.code = code
        self.pos = 0
        self.ip = 0

    def read(self, fmt, mem=None):
        n = struct.calcsize('<' + fmt)
        val = struct.unpack_from('<' + fmt, self.code, self.pos)
        self.pos += n
        self.ip += n if mem is None else mem
        return val[0] if len(val) == 1 else val

    def integer(self):
        return self.read('i')

    def fname(self):
        return self.asset.name(*self.read('ii', 12))

    def ref(self):
        return self.asset.objects[self.read('i', 8)]

    def prop(self):
        self.ip += 8
        n = self.read('i', 0)
        if not 0 <= n <= 10:
            raise ValueError(f"Unexpected property path length: {n}")
        parts = [self.asset.name(*self.read('ii', 0)) for _ in range(n)]
        self.read('i', 0)
        return '.'.join(parts)

    def seq(self, end=22):
        args = []
        while self.code[self.pos] != end:
            args.append(self.one())
        self.read('B')
        return '(' + ', '.join(args) + ')'

    def one(self):
        b = self.read('B')
        if b == 0x64:
            return self.prop() + ' = ' + self.one()
        if b in (0x00, 0x01, 0x48, 0x33, 0x6C):
            return self.prop()
        if b in (0x45, 0x1B):
            return self.fname() + self.seq()
        if b in (0x46, 0x1C, 0x68):
            return self.ref() + self.seq()
        if b in (0x14, 0x5F, 0x60, 0x5E):
            return self.one() + ' = ' + self.one()
        if b == 0x0F:
            self.prop()
            return self.one() + ' = ' + self.one()
        if b == 0x07:
            return 'unless -> ' + str(self.integer()) + ' if !' + self.one()
        if b == 0x06:
            return 'goto ' + str(self.integer())
        if b == 0x4C:
            return 'push ' + str(self.integer())
        if b == 0x4F:
            return 'pop if !' + self.one()
        if b in (0x19, 0x1A, 0x12):
            tar = self.one()
            self.integer()
            self.prop()
            return tar + '.' + self.one()
        if b in (0x22, 0x23):
            return str(self.read('fff'))
        if b == 0x31:
            return 'arr ' + self.one() + self.seq(50)
        if b == 0x63:
            return self.ref() + ' ' + self.one() + self.seq()
        if b == 0x69:
            n = self.read('H')
            self.integer()
            cond = self.one()
            values = []
            for _ in range(n):
                case = self.one()
                self.integer()
                v = self.one()
                values.append(case + ' => ' + v)
            return 'switch ' + cond + ' [' + ', '.join(values) + '] else ' + self.one()
        if b == 0x21:
            return "'" + self.fname() + "'"
        if b == 0x20:
            return self.ref()
        if b in (0x1D, 0x5B):
            return str(self.integer())
        if b in (0x24, 0x2C):
            return str(self.read('B'))
        if b == 0x1E:
            return '%.5g' % self.read('f')
        if b == 0x1F:
            s = self.code[self.pos:self.code.index(0, self.pos)]
            self.pos += len(s) + 1
            self.ip += len(s) + 1
            return repr(s)
        if b == 0x04:
            return 'return ' + self.one()
        if b in (0x2E, 0x13, 0x52, 0x54, 0x55):
            return self.ref() + '::' + self.one()
        if b == 0x42:
            return self.prop() + '.' + self.one()
        if b == 0x2F:
            r = self.ref()
            self.integer()
            return r + self.seq(48)
        if b == 0x4E:
            return 'j ' + self.one()
        if b == 0x51:
            return 'iface ' + self.one()
        if b == 0x43:
            return 'let ' + self.one() + ' = ' + self.one()
        if b == 0x61:
            return 'Bind ' + self.fname() + ' ' + self.one() + ' ' + self.one()
        if b == 0x5C:
            return 'Add ' + self.one() + ' ' + self.one()
        if b == 0x6A:
            return 'delegate ' + self.fname()
        if b == 0x38:
            return 'cast ' + str(self.read('B')) + ' ' + self.one()
        if b == 0x34:
            return 'unicode ' + self.unicode()
        if b in (0x0B, 0x17, 0x25, 0x26, 0x27, 0x28, 0x2A, 0x2D, 0x4D, 0x53):
            return {0x0B: '', 0x17: 'self', 0x25: '0', 0x26: '1', 0x27: 'true',
                    0x28: 'false', 0x2A: 'null', 0x2D: 'noiface', 0x4D: 'pop', 0x53: 'end'}[b]
        raise ValueError(hex(b))

    def unicode(self):
        ar = []
        while (a := self.read('H')):
            ar.append(chr(a))
        return ''.join(ar)
