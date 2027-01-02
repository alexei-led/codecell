"""Persistent Python kernel for the codecell mod.

Speaks JSON lines on the original stdin and stdout. Cells run in the main thread and
share one namespace; whatever they or their child processes print is captured at the
file descriptor.

mod -> kernel  {"type": "exec", "id", "code", "timeout"} | {"type": "interrupt"}
               {"type": "result", "id", "text", "data", "saved"} | {"type": "result", "id", "error"};
               "saved" is a file with the whole text when "text" is only its start
kernel -> mod  {"type": "ready", "output", "version", "path"}; "output" is a job's file, to
               follow its progress; "version" and "path" say which interpreter runs
               {"type": "call", "id", "tool", "input"}
               {"type": "done", "id", "output", "ok", "size", "stopped", "lost", "error"}; "size" before
               cutting, "stopped" is "timeout" or "interrupted", "lost" is true when the
               variables are gone: the kernel exits after it; "error" is the class of the
               error that ended the code, `ToolError: <tool>` for a tool's, or null

A kernel started with CODECELL_JOB=1 runs one cell, a background job.
"""

import ast
import contextlib
import faulthandler
import gc
import glob
import importlib
import inspect
import io
import itertools
import json
import linecache
import os
import platform
import queue
import re
import signal
import symtable
import sys
import tempfile
import threading
import time
import traceback
import types
from pathlib import Path
from typing import Any

OUTPUT_LIMIT = 20_000  # bytes returned to the model per cell
WHOLE_LIMIT = 10_000_000  # bytes of a cut output that go to a file: an endless loop prints more
KILL_GRACE = 5  # seconds a cell gets to unwind after an interrupt

_requests = os.fdopen(os.dup(0), encoding="utf-8")
_replies = os.fdopen(os.dup(1), "w", encoding="utf-8")
_reply_lock = threading.Lock()
_errors = os.fdopen(os.dup(2), "w")  # goes to the mod


def _send(message):
    line = json.dumps(message, default=str, allow_nan=False)
    with _reply_lock:
        _replies.write(line + "\n")
        _replies.flush()


# ---- output capture ----

_is_job = os.environ.pop("CODECELL_JOB", None) is not None
# Open for the life of the process, so no `with`. start.sh deletes the folder it is in.
_capture = tempfile.NamedTemporaryFile(buffering=0, prefix="codecell-output-", delete=False)  # noqa: SIM115


def _redirect_standard_streams():
    # O_APPEND keeps parent and child writes in order and survives truncation.
    import fcntl

    fd = _capture.fileno()
    fcntl.fcntl(fd, fcntl.F_SETFL, fcntl.fcntl(fd, fcntl.F_GETFL) | os.O_APPEND)
    os.dup2(os.open(os.devnull, os.O_RDONLY), 0)
    os.dup2(fd, 1)
    os.dup2(fd, 2)
    for stream in (sys.stdout, sys.stderr):
        if isinstance(stream, io.TextIOWrapper):
            stream.reconfigure(errors="replace")  # an error can hold half an emoji


_streams: "dict[str, Any]" = {"stdout": sys.stdout, "stderr": sys.stderr}


def _mend_streams():
    """Flush them, and put them back where a cell closed or replaced them."""
    for name, stream in _streams.items():
        if getattr(sys, name, None) is not stream:
            with contextlib.suppress(Exception):
                stream.flush()
            with contextlib.suppress(Exception):  # the cell's own can be anything
                getattr(sys, name).flush()
            # When the cell's own goes, it closes the buffer or the descriptor that it shares.
            setattr(sys, name, None)
    for fd, name in enumerate(_streams, 1):
        os.dup2(_capture.fileno(), fd)
        with contextlib.suppress(Exception):
            # It also flushes, and raises when it is closed or detached.
            _streams[name].reconfigure(encoding="utf-8", errors="replace")
            if getattr(sys, name) is _streams[name]:
                continue
        _streams[name] = open(fd, "w", encoding="utf-8", errors="replace", buffering=1, closefd=False)  # noqa: SIM115
        setattr(sys, name, _streams[name])


