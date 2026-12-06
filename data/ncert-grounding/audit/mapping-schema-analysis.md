# `ai_syllabus_mappings`: schema analysis

Read-only inspection on 2026-12-05 of database `pcmb` (host redacted). I read all 4,165 documents and the collection's indexes. I wrote nothing to this collection and created no other collection.

## 1. What is in the collection (measured)

All 4,165 documents were written by one builder, `syllabus-mapping-v1` (`papers/scripts/syllabus-mapping.mts` → `src/lib/syllabus-mapping/build.ts` / `import.ts`, applied on 2026-11-19; see `reports/syllabus-mapping/apply-2026-11-19T16-10-33-598Z.md`). Every document has `synthetic: false`.

| kind | data.layer | versionId | Docs | reviewStatus values |
|---|---|---|---|---|
| mapping | bank-textbook | `unversioned:JEE` | 769 | partial 617 · unmapped 94 · verified 58 |
| mapping | bank-textbook | `unversioned:NEET` | 921 | partial 665 · unmapped 112 · verified 144 |
| mapping | unit-bank | `jee-main-2027@sha256:823e…` | 769 | candidate 411 · unmapped 276 · verified 74 · ambiguous 8 |
| mapping | unit-bank | `neet-ug-2026@sha256:39db…` | 921 | candidate 445 · unmapped 357 · verified 113 · ambiguous 6 |
| mapping | unit-textbook | JEE Main 2027 | 323 | candidate 231 · verified 92 |
| mapping | unit-textbook | NEET UG 2026 | 358 | candidate 247 · verified 111 |
| node | official-unit | JEE Main 2027 | 54 | source-audited |
| node | official-unit | NEET UG 2026 | 50 | source-audited |

769 JEE bank nodes are Physics, Chemistry and Mathematics; 921 NEET bank nodes are Physics, Chemistry and Biology. Together they cover all 1,126 Vedclasses nodes in this audit, so the 564 Physics/Chemistry nodes appear twice, once per program.

The bank-textbook records give these `data.reason` values:

| reason | JEE | NEET |
|---|---|---|
| chapter-only (NCERT chapter matched; no section) | 454 | 483 |
| section-candidates (one or more candidate sections) | 163 | 182 |
| section-name-equal (one verified section) | 57 | 143 |
| reviewed (`textbook-mappings.ts` human review) | 1 | 1 |
| no-ncert-chapter | 94 | 112 |

The number of sections per bank-textbook record (1,690 records) is: 0 sections, 1,143; 1 section, 477; 2 sections, 45; 3 sections, 17; 4 sections, 8.

## 2. Schema (actual, from the documents)

Top level: `kind` ('node' | 'mapping'), `identity`, `versionId`, `synthetic`, `standard` ('11' / '12', or null for official units), `subject`, `reviewStatus`, `sourceHash`, `data` (Mixed).

The model is `papers/src/models/AiLearning.ts` `mappingSchema` (with `autoCreate: false` and `autoIndex: false`). There are three indexes:

- `_id`
- `{kind, identity, versionId}`, which is unique
- `{kind, synthetic, versionId, standard, subject}`

The `bank-textbook` layer is the one relevant to a Vedclasses–NCERT crosswalk:

```text
identity  = JSON ["unversioned:<PROGRAM>", subject, "11"|"12", chapter, topic, ""]   (= learning-node.ts / build.ts bankNodeId)
data.node        {subject, standard, chapter, topic, raw:[{subject,standard,chapter,topic}]}
data.rawLabels   [{subject, chapter, topic}]          stored spellings of the node
data.status      verified | partial | ambiguous | unmapped        (record-level)
data.reason      see table above
data.chapters[]  {status, rule, book{codes,title,class,subject,part}, chapter{number,name,code,pdf}}
data.sections[]  {status: verified|candidate|ambiguous, evidence{rule, review?, reviewedOn?, source?},
                  book{…}, chapter{number,name,code,pdf}, section{number,name},
                  pages{start,end,basis,pdfSha256}|null, extracted, indexed, qualityFlags[]}
```

The other layers keep `data.unitId`/`data.units[]` (official unit links), `data.evidence` / `data.alternatives` (unit → section), and `data.counts` / `data.textbookStatus` / `data.bankStatus` (official-unit nodes).

**Observed drift.** The live documents carry `data.node.raw` (and `data.bank.raw`), but the current, uncommitted `build.ts` in `papers/` no longer emits these fields. A fresh import from today's code would therefore probably change the `sourceHash` of every bank-textbook and unit-bank record, even where no link changed. I did not run the import's dry run (`scripts/syllabus-mapping.mts`) to confirm this, because that script imports app modules and can write. I inspected it, but I did not execute it.

## 3. How records relate to syllabus nodes and textbook sections

