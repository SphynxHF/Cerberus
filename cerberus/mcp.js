// Minimal MCP (Model Context Protocol) client for Cerberus. No dependencies.
// Speaks JSON-RPC over stdio to servers listed in mcp.json (same format as Claude Desktop):
//   { "mcpServers": { "name": { "command": "npx", "args": ["-y", "pkg"], "env": {}, "autoApprove": ["tool"], "disabled": false } } }
// Every tool a server exposes becomes an agent tool named  <server>__<tool>.
// Tools ask for approval unless listed in that server's "autoApprove" (use ["*"] for all).
const fs = require("fs");
const { spawn, exec } = require("child_process");

const WIN = process.platform === "win32";
const safeName = (s) => String(s).replace(/[^a-zA-Z0-9_-]/g, "_");
const cap = (s, n = 12000) => (s.length > n ? s.slice(0, n) + `\n…[truncated ${s.length - n} chars]` : s);
const winQuote = (s) => (WIN && /[\s"&|<>^()%!]/.test(String(s)) ? `"${String(s).replace(/"/g, '\\"')}"` : String(s));

function createMcp({ configPath, cwd }) {
  let servers = {};           // name -> server state
  let index = new Map();      // exposed tool name -> { srv, tool }
  let generation = 0;         // bumps on reload so stale start-ups are ignored

  function rebuildIndex() {
    index = new Map();
    for (const srv of Object.values(servers)) {
      if (srv.status !== "ready") continue;
      for (const tool of srv.tools) {
        let name = (safeName(srv.name) + "__" + safeName(tool.name)).slice(0, 64), n = 2;
        while (index.has(name)) name = name.slice(0, 60) + "_" + n++;
        index.set(name, { srv, tool });
      }
    }
  }

  function send(srv, obj) { srv.proc.stdin.write(JSON.stringify(obj) + "\n"); }
  function request(srv, method, params, timeoutMs = 60000) {
    return new Promise((resolve, reject) => {
      if (!srv.proc || srv.proc.exitCode !== null) return reject(new Error(`${srv.name} is not running`));
      const id = srv.nextId++;
      const timer = setTimeout(() => { srv.pending.delete(id); reject(new Error(`${srv.name}: ${method} timed out after ${Math.round(timeoutMs / 1000)}s`)); }, timeoutMs);
      srv.pending.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      try { send(srv, { jsonrpc: "2.0", id, method, params }); } catch (e) { srv.pending.delete(id); clearTimeout(timer); reject(e); }
    });
  }

  function onMessage(srv, msg) {
    if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined) && srv.pending.has(msg.id)) {
      const p = srv.pending.get(msg.id); srv.pending.delete(msg.id);
      msg.error ? p.reject(new Error(msg.error.message || "MCP error")) : p.resolve(msg.result);
    } else if (msg.method && msg.id !== undefined) {   // a request from the server
      if (msg.method === "ping") send(srv, { jsonrpc: "2.0", id: msg.id, result: {} });
      else send(srv, { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Not supported by Cerberus" } });
    } else if (msg.method === "notifications/tools/list_changed" && srv.status === "ready") {
      refreshTools(srv).then(rebuildIndex).catch(() => {});
    }
  }

  async function refreshTools(srv) {
    const tools = []; let cursor;
    do {
      const r = await request(srv, "tools/list", cursor ? { cursor } : {}, 30000);
      tools.push(...(r.tools || [])); cursor = r.nextCursor;
    } while (cursor);
    srv.tools = tools;
  }

  async function start(name, cfg, gen) {
    const srv = { name, cfg, status: "starting", error: "", tools: [], pending: new Map(), nextId: 1, buf: "", stderr: [], proc: null };
    servers[name] = srv;
    try {
      if (!cfg || !cfg.command) throw new Error("missing \"command\"");
      const args = Array.isArray(cfg.args) ? cfg.args.map(String) : [];
      const opts = { cwd: cfg.cwd || cwd, env: Object.assign({}, process.env, cfg.env || {}), windowsHide: true, stdio: ["pipe", "pipe", "pipe"] };
      // On Windows, npx/uvx are .cmd shims, so run through the shell with one pre-quoted command line.
      srv.proc = WIN ? spawn([winQuote(cfg.command)].concat(args.map(winQuote)).join(" "), [], Object.assign({ shell: true }, opts))
                     : spawn(cfg.command, args, opts);
      srv.proc.on("error", (e) => { srv.status = "error"; srv.error = e.message; rebuildIndex(); });
      srv.proc.on("exit", (code) => {
        if (srv.status !== "error") { srv.status = srv.status === "ready" ? "stopped" : "error"; if (srv.status === "error" && !srv.error) srv.error = `exited with code ${code} before it was ready`; }
        for (const p of srv.pending.values()) p.reject(new Error(`${name} exited`)); srv.pending.clear(); rebuildIndex();
      });
      srv.proc.stdin.on("error", () => {});
      srv.proc.stdout.setEncoding("utf8");
      srv.proc.stdout.on("data", (d) => {
        srv.buf += d; let i;
        while ((i = srv.buf.indexOf("\n")) >= 0) {
          const line = srv.buf.slice(0, i).trim(); srv.buf = srv.buf.slice(i + 1);
          if (line) { try { onMessage(srv, JSON.parse(line)); } catch { /* non-JSON noise on stdout */ } }
        }
      });
      srv.proc.stderr.setEncoding("utf8");
      srv.proc.stderr.on("data", (d) => { srv.stderr.push(...d.split(/\r?\n/).filter(Boolean)); srv.stderr = srv.stderr.slice(-30); });

      const init = await request(srv, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "cerberus", version: "1.0.0" } }, 180000); // first npx run downloads the package
      if (gen !== generation) return stopOne(srv);
      send(srv, { jsonrpc: "2.0", method: "notifications/initialized" });
      srv.info = init && init.serverInfo;
      await refreshTools(srv);
      if (gen !== generation) return stopOne(srv);
      srv.status = "ready";
    } catch (e) {
      if (srv.status !== "error") { srv.status = "error"; srv.error = e.message; }
      stopOne(srv, true);
    }
    rebuildIndex();
  }

  function stopOne(srv, keepStatus) {
    try {
      if (srv.proc && srv.proc.exitCode === null) {
        if (WIN) exec(`taskkill /T /F /PID ${srv.proc.pid}`, () => {}); else srv.proc.kill();
      }
    } catch { /* already gone */ }
    if (!keepStatus) srv.status = "stopped";
  }

  function stopAll() { generation++; for (const s of Object.values(servers)) stopOne(s); servers = {}; index = new Map(); }

  function parseConfig(text) {
    const cfg = JSON.parse(text);
    if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) throw new Error("Config must be a JSON object");
    const list = cfg.mcpServers || {};
    if (typeof list !== "object" || Array.isArray(list)) throw new Error("\"mcpServers\" must be an object");
    return list;
  }

  function reload() {
    stopAll();
    let list = {};
    try { list = parseConfig(fs.readFileSync(configPath, "utf8").replace(/^\uFEFF/, "")); } catch (e) { if (e.code !== "ENOENT") servers["(config)"] = { name: "(config)", status: "error", error: e.message, tools: [], stderr: [], pending: new Map() }; }
    const gen = generation;
    for (const [name, cfg] of Object.entries(list)) {
      if (cfg && cfg.disabled) { servers[name] = { name, cfg, status: "disabled", error: "", tools: [], stderr: [], pending: new Map() }; continue; }
      start(name, cfg, gen);   // runs in the background; the UI polls status()
    }
  }

  function status() {
    return Object.values(servers).map((s) => ({
      name: s.name, status: s.status, error: s.error, tools: s.tools.length, toolNames: s.tools.map((t) => t.name),
      autoApprove: (s.cfg && s.cfg.autoApprove) || [], stderr: s.stderr.slice(-6),
    }));
  }

  function toolDefs() {
    return [...index.entries()].map(([name, { srv, tool }]) => {
      const aa = (srv.cfg && srv.cfg.autoApprove) || [];
      const trusted = Array.isArray(aa) && (aa.includes("*") || aa.includes(tool.name));
      const params = tool.inputSchema && typeof tool.inputSchema === "object" ? tool.inputSchema : { type: "object", properties: {} };
      if (!params.type) params.type = "object";
      return { name, approval: !trusted, source: "mcp:" + srv.name, schema: { type: "function", function: { name, description: `[${srv.name}] ${tool.description || tool.title || tool.name}`.slice(0, 1000), parameters: params } } };
    });
  }

  const has = (name) => index.has(name);

  async function call(name, args) {
    const hit = index.get(name);
    if (!hit) throw new Error(`Unknown tool: ${name}`);
    const r = await request(hit.srv, "tools/call", { name: hit.tool.name, arguments: args || {} }, 120000);
    const parts = (r.content || []).map((c) => {
      if (c.type === "text") return c.text;
      if (c.type === "image") return `[image ${c.mimeType || ""} omitted: Cerberus shows text results only]`;
      if (c.type === "resource" && c.resource) return c.resource.text != null ? c.resource.text : `[resource ${c.resource.uri}]`;
      return `[${c.type}]`;
    });
    if (!parts.length && r.structuredContent) parts.push(JSON.stringify(r.structuredContent));
    const text = cap(parts.join("\n").trim() || "(no output)");
    return r.isError ? "Tool reported an error: " + text : text;
  }

  function readConfigText() { try { return fs.readFileSync(configPath, "utf8").replace(/^\uFEFF/, ""); } catch { return ""; } }
  function writeConfigText(text) {
    const t = String(text || "").trim();
    if (t) parseConfig(t);                       // throws on invalid JSON / shape
    fs.writeFileSync(configPath, t ? t + "\n" : "{\n  \"mcpServers\": {}\n}\n", "utf8");
  }

  return { reload, stopAll, status, toolDefs, has, call, readConfigText, writeConfigText };
}

module.exports = { createMcp };
