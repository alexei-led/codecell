"""Drives both kernels over their pipes, standing in for the mod: uv run tests/kernels.py"""

import json
import os
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

KERNELS = Path(__file__).parent.parent / "kernel"
failures = 0


def ran(call):
    return {"text": f"ran {call['input']['command']}", "data": {"n": 1}}


class Kernel:
    def __init__(self, argv, cwd=None):
        self.process = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, cwd=cwd)
        self.cells = 0
        self.ready = json.loads(self.process.stdout.readline())

    def send(self, message):
        self.process.stdin.write(json.dumps(message) + "\n")
        self.process.stdin.flush()

    def run(self, code, timeout=10, interrupt_after=None, reply=ran):
        """The cell's output and whether it succeeded."""
        self.cells += 1
        self.send({"type": "exec", "id": self.cells, "code": code, "timeout": timeout})
        if interrupt_after:
            threading.Timer(interrupt_after, self.send, [{"type": "interrupt"}]).start()
        for line in self.process.stdout:
            message = json.loads(line)
            if message["type"] == "call":
                self.send({"type": "result", "id": message["id"], **reply(message)})
            elif message["id"] == self.cells:
                return message["output"], message["ok"]
        return "EOF", None


def check(label, got, expected):
    """`expected` is the exact outcome, or a test of it."""
    global failures
    ok = expected(*got) if callable(expected) else got == expected
    failures += not ok
    print("ok  " if ok else "FAIL", label, "" if ok else repr(got))


def slowly(call):
    time.sleep(1.5)
    return {"text": ""}


def refused(call):
    return {"error": "denied"}


def python():
    k = Kernel(["python3", "-u", str(KERNELS / "python.py")])
    check("py expression", k.run("x = 20\nx + 1"), ("21\n", True))
    check("py state kept", k.run("x * 2"), ("40\n", True))
    check("py child output in order", k.run("import subprocess\nprint('a')\nsubprocess.run(['echo','b'])\nprint('c')"), ("a\nb\nc\n", True))
    check("py error trace", k.run("def f():\n    return 1/0\nf()"), lambda out, ok: not ok and "return 1/0" in out and "python.py" not in out)
    check("py syntax error", k.run("x ="), lambda out, ok: not ok and "SyntaxError" in out and "python.py" not in out)
    check("py tool result", k.run("r = bash('ls')\nprint(r, r.data)"), ("ran ls {'n': 1}\n", True))
    check("py tool refusal", k.run("try:\n    bash('x')\nexcept ToolError as e:\n    print(e)", reply=refused), ("Bash: denied\n", True))
    check("py parallel tools", k.run("from concurrent.futures import ThreadPoolExecutor as T\nprint(len(list(T(8).map(bash, 'abcdefgh'))))"), ("8\n", True))
    check("py time limit", k.run("import time\nwhile True: time.sleep(9)", timeout=1), lambda out, ok: not ok and "time limit of 1 s" in out)
    check("py waiting on a tool is not timed", k.run("bash('x')\nprint('fine')", timeout=1, reply=slowly), ("fine\n", True))
    check("py interrupt", k.run("time.sleep(30)", interrupt_after=0.5), lambda out, ok: not ok and "interrupted" in out)
    check("py state after interrupt", k.run("x"), ("20\n", True))
    check("py big output cut", k.run("print('y' * 200000)"), lambda out, ok: len(out) < 31000 and "bytes cut" in out)
    check("py cut does not leak", k.run("print(1)"), ("1\n", True))
    check("py pickle", k.run("import pickle, dataclasses\n@dataclasses.dataclass\nclass P: a: int\npickle.loads(pickle.dumps(P(3)))"), ("P(a=3)\n", True))
    check("py stdin closed", k.run("try: input()\nexcept EOFError: print('eof')"), ("eof\n", True))
    check("py exit", k.run("exit()"), lambda out, ok: ok)
    check("py ignores interrupt", k.run("while True:\n    try: time.sleep(1)\n    except KeyboardInterrupt: pass", timeout=1), lambda out, ok: "kernel restarts" in out)
    k.process.wait(5)


