"""NCERT chapter-PDF inventory and section extraction, for the textbook reconciliation audit (Phase A).

Local, deterministic and read-only: reads ncert/manifest.json and the PDFs it lists (never the
network, never MongoDB) and writes one JSON file. No LLM is involved at any step.

Usage (from the folder that holds ncert/, beside papers):
    python -I papers/scripts/ncert/ncert_pdf_extract.py ncert reports/ncert-reconcile/<run>/pdf-extraction.json [cache-dir]

Authorization: a PDF is processed only when it is a chapter PDF listed in the manifest, its source
is ncert.nic.in, and its bytes match the manifest SHA-256. Anything else is inventoried and skipped.

Text is extracted with pypdf, the library whose output the stored textbook sections reproduce
(control characters and private-use glyphs included), so stored text can be located in it exactly.
Per page the text is the concatenation of pypdf's visitor segments, which is identical to
page.extract_text(); the visitor also gives each segment's font, which is used for:
  * headings: numbered lines set in a bold/demi/display font (the page-1 contents sidebar is not);
  * the font-encoding shift: some embedded fonts map glyphs 29 code points below the real
    character ("WKH" for "the"). Such a font is detected by the English function words its decoded
    text yields, and its characters are decoded one-for-one, so decoded offsets equal raw offsets.
"""

import hashlib
import json
import re
import shutil
import subprocess
import sys
from collections import Counter, namedtuple
from pathlib import Path

import pypdf

# Run with python -I, which leaves the script's folder off sys.path; ncert_glyphs lives beside it.
sys.path.insert(0, str(Path(__file__).resolve().parent))
import ncert_glyphs  # noqa: E402

sys.stdout.reconfigure(encoding="utf-8")
# Pages with large vector figures exceed pypdf's default limits (2M content-stream tokens, 75 MB
# decompressed stream). The defaults are kept for the first attempt so such pages can be reported;
# the retry uses larger ones.
DEFAULT_LIMITS = {k: getattr(pypdf.get_configuration(), k) for k in ("stream_parsing_work_maximum_count", "zlib_maximum_output_length")}
RAISED_LIMITS = {"stream_parsing_work_maximum_count": 60_000_000, "zlib_maximum_output_length": 400_000_000}

SHIFT = 29
SHIFTED_MIN_HITS = 10
FUNCTION_WORDS = {"the", "and", "for", "are", "that", "with", "which", "this", "from", "have", "these", "such", "also", "when", "into", "their", "can", "its", "was", "were", "been", "has", "other", "between"}
HEADING_FONT = re.compile(r"bold|demi|black|heavy|semibold|tango|medium", re.I)
NUMBERED = re.compile(r"^\s*(\d{1,2})\.(\d{1,2})(?:\.(\d{1,2}))?(?!\d)\.?\s*(?=[A-Za-z(])(.*)$")
BACK_MATTER = re.compile(r"^\s*(summary|miscellaneous exercises?|points to ponder|additional exercises|exercises)\b", re.I)
REPRINT = re.compile(r"Reprint\s+(\d{4}-\d{2})")
INDD = re.compile(r"([\w .-]+\.indd)\s+\d+\s+(\d{1,2}/\d{1,2}/\d{4})")


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def decode_shifted(text: str) -> str:
    # Spaces and newlines are inserted by pypdf, not glyphs, so they are never shifted. Correctly
    # mapped glyphs of the same font (lower case, ≥ 0x5E) cannot be shift output and stay as they are.
    return "".join(chr(ord(c) + SHIFT) if 0x03 <= ord(c) <= 0x5D and c not in " \n" else c for c in text)


