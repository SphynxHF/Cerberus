// Self-update from GitHub releases. No dependencies.
// Flow: ask the releases API for the newest tag -> (on request) download Cerberus.zip, check its SHA-256
// against the Cerberus.zip.sha256 file in the same release -> back up the current code to previous/ -> copy the new code
// over the install -> restart. Your settings, bots, schedules, providers and workspace are never touched.
// Only installed copies (the ones with a version.txt) update themselves; a git checkout is left alone.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { unzip } = require("./extract");

const PROTECTED_TOP = new Set(["workspace", "previous", ".update"]);
const PROTECTED_FILES = new Set(["config.json", "mcp.json", "agents.json", "schedules.json", "providers.json", "update.json"]);
const API = process.env.CERBERUS_UPDATE_API || "https://api.github.com/repos/SphynxHF/Cerberus/releases/latest";

const semver = (v) => { const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(v || "")); return m ? [+m[1], +m[2], +m[3]] : null; };
const newer = (a, b) => { const x = semver(a), y = semver(b); if (!x || !y) return false; for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };

function createUpdater({ root, runningTasks = () => 0, restart }) {
  const prefsFile = path.join(root, "update.json"), verFile = path.join(root, "version.txt"), prevDir = path.join(root, "previous");
  const readVer = (f) => { try { return fs.readFileSync(f, "utf8").trim() || null; } catch { return null; } };
  let prefs = { check: true }; try { prefs = Object.assign(prefs, JSON.parse(fs.readFileSync(prefsFile, "utf8"))); } catch {}
  if (process.env.CERBERUS_UPDATE_CHECK === "0") prefs.check = false;
  const st = { latest: null, notes: "", zipUrl: "", shaUrl: "", checkedAt: 0, error: "", checking: false, busy: "" };
  const current = () => readVer(verFile);
  const state = () => {
    const cur = current(), prev = readVer(path.join(prevDir, "version.txt"));
    return { version: cur, dev: !cur, check: prefs.check, checking: st.checking, busy: st.busy, latest: st.latest, available: !!(cur && st.latest && newer(st.latest, cur)), notes: st.notes, checkedAt: st.checkedAt, error: st.error, previous: fs.existsSync(path.join(prevDir, "manifest.json")) ? prev || "older" : null };
  };
  const trusted = (u) => { try { const x = new URL(u); return x.protocol === "https:" || x.origin === new URL(API).origin; } catch { return false; } };

  async function check() {
    if (!current()) { st.error = "This copy is not an installed release (no version.txt), so it does not update itself."; return state(); }
    st.checking = true; st.error = "";
    try {
      const r = await fetch(API, { headers: { accept: "application/vnd.github+json", "user-agent": "Cerberus-updater" }, signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error(r.status === 404 ? "No releases found" : `GitHub answered ${r.status}`);
      const j = await r.json(), assets = j.assets || [];
      const zip = assets.find((a) => a.name === "Cerberus.zip"), sha = assets.find((a) => a.name === "Cerberus.zip.sha256");
      st.latest = String(j.tag_name || "").replace(/^v/, "") || null; st.notes = String(j.body || "").slice(0, 4000);
      st.zipUrl = zip ? zip.browser_download_url : ""; st.shaUrl = sha ? sha.browser_download_url : ""; st.checkedAt = Date.now();
    } catch (e) { st.error = "Could not check for updates: " + (e.message || e); }
    st.checking = false; return state();
  }

  const get = async (url, max, ms) => {
    if (!trusted(url)) throw new Error("Refusing to download from " + url);
    const r = await fetch(url, { headers: { "user-agent": "Cerberus-updater" }, signal: AbortSignal.timeout(ms) });
    if (!r.ok) throw new Error(`Download failed (${r.status})`);
    if (+r.headers.get("content-length") > max) throw new Error("Download is larger than expected");
    const b = Buffer.from(await r.arrayBuffer()); if (b.length > max) throw new Error("Download is larger than expected"); return b;
  };
  const clean = (n) => n.replace(/\\/g, "/").replace(/^Cerberus\//, "");
  const safeRel = (n) => n && !n.endsWith("/") && !n.startsWith("/") && !/(^|\/)\.\.(\/|$)/.test(n) && !/^[a-zA-Z]:/.test(n);
  const isData = (rel) => PROTECTED_TOP.has(rel.split("/")[0]) || PROTECTED_FILES.has(rel);

  function copyTree(entries, fromFn, toRoot) { // entries: relative paths
    for (const rel of entries) { const dest = path.join(toRoot, rel); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, fromFn(rel)); }
  }
  function backup(files, version) {
    fs.rmSync(prevDir, { recursive: true, force: true }); fs.mkdirSync(prevDir, { recursive: true });
    const have = files.filter((f) => fs.existsSync(path.join(root, f)));
    // files that exist now under public/ but are not in the new release would otherwise be lost on rollback
    const pub = []; const walk = (d, base) => { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { const rel = base + "/" + e.name; if (e.isDirectory()) walk(path.join(d, e.name), rel); else pub.push(rel); } };
    walk(path.join(root, "public"), "public");
    const all = [...new Set(have.concat(pub, ["version.txt"].filter((f) => fs.existsSync(path.join(root, f)))))];
    copyTree(all, (rel) => fs.readFileSync(path.join(root, rel)), prevDir);
    fs.writeFileSync(path.join(prevDir, "manifest.json"), JSON.stringify({ version, files: all }));
    return all;
  }

  async function install({ force } = {}) {
    if (st.busy) throw new Error("An update is already in progress");
    const cur = current(); if (!cur) throw new Error("This copy is not an installed release, so it cannot update itself.");
    if (!st.latest) await check();
    if (!(st.latest && newer(st.latest, cur))) throw new Error("You already have the newest version.");
    if (!st.zipUrl || !st.shaUrl) throw new Error("This release has no Cerberus.zip.sha256 next to Cerberus.zip, so it cannot be verified. Not installing.");
    const running = runningTasks(); if (running && !force) { const e = new Error(`${running} bot task(s) are running and would be stopped.`); e.needsForce = true; throw e; }
    try {
      st.busy = "downloading";
      const zipBuf = await get(st.zipUrl, 100e6, 120000), shaTxt = (await get(st.shaUrl, 4096, 20000)).toString("utf8");
      st.busy = "verifying";
      const want = (/[a-fA-F0-9]{64}/.exec(shaTxt) || [])[0], got = crypto.createHash("sha256").update(zipBuf).digest("hex");
      if (!want || want.toLowerCase() !== got) throw new Error("The download does not match its SHA-256 checksum. Nothing was installed.");
      const z = unzip(zipBuf), names = z.names.map((n) => ({ raw: n, rel: clean(n) })).filter((e) => safeRel(e.rel));
      const code = names.filter((e) => !isData(e.rel));
      if (!code.some((e) => e.rel === "server.js")) throw new Error("The download does not look like a Cerberus release (no server.js).");
      const bytes = new Map(code.map((e) => [e.rel, z.read(e.raw)])); // read everything first: fail before touching the install
      st.busy = "installing";
      const rels = [...bytes.keys()].filter((r) => r !== "version.txt");
      backup(rels, cur);
      try {
        fs.rmSync(path.join(root, "public"), { recursive: true, force: true });
        copyTree(rels, (r) => bytes.get(r), root);
        fs.writeFileSync(verFile, st.latest + "\n");
      } catch (e) { rollbackFiles(); throw new Error("Could not write the update (" + e.message + "). The previous version was restored."); }
      st.busy = "restarting";
      setTimeout(() => restart(), 700);
      return { ok: true, version: st.latest };
    } catch (e) { st.busy = st.busy === "restarting" ? "restarting" : ""; throw e; }
  }

  function rollbackFiles() {
    const m = JSON.parse(fs.readFileSync(path.join(prevDir, "manifest.json"), "utf8"));
    fs.rmSync(path.join(root, "public"), { recursive: true, force: true });
    copyTree(m.files, (rel) => fs.readFileSync(path.join(prevDir, rel)), root);
    return m;
  }
  function rollback() {
    if (st.busy) throw new Error("An update is in progress");
    if (!fs.existsSync(path.join(prevDir, "manifest.json"))) throw new Error("There is no previous version to go back to.");
    const m = rollbackFiles(); st.latest = null; st.busy = "restarting"; setTimeout(() => restart(), 700);
    return { ok: true, version: m.version };
  }

  let timer = null;
  function startAuto() {
    if (timer || !current()) return;
    const tick = () => { if (prefs.check) check().catch(() => {}); };
    setTimeout(tick, 20000); timer = setInterval(tick, 24 * 3600 * 1000); timer.unref && timer.unref();
  }
  function setCheck(on) { prefs.check = !!on; try { fs.writeFileSync(prefsFile, JSON.stringify({ check: prefs.check })); } catch {} return state(); }
  return { state, check, install, rollback, startAuto, setCheck, semver, newer };
}

module.exports = { createUpdater, newer };
