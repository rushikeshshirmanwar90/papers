// `npm run build:worker`: bundles the background worker (src/worker/main.ts)
// into one file, dist/worker.js, and the explain-everything run
// (src/worker/explain-all.ts) into dist/explain-all.js. The Quest AI evaluation
// and weekly report (scripts/quest-ai) become dist/quest-ai-eval.mjs and
// dist/quest-ai-report.mjs, so they can be run on the server. All run with plain `node` next to the
// Next.js standalone server in the Docker image (see Dockerfile). The `@/`
// paths resolve through tsconfig.json, as in the app.
//
// Packages are bundled in, so the worker doesn't depend on which node_modules
// the Next.js build happened to copy. Left out: drivers the code never loads
// (they are optional and loaded only when configured).
import { build } from "esbuild";

const OPTIONAL = [
  // bullmq's other backends
  "pg",
  "redis",
  "@valkey/valkey-glide",
  "bullmq-otel",
  // the MongoDB driver's optional add-ons
  "kerberos",
  "snappy",
  "@mongodb-js/zstd",
  "@aws-sdk/credential-providers",
  "gcp-metadata",
  "socks",
  "aws4",
  "mongodb-client-encryption",
  // msgpackr's native speed-up
  "msgpackr-extract",
];

const result = await build({
  entryPoints: { worker: "src/worker/main.ts", "explain-all": "src/worker/explain-all.ts" },
  outdir: "dist",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  sourcemap: "linked",
  external: OPTIONAL,
  logLevel: "warning",
  metafile: true,
});

// ES modules: these scripts await at the top level. Bundled CommonJS packages still need a require().
await build({
  entryPoints: { "quest-ai-eval": "scripts/quest-ai/eval.mts", "quest-ai-report": "scripts/quest-ai/report.mts" },
  outdir: "dist",
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  banner: { js: 'import { createRequire as __createRequire } from "node:module"; import { fileURLToPath as __toPath } from "node:url"; const require = __createRequire(import.meta.url); const __filename = __toPath(import.meta.url); const __dirname = __toPath(new URL(".", import.meta.url));' },
  external: OPTIONAL,
  logLevel: "warning",
});

const bytes = Object.values(result.metafile.outputs).reduce((n, o) => n + o.bytes, 0);
console.log(`dist/worker.js and dist/explain-all.js built (${Math.round(bytes / 1024)} KB with source map)`);
