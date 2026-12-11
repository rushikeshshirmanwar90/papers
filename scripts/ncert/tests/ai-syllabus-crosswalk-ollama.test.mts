/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON from generated run files and MongoDB documents */
// Tests for scripts/lib/ai-crosswalk.mts (pure; no database, no model).
//   cd papers
//   node node_modules/tsx/dist/cli.mjs --test scripts/ncert/tests/ai-syllabus-crosswalk-ollama.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildUserPrompt, cleanText, excerptPassage, leanSchema, pilotSample, quoteFound, responseSchema, reviewReasons, selectQuestions, spread, tierOf, validateResponse, type QuestionMeta,
} from "../lib/ai-crosswalk.mjs";

const q = (id: string, over: Partial<QuestionMeta> = {}): QuestionMeta => ({ id, answerType: "MCQ", qlen: 80, elen: 120, hasDiagram: false, hasOptions: true, key: `question text ${id}`, flagged: false, ...over });
const passage = "3.4 ADDITION AND SUBTRACTION OF VECTORS\nVectors obey the triangle law or equivalently the parallelogram law of addition. The resultant is found by placing the tail of one vector at the head of the other.";
const ctx = { sectionLabels: ["S1", "S2"], blockedLabels: ["B1"], questionLabels: ["Q1", "Q2"], passages: { S1: passage, S2: "Scalars have magnitude only." } };
const reply = (over: Record<string, unknown> = {}) => JSON.stringify({
  decision: "match", coverage: "full",
  matches: [{ section: "S1", coverage: "full", conceptsCovered: ["triangle law"], conceptsMissing: [], evidenceFromTextbook: ["Vectors obey the triangle law or equivalently the parallelogram law of addition"], relatedQuestions: ["Q1"], reason: "teaches vector addition" }],
  rejectedCandidates: [{ section: "S2", reason: "only defines scalars" }], uncoveredConcepts: [], warnings: [], confidence: "high", requiresHumanReview: false, ...over,
});

test("cleanText drops tags and entities but keeps LaTeX", () => {
  assert.equal(cleanText("<p>Find&nbsp;\\(x^2\\)</p><br/>now"), "Find \\(x^2\\) now");
});

test("spread picks evenly spaced, distinct indices", () => {
  assert.deepEqual(spread(10, 4), [0, 3, 6, 9]);
  assert.deepEqual(spread(3, 5), [0, 1, 2]);
  assert.deepEqual(spread(9, 1), [4]);
});

test("selectQuestions is deterministic, prefers explained typed questions, drops duplicates and flagged", () => {
  const rows = [q("a"), q("b", { key: "question text a" }), q("c", { flagged: true }), q("d", { hasDiagram: true }), q("e"), q("f", { elen: 0 }), q("g")];
  const one = selectQuestions(rows, 3), two = selectQuestions(rows, 3);
  assert.deepEqual(one.ids, two.ids);
  assert.deepEqual(one.ids, ["a", "e", "g"]);
  assert.ok(!one.ids.includes("b") && !one.ids.includes("c"));
  assert.equal(selectQuestions(rows, 5).ids.length, 5); // falls back to lower tiers
});

test("excerptPassage keeps short text whole and marks truncation of long text", () => {
  assert.equal(excerptPassage("short text", [], 100).truncated, false);
  const long = ["Opening heading paragraph about vectors.", ...Array.from({ length: 30 }, (_, i) => `Paragraph ${i} about ${i === 20 ? "parallelogram law resultant" : "something unrelated entirely"} with filler words to take space.`)].join("\n\n");
  const ex = excerptPassage(long, ["parallelogram", "resultant"], 400);
  assert.equal(ex.truncated, true);
  assert.ok(ex.sentChars <= 420 && ex.originalChars === long.length);
  assert.ok(ex.text.startsWith("Opening heading"));
  assert.ok(ex.text.includes("parallelogram law resultant"));
  assert.ok(ex.text.includes("[…]"));
});

test("responseSchema restricts labels to the supplied ones", () => {
  const s = responseSchema(["S1", "S2"], ["Q1"]) as any;
  assert.deepEqual(s.properties.matches.items.properties.section.enum, ["S1", "S2"]);
  assert.deepEqual(s.properties.matches.items.properties.relatedQuestions.items.enum, ["Q1"]);
  assert.ok(s.properties.decision.enum.includes("blocked_quality"));
});

test("buildUserPrompt marks blocked sections and truncation", () => {
  const p = buildUserPrompt({ subject: "Physics", standard: "11th", chapter: "Vectors", topic: "Addition", programs: ["JEE"] },
    [{ label: "Q1", answerType: "MCQ", source: "", text: "Find R", options: { A: "1", B: "2", C: "", D: "" }, answer: "A", explanation: "", hasDiagram: false }],
    [{ label: "S1", volume: "keph1", chapterCode: "keph103", chapterNumber: 3, chapter: "Motion in a Plane", sectionNumber: "3.4", section: "Addition", standard: "11th", pages: "4–6", auditStatus: "exact_name_candidate", auditScore: 1, nameScore: 1, qualityGrade: "ok", qualityWarnings: [], passage: { text: "x", truncated: true, originalChars: 9000, sentChars: 2200 } }],
    [{ label: "B1", chapterCode: "keph103", sectionNumber: "3.5", section: "Resolution", reason: "stored text unreliable" }]);
  assert.match(p, /BLOCKED SECTIONS/);
  assert.match(p, /excerpt: 2200 of 9000/);
  assert.match(p, /\(A\) 1 {2}\(B\) 2/);
});

