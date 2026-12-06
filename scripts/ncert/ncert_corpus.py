"""NCERT passage corpus: every chapter PDF split into small, labelled passages for grounding AI explanations.

Stored textbook sections are often wrong (text under the wrong heading, stubs, numbering offsets), and a
Vedclasses topic rarely matches one NCERT heading. Explanations are therefore grounded on passages taken
straight from the PDFs: a topic's evidence is found by search over these passages, whatever heading they
sit under. Headings are kept as labels only.

Local, deterministic and read-only: reads ncert/manifest.json and the chapter PDFs it authorizes (via
ncert_pdf_extract, which repairs fonts and decodes glyphs, and its page-text cache), never the network or
MongoDB, and writes a new timestamped directory. No LLM is involved.

Usage (from the papers folder):
    python -I scripts/ncert/ncert_corpus.py [--only keph104,kebo108] [--out data/ncert/generated/corpus]

Output (<out>/<UTC timestamp>/, ignored by git: textbook text is never committed):
    passages.jsonl   one passage per line (see PASSAGE below)
    chapters.json    per chapter: title, sections, passage counts by kind, back matter, text-layer flags
    report.md        totals, coverage checks and limits

A passage is a run of one section's body text (target 120-220 words, cut at sentence ends), or one worked
example, or one summary / points-to-ponder block. Each carries:
    bold        statements the book prints in bold (laws, definitions, key terms), from the PDF fonts
    equations   numbered display equations ("(4.5)"), as PDF text; complex layout (fractions, integrals)
                comes out scrambled, so each has garbleRisk and must be checked against another source
    pages       PDF page range; offsets into the chapter's clean text stream (ncert_pdf_extract)
"""

import argparse
import json
import os
import re
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ncert_pdf_extract as X  # noqa: E402

sys.stdout.reconfigure(encoding="utf-8")

PAPERS = Path(__file__).resolve().parents[2]
# Local material that is never committed (NCERT PDFs, extraction cache, generated runs) lives beside the
# repository by default; NCERT_WORKSPACE points elsewhere. Committed inputs are under papers/data/ncert-grounding.
WORKSPACE = Path(os.environ.get("NCERT_WORKSPACE") or PAPERS.parent)
AUDIT = PAPERS / "data" / "ncert-grounding" / "audit" / "ncert-inventory.json"
TARGET_WORDS, MAX_WORDS, MIN_WORDS = 170, 230, 40
EXAMPLE_MAX_WORDS = 450

EQUATION = re.compile(r"\(\s*(\d{1,2})\s*\.\s*(\d{1,3})\s*([a-z]?)\s*\)\s*$")
EXAMPLE = re.compile(r"^\s*(?:example|illustration|problem)\s+(\d{1,2}(?:\.\d{1,2})?)\b", re.I)
FIGURE = re.compile(r"^\s*(fig\.?|figure|table)\s*\d", re.I)
BOLD_NOISE = re.compile(r"^\s*(fig\.?|figure|table|example|illustration|problem|answer|solution|ans\.?|note|activity|exercise|proof|\d+\s*chapter)\b", re.I)
BACK_KIND = [(re.compile(r"^\s*summary\b", re.I), "summary"), (re.compile(r"^\s*points to ponder\b", re.I), "points-to-ponder"),
             (re.compile(r"^\s*(miscellaneous exercises?|additional exercises|exercises)\b", re.I), "exercises")]
SENTENCE_END = re.compile(r"(?<=[.?!])\s+(?=[A-Z(“‘\"])")


def bold_font(font: str) -> bool:
    # Chemistry 12's margin headings use a display font (tango); they are headings, not statements.
    return bool(X.HEADING_FONT.search(font or "")) and not X.MARGIN_HEADING.search(font or "") and "italic" not in font.lower()


def join_lines(lines):
    """Running text from wrapped PDF lines: words split by a line-end hyphen are rejoined."""
    out = ""
    for text in lines:
        text = re.sub(r"\s+", " ", text).strip()
        if not text:
            continue
        if out.endswith("-") and text[:1].islower() and not out.endswith(" -"):
            out = out[:-1] + text
        else:
            out = f"{out} {text}" if out else text
    return out.strip()


