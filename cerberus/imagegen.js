// Image generation through a local engine you run next to Ollama. No dependencies.
//   kind "a1111":  Automatic1111 / Forge / SD.Next  (start with --api, default http://127.0.0.1:7860)
//   kind "comfy":  ComfyUI                          (default http://127.0.0.1:8188)
// Settings live in imagegen.json: { kind, url, checkpoint, steps, width, height }
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const DEFAULTS = { kind: "a1111", url: "http://127.0.0.1:7860", checkpoint: "", steps: 25, width: 768, height: 768, launchDir: "" };
const DEFAULT_URL = { a1111: "http://127.0.0.1:7860", comfy: "http://127.0.0.1:8188" };
const clamp = (n, lo, hi, d) => { n = Math.round(Number(n)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const snap = (n) => Math.round(n / 8) * 8; // latent sizes must be multiples of 8

function createImageGen({ file }) {
  let cfg = Object.assign({}, DEFAULTS);
  try { Object.assign(cfg, JSON.parse(fs.readFileSync(file, "utf8"))); } catch {}

  const base = () => String(cfg.url || DEFAULT_URL[cfg.kind]).replace(/\/+$/, "");
  const local = () => { try { const u = new URL(base()); return ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname); } catch { return false; } };
  const settings = () => Object.assign({}, cfg);
  function save(next) {
    const n = Object.assign({}, cfg, next || {});
    n.kind = n.kind === "comfy" ? "comfy" : "a1111";
    n.url = String(n.url || DEFAULT_URL[n.kind]).trim();
    try { const u = new URL(n.url); if (!/^https?:$/.test(u.protocol)) throw 0; } catch { throw new Error("The engine address must look like http://127.0.0.1:7860"); }
    n.checkpoint = String(n.checkpoint || ""); n.launchDir = String(n.launchDir || "").trim();
    n.steps = clamp(n.steps, 1, 100, 25); n.width = snap(clamp(n.width, 256, 1536, 768)); n.height = snap(clamp(n.height, 256, 1536, 768));
    cfg = n; fs.writeFileSync(file, JSON.stringify(cfg, null, 2)); return settings();
  }

  const j = async (p, opt, ms = 8000) => {
    const r = await fetch(base() + p, Object.assign({ signal: AbortSignal.timeout(ms) }, opt));
    if (!r.ok) throw new Error(`${p} answered ${r.status}: ${(await r.text()).slice(0, 300)}`);
    return r.json();
  };

  async function checkpoints() {
    if (cfg.kind === "comfy") { const o = await j("/object_info/CheckpointLoaderSimple"); return (((o.CheckpointLoaderSimple || {}).input || {}).required || {}).ckpt_name?.[0] || []; }
    return (await j("/sdapi/v1/sd-models")).map((m) => m.title || m.model_name);
  }
  // Is the engine reachable, and which models does it have?
  async function status() {
    const out = { kind: cfg.kind, url: base(), settings: settings(), online: false, checkpoints: [], error: "", canStart: canStart(), weStarted: !!child };
    try { out.checkpoints = await checkpoints(); out.online = true; }
    catch (e) { out.error = /fetch failed|ECONNREFUSED|timeout|aborted/i.test(String(e.message)) ? `Nothing is answering at ${base()}. Start ${cfg.kind === "comfy" ? "ComfyUI" : "Forge or AUTOMATIC1111 (with the --api flag)"} first.` : String(e.message); }
    return out;
  }

  const opts = (a) => ({
    prompt: String(a.prompt || "").trim(), negative: String(a.negative_prompt || a.negative || "").trim(),
    width: snap(clamp(a.width, 256, 1536, cfg.width)), height: snap(clamp(a.height, 256, 1536, cfg.height)),
    steps: clamp(a.steps, 1, 100, cfg.steps), seed: Number.isFinite(+a.seed) && a.seed !== "" && a.seed != null ? Math.abs(Math.round(+a.seed)) % 4294967295 : Math.floor(Math.random() * 4294967295),
  });

  async function genA1111(o) {
    const body = { prompt: o.prompt, negative_prompt: o.negative, width: o.width, height: o.height, steps: o.steps, seed: o.seed, batch_size: 1, n_iter: 1 };
    if (cfg.checkpoint) body.override_settings = { sd_model_checkpoint: cfg.checkpoint };
    const r = await j("/sdapi/v1/txt2img", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, 15 * 60000);
    if (!r.images || !r.images[0]) throw new Error("The engine returned no image");
    return Buffer.from(String(r.images[0]).replace(/^data:image\/\w+;base64,/, ""), "base64");
  }
  async function genComfy(o) {
    let ckpt = cfg.checkpoint;
    if (!ckpt) { const list = await checkpoints(); if (!list.length) throw new Error("ComfyUI has no checkpoint models. Put a .safetensors model in ComfyUI/models/checkpoints."); ckpt = list[0]; }
    const wf = {
      1: { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: ckpt } },
      2: { class_type: "CLIPTextEncode", inputs: { text: o.prompt, clip: ["1", 1] } },
      3: { class_type: "CLIPTextEncode", inputs: { text: o.negative, clip: ["1", 1] } },
      4: { class_type: "EmptyLatentImage", inputs: { width: o.width, height: o.height, batch_size: 1 } },
      5: { class_type: "KSampler", inputs: { model: ["1", 0], positive: ["2", 0], negative: ["3", 0], latent_image: ["4", 0], seed: o.seed, steps: o.steps, cfg: 7, sampler_name: "euler", scheduler: "normal", denoise: 1 } },
      6: { class_type: "VAEDecode", inputs: { samples: ["5", 0], vae: ["1", 2] } },
      7: { class_type: "SaveImage", inputs: { images: ["6", 0], filename_prefix: "cerberus" } },
    };
    const q = await j("/prompt", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: wf }) });
    if (!q.prompt_id) throw new Error("ComfyUI did not accept the job" + (q.error ? ": " + JSON.stringify(q.error).slice(0, 300) : ""));
    const end = Date.now() + 15 * 60000;
    while (Date.now() < end) {
      await new Promise((r) => setTimeout(r, 1000));
      const h = await j("/history/" + q.prompt_id);
      const e = h[q.prompt_id];
      if (!e) continue;
      if (e.status && e.status.status_str === "error") throw new Error("ComfyUI reported an error while generating");
      const imgs = Object.values(e.outputs || {}).flatMap((x) => x.images || []);
      if (imgs.length) {
        const i = imgs[0], r = await fetch(`${base()}/view?filename=${encodeURIComponent(i.filename)}&subfolder=${encodeURIComponent(i.subfolder || "")}&type=${encodeURIComponent(i.type || "output")}`, { signal: AbortSignal.timeout(30000) });
        if (!r.ok) throw new Error("Could not fetch the image from ComfyUI");
        return Buffer.from(await r.arrayBuffer());
      }
    }
    throw new Error("Timed out waiting for ComfyUI (15 minutes)");
  }

  // ---- one-click start for a portable ComfyUI (python_embeded\\python.exe + ComfyUI\\main.py); only ever launches that fixed layout
  const comfyHome = (d) => { // accept the portable folder, or a folder that contains it
    for (const c of [d, path.join(d, "ComfyUI_windows_portable")]) if (c && fs.existsSync(path.join(c, "python_embeded", "python.exe")) && fs.existsSync(path.join(c, "ComfyUI", "main.py"))) return c;
    return null;
  };
  const findComfy = () => {
    const tries = [cfg.launchDir, path.join(os.homedir(), "ComfyUI"), path.join(os.homedir(), "ComfyUI_windows_portable"), path.join(os.homedir(), "Desktop", "ComfyUI_windows_portable")];
    for (const t of tries) { const h = t && comfyHome(t); if (h) return h; }
    return null;
  };
  let child = null;
  const canStart = () => cfg.kind === "comfy" && local() && process.platform === "win32" && !!findComfy();
  async function start() {
    if (cfg.kind !== "comfy") throw new Error("One-click start is only for ComfyUI. Start Forge or AUTOMATIC1111 yourself (with --api).");
    if (!local()) throw new Error("The engine address is not on this computer, so Cerberus will not start it.");
    const home = findComfy(); if (!home) throw new Error("Could not find a portable ComfyUI. Put its folder in the Folder box (the one with python_embeded and ComfyUI inside).");
    if ((await status()).online) return { started: false, already: true };
    if (!child) {
      const port = new URL(base()).port || "8188";
      child = spawn(path.join(home, "python_embeded", "python.exe"), ["-s", path.join("ComfyUI", "main.py"), "--windows-standalone-build", "--listen", "127.0.0.1", "--port", port], { cwd: home, detached: true, stdio: "ignore", windowsHide: true });
      child.on("exit", () => { child = null; }); child.on("error", () => { child = null; }); child.unref();
    }
    for (let i = 0; i < 60; i++) { await new Promise((r) => setTimeout(r, 2000)); if ((await status()).online) return { started: true }; if (!child) throw new Error("ComfyUI exited while starting. Open it once with run_nvidia_gpu.bat to see the error."); }
    throw new Error("ComfyUI did not come up within two minutes.");
  }
  function stop() { // only an engine this server started
    if (!child) throw new Error("Cerberus did not start this engine, so it will not stop it.");
    try { require("child_process").execSync(`taskkill /F /T /PID ${child.pid}`, { stdio: "ignore" }); } catch {} child = null; return true;
  }

  let busy = false;
  // Returns { buffer, seed, ... } for the caller to save. One job at a time: a GPU renders one image at once.
  async function generate(args) {
    const o = opts(args || {});
    if (!o.prompt) throw new Error("A prompt is required");
    if (o.prompt.length > 2000) throw new Error("Prompt is too long (2000 characters max)");
    if (busy) throw new Error("An image is already being generated. Try again when it finishes.");
    busy = true;
    try {
      let st = await status();
      if (!st.online && canStart()) { await start(); st = await status(); } // launch the engine on demand
      if (!st.online) throw new Error(st.error);
      const buffer = cfg.kind === "comfy" ? await genComfy(o) : await genA1111(o);
      if (buffer.length < 8 || buffer.readUInt32BE(0) !== 0x89504e47) throw new Error("The engine did not return a PNG image");
      return Object.assign({ buffer }, o);
    } finally { busy = false; }
  }
  return { settings, save, status, generate, start, stop, canStart, isBusy: () => busy, local };
}

module.exports = { createImageGen };
