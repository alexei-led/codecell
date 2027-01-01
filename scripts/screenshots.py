# /// script
# requires-python = ">=3.11"
# dependencies = ["pyte==0.8.2"]
# ///
"""Takes the screenshots in docs/assets/ from a real Claude Code session.

    uv run scripts/screenshots.py            # run a session (5 Haiku turns), then render
    uv run scripts/screenshots.py --render   # render again from the last captured screens

The session runs in a pty, in a synthetic demo folder with its own settings, so no user
plugins or status line show. Only the rows below the welcome header are drawn: the header
holds the account plan and the folder's path. Look at each image before you commit it.
Needs rsvg-convert, ffmpeg for the animated tour, and the JetBrains Mono font (a Nerd
Font build works too).
"""

import contextlib
import fcntl
import json
import os
import pty
import re
import select
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import time
import venv
from pathlib import Path
from xml.sax.saxutils import escape

import pyte

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "docs" / "assets"
WORK = Path(tempfile.gettempdir()) / "codecell-screenshots"
COLS, ROWS = 96, 60

# ---- the session ----


def make_demo(folder):
    shutil.rmtree(folder, ignore_errors=True)
    (folder / "logs").mkdir(parents=True)
    (folder / "build").mkdir()
    (folder / ".claude").mkdir()
    (folder / "build" / "old.log").write_text("old build output\n")
    # The pane then names the project's Python, as in a uv project.
    venv.create(folder / ".venv", symlinks=True)
    for n, service in enumerate(["api", "auth", "billing", "search"]):
        lines = [
            f"2026-03-01T10:{i % 60:02d}:00Z {service} GET /v1/items/{i} "
            f"{503 if i % (7 + n * 3) == 0 else 200} {12 + i * 7 % 90}ms"
            for i in range(1, 61)
        ]
        (folder / "logs" / f"{service}.log").write_text("\n".join(lines) + "\n")
    settings = {
        "tui": "fullscreen",  # clicks work only there
        "sandbox": {"enabled": True, "autoAllowBashIfSandboxed": True},
        "permissions": {"deny": ["Bash(rm *)"]},
    }
    (folder / ".claude" / "settings.json").write_text(json.dumps(settings))


class Screen(pyte.Screen):
    """pyte has no dim attribute; SGR 2 is kept in the unused `blink` one."""

    def select_graphic_rendition(self, *attrs, **kwargs):
        super().select_graphic_rendition(*attrs, **kwargs)
        if 22 in attrs:
            self.cursor.attrs = self.cursor.attrs._replace(blink=False)


pyte.graphics.TEXT[2] = "+blink"
# Private CSI sequences that pyte would read as SGR.
PRIVATE = re.compile(rb"\x1b\[[<>=][0-9;:]*[A-Za-z]")


