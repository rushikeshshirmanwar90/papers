# NCERT grounding data

This folder holds the inputs and outputs of the NCERT grounding pipeline (`scripts/ncert/`) that are safe and useful to share. The guide is `docs/ai-learning/ncert-grounding.md`.

## Contents

| Path | Contents | Produced by |
|---|---|---|
| `evidence/evidence.jsonl` | One line per Vedclasses topic (1,126): scope, NCERT chapter codes, ranked passages, confidence and fact sheet. This is what `passages-import.mts` wrote into `pcmb.ai_syllabus_mappings`, layer `topic-evidence`. | `topic_evidence.py`, run 2026-12-06T06-54-30Z |
| `evidence/chapter-map.csv` / `.json` | Each Vedclasses chapter (144) with its NCERT chapter code(s), the rule that linked them, and its scope. Short enough to review by hand. | `topic_evidence.py` |
| `evidence/evaluation.json` | Hit rates (first passage 0.961, top three 0.977, top six 0.984) on 128 labelled topics, with every miss. | `topic_evidence.py` |
| `evidence/report.md` | Totals by scope, confidence and subject. | `topic_evidence.py` |
| `corpus/chapters.json` | Per NCERT chapter: sections, passage counts by kind, back matter, coverage, untrusted labels. Contains no textbook text. | `ncert_corpus.py`, run 2026-12-06T06-18-08Z |
| `corpus/report.md` | Corpus totals and checks. | `ncert_corpus.py` |
| `audit/vedclasses-inventory.json` | The 1,126 Vedclasses topic nodes with counts, app node ids, existing mapping status and three sample questions each. Read by `topic_evidence.py` and `crosswalk-import.mts`. | Audit of 2026-12-05 |
| `audit/ncert-inventory.json` | 725 NCERT sections as metadata only: quality grade, PDF match and pages. Read by `ncert_corpus.py` (chapter titles) and `crosswalk-import.mts`. | Audit of 2026-12-05 |
| `audit/candidate-matches.json` | 3,506 lexical topic↔section candidates with scores. Read by `crosswalk-import.mts` and by the evaluation. | Audit of 2026-12-05 |
| `audit/content-quality-issues.json` | 992 issue rows across 423 stored textbook sections (`pcmb.textbooks`). | Audit of 2026-12-05 |
| `audit/audit-summary.md`, `audit/mapping-schema-analysis.md` | The audit's findings and the analysis of the mapping-collection schema. | Audit of 2026-12-05 |

## Not committed, and where to get it

| Data | Why it's not here | Where it is |
|---|---|---|
| `passages.jsonl` (4,681 passages, full NCERT text) | Textbook text is not redistributed. | `pcmb.ai_textbook_passages`, or rebuild it from the PDFs with `ncert_corpus.py`. |
| `questions.json` (question and solution text per topic, 28 MB) | Question-bank content, and large. | `topic_evidence.py` reads it again from `pcmb.questions`. |
| NCERT PDFs, extraction cache | Large and redistributable only from the source. | `ncert/manifest.json` beside the repo lists each PDF with its ncert.nic.in URL and SHA-256. |
| Generated explanations | They live in the database. | `pcmb.ai_topic_explanations` |
