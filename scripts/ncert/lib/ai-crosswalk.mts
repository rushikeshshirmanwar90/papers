// Pure helpers for scripts/ai-syllabus-crosswalk-ollama.mts: question selection,
// passage excerpts, the prompt and response schema sent to the local model, and
// validation of what comes back. No I/O here, so tests can call everything directly.
import { createHash } from "node:crypto";

export const DECISIONS = ["match", "partial_match", "no_match", "needs_review", "blocked_quality"] as const;
export const COVERAGE = ["full", "partial", "none", "uncertain"] as const;
export const LINK_COVERAGE = ["full", "partial"] as const;
export const CONFIDENCE = ["high", "medium", "low"] as const;
export type Decision = (typeof DECISIONS)[number];

const STOP = new Set(("a an the of in and or to for its their with by on at from as is are be into it this that these those which what who " +
  "when where how why not no can could may will would shall should must do does did has have had was were been being also only very more most " +
  "less other some any each all both one two three four following given correct incorrect true false statement statements option options answer " +
  "question choose select among above below none find value values let then than there here such same different using used called known").split(" "));

const sha1 = (s: string) => createHash("sha1").update(s).digest("hex");

// ─── text ────────────────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = { "&nbsp;": " ", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
/** Question text as plain text: tags dropped, entities decoded, whitespace collapsed. LaTeX is kept. */
export function cleanText(s: unknown): string {
  return String(s ?? "")
    .replace(/<\s*br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39);/g, (m) => ENTITIES[m] ?? m)
    .replace(/[-]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
export const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);

/** Lower-case word stems (a simple plural strip), as the audit's tokenizer. */
export function words(s: string): string[] {
  return s.normalize("NFKD").toLowerCase().replace(/['’]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith("s") && !/(ss|us|is)$/.test(w) ? w.slice(0, -1) : w));
}
export const keyTerms = (s: string) => words(s).filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w));

