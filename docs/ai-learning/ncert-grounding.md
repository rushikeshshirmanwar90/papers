# NCERT-grounded AI explanations: integration guide

This guide covers how the app's "Explain this topic" feature builds an explanation for a syllabus topic: which NCERT text it uses, where that text comes from, how explanations are stored and served, and how to rebuild everything. It is written for integrating this work. The state described is as of 2026-12-06.

- Code: `src/lib/ai-learning/*` and `src/lib/syllabus-mapping/*`
- Pipeline scripts: `scripts/ncert/`
- Committed data: `data/ncert-grounding/`

## 1. The problem this solves

Students practise on Vedclasses question-bank topics (`questions.subject / standard / chapter / topic`). Explanations must be grounded in the official NCERT textbooks, but four things get in the way:

- **Different structure.** Vedclasses chapter and topic names don't match NCERT headings. "2 Equilibrium: Ionic Equilibrium" is one example, and "Young's Double Slit Experiment" covers two NCERT sections.
- **Spread-out content.** One Vedclasses topic often spans several NCERT sections.
- **Broken stored text.** The extracted text in `pcmb.textbooks` is often wrong. 271 of its sections have serious faults:
  - text filed under the wrong heading (the stored "Mutation" section holds the Pleiotropy text);
  - stubs and missing sections;
  - section numbers offset from the PDF;
  - lost maths notation.
- **Dropped chapters.** 28 Vedclasses chapters are not in the current NCERT books.

Mapping each topic to one stored section therefore failed in most cases. When a local model judged topic↔section matches, 347 of 418 came back `no_match`.

## 2. The approach

