# Vedclasses ↔ NCERT audit: summary

Run on 2026-12-05 against database `pcmb` (host and credentials redacted), the local NCERT PDFs under `D:\TuitionAI-Lab\ncert`, and the existing reports in `D:\TuitionAI-Lab\reports`. **This was a read-only audit.** The only writes were the files in this directory. None of the candidates below is a verified mapping.

> Unless marked *estimate* or *judgement*, every number here was measured on 2026-12-05. Candidate statuses come from a deterministic scorer whose thresholds were hand-calibrated in this audit; they rank evidence and are not probabilities.

## 1. Architecture inspected (Phase 1)

| Item | Finding |
|---|---|
| Question bank | `pcmb.questions` (278,034 documents). Hierarchy fields are `subject`, `standard`, `chapter`, `topic` (`papers/src/models/Question.ts`). **There is no subtopic field.** Exam pools are derived from `source` (`papers/src/lib/pyq.ts`). |
| `syllabusFor()` | `papers/src/lib/syllabus.ts` groups questions with `bankCopy != true`, `examCategory = "JEE/NEET"`, `standard ∈ {11th,12th}` and a non-empty `chapter` by (standard, chapter, topic). It is served by `GET /api/syllabus` (`papers/src/app/api/syllabus/route.ts`). Biology may include Botany/Zoology labels, but none exist in the data. |
| Textbooks | `pcmb.textbooks`: 8 documents (one per subject × class), 106 chapters, 699 sections stored as `chapters[].topics[]` with `content` and `text`. No subtopics are stored. Model: `papers/src/models/Textbook.ts`. App metadata IDs: `papers/src/lib/ai-learning/textbooks.mjs`. |
| Local PDFs | `ncert/jee/**` and `ncert/neet/**`: 106 unique chapter PDFs from 13 NCERT volumes (2026-27 reprints), with Physics/Chemistry copied into both folders (153 copies), per `ncert/manifest.json`. |
| Mapping infrastructure | `pcmb.ai_syllabus_mappings` (4,165 docs) is built by `papers/scripts/syllabus-mapping.mts` and `src/lib/syllabus-mapping/*` (this work is uncommitted in `papers/`). See [`mapping-schema-analysis.md`](mapping-schema-analysis.md). |
| Prior evidence reused | `reports/ncert-reconcile/2026-11-21T16-16-33-607Z` (a read-only comparison of every stored section with the local PDFs) and `reports/ncert-repair/2026-11-21T16-23-24-825Z/section-audit.csv`. I confirmed that 698 of 699 stored section texts are unchanged since that run. The one apparent difference is a control-character artifact in otherwise identical text. |

## 2. Vedclasses syllabus inventory (Phase 2)

| Measure | Count |
|---|---|
| Questions in `pcmb.questions` | 278,034 |
| … in `syllabusFor` scope | **222,347** |
| … excluded: previous-year-paper copies (`bankCopy`) | 20,839 |
| … excluded: `examCategory = Foundation` (9th 11,823; 10th 23,025) | 34,848 |
| Distinct chapters (subject × class × chapter label) | **144** |
| Distinct topic nodes (subject × class × chapter × topic) | **1,126** (1,118 distinct topic strings) |
| Subtopics | **0**: no subtopic field exists in the schema |
| "Mix Examples-…" catch-all topic nodes | 126 |
| Nodes with an empty topic | 0 |
| Labels that differ only in case or whitespace | 0 |

| Subject · Class | Chapters | Nodes | Questions | JEE PYQs | NEET PYQs | Others |
|---|---|---|---|---|---|---|
| Physics 11th | 17 | 181 | 26,658 | 3,594 | 1,582 | 19,747 |
| Physics 12th | 16 | 148 | 27,810 | 4,136 | 1,847 | 20,366 |
| Chemistry 11th | 18 | 114 | 31,823 | 3,658 | 1,713 | 23,712 |
| Chemistry 12th | 19 | 121 | 33,610 | 4,213 | 1,995 | 25,221 |
| Mathematics 11th | 23 | 121 | 22,989 | 4,299 | 3 | 17,975 |
| Mathematics 12th | 13 | 84 | 22,920 | 4,406 | 2 | 17,520 |
| Biology 11th | 22 | 221 | 33,919 | 53 | 3,678 | 28,553 |
| Biology 12th | 16 | 136 | 22,618 | 32 | 2,822 | 18,499 |

