#!/usr/bin/env bash
# Run pytest for one module and fail if ANY test was skipped or xfailed.
# pytest exits 0 on skips, so a missing database would otherwise look green.
# It already exits non-zero when nothing is collected.
#   usage: .github/scripts/pytest-strict.sh <module-dir>
set -euo pipefail
cd "${1:?module directory required}"
report="$(mktemp)"
trap 'rm -f "$report"' EXIT
python -m pytest tests -v -rsx --junitxml="$report"
python - "$report" <<'PY'
import sys
import xml.etree.ElementTree as ET
suites = list(ET.parse(sys.argv[1]).getroot().iter("testsuite"))
tests = sum(int(s.get("tests", 0)) for s in suites)
skipped = sum(int(s.get("skipped", 0)) for s in suites)
print(f"strict gate: {tests} tests, {skipped} skipped")
sys.exit(1 if skipped or not tests else 0)
PY