# Adobe Symbol encoding (Adobe's symbol.txt), code → Unicode. Symbol fonts without a usable ToUnicode
# map surface in pypdf output as U+F020–U+F0FF (0xF000 + the Symbol code), which this table resolves
# exactly. Codes Adobe maps only to private-use glyphs (radical/arrow extenders, 0x60 0xBD 0xBE) are absent.
SYMBOL = {
    0x20: " ", 0x21: "!", 0x22: "∀", 0x23: "#", 0x24: "∃", 0x25: "%", 0x26: "&", 0x27: "∋", 0x28: "(", 0x29: ")", 0x2A: "∗", 0x2B: "+", 0x2C: ",",
    0x2D: "−", 0x2E: ".", 0x2F: "/", **{0x30 + i: str(i) for i in range(10)}, 0x3A: ":", 0x3B: ";", 0x3C: "<", 0x3D: "=", 0x3E: ">", 0x3F: "?",
    0x40: "≅", 0x41: "Α", 0x42: "Β", 0x43: "Χ", 0x44: "Δ", 0x45: "Ε", 0x46: "Φ", 0x47: "Γ", 0x48: "Η", 0x49: "Ι", 0x4A: "ϑ", 0x4B: "Κ", 0x4C: "Λ",
    0x4D: "Μ", 0x4E: "Ν", 0x4F: "Ο", 0x50: "Π", 0x51: "Θ", 0x52: "Ρ", 0x53: "Σ", 0x54: "Τ", 0x55: "Υ", 0x56: "ς", 0x57: "Ω", 0x58: "Ξ", 0x59: "Ψ",
    0x5A: "Ζ", 0x5B: "[", 0x5C: "∴", 0x5D: "]", 0x5E: "⊥", 0x5F: "_", 0x61: "α", 0x62: "β", 0x63: "χ", 0x64: "δ", 0x65: "ε", 0x66: "φ", 0x67: "γ",
    0x68: "η", 0x69: "ι", 0x6A: "ϕ", 0x6B: "κ", 0x6C: "λ", 0x6D: "μ", 0x6E: "ν", 0x6F: "ο", 0x70: "π", 0x71: "θ", 0x72: "ρ", 0x73: "σ", 0x74: "τ",
    0x75: "υ", 0x76: "ϖ", 0x77: "ω", 0x78: "ξ", 0x79: "ψ", 0x7A: "ζ", 0x7B: "{", 0x7C: "|", 0x7D: "}", 0x7E: "∼",
    0xA0: "€", 0xA1: "ϒ", 0xA2: "′", 0xA3: "≤", 0xA4: "⁄", 0xA5: "∞", 0xA6: "ƒ", 0xA7: "♣", 0xA8: "♦", 0xA9: "♥", 0xAA: "♠", 0xAB: "↔", 0xAC: "←",
    0xAD: "↑", 0xAE: "→", 0xAF: "↓", 0xB0: "°", 0xB1: "±", 0xB2: "″", 0xB3: "≥", 0xB4: "×", 0xB5: "∝", 0xB6: "∂", 0xB7: "•", 0xB8: "÷", 0xB9: "≠",
    0xBA: "≡", 0xBB: "≈", 0xBC: "…", 0xBF: "↵", 0xC0: "ℵ", 0xC1: "ℑ", 0xC2: "ℜ", 0xC3: "℘", 0xC4: "⊗", 0xC5: "⊕", 0xC6: "∅", 0xC7: "∩", 0xC8: "∪",
    0xC9: "⊃", 0xCA: "⊇", 0xCB: "⊄", 0xCC: "⊂", 0xCD: "⊆", 0xCE: "∈", 0xCF: "∉", 0xD0: "∠", 0xD1: "∇", 0xD2: "®", 0xD3: "©", 0xD4: "™", 0xD5: "∏",
    0xD6: "√", 0xD7: "⋅", 0xD8: "¬", 0xD9: "∧", 0xDA: "∨", 0xDB: "⇔", 0xDC: "⇐", 0xDD: "⇑", 0xDE: "⇒", 0xDF: "⇓", 0xE0: "◊", 0xE1: "〈", 0xE2: "®",
    0xE3: "©", 0xE4: "™", 0xE5: "∑", 0xE6: "⎛", 0xE7: "⎜", 0xE8: "⎝", 0xE9: "⎡", 0xEA: "⎢", 0xEB: "⎣", 0xEC: "⎧", 0xED: "⎨", 0xEE: "⎩", 0xEF: "⎪",
    0xF1: "〉", 0xF2: "∫", 0xF3: "⌠", 0xF4: "⎮", 0xF5: "⌡", 0xF6: "⎞", 0xF7: "⎟", 0xF8: "⎠", 0xF9: "⎤", 0xFA: "⎥", 0xFB: "⎦", 0xFC: "⎫", 0xFD: "⎬", 0xFE: "⎭",
}
# Adobe Glyph List corporate-use code points (U+F8E5-U+F8FE): bracket, brace and integral pieces of
# matrices and determinants, and sans-serif marks. Each has an exact Unicode equivalent; the radical and
# vertical-arrow extenders (U+F8E5, U+F8E6) have none and stay unreadable.
CORPORATE_USE = {0xF8E7: "⎯", 0xF8E8: "®", 0xF8E9: "©", 0xF8EA: "™", 0xF8EB: "⎛", 0xF8EC: "⎜", 0xF8ED: "⎝", 0xF8EE: "⎡", 0xF8EF: "⎢",
                 0xF8F0: "⎣", 0xF8F1: "⎧", 0xF8F2: "⎨", 0xF8F3: "⎩", 0xF8F4: "⎪", 0xF8F5: "⎮", 0xF8F6: "⎞", 0xF8F7: "⎟", 0xF8F8: "⎠",
                 0xF8F9: "⎤", 0xF8FA: "⎥", 0xF8FB: "⎦", 0xF8FC: "⎫", 0xF8FD: "⎬", 0xF8FE: "⎭"}