The PYQ and Others columns use the pools from `pyq.ts`. They exclude descriptive/bonus questions and flagged questions, so they do not add up to the question total. By program, Physics and Chemistry nodes serve both JEE and NEET, Mathematics only JEE, and Biology only NEET (`school.ts` `PROGRAM_INFO`).

**Same name in several places.** Six normalised topic names occur under more than one chapter, class or subject:

- "Introduction" (6 chapters)
- "Flower"
- "General"
- "Carbohydrates" (Biology 11 *and* Chemistry 12)
- "Nucleic acids" (Biology 11 *and* Chemistry 12)
- "First law of thermodynamics" (Physics 11 *and* Chemistry 11)

Four chapter names also repeat across class or subject: Relations and Functions and Probability (Mathematics 11 and 12), Biomolecules (Biology 11 and Chemistry 12), and Thermodynamics (Physics 11 and Chemistry 11). Candidate matching is therefore always scoped by subject, and a class difference is penalised and flagged.

**Chapter labels encode structure that NCERT doesn't use.** Examples include "1 Equilibrium: Chemical Equilibrium", "2 Organic Chemistry: Isomerism", "3-4. Matrices and Determinants" and "p-Block Elements (Class 11)". At chapter level:

- 95 Vedclasses chapters equal an NCERT chapter name.
- 17 are a "Parent: Part" of one.
- 1 matches a short title ("Semiconductor Electronics").
- 1 is two joined chapters (Matrices + Determinants).
- 1 is matched by contained terms ("Thermodynamics" → "Chemical Thermodynamics").
- **28 chapters (123 nodes, 20,462 questions) have no NCERT chapter of that name** in the stored or local books:
  - **Physics:** Basic Maths, Communication, Universe.
  - **Chemistry:** States of Matter, Hydrogen, s-Block, p-Block (11), Environmental Chemistry, Solid State, Surface Chemistry, General Principles…, p-Block (12), Polymers, Chemistry in Everyday Life, Nuclear Chemistry, Practical Chemistry.
  - **Mathematics:** Basic of Logarithms, Exponential and Logarithmic Series, Mathematical Reasoning, Mathematical Induction, Rectangular Cartesian Co-ordinates, Trigonometrical Equations.
  - **Biology:** Digestion and Absorption, Mineral Nutrition, Transport in Plants, Environmental Issues, Reproduction in Organisms, Strategies for Enhancement in Food Production.

  *Judgement, not verified here:* this pattern is consistent with chapters dropped from recent NCERT reprints. "Pair of straight lines" counts as a chapter match only by word overlap, so the scorer deliberately treats it as *not* the same chapter as NCERT "Straight Lines".

## 3. NCERT textbook inventory (Phase 3)

| Measure | Count |
|---|---|
| Textbook documents (books) | 8 |
| Volumes (NCERT book codes) | 13 (`keph1/2 leph1/2 kech1/2 lech1/2 kemh1 lemh1/2 kebo1 lebo1`) |
| Chapters | 106 (all have `pdfPath` and `filename`) |
| Sections stored | **699** (all have `content` and `text`; none are empty) |
| Numbered PDF headings with **no** stored section | **26** (included in the inventory as `pdf:<code>:<number>`) |
| Sections the app would ground explanations on (`retrievableText`) | 490 / 699 |
| Section page ranges | 681 from the reconcile's PDF match; 360 also from `data/ncert/section-pages.json` (where number and heading agree) |

| Book | Volumes | Chapters | Stored | PDF-only | App-retrievable | Grade ok / caution / unusable |
|---|---|---|---|---|---|---|
| Physics 11th | keph1, keph2 | 14 | 121 | 3 | 88 | 74 / 5 / 45 |
| Physics 12th | leph1, leph2 | 14 | 117 | 3 | 80 | 92 / 0 / 28 |
| Chemistry 11th | kech1, kech2 | 9 | 71 | 3 | 50 | 42 / 2 / 30 |
| Chemistry 12th | lech1, lech2 | 10 | 74 | 15 | 30 | 17 / 6 / 66 |
| Mathematics 11th | kemh1 | 14 | 64 | 0 | 45 | 42 / 0 / 22 |
| Mathematics 12th | lemh1, lemh2 | 13 | 66 | 0 | 44 | 34 / 1 / 31 |
| Biology 11th | kebo1 | 19 | 114 | 0 | 93 | 78 / 8 / 28 |
| Biology 12th | lebo1 | 13 | 72 | 2 | 60 | 52 / 1 / 21 |

The grade counts include PDF-only sections, which are always "unusable". The grades mean:

- **unusable:** at least one high-severity issue
- **caution:** medium-severity issues only
- **ok:** neither (low/info issues such as lost notation may remain)

