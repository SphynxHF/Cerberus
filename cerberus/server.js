// Cerberus server. No dependencies. Node 18+.
// Serves public/index.html, proxies /api/* to Ollama, and runs agent tools inside a workspace folder.
//   node server.js
//   WORKSPACE=C:\path\to\folder PORT=3030 OLLAMA_URL=http://127.0.0.1:11434 node server.js
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { exec } = require("child_process");
const { createMcp } = require("./mcp");
const { createAgents } = require("./agents");
const { createCloud, PRESETS } = require("./cloud");
const { extractDoc, DOC_EXT } = require("./extract");
const { createUpdater } = require("./updater");
const { createImageGen } = require("./imagegen");

let CONFIG = {}; // written by install.ps1: { model, embedModel }
try { CONFIG = JSON.parse(fs.readFileSync(path.join(__dirname, "config.json"), "utf8").replace(/^\uFEFF/, "")); } catch {}
const PORT = Number(process.env.PORT || 3030);
const HOST = "127.0.0.1"; // localhost only, on purpose: tools can write files and run commands
const OLLAMA = new URL(process.env.OLLAMA_URL || "http://127.0.0.1:11434");
const PUBLIC = path.join(__dirname, "public");
const ROOT = path.resolve(process.env.WORKSPACE || path.join(__dirname, "workspace"));
fs.mkdirSync(ROOT, { recursive: true });
const TOKEN = crypto.randomBytes(24).toString("hex"); // new every start; page gets it, other sites can't
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };

// ---------- change journal (powers the Changes view and Undo) ----------
const JOURNAL_FILE = path.join(ROOT, ".cerberus-changes.json");
let journal = []; try { journal = JSON.parse(fs.readFileSync(JOURNAL_FILE, "utf8")); } catch {}
const MAXSAVE = 200000;
function record(rel, before, after, by) {
  const big = (before || "").length > MAXSAVE || after.length > MAXSAVE;
  journal.push({ id: "c" + Date.now().toString(36) + journal.length, at: Date.now(), path: rel.replace(/\\/g, "/"), kind: before === null ? "create" : "modify", by: by || "chat", before: big ? null : before, after: big ? null : after, big, undone: false });
  if (journal.length > 200) journal = journal.slice(-200);
  try { fs.mkdirSync(ROOT, { recursive: true }); fs.writeFileSync(JOURNAL_FILE, JSON.stringify(journal)); } catch {}
}
function lineDiff(before, after) {
  const a = (before || "").split("\n"), b = after.split("\n");
  let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let ea = a.length, eb = b.length; while (ea > i && eb > i && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const ctxB = a.slice(Math.max(0, i - 2), i).map((l) => "  " + l), ctxA = a.slice(ea, ea + 2).map((l) => "  " + l);
  const out = ctxB.concat(a.slice(i, ea).map((l) => "- " + l), b.slice(i, eb).map((l) => "+ " + l), ctxA);
  return out.length > 60 ? out.slice(0, 60).join("\n") + "\n  …(" + (out.length - 60) + " more lines)" : out.join("\n");
}
const journalView = () => journal.slice().reverse().map((c) => ({ id: c.id, at: c.at, path: c.path, kind: c.kind, by: c.by, undone: c.undone, big: c.big, diff: c.big ? "(file too large to show)" : lineDiff(c.before, c.after) }));

// ---------- vision models (Ollama reports a "vision" capability per model) ----------
const IMG_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"]);
const VISION_NAME = /vl\b|vision|llava|gemma3|minicpm-v|moondream|bakllava|-vl:|qwen2\.5vl|qwen3-vl/i;
const VISION_PREF = [/qwen3-vl|qwen2\.5vl/i, /gemma3/i, /llama3\.2-vision/i, /minicpm-v/i, /llava/i];
const VISION_RECOMMENDED = [
  { name: "gemma3:4b", size: "3.3 GB", note: "fast, good all-round vision; fits easily next to your chat model" },
  { name: "qwen2.5vl:7b", size: "6.0 GB", note: "best at reading text, screenshots and documents; needs a bigger GPU" },
];
let visionCache = { at: 0, models: [] };
async function visionModels(force) {
  if (!force && Date.now() - visionCache.at < 30000) return visionCache.models;
  let names = [];
  try { names = ((await (await fetch(OLLAMA.origin + "/api/tags")).json()).models || []).map((m) => m.name).filter((n) => !/embed/i.test(n)); } catch { return []; }
  const out = [];
  for (const n of names) {
    let caps = null;
    try { caps = (await (await fetch(OLLAMA.origin + "/api/show", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: n }) })).json()).capabilities || null; } catch {}
    if (Array.isArray(caps) ? caps.includes("vision") : VISION_NAME.test(n)) out.push(n);
  }
  visionCache = { at: Date.now(), models: out }; return out;
}
const pickVision = (list) => { for (const re of VISION_PREF) { const m = list.find((n) => re.test(n)); if (m) return m; } return list[0] || ""; };

