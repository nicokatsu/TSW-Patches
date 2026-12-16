"""Class 70 v3.1. All edits are confined to the 70's RVM and DriverAI."""

from struct import pack, pack_into, unpack_from

from tswfix.asset import word
from tswfix.pak import require
from tswfix.vm import Code, decode, op_size, raw_ops

RVM = "CL70_FL_RVM"
DRIVER = "BP_CL70_FL_DriverAI"
FUNCTIONS = {RVM: (215, 219, 220, 222, 231, 232, 233, 234), DRIVER: (24, 27)}
BINDINGS = {
    "FuelPump (FuseControl)|None": 13, "EngineRun (FuseControl)|None": 12,
    "GeneratorField|None": 6, "Reverser|IsForward": 2, "Reverser|IsReverse": 3,
    "EngineStop|None": 9, "Sand|None": 7, "LocalControl (FuseControl)|None": 0,
}
SUPPORT = (("LocalControl (FuseControl)", 0), ("FuelPump (FuseControl)", 13),
           ("EngineRun (FuseControl)", 12), ("GeneratorField", 6))


def number(value):
    return b"\x1e" + pack("<f", value)


def pin_name(pin):
    return f"UK_E006_27WayPins::NewEnumerator{pin}"


def literal(op, old, new):
    require(op[-3:] == bytes([0x24, old, 0x16]), f"Expected literal pin {old}")
    return op[:-2] + bytes([new, 0x16])


def bindings(asset):
    """Read the resulting HID map back from the emitted RVM, for verification and replay."""
    front = asset.raw[407]
    require(len(front) == 2698 and unpack_from("<i", front, 95)[0] == 8, "Bad HID map")
    result = {}
    for at in range(148, 148 + 8 * 314, 314):
        control, value, pin = (asset.name(*unpack_from("<ii", front, at + i))
                               for i in (74, 156, 238))
        require(pin.startswith(pin_name("")) and front[at + 304] == 1, "Bad HID pin")
        result[f"{control}|{value}"] = int(pin.removeprefix(pin_name("")))
    return result


class MultipleWorking:
    def __init__(self, asset, core_names):
        self.asset = asset
        self.names = asset.names.copy()
        self.core_names = core_names
        self.changes = {}

    def replace(self, old, new):
        require(new in self.core_names and new not in self.names, f"Bad new name: {new}")
        self.names[self.asset.names.index(old)] = new

    def ref(self, name):
        if name not in self.names:
            require(name in self.core_names, f"No game name for {name}")
            self.names.append(name)
        return pack("<ii", self.names.index(name), 0)

    def finish(self, code):
        self.changes[code.index] = code.finish(append_return=True)

    def cables(self):
        self.replace("US_Standard27Pin", "UK_E006_27Way")
        self.replace("/Game/Core/Cables/US_Standard27Pin", "/Game/Core/Cables/UK_E006_27Way")
        for old, new in [(8, 13), (9, 12), (4, 6), (6, 2), (5, 3), (19, 9), (14, 7)]:
            self.replace(f"E_US_Standard27Pin::NewEnumerator{old}", pin_name(new))

        # Keep Group9 at the 70 end. Only the front component contains the bindings.
        back, front = self.asset.raw[406], self.asset.raw[407]
        require(len(back) == 141 and len(front) == 2384 and back[:62] == front[:62],
                "Unexpected cable components")
        require(unpack_from("<i", front, 58)[0] == -235 and
                front[148:156] == self.ref("VirtualHIDComponent") and
                unpack_from("<i", front, 95)[0] == 7, "Unexpected original cable layout")
        binding = bytearray(front[148:462])
        require(binding[74:82] == self.ref("FuelPump (FuseControl)") and
                binding[238:246] == self.ref(pin_name(13)), "Fuel pump binding moved")
        binding[74:82] = self.ref("LocalControl (FuseControl)")
        binding[238:246] = self.ref(pin_name(0))
        require(binding[278] == 0 and binding[304] == 1, "Unexpected binding flags")
        changed = bytearray(front[:2346] + binding + front[2346:])
        for offset in (78, 115):
            pack_into("<i", changed, offset, unpack_from("<i", front, offset)[0] + len(binding))
        pack_into("<i", changed, 95, 8)
        self.changes[407] = bytes(changed)

    def traction(self, method, argument):
        # Preserve the original TractionSimulation context and recalculate its VM skip.
        template = raw_ops(self.asset, 219)[method]
        require(template[30] == 0x45, "Unexpected traction call")
        inner = template[30:39] + argument + b"\x16"
        return template[:18] + word(op_size(self.asset, inner)) + template[22:30] + inner

    def receive(self):
        code = Code(self.asset, 219)
        ops = code.ops
        for ip in (0, 11, 75, 102, 136, 155):
            code.add(ip)
        cases = [(9, 841), (6, 893), (4, 943), (3, 993), (2, 1043),
                 (13, 1093), (12, 1143), (7, 1243)]
        for pin, target in cases:
            code.add(literal(ops[201], 0, pin))
            code.add(232, target)
        code.jump("ret")
        code.label(841)
        code.add(841, "ret")
        code.add(855)
        code.jump("ret")
        for _, ip in cases[1:]:
            code.label(ip)
            if ip == 943:
                value = self.asset.call("Multiply_FloatFloat", ops[ip][39:-1], number(0.125))
                code.add(self.traction(ip, value))
            else:
                code.add(ip)
            code.jump("ret")
        self.finish(code)

    def refresh_support(self, code):
        """Refresh real cab switch values before the notch, only for the master."""
        cable = raw_ops(self.asset, 232)
        send = cable[82]
        template = raw_ops(self.asset, 231)[0][34:]
        temp = code.ops[223][1:17]
        require(send[30] == 0x1C and template[0] == 0x19 and template[38] == 0x1C and
                template[6:14] == self.ref(SUPPORT[0][0]) and temp[-4:] == word(233),
                "Support signal template moved")
        code.jfalse(cable[0][5:], "refreshed")
        for control, pin in SUPPORT:
            read = template[:6] + self.ref(control) + template[14:22] + temp + template[38:]
            code.add(code.ops[223][:34] + read)
            inner = send[30:35] + bytes([0x24, pin]) + code.ops[223][17:34] + b"\x16"
            require(unpack_from("<i", read, 18)[0] == op_size(self.asset, read[38:]),
                    "Incorrect getter skip")
            code.add(send[:18] + word(op_size(self.asset, inner)) + send[22:30] + inner)
        code.label("refreshed")

    def transmit(self):
        code = Code(self.asset, 233)
        pcs = raw_ops(self.asset, 234)[30]
        for ip, op in code.ops.items():
            if ip >= 647:
                break
            code.label(ip)
            if ip == 68:
                self.refresh_support(code)
            if ip in (54, 355, 414):
                code.add(ip, "ret")
            elif ip == 122:
                code.add(ip, 360)
            elif ip in (159, 451):
                # Keep traction lock and test PCS when the lock is clear.
                code.add(ip)
                lock = op[39:-1]
                code.jfalse(lock, ("pcs", ip))
                code.jump(ip + 45)
                code.label(("pcs", ip))
                code.add(pcs[:39] + lock + b"\x16")
            elif ip in (223, 515):
                require(op[0] == 0x0F, "Unexpected notch assignment")
                code.add(op[:34] + self.asset.call("Multiply_FloatFloat", op[34:], number(8)))
            elif ip in (286, 578):
                # The two switch cases and end pointer use absolute VM addresses.
                switch = bytearray(literal(op, 5, 4))
                require(switch[9] == 0x69, "Not a switch")
                for at in (12, 34, 56):
                    target, = unpack_from("<I", switch, at)
                    require(ip < target < ip + 69, "Switch target moved")
                    pack_into("<I", switch, at, target + code.end - ip)
                code.add(bytes(switch))
            else:
                code.add(ip)
        self.finish(code)

    def local_braking(self):
        # UK E006 has no corresponding US dynamic-brake or reduction wires.
        code = Code(self.asset, 222)
        code.add(0)
        code.add(38)
        code.add(72, "clear")
        code.jfalse(raw_ops(self.asset, 232)[0][5:], "clear")
        code.add(86)
        setup = self.asset.call("Greater_FloatFloat", code.ops[149][9:-3], number(0.5))
        code.add(self.traction(1193, setup))
        code.add(174)
        code.add(self.traction(1262, code.ops[237][9:-3]))
        code.jump("ret")
        code.label("clear")
        code.add(self.traction(1193, b"\x28"))
        code.add(self.traction(1262, number(0)))
        self.finish(code)
        reduction = Code(self.asset, 234)
        reduction.add(30)
        reduction.add(75)
        reduction.add(self.traction(791, reduction.ops[112][-18:-1]))
        self.finish(reduction)

    def sanding(self):
        line = Code(self.asset, 215)
        line.add(0)
        line.add(literal(line.ops[37], 17, 7))
        self.finish(line)
        code = Code(self.asset, 220)
        for ip, op in code.ops.items():
            if ip >= 566:
                break
            if ip in (11, 41):
                code.add(literal(op, 3 if ip == 11 else 17, 7))
            elif ip == 475:
                code.add(ip, 530)
            elif ip == 525:
                code.jump("ret")
            else:
                code.label(ip)
                code.add(op)
        self.finish(code)

    def radio(self):
        init = Code(self.asset, 24)
        for ip, op in init.ops.items():
            if ip >= 466:
                break
            init.label(ip)
            if ip == 47:
                require(op[-9:] == bytes([36, 6, 36, 7, 36, 5, 36, 17, 50]), "AI array moved")
                init.add(op[:-9] + bytes([36, 3, 36, 2, 36, 4, 36, 7, 50]))
            elif ip in (0, 273, 461):
                init.add(ip, {0: "ret", 273: 392, 461: 139}[ip])
            else:
                init.add(ip)
        self.finish(init)
        code = Code(self.asset, 27)
        for ip in (0, 23, 37, 101, 128):
            code.add(ip, "ret" if ip == 23 else None)
        cases = [(4, 449), (3, 479), (2, 509), (7, 803)]
        for pin, target in cases:
            code.add(literal(code.ops[174], 5, pin))
            code.add(205, target)
        code.jump("ret")
        for _, ip in cases:
            code.label(ip)
            if ip == 449:
                op = code.ops[ip]
                require(op[9:11] == b"\x24\x03", "AI throttle call moved")
                code.add(op[:11] + self.asset.call("Divide_FloatFloat", op[11:-1], number(8)) + b"\x16")
            else:
                code.add(ip)
            code.jump("ret")
        self.finish(code)

    def run(self, key):
        self.replace("E_US_Standard27Pin", "UK_E006_27WayPins")
        self.replace("/Game/Core/Cables/E_US_Standard27Pin", "/Game/Core/Cables/UK_E006_27WayPins")
        if key == DRIVER:
            self.radio()
            expected = {24, 27}
        elif key == RVM:
            self.cables()
            self.receive()
            self.transmit()
            self.local_braking()
            self.sanding()
            expected = {215, 219, 220, 222, 233, 234, 407}
        else:
            raise ValueError(f"Unsupported blueprint: {key}")
        require(set(self.changes) == expected, "Unexpected change set")
        result = self.asset.rebuild(self.names, self.core_names, self.changes)
        for index in FUNCTIONS[key]:
            decode(result, index)
        if key == RVM:
            require(bindings(result) == BINDINGS, "HID mapping changed")
            require(result.body.count(b"Power Handle\0") == 2 and b"MUv3" not in result.body,
                    "Release must retain both original throttle labels")
        return result


def patch(key, asset, core_names):
    return MultipleWorking(asset, core_names).run(key)