def _folder_for_output():
    """A job's own folder goes with it, and the model reads the file later. So it is put
    beside that, under a name that start.sh deletes after some days."""
    folder = Path(tempfile.gettempdir())
    if _is_job:
        folder = folder.parent / f"codecell.{os.urandom(3).hex()}"
        folder.mkdir(0o700)
    return folder


def _take_output(name):
    """What the cell printed, and its size. A long one goes whole to a file, `name`,
    unless there is none: the folder it would be in goes with the kernel."""
    _mend_streams()
    fd = _capture.fileno()
    size = os.fstat(fd).st_size
    if size <= OUTPUT_LIMIT:
        text = os.pread(fd, size, 0).decode("utf-8", "replace")
    else:
        half = OUTPUT_LIMIT // 2
        head = os.pread(fd, half, 0).decode("utf-8", "replace")
        tail = os.pread(fd, half, size - half).decode("utf-8", "replace")
        cut = f"{size - 2 * half} bytes cut"
        if name and size <= WHOLE_LIMIT:
            with contextlib.suppress(OSError):  # the cell can have deleted the folder
                data = os.pread(fd, size, 0)
                whole = _folder_for_output() / name
                whole.write_bytes(data)
                first, last = (data.count(b"\n", 0, end) + 1 for end in (half, size - half - 1))
                cut += f", lines {first} to {last}. All of it is in {whole}: search that, do not run the code again"
        text = f"{head}\n... [{cut}] ...\n{tail}"
    os.ftruncate(fd, 0)
    return text, size


# ---- tools ----


class ToolError(Exception):
    """A Claude Code tool call was refused or failed."""


# The rest of the line is empty. Then the bracket that closes something around the value.
_AFTER_JSON = re.compile(r"[^\S\n]*(?:\n\s*([\]}])?|\Z)")


class ToolResult(str):
    """What the model would read, as a str; `.data` is the tool's structured result.
    A result of bash() also has `.ok` and `.code`: they say how the command ended.

    `.json()` reads the one JSON value in it.

    Models also write `await tool()`, `.text`, `.stdout` and `["file"]`, each of which
    would cost a failed call. None of them means anything else on a str.
    """

    data: Any = None
    # Declared, with no value: a value here would hide the same field of another tool.
    ok: "bool"
    code: "int | None"
    command: "str | None"
    why: "str"

    @property
    def text(self):
        return str(self)

    def json(self):
        """The JSON value, also with other lines around it: a command's stderr is in the text."""
        with contextlib.suppress(ValueError):
            return json.loads(self)
        found, end = [], 0
        # Not an indented one, which is a part of something that is cut.
        for start in re.finditer(r"^[\[{]", self, re.M):
            if start.start() < end:
                continue
            try:
                value, end = json.JSONDecoder().raw_decode(self, start.start())
            except json.JSONDecodeError as error:
                if "\n" in self[start.start() : error.pos]:  # a broken value: its parts are not the value
                    found = []
                    break
                continue  # a line such as "[warn] old"
            after = _AFTER_JSON.match(self, end)
            if not after:
                continue
            if after[1] or self[max(0, start.start() - 200) : start.start()].rstrip().endswith((",", "[")):
                found = []  # a part of a list that is cut or broken
                break
            found.append(value)
        if len(found) == 1:
            return found[0]
        what = f"{len(found)} JSON values: parse each line" if found else "no JSON value"
        raise ValueError(f"{what}. It starts with: {self[:200]}")

    def __getattr__(self, name):
        if isinstance(self.data, dict) and name in self.data:
            return self.data[name]
        return getattr(self.data, name)

    def __getitem__(self, key):
        return self.data[key] if isinstance(key, str) else super().__getitem__(key)

    def __await__(self):
        yield from ()
        return self


_calls = {}
_call_ids = itertools.count(1)


