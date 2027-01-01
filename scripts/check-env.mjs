// Which settings in .env.example are missing from your own env files
// (.env.local, .env). `npm run dev` prints them when it starts, so a pull that
// adds a setting tells you; `npm run env:check` prints them and fails when any
// is missing. Only the names are compared: no value is read or printed.
//
//   npm run env:check
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const NAME = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;

/** The settings .env.example lists, each with the comment lines just above it. */
function exampleSettings(root) {
  const lines = readFileSync(join(root, ".env.example"), "utf8").split(/\r?\n/);
  const settings = [];
  let comment = [];
  for (const line of lines) {
    const name = NAME.exec(line)?.[1];
    if (name) {
      settings.push({ name, hint: comment.join(" ") });
      comment = [];
    } else if (line.trim().startsWith("#") && !line.includes("---")) {
      comment.push(line.replace(/^\s*#\s?/, "").trim());
    } else {
      comment = [];
    }
  }
  return settings;
}

const namesIn = (file) => (existsSync(file) ? new Set(readFileSync(file, "utf8").split(/\r?\n/).map((l) => NAME.exec(l)?.[1]).filter(Boolean)) : null);

/** { hasLocal, missing: [{ name, hint }] } for the repository at `root`. */
export function missingSettings(root) {
  if (!existsSync(join(root, ".env.example"))) return { hasLocal: true, missing: [] };
  const local = namesIn(join(root, ".env.local"));
  const shared = namesIn(join(root, ".env"));
  const have = new Set([...(local ?? []), ...(shared ?? [])]);
  return { hasLocal: !!(local || shared), missing: exampleSettings(root).filter((s) => !have.has(s.name)) };
}

/** Prints what's missing, if anything; returns whether anything was. */
export function reportMissingSettings(root) {
  const { hasLocal, missing } = missingSettings(root);
  if (hasLocal && !missing.length) return false;
  const yellow = (s) => (process.stdout.isTTY ? `\x1b[33m${s}\x1b[0m` : s);
  console.log("");
  if (!hasLocal) {
    console.log(yellow("  No .env.local yet: copy .env.example to .env.local and fill it in (ask the team for the secrets)."));
  } else {
    console.log(yellow(`  .env.local is missing ${missing.length} setting${missing.length === 1 ? "" : "s"} listed in .env.example:`));
    for (const s of missing) console.log(`    ${s.name}${s.hint ? `  (${s.hint})` : ""}`);
    console.log(yellow("  Add these names to .env.local (an empty value keeps the default), then restart."));
  }
  console.log("");
  return true;
}

// Run directly: `npm run env:check`.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
  process.exit(reportMissingSettings(root) ? 1 : 0);
}