// ---------- tools ----------
const safe = (p = ".") => {
  const full = path.resolve(ROOT, String(p));
  const rel = path.relative(ROOT, full);
  if (rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("Path is outside the workspace");
  return full;
};
const cap = (s, n = 12000) => (s.length > n ? s.slice(0, n) + `\n…[truncated ${s.length - n} chars]` : s);
const SKIP = new Set(["node_modules", ".git"]);

const imagegen = createImageGen({ file: process.env.IMAGEGEN_FILE || path.join(__dirname, "imagegen.json") });
async function makeImage(args) {
  const g = await imagegen.generate(args);
  const dir = path.join(ROOT, "generated"); await fs.promises.mkdir(dir, { recursive: true });
  const slug = String(g.prompt).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "image";
  const rel = "generated/" + new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "") + "-" + slug + ".png";
  await fs.promises.writeFile(path.join(ROOT, rel), g.buffer);
  return { rel, width: g.width, height: g.height, steps: g.steps, seed: g.seed };
}

const TOOLS = {
  generate_image: {
    approval: false,
    description: "Generate a new image from a text description using the local image engine (Stable Diffusion via Forge, AUTOMATIC1111 or ComfyUI). Saves a PNG in the generated/ folder and returns its path. Write a detailed prompt: subject, style, lighting, composition. Takes from several seconds to a few minutes.",
    parameters: { type: "object", properties: { prompt: { type: "string", description: "What the image should show" }, negative_prompt: { type: "string", description: "What to avoid, optional" }, width: { type: "number", description: "Pixels, default from settings, multiple of 8" }, height: { type: "number" }, seed: { type: "number", description: "Repeat a previous result by reusing its seed" } }, required: ["prompt"] },
    run: async (a) => { const m = await makeImage(a); return `Saved ${m.rel} (${m.width}x${m.height}, ${m.steps} steps, seed ${m.seed}). Tell the user the file path.`; },
  },
  list_dir: {
    approval: false,
    description: "List files and folders in a directory of the workspace. Paths are relative to the workspace root.",
    parameters: { type: "object", properties: { path: { type: "string", description: "Directory, default '.'" } } },
    run: async ({ path: p = "." }) => {
      const ents = await fs.promises.readdir(safe(p), { withFileTypes: true });
      return ents.map((e) => (e.isDirectory() ? e.name + "/" : e.name)).join("\n") || "(empty)";
    },
  },
  read_file: {
    approval: false,
    description: "Read a file from the workspace: text files, plus the text of .pdf and .docx documents. Returns 12000 characters at a time; use offset to continue a long file.",
    parameters: { type: "object", properties: { path: { type: "string" }, offset: { type: "number", description: "Character to start from, default 0" } }, required: ["path"] },
    run: async ({ path: p, offset }) => {
      const f = safe(p), start = Math.max(0, parseInt(offset, 10) || 0);
      let text, note = "";
      if (DOC_EXT.has(path.extname(f).toLowerCase())) { const d = extractDoc(f, await fs.promises.readFile(f)); text = d.text; if (d.warning) note = "[note: " + d.warning + "]\n"; }
      else text = await fs.promises.readFile(f, "utf8");
      const chunk = text.slice(start, start + 12000);
      return note + chunk + (text.length > start + 12000 ? `\n…[truncated; ${text.length - start - 12000} more characters, call read_file again with offset ${start + 12000}]` : "");
    },
  },
  search_files: {
    approval: false,
    description: "Case-insensitive text search across files in the workspace. Returns file:line: text.",
    parameters: { type: "object", properties: { query: { type: "string" }, path: { type: "string", description: "Folder to search, default '.'" } }, required: ["query"] },
    run: async ({ query, path: p = "." }) => {
      const q = String(query).toLowerCase(), out = [];
      const walk = async (dir) => {
        for (const e of await fs.promises.readdir(dir, { withFileTypes: true })) {
          if (out.length >= 60) return;
          if (SKIP.has(e.name) || e.name.startsWith(".")) continue;
          const f = path.join(dir, e.name);
          if (e.isDirectory()) await walk(f);
          else {
            const st = await fs.promises.stat(f);
            if (st.size > 1e6) continue;
            const txt = await fs.promises.readFile(f, "utf8").catch(() => "");
            if (txt.includes("\u0000")) continue;
            txt.split("\n").forEach((l, i) => {
              if (out.length < 60 && l.toLowerCase().includes(q)) out.push(`${path.relative(ROOT, f)}:${i + 1}: ${l.trim().slice(0, 200)}`);
            });
          }
        }
      };
      await walk(safe(p));
      return out.join("\n") || "No matches";
    },
  },
  write_file: {
    approval: true,
    description: "Create or overwrite a text file in the workspace. Creates parent folders. Requires user approval.",
    parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
    run: async ({ path: p, content }, ctx) => {
      const f = safe(p);
      let before = null; try { before = await fs.promises.readFile(f, "utf8"); } catch {}
      await fs.promises.mkdir(path.dirname(f), { recursive: true });
      await fs.promises.writeFile(f, String(content ?? ""), "utf8");
      record(path.relative(ROOT, f), before, String(content ?? ""), ctx && ctx.by);
      return `Wrote ${Buffer.byteLength(String(content ?? ""))} bytes to ${path.relative(ROOT, f)}`;
    },
  },
  edit_file: {
    approval: true,
    description: "Edit a file by replacing exact text. old_text must appear exactly once in the file (include enough surrounding lines to be unique). Prefer this over write_file for changes to existing files. Requires user approval.",
    parameters: { type: "object", properties: { path: { type: "string" }, old_text: { type: "string" }, new_text: { type: "string", description: "Replacement; empty string deletes old_text" } }, required: ["path", "old_text", "new_text"] },
    run: async ({ path: p, old_text, new_text }, ctx) => {
      const f = safe(p);
      const src = await fs.promises.readFile(f, "utf8");
      const oldT = String(old_text ?? "");
      if (!oldT) throw new Error("old_text is empty");
      const n = src.split(oldT).length - 1;
      if (n === 0) throw new Error("old_text not found. Read the file again and copy the text exactly (whitespace matters).");
      if (n > 1) throw new Error(`old_text appears ${n} times; include more surrounding context so it is unique.`);
      const next = src.replace(oldT, () => String(new_text ?? ""));
      await fs.promises.writeFile(f, next, "utf8");
      record(path.relative(ROOT, f), src, next, ctx && ctx.by);
      return `Edited ${path.relative(ROOT, f)} (1 replacement)`;
    },
  },
  describe_image: {
    approval: false,
    description: "Look at an image file in the workspace (png, jpg, gif, webp, bmp) using a local vision model and answer a question about it. By default it describes the image and transcribes any visible text. Uploaded images are saved in the uploads/ folder.",
    parameters: { type: "object", properties: { path: { type: "string" }, question: { type: "string", description: "What to look for in the image" } }, required: ["path"] },
    run: async ({ path: p, question }) => {
      const f = safe(p);
      if (!IMG_EXT.has(path.extname(f).toLowerCase())) throw new Error("Not an image file (png, jpg, gif, webp, bmp)");
      const data = await fs.promises.readFile(f);
      if (data.length > 12e6) throw new Error("Image is larger than 12 MB");
      const models = await visionModels();
      if (!models.length) throw new Error("No vision model is installed. In Cerberus open Settings > Vision and install one, or run: ollama pull gemma3:4b");
      const body = { model: pickVision(models), stream: false, options: { temperature: 0.2, num_ctx: 4096 }, messages: [{ role: "user", content: String(question || "Describe this image in detail. Transcribe any visible text exactly."), images: [data.toString("base64")] }] };
      const j = await chatOnce(body);
      return cap((j.message && j.message.content) || "(the model returned no description)");
    },
  },
  search_docs: {
    approval: false,
    description: "Semantic search over the indexed documents (files in the workspace, mainly the docs/ folder). Returns the most relevant passages with their file names. Use for questions about the user's notes and documents.",
    parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    run: async ({ query }) => {
      const res = await searchDocs(query, 5);
      return res.map((r, i) => `[${i + 1}] ${r.file} (score ${r.score.toFixed(2)})\n${r.text}`).join("\n\n---\n\n") || "No relevant passages.";
    },
  },
  run_command: {
    approval: true,
    description: `Run a shell command (${process.platform === "win32" ? "PowerShell" : "sh"}) with the workspace as the working directory. 30 second limit. Requires user approval.`,
    parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
    run: ({ command }) =>
      new Promise((resolve) => {
        exec(String(command), { cwd: ROOT, timeout: 30000, maxBuffer: 1e6, shell: process.platform === "win32" ? "powershell.exe" : "/bin/sh" },
          (err, stdout, stderr) => resolve(cap(`${stdout || ""}${stderr ? "\n[stderr]\n" + stderr : ""}${err ? `\n[exit: ${err.killed ? "timed out" : err.code}]` : ""}`.trim() || "(no output)")));
      }),
  },
};

