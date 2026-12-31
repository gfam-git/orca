#!/usr/bin/env node
// ORCa — entry point
export { validateSpecEndpoint, validateServiceEndpoint } from "./mcp/validation.js";
export { parseArguments, formatArguments } from "./mcp/tools/index.js";

// ORC modules — re-export for top-level package usage
export {
  OrcClient,
  OrcSpecError,
  buildCommandMap,
  parseCommand,
  resolveOperation,
  help,
  helpResource,
  helpFunction,
  extractServerUrl,
} from "./orc/client.js";
export {
  parseAuthConfig,
  injectAuthHeaders,
  injectApiKeyQuery,
} from "./orc/auth.js";
export type {
  ParamDef,
  FuncDef,
  ResourceDef,
  CommandMap,
  ResolvedOperation,
  ORCClient,
  ParsedCommand,
  AuthConfig,
  AuthMethod,
  SecurityScheme,
} from "./orc/types.js";

// Start the MCP server when run directly.
// Detection lives in startup.ts so it is unit-testable (Windows path variants,
// `.cmd` shims, symlinks) and so a failure can never exit silently.
import { detectMainModule, logStartupDiagnostics, runServer } from "./startup.js";

let detection: { isMain: boolean; reason: string; needsDiagnostic: boolean };
try {
  detection = detectMainModule(process.argv[1], import.meta.url);
} catch {
  // Fallback for environments where import.meta.url is not accessible
  // (e.g., certain Windows ESM loader edge cases).
  detection = { isMain: false, reason: "import.meta.url unavailable", needsDiagnostic: false };
}

if (detection.isMain) {
  logStartupDiagnostics();
  runServer().catch((err: Error) => {
    console.error("Server error:", err);
    process.exit(1);
  });
} else if (detection.needsDiagnostic) {
  // Ambiguous launcher entry (e.g. an unresolvable `.cmd` shim) — surface it
  // instead of exiting silently with code 0.
  console.error(`ERROR: cannot detect main module (${detection.reason}) — run the server entry directly.`);
  console.error(`  process.argv[1] = ${process.argv[1]}`);
  console.error("  If you launched via a shim/npx wrapper, run `orca` or `node dist/index.js` directly.");
  process.exit(1);
}
