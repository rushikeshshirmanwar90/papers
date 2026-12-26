// Tests for where question-paper PDFs may download figures from: our VPS
// (where the question-bank images live) and our own Cloudinary cloud, but
// never another path on the VPS, another Cloudinary customer's files or an
// arbitrary host. The last test downloads one real figure (skipped offline).
// Run with: npm test
import assert from "node:assert/strict";
import { afterEach, before, describe, test } from "node:test";
// figures.ts imports the database module, which needs a URI at load time; nothing connects here.
process.env.MONGODB_URI ??= "mongodb://127.0.0.1:1/pcmb";
type Figures = typeof import("@/lib/questionPaper/figures");
let embedFigures: Figures["embedFigures"], figureSources: Figures["figureSources"], isAllowedFigureUrl: Figures["isAllowedFigureUrl"];
before(async () => {
  ({ embedFigures, figureSources, isAllowedFigureUrl } = await import("@/lib/questionPaper/figures"));
});

const saved = process.env.PDF_FIGURE_HOSTS;
afterEach(() => {
  if (saved === undefined) delete process.env.PDF_FIGURE_HOSTS;
  else process.env.PDF_FIGURE_HOSTS = saved;
});

const allowed = (url: string) => isAllowedFigureUrl(new URL(url), figureSources());

describe("figure sources", () => {
  test("defaults allow the VPS image folder and our Cloudinary cloud", () => {
    delete process.env.PDF_FIGURE_HOSTS;
    assert.ok(allowed("https://quest.devaneclasses.tech/quest-images/1098-12.jpg"));
    assert.ok(allowed("https://quest.devaneclasses.tech/quest-images/1098-s43(a).jpg"));
    assert.ok(allowed("https://quest.devaneclasses.tech/quest-uploads/paper-6ada88301aa9e8d314aba7c2-1f2e3d4c5b6a7980.png"));
    assert.ok(allowed("https://res.cloudinary.com/rbpepl7c/image/upload/v1795582612/quest/1098-12.jpg"));
  });

  test("an empty PDF_FIGURE_HOSTS (as docker-compose passes) falls back to the defaults", () => {
    process.env.PDF_FIGURE_HOSTS = "  ";
    assert.ok(allowed("https://quest.devaneclasses.tech/quest-images/1098-12.jpg"));
    assert.ok(allowed("https://res.cloudinary.com/rbpepl7c/image/upload/v1/quest/1098-12.jpg"));
  });

  test("other Cloudinary clouds and other hosts are refused", () => {
    delete process.env.PDF_FIGURE_HOSTS;
    assert.ok(!allowed("https://res.cloudinary.com/someoneelse/image/upload/v1/x.jpg"));
    assert.ok(!allowed("https://res.cloudinary.com/rbpepl7cx/image/upload/v1/x.jpg"));
    assert.ok(!allowed("https://res.cloudinary.com/rbpepl7c/../someoneelse/image/upload/x.jpg"));
    assert.ok(!allowed("https://res.cloudinary.com/rbpepl7c/%2e%2e/someoneelse/image/upload/x.jpg"));
    assert.ok(!allowed("https://evil.example/rbpepl7c/x.jpg"));
    assert.ok(!allowed("https://quest.devaneclasses.tech/api/questions"));
    assert.ok(!allowed("https://quest.devaneclasses.tech/quest-imagesx/1098-12.jpg"));
    assert.ok(!allowed("https://quest.devaneclasses.tech/quest-images/../api/x.jpg"));
    assert.ok(!allowed("https://evil.example/quest-images/1098-12.jpg"));
    assert.ok(!allowed("https://169.254.169.254/latest/meta-data/"));
  });

  test("PDF_FIGURE_HOSTS accepts plain hosts and host/path entries", () => {
    process.env.PDF_FIGURE_HOSTS = "cdn.example.com, res.cloudinary.com/othercloud";
    assert.ok(allowed("https://cdn.example.com/any/path.png"));
    assert.ok(allowed("https://res.cloudinary.com/othercloud/image/upload/a.png"));
    assert.ok(!allowed("https://res.cloudinary.com/othercloudx/image/upload/a.png"));
    assert.ok(!allowed("https://res.cloudinary.com/rbpepl7c/image/upload/a.png"));
  });

  test("a real question figure on the VPS is embedded", { skip: process.env.OFFLINE === "1" }, async () => {
    delete process.env.PDF_FIGURE_HOSTS;
    const url = "https://quest.devaneclasses.tech/quest-images/1098-12.jpg";
    const figures = await embedFigures([url], "localhost:3000");
    assert.match(figures.get(url) ?? "", /^data:image\/jpeg;base64,/);
  });
});
