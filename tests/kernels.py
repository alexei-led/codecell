# /// script
# dependencies = ["pytest==9.2.0", "pytest-xdist==3.9.0"]
# ///
"""Drives both kernels over their pipes, standing in for the mod: uv run tests/kernels.py

One table of behaviours, a column per language. A scenario is a list of cells run in turn.
"""

import atexit
import json
import os
import re
import select
import shutil
import subprocess
import sys
import threading
import time
import venv
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

import pytest

KERNELS = Path(__file__).resolve().parent.parent / "kernel"
ARGV = {
    "py": ["sh", str(KERNELS / "start.sh"), sys.executable, "-u", str(KERNELS / "python.py")],
    "ts": [
        *("sh", str(KERNELS / "start.sh"), "sh", str(KERNELS / "bun.sh")),
        *("bun", "--no-install", "--no-env-file", str(KERNELS / "bun.ts")),
    ],
}
# python.py gives a cell that does not unwind 5 s, and its last-resort timer twice that.
# The tests that wait it out get 1 s.
SHORT_GRACE = """import sys
at = sys.argv[1]
source = open(at).read()
assert "KILL_GRACE = 5 " in source
code = compile(source.replace("KILL_GRACE = 5 ", "KILL_GRACE = 1 "), at, "exec")
exec(code, {"__name__": "__main__", "__file__": at})
"""
ARGV["system py"] = ["/usr/bin/python3", "-u", ARGV["py"][-1]]
ARGV["py, short grace"] = [*ARGV["py"][:-1], "-c", SHORT_GRACE, ARGV["py"][-1]]
HANG = 20  # seconds after which a silent kernel is killed, so a bug fails instead of hanging


def ran(call):
    return {"text": f"ran {call['input']['command']}", "data": {"n": 1}}


def refused(_call):
    return {"error": "denied"}


def slowly(_call):
    time.sleep(0.8)
    return {"text": ""}


def saved_to_a_file(_call):
    """What Claude Code gives for a long output: the start of it, and the file with all of it."""
    return {"text": "the start", "data": {"stdout": "the start"}, "saved": __file__}


def echo(call):
    return {"text": call["tool"], "data": [call["tool"]]}


def by_command(call):
    """`bad` runs and fails, `no` is refused, any other runs."""
    command = call["input"]["command"]
    errors = {"bad": "Exit code 2\nboom", "no": "Permission to use Bash has been denied."}
    return {"error": errors[command]} if command in errors else ran(call)


def says(text):
    return lambda _call: {"text": text}


class Files:
    """Stands in for Read and Edit. `no` in a new text is refused."""

    def __init__(self):
        self.calls = []

    def __call__(self, call):
        given = call["input"]
        self.calls.append(call["tool"])
        path = Path(given["file_path"])
        if call["tool"] == "Read":
            return {"text": "", "data": {"file": {"filePath": str(path)}}}
        if "no" in given["new_string"]:
            return {"error": "denied"}
        if given["old_string"] not in path.read_text():
            return {"error": "<tool_use_error>String to replace not found in file."}
        path.write_text(path.read_text().replace(given["old_string"], given["new_string"]))
        return {"text": "ok"}


def interrupt(_call):
    """The mod's answer to Esc: an interrupt, and no result."""
    return None


@dataclass
class Cell:
    code: str
    out: str | None = None  # the exact output
    has: tuple = ()
    lacks: tuple = ()
    ok: bool = True
    stopped: str | None = None
    lost: bool = False
    timeout: float = 10
    reply: object = ran


class Kernel:
    def __init__(self, language, cwd, job=False, temp=None, pipe_errors=False):
        env = ["env", *(["CODECELL_JOB=1"] if job else []), *([f"TMPDIR={temp}"] if temp else [])]
        self.process = subprocess.Popen(
            [*env, *ARGV[language]],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE if pipe_errors else None,
            encoding="utf-8",
            errors="backslashreplace",  # half of an emoji, as JSON.stringify sends it
            cwd=cwd,
        )
        self.cells = 0
        atexit.register(self.process.terminate)  # a failed test leaves no interpreter
        self.ready = json.loads(self.process.stdout.readline())

    def send(self, message):
        self.process.stdin.write(json.dumps(message, ensure_ascii=False) + "\n")
        self.process.stdin.flush()

    def run(self, cell):
        """The kernel's `done` message for the cell."""
        self.cells += 1
        self.send({"type": "exec", "id": self.cells, "code": cell.code, "timeout": cell.timeout})
        # Not kill: start.sh could not pass it on, and the interpreter would hold the pipe.
        watchdog = threading.Timer(HANG, self.process.terminate)
        watchdog.start()
        try:
            for line in self.process.stdout:
                message = json.loads(line)
                if message["type"] == "done" and message["id"] == self.cells:
                    return message
                if message["type"] == "call":
                    answer = cell.reply(message)
                    self.send(
                        {"type": "interrupt"} if answer is None else {"type": "result", "id": message["id"], **answer}
                    )
        finally:
            watchdog.cancel()
        pytest.fail("the kernel exited before the cell was done")

    def check(self, cell):
        done = self.run(cell)
        out = done["output"]
        assert done["ok"] is cell.ok, out
        assert (done.get("stopped"), bool(done.get("lost"))) == (cell.stopped, cell.lost), out
        if cell.lost:
            self.process.wait(5)
        if cell.out is not None:
            assert out == cell.out
        for part in cell.has:
            assert part in out
        for part in cell.lacks:
            assert part not in out
        return done

    def close(self):
        """What the mod going away looks like. The kernel must exit."""
        self.process.stdin.close()
        try:
            return self.process.wait(5)
        finally:
            self.process.terminate()


@pytest.fixture(scope="session")
def project(tmp_path_factory):
    folder = tmp_path_factory.mktemp("project")
    (folder / "local.py").write_text("NAME = 'local'")
    (folder / "local.ts").write_text("export default 'local' as string")
    (folder / "node_modules/dep").mkdir(parents=True)
    (folder / "node_modules/dep/index.js").write_text("module.exports = 'package'")
    return folder


