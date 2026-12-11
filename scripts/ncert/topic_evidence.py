"""Topic evidence: for every Vedclasses topic in the JEE/NEET syllabus, the NCERT passages that teach it.

Replaces topic -> section mapping. Each Vedclasses chapter is linked to its NCERT chapter(s) (a short,
reviewable chapter map); within those chapters the topic's passages are found by keyword search (BM25)
over the PDF passage corpus (scripts/ncert_corpus.py), using the topic name, the chapter label and the
words of the topic's own questions and solutions. A topic spread over several NCERT headings gets
passages from all of them; a heading that does not match the topic name does not matter.

Read-only. MongoDB `pcmb` is read with find/aggregate only (up to 40 questions per topic, in _id order,
cached in the run directory); nothing is written to any database. No LLM is involved.

Usage (from the papers folder):
    python -I scripts/ncert/topic_evidence.py [--corpus <corpus run dir>] [--questions <questions.json from an earlier run>]

Output (data/ncert/generated/topic-evidence/<UTC timestamp>/, ignored by git):
    chapter-map.json / .csv   Vedclasses chapter -> NCERT chapter code(s), with the rule that linked them
    questions.json            the question/solution text read per topic (reuse with --questions)
    evidence.jsonl            one line per Vedclasses topic: scope, chapters, ranked passages, confidence
    evaluation.json           hit rates against the audit's exact-name sections with clean text
    report.md                 totals, evaluation, limits
"""

import argparse
import csv
import json
import math
import os
import re
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")

PAPERS = Path(__file__).resolve().parents[2]
# Local material that is never committed (NCERT PDFs, extraction cache, generated runs) lives beside the
# repository by default; NCERT_WORKSPACE points elsewhere. Committed inputs are under papers/data/ncert-grounding.
WORKSPACE = Path(os.environ.get("NCERT_WORKSPACE") or PAPERS.parent)
AUDIT = PAPERS / "data" / "ncert-grounding" / "audit"
SCOPE_TS = PAPERS / "src" / "lib" / "exam-scope.ts"
QUESTIONS_PER_TOPIC = 40
TOP_PASSAGES = 6
PER_SECTION = 3
K1, B = 1.2, 0.75

# In the exams but not in the current NCERT books: their sources are decided separately (user, 2026-12-06).
DEFERRED_CHAPTERS = {
    ("11th", "p-Block Elements (Class 11)"), ("12th", "p-Block Elements (Class 12)"), ("12th", "Principles Related to Practical Chemistry"),
    ("11th", "Trigonometrical Equations"), ("11th", "Basic of Logarithms"), ("11th", "Exponential and Logarithmic Series"),
    ("11th", "Rectangular Cartesian Co-ordinates"), ("11th", "States of Matter"), ("12th", "Nuclear Chemistry"), ("12th", "Surface Chemistry"),
}
STRONG_RULES = {"chapter-name-equal", "chapter-part-of", "chapter-short-title-equal", "chapter-names-joined", "chapter-terms-contained"}

STOP = set("""a an the of and or in on to for by with from as at is are was were be been being this that these those it its into than then
which what when where who whom whose why how if else not no nor but so such can could may might must shall should will would do does did
done have has had having there their them they we our you your he she his her i me my also only very more most less least some any each
every all both either neither other another same own just about above below between through during before after again further once here
under over up down out off per via etc ie eg let given find value correct option options statement statements following choose answer
true false which one two three four five six seven eight nine ten zero first second third hence thus therefore since because so get gives
use using used show shown figure fig below above respectively equal equals equation number numbers type types example examples case cases
consider considered following term terms called known see mix mixed general introduction""".split())


def stem(word: str) -> str:
    for suffix, keep in (("ies", "y"), ("sses", "ss"), ("ness", ""), ("ing", ""), ("ions", "ion"), ("es", "e"), ("s", "")):
        if word.endswith(suffix) and len(word) - len(suffix) >= 4:
            return word[: -len(suffix)] + keep
    return word