UNREADABLE = chr(0xFFFD)
UNMAPPED = re.compile(f"[{chr(0xE000)}-{chr(0xF8FF)}{chr(0)}-{chr(8)}{chr(0x0B)}-{chr(0x1F)}]")
# The -29 font shift turns "(" ")" "," "-" "." into control codes 0x0B 0x0C 0x0F 0x10 0x11. Prose always
# has punctuation, so a section containing these comes from a font whose mapping is broken (kech104,
# kech201-203). Other isolated control codes (a math glyph, a carriage return) are not counted.
SHIFTED_PUNCTUATION = re.compile(f"[{chr(0x0B)}{chr(0x0C)}{chr(0x0F)}{chr(0x10)}{chr(0x11)}]")


def pua_ascii(text: str) -> str:
    """Text fonts that store characters as U+F000 + the WinAnsi byte (a symbolic TrueType cmap)."""
    out = []
    for c in text:
        code = ord(c)
        if 0xF020 <= code <= 0xF0FF:
            out.append(bytes([code - 0xF000]).decode("cp1252", errors="replace"))
        else:
            out.append(c)
    return "".join(out)


def clean_text(text: str, font: str, stats: dict, pua_text_fonts=frozenset()) -> str:
    """One-for-one cleaned text. Exact mappings only: Symbol-font private-use codes through the Adobe
    Symbol encoding, Adobe corporate-use bracket pieces, and U+F000+byte text in fonts shown to store
    their text that way (pua_text_fonts). Every other glyph without a Unicode mapping (private use,
    control codes) becomes U+FFFD, which the app's validator recognises and passage selection drops."""
    name = font.split("+")[-1]
    symbol = "symbol" in name.lower()
    entry = stats.setdefault(name, {"symbolMapped": 0, "puaTextMapped": 0, "bracketPiecesMapped": 0, "unreadable": 0, "chars": 0})
    entry["chars"] += len(text)
    out = []
    for c in text:
        code = ord(c)
        if symbol and 0xF020 <= code <= 0xF0FF and (code - 0xF000) in SYMBOL:
            out.append(SYMBOL[code - 0xF000])
            entry["symbolMapped"] += 1
        elif font in pua_text_fonts and 0xF020 <= code <= 0xF0FF:
            out.append(pua_ascii(c))
            entry["puaTextMapped"] += 1
        elif code in CORPORATE_USE:
            out.append(CORPORATE_USE[code])
            entry["bracketPiecesMapped"] += 1
        elif UNMAPPED.match(c):
            out.append(UNREADABLE if c != chr(13) else " ")
            entry["unreadable"] += 1
        else:
            out.append(c)
    return "".join(out)


def word_hits(text: str) -> int:
    """Correctly encoded function words ("the", "and"), case as printed in running text."""
    return sum(1 for w in re.findall(r"(?<![A-Za-z])[a-z]{3,}(?![A-Za-z])", text) if w in FUNCTION_WORDS)


def shifted_hits(text: str) -> int:
    """Function words in shifted form ("WKH", "DQG", or "tKH" after an unshifted drop cap), as the app's
    hasScrambledFontEncoding counts them. Decoded text cannot be scored instead: lower-case letters
    are left as they are by decoding, so it always scores at least as high as the raw text."""
    hits = 0
    for cap, rest in re.findall(r"(?<![A-Za-z0-9])([a-z]?)([A-Z]{2,})(?![A-Za-z0-9])", text):
        word = (chr(ord(cap) - SHIFT) if cap else "") + rest
        if len(word) >= 3 and decode_shifted(word) in FUNCTION_WORDS:
            hits += 1
    return hits


def is_upper(text: str) -> bool:
    letters = [c for c in text if c.isalpha()]
    return len(letters) >= 3 and sum(c.isupper() for c in letters) / len(letters) >= 0.8


def collapse_shadow(text: str) -> str:
    # Display headings are drawn several times for a shadow effect: "1.11.11.1 Types ofTypes of".
    # The repeated unit is the shortest number that repeats up to the title ("4.1" in "4.14.14.1 Position").
    text = re.sub(r"^\s*(\d{1,2}\.\d{1,2}?(?:\.\d{1,2}?)?)\1+(?=\s|[A-Za-z]|$)", r"\1", text)
    return re.sub(r"(.{3,}?)(?:\s*\1)+(?=\s|$|[^A-Za-z])", r"\1", text.strip())


def numbered(text: str):
    """A numbered heading line ("3.2 Matrix"), shadow repeats collapsed; the title needs three letters."""
    match = NUMBERED.match(collapse_shadow(text))
    return match if match and sum(c.isalpha() for c in match.group(4)) >= 3 else None


def page_segments(page):
    """[(text, font, y)] for one page, identical in concatenation to page.extract_text(). y is the
    segment's baseline height on the page (text matrix through the CTM), kept for layout diagnostics."""
    segments = []

    def visit(text, cm, tm, font, _size):
        y = tm[4] * cm[1] + tm[5] * cm[3] + cm[5] if cm and tm else None
        segments.append((text, str(font.get("/BaseFont", "")) if font else "", round(y, 1) if y is not None else None))

    page.extract_text(visitor_text=visit)
    return segments


