"""Draws the diagrams and the hero animation in docs/assets/, light and dark.

    uv run scripts/diagrams.py

Standard library only. The pictures describe what the code does: change them
with it. The Mermaid sources of the three diagrams are in docs/assets/src/.
"""

from pathlib import Path
from xml.sax.saxutils import escape

OUT = Path(__file__).resolve().parent.parent / "docs" / "assets"

SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif"
MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,'Liberation Mono',monospace"

# One palette for all pictures. model = violet, mod = blue, tools = amber,
# interpreter = green, refused = red.
THEMES = {
    "light": dict(
        bg="#ffffff",
        panel="#f6f8fa",
        box="#ffffff",
        line="#d1d9e0",
        ink="#1f2328",
        muted="#59636e",
        model="#6f42c1",
        model_bg="#f4effc",
        mod="#0b62c4",
        mod_bg="#e8f2fd",
        tool="#8a5300",
        tool_bg="#fdf3e0",
        run="#1a7431",
        run_bg="#e7f6ea",
        stop="#b3261e",
        stop_bg="#fdecea",
    ),
    "dark": dict(
        bg="#0d1117",
        panel="#151b23",
        box="#0d1117",
        line="#3d444d",
        ink="#e6edf3",
        muted="#9ea7b3",
        model="#bf9cff",
        model_bg="#221a35",
        mod="#6cb6ff",
        mod_bg="#10243d",
        tool="#e3a857",
        tool_bg="#2e2313",
        run="#6fd087",
        run_bg="#10291a",
        stop="#ff8a80",
        stop_bg="#3a1a19",
    ),
}


class Svg:
    def __init__(self, width, height, theme, label):
        self.t = THEMES[theme]
        self.width, self.height = width, height
        self.parts = []
        self.label = label
        self.style = ""

    def add(self, *parts):
        self.parts.extend(parts)

    def colour(self, name):
        return self.t.get(name, name)

    def rect(self, x, y, w, h, fill="box", stroke="line", r=10, sw=1.5, dash=False, extra=""):
        dashes = ' stroke-dasharray="6 5"' if dash else ""
        self.add(
            f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}" fill="{self.colour(fill)}" '
            f'stroke="{self.colour(stroke)}" stroke-width="{sw}"{dashes}{extra}/>'
        )

    def text(self, x, y, value, size=16, fill="ink", anchor="start", weight=400, mono=False):
        self.add(
            f'<text x="{x}" y="{y}" font-family="{MONO if mono else SANS}" font-size="{size}" '
            f'fill="{self.colour(fill)}" text-anchor="{anchor}" font-weight="{weight}">{escape(value)}</text>'
        )

    def line(self, points, stroke="muted", head=True, dash=False, sw=1.8):
        path = "M" + " L".join(f"{x} {y}" for x, y in points)
        dashes = ' stroke-dasharray="6 5"' if dash else ""
        self.add(f'<path d="{path}" fill="none" stroke="{self.colour(stroke)}" stroke-width="{sw}"{dashes}/>')
        if head:
            (x1, y1), (x, y) = points[-2], points[-1]
            dx, dy = x - x1, y - y1
            length = (dx * dx + dy * dy) ** 0.5
            ux, uy = dx / length, dy / length
            a = (x - 9 * ux - 4.5 * uy, y - 9 * uy + 4.5 * ux)
            b = (x - 9 * ux + 4.5 * uy, y - 9 * uy - 4.5 * ux)
            self.add(
                f'<path d="M{x} {y} L{a[0]:.1f} {a[1]:.1f} L{b[0]:.1f} {b[1]:.1f}Z" fill="{self.colour(stroke)}"/>'
            )

    def step(self, x, y, n):
        self.add(f'<circle cx="{x}" cy="{y}" r="11" fill="{self.colour("ink")}"/>')
        self.text(x, y + 4.5, str(n), 13, "bg", "middle", 700)

    def card(self, x, y, w, h, title, lines=(), tone="mod", mono=False):
        self.rect(x, y, w, h, f"{tone}_bg", tone)
        middle = x + w / 2
        top = y + h / 2 - (len(lines) * 21) / 2 + 6
        self.text(middle, top, title, 17, tone, "middle", 700)
        for i, value in enumerate(lines):
            self.text(
                middle,
                top + 23 + i * 21,
                value,
                14 if mono else 15,
                "ink",
                "middle",
                mono=mono,
            )

    def save(self, name, theme):
        OUT.mkdir(parents=True, exist_ok=True)
        path = OUT / f"{name}-{theme}.svg"
        style = f"<style>{self.style}</style>" if self.style else ""
        path.write_text(
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{self.width}" height="{self.height}" '
            f'viewBox="0 0 {self.width} {self.height}" role="img" aria-label="{escape(self.label)}">{style}'
            f'<rect width="{self.width}" height="{self.height}" fill="{self.t["bg"]}"/>'
            + "".join(self.parts)
            + "</svg>\n"
        )
        print(path.name, path.stat().st_size)


