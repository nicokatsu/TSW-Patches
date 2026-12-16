"""Replay BR 145 voice behavior from the newly built BSAAS component."""

from itertools import product
import operator
import re

from tswfix.vm import decode

from .patch import AUDIO, FUNCTIONS

FIELDS = (
    'OverridePressed AcknowledgePressed ZBF_Is_Looping LastZBFPlayCount TotalPlayCount '
    'PZBButtonDuration GenericDelay GenericDelayDefault SoundCuePlayCountMap SoundOrderArray '
    'SoundCueMap SoundCueID_B SoundCueID_F'
).split()
OPERATIONS = {
    'BooleanAND': operator.and_,
    'BooleanOR': operator.or_,
    'Not_PreBool': operator.not_,
    'LessEqual_FloatFloat': operator.le,
    'Greater_FloatFloat': operator.gt,
    'Greater_IntInt': operator.gt,
    'Less_IntInt': operator.lt,
    'EqualEqual_IntInt': operator.eq,
    'NotEqual_IntInt': operator.ne,
    'EqualEqual_NameName': operator.eq,
    'NotEqual_NameName': operator.ne,
    'Subtract_IntInt': operator.sub,
    'Subtract_FloatFloat': operator.sub,
    'Add_IntInt': operator.add,
    'Add_FloatFloat': operator.add,
    'Array_Length': len,
}


class VM:
    """Model audio, button edges and time. Never touch a save or running game."""

    def __init__(self, code):
        self.code = code
        self.play = []
        self.state = {f: 0 for f in FIELDS}
        cues = ['SIFA', 'ZWB', 'ZBF', 'STO', 'AFB']
        self.state.update(SoundOrderArray=cues, SoundCuePlayCountMap=dict.fromkeys(cues, 0),
                          SoundCueMap={k: k for k in cues}, GenericDelayDefault=1.0)
        self.busy = False
        self.enabled = True
        self.state.update({
            'PZBService': True,
            'PZBService.isAcknowledgePressed': False,
            'PZBService.isOverridePressed': False,
        })

    def run(self, fn, **local):
        ops = self.code[fn]
        local.update({'false': False, 'true': True, 'null': None, 'Counter': 0, 'Temp_int_Variable': 0})

        def val(v):
            if v.startswith("'"):
                return v[1:-1]
            if v in self.state:
                return self.state[v]
            if v in local:
                return local[v]
            if v[0].isdigit() or v.startswith('-'):
                return float(v) if '.' in v else int(v)
            if '(' not in v:
                raise ValueError('unresolved ' + v)
            f, rest = v.split('(', 1)
            f = f.split('.')[-1]
            a = re.split(', (?![^()]*\\))', rest[:-1]) if rest != ')' else []
            if f == 'IsValid':
                return val(a[0])
            if f == 'IsVoiceOutputEnabled':
                local[a[0]] = self.enabled
                return
            if f in OPERATIONS:
                return OPERATIONS[f](*map(val, a))
            if f in ['GetIsPlayer', 'IsMTDVoiceOutputEnabled', 'IsPlayerDriven']:
                for k in a:
                    local[k] = True
                return
            if f == 'Map_Find':
                m = val(a[0])
                k = val(a[1])
                local[a[2]] = m.get(k, 0)
                return k in m
            if f == 'Map_Add_New':
                val(a[0])[val(a[1])] = val(a[2])
                return
            if f == 'Array_Get':
                local[a[2]] = val(a[0])[val(a[1])]
                return
            if f == 'IsAnyPzbButtonHoldDown':
                local[a[0]] = self.run(f)['ButtonsHoldDown']
                return
            if f == 'TriggerSound':
                self.run(f, **dict(zip(['TriggerName', 'PlayCount', 'DoLoop', 'Stop'], map(val, a))))
                return
            if f == 'Reset':
                self.run('Reset')
                return
            if f == 'IsPlaying':
                return self.busy
            if f == 'PlaySoundAttached_Component':
                if a[0] == 'SK_Cab_F':
                    self.play.append(val(a[3]))
                return 1
            if f in ['IsComponentTickEnabled', 'SetComponentTickEnabled', 'SetBoolParameter']:
                return True
            raise ValueError((f, a))
        stack = []
        ip = 0
        for _ in range(2000):
            t, ip = ops[ip]
            if t.startswith('return'):
                return local
            if t.startswith('push '):
                stack.append(int(t.split()[-1]))
                continue
            if t.startswith('goto '):
                ip = int(t.split()[-1])
                continue
            if t.startswith('pop'):
                if t == 'pop' or not val(t.split('!')[-1]):
                    ip = stack.pop()
                continue
            if t.startswith('unless'):
                if not val(t.split('!')[-1]):
                    ip = int(t.split()[2])
                continue
            if ' = ' in t:
                k, v = t.split(' = ')
                (self.state if k in self.state else local)[k] = val(v)
            else:
                val(t)
        raise RuntimeError('no return in ' + fn)

    def step(self, dt=0.1, busy=False):
        self.busy = busy
        self.run('UpdateButtonDuration', DeltaSeconds=dt)
        self.run('Update', DeltaTime=dt)

    def press(self, down, button='Override'):
        self.live(down, button)
        self.audio(down, button)

    def live(self, down, button='Override'):
        self.state['PZBService.is' + button + 'Pressed'] = down

    def audio(self, down, button='Override'):
        self.run('OnPZB_' + button, bActive=down)

    def sound(self, cue='ZBF', n=1, loop=False, stop=False):
        self.run('TriggerSound', TriggerName=cue, PlayCount=n, DoLoop=loop, Stop=stop)

    def settle(self, n=30):
        for _ in range(n):
            self.step(0.5)

    def clear(self):
        return (self.state['TotalPlayCount'] == 0
                and not any(self.state['SoundCuePlayCountMap'].values())
                and not self.state['ZBF_Is_Looping'])