def poppler_page(path: Path, number: int, fallback: list):
    """Text of one page from poppler's pdftotext, for the few pages pypdf cannot read even with raised
    limits. It has no font information, so only upper-case headings are detected on such pages."""
    tool = shutil.which("pdftotext")
    if not tool:
        return []
    try:
        text = subprocess.run([tool, "-f", str(number), "-l", str(number), "-enc", "UTF-8", str(path), "-"], capture_output=True, timeout=300, check=True).stdout.decode("utf-8")
    except (subprocess.SubprocessError, OSError):
        return []
    fallback.append(number)
    return [(text.replace("\f", ""), "", None)] if text.strip() else []


def page_images(page) -> int:
    try:
        xobjects = page.get("/Resources", {}).get("/XObject", {})
        return sum(1 for x in xobjects.values() if x.get_object().get("/Subtype") == "/Image")
    except Exception:  # an unreadable resource dictionary only loses the image count
        return 0


Chapter = namedtuple("Chapter", "reader pages heavy failed fallback shifted font_evidence raw decoded clean lines page_starts body glyph_fonts")


def extract_chapter(path: Path, cache_dir: Path | None = None, glyph_reference: dict | None = None):
    reader = pypdf.PdfReader(str(path))
    # Fonts with an incomplete ToUnicode map are repaired in memory before any text is read.
    font_repairs = ncert_glyphs.repair_reader(reader, glyph_reference) if glyph_reference else []
    fixed = "-fontfix1" if any(r["patched"] for r in font_repairs) else ""
    # Page segments are the slow part (a few figure-heavy pages take minutes); they are cached by the
    # PDF's SHA-256 and the pypdf version, so a cache entry can never describe a different file.
    cache = cache_dir / f"{path.stem}-{sha256(path.read_bytes())[:16]}-pypdf{pypdf.__version__}-v2{fixed}.json" if cache_dir else None
    if cache and cache.exists():
        saved = json.loads(cache.read_text(encoding="utf-8"))
        pages, heavy, failed, fallback = saved["pages"], saved["heavy"], saved["failed"], saved["fallback"]
        for p in pages:
            p["segments"] = [tuple(s) for s in p["segments"]]
    else:
        pages, heavy, failed, fallback = read_pages(path, reader)
        if cache:
            cache.parent.mkdir(parents=True, exist_ok=True)
            cache.write_text(json.dumps({"pages": pages, "heavy": heavy, "failed": failed, "fallback": fallback}, ensure_ascii=False), encoding="utf-8")
    return build_chapter(reader, pages, heavy, failed, fallback), font_repairs


def read_pages(path: Path, reader):
    pages, heavy, failed, fallback = [], [], [], []
    for number, page in enumerate(reader.pages, start=1):
        segments = None
        try:
            segments = page_segments(page)
        except pypdf.errors.LimitReachedError:
            heavy.append(number)
            pypdf.overwrite_configuration(**RAISED_LIMITS)
            try:
                segments = page_segments(page)
            except pypdf.errors.PyPdfError:
                pass
            finally:
                pypdf.overwrite_configuration(**DEFAULT_LIMITS)
        except pypdf.errors.PyPdfError:
            pass
        if segments is None:
            segments = poppler_page(path, number, fallback)
            if not segments:
                failed.append(number)
        pages.append({"page": number, "segments": segments, "images": page_images(page)})
    return pages, heavy, failed, fallback


