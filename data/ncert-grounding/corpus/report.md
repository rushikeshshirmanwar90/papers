# NCERT passage corpus

Generated 2026-12-06T06:19:40.743445+00:00 by `scripts/ncert_corpus.py` from the local chapter PDFs (read-only, no LLM).

| Measure | Value |
|---|---|
| Chapters | 106 |
| Passages | 4681 (example 949, front 164, points-to-ponder 60, prose 3181, summary 327) |
| Bold statements | 3528 |
| Numbered equations | 1270 (garble risk 576) |
| Unreadable glyphs in passages | 595 |
| Chapters needing OCR | 0 |

## Checks

- **Coverage** (passage text ÷ chapter body text before the exercises, furniture removed): below 0.85 in 0 chapter(s).
- **Sections without any passage:** 0 chapter(s).
- **No summary detected:** 1 chapter(s): keph107.
- **Section labels not to be trusted** (an uncertain boundary, or the next section's heading was not found): keph105 11 passage(s), sections missing [3], keph107 16 passage(s), sections missing [1, 3, 7], kech101 14 passage(s), sections missing [], kech106 11 passage(s), sections missing [], lech104 9 passage(s), sections missing [], lech202 7 passage(s), sections missing [2], lech203 5 passage(s), sections missing [], lech205 4 passage(s), sections missing [4], lebo101 6 passage(s), sections missing [], lebo102 8 passage(s), sections missing [3].

## Limits

- Equations are PDF text. Display maths (fractions, integrals, matrices) is flattened and scrambled; `garbleRisk` marks the likely cases. Formulas must be confirmed against another source (the question bank's LaTeX) before a student sees them.
- Figures and tables are not extracted; captions are dropped.
- Example boundaries end at the book's end marker, the next heading or example, or 450 words.
- Section labels come from the PDF's own numbered headings (PDF numbering, not the stored textbook numbering).
