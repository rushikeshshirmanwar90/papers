import mongoose from "mongoose";
import { connectDB } from "@/lib/db";
import { allTopics, explainAll, PROGRAMS, readModes, status } from "@/lib/ai-learning/explain-all";
import type { Program } from "@/lib/syllabus-mapping/build";

// Explains every syllabus topic ahead of time and stores it (lib/ai-learning/explain-all.ts).
// In Docker it is the same image as the API, run as `node dist/explain-all.js` by the
// explain-all service of docker-compose.yml. It stops by itself once every topic is stored.
//
//   node dist/explain-all.js                    every topic, every mode (simpler, then example, then detailed)
//   node dist/explain-all.js --status           how many are stored, nothing generated
//   options: --modes simpler,example  --program JEE|NEET  --subject Physics  --limit 5 (a trial: stop after 5 new ones)
// The same options can come from the environment: EXPLAIN_ALL_MODES, EXPLAIN_ALL_PROGRAM, EXPLAIN_ALL_SUBJECT, EXPLAIN_ALL_LIMIT.

const argv = process.argv.slice(2);
const KNOWN = ["--status", "--modes", "--program", "--subject", "--limit"];
for (const a of argv) if (a.startsWith("--") && !KNOWN.includes(a)) {
  console.error(`[explain-all] unknown option ${a}; use ${KNOWN.join(", ")}`);
  process.exit(2);
}
const opt = (name: string, env: string) => {
  const i = argv.indexOf(name);
  return (i >= 0 ? argv[i + 1] : undefined) || process.env[env] || undefined;
};

async function main() {
  const model = process.env.AI_LEARNING_OLLAMA_MODEL;
  if (!model) {
    console.error("[explain-all] AI_LEARNING_OLLAMA_MODEL is not set in .env: there is no model to explain with.");
    process.exit(1);
  }
  const modes = readModes(opt("--modes", "EXPLAIN_ALL_MODES"));
  const program = opt("--program", "EXPLAIN_ALL_PROGRAM") as Program | undefined;
  if (program && !PROGRAMS.includes(program)) throw new Error(`Unknown program "${program}": use ${PROGRAMS.join(" or ")}.`);
  const limitRaw = opt("--limit", "EXPLAIN_ALL_LIMIT");
  const limit = limitRaw ? Number(limitRaw) : Infinity;
  if (!(limit > 0)) throw new Error(`--limit must be a number above 0, not "${limitRaw}".`);

  await connectDB();
  const db = mongoose.connection.db!;
  const topics = await allTopics({ program, subject: opt("--subject", "EXPLAIN_ALL_SUBJECT") });
  console.log(`[explain-all] model ${model} at ${process.env.AI_LEARNING_OLLAMA_URL || "http://127.0.0.1:11434"}; ${topics.length} topics × ${modes.length} mode(s) (${modes.join(", ")})`);

  if (argv.includes("--status")) {
    await status(db, topics, modes);
    return 0;
  }

  // docker stop: leave at once. The topic in progress is not stored and is made again next time.
  for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => {
    console.log(`[explain-all] ${signal}: stopping. Start it again to carry on where it stopped.`);
    process.exit(0);
  });
  // Returning means done: every topic stored or skipped, --limit reached, or a few left that kept failing
  // (listed in the log). Exit 0 either way, so restart: on-failure does not start it over.
  await explainAll(db, topics, { modes, limit });
  return 0;
}

main()
  .then(async (code) => {
    await mongoose.disconnect().catch(() => {});
    process.exit(code);
  })
  .catch(async (error) => {
    console.error("[explain-all] stopped:", error instanceof Error ? error.message : error);
    await mongoose.disconnect().catch(() => {});
    process.exit(1);
  });
