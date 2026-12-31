// ---------------------------------------------------------------------------
// Startup bootstrap: main-module detection, diagnostics, and error handling.
//
// Extracted from src/index.ts so the detection logic is unit-testable,
// including Windows path variants (backslashes, case-insensitive drive
// letters, `.cmd`/`.bat`/`.exe`/`.ps1` shims, symlink resolution).
// ---------------------------------------------------------------------------

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const IS_WINDOWS = process.platform === "win32";
const SHIM_EXTENSIONS = [".cmd", ".bat", ".exe", ".ps1"];

export interface MainModuleDetection {
  /** True when this module is the process entry point (server should start). */
  isMain: boolean;
  /** Human-readable explanation of how the decision was reached (for logs). */
  reason: string;
  /**
   * True when detection is ambiguous in a way the caller should report
   * (e.g. a `.cmd` shim entry that could not be resolved to a JS target).
   * Never silently swallowed — the caller must surface a diagnostic.
   */
  needsDiagnostic: boolean;
}

/** Normalize a filesystem path: forward slashes, no doubled/trailing slashes, lowercase on Windows. */
function normalizePath(p: string): string {
  let out = p.replace(/\\/g, "/");
  out = out.replace(/\/+/g, "/");
  // Handle UNC paths: fileURLToPath on Windows returns \\server\share\path
  // which normalizes to //server/share/path. Treat this as /server/share/path.
  if (out.startsWith("//") && out.length > 2) {
    out = "/" + out.slice(2);
  }
  if (out.length > 1 && out.endsWith("/")) {
    out = out.slice(0, -1);
  }
  if (IS_WINDOWS) {
    out = out.toLowerCase();
  }
  return out;
}

/** Resolve symlinks when possible; fall back to the normalized input path when not. */
function safeRealpath(p: string): string {
  try {
    return normalizePath(fs.realpathSync(p));
  } catch {
    return normalizePath(p);
  }
}

function hasShimExtension(p: string): boolean {
  return SHIM_EXTENSIONS.some((ext) => p.toLowerCase().endsWith(ext));
}

function isUnderNodeModules(p: string): boolean {
  return p.split("/").some((s) => s === "node_modules");
}

/**
 * Resolve a Windows `.cmd`/`.bat`/`.exe`/`.ps1` launcher shim to the `.js`
 * file it ultimately runs (npm/npx cmd-shim pattern). Batch variables like
 * `%dpf%` are treated as the shim's own directory, which is what the shim
 * resolves them to at launch time.
 */
