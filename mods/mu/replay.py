"""Offline replay of the MU functions. Assumes a connected cable and active cab."""

from itertools import product
import operator
import re
import struct

from tswfix.asset import Asset, name_table
from tswfix.build import dlc_path
from tswfix.model import CORE
from tswfix.pak import Pak, require
from tswfix.vm import decode

from .patch import DRIVER, FUNCTIONS, RVM, SUPPORT, bindings

OPERATIONS = {
    'MakeLiteralByte': int,
    'Greater_FloatFloat': operator.gt,
    'Greater_IntInt': operator.gt,
    'Less_FloatFloat': operator.lt,
    'LessEqual_FloatFloat': operator.le,
    'NotEqual_ByteByte': operator.ne,
    'EqualEqual_ByteByte': operator.eq,
    'EqualEqual_IntInt': operator.eq,
    'NotEqual_IntInt': operator.ne,
    'EqualEqual_FloatFloat': operator.eq,
    'BooleanAND': operator.and_,
    'Not_PreBool': operator.not_,
    'FMax': max,
    'FTrunc': int,
    'Round': round,
    'Multiply_FloatFloat': operator.mul,
    'Divide_FloatFloat': operator.truediv,
    'Conv_IntToFloat': float,
    'Conv_BoolToFloat': float,
    'SelectFloat': lambda a, b, c: a if c else b,
}


class Sim:
    """Replay the exported functions with a dictionary for the virtual MU cable."""

    def __init__(self, program, cab, notch, dr, lock=False, pcs=False, lock66=False,
                 gen=True, emerg=False, isol=False, master=True):
        self.lead, self.driver, self.receiver, self.traction = program
        self.cab = cab
        self.notch = notch
        self.tra_locked = lock
        self.pcs = pcs
        self.lock66 = lock66
        self.state = {
            'CanContinue': True,
            'bFuse_FuelPump': True,
            'bGeneratorField': False,
            'bEngineRun': False,
            'bFuelPumpControl': False,
            'bIsolated': isol,
            'bEmergency': emerg,
            'bSlowSpeedEnabled': False,
            'SlowSpeedTargetMPH': 0,
            'ReverserPosition': 0,
            'ThrottleInputValue': 0,
            'true': True,
            'false': False,
            'JumperCable_F.bIsMaster': master,
            'JumperCable_B.bIsMaster': False,
            'bMasterUnit': True,
        }
        self.cable = {}
        self.controls = {
            'LocalControl (FuseControl)': master,
            'FuelPump (FuseControl)': True,
            'EngineRun (FuseControl)': True,
            'GeneratorField': gen,
        }
        self.outputs = {}
        self.radio = {}
        self.local = {}
        for name, pin in self.lead['binds'].items():
            self.cable[pin] = float({
                'Reverser|IsForward': dr == 1,
                'Reverser|IsReverse': dr == -1,
                'GeneratorField|None': gen,
                'EngineRun (FuseControl)|None': True,
                'FuelPump (FuseControl)|None': True,
                'LocalControl (FuseControl)|None': master,
            }.get(name, False))

    def run(self, code, func, **local):
        ops = code[func]
        nexts = dict(zip(ops, list(ops)[1:]))

        def val(v):
            if v in local:
                return local[v]
            if v.endswith('.GetCurrentOutputValue()'):
                return float(self.controls[v.split('.')[0]])
            if v in self.state:
                return self.state[v]
            if v.startswith("'"):
                return v[1:-1]
            if v[0].isdigit() or v[0] == '-':
                return float(v) if '.' in v else int(v)
            if v.startswith('switch '):
                match = re.fullmatch('switch (\\w+) \\[false => (\\w+), true => (\\w+)\\] else \\w+', v)
                cond, off, on = match.groups()
                return val(on if val(cond) else off)
            if '(' not in v:
                raise ValueError((func, v))
            f, rest = v.split('(', 1)
            a = re.split(', (?![^\\[]*\\])(?![^()]*\\))', rest[:-1]) if rest != ')' else []
            if f in OPERATIONS:
                return OPERATIONS[f](*map(val, a))
            if f == 'WhichCabIsActive':
                local[a[0]] = self.cab
            elif f == 'LocomotiveConditionManager.GetTractionLock':
                local[a[0]] = self.tra_locked
            elif f == 'PCS.IsOpen':
                local[a[0]] = self.pcs
            elif f == 'TractionLockManager.GetIsLocked':
                local[a[0]] = self.lock66
            elif f == 'GetFuseStates':
                if f in self.traction:
                    self.run(self.traction, f)
                local[a[0]] = self.state.get('CanContinue', True)
            elif f.endswith('Throttle.GetCurrentValueByConverterID'):
                assert a[0] == "'ThrottlePower'"
                assert f[0] == ('F' if self.cab == 1 else 'B')
                return self.notch / 8.0
            elif f == 'SetJumperCableParameterOnActiveCable':
                self.run(self.lead, f, TargetValue=val(a[0]), ParameterID=val(a[1]))
            elif f == 'JumperCable_F.SetOutgoingParameterAsFloat':
                self.cable[val(a[0])] = val(a[1])
            elif f == 'JumperCable_F.ResetOutgoingParameter':
                self.cable.pop(val(a[0]), None)
            elif f.endswith('.GetIncomingParameterMaxFloat') or f.endswith('.GetIncomingParameterMaxInt'):
                return self.cable.get(val(a[0]), val(a[1]))
            elif f.endswith('.GetIncomingParameterAnySet'):
                return self.cable.get(val(a[0]), 0) > 0.5
            elif f == 'GetValidValue':
                assert a[0] == 'UK_E006_27WayPins'
                return val(a[1])
            elif f.startswith('TractionSimulation.'):
                self.local[f.split('.')[1]] = val(a[0])
            elif f.startswith('Class66_TractionSystem.'):
                self.run(self.traction, f.split('.')[1], newValue=val(a[0]))
            elif f in ('UpdateThrottle', 'UpdateReverser') and code is self.traction:
                self.run(self.traction, f)
            elif f == 'SpeedSetModifier':
                local[a[-1]] = val(a[2])
            elif f.startswith('SetSimulationNodeParameterAs'):
                self.outputs[a[1]] = val(a[2])
            elif f == 'BroadcastRadioMessage':
                self.radio[val(a[0])] = val(a[1])
            elif f == 'GetSimulationNodeParameterAsFloatByRef':
                return self.speed
            elif f == 'AutomaticBrake.GetCurrentValueByConverterID':
                return {'IsDynamicBrake': 1.0, 'DynamicBrakePower': 0.625}[val(a[0])]
            elif f in ('BP_AWS_TPWS_Service.SetCabIsActive', 'BP_EM2000_Storage.SetOPMode',
                       'OnThrottleChanged__DelegateSignature OnThrottleChanged'):
                pass
            else:
                raise ValueError((func, v))
        ip = 0
        for _ in range(200):
            t = ops[ip]
            if t.startswith('return'):
                return
            ip = nexts[ip]
            if t.startswith('goto'):
                ip = int(t.split()[1])
                continue
            if t.startswith('unless'):
                if not val(t.split('!')[1]):
                    ip = int(t.split()[2])
                continue
            if ' = ' in t:
                name, expr = t.split(' = ')
                (self.state if name in self.state else local)[name] = val(expr)
            else:
                val(t)
        raise RuntimeError(func)

    def drive(self):
        self.run(self.lead, 'UpdateTractionMU')
        if self.receiver is not None:
            self.receive()
        self.follow()
        return self.throttle()

    def receive(self):
        for name in ('UpdateMUCable', 'SetEngineRun', 'SetFuelPumpControl',
                     'SetGeneratorField', 'UpdateDirection', 'UpdateThrottle'):
            self.run(self.receiver, name)

    def follow(self):
        for pin in (4, 6, 2, 3, 12, 13):
            self.run(self.lead, 'HandleIncomingParameterChange', InParameterID=pin)
            self.run(self.driver, 'OnIncomingCableParameterChanged', ParameterID=pin)

    def throttle(self):
        return (self.outputs.get('Simulation_ThrottleInput_ThrottleInput', 0),
                self.outputs.get('Simulation_ThrottleControl_FieldWindingsConnected', False))