def tokens(text: str):
    text = re.sub(r"\\[a-zA-Z]+", " ", text or "")  # LaTeX commands
    text = re.sub(r"<[^>]+>", " ", text)
    words = re.findall(r"[a-zA-Z][a-zA-Z\-']+", text.lower())
    out = []
    for w in words:
        w = w.replace("'", "").strip("-")
        parts = w.split("-")
        # "co-dominance" also counts as "codominance", so either spelling finds the other.
        for part in parts + (["".join(parts)] if len(parts) > 1 else []):
            if len(part) >= 3 and part not in STOP:
                out.append(stem(part))
    return out


def label_part(chapter: str) -> str:
    """The specific part of a Vedclasses chapter label: "2 Equilibrium: Ionic Equilibrium" -> "Ionic Equilibrium"."""
    return chapter.split(":", 1)[1] if ":" in chapter else re.sub(r"^[\d\-.\s]+", "", chapter)


def load_scope():
    src = SCOPE_TS.read_text(encoding="utf-8")
    hidden = {}
    for block in re.findall(r"\{\s*subject:[^{}]*?\}", src, re.S):
        if 'standard: "' not in block:  # the interface declaration
            continue
        standard = re.search(r'standard:\s*"([^"]+)"', block).group(1)
        chapter = re.search(r'chapter:\s*"([^"]+)"', block).group(1)
        topics = re.search(r"topics:\s*\[([^\]]*)\]", block, re.S)
        hidden[(standard, chapter.lower())] = {t.lower() for t in re.findall(r'"([^"]+)"', topics.group(1))} if topics else None
    if len(hidden) < 20:
        raise SystemExit(f"exam-scope.ts parsed to only {len(hidden)} entries; check the parser")
    return hidden


def out_of_syllabus(hidden, standard, chapter, topic):
    key = (standard, chapter.strip().lower())
    if key not in hidden:
        return False
    return hidden[key] is None or topic.strip().lower() in hidden[key]


def chapter_map(nodes):
    """Vedclasses chapter -> NCERT chapter codes: the verified chapter links of the existing mapping, else the
    audit's best chapter when a strong rule linked it. Word overlap alone links nothing."""
    by_chapter = {}
    for n in nodes:
        key = (n["subject"], n["standard"], n["chapter"])
        entry = by_chapter.setdefault(key, {"subject": n["subject"], "standard": n["standard"], "chapter": n["chapter"], "codes": {}, "nodes": 0})
        entry["nodes"] += 1
        for mapping in n.get("existingMapping", {}).values():
            for c in mapping.get("chapters", []):
                m = re.match(r"^(\w+) (.+?) \[verified/([\w-]+)\]", c)
                if m:
                    entry["codes"].setdefault(m.group(1), {"name": m.group(2), "rule": m.group(3)})
        best = n.get("bestNcertChapter") or {}
        if best.get("rule") in STRONG_RULES and best.get("code"):
            entry["codes"].setdefault(best["code"], {"name": best.get("name"), "rule": best["rule"]})
    return by_chapter


