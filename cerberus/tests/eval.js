// Real-model agent evaluation. Runs a fixed set of small file tasks through the background-bot engine
// against your actual Ollama model and reports pass/fail and time.
//   node tests/eval.js                 (uses qwen3:8b)
//   node tests/eval.js --model qwen3:14b --only create,edit
const { spawn } = require("child_process");
const fs = require("fs"), os = require("os"), path = require("path");
const { pdf, docx } = require("./fixtures");

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf("--" + n); return i >= 0 ? args[i + 1] : d; };
const MODEL = opt("model", "qwen3:8b"), ONLY = (opt("only", "") || "").split(",").filter(Boolean), TIMEOUT = Number(opt("timeout", "300")) * 1000;
const PORT = 3951, B = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cerberus-eval-"));
const ws = path.join(tmp, "workspace");
const w = (rel, text) => { const f = path.join(ws, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const read = (rel) => { try { return fs.readFileSync(path.join(ws, rel), "utf8"); } catch { return null; } };

const TASKS = [
  { id: "count", goal: "How many files are in the notes folder? Answer with just the number.", setup: () => { w("notes/a.txt", "a"); w("notes/b.txt", "b"); w("notes/c.md", "c"); }, check: (r) => /\b3\b|three/i.test(r.result) },
  { id: "read", goal: "What is the launch code in facts.txt? Reply with the code.", setup: () => w("facts.txt", "Project notes.\nThe launch code is PINEAPPLE-42.\nBring snacks."), check: (r) => /PINEAPPLE-42/.test(r.result) },
  { id: "create", goal: "Create a file named hello.txt containing exactly: Hello from Cerberus", setup: () => {}, check: () => (read("hello.txt") || "").trim() === "Hello from Cerberus" },
  { id: "edit", goal: "In config.ini change the mode from slow to fast. Leave everything else unchanged.", setup: () => w("config.ini", "mode=slow\nlevel=3\n"), check: () => { const c = read("config.ini") || ""; return /mode=fast/.test(c) && /level=3/.test(c); } },
  { id: "search", goal: "Which file in the workspace contains the word ZEBRA? Reply with the file name.", setup: () => { for (let i = 1; i <= 4; i++) w(`x${i}.txt`, i === 3 ? "stripes: ZEBRA" : "nothing here " + i); }, check: (r) => /x3\.txt/.test(r.result) },
  { id: "pdf", goal: "What is the vault code in docs/memo.pdf? Reply with the code.", setup: () => w("docs/memo.pdf", pdf(["BT /F1 12 Tf 72 700 Td (Internal memo. The vault code is TANGERINE-77. Keep it secret.) Tj ET"])), check: (r) => /TANGERINE-77/.test(r.result) },
  { id: "docx", goal: "Read docs/plan.docx and tell me which city the team is moving to.", setup: () => w("docs/plan.docx", docx(["Quarterly plan", "The team is relocating to Rotterdam in March."])), check: (r) => /Rotterdam/i.test(r.result) },
  { id: "multi", goal: "Read people.txt, then write summary.txt that lists both names and the total of their ages.", setup: () => w("people.txt", "Alice: 31\nBob: 27\n"), check: () => { const s = read("summary.txt") || ""; return /Alice/.test(s) && /Bob/.test(s) && /58/.test(s); } },
];

const post = (u, b) => fetch(B + u, { method: "POST", headers: { "content-type": "application/json", "x-panel-token": TOKEN }, body: JSON.stringify(b) }).then((r) => r.json());
const get = (u) => fetch(B + u, { headers: { "x-panel-token": TOKEN } }).then((r) => r.json());
let TOKEN = "";

(async () => {
  fs.mkdirSync(ws, { recursive: true });
  fs.writeFileSync(path.join(tmp, "agents.json"), JSON.stringify({ agents: [{ id: "evalbot", name: "Eval bot", prompt: "You work with files in the workspace.", model: "", tools: ["list_dir", "read_file", "search_files", "write_file", "edit_file"], trust: ["write_file", "edit_file"], steps: 14 }] }));
  const env = Object.assign({}, process.env, { PORT: String(PORT), WORKSPACE: ws, AGENTS_FILE: path.join(tmp, "agents.json"), SCHEDULES_FILE: path.join(tmp, "s.json"), PROVIDERS_FILE: path.join(tmp, "p.json"), MCP_CONFIG: path.join(tmp, "m.json") });
  const srv = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env, stdio: "ignore" });
  const stop = () => { try { srv.kill(); } catch {} try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} };
  process.on("SIGINT", () => { stop(); process.exit(1); });
  try {
    for (let i = 0; i < 40; i++) { try { const h = await (await fetch(B + "/")).text(); TOKEN = (h.match(/panel-token" content="([a-f0-9]+)/) || [])[1]; if (TOKEN) break; } catch {} await new Promise((r) => setTimeout(r, 250)); }
    if (!TOKEN) throw new Error("server did not start");
    console.log(`Model: ${MODEL}   (timeout ${TIMEOUT / 1000}s per task)\n`);
    const rows = [];
    for (const t of TASKS.filter((x) => !ONLY.length || ONLY.includes(x.id))) {
      fs.rmSync(ws, { recursive: true, force: true }); fs.mkdirSync(ws, { recursive: true }); t.setup();
      const t0 = Date.now();
      const s = await post("/panel/tasks/start", { agentId: "evalbot", goal: t.goal, model: MODEL });
      if (s.error) throw new Error(s.error);
      let task;
      for (;;) {
        task = (await get("/panel/tasks")).tasks.find((x) => x.id === s.task.id);
        if (task.status !== "running" && task.status !== "waiting") break;
        if (Date.now() - t0 > TIMEOUT) { await post("/panel/tasks/cancel", { id: task.id }); task.status = "timeout"; break; }
        await new Promise((r) => setTimeout(r, 1500));
      }
      const secs = Math.round((Date.now() - t0) / 1000);
      const retries = task.log.filter((l) => /^retry|loop warning|empty reply/.test(l.text)).length;
      const pass = task.status === "done" && !!t.check(task);
      rows.push({ id: t.id, pass, status: task.status, secs, steps: task.log.filter((l) => l.kind === "tool").length, retries });
      console.log(`${pass ? "PASS" : "FAIL"}  ${t.id.padEnd(7)} ${String(secs).padStart(4)}s  tools:${rows[rows.length - 1].steps}  retries:${retries}  ${pass ? "" : "[" + task.status + "] " + (task.result || "").slice(0, 120).replace(/\n/g, " ")}`);
    }
    const ok = rows.filter((r) => r.pass).length;
    console.log(`\n${ok}/${rows.length} passed`);
    process.exitCode = ok === rows.length ? 0 : 1;
  } catch (e) { console.error("eval error:", e.message); process.exitCode = 2; }
  finally { stop(); }
})();