def garble_risk(text: str) -> bool:
    """Display maths flattened by the PDF text layer: mostly one-character tokens ("d dk t= pF")."""
    tokens = re.findall(r"\S+", EQUATION.sub("", text))
    return len(tokens) >= 3 and sum(len(t) == 1 for t in tokens) / len(tokens) > 0.45


def segment_spans(chapter):
    """[(start, end, font, page)] for each text segment, at the offsets build_chapter gave the stream."""
    spans, offset = [], 0
    for p in chapter.pages:
        for text, font, *_ in p["segments"]:
            spans.append((offset, offset + len(text), font, p["page"]))
            offset += len(text)
        offset += 1
    return spans


def bold_runs(chapter, spans, excluded):
    """Statements printed in bold: adjacent bold segments merged, headings and labels left out."""
    runs, current = [], None
    for start, end, font, page in spans:
        text = chapter.clean[start:end]
        if not text.strip():
            continue
        if bold_font(font) and not any(a <= start < b for a, b in excluded):
            if current and start - current[1] <= 3:
                current[1] = end
            else:
                current = [start, end, page]
                runs.append(current)
        elif current:
            current = None
    out = []
    for start, end, page in runs:
        text = re.sub(r"\s+", " ", chapter.clean[start:end].replace("-\n", "")).strip(" ,;:")
        letters = sum(c.isalpha() for c in text)
        if letters < 4 or len(text) > 500 or BOLD_NOISE.match(text) or X.numbered(text) or re.fullmatch(r"[\d\s.()ivx]+", text):
            continue
        out.append({"text": text, "offset": start, "page": page})
    return out


def authorized_chapters(root: Path, manifest):
    for book in manifest["books"]:
        for entry in book.get("files", []):
            if entry["kind"] != "chapter" or not entry.get("local_paths"):
                continue
            pdf = root / entry["local_paths"][0]
            if not pdf.exists() or not str(entry.get("source_url", "")).startswith("https://ncert.nic.in/") or X.sha256(pdf.read_bytes()) != entry["sha256"]:
                print(f"skipped {entry['filename']}: missing, not from ncert.nic.in, or checksum mismatch", flush=True)
                continue
            yield book, entry, pdf


def chapter_titles():
    if not AUDIT.exists():
        return {}
    inventory = json.loads(AUDIT.read_text(encoding="utf-8"))
    titles = {}
    for s in inventory["sections"]:
        titles.setdefault(s["chapterCode"], {"title": s["chapter"], "bookId": s["bookId"], "standard": s["standard"], "subject": s["subject"]})
    return titles