test("validateResponse accepts a consistent reply and verifies quotes", () => {
  const v = validateResponse(reply(), ctx);
  assert.deepEqual(v.errors, []);
  assert.equal(v.value!.matches[0].evidence[0].verified, true);
  assert.deepEqual(v.warnings, []);
});

test("validateResponse rejects fabricated or blocked labels and malformed JSON", () => {
  assert.match(validateResponse("{not json", ctx).errors[0], /not valid JSON/);
  assert.ok(validateResponse(reply({ matches: [{ section: "S9", coverage: "full", conceptsCovered: [], conceptsMissing: [], evidenceFromTextbook: [], relatedQuestions: [], reason: "" }] }), ctx).errors.some((e) => /unknown section/.test(e)));
  assert.ok(validateResponse(reply({ matches: [{ section: "B1", coverage: "full", conceptsCovered: [], conceptsMissing: [], evidenceFromTextbook: [], relatedQuestions: [], reason: "" }] }), ctx).errors.some((e) => /blocked section/.test(e)));
  const badQ = JSON.parse(reply()); badQ.matches[0].relatedQuestions = ["Q7"];
  assert.ok(validateResponse(JSON.stringify(badQ), ctx).errors.some((e) => /unknown questions/.test(e)));
  assert.ok(validateResponse(reply({ decision: "approved" }), ctx).errors.some((e) => /not allowed/.test(e)));
});

test("validateResponse rejects decisions that contradict the links", () => {
  assert.ok(validateResponse(reply({ decision: "match", matches: [], rejectedCandidates: [] }), ctx).errors.some((e) => /no valid matches/.test(e)));
  assert.ok(validateResponse(reply({ decision: "no_match", coverage: "none" }), ctx).errors.some((e) => /matches were listed/.test(e)));
});

test("validateResponse flags invented quotes and unaddressed candidates as warnings", () => {
  const r = JSON.parse(reply()); r.matches[0].evidenceFromTextbook = ["Vectors are always perpendicular to their own resultant in every case"]; r.rejectedCandidates = [];
  const v = validateResponse(JSON.stringify(r), ctx);
  assert.deepEqual(v.errors, []);
  assert.equal(v.value!.matches[0].evidence[0].verified, false);
  assert.ok(v.warnings.some((w) => /quote not found/.test(w)));
  assert.ok(v.value!.rejected.some((x) => x.section === "S2" && x.addedByScript));
  assert.ok(reviewReasons(v.value!, v.warnings, ["ok"]).length >= 2);
});

test("quoteFound tolerates whitespace and punctuation but not invention", () => {
  assert.ok(quoteFound("the parallelogram   law of addition.", passage));
  assert.ok(!quoteFound("the cosine law of subtraction", passage));
});

test("tierOf separates exact/strong usable matches from unsure and empty nodes", () => {
  const sec = new Map([["ok", { sectionId: "ok", inDatabase: true, qualityGrade: "ok", appRetrievable: true }], ["bad", { sectionId: "bad", inDatabase: true, qualityGrade: "unusable", appRetrievable: false }],
    ["norag", { sectionId: "norag", inDatabase: true, qualityGrade: "ok", appRetrievable: false }]]);
  const row = (status: string, score: number, sectionId: string | null) => ({ nodeId: "n", status, score, sectionId });
  assert.equal(tierOf([row("exact_name_candidate", 1, "ok")], sec, 1), "exact");
  assert.equal(tierOf([row("strong_candidate", 0.8, "ok")], sec, 1), "strong");
  assert.equal(tierOf([row("exact_name_candidate", 1, "bad"), row("partial_candidate", 0.5, "ok")], sec, 1), "unsure");
  assert.equal(tierOf([row("exact_name_candidate", 1, "norag")], sec, 1), "no-usable-section");
  assert.equal(tierOf([row("unmapped", 0.2, null)], sec, 0.3), "no-ncert-chapter");
});

test("lean replies validate without rejected lists or question citations", () => {
  const lean = JSON.stringify({ decision: "partial_match", coverage: "partial", confidence: "medium",
    matches: [{ section: "S1", coverage: "partial", evidenceFromTextbook: ["the parallelogram law of addition"], reason: "teaches addition" }] });
  const v = validateResponse(lean, { ...ctx, lean: true });
  assert.deepEqual(v.errors, []);
  assert.deepEqual(v.warnings, []);
  assert.ok(v.value!.rejected.some((r) => r.section === "S2" && r.addedByScript));
  const s = leanSchema(["S1", "S2", "S3"]) as any;
  assert.equal(s.properties.matches.maxItems, 2);
  assert.ok(!s.properties.decision.enum.includes("blocked_quality"));
});

test("pilotSample is balanced and stable", () => {
  const nodes = ["Physics", "Chemistry", "Mathematics", "Biology"].flatMap((subject) => Array.from({ length: 20 }, (_, i) => ({ nodeId: `${subject}-${i}`, subject })));
  const statuses = ["exact_name_candidate", "strong_candidate", "partial_candidate", "weak_candidate", "needs_manual_review"];
  const best = new Map(nodes.map((n, i) => [n.nodeId, statuses[i % 5]]));
  const a = pilotSample(nodes, best, 2), b = pilotSample(nodes, best, 2);
  assert.equal(a.length, 40);
  assert.deepEqual(a.map((n) => n.nodeId), b.map((n) => n.nodeId));
  for (const s of ["Physics", "Chemistry", "Mathematics", "Biology"]) assert.equal(a.filter((n) => n.subject === s).length, 10);
});
