// How an explanation is written by the model and shaped for the app.
//
// The model writes a small, fixed Markdown subset (## headings, - bullets, 1. steps, $maths$,
// $$equations$$, $\ce{chemistry}$); small models write Markdown reliably, while LaTeX inside
// JSON strings gets corrupted (\frac becomes a form feed). The server parses that Markdown into
// sections of typed blocks, so the app can show headings, bullets, steps and equations properly.
export type ExplainMode = 'simpler' | 'example' | 'detailed';
export type SectionKind = 'summary' | 'idea' | 'example' | 'formula' | 'points' | 'terms' | 'steps' | 'problem' | 'given' | 'answer' | 'mistakes' | 'tip' | 'remember' | 'other';
export type BulletItem = { label?: string; text: string };
export type Block =
  | { type: 'text'; text: string }
  | { type: 'bullets'; items: BulletItem[] }
  | { type: 'steps'; items: string[] }
  | { type: 'formula'; tex: string };
export type Section = { title: string; kind: SectionKind; blocks: Block[] };

// Shared by every mode, so it sits before the mode's template in the prompt (see buildPrompt).
export const FORMAT = [
  'Answer format (Markdown, shown in a study app):',
  '- Start each section with "## " and its heading exactly as in the template. Write nothing before the first heading.',
  '- Bullet points start with "- " and are one short line (at most 20 words). Numbered steps start with "1. ", "2. ".',
  '- A term or symbol with its meaning is written "- **Term**: meaning" or "- $v$: meaning".',
  '- In every sentence, point and step, put the one or two most important words in **bold**, e.g. "The **solubility product** stays constant at a fixed **temperature**." Never bold a whole sentence, and never put maths inside bold.',
  '- Maths: every formula, symbol and value with a unit is LaTeX, inline as $v = u + at$; a main equation goes alone on its own line as $$v^2 = u^2 + 2as$$. Write units with \\text{}, e.g. $9.8\\,\\text{m/s}^2$.',
  '- Chemistry: every chemical formula, ion and reaction is in \\ce{} inside dollars, e.g. $\\ce{H2SO4}$, $\\ce{SO4^2-}$, $$\\ce{N2 + 3H2 <=> 2NH3}$$. Use -> for a reaction and <=> for an equilibrium.',
  '- Never use Unicode subscripts or superscripts (such as ₂ or ²), tables, images, links or code blocks.',
].join('\n');

// The literal template each mode fills in; headings here are the ones the app knows.
export const TEMPLATE: Record<ExplainMode, string> = {
  simpler: [
    'Fill in this template:',
    '## In one line', '<one sentence saying what this is, its key term in **bold**>',
    '## The idea', '<2 or 3 short sentences explaining it simply, key words in **bold**>',
    '## Real-life example', '<one or two sentences linking it to everyday life>',
    '## Key formula', '$$<the main formula or reaction>$$', '- $<symbol>$: <what it means, with its unit>',
    '## Key points', '- <point, its key word in **bold**>', '- <point>', '- <point>',
    '## Remember', '<one short line to remember>',
    'Leave out "Key formula" if this topic has no formula or reaction. Write 3 to 5 key points.',
  ].join('\n'),
  example: [
    'Fill in this template:',
    '## Problem', '<one short exam-style question on this topic, with numbers if the topic uses them>',
    '## Given', '- <quantity>: <value with its unit>',
    '## Solution', '1. <step, with the reason for it>', '2. <step>',
    '## Answer', '<the final answer, with its unit>',
    '## Remember', '<one line on what to notice>',
    'Use at most 4 solution steps and show each calculation in LaTeX. Leave out "Given" if the question has no data.',
  ].join('\n'),
  detailed: [
    'Fill in this template:',
    '## Core idea', '<2 or 3 sentences: the key idea and why it is true, key words in **bold**>',
    '## Key terms', '- **<term>**: <meaning in plain words>',
    '## Key formula', '$$<the main formula or reaction>$$', '- $<symbol>$: <what it means, with its unit>',
    '## How it works', '1. <step>', '2. <step>', '3. <step>',
    '## Common mistakes', '- <a mistake and how to avoid it>',
    '## Exam tip', '<one line on how to check an answer or avoid a trap>',
    '## Remember', '<one short line to remember>',
    'Leave out "Key formula" if this topic has no formula or reaction.',
  ].join('\n'),
};