1. **Syllabus scope.** Chapters and topics that the current JEE Main 2027 / NEET 2026 syllabi dropped, and that no JEE Main or NEET paper has asked since 2024, are hidden from JEE/NEET students (`src/lib/exam-scope.ts`).
2. **Passages straight from the PDFs.** All 106 NCERT chapter PDFs are split into 4,681 small passages (prose, worked examples, summaries, points to ponder). Each passage records its PDF page range and the PDF's own section numbering. Headings are labels only, never lookup keys.
3. **Topic evidence by search.** Each Vedclasses chapter is linked to its NCERT chapter(s). Within those chapters, each topic's passages are found by BM25 keyword search. The search uses the topic name, the chapter label, and the words of up to 40 of the topic's own questions and solutions. A heading that names the topic's words gets a bonus, and at most 3 passages come from one section, so a topic spread over several sections gets all of them.
4. **Fact sheet per topic.** This lists the formulas that at least 3 of the topic's worked solutions use (taken from the solutions' LaTeX), plus the statements and terms NCERT prints in bold. PDF text scrambles display maths, so the formulas come from the question bank instead. Rejected candidates: substituted values, unit conversions, given values, renamings and broken fragments.
5. **Explanation.** The passages and fact sheet go into the existing Quest AI prompt for the local Ollama model, which fills a fixed Markdown template per style (## headings, - bullets, 1. steps, LaTeX maths in $...$ and $$...$$, chemistry in \ce{}) in simple English and explains every formula symbol. The server parses the reply into typed `sections` (`src/lib/ai-learning/explanation-format.ts`) that the app lays out as headings, bullet points, numbered steps, equations and callouts; `text` keeps a plain version for older app builds.
6. **Stored explanations.** Each explanation is generated once and kept in MongoDB. After that it is served immediately. An offline batch pre-generates explanations for all grounded topics.

### Quality checks

- **Search accuracy.** The audit has 128 topics whose exact-name NCERT section has clean text. For these, the expected section is:
  - the first passage found in **96.1%** of cases;
  - in the top three in **97.7%**;
  - in the top six in **98.4%**.

  See `data/ncert-grounding/evidence/evaluation.json`.
- **Live generations.** Checked on Mutation, YDSE and Alkene. All were grounded on the right NCERT sections. YDSE included "x_n = nλD/d" with every symbol explained.

## 3. Coverage

These are the 1,036 topics a JEE/NEET student can see.

| Topics | Explanation built from |
|---|---|
| 912 | NCERT passages: 567 high confidence, 242 medium, 103 chapter-summary (the "Mix Examples" topics get the chapter summary and points to ponder) |
| 9 | Crosswalk NCERT section (fallback layer) |
| 115 | General explanation, labelled as not textbook-based: 77 topics with no usable current NCERT text, plus 38 in deferred chapters |

90 more topics are hidden (out of syllabus).

**Deferred.** These chapters are in the exams but not in the current NCERT books. Their sources have not been decided yet:

- p-Block (Class 11 and 12)
- Principles Related to Practical Chemistry
- Trigonometrical Equations
- Logarithms, and Exponential and Logarithmic Series
- the kept topics of States of Matter, Nuclear Chemistry and Surface Chemistry

Rectangular Cartesian Co-ordinates should be merged into Straight Lines.

## 4. Data flow

```
NCERT chapter PDFs (local, not committed)
   │  scripts/ncert/ncert_corpus.py          (uses ncert_pdf_extract.py + ncert_glyphs.py)
   ▼
passages.jsonl ──────────────┐
   │  scripts/ncert/topic_evidence.py  (+ question text read from pcmb.questions, + exam-scope.ts)
   ▼                         │
evidence.jsonl, chapter-map  │
   │  scripts/ncert/passages-import.mts
   ▼                         ▼
pcmb.ai_syllabus_mappings    pcmb.ai_textbook_passages
 (layer "topic-evidence")
   │
   ▼  app, per request: resolve.ts explanationEvidence → textbook-context.ts passageContext → explain.ts explain
pcmb.ai_topic_explanations  ◄── also filled ahead of time by scripts/ncert/explain-batch.mts
```

## 5. Database collections

All four collections live in the app database `pcmb`.

### `ai_textbook_passages` (new)

There is one document per passage, 4,681 in total, all with builder `ncert-passages-v1`. Indexes are `code_section` and `subject_standard_kind`.

| Field | Meaning |
|---|---|
| `_id` | Passage id, `<chapter code>:<section or kind>:<n>`, e.g. `leph202:10.5:2` or `lebo104:summary:1` |
| `code`, `book`, `bookId`, `subject`, `standard`, `part`, `chapterNumber`, `chapter` | Book and chapter (`bookId` refers to `pcmb.textbooks`) |
| `kind` | `prose` · `example` · `summary` · `points-to-ponder` · `front` |
| `section` | `{ number, title }` from the PDF's own headings, or null |
| `subsection` | Same shape as `section`, or null |
| `example` | Example number, or null |
| `labelReliable` | False when a section boundary is uncertain or the next heading was not found (91 passages in 10 chapters, e.g. Chemistry 12 margin headings). Treat the section label as unknown in that case. |
| `pages` | `[first, last]` PDF page |
| `words`, `unreadable` | Word count, and count of unreadable glyphs |
| `text` | The passage, from the PDF |
| `bold` | Statements and terms printed in bold |
| `equations` | Numbered equations as PDF text, with `garbleRisk` (display maths is often scrambled; don't show these to students) |
| `sourceHash`, `corpusRun` | Provenance |

### `ai_syllabus_mappings`, layer `topic-evidence` (new layer)

There is one record per topic and program: 1,690 in total, with builder `ncert-topic-evidence-v1`.

- `kind: "mapping"`
- `identity: "evidence:<app node id>"`
- `versionId: "unversioned:JEE" | "unversioned:NEET"`
- `data`:
  - `scope`: `in-syllabus` · `deferred` · `out-of-syllabus`
  - `confidence`: `high` · `medium` · `low` · `chapter-summary` · `none` (or the scope)
  - `method`, `topicTermCoverage`, `ncertChapters`
  - `passages`: `[{ id, code, section, sectionTitle, kind, labelReliable, score }]`, ranked
  - `facts`: `{ formulas: [{ latex, support }], keyStatements, keyTerms, questionsRead }`
  - `node` (raw labels), `auditNodeId`, `questionCount`

Only `high`, `medium` and `chapter-summary` ground an explanation (`GROUNDING_CONFIDENCE` in `resolve.ts`).

**The app node id is exactly `JSON.stringify([version, subject, "11"|"12", chapter, topic, ""])`, with no spaces.** This is `bankNodeId()` in `syllabus-mapping/build.ts`. Earlier imports wrote the audit's Python spelling (`", "`), and the app never found those records. Both import scripts now re-serialize the id. Keep it that way in any new layer.

### `ai_syllabus_mappings`, layer `bank-textbook-crosswalk` (existing, fixed)

There are 1,690 records with builder `vedclasses-ncert-crosswalk-v1`, written by `scripts/ncert/crosswalk-import.mts`.

These are topic → stored-section links: exact-name and strong audit matches on usable text, plus local-model decisions. 290 topics have a groundable section. This layer is now only a fallback below topic evidence.

### `ai_topic_explanations` (new)

These are stored explanations, with builder `quest-explanations-v1` (`src/lib/ai-learning/explanation-store.ts`).

- `_id` = sha256 of `[prompt version, model, mode, level or "neutral", passage fingerprint, or the topic for a general explanation]`. Changed passages, a different model or a new prompt version never serve an old explanation.
- `value`: what the API returns (`mode`, `text`, `notice`, `generated`, `grounded`, `source`, `related`)
- `promptVersion`, `model`, `level`, `fingerprint`, `area`, `exam`
- `origin`: `live` or `batch`
- `mode`, `grounded`, `createdAt`

No student data is stored.

## 6. App code

| File | What it does |
|---|---|
| `src/lib/exam-scope.ts` | `OUT_OF_SYLLABUS`, `outOfSyllabus()` and the Mongo condition `IN_SYLLABUS`. Applied in `syllabusFor()` (`syllabus.ts`), `bankFilter`/`otherFilter` (`pyq.ts`), `learningUnit()` (status `out-of-syllabus`) and the explain handler (404). Teacher tools are not filtered. |
| `src/lib/syllabus-mapping/resolve.ts` | `nodeTextbook()` tries topic evidence first, then crosswalk, then bank-textbook. Also has `explanationEvidence()` (passages plus facts), `explanationPassages()`, `explanationSections()` (crosswalk/bank only), and `resolveBankNode()` (`textbook.explainable`). |
| `src/lib/ai-learning/textbook-context.ts` | `passageContext(passages, facts)` drops scrambled or instruction-like passages and sentences with unreadable glyphs. It fits whole passages within `COMBINED_MAX` (6,500 characters) in book order, labelled `[Section n Title]` / `[Chapter summary: …]` / `[<chapter>]`. It adds up to 6 formulas and 10 key terms, and computes the fingerprint. |
| `src/lib/ai-learning/explain.ts` | The Quest AI prompt (`PROMPT_VERSION` 10; `FORMULAS_JSON` and `KEY_TERMS_JSON` follow the passage). `explain(studentKey, area, mode, context, fetch, db, origin)` checks the memory cache, then the store (the student's level, then neutral), then the model. A new explanation is stored once generated; if the store is unavailable, the model answers as before. |
| `src/lib/ai-learning/explanation-store.ts` | `explanationId()`, `findExplanation()`, `saveExplanation()` |
| `src/lib/ai-learning/handler.ts` | `POST /api/ai-learning/me/explain` tries evidence first, then crosswalk/bank sections, then a labelled general explanation. Every path passes the database, so the store applies to all of them. |

**Settings** (`.env.local`): `AI_LEARNING_OLLAMA_MODEL` (the installed model, e.g. `qwen3.5:4b-q4_K_M`) and `AI_LEARNING_OLLAMA_URL` (this machine or a private-network address such as a LAN or Tailscale IP, e.g. `http://127.0.0.1:11434` or `http://100.101.240.2:11434`; public hosts are refused). Generation is off when the model is not set.

**Speed.** On a CPU-only laptop, one explanation takes about 110–150 seconds. The mobile client waits up to 330 seconds. A stored explanation is served in under 100 ms.

## 7. Scripts (`scripts/ncert/`)

Run these from the `papers` folder.

**Local material (never committed)** lives in the folder above `papers`, or in `NCERT_WORKSPACE`:

- `ncert/` — PDFs plus `manifest.json`
- `data/ncert/` — extraction cache and generated runs
- `reports/` — run reports
- `backups/`

**Committed inputs** are in `data/ncert-grounding/`.

| Script | Purpose | Command |
|---|---|---|
| `ncert_corpus.py` | Builds the PDF passages (read-only, no LLM) | `python -I scripts/ncert/ncert_corpus.py [--only keph104]` |
| `topic_evidence.py` | Builds the chapter map, topic evidence and fact sheets (reads `pcmb.questions`; `pip install pymongo`) | `python -I scripts/ncert/topic_evidence.py [--questions <cached questions.json>]` |
| `passages-import.mts` | Writes passages and evidence to MongoDB (dry run by default; backs up its own records first) | `node node_modules/tsx/dist/cli.mjs scripts/ncert/passages-import.mts [--apply --confirm-db pcmb] [--prune]` |
| `crosswalk-import.mts` | Writes the crosswalk layer (dry run by default) | `node node_modules/tsx/dist/cli.mjs scripts/ncert/crosswalk-import.mts [--apply --confirm-db pcmb] [--prune]` |
| `explain-batch.mts` | Pre-generates explanations into `ai_topic_explanations`. Resumable: one checkpoint per topic; Ctrl+C once stops after the current topic; an error is retried on resume. | `… scripts/ncert/explain-batch.mts --status` · `--limit 3` · `--resume latest` · `--modes simpler,example,detailed` |
| `ai-syllabus-crosswalk-ollama.mts` | The earlier local-model topic↔section judge. Superseded by topic evidence, but its decisions feed the crosswalk. | `--status`, `--resume latest` |
| `verify-coverage.mts` | Read-only check that a stored explanation is served without the model, plus coverage per topic | `node node_modules/tsx/dist/cli.mjs scripts/ncert/verify-coverage.mts` |
| `explain-one.mts` | One live explanation for a topic (read-only database; needs Ollama) | `… scripts/ncert/explain-one.mts NEET Biology 12 "Principles of Inheritance and Variation" "Mutation"` |

**Rebuild order after the PDFs, `exam-scope.ts` or the question bank change:**

1. `ncert_corpus.py`
2. `topic_evidence.py`
3. `passages-import.mts` (dry run, then `--apply`)
4. `explain-batch.mts`

New passages or facts change the fingerprint, so old stored explanations stop being served automatically. Bump `PROMPT_VERSION` in `explain.ts` whenever the prompt changes.

## 8. Committed data (`data/ncert-grounding/`)

See its `README.md`. In summary:

- `evidence/` — the topic evidence that was imported, the chapter map, the evaluation and a report
- `corpus/` — the per-chapter corpus summary and report (no textbook text)
- `audit/` — the 2026-12-05 audit inputs the scripts read: inventories, candidate matches, quality issues and the audit summary

**Not committed:**

- **`passages.jsonl`** (6.8 MB, full NCERT text). It is in `pcmb.ai_textbook_passages`, and `ncert_corpus.py` rebuilds it from the PDFs.
- **The question text** read by `topic_evidence.py` (`questions.json`, 28 MB). It comes from `pcmb.questions`.

## 9. Known limits

- Search is keyword-based, so synonyms are found only through words the questions and the book share.
- Formulas come from worked solutions. Some Mathematics entries are integration substitutions rather than laws; the prompt allows only general relationships.
- `labelReliable: false` affects 91 passages, so their section label is not shown.
- Batch explanations are level-neutral. A student with a known level is served the neutral stored explanation when there is none for their level.
- Ollama runs one generation at a time. While the batch runs, a live request may wait for the current topic.
- Questions for low-confidence and general topics should be reviewed, as should the deferred chapters (see §3).