@pytest.fixture(scope="session")
def shared(project):
    """One kernel per language for every scenario: starting one is the slow part."""
    kernels = {}

    def get(language):
        if language not in kernels or kernels[language].process.poll() is not None:
            kernels[language] = Kernel(language, project)
        return kernels[language]

    yield get
    for kernel in kernels.values():
        kernel.close()


def table(rows):
    return [
        pytest.param(language, cells, id=f"{language}: {name}")
        for name, columns in rows.items()
        for language, cells in columns.items()
    ]


# 10,000 bytes at each end stay.
BIG = {"has": ("bytes cut, lines 1112 to 19091. All of it is in ", "line 1110\n", "line 19999\n")}
WHOLE = len(Path(__file__).read_text())

SCENARIOS = {
    "the last expression is printed and variables stay": {
        "py": [Cell("x = 20\nx + 1", "21\n"), Cell("x * 2", "40\n")],
        "ts": [Cell("const x: number = 20; x + 1", "21\n"), Cell("x * 2", "40\n")],
    },
    "output of child processes stays in order": {
        "py": [Cell("import subprocess\nprint('a')\nsubprocess.run(['echo','b'])\nprint('c')", "a\nb\nc\n")],
        "ts": [Cell("console.log('a'); Bun.spawnSync(['echo','b'],{stdout:'inherit'}); console.log('c')", "a\nb\nc\n")],
    },
    "an error quotes the cell's line, not the kernel's": {
        # The card reads the failing line from `"<cell N>", line L`.
        "py": [
            Cell(
                "def f():\n    return 1/0\nf()",
                ok=False,
                has=("return 1/0", '>", line 3, in <module>'),
                lacks=("python.py",),
            )
        ],
        "ts": [
            Cell(
                "function f() { throw new TypeError('bad') }\nf()",
                ok=False,
                has=("TypeError: bad", "in f: throw new TypeError"),
                lacks=("bun-worker",),
            )
        ],
    },
    # The mod tells the model so, to run only the rest again.
    "what ran before an error stays": {
        "py": [Cell("a = 1\nb = 1 / 0", ok=False), Cell("a", "1\n")],
        "ts": [Cell("const a = 1\nnull.x", ok=False), Cell("a", "1\n")],
    },
    "a syntax error is reported": {
        "py": [Cell("y =", ok=False, has=("SyntaxError",), lacks=("python.py",))],
        "ts": [Cell("for (const x of [1,2) { }", ok=False, has=('Expected "]"',), lacks=("bun-worker",))],
    },
    "the project's own modules import": {
        "py": [Cell("import local; local.NAME", "'local'\n")],
        "ts": [
            Cell(
                "import a from './local.ts'; import b from 'dep'; import { join } from 'node:path'; join(a, b)",
                "local/package\n",
            )
        ],
    },
    "a tool call gives its text and data": {
        "py": [Cell("r = bash('ls')\nprint(r, r.data)", "ran ls {'n': 1}\n")],
        "ts": [Cell("const r = await bash('ls'); console.log(`${r}`, r.data.n, r.trim())", "ran ls 1 ran ls\n")],
    },
    "a long command output arrives whole": {
        "py": [Cell("r = bash('x'); print(len(r), len(r.stdout))", f"{WHOLE} {WHOLE}\n", reply=saved_to_a_file)],
        "ts": [
            Cell(
                "const r = await bash('x'); console.log(r.length, r.data.stdout.length)",
                f"{WHOLE} {WHOLE}\n",
                reply=saved_to_a_file,
            )
        ],
    },
    # The names the mod's bridge answers to.
    "jobs() and stop() reach the mod": {
        "py": [Cell("print(jobs(), stop('job1'))", "['@jobs'] @stop\n", reply=echo)],
        "ts": [Cell("console.log(JSON.stringify(await jobs()), await stop('job1'))", '["@jobs"] @stop\n', reply=echo)],
    },
    # JSON leaves U+2028 as it is, and some readers end a line there.
    "a line separator in code and results is text": {
        "py": [Cell("print(len(bash('a\u2028b')), len('\u2028'))", "7 1\n")],
        "ts": [Cell("console.log((await bash('a\u2028b')).length, '\u2028'.length)", "7 1\n")],
    },
    "a refused tool call raises ToolError": {
        "py": [Cell("try:\n    bash('x')\nexcept ToolError as e:\n    print(e)", "Bash: denied\n", reply=refused)],
        "ts": [
            Cell(
                "try { await bash('x') } catch (e) { console.log(e instanceof ToolError, e.message) }",
                "true Bash: denied\n",
                reply=refused,
            )
        ],
    },
    "tool calls run in parallel, and each gets its own reply": {
        "py": [
            Cell(
                "from concurrent.futures import ThreadPoolExecutor as T\n"
                "print(''.join(r[-1] for r in T(8).map(bash, 'abcdefgh')))",
                "abcdefgh\n",
            )
        ],
        "ts": [
            Cell("(await Promise.all([...'abcdefgh'].map(c => bash(c)))).map(r => r.at(-1)).join('')", "abcdefgh\n")
        ],
    },
    "time waiting on a tool is not limited": {
        "py": [Cell("bash('x')\nprint('fine')", "fine\n", timeout=0.5, reply=slowly)],
        "ts": [Cell("await bash('x'); 'fine'", "fine\n", timeout=0.5, reply=slowly)],
    },
    "big output is cut, and the next cell finds all of it in a file": {
        "py": [
            Cell("for i in range(20000): print('line', i)", **BIG),
            Cell(
                "import glob, tempfile\n[whole] = glob.glob(tempfile.gettempdir() + '/cell-*.txt')\n"
                "open(whole).read().split('\\n')[10000]",
                "'line 10000'\n",
            ),
            Cell("print('y' * 200000)", has=("[180001 bytes cut, lines 1 to 1. ",)),
        ],
        "ts": [
            Cell("for (let i = 0; i < 20000; i++) console.log('line', i)", **BIG),
            Cell(
                "const { tmpdir } = await import('node:os'), [whole] = new Bun.Glob('cell-*.txt').scanSync(tmpdir());\n"
                "(await Bun.file(`${tmpdir()}/${whole}`).text()).split('\\n')[10000]",
                "line 10000\n",
            ),
        ],
    },
    "the time limit stops code; python keeps variables, ts says they are lost": {
        "py": [
            Cell(
                "kept = 1\nimport time\nwhile True: time.sleep(9)",
                ok=False,
                stopped="timeout",
                timeout=0.3,
                has=("time limit of 0.3 s",),
            ),
            Cell("kept", "1\n"),
        ],
        "ts": [
            Cell("while (true) {}", ok=False, stopped="timeout", lost=True, timeout=0.3, has=("time limit of 0.3 s",)),
        ],
    },
    "an interrupt stops code; python keeps variables, ts says they are lost": {
        "py": [
            Cell(
                "kept = 2\nimport time\nbash('go')\ntime.sleep(30)",
                ok=False,
                stopped="interrupted",
                has=("interrupted",),
                reply=interrupt,
            ),
            Cell("kept", "2\n"),
        ],
        "ts": [
            Cell("await bash('go')", ok=False, stopped="interrupted", lost=True, has=("interrupted",), reply=interrupt),
        ],
    },
    "code that ignores the interrupt loses the variables": {
        "py, short grace": [
            Cell(
                "import time\nwhile True:\n    try: time.sleep(1)\n    except KeyboardInterrupt: pass",
                ok=False,
                stopped="timeout",
                lost=True,
                timeout=0.3,
                has=("kernel restarts",),
            )
        ]
    },
    "code that catches the interrupt is still said to be stopped": {
        "py": [
            Cell(
                "import time\ntry: time.sleep(9)\nexcept KeyboardInterrupt: print('half', end='')",
                "half\nStopped: time limit of 0.3 s. Variables are kept.\n",
                stopped="timeout",
                timeout=0.3,
            )
        ]
    },
    "a cell's own messages are not the protocol": {
        "ts": [
            Cell(
                "[null, { progress: 1 }, { type: 'done', ok: true }].map(m => postMessage(m)); await Bun.sleep(20); 1",
                "1\n",
            ),
            Cell(
                "postMessage({}); await Bun.sleep(50); while (true) {}",
                ok=False,
                stopped="timeout",
                lost=True,
                timeout=0.3,
            ),
        ]
    },
    "an interrupt also ends threads that wait on a tool": {
        "py": [
            Cell(
                "kept = 3\nfrom concurrent.futures import ThreadPoolExecutor\n"
                "with ThreadPoolExecutor(2) as pool: list(pool.map(bash, 'abcd'))",
                ok=False,
                stopped="interrupted",
                reply=interrupt,
            ),
            Cell("kept", "3\n"),
        ]
    },
    "an exit with a message shows it": {
        "py": [Cell("import sys; sys.exit('no config')", ok=False, has=("SystemExit: no config",))]
    },
    "code that closes its output does not end the kernel": {
        "py": [
            Cell("import os, sys\nprint('a')\nwith open(os.devnull, 'w') as sys.stdout: print('b')", "a\n"),
            Cell("print('c')", "c\n"),
            Cell("import io, sys\nsys.stdout = io.StringIO()\nprint('kept out')", ""),
            Cell("print('d')", "d\n"),
            # These share the buffer, or the descriptor, and close it when they go.
            Cell(
                "sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')\nprint('e')\n1 / 0",
                ok=False,
                has=("e\n", "ZeroDivisionError"),
            ),
            Cell("sys.stdout = io.TextIOWrapper(sys.stdout.detach(), encoding='utf-8')\nprint('f')", "f\n"),
            Cell("sys.stdout = open(1, 'w')\nprint('g')", "g\n"),
            Cell("sys.stdout = sys.stderr = open(1, 'w')\nprint('h')", "h\n"),
            Cell("sys.stderr = io.TextIOWrapper(sys.stdout.buffer)\nprint('i')", "i\n"),
            Cell("with open(1, 'w') as f: f.write('j\\n')", "j\n"),
            Cell("f = open(os.devnull); print(f.fileno() > 2); os.system('echo k')", has=("True\n", "k\n")),
            Cell("sys.stdout.close(); sys.exit(3)", ok=False, has=("SystemExit: 3",)),
            Cell("sys.stdout.close(); raise KeyboardInterrupt", ok=False, has=("KeyboardInterrupt",)),
            Cell("raise ValueError('\\ud83d')", ok=False, has=("ValueError: ?",)),
            Cell("sys.stdout.reconfigure(encoding='ascii'); raise ValueError('é')", ok=False, has=("ValueError: é",)),
            Cell("os.getpid() > 0", "True\n"),
        ]
    },
    "a forked child does not end the cell": {
        "py": [Cell("import os, sys\nif os.fork() == 0: sys.exit()\nos.wait(); print('parent')", has=("parent\n",))]
    },
    # NaN is not JSON: the mod could not read the message.
    "an argument that is not JSON is the cell's error": {
        "py": [Cell("tool('Grep', limit=float('nan'))", ok=False, has=("ValueError",)), Cell("1", "1\n")]
    },
    "python takes a tool call as it is written in ts": {
        "py": [
            Cell(
                "r = await tool('Read', {'file_path': 'a'}); r.text, r.file, r['file'], r.get('no'), r[0]",
                "('Read', 'a', 'a', None, 'R')\n",
                reply=lambda call: {"text": call["tool"], "data": {"file": call["input"]["file_path"]}},
            ),
            Cell("r.nope", ok=False, has=("AttributeError",)),
            Cell("import asyncio; await asyncio.sleep(9)", ok=False, stopped="timeout", timeout=0.3),
            Cell("async def f(): return 1 / 0"),
            Cell("await f()", ok=False, has=("ZeroDivisionError",), lacks=("asyncio",)),
            Cell(
                "async def g(i): return i\nts = [asyncio.create_task(g(i)) for i in (1, 2)]\nawait asyncio.gather(*ts)",
                "[1, 2]\n",
            ),
            Cell("await bash('ls', {'timeout': 9})", "ran ls\n"),
            Cell("r.file", "'a'\n"),
        ]
    },
    "a deleted temporary folder comes back": {
        "py": [
            Cell("import shutil, tempfile; shutil.rmtree(tempfile.gettempdir())"),
            Cell("open(tempfile.mkstemp()[1]).read()", "''\n"),
            Cell("shutil.rmtree(tempfile.gettempdir()); print('y' * 200000)", has=("[180001 bytes cut] ...",)),
        ],
        "ts": [
            Cell("const fs = await import('node:fs'), at = process.env.TMPDIR; fs.rmSync(at, { recursive: true })"),
            Cell("fs.existsSync(at)", "true\n"),
            Cell(
                "fs.rmSync(at, { recursive: true }); console.log('y'.repeat(200000))", has=("[180001 bytes cut] ...",)
            ),
        ],
    },
    # A kernel that reads its own stdin would eat the protocol.
    "input() finds stdin closed": {
        "py": [Cell("try: input()\nexcept EOFError: print('eof')", "eof\n")],
        "ts": [Cell("(await Bun.stdin.text()).length", "0\n")],
    },
    # Cells run in a module of their own, which pickle has to find as __main__.
    "a class from a cell pickles": {
        "py": [
            Cell(
                "import pickle, dataclasses\n@dataclasses.dataclass\nclass P: a: int\npickle.loads(pickle.dumps(P(3)))",
                "P(a=3)\n",
            )
        ]
    },
    "const and let can be declared again": {"ts": [Cell("const z = 1"), Cell("const z = 20; let w = [1]", "")]},
    "top-level for await works": {"ts": [Cell("for await (const v of [Promise.resolve(1)]) console.log(v)", "1\n")]},
    "a cell can start with a block": {
        "ts": [Cell("{ const n = 1; console.log(n) }", "1\n"), Cell("({ a: 1 }).a", "1\n"), Cell("{ oops", ok=False)]
    },
    "require finds built-in modules and the project's": {
        "ts": [Cell("const { join } = require('node:path'); join('a', require('dep'))", "a/package\n")]
    },
    "a comparison is printed, unlike an assignment": {
        "ts": [Cell("let n = 9", ""), Cell("n += 1", ""), Cell("n <= 5", "false\n"), Cell("n === 10", "true\n")]
    },
    "a floating rejection is reported and the cell goes on": {
        "ts": [Cell("Promise.reject(new Error('lost')); await Bun.sleep(50); 1", has=("lost", "1\n"))]
    },
    "an uncaught error in a callback is reported and variables stay": {
        "ts": [
            Cell(
                "const kept = 4; setTimeout(() => { throw new Error('boom') }, 1); await Bun.sleep(50)", has=("boom",)
            ),
            Cell("kept", "4\n"),
        ]
    },
    "a failed command is a result with check=False, a refusal is not": {
        "py": [
            Cell("r = bash('bad', check=False)", "", reply=by_command),
            Cell("r.ok, r.code, r, r.stdout", "(False, 2, 'boom', 'boom')\n"),
            Cell("r = bash('ls', check=False); r.ok, r.code", "(True, 0)\n", reply=by_command),
            Cell(
                "r = bash('grep x f'); r.ok, r.code",
                "(True, 1)\n",
                reply=lambda _: {"text": "", "data": {"returnCodeInterpretation": "No matches found"}},
            ),
            Cell("bash('no', check=False)", ok=False, has=("ToolError", "denied"), reply=by_command),
            Cell("bash('bad')", ok=False, has=("Exit code 2",), reply=by_command),
        ],
        "ts": [
            Cell(
                "const r = await bash('bad', { check: false }); [r.ok, r.code, String(r)].join()",
                "false,2,boom\n",
                reply=by_command,
            ),
            Cell("await bash('no', { check: false })", ok=False, has=("ToolError", "denied"), reply=by_command),
        ],
    },
    "batch gives each command's result and prints what failed": {
        "py": [
            Cell(
                "[(r.command, r.ok, r.code) for r in batch(['ls', 'bad', 'no'])]",
                has=("2 of 3 failed: no (Bash: Permission", "; bad (exit 2)", "('bad', False, 2), ('no', False, None)"),
                reply=by_command,
            ),
            Cell(
                "[r.ok for r in batch(['bad', 'ls', 'ls'], stop_on_error=True, workers=1)]",
                has=("[False, False, False]", "ls (skipped"),
                reply=by_command,
            ),
        ],
        "ts": [
            Cell(
                "(await batch(['ls', 'bad', 'no'])).map(r => `${r.command}:${r.code}`).join()",
                has=("2 of 3 failed: no (Bash: Permission", "; bad (exit 2)", "ls:0,bad:2,no:null"),
                reply=by_command,
            ),
            Cell(
                "(await batch(['bad', 'ls'], { stopOnError: true, workers: 1 })).map(r => r.ok).join()",
                has=("false,false", "ls (skipped"),
                reply=by_command,
            ),
        ],
    },
    "a refusal is named however many commands failed": {
        "py": [
            Cell("x = batch(['bad'] * 7 + ['no'])", has=("failed: no (Bash:", "and 2 more"), reply=by_command),
        ],
        "ts": [
            Cell("await batch([...Array(7).fill('bad'), 'no']); 1", has=("no (Bash:", "2 more"), reply=by_command),
        ],
    },
    "one command as a string is one command": {
        "py": [Cell("[r.command for r in batch('ls')]", "['ls']\n")],
        "ts": [Cell("(await batch('ls')).map(r => r.command).join()", "ls\n")],
    },
    "any number of workers runs every command": {
        "py": [Cell("[len(batch(['a', 'b'], workers=n)) for n in (0, 99, float('inf'))]", "[2, 2, 2]\n")],
        "ts": [
            Cell(
                "const ran = []; for (const workers of [NaN, 0, Infinity])\n"
                "  ran.push((await batch(['a', 'b'], { workers })).length)\nran.join()",
                "2,2,2\n",
            )
        ],
    },
    "a command that did not end did not pass": {
        "py": [
            Cell(
                "r = batch(['make'])[0]; r.ok, r.code",
                "batch: 1 of 1 failed: make (still running)\n(False, None)\n",
                reply=lambda _: {"text": "moved", "data": {"backgroundTaskId": "b1"}},
            )
        ],
        "ts": [
            Cell(
                "const r = await bash('make'); [r.ok, r.code].join()",
                "false,\n",
                reply=lambda _: {"text": "moved", "data": {"backgroundTaskId": "b1"}},
            )
        ],
    },
    "another tool's own ok and code stay": {
        "py": [
            Cell(
                "r = tool('WebFetch'); r.code, r.ok",
                "(404, False)\n",
                reply=lambda _: {"text": "x", "data": {"code": 404, "ok": False}},
            )
        ]
    },
    "modules that cells often forget to import are there": {
        "py": [
            Cell("json.dumps([bool(re.match('a', 'a')), os.sep, Path('a').name, glob.escape('x')])"),
            Cell("def f(): return Counter('aab')['a'], statistics.mean([1, 3])\nf()", "(2, 2)\n"),
            # The cell's own name stays.
            Cell("from datetime import datetime"),
            Cell("datetime(2027, 1, 2).year", "2027\n"),
        ]
    },
    "a result prints as its text": {
        "py": [Cell("bash('ls')", "ran ls\n"), Cell("[bash('ls')]", "['ran ls']\n")],
        "ts": [Cell("await bash('ls')", "ran ls\n"), Cell("console.log([await bash('ls')])", '[\n  "ran ls"\n]\n')],
    },
    "an error shows the code's own frames, not the library's": {
        "py": [Cell("def f(): return json.loads('x')\nf()", ok=False, has=("in f",), lacks=("decoder.py", "^^^"))]
    },
    "an error says what it left unset": {
        "py": [
            Cell("a = 1\n1 / 0\nb = 2\ndef c(): d = 1", ok=False, has=("the error: b, c\n",)),
            Cell("a", "1\n"),
            Cell("b = '\ud83d'", ok=False, has=("UnicodeEncodeError",)),
            Cell("a", "1\n"),
        ]
    },
    "code can exit": {
        "py": [Cell("exit()", ""), Cell("1 + 1", "2\n")],
        "ts": [
            Cell("console.log('bye'); process.exit(0)", lost=True, has=("bye\n",)),
            Cell("process.exit(1)", ok=False, lost=True, has=("with exit code 1",)),
        ],
    },
}