// Headings the model may write (template ones, and wordings small models drift to), by section kind.
const KINDS: Record<string, SectionKind> = {
  'in one line': 'summary', 'what does it mean': 'summary', 'definition': 'summary', 'summary': 'summary',
  'the idea': 'idea', 'idea': 'idea', 'core idea': 'idea', 'understand it simply': 'idea', 'explanation': 'idea', 'concept': 'idea',
  'real life example': 'example', 'real world example': 'example', 'everyday example': 'example', 'example': 'example',
  'key formula': 'formula', 'formula': 'formula', 'formulas': 'formula', 'key equation': 'formula', 'key reaction': 'formula', 'key formula or reaction': 'formula',
  'key points': 'points', 'important points': 'points', 'points': 'points',
  'key terms': 'terms', 'terms': 'terms',
  'how it works': 'steps', 'step by step explanation': 'steps', 'step by step': 'steps', 'solution': 'steps', 'steps': 'steps', 'worked solution': 'steps',
  'problem': 'problem', 'question': 'problem', 'worked example': 'problem',
  'given': 'given', 'given data': 'given', 'data': 'given',
  'answer': 'answer', 'final answer': 'answer',
  'common mistakes': 'mistakes', 'common mistake': 'mistakes', 'mistakes to avoid': 'mistakes',
  'exam tip': 'tip', 'exam tips': 'tip', 'tip': 'tip',
  'remember': 'remember', 'remember this': 'remember', 'key takeaway': 'remember',
  // Mistake explanations of one question (quest-ai/question-explain.ts) and teacher notes (quest-ai/teacher-notes.ts).
  'correct answer': 'answer', 'the correct answer': 'answer',
  'why the other options are wrong': 'mistakes', 'why other options are wrong': 'mistakes', 'why the wrong options are wrong': 'mistakes',
  'avoid the trap': 'tip', 'how to avoid the trap': 'tip',
  'likely misconceptions': 'mistakes', 'misconceptions': 'mistakes',
  're teaching plan': 'steps', 'reteaching plan': 'steps', 'teaching plan': 'steps',
  'quick check': 'problem', 'quick check question': 'problem',
};
const headingKey = (s: string) => s.toLowerCase().replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim();
// The heading as the student sees it: the template wording when known, else the model's own.
const TITLES: Partial<Record<SectionKind, Record<string, string>>> = {};
for (const line of Object.values(TEMPLATE).join('\n').split('\n')) {
  const m = line.match(/^## (.+)$/);
  if (m) (TITLES[KINDS[headingKey(m[1])]] ??= {})[headingKey(m[1])] = m[1];
}

/** A heading line's text, or null: "## X", "**X**", "1. X" or "X:" when X is a known heading. */
function headingOf(line: string): string | null {
  const md = line.match(/^#{1,6}\s+(.+?)\s*#*$/);
  if (md) return md[1].replace(/\*\*/g, '').replace(/^\d+[.)]\s*/, '').replace(/:\s*$/, '').trim();
  const bold = line.match(/^\*\*([^*]+?):?\*\*:?$/);
  const bare = bold?.[1] ?? line.replace(/^\d+[.)]\s+/, '').replace(/:\s*$/, '');
  // "Answer." or "Remember!" is a sentence, not a heading.
  return KINDS[headingKey(bare)] && !/[.!]$/.test(bare.trim()) ? bare.trim() : null;
}