def read_questions(path_out: Path):
    try:
        import pymongo  # noqa: E402
    except ImportError:  # a workspace-local copy (pip install pymongo otherwise)
        sys.path.insert(0, str(WORKSPACE / "tmp" / "pythonlibs"))
        import pymongo  # noqa: E402

    env = {}
    for line in (PAPERS / ".env.local").read_text(encoding="utf-8").splitlines():
        m = re.match(r"\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$", line)
        if m:
            env[m.group(1)] = m.group(2).strip("\"'")
    client = pymongo.MongoClient(env["MONGODB_URI"], readPreference="secondaryPreferred", retryWrites=False, appName="topic-evidence-readonly", serverSelectionTimeoutMS=20000)
    db = client[env.get("MONGODB_DB") or "pcmb"]
    out = {}
    for subject in ("Physics", "Chemistry", "Mathematics", "Biology"):
        rows = db.questions.aggregate([
            {"$match": {"bankCopy": {"$ne": True}, "examCategory": "JEE/NEET", "standard": {"$in": ["11th", "12th"]}, "subject": subject, "chapter": {"$nin": ["", None]}}},
            {"$sort": {"_id": 1}},
            {"$group": {"_id": {"standard": "$standard", "chapter": "$chapter", "topic": {"$ifNull": ["$topic", ""]}},
                        "items": {"$firstN": {"n": QUESTIONS_PER_TOPIC, "input": {"q": {"$substrCP": [{"$ifNull": ["$questionText", ""]}, 0, 600]},
                                                                                "e": {"$substrCP": [{"$ifNull": ["$explanation", ""]}, 0, 900]}}}}}},
        ], allowDiskUse=True, maxTimeMS=300000)
        for r in rows:
            key = json.dumps([subject, r["_id"]["standard"], r["_id"]["chapter"], r["_id"]["topic"]], ensure_ascii=False)
            out[key] = [f"{i['q']} {i['e']}" for i in r["items"]]
        print(f"questions read: {subject}, topics so far {len(out)}", flush=True)
    client.close()
    path_out.write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
    return out


class Index:
    """BM25 over passages, with idf from the whole subject so common subject words weigh little."""

    def __init__(self, passages):
        self.passages = passages
        self.docs = [Counter(tokens(" ".join([p["text"], (p["section"] or {}).get("title", ""), (p["subsection"] or {}).get("title", "")]))) for p in passages]
        self.lengths = [sum(d.values()) for d in self.docs]
        self.avg = sum(self.lengths) / max(1, len(self.lengths))
        df = Counter()
        for d in self.docs:
            df.update(d.keys())
        n = len(self.docs)
        self.idf = {t: math.log(1 + (n - f + 0.5) / (f + 0.5)) for t, f in df.items()}

    def score(self, i, weights):
        d, length, s = self.docs[i], self.lengths[i], 0.0
        for t, w in weights.items():
            f = d.get(t)
            if f:
                s += w * self.idf.get(t, 0) * f * (K1 + 1) / (f + K1 * (1 - B + B * length / self.avg))
        return s


def evidence_for(node, codes, subject_index, questions):
    candidates = [i for i, p in enumerate(subject_index.passages) if p["code"] in codes and p["kind"] != "front"]
    topic_terms = list(dict.fromkeys(tokens(node["topic"])))
    part_terms = [t for t in dict.fromkeys(tokens(label_part(node["chapter"]))) if t not in topic_terms]
    mix = bool(re.search(r"mix\s*example", node["topic"], re.I))
    if mix:
        chosen = [i for i in candidates if subject_index.passages[i]["kind"] in ("summary", "points-to-ponder")]
        if chosen:
            return {"method": "chapter-summary", "terms": {}, "ranked": [(i, 1.0) for i in chosen[:TOP_PASSAGES]], "topicTerms": topic_terms}
        topic_terms = []  # "Mix Examples-…" names no topic; the questions' words alone find the passages
    tf = Counter()
    for text in questions:
        tf.update(set(tokens(text)))
    idf = subject_index.idf
    question_terms = sorted(((t, n * idf.get(t, 0)) for t, n in tf.items() if t in idf and n >= 2), key=lambda x: -x[1])[:25]
    top = question_terms[0][1] if question_terms else 1
    weights = Counter()
    for t, v in question_terms:
        weights[t] += v / top
    for t in part_terms:
        weights[t] += 1.0
    for t in topic_terms:
        weights[t] += 3.0
    scored = []
    for i in candidates:
        s = subject_index.score(i, weights)
        p = subject_index.passages[i]
        # A heading naming the topic's words is strong evidence, in proportion to how many it names (YDSE:
        # "Interference of light waves and Young's experiment" over "Diffraction / The single slit").
        titles = set(tokens(" ".join([(p["section"] or {}).get("title", ""), (p["subsection"] or {}).get("title", "")])))
        known = [t for t in topic_terms if t in idf]
        if known:
            s *= 1 + 0.6 * sum(t in titles for t in known) / len(known)
        scored.append((i, s))
    scored.sort(key=lambda x: -x[1])
    # At most PER_SECTION passages from one section, so a topic spread over several headings gets all of
    # them (YDSE: interference and single-slit diffraction) instead of six passages of the best one.
    picked, per_section = [], Counter()
    for i, s in scored:
        section = (subject_index.passages[i]["section"] or {}).get("number") or subject_index.passages[i]["kind"]
        if s <= 0 or per_section[section] >= PER_SECTION:
            continue
        picked.append((i, s))
        per_section[section] += 1
        if len(picked) == TOP_PASSAGES:
            break
    return {"method": "bm25", "terms": dict(weights.most_common(30)), "ranked": picked, "topicTerms": topic_terms}