def collision(code, button='Override', extra=1, busy=True, playbefore=1):
    m = VM(code)
    m.press(True, button)
    for _ in range(4):
        m.step(0.1, busy)
    m.step()
    m.sound('ZBF', extra)
    for _ in range(playbefore):
        m.step(1.0)
        m.step(1.0)
    m.press(False, button)
    m.settle()
    return m


def simulate(version, btn, mode):
    m = VM(version)
    m.live(True, btn)
    m.settle(1)
    m.audio(True, btn)
    for _ in range(4):
        m.step(0.1, True)
    m.settle(8)
    assert m.play.count('ZBF') >= 2
    prev = len(m.play)
    m.live(False, btn)
    # In the lost-edge case only the live button state goes low.
    if mode == 'late':
        m.audio(False, btn)
        m.audio(True, btn)
    if mode == 'muted':
        m.enabled = False
        m.audio(False, btn)
        m.enabled = True
    if mode == 'regular':
        m.audio(False, btn)
    m.settle(20)
    return (m, len(m.play) - prev)


def baseline(code, button, duration, busy, cue):
    m = VM(code)
    m.press(True, button)
    for i in range(duration):
        m.step(0.1, busy and i < 5)
    stopped = len(m.play)
    m.press(False, button)
    m.settle()
    assert m.clear()
    assert 1 <= len(m.play) and len(m.play) - stopped <= 1 and (set(m.play) == {'ZBF'})
    if cue:
        m.sound(cue, 1)
        m.settle()
        assert m.play[-1] == cue and m.clear()
    return m.play


def run(_content, assets, _require_receivers=False):
    asset = assets[AUDIO]
    code = {asset.exports[i]: decode(asset, i) for i in FUNCTIONS}
    buttons = ("Override", "Acknowledge")
    cues = ("SIFA", "ZBF", "STO", "AFB", "ZWB")
    for args in product(buttons, (1, 2, 3), (True, False), range(5)):
        assert collision(code, *args).clear(), args
    for button, mode in product(buttons, ("lost", "late", "muted", "regular")):
        m, after = simulate(code, button, mode)
        assert m.clear() and after <= int(mode == "late"), (button, mode, after)
        for cue in cues:
            m.sound(cue)
            m.settle(8)
            assert m.play[-1] == cue and m.clear()
        m.press(True, button)
        m.settle(12)
        m.press(False, button)
        m.settle()
        assert m.clear()
    for n in (100, 101, 102, 120):
        m = VM(code)
        m.state["SoundCuePlayCountMap"]["ZBF"] = n
        m.state.update(TotalPlayCount=1, ZBF_Is_Looping=True, LastZBFPlayCount=101)
        m.settle()
        assert m.clear() and not m.play
    for cue in ("SIFA", "ZWB"):
        m = VM(code)
        m.sound(cue, 0, True)
        m.settle(16)
        assert m.play == [cue] * 6
        m.sound(cue, 0, False, True)
        m.settle()
        assert m.clear() and m.play == [cue] * 6
    for button in buttons:
        m = VM(code)
        m.live(True, button)
        m.step()
        m.live(False, button)
        m.step()
        m.audio(True, button)
        m.step()
        m.audio(False, button)
        m.settle()
        assert m.play == ["ZBF"] and m.clear()
        m = VM(code)
        m.state["PZBService"] = False
        m.press(True, button)
        m.settle()
        assert len(m.play) == 1 and m.clear()
        m = VM(code)
        m.press(True, button)
        m.settle(32)
        assert len(m.play) > 5
        m.press(False, button)
        m.settle()
        assert m.clear()
    for args in product(buttons, (0, 1, 2, 3, 8, 15, 50, 150), (False, True), ("", *cues)):
        baseline(code, *args)
    print("BR145 replay PASS: 60 overlaps, 8 release cases, 192 normal sequences, "
          "legacy counts, other loops, invalid service, short and held presses")