def build_chapter(reader, pages, heavy, failed, fallback):
    # Fonts whose decoded text reads as English and whose raw text does not.
    raw_by_font, total_by_font = Counter(), Counter()
    decoded_by_font = Counter()
    for p in pages:
        for text, font, *_ in p["segments"]:
            raw_by_font[font] += word_hits(text)
            decoded_by_font[font] += shifted_hits(text)
            total_by_font[font] += len(text)
    # A shifted font prints its running text mostly in shifted form: many shifted function words,
    # more than the correctly encoded ones it also contains.
    shifted = sorted(f for f in total_by_font if decoded_by_font[f] >= SHIFTED_MIN_HITS and decoded_by_font[f] > raw_by_font[f])
    font_evidence = {f.split("+")[-1]: {"shiftedWords": decoded_by_font[f], "plainWords": raw_by_font[f]} for f in total_by_font if decoded_by_font[f]}

    # Text fonts that store characters as U+F000 + byte: decoding them yields English function words.
    pua_gain = Counter()
    for p in pages:
        for text, font, *_ in p["segments"]:
            if "symbol" not in font.lower() and any(0xF020 <= ord(c) <= 0xF0FF for c in text):
                pua_gain[font] += word_hits(pua_ascii(text)) - word_hits(text)
    confirmed = {f for f, n in pua_gain.items() if n >= SHIFTED_MIN_HITS}
    # Italic/bold variants of a confirmed family carry too little running text to confirm on their own.
    family = lambda f: re.split(r"[,-]", f.split("+")[-1])[0]
    pua_text_fonts = frozenset(f for f in pua_gain if f in confirmed or any(family(f) == family(c) for c in confirmed))

    # One chapter stream with page offsets; decoded and clean text are char-for-char aligned with raw text.
    raw_parts, decoded_parts, clean_parts, lines, page_starts = [], [], [], [], []
    glyph_fonts = {}
    offset = 0
    for p in pages:
        page_starts.append(offset)
        line_text, line_fonts, line_start, line_y = [], Counter(), offset, None
        for text, font, y in p["segments"]:
            decoded = decode_shifted(text) if font in shifted else text
            raw_parts.append(text)
            decoded_parts.append(decoded)
            clean_parts.append(clean_text(text, font, glyph_fonts, pua_text_fonts))
            for i, part in enumerate(decoded.split("\n")):
                if i:
                    lines.append({"text": "".join(line_text), "font": line_fonts.most_common(1)[0][0] if line_fonts else "", "page": p["page"], "offset": line_start, "y": line_y})
                    line_text, line_fonts, line_y = [], Counter(), None
                    line_start = offset + len("\n".join(decoded.split("\n")[:i])) + 1
                line_text.append(part)
                if part.strip():
                    line_fonts[font] += len(part.strip())
                    line_y = y if line_y is None else line_y
            offset += len(text)
        lines.append({"text": "".join(line_text), "font": line_fonts.most_common(1)[0][0] if line_fonts else "", "page": p["page"], "offset": line_start, "y": line_y})
        raw_parts.append("\n")
        decoded_parts.append("\n")
        clean_parts.append("\n")
        offset += 1
    raw = "".join(raw_parts)
    decoded = "".join(decoded_parts)
    clean = "".join(clean_parts)
    assert len(raw) == len(decoded) == len(clean)
    for line in lines:
        line["end"] = line["offset"] + len(line["text"])

    body_font = Counter()
    for line in lines:
        body_font[line["font"]] += len(line["text"])
    body = body_font.most_common(1)[0][0] if body_font else ""
    return Chapter(reader, pages, heavy, failed, fallback, shifted, font_evidence, raw, decoded, clean, lines, page_starts, body, glyph_fonts)


def is_heading_line(line, match, body_font: str) -> bool:
    return bool(line["font"] != body_font and HEADING_FONT.search(line["font"] or "")) or is_upper(match.group(4))


def book_chapter_number(lines, body_font: str):
    """The chapter's number in the book, read from its own headings. The manifest's chapter_number
    is the file's position within its part (keph201 is Physics chapter 8), not the book chapter."""
    counts = Counter()
    for line in lines:
        match = numbered(line["text"])
        if match and is_heading_line(line, match, body_font):
            counts[int(match.group(1))] += 1
    return counts.most_common(1)[0][0] if counts else None


def find_headings(lines, chapter_number: int, body_font: str):
    headings = []
    for index, line in enumerate(lines):
        match = numbered(line["text"])
        if not match or int(match.group(1)) != chapter_number or not is_heading_line(line, match, body_font):
            continue
        title = match.group(4)
        end = line["offset"] + len(line["text"])
        # Long headings wrap onto following short lines in the same font.
        for follow in lines[index + 1:index + 3]:
            if follow["font"] != line["font"] or numbered(follow["text"]) or len(title) > 120 or not follow["text"].strip() or len(follow["text"].strip()) > 45:
                break
            title = f"{title} {follow['text'].strip()}"
            end = follow["offset"] + len(follow["text"])
        number = ".".join(g for g in match.groups()[:3] if g)
        headings.append({"number": number, "level": number.count("."), "title": re.sub(r"\s+", " ", collapse_shadow(title)).strip(),
                         "page": line["page"], "offset": line["offset"], "end": end, "font": line["font"].split("+")[-1], "y": line.get("y")})
    # Keep the first occurrence of each number. Stream order is not required: margin headings in the
    # two-column books come out of order ("10.3.1 … 10.4 Vitamins … 10.3 Enzymes" in lech205);
    # sections_from() orders sections by number and checks each start against its predecessor.
    kept, seen = [], set()
    for h in headings:
        if h["number"] not in seen:
            seen.add(h["number"])
            kept.append(h)
    return kept


