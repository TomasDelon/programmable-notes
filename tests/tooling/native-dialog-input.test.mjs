import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const prelude = `
import ast
import os
from pathlib import Path
import tempfile
source = Path('scripts/native-dialog.py').read_text()
tree = ast.parse(source)
definitions = [node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name in ('location_input_text', 'location_echo_shape', 'location_accept_label')]
namespace = {}
# Execute only the actual pure production functions, never GTK imports/actions.
exec(compile(ast.Module(body=definitions, type_ignores=[]), '<native-dialog-pure>', 'exec'), namespace)
`;
function run(program) {
  const result = spawnSync('python3', ['-c', prelude + program], {
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'PASS\n');
}

test('GTK null-label contract uses Open for folder selection and Save only for file saving', () => {
  run(`
label = namespace['location_accept_label']
# GTK 3.24.41 gtkfilechoosernative.c show_dialog, blob
# 76f7cb6da89b33bad30f9cc934e4e1eddb4463ac: SAVE ? _Save : _Open.
assert label('choose-folder', 'Choose local vault') == 'Open'
assert label('choose-folder', 'Save source as') == 'Open'
assert label('choose', 'Open source') == 'Open'
assert label('choose', 'Save source as') == 'Save'
for action in ('cancel', 'button', '', 'unknown'):
    try:
        label(action, 'Save source as')
    except ValueError:
        pass
    else:
        raise AssertionError('unknown chooser mode accepted')
assignments = [node for node in ast.walk(tree) if isinstance(node, ast.Assign) and any(isinstance(target, ast.Name) and target.id == 'accept' for target in node.targets)]
assert len(assignments) == 1
assert ast.unparse(assignments[0].value) == 'location_accept_label(mode, title)'
assert "if click(accept):" in source
print('PASS')
`);
});

test('folder input requests its explicit separator without changing the selected directory or file input', () => {
  run(`
typed = namespace['location_input_text']
with tempfile.TemporaryDirectory(prefix='pn-dialog-input-') as root:
    folder = Path(root) / 'vault space é'
    folder.mkdir()
    original = str(folder)
    assert typed('choose-folder', original) == original + '/'
    assert os.path.samefile(original, typed('choose-folder', original))
    assert typed('choose-folder', original + '/') == original + '/'
    assert typed('choose-folder', original + '//') == original + '//'
    assert typed('choose-folder', '/') == '/'
    assert typed('choose-folder', '//preserved-leading/path') == '//preserved-leading/path/'
    for value in (original, original + '/', '/file with space.mdx', '/raw\\nname.mdx'):
        assert typed('choose', value) == value
print('PASS')
`);
});

test('echo mismatch diagnosis returns only closed shapes and no marker shape for exact equality', () => {
  run(`
shape = namespace['location_echo_shape']
expected = '/private-sentinel/vault/'
cases = (
    (None, 'not_focused'),
    ('', 'empty'),
    (expected[:-1], 'missing_separator'),
    (expected + '/', 'extra_separator'),
    ('/private-sentinel/', 'shorter_prefix'),
    (expected + 'other', 'longer_prefix'),
    ('unrelated-private-sentinel', 'different'),
    (object(), 'different'),
)
for value, wanted in cases:
    result = shape(value, expected)
    assert result == wanted
    assert 'private-sentinel' not in result
assert shape(expected, expected) is None
assert shape('/', '/') is None
print('PASS')
`);
});

test('real helper types and checks one exact folder input with unchanged input timing and query count', () => {
  run(`
def assert_contract(text):
    parsed = ast.parse(text)
    calls = [node for node in ast.walk(parsed) if isinstance(node, ast.Call)]
    types = [node for node in calls if isinstance(node.func, ast.Name) and node.func.id == 'command' and node.args and isinstance(node.args[0], ast.Constant) and node.args[0].value == 'type']
    assert len(types) == 1
    assert [node.value for node in types[0].args[:-1]] == ['type', '--clearmodifiers', '--delay', '1', '--']
    assert ast.dump(types[0].args[-1]) == ast.dump(ast.Name(id='typed_path', ctx=ast.Load()))
    focused = [node for node in calls if isinstance(node.func, ast.Name) and node.func.id == 'focused_entry_text']
    assert len(focused) == 4
    assignment = [node for node in ast.walk(parsed) if isinstance(node, ast.Assign) and any(isinstance(target, ast.Name) and target.id == 'typed_path' for target in node.targets)]
    assert len(assignment) == 1 and ast.unparse(assignment[0].value) == 'location_input_text(mode, argument)'
    final_read = [node for node in ast.walk(parsed) if isinstance(node, ast.Assign) and any(isinstance(target, ast.Name) and target.id == 'observed_echo' for target in node.targets)]
    assert len(final_read) == 1 and ast.unparse(final_read[0].value) == 'focused_entry_text()'
    assert any(isinstance(node, ast.While) and ast.unparse(node.test) == 'focused_entry_text() != typed_path and time.monotonic() < deadline' for node in ast.walk(parsed))
    assert any(isinstance(node, ast.Assert) and ast.unparse(node.test) == 'observed_echo == typed_path' and isinstance(node.msg, ast.Constant) and node.msg.value == 'Native location entry did not echo the exact fixture path' for node in ast.walk(parsed))
    mismatch = [node for node in ast.walk(parsed) if isinstance(node, ast.If) and ast.unparse(node.test) == 'observed_echo != typed_path']
    assert len(mismatch) == 1 and len(mismatch[0].body) == 1
    marker = mismatch[0].body[0].value
    assert isinstance(marker, ast.Call) and ast.unparse(marker.func) == 'print'
    assert ast.unparse(marker.args[0]) == "'NATIVE_DIALOG_ECHO_SHAPE=' + location_echo_shape(observed_echo, typed_path)"
    assert len(marker.keywords) == 1 and marker.keywords[0].arg == 'file' and ast.unparse(marker.keywords[0].value) == 'sys.stderr'
    assert any(isinstance(node, ast.Assign) and any(isinstance(target, ast.Name) and target.id == 'deadline' for target in node.targets) and ast.unparse(node.value) == 'time.monotonic() + 30' for node in ast.walk(parsed))
    assert "command('key', '--clearmodifiers', 'Return')" in text
    assert "assert dialog_dismissed, f'Native dialog did not acknowledge {mode}: {title}'" in text
assert_contract(source)
for old, new in (
    ("'--', typed_path)", "'--', argument)"),
    ('focused_entry_text() != typed_path', 'focused_entry_text() != argument'),
    ('observed_echo == typed_path', 'observed_echo == argument'),
    ('observed_echo == typed_path', 'observed_echo.startswith(typed_path)'),
    ("'--delay', '1'", "'--delay', '10'"),
    ('time.monotonic() + 30', 'time.monotonic() + 31'),
    ('observed_echo = focused_entry_text()', 'observed_echo = focused_entry_text()\\n    focused_entry_text()'),
):
    assert old in source
    try:
        assert_contract(source.replace(old, new))
    except (AssertionError, SyntaxError):
        pass
    else:
        raise AssertionError('mutated input contract was accepted')
print('PASS')
`);
});

test('actual AT-SPI click records only closed observations without repeating an acknowledged action', () => {
  run(`
import contextlib
import io
from types import SimpleNamespace
definition = next(node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == 'click')
class App:
    def get_process_id(self): return 7
    def __iter__(self): return iter([SimpleNamespace(name='PRIVATE_TITLE')])
class Button:
    def __init__(self, result): self.result = result; self.calls = 0
    def queryAction(self): return self
    def doAction(self, index):
        assert index == 0
        self.calls += 1
        if isinstance(self.result, Exception): raise self.result
        return self.result
for result, expected in ((None, 'not_found'), (False, 'action_rejected'), (True, 'action_acknowledged'), (RuntimeError('PRIVATE_PATH_TOKEN'), 'action_error')):
    button = None if result is None else Button(result)
    env = {'pid': 7, 'title': 'PRIVATE_TITLE', 'accept_state': 'not_attempted', 'accept_lookup': 'PRIVATE_STALE_LOOKUP', 'pyatspi': SimpleNamespace(Registry=SimpleNamespace(getDesktop=lambda index: [App()])), 'find': lambda app, name: button}
    exec(compile(ast.Module(body=[definition], type_ignores=[]), '<actual-click>', 'exec'), env)
    output = io.StringIO()
    with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
        clicked = env['click']('PRIVATE_BUTTON_NAME')
    assert clicked is (result is True)
    assert env['accept_state'] == expected
    assert env['accept_lookup'] == 'button_not_found'
    assert output.getvalue() == ''
    if button is not None: assert button.calls == 1
# Actual chooser loop must break immediately after the first acknowledged click.
loops = [node for node in ast.walk(tree) if isinstance(node, ast.While) and any(isinstance(child, ast.Call) and isinstance(child.func, ast.Name) and child.func.id == 'click' for child in ast.walk(node))]
assert len(loops) == 1
ack = next(node for node in loops[0].body if isinstance(node, ast.If) and ast.unparse(node.test) == 'click(accept)')
assert len(ack.body) == 1 and isinstance(ack.body[0], ast.Break)
print('PASS')
`);
});

test('actual click targets only the unique owned dialog and refuses ambiguity before any action', () => {
  run(`
from types import SimpleNamespace
definition = next(node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == 'click')
class Button:
    def __init__(self): self.calls = 0
    def queryAction(self): return self
    def doAction(self, index): self.calls += 1; return True
class Window:
    def __init__(self, name): self.name = name; self.button = Button()
class App:
    def __init__(self, pid, children): self.pid = pid; self.children = children
    def get_process_id(self): return self.pid
    def __iter__(self): return iter(self.children)
owned = Window('Choose local vault')
wrong = Window('PRIVATE_OTHER_WINDOW')
duplicate = Window('Choose local vault')
cases = (
    ([App(7, [wrong, owned])], True, False, [owned]),
    ([App(7, [wrong])], False, False, []),
    ([App(8, [owned])], False, False, []),
    ([App(7, [owned, duplicate])], False, True, []),
    ([App(7, [owned]), App(7, [duplicate])], False, True, []),
)
for apps, expected, ambiguous, visited in cases:
    for window in (owned, wrong, duplicate): window.button.calls = 0
    seen = []
    def find(node, name):
        assert name == 'Open'
        seen.append(node)
        return node.button
    env = {'pid': 7, 'title': 'Choose local vault', 'accept_state': 'not_attempted', 'pyatspi': SimpleNamespace(Registry=SimpleNamespace(getDesktop=lambda index: apps)), 'find': find}
    exec(compile(ast.Module(body=[definition], type_ignores=[]), '<actual-scoped-click>', 'exec'), env)
    failed = False
    try: result = env['click']('Open')
    except AssertionError as error:
        failed = True
        assert str(error) == 'Ambiguous native accessibility dialogs'
    assert failed is ambiguous
    if not ambiguous: assert result is expected
    assert seen == visited
    assert owned.button.calls == int(expected)
    assert wrong.button.calls == duplicate.button.calls == 0
print('PASS')
`);
});

test('accept-state marker uses the existing final read only for failed chooser dismissal', () => {
  run(`
import contextlib
import io
from types import SimpleNamespace
initial = next(node for node in tree.body if isinstance(node, ast.Assign) and any(isinstance(target, ast.Name) and target.id == 'accept_state' for target in node.targets))
assert ast.literal_eval(initial.value) == 'not_attempted'
lookup_initial = next(node for node in tree.body if isinstance(node, ast.Assign) and any(isinstance(target, ast.Name) and target.id == 'accept_lookup' for target in node.targets))
assert ast.literal_eval(lookup_initial.value) == 'not_attempted'
final_read = next(index for index, node in enumerate(tree.body) if isinstance(node, ast.Assign) and any(isinstance(target, ast.Name) and target.id == 'dialog_dismissed' for target in node.targets))
tail = tree.body[final_read:]
assert len([node for node in ast.walk(ast.Module(body=tail, type_ignores=[])) if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == 'window']) == 1
assert sum('NATIVE_DIALOG_ACCEPT_STATE=' in ast.unparse(node) for node in tree.body) == 1
assert sum('NATIVE_DIALOG_ACCEPT_LOOKUP=' in ast.unparse(node) for node in tree.body) == 1
for mode in ('choose', 'choose-folder', 'cancel', 'button'):
    for dismissed in (True, False):
        for state in ('not_attempted', 'not_found', 'action_error', 'action_rejected', 'action_acknowledged'):
            for lookup in ('not_attempted', 'dialog_not_found', 'button_not_found', 'button_unreadable', *('button_flags_' + format(bits, '04b') for bits in range(16))):
                output = io.StringIO()
                env = {'window': lambda: None if dismissed else 'PRIVATE_WINDOW', 'mode': mode, 'title': 'PRIVATE_TITLE', 'argument': 'PRIVATE_PATH_TOKEN', 'pid': 7, 'accept_state': state, 'accept_lookup': lookup, 'sys': SimpleNamespace(stderr=output), 'json': __import__('json')}
                failed = False
                with contextlib.redirect_stdout(io.StringIO()):
                    try: exec(compile(ast.Module(body=tail, type_ignores=[]), '<actual-final-read>', 'exec'), env)
                    except AssertionError: failed = True
                assert failed is (not dismissed)
                expected = 'NATIVE_DIALOG_ACCEPT_STATE=' + state + '\\nNATIVE_DIALOG_ACCEPT_LOOKUP=' + lookup + '\\n' if not dismissed and mode in ('choose', 'choose-folder') else ''
                assert output.getvalue() == expected
                assert 'PRIVATE' not in output.getvalue()
print('PASS')
`);
});

test('actual button lookup records only existing native state flags and preserves eligibility', () => {
  run(`
from types import SimpleNamespace
definition = next(node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == 'find')
class State:
    def __init__(self, bits, failure=False): self.bits = bits; self.failure = failure; self.calls = []
    def contains(self, flag):
        self.calls.append(flag)
        if self.failure: raise RuntimeError('PRIVATE_STATE_TOKEN')
        return self.bits[flag]
class Node:
    def __init__(self, role='push button', name='_Open', bits=(False,)*4, failure=False, state_failure=False, children=()):
        self.role = role; self.name = name; self.state = State(bits, state_failure); self.failure = failure; self.children = children; self.reads = 0
    def getRoleName(self): return self.role
    def getState(self):
        self.reads += 1
        if self.failure: raise RuntimeError('PRIVATE_GETSTATE_TOKEN')
        return self.state
    def __iter__(self): return iter(self.children)
env = {'accept_lookup': 'button_not_found', 'pyatspi': SimpleNamespace(STATE_VISIBLE=0, STATE_SHOWING=1, STATE_ENABLED=2, STATE_SENSITIVE=3)}
exec(compile(ast.Module(body=[definition], type_ignores=[]), '<actual-find>', 'exec'), env)
for value in range(16):
    bits = tuple(bool(value & (1 << (3-index))) for index in range(4))
    node = Node(bits=bits)
    env['accept_lookup'] = 'button_not_found'
    result = env['find'](node, 'Open')
    assert result is (node if all(bits) else None)
    assert env['accept_lookup'] == 'button_flags_' + format(value, '04b')
    assert node.reads == 1 and node.state.calls == [0, 1, 2, 3]
for node in (Node(failure=True), Node(state_failure=True)):
    env['accept_lookup'] = 'button_not_found'
    assert env['find'](node, 'Open') is None
    assert env['accept_lookup'] == 'button_unreadable'
    assert node.reads == 1
for node in (Node(role='label'), Node(name='PRIVATE_OTHER_BUTTON')):
    env['accept_lookup'] = 'button_not_found'
    assert env['find'](node, 'Open') is None
    assert env['accept_lookup'] == 'button_not_found' and node.reads == 0
first = Node(bits=(False, False, False, False))
last = Node(bits=(True, False, True, False))
root = Node(role='dialog', children=(first, last))
assert env['find'](root, 'Open') is None
assert env['accept_lookup'] == 'button_flags_1010'
# Reset happens before each click, including missing owned-title dialogs.
click = next(node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == 'click')
class App:
    def get_process_id(self): return 7
    def __iter__(self): return iter([])
env.update(pid=7, title='Choose local vault', accept_state='not_attempted')
env['pyatspi'].Registry = SimpleNamespace(getDesktop=lambda index: [App()])
exec(compile(ast.Module(body=[click], type_ignores=[]), '<actual-click>', 'exec'), env)
assert env['click']('Open') is False
assert env['accept_lookup'] == 'dialog_not_found'
print('PASS')
`);
});

test('actual chooser flow removes only one verified inline suffix and otherwise sends no BackSpace or acceptance', () => {
  run(`
from types import SimpleNamespace
import io
expected = '/synthetic/vault/'
flags = ('FOCUSED','EDITABLE','VISIBLE','SHOWING','ENABLED','SENSITIVE')
class Entry:
    name = 'Location'
    def __init__(self, case): self.case=case; self.value=''; self.selection=(0,0); self.count=0; self.selection_reads=0
    def getState(self): return SimpleNamespace(contains=lambda flag: flag != self.case.get('missing_flag'))
    def queryText(self): return self
    def getText(self,start,end): return self.value[start:] if end == -1 else self.value[start:end]
    def getNSelections(self):
        self.selection_reads+=1
        if self.case.get('window_changes_second') and self.selection_reads == 2: active_window[0]='foreign'
        return 0 if self.case.get('selection_disappears') and self.selection_reads>1 else self.count
    def getSelection(self,index):
        assert index==0
        if self.case.get('selection_error'): raise RuntimeError('PRIVATE_SELECTION_ERROR')
        return self.selection
    def __iter__(self): return iter(())
class Container:
    def __init__(self,name,children,pid=None): self.name=name; self.children=children; self.pid=pid
    def getState(self): return SimpleNamespace(contains=lambda flag: False)
    def get_process_id(self): return self.pid
    def __iter__(self): return iter(self.children)
chooser = next(node for node in tree.body if isinstance(node,ast.If) and ast.unparse(node.test) == "mode in ('choose', 'choose-folder')")
start = next(i for i,node in enumerate(chooser.body) if isinstance(node,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='typed_path' for t in node.targets))
end = next(i for i,node in enumerate(chooser.body) if isinstance(node,ast.Expr) and isinstance(node.value,ast.Call) and ast.unparse(node.value) == "command('key', '--clearmodifiers', 'Return')")
flow = ast.Module(body=chooser.body[start:end+1],type_ignores=[])
definitions=[node for node in tree.body if isinstance(node,ast.FunctionDef) and node.name in ('location_input_text','location_echo_shape','focused_location_entry','focused_entry_text','selected_location_completion','clear_selected_location_completion','location_window_current')]
cases = [
 {'name':'verified','accept':True,'clear':True},
 {'name':'exact','observed':expected,'accept':True},
 {'name':'prefix-only','count':0}, {'name':'multiple','count':2},
 {'name':'before-prefix','range':(len(expected)-1,len(expected)+6)},
 {'name':'partial','range':(len(expected),len(expected)+5)},
 {'name':'reversed','range':(len(expected)+6,len(expected))},
 {'name':'negative','range':(-1,len(expected)+6)},
 {'name':'past-end','range':(len(expected),len(expected)+7)},
 {'name':'noninteger','range':(True,len(expected)+6)},
 {'name':'different','observed':'/unrelated/path/'},
 {'name':'unselected-longer','count':0},
 {'name':'stale-entry','stale':True}, {'name':'ambiguous-entry','ambiguous':True},
 {'name':'ambiguous-dialog','dialogs':2}, {'name':'foreign','pid':8},
 {'name':'window-mismatch','active':'foreign'},
 {'name':'window-changes-during-second-selection','window_changes_second':True},
 {'name':'selection-disappears','selection_disappears':True},
 {'name':'selection-error','selection_error':True},
 {'name':'recompletion','recompletion':True,'clear':True},
 {'name':'after-key-mismatch','after_key_mismatch':True,'clear':True},
 {'name':'window-changes-after-key','after_key_window_change':True,'clear':True},
 {'name':'file-chooser','mode':'choose'},
 *({'name':'missing-'+flag,'missing_flag':flag,'no_type':True} for flag in flags),
]
for case in cases:
 active_window=['owned']
 entry=Entry(case); replacement=Entry(case); commands=[]; now=[0]; typed=[False]
 def desktop(index):
    node=replacement if case.get('stale') and typed[0] else entry
    children=[node,Entry(case)] if case.get('ambiguous') else [node]
    return [Container('application',[Container('Choose local vault',children)] * case.get('dialogs',1),case.get('pid',7))]
 def command(*args):
    commands.append(args)
    if args[0]=='getactivewindow': return case.get('active',active_window[0])
    if args[0]=='type':
       typed[0]=True
       for node in (entry,replacement):
          node.value=case.get('observed',expected+'child/')
          node.count=case.get('count',1)
          node.selection=case.get('range',(len(expected),len(node.value)))
    elif args[0]=='key' and args[-1]=='BackSpace':
       assert entry.count==1 and entry.selection==(len(expected),len(entry.value))
       entry.value=entry.value[:entry.selection[0]];entry.count=0
       if case.get('recompletion'): entry.value+='again/';entry.count=1;entry.selection=(len(expected),len(entry.value))
       if case.get('after_key_mismatch'): entry.value=entry.value[:-1]
       if case.get('after_key_window_change'): active_window[0]='foreign'
    return ''
 def sleep(seconds): now[0]+=10
 env={'pid':7,'title':'Choose local vault','mode':case.get('mode','choose-folder'),'argument':expected,'wid':'owned','deadline':30,'window':lambda:'owned','command':command,'time':SimpleNamespace(monotonic=lambda:now[0],sleep=sleep),'sys':SimpleNamespace(stderr=io.StringIO()),'pyatspi':SimpleNamespace(Registry=SimpleNamespace(getDesktop=desktop),**{'STATE_'+flag:flag for flag in flags})}
 exec(compile(ast.Module(body=definitions,type_ignores=[]),'<actual-selected-completion>','exec'),env)
 failed=False
 try: exec(compile(flow,'<actual-chooser-input>','exec'),env)
 except AssertionError: failed=True
 assert failed is (not case.get('accept',False)), case['name']
 backspaces=[args for args in commands if args[0]=='key' and args[-1]=='BackSpace']
 returns=[args for args in commands if args[0]=='key' and args[-1]=='Return']
 assert len(backspaces)==(1 if case.get('clear') else 0), case['name']
 assert len(returns)==(1 if case.get('accept') else 0), case['name']
 assert env['sys'].stderr.getvalue().count('NATIVE_DIALOG_COMPLETION_SUFFIX_CLEARED')==(1 if case.get('clear') and case.get('accept') else 0),case['name']
 if case.get('no_type') or case.get('ambiguous') or case.get('dialogs') or case.get('pid'):
    assert not typed[0],case['name']
print('PASS')
 `);
});

test('native button lookup accepts both AT-SPI role spellings with all visibility guards', () => {
  run(`
from types import SimpleNamespace
namespace['pyatspi'] = SimpleNamespace(STATE_VISIBLE=1, STATE_SHOWING=2, STATE_ENABLED=3, STATE_SENSITIVE=4)
node = next(node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == 'find')
exec(compile(ast.Module(body=[node], type_ignores=[]), '<native-dialog-find>', 'exec'), namespace)
class Button:
    name = '_Open'
    def __init__(self, role, missing=None): self.role, self.missing = role, missing
    def getRoleName(self): return self.role
    def getState(self): return self
    def contains(self, flag): return flag != self.missing
    def __iter__(self): return iter(())
find = namespace['find']
for role in ('button', 'push button'):
    button = Button(role)
    assert find(button, 'Open') is button, role
    for missing in (1, 2, 3, 4): assert find(Button(role, missing), 'Open') is None
assert find(Button('menu item'), 'Open') is None
assert find(Button('button'), 'Save') is None
print('PASS')
`);
});
