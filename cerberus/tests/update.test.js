// End-to-end test of the self-updater: a temp "installed" copy updates itself from a fake GitHub release server.
//   node tests/update.test.js        (Windows; uses ports 3955 and 11700)
const fs = require("fs"), os = require("os"), path = require("path"), http = require("http"), crypto = require("crypto");
const { execSync, spawn } = require("child_process");
const assert = require("assert");
const { zip } = require("./fixtures");

const SRC = path.join(__dirname, "..");
const inst = fs.mkdtempSync(path.join(os.tmpdir(), "cerberus-upd-"));
const PORT = 3955, B = `http://127.0.0.1:${PORT}`, API_PORT = 11700;
const read = (rel) => { try { return fs.readFileSync(path.join(inst, rel), "utf8"); } catch { return null; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0; const T = async (name, fn) => { try { await fn(); console.log("PASS", name); pass++; } catch (e) { console.log("FAIL", name, "-", e.message); process.exitCode = 1; } };

// ---- the installed copy (version 1.0.0) with user data that must survive
for (const f of ["server.js", "mcp.js", "agents.js", "cloud.js", "extract.js", "updater.js", "imagegen.js"]) fs.copyFileSync(path.join(SRC, f), path.join(inst, f));
fs.cpSync(path.join(SRC, "public"), path.join(inst, "public"), { recursive: true });
fs.writeFileSync(path.join(inst, "version.txt"), "1.0.0\n");
fs.writeFileSync(path.join(inst, "config.json"), '{"model":"keep-me"}');
fs.writeFileSync(path.join(inst, "agents.json"), '{"agents":[]}');
fs.mkdirSync(path.join(inst, "workspace", "docs"), { recursive: true });
fs.writeFileSync(path.join(inst, "workspace", "docs", "welcome.md"), "MY EDITED WELCOME");

// ---- fake release: new version 9.9.9, windows-style entry names, a path-traversal entry, and a protected file
const entries = (extra = {}) => Object.assign({
  "Cerberus\\server.js": fs.readFileSync(path.join(SRC, "server.js")),
  "Cerberus\\mcp.js": fs.readFileSync(path.join(SRC, "mcp.js")), "Cerberus\\agents.js": fs.readFileSync(path.join(SRC, "agents.js")),
  "Cerberus\\cloud.js": fs.readFileSync(path.join(SRC, "cloud.js")), "Cerberus\\extract.js": fs.readFileSync(path.join(SRC, "extract.js")),
  "Cerberus\\updater.js": fs.readFileSync(path.join(SRC, "updater.js")), "Cerberus\\imagegen.js": fs.readFileSync(path.join(SRC, "imagegen.js")),
  "Cerberus\\public\\index.html": Buffer.from(fs.readFileSync(path.join(SRC, "public", "index.html"), "utf8") + "\n<!-- NEW-9.9.9 -->"),
  "Cerberus\\brandnew.txt": Buffer.from("added in 9.9.9"),
  "Cerberus\\workspace\\docs\\welcome.md": Buffer.from("OVERWRITTEN BY UPDATE"),
  "Cerberus\\config.json": Buffer.from('{"model":"overwritten"}'),
  "Cerberus\\version.txt": Buffer.from("9.9.9\n"),
  "Cerberus\\..\\..\\evil.txt": Buffer.from("zip slip"),
}, extra);
let mode = "good";
const release = () => zip(entries(mode === "noserver" ? { "Cerberus\\server.js": undefined } : {}));
const api = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x"); const zipBuf = release();
  if (url.pathname === "/latest") { res.setHeader("content-type", "application/json"); const a = [{ name: "Cerberus.zip", browser_download_url: `http://127.0.0.1:${API_PORT}/Cerberus.zip` }]; if (mode !== "nosha") a.push({ name: "Cerberus.zip.sha256", browser_download_url: `http://127.0.0.1:${API_PORT}/Cerberus.zip.sha256` }); return res.end(JSON.stringify({ tag_name: "v9.9.9", body: "Nine nine nine", assets: a })); }
  if (url.pathname === "/Cerberus.zip") return res.end(zipBuf);
  if (url.pathname === "/Cerberus.zip.sha256") return res.end((mode === "badhash" ? "0".repeat(64) : crypto.createHash("sha256").update(zipBuf).digest("hex")) + "  Cerberus.zip\n");
  res.statusCode = 404; res.end();
}).listen(API_PORT, "127.0.0.1");