/** The most frequent content terms across texts (deterministic tie-break by the term itself). */
export function topTerms(texts: string[], n: number): string[] {
  const count = new Map<string, number>();
  for (const t of texts) for (const w of new Set(keyTerms(cleanText(t).replace(/\\[a-zA-Z]+/g, " ")))) count.set(w, (count.get(w) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([w]) => w);
}

// ─── question selection ──────────────────────────────────────────────────

export interface QuestionMeta {
  id: string; answerType: string; qlen: number; elen: number; hasDiagram: boolean; hasOptions: boolean; key: string; flagged: boolean;
}

/**
 * Picks k representative questions, deterministically: rows are in _id order;
 * duplicates (same normalized opening text) and flagged questions are dropped;
 * the preferred tier is MCQ/Numerical with an explanation, options (for MCQ),
 * no diagram and some text; from each tier, positions are spread evenly across
 * the node's questions. Returns the chosen ids and how they were chosen.
 */
export function selectQuestions(rows: QuestionMeta[], k: number) {
  const seen = new Set<string>();
  const unique = rows.filter((r) => {
    const key = words(r.key).join(" ");
    if (r.flagged || !key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const tierOf = (r: QuestionMeta) => {
    const typed = r.answerType === "Numerical" || (r.answerType === "MCQ" && r.hasOptions);
    if (typed && r.elen >= 40 && !r.hasDiagram && r.qlen >= 15) return 0;
    if (r.elen >= 40 || typed) return 1;
    return 2;
  };
  const chosen: { id: string; tier: number; position: number }[] = [];
  for (const tier of [0, 1, 2]) {
    const pool = unique.map((r, position) => ({ r, position })).filter((x) => tierOf(x.r) === tier);
    const need = k - chosen.length;
    if (need <= 0) break;
    for (const i of spread(pool.length, need)) chosen.push({ id: pool[i].r.id, tier, position: pool[i].position });
  }
  return {
    ids: chosen.map((c) => c.id),
    method: `deterministic: _id order, duplicates/flagged removed, tier 0 (typed, explained, no diagram) first, evenly spaced; k=${k}`,
    totalQuestions: rows.length, uniqueQuestions: unique.length, chosen,
  };
}
/** n evenly spaced indices in [0, size). */
export function spread(size: number, n: number): number[] {
  if (size <= 0 || n <= 0) return [];
  if (size <= n) return [...Array(size).keys()];
  if (n === 1) return [Math.floor((size - 1) / 2)];
  return [...new Set([...Array(n).keys()].map((i) => Math.round((i * (size - 1)) / (n - 1))))];
}

// ─── passages ────────────────────────────────────────────────────────────

/**
 * An excerpt of a textbook section within `budget` characters. The whole text
 * when it fits; otherwise the opening chunk plus the chunks with the most hits
 * on `terms`, kept in their original order with "[…]" where text was left out.
 */
export function excerptPassage(text: string, terms: string[], budget: number) {
  const clean = text.replace(/[-]/g, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (clean.length <= budget) return { text: clean, truncated: false, originalChars: clean.length, sentChars: clean.length, chunks: 1, keptChunks: 1 };
  // Paragraphs, or ~500-character groups of lines when the extraction has no blank lines.
  let chunks = clean.split(/\n\s*\n/);
  if (chunks.length < 4) {
    chunks = [];
    let cur = "";
    for (const line of clean.split("\n")) {
      if (cur && cur.length + line.length > 500) { chunks.push(cur); cur = ""; }
      cur += (cur ? "\n" : "") + line;
    }
    if (cur) chunks.push(cur);
  }
  const want = new Set(terms);
  const scored = chunks.map((c, i) => ({ i, c, hits: new Set(keyTerms(c).filter((w) => want.has(w))).size }));
  const keep = new Set<number>([0]);
  let size = Math.min(chunks[0].length, budget);
  for (const s of scored.slice(1).sort((a, b) => b.hits - a.hits || a.i - b.i)) {
    if (size + s.c.length + 4 > budget) continue;
    keep.add(s.i);
    size += s.c.length + 4;
  }
  const parts: string[] = [];
  let last = -1;
  for (const i of [...keep].sort((a, b) => a - b)) {
    if (i !== last + 1) parts.push("[…]");
    parts.push(i === 0 ? clip(chunks[0], budget) : chunks[i]);
    last = i;
  }
  if (last !== chunks.length - 1) parts.push("[…]");
  const out = parts.join("\n\n");
  return { text: out, truncated: true, originalChars: clean.length, sentChars: out.length, chunks: chunks.length, keptChunks: keep.size };
}

// ─── prompt and schema ───────────────────────────────────────────────────

export const SYSTEM_PROMPT = `You are a strict academic reviewer. You map one Vedclasses (coaching institute) syllabus topic to sections of NCERT textbooks for Class 11/12.
For each supplied NCERT passage, decide whether the passage itself TEACHES the concepts that the topic and its sample questions test.

Rules:
1. Judge only from the passage text supplied. Do not use outside knowledge of what NCERT contains. A section title that sounds like the topic is NOT evidence.
2. A passage covers a concept when it explains, defines, derives, states or applies it. A word mentioned in passing is not coverage.
3. A question mentioning a concept does not prove the passage teaches it. Beware of shared general words (e.g. "law", "system", "energy").
4. Coverage "full": the passage teaches the main concepts the questions need. "partial": it teaches only some of them.
5. A topic may be spread over several passages: list every passage that covers part of it in "matches".
6. Every passage (S labels) not in "matches" must be in "rejectedCandidates" with a short reason.
7. Sections marked BLOCKED have unreliable stored text. Never put them in "matches". If only a blocked section looks relevant, use decision "blocked_quality".
8. Use only labels given in the input (S1, S2, … and Q1, Q2, …). Never invent sections, book codes, quotes or questions.
9. "evidenceFromTextbook": at most 2 short exact quotes (under 25 words each) copied from that passage.
10. If the evidence is unclear, use decision "needs_review" and confidence "low".

Decisions: "match" = at least one passage fully covers the topic. "partial_match" = passages cover only part of it. "no_match" = no passage teaches it. "needs_review" = unclear. "blocked_quality" = only blocked text looks relevant.
Keep every string short (one sentence). Reply with JSON only.`;

export interface PromptQuestion { label: string; answerType: string; source: string; text: string; options: Record<string, string>; answer: string; explanation: string; hasDiagram: boolean }
export interface PromptCandidate {
  label: string; volume: string; chapterCode: string; chapterNumber: number | null; chapter: string; sectionNumber: string; section: string; standard: string;
  pages: string | null; auditStatus: string | null; auditScore: number | null; nameScore: number | null; qualityGrade: string; qualityWarnings: string[];
  passage: { text: string; truncated: boolean; originalChars: number; sentChars: number };
}
export interface PromptBlocked { label: string; chapterCode: string; sectionNumber: string; section: string; reason: string }
export interface PromptNode { subject: string; standard: string; chapter: string; topic: string; programs: string[] }

export function buildUserPrompt(node: PromptNode, questions: PromptQuestion[], candidates: PromptCandidate[], blocked: PromptBlocked[]): string {
  const L: string[] = [];
  L.push("VEDCLASSES TOPIC", `Subject: ${node.subject} | Class: ${node.standard} | Exams: ${node.programs.join(", ")}`, `Chapter: ${node.chapter}`, `Topic: ${node.topic}`, "");
  L.push(`SAMPLE QUESTIONS (${questions.length})`);
  for (const q of questions) {
    L.push(`${q.label} [${q.answerType}${q.source ? `; ${q.source}` : ""}${q.hasDiagram ? "; figure not shown" : ""}] ${q.text}`);
    const opts = Object.entries(q.options).filter(([, v]) => v).map(([k, v]) => `(${k}) ${v}`);
    if (opts.length) L.push(`   ${opts.join("  ")}`);
    if (q.answer) L.push(`   Answer: ${q.answer}`);
    if (q.explanation) L.push(`   Explanation: ${q.explanation}`);
  }
  L.push("", `NCERT PASSAGES (${candidates.length})`);
  for (const c of candidates) {
    const where = `NCERT Class ${c.standard.replace("th", "")} ${node.subject}, ${c.chapterCode}, chapter ${c.chapterNumber ?? "?"} "${c.chapter}"`;
    const audit = c.auditStatus ? `audit: ${c.auditStatus}, score ${c.auditScore?.toFixed(2)}, name similarity ${c.nameScore?.toFixed(2)}` : "audit: added from the same NCERT chapter (no score)";
    L.push(`${c.label} | ${where} | section ${c.sectionNumber} "${c.section}"${c.pages ? ` | pages ${c.pages}` : ""}`);
    L.push(`   ${audit} | text quality: ${c.qualityGrade}${c.qualityWarnings.length ? ` (${c.qualityWarnings.join(", ")})` : ""}`);
    L.push(`   Passage${c.passage.truncated ? ` (excerpt: ${c.passage.sentChars} of ${c.passage.originalChars} characters; […] marks omitted text)` : ""}:`);
    L.push('"""', c.passage.text, '"""');
  }
  if (blocked.length) {
    L.push("", "BLOCKED SECTIONS (unreliable stored text; must NOT be selected)");
    for (const b of blocked) L.push(`${b.label} | ${b.chapterCode} section ${b.sectionNumber} "${b.section}" | ${b.reason}`);
  }
  L.push("", "Return the JSON review now.");
  return L.join("\n");
}

/** The JSON schema passed to Ollama's `format`: labels are enums of exactly what was supplied. */
export function responseSchema(sectionLabels: string[], questionLabels: string[]) {
  const str = { type: "string" };
  const list = (max: number, items: Record<string, unknown> = str) => ({ type: "array", items, maxItems: max });
  return {
    type: "object",
    properties: {
      decision: { type: "string", enum: [...DECISIONS] },
      coverage: { type: "string", enum: [...COVERAGE] },
      matches: list(sectionLabels.length, {
        type: "object",
        properties: {
          section: { type: "string", enum: sectionLabels },
          coverage: { type: "string", enum: [...LINK_COVERAGE] },
          conceptsCovered: list(5), conceptsMissing: list(5), evidenceFromTextbook: list(2),
          relatedQuestions: list(questionLabels.length, { type: "string", enum: questionLabels }),
          reason: str,
        },
        required: ["section", "coverage", "conceptsCovered", "conceptsMissing", "evidenceFromTextbook", "relatedQuestions", "reason"],
      }),
      rejectedCandidates: list(sectionLabels.length, { type: "object", properties: { section: { type: "string", enum: sectionLabels }, reason: str }, required: ["section", "reason"] }),
      uncoveredConcepts: list(6), warnings: list(4),
      confidence: { type: "string", enum: [...CONFIDENCE] },
      requiresHumanReview: { type: "boolean" },
    },
    required: ["decision", "coverage", "matches", "rejectedCandidates", "uncoveredConcepts", "warnings", "confidence", "requiresHumanReview"],
  };
}

// ─── validation ──────────────────────────────────────────────────────────

const norm = (s: string) => s.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Whether a quote occurs in the passage: as a normalized substring, or 90% of its words in one contiguous window. */
export function quoteFound(quote: string, passage: string): boolean {
  const q = norm(quote.replace(/[…"“”]/g, " ")), p = norm(passage);
  if (!q) return false;
  if (p.includes(q)) return true;
  const qw = q.split(" "), pw = p.split(" ");
  if (qw.length < 4) return false;
  const need = new Set(qw);
  for (let i = 0; i + qw.length <= pw.length + 2; i++) {
    const win = new Set(pw.slice(i, i + qw.length + 2));
    if ([...need].filter((w) => win.has(w)).length / need.size >= 0.9) return true;
  }
  return false;
}

export interface ValidationContext { sectionLabels: string[]; blockedLabels: string[]; questionLabels: string[]; passages: Record<string, string>; lean?: boolean }
export interface ValidMatch { section: string; coverage: "full" | "partial"; conceptsCovered: string[]; conceptsMissing: string[]; evidence: { quote: string; verified: boolean }[]; relatedQuestions: string[]; reason: string }
export interface ValidResponse {
  decision: Decision; coverage: string; matches: ValidMatch[]; rejected: { section: string; reason: string; addedByScript?: boolean }[];
  uncoveredConcepts: string[]; warnings: string[]; confidence: string; requiresHumanReview: boolean;
}

const strings = (v: unknown, max: number) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()).map((x) => clip(x.trim(), 400)).slice(0, max) : null);

/**
 * Checks a model reply. `errors` are hard failures (retry, then error); `warnings`
 * are soft problems that send the node to human review. Never repairs a decision.
 */
export function validateResponse(raw: string, ctx: ValidationContext): { errors: string[]; warnings: string[]; value: ValidResponse | null } {
  const errors: string[] = [], warnings: string[] = [];
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(raw);
  } catch {
    return { errors: ["response is not valid JSON"], warnings, value: null };
  }
  if (!j || typeof j !== "object" || Array.isArray(j)) return { errors: ["response is not a JSON object"], warnings, value: null };
  const decision = j.decision as Decision;
  if (!DECISIONS.includes(decision)) errors.push(`decision "${String(j.decision)}" is not allowed`);
  if (!COVERAGE.includes(j.coverage as never)) errors.push(`coverage "${String(j.coverage)}" is not allowed`);
  if (!CONFIDENCE.includes(j.confidence as never)) errors.push(`confidence "${String(j.confidence)}" is not allowed`);
  // The lean profile asks only for the decision and the chosen passages; the rest is implied.
  if (ctx.lean) { j.requiresHumanReview ??= false; j.rejectedCandidates ??= []; j.uncoveredConcepts ??= []; j.warnings ??= []; }
  if (typeof j.requiresHumanReview !== "boolean") errors.push("requiresHumanReview must be a boolean");
  if (!Array.isArray(j.matches)) errors.push("matches must be an array");
  if (!Array.isArray(j.rejectedCandidates)) errors.push("rejectedCandidates must be an array");
  const known = new Set(ctx.sectionLabels), blocked = new Set(ctx.blockedLabels), qs = new Set(ctx.questionLabels);

  const matches: ValidMatch[] = [];
  const matched = new Set<string>();
  for (const m of (Array.isArray(j.matches) ? j.matches : []) as Record<string, unknown>[]) {
    const label = String(m?.section ?? "");
    if (blocked.has(label)) { errors.push(`blocked section ${label} was selected as a match`); continue; }
    if (!known.has(label)) { errors.push(`unknown section label "${label}" in matches`); continue; }
    if (matched.has(label)) { warnings.push(`section ${label} listed twice in matches`); continue; }
    if (!LINK_COVERAGE.includes(m.coverage as never)) { errors.push(`match ${label} has coverage "${String(m.coverage)}"`); continue; }
    const rq = strings(m.relatedQuestions, 99) ?? [];
    const badQ = rq.filter((q) => !qs.has(q));
    if (badQ.length) errors.push(`match ${label} cites unknown questions ${badQ.join(", ")}`);
    const quotes = strings(m.evidenceFromTextbook, 2) ?? [];
    const evidence = quotes.map((quote) => ({ quote, verified: quoteFound(quote, ctx.passages[label] ?? "") }));
    if (!evidence.length) warnings.push(`match ${label} has no textbook evidence`);
    if (evidence.some((e) => !e.verified)) warnings.push(`match ${label} has a quote not found in its passage`);
    if (!rq.length && !ctx.lean) warnings.push(`match ${label} cites no question`);
    matched.add(label);
    matches.push({ section: label, coverage: m.coverage as "full" | "partial", conceptsCovered: strings(m.conceptsCovered, 5) ?? [], conceptsMissing: strings(m.conceptsMissing, 5) ?? [],
      evidence, relatedQuestions: rq.filter((q) => qs.has(q)), reason: clip(String(m.reason ?? "").trim(), 600) });
  }
  const rejected: ValidResponse["rejected"] = [];
  for (const r of (Array.isArray(j.rejectedCandidates) ? j.rejectedCandidates : []) as Record<string, unknown>[]) {
    const label = String(r?.section ?? "");
    if (!known.has(label) && !blocked.has(label)) { errors.push(`unknown section label "${label}" in rejectedCandidates`); continue; }
    if (matched.has(label)) { warnings.push(`section ${label} is both matched and rejected (kept as a match)`); continue; }
    if (rejected.some((x) => x.section === label)) continue;
    rejected.push({ section: label, reason: clip(String(r.reason ?? "").trim(), 600) });
  }
  for (const label of ctx.sectionLabels) {
    if (!matched.has(label) && !rejected.some((r) => r.section === label)) {
      rejected.push({ section: label, reason: ctx.lean ? "not chosen by the model" : "not addressed by the model", addedByScript: true });
      if (!ctx.lean) warnings.push(`section ${label} was neither matched nor rejected`);
    }
  }
  // Decision and links must agree; a contradiction is a malformed reply, not something to guess at.
  if ((decision === "match" || decision === "partial_match") && !matches.length) errors.push(`decision "${decision}" with no valid matches`);
  if ((decision === "no_match" || decision === "blocked_quality") && matches.length) errors.push(`decision "${decision}" but matches were listed`);
  if (decision === "match" && matches.length && !matches.some((m) => m.coverage === "full")) warnings.push('decision "match" but no section has full coverage');
  if (decision === "partial_match" && j.coverage === "full") warnings.push('decision "partial_match" with overall coverage "full"');
  if (decision === "no_match" && j.coverage !== "none" && j.coverage !== "uncertain") warnings.push(`decision "no_match" with coverage "${String(j.coverage)}"`);
  if (errors.length) return { errors, warnings, value: null };
  return {
    errors, warnings,
    value: { decision, coverage: String(j.coverage), matches, rejected, uncoveredConcepts: strings(j.uncoveredConcepts, 6) ?? [], warnings: strings(j.warnings, 4) ?? [],
      confidence: String(j.confidence), requiresHumanReview: j.requiresHumanReview as boolean },
  };
}

/** Why a validated record needs a person, beyond any proposal being only a proposal. */
export function reviewReasons(v: ValidResponse, validationWarnings: string[], matchedGrades: string[]): string[] {
  const r: string[] = [];
  if (v.requiresHumanReview) r.push("model asked for human review");
  if (v.decision === "needs_review") r.push("model decision needs_review");
  if (v.decision === "blocked_quality") r.push("only blocked (unreliable) textbook text looked relevant");
  if (v.confidence === "low") r.push("model confidence low");
  if (matchedGrades.includes("caution")) r.push("a matched section has medium-severity text-quality issues");
  for (const w of validationWarnings) r.push(`validation: ${w}`);
  return r;
}

// ─── confidence tiers (deterministic, from the audit) ────────────────────

export interface AuditSection { sectionId: string; inDatabase: boolean; qualityGrade: string; appRetrievable: boolean }
export interface AuditRow { nodeId: string; status: string; score: number; sectionId: string | null }
/** A section the app can ground an explanation on: stored, no high-severity issue, passes the app's own text check. */
export const usableSection = (s: AuditSection | undefined) => !!s && s.inDatabase && s.qualityGrade !== "unusable" && s.appRetrievable;
export type Tier = "exact" | "strong" | "unsure" | "no-usable-section" | "no-ncert-chapter";
/**
 * exact/strong: the audit's top candidate is an exact-name or strong match on usable text (written without a model).
 * unsure: some usable candidate exists, but the top one is weaker (the model decides). Otherwise nothing to ground on.
 */
export function tierOf(rows: AuditRow[], sections: Map<string, AuditSection>, chapterScore: number): Tier {
  const sorted = [...rows].sort((a, b) => b.score - a.score);
  const top = sorted[0];
  const usable = sorted.filter((r) => r.sectionId && usableSection(sections.get(r.sectionId)));
  if (top && top.sectionId && usableSection(sections.get(top.sectionId))) {
    if (top.status === "exact_name_candidate") return "exact";
    if (top.status === "strong_candidate") return "strong";
  }
  if (usable.length) return "unsure";
  return chapterScore >= 0.75 ? "no-usable-section" : "no-ncert-chapter";
}

// ─── lean profile: a short verification prompt for the unsure nodes ──────

export const LEAN_SYSTEM_PROMPT = `You check which NCERT textbook passages teach a coaching-syllabus topic. Judge only from the passage text, never from titles or outside knowledge. A passage teaches a concept if it explains, defines, derives or applies it; a word in passing does not count. Choose the best passage, and a second one only if it also teaches part of the topic. Quote one short exact phrase (under 20 words) from each chosen passage. If no passage teaches the topic, use "no_match". If unsure, use "needs_review". Use only the given labels. Reply with JSON only.`;

export function buildLeanPrompt(node: PromptNode, questions: PromptQuestion[], candidates: PromptCandidate[]): string {
  const L = [`Topic: ${node.topic} | Chapter: ${node.chapter} | ${node.subject} Class ${node.standard.replace("th", "")}`, "Sample questions:"];
  for (const q of questions) L.push(`${q.label}: ${clip(q.text, 300)}${q.answer ? ` [Answer: ${q.answer}]` : ""}${q.explanation ? ` Why: ${clip(q.explanation, 160)}` : ""}`);
  L.push("Passages:");
  for (const c of candidates) L.push(`${c.label} (NCERT ${c.sectionNumber} "${c.section}"):`, '"""', c.passage.text, '"""');
  return L.join("\n");
}

export function leanSchema(sectionLabels: string[]) {
  return {
    type: "object",
    properties: {
      decision: { type: "string", enum: ["match", "partial_match", "no_match", "needs_review"] },
      coverage: { type: "string", enum: [...COVERAGE] },
      matches: { type: "array", maxItems: Math.min(2, sectionLabels.length), items: { type: "object", properties: {
        section: { type: "string", enum: sectionLabels }, coverage: { type: "string", enum: [...LINK_COVERAGE] },
        evidenceFromTextbook: { type: "array", items: { type: "string" }, maxItems: 1 }, reason: { type: "string" } },
        required: ["section", "coverage", "evidenceFromTextbook", "reason"] } },
      confidence: { type: "string", enum: [...CONFIDENCE] },
    },
    required: ["decision", "coverage", "matches", "confidence"],
  };
}

// ─── pilot sample ────────────────────────────────────────────────────────

export const PILOT_STATUSES = ["exact_name_candidate", "strong_candidate", "partial_candidate", "weak_candidate", "needs_manual_review"];
/** `perCell` nodes for each subject × audit best status, in a fixed hash order of node id. */
export function pilotSample<T extends { nodeId: string; subject: string }>(nodes: T[], bestStatus: Map<string, string>, perCell: number): T[] {
  const out: T[] = [];
  for (const subject of ["Physics", "Chemistry", "Mathematics", "Biology"]) {
    for (const status of PILOT_STATUSES) {
      const cell = nodes.filter((n) => n.subject === subject && bestStatus.get(n.nodeId) === status).sort((a, b) => sha1(a.nodeId).localeCompare(sha1(b.nodeId)));
      out.push(...cell.slice(0, perCell));
    }
  }
  return out;
}
