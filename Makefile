# Quality gates. Tools run at these versions through bunx and uvx: nothing to install.
BIOME = bunx @biomejs/biome@2.6.12
TSC = bunx --package typescript@7.1.2 tsc
RUFF = uvx ruff@0.17.8

SHELL = /bin/bash
export TIMEFORMAT = %1Rs
MAKEFLAGS += --no-print-directory

.PHONY: all check fix test lint types validate ruff shell

all: check test

check:
	@time $(MAKE) -j4 lint ruff shell types validate;

lint:
	$(BIOME) check --error-on-warnings .

ruff:
	$(RUFF) check --quiet .
	$(RUFF) format --quiet --check .

shell:
	shellcheck kernel/bun.sh

# Needs .claude-plugin/types/, which Claude Code writes when it loads the mod.
types:
	$(TSC) --noEmit -p .

validate:
	claude plugin validate .

fix:
	$(BIOME) check --write .
	$(RUFF) check --fix .
	$(RUFF) format .

test:
	@time claude plugin test .;
	@time uv run tests/kernels.py;
