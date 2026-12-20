// Dependency-free text extraction for .docx and .pdf (Node's built-in zlib only).
// PDF support covers text-based PDFs (including compressed object streams and ToUnicode fonts).
// Scanned PDFs (pictures of pages) have no text to extract and are reported as such.
const zlib = require("zlib");

// ---------- ZIP (for .docx) ----------
function unzip(buf) {
  let e = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error("Not a zip/Word file");
  const n = buf.readUInt16LE(e + 10); let p = buf.readUInt32LE(e + 16);
  const files = {};
  for (let i = 0; i < n && buf.readUInt32LE(p) === 0x02014b50; i++) {
    const nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32);
    files[buf.toString("utf8", p + 46, p + 46 + nl)] = { method: buf.readUInt16LE(p + 10), csize: buf.readUInt32LE(p + 20), lho: buf.readUInt32LE(p + 42) };
    p += 46 + nl + xl + cl;
  }
  return {
    names: Object.keys(files),
    read(name) {
      const f = files[name]; if (!f) return null;
      const start = f.lho + 30 + buf.readUInt16LE(f.lho + 26) + buf.readUInt16LE(f.lho + 28);
      const data = buf.subarray(start, start + f.csize);
      return f.method === 0 ? data : zlib.inflateRawSync(data);
    },
  };
}
const ent = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&amp;/g, "&");

function docxText(buf) {
  const doc = unzip(buf).read("word/document.xml");
  if (!doc) throw new Error("Not a Word .docx document (word/document.xml missing)");
  let x = doc.toString("utf8");
  x = x.replace(/<w:instrText[\s\S]*?<\/w:instrText>/g, "").replace(/<w:delText[\s\S]*?<\/w:delText>/g, "")
    .replace(/<w:tab\/>/g, "\t").replace(/<w:(?:br|cr)\b[^>]*\/>/g, "\n").replace(/<\/w:p>/g, "\n").replace(/<\/w:tc>/g, "\t").replace(/<\/w:tr>/g, "\n");
  return { text: ent(x.replace(/<[^>]+>/g, "")).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim(), pages: null };
}

// ---------- PDF ----------
const isWs = (c) => c === " " || c === "\n" || c === "\r" || c === "\t" || c === "\f" || c === "\0";
const isDelim = (c) => "()<>[]{}/%".includes(c);

function* tokens(c) {
  let i = 0; const n = c.length;
  while (i < n) {
    const ch = c[i];
    if (isWs(ch)) { i++; continue; }
    if (ch === "%") { while (i < n && c[i] !== "\n" && c[i] !== "\r") i++; continue; }
    if (ch === "(") {
      let depth = 1, j = i + 1; const out = [];
      while (j < n) {
        const d = c[j];
        if (d === "\\") {
          const e = c[j + 1]; j += 2;
          if (e === "n") out.push(10); else if (e === "r") out.push(13); else if (e === "t") out.push(9); else if (e === "b") out.push(8); else if (e === "f") out.push(12);
          else if (e >= "0" && e <= "7") { let o = e; while (o.length < 3 && c[j] >= "0" && c[j] <= "7") o += c[j++]; out.push(parseInt(o, 8) & 255); }
          else if (e === "\r") { if (c[j] === "\n") j++; } else if (e === "\n") { /* line continuation */ }
          else if (e !== undefined) out.push(e.charCodeAt(0));
          continue;
        }
        if (d === "(") depth++;
        else if (d === ")") { depth--; if (!depth) { j++; break; } }
        out.push(d.charCodeAt(0) & 255); j++;
      }
      yield { t: "s", v: Buffer.from(out) }; i = j; continue;
    }
    if (ch === "<") {
      if (c[i + 1] === "<") {
        let depth = 0, j = i;
        while (j < n) { if (c[j] === "<" && c[j + 1] === "<") { depth++; j += 2; } else if (c[j] === ">" && c[j + 1] === ">") { depth--; j += 2; if (!depth) break; } else j++; }
        yield { t: "d" }; i = j; continue;
      }
      const j = c.indexOf(">", i), hex = c.slice(i + 1, j < 0 ? n : j).replace(/[^0-9a-fA-F]/g, "");
      yield { t: "s", v: Buffer.from(hex.length % 2 ? hex + "0" : hex, "hex") }; i = j < 0 ? n : j + 1; continue;
    }
    if (ch === "[" || ch === "]") { yield { t: ch }; i++; continue; }
    if (ch === "/") { let j = i + 1; while (j < n && !isWs(c[j]) && !isDelim(c[j])) j++; yield { t: "n", v: c.slice(i + 1, j) }; i = j; continue; }
    if (isDelim(ch)) { i++; continue; }
    let j = i; while (j < n && !isWs(c[j]) && !isDelim(c[j])) j++;
    const w = c.slice(i, j); i = j;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(w)) yield { t: "#", v: parseFloat(w) };
    else {
      yield { t: "o", v: w };
      if (w === "ID") { const m = /\sEI(?=\s|$)/.exec(c.slice(i)); i = m ? i + m.index + m[0].length : n; } // skip inline image bytes
    }
  }
}