def architecture(theme):
    s = Svg(
        720,
        740,
        theme,
        "Architecture: the model calls Code. The mod passes the call through Claude Code's permission check, "
        "runs it in an interpreter process, and sends tool calls in the code back through the same check.",
    )
    s.card(60, 20, 600, 66, "Model", ["writes one script, reads one result"], "model")

    s.rect(20, 126, 680, 370, "panel", "line", 14)
    s.text(690, 152, "Claude Code", 16, "muted", "end", 700)

    def hook(y, h, title, lines):
        s.rect(40, y, 440, h, "mod_bg", "mod")
        s.text(56, y + 27, title, 14.5, "mod", mono=True, weight=700)
        for i, value in enumerate(lines):
            s.text(56, y + 50 + i * 21, value, 14.5, "ink")

    hook(170, 66, "mod · tool.call", ["calls Code again with $.agent.call"])
    s.rect(40, 260, 440, 66, "box", "ink")
    s.text(260, 288, "Permission check", 17, "ink", "middle", 700)
    s.text(260, 310, "rules · hooks · classifier or dialog", 14, "muted", "middle")
    hook(
        350,
        126,
        "mod · tool.run",
        ["sends the code to the interpreter", "runs each tool() and bash() call", "with $.agent.call: same checks"],
    )
    s.line([(260, 236), (260, 258)], "mod")
    s.line([(260, 326), (260, 348)], "mod")

    s.rect(550, 170, 130, 306, "tool_bg", "tool")
    s.text(615, 202, "Tools", 17, "tool", "middle", 700)
    for i, name in enumerate(["Bash", "Read", "Edit", "MCP", "…"]):
        s.rect(564, 224 + i * 48, 102, 36, "box", "line", 7, 1)
        s.text(615, 247 + i * 48, name, 14, "ink", "middle", mono=True)

    s.line([(480, 414), (548, 414)], "tool")
    s.line([(550, 442), (482, 442)], "tool")
    s.text(515, 404, "call", 13, "muted", "middle")
    s.text(515, 461, "result", 13, "muted", "middle")

    s.line([(150, 86), (150, 168)], "model")
    s.step(150, 107, 1)
    s.text(170, 112, "Code({ code })", 14, "ink", mono=True)
    s.line([(515, 350), (515, 88)], "model")
    s.line([(480, 350), (515, 350)], "model", head=False)
    s.step(515, 107, 6)
    s.text(535, 112, "printed text", 15, "ink")

    s.rect(40, 580, 640, 138, "run_bg", "run")
    s.text(360, 610, "Interpreter process", 17, "run", "middle", 700)
    s.text(360, 634, "Python (uv)  or  TypeScript / JavaScript (Bun)", 15, "ink", "middle")
    s.text(360, 658, "variables stay between calls", 15, "ink", "middle")
    s.text(360, 696, "sandboxed when the sandbox setting is on", 14, "muted", "middle")

    for x, n, label, up in [
        (62, 2, "exec", False),
        (168, 3, "tool call", True),
        (284, 4, "tool result", False),
        (408, 5, "done + output", True),
    ]:
        ends = [(x, 478), (x, 578)]
        s.line(ends[::-1] if up else ends, "run")
        s.step(x, 528, n)
        s.text(x + 15, 533, label, 14, "ink")
    s.text(690, 565, "JSON lines", 13.5, "muted", "end")
    s.save("architecture", theme)


