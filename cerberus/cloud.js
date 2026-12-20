// Optional cloud models for Cerberus. Local Ollama stays the default; nothing here runs unless you add a provider.
// The rest of the app speaks Ollama's chat format. This file translates that to/from
//   - Anthropic's Messages API ("anthropic")
//   - any OpenAI-compatible Chat Completions API ("openai": OpenAI, OpenRouter, LM Studio, Together, ...)
// Model ids look like  cloud:<providerId>:<model>.  API keys live in providers.json on this PC and are
// never sent to the browser.
const fs = require("fs");

const PRESETS = {
  anthropic: { name: "Anthropic (Claude)", type: "anthropic", baseUrl: "https://api.anthropic.com", models: ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"] },
  openai: { name: "OpenAI", type: "openai", baseUrl: "https://api.openai.com/v1", models: [] },
  openrouter: { name: "OpenRouter", type: "openai", baseUrl: "https://openrouter.ai/api/v1", models: [] },
};

const clean = (p, i) => {
  const type = p && p.type === "anthropic" ? "anthropic" : "openai";
  const baseUrl = String((p && p.baseUrl) || "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(baseUrl)) throw new Error("Provider needs a base URL starting with https://");
  const models = (Array.isArray(p && p.models) ? p.models : String((p && p.models) || "").split(","))
    .map((m) => String(m).trim()).filter(Boolean).slice(0, 50);
  return {
    id: String((p && p.id) || "").replace(/[^a-z0-9_-]/gi, "").slice(0, 30) || ("p" + Date.now().toString(36) + i),
    type, name: String((p && p.name) || type).trim().slice(0, 40) || type, baseUrl, models, apiKey: String((p && p.apiKey) || ""),
  };
};

function createCloud({ file }) {
  let providers = null;
  const load = () => {
    if (providers) return providers;
    try { providers = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")).providers.map(clean); } catch { providers = []; }
    return providers;
  };
  const publicView = () => load().map(({ apiKey, ...rest }) => ({ ...rest, hasKey: !!apiKey }));
  function save(list) {
    const old = new Map(load().map((p) => [p.id, p]));
    const next = (Array.isArray(list) ? list : []).slice(0, 10).map((p, i) => {
      const c = clean(p, i), o = old.get(c.id);
      if (!c.apiKey && o && !(p && p.clearKey)) c.apiKey = o.apiKey;     // blank = keep the saved key
      return c;
    });
    fs.writeFileSync(file, JSON.stringify({ providers: next }, null, 2) + "\n", "utf8");
    providers = next;
    return publicView();
  }
  const models = () => load().flatMap((p) => p.models.map((m) => ({ id: `cloud:${p.id}:${m}`, label: m, provider: p.name })));
  const isCloud = (model) => typeof model === "string" && model.startsWith("cloud:");
  function resolve(model) {
    const [, pid, ...rest] = model.split(":");
    const p = load().find((x) => x.id === pid);
    if (!p) throw new Error("Cloud provider not found. Add it under Settings, Cloud models.");
    if (!p.apiKey) throw new Error(`No API key saved for ${p.name}.`);
    return { p, model: rest.join(":") };
  }

  // ---- shared helpers ----
  async function* sseEvents(res) {
    const reader = res.body.getReader(), dec = new TextDecoder(); let buf = "";
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i).replace(/^\r?\n\r?\n/, "");
        let event = "", data = "";
        for (const line of block.split(/\r?\n/)) { if (line.startsWith("event:")) event = line.slice(6).trim(); else if (line.startsWith("data:")) data += line.slice(5).trim(); }
        if (data && data !== "[DONE]") { try { yield { event, data: JSON.parse(data) }; } catch { /* keepalive */ } }
      }
    }
  }
  const apiError = async (res, who) => {
    const t = await res.text().catch(() => ""); let msg = t.slice(0, 400);
    try { const j = JSON.parse(t); msg = (j.error && (j.error.message || j.error)) || j.message || msg; } catch {}
    throw Object.assign(new Error(`${who}: ${typeof msg === "string" ? msg : JSON.stringify(msg)} (HTTP ${res.status})`), { status: res.status });
  };
  // Ollama messages carry no tool-call ids, but cloud APIs need them: invent stable ones and match results in order.
  function withIds(messages) {
    let n = 0, pending = [];
    return messages.map((m) => {
      if (m.role === "assistant" && m.tool_calls && m.tool_calls.length) {
        pending = m.tool_calls.map((c) => ({ id: "call_" + (++n), name: c.function.name }));
        return Object.assign({}, m, { _ids: pending.map((p) => p.id) });
      }
      if (m.role === "tool") {
        const k = pending.findIndex((p) => p.name === m.tool_name); const hit = pending.splice(k >= 0 ? k : 0, 1)[0];
        return Object.assign({}, m, { _id: hit ? hit.id : "call_" + (++n) });
      }
      return m;
    });
  }
  // Images arrive Ollama-style (m.images = base64 strings); detect the type from the first bytes.
  const imgMime = (b64) => (b64.startsWith("iVBOR") ? "image/png" : b64.startsWith("R0lGOD") ? "image/gif" : b64.startsWith("UklGR") ? "image/webp" : b64.startsWith("Qk") ? "image/bmp" : "image/jpeg");
  const argsOf = (c) => (c.function.arguments && typeof c.function.arguments === "object" ? c.function.arguments : {});

  // ---- Anthropic ----
  function toAnthropic(body) {
    const msgs = withIds(body.messages), out = []; let system = "";
    for (const m of msgs) {
      if (m.role === "system") { system += (system ? "\n\n" : "") + m.content; continue; }
      if (m.role === "tool") {
        const block = { type: "tool_result", tool_use_id: m._id, content: String(m.content || "") };
        const last = out[out.length - 1];
        if (last && last.role === "user" && Array.isArray(last.content) && last.content.every((b) => b.type === "tool_result")) last.content.push(block);
        else out.push({ role: "user", content: [block] });
      } else if (m.role === "assistant") {
        const blocks = [];
        if (m.content) blocks.push({ type: "text", text: m.content });
        (m.tool_calls || []).forEach((c, i) => blocks.push({ type: "tool_use", id: m._ids[i], name: c.function.name, input: argsOf(c) }));
        if (blocks.length) out.push({ role: "assistant", content: blocks });
      } else if (m.images && m.images.length) {
        out.push({ role: "user", content: m.images.map((b) => ({ type: "image", source: { type: "base64", media_type: imgMime(b), data: b } })).concat([{ type: "text", text: String(m.content || "") || "(see image)" }]) });
      } else out.push({ role: "user", content: String(m.content || "") });
    }
    const o = body.options || {};
    const req = { model: null, max_tokens: o.num_predict > 0 ? o.num_predict : 8192, messages: out, stream: true };
    if (system) req.system = system;
    if (typeof o.temperature === "number") req.temperature = Math.min(o.temperature, 1);
    if (body.tools && body.tools.length) req.tools = body.tools.map((t) => ({ name: t.function.name, description: t.function.description || "", input_schema: t.function.parameters || { type: "object", properties: {} } }));
    return req;
  }
  async function anthropicChat(p, model, body, emit, signal) {
    const post = (req) => fetch(p.baseUrl + "/v1/messages", { method: "POST", signal, headers: { "content-type": "application/json", "x-api-key": p.apiKey, "anthropic-version": "2023-06-01" }, body: JSON.stringify(req) });
    let req = toAnthropic(body); req.model = model;
    let res = await post(req);
    if (!res.ok && req.temperature !== undefined && res.status === 400) { const e = await res.clone().text(); if (/temperature/i.test(e)) { delete req.temperature; res = await post(req); } }
    if (!res.ok) await apiError(res, p.name);
    const t0 = Date.now(), blocks = {}; let outTok = 0;
    for await (const { data } of sseEvents(res)) {
      if (data.type === "content_block_start") blocks[data.index] = { type: data.content_block.type, id: data.content_block.id, name: data.content_block.name, json: "" };
      else if (data.type === "content_block_delta") {
        const d = data.delta, b = blocks[data.index];
        if (d.type === "text_delta") emit({ message: { role: "assistant", content: d.text } });
        else if (d.type === "thinking_delta") emit({ message: { role: "assistant", content: "", thinking: d.thinking } });
        else if (d.type === "input_json_delta" && b) b.json += d.partial_json;
      } else if (data.type === "content_block_stop") {
        const b = blocks[data.index];
        if (b && b.type === "tool_use") { let args = {}; try { args = b.json ? JSON.parse(b.json) : {}; } catch {} emit({ message: { role: "assistant", content: "", tool_calls: [{ function: { name: b.name, arguments: args } }] } }); }
      } else if (data.type === "message_delta" && data.usage) outTok = data.usage.output_tokens || outTok;
      else if (data.type === "error") throw new Error(`${p.name}: ${data.error && data.error.message}`);
    }
    emit({ done: true, eval_count: outTok, eval_duration: Math.max(Date.now() - t0, 1) * 1e6 });
  }

  // ---- OpenAI-compatible ----
  function toOpenAI(body) {
    const msgs = withIds(body.messages), out = [];
    for (const m of msgs) {
      if (m.role === "tool") out.push({ role: "tool", tool_call_id: m._id, content: String(m.content || "") });
      else if (m.role === "assistant") {
        const o = { role: "assistant", content: m.content || null };
        if (m.tool_calls && m.tool_calls.length) o.tool_calls = m.tool_calls.map((c, i) => ({ id: m._ids[i], type: "function", function: { name: c.function.name, arguments: JSON.stringify(argsOf(c)) } }));
        out.push(o);
      } else if (m.images && m.images.length && m.role === "user") {
        out.push({ role: "user", content: [{ type: "text", text: String(m.content || "") || "(see image)" }].concat(m.images.map((b) => ({ type: "image_url", image_url: { url: "data:" + imgMime(b) + ";base64," + b } }))) });
      } else out.push({ role: m.role, content: String(m.content || "") });
    }
    const o = body.options || {};
    const req = { model: null, messages: out, stream: true, stream_options: { include_usage: true } };
    if (typeof o.temperature === "number") req.temperature = o.temperature;
    if (o.num_predict > 0) req.max_tokens = o.num_predict;
    if (body.tools && body.tools.length) req.tools = body.tools.map((t) => ({ type: "function", function: t.function }));
    return req;
  }
  async function openaiChat(p, model, body, emit, signal) {
    const post = (req) => fetch(p.baseUrl + "/chat/completions", { method: "POST", signal, headers: { "content-type": "application/json", authorization: "Bearer " + p.apiKey }, body: JSON.stringify(req) });
    let req = toOpenAI(body); req.model = model;
    let res = await post(req);
    if (!res.ok && res.status === 400) { const e = await res.clone().text(); if (/temperature/i.test(e) && req.temperature !== undefined) { delete req.temperature; res = await post(req); } else if (/stream_options/i.test(e)) { delete req.stream_options; res = await post(req); } }
    if (!res.ok) await apiError(res, p.name);
    const t0 = Date.now(), calls = {}; let outTok = 0;
    for await (const { data } of sseEvents(res)) {
      if (data.usage && data.usage.completion_tokens) outTok = data.usage.completion_tokens;
      const ch = data.choices && data.choices[0]; if (!ch) continue;
      const d = ch.delta || {};
      if (d.content) emit({ message: { role: "assistant", content: d.content } });
      const th = d.reasoning_content || d.reasoning; if (th) emit({ message: { role: "assistant", content: "", thinking: th } });
      for (const tc of d.tool_calls || []) {
        const c = (calls[tc.index || 0] = calls[tc.index || 0] || { name: "", args: "" });
        if (tc.function && tc.function.name) c.name += tc.function.name;
        if (tc.function && tc.function.arguments) c.args += tc.function.arguments;
      }
    }
    for (const c of Object.values(calls)) { let args = {}; try { args = c.args ? JSON.parse(c.args) : {}; } catch {} emit({ message: { role: "assistant", content: "", tool_calls: [{ function: { name: c.name, arguments: args } }] } }); }
    emit({ done: true, eval_count: outTok, eval_duration: Math.max(Date.now() - t0, 1) * 1e6 });
  }

  // Runs one chat call; emit() receives Ollama-format chunks.
  async function chat(body, emit, signal) {
    const { p, model } = resolve(body.model);
    return (p.type === "anthropic" ? anthropicChat : openaiChat)(p, model, body, emit, signal);
  }
  // Same, but collected into one Ollama-style non-streaming message.
  async function chatOnce(body, signal) {
    let content = "", thinking = "", tool_calls = [];
    await chat(body, (j) => { const m = j.message; if (m) { content += m.content || ""; thinking += m.thinking || ""; if (m.tool_calls) tool_calls = tool_calls.concat(m.tool_calls); } }, signal);
    return { message: Object.assign({ role: "assistant", content }, tool_calls.length ? { tool_calls } : {}), done: true };
  }

  return { load, publicView, save, models, isCloud, chat, chatOnce, PRESETS };
}

module.exports = { createCloud, PRESETS };