def tool(name, input=None, /, **arguments):
    """Call a Claude Code tool under the session's permission rules."""
    arguments = {**(input or {}), **arguments}
    if _cell is None:
        raise ToolError("tools can only be called while a cell is running")
    call_id = next(_call_ids)
    answer = queue.SimpleQueue()
    _calls[call_id] = answer
    try:
        if _cell.stopped_by:
            raise ToolError("the cell was stopped")
        _send({"type": "call", "id": call_id, "tool": name, "input": arguments})
        reply = answer.get()
    finally:
        _calls.pop(call_id, None)
    if reply.get("error") is not None:
        hint = ""
        if name == "Edit" and "String to replace not found" in reply["error"]:
            with contextlib.suppress(OSError, KeyError):
                hint = "\n" + _closest(_text_of(arguments["file_path"]), arguments["old_string"])
        raise ToolError(f"{name}: {reply['error']}{hint}")
    saved = reply.get("saved")
    text = Path(saved).read_text("utf-8", "replace") if saved else reply.get("text") or ""
    result = ToolResult(text)
    result.data = reply.get("data")
    if saved and isinstance(result.data, dict) and "stdout" in result.data:
        result.data["stdout"] = text  # it came cut, as the text did
    return result


def _ended(result, ok, code, why=""):
    """Sets how a command ended. Only on results of bash(): another tool's own `ok` or
    `code` field stays as it is."""
    result.ok, result.code, result.why, result.command = ok, code, why, None
    return result


def _failed(text, code, why):
    result = ToolResult(text)
    result.data = {"stdout": text, "stderr": ""}
    return _ended(result, False, code, why)


# A command that ran and failed. A refusal has no exit code, and always raises.
_EXIT = re.compile(r"Bash: Exit code (\d+)\n?")


def bash(command, input=None, *, check=True, **arguments):
    """Run a command through Claude Code's Bash tool. With `check=False`, one that exits
    with a code other than 0 is a result and not a ToolError."""
    try:
        result = tool("Bash", input, command=command, **arguments)
    except ToolError as error:
        ran = _EXIT.match(str(error))
        if check or not ran:
            raise
        return _failed(str(error)[ran.end() :], int(ran[1]), f"exit {ran[1]}")
    data = result.data if isinstance(result.data, dict) else {}
    # Moved to the background, or cut off: it did not end, so it did not pass.
    if data.get("backgroundTaskId") or data.get("interrupted"):
        return _ended(result, False, None, "still running" if data.get("backgroundTaskId") else "interrupted")
    # Claude Code takes an exit of 1 from grep, test or diff for no failure.
    return _ended(result, True, 1 if data.get("returnCodeInterpretation") else 0)


def batch(commands, *, stop_on_error=False, workers=8, **arguments):
    """Run commands in parallel. One result for each, in their order, failed ones too.
    With `stop_on_error`, no command starts after one failed; those that run go on."""
    from concurrent.futures import ThreadPoolExecutor  # slow to load, as asyncio is

    failed = threading.Event()
    refused = set()

    def run(command):
        if stop_on_error and failed.is_set():
            result = _failed("skipped: an earlier command failed", None, "skipped")
        else:
            try:
                result = bash(command, check=False, **arguments)
            except ToolError as error:
                result = _failed(str(error), None, str(error)[:400])
                refused.add(id(result))
        if not result.ok:
            failed.set()
        result.command = command
        return result

    # One string would run each of its characters.
    commands = [commands] if isinstance(commands, str) else list(commands)
    with ThreadPoolExecutor(max(1, min(len(commands), workers))) as pool:
        results = list(pool.map(run, commands))
    # Printed, so that a failure shows also when the code does not look. Refusals
    # come first and are all named.
    if bad := [r for r in results if not r.ok]:
        first = [r for r in bad if id(r) in refused]
        named = first + [r for r in bad if id(r) not in refused][:5]
        more = f" and {len(bad) - len(named)} more" if len(bad) > len(named) else ""
        why = "; ".join(f"{r.command[:60]} ({r.why})" for r in named)
        print(f"batch: {len(bad)} of {len(results)} failed: {why}{more}")
    return results