- **Syllabus node → record.** A node is linked by `identity` = the app's node ID, per program version. Lookups (`src/lib/syllabus-mapping/resolve.ts` `nodeTextbook`) whitespace-normalise the chapter and topic exactly as the import did.
- **Record → NCERT section.** A record refers to a section **by value**: chapter `code` + section `number` + section `name`. It does **not** use the textbook's ObjectId, a chapter index or a stable section ID. `index-status.ts` treats a reference as resolvable only when that triple matches exactly one stored section.
- **Derived fields.** `indexed`, `extracted` and `qualityFlags` are copies of the textbook text quality at import time, refreshed by `scripts/refresh-mapping-index.mts` (2026-11-21). I checked all 1,331 section references in the bank-textbook and unit-textbook layers against today's stored text with the app's own `retrievableText()` rule: **1,331 of 1,331 still agree**, so these fields are current.
- **Consumers.** These include `resolveBankNode` / `learningUnit` (the student syllabus-unit API, `src/app/api/student/syllabus-unit/`) and `explanationSection`. `explanationSection` grounds AI explanations only when a node has **exactly one** section with `status: 'verified'` and `indexed: true`. Human-reviewed links do **not** live in the database: they are hard-coded in `src/lib/ai-learning/textbook-mappings.ts` (one link today) and fed into the import.

## 4. Capability assessment

| Need for the crosswalk | Supported today? | Notes |
|---|---|---|
| Many sections per syllabus node | **Yes** | `data.sections[]` is an array (up to 4 observed). |
| One section serving many nodes | **Yes** (implicitly) | Each node record lists its sections; there is no reverse index, but a query on `data.sections.chapter.code` works (unindexed). |
| Candidate vs verified per link | **Partly** | The link status vocabulary is `verified` / `candidate` / `ambiguous`. There is no strong/partial/weak grading, no score and no evidence components. |
| Partial *coverage* (section covers part of a topic) | **No** | Record-level `partial` means "chapter verified, section not (or not all) verified". It describes how certain the link is, not how much of the topic the section covers. No coverage field exists. |
| Manual-review state | **No** | There is no `needs_manual_review`, `rejected`, reviewer, review date or note in the database. The only review provenance is `evidence.review` / `reviewedOn` / `source`, copied from a code constant. |
| Rejected candidates | **No** | A rejected candidate would simply reappear on the next import. |
| Content-quality gate on a link | **Partly** | `indexed` and `qualityFlags` exist, but `status: 'verified'` is decided from names alone. 60 of the 202 existing verified links point at sections whose stored text belongs to another heading (see `audit-summary.md` §6). |
| Stable section reference | **No** | The code + number + name triple breaks when numbering or names are corrected. 40 stored sections already differ in number from the local PDFs. |
| PDF-only sections (26 not stored) | **No** | Links can only point to stored sections. |
| Program independence | **No** | Physics and Chemistry nodes are stored twice (JEE and NEET), so every review would have to be recorded twice or copied. |
| Safe re-import | **Yes, with caveats** | `import.ts` upserts by `(kind, identity, versionId)` and only prunes its own builder's records. `--target` must be a loopback test database, and `--into-app` requires `--confirm-db pcmb`. Any re-run overwrites `data.sections` wholesale for that record, which would erase human review stored in the same array. |

## 5. Can it be reused safely for the proposed crosswalk?

**The collection can be reused, but not as it stands, and not by adding links to the existing `bank-textbook` records.**

- The collection itself is a good home. Its `data` field is Mixed, the unique key `(kind, identity, versionId)` already supports another layer without index changes, and the import is builder-scoped. A crosswalk built by a new builder (e.g. `vedclasses-ncert-crosswalk-v1`) as a **new `data.layer`** would not disturb the records that `syllabus-mapping-v1` owns, and would not be pruned by it.
- Do not reuse `bank-textbook` links as the crosswalk. Their `verified` status means "the names are equal". The app already treats that as permission to ground explanations, and section-quality problems do not lower it. Writing audit candidates into `data.sections[]` would either expose unreviewed links to students (if marked verified) or be overwritten by the next `syllabus-mapping-v1` import.

### What would need to change later (not implemented)

1. **A separate crosswalk layer** with a link status that the current resolver ignores until review: `exact_name_candidate | strong_candidate | partial_candidate | weak_candidate | needs_manual_review | verified | rejected`.
2. **Per-link fields:** `coverage` (`full` | `partial` | `minor`), `score` plus its components, `contentSupport`, `qualityWarnings`, and evidence (shared terms, sample question IDs).
3. **A review block:** `review {decision, by, at, notes}`, and a builder that **keeps** reviewed decisions on re-import instead of replacing the array.
4. **A stable section reference:** textbook ObjectId + chapter code + topic index + slug, *and* the local PDF section (number, title, page range, PDF sha256). This lets a link survive numbering fixes and point at the 26 PDF-only sections.
5. **A decision on identity across programs.** Either use a program-agnostic identity for Physics/Chemistry crosswalk records (e.g. `["vedclasses", subject, class, chapter, topic]`) with program applicability as data, or keep per-program identities and copy reviews explicitly.
6. **A query index** on the crosswalk's section reference if reverse lookups ("which topics use this section?") will be served at runtime.
7. **Resolver rule.** `resolve.ts` / `explanationSection` should only consume crosswalk links with `verified` status *and* a section whose stored text passes both the app check and the PDF reconcile. Otherwise, fix the 271 high-severity sections first.
