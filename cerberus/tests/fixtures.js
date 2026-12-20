// Builders for tiny test documents (no external files needed).
const zlib = require("zlib");

function pdf(contentStreams, { flate = false, objstm = false } = {}) {
  const objs = [];
  const add = (body) => { objs.push(body); return objs.length; };
  add("<</Type /Catalog /Pages 2 0 R>>");
  add("<</Type /Pages /Kids [" + contentStreams.map((_, i) => (4 + i * 2) + " 0 R").join(" ") + "] /Count " + contentStreams.length + ">>");
  add("<</Type /Font /Subtype /Type1 /BaseFont /Helvetica>>");
  contentStreams.forEach((c, i) => {
    add("<</Type /Page /Parent 2 0 R /Resources <</Font <</F1 3 0 R>>>> /Contents " + (5 + i * 2) + " 0 R>>");
    const raw = Buffer.from(c, "latin1"), data = flate ? zlib.deflateSync(raw) : raw;
    objs.push({ stream: data, dict: "/Length " + data.length + (flate ? " /Filter /FlateDecode" : "") });
  });
  const parts = [Buffer.from("%PDF-1.4\n")];
  objs.forEach((o, i) => {
    if (typeof o === "string") parts.push(Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`));
    else parts.push(Buffer.from(`${i + 1} 0 obj\n<<${o.dict}>>\nstream\n`), o.stream, Buffer.from("\nendstream\nendobj\n"));
  });
  parts.push(Buffer.from("trailer\n<</Root 1 0 R>>\n%%EOF"));
  return Buffer.concat(parts);
}
// minimal docx (zip with stored + deflated entries)
function zip(files) {
  const locals = [], central = []; let off = 0;
  for (const [name, data] of Object.entries(files)) {
    const nb = Buffer.from(name), comp = zlib.deflateRawSync(data), crc = zlib.crc32(data);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nb.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, nb, comp); central.push(ch, nb); off += 30 + nb.length + comp.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

const docx = (paragraphs) => zip({ "[Content_Types].xml": Buffer.from("<x/>"), "word/document.xml": Buffer.from("<w:document><w:body>" + paragraphs.map((p) => "<w:p><w:r><w:t>" + p + "</w:t></w:r></w:p>").join("") + "</w:body></w:document>") });
module.exports = { pdf, zip, docx };
