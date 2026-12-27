#!/bin/sh
# Writes .claude-plugin/types/ where no interactive session did, as in CI: the declarations
# Anthropic publishes, and the built-in tool inputs that the mod and its tests read.
# Never overwrites.
set -eu
dir=.claude-plugin/types
[ -f "$dir/tsconfig.json" ] && exit 0
# The last published commit before Claude Code 2.1.358.
ref=823e6c1cd42dd1fcc02f3656b6e5d9a584601d9e
mkdir -p "$dir/claude-code" "$dir/claude-code-tools"
curl -fsSL "https://raw.githubusercontent.com/anthropics/claude-code/$ref/mods/types/claude-code.d.ts" \
	-o "$dir/claude-code/index.d.ts"
cat >"$dir/claude-code-tools/index.d.ts" <<'EOF'
declare module 'claude-code' {
  interface BuiltinToolInputs {
    Bash: { command: string; description?: string; timeout?: number; run_in_background?: boolean }
    AskUserQuestion: { questions: { question: string }[] }
  }
}
EOF
cat >"$dir/tsconfig.json" <<'EOF'
{
  "compilerOptions": {
    "target": "es2023",
    "lib": ["es2023"],
    "module": "esnext",
    "moduleResolution": "bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "noEmit": true,
    "skipLibCheck": true,
    "jsx": "react",
    "jsxFactory": "h",
    "jsxFragmentFactory": "Fragment",
    "typeRoots": ["."],
    "types": ["claude-code", "claude-code-tools"]
  },
  "include": ["../../hooks", "../../types", "../../tests"]
}
EOF
