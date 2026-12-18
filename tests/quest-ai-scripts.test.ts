// The Quest AI scripts (eval, report) read their settings the way the app does: what is already set wins,
// then .env.local (the Mac), then .env. Before, only .env.local was read, so a Mac with only .env failed.
// Run with: npm test
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { loadEnv } from "../scripts/quest-ai/env";

const NAMES = ["QAI_TEST_A", "QAI_TEST_B", "QAI_TEST_C"];
const here = process.cwd();
afterEach(() => {
  process.chdir(here);
  for (const n of NAMES) delete process.env[n];
});

function folder(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "quest-env-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  process.chdir(dir);
}

describe("settings for the Quest AI scripts", () => {
  test("a Mac with only .env works", () => {
    folder({ ".env": "QAI_TEST_A=from-env\n" });
    loadEnv(NAMES);
    assert.equal(process.env.QAI_TEST_A, "from-env");
  });

  test(".env.local beats .env, and what is already set beats both", () => {
    folder({ ".env": "QAI_TEST_A=env\nQAI_TEST_B=env\nQAI_TEST_C=env\n", ".env.local": "QAI_TEST_A=local\nQAI_TEST_B=local\n" });
    process.env.QAI_TEST_A = "set";
    loadEnv(NAMES);
    assert.deepEqual([process.env.QAI_TEST_A, process.env.QAI_TEST_B, process.env.QAI_TEST_C], ["set", "local", "env"]);
  });

  test("in the Docker image there is no file: the container's settings are used", () => {
    folder({});
    process.env.QAI_TEST_A = "container";
    loadEnv(NAMES);
    assert.equal(process.env.QAI_TEST_A, "container");
  });

  test("only the named settings are taken", () => {
    folder({ ".env": "QAI_TEST_A=1\nSOMETHING_ELSE=2\n" });
    loadEnv(["QAI_TEST_A"]);
    assert.equal(process.env.SOMETHING_ELSE, undefined);
  });
});
