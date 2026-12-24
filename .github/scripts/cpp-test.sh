#!/usr/bin/env bash
# Build and run the C++ module tests. Runs the same locally and in CI.
#   usage: .github/scripts/cpp-test.sh [plain|tsan]
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
case "${1:-plain}" in
  plain) flags=(-O1) ;;
  tsan)  flags=(-g -fsanitize=thread) ;;
  *) echo "unknown mode: $1" >&2; exit 2 ;;
esac
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
cd "$out"   # the tests write log files into the working directory

build() { g++ -std=c++20 -Wall -Wextra "${flags[@]}" "$root/$1" -o "$2" -pthread; }

for module in telemetry-harness harness-evidence-layer; do
  echo "== $module (${1:-plain})"
  build "$module/main_test.cpp" "$module"
  "./$module"
done

# The fatal path must abort() (SIGABRT, exit 134). Any other exit is a failure.
echo "== telemetry-harness fatal path"
build telemetry-harness/fatal_path_test.cpp fatal
status=0
(./fatal) >fatal.log 2>&1 || status=$?
cat fatal.log
if [[ $status -ne 134 ]] || grep -q "halt did not trigger" fatal.log; then
  echo "fatal path: expected abort (134), got $status" >&2
  exit 1
fi
echo "fatal path: aborted as expected"