MATH = re.compile(r"\\\((.+?)\\\)|\\\[(.+?)\\\]|\$\$(.+?)\$\$|\$(.+?)\$", re.S)
MATH_SPLIT = re.compile(r"\\\\|\\quad|\\qquad|;|,\s|\\text\{\s*(?:and|or|where)\s*\}")
UNIT = re.compile(r"\\(?:k?g|m|cm|mm|s|N|J|W|atm|mol|K|L|kPa|Pa)\b|\\text\{\s*[a-zA-Z]{1,4}\s*\}|\\mathring|\\times\s*10|\^\{-?\d+\}\\?\s*$|\\circ")
MIN_FORMULA_SUPPORT = 3


def formula_parts(text: str):
    """Equations written in a solution's LaTeX ("\\beta = \\frac{\\lambda D}{d}"): one '=', symbols on both sides,
    no numbers substituted in, not a unit conversion or a given value. Returns (grouping key, display form)."""
    out = []
    for m in MATH.finditer(text or ""):
        expression = next(g for g in m.groups() if g)
        for part in MATH_SPLIT.split(expression):
            part = (part or "").strip().strip(".,")
            if part.startswith("(") and part.endswith(")"):
                part = part[1:-1].strip()
            if part.count("=") != 1 or not 3 < len(part) <= 80 or "\\Rightarrow" in part or "\\implies" in part:
                continue
            compact = re.sub(r"\\(left|right|displaystyle|,|;|!)|\s+", "", part)
            # Fragments cut at a comma inside a set or bracket ("A'=\{x:x\inN") are not formulas.
            if any(compact.count(a) != compact.count(b) for a, b in ("{}", "()", "[]")):
                continue
            lhs, rhs = compact.split("=")
            if not re.search(r"[A-Za-z]", lhs) or not re.search(r"[A-Za-z]", rhs) or UNIT.search(compact):
                continue
            # Digits only as fractions, powers or subscripts (\frac{1}{2}, v^2, P_1); more is a substituted value.
            bare = re.sub(r"\\frac\{\d\}\{\d\}|[\^_]\{?\d\}?", "", compact)
            if len(re.findall(r"\d", bare)) > 1:
                continue
            if re.fullmatch(r"\(?[A-Za-z]\w{0,3}\)?", lhs) and re.fullmatch(r"[\d.\\{}a-z ]*", rhs):  # a named value ("g=10")
                continue
            # A renaming ("V_1=V") or an identified element ("X=Cl"), not a law; "F=ma" and "V=IR" stay.
            if re.fullmatch(r"[A-Za-z](?:_\{?\w+\}?)?'?", rhs) or (re.fullmatch(r"[A-Z]", lhs) and re.fullmatch(r"[A-Z][a-z]?", rhs)):
                continue
            out.append((formula_key(lhs, rhs), re.sub(r"\s+", " ", part)))
    return out


