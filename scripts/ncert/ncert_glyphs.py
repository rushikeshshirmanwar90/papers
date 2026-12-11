"""Exact repair of NCERT fonts whose ToUnicode map is incomplete (kech104, kech201-203).

In these PDFs some embedded TrueType fonts (Type0, Identity-H) carry a ToUnicode CMap covering only a
few glyphs. pypdf emits the raw glyph index for every other glyph; the glyphs follow the standard
TrueType (Macintosh) glyph order, where index = ASCII - 29 ("WKH" for "the", control codes for digits
and punctuation). Even the entries that are present are wrong for capitals (glyph "A" listed as "a").

The repair maps every glyph index below 258 through that standard order (fontTools' standardGlyphOrder
and the Adobe Glyph List). It is applied to a font only when the order is independently confirmed:
at least MIN_AGREEMENT of the font's glyph outlines are byte-identical to glyphs of correctly mapped
fonts elsewhere in the collection, and every one of those identical glyphs maps to the same character
the standard order gives. Glyphs beyond the standard order keep their ToUnicode entry. Nothing is
inferred from language or context.
"""
import hashlib
import io
import re
from collections import defaultdict

import pypdf
from fontTools import agl
from fontTools.ttLib import TTFont
from fontTools.ttLib.standardGlyphOrder import standardGlyphOrder
from pypdf.generic import DecodedStreamObject, NameObject

MIN_AGREEMENT = 10
NL = chr(10)
UNREADABLE = chr(0xFFFD)


def parse_tounicode(stream) -> dict:
    data = stream.get_object().get_data().decode("latin-1")
    out = {}
    for block in re.findall(r"beginbfchar(.*?)endbfchar", data, re.S):
        for src, dst in re.findall(r"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>", block):
            out[int(src, 16)] = bytes.fromhex(dst).decode("utf-16-be", "replace") if dst else ""
    for block in re.findall(r"beginbfrange(.*?)endbfrange", data, re.S):
        for a, b, rest in re.findall(r"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(\[[^\]]*\]|<[0-9A-Fa-f]+>)", block):
            lo, hi = int(a, 16), int(b, 16)
            if rest.startswith("["):
                for i, d in enumerate(re.findall(r"<([0-9A-Fa-f]*)>", rest)):
                    out[lo + i] = bytes.fromhex(d).decode("utf-16-be", "replace")
            else:
                base = int(rest[1:-1], 16)
                for i in range(hi - lo + 1):
                    out[lo + i] = chr(base + i)
    return out


def _font_parts(font):
    """(ToUnicode map, {gid: outline sha1}) for a Type0 Identity-H TrueType font, else None."""
    if font.get("/Subtype") != "/Type0" or "/ToUnicode" not in font or str(font.get("/Encoding")) != "/Identity-H":
        return None
    d = font["/DescendantFonts"][0].get_object()
    if d.get("/Subtype") != "/CIDFontType2" or str(d.get("/CIDToGIDMap", "/Identity")) != "/Identity":
        return None
    program = d["/FontDescriptor"].get_object().get("/FontFile2")
    if not program:
        return None
    tt = TTFont(io.BytesIO(program.get_object().get_data()), lazy=True)
    glyf = tt["glyf"]
    outlines = {}
    for gid, name in enumerate(tt.getGlyphOrder()):
        g = glyf[name]
        if g.numberOfContours:
            outlines[gid] = hashlib.sha1(g.compile(glyf)).hexdigest()
    return parse_tounicode(font["/ToUnicode"]), outlines


def _decode_reference(ch: str) -> str:
    # Reference fonts that store text as U+F000 + WinAnsi byte are decoded the same way as the extractor does.
    if len(ch) == 1 and 0xF020 <= ord(ch) <= 0xF0FF:
        return bytes([ord(ch) - 0xF000]).decode("cp1252", errors="replace")
    return ch


def _fonts(reader):
    seen = {}
    for page in reader.pages:
        for ref in page.get("/Resources", {}).get("/Font", {}).values():
            font = ref.get_object()
            key = getattr(ref, "idnum", None) or id(font)
            if key not in seen:
                seen[key] = font
    return seen.values()