def build_passages(book, entry, pdf, chapter, meta):
    lines, clean = chapter.lines, chapter.clean
    number = X.book_chapter_number(lines, chapter.body)
    headings = X.find_headings(lines, number, chapter.body) if number else []
    sections, back, unlocated = X.sections_from(headings, lines, len(clean), chapter.body)
    furniture = X.furniture_spans(lines, len(chapter.pages))
    heading_spans = [(h["offset"], h["end"]) for h in headings]

    # Back-matter blocks after the last section: summary, points to ponder, exercises (dropped).
    # Searched here rather than taken from sections_from's `back`, which misses shadowed labels.
    back_marks = []
    last_start = max((s["startOffset"] for s in sections), default=None)
    if last_start is not None:
        for line in lines:
            if line["offset"] <= last_start:
                continue
            for pattern, kind in BACK_KIND:
                # Display labels may be drawn several times for a shadow ("SummarySummary…" in lech*).
                if pattern.match(X.collapse_shadow(line["text"])) and ((line["font"] != chapter.body and X.HEADING_FONT.search(line["font"] or "")) or X.is_upper(line["text"]) or (back and line["offset"] == back["offset"])):
                    back_marks.append((line["offset"], line["end"], kind))
                    break
    label_spans = [(a, b) for a, b, _ in back_marks]

    spans = segment_spans(chapter)
    bold = bold_runs(chapter, spans, heading_spans + label_spans + furniture)
    font_at = {}
    for start, end, font, _ in spans:
        font_at[start] = font

    def place(offset):
        """(kind, section) of a stream offset: a section's body, a back-matter block, or front matter."""
        for a, b, kind in reversed(back_marks):
            if offset >= a:
                return kind, None
        for s in sections:
            if s["startOffset"] <= offset < s["endOffset"]:
                return "prose", s
        return "front", None

    subs = sorted((h for h in headings if h["level"] >= 2), key=lambda h: h["offset"])
    furniture_set = furniture
    passages, current = [], None

    def flush():
        nonlocal current
        if current and current["lines"]:
            text = join_lines(current["lines"])
            if sum(c.isalpha() for c in text) >= 20:
                passages.append({**current, "text": text})
        current = None

    def start(kind, section, sub, line):
        nonlocal current
        flush()
        current = {"kind": kind, "section": section, "subsection": sub if kind in ("prose", "example") else None, "lines": [], "start": line["offset"], "end": line["end"], "pages": [line["page"], line["page"]], "words": 0}

    sub_at = None
    for line in lines:
        text = clean[line["offset"]:line["end"]]
        if not text.strip() or any(a <= line["offset"] < b for a, b in furniture_set):
            continue
        heading = next((h for h in headings if h["offset"] <= line["offset"] < max(h["end"], h["offset"] + 1)), None)
        kind, section = place(line["offset"])
        if kind == "exercises":
            flush()
            continue
        if heading or any(a <= line["offset"] < b for a, b in label_spans):
            if heading and heading["level"] >= 2:
                sub_at = {"number": heading["number"], "title": heading["title"]}
            elif heading:
                sub_at = None
            flush()
            continue
        section_ref = {"number": section["number"], "title": section["title"]} if section else None
        if current and (current["section"] != section_ref or (current["kind"] in ("summary", "points-to-ponder", "front") and current["kind"] != kind)):
            flush()
            sub_at = sub_at if section_ref and sub_at and sub_at["number"].startswith(section_ref["number"] + ".") else None
        if current and current["subsection"] != sub_at and kind == "prose":
            flush()
        example = EXAMPLE.match(text)
        if example and kind in ("prose", "front"):
            start("example", section_ref, sub_at, line)
            current["example"] = example.group(1)
        elif current and current["kind"] == "example":
            ended = "wingding" in (line["font"] or "").lower() or current["words"] >= EXAMPLE_MAX_WORDS
            if ended:
                start("prose" if kind == "prose" else kind, section_ref, sub_at, line)
        elif current is None:
            start(kind, section_ref, sub_at, line)
        elif current["kind"] != "example" and current["words"] >= TARGET_WORDS and re.search(r"[.?!:][”’\"]?\s*$", current["lines"][-1] if current["lines"] else ""):
            start(current["kind"], section_ref, sub_at, line)
        elif current["kind"] != "example" and current["words"] >= MAX_WORDS:
            start(current["kind"], section_ref, sub_at, line)
        if FIGURE.match(text) and len(text) < 40:
            continue
        current["lines"].append(text)
        current["words"] += len(text.split())
        current["end"] = line["end"]
        current["pages"][1] = line["page"]
    flush()

    # Merge tiny prose passages into their predecessor in the same section and subsection.
    merged = []
    for p in passages:
        prev = merged[-1] if merged else None
        if prev and p["kind"] == prev["kind"] == "prose" and p["section"] == prev["section"] and p["subsection"] == prev["subsection"] and len(p["text"].split()) < MIN_WORDS:
            prev["text"] = f"{prev['text']} {p['text']}"
            prev["end"], prev["pages"][1] = p["end"], p["pages"][1]
        else:
            merged.append(p)

    equations = []
    for line in lines:
        text = clean[line["offset"]:line["end"]]
        m = EQUATION.search(text)
        if m and not any(a <= line["offset"] < b for a, b in furniture_set):
            equations.append({"number": f"{m.group(1)}.{m.group(2)}{m.group(3)}", "text": re.sub(r"\s+", " ", text).strip(), "offset": line["offset"], "page": line["page"], "garbleRisk": garble_risk(text)})

    # A section whose heading was not found runs into the one before it (lech205: 10.4 Vitamins text sits
    # under 10.3 Enzymes), so that label, like an uncertain boundary, is not to be trusted.
    located = {int(s["number"].split(".")[1]) for s in sections}
    missing = {int(u["number"].split(".")[1]) for u in unlocated} | ({i for i in range(1, max(located) + 1)} - located if located else set())
    uncertain = {s["number"] for s in sections if s["uncertainBoundary"]}
    reliable = lambda section: not section or (section["number"] not in uncertain and int(section["number"].split(".")[1]) + 1 not in missing)

    out = []
    counters = Counter()
    for p in merged:
        key = p["section"]["number"] if p["section"] else p["kind"]
        counters[key] += 1
        within = lambda item: p["start"] <= item["offset"] <= p["end"]
        out.append({
            "id": f"{pdf.stem}:{key}:{counters[key]}",
            "code": pdf.stem, "book": book["code"], "subject": book["subject"], "class": book["class"], "part": book["part"], "exams": book["exams"],
            "chapterNumber": number, "chapter": meta.get("title"), "bookId": meta.get("bookId"),
            "kind": p["kind"], "section": p["section"], "subsection": p["subsection"], "example": p.get("example"), "labelReliable": reliable(p["section"]),
            "pages": p["pages"], "offsets": [p["start"], p["end"]], "words": len(p["text"].split()),
            "unreadable": p["text"].count(X.UNREADABLE),
            "text": p["text"],
            "bold": [b["text"] for b in bold if within(b)],
            "equations": [{k: e[k] for k in ("number", "text", "garbleRisk")} for e in equations if within(e)],
        })
    body_chars = sum(len(clean[l["offset"]:l["end"]].strip()) for l in lines
                     if l["offset"] < (back_marks[-1][0] if back_marks and back_marks[-1][2] == "exercises" else len(clean))
                     and not any(a <= l["offset"] < b for a, b in furniture_set))
    summary = {
        "code": pdf.stem, "book": book["code"], "subject": book["subject"], "class": book["class"], "chapterNumber": number, "title": meta.get("title"),
        "bookId": meta.get("bookId"), "pages": len(chapter.pages), "sections": [{"number": s["number"], "title": s["title"], "uncertainBoundary": s["uncertainBoundary"]} for s in sections],
        "unlocatedSections": unlocated, "missingSectionNumbers": sorted(missing), "backMatter": [k for *_, k in back_marks],
        "unreliableLabels": sum(not p["labelReliable"] for p in out),
        "passages": dict(Counter(p["kind"] for p in out)), "sectionsWithoutPassages": sorted({s["number"] for s in sections} - {p["section"]["number"] for p in out if p["section"]}),
        "bold": len(bold), "equations": len(equations), "equationsGarbleRisk": sum(e["garbleRisk"] for e in equations),
        "coverage": round(sum(len(p["text"]) for p in out) / body_chars, 3) if body_chars else None,
        "unreadableGlyphs": sum(p["unreadable"] for p in out),
        "needsOcr": len([p for p in chapter.pages if len("".join(t for t, f, *_ in p["segments"]).strip()) < 40]) > 0.2 * len(chapter.pages),
    }
    return out, summary


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--ncert", default=str(WORKSPACE / "ncert"))
    parser.add_argument("--out", default=str(WORKSPACE / "data" / "ncert" / "generated" / "corpus"))
    parser.add_argument("--cache", default=str(WORKSPACE / "data" / "ncert" / "extraction-cache"))
    parser.add_argument("--only", default="", help="comma-separated chapter codes, e.g. keph104,kebo108")
    args = parser.parse_args()
    root, cache = Path(args.ncert), Path(args.cache)
    manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
    reference = json.loads((cache.parent / "glyph-reference.json").read_text(encoding="utf-8"))
    only = {c.strip() for c in args.only.split(",") if c.strip()}
    titles = chapter_titles()
    run = Path(args.out) / datetime.now(timezone.utc).strftime("%Y-%m-%dT%H-%M-%SZ")
    run.mkdir(parents=True, exist_ok=False)
    chapters, total = [], Counter()
    with (run / "passages.jsonl").open("w", encoding="utf-8") as out:
        for book, entry, pdf in authorized_chapters(root, manifest):
            if only and pdf.stem not in only:
                continue
            chapter, _ = X.extract_chapter(pdf, cache, reference)
            passages, summary = build_passages(book, entry, pdf, chapter, titles.get(pdf.stem, {}))
            for p in passages:
                out.write(json.dumps(p, ensure_ascii=False) + "\n")
            chapters.append(summary)
            total.update(summary["passages"])
            print(f"{pdf.stem}: {len(passages)} passages {summary['passages']}, coverage {summary['coverage']}, bold {summary['bold']}, equations {summary['equations']}"
                  + (f", sections without passages {summary['sectionsWithoutPassages']}" if summary["sectionsWithoutPassages"] else ""), flush=True)
    (run / "chapters.json").write_text(json.dumps({"generatedAt": datetime.now(timezone.utc).isoformat(), "chapters": chapters}, ensure_ascii=False, indent=1), encoding="utf-8")
    write_report(run, chapters, total)
    print(json.dumps({"run": str(run), "chapters": len(chapters), "passages": sum(total.values()), "byKind": dict(total)}))


