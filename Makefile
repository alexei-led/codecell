# Quality gates. Tools run at these versions through bunx and uvx: nothing to install.
# Renovate updates them (.github/renovate.json).
BIOME = bunx @biomejs/biome@2.6.12
TSC = bunx --package typescript@7.1.2 tsc
RUFF = uvx ruff@0.17.8
TY = uvx ty@1.5.0
SHELLCHECK = uvx --from shellcheck-py==0.12.0.1 shellcheck
ACTIONLINT = uvx --from actionlint-py==1.7.12.25 actionlint
ZIZMOR = uvx zizmor@1.33.1
LYCHEE = uvx --from lychee-bin==0.24.2 lychee

SHELL = /bin/bash
export TIMEFORMAT = %1Rs
MAKEFLAGS += --no-print-directory

.PHONY: all check fix test lint types validate ruff ty shell links workflows

all: check test

check:
	@time $(MAKE) -j4 lint ruff ty shell types validate links workflows;

lint:
	$(BIOME) check --error-on-warnings .

ruff:
	$(RUFF) check --quiet .
	$(RUFF) format --quiet --check .

ty:
	$(TY) check --quiet --python-version 3.10 kernel scripts/usage.py scripts/diagrams.py

shell:
	$(SHELLCHECK) kernel/*.sh scripts/*.sh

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

test:
	@time claude plugin test .;
	@time uv run tests/kernels.py;