def sections_from(headings, lines, stream_length: int, body_font: str):
    """Top-level sections in number order. A section starts at its heading or its first subsection,
    whichever comes first in the stream, unless that point lies inside the previous section (a margin
    heading placed out of order); then it starts at its first subsection after the previous section.
    Without such a subsection its start is unknown and the boundary is marked uncertain. A section
    whose own heading was not detected but whose subsections were is inferred from them."""
    top = {}
    for h in headings:
        number = ".".join(h["number"].split(".")[:2])
        entry = top.setdefault(number, {"number": number, "title": "", "inferred": True, "heading": None, "subs": []})
        if h["level"] == 1:
            entry.update(title=h["title"], inferred=False, heading=h)
        else:
            entry["subs"].append(h)
    ordered = sorted(top.values(), key=lambda e: int(e["number"].split(".")[1]))
    floor = -1  # the last offset that certainly belongs to an earlier section
    for e in ordered:
        marks = sorted(([e["heading"]] if e["heading"] else []) + e["subs"], key=lambda h: h["offset"])
        after = [h for h in marks if h["offset"] > floor]
        e["start"], e["uncertain"] = (after[0], after[0] is not marks[0]) if after else (None, True)
        if after:
            floor = max(h["offset"] for h in after)
    located = [e for e in ordered if e["start"]]
    back = None
    if located:
        last = max(e["start"]["offset"] for e in located)
        for line in lines:
            if line["offset"] <= last or not BACK_MATTER.match(line["text"]):
                continue
            if (line["font"] != body_font and HEADING_FONT.search(line["font"] or "")) or is_upper(line["text"]):
                back = {"label": line["text"].strip()[:60], "page": line["page"], "offset": line["offset"]}
                break
    sections = []
    for i, e in enumerate(located):
        end = located[i + 1]["start"]["offset"] if i + 1 < len(located) else (back["offset"] if back else stream_length)
        sections.append({"number": e["number"], "title": e["title"], "inferred": e["inferred"], "uncertainBoundary": e["uncertain"],
                         "marginHeading": bool(e["heading"] and MARGIN_HEADING.search(e["heading"].get("font") or "")),
                         "startOffset": e["start"]["offset"], "endOffset": max(end, e["start"]["offset"]), "startPage": e["start"]["page"],
                         "headingSpan": [e["heading"]["offset"], e["heading"].get("end", e["heading"]["offset"])] if e["heading"] else None,
                         "subsections": [h["number"] for h in e["subs"]]})
    unlocated = [{"number": e["number"], "title": e["title"]} for e in ordered if not e["start"]]
    return sections, back, unlocated


# Chemistry 12 sets section headings in the margin in a display font. The text stream places such a
# heading wherever it was drawn, which can be a paragraph away from the text it heads, so sections
# under margin headings are flagged and their cuts are checked before any text is replaced.
MARGIN_HEADING = re.compile(r"tango", re.I)


def furniture_spans(lines, page_count: int):
    """Page furniture, not textbook content: footer lines set in Arial/Helvetica (reprint notice,
    InDesign stamp), bare page numbers, and running heads, i.e. lines at the top or bottom of a page
    that repeat (digits ignored) on at least 30% of the chapter's pages."""
    by_page = {}
    for line in lines:
        if line["text"].strip():
            by_page.setdefault(line["page"], []).append(line)
    edges = [l for ls in by_page.values() for l in ls[:4] + ls[-3:]]
    key = lambda l: re.sub(r"\d+", "#", re.sub(r"\s+", " ", l["text"].strip().lower()))
    pages_of = {}
    for l in edges:
        pages_of.setdefault(key(l), set()).add(l["page"])
    repeated = {k for k, ps in pages_of.items() if len(ps) >= max(3, 0.3 * page_count) and len(k) <= 80}
    spans = set()
    for l in lines:
        font = l["font"]
        if "Arial" in font or "Helvetica" in font:
            spans.add((l["offset"], l["end"]))
    for l in edges:
        if key(l) in repeated or re.fullmatch(r"\s*\d{1,3}\s*", l["text"]):
            spans.add((l["offset"], l["end"]))
    # The chapter contents box on the opening pages: a run of three or more lines that are section
    # numbers or back-matter labels ("3.2 Scalars and vectors", "Summary", "Points to ponder").
    entry = lambda l: bool(re.match(r"^\s*(\d{1,2}\.\d{1,2}\s+\S|summary\b|points to ponder\b|exercises\b|additional exercises\b)", l["text"], re.I))
    opening = [l for l in lines if l["page"] <= 2 and l["text"].strip()]
    run = []
    for l in opening + [None]:
        if l is not None and entry(l) and not HEADING_FONT.search(l["font"] or ""):
            run.append(l)
            continue
        if len(run) >= 3:
            spans.update((r["offset"], r["end"]) for r in run)
        run = []
    return sorted(spans)