def _text_of(path):
    """A file as Edit compares it: with the line ends of Unix."""
    return Path(path).read_text("utf-8", "replace")


def _closest(text, old):
    """The lines that are most like `old`, which is not in the text."""
    words = re.compile(r"\w+|[^\w\s]")
    wanted = [set(words.findall(line)) for line in old.strip("\n").split("\n")[:20]]
    lines = text.split("\n")[:50_000]
    found = [set(words.findall(line)) for line in lines]

    def likeness(at):
        return sum(2 * len(a & b) / (len(a) + len(b)) for a, b in zip(wanted, found[at:]) if a and b)  # noqa: B905 (Python 3.9)

    at = max(range(len(lines)), key=likeness)
    if likeness(at) < sum(map(bool, wanted)) / 3:
        return "No lines of the file are like it."
    return "\n".join([f"The closest, from line {at + 1}:", *(line[:200] for line in lines[at : at + len(wanted)])])


def edit(path, old, new=None, *, replace_all=False):
    """Change a file with Claude Code's Edit tool: `edit(path, old, new)`, or several changes
    as `edit(path, [(old, new), ...])`. None is made unless each old text is there, once."""
    changes = [(old, new)] if isinstance(old, str) else list(old)
    for change in changes:
        # A string would be taken for a pair of its characters.
        is_pair = isinstance(change, (list, tuple)) and len(change) == 2
        if not is_pair or not all(isinstance(part, str) for part in change):
            raise ToolError(f"edit: {path}: nothing was changed. The changes are [(old, new), ...], not {change!r:.80}")
    changes = [tuple(part.replace("\r\n", "\n") for part in change) for change in changes]
    path = str(path)
    read = tool("Read", file_path=path, limit=1)  # Edit asks for it, and a rule can refuse it
    text = _text_of(((read.data or {}).get("file") or {}).get("filePath", path))
    for number, (old, new) in enumerate(changes, 1):
        count = text.count(old) if old else 0
        problem = ""
        if not old:
            problem = "the old text is empty"
        elif old == new:
            problem = "the old and the new text are the same"
        elif not count:
            problem = f"the old text is not there. {_closest(text, old)}"
        elif count > 1 and not replace_all:
            at = [text.count("\n", 0, found.start()) + 1 for found in re.finditer(re.escape(old), text)]
            problem = f"the old text is there {count} times, at lines {', '.join(map(str, at[:9]))}"
        if problem:
            raise ToolError(f"edit: {path}: nothing was changed. Change {number} of {len(changes)}: {problem}")
        text = text.replace(old, new)
    everywhere = {"replace_all": True} if replace_all else {}
    for number, (old, new) in enumerate(changes, 1):
        try:
            tool("Edit", file_path=path, old_string=old, new_string=new, **everywhere)
        except ToolError as error:
            if number == 1:
                raise
            raise ToolError(f"{error}\n(edit: {number - 1} of {len(changes)} changes are in {path}.)") from None
    return ToolResult(f"{path}: {len(changes)} changed")


def jobs():
    """The background jobs still running."""
    return tool("@jobs").data


def stop(id):
    """Stop a background job."""
    return str(tool("@stop", id=id))


# ---- cells ----


class _Cell:
    def __init__(self, request):
        self.id = request["id"]
        self.code = request["code"]
        self.timeout = request["timeout"]
        self.stopped_by = None
        self.error = None
        self.done = threading.Event()


_cells = queue.SimpleQueue()
_cell = None
_main_thread = threading.get_ident()
_pid = os.getpid()

_main = types.ModuleType("__main__")
_main.__dict__.update(tool=tool, bash=bash, batch=batch, edit=edit, jobs=jobs, stop=stop, ToolError=ToolError)
# Cells use these and often do not import them.
_main.__dict__.update(glob=glob, json=json, os=os, re=re, Path=Path)
sys.modules["__main__"] = _main
# These too, but loaded only for a cell that has the name.
_MODULES = "collections datetime itertools math pathlib shutil statistics sys tempfile time"
_IMPORTS = {name: (name, None) for name in _MODULES.split()} | {
    "Counter": ("collections", "Counter"),
    "defaultdict": ("collections", "defaultdict"),
    "ThreadPoolExecutor": ("concurrent.futures", "ThreadPoolExecutor"),
}


