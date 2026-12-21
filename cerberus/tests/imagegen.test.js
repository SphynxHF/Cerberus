// Tests image generation against mock Forge/A1111 and ComfyUI servers (no GPU needed).  node tests/imagegen.test.js
const fs = require("fs"), os = require("os"), path = require("path"), http = require("http");
const { execSync, spawn } = require("child_process");
const assert = require("assert");
const SRC = path.join(__dirname, "..");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cerberus-img-"));
const PORT = 3958, B = `http://127.0.0.1:${PORT}`, EP = 11710;
let pass = 0, last = {}; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T = async (n, fn) => { try { await fn(); console.log("PASS", n); pass++; } catch (e) { console.log("FAIL", n, "-", e.message); process.exitCode = 1; } };
let polls = 0;
const eng = http.createServer((req, res) => {
  let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
    const u = req.url.split("?")[0], send = (o) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); };
    if (u === "/sdapi/v1/sd-models") return send([{ title: "dreamshaper.safetensors [abc]", model_name: "dreamshaper" }]);
    if (u === "/sdapi/v1/txt2img") { last.a1111 = JSON.parse(b); return send({ images: [PNG.toString("base64")] }); }
    if (u === "/object_info/CheckpointLoaderSimple") return send({ CheckpointLoaderSimple: { input: { required: { ckpt_name: [["sdxl.safetensors"]] } } } });
    if (u === "/prompt") { last.comfy = JSON.parse(b); return send({ prompt_id: "p1" }); }
    if (u === "/history/p1") { polls++; return send(polls < 2 ? {} : { p1: { status: { status_str: "success" }, outputs: { 7: { images: [{ filename: "c_00001.png", subfolder: "", type: "output" }] } } } }); }
    if (u === "/view") { res.setHeader("content-type", "image/png"); return res.end(PNG); }
    res.statusCode = 404; res.end();
  });
}).listen(EP, "127.0.0.1");
const killPort = () => { try { for (const l of execSync(`netstat -ano | findstr :${PORT}`, { encoding: "utf8" }).split("\n")) if (/LISTENING/.test(l)) try { execSync(`taskkill /F /T /PID ${l.trim().split(/\s+/).pop()}`, { stdio: "ignore" }); } catch {} } catch {} };
let tok; const tokenOf = async () => (await (await fetch(B + "/")).text()).match(/panel-token" content="([a-f0-9]+)/)[1];
const call = async (u, body) => (await fetch(B + u, { method: body ? "POST" : "GET", headers: { "x-panel-token": tok, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined })).json();
const run = (name, args) => call("/panel/run", { name, args });
(async () => {
  killPort();
  const ws = path.join(tmp, "ws"); fs.mkdirSync(ws);
  const env = Object.assign({}, process.env, { PORT: String(PORT), WORKSPACE: ws, IMAGEGEN_FILE: path.join(tmp, "ig.json"), AGENTS_FILE: path.join(tmp, "a.json"), SCHEDULES_FILE: path.join(tmp, "s.json"), PROVIDERS_FILE: path.join(tmp, "p.json"), MCP_CONFIG: path.join(tmp, "m.json"), OLLAMA_URL: "http://127.0.0.1:1" });
  spawn(process.execPath, ["server.js"], { cwd: SRC, stdio: "ignore", windowsHide: true, env }).unref();
  for (let i = 0; i < 30; i++) { try { tok = await tokenOf(); break; } catch { await sleep(300); } }
  try {
    await T("engine offline gives a helpful message", async () => { const j = await run("generate_image", { prompt: "a cat" }); assert.ok(/Nothing is answering/.test(j.error), JSON.stringify(j)); });
    await T("rejects a bad engine address", async () => { const j = await call("/panel/imagegen/settings", { url: "not a url" }); assert.ok(/address/.test(j.error), JSON.stringify(j)); });
    await T("a1111: save settings, list models", async () => { const j = await call("/panel/imagegen/settings", { kind: "a1111", url: `http://127.0.0.1:${EP}`, checkpoint: "dreamshaper.safetensors [abc]", width: 515, height: 512, steps: 20 }); assert.ok(j.online, JSON.stringify(j)); assert.strictEqual(j.settings.width, 512, "size snaps to a multiple of 8"); assert.deepStrictEqual(j.checkpoints, ["dreamshaper.safetensors [abc]"]); });
    let rel;
    await T("a1111: generate_image saves a PNG in generated/", async () => {
      const j = await run("generate_image", { prompt: "A Red Dragon, at dusk!", seed: 42 }); assert.ok(j.result, JSON.stringify(j));
      rel = /generated\/\S+\.png/.exec(j.result)[0]; assert.ok(/red-dragon-at-dusk/.test(rel));
      assert.ok(fs.readFileSync(path.join(ws, rel)).equals(PNG));
      assert.strictEqual(last.a1111.prompt, "A Red Dragon, at dusk!"); assert.strictEqual(last.a1111.seed, 42); assert.strictEqual(last.a1111.steps, 20); assert.strictEqual(last.a1111.override_settings.sd_model_checkpoint, "dreamshaper.safetensors [abc]");
    });
    await T("empty prompt is refused", async () => { const j = await run("generate_image", { prompt: "  " }); assert.ok(/prompt is required/.test(j.error)); });
    await T("page can fetch the image (with token), not without", async () => {
      const r = await fetch(B + "/panel/file?path=" + encodeURIComponent(rel), { headers: { "x-panel-token": tok } }); assert.strictEqual(r.status, 200); assert.strictEqual(r.headers.get("content-type"), "image/png"); assert.ok(Buffer.from(await r.arrayBuffer()).equals(PNG));
      assert.strictEqual((await fetch(B + "/panel/file?path=" + encodeURIComponent(rel))).status, 403);
    });
    await T("file route refuses traversal and non-images", async () => {
      fs.writeFileSync(path.join(ws, "notes.txt"), "x");
      for (const p of ["../server.js", "..\\..\\x.png", "notes.txt"]) { const r = await fetch(B + "/panel/file?path=" + encodeURIComponent(p), { headers: { "x-panel-token": tok } }); assert.ok(r.status === 400 || r.status === 404, p + " -> " + r.status); }
    });
    await T("comfy: builds a workflow, polls, downloads", async () => {
      await call("/panel/imagegen/settings", { kind: "comfy", url: `http://127.0.0.1:${EP}`, checkpoint: "" });
      const j = await run("generate_image", { prompt: "a lighthouse", width: 640, height: 384 }); assert.ok(j.result, JSON.stringify(j));
      const wf = last.comfy.prompt; assert.strictEqual(wf[1].inputs.ckpt_name, "sdxl.safetensors", "falls back to the first model"); assert.strictEqual(wf[2].inputs.text, "a lighthouse"); assert.strictEqual(wf[4].inputs.width, 640); assert.strictEqual(wf[4].inputs.height, 384);
      assert.ok(fs.readFileSync(path.join(ws, /generated\/\S+\.png/.exec(j.result)[0])).equals(PNG));
    });
    await T("Artist starter bot exists with generate_image", async () => { const j = await call("/panel/agents/starters"); const a = (j.starters || j.agents || []).find((x) => x.id === "artist"); assert.ok(a && a.tools.includes("generate_image"), JSON.stringify(j).slice(0, 200)); });
  } finally { killPort(); eng.close(); fs.rmSync(tmp, { recursive: true, force: true }); console.log(pass + " passed"); process.exit(process.exitCode || 0); }
})();
