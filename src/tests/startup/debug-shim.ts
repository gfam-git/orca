#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SHIM_EXTENSIONS = [".cmd", ".bat", ".exe", ".ps1"];
const IS_WINDOWS = process.platform === "win32";

function normalizePath(p: string): string {
  let out = p.replace(/\\/g, "/");
  out = out.replace(/\/+/g, "/");
  if (out.length > 1 && out.endsWith("/")) out = out.slice(0, -1);
  if (IS_WINDOWS) out = out.toLowerCase();
  return out;
}

function hasShimExtension(p: string): boolean {
  return SHIM_EXTENSIONS.some(ext => p.toLowerCase().endsWith(ext));
}

function resolveShimJs(argv1: string, selfPath: string): string | null {
  if (!hasShimExtension(argv1)) return null;
  let content;
  try { content = fs.readFileSync(argv1, "utf8"); } catch { return null; }
  const selfBase = path.basename(selfPath).toLowerCase();
  const shimDir = path.dirname(argv1);
  const jsTokens = content.match(/[^\s"()<>|&]+\.(?:cjs|js)\b/g) ?? [];
  console.log("  jsTokens:", jsTokens);
  console.log("  selfBase:", selfBase);
  console.log("  shimDir:", shimDir);
  for (const rawToken of jsTokens) {
    const token = normalizePath(rawToken);
    console.log("  token:", token, "basename:", path.basename(token).toLowerCase());
    if (path.basename(token).toLowerCase() !== selfBase) continue;
    let target = token.replace(/%(?:~dp0|dpf)\b/gi, shimDir).replace(/%[a-zA-Z_]\w*%/g, "");
    const absolute = path.isAbsolute(target) || target.startsWith("/") || /^[a-zA-Z]:\//.test(target);
    console.log("  target:", target, "absolute:", absolute);
    return absolute ? target : path.join(shimDir, target);
  }
  return null;
}

// Test 1: resolvable .cmd shim
const dir1 = fs.mkdtempSync(path.join(os.tmpdir(), "orca-test-"));
const shim1 = path.join(dir1, "orca.cmd");
fs.writeFileSync(shim1, "@ECHO off\r\nnode \"%dpf%\\dist\\index.js\" %*\r\n");
const selfPath1 = path.join(dir1, "dist", "index.js");
fs.mkdirSync(path.join(dir1, "dist"));
fs.writeFileSync(path.join(dir1, "dist", "index.js"), "// entry");

const selfNorm1 = normalizePath(selfPath1);
const argvNorm1 = normalizePath(shim1);

console.log("=== Test 1: resolvable .cmd shim ===");
console.log("selfPath:", selfPath1);
console.log("selfNorm:", selfNorm1);
console.log("argvNorm:", argvNorm1);

const target1 = resolveShimJs(shim1, selfPath1);
console.log("target:", target1);
if (target1) {
  console.log("target norm:", normalizePath(target1));
  console.log("match:", normalizePath(target1) === selfNorm1);
}

// Test 2: shim not pointing at our entry
const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "orca-test-"));
const shim2 = path.join(dir2, "orca.cmd");
fs.writeFileSync(shim2, "@ECHO off\r\nnode other-tool.js %*\r\n");

const selfPath2 = "/repo/dist/index.js";
const selfNorm2 = normalizePath(selfPath2);

console.log("\n=== Test 2: shim not pointing at our entry ===");
console.log("selfPath:", selfPath2);
console.log("selfNorm:", selfNorm2);

const target2 = resolveShimJs(shim2, selfPath2);
console.log("target:", target2);
