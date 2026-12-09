import test from 'node:test';
import assert from 'node:assert/strict';
const { parseExplanation, plainVersion, inline, FORMAT, TEMPLATE } = await import('../src/lib/ai-learning/explanation-format');

test('the format asks for headed Markdown, LaTeX maths and \\ce chemistry, and nothing else', () => {
  assert.match(FORMAT, /Start each section with "## "/);
  assert.match(FORMAT, /\$\\ce\{H2SO4\}\$/);
  assert.match(FORMAT, /<=> for an equilibrium/);
  assert.match(FORMAT, /Never use Unicode subscripts/);
  assert.match(FORMAT, /most important words in \*\*bold\*\*[^]*Never bold a whole sentence/);
  assert.match(TEMPLATE.simpler, /## In one line[^]*## Key points\n- <point, its key word in \*\*bold\*\*>[^]*## Remember/);
  assert.match(TEMPLATE.example, /## Problem[^]*## Given[^]*## Solution\n1\. [^]*## Answer/);
  assert.match(TEMPLATE.detailed, /## Key terms\n- \*\*<term>\*\*[^]*## Common mistakes[^]*## Exam tip/);
});

test('a full Explain simply reply becomes typed sections: summary, idea, formula, points and a reminder', () => {
  const reply = [
    '## In one line', 'Newton\'s second law links force, mass and acceleration.',
    '## The idea', 'A bigger push gives a bigger change in speed.', 'A heavier object needs more push.',
    '## Key formula', '$$F = ma$$', '- $F$: net force, in $\\text{N}$', '- $m$: mass, in $\\text{kg}$',
    '## Key points', '- Force and acceleration point the same way.', '* It holds only in an inertial frame.', '• Units: $1\\,\\text{N} = 1\\,\\text{kg m/s}^2$.',
    '## Remember', 'More force, more acceleration.',
  ].join('\n');
  const sections = parseExplanation(reply);
  assert.deepEqual(sections.map(s => [s.title, s.kind]), [['In one line', 'summary'], ['The idea', 'idea'], ['Key formula', 'formula'], ['Key points', 'points'], ['Remember', 'remember']]);
  assert.deepEqual(sections[1].blocks, [{ type: 'text', text: 'A bigger push gives a bigger change in speed. A heavier object needs more push.' }]);
  assert.deepEqual(sections[2].blocks, [{ type: 'formula', tex: 'F = ma' }, { type: 'bullets', items: [{ label: '$F$', text: 'net force, in $\\text{N}$' }, { label: '$m$', text: 'mass, in $\\text{kg}$' }] }]);
  const points = sections[3].blocks[0];
  assert.equal(points.type, 'bullets');
  assert.equal(points.type === 'bullets' && points.items.length, 3, 'the - * and • bullet styles all count');
});

test('a worked example keeps numbered steps, with indented reasons joined to their step', () => {
  const sections = parseExplanation([
    '## Problem', 'A car speeds up from rest at $2\\,\\text{m/s}^2$ for $5\\,\\text{s}$. Find its speed.',
    '## Given', '- Initial speed: $u = 0$', '- **Acceleration**: $a = 2\\,\\text{m/s}^2$',
    '## Solution', '1. Use $v = u + at$.', '   This links speed and time.', '2. $v = 0 + 2 \\times 5 = 10\\,\\text{m/s}$.',
    '## Answer', '$10\\,\\text{m/s}$',
  ].join('\n'));
  assert.deepEqual(sections.map(s => s.kind), ['problem', 'given', 'steps', 'answer']);
  assert.deepEqual(sections[1].blocks, [{ type: 'bullets', items: [{ label: 'Initial speed', text: '$u = 0$' }, { label: 'Acceleration', text: '$a = 2\\,\\text{m/s}^2$' }] }]);
  assert.deepEqual(sections[2].blocks, [{ type: 'steps', items: ['Use $v = u + at$. This links speed and time.', '$v = 0 + 2 \\times 5 = 10\\,\\text{m/s}$.'] }]);
});

test('chemistry stays in \\ce, and multi-line or \\[ \\] equations become one formula block', () => {
  const sections = parseExplanation([
    '## Key formula', '$$', '\\ce{N2 + 3H2 <=> 2NH3}', '$$', '\\[ K_c = \\frac{[\\ce{NH3}]^2}{[\\ce{N2}][\\ce{H2}]^3} \\]',
    '## Key points', '- Sulphate is $\\ce{SO4^2-}$.',
  ].join('\n'));
  assert.deepEqual(sections[0].blocks, [{ type: 'formula', tex: '\\ce{N2 + 3H2 <=> 2NH3}' }, { type: 'formula', tex: 'K_c = \\frac{[\\ce{NH3}]^2}{[\\ce{N2}][\\ce{H2}]^3}' }]);
  assert.deepEqual(sections[1].blocks, [{ type: 'bullets', items: [{ text: 'Sulphate is $\\ce{SO4^2-}$.' }] }]);
});

test('headings a small model drifts to are still recognised, keeping its wording when not a template heading', () => {
  const sections = parseExplanation([
    '**Important Points:**', '- One.', '5. Remember this', 'Keep it short.', '### Step-by-step explanation', '1. First.', 'Exam tip: Check the units first.', '## key formula', '$$x = 1$$',
  ].join('\n'));
  assert.deepEqual(sections.map(s => [s.title, s.kind]), [['Important Points', 'points'], ['Remember this', 'remember'], ['Step-by-step explanation', 'steps'], ['Exam tip', 'tip'], ['Key formula', 'formula']]);
  assert.deepEqual(sections[3].blocks, [{ type: 'text', text: 'Check the units first.' }]);
});

test('a reply with no headings is still shown, as one untitled section', () => {
  assert.deepEqual(parseExplanation('Just a paragraph.\n\n- and a point.'), [{ title: '', kind: 'other', blocks: [{ type: 'text', text: 'Just a paragraph.' }, { type: 'bullets', items: [{ text: 'and a point.' }] }] }]);
  // A one-word sentence that happens to be a heading name is still text.
  assert.deepEqual(parseExplanation('Answer.'), [{ title: '', kind: 'other', blocks: [{ type: 'text', text: 'Answer.' }] }]);
});

test('a truncated reply drops what was being written: a cut equation, point, step or sentence', () => {
  assert.deepEqual(parseExplanation('## Key formula\n$$F = m', true), []);
  assert.deepEqual(parseExplanation('## Key points\n- Whole point.\n- Half a poi', true)[0].blocks, [{ type: 'bullets', items: [{ text: 'Whole point.' }] }]);
  assert.deepEqual(parseExplanation('## How it works\n1. First step.\n2. Second st', true)[0].blocks, [{ type: 'steps', items: ['First step.'] }]);
  assert.deepEqual(parseExplanation('## The idea\nA full sentence here. And a half', true)[0].blocks, [{ type: 'text', text: 'A full sentence here.' }]);
  // Nothing is cut from a reply that finished.
  assert.deepEqual(parseExplanation('## The idea\nNo full stop', false)[0].blocks, [{ type: 'text', text: 'No full stop' }]);
});

test('bold key words are kept; italics, code marks and stray symbols are not', () => {
  assert.equal(inline('**Bold** and *italic* and `code`'), '**Bold** and italic and code');
  assert.equal(inline('The __solubility product__ is **fixed** here.'), 'The **solubility product** is **fixed** here.');
  assert.equal(inline('Bold maths **$F = ma$** is just maths.'), 'Bold maths $F = ma$ is just maths.');
  assert.equal(inline('An unpaired **mark and ** ** empty pair.'), 'An unpaired **mark and** empty pair.');
  assert.equal(inline('Cut **off here'), 'Cut off here');
  assert.equal(inline('Spaces ** inside ** are tidied.'), 'Spaces **inside** are tidied.');
  assert.equal(inline('Speed is $v = d/t and more'), 'Speed is v = d/t and more');
  assert.equal(inline('Both $a$ and $b$ stay'), 'Both $a$ and $b$ stay');
  assert.equal(inline('Escaped \\$5 stays'), 'Escaped \\$5 stays');
});

test('bold survives in paragraphs, points and steps, but labels and the plain version carry no marks', () => {
  const sections = parseExplanation('## The idea\nA **catalyst** speeds it up.\n## Key terms\n- **Catalyst**: speeds a **reaction**.\n## How it works\n1. **Lower** the energy barrier.\n## Remember\nA **catalyst is not used up. And the', true);
  assert.deepEqual(sections[0].blocks, [{ type: 'text', text: 'A **catalyst** speeds it up.' }]);
  assert.deepEqual(sections[1].blocks, [{ type: 'bullets', items: [{ label: 'Catalyst', text: 'speeds a **reaction**.' }] }]);
  assert.deepEqual(sections[2].blocks, [{ type: 'steps', items: ['**Lower** the energy barrier.'] }]);
  assert.deepEqual(sections[3].blocks, [{ type: 'text', text: 'A catalyst is not used up.' }], 'a cut leaves no unpaired mark');
  assert.doesNotMatch(plainVersion(sections), /\*\*/);
});

test('the plain-text version keeps headings, bullets, steps and equations readable', () => {
  const text = plainVersion(parseExplanation('## Given\n- Mass: $2\\,\\text{kg}$\n## Solution\n1. Multiply.\n$$F = 2 \\times 3$$\n## Answer\n$6\\,\\text{N}$'));
  assert.equal(text, 'Given\n• Mass: $2\\,\\text{kg}$\n\nSolution\n1. Multiply.\n$$F = 2 \\times 3$$\n\nAnswer\n$6\\,\\text{N}$');
});