def formula_key(lhs: str, rhs: str) -> str:
    """Spellings of one formula group together: each side's LaTeX tokens as a multiset, sides in either
    order ("\\beta=\\frac{\\lambda D}{d}" and "\\beta=\\frac{D\\lambda}{d}")."""
    side = lambda s: "".join(sorted(re.findall(r"\\[A-Za-z]+|[A-Za-z0-9]|[^\sA-Za-z0-9{}]", s)))
    return "=".join(sorted([side(lhs), side(rhs)]))


def facts_for(questions, ranked, index):
    """The topic's fact sheet: formulas its worked solutions keep using (each counted once per solution, kept
    when at least MIN_FORMULA_SUPPORT solutions use it), and the statements the book prints in bold in the
    topic's passages. The model may only use formulas from here or from the passages."""
    support, display = Counter(), {}
    for text in questions:
        seen = set()
        for key, shown in formula_parts(text):
            if key not in seen:
                seen.add(key)
                support[key] += 1
                display.setdefault(key, Counter())[shown] += 1
    formulas = [{"latex": display[k].most_common(1)[0][0], "support": n} for k, n in support.most_common() if n >= MIN_FORMULA_SUPPORT][:6]
    # Bold text: laws and definitions (five words or more) and key terms (shorter); labels and boxed biographies are not facts.
    statements, terms, seen = [], [], set()
    for i, _ in ranked:
        for b in index.passages[i].get("bold", []):
            text, norm = b.strip(), b.lower().strip(" .")
            if norm in seen or len(text) > 300 or LABEL.match(text) or re.search(r"\(\s*1[5-9]\d\d\s*[–-]", text):
                continue
            seen.add(norm)
            (statements if len(text.split()) >= 5 else terms).append(text)
    return {"formulas": formulas, "keyStatements": statements[:6], "keyTerms": terms[:10], "questionsRead": len(questions)}


LABEL = re.compile(r"^\s*(theorem|definition|lemma|corollary|remark|note|proof|observations?|property|properties|step|case|illustration)\b[\s\d.:()ivx]*$", re.I)


def confidence(result, index):
    ranked = result["ranked"]
    if not ranked:
        return "none", 0.0
    if result["method"] == "chapter-summary":
        return "chapter-summary", 1.0
    text = set()
    for i, _ in ranked[:3]:
        text |= set(index.docs[i])
    terms = result["topicTerms"]
    covered = sum(t in text for t in terms) / len(terms) if terms else 0.0
    if covered == 1 and ranked[0][1] >= 8:
        return "high", covered
    if covered >= 0.5 and ranked[0][1] >= 4:
        return "medium", covered
    return "low", covered