@pytest.mark.parametrize(("language", "cells"), table(SCENARIOS))
def test_scenario(shared, language, cells):
    for cell in cells:
        shared(language).check(cell)


def test_a_failed_call_in_typescript_does_not_cancel_the_ones_beside_it(project):
    kernel = Kernel("ts", project)
    # `b` starts only after `a`: a chain goes on too.
    code = "await Promise.all([bash('bad'), (async () => { await bash('a'); await bash('b') })()])"
    kernel.send({"type": "exec", "id": 1, "code": code, "timeout": 10})
    first, second = (json.loads(kernel.process.stdout.readline()) for _ in range(2))
    kernel.send({"type": "result", "id": first["id"], "error": "Exit code 1"})
    # The cell's end would cancel `slow`, so it must not come yet.
    assert not select.select([kernel.process.stdout], [], [], 0.5)[0]
    kernel.send({"type": "result", "id": second["id"], "text": "done"})
    third = json.loads(kernel.process.stdout.readline())
    assert third["input"]["command"] == "b"
    kernel.send({"type": "result", "id": third["id"], "text": "done"})
    done = json.loads(kernel.process.stdout.readline())
    assert (done["type"], done["ok"], done["error"]) == ("done", False, "ToolError: Bash")
    kernel.close()


def test_a_cell_does_not_wait_for_a_command_it_left_running(project):
    kernel = Kernel("ts", project)
    code = "await Promise.race([bash('serve'), Bun.sleep(100)]); 1"
    kernel.send({"type": "exec", "id": 1, "code": code, "timeout": 10})
    assert json.loads(kernel.process.stdout.readline())["type"] == "call"
    assert json.loads(kernel.process.stdout.readline())["type"] == "done"
    kernel.close()


