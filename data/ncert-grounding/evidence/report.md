# Topic evidence

Generated 2026-12-06T06:54:37.314506+00:00 by `scripts/topic_evidence.py` (read-only; no LLM). Corpus: `D:\TuitionAI-Lab\data\ncert\generated\corpus\2026-12-06T06-18-08Z`.

## Topics

| Scope / confidence | Topics |
|---|---|
| deferred / deferred | 38 |
| in-syllabus / chapter-summary | 103 |
| in-syllabus / high | 567 |
| in-syllabus / low | 86 |
| in-syllabus / medium | 242 |
| out-of-syllabus / out-of-syllabus | 90 |

| Subject (in syllabus) | high | medium | low | chapter-summary | none |
|---|---|---|---|---|---|
| Biology | 231 | 34 | 18 | 32 | 0 |
| Chemistry | 112 | 37 | 8 | 20 | 0 |
| Mathematics | 68 | 60 | 32 | 21 | 0 |
| Physics | 156 | 111 | 28 | 30 | 0 |

- **high:** every topic-name word is in the top three passages and the best passage scores ≥ 8. **medium:** at least half the words, score ≥ 4. **low:** weaker. **chapter-summary:** a Mix Examples topic, given the chapter's summary and points to ponder. **none:** no NCERT chapter linked, or no passage scored.
- In-syllabus Vedclasses chapters with no NCERT chapter linked: 0.

## Evaluation

Against the audit's exact-name sections whose stored text is clean (grade ok): 128 topics. The expected section is among the found passages: first passage 0.961, top three 0.977, top six 0.984.

This measures finding the *named* section. A miss is not necessarily wrong: a topic can be taught better by another section (see `evaluation.json` → misses).

## Limits

- Keyword search, not semantic: synonyms are found only through the words the topic's questions and solutions share with the book.
- Questions per topic: up to 40, in _id order; numeric problems carry few words, so Mathematics and Physics queries lean on the topic name.
- Deferred chapters (in the exams, not in the current NCERT books) and out-of-syllabus topics get no passages here.