def evaluate(evidence, by_subject):
    """Audit exact-name candidates whose stored section text is clean (grade ok): is that section among the
    passages found? Section numbers are the PDF's (corpus) vs the stored one (audit); grade ok excludes the
    known numbering offsets."""
    candidates = json.loads((AUDIT / "candidate-matches.json").read_text(encoding="utf-8"))["candidates"]
    gold = {}
    for c in candidates:
        if c["status"] == "exact_name_candidate" and c.get("sectionQualityGrade") == "ok" and c.get("ncertInDatabase"):
            gold.setdefault(c["nodeId"], (c["ncertChapterCode"], c["ncertSectionNumber"]))
    hit1 = hit3 = hit6 = total = 0
    misses = []
    for e in evidence:
        if e["nodeId"] not in gold or not e["passages"]:
            if e["nodeId"] in gold and e["scope"] == "in-syllabus":
                total += 1
                misses.append({"nodeId": e["nodeId"], "topic": e["topic"], "gold": gold[e["nodeId"]], "found": []})
            continue
        total += 1
        code, number = gold[e["nodeId"]]
        hits = [p["code"] == code and (p["section"] or "") == number for p in e["passages"]]
        hit1 += any(hits[:1])
        hit3 += any(hits[:3])
        hit6 += any(hits)
        if not any(hits[:3]):
            misses.append({"nodeId": e["nodeId"], "topic": e["topic"], "gold": [code, number], "found": [f"{p['code']} {p['section']} {p['score']}" for p in e["passages"][:3]]})
    rate = lambda x: round(x / total, 3) if total else None
    return {"labelled": total, "hit@1": rate(hit1), "hit@3": rate(hit3), "hit@6": rate(hit6), "misses": misses}


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--corpus", default=None, help="corpus run directory (default: the newest)")
    parser.add_argument("--questions", default=None, help="questions.json from an earlier run, to skip the database read")
    parser.add_argument("--out", default=str(WORKSPACE / "data" / "ncert" / "generated" / "topic-evidence"))
    args = parser.parse_args()
    corpus_dir = Path(args.corpus) if args.corpus else sorted((WORKSPACE / "data" / "ncert" / "generated" / "corpus").iterdir())[-1]
    run = Path(args.out) / datetime.now(timezone.utc).strftime("%Y-%m-%dT%H-%M-%SZ")
    run.mkdir(parents=True, exist_ok=False)

    passages = [json.loads(line) for line in (corpus_dir / "passages.jsonl").open(encoding="utf-8")]
    nodes = json.loads((AUDIT / "vedclasses-inventory.json").read_text(encoding="utf-8"))["nodes"]
    hidden = load_scope()
    questions = json.loads(Path(args.questions).read_text(encoding="utf-8")) if args.questions else read_questions(run / "questions.json")

    chapters = chapter_map(nodes)
    rows = []
    for (subject, standard, chapter), e in sorted(chapters.items()):
        rows.append({"subject": subject, "standard": standard, "chapter": chapter, "nodes": e["nodes"],
                     "ncert": [{"code": c, **v} for c, v in sorted(e["codes"].items())],
                     "scope": "deferred" if (standard, chapter) in DEFERRED_CHAPTERS else ("out-of-syllabus" if out_of_syllabus(hidden, standard, chapter, "") and hidden[(standard, chapter.lower())] is None else "in-syllabus")})
    (run / "chapter-map.json").write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8")
    with (run / "chapter-map.csv").open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(["subject", "standard", "vedclasses_chapter", "topics", "scope", "ncert_codes", "ncert_names", "rules"])
        for r in rows:
            w.writerow([r["subject"], r["standard"], r["chapter"], r["nodes"], r["scope"], " ".join(c["code"] for c in r["ncert"]),
                        " | ".join(c["name"] or "" for c in r["ncert"]), " ".join(sorted({c["rule"] for c in r["ncert"]}))])

    subject_of = {"physics": "Physics", "chemistry": "Chemistry", "mathematics": "Mathematics", "biology": "Biology"}
    by_subject = defaultdict(list)
    for p in passages:
        by_subject[subject_of[p["subject"]]].append(p)
    index_by_subject = {s: Index(ps) for s, ps in by_subject.items()}

    evidence, counts = [], Counter()
    with (run / "evidence.jsonl").open("w", encoding="utf-8") as out:
        for n in nodes:
            key = (n["subject"], n["standard"], n["chapter"])
            codes = set(chapters[key]["codes"])
            if out_of_syllabus(hidden, n["standard"], n["chapter"], n["topic"]):
                scope = "out-of-syllabus"
            elif (n["standard"], n["chapter"]) in DEFERRED_CHAPTERS:
                scope = "deferred"
            else:
                scope = "in-syllabus"
            record = {"nodeId": n["nodeId"], "appNodeIds": n["appNodeIds"], "subject": n["subject"], "standard": n["standard"], "chapter": n["chapter"],
                      "topic": n["topic"], "questionCount": n["questionCount"], "scope": scope, "ncertChapters": sorted(codes), "passages": []}
            if scope == "in-syllabus" and codes:
                qkey = json.dumps([n["subject"], n["standard"], n["chapter"], n["topic"]], ensure_ascii=False)
                result = evidence_for(n, codes, index_by_subject[n["subject"]], questions.get(qkey, []))
                index = index_by_subject[n["subject"]]
                level, covered = confidence(result, index)
                record.update(method=result["method"], confidence=level, topicTermCoverage=round(covered, 2), queryTerms=result["terms"],
                              facts=facts_for(questions.get(qkey, []), result["ranked"], index),
                              passages=[{"id": index.passages[i]["id"], "code": index.passages[i]["code"], "section": (index.passages[i]["section"] or {}).get("number"),
                                         "sectionTitle": (index.passages[i]["section"] or {}).get("title"), "kind": index.passages[i]["kind"],
                                         "labelReliable": index.passages[i]["labelReliable"], "score": round(s, 2)} for i, s in result["ranked"]])
            else:
                record.update(method=None, confidence="none" if scope == "in-syllabus" else scope)
            counts[(scope, record["confidence"])] += 1
            evidence.append(record)
            out.write(json.dumps(record, ensure_ascii=False) + "\n")

    evaluation = evaluate(evidence, by_subject)
    (run / "evaluation.json").write_text(json.dumps(evaluation, ensure_ascii=False, indent=1), encoding="utf-8")
    write_report(run, corpus_dir, rows, evidence, counts, evaluation)
    print(json.dumps({"run": str(run), "topics": len(evidence), "counts": {f"{a}/{b}": v for (a, b), v in sorted(counts.items())},
                      "evaluation": {k: v for k, v in evaluation.items() if k != "misses"}}))