function getVal(d, key) {
  const m = new RegExp("/" + key + "(?![A-Za-z0-9_.#-])\\s*").exec(d); if (!m) return null;
  const i = m.index + m[0].length; let j = i;
  if (d.startsWith("<<", i)) { let depth = 0; while (j < d.length) { if (d.startsWith("<<", j)) { depth++; j += 2; } else if (d.startsWith(">>", j)) { depth--; j += 2; if (!depth) break; } else j++; } return d.slice(i, j); }
  if (d[i] === "[") { let depth = 0; while (j < d.length) { if (d[j] === "[") depth++; else if (d[j] === "]") { depth--; if (!depth) { j++; break; } } j++; } return d.slice(i, j); }
  const r = /^(\d+)\s+\d+\s+R(?![A-Za-z])/.exec(d.slice(i, i + 40)); if (r) return r[0];
  const t = /^\/?[^\s/<>[\]()]+/.exec(d.slice(i, i + 200)); return t ? t[0] : null;
}

function parseCMap(txt) {
  const map = new Map(); let bpc = 1;
  const cs = /begincodespacerange([\s\S]*?)endcodespacerange/.exec(txt);
  if (cs) { const h = /<([0-9a-fA-F]+)>/.exec(cs[1]); if (h) bpc = Math.max(1, Math.round(h[1].length / 2)); }
  const u16 = (hex) => { if (hex.length <= 2) return String.fromCharCode(parseInt(hex, 16)); let o = ""; for (let i = 0; i + 4 <= hex.length; i += 4) o += String.fromCharCode(parseInt(hex.substr(i, 4), 16)); return o; };
  for (const sec of txt.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))
    for (const m of sec[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) map.set(parseInt(m[1], 16), u16(m[2]));
  for (const sec of txt.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
    for (const m of sec[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]+)>|\[([^\]]*)\])/g)) {
      const lo = parseInt(m[1], 16), hi = Math.min(parseInt(m[2], 16), lo + 65535);
      if (m[3] !== undefined) { const base = u16(m[3]); for (let c = lo; c <= hi; c++) map.set(c, base.slice(0, -1) + String.fromCharCode(base.charCodeAt(base.length - 1) + (c - lo))); }
      else { const list = [...m[4].matchAll(/<([0-9a-fA-F]+)>/g)].map((x) => u16(x[1])); list.forEach((s, k) => { if (lo + k <= hi) map.set(lo + k, s); }); }
    }
  return { map, bpc };
}

