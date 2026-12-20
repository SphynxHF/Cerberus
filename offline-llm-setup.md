# Offline LLM / AI Bot / Agent Setup (Windows 11)

"Offline" here means: download the software and model weights once while online, then everything runs locally with no internet and no API keys.

## 0. Check your hardware first

| VRAM (GPU) | What runs well |
|---|---|
| 6-8 GB | 3B-8B models, 4-bit quantized (Llama 3.x 8B, Qwen 3 4B/8B, Gemma 3 4B) |
| 12-16 GB | 8B-14B models comfortably, 24B-32B tight (Qwen3 14B, Mistral Small 24B Q4) |
| 24 GB+ | 27B-32B models at Q4-Q6, good for coding agents (Qwen3-Coder, Gemma 3 27B) |
| CPU only | 1B-4B models; works but slow |

Rule of thumb: model file size (GB) + 2-4 GB for context must fit in VRAM (or RAM, slower). Look for `Q4_K_M` GGUF files as the default quality/size balance.

Check your GPU: `nvidia-smi` in PowerShell.

---

## 1. Pick a runtime (the engine that runs the model)

| Tool | Best for | Link |
|---|---|---|
| **Ollama** | Easiest. CLI + local API on port 11434. Most tools integrate with it. | https://ollama.com/download |
| **LM Studio** | GUI, model browser, built-in OpenAI-compatible server. | https://lmstudio.ai |
| **llama.cpp** | Max control/performance, what the others are built on. | https://github.com/ggml-org/llama.cpp |
| **Jan** | Open-source ChatGPT-style desktop app, fully offline. | https://jan.ai |
| **KoboldCpp** | Single exe, good for creative writing / roleplay. | https://github.com/LostRuinedHuniverse/koboldcpp |
| **vLLM** | Fast multi-user serving (Linux/WSL, big GPU). | https://docs.vllm.ai |

**Recommended start: Ollama.**

```powershell
winget install Ollama.Ollama
ollama pull qwen3:8b          # general chat + tool use
ollama pull qwen2.5-coder:14b # coding
ollama pull nomic-embed-text  # embeddings for RAG
ollama run qwen3:8b
```

The local API is then at `http://localhost:11434` (OpenAI-compatible at `/v1`).

Model libraries:
- Ollama library: https://ollama.com/library
- Hugging Face GGUF models: https://huggingface.co/models?library=gguf
- LM Studio model catalog: https://lmstudio.ai/models