// ---------- document Q&A (local embeddings via Ollama) ----------
// Index = every text file in the workspace (upload puts files in workspace/docs). Stored in .panel-index.json.
// Needs an embedding model:  ollama pull nomic-embed-text   (override with EMBED_MODEL)
const EMBED_MODEL = process.env.EMBED_MODEL || CONFIG.embedModel || "nomic-embed-text";
const INDEX_FILE = path.join(ROOT, ".panel-index.json");
const TEXT_EXT = new Set([".txt", ".md", ".markdown", ".rst", ".json", ".csv", ".log", ".ini", ".cfg", ".yml", ".yaml", ".toml", ".xml", ".html", ".css", ".js", ".ts", ".tsx", ".jsx", ".py", ".c", ".h", ".cpp", ".hpp", ".cs", ".sql", ".sh", ".ps1", ".bat", ".uproject", ".uplugin"]);
let index = (() => { try { return JSON.parse(fs.readFileSync(INDEX_FILE, "utf8")); } catch { return { model: EMBED_MODEL, files: {} }; } })();

const normVec = (v) => { const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1; return v.map((x) => +(x / n).toFixed(5)); };
async function embed(texts, kind) {
  const pre = /nomic/i.test(EMBED_MODEL) ? (kind === "query" ? "search_query: " : "search_document: ") : "";
  let r;
  try {
    r = await fetch(new URL("/api/embed", OLLAMA), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: EMBED_MODEL, input: texts.map((t) => pre + t) }) });
  } catch { throw new Error("Cannot reach Ollama at " + OLLAMA.origin); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.embeddings) throw new Error((j.error || `Embedding failed (${r.status})`) + `. Try: ollama pull ${EMBED_MODEL}`);
  return j.embeddings.map(normVec);
}
function chunkText(text) {
  const out = []; let cur = "";
  const push = () => { if (cur.trim()) out.push(cur.trim()); cur = ""; };
  for (const para of text.split(/\n{2,}/)) {
    if (para.length > 1200) { push(); for (let i = 0; i < para.length; i += 1000) out.push(para.slice(i, i + 1200).trim()); continue; }
    if (cur.length + para.length > 900) push();
    cur += (cur ? "\n\n" : "") + para;
  }
  push();
  return out.filter(Boolean);
}
async function listTextFiles() {
  const out = [];
  const walk = async (dir) => {
    for (const e of await fs.promises.readdir(dir, { withFileTypes: true })) {
      if (SKIP.has(e.name) || e.name.startsWith(".")) continue;
      const f = path.join(dir, e.name);
      if (e.isDirectory()) await walk(f);
      else if (TEXT_EXT.has(path.extname(e.name).toLowerCase()) || DOC_EXT.has(path.extname(e.name).toLowerCase())) {
        const st = await fs.promises.stat(f);
        if (st.size <= (DOC_EXT.has(path.extname(e.name).toLowerCase()) ? 25e6 : 2e6)) out.push({ f, rel: path.relative(ROOT, f).replace(/\\/g, "/"), mtime: st.mtimeMs, size: st.size });
      }
    }
  };
  await walk(ROOT);
  return out;
}
async function indexDocs() {
  if (index.model !== EMBED_MODEL) index = { model: EMBED_MODEL, files: {} };
  const files = await listTextFiles(), seen = new Set(), warnings = []; let embedded = 0, skipped = 0;
  for (const { f, rel, mtime, size } of files) {
    seen.add(rel);
    const old = index.files[rel];
    if (old && old.mtime === mtime && old.size === size) { skipped++; continue; }
    let text = "";
    if (DOC_EXT.has(path.extname(f).toLowerCase())) {
      try { const d = extractDoc(f, await fs.promises.readFile(f)); text = d.text; if (d.warning) warnings.push(rel + ": " + d.warning); }
      catch (e) { warnings.push(rel + ": " + e.message); }
    } else text = await fs.promises.readFile(f, "utf8");
    const pieces = chunkText(text), chunks = [];
    for (let i = 0; i < pieces.length; i += 16) {
      const batch = pieces.slice(i, i + 16);
      const vecs = await embed(batch.map((t) => `${rel}\n${t}`), "doc");
      batch.forEach((text, k) => chunks.push({ text, vec: vecs[k] }));
    }
    index.files[rel] = { mtime, size, chunks }; embedded++;
  }
  for (const rel of Object.keys(index.files)) if (!seen.has(rel)) delete index.files[rel];
  await fs.promises.writeFile(INDEX_FILE, JSON.stringify(index));
  return { ...docStatus(), embedded, unchanged: skipped, warnings };
}
function docStatus() {
  const names = Object.keys(index.files);
  return { model: EMBED_MODEL, files: names.length, chunks: names.reduce((n, k) => n + index.files[k].chunks.length, 0), names };
}
async function searchDocs(query, k = 5) {
  if (!docStatus().chunks) throw new Error("No documents indexed yet. Click 'Index docs' in Settings (or add files to the docs folder first).");
  const [q] = await embed([String(query)], "query");
  const hits = [];
  for (const [file, d] of Object.entries(index.files)) for (const c of d.chunks) {
    let s = 0; for (let i = 0; i < q.length; i++) s += q[i] * c.vec[i];
    hits.push({ file, text: c.text, score: s });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, Math.min(Math.max(+k || 5, 1), 10));
}

