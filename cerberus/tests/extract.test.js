// Tests for extract.js using small hand-built PDFs and a hand-built .docx (no external files needed).
const assert = require("assert"), zlib = require("zlib");
const { extractDoc } = require("../extract");
const { pdf, zip } = require("./fixtures");

const T = (name, fn) => { try { fn(); console.log("PASS", name); } catch (e) { console.log("FAIL", name, "-", e.message); process.exitCode = 1; } };

T("pdf: simple Tj lines", () => {
  const r = extractDoc("a.pdf", pdf(["BT /F1 12 Tf 72 700 Td (Hello \\(world\\)) Tj 0 -14 Td (Second line) Tj ET"]));
  assert.strictEqual(r.text, "Hello (world)\nSecond line");
});
T("pdf: TJ kerning keeps words, big gap makes a space", () => {
  const r = extractDoc("a.pdf", pdf(["BT /F1 12 Tf 72 700 Td [(W)80(or)-20(ld) -400 (again)] TJ ET"]));
  assert.strictEqual(r.text, "World again");
});
T("pdf: compressed streams and several pages in order", () => {
  const r = extractDoc("a.pdf", pdf(["BT /F1 12 Tf 72 700 Td (Page one) Tj ET", "BT /F1 12 Tf 72 700 Td (Page two) Tj ET"], { flate: true }));
  assert.strictEqual(r.pages, 2); assert.strictEqual(r.text, "Page one\n\nPage two");
});
T("pdf: hex strings and octal escapes", () => {
  const r = extractDoc("a.pdf", pdf(["BT /F1 12 Tf 72 700 Td <48656c6c6f> Tj ( \\101\\102) Tj ET"]));
  assert.strictEqual(r.text, "Hello AB");
});
T("pdf: picture-only page is reported", () => {
  const r = extractDoc("a.pdf", pdf(["q 100 0 0 100 0 0 cm /Im1 Do Q"]));
  assert.ok(r.warning && /scanned/i.test(r.warning));
});
T("pdf: encrypted is rejected", () => {
  assert.throws(() => extractDoc("a.pdf", Buffer.from("%PDF-1.4\ntrailer\n<</Encrypt 9 0 R>>")), /encrypted/);
});
T("not a pdf is rejected", () => assert.throws(() => extractDoc("a.pdf", Buffer.from("hello")), /Not a PDF/));

T("docx: paragraphs, tabs, entities, tables", () => {
  const xml = '<w:document><w:body><w:p><w:r><w:t>Hello &amp; welcome</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">A </w:t></w:r><w:r><w:tab/><w:t>B</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>x</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>y</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>';
  const r = extractDoc("a.docx", zip({ "[Content_Types].xml": Buffer.from("<x/>"), "word/document.xml": Buffer.from(xml) }));
  assert.ok(r.text.startsWith("Hello & welcome\nA \tB"), JSON.stringify(r.text)); assert.ok(/x\s+y/.test(r.text));
});
T("docx: wrong file is rejected", () => assert.throws(() => extractDoc("a.docx", Buffer.from("nope")), /zip|Word/));
