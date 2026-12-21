// Bot agents for Cerberus: saved profiles (agents.json) and background tasks that run server-side.
// A profile = name + instructions + which tools it may use + which of those run without asking.
// A task = a profile working toward a goal in the background. It pauses and waits for you whenever it
// wants to use a tool that is not on its "no-ask" list, so nothing risky happens while you are away.
const fs = require("fs");
const path = require("path");

const STARTERS = [
  { id: "researcher", name: "Researcher", prompt: "You research questions using the files and indexed documents in the workspace. Read before you answer, cite file names, and say plainly when the documents do not contain the answer. Never change files.", model: "", tools: ["list_dir", "read_file", "search_files", "search_docs", "describe_image"], trust: ["list_dir", "read_file", "search_files", "search_docs", "describe_image"], steps: 12 },
  { id: "file-helper", name: "File helper", prompt: "You organize and edit files in the workspace for the user. Inspect before changing, make small precise edits, and finish with a short summary of exactly what you changed.", model: "", tools: ["list_dir", "read_file", "search_files", "write_file", "edit_file", "describe_image"], trust: ["list_dir", "read_file", "search_files", "describe_image"], steps: 20 },
  { id: "artist", name: "Artist", prompt: "You make images for the user with generate_image. Turn a short request into a detailed prompt (subject, style, lighting, composition, mood) and generate it. If the user wants changes, adjust the prompt and generate again, reusing the seed when they only want small tweaks. After each image, say the file path and the prompt you used.", model: "", tools: ["generate_image", "describe_image", "list_dir"], trust: ["generate_image", "describe_image", "list_dir"], steps: 8 },
  { id: "coder", name: "Coder", prompt: "You are a careful software engineer working in the workspace folder. To build something, write complete, working files (for a website: one index.html with inline CSS, a clean modern responsive design, semantic HTML, no external dependencies). Use write_file for new files and edit_file for small changes, read files before editing them, and after writing read the file back to check it. For scripts, run them with run_command to test. Finish with a short summary of the files you created and how to open or run them.", model: "", tools: ["list_dir", "read_file", "search_files", "write_file", "edit_file", "run_command", "describe_image"], trust: ["list_dir", "read_file", "search_files", "describe_image"], steps: 25 },
];

const clean = (a, i) => {
  const arr = (v) => (Array.isArray(v) ? v.map(String).filter(Boolean) : []);
  const name = String((a && a.name) || "").trim().slice(0, 60);
  if (!name) throw new Error("Every agent needs a name");
  return {
    id: String((a && a.id) || "").replace(/[^a-z0-9_-]/gi, "").slice(0, 40) || ("agent" + Date.now().toString(36) + i),
    name, prompt: String((a && a.prompt) || "").slice(0, 8000), model: String((a && a.model) || "").trim().slice(0, 100),
    tools: arr(a && a.tools), trust: arr(a && a.trust), steps: Math.min(Math.max(parseInt(a && a.steps, 10) || 12, 1), 50), think: !!(a && a.think),
  };
};

const cleanSched = (s, i) => {
  const type = ["every", "daily", "watch"].includes(s && s.type) ? s.type : "every";
  const at = /^([01]?\d|2[0-3]):[0-5]\d$/.test(String((s && s.at) || "")) ? String(s.at) : "09:00";
  return {
    id: String((s && s.id) || "").replace(/[^a-z0-9_-]/gi, "").slice(0, 40) || ("sched" + Date.now().toString(36) + i),
    agentId: String((s && s.agentId) || ""), goal: String((s && s.goal) || "").trim().slice(0, 4000), type,
    every: Math.min(Math.max(parseInt(s && s.every, 10) || 60, 1), 10080), at,
    path: String((s && s.path) || "").trim().slice(0, 200), enabled: !(s && s.enabled === false),
    last: Number(s && s.last) || 0, sig: String((s && s.sig) || ""), lastTask: String((s && s.lastTask) || ""),
  };
};