function pdfText(buf, opts = {}) {
  const s = buf.toString("latin1");
  if (s.indexOf("%PDF") < 0) throw new Error("Not a PDF file");
  if (/\/Encrypt\s*(?:\d+\s+\d+\s+R|<<)/.test(s)) throw new Error("This PDF is encrypted/password-protected, so its text cannot be read.");

  // 1. objects
  const objs = new Map(), re = /(\d+)\s+(\d+)\s+obj\b/g; let m;
  while ((m = re.exec(s))) {
    const start = re.lastIndex, sIdx = s.indexOf("stream", start), eIdx = s.indexOf("endobj", start);
    if (sIdx >= 0 && (eIdx < 0 || sIdx < eIdx)) {
      let ds = sIdx + 6; if (s[ds] === "\r") ds++; if (s[ds] === "\n") ds++;
      const es = s.indexOf("endstream", ds);
      objs.set(+m[1], { dict: s.slice(start, sIdx), stream: buf.subarray(ds, es < 0 ? buf.length : es) });
      re.lastIndex = es < 0 ? s.length : es + 9;
    } else { objs.set(+m[1], { dict: s.slice(start, eIdx < 0 ? s.length : eIdx), stream: null }); if (eIdx >= 0) re.lastIndex = eIdx + 6; }
  }
  const decode = (o) => {
    if (!o || !o.stream) return null;
    if (o.cache !== undefined) return o.cache;
    let out = null;
    const f = getVal(o.dict, "Filter");
    if (!f) out = o.stream;
    else if (/^\s*\/?FlateDecode\s*$|^\[\s*\/FlateDecode\s*\]$/.test(f) || f === "/Fl" || f === "/FlateDecode") {
      try { out = zlib.inflateSync(o.stream); } catch { try { out = zlib.inflateSync(o.stream, { finishFlush: zlib.constants.Z_SYNC_FLUSH }); } catch { out = null; } }
    }
    o.cache = out; return out;
  };
  // 2. compressed object streams
  for (const [, o] of [...objs]) {
    if (!/\/Type\s*\/ObjStm\b/.test(o.dict)) continue;
    const data = decode(o); if (!data) continue;
    const txt = data.toString("latin1"), N = +getVal(o.dict, "N") || 0, first = +getVal(o.dict, "First") || 0;
    const head = txt.slice(0, first).trim().split(/\s+/).map(Number), offs = [];
    for (let i = 0; i < N; i++) offs.push([head[i * 2], head[i * 2 + 1]]);
    offs.forEach(([num, off], i) => { if (!objs.has(num) || !objs.get(num).stream) objs.set(num, { dict: txt.slice(first + off, i + 1 < offs.length ? first + offs[i + 1][1] : txt.length), stream: null }); });
  }
  const refNum = (v) => { const r = v && /^(\d+)\s+\d+\s+R/.exec(v); return r ? +r[1] : null; };
  const resolve = (v) => { const n = refNum(v); return n != null ? (objs.get(n) || {}).dict || "" : v || ""; };

  // 3. pages in reading order
  let root = null;
  for (const [, o] of objs) if (/\/Type\s*\/Catalog\b/.test(o.dict)) { root = refNum(getVal(o.dict, "Pages")); break; }
  const pages = [];
  const walk = (n, inh, seen) => {
    const o = objs.get(n); if (!o || seen.has(n)) return; seen.add(n);
    const res = getVal(o.dict, "Resources") || inh;
    if (/\/Kids\b/.test(o.dict)) { for (const k of (getVal(o.dict, "Kids") || "").matchAll(/(\d+)\s+\d+\s+R/g)) walk(+k[1], res, seen); }
    else pages.push({ o, res });
  };
  if (root != null) walk(root, null, new Set());
  if (!pages.length) for (const [, o] of [...objs].sort((a, b) => a[0] - b[0])) if (/\/Type\s*\/Page\b/.test(o.dict)) pages.push({ o, res: getVal(o.dict, "Resources") });
  if (!pages.length) throw new Error("No pages found in this PDF");

  // 4. fonts
  const fontCache = new Map();
  const widthsOf = (o, cid) => {
    try {
      if (cid) {
        const dd = resolve(getVal(o.dict, "DescendantFonts")), dn = /(\d+)\s+\d+\s+R/.exec(dd), d = dn ? (objs.get(+dn[1]) || {}).dict || "" : dd;
        const dw = +getVal(d, "DW") || 1000, tk = resolve(getVal(d, "W")).match(/\[|\]|-?\d+\.?\d*/g) || [], map = new Map(); let i = 0;
        while (i < tk.length) {
          if (tk[i] === "[" || tk[i] === "]") { i++; continue; }
          const c1 = +tk[i];
          if (tk[i + 1] === "[") { i += 2; let c = c1; while (i < tk.length && tk[i] !== "]") map.set(c++, +tk[i++]); i++; }
          else { const c2 = +tk[i + 1], w = +tk[i + 2]; for (let c = c1; c <= c2 && c - c1 < 65536; c++) map.set(c, w); i += 3; }
        }
        return (code) => (map.has(code) ? map.get(code) : dw);
      }
      const fc = +getVal(o.dict, "FirstChar") || 0, arr = (resolve(getVal(o.dict, "Widths")).match(/-?\d+\.?\d*/g) || []).map(Number);
      return (code) => (arr.length && arr[code - fc] !== undefined ? arr[code - fc] : 500);
    } catch { return () => 500; }
  };
  const loadFont = (n) => {
    if (fontCache.has(n)) return fontCache.get(n);
    const o = objs.get(n); let f = null;
    if (o) {
      const cid = /\/Subtype\s*\/Type0\b/.test(o.dict), tu = refNum(getVal(o.dict, "ToUnicode"));
      f = { cid, map: null, bpc: cid ? 2 : 1, w: widthsOf(o, cid) };
      if (tu != null) { const d = decode(objs.get(tu)); if (d) { const cm = parseCMap(d.toString("latin1")); f.map = cm.map; f.bpc = cm.bpc; } }
    }
    fontCache.set(n, f); return f;
  };
  const fontsFor = (resStr) => {
    const out = {}, fd = resolve(getVal(resolve(resStr), "Font"));
    for (const x of fd.matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R/g)) out[x[1]] = loadFont(+x[2]);
    return out;
  };

  // 5. text from content streams
  const MAXCH = opts.maxChars || 2e6; let total = 0, garbled = 0;
  const run = (content, resStr, st, depth) => {
    const fonts = fontsFor(resStr); let stack = [], arr = null;
    const show = (buf) => {
      if (!buf) return; const f = st.font; let out = "";
      if (f && f.map) {
        for (let i = 0; i + f.bpc <= buf.length; i += f.bpc) {
          let code = 0; for (let k = 0; k < f.bpc; k++) code = code * 256 + buf[i + k];
          const u = f.map.get(code);
          if (u !== undefined) out += u; else if (f.bpc === 1 && code >= 32 && code < 127) out += String.fromCharCode(code);
        }
      } else if (f && f.cid) garbled += buf.length / 2; else out = buf.toString("latin1");
      if (!out) return;
      if (st.pend && st.has && (st.pend === "\n" || !(/\s/.test(st.tail) || /^\s/.test(out)))) st.out.push(st.pend);
      st.pend = null; st.out.push(out); st.has = true; st.tail = out[out.length - 1]; total += out.length;
      let adv = 0;
      if (f && f.w) { const b = f.bpc || 1; for (let i = 0; i + b <= buf.length; i += b) { let code = 0; for (let k = 0; k < b; k++) code = code * 256 + buf[i + k]; adv += f.w(code); } } else adv = buf.length * 500;
      st.adv += (adv / 1000) * st.fs * st.sa; st.penX = st.lx + st.adv; st.sy = st.y;
    };
    const moved = () => {
      st.adv = 0; // (gap below is measured against where the previous text ended)
      if (st.sy === null) return;
      const fsz = st.fs * Math.abs(st.sd || 1), dy = Math.abs(st.y - st.sy);
      if (dy > Math.max(1, 0.35 * fsz)) { st.pend = "\n"; return; }
      const gap = st.lx - st.penX, u = st.fs * Math.abs(st.sa || 1);
      st.pend = gap > 0.15 * u || gap < -0.5 * u ? " " : null;
    };
    const nums = (k) => stack.filter((t) => t.t === "#").slice(-k).map((t) => t.v);
    for (const t of tokens(content)) {
      if (total > MAXCH) break;
      if (t.t === "[") { arr = []; continue; }
      if (t.t === "]") { stack.push({ t: "a", v: arr || [] }); arr = null; continue; }
      if (t.t !== "o") { (arr || stack).push(t); continue; }
      const last = stack[stack.length - 1];
      switch (t.v) {
        case "BT": st.lx = 0; st.y = 0; st.sa = 1; st.sd = 1; st.adv = 0; break;
        case "Tf": { const nm = stack.filter((x) => x.t === "n").pop(), [sz] = nums(1); st.font = nm ? fonts[nm.v] || null : null; if (sz) st.fs = Math.abs(sz); break; }
        case "TL": { const [l] = nums(1); if (l !== undefined) st.lead = l; break; }
        case "Td": case "TD": { const [tx, ty] = nums(2); if (ty !== undefined) { st.lx += tx * st.sa; st.y += ty * st.sd; if (t.v === "TD") st.lead = -ty; moved(); } break; }
        case "Tm": { const v = nums(6); if (v.length === 6) { st.sa = v[0] || v[1] || 1; st.sd = v[3] || v[2] || 1; st.lx = v[4]; st.y = v[5]; moved(); } break; }
        case "T*": st.y -= (st.lead || 12) * st.sd; moved(); break;
        case "Tj": if (last && last.t === "s") show(last.v); break;
        case "'": case '"': st.y -= (st.lead || 12) * st.sd; moved(); if (last && last.t === "s") show(last.v); break;
        case "TJ": if (last && last.t === "a") for (const el of last.v) { if (el.t === "s") show(el.v); else if (el.t === "#") { st.adv -= (el.v / 1000) * st.fs * st.sa; if (el.v < -250 && st.has) st.pend = st.pend || " "; } } break;
        case "Do": {
          const nm = stack.filter((x) => x.t === "n").pop();
          if (nm && depth < 3) {
            const xo = resolve(getVal(resolve(resStr), "XObject")), mm = new RegExp("/" + nm.v.replace(/[^\w]/g, "\\$&") + "\\s+(\\d+)\\s+\\d+\\s+R").exec(xo);
            const xobj = mm && objs.get(+mm[1]);
            if (xobj && /\/Subtype\s*\/Form\b/.test(xobj.dict)) { const d = decode(xobj); if (d) run(d.toString("latin1"), getVal(xobj.dict, "Resources") || resStr, st, depth + 1); }
          }
          break;
        }
        default: break;
      }
      stack = [];
    }
  };

  const pieces = []; let pageCount = 0;
  for (const { o, res } of pages.slice(0, opts.maxPages || 500)) {
    pageCount++;
    const cv = getVal(o.dict, "Contents") || "", refs = [];
    const cn = refNum(cv);
    if (cn != null && objs.get(cn) && !objs.get(cn).stream && /^\s*\[/.test(objs.get(cn).dict)) for (const r of objs.get(cn).dict.matchAll(/(\d+)\s+\d+\s+R/g)) refs.push(+r[1]);
    else if (cn != null) refs.push(cn);
    else for (const r of cv.matchAll(/(\d+)\s+\d+\s+R/g)) refs.push(+r[1]);
    const st = { out: [], pend: null, has: false, tail: "", lx: 0, y: 0, sa: 1, sd: 1, fs: 10, adv: 0, penX: 0, sy: null, lead: 0, font: null };
    const content = refs.map((n) => decode(objs.get(n))).filter(Boolean).map((b) => b.toString("latin1")).join("\n");
    run(content, res, st, 0);
    pieces.push(st.out.join(""));
    if (total > MAXCH) break;
  }
  const text = pieces.map((p) => p.trim()).filter(Boolean).join("\n\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n");
  const result = { text, pages: pageCount };
  if (text.replace(/\s/g, "").length < 20 * Math.min(pageCount, 3) && !garbled) result.warning = "No selectable text found. This looks like a scanned (picture-only) PDF. Attach pages as images instead and use a vision model.";
  else if (garbled > 40 && garbled > text.length / 2) result.warning = "Much of this PDF uses fonts without a text map, so some or all text could not be read.";
  return result;
}

const DOC_EXT = new Set([".pdf", ".docx"]);
function extractDoc(name, buf, opts) {
  const ext = String(name).toLowerCase().replace(/^.*(\.[^.]+)$/, "$1");
  if (ext === ".docx") return docxText(buf);
  if (ext === ".pdf") return pdfText(buf, opts);
  throw new Error("Unsupported document type: " + ext);
}

module.exports = { extractDoc, docxText, pdfText, unzip, DOC_EXT };
