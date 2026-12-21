# Cerberus

A private AI assistant that runs entirely on your own Windows PC: chat, agent mode with tools, document Q&A, file and image input, MCP tool servers, saved bot agents, background tasks and scheduled bots. No accounts, no API keys, no cloud. After setup it works offline.

Built on [Ollama](https://ollama.com) with a small dependency-free Node.js server and a single-page web UI.

## Install (Windows 10/11)

1. Download **`Cerberus-Setup.exe`** from the [latest release](../../releases/latest).
2. Run it and pick an install folder (default `C:\Users\<you>\Cerberus`).
3. The Cerberus Setup window installs Node.js and Ollama (via winget) and downloads a chat model sized for your GPU, then makes a desktop shortcut.
4. Open **Cerberus** from the shortcut. It starts in your browser at `http://localhost:3030`.

The exe is unsigned, so Windows SmartScreen shows "More info" then "Run anyway". You can read every script in this repo, or use `Cerberus.zip` from the release and run `Setup.bat` yourself.

Needs: Windows with winget (built into current Windows 11/10), about 10 GB free disk, and ideally an NVIDIA GPU with 6 GB or more of VRAM (CPU-only works with a small model, slowly).

## What it does

| Feature | How |
|---|---|
| Chat | Streaming chat with any installed Ollama model; history stays in your browser |
| Documents | Settings, Add files (PDF, Word, text, code), then tick **Docs** to ask questions about them (local embeddings) |
| Attachments and vision | Paperclip, drag and drop or paste: PDFs, Word and text are read into the chat; images go to a local vision model (one-click install in Settings, Vision). Bots can look at images with a `describe_image` tool |
| Agent mode | The model can list/read/search/write/edit files and run commands in a workspace folder; risky tools ask Allow/Deny each time |
| Cloud models (optional) | Add Anthropic or any OpenAI-compatible provider with your own key for harder tasks. Off by default; you get a warning before anything leaves your PC |
| MCP | Settings, MCP tool servers: plug in existing MCP servers; their tools always ask unless you list them in `autoApprove` |
| Bot agents | Saved bots with their own instructions, model, allowed tools and "no ask" tools |
| Tasks | Give a bot a goal and it works in the background, pausing for your approval when needed |
| Schedules | Run a bot every N minutes, daily, or when files in a folder change. Unattended, so only "no ask" tools work |

## Image generation
Cerberus doesn't ship an image model. It talks to one you run beside Ollama: **Forge / AUTOMATIC1111** (start with `--api`, default `http://127.0.0.1:7860`) or **ComfyUI** (`http://127.0.0.1:8188`). Point Settings > Image generation at it and press Save and test. Then type `/image a red dragon at dusk` in any chat, or give a bot the `generate_image` tool (the **Artist** starter bot has it). Pictures are saved in `workspace/generated/` and shown in the chat. With a portable ComfyUI in your user folder (or the folder set in Settings), Cerberus starts it for you when you generate and the Start/Stop ComfyUI buttons control it. An 8 GB card handles Stable Diffusion 1.5 and SDXL stills (seconds to a minute or two each); video is not supported. Run `node cerberus/tests/imagegen.test.js` for the tests (mock engines, no GPU).

## Updates
Cerberus checks this repo's GitHub releases once a day (and on demand in Settings) and shows a banner when a newer version exists. Nothing installs until you click **Update now**: it downloads `Cerberus.zip`, verifies it against the release's `Cerberus.zip.sha256`, backs up the current code to `previous/`, swaps in the new files and restarts. Your settings, bots, schedules, providers and workspace are never touched, and **Roll back** in Settings restores the previous version. Turn the check off in Settings, or set `CERBERUS_UPDATE_CHECK=0`. Unsigned: the protection is HTTPS plus the checksum, so keep two-factor on the GitHub account that publishes releases. Run `node cerberus/tests/update.test.js` for the end-to-end test.

## Safety

- The server only listens on `127.0.0.1`, checks the Host header, and requires a per-start random token for tool endpoints.
- File tools are confined to the `workspace` folder. `run_command` is **not** confined: it runs PowerShell as you, so it asks for approval every time unless you turn on auto-approve.
- Cloud models are opt-in. With one selected, your messages, document excerpts and tool results are sent to that provider. Keys are stored in `providers.json` locally and are never sent to the browser.
- MCP servers are programs that run on your PC. Only add ones you trust.
- Scheduled bots run with nobody watching, so they can only use tools you explicitly marked "No ask".

## Testing with a real model

`node cerberus/tests/eval.js --model qwen3:8b` runs six small file tasks (count, read, create, edit, search, multi-step) through the bot engine against your own Ollama model and prints pass/fail and timing. On an RTX 5060 with qwen3:8b it passes 5 of 6 in about 20-35 seconds per task; the multi-step task that needs arithmetic across files still fails.

## Build from source

```powershell
git clone <this repo>
cd offlineCerberus
powershell -ExecutionPolicy Bypass -File cerberus\build-exe.ps1
```

This produces `Cerberus.zip` and `Cerberus-Setup.exe` in the repo root. It needs only Windows (the C# compiler that ships with .NET Framework). To run without installing: `node cerberus\server.js` (Node 18+, Ollama running).

Pushing a tag like `v1.0.0` builds the installer on GitHub Actions and attaches it to the release.

## Docs

- [`cerberus/README.txt`](cerberus/README.txt): the user guide that ships in the package
- [`offline-llm-setup.md`](offline-llm-setup.md): links for setting up offline LLMs and agents in general