function createAgents({ chatOnce, root, schedFile, file, defaultModel, getToolDefs, execTool }) {
  let agents = null;
  const tasks = new Map();   // id -> task
  let seq = 0;

  function load() {
    if (agents) return agents;
    try { agents = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")).agents.map(clean); }
    catch { agents = STARTERS.map(clean); }
    return agents;
  }
  function save(list) {
    const ids = new Set();
    const next = (Array.isArray(list) ? list : []).map(clean).filter((a) => !ids.has(a.id) && ids.add(a.id));
    fs.writeFileSync(file, JSON.stringify({ agents: next }, null, 2) + "\n", "utf8");
    agents = next;
    return agents;
  }

  // ---- tasks ----
  const view = (t) => ({ via: t.via || "", id: t.id, agent: t.agentName, goal: t.goal, model: t.model, status: t.status, started: t.started, ended: t.ended || 0, pending: t.pending ? { name: t.pending.name, args: t.pending.args } : null, log: t.log.slice(-80), result: t.result || "" });
  const list = () => [...tasks.values()].sort((a, b) => b.started - a.started).map(view);
  const note = (t, kind, text, extra) => t.log.push(Object.assign({ kind, text: String(text).slice(0, 4000), at: Date.now() }, extra || {}));

  async function chat(t, messages, tools) {
    const body = { model: t.model, messages, stream: false, options: { temperature: 0.4, num_ctx: 8192 } };
    if (!t.think && !String(t.model).startsWith("cloud:")) body.think = false;   // thinking models (qwen3) are far faster without it
    if (tools.length) body.tools = tools.map((d) => d.schema);
    try { return (await chatOnce(body, t.abort.signal)).message || {}; }
    catch (e) { if (body.think === false && /think/i.test(e.message)) { delete body.think; return (await chatOnce(body, t.abort.signal)).message || {}; } throw e; }
  }

  async function run(t, agent) {
    try {
      const defs = getToolDefs().filter((d) => agent.tools.includes("*") || agent.tools.includes(d.name));
      const msgs = [
        { role: "system", content: (agent.prompt ? agent.prompt + "\n\n" : "") + "You are a background agent working on a task for the user, who is not watching. Use your tools (relative paths inside the workspace) and keep going until the goal is done, then reply with a short final report and no tool call." },
        { role: "user", content: t.goal },
      ];
      // Plan first: small models do much better when they commit to steps before touching tools.
      if (defs.length) {
        try {
          const p = await chat(t, msgs.concat([{ role: "user", content: "Before acting, write a short numbered plan (2-6 steps) saying which tools you will use. Do not call any tool yet." }]), []);
          if (p.content && p.content.trim()) {
            const plan = p.content.replace(/<think>[\s\S]*?<\/think>/g, "").trim().slice(0, 1500);
            if (plan) { note(t, "plan", plan); msgs.push({ role: "assistant", content: plan }, { role: "user", content: "Good. Now carry out the plan, one tool call at a time." }); }
          }
        } catch (e) { if (t.status === "cancelled") return; /* planning is best-effort */ }
      }
      const seen = new Map(); let badCalls = 0, nudged = false;
      for (let step = 0; step < agent.steps; step++) {
        const m = await chat(t, msgs, defs);
        if (m.content) note(t, "assistant", m.content);
        msgs.push({ role: "assistant", content: m.content || "", ...(m.tool_calls && m.tool_calls.length ? { tool_calls: m.tool_calls } : {}) });
        if (!m.tool_calls || !m.tool_calls.length) {
          const text = (m.content || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
          if (!text && !nudged) { nudged = true; note(t, "info", "empty reply, nudging"); msgs.push({ role: "user", content: "Your last reply was empty. Continue with the next tool call, or give your final report if the goal is done." }); continue; }
          t.result = text || m.content || "(no final message)"; t.status = "done"; return;
        }
        for (const call of m.tool_calls) {
          const name = call.function.name, args = call.function.arguments || {};
          const def = defs.find((d) => d.name === name);
          let out;
          const sig = name + JSON.stringify(args), reps = (seen.get(sig) || 0) + 1; seen.set(sig, reps);
          const req = def && def.schema.function.parameters && def.schema.function.parameters.required || [];
          const missing = def ? req.filter((k) => args[k] === undefined || args[k] === null) : [];
          if (!def) { badCalls++; out = `Unknown or not allowed tool "${name}". Available tools: ${defs.map((d) => d.name).join(", ")}. Call one of those exactly.`; note(t, "info", "retry: unknown tool " + name); }
          else if (missing.length) { badCalls++; out = `Malformed call to ${name}: missing required argument(s) ${missing.join(", ")}. Call it again with all of: ${req.join(", ")}.`; note(t, "info", `retry: ${name} missing ${missing.join(", ")}`); }
          else if (reps >= 5) { t.result = `Stopped: the agent repeated the same ${name} call ${reps} times without making progress.`; t.status = "failed"; note(t, "error", t.result); return; }
          else if (reps >= 3) { out = `You have made this exact ${name} call ${reps} times with the same result. Stop repeating it: try a different approach, or give your final report.`; note(t, "info", "loop warning: " + name); }
          else {
            const free = !def.approval || agent.trust.includes("*") || agent.trust.includes(name);
            let ok = true;
            if (!free && t.unattended) { ok = false; note(t, "denied", name + " (needs approval; nobody is watching this scheduled run)"); }
            else if (!free) {
              t.status = "waiting"; t.pending = { name, args };
              note(t, "ask", `wants to run ${name}`, { name, args });
              ok = await new Promise((res) => { t.answer = res; });
              t.pending = null; t.answer = null;
              if (t.status === "cancelled") return;
              t.status = "running";
            }
            if (!ok) { out = t.unattended ? "Denied: this is an unattended scheduled run and this tool is not on the bot's no-ask list. Do what you can without it and report what you could not do." : "The user denied this tool call."; if (!t.unattended) note(t, "denied", name); }
            else { try { out = String(await execTool(name, args, { by: "bot:" + t.agentName })); } catch (e) { out = "Error: " + e.message; } note(t, "tool", `${name} ${JSON.stringify(args).slice(0, 200)}`, { name, result: out.slice(0, 1500) }); badCalls = 0; }
          }
          msgs.push({ role: "tool", tool_name: name, content: out });
          if (badCalls >= 4) { t.result = "Stopped: too many malformed or unknown tool calls in a row (this model may be too small for this task)."; t.status = "failed"; note(t, "error", t.result); return; }
        }
      }
      t.result = `Stopped after ${agent.steps} steps without finishing.`; t.status = "failed";
    } catch (e) {
      if (t.status !== "cancelled") { t.status = "failed"; t.result = e.message + (/tool/i.test(e.message) ? " (this model may not support tools)" : ""); note(t, "error", t.result); }
    } finally { t.ended = Date.now(); t.pending = null; if (t.onEnd) { try { t.onEnd(); } catch {} } }
  }

  function start(agentId, goal, modelOverride, opts) {
    opts = opts || {};
    const agent = load().find((a) => a.id === agentId);
    if (!agent) throw new Error("Unknown agent");
    goal = String(goal || "").trim(); if (!goal) throw new Error("Give the agent a goal");
    if ([...tasks.values()].filter((t) => t.status === "running" || t.status === "waiting").length >= 3) throw new Error("3 tasks are already running; wait for one to finish or cancel it");
    const model = agent.model || modelOverride || defaultModel();
    if (!model) throw new Error("No model chosen");
    const t = { id: "t" + (++seq) + Date.now().toString(36), agentName: agent.name, goal, model, status: "running", started: Date.now(), log: [], abort: new AbortController(), pending: null, answer: null, result: "", think: !!agent.think, unattended: !!opts.unattended, via: opts.via || "", onEnd: opts.onEnd };
    tasks.set(t.id, t);
    while (tasks.size > 30) { const old = [...tasks.values()].filter((x) => x.ended).sort((a, b) => a.started - b.started)[0]; if (!old) break; tasks.delete(old.id); }
    note(t, "info", `${agent.name} started on ${model}`);
    run(t, agent);
    return view(t);
  }
  function answer(id, allow) { const t = tasks.get(id); if (t && t.answer) t.answer(!!allow); return t ? view(t) : null; }
  function cancel(id) {
    const t = tasks.get(id); if (!t || t.ended) return t ? view(t) : null;
    t.status = "cancelled"; t.result = "Cancelled."; try { t.abort.abort(); } catch {} if (t.answer) t.answer(false);
    t.ended = Date.now(); note(t, "info", "cancelled"); return view(t);
  }
  function cancelAll() { for (const t of tasks.values()) cancel(t.id); }

  // ---- schedules ----
  let scheds = null, timer = null; const seen = new Map();
  const loadScheds = () => {
    if (scheds) return scheds;
    try { scheds = JSON.parse(fs.readFileSync(schedFile, "utf8").replace(/^\uFEFF/, "")).schedules.map(cleanSched); } catch { scheds = []; }
    return scheds;
  };
  const persist = () => fs.writeFileSync(schedFile, JSON.stringify({ schedules: scheds }, null, 2) + "\n", "utf8");
  const watchDir = (s) => { const full = path.resolve(root, s.path || "."); const rel = path.relative(root, full); if (rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("Watched folder must be inside the workspace"); return full; };
  function signature(dir) {
    const out = []; let n = 0;
    (function walk(d) {
      let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        if (e.name.startsWith(".") || e.name === "node_modules") continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (n++ < 3000) { try { const st = fs.statSync(p); out.push(path.relative(dir, p) + ":" + st.size + ":" + Math.round(st.mtimeMs)); } catch {} }
      }
    })(dir);
    return out.sort().join("|");
  }
  const lastOccurrence = (at, now) => { const [h, m] = at.split(":").map(Number); const d = new Date(now); d.setHours(h, m, 0, 0); return d.getTime() <= now ? d.getTime() : d.getTime() - 86400000; };
  function fire(s, extra) {
    const agent = load().find((a) => a.id === s.agentId);
    if (!agent) return false;
    const running = s.lastTask && tasks.get(s.lastTask);
    if (running && !running.ended) return false;                  // never overlap runs of one schedule
    try {
      const v = start(s.agentId, s.goal + (extra || ""), "", { unattended: true, via: "schedule", onEnd: () => { if (s.type === "watch") { try { s.sig = signature(watchDir(s)); persist(); } catch {} } } });
      s.last = Date.now(); s.lastTask = v.id; persist(); return true;
    } catch { return false; }                                      // e.g. too many tasks: try again next tick
  }
  function tick() {
    const now = Date.now();
    for (const s of loadScheds()) {
      if (!s.enabled || !s.goal) continue;
      try {
        if (s.type === "every") { if (now - s.last >= s.every * 60000) fire(s); }
        else if (s.type === "daily") { if (s.last < lastOccurrence(s.at, now)) fire(s); }
        else if (s.type === "watch") {
          const cur = signature(watchDir(s));
          if (!s.sig) { s.sig = cur; persist(); continue; }          // first look = baseline
          if (cur !== s.sig) { if (seen.get(s.id) === cur) { seen.delete(s.id); fire(s, `\n\n(Triggered because files changed in "${s.path || "."}".)`); s.sig = cur; persist(); } else seen.set(s.id, cur); } // wait for one quiet tick
        }
      } catch { /* bad path etc: skipped until fixed */ }
    }
  }
  function startScheduler() { if (!timer) { timer = setInterval(tick, 30000); timer.unref && timer.unref(); setTimeout(tick, 3000); } }
  function saveScheds(list) {
    const old = new Map(loadScheds().map((s) => [s.id, s]));
    const next = (Array.isArray(list) ? list : []).slice(0, 40).map(cleanSched).map((s) => {
      if (!s.agentId || !load().some((a) => a.id === s.agentId)) throw new Error("Pick a bot for each schedule");
      if (!s.goal) throw new Error("Every schedule needs a goal");
      if (s.type === "watch") watchDir(s);
      const o = old.get(s.id);
      const changed = !o || o.type !== s.type || o.every !== s.every || o.at !== s.at || o.path !== s.path;
      if (o) { s.last = o.last; s.sig = changed ? "" : o.sig; s.lastTask = o.lastTask; }
      else s.last = Date.now();                                    // new schedule waits for its first slot
      return s;
    });
    scheds = next; persist(); return scheds;
  }
  function runSchedNow(id) { const s = loadScheds().find((x) => x.id === id); if (!s) throw new Error("Unknown schedule"); if (!fire(s)) throw new Error("Could not start (still running, bot missing, or too many tasks)"); return true; }

  return { starters: () => STARTERS.map(clean), load, save, list, start, answer, cancel, cancelAll, loadScheds, saveScheds, runSchedNow, startScheduler };
}

module.exports = { createAgents };