def incomplete(tounicode: dict, outlines: dict) -> bool:
    """Most glyphs with outlines in the standard range have no ToUnicode entry."""
    drawn = [g for g in outlines if 3 <= g < len(standardGlyphOrder)]
    return len(drawn) >= 20 and sum(1 for g in drawn if g in tounicode) < 0.5 * len(drawn)


def build_reference(pdf_paths) -> dict:
    """Outline hash -> character, from fonts whose ToUnicode covers their glyphs; ambiguous hashes dropped."""
    seen = defaultdict(set)
    for path in pdf_paths:
        for font in _fonts(pypdf.PdfReader(str(path))):
            parts = _font_parts(font)
            if not parts or incomplete(*parts):
                continue
            tounicode, outlines = parts
            for gid, h in outlines.items():
                ch = tounicode.get(gid)
                if ch and len(ch) == 1:
                    seen[h].add(_decode_reference(ch))
    return {h: next(iter(chars)) for h, chars in seen.items() if len(chars) == 1}


def standard_char(gid: int):
    if gid >= len(standardGlyphOrder):
        return None
    ch = agl.toUnicode(standardGlyphOrder[gid])
    return ch if len(ch) == 1 else None


def repair_reader(reader, reference: dict):
    """Patch incomplete fonts of this reader in memory. Returns one report per font examined.

    Per glyph: an outline identical to a correctly mapped glyph elsewhere gives its character directly.
    The standard glyph order is used only below the first glyph index where outline evidence disagrees
    with it, and only when that range holds at least MIN_AGREEMENT agreements. Every other glyph is
    mapped to U+FFFD explicitly, so pypdf cannot print its raw index as a misleading character."""
    reports = []
    for font in _fonts(reader):
        parts = _font_parts(font)
        if not parts or not incomplete(*parts):
            continue
        tounicode, outlines = parts
        evidence = sorted((gid, reference[h] == standard_char(gid)) for gid, h in outlines.items() if h in reference and standard_char(gid) is not None)
        first_bad = min((gid for gid, ok in evidence if not ok), default=len(standardGlyphOrder))
        agree = sum(1 for gid, ok in evidence if ok and gid < first_bad)
        report = {"font": str(font.get("/BaseFont")), "glyphs": len(outlines), "toUnicodeEntries": len(tounicode), "standardOrderConfirmedBelow": first_bad,
                  "agreementsInRange": agree, "patched": agree >= MIN_AGREEMENT}
        reports.append(report)
        if not report["patched"]:
            continue
        table, by = {}, {"outline": 0, "standardOrder": 0, "unreadable": 0, "blank": 0}
        # Glyphs without outlines (the space) have nothing to compare; their ToUnicode entry, or the
        # standard order inside the confirmed range, is kept so pypdf still places word breaks.
        for gid in set(tounicode) | {g for g in range(min(first_bad, len(standardGlyphOrder)))}:
            if gid in outlines:
                continue
            ch = tounicode.get(gid) or (standard_char(gid) if gid < first_bad else None)
            if ch and ch.isspace():
                table[gid] = ch
                by["blank"] += 1
        for gid, h in outlines.items():
            std = standard_char(gid)
            if h in reference:
                table[gid], kind = reference[h], "outline"
            elif std is not None and gid < first_bad:
                table[gid], kind = std, "standardOrder"
            else:
                table[gid], kind = UNREADABLE, "unreadable"
            by[kind] += 1
        stream = DecodedStreamObject()
        stream.set_data(cmap_text(table).encode("latin-1"))
        font[NameObject("/ToUnicode")] = stream
        report["mappedBy"] = by
    return reports


def cmap_text(table: dict) -> str:
    """A ToUnicode CMap with one bfchar entry per glyph index."""
    entries = [f"<{cid:04X}> <{ch.encode('utf-16-be').hex().upper()}>" for cid, ch in sorted(table.items())]
    blocks = [[f"{len(entries[i:i + 100])} beginbfchar", *entries[i:i + 100], "endbfchar"] for i in range(0, len(entries), 100)]
    return NL.join(["/CIDInit /ProcSet findresource begin", "12 dict begin", "begincmap", "/CMapName /NCERT-Repaired def", "/CMapType 2 def",
                    "1 begincodespacerange", "<0000> <FFFF>", "endcodespacerange", *[line for b in blocks for line in b],
                    "endcmap", "CMapName currentdict /CMap defineresource pop", "end", "end", ""])