To go truly air-gapped, download GGUFs on an online machine and copy them over (`ollama create` from a Modelfile, or drop into LM Studio's models folder).

---

## 2. Chat UI / local "ChatGPT" with document Q&A (RAG)

| Tool | Notes | Link |
|---|---|---|
| **Open WebUI** | Best full-featured UI; works with Ollama; RAG, web search toggle, tools. | https://github.com/open-webui/open-webui |
| **AnythingLLM** | Desktop app; drag in PDFs/docs, built-in vector DB, agents. Easiest RAG. | https://anythingllm.com |
| **LibreChat** | Multi-provider UI, self-hosted. | https://github.com/danny-avila/LibreChat |
| **Msty** | Polished desktop client for local models. | https://msty.ai |

Open WebUI via Docker:

```powershell
docker run -d -p 3000:8080 --add-host=host.docker.internal:host-gateway -v open-webui:/app/backend/data --name open-webui ghcr.io/open-webui/open-webui:main
```

Then open http://localhost:3000. Docs: https://docs.openwebui.com

---

## 3. Local coding agents (hook into your editor / repo)

| Tool | Notes | Link |
|---|---|---|
| **Continue** | VS Code / JetBrains extension; chat, autocomplete, edit with local models. | https://continue.dev |
| **Cline** | VS Code agent that edits files and runs commands; supports Ollama/LM Studio. | https://github.com/cline/cline |
| **Roo Code** | Cline fork with more modes. | https://github.com/RooCodeInc/Roo-Code |
| **Aider** | Terminal pair-programmer, git-aware. | https://aider.chat |
| **OpenHands** | Autonomous software agent in a sandbox. | https://github.com/All-Hands-AI/OpenHands |
| **Claude Code with a local backend** | Point at an Anthropic-compatible local gateway (e.g. LiteLLM). | https://docs.litellm.ai |

Tips: agents need **tool-calling** models and **long context**. Set Ollama context to at least 16k-32k (`OLLAMA_CONTEXT_LENGTH=32768`). Good picks: Qwen3-Coder, Qwen3, Devstral, gpt-oss.

---

## 4. Build your own bot / agent

**Frameworks**
- **LangChain / LangGraph**: https://python.langchain.com , https://langchain-ai.github.io/langgraph
- **LlamaIndex** (RAG-focused): https://docs.llamaindex.ai
- **Ollama JS/Python SDKs**: https://github.com/ollama/ollama-js , https://github.com/ollama/ollama-python
- **Vercel AI SDK** with an Ollama provider (good for Node): https://ai-sdk.dev
- **smolagents** (small, code-writing agents): https://github.com/huggingface/smolagents
- **CrewAI** (multi-agent): https://github.com/crewAIInc/crewAI
- **MCP (Model Context Protocol)**: give agents tools like file access and DBs. https://modelcontextprotocol.io

**Workflow automation (no/low code)**
- **n8n** (self-hosted, has AI agent nodes + Ollama): https://n8n.io
- **Flowise** (drag-and-drop LLM flows): https://flowiseai.com
- **Dify**: https://dify.ai

**Minimal Node example (offline agent loop skeleton)**

```js
import ollama from "ollama";
const res = await ollama.chat({
  model: "qwen3:8b",
  messages: [{ role: "user", content: "List files I should back up." }],
  tools: [{
    type: "function",
    function: {
      name: "list_dir",
      description: "List files in a directory",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] }
    }
  }]
});
console.log(res.message.tool_calls ?? res.message.content);
// Run the tool, push the result back as {role:"tool"}, loop until no tool_calls.
```

**Offline voice** (optional)
- Speech-to-text: https://github.com/ggml-org/whisper.cpp
- Text-to-speech: https://github.com/rhasspy/piper

**Offline image generation** (optional)
- ComfyUI: https://github.com/comfyanonymous/ComfyUI

---

## 5. Suggested stack for you

1. **Ollama** + `qwen3:8b` (or 14B if VRAM allows) for the engine.
2. **Open WebUI** or **AnythingLLM** as the chat/RAG front end. Point AnythingLLM at your Elderwood notes and UE docs.
3. **Continue** or **Cline** in VS Code for code help on the Node/Three.js games and UE C++.
4. **n8n** or a small Node script with the Ollama SDK for custom bots (for example a stallcrate.com support bot, kept on-box).
5. Unreal: use a local model with Cline/Continue for C++ help; the UE MCP toolset can be exposed to any MCP-capable local agent.

## 6. Going fully air-gapped checklist

- [ ] Download installers (Ollama, LM Studio, Docker images) and save the offline copies
- [ ] Pull models with `ollama pull`, or save GGUFs from Hugging Face
- [ ] Set `HF_HUB_OFFLINE=1` and `TRANSFORMERS_OFFLINE=1` if using Python tooling
- [ ] Disable telemetry in Open WebUI (`SCARF_NO_ANALYTICS=true`, `DO_NOT_TRACK=true`) and turn off web search
- [ ] Pre-download the embedding model used for RAG
- [ ] Test with Wi-Fi off before relying on it

## 7. Security notes

- Local agents that run shell commands can damage files. Run them in a sandbox/VM/Docker, or use approval-per-command mode.
- Bind servers to `127.0.0.1` unless you intend LAN access. Ollama's default is localhost only.
- Only download models from reputable sources (Ollama library, official org pages on Hugging Face). Prefer `.gguf`/`.safetensors` over pickle formats.