function resolveShimJs(argv1: string, selfPath: string): string | null {
  if (!hasShimExtension(argv1)) {
    return null;
  }

  let content: string;
  try {
    content = fs.readFileSync(argv1, "utf8");
  } catch {
    return null;
  }

  const selfBase = path.basename(selfPath).toLowerCase();
  const shimDir = path.dirname(argv1);
  const jsTokens = content.match(/[^\s"'()<>|&]+\.(?:cjs|js)\b/g) ?? [];
  for (const rawToken of jsTokens) {
    // Strip surrounding quotes (Windows shims often quote paths like
    // `"%dpf%\\dist\\index.js"` — the regex captures the quotes too).
    const token = rawToken.replace(/^["']|["']$/g, "");
    // Normalize before the basename comparison: Windows shim tokens may carry
    // backslashes, but outside win32 those are not path separators, so an
    // unnormalized token would never split into the expected basename.
    const normed = normalizePath(token);
    if (path.basename(normed).toLowerCase() !== selfBase) {
      continue;
    }
    // %dpf%/%~dp0 refer to the shim's own directory (what they resolve to at
    // launch time); expand them. Other batch variables (%*, ...) are stripped.
    let target = token
      .replace(/%(?:~dp0|dpf)%/gi, shimDir)
      .replace(/%[a-zA-Z_]\w*%/g, "");
    // Absolute after expansion (root- or drive-letter-prefixed, separators
    // already folded by normalizePath) → use as-is; otherwise the target is
    // relative to the shim's directory.
    const absolute =
      path.isAbsolute(target) || target.startsWith("/") || /^[a-zA-Z]:\//.test(target);
    return absolute ? target : path.join(shimDir, target);
  }

  return null;
}

/**
 * Robustly detect whether the current process is this module's entry point.
 *
 * The historical implementation compared `import.meta.url` against
 * `import.meta.resolve(process.argv[1])`, which is unreliable on Windows:
 * raw Windows paths are not valid URL specifiers, drive-letter casing and
 * path separators vary, and `.cmd`/npx shims can produce an `argv[1]` that
 * never resolves to the script URL. When that check failed, the module did
 * nothing and exited with code 0 — a silent crash with no output.
 *
 * Strategy (first match wins):
 * 1. No `argv[1]` → imported as a library, not main.
 * 2. Exact path match (realpath + case-insensitive on Windows).
 * 3. `import.meta.resolve()` comparison (original method, failure-tolerant).
 * 4. Windows launcher-shim resolution (`.cmd`/`.bat`/`.exe`/`.ps1`).
 * 5. Basename match when the entry sits under `node_modules` (npm/npx temp
 *    layouts, global installs) — deliberately NOT a bare basename match, so
 *    a consumer importing this package from their own `index.js` is not
 *    mistaken for the server entry.
 */
export function detectMainModule(argv1: string | undefined, moduleUrl: string): MainModuleDetection {
  if (!argv1) {
    return { isMain: false, reason: "imported-as-library", needsDiagnostic: false };
  }

  let selfPath: string;
  try {
    selfPath = fileURLToPath(moduleUrl);
  } catch {
    // `fileURLToPath` can throw on Windows for URLs without a drive letter
    // (e.g. `file:///repo/dist/index.js` → not a valid Windows path).
    // Fall back to stripping the `file://` prefix.
    if (moduleUrl.startsWith("file://")) {
      selfPath = moduleUrl.slice(7);
    } else {
      selfPath = moduleUrl;
    }
  }

  const selfNorm = normalizePath(selfPath);
  const argvNorm = normalizePath(argv1);
  const argvReal = safeRealpath(argv1);

  // 1. Exact match (symlinks resolved, case-insensitive on Windows).
  if (argvNorm === selfNorm || argvReal === selfNorm) {
    return { isMain: true, reason: "exact-path", needsDiagnostic: false };
  }

  // 2. Original `import.meta.resolve` comparison — kept for compatibility,
  //    but failures (Windows paths, unsupported Node) fall through.
  try {
    if (typeof import.meta.resolve === "function" && import.meta.resolve(argv1) === moduleUrl) {
      return { isMain: true, reason: "url-resolve", needsDiagnostic: false };
    }
  } catch {
    // Invalid specifier or unsupported environment — ignore.
  }

  // 3. Windows launcher shims.
  if (hasShimExtension(argvNorm)) {
    const target = resolveShimJs(argv1, selfPath);
    if (target && normalizePath(target) === selfNorm) {
      return { isMain: true, reason: "shim-resolved", needsDiagnostic: false };
    }
    // Shim resolved to a different entry — not ours, no diagnostic.
    // Shim target doesn't exist — could be a broken shim for our entry or
    // someone else's shim. Always flag: the caller must surface a diagnostic
    // rather than exit silently with code 0.
    const targetExists = target && fs.existsSync(target);
    if (!targetExists) {
      return { isMain: false, reason: "unresolvable-shim", needsDiagnostic: true };
    }
  }

  // 4. Basename fallback for node_modules launcher layouts.
  if (path.basename(argvNorm).toLowerCase() === path.basename(selfNorm).toLowerCase()) {
    if (isUnderNodeModules(argvReal) || isUnderNodeModules(argvNorm)) {
      return { isMain: true, reason: "basename-in-node_modules", needsDiagnostic: false };
    }
  }

  return { isMain: false, reason: "argv-not-this-entry", needsDiagnostic: false };
}

/** Walk up from this module looking for the package's own package.json. */
function readPackageVersion(): string | null {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  const root = path.parse(dir).root;
  for (let i = 0; i < 6 && dir !== root; i++) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
      if (pkg.name === "@adam-gfam/orca") {
        return typeof pkg.version === "string" ? pkg.version : null;
      }
    } catch {
      // Keep walking up the tree.
    }
    dir = path.dirname(dir);
  }
  return null;
}

/**
 * Log startup diagnostics to stderr, gated behind `ORCA_DEBUG`.
 * Never prints secret values — only whether env vars are configured.
 */
export function logStartupDiagnostics(): void {
  const debug = process.env.ORCA_DEBUG === "1" || process.env.ORCA_DEBUG === "true";
  if (!debug) {
    return;
  }

  const info: Record<string, string> = {
    version: readPackageVersion() ?? "unknown",
    node: process.version,
    platform: process.platform,
    entry: process.argv[1] ?? "<unset>",
    ORCA_SPEC_ENDPOINT: process.env.ORCA_SPEC_ENDPOINT ? "configured" : "not set",
    ORCA_SERVICE_BASE_URL: process.env.ORCA_SERVICE_BASE_URL
      ? "configured"
      : "not set (falls back to spec endpoint)",
  };

  for (const [key, value] of Object.entries(info)) {
    console.error(`[ORCa debug] ${key}: ${value}`);
  }
}

/**
 * Bootstrap the MCP server. Any failure during import or startup is caught
 * and reported to stderr with a non-zero exit code — ORCa must never die
 * silently.
 */
export async function runServer(): Promise<void> {
  try {
    const { startServer } = await import("./mcp/server.js");
    await startServer();
  } catch (err) {
    console.error("FATAL: ORCa failed to start:");
    if (err instanceof Error) {
      console.error(`  ${err.message}`);
      if (err.stack) {
        console.error(err.stack);
      }
    } else {
      console.error(`  ${String(err)}`);
    }
    process.exit(1);
  }
}