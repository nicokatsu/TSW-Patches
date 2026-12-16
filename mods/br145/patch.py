"""BR 145 Expert v3. Change only the BSAAS voice component."""

from copy import copy
from struct import pack, unpack_from

from tswfix.asset import word
from tswfix.pak import require
from tswfix.vm import Code, decode

AUDIO = "BP_CRG_DB_BR145_BSAAS"
BUTTONS = ("isOverridePressed", "isAcknowledgePressed")
FUNCTIONS = (9, 10, 13, 14, 31, 42, 43)


def held_state(asset, names):
    """Delayed audio events can arrive after release. Require the matching live button."""
    def field(name, owner):
        return pack("<iiii", 1, names.index(name), 0, owner)

    def instance(name, owner=44):
        return b"\x01" + field(name, owner)

    def live(name):
        # The existing reference is populated by Setup. Only read the service.
        return (b"\x19" + instance("PZBService") + word(9) + field(name, -41)
                + instance(name, -41))

    # Size the new instructions against the expanded table without mutating stock.
    expanded = copy(asset)
    expanded.names = names
    c = Code(expanded, 31)
    call = asset.call
    require(c.ops[0][18:] == call("BooleanOR", instance("OverridePressed"),
                                 instance("AcknowledgePressed")), "Hold test changed")
    c.jfalse(call("IsValid", instance("PZBService")), "invalid")
    c.add(c.ops[0][:18] + call(
        "BooleanOR",
        call("BooleanAND", instance("OverridePressed"), live(BUTTONS[0])),
        call("BooleanAND", instance("AcknowledgePressed"), live(BUTTONS[1])),
    ))
    c.copy(38)
    c.jump(57)
    c.label("invalid")
    c.add(c.ops[38][:18] + b"\x28")
    c.copy(57)
    c.copy(59)
    return c.finish()


def queue(asset):
    """Retain one-shot ZBF requests and let live hold duration govern repeats."""
    c = Code(asset, 9)
    ops = c.ops
    for ip in ops:
        if ip < 1545:
            c.copy(ip)
    require(ops[1436][0] == 7 and unpack_from("<I", ops[1436], 1)[0] == 2782,
            "ZBF branch moved")
    require(ops[1130][18:23] == b"\x68" + word(-273) and
            ops[1673][18:23] == b"\x68" + word(-279), "ZBF queue tests moved")
    # Map_Find_Value_1 was read at 981. The map has not changed at this branch.
    count = ops[1130][23:40]
    require(count == ops[1673][23:40], "Queue references diverged")
    positive, held = ops[1130][1:18], ops[1507][1:18]
    c.jfalse(asset.call("Less_IntInt", count, b"\x1d" + word(100)), "legacy")
    c.jfalse(positive, "held")
    c.jump(2958)

    # Retire the saved >=100 loop marker, including the stale count.
    c.label("legacy")
    c.add(ops[1914][:-1] + b"\x28")
    c.add(ops[1925][:-4] + word(0))
    c.add(1948)
    c.add(1979)
    c.label("held")
    c.add(b"\x4f" + held)
    for ip in ops:
        if ip >= 2038:
            c.copy(ip)
    return c.finish()


def patch(key, asset, core_names):
    require(key == AUDIO, f"Unsupported blueprint: {key}")
    require(asset.imports[-41] == "PZB_Service_V3_C", "Service import changed")
    require(all(k in core_names and k not in asset.names for k in BUTTONS),
            "Unexpected PZB service names")
    names = asset.names + list(BUTTONS)
    result = asset.rebuild(names, core_names, {9: queue(asset), 31: held_state(asset, names)})
    for index in FUNCTIONS:
        decode(result, index)
    return result