JSON_IN_TEXT = [
    # the text, then the value or what the error says
    ('{"a": 1}', {"a": 1}),
    ('[warn] old\n[12:30] x\n[\n  {\n    "a": "]"\n  }\n]\nhint: new', [{"a": "]"}]),
    ('[\n{\n"a":1\n},\n{\n"b":2\n}\n]\nwarn', [{"a": 1}, {"b": 2}]),
    ('[{"a":1},\n{"a":2}]\nwarn', [{"a": 1}, {"a": 2}]),
    ('{"a": 1}\n{"a": 2}', "2 JSON values"),
    # A part of a value that is cut or broken is not the value.
    ('[\n  {"a": 1}\n', "no JSON value"),
    ('[\n{"a":1},\n{"b":2}\n', "no JSON value"),
    ('[\n{"a":1},\n{"b":2}\n][]', "no JSON value"),
    ('[\n{"a":1}\n{"b":2}\n]', "no JSON value"),
    ('[{"a":"x\ty"},\n{"b":2},\n{"c":3}\n]', "no JSON value"),
    ('[{"a":1} {"b":2},\n{"c":3}\n]', "no JSON value"),
    ('[{"a":"cut\n{"b":2}\n]', "no JSON value"),
    ('{"a":1},\n{"b":2}\n', "no JSON value"),
    ('Result:\n{"a": 1}\nwarn', {"a": 1}),
]


