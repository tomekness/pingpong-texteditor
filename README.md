
# Pingpong <img src="assets/logo.svg" width="60" alt="Pingpong Logo"/>  


An instant AI text editor — open it, paste your text, and work on it with AI directly. Both you and the AI can edit the document at the same time. No account, no login, no setup.

**Ping:** select text, type an instruction.  
**Pong:** the revision appears in your editor with tracked changes — accept or reject inline.

![Selecting a paragraph, sending the ping "Cut the filler words" and accepting the revision](assets/ping-pong.gif)

Typical use cases:

- **Draft an email from bullet points** — paste your notes, select them, tell the AI what tone and length you want
- **Translate** a text into another language
- **Shorten** a long paragraph into something concise
- **Improve grammar and style** of a quick message or short email
- **Rewrite** a passage in a different register (more formal, more casual, simpler)

## How it works

Open the app — you land instantly on a fresh document. No account, no login.

- Paste your text and start working
- Select text and hover the 🏓 bubble (or press **Tab**) to send an instruction to the AI
- The AI edits the document live — you see the changes as tracked edits and accept or reject inline
- You and the AI can both type in the document at any time — it's a shared, live editor
- Share the URL so others can join and edit too
- Content is automatically removed after **1 hour of inactivity**
- The delete button (top right) removes it immediately

![Tracked changes with accept and reject buttons on each edit, and the AI's explanation below](assets/tracked-changes.png)

## Editor features

**Formatting** — Bold, italic, strikethrough, inline code, H1/H2, blockquote, bullet and numbered lists via the floating toolbar (appears on text selection).

**Slash commands** — Type `/` in the ping bubble for ready-made instructions. Use the arrow keys to choose and **Tab** to complete.

| Command | What it does |
|---------|--------------|
| `/grammar` | Fixes grammar and spelling errors |
| `/translate [language]` | Translates the selection, e.g. `/translate German` (default: English) |

**Export** — Download the document as Markdown, plain text, Word (`.docx`) or PDF via the download button in the top bar.

**Word & character count** — Select any text to see a word and character count appear in the bottom-right corner.

**Markdown syntax reveal** — Click the **M↓** button in the top bar to show Markdown syntax markers (e.g. `**`, `#`) around the mark your cursor is in. Useful for checking formatting without switching to a raw Markdown view.

**Keyboard shortcuts**

| Action | Shortcut |
|--------|---------|
| Undo | Ctrl+Z / Cmd+Z |
| Redo | Ctrl+Y or Ctrl+Shift+Z / Cmd+Shift+Z |
| Bold | Ctrl+B / Cmd+B |
| Italic | Ctrl+I / Cmd+I |

**Mobile** — The formatting toolbar collapses less-common options (blockquote, undo/redo) behind a **···** overflow button on narrow screens.

<img src="assets/mobile.png" width="280" alt="Pingpong on a phone, showing tracked changes and the compact toolbar">

## Stack

| Layer | Technology |
|-------|-----------|
| Editor | [TipTap](https://tiptap.dev) + Yjs (CRDT) |
| Collab backend | [Hocuspocus](https://github.com/ueberdosis/hocuspocus) + SQLite |
| Frontend | Next.js 15 (standalone) |
| AI bridge | Node.js, OpenAI-compatible API |
| Deployment | Docker Compose, port 4750 |

## Setup

```bash
git clone https://github.com/tomekness/pingpong-texteditor
cd pingpong-texteditor

cp .env.example .env
# Fill in your values:
#   LLM_API_KEY=...          Bearer token for your LLM API
#   LLM_BASE_URL=...         OpenAI-compatible base URL (see table below)
#   LLM_MODEL=...            Model name, e.g. gpt-4o-mini or llama3.2
#   ADMIN_PASSWORD=...       Password for the admin dashboard at /admin

docker compose up -d
```

Open `http://localhost:4750` — you'll be redirected to a new document automatically.

## How a ping works

```
User selects text + types instruction → Enter
        ↓
Ping written into Yjs shared map (pings)
        ↓
Hocuspocus observer detects status='pending'
        ↓
HTTP POST → bridge /ping
        ↓
Bridge calls LLM (OpenAI-compatible API)
        ↓
Bridge writes revision as tracked changes into Y.XmlFragment
        ↓
All connected clients see the change live — accept or reject inline
```

## Project structure

```
├── server/      Hocuspocus WebSocket server (Yjs CRDT + SQLite persistence)
├── bridge/      AI bridge — receives pings, calls LLM, applies revision
├── frontend/    Next.js app (TipTap editor + ping bubble + inline chat)
├── assets/      Logo, icons
└── .env         API keys (gitignored)
```

## Admin dashboard

Visit `/admin` for an overview of usage stats — password-protected, no document IDs exposed.

| Metric | What it shows |
|--------|--------------|
| Documents — Total | All docs currently stored in the database |
| Documents — Active today / this week | Docs with edits in the last 24 h / 7 days |
| Documents — Live now | Open WebSocket connections at this moment |
| Pings — Total / today / this week | LLM requests sent via the ping bubble |

Set `ADMIN_PASSWORD` in `.env` and restart. The dashboard auto-refreshes every 30 seconds.

## LLM compatibility

The bridge sends a standard OpenAI chat completions request:

```
POST {LLM_BASE_URL}/chat/completions
Authorization: Bearer {LLM_API_KEY}
```

Any provider that speaks this format works. Set `LLM_BASE_URL` to the base path (without `/chat/completions`):

| Provider | `LLM_BASE_URL` | Notes |
|----------|---------------|-------|
| [OpenAI](https://platform.openai.com) | `https://api.openai.com/v1` | GPT-4o, GPT-4o-mini, etc. |
| [OpenWebUI](https://openwebui.com) | `http://your-host:3000/openai` | Self-hosted frontend for Ollama / any backend |
| [Ollama](https://ollama.com) | `http://localhost:11434/v1` | Local models (Llama, Mistral, Qwen, …) |
| [LM Studio](https://lmstudio.ai) | `http://localhost:1234/v1` | Local models with GUI |
| [Groq](https://console.groq.com) | `https://api.groq.com/openai/v1` | Fast inference, Llama / Mixtral |
| [HuggingFace](https://huggingface.co/inference-api) | `https://api-inference.huggingface.co/v1` | Serverless inference for supported models |
| [GWDG](https://www.gwdg.de/ki-services) | see your GWDG dashboard | Academic HPC / AI services (DE) |
| [vLLM](https://docs.vllm.ai) | `http://your-host:8000/v1` | Self-hosted, production-grade |

For providers that don't require authentication, set `LLM_API_KEY=none` (the bridge always sends a Bearer token — some local servers accept any value).

## Environment variables

| Variable | Default | Description |
|----------|---------|-------------|
| `LLM_API_KEY` | — | Bearer token for your LLM API |
| `LLM_BASE_URL` | — | OpenAI-compatible base URL (see table above) |
| `LLM_MODEL` | `gpt-4o-mini` | Model name passed to the API |
| `ADMIN_PASSWORD` | — | Password for the admin dashboard at `/admin` |

## License

MIT