def section_candidate(clean: str, section, furniture, heading_spans=()):
    """The section's body as replacement text: the clean stream between its boundaries, without page
    furniture and without section heading lines (its own, written by the caller, and any margin heading
    of a neighbour that the stream placed inside it). Display headings drawn several times for a shadow
    effect are collapsed when a line repeats a unit three or more times."""
    start, end = section["startOffset"], section["endOffset"]
    cut = [(a, b) for a, b in furniture if a < end and b > start]
    own = tuple(section["headingSpan"]) if section["headingSpan"] else None
    cut += [tuple(h) for h in {tuple(h) for h in heading_spans} | ({own} if own else set()) if h[0] < end and h[1] > start]
    pieces, at = [], start
    for a, b in sorted(cut):
        a, b = max(a, start), min(b, end)
        if a > at:
            pieces.append(clean[at:a])
        at = max(at, b)
    pieces.append(clean[at:end])
    shadows = 0
    out_lines = []
    for line in "".join(pieces).split("\n"):
        collapsed = re.sub(r"(.{3,}?)(?:\s*\1){2,}", r"\1", line)
        shadows += collapsed != line
        out_lines.append(collapsed.rstrip())
    body = re.sub(r"\n{3,}", "\n\n", "\n".join(out_lines)).strip()
    return body, {"furnitureLinesRemoved": sum(1 for a, b in furniture if a < end and b > start), "shadowLinesCollapsed": shadows,
                  "unreadableGlyphs": body.count(UNREADABLE), "chars": len(body)}


def page_of(offset: int, page_starts) -> int:
    lo, hi = 0, len(page_starts) - 1
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if page_starts[mid] <= offset:
            lo = mid
        else:
            hi = mid - 1
    return lo + 1


def text_metadata(reader):
    try:
        info = reader.metadata or {}
        return {k.strip("/"): str(v) for k, v in info.items() if k in ("/Title", "/Producer", "/Creator", "/CreationDate", "/ModDate")}
    except Exception:
        return {}


def prelims_edition(path: Path):
    """Edition/reprint lines from a book's front matter (ps.pdf), when present."""
    if not path.exists():
        return None
    try:
        reader = pypdf.PdfReader(str(path))
        text = "\n".join((reader.pages[i].extract_text() or "") for i in range(min(4, len(reader.pages))))
    except pypdf.errors.PyPdfError:
        return None
    found = re.findall(r"((?:First|Revised|Second|Third|Reprinted|Reprint)\s+(?:Edition|Revised Edition)?[^\n]{0,60})", text)
    return [re.sub(r"\s+", " ", f).strip() for f in found][:8] or None


