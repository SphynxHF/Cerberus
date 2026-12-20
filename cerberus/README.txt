CERBERUS
========
A private AI chat, agent and document Q&A that runs entirely on your own PC.
No accounts, no API keys, no cloud. After setup it works offline.

QUICK START (Windows 10/11)
---------------------------
1. Unzip this folder somewhere permanent (for example C:\Cerberus).
   Do not run it from inside the zip.
2. Double-click Setup.bat. A window opens; click Install.
   It shows each step live (checklist, progress bars and a log). It installs
   what is missing (Node.js and Ollama, through winget), downloads an AI model
   sized for your graphics card, and adds a desktop shortcut.
   The first run downloads a few GB, so allow 5-20 minutes. You can Cancel at
   any time; running Setup again resumes the download.
   (Prefer a text-only installer? Run Install.bat instead.)
3. Use the "Cerberus" desktop shortcut (or Start.bat) any time.
   Your browser opens at http://localhost:3030. Keep the black window open
   while you use it; close it to stop.

If Windows SmartScreen warns about the .bat files, choose "More info" ->
"Run anyway". The scripts are plain text: open install.ps1 to read exactly
what they do.

WHAT YOU CAN DO
---------------
Chat      Streaming chat with any model you have installed. History is saved
          in your browser. Settings has system prompt, temperature, context.
Docs      Settings -> "Add files..." (PDF, Word .docx, text, markdown, code,
          json, csv). Tick "Docs" in the top bar and ask questions about
          them. Answers show which files they came from. Scanned PDFs
          (pictures of pages) have no text; attach their pages as images.
ATTACH    The paperclip next to the message box (or drag and drop, or paste
          a screenshot) adds files to one message. PDFs, Word and text
          files are read and sent along with your question. Images go to a
          vision model.
VISION    Images need a model that can see. If your chat model cannot,
          Cerberus answers that message with an installed vision model.
          Settings -> Vision installs one with a click (gemma3:4b is about
          3.3 GB; qwen2.5vl:7b is about 6 GB and reads text better). In
          Agent mode, bots look at images with the describe_image tool.
          Uploaded files are saved in the workspace (docs/ and uploads/).
Agent     Tick "Agent mode" and the model can use tools inside the workspace
          folder: list/read/search files, write/edit files, run commands.
          Writes, edits and commands ask for your approval every time.
BOTS      Settings -> "Bot agents": make saved bots, each with its own
          instructions, model, the tools it may use, and which of those it
          may use WITHOUT asking ("No ask"). Pick a bot in the top bar when
          Agent mode is on. Starters: Researcher (read-only), File helper, and Coder (writes and
          runs code). "Add starter bots" restores any that are missing.
          Background runs start with a visible plan, retry malformed tool
          calls, and stop if a bot loops. "Thinking mode" is off by default
          for background runs because it is several times slower.
TASKS     "Tasks" in the top bar: give a bot a goal and it works in the
          background while you do other things. It pauses and waits for you
          on any tool not marked "No ask". Tasks live in memory: closing
          Cerberus ends them. Bots are saved in agents.json.
SCHEDULES "Tasks" -> "Scheduled bots": run a bot every N minutes, daily at a
          time, or when files in a workspace folder change. Runs are
          unattended and only happen while Cerberus is open. A scheduled bot
          can only use tools marked "No ask"; anything else is denied, so
          nothing risky happens while you are away.
CHANGES   Tasks -> Changes lists every file a chat or bot wrote or edited,
          with a diff and an Undo button (it asks first if the file has
          changed since).
CLOUD     Optional. Settings -> "Cloud models": add Anthropic (Claude) or any
          OpenAI-compatible service (OpenAI, OpenRouter, LM Studio...) with
          your own API key, then pick its models from the model menu. Cloud
          models are smarter, but everything you send them (messages, document
          excerpts, tool results) goes to that company, so Cerberus asks before
          first use and shows a warning badge. Bots can each use a different
          model. Document search and embeddings always stay local. Keys are
          stored in providers.json on this PC and never sent to the browser.
MCP       Settings -> "MCP tool servers" plugs existing tool servers (the
          Model Context Protocol) into Agent mode: web fetch, memory, git,
          databases, and more. Use "Add an example server...", then "Save &
          reload servers". Config lives in mcp.json (same format as Claude
          Desktop). Servers launched with npx need Node and download once.
          MCP tools ALWAYS ask for approval. To trust one, list it in that
          server's "autoApprove": ["tool_name"] in mcp.json. Only add servers
          you trust: they run programs on your PC.

Everything the agent touches lives in the "workspace" folder next to this
file. Uploaded documents go in workspace\docs.

MODELS
------
Installer picks by NVIDIA graphics memory:
  10 GB or more   qwen3:14b
  6-10 GB         qwen3:8b
  under 6 GB, no NVIDIA GPU, or CPU only   qwen3:4b
Force a model:  Install.bat -Model qwen3:8b
More models:    https://ollama.com/library  then, in a terminal:  ollama pull <name>
                (they appear in the model dropdown after you click the refresh button)
Agent mode needs a model that supports tool calling (qwen3, llama3.1 and
mistral-nemo do).

PRIVACY AND SAFETY
------------------
* The server only listens on this computer (127.0.0.1). Chats, documents and
  the document index stay on your disk.
* Internet is needed only by Install.bat (downloads) - never to chat.
* The agent's "run command" tool is NOT limited to the workspace folder.
  Read each command before you click Allow. Leave "Auto-approve" off.

TROUBLESHOOTING
---------------
"Ollama offline" in the top bar   Run Start.bat, or open Ollama from the
                                  Start menu, then click the refresh button.
Port 3030 busy                    Start.bat -Port 3031
Install.bat says winget missing   Install "App Installer" from the Microsoft
                                  Store, or install https://nodejs.org and
                                  https://ollama.com/download by hand, then
                                  run Install.bat again.
Download interrupted              Run Install.bat again; downloads resume.
Slow answers                      Use a smaller model (qwen3:4b) or lower the
                                  Context setting.

UNINSTALL
---------
Delete this folder and the desktop shortcut. To remove the AI engine and
models too, uninstall Ollama in Windows Settings -> Apps (models are in
%USERPROFILE%\.ollama).