## 4. Content quality (from `content-quality-issues.json`)

This combines two sources of evidence for each section:

- **live:** the app's own checks, run on today's stored text
- **PDF:** the 2026-11-21 reconcile against the local PDFs, still valid for today's text as shown in §1

| Issue | Sections | Severity |
|---|---|---|
| Heading/content mismatch | **193** (app check 165; PDF reconcile 92; both 64) | high |
| Stored text contains another PDF section's text | 85 | high |
| Stored text covers < 30% of its PDF section | 71 (plus 13 at 30–60%) | high (medium) |
| PDF heading not stored at all | 26 | high |
| Unreadable / corrupted encoding | 20 | high |
| Empty or stub | 17 | high |
| Incorrect or uncertain boundary | 58 | medium |
| Duplicate section | 53 (4 groups of byte-identical text) | medium |
| Numbering differs from the local PDF | **40** | medium |
| Stored name is not a heading in the PDF | 24 | medium |
| Notation / glyph loss | 175 | low |
| Exercise-only text | 8 | low |
| Fails the app's retrieval check | 209 | info |

**271 sections have at least one high-severity issue** (245 stored + 26 PDF-only), and 423 have some issue. High-severity issues are concentrated in Chemistry 12th (123 issue rows) and Physics 11th (70).

Typical patterns:

- **Numbering offsets.** The stored "1.5–1.8" of *Units and Measurements* are the PDF's 1.3–1.6. The stored "4.4–4.6" of *Principles of Inheritance and Variation* are the PDF's 4.6–4.8. The stored "6.7, 6.9–6.12" of *Equilibrium* are off by one.
- **Text under the wrong heading.** The stored "lebo104 4.5 Mutation" holds the PDF's "4.5 Pleiotropy". The stored "lech205 10.3 Enzymes" holds vitamins text, while "10.4 Vitamins" is a stub.
- **Missing PDF sections.** For example, Newton's Law of Cooling (keph203 10.10), Carnot Engine (keph204 11.11), Polygenic Inheritance and Pleiotropy (lebo104 4.4/4.5), and Carbohydrates (lech205 10.1, whose stored entry is a stub).

## 5. Candidate matches (Phase 4)

The method is described in detail in `candidate-matches.json` → `method`. In brief, each of the 1,126 nodes is compared with every stored section of the same subject (both classes) and the 26 PDF-only sections. The score combines four parts:

**score = 0.35·name + 0.20·chapter + 0.30·content + 0.15·coverage**

- **name:** the topic label vs the section heading. A normalised exact name scores 1; otherwise IDF-weighted word overlap plus phrase/term containment.
- **chapter:** the Vedclasses chapter label vs the NCERT chapter, using equal / short-title / part-of / joined-names / contained-terms rules. Word overlap alone is capped below "same chapter".
- **content:** TF-IDF cosine between up to 40 of the node's questions and explanations and the section's stored text *and* local-PDF text, both absolute and relative to the node's best section.
- **coverage:** the share of the topic's terms that appear in the passage.

The score is multiplied by 0.8 when the section is in the other class. Chapter and section numbers are never used as keys. No AI or external service was used, and none was installed.

| Status | Candidate rows | Nodes (best status) | Questions in those nodes |
|---|---|---|---|
| exact_name_candidate | 134 | 134 | 29,893 |
| strong_candidate | 148 | 123 | 25,110 |
| partial_candidate | 1,160 | 512 | 101,589 |
| needs_manual_review | 717 | 144 | 32,262 |
| weak_candidate | 1,292 | 158 | 27,065 |
| unmapped | 55 | 55 | 6,428 |
| **Total** | **3,506** | **1,126** | **222,347** |

| Subject · Class (nodes by best status) | exact | strong | partial | review | weak | unmapped |
|---|---|---|---|---|---|---|
| Physics 11th | 7 | 39 | 105 | 21 | 8 | 1 |
| Physics 12th | 12 | 24 | 81 | 5 | 25 | 1 |
| Chemistry 11th | 7 | 8 | 52 | 26 | 19 | 2 |
| Chemistry 12th | 2 | 6 | 42 | 28 | 22 | 21 |
| Mathematics 11th | 6 | 13 | 48 | 7 | 41 | 6 |
| Mathematics 12th | 10 | 10 | 47 | 6 | 10 | 1 |
| Biology 11th | 49 | 15 | 102 | 22 | 19 | 14 |
| Biology 12th | 41 | 8 | 35 | 29 | 14 | 9 |