def main(ncert_root: str, output: str, cache: str | None = None) -> None:
    root = Path(ncert_root)
    # Local cache of page text, outside any repository: <workspace>/data/ncert/extraction-cache.
    cache_dir = Path(cache) if cache else root.resolve().parent / "data" / "ncert" / "extraction-cache"
    manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
    # Glyph outlines of correctly mapped fonts across the authorized chapters (ncert_glyphs.py).
    authorized = sorted({root / f["local_paths"][0] for b in manifest["books"] for f in b.get("files", [])
                         if f.get("kind") == "chapter" and f.get("local_paths") and (root / f["local_paths"][0]).exists()
                         and sha256((root / f["local_paths"][0]).read_bytes()) == f["sha256"]})
    reference_file = cache_dir.parent / "glyph-reference.json"
    if reference_file.exists():
        glyph_reference = json.loads(reference_file.read_text(encoding="utf-8"))
    else:
        glyph_reference = ncert_glyphs.build_reference(authorized)
        reference_file.parent.mkdir(parents=True, exist_ok=True)
        reference_file.write_text(json.dumps(glyph_reference), encoding="utf-8")
    listed = set()
    inventory, chapters, books = [], [], []
    for book in manifest["books"]:
        files = book.get("files", [])
        ps = next((f for f in files if f["filename"].endswith("ps.pdf")), None)
        books.append({"code": book["code"], "class": book["class"], "subject": book["subject"], "part": book["part"], "exams": book["exams"],
                      "status": book.get("status"), "archive": book.get("archive_url"), "language": manifest.get("language"),
                      "prelimsEdition": prelims_edition(root / ps["local_paths"][0]) if ps and ps.get("local_paths") else None})
        for entry in files:
            copies = []
            for rel in entry.get("local_paths", []):
                listed.add(Path(rel).as_posix())
                pdf = root / rel
                data = pdf.read_bytes() if pdf.exists() else None
                copies.append({"path": Path(rel).as_posix(), "exists": data is not None, "bytes": len(data) if data else None, "sha256": sha256(data) if data else None})
            hashes = {c["sha256"] for c in copies if c["sha256"]}
            source_ok = str(entry.get("source_url", "")).startswith("https://ncert.nic.in/")
            sha_ok = bool(copies) and all(c["sha256"] == entry["sha256"] for c in copies)
            authorized = entry["kind"] == "chapter" and source_ok and sha_ok
            reason = "chapter PDF listed in manifest, ncert.nic.in source, SHA-256 matches" if authorized else (
                "supporting file (front matter/answers/appendix): inventoried, not a chapter" if entry["kind"] != "chapter" else
                "checksum mismatch or missing copy" if not sha_ok else "source is not ncert.nic.in")
            inventory.append({"filename": entry["filename"], "book": book["code"], "kind": entry["kind"], "chapterNumber": entry.get("chapter_number"),
                              "class": book["class"], "subject": book["subject"], "part": book["part"], "exams": book["exams"], "language": manifest.get("language"),
                              "sourceUrl": entry.get("source_url"), "manifestSha256": entry["sha256"], "manifestPages": entry.get("pages"),
                              "copies": copies, "copiesIdentical": len(hashes) == 1, "authorized": authorized, "authorization": reason})
            if not authorized:
                continue
            pdf = root / copies[0]["path"]
            ch, font_repairs = extract_chapter(pdf, cache_dir, glyph_reference)
            reader, pages, heavy, failed, fallback, shifted, font_evidence = ch.reader, ch.pages, ch.heavy, ch.failed, ch.fallback, ch.shifted, ch.font_evidence
            raw, decoded, clean, lines, page_starts, body = ch.raw, ch.decoded, ch.clean, ch.lines, ch.page_starts, ch.body
            book_number = book_chapter_number(lines, body)
            headings = find_headings(lines, book_number, body) if book_number else []
            sections, back, unlocated = sections_from(headings, lines, len(raw), body)
            furniture = furniture_spans(lines, len(reader.pages))
            for s in sections:
                s["endPage"] = page_of(max(s["startOffset"], s["endOffset"] - 1), page_starts)
                s["candidate"], s["candidateStats"] = section_candidate(clean, s, furniture, [t["headingSpan"] for t in sections if t["headingSpan"]])
                s["candidateStats"]["shiftedPunctuation"] = len(SHIFTED_PUNCTUATION.findall(raw[s["startOffset"]:s["endOffset"]]))
            footer = "\n".join(t for p in pages for t, f, *_ in p["segments"] if "Arial" in f or "Helvetica" in f)
            no_text = [p["page"] for p in pages if len("".join(t for t, f, *_ in p["segments"] if "Arial" not in f and "Helvetica" not in f).strip()) < 40]
            chapters.append({
                "code": pdf.stem, "book": book["code"], "class": book["class"], "subject": book["subject"], "part": book["part"],
                "chapterNumber": book_number, "fileIndexInPart": int(entry["chapter_number"]), "exams": book["exams"], "path": copies[0]["path"], "sha256": copies[0]["sha256"],
                "pages": len(reader.pages), "metadata": text_metadata(reader),
                "reprint": sorted(set(REPRINT.findall(footer))), "inddStamp": sorted({f"{a.strip()} {b}" for a, b in INDD.findall(footer)})[:3],
                "fontRepairs": font_repairs,
                "textLayer": {
                    "chars": len(raw), "pagesWithoutText": no_text, "pagesWithoutTextHavingImages": [p["page"] for p in pages if p["page"] in no_text and p["images"]],
                    "needsOcr": len(no_text) > 0.2 * len(reader.pages),
                    "heavyPages": heavy, "pdftotextPages": fallback, "unreadablePages": failed,
                    "privateUseGlyphs": len(re.findall(r"[\ue000-\uf8ff]", raw)), "replacementChars": raw.count("\ufffd"),
                    "controlChars": len(re.findall(r"[\x00-\x08\x0b-\x1f]", raw)),
                    "shiftedFonts": [f.split("+")[-1] for f in shifted], "shiftedWordEvidence": font_evidence, "shiftedChars": sum(1 for a, b in zip(raw, decoded) if a != b),
                },
                "bodyFont": body.split("+")[-1], "headings": headings, "sections": sections, "unlocatedSections": unlocated, "backMatter": back,
                "glyphFonts": {f: v for f, v in ch.glyph_fonts.items() if v["symbolMapped"] or v["puaTextMapped"] or v["bracketPiecesMapped"] or v["unreadable"]},
                "pageStarts": page_starts, "raw": raw, "decoded": decoded if shifted else None, "clean": clean,
            })
            print(f"{pdf.stem}: {len(reader.pages)} pages, {len(sections)} sections, {len(headings)} headings"
                  + (f", shifted fonts {len(shifted)}" if shifted else "") + (f", heavy pages {heavy}" if heavy else ""), flush=True)
    unlisted = sorted(p.relative_to(root).as_posix() for p in root.rglob("*.pdf")
                      if "_archives" not in p.parts and p.relative_to(root).as_posix() not in listed)
    out = {"generatedAt": __import__("datetime").datetime.now(__import__("datetime").timezone.utc).isoformat(), "pypdf": pypdf.__version__,
           "manifestUpdatedAt": manifest.get("updated_at"), "language": manifest.get("language"), "books": books, "inventory": inventory,
           "unlistedPdfs": unlisted, "chapters": chapters}
    Path(output).parent.mkdir(parents=True, exist_ok=True)
    Path(output).write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({"inventoried": len(inventory), "authorizedChapters": len(chapters), "unlisted": len(unlisted), "output": output}))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else None)