RECEIVERS = {
    "CL-Aggregates": (
        ("RVM_CLA_EWS_Class66", (229, 230, 238, 239, 257, 258)),
        ("BP_CLA_EWS_Class66_TractionSystem", (37, 38, 39, 40, 41, 42, 43)),
    ),
    "EastCoastway": (
        ("RVM_DBS_Class66", (237, 238, 246, 247, 265, 266)),
        ("BP_PBD_DB_Class66_TractionSystem", (37, 38, 39, 40, 41, 42, 43, 45)),
    ),
}


def functions(asset, indices):
    result = {}
    for index in indices:
        result[asset.exports[index]] = {
            ip: text.replace("CallFunc_", "").replace("_ReturnValue", "")
            for ip, (text, _) in decode(asset, index).items()
        }
    return result


def receiver(pak, name, indices):
    keys = [key for key in pak.files if key.endswith("/" + name + ".uasset")]
    require(len(keys) == 1, f"Expected exactly one receiver asset named {name}")
    asset = Asset(pak.get(keys[0]), pak.get(keys[0][:-7] + ".uexp"))
    if name.startswith("RVM_"):
        for side in ("F", "B"):
            index = next(i for i, v in asset.exports.items() if v == f"JumperCable_{side}_GEN_VARIABLE")
            component = asset.raw[index]
            pin_type, = struct.unpack_from("<i", component, 58)
            require(asset.objects[pin_type] == "UK_E006_27Way", "Different Class 66 cable")
    return functions(asset, indices)