@pytest.mark.parametrize("language", ["py", "ts"])
@pytest.mark.parametrize(("text", "expected"), JSON_IN_TEXT)
def test_json_finds_the_one_value_between_other_lines(shared, language, text, expected):
    code = "print(json.dumps(bash('x').json(), separators=(',', ':')))"
    if language == "ts":
        code = "console.log(JSON.stringify((await bash('x')).json()))"
    if isinstance(expected, str):
        cell = Cell(code, ok=False, has=(expected,), reply=says(text))
    else:
        cell = Cell(code, json.dumps(expected, separators=(",", ":")) + "\n", reply=says(text))
    shared(language).check(cell)


EDITS = [
    # changes, whether it works, what the file then has, what the error says
    ([("one = 1", "one = 9"), ("one = 9", "one = 8")], True, "one = 8\ntwo = 2\ntwo = 2\n", ()),
    ([("one = 1", "x"), ("tow = 1", "y")], False, None, ("nothing was changed. Change 2 of 2", "not there")),
    ([("one  =  1", "x")], False, None, ("The closest, from line 1:\none = 1",)),
    ([("two = 2", "x")], False, None, ("2 times, at lines 2, 3",)),
    ([("", "x")], False, None, ("empty",)),
    (["on", "tw"], False, None, ("nothing was changed. The changes are", "on")),
    ([("one = 1", "x"), ("two = 2\r\ntwo = 2", "y")], True, "x\ny\n", ()),
    ([("one = 1", "x"), ("x", "no")], False, "x\ntwo = 2\ntwo = 2\n", ("denied", "1 of 2 changes are in")),
]