class Session:
    def __init__(self, folder):
        env = {k: os.environ[k] for k in ("HOME", "PATH", "USER", "LOGNAME", "TMPDIR", "SHELL") if k in os.environ}
        env.update(
            TERM="xterm-256color",
            COLORTERM="truecolor",
            LANG="en_US.UTF-8",
            DISABLE_AUTOUPDATER="1",
            CLAUDE_CODE_DISABLE_AUTO_MEMORY="1",
            ENABLE_CLAUDEAI_MCP_SERVERS="false",
        )
        argv = [
            "claude",
            "--model",
            "haiku",
            "--setting-sources",
            "project",
            "--strict-mcp-config",
            "--permission-mode",
            "default",
            "--allowed-tools=mcp__codecell__Code",
            "--plugin-dir",
            str(ROOT),
        ]
        self.pid, self.fd = pty.fork()
        if self.pid == 0:
            os.chdir(folder)
            os.execvpe("claude", argv, env)
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", ROWS, COLS, 0, 0))
        self.screen = Screen(COLS, ROWS)
        self.stream = pyte.ByteStream(self.screen)

    def pump(self, seconds):
        end = time.time() + seconds
        while time.time() < end:
            if select.select([self.fd], [], [], 0.1)[0]:
                self.stream.feed(PRIVATE.sub(b"", os.read(self.fd, 65536)))
                (WORK / "last.txt").write_text(self.text())

    def text(self):
        return "\n".join(self.screen.display)

    def wait(self, pattern, seconds=90):
        print(f"waiting for {pattern!r}", flush=True)
        end = time.time() + seconds
        while time.time() < end:
            self.pump(0.5)
            if re.search(pattern, self.text()):
                self.pump(1)
                return
        raise SystemExit(f"no {pattern!r} on the screen:\n{self.text()}")

    def type(self, line):
        os.write(self.fd, line.encode())
        self.pump(1)
        os.write(self.fd, b"\r")

    def click(self, pattern):
        row = max(y for y, line in enumerate(self.screen.display) if re.search(pattern, line))
        column = re.search(pattern, self.screen.display[row]).start() + 3
        for end in "Mm":  # button down, then up
            os.write(self.fd, f"\x1b[<0;{column};{row + 1}{end}".encode())
            time.sleep(0.05)
        self.pump(2)

    def turn(self, line, done, seconds=90):
        self.type(line)
        self.wait(done, seconds)
        end = time.time() + seconds
        while time.time() < end:  # until the turn is over
            self.pump(3)
            if "esc to interrupt" not in self.text():
                return

    def snapshot(self, name):
        cells = [
            [
                [c.data, c.fg, c.bg, c.bold, c.italics, c.reverse, c.blink]
                for c in (self.screen.buffer[y][x] for x in range(COLS))
            ]
            for y in range(ROWS)
        ]
        (WORK / f"{name}.json").write_text(json.dumps(cells))
        print(f"---- {name}\n" + "\n".join(line.rstrip() for line in self.screen.display), flush=True)

    def close(self):
        os.kill(self.pid, signal.SIGTERM)
        time.sleep(2)
        with contextlib.suppress(ProcessLookupError):
            os.kill(self.pid, signal.SIGKILL)
        os.close(self.fd)  # macOS holds a process's exit until its pty drains
        os.waitpid(self.pid, 0)


def capture():
    WORK.mkdir(exist_ok=True)
    demo = WORK / "shop"
    make_demo(demo)
    s = Session(demo)
    try:
        s.wait(r"Try \"|\? for shortcuts", 30)
        s.turn(
            "In one Code call, read each logs/*.log with tool('Read'), count the lines with ' 503 ' per "
            "service and print one line per service. Keep the code under 8 lines. Do not check it with a "
            "second call. Then answer in one short sentence.",
            r"chars stayed in the code",
        )
        if "▸ show code" in s.text():  # open already with verbose on
            s.click(r"▸ show code")
        s.snapshot("call")
        s.turn(
            "In one Code call with language ts: read logs/api.log with await tool('Read', {file_path}) and "
            "print how many lines it has. Keep the code under 5 lines. Then answer in one short sentence.",
            r"ts · \d+ line",
        )
        s.turn(
            "Call the Code tool with background set to true and this code, then answer 'Started.': "
            "for i in range(90): print('check', i, flush=True); __import__('time').sleep(2)",
            r"Started job1",
        )
        s.type(
            "In one Code call: for each file in logs/, run bash('wc -l ' + file), then time.sleep(4), "
            "and print the output. Keep the code under 8 lines. Then answer in one short sentence."
        )
        s.wait(r"running 00:0[5-9]")
        s.snapshot("running")
        s.type("/codecell")
        s.wait(r"▌codecell")
        s.wait(r"Claude Code \d")  # the versions have been checked
        s.snapshot("pane")
        # The tour of the pane: the same frame as Home, then each other tab.
        s.snapshot("tour-1")
        # Not Stats, which would show the numbers of this machine's records.
        for n, (key, shows) in enumerate([("2", r"│ Calls "), ("4", r"│ Tools "), ("5", r"Time limits")]):
            os.write(s.fd, key.encode())
            s.wait(shows)
            s.snapshot("runtimes" if key == "4" else "settings" if key == "5" else "calls")
            s.snapshot(f"tour-{n + 2}")
        os.write(s.fd, b"1")
        s.pump(2)
        os.write(s.fd, b"x")  # stop the background run
        s.pump(2)
        os.write(s.fd, b"\x1b")
        s.pump(30)
        os.write(s.fd, b"/codecell s")
        s.wait(r"set maxTimeout")
        s.snapshot("typeahead")
        os.write(s.fd, b"\x7f" * 15)
        s.pump(1)
        s.turn(
            "In one Code call, try bash('rm build/old.log'), catch ToolError and print it. "
            "Do not retry. Then answer in one short sentence.",
            r"refused: Bash rm",
        )
        s.snapshot("refused")
    finally:
        s.close()