Many-to-many coverage:

- 257 nodes have at least one exact or strong candidate.
- 593 nodes have two or more non-weak sections.
- 624 sections appear in at least one non-weak candidate.
- 480 sections support two or more nodes. For example, kebo104 4.2 *Classification of Animals* supports 20 nodes, and keph104 4.9 *Common Forces in Mechanics* supports 13.
- 96 stored sections have no non-weak candidate. Most are "Introduction"-type sections, or sections that no bank topic names (e.g. keph104 4.2 *Aristotle's Fallacy*).

**Exact names blocked by data quality.** 56 exact-name candidates (in 55 nodes) were moved to `needs_manual_review` because the named section's stored text is wrong or unreadable. Examples include *Secondary growth*, *Regulation of cardiac activity*, *Reflex Action and Reflex Arc*, *Alkyne*, *Male reproductive system* and *Mutation*.

## 6. Examples

**Candidates that look right** (I spot-checked the heading, the shared terms and the passage):

| Vedclasses node | NCERT section | Status | Why |
|---|---|---|---|
| Physics 11 · Thermodynamics · First Law of Thermodynamics | keph204 11.5 First Law of Thermodynamics | exact | Same name, same chapter; cosine 0.44 (the highest for the node) |
| Mathematics 12 · Probability · Baye's theorem | lemh207 13.5 Bayes' Theorem | exact | The apostrophe variant is normalised; questions share Bayes vocabulary |
| Biology 12 · Human Reproduction · Female reproductive system | lebo102 2.2 The Female Reproductive System | exact | A leading "The" is ignored |
| Mathematics 12 · 3-4. Matrices and Determinants · Adjoint and inverse of matrices | lemh104 4.5 Adjoint and Inverse of a Matrix | strong | Joined-chapter rule, name 0.68, best content match |
| Physics 11 · 1 Motion in a Plane: Vectors · Multiplication of Vectors | keph103 3.3 Multiplication of Vectors by Real Numbers | strong | Part-of chapter, topic phrase in heading |
| Chemistry 11 · Thermodynamics · (5 topics) | kech105 *Chemical Thermodynamics* sections | partial | The existing import left these **unmapped** (the chapter names differ); this audit ties them by contained chapter terms |

**Candidates that are wrong or risky, and how they are labelled:**

| Vedclasses node | NCERT section | Status | Problem |
|---|---|---|---|
| Biology 12 · Principles of Inheritance… · Mutation | lebo104 4.5 "Mutation" | needs_manual_review | Exact name, and **verified in `ai_syllabus_mappings` today**, but the stored text is the PDF's 4.5 *Pleiotropy*. The PDF numbers Mutation 4.7 |
| Chemistry 12 · Biomolecules · Vitamins | lech205 10.3 "Enzymes" (rank 1), 10.4 "Vitamins" (rank 2) | needs_manual_review | The vitamins text sits under the Enzymes heading; the Vitamins heading is a stub |
| Physics 11 · Units and Measurements · Dimensional Analysis, Uses and Limitations | keph101 1.8 Dimensional Analysis and Its Applications | needs_manual_review | Heading/content mismatch and a numbering shift (PDF 1.6) |
| Biology 12 · Human Reproduction · Male reproductive system | lebo102 2.2 The *Female* Reproductive System | partial (rank 2) | Shared vocabulary inflates the score: a correct-looking rank 2 that is wrong |
| Physics 12 · Wave Optics · Young's Double Slit Experiment (YDSE) | leph202 10.6 Diffraction | partial (rank 2) | Content similarity only (name 0). Rank 1 (10.5 Interference… and Young's Experiment) is right |
| Mathematics 11 · Pair of straight lines · lines joining origin… | kemh109 9.4 Distance of a Point From a Line | weak | Not NCERT content. An earlier calibration run rated it *strong* until I capped overlap-only chapter matches |
| Physics 11 · Vectors · Fundamentals of Vectors | keph103 3.2 Scalars and Vectors | partial | This is the one **human-reviewed** link (`textbook-mappings.ts`). My scorer ranks 3.5/3.6/3.4 above it, a limitation for broad "fundamentals" topics |
| Mathematics 12 · Probability · Binomial distribution | lemh207 13.2 Conditional Probability | weak | No binomial section is stored; this is the closest vocabulary only |

## 7. Existing mapping infrastructure (Phase 5, in brief)

These figures compare this audit's candidates with the bank-textbook layer of `ai_syllabus_mappings`, per program record:

- Of the **202 existing `verified` section links**, 140 are this audit's exact-name candidates. **60 point at sections with high-severity stored-text problems** (now `needs_manual_review`). 2 are the reviewed vectors link, rated partial.
- Of the 937 existing `chapter-only` records (NCERT chapter known, no section), the audit proposes strong 15, partial 661, manual review 138, weak 122 and unmapped 1.
- Of the 206 existing `no-ncert-chapter` records, the audit proposes unmapped 79, weak 110, partial 10 and manual review 7.
- The stored derived `indexed`/`qualityFlags` fields still agree with today's text (1,331/1,331 references).

**Verdict.** The collection can hold a many-to-many crosswalk, but its current records cannot represent partial *coverage*, scores, manual-review or rejected states, or reviewer provenance. They also refer to sections by (code, number, name), which breaks on numbering fixes. Use a separate, builder-scoped layer in the same collection, not edits to `bank-textbook`. See [`mapping-schema-analysis.md`](mapping-schema-analysis.md) §5.

## 8. Limitations

- The **weights and thresholds are hand-calibrated** on about 40 nodes I inspected during this audit; there is no labelled ground truth. Treat statuses as triage buckets. I measured no precision or recall.
- **Content similarity uses at most 40 questions per node** (taken in the order the database returns them, not randomly sampled), truncated to 500 characters each for question and explanation. LaTeX and HTML are only stripped. Numeric problems carry little vocabulary, so Mathematics and Physics content scores are weaker evidence than Biology.
- **Matching is lexical** (TF-IDF and stemmed tokens). Synonyms (e.g. "SHM" vs "Simple Harmonic Motion", "Bragg's equation") are only caught when the text shares terms. No semantic model was available locally without new dependencies.
- **PDF evidence comes from the 2026-11-21 reconcile outputs,** which I verified as still applying to today's stored text. I did not re-extract the PDFs. PDF-only sections have PDF text but no stored text.
- **Cross-subject links are not proposed.** Examples are Chemistry "States of Matter" → Physics "Kinetic Theory", and Biology vs Chemistry "Biomolecules". Cross-class links are proposed but capped at weak or manual review.
- **The "Mix Examples-…" nodes (126)** span whole chapters, so they are never rated above partial.
- **Program pools** (JEE/NEET PYQs) come from the `source` regex in `pyq.ts`. Questions with an empty `source` count as "others".

## 9. Recommended next steps

1. **Fix or quarantine the 271 high-severity sections before building any crosswalk.** Start with Chemistry 12th, then Physics 11th (Units and Measurements, Mechanical Properties of Solids) and the numbering-offset chapters. Add the 26 missing PDF sections. Until this is done, even exact-name links will ground explanations on the wrong passage (e.g. Mutation → Pleiotropy).
2. **Decide the crosswalk record design** (new layer, link statuses including `rejected`, coverage, review block, stable section and PDF references, program-agnostic identity for Physics/Chemistry). Do this before writing anything to `ai_syllabus_mappings`.
3. **Review in this order:**
   - (a) the 134 exact and 123 strong nodes. These are quick confirmations.
   - (b) the 144 `needs_manual_review` nodes, *after* the section fixes. Many should become exact.
   - (c) the 512 partial nodes, where most of the questions (101,589) sit.
   - (d) the 28 chapters with no NCERT chapter. Decide whether to mark them "outside NCERT" explicitly or link them to the closest material.
4. **Re-run this scorer after the textbook fixes,** and use the reviewed decisions as a labelled set to measure precision and recall before relying on any automatic status.

## Files in this directory

| File | Contents |
|---|---|
| `vedclasses-inventory.json` / `.csv` | 144 chapters and 1,126 nodes: counts, pools, samples, existing mapping status, app node IDs |
| `ncert-inventory.json` / `.csv` | 8 books, 13 volumes, 106 chapters, 699 stored + 26 PDF-only sections, with quality grade, PDF match and pages |
| `candidate-matches.json` / `.csv` | 3,506 candidate rows with score components, evidence, warnings and existing mapping, plus method and counts |
| `content-quality-issues.json` | 992 issue rows (one per section × issue type) across 423 sections, with definitions |
| `mapping-schema-analysis.md` | `ai_syllabus_mappings` analysis and recommendations |
| `audit-summary.md` | This file |

*Note:* the sibling directories `2026-12-05T14-39-49Z` and `2026-12-05T14-41-11Z` are **superseded intermediate runs from this same session**. They contain JSON/CSV only, produced before two scorer/comparison fixes, and can be deleted. This directory (`2026-12-05T14-43-05Z`) is the final report.