// ---------- MCP servers (see mcp.js) ----------
const mcp = createMcp({ configPath: process.env.MCP_CONFIG || path.join(__dirname, "mcp.json"), cwd: ROOT });
const allToolDefs = () => Object.entries(TOOLS).map(([name, t]) => ({ name, approval: t.approval, source: "builtin", schema: { type: "function", function: { name, description: t.description, parameters: t.parameters } } })).concat(mcp.toolDefs());
const execTool = async (name, args, ctx) => {
  if (mcp.has(name)) return mcp.call(name, args);
  const tool = TOOLS[name]; if (!tool) throw new Error(`Unknown tool: ${name}`);
  return tool.run(args, ctx || { by: "chat" });
};
// Scheduled bots have no browser to pick a model: use config.json, else the first installed chat model.
let firstModel = "";
const refreshModel = () => fetch(OLLAMA.origin + "/api/tags").then((r) => r.json()).then((j) => { const m = (j.models || []).map((x) => x.name).find((n) => !/embed/i.test(n)); if (m) firstModel = m; }).catch(() => {});
const cloud = createCloud({ file: process.env.PROVIDERS_FILE || path.join(__dirname, "providers.json") });
// One non-streaming chat call, local or cloud (used by background bots).
const chatOnce = async (body, signal) => {
  if (cloud.isCloud(body.model)) return cloud.chatOnce(body, signal);
  const r = await fetch(OLLAMA.origin + "/api/chat", { method: "POST", signal, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error || r.statusText);
  return j;
};
const bots = createAgents({ chatOnce, root: ROOT, schedFile: process.env.SCHEDULES_FILE || path.join(__dirname, "schedules.json"), file: process.env.AGENTS_FILE || path.join(__dirname, "agents.json"), defaultModel: () => { refreshModel(); return CONFIG.model || firstModel; }, getToolDefs: allToolDefs, execTool });
const stopMcp = () => { try { bots.cancelAll(); mcp.stopAll(); } catch {} };
// Restart after an update. Under Start.bat/start.ps1 (CERBERUS_SUPERVISED) exit code 75 means "start me again";
// otherwise start a detached copy a moment after this one has released the port.
const updater = createUpdater({
  root: __dirname,
  runningTasks: () => bots.list().filter((t) => t.status === "running" || t.status === "waiting").length,
  restart: () => {
    stopMcp();
    if (process.env.CERBERUS_SUPERVISED) process.exit(75);
    const code = "setTimeout(()=>require('child_process').spawn(process.execPath,['server.js'],{cwd:process.argv[1],detached:true,stdio:'ignore',windowsHide:true}).unref(),1500)";
    require("child_process").spawn(process.execPath, ["-e", code, __dirname], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    process.exit(0);
  },
});
process.on("exit", stopMcp);
process.on("SIGINT", () => { stopMcp(); process.exit(0); });
process.on("SIGTERM", () => { stopMcp(); process.exit(0); });

// ---------- http ----------
const json = (res, code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
const readBody = (req, limit = 5e6) => new Promise((ok, no) => {
  let b = ""; req.on("data", (d) => { b += d; if (b.length > limit) { no(new Error("too large")); req.destroy(); } });
  req.on("end", () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { no(e); } });
});

http.createServer(async (req, res) => {
  // Block DNS-rebinding / cross-site calls: only accept our own host name.
  if (!ALLOWED_HOSTS.has(req.headers.host)) { res.writeHead(403); return res.end("Forbidden host"); }
  const url = req.url.split("?")[0];

  if (url.startsWith("/panel/")) {
    if (req.headers["x-panel-token"] !== TOKEN) return json(res, 403, { error: "bad token" });
    if (url === "/panel/tools") {
      return json(res, 200, {
        workspace: ROOT,
        defaultModel: CONFIG.model || "",
        embedModel: EMBED_MODEL,
        tools: allToolDefs(),
      });
    }
    if (url === "/panel/agents/starters" && req.method === "GET") return json(res, 200, { agents: bots.starters() });
    if (url === "/panel/agents" && req.method === "GET") return json(res, 200, { agents: bots.load() });
    if (url === "/panel/changes" && req.method === "GET") return json(res, 200, { changes: journalView() });
    if (url === "/panel/providers" && req.method === "GET") return json(res, 200, { providers: cloud.publicView(), presets: PRESETS });
    if (url === "/panel/models" && req.method === "GET") return json(res, 200, { cloud: cloud.models() });
    if (url === "/panel/schedules" && req.method === "GET") return json(res, 200, { schedules: bots.loadScheds() });
    if (url === "/panel/tasks" && req.method === "GET") return json(res, 200, { tasks: bots.list() });
    if (url === "/panel/mcp/status") return json(res, 200, { servers: mcp.status() });
    if (url === "/panel/mcp/config" && req.method === "GET") return json(res, 200, { text: mcp.readConfigText() });
    if (url === "/panel/docs/list") return json(res, 200, docStatus());
    if (url === "/panel/update" && req.method === "GET") return json(res, 200, updater.state());
    if (url === "/panel/imagegen" && req.method === "GET") return json(res, 200, await imagegen.status());
    if (url === "/panel/file" && req.method === "GET") { // serve a workspace image to the page (needs the token header)
      const q = new URL(req.url, "http://x").searchParams.get("path") || "";
      let f; try { f = safe(q); } catch { return json(res, 400, { error: "bad path" }); }
      const ext = path.extname(f).toLowerCase();
      if (!IMG_EXT.has(ext)) return json(res, 400, { error: "images only" });
      try { const d = await fs.promises.readFile(f); res.writeHead(200, { "content-type": { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp" }[ext], "cache-control": "no-store", "x-content-type-options": "nosniff" }); return res.end(d); }
      catch { return json(res, 404, { error: "not found" }); }
    }
    if (url === "/panel/vision" && req.method === "GET") { const models = await visionModels(true); return json(res, 200, { models, preferred: pickVision(models), recommended: VISION_RECOMMENDED }); }
    if (req.method !== "POST") return json(res, 405, { error: "POST only" });
    try {
      const body = await readBody(req, url === "/panel/upload" ? 4.5e7 : 5e6);
      if (url === "/panel/docs/index") return json(res, 200, await indexDocs());
      if (url === "/panel/docs/search") return json(res, 200, { results: await searchDocs(body.query, body.k) });
      if (url === "/panel/upload") {
        // body: { name, content } for text, or { name, b64 } for binary files (PDF, Word, images)
        const name = path.basename(String(body.name || "file")).replace(/[^\w.\- ()[\]]/g, "_").slice(0, 120) || "file", ext = path.extname(name).toLowerCase();
        const data = body.b64 ? Buffer.from(String(body.b64), "base64") : Buffer.from(String(body.content ?? ""), "utf8");
        const put = async (dir, fname) => { await fs.promises.mkdir(path.join(ROOT, dir), { recursive: true }); await fs.promises.writeFile(path.join(ROOT, dir, fname), data); return dir + "/" + fname; };
        if (IMG_EXT.has(ext)) {
          if (data.length > 12e6) return json(res, 200, { error: `${name} is larger than 12 MB` });
          return json(res, 200, { kind: "image", saved: await put("uploads", body.unique ? Date.now().toString(36) + "-" + name : name), bytes: data.length });
        }
        if (DOC_EXT.has(ext)) {
          if (data.length > 25e6) return json(res, 200, { error: `${name} is larger than 25 MB` });
          let d; try { d = extractDoc(name, data); } catch (e) { return json(res, 200, { error: `${name}: ${e.message}` }); }
          return json(res, 200, { kind: "doc", saved: await put("docs", name), chars: d.text.length, pages: d.pages, warning: d.warning || "", text: d.text.slice(0, 60000) });
        }
        if (TEXT_EXT.has(ext)) {
          if (data.length > 5e6) return json(res, 200, { error: `${name} is larger than 5 MB` });
          const text = data.toString("utf8");
          return json(res, 200, { kind: "text", saved: await put("docs", name), chars: text.length, text: text.slice(0, 60000) });
        }
        return json(res, 200, { error: `Unsupported file type: ${name}. Supported: text and code files, PDF, Word (.docx), and images (png, jpg, gif, webp, bmp).` });
      }
      if (url === "/panel/mcp/config") { mcp.writeConfigText(body.text); mcp.reload(); return json(res, 200, { servers: mcp.status() }); }
      if (url === "/panel/agents") return json(res, 200, { agents: bots.save(body.agents) });
      if (url === "/panel/changes/undo") {
        const c = journal.find((x) => x.id === body.id);
        if (!c) return json(res, 200, { error: "Unknown change" });
        if (c.undone) return json(res, 200, { error: "Already undone" });
        if (c.big) return json(res, 200, { error: "Too large to undo from here" });
        const f = safe(c.path); let cur = null; try { cur = await fs.promises.readFile(f, "utf8"); } catch {}
        if (cur !== c.after && !body.force) return json(res, 200, { error: "This file has changed since. Undoing would overwrite newer edits.", conflict: true });
        if (c.before === null) await fs.promises.rm(f, { force: true }); else await fs.promises.writeFile(f, c.before, "utf8");
        c.undone = true; try { fs.writeFileSync(JOURNAL_FILE, JSON.stringify(journal)); } catch {}
        return json(res, 200, { ok: true, changes: journalView() });
      }
      if (url === "/panel/update/check") return json(res, 200, await updater.check());
      if (url === "/panel/update/settings") return json(res, 200, updater.setCheck(body.check));
      if (url === "/panel/update/install") { try { return json(res, 200, await updater.install({ force: !!body.force })); } catch (e) { return json(res, 200, { error: e.message, needsForce: !!e.needsForce }); } }
      if (url === "/panel/update/rollback") { try { return json(res, 200, updater.rollback()); } catch (e) { return json(res, 200, { error: e.message }); } }
      if (url === "/panel/imagegen/start") { try { const o = await imagegen.start(); return json(res, 200, Object.assign(o, await imagegen.status())); } catch (e) { return json(res, 200, { error: e.message }); } }
      if (url === "/panel/imagegen/stop") { try { imagegen.stop(); return json(res, 200, await imagegen.status()); } catch (e) { return json(res, 200, { error: e.message }); } }
      if (url === "/panel/imagegen/settings") { try { imagegen.save(body); return json(res, 200, await imagegen.status()); } catch (e) { return json(res, 200, { error: e.message }); } }
      if (url === "/panel/providers") return json(res, 200, { providers: cloud.save(body.providers) });
      if (url === "/panel/schedules") return json(res, 200, { schedules: bots.saveScheds(body.schedules) });
      if (url === "/panel/schedules/run") { bots.runSchedNow(body.id); return json(res, 200, { ok: true }); }
      if (url === "/panel/tasks/start") return json(res, 200, { task: bots.start(body.agentId, body.goal, body.model) });
      if (url === "/panel/tasks/answer") return json(res, 200, { task: bots.answer(body.id, body.allow) });
      if (url === "/panel/tasks/cancel") return json(res, 200, { task: bots.cancel(body.id) });
      if (url === "/panel/mcp/reload") { mcp.reload(); return json(res, 200, { servers: mcp.status() }); }
      if (url !== "/panel/run") return json(res, 404, { error: "not found" });
      const { name, args } = body;
      const a = args && typeof args === "object" ? args : {};
      if (mcp.has(name)) return json(res, 200, { result: await mcp.call(name, a) });
      const tool = TOOLS[name];
      if (!tool) return json(res, 404, { error: `Unknown tool: ${name}` });
      const result = await tool.run(a, { by: "chat" });
      return json(res, 200, { result });
    } catch (e) { return json(res, 200, { error: e.message }); } // tool errors go back to the model as text
  }

  if (url === "/api/chat" && req.method === "POST") {
    // Cloud models (ids starting "cloud:") are translated here; everything else goes straight to Ollama.
    let raw = ""; try { raw = await new Promise((ok, no) => { let b = ""; req.on("data", (d) => { b += d; if (b.length > 2e7) { no(new Error("too large")); req.destroy(); } }); req.on("end", () => ok(b)); req.on("error", no); }); } catch { return json(res, 413, { error: "request too large" }); }
    let body = {}; try { body = JSON.parse(raw); } catch {}
    if (cloud.isCloud(body.model)) {
      const ac = new AbortController(); res.on("close", () => ac.abort());
      try {
        if (body.stream === false) return json(res, 200, await cloud.chatOnce(body, ac.signal));
        res.writeHead(200, { "content-type": "application/x-ndjson" });
        await cloud.chat(body, (j) => res.write(JSON.stringify(j) + "\n"), ac.signal);
      } catch (e) {
        if (ac.signal.aborted) return res.end();
        if (!res.headersSent) return json(res, 502, { error: e.message });
        res.write(JSON.stringify({ error: e.message }) + "\n");
      }
      return res.end();
    }
    const proxy = http.request({ host: OLLAMA.hostname, port: OLLAMA.port, path: req.url, method: "POST", headers: { ...req.headers, host: OLLAMA.host, origin: OLLAMA.origin, "content-length": Buffer.byteLength(raw) } }, (up) => { res.writeHead(up.statusCode || 502, up.headers); up.pipe(res); });
    proxy.on("error", () => json(res, 502, { error: "Cannot reach Ollama at " + OLLAMA.origin + ". Is it running?" }));
    res.on("close", () => proxy.destroy());
    return proxy.end(raw);
  }
  if (url.startsWith("/api/")) {
    const proxy = http.request(
      { host: OLLAMA.hostname, port: OLLAMA.port, path: req.url, method: req.method, headers: { ...req.headers, host: OLLAMA.host, origin: OLLAMA.origin } },
      (up) => { res.writeHead(up.statusCode || 502, up.headers); up.pipe(res); }
    );
    proxy.on("error", () => json(res, 502, { error: "Cannot reach Ollama at " + OLLAMA.origin + ". Is it running?" }));
    res.on("close", () => proxy.destroy()); // Stop button aborts generation upstream
    req.pipe(proxy);
    return;
  }

  const rel = url === "/" ? "index.html" : url.slice(1);
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, "utf8", (err, data) => {
    if (err) { res.writeHead(404); return res.end("Not found"); }
    res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" });
    res.end(data.replace("__PANEL_TOKEN__", TOKEN));
  });
}).listen(PORT, HOST, () => {
  console.log(`Cerberus: http://localhost:${PORT}\n  Ollama:    ${OLLAMA.origin}\n  Workspace: ${ROOT}`);
  mcp.reload();
  refreshModel().then(() => bots.startScheduler());
  updater.startAuto();   // start any MCP servers listed in mcp.json
});