# ---- the pictures ----

FONT = "'JetBrains Mono','JetBrainsMono Nerd Font Mono','SFMono-Regular',Menlo,monospace"
CW, LH, PAD, BAR = 8.4, 19, 18, 36
BG, FG, BORDER, BARBG = "#14161b", "#d6d8de", "#343946", "#1c1f27"
ANSI = {
    "black": "#3b4048",
    "red": "#f0767a",
    "green": "#7fcf8a",
    "brown": "#e0b45c",
    "blue": "#7aa2f7",
    "magenta": "#c39ae6",
    "cyan": "#6cc8d0",
    "white": "#d6d8de",
    "brightblack": "#7d8494",
}


def colour(value, default):
    if value == "default":
        return default
    return ANSI.get(value) or (f"#{value}" if re.fullmatch(r"[0-9a-f]{6}", value) else default)


def mix(a, b, part):
    def pick(color, i):
        return int(color[i : i + 2], 16)

    return "#" + "".join(f"{round(pick(a, i) * part + pick(b, i) * (1 - part)):02x}" for i in (1, 3, 5))


# The rounded corners of a box: which way its line goes across, and down.
CORNERS = {"╭": (1, 1), "╮": (-1, 1), "╰": (1, -1), "╯": (-1, -1)}


def render(name, rows, title, png=None, zoom=2):
    width = COLS * CW + 2 * PAD
    height = BAR + len(rows) * LH + 2 * PAD - 8
    out = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width:.0f}" height="{height:.0f}" '
        f'font-family="{FONT}" font-size="14">',
        f'<rect x="0.5" y="0.5" width="{width - 1:.0f}" height="{height - 1:.0f}" rx="10" '
        f'fill="{BG}" stroke="{BORDER}"/>',
        f'<path d="M1 {BAR}V10a9 9 0 0 1 9-9H{width - 10:.0f}a9 9 0 0 1 9 9V{BAR}Z" fill="{BARBG}"/>',
        *(f'<circle cx="{20 + 18 * i}" cy="{BAR / 2 + 0.5}" r="5.5" fill="#4a505e"/>' for i in range(3)),
        f'<text x="{width / 2:.0f}" y="{BAR / 2 + 5}" text-anchor="middle" '
        f'fill="#9aa1b1" font-size="13">{escape(title)}</text>',
    ]
    for y, row in enumerate(rows):
        top = BAR + PAD - 6 + y * LH
        text = []
        for x, (char, fg, bg, bold, italic, reverse, dim) in enumerate(row):
            fg, bg = colour(fg, FG), colour(bg, BG)
            if reverse:
                fg, bg = bg, fg
            if dim:
                fg = mix(fg, bg, 0.62)
            if bg != BG:
                out.append(f'<rect x="{PAD + x * CW:.1f}" y="{top}" width="{CW + 0.3:.1f}" height="{LH}" fill="{bg}"/>')
            if char.strip():
                if char in "─━":
                    out.append(
                        f'<rect x="{PAD + x * CW:.1f}" y="{top + LH / 2:.1f}" width="{CW + 0.3:.1f}" '
                        f'height="1" fill="{fg}"/>'
                    )
                    continue
                if char == "│":
                    out.append(
                        f'<rect x="{PAD + x * CW + CW / 2 - 0.5:.1f}" y="{top}" width="1" '
                        f'height="{LH + 0.3}" fill="{fg}"/>'
                    )
                    continue
                if char in CORNERS:
                    across, down = CORNERS[char]
                    mx, my = PAD + x * CW + CW / 2, top + LH / 2 + 0.5
                    out.append(
                        f'<path d="M{mx + across * CW / 2:.1f} {my:.1f}H{mx + across * 4:.1f}Q{mx:.1f} {my:.1f} '
                        f'{mx:.1f} {my + down * 4:.1f}V{my + down * LH / 2:.1f}" fill="none" stroke="{fg}"/>'
                    )
                    continue
                if char == "⏺":
                    out.append(f'<circle cx="{PAD + x * CW + 4:.1f}" cy="{top + LH / 2 + 0.5:.1f}" r="4" fill="{fg}"/>')
                    continue
                style = (' font-weight="bold"' if bold else "") + (' font-style="italic"' if italic else "")
                text.append(f'<text x="{PAD + x * CW:.1f}" y="{top + 14}" fill="{fg}"{style}>{escape(char)}</text>')
        out += text
    out.append("</svg>")
    svg = WORK / f"{name}.svg"
    svg.write_text("\n".join(out))
    png = png or OUT / f"screen-{name}.png"
    subprocess.run(["rsvg-convert", "-z", str(zoom), "-o", str(png), str(svg)], check=True)
    print(png, png.stat().st_size)