def read_rules(content):
    """Read the pin remapping in the installed UK cable definition."""
    base = "TS2Prototype/Content/Core/Cables/UK_E006_27Way"
    with (content / "Paks" / CORE).open("rb") as stream:
        core = Pak(stream)
        names = list(name_table(core.get(base + ".uasset")))
        enum = list(name_table(core.get(base + "Pins.uasset")))
        values = core.get(base + "Pins.uexp")
        cable = core.get(base + ".uexp")
    count, = struct.unpack_from("<i", values, 45)
    start = len(values) - 5 - 16 * (count + 1)
    pins = {enum[i]: v for i, _, v in struct.iter_unpack("<iiq", values[start:start + 16 * count])}

    def name(at):
        return names[struct.unpack_from("<i", cable, at)[0]]

    rules = {}
    for offset in range(115, len(cable) - 280, 304):
        require(name(offset) == "ID", "Unknown cable rule structure")
        rules[pins.get(name(offset + 74))] = (pins.get(name(offset + 190)), pins.get(name(offset + 280)))
    require(rules[2] == (3, 3) and rules[3] == (2, 2), "Unexpected reverser remapping")
    return rules


def test_pair(program, rules, dlc):
    def transfer(line, side):
        return {(rules.get(k, (None, None))[side] or k): v for k, v in line.items()}

    # The ECW receiver has no GetIsLocked in its stock UpdateThrottle.
    blocked = dict(lock=True, pcs=True, gen=False, emerg=True, isol=True, master=False)
    if dlc == "CL-Aggregates":
        blocked["lock66"] = True
    for cab, notch, direction in product((1, 2), range(9), (-1, 1)):
        for flag, value in blocked.items():
            sim = Sim(program, cab, notch, direction, **{flag: value})
            throttle, field = sim.drive()
            assert not (throttle > 0 and field), (dlc, flag, cab, notch, direction)
            if flag in ("pcs", "lock", "master"):
                assert sim.cable.get(4, 0) == 0
    count = 0
    for cab, direction, reverse, missing in product((1, 2), (-1, 1), (False, True), (False, True)):
        sim = Sim(program, cab, 0, direction)
        outgoing = sim.cable
        for notch in (0, 1, 2, 3, 4, 5, 6, 7, 8, 4, 1, 0):
            sim.cable = outgoing
            if missing:
                for _, pin in SUPPORT:
                    outgoing.pop(pin, None)
            sim.notch = notch
            sim.run(sim.lead, "UpdateTractionMU")
            assert outgoing[4] == notch
            line = transfer(transfer(outgoing, 0), 1)
            sim.cable = transfer(line, 0) if reverse else line
            sim.receive()
            assert sim.throttle() == (notch / 8, True)
            assert sim.state["ReverserPosition"] == direction * (-1 if reverse else 1)
            assert sim.state["bEngineRun"] and sim.state["bFuelPumpControl"]
            assert sim.outputs["Simulation_PBLControlModule_MUCableEnergised"]
            count += 1
    for control, pin in SUPPORT[1:]:
        sim = Sim(program, 1, 4, 1)
        sim.controls[control] = False
        sim.run(sim.lead, "UpdateTractionMU")
        assert sim.cable[pin] == 0
        sim.receive()
        if pin in (12, 6):
            assert not sim.throttle()[1]
    print(f"{dlc} replay PASS: {count} notch transitions, {len(blocked) * 36} "
          "interlocks, 3 support switch-off cases")


def run(content, assets, require_receivers=False):
    lead = functions(assets[RVM], FUNCTIONS[RVM])
    lead["binds"] = bindings(assets[RVM])
    driver = functions(assets[DRIVER], FUNCTIONS[DRIVER])
    program = (lead, driver, None, None)
    for cab, notch, direction in product((1, 2), range(9), (-1, 1)):
        sim = Sim(program, cab, notch, direction)
        sim.drive()
        assert sim.cable[4] == notch and sim.local["SetPowerInput"] == notch / 8
        assert sim.local["SetForward"] == (direction == 1)
        assert sim.local["SetReverse"] == (direction == -1)
        assert sim.local["SetEngineRun"] and sim.local["SetGeneratorField"]
        assert sim.local["SetFuelPumpControl"] and sim.radio[3] == notch / 8
        assert sim.radio[1] == (direction == 1) and sim.radio[2] == (direction == -1)
    for speed, master in product((0, 17.8, 18, 25), (True, False)):
        sim = Sim(program, 1, 0, 1, master=master)
        sim.speed = speed
        before = sim.cable.copy()
        sim.run(lead, "UpdateDynamicBrakeMU")
        active = master and speed > 17.88
        assert sim.local["SetDynamicBrakeSetup"] == active
        assert sim.local["SetDynamicBrakeInput"] == (0.625 if active else 0)
        for pcs in (True, False):
            sim.pcs = pcs
            sim.run(lead, "UpdatePowerReductionMU")
            assert sim.local["SetPowerReduction"] == float(pcs)
        assert sim.cable == before
    print("Class 70 replay PASS: 36 cab/direction/notch cases, 8 local brake cases")
    rules = read_rules(content)
    for dlc, (rvm, traction) in RECEIVERS.items():
        path = dlc_path(content, dlc)
        if not path.is_file() and not require_receivers:
            print(f"SKIP: {dlc} not installed")
            continue
        with path.open("rb") as stream:
            pak = Pak(stream)
            pair = (lead, driver, receiver(pak, *rvm), receiver(pak, *traction))
        test_pair(pair, rules, dlc)
