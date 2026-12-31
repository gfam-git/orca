#!/usr/bin/env ts-node
/**
 * Tests for main-module detection and startup bootstrap (src/startup.ts)
 *
 * Covers the Windows silent-crash root cause (GH #47): fragile `isMainModule`
 * detection against raw Windows filesystem paths, `.cmd` launcher shims, and
 * the requirement that startup never exits silently.
 *
 * Run with: npx tsx src/tests/startup/startup-test.ts
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { detectMainModule, logStartupDiagnostics } from "../../startup.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const MODULE_URL = "file:///repo/dist/index.js";

let passed: number = 0;
let failed: number = 0;

function test(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}`);
    console.error(`    ${err instanceof Error ? err.message : err}`);
  }
}

function assertEqual(actual: unknown, expected: unknown, msg?: string): void {
  const actualStr = JSON.stringify(actual);
  const expectedStr = JSON.stringify(expected);
  if (actualStr !== expectedStr) {
    throw new Error(
      msg
        ? `${msg}\n    Expected: ${expectedStr}\n    Actual:   ${actualStr}`
        : `Expected: ${expectedStr}\n    Actual:   ${actualStr}`
    );
  }
}

function assertTrue(value: boolean, msg?: string): void {
  if (value !== true) {
    throw new Error(msg ?? `Expected true, got ${value}`);
  }
}

function assertFalse(value: boolean, msg?: string): void {
  if (value !== false) {
    throw new Error(msg ?? `Expected false, got ${value}`);
  }
}

// Scratch helper: create a temp directory tree.
function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "orca-startup-test-"));
}

// ──────────────────────────────────────────────
// detectMainModule
// ──────────────────────────────────────────────

function testDetectMainModule(): void {
  // POSIX baseline: exact match preserves Linux/macOS behavior.
  test("exact path match → main", () => {
    const d = detectMainModule("/repo/dist/index.js", MODULE_URL);
    assertTrue(d.isMain);
    assertEqual(d.reason, "exact-path");
    assertFalse(d.needsDiagnostic);
  });

  // Library import (no argv[1]): must not start the server, no diagnostic.
  test("missing argv[1] → imported as library", () => {
    const d = detectMainModule(undefined, MODULE_URL);
    assertFalse(d.isMain);
    assertEqual(d.reason, "imported-as-library");
    assertFalse(d.needsDiagnostic);
  });

  // A consumer script named index.js must NOT be mistaken for the entry
  // (this is the false positive the bare-basename fallback would cause).
  test("consumer index.js (not under node_modules) → not main", () => {
    const d = detectMainModule("/home/user/app/index.js", MODULE_URL);
    assertFalse(d.isMain);
    assertEqual(d.reason, "argv-not-this-entry");
    assertFalse(d.needsDiagnostic);
  });

  // Windows path normalization: backslashes vs forward slashes for the same
  // file (normalizePath folds separators; case-insensitivity is covered by
  // the win32 branch and is exercised on the windows-latest CI job).
  test("argv with different directory → not main", () => {
    const d = detectMainModule("/repo/src/index.js", MODULE_URL);
    assertFalse(d.isMain, "dist/index.js vs src/index.js are different entries");
  });

  // Windows `.cmd` launcher shim (npm/npx cmd-shim pattern) resolving to our
  // entry: `%dpf%` expands to the shim directory, and `..` lands on dist/index.js.
  test("resolvable .cmd shim → main", () => {
    const dir = makeTempDir();
    const shim = path.join(dir, "orca.cmd");
    fs.writeFileSync(shim, `@ECHO off\r\nnode "%dpf%\\dist\\index.js" %*\r\n`);

    // Module URL mirrors the shim layout: <dir>/dist/index.js
    const moduleUrl = `file://${path.join(dir, "dist", "index.js")}`;
    fs.mkdirSync(path.join(dir, "dist"));
    fs.writeFileSync(path.join(dir, "dist", "index.js"), "// entry\n");

    const d = detectMainModule(shim, moduleUrl);
    assertTrue(d.isMain);
    assertEqual(d.reason, "shim-resolved");
    assertFalse(d.needsDiagnostic);

    fs.rmSync(dir, { recursive: true, force: true });
  });

  test(".cmd shim not pointing at our entry → not main, needsDiagnostic (ambiguous target)", () => {
    const dir = makeTempDir();
    const shim = path.join(dir, "orca.cmd");
    fs.writeFileSync(shim, `@ECHO off\r\nnode other-tool.js %*\r\n`);

    const d = detectMainModule(shim, MODULE_URL);
    assertFalse(d.isMain);
    assertTrue(d.needsDiagnostic, "unresolvable shim must surface a diagnostic, not exit 0 silently");

    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("unresolvable .cmd shim → needsDiagnostic (never silent)", () => {
    const dir = makeTempDir();
    const shim = path.join(dir, "orca.cmd");
    // A shim whose JS target does not exist on disk.
    fs.writeFileSync(shim, `@ECHO off\r\nnode missing-target.js %*\r\n`);

    const d = detectMainModule(shim, MODULE_URL);
    assertFalse(d.isMain);
    assertTrue(d.needsDiagnostic, "unresolvable shim must surface a diagnostic, not exit 0 silently");

    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("symlinked entry resolves to main", () => {
    const dir = makeTempDir();
    const real = path.join(dir, "index.js");
    fs.writeFileSync(real, "// entry\n");
    const link = path.join(dir, "link.js");
    fs.symlinkSync(real, link);

    const moduleUrl = `file://${real}`;
    const d = detectMainModule(link, moduleUrl);
    assertTrue(d.isMain, "symlink argv should resolve to the real entry");

    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("non-file module URL is handled defensively", () => {
    // If import.meta.url were ever a non-`file:` URL, detection must not throw.
    const d = detectMainModule("/repo/dist/index.js", "data:text/plain,hello");
    assertFalse(d.isMain);
    assertFalse(d.needsDiagnostic);
  });
}

// ──────────────────────────────────────────────
// logStartupDiagnostics (env-gated)
// ──────────────────────────────────────────────

function testDiagnostics(): void {
  test("diagnostics produce no output when ORCA_DEBUG is unset", () => {
    const saved = process.env.ORCA_DEBUG;
    delete process.env.ORCA_DEBUG;

    const chunks: string[] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => chunks.push(args.join(" "));
    try {
      logStartupDiagnostics();
    } finally {
      console.error = origError;
      if (saved !== undefined) process.env.ORCA_DEBUG = saved;
    }

    assertEqual(chunks.length, 0, "no stderr output expected when ORCA_DEBUG is unset");
  });

  test("diagnostics print version/node/platform when ORCA_DEBUG=1", () => {
    process.env.ORCA_DEBUG = "1";

    const chunks: string[] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => chunks.push(args.join(" "));
    try {
      logStartupDiagnostics();
    } finally {
      console.error = origError;
      delete process.env.ORCA_DEBUG;
    }

    const text = chunks.join("\n");
    assertTrue(text.includes("[ORCa debug]"), "debug banner expected");
    assertTrue(text.includes("node:"), "node version expected");
    assertTrue(text.includes("platform:"), "platform expected");
    // Secret values must never be printed — only configured/not-set status.
    assertFalse(/ORCA_SPEC_ENDPOINT: https?:\/\//.test(text), "must not print the raw endpoint URL");
  });
}

// ──────────────────────────────────────────────
// End-to-end: built entry never exits silently (requires npm run build first)
// ──────────────────────────────────────────────

function runChild(args: string[], env: Record<string, string | undefined>, cwd: string): { code: number; stdout: string; stderr: string } {
  const result = spawnSync("node", args, { cwd, env, encoding: "utf8" });
  if (result.error) {
    throw new Error(`spawn failed: ${result.error.message}`);
  }
  return { code: result.status ?? -1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function testBuiltEntry(): void {
  const distEntry = path.join(REPO_ROOT, "dist", "index.js");

  test("built entry: missing ORCA_SPEC_ENDPOINT exits non-zero with a clear diagnostic", () => {
    const { code, stderr } = runChild([distEntry], { ...process.env, ORCA_SPEC_ENDPOINT: undefined }, REPO_ROOT);
    assertTrue(code !== 0, `expected non-zero exit, got ${code}`);
    assertTrue(stderr.includes("ORCA_SPEC_ENDPOINT"), "diagnostic must name the missing env var");
  });

  test("built entry: library import via consumer script does not start the server", () => {
    const dir = makeTempDir();
    const consumer = path.join(dir, "consumer.mjs");
    fs.writeFileSync(consumer, `import("${distEntry}");\nconsole.log("consumer-ok");\n`);

    const { code, stdout, stderr } = runChild([consumer], { ...process.env }, REPO_ROOT);
    assertTrue(code === 0, `expected exit 0, got ${code}`);
    // console.log writes to stdout, not stderr — check the right stream.
    assertTrue(stdout.includes("consumer-ok"), "consumer script must run");
    assertFalse(stderr.includes("FATAL"), "server must not have started");
    assertFalse(stderr.includes("ORCA_SPEC_ENDPOINT"), "server must not have validated the spec");

    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("built entry: ORCA_DEBUG=1 prints startup diagnostics", () => {
    const { stderr } = runChild([distEntry], { ...process.env, ORCA_DEBUG: "1", ORCA_SPEC_ENDPOINT: undefined }, REPO_ROOT);
    assertTrue(stderr.includes("[ORCa debug]"), "debug diagnostics expected on stderr");
  });
}

// ──────────────────────────────────────────────
// Runner
// ──────────────────────────────────────────────

async function runTests(): Promise<void> {
  console.log("=== ORCa startup / main-module detection tests (GH #47) ===");

  testDetectMainModule();
  testDiagnostics();
  testBuiltEntry();

  console.log(`\n${passed} passed, ${failed} failed`);

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error(`Test runner error: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});