@pytest.mark.parametrize("language", ["py", "ts"])
@pytest.mark.parametrize(("changes", "ok", "after", "says"), EDITS)
def test_edit_makes_all_changes_or_says_which_one_cannot_be(shared, tmp_path, language, changes, ok, after, says):
    path = tmp_path / "a.txt"
    before = "one = 1\ntwo = 2\ntwo = 2\n"
    path.write_text(before)
    files = Files()
    code = f"edit({json.dumps(str(path))}, {json.dumps(changes)})"
    shared(language).check(Cell(code if language == "py" else f"await {code}", ok=ok, has=says, reply=files))
    assert path.read_text() == (after or before)
    assert files.calls[:1] != ["Edit"]  # a deny rule for the file holds


@pytest.mark.parametrize("language", ["py", "ts"])
def test_edit_takes_the_result_of_a_call_as_a_text(shared, tmp_path, language):
    path = tmp_path / "a.txt"
    path.write_text("one\ntwo\n")
    files = Files()

    def reply(call):
        return {"text": call["input"]["command"]} if call["tool"] == "Bash" else files(call)

    wait, name = ("", "str") if language == "py" else ("await ", "String")
    code = f"p = {json.dumps(str(path))}\n{wait}edit(p, {wait}bash('one'), {wait}bash('1'))\n"
    code += f"{name}({wait}edit(p, [['two', {wait}bash('2')]]))"
    shared(language).check(Cell(code, reply=reply))
    assert path.read_text() == "1\n2\n"


@pytest.mark.parametrize("language", ["py", "ts"])
def test_a_failed_edit_call_shows_the_closest_lines(shared, tmp_path, language):
    path = tmp_path / "a.txt"
    path.write_text("first\nlimit = 30\n")
    given = json.dumps({"file_path": str(path), "old_string": "limit  = 30", "new_string": "x"})
    code = f"tool('Edit', {given})" if language == "py" else f"await tool('Edit', {given})"
    shared(language).check(Cell(code, ok=False, has=("from line 2:\nlimit = 30",), reply=Files()))


@pytest.mark.parametrize("language", ["py", "ts"])
def test_all_of_a_long_job_output_outlives_the_job(project, tmp_path, language):
    kernel = Kernel(language, project, job=True, temp=tmp_path)
    code = "for i in range(20000): print('line', i)"
    if language == "ts":
        code = "for (let i = 0; i < 20000; i++) console.log('line', i)"
    done = kernel.check(Cell(code, **BIG))
    kernel.close()
    [whole] = tmp_path.iterdir()
    # The name that start.sh looks for when it cleans up.
    assert re.fullmatch(r"codecell\.\w{6}", whole.name)
    assert str(whole) in done["output"]
    assert next(whole.iterdir()).read_text().endswith("line 19999\n")


@pytest.mark.parametrize(
    ("venv", "active", "tools"),
    [
        ("project/.venv", False, ("python3",)),
        ("elsewhere/venv", True, ("python3",)),
        # Without another python3, uv looks for one, and must not try the environment's.
        ("elsewhere/venv", True, ("uv",)),
    ],
)
def test_the_report_runs_no_python_of_the_project(tmp_path, venv, active, tools):
    project, folder = tmp_path / "project", tmp_path / venv / "bin"
    project.mkdir()
    folder.mkdir(parents=True)
    (folder.parent / "pyvenv.cfg").write_text("home = /usr/bin\n")
    for name in ("python3", "python"):
        (folder / name).write_text(f"#!/bin/sh\n: > {tmp_path}/ran\nexit 1\n")
        (folder / name).chmod(0o755)
    path = tmp_path / "path"
    path.mkdir()
    for name in tools:
        (path / name).symlink_to(shutil.which(name) if name == "uv" else sys.executable)
    script = tmp_path / "script.py"
    script.write_text("print('report')")
    env = {"HOME": os.environ["HOME"], "PATH": f"{folder}{os.pathsep}{path}", "UV_NO_CACHE": "1"}
    env |= {"VIRTUAL_ENV": str(folder.parent)} if active else {}
    guard = Path(__file__).resolve().parent.parent / "kernel/stats.sh"
    command = ["/bin/sh", str(guard), str(project), str(script)]
    ran = subprocess.run(command, capture_output=True, text=True, env=env, cwd=project)
    assert not (tmp_path / "ran").exists()
    # uv may have no Python of its own here. Then the script says so.
    assert ran.stdout == "report\n" or (tools == ("uv",) and "No python3 outside" in ran.stderr)


