// What reaches the server: a setting named in infra.env.example must also be in the x-app-env list of
// docker-compose.yml (a setting that is only in .env never reaches the containers), and deploy.sh
// refuses an Ollama address that only works on the Mac.
// Run with: npm test
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";

const read = (file: string) => readFileSync(file, "utf8");

describe("settings reach the containers", () => {
  const compose = read("docker-compose.yml");
  const block = compose.slice(compose.indexOf("x-app-env:"), compose.indexOf("\nx-redis:"));
  const listed = new Set([...block.matchAll(/^  ([A-Z][A-Z0-9_]+):/gm)].map((m) => m[1]));

  test("every QUEST_AI_ setting of infra.env.example is passed on", () => {
    const names = [...read("infra.env.example").matchAll(/^(QUEST_AI_[A-Z_]+)=/gm)].map((m) => m[1]);
    assert.ok(names.length >= 4);
    assert.deepEqual(names.filter((n) => !listed.has(n)), []);
  });

  test("each is passed by name with an empty default, so the code's own default stays", () => {
    for (const name of ["QUEST_AI_DAILY_CAP", "QUEST_AI_PREGEN", "QUEST_AI_PREGEN_CRON", "QUEST_AI_PREGEN_PER_NIGHT"]) {
      assert.match(block, new RegExp(`^  ${name}: \\$\\{${name}:-\\}$`, "m"), name);
    }
  });
});

describe("deploy.sh and the Ollama address", () => {
  /** Runs deploy.sh in a folder of its own with this .env, so no real .env is read. It must stop before any ssh. */
  function deploy(url: string) {
    const dir = mkdtempSync(join(tmpdir(), "deploy-test-"));
    copyFileSync("deploy.sh", join(dir, "deploy.sh"));
    writeFileSync(join(dir, ".env"), `REDIS_PASSWORD=abc123\nAI_LEARNING_OLLAMA_URL=${url}\n`);
    // ssh and scp would be called next: a fake one in front of the PATH proves none was.
    writeFileSync(join(dir, "ssh"), "#!/bin/sh\necho SSH-WAS-CALLED\nexit 99\n", { mode: 0o755 });
    return spawnSync("bash", [join(dir, "deploy.sh"), "203.0.113.9"], { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }, timeout: 15_000 });
  }

  for (const url of ["http://127.0.0.1:11434", "http://localhost:11434", "http://host.docker.internal:11434"]) {
    test(`stops before connecting when .env has ${url}`, () => {
      const run = deploy(url);
      assert.notEqual(run.status, 0);
      assert.match(run.stdout + run.stderr, /AI_LEARNING_OLLAMA_URL/);
      assert.doesNotMatch(run.stdout + run.stderr, /SSH-WAS-CALLED/);
    });
  }

  test("goes on when .env has the server's address", () => {
    const run = deploy("http://ollama:11434");
    assert.match(run.stdout + run.stderr, /SSH-WAS-CALLED/);
  });

  test("goes on when no address is set (the AI is off)", () => {
    const run = deploy("");
    assert.match(run.stdout + run.stderr, /SSH-WAS-CALLED/);
  });
});