const OPEN = '\u0001', CLOSE = '\u0002';
/**
 * Inline clean-up: **bold** key words are kept (the app shows them bold), other emphasis and code
 * marks are removed, bold never wraps maths, and no unpaired ** or $ is left to show as symbols.
 */
export function inline(text: string) {
  let s = text
    .replace(/__([^_\n]+)__/g, '**$1**')
    // Bold pairs are set aside while single-* italics are removed.
    .replace(/\*\*([^*\n]+?)\*\*/g, `${OPEN}$1${CLOSE}`)
    .replace(/(^|[\s(])\*(\S[^*\n]*?)\*(?=[\s.,;:!?)]|$)/g, '$1$2')
    .replace(/\*\*/g, '')
    .replace(new RegExp(`${OPEN}\\s*(\\$[^$]+\\$)\\s*${CLOSE}`, 'g'), '$1') // **$F$** is just $F$
    .replace(new RegExp(`${OPEN}\\s*${CLOSE}`, 'g'), '')
    .replace(new RegExp(`${OPEN}\\s*`, 'g'), '**').replace(new RegExp(`\\s*${CLOSE}`, 'g'), '**')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\s+/g, ' ').trim();
  // A single $ left unpaired (by the model or a cut reply) would show as a dollar sign.
  const singles = [...s.matchAll(/(?<![\\$])\$(?!\$)/g)].map(m => m.index as number);
  if (singles.length % 2) s = (s.slice(0, singles.at(-1)) + s.slice((singles.at(-1) as number) + 1)).trim();
  return s;
}
/** Text without bold marks: labels are bold already, and older app builds show the marks as typed. */
export const unbold = (s: string) => s.replace(/\*\*/g, '');
function bullet(raw: string): BulletItem {
  const bold = raw.match(/^\*\*(.+?)\*\*\s*[:\-–—]\s*(.+)$/) ?? raw.match(/^\*\*(.+?):\*\*\s*(.+)$/);
  // "Term: meaning", or "$v$: meaning", when the term is short and not a sentence.
  const plain = bold ? null : raw.match(/^([^:.]{1,40}?):\s+(.+)$/);
  const m = bold ?? plain;
  if (m) {
    const label = unbold(inline(m[1]));
    const ok = label && label.split(' ').length <= 6 && !((label.match(/\$/g)?.length ?? 0) % 2);
    if (ok) return { label, text: inline(m[2]) };
  }
  return { text: inline(raw) };
}
const ended = (s: string) => /[.!?)\]}$]$/.test(unbold(s).trim());

/**
 * Parses the model's Markdown into sections. Tolerant of drift (other heading styles, * or •
 * bullets, \[ \] equations, multi-line $$). truncated: the reply hit its token budget, so the
 * last thing written is unfinished and is cut back to its last full sentence or dropped.
 */
