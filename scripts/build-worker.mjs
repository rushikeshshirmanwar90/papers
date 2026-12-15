// `npm run build:worker`: bundles the background worker (src/worker/main.ts)
// into one file, dist/worker.js, and the explain-everything run
// (src/worker/explain-all.ts) into dist/explain-all.js. Both run with plain `node` next to the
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

const bytes = Object.values(result.metafile.outputs).reduce((n, o) => n + o.bytes, 0);
console.log(`dist/worker.js and dist/explain-all.js built (${Math.round(bytes / 1024)} KB with source map)`);
