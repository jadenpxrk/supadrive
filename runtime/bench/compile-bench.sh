#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "usage: $0 <target-dir> [packages]" >&2
  exit 1
fi

target_dir="$1"
packages="${2:-20}"

if [[ ! -d "$target_dir" ]]; then
  echo "target directory does not exist: $target_dir" >&2
  exit 1
fi

work="$(mktemp -d "${target_dir%/}/supadrive-compile-XXXXXX")"
cleanup() {
  rm -rf "$work"
}
trap cleanup EXIT

cat >"${work}/go.mod" <<'EOF'
module benchapp

go 1.22
EOF

mkdir -p "${work}/cmd/app"
for i in $(seq 1 "$packages"); do
  pkg="$(printf 'pkg%02d' "$i")"
  mkdir -p "${work}/${pkg}"
  cat >"${work}/${pkg}/${pkg}.go" <<EOF
package ${pkg}

func Value() int { return ${i} }
EOF
done

{
  echo 'package main'
  echo 'import ('
  echo '  "fmt"'
  for i in $(seq 1 "$packages"); do
    pkg="$(printf 'pkg%02d' "$i")"
    echo "  \"benchapp/${pkg}\""
  done
  echo ')'
  echo 'func main() {'
  echo '  sum := 0'
  for i in $(seq 1 "$packages"); do
    pkg="$(printf 'pkg%02d' "$i")"
    echo "  sum += ${pkg}.Value()"
  done
  echo '  fmt.Println(sum)'
  echo '}'
} >"${work}/cmd/app/main.go"

start_ns="$(date +%s%N)"
(
  cd "$work"
  go build -o "${work}/app" ./cmd/app
)
end_ns="$(date +%s%N)"

elapsed_ms=$(( (end_ns - start_ns) / 1000000 ))
elapsed_s="$(awk "BEGIN { printf \"%.3f\", ${elapsed_ms}/1000 }")"

printf 'target=%s packages=%d wall_seconds=%s\n' "$target_dir" "$packages" "$elapsed_s"