def permissions(theme):
    s = Svg(
        720,
        810,
        theme,
        "Permission flow of a Code call, of a tool call in the code, and of plain code. "
        "Without a sandbox, permission rules do not see plain code.",
    )

    def gate(y, title, sub):
        s.rect(60, y, 390, 62, "box", "ink")
        s.text(255, y + 26, title, 16.5, "ink", "middle", 700)
        s.text(255, y + 48, sub, 14, "muted", "middle")

    def side(y, title, sub, tone, x=520, w=180):
        s.card(x, y, w, 62, title, [sub] if sub else [], tone)

    def down(y1, y2, label="", x=255):
        s.line([(x, y1), (x, y2)])
        if label:
            s.text(x + 10, (y1 + y2) / 2 + 5, label, 14, "muted")

    def out(y, label, stroke="muted"):
        s.line([(450, y), (518, y)], stroke)
        s.text(484, y - 8, label, 14, "muted", "middle")

    s.text(20, 30, "A. The Code call", 17, "ink", weight=700)
    s.card(60, 46, 390, 40, "Model calls Code", [], "model")
    down(86, 108)
    gate(110, "Deny rule or hook?", "for Code itself")
    out(141, "yes", "stop")
    side(110, "Refused", "code does not run", "stop")
    down(172, 198, "no")
    gate(
        200,
        "Allow rule, classifier or you",
        "auto mode: classifier. Other modes: dialog",
    )
    out(231, "no", "stop")
    side(200, "Refused", "", "stop")
    down(262, 288, "yes")
    s.card(60, 290, 390, 44, "The code runs", [], "run")
    s.text(468, 308, "Sandbox on but not", 13.5, "muted")
    s.text(468, 326, "available: no start", 13.5, "muted")

    s.line([(150, 334), (150, 380)])
    s.line([(360, 334), (360, 356), (540, 356), (540, 528)], head=True)

    s.text(20, 404, "B. tool() and bash() in the code", 17, "ink", weight=700)
    s.rect(20, 420, 340, 64, "mod_bg", "mod")
    s.text(190, 447, "Runs as the agent's own call", 16, "mod", "middle", 700)
    s.text(190, 469, "$.agent.call", 14, "ink", "middle", mono=True)
    s.line([(190, 484), (190, 512)])
    s.rect(20, 514, 340, 92, "box", "ink")
    s.text(190, 542, "Permission check", 16.5, "ink", "middle", 700)
    s.text(190, 566, "deny rules · allow rules", 14, "muted", "middle")
    s.text(190, 588, "classifier or dialog", 14, "muted", "middle")
    s.line([(100, 606), (100, 656)], "run")
    s.text(110, 636, "allowed", 14, "muted")
    s.line([(280, 606), (280, 656)], "stop")
    s.text(290, 636, "refused", 14, "muted")
    s.card(20, 658, 160, 62, "Tool runs", ["result to code"], "run")
    s.card(200, 658, 160, 62, "ToolError", ["code can catch"], "stop")

    s.text(390, 554, "C. Plain code", 17, "ink", weight=700)
    s.rect(390, 570, 310, 56, "box", "ink")
    s.text(545, 594, "open(), subprocess, fetch", 14.5, "ink", "middle", mono=True)
    s.text(545, 615, "no permission check", 14, "muted", "middle")
    s.line([(470, 626), (470, 656)], "run")
    s.line([(630, 626), (630, 656)], "stop")
    s.text(460, 646, "sandbox", 14, "muted", "end")
    s.text(620, 646, "no sandbox", 14, "muted", "end")
    s.card(390, 658, 150, 84, "OS limits", ["writes, most", "network"], "run")
    s.rect(550, 658, 150, 84, "stop_bg", "stop", sw=3)
    s.text(625, 688, "Hole", 17, "stop", "middle", 700)
    s.text(625, 710, "no rule sees", 15, "ink", "middle")
    s.text(625, 730, "this code", 15, "ink", "middle")

    s.rect(20, 760, 680, 36, "panel", "line", 8, 1)
    s.text(
        360,
        784,
        'A Read deny rule stops tool("Read"), not open().',
        15,
        "ink",
        "middle",
    )
    s.save("permissions", theme)


