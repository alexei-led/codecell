# Quality gates. Tools run at these versions through bunx and uvx: nothing to install.
# Renovate updates them (.github/renovate.json).
BIOME = bunx @biomejs/biome@2.6.12
TSC = bunx --package typescript@7.1.2 tsc
RUFF = uvx ruff@0.17.8
TY = uvx ty@1.5.0
SHELLCHECK = uvx --from shellcheck-py==0.12.0.1 shellcheck
ACTIONLINT = uvx --from actionlint-py==1.7.12.25 actionlint
ZIZMOR = uvx zizmor@1.33.1
PRETTIER = bunx prettier@3.10.3
SHFMT = uvx --from shfmt-py==4.3.0 shfmt
LYCHEE = uvx --from lychee-bin==0.24.2 lychee

SHELL = /bin/bash
export TIMEFORMAT = %1Rs
MAKEFLAGS += --no-print-directory
SHELL_FILES = kernel/*.sh scripts/*.sh scripts/git-hooks/*

.PHONY: all check docs fix hooks test smoke lint types validate ruff ty shell markdown links workflows

all: check test

check:
	@time $(MAKE) -j4 lint ruff ty shell markdown types validate links workflows;

# All that a change to the docs alone needs.
docs: links markdown

lint:
	$(BIOME) check --error-on-warnings .

ruff:
	$(RUFF) check --quiet .
	$(RUFF) format --quiet --check .

ty:
	$(TY) check --quiet --python-version 3.10 kernel scripts/usage.py scripts/diagrams.py

shell:
	$(SHELLCHECK) $(SHELL_FILES)
	$(SHFMT) -d $(SHELL_FILES)

# Prettier and shfmt defaults, which editors and agent hooks also apply.
markdown:
	$(PRETTIER) --check --log-level warn '**/*.md'

# Relative links and heading anchors in the docs. Offline: no web link can fail the build.
links:
	$(LYCHEE) --offline --include-fragments --no-progress --quiet '**/*.md'

workflows:
ifneq ($(wildcard .github/workflows/*.yml),)
	$(ACTIONLINT)
	$(ZIZMOR) --offline --quiet --min-severity=medium .github/workflows
endif

# Claude Code writes .claude-plugin/types/ only in an interactive session; CI has none.
types:
	sh scripts/types.sh
	$(TSC) --noEmit -p .

validate:
	claude plugin validate --strict .claude-plugin/plugin.json
	claude plugin validate --strict .claude-plugin/marketplace.json

fix:
	$(BIOME) check --write .
	$(RUFF) check --fix .
	$(RUFF) format .
	$(SHFMT) -w $(SHELL_FILES)
	$(PRETTIER) --write --log-level warn '**/*.md'

# Turns on scripts/git-hooks for this clone and its worktrees.
hooks:
	git config --local core.hooksPath scripts/git-hooks

test:
	@time claude plugin test .;
	@time uv run tests/kernels.py;

# Real Claude Code and a few model turns: opt-in, in neither `all` nor CI.
smoke:
	@time sh scripts/smoke.sh