const killPort = () => { try { const o = execSync(`netstat -ano | findstr :${PORT}`, { encoding: "utf8" }); for (const l of o.split("\n")) if (/LISTENING/.test(l)) { try { execSync(`taskkill /F /T /PID ${l.trim().split(/\s+/).pop()}`, { stdio: "ignore" }); } catch {} } } catch {} };
const tokenOf = async () => (await (await fetch(B + "/")).text()).match(/panel-token" content="([a-f0-9]+)/)[1];
const call = async (u, body) => { const tok = await tokenOf(); const r = await fetch(B + u, { method: body ? "POST" : "GET", headers: { "x-panel-token": tok, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }); return r.json(); };
const restarted = async () => { for (let i = 0; i < 20; i++) { try { await tokenOf(); await sleep(250); } catch { break; } } return up(); }; // wait for it to go down, then come back
const up = async () => { for (let i = 0; i < 40; i++) { try { await tokenOf(); return true; } catch { await sleep(500); } } return false; };

(async () => {
  killPort();
  spawn(process.execPath, ["server.js"], { cwd: inst, stdio: "ignore", windowsHide: true, env: Object.assign({}, process.env, { PORT: String(PORT), CERBERUS_UPDATE_API: `http://127.0.0.1:${API_PORT}/latest`, OLLAMA_URL: "http://127.0.0.1:1" }) }).unref();
  assert(await up(), "server did not start");
  try {
    await T("reports installed version, nothing available before checking", async () => { const s = await call("/panel/update"); assert.strictEqual(s.version, "1.0.0"); assert.strictEqual(s.available, false); assert.strictEqual(s.dev, false); });
    await T("check finds 9.9.9", async () => { const s = await call("/panel/update/check", {}); assert.strictEqual(s.latest, "9.9.9"); assert.strictEqual(s.available, true); assert.ok(/Nine/.test(s.notes)); });

    mode = "badhash";
    await T("wrong checksum is refused and nothing changes", async () => { const j = await call("/panel/update/install", {}); assert.ok(/checksum/i.test(j.error), JSON.stringify(j)); assert.strictEqual(read("version.txt").trim(), "1.0.0"); assert.strictEqual(read("brandnew.txt"), null); });
    mode = "nosha"; await call("/panel/update/check", {});
    await T("release without a .sha256 is refused", async () => { const j = await call("/panel/update/install", {}); assert.ok(/sha256/i.test(j.error), JSON.stringify(j)); assert.strictEqual(read("brandnew.txt"), null); });
    mode = "good"; await call("/panel/update/check", {});

    await T("install swaps code, keeps data, blocks path traversal", async () => {
      const j = await call("/panel/update/install", {}); assert.ok(j.ok, JSON.stringify(j));
      assert.ok(await restarted(), "server did not come back after the update");
      assert.strictEqual(read("version.txt").trim(), "9.9.9");
      assert.strictEqual(read("brandnew.txt"), "added in 9.9.9");
      assert.ok(/NEW-9\.9\.9/.test(read("public/index.html")));
      assert.strictEqual(read("config.json"), '{"model":"keep-me"}', "config.json must be kept");
      assert.strictEqual(read("workspace/docs/welcome.md"), "MY EDITED WELCOME", "workspace must be kept");
      assert.ok(!fs.existsSync(path.join(inst, "..", "evil.txt")) && !fs.existsSync(path.join(inst, "..", "..", "evil.txt")), "zip-slip file was written");
    });
    await T("server restarted on the new version and offers rollback", async () => { const s = await call("/panel/update"); assert.strictEqual(s.version, "9.9.9"); assert.strictEqual(s.previous, "1.0.0"); assert.strictEqual(s.available, false); });
    await T("rollback restores 1.0.0 code", async () => {
      const j = await call("/panel/update/rollback", {}); assert.ok(j.ok, JSON.stringify(j));
      assert.ok(await restarted(), "server did not come back after rollback");
      assert.strictEqual(read("version.txt").trim(), "1.0.0"); assert.ok(!/NEW-9\.9\.9/.test(read("public/index.html"))); assert.strictEqual(read("config.json"), '{"model":"keep-me"}');
      assert.strictEqual((await call("/panel/update")).version, "1.0.0");
    });
  } finally { killPort(); api.close(); fs.rmSync(inst, { recursive: true, force: true }); console.log(`${pass} passed`); process.exit(process.exitCode || 0); }
})();