def lifetime(theme):
    s = Svg(
        720,
        590,
        theme,
        "Lifetime of variables: they stay between calls. Esc or the time limit keeps "
        "Python variables and loses TypeScript variables. A background job has its own "
        "interpreter and sends a message at the end.",
    )

    def chip(x, y, w, title, sub, tone):
        s.rect(x, y, w, 62, f"{tone}_bg", tone, 8)
        s.text(x + w / 2, y + 26, title, 15, tone, "middle", 700, mono=True)
        s.text(x + w / 2, y + 48, sub, 14, "ink", "middle")

    def lane(y, title, tone):
        s.text(20, y, title, 17, tone, weight=700)

    def stop(x, y, label="Esc / time limit"):
        s.line([(x, y - 8), (x, y + 70)], "stop", head=False, dash=True)
        s.text(x, y - 14, label, 13.5, "stop", "middle", 700)

    lane(36, "Python", "mod")
    chip(20, 60, 140, "x = load()", "call 1", "mod")
    s.line([(160, 91), (196, 91)], "mod")
    chip(198, 60, 140, "len(x)", "x is there", "mod")
    s.line([(338, 91), (512, 91)], "mod")
    stop(425, 60)
    chip(514, 60, 186, "x[0]", "x is still there", "run")

    lane(184, "TypeScript", "tool")
    chip(20, 208, 140, "x = load()", "call 1", "tool")
    s.line([(160, 239), (196, 239)], "tool")
    chip(198, 208, 140, "x.length", "x is there", "tool")
    s.line([(338, 239), (512, 239)], "tool", dash=True)
    stop(425, 208)
    chip(514, 208, 186, "x", "lost: new worker", "stop")

    s.line([(20, 302), (700, 302)], "line", head=False, sw=1)

    lane(336, "Background job", "model")
    s.text(184, 336, "background: true", 14, "muted", mono=True)
    chip(20, 388, 140, "job1", "returns at once", "model")
    s.line([(160, 419), (512, 419)], "model")
    s.text(292, 408, "own fresh interpreter, no x", 14.5, "ink", "middle")
    stop(425, 388, "Esc")
    s.text(292, 442, "its own time limit stops it", 14, "muted", "middle")
    chip(514, 388, 186, "message", "with the output", "run")

    s.rect(20, 478, 680, 92, "panel", "line", 10, 1)
    for i, value in enumerate(
        [
            "Variables are also lost: reset, option change, mod reload, session end.",
            "Python code that ignores the interrupt for 5 s: the kernel restarts.",
            "A job ends with the session or a mod reload. Subagents can start one too.",
        ]
    ):
        s.text(36, 504 + i * 26, value, 14.5, "ink")
    s.save("lifetime", theme)


# ---- hero ----

CYCLE = 14.0  # seconds; 0% is the finished picture, so a still frame shows all of it