def _import_what_it_names(tree):
    names = {node.id for node in ast.walk(tree) if isinstance(node, ast.Name)}
    for name in names & _IMPORTS.keys() - _main.__dict__.keys():
        module, attribute = _IMPORTS[name]
        found = importlib.import_module(module)
        _main.__dict__[name] = getattr(found, attribute) if attribute else found


async def _run_parts(parts):
    value = None
    for part in parts:
        value = eval(part, _main.__dict__)
        if part.co_flags & inspect.CO_COROUTINE:
            value = await value
    return value


def _execute(code, name):
    linecache.cache[name] = (len(code), None, code.splitlines(True), name)
    tree = ast.parse(code, name)
    _import_what_it_names(tree)
    last = tree.body.pop() if tree.body and isinstance(tree.body[-1], ast.Expr) else None
    value = None
    parts = [compile(tree, name, "exec", ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)]
    if last is not None:
        parts.append(compile(ast.Expression(last.value), name, "eval", ast.PyCF_ALLOW_TOP_LEVEL_AWAIT))
    if any(part.co_flags & inspect.CO_COROUTINE for part in parts):
        import asyncio  # slow to load, and few cells await

        value = asyncio.run(_run_parts(parts))  # one loop, so that the last line finds the tasks of the others
    else:
        for part in parts:
            value = eval(part, _main.__dict__)
    if value is not None:
        print(value if isinstance(value, ToolResult) else repr(value))


_LIBRARY = f"{Path(os.__file__).parent}{os.sep}"


def _trim(report):
    """Leaves the frames of the cell, the project and its packages, a line for each."""
    for cause in (report.__cause__, report.__context__):
        if cause is not None:
            _trim(cause)
    # Before the cell: the kernel's own, and those of asyncio under a top-level await.
    frames = list(itertools.dropwhile(lambda frame: not frame.filename.startswith("<cell "), report.stack))
    frames = [
        traceback.FrameSummary(frame.filename, frame.lineno, frame.name, line=(frame.line or "")[:200])
        for frame in frames or report.stack
        if frame.filename != __file__
        and not frame.filename.startswith("<frozen ")
        and (not frame.filename.startswith(_LIBRARY) or "site-packages" in frame.filename)
    ]
    report.stack = traceback.StackSummary.from_list(frames)


def _unset(code):
    """The names that the code would have set."""
    with contextlib.suppress(Exception):  # an await outside of a function, or text that is no code
        names = symtable.symtable(code, "cell", "exec").get_symbols()
        set_here = [name.get_name() for name in names if name.is_assigned() or name.is_imported()]
        return [name for name in set_here if name not in _main.__dict__]
    return []


def _run(cell):
    try:
        _execute(cell.code, f"<cell {cell.id}>")
        return True
    except SystemExit as exit_:
        if exit_.code in (None, 0):
            return True
        cell.error = "SystemExit"
        _mend_streams()
        print(f"SystemExit: {exit_.code}")
    except KeyboardInterrupt:
        if not cell.stopped_by:  # the code raised it
            cell.error = "KeyboardInterrupt"
            _mend_streams()
            print("KeyboardInterrupt")
    except BaseException as error:
        cell.error = type(error).__name__
        if isinstance(error, ToolError):
            cell.error += f": {str(error).split(':')[0]}"
        _mend_streams()
        report = traceback.TracebackException.from_exception(error)
        _trim(report)
        print("".join(report.format()), end="")
        unset = _unset(cell.code)
        if unset:
            print(f"Not set, because of the error: {', '.join(unset[:20])}")
    return False


