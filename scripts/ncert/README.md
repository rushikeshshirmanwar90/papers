# NCERT grounding pipeline

These scripts build what the "Explain this topic" feature is grounded on: NCERT passages taken from the PDFs, each topic's evidence and fact sheet, and the explanations stored ahead of time. The full guide is in `docs/ai-learning/ncert-grounding.md`. The committed inputs and outputs are in `data/ncert-grounding/`.

Run everything from the `papers` folder. Local material that is never committed lives in the folder above `papers` by default, or in `NCERT_WORKSPACE`:

- the NCERT PDFs (`ncert/`)
- generated runs (`data/ncert/generated/`)
- reports
- backups

**After a content change, run these in order:**

```powershell
python -I scripts/ncert/ncert_corpus.py                                   # PDF passages (read-only)
python -I scripts/ncert/topic_evidence.py                                 # chapter map, evidence, fact sheets (reads pcmb.questions)
node node_modules/tsx/dist/cli.mjs scripts/ncert/passages-import.mts      # dry run; add --apply --confirm-db pcmb to write
node node_modules/tsx/dist/cli.mjs scripts/ncert/explain-batch.mts --resume latest   # pre-generate explanations (resumable)
```

| File | Role |
|---|---|
| `ncert_pdf_extract.py`, `ncert_glyphs.py` | PDF text with font repair and glyph decoding; headings and back matter. Used by `ncert_corpus.py`. |
| `ncert_corpus.py` | Passages: prose, worked examples, summaries, points to ponder, plus bold statements and numbered equations. |
| `topic_evidence.py` | Chapter map, then a BM25 search per topic, then ranked passages, confidence and a fact sheet; also the evaluation. |
| `passages-import.mts` | Writes `ai_textbook_passages` and the `topic-evidence` layer of `ai_syllabus_mappings`. |
| `crosswalk-import.mts`, `lib/ai-crosswalk.mts` | The crosswalk layer (fallback). |
| `ai-syllabus-crosswalk-ollama.mts`, `tests/` | The earlier local-model topic↔section judge (superseded). |
| `explain-batch.mts` | Pre-generates explanations into `ai_topic_explanations`. Has `--status`, `--resume latest`, `--limit` and `--modes`. |
| `verify-coverage.mts`, `explain-one.mts` | Read-only checks: the store serves without the model, coverage per topic, one live explanation. |

The write scripts write only their own records, and always back them up first. Each takes `--apply --confirm-db pcmb`.