def hero(theme):
    s = Svg(
        840,
        470,
        theme,
        "The same task two ways. With Bash calls, every result goes into the model's "
        "context. With one Code call, results stay in the interpreter and one line comes back.",
    )
    names = []

    def anim(at, dx=0, dy=0, grow=False):
        """Opens a group that is hidden at the rebuild and arrives at second `at` from (dx, dy)."""
        name = f"a{len(names)}"
        names.append(name)
        start, end = at / CYCLE * 100, (at + 0.9) / CYCLE * 100
        hidden = f"opacity:0;transform:translate({dx}px,{dy}px)"
        shown = "opacity:1;transform:translate(0px,0px)"
        s.style += (
            f"@keyframes {name}{{0%,20%{{{shown}}}23%{{opacity:0;transform:translate(0px,0px)}}"
            f"23.1%,{start:.1f}%{{{hidden}}}{end:.1f}%,100%{{{shown}}}}}"
            f".{name}{{animation:{name} {CYCLE:g}s ease-in-out infinite}}"
        )
        s.add(f'<g class="{name}">')

    def close():
        s.add("</g>")

    def context(x):
        s.rect(x, 96, 150, 340, "model_bg", "model", 10)
        s.text(x + 75, 120, "model context", 15, "model", "middle", 700)

    for x, title, sub in [
        (12, "Bash calls", "every result goes into context"),
        (428, "One Code call", "results stay in the interpreter"),
    ]:
        s.rect(x, 12, 400, 446, "panel", "line", 14)
        s.text(x + 200, 46, title, 21, "ink", "middle", 700)
        s.text(x + 200, 72, sub, 15, "muted", "middle")

    # left: call -> result -> context, four times
    context(28)
    commands = ["cat api.log", "cat auth.log", "cat web.log", "cat db.log"]
    sizes = [62, 54, 70, 58]
    top = 134
    for i, (command, size) in enumerate(zip(commands, sizes, strict=True)):
        y = 108 + i * 84
        at = 3.6 + i * 2.1
        anim(at)
        s.rect(236, y, 160, 46, "tool_bg", "tool", 8)
        s.text(316, y + 20, "Bash", 14, "tool", "middle", 700)
        s.text(316, y + 38, command, 13, "ink", "middle", mono=True)
        s.line([(234, y + 23), (182, top + size / 2)], "muted", sw=1.2)
        close()
        anim(at + 0.6, dx=200, dy=y - top)
        s.rect(40, top, 126, 14, "tool", "tool", 3, 0)
        s.rect(40, top + 17, 126, size - 17, "tool_bg", "tool", 4, 1)
        for k in range((size - 24) // 9):
            s.rect(
                48,
                top + 25 + k * 9,
                [104, 86, 96, 70, 92][k % 5],
                3,
                "tool",
                "tool",
                1,
                0,
                extra=' opacity="0.55"',
            )
        close()
        top += size + 6

    # right: one call; four results stay inside the interpreter
    context(444)
    s.rect(624, 96, 192, 340, "run_bg", "run", 10)
    s.text(720, 120, "interpreter", 15, "run", "middle", 700)

    anim(3.6, dx=-180)
    s.rect(456, 134, 126, 62, "mod_bg", "mod", 4)
    s.text(466, 153, "Code", 14, "mod", weight=700)
    for k, width in enumerate([96, 74, 88]):
        s.rect(466, 162 + k * 10, width, 4, "mod", "mod", 2, 0, extra=' opacity="0.7"')
    close()
    anim(4.6)
    s.line([(584, 165), (638, 165)], "mod")
    s.rect(640, 134, 160, 62, "box", "mod", 8)
    for k, value in enumerate(["for f in logs:", 'r = bash("cat "+f)', "print(total)"]):
        s.text(661 if k == 1 else 648, 151 + k * 17, value, 12.5, "ink", mono=True)
    close()

    for i in range(len(sizes)):
        y = 208 + i * 56
        anim(5.6 + i * 1.1, dx=70)
        s.rect(640, y, 160, 48, "tool_bg", "tool", 4, 1)
        s.text(650, y + 16, f"result {i + 1}", 12.5, "tool", weight=700)
        for k in range(3):
            s.rect(
                650,
                y + 23 + k * 7,
                [130, 104, 118][(k + i) % 3],
                3,
                "tool",
                "tool",
                1,
                0,
                extra=' opacity="0.55"',
            )
        close()

    anim(10.6, dx=180, dy=200)
    s.rect(456, 202, 126, 18, "run", "run", 3, 0)
    s.text(519, 215, "one line", 12.5, "bg", "middle", 700)
    close()
    anim(11.4)
    s.line([(622, 408), (590, 408), (590, 211), (586, 211)], "run")
    close()

    s.style += "@media (prefers-reduced-motion:reduce){g[class]{animation:none!important}}"
    s.save("hero", theme)


# One step of the flow animation: (caption, the station that lights up, the dot's path).
STEP = 2.8
FLOW = [
    ("Claude writes one script", "model", [(190, 133), (232, 133)]),
    ("Claude Code checks it: deny rules, then an allow rule, the classifier or you", "tool", [(380, 133), (422, 133)]),
    ("It runs in an interpreter that keeps its variables", "run", [(530, 133), (530, 133)]),
    ("Each tool() and bash() in it passes the same check", "mod", [(638, 115), (682, 115), (682, 151), (638, 151)]),
    ("Only what the script prints goes back to Claude", "model", [(530, 210), (530, 262), (105, 262), (105, 212)]),
]


def flow(theme):
    s = Svg(
        840,
        372,
        theme,
        "One Code call. Claude writes a script. Claude Code checks it. An interpreter runs it and keeps "
        "its variables. Each tool call in the script passes the same check. Only the printed text goes back.",
    )
    total = STEP * len(FLOW)

    def during(name, n, on="opacity:1", off="opacity:0"):
        """A style rule that holds `on` for the seconds of step n."""
        start, end = n * STEP / total * 100, (n + 1) * STEP / total * 100
        fade = 0.25 / total * 100
        frames = f"{start + fade:.2f}%,{end - fade:.2f}%{{{on}}}"
        edges = "".join(f"{p:.2f}%{{{off}}}" for p in (start, end))
        rest = f"0%{{{off}}}" if n else ""
        last = f"100%{{{off}}}" if n + 1 < len(FLOW) else ""
        s.style += f"@keyframes {name}{{{rest}{edges}{frames}{last}}}"
        s.style += f".{name}{{opacity:0;animation:{name} {total:g}s infinite}}"

    stations = [
        (20, 170, "model", "Claude", ["writes a script,", "reads one result"]),
        (232, 148, "tool", "Check", ["rules · classifier", "or your yes"]),
        (422, 216, "run", "Interpreter", ["Python or TypeScript", "variables stay"]),
        (682, 138, "mod", "Tools", ["Read · Bash", "Edit · MCP"]),
    ]
    for x, w, tone, title, lines in stations:
        s.card(x, 56, w, 154, title, lines, tone)
    s.line([(190, 133), (230, 133)])
    s.line([(380, 133), (420, 133)])
    s.line([(638, 115), (680, 115)], "mod")
    s.line([(682, 151), (640, 151)], "mod")
    s.line([(530, 210), (530, 262), (105, 262), (105, 212)], "run")
    s.text(318, 254, "printed text only", 14, "run", "middle", 700)
    s.text(660, 104, "call", 12.5, "muted", "middle")
    s.text(660, 170, "result", 12.5, "muted", "middle")

    for n, (caption, tone, points) in enumerate(FLOW):
        x, w = next((x, w) for x, w, t, *_ in stations if t == tone)
        during(f"lit{n}", n)
        s.add(f'<g class="lit{n}">')
        s.rect(x - 4, 52, w + 8, 162, "none", tone, 13, 4)
        s.text(420, 30, f"{n + 1}. {caption}", 17, "ink", "middle", 700)
        s.add("</g>")

        # The dot goes along its path while the step lasts.
        start = n * STEP / total * 100
        (x0, y0), moves = points[0], points[1:]
        legs = "".join(
            f"{start + (0.3 + (i + 1) * (STEP - 0.8) / len(moves)) / total * 100:.2f}%"
            f"{{transform:translate({px - x0}px,{py - y0}px)}}"
            for i, (px, py) in enumerate(moves)
        )
        s.style += (
            f"@keyframes go{n}{{0%,{start + 0.3 / total * 100:.2f}%{{transform:translate(0px,0px)}}{legs}}}"
            f".go{n}{{animation:go{n} {total:g}s linear infinite}}"
        )
        s.add(f'<g class="lit{n}"><g class="go{n}">')
        s.add(f'<circle cx="{x0}" cy="{y0}" r="8" fill="{s.colour(tone)}" stroke="{s.colour("bg")}" stroke-width="2"/>')
        s.add("</g></g>")

    # What the model reads against what stays in the interpreter.
    for y, label, tone, width, steps in [
        (306, "into model context", "model", 14, 4),
        (338, "kept in the interpreter", "run", 520, 2),
    ]:
        s.text(20, y + 12, label, 14, tone, weight=700)
        s.rect(220, y, 600, 16, "panel", "line", 5, 1)
        start = (steps * STEP + 0.4) / total * 100
        s.style += (
            f"@keyframes grow{steps}{{0%,{start:.2f}%{{transform:scaleX(0)}}"
            f"{start + 12:.2f}%,100%{{transform:scaleX(1)}}}}"
            f".grow{steps}{{transform-origin:220px 0;animation:grow{steps} {total:g}s ease-out infinite}}"
        )
        s.add(f'<g class="grow{steps}">')
        s.rect(220, y, width, 16, tone, tone, 5, 0)
        s.add("</g>")

    s.text(820, 366, "A sketch, not a measurement", 11.5, "muted", "end")

    # Without motion: no dot, one caption for all.
    s.add('<g class="still">')
    s.text(420, 30, "One Code call", 17, "ink", "middle", 700)
    s.add("</g>")
    s.style += (
        ".still{display:none}@media (prefers-reduced-motion:reduce){g[class]{animation:none!important}"
        "[class^=lit]{display:none}.still{display:inline}}"
    )
    s.save("flow", theme)


for theme in THEMES:
    flow(theme)
    architecture(theme)
    permissions(theme)
    lifetime(theme)
    hero(theme)
