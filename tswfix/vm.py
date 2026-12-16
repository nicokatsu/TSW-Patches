"""Script assembly and branch validation. UE VM addresses differ from byte offsets."""

from struct import pack, unpack_from

from .asset import word
from .decoder import Reader
from .pak import require

BRANCHES = (6, 7, 0x4C)  # Jump, JumpIfNot, PushExecutionFlow


def script(asset, index):
    raw = asset.raw[index]
    for pos in range(len(raw) - 20):
        memory, size = unpack_from("<II", raw, pos)
        if size == len(raw) - pos - 20 and 0 < memory <= size * 2:
            return raw[:pos], raw[pos + 8:-12], raw[-12:], memory
    raise ValueError(f"No script for {asset.exports[index]}")


def decode(asset, index):
    """Return pairs of VM addresses and (instruction text, next address)."""
    _, code, _, size = script(asset, index)
    reader = Reader(asset, code)
    instructions = {}
    while reader.pos < len(code):
        ip = reader.ip
        start = reader.pos
        text = reader.one()
        if text.startswith("SetJumperCableParameterOnActiveCable(switch"):
            op = code[start:reader.pos]
            for field, target in [(12, reader.ip - 3), (34, ip + 43), (56, ip + 57)]:
                require(unpack_from("<I", op, field)[0] == target, f"Bad switch at {ip}")
        instructions[ip] = text, reader.ip
    require(reader.ip == size and text == "end", f"Invalid script size in {asset.exports[index]}")
    for text, _ in instructions.values():
        if text.startswith(("unless", "goto", "push")):
            target = int(text.partition(" if !")[0].split()[-1])
            require(target in instructions, f"Invalid target {target} in {asset.exports[index]}")
    return instructions


def raw_ops(asset, index):
    _, code, _, size = script(asset, index)
    reader = Reader(asset, code)
    result = {}
    while reader.pos < len(code):
        ip, start = reader.ip, reader.pos
        reader.one()
        result[ip] = code[start:reader.pos]
    require(reader.ip == size, f"Unexpected VM length in export {index}")
    return result


def op_size(asset, op):
    reader = Reader(asset, op)
    reader.one()
    require(reader.pos == len(op), "Expected exactly one VM operation")
    return reader.ip


class Code:
    def __init__(self, asset, index):
        self.asset, self.index = asset, index
        self.ops = raw_ops(asset, index)
        self.sequence = []
        self.labels = {}
        self.end = 0

    def label(self, name):
        require(name not in self.labels, f"Duplicate label {name}")
        self.labels[name] = self.end

    def add(self, op, dest=None):
        if isinstance(op, int):
            op = self.ops[op]
        require((op[0] in BRANCHES) == (dest is not None), "Missing or spurious branch target")
        self.sequence.append((op, dest))
        self.end += op_size(self.asset, op)

    def copy(self, ip):
        self.label(ip)
        op = self.ops[ip]
        self.add(op, unpack_from("<I", op, 1)[0] if op[0] in BRANCHES else None)

    def jump(self, dest):
        self.add(b"\x06" + word(0), dest)

    def jfalse(self, condition, dest):
        self.add(b"\x07" + word(0) + condition, dest)

    def finish(self, *, append_return=False):
        if append_return:
            self.label("ret")
            self.add(b"\x04\x0b")
            self.add(b"\x53")
        output = bytearray()
        for op, dest in self.sequence:
            if dest is not None:
                op = op[:1] + word(self.labels[dest]) + op[5:]
            output.extend(op)
        before, _, after, _ = script(self.asset, self.index)
        return before + pack("<ii", self.end, len(output)) + output + after