def write_report(run, corpus_dir, rows, evidence, counts, evaluation):
    in_scope = [e for e in evidence if e["scope"] == "in-syllabus"]
    no_chapter = [r for r in rows if r["scope"] == "in-syllabus" and not r["ncert"]]
    by_subject = defaultdict(Counter)
    for e in in_scope:
        by_subject[e["subject"]][e["confidence"]] += 1
    lines = [
        "# Topic evidence", "",
        f"Generated {datetime.now(timezone.utc).isoformat()} by `scripts/topic_evidence.py` (read-only; no LLM). Corpus: `{corpus_dir}`.", "",
        "## Topics", "",
        "| Scope / confidence | Topics |", "|---|---|",
        *[f"| {a} / {b} | {v} |" for (a, b), v in sorted(counts.items())], "",
        "| Subject (in syllabus) | high | medium | low | chapter-summary | none |", "|---|---|---|---|---|---|",
        *[f"| {s} | {c['high']} | {c['medium']} | {c['low']} | {c['chapter-summary']} | {c['none']} |" for s, c in sorted(by_subject.items())], "",
        "- **high:** every topic-name word is in the top three passages and the best passage scores ≥ 8. **medium:** at least half the words, score ≥ 4. **low:** weaker. **chapter-summary:** a Mix Examples topic, given the chapter's summary and points to ponder. **none:** no NCERT chapter linked, or no passage scored.",
        f"- In-syllabus Vedclasses chapters with no NCERT chapter linked: {len(no_chapter)}" + (": " + "; ".join(f"{r['subject']} {r['standard']} {r['chapter']}" for r in no_chapter) if no_chapter else "") + ".", "",
        "## Evaluation", "",
        f"Against the audit's exact-name sections whose stored text is clean (grade ok): {evaluation['labelled']} topics. The expected section is among the found passages: "
        f"first passage {evaluation['hit@1']}, top three {evaluation['hit@3']}, top six {evaluation['hit@6']}.", "",
        "This measures finding the *named* section. A miss is not necessarily wrong: a topic can be taught better by another section (see `evaluation.json` → misses).", "",
        "## Limits", "",
        "- Keyword search, not semantic: synonyms are found only through the words the topic's questions and solutions share with the book.",
        "- Questions per topic: up to 40, in _id order; numeric problems carry few words, so Mathematics and Physics queries lean on the topic name.",
        "- Deferred chapters (in the exams, not in the current NCERT books) and out-of-syllabus topics get no passages here.",
    ]
    (run / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