def test_the_report_counts_what_the_records_hold(tmp_path):
    at = datetime.now(timezone.utc).isoformat()
    code = {"at": at, "tool": "Code", "session": "s", "outcome": "ok", "codeChars": 1, "totalMs": 5}
    bash = {**code, "tool": "Bash"}
    records = [
        {**code, "outputChars": 10, "innerChars": 110, "innerCalls": {"Bash": 2}, "innerCharsByTool": {"Bash": 110}},
        {**code, "outputChars": 1, "outcome": "error", "errorKind": "NameError", "innerFailed": 1, "innerCovered": 3},
        {**bash, "outputChars": 2_000, "fullChars": 90_000, "advice": "big-output", "isHinted": True},
        {**bash, "outputChars": 5, "advice": "use-python", "isHinted": False},
        {**code, "at": "2000-01-01T00:00:00Z", "outputChars": 1},
    ]
    folder = tmp_path / "codecell-test"
    folder.mkdir()
    # The last line is what an interrupted write leaves.
    (folder / "usage.jsonl").write_text("".join(json.dumps(r) + "\n" for r in records) + '{"at": "2')
    root = Path(__file__).resolve().parent.parent

    def report(*args):
        command = [sys.executable, "-I", "-S", str(root / "scripts/usage.py"), "--data", str(tmp_path), *args]
        return subprocess.run(command, check=True, capture_output=True, text=True).stdout

    found = json.loads(report("--json"))
    assert (found["code"]["calls"], found["code"]["ok"], found["bash"]["big"]) == (2, 1, 1)
    assert (found["ops"], found["returned"], found["printed"], found["kept"]) == (2, 110, 10, 100)
    assert (found["errors"], found["tools"]) == ([["NameError", 1]], [["Bash", 2, 110]])
    assert (found["hints"], found["innerFailed"], found["days"]) == (1, 1, [[at[:10], 2, 100]])
    text = report("--by", "project")
    assert re.search(r"^tool +project +calls", text, re.M)
    assert "Kept out of the conversation: 100 characters" in text
    assert "3 tool calls in Code needed no check" in text
    assert "{'big-output': 1, 'use-python': 1}, told 1 times" in text


def test_typescript_waits_for_a_long_output_and_the_rest_of_its_batch(project, tmp_path):
    kernel = Kernel("ts", project)
    long = tmp_path / "long.txt"
    long.write_text("x" * 5_000_000)
    code = "await Promise.all([bash('bad'), batch(['a', 'no'], { workers: 1 })])"

    def reply(call):
        found = by_command(call)
        return {**found, "saved": str(long)} if call["input"]["command"] == "a" else found

    # The refusal is the last thing to happen, long after the first failure.
    kernel.check(Cell(code, ok=False, has=("batch: 1 of 2 failed: no (Bash: Permission",), reply=reply))
    kernel.close()


def test_typescript_waits_when_a_long_output_cannot_be_read(project):
    kernel = Kernel("ts", project)
    code = "await Promise.all([bash('big'), batch(['a', 'b'], { workers: 1 })])"
    seen = []

    def reply(call):
        command = call["input"]["command"]
        seen.append(command)
        return {"text": "", "saved": "/no/such/file"} if command == "big" else {"text": ""}

    kernel.check(Cell(code, ok=False, has=("ToolError: Bash: cannot read the saved output",), reply=reply))
    assert seen == ["big", "a", "b"]
    kernel.close()


def test_a_batch_left_behind_prints_nothing_in_the_next_cell(project):
    kernel = Kernel("ts", project)
    code = "batch(['slow', 'q'], { workers: 1 }); await Bun.sleep(20); null.x"
    kernel.send({"type": "exec", "id": 1, "code": code, "timeout": 10})
    call = json.loads(kernel.process.stdout.readline())
    assert json.loads(kernel.process.stdout.readline())["type"] == "done"
    # What the mod answers to a call that it cancels at the cell's end.
    kernel.send({"type": "result", "id": call["id"], "error": "aborted"})
    kernel.cells = 1
    kernel.check(Cell("await Bun.sleep(50); 'second'", "second\n"))
    kernel.close()


def test_typescript_does_not_wait_after_an_error_of_the_code_itself(project):
    kernel = Kernel("ts", project)
    code = "bash('serve'); await Bun.sleep(50); null.x"
    kernel.send({"type": "exec", "id": 1, "code": code, "timeout": 10})
    assert json.loads(kernel.process.stdout.readline())["type"] == "call"
    assert select.select([kernel.process.stdout], [], [], 5)[0], "it waits for `serve`"
    done = json.loads(kernel.process.stdout.readline())
    assert (done["type"], done["error"]) == ("done", "TypeError")
    kernel.close()


@pytest.mark.skipif(not Path("/usr/bin/python3").exists(), reason="no system Python")
def test_the_interpreter_starts_on_the_system_python(project):
    """On macOS that is 3.9, the oldest that a user can have."""
    kernel = Kernel("system py", project)
    kernel.check(Cell("[r.ok for r in batch(['ls'])]", "[True]\n"))
    (project / "a.txt").write_text("limit = 30\n")
    kernel.check(Cell("edit('a.txt', 'limit  = 30', 'x')", ok=False, has=("The closest, from line 1",), reply=Files()))
    kernel.close()


def test_a_time_limit_ends_code_that_blocks_python(project):
    kernel = Kernel("py, short grace", project, pipe_errors=True)
    code = "import re\nre.match('(a+)+$', 'a' * 60 + 'b')"
    kernel.send({"type": "exec", "id": 1, "code": code, "timeout": 0.1})
    assert kernel.process.wait(HANG) == 1
    assert '"<cell 1>", line 2' in kernel.process.stderr.read()


@pytest.mark.parametrize(
    ("language", "code"),
    [
        ("py", "import os\nprint('half', flush=True)\nos._exit(0)"),
        # The wait: without it the cell can print what kill() returned before it dies.
        ("ts", "console.log('half'); process.kill(process.pid, 'SIGKILL'); await Bun.sleep(9000)"),
    ],
)
def test_what_a_cell_printed_survives_its_interpreter(project, language, code):
    kernel = Kernel(language, project, pipe_errors=True)
    kernel.send({"type": "exec", "id": 1, "code": code, "timeout": 9})
    kernel.process.wait(HANG)
    # The end only: on macOS start.sh's shell can say something of its own first.
    assert kernel.process.stderr.read().endswith("--- printed ---\nhalf\n")