def _finish(cell, ok, lost=False):
    output, size = _take_output(None if lost and not _is_job else f"cell-{cell.id}.txt")
    if cell.stopped_by:  # said here, since the code can catch the interrupt
        why = f"time limit of {cell.timeout:g} s" if cell.stopped_by == "timeout" else "interrupted"
        fate = "The code ignored the interrupt, so the kernel restarts and variables are lost." if lost else ""
        fate = fate or ("" if _is_job else "Variables are kept.")
        output += "\n" * (output[-1:] not in ("", "\n")) + f"Stopped: {why}. {fate}".rstrip() + "\n"
    done = {"id": cell.id, "output": output, "ok": ok, "size": size, "stopped": cell.stopped_by, "lost": lost}
    done["error"] = cell.error
    _send({"type": "done", **done})


def _stop(cell, reason):
    cell.stopped_by = cell.stopped_by or reason
    signal.pthread_kill(_main_thread, signal.SIGINT)
    # Threads that wait on a tool would hold up the cell's end.
    for answer in list(_calls.values()):
        answer.put({"error": "the cell was stopped"})
    if not cell.done.wait(KILL_GRACE):
        _finish(cell, False, lost=True)
        os._exit(1)


def _on_interrupt(_signal, _frame):
    if _cell is not None and not _cell.done.is_set():
        raise KeyboardInterrupt


def _arm(seconds):
    """The last resort. One C call, such as a regex, can hold up every Python thread,
    `_watch` too. This timer needs none: it reports the line and ends the process."""
    faulthandler.dump_traceback_later(seconds + 2 * KILL_GRACE, exit=True, file=_errors)


def _watch(cell):
    """Stop the cell at its time limit; time spent waiting on tools does not count."""
    used, last = 0.0, time.monotonic()
    while not cell.done.wait(0.1):
        _arm(max(cell.timeout - used, 0))
        if cell.done.is_set():  # ended just now: no timer may outlive its cell
            faulthandler.cancel_dump_traceback_later()
        now = time.monotonic()
        if not _calls:
            used += now - last
        last = now
        if used > cell.timeout:
            _stop(cell, "timeout")
            return


def _keep_temp_folder():
    """start.sh deletes folders that nobody used for days, and so do some systems."""
    folder = tempfile.gettempdir()
    with contextlib.suppress(OSError):
        try:
            os.utime(folder)
        except FileNotFoundError:
            Path(folder).mkdir(0o700)


def _read_requests():
    for line in _requests:
        request = json.loads(line)
        if request["type"] == "exec":
            _cells.put(_Cell(request))
        elif request["type"] == "result":
            if answer := _calls.get(request["id"]):
                answer.put(request)
        elif request["type"] == "interrupt" and (cell := _cell):
            threading.Thread(target=_stop, args=(cell, "interrupted"), daemon=True).start()
    os._exit(0)  # the mod is gone


def main():
    global _cell
    _redirect_standard_streams()
    signal.signal(signal.SIGINT, _on_interrupt)
    # Import the project's modules, not the kernel's folder. PYTHONSAFEPATH asks for neither.
    if not getattr(sys.flags, "safe_path", False):
        sys.path[0] = ""
    sys.dont_write_bytecode = True  # no __pycache__ in the project
    gc.set_threshold(10_000, 10, 10)  # the default slows down loading many rows
    threading.Thread(target=_read_requests, daemon=True).start()
    ready = {"type": "ready", "output": _capture.name if _is_job else None}
    _send(ready | {"version": platform.python_version(), "path": sys.executable})
    while True:
        cell = _cells.get()
        _keep_temp_folder()
        _cell = cell
        _arm(cell.timeout)
        threading.Thread(target=_watch, args=(cell,), daemon=True).start()
        ok = False
        with contextlib.suppress(KeyboardInterrupt):  # landed between the cell's end and `done`
            ok = _run(cell)
        if os.getpid() != _pid:  # a child that the cell forked
            _mend_streams()
            os._exit(0 if ok else 1)
        cell.done.set()
        faulthandler.cancel_dump_traceback_later()
        _cell = None
        _finish(cell, ok)


main()