def write_report(run: Path, chapters, total):
    low = [c for c in chapters if c["coverage"] is not None and c["coverage"] < 0.85]
    missing = [c for c in chapters if c["sectionsWithoutPassages"]]
    no_summary = [c["code"] for c in chapters if "summary" not in c["backMatter"]]
    lines = [
        "# NCERT passage corpus", "",
        f"Generated {datetime.now(timezone.utc).isoformat()} by `scripts/ncert_corpus.py` from the local chapter PDFs (read-only, no LLM).", "",
        "| Measure | Value |", "|---|---|",
        f"| Chapters | {len(chapters)} |",
        f"| Passages | {sum(total.values())} ({', '.join(f'{k} {v}' for k, v in sorted(total.items()))}) |",
        f"| Bold statements | {sum(c['bold'] for c in chapters)} |",
        f"| Numbered equations | {sum(c['equations'] for c in chapters)} (garble risk {sum(c['equationsGarbleRisk'] for c in chapters)}) |",
        f"| Unreadable glyphs in passages | {sum(c['unreadableGlyphs'] for c in chapters)} |",
        f"| Chapters needing OCR | {sum(c['needsOcr'] for c in chapters)} |", "",
        "## Checks", "",
        f"- **Coverage** (passage text ÷ chapter body text before the exercises, furniture removed): below 0.85 in {len(low)} chapter(s)"
        + (": " + ", ".join(f"{c['code']} {c['coverage']}" for c in low) if low else "") + ".",
        f"- **Sections without any passage:** {len(missing)} chapter(s)" + (": " + "; ".join(f"{c['code']} {c['sectionsWithoutPassages']}" for c in missing) if missing else "") + ".",
        f"- **No summary detected:** {len(no_summary)} chapter(s)" + (": " + ", ".join(no_summary) if no_summary else "") + ".",
        "- **Section labels not to be trusted** (an uncertain boundary, or the next section's heading was not found): "
        + (", ".join(f"{c['code']} {c['unreliableLabels']} passage(s), sections missing {c['missingSectionNumbers']}" for c in chapters if c["unreliableLabels"]) or "none") + ".", "",
        "## Limits", "",
        "- Equations are PDF text. Display maths (fractions, integrals, matrices) is flattened and scrambled; `garbleRisk` marks the likely cases. Formulas must be confirmed against another source (the question bank's LaTeX) before a student sees them.",
        "- Figures and tables are not extracted; captions are dropped.",
        "- Example boundaries end at the book's end marker, the next heading or example, or 450 words.",
        "- Section labels come from the PDF's own numbered headings (PDF numbering, not the stored textbook numbering).",
    ]
    (run / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
