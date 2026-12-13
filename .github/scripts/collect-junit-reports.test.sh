#!/usr/bin/env bash
# SUT: .github/scripts/collect-junit-reports.sh
set -euo pipefail

repo_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
collector="$repo_dir/.github/scripts/collect-junit-reports.sh"
fixture=$(mktemp -d "${TMPDIR:-/tmp}/junit-reports.XXXXXX")
trap 'rm -rf "$fixture"' EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }

cd "$fixture"
printf 'packages:\n  - "packages/*"\n' > pnpm-workspace.yaml
mkdir -p packages/sample/junit-results e2e/junit-results workers/api/junit-results
printf '{"name":"sample","version":"1.0.0"}\n' > packages/sample/package.json
export GITHUB_OUTPUT="$fixture/output"

expect_collection() {
  local outcome=$1 expected_status=$2 expected_files=$3 status=0
  shift 3
  : > "$GITHUB_OUTPUT"
  GATES_OUTCOME="$outcome" bash "$collector" "$@" > "$fixture/collector.log" 2>&1 || status=$?
  [[ "$status" == "$expected_status" ]] || fail "$outcome $*: expected exit $expected_status, got $status ($( < "$fixture/collector.log" ))"
  [[ "$( < "$GITHUB_OUTPUT" )" == "$expected_files" ]] || fail "$outcome $*: expected '$expected_files', got '$( < "$GITHUB_OUTPUT" )'"
}

browser=e2e/junit-results/unit.junit.xml
native=workers/api/junit-results/native-browser.junit.xml
unit=packages/sample/junit-results/unit.junit.xml
integration=packages/sample/junit-results/integration.junit.xml

expect_collection success 1 '' --package sample
expect_collection success 1 '' --package missing
expect_collection success 1 '' --required "$browser" "$native"
expect_collection failure 0 'files=' --package sample
expect_collection failure 0 'files=' --required "$browser" "$native"
expect_collection skipped 0 'files=' --package missing
expect_collection '' 0 'files=' --required "$browser" "$native"

printf '<testsuites/>\n' > "$unit"
: > "$integration"
printf '<testsuites/>\n' > "$browser"
: > "$native"
expect_collection skipped 0 'files=' --package sample
expect_collection skipped 0 'files=' --required "$browser" "$native"
expect_collection failure 0 "files=$unit" --package sample
expect_collection success 1 '' --required "$browser" "$native"
expect_collection failure 0 "files=$browser" --required "$browser" "$native"

printf '<testsuites/>\n' > "$integration"
printf '<testsuites/>\n' > "$native"
printf '<testsuites/>\n' > packages/sample/junit-results/other.xml
mkdir packages/sample/junit-results/directory.junit.xml
expect_collection success 0 "files=$integration,$unit" --package sample
expect_collection success 0 "files=$browser,$native" --required "$browser" "$native"

assert_failure_report() {
  local status=$1 console=$2 report=$3 testcase=$4
  [[ "$status" == 1 ]] || fail "$testcase: expected a test failure (exit 1), got $status ($( < "$console" ))"
  grep -Fq "$testcase" "$console" || fail "$testcase: missing from stdout"
  [[ -s "$report" ]] || fail "$testcase: missing or empty JUnit file"
  python3 - "$report" "$testcase" <<'PY'
import sys
from xml.etree import ElementTree

report, name = sys.argv[1:]
cases = ElementTree.parse(report).findall('.//testcase')
assert any(case.get('name') == name and case.find('failure') is not None for case in cases), name
PY
}

mkdir -p junit-results
printf '%s\n' 'import { test } from "node:test";' \
  'test("failing node fixture", () => { throw new Error("intentional failure"); });' > node.test.mjs
node_status=0
node --test --test-reporter=spec --test-reporter-destination=stdout \
  --test-reporter=junit --test-reporter-destination=junit-results/node.junit.xml node.test.mjs \
  > node.stdout 2> node.stderr || node_status=$?
assert_failure_report "$node_status" node.stdout junit-results/node.junit.xml 'failing node fixture'

printf '%s\n' 'test("failing vitest fixture", () => { throw new Error("intentional failure"); });' > vitest.test.mjs
vitest_status=0
pnpm --dir "$repo_dir" --filter @animichi/contract exec vitest run --root "$fixture" --globals vitest.test.mjs \
  --reporter=default --reporter=junit --outputFile.junit="$fixture/junit-results/vitest.junit.xml" \
  > vitest.stdout 2> vitest.stderr || vitest_status=$?
assert_failure_report "$vitest_status" vitest.stdout junit-results/vitest.junit.xml 'failing vitest fixture'

echo 'JUnit collection and failed-run reports passed'