def bun(project):
    (project / "local.ts").write_text("export default 'local' as string")
    (project / "node_modules/dep").mkdir(parents=True)
    (project / "node_modules/dep/index.js").write_text("module.exports = 'package'")
    k = Kernel(["sh", str(KERNELS / "bun.sh"), "bun", "--no-install", str(KERNELS / "bun.ts")], cwd=project)
    check("ts expression", k.run("const x: number = 20; x + 1"), ("21\n", True))
    check("ts state kept", k.run("x * 2"), ("40\n", True))
    check("ts redeclare", k.run("const x = 20; let y = [1]"), ("", True))
    check("ts await and loop", k.run("for await (const v of [Promise.resolve(1)]) console.log(v)"), ("1\n", True))
    check("ts comparison is a value", k.run("x <= 5"), ("false\n", True))
    check("ts imports", k.run("import a from './local.ts'; import b from 'dep'; import { join } from 'node:path'; join(a, b)"), ("local/package\n", True))
    check("ts function kept", k.run("function twice(n: number) { return n * 2 }"), lambda out, ok: ok)
    check("ts function used", k.run("twice(4)"), ("8\n", True))
    check("ts child output in order", k.run("console.log('a'); Bun.spawnSync(['echo','b'],{stdout:'inherit'}); console.log('c')"), ("a\nb\nc\n", True))
    check("ts error trace", k.run("function f() { throw new TypeError('bad') }\nf()"), lambda out, ok: not ok and "TypeError: bad" in out and "in f: throw new TypeError" in out and "bun-worker" not in out)
    check("ts syntax error", k.run("const = 1"), lambda out, ok: not ok and "bun-worker" not in out and out.strip() != "")
    check("ts tool result", k.run("const r = await bash('ls'); console.log(`${r}`, r.data.n, r.trim())"), ("ran ls 1 ran ls\n", True))
    check("ts tool refusal", k.run("try { await bash('x') } catch (e) { console.log(e instanceof ToolError, e.message) }", reply=refused), ("true Bash: denied\n", True))
    check("ts parallel tools", k.run("(await Promise.all([...'abcdefgh'].map(c => bash(c)))).length"), ("8\n", True))
    check("ts waiting on a tool is not timed", k.run("await bash('x'); 'fine'", timeout=1, reply=slowly), ("fine\n", True))
    check("ts floating rejection", k.run("Promise.reject(new Error('lost')); await Bun.sleep(50); 1"), lambda out, ok: ok and "lost" in out and out.endswith("1\n"))
    check("ts big output cut", k.run("console.log('y'.repeat(200000))"), lambda out, ok: len(out) < 31000 and "bytes cut" in out)
    check("ts still there", k.run("x"), ("20\n", True))
    check("ts endless loop is stopped", k.run("while (true) {}", timeout=1), lambda out, ok: not ok and "time limit of 1 s. Variables are lost" in out)
    check("ts works after a stop", k.run("typeof x"), ("undefined\n", True))
    check("ts interrupt", k.run("await Bun.sleep(30000)", interrupt_after=0.5), lambda out, ok: not ok and "interrupted" in out)
    check("ts exit", k.run("console.log('bye'); process.exit(0)"), lambda out, ok: out.startswith("bye\n") and "Variables are lost" in out)
    check("ts works after an exit", k.run("1 + 1"), ("2\n", True))
    k.process.stdin.close()
    check("ts ends with the mod", (k.process.wait(5), None), (0, None))


def jobs():
    """A job's progress can be read while it runs."""
    for name, argv, code in [
        ("py", ["python3", "-u", str(KERNELS / "python.py")], "import time\nprint('half', flush=True)\ntime.sleep(1.5)\nprint('whole')"),
        ("ts", ["sh", str(KERNELS / "bun.sh"), "bun", "--no-install", str(KERNELS / "bun.ts")], "console.log('half'); await Bun.sleep(1500); console.log('whole')"),
    ]:
        k = Kernel(["env", "CODE_TOOL_JOB=1", *argv])
        progress = Path(k.ready["output"])
        seen = []
        threading.Timer(0.9, lambda: seen.append(progress.read_text())).start()
        check(f"{name} job output", k.run(code), ("half\nwhole\n", True))
        check(f"{name} job progress", (seen, progress.exists()), (["half\n"], False))
        k.process.stdin.close()
        k.process.wait(5)


with tempfile.TemporaryDirectory() as folder:
    python()
    bun(Path(folder))
jobs()
sys.exit(failures > 0)
