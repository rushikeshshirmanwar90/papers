// What students see for a chapter or topic name (src/lib/syllabus-label.ts): the
// bank's part numbers left out, the name itself unchanged as the key.
// Run with: npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import { syllabusLabel } from "@/lib/syllabus-label";
import order from "@/lib/syllabus-order.json";

test("part numbers of a split chapter are left out", () => {
  assert.equal(syllabusLabel("1 Motion in a Plane: Vectors"), "Motion in a Plane: Vectors");
  assert.equal(syllabusLabel("2 Motion in a Plane"), "Motion in a Plane");
  assert.equal(syllabusLabel("4 Organic Chemistry: Reaction Mechanism"), "Organic Chemistry: Reaction Mechanism");
  assert.equal(syllabusLabel("3-4. Matrices and Determinants"), "Matrices and Determinants");
  assert.equal(syllabusLabel("Mix Examples- 6-1.Equilibrium (Chemical Equilibrium)"), "Mix Examples- Equilibrium (Chemical Equilibrium)");
  assert.equal(
    syllabusLabel("Mix Examples of 8-1.Organic Chemistry : Classification and Nomenclature of Organic compounds"),
    "Mix Examples of Organic Chemistry : Classification and Nomenclature of Organic compounds",
  );
});

test("ordinals and other names stay as they are", () => {
  assert.equal(syllabusLabel("2 nd Law of thermodynamics and entropy"), "2nd Law of thermodynamics and entropy");
  assert.equal(syllabusLabel("3 rd Law of thermodynamics"), "3rd Law of thermodynamics");
  assert.equal(syllabusLabel("Electrochemistry"), "Electrochemistry");
  assert.equal(syllabusLabel("Kp and Kc Relationship"), "Kp and Kc Relationship");
  assert.equal(syllabusLabel("2D Motion"), "2D Motion");
  assert.equal(syllabusLabel(""), "");
  assert.equal(syllabusLabel(null), null);
});

test("no shown chapter or topic name starts with a number, except an ordinal", () => {
  const names = [
    ...Object.values(order.chapters).flat(),
    ...Object.values(order.topics).flat().map(([topic]) => topic as string),
  ];
  const numbered = names.map((n) => syllabusLabel(n)).filter((n) => /^\d/.test(n) && !/^\d+(st|nd|rd|th)\b/.test(n));
  assert.deepEqual(numbered, []);
  // Two parts of one chapter still read differently.
  const shown = Object.entries(order.chapters).map(([key, chapters]) => [key, new Set(chapters.map((c) => syllabusLabel(c)))] as const);
  for (const [key, labels] of shown) assert.equal(labels.size, order.chapters[key as keyof typeof order.chapters].length, key);
});