def plain(row):
    return "".join(cell[0] for cell in row).rstrip()


def crop(rows, start, end=None, above=0):
    """From the last row that matches `start`, or `above` rows over it, to the next one that
    matches `end`, or the last text."""
    rows = [row for row in rows if not MODE_LINE.search(plain(row))]
    # Fullscreen keeps the prompt at the bottom: of several empty rows, one stays.
    rows = [row for i, row in enumerate(rows) if plain(row) or (i and plain(rows[i - 1]))]
    lines = [plain(row) for row in rows]
    first = max(i for i, line in enumerate(lines) if re.search(start, line))
    last = len(lines)
    if end:
        last = next(i for i in range(first + 1, len(lines)) if re.search(end, lines[i]))
    while last > first and not lines[last - 1]:
        last -= 1
    return rows[first - above : last]


# Claude Code's own line under the prompt.
MODE_LINE = re.compile(r"INSERT|mode on|for agents|for shortcuts|^ +\d+ tokens$")
# name: (first row, the row to stop before, window title, rows above the first)
PANE = r"▌codecell"  # the pane's first row, under its frame
SHOTS = {
    "call": (r"^❯ In one Code call", r"^─{10}", "Claude Code — one Code call", 0),
    "running": (r"^❯ In one Code call", None, "Claude Code — a call that runs", 0),
    "pane": (PANE, None, "Claude Code — /codecell", 1),
    "runtimes": (PANE, None, "Claude Code — runtimes and versions", 1),
    "settings": (PANE, None, "Claude Code — settings", 1),
    "refused": (r"^❯ In one Code call", None, "Claude Code — a refused inner call", 0),
}
# The animated tour: the pane's tabs, then the command at the prompt.
TOUR = [
    ("tour-1", "Home: what runs, and on which versions"),
    ("tour-2", "Calls: what Claude ran"),
    ("tour-3", "Runtimes: versions and tools"),
    ("tour-4", "Settings: change options in place"),
    ("typeahead", "The same options at the prompt: /codecell set …"),
]
SECONDS = 2.6  # for each frame


def load(name):
    return json.loads((WORK / f"{name}.json").read_text())


def tour():
    # The last frame is not the pane: it starts at the typeahead's first row.
    starts = {"typeahead": (r"status\s+What runs", 1)}
    frames = []
    for name, _ in TOUR:
        start, above = starts.get(name, (PANE, 1))
        frames.append(crop(load(name), start, above=above))
    height = max(map(len, frames))
    blank = [[" ", "default", "default", False, False, False, False]] * COLS
    for n, (rows, (name, title)) in enumerate(zip(frames, TOUR, strict=True)):
        padded = rows + [blank] * (height - len(rows))
        render(name, padded, title, png=WORK / f"frame-{n}.png", zoom=1)
    gif = OUT / "screen-tour.gif"
    filters = "split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=none"
    read = ["ffmpeg", "-v", "error", "-y", "-framerate", f"1/{SECONDS}", "-i", str(WORK / "frame-%d.png")]
    subprocess.run([*read, "-vf", filters, "-loop", "0", str(gif)], check=True)
    print(gif, gif.stat().st_size)


def main():
    if "--render" not in sys.argv:
        capture()
    OUT.mkdir(parents=True, exist_ok=True)
    for name, (start, end, title, above) in SHOTS.items():
        render(name, crop(load(name), start, end, above), title)
    tour()


if __name__ == "__main__":
    main()
