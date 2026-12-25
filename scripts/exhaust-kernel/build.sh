#!/usr/bin/env bash
# Baut den Rechenkern neu und schreibt ihn als Base64 in src/lib/dragy/exhaust/kernelWasm.ts.
# Braucht clang und wasm-ld (LLVM 16 oder neuer). Danach: bun scripts/exhaust-kernel/anchors.ts
set -euo pipefail
cd "$(dirname "$0")"
out="$(mktemp)"
clang --target=wasm32 -O3 -ffast-math -fno-finite-math-only -msimd128 -mbulk-memory -nostdlib \
  -Wl,--no-entry -Wl,--strip-all -Wl,-z,stack-size=262144 -w kernel.c -o "$out"
target=../../src/lib/dragy/exhaust/kernelWasm.ts
{
  echo "// Automatisch erzeugt von scripts/exhaust-kernel/build.sh – nicht von Hand ändern."
  echo "// prettier-ignore"
  echo "export const KERNEL_WASM_BASE64 ="
  echo "  \"$(base64 -w0 "$out" 2>/dev/null || base64 -i "$out" | tr -d '\n')\";"
} > "$target"
rm -f "$out"
echo "geschrieben: $target"