export function parseExplanation(raw: string, truncated = false): Section[] {
  const sections: Section[] = [];
  let section: Section | null = null;
  let para: string[] = [];
  let formula: string[] | null = null;
  const current = () => (section ??= (sections.push({ title: '', kind: 'other', blocks: [] }), sections.at(-1) as Section));
  const last = () => current().blocks.at(-1);
  const flush = () => {
    if (para.length) current().blocks.push({ type: 'text', text: inline(para.join(' ')) });
    para = [];
  };
  const lines = raw.replace(/\r/g, '').split('\n');
  for (const original of lines) {
    const line = original.trim();
    if (formula) { // inside a multi-line $$ or \[ equation
      const close = line.match(/^(.*?)(\$\$|\\\])\s*[.,]?$/);
      if (close) { formula.push(close[1]); current().blocks.push({ type: 'formula', tex: formula.join(' ').trim() }); formula = null; }
      else formula.push(line);
      continue;
    }
    if (!line) { flush(); continue; }
    // "Remember: text" on one line is a known heading with its text.
    const lead = line.match(/^(?:\*\*)?([A-Za-z][A-Za-z -]{2,30}?)(?::\*\*|\*\*:|:)\s+(.+)$/);
    const heading = headingOf(line) ?? (lead && KINDS[headingKey(lead[1])] ? lead[1] : null);
    if (heading !== null) {
      flush();
      const key = headingKey(heading), kind = KINDS[key] ?? 'other';
      section = { title: TITLES[kind]?.[key] ?? heading, kind, blocks: [] };
      sections.push(section);
      if (lead && heading === lead[1]) para.push(lead[2]);
      continue;
    }
    const display = line.match(/^(?:\$\$|\\\[)(.*?)(?:\$\$|\\\])\s*[.,]?$/);
    if (display && display[1].trim()) { flush(); current().blocks.push({ type: 'formula', tex: display[1].trim() }); continue; }
    if (/^(\$\$|\\\[)/.test(line)) { flush(); formula = [line.replace(/^(\$\$|\\\[)/, '')]; continue; }
    const b = line.match(/^[-*•]\s+(.+)$/);
    if (b) {
      flush();
      const prev = last();
      if (prev?.type === 'bullets') prev.items.push(bullet(b[1]));
      else current().blocks.push({ type: 'bullets', items: [bullet(b[1])] });
      continue;
    }
    const step = line.match(/^\d+[.)]\s+(.+)$/);
    if (step) {
      flush();
      const prev = last();
      if (prev?.type === 'steps') prev.items.push(inline(step[1]));
      else current().blocks.push({ type: 'steps', items: [inline(step[1])] });
      continue;
    }
    // An indented line, or one straight after a bullet or step, continues that item.
    const prev = last();
    if (!para.length && (prev?.type === 'bullets' || prev?.type === 'steps') && /^\s/.test(original)) {
      if (prev.type === 'bullets') { const item = prev.items.at(-1) as BulletItem; item.text = inline(`${item.text} ${line}`); }
      else prev.items[prev.items.length - 1] = inline(`${prev.items.at(-1)} ${line}`);
      continue;
    }
    para.push(line);
  }
  flush(); // an equation still open at the end was cut off, and is dropped
  if (truncated) cutUnfinished(sections);
  return sections.map(s => ({ ...s, blocks: s.blocks.filter(nonEmpty) })).filter(s => s.blocks.length);
}

const nonEmpty = (b: Block) => b.type === 'text' ? !!b.text : b.type === 'formula' ? !!b.tex : b.items.length > 0;

function cutUnfinished(sections: Section[]) {
  const block = sections.filter(s => s.blocks.length).at(-1)?.blocks.at(-1);
  if (!block) return;
  if (block.type === 'text') {
    const stops = [...block.text.matchAll(/[.!?](?=\s|$)/g)].map(m => m.index as number);
    const end = stops.at(-1) ?? -1;
    // Cutting can split a **bold** pair; inline drops the unpaired mark.
    block.text = !ended(block.text) && end > block.text.length * 0.4 ? inline(block.text.slice(0, end + 1)) : ended(block.text) ? block.text : '';
  } else if (block.type === 'bullets') {
    const item = block.items.at(-1) as BulletItem;
    if (!ended(item.text)) block.items.pop();
  } else if (block.type === 'steps') {
    if (!ended(block.items.at(-1) as string)) block.items.pop();
  }
}

/** A readable plain-text version, for app builds that show text only (so without bold marks). */
export function plainVersion(sections: Section[]) {
  return unbold(sections.map(s => [
    ...(s.title ? [s.title] : []),
    ...s.blocks.map(b =>
      b.type === 'text' ? b.text
      : b.type === 'formula' ? `$$${b.tex}$$`
      : b.type === 'bullets' ? b.items.map(i => `• ${i.label ? `${i.label}: ` : ''}${i.text}`).join('\n')
      : b.items.map((t, i) => `${i + 1}. ${t}`).join('\n')),
  ].join('\n')).join('\n\n'));
}
