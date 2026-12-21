---
name: cerberus-setup
description: Install, update and use Cerberus, a free private AI assistant that runs on a Windows PC with Ollama and nothing in the cloud. Use when the user wants an offline or local LLM chat panel, local bots that read their files and PDFs, local image generation with ComfyUI, or help getting Cerberus running or fixed.
---

# Cerberus setup and use (Windows)

Cerberus is an open-source (MIT) local AI panel: a small dependency-free Node server plus one web page, talking to Ollama on the same PC. It listens only on 127.0.0.1. Source and releases: https://github.com/SphynxHF/Cerberus

Be honest with the user about scope: Windows 10/11 only, unsigned installer (Windows SmartScreen will warn), and quality depends on the local model and GPU.

## 1. Check the machine first
- Windows 10/11, about 10 GB free disk for a chat model, more for images.
- A GPU helps a lot. With 8 GB of VRAM a 4B-8B model (for example qwen3:8b) is comfortable; with no GPU expect it to be slow.
- Ask before downloading anything. Models are multi-GB.

## 2. Install
1. Download `Cerberus-Setup.exe` from the latest release: https://github.com/SphynxHF/Cerberus/releases/latest
2. Run it. It installs Node.js and Ollama if missing, pulls a chat model and an embedding model, and creates the Cerberus folder (default `C:\Users\<name>\Cerberus`).
3. Start it with `Start.bat` in that folder. The panel opens at http://localhost:3030.

If the exe is blocked, the same release has `Cerberus.zip` (unzip, then run `Setup.bat`). Verify downloads against `Cerberus.zip.sha256` in the release.

## 3. What the user can do
- **Chat** with any installed Ollama model. Optional cloud models (Anthropic or OpenAI-compatible) are off until the user adds their own key in Settings. Never enter or ask for the key yourself.
- **Attach** images, PDFs, Word files and text (paperclip, drag and drop, or paste). Images go to a local vision model (Settings > Vision installs gemma3:4b). Scanned PDFs have no text layer and may come back empty; Cerberus shows a warning.
- **Agent mode**: the model can list, read, search and (with approval) write or edit files in the `workspace` folder and run commands. Every write and command asks first. Edits are journaled and can be undone from Tasks > Changes.
- **Docs**: put files in `workspace\docs`, turn on Docs, and ask questions about them (local embeddings).
- **Bots**: saved agents with their own instructions and tools (Researcher, File helper, Coder, Artist starters). They can run in the background and on schedules.
- **MCP**: extra tools from MCP servers via Settings.
- **Images**: Settings > Image generation, then `/image a red dragon at dusk`. See below.
- **Updates**: a banner appears when a newer GitHub release exists; the user clicks Update now (checksum verified, previous version kept for Roll back).

## 4. Image generation (optional, ComfyUI)
Cerberus does not bundle an image model. It uses ComfyUI (or Forge/AUTOMATIC1111 started with `--api`) on the same PC.
- ComfyUI portable (NVIDIA) from https://github.com/Comfy-Org/ComfyUI/releases, extracted to `C:\Users\<name>\ComfyUI`, plus a checkpoint such as Stable Diffusion 1.5 in `ComfyUI\ComfyUI_windows_portable\ComfyUI\models\checkpoints`.
- Settings > Image generation > ComfyUI at `http://127.0.0.1:8188` > Save and test. Cerberus starts ComfyUI itself when an image is requested.
- Tested on an RTX 5060 8 GB: a 512x512 Stable Diffusion 1.5 picture takes about 8 seconds once ComfyUI is running. Older Forge builds may not support RTX 50-series cards. Video generation is not supported.

## 5. Troubleshooting
| Symptom | Fix |
|---|---|
| Page says Ollama offline | Start Ollama from the Start menu, then press the reload button next to the model list |
| Port 3030 already in use | Another Cerberus is running. Open http://localhost:3030, or stop the node process listening on 3030 and run Start.bat |
| "no models" | `ollama pull qwen3:8b` |
| Image attach says no vision model | Settings > Vision > install gemma3:4b |
| `/image` says nothing is answering | Start ComfyUI (button in Settings) or set its folder; check the address |
| A bot loops or fails | Use a larger model, turn on its thinking option, or lower the task scope |
| MCP "fetch" fails | Use the `npx` fetch preset; the Python one needs `uv` |

## 6. Rules for the agent using this skill
- Do not install, download or pull models without the user's yes.
- Never type API keys, passwords or tokens for the user.
- Do not claim a feature works until it has been tried on the user's machine; say what you verified.
- Do not expose the panel to the network. It is localhost-only by design.
