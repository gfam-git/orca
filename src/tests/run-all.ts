#!/usr/bin/env ts-node
/**
 * Test runner — executes every test suite under src/tests/ and aggregates
 * results. Usage: `npm test` (after `npm run build`, since the startup tests
 * exercise the built entry).
 */

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const TEST_FILES = [
  "src/tests/orc/orca-api-root-test.ts",
  "src/tests/orc/path-parameter-test.ts",
  "src/tests/orc/orc-spec-parser.ts",
  "src/tests/mcp/auth-test.ts",
  "src/tests/mcp/exclude-tags-test.ts",
  "src/tests/mcp/exclude-tags-additional-test.ts",
  "src/tests/mcp/input-tool-test.ts",
  "src/tests/mcp/session-management-test.ts",
  "src/tests/mcp/json-param-parse-test.ts",
  "src/tests/mcp/quick-verify.ts",
  "src/tests/mcp/server-detection-test.ts",
  "src/tests/startup/startup-test.ts",
];

let failedSuites = 0;

for (const file of TEST_FILES) {
  const target = path.join(REPO_ROOT, file);
  console.log(`\n▶ ${file}`);

  const tsxCmd = process.platform === "win32"
    ? "node_modules/.bin/tsx.cmd"
    : "tsx";
  const result = spawnSync(tsxCmd, [target], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    stdio: ["inherit", "pipe", "pipe"],
  });

  if (result.error) {
    console.error(`  ✗ runner error: ${result.error.message}`);
    failedSuites++;
    continue;
  }

  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  const summary = stdout.match(/(\d+) passed, (\d+) failed/);

  if (result.status === 0) {
    console.log(`  ✓ ${summary ? summary[0] : "ok"}`);
  } else {
    console.error(`  ✗ suite failed (exit ${result.status})`);
    if (stderr) {
      console.error(`    ${stderr.trim().split("\n").join("\n    ")}`);
    }
    failedSuites++;
  }
}

console.log(`\n${TEST_FILES.length - failedSuites}/${TEST_FILES.length} suites passed`);

if (failedSuites > 0) {
  process.exit(1);
}