@pytest.mark.parametrize(
    ("language", "code"),
    [
        ("py", "print('half', flush=True)\nbash('look')\nprint('whole')"),
        ("ts", "console.log('half'); await bash('look'); console.log('whole')"),
    ],
)
def test_job_output_can_be_read_while_it_runs_and_the_kernel_ends_with_the_mod(project, language, code):
    kernel = Kernel(language, project, job=True)
    progress = Path(kernel.ready["output"])
    seen = []

    def look(_call):
        seen.append(progress.read_text())
        return {"text": ""}

    kernel.check(Cell(code, "half\nwhole\n", reply=look))
    assert seen == ["half\n"]
    assert kernel.close() == 0
    assert not progress.parent.exists()


SPAWN = {
    "py": "import subprocess; print(subprocess.Popen(['sleep', '60']).pid)",
    "ts": "console.log(Bun.spawn(['sleep', '60']).pid)",
}
TEMP_FILE = {
    "py": "import tempfile; print(tempfile.mkdtemp())",
    "ts": "import fs from 'node:fs'; import os from 'node:os'; console.log(fs.mkdtempSync(os.tmpdir() + '/x'))",
}


def is_alive(pid):
    return subprocess.run(["ps", "-p", pid], stdout=subprocess.DEVNULL).returncode == 0


@pytest.mark.parametrize("language", ["py", "ts"])
@pytest.mark.parametrize("end", ["closed", "terminated", "killed"])
def test_an_interpreter_leaves_no_files_and_no_programs(project, tmp_path, language, end):
    before = sorted(project.rglob("*"))
    kernel = Kernel(language, project, job=True, temp=tmp_path)
    kernel.check(Cell("import local; local.NAME" if language == "py" else "import a from './local.ts'; a"))
    made = Path(kernel.run(Cell(TEMP_FILE[language]))["output"].strip())
    program = kernel.run(Cell(SPAWN[language]))["output"].strip()
    assert made.is_relative_to(tmp_path)
    assert is_alive(program)

    if end == "killed":  # the interpreter alone, as when the system runs out of memory
        subprocess.run(["pkill", "-KILL", "-P", str(kernel.process.pid)], check=True)
    elif end == "terminated":
        kernel.process.terminate()
    else:
        kernel.process.stdin.close()
    kernel.process.wait(5)

    assert list(tmp_path.iterdir()) == []
    assert not is_alive(program)
    assert sorted(project.rglob("*")) == before


def test_a_start_removes_what_a_crash_left_and_nothing_else(project, tmp_path):
    old = time.time() - 4 * 86400
    left, used, foreign = (tmp_path / name for name in ("codecell.a1B2c3", "codecell.d4E5f6", "codecell.notes.old"))
    for folder in (left, used, foreign):
        folder.mkdir()
        (folder / "file").touch()
    for folder in (left, foreign):
        os.utime(folder, (old, old))
    # A day without a cell: a session that is still open.
    os.utime(used, (time.time() - 86400,) * 2)
    Kernel("py", project, temp=tmp_path).close()
    assert sorted(tmp_path.iterdir()) == sorted([used, foreign])


@pytest.mark.parametrize("has_uv", [True, False], ids=["uv", "no uv"])
@pytest.mark.parametrize("has_venv", [True, False], ids=["venv", "no venv"])
def test_python_is_found_and_nothing_is_created(tmp_path, has_uv, has_venv):
    (tmp_path / "pyproject.toml").write_text('[project]\nname = "x"\nversion = "1"\nrequires-python = ">=3.9"')
    if has_venv:
        venv.create(tmp_path / ".venv", symlinks=True)
    before = sorted(tmp_path.iterdir())
    tools = "/usr/bin:/bin" + (f":{Path(shutil.which('uv')).parent}" if has_uv else "")
    script = ["sh", str(KERNELS / "python.sh"), "-c", "import sys; print(sys.prefix)"]
    prefix = subprocess.check_output(script, cwd=tmp_path, env={"PATH": tools}, text=True).strip()
    assert (Path(prefix).resolve() == (tmp_path / ".venv").resolve()) is has_venv
    assert sorted(tmp_path.iterdir()) == before


@pytest.mark.parametrize("on_path", [None, "activated", "linked"], ids=[".venv", "activated", "linked"])
def test_the_version_check_runs_nothing_of_the_project(tmp_path, on_path):
    """Opening the pane runs probe.sh with no permission prompt."""
    project, venv_dir = tmp_path / "project", tmp_path / "project" / ".venv"
    (venv_dir / "bin").mkdir(parents=True)
    (venv_dir / "pyvenv.cfg").write_text("home = /usr/bin\nversion_info = 3.13.1\n")
    ran_marker = tmp_path / "ran"
    for name in ("python", "python3", "uv", "bun", "sh", "sed", "head", "dirname"):
        for folder in (venv_dir / "bin", project):
            program = folder / name
            program.write_text(f"#!/bin/sh\ntouch {ran_marker}\n")
            program.chmod(0o755)
    # An activated environment puts its programs first on PATH, and PATH can name
    # the project through a link to it.
    (tmp_path / "alias").symlink_to(project)
    root = tmp_path / "alias" if on_path == "linked" else project
    path, env = "/usr/bin:/bin", {}
    if on_path:
        path = f"{root / '.venv' / 'bin'}:{root}:{path}"
    if on_path == "activated":
        env = {"VIRTUAL_ENV": str(venv_dir)}
    env["PATH"] = path

    script = ["/bin/sh", str(KERNELS / "probe.sh"), str(project), "bun"]
    found = subprocess.check_output(script, cwd=project, env=env, text=True).splitlines()

    assert "venv 3.13.1" in found
    assert ("uv skipped" in found) is bool(on_path)
    assert not ran_marker.exists()


if __name__ == "__main__":
    sys.exit(pytest.main([__file__, "-q", "-n", "4", "-p", "no:cacheprovider", *sys.argv[1:]]))
