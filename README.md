# AI Engineering Trainer Studio

An open-source, interactive AI technical trainer that probes engineers back-and-forth, diagnoses their knowledge level and weak areas, builds a tailored training plan, generates **narrated HD explainer videos**, and verifies mastery with post-training assessments.

**MIT Licensed • Runs 100% locally (n8n + Ollama) OR free in the cloud (Groq / Gemini / OpenRouter).**

---

## Features

- **Adaptive Diagnostic Probing** — Asks scenario-based questions one at a time, reacting to the engineer's actual reasoning and adjusting difficulty dynamically.
- **Level Diagnosis & Training Plan** — Classifies `Beginner` / `Intermediate` / `Advanced`, pinpoints weak areas, and generates a multi-module plan.
- **AI Explainer Video Studio** — Generates 5-scene narrated lessons (`INTRO` → `CONCEPT` → `EXAMPLE` → `PITFALL` → `RECAP`) with bullets, code snippets, flow diagrams, and synced captions:
  - **Local HD `.mp4` renderer** (`Pillow` + `edge-tts` neural voices / macOS `say` + `ffmpeg`).
  - **Interactive Slide Player** (works immediately in any browser with zero extra installs).
- **Post-Training Assessment & Mastery Report** — Compares diagnostic baseline vs. final score with pass/fail status, delta, and retake flow.
- **Admin Console (`/admin`)** — Propose custom syllabi (**with AI auto-drafting**), create cohorts/groups or individual learners, assign training plans with daily minute targets & frequent test cadences (`daily`, `per_module`, `every_2_days`), share one-click learner invite links (`/?assign=...&learner=...`), monitor live scores & daily target completion, and export CSV reports. Protect with optional `ADMIN_PASSCODE`.
- **Dual-Mode Backend** — Zero npm dependencies:
  - **Local / Self-Hosted:** `n8n` + `Ollama` (private, offline, \$0/mo).
  - **Cloud / Free Tier:** Any OpenAI-compatible API (`Groq`, `OpenRouter`, `Google Gemini`) via `LLM_API_KEY` — no GPU or n8n required.

---

## Project Structure

```text
├── trainer-app/                    # Zero-dependency Node.js 22 web server + SPA UI
│   ├── server.js
│   └── public/ (index.html, styles.css, app.js)
├── video-engine/                   # Local HD 1280x720 narrated MP4 renderer
│   ├── generate_video.py
│   └── requirements.txt
├── n8n-trainer-app-agent.json      # v2 n8n workflow (chat + video script webhooks)
├── n8n-engineering-training-agent.json  # v1 Chat Trigger-only workflow
├── docker-compose.yml              # Full stack: Ollama + n8n + Trainer App
├── Dockerfile                      # Production image (Node 22 + Python + ffmpeg)
├── render.yaml                     # One-click Render.com Free Blueprint
├── schema.sql                      # Optional Postgres analytics schema
├── .env.example
└── LICENSE                         # MIT
```

---

## Option 1: Run Locally with n8n + Ollama (\$0, 100% Private)

### Prerequisites
- **Node.js `20.19`–`24.x`** (Node 22 LTS recommended)
- **Ollama** with a pulled model (`ollama pull qwen2.5:7b`)
- **Optional for HD `.mp4` videos:** `ffmpeg` + Python 3

### Steps
1. **Start Ollama & pull a model:**
   ```bash
   ollama serve
   ollama pull qwen2.5:7b
   ```
2. **Start n8n & import the v2 workflow:**
   ```bash
   npx n8n
   ```
   - Open <http://localhost:5678> → **Import from File** → `n8n-trainer-app-agent.json`.
   - Attach your **Ollama API** credential (`http://127.0.0.1:11434` on macOS — use `127.0.0.1` instead of `localhost` so Node 22 doesn't hit IPv6 `::1` refusal).
   - Connect it to **both** `Ollama Chat Model` and `Ollama Script Model`, save, and toggle **Active** ON.
3. **Enable local HD `.mp4` rendering (optional):**
   ```bash
   brew install ffmpeg                       # macOS (or apt install ffmpeg on Linux)
   python3 -m venv ./video-engine/.venv
   ./video-engine/.venv/bin/pip install -r ./video-engine/requirements.txt
   ```
4. **Launch the Trainer App:**
   ```bash
   node ./trainer-app/server.js
   ```
   Open **<http://localhost:3000>**.

---

## Option 2: Run the Full Stack with Docker Compose

```bash
docker compose up -d --build
docker exec -it ollama ollama pull qwen2.5:7b
```
- Trainer App: <http://localhost:3000>
- n8n Editor: <http://localhost:5678> (import `n8n-trainer-app-agent.json`, set Ollama Base URL to `http://ollama:11434`, and toggle **Active** ON)

---

## Option 3: Free Public Cloud Hosting

### A. Render.com (Free Tier — No GPU Needed)
1. Push this repo to GitHub.
2. In Render, choose **New → Blueprint** and select your repo (reads `render.yaml` automatically).
3. Add **`LLM_API_KEY`** from a free-tier OpenAI-compatible provider:
   - **Groq:** `LLM_API_BASE=https://api.groq.com/openai/v1`, `LLM_MODEL=llama-3.3-70b-versatile`
   - **OpenRouter:** `LLM_API_BASE=https://openrouter.ai/api/v1`, `LLM_MODEL=meta-llama/llama-3.3-70b-instruct:free`
   - **Gemini:** `LLM_API_BASE=https://generativelanguage.googleapis.com/v1beta/openai`, `LLM_MODEL=gemini-2.5-flash`
4. Deploy — Render builds the Docker image (Node 22 + Python + `ffmpeg` + `edge-tts`) with working HD `.mp4` generation.
   *(Note: Render Free uses ephemeral disk and sleeps on idle; videos regenerate cleanly on demand.)*

### B. Oracle Cloud Always Free (Best for 24/7 Self-Hosted Ollama + n8n)
Oracle's Always Free ARM Ampere tier (up to 4 OCPUs, 24 GB RAM, 200 GB disk) can run `docker compose up -d` with **Ollama + n8n + Trainer App + `ffmpeg`** continuously for \$0/month.

### C. Instant Demo from Your Own Machine (Cloudflare Tunnel)
```bash
cloudflared tunnel --url http://localhost:3000
```

---

## Publish to GitHub

```bash
git init
git add .
git commit -m "Initial release: AI Engineering Trainer Studio"
gh repo create ai-engineering-trainer-studio --public --source=. --push
```

---

## Environment Variables

See [`.env.example`](./.env.example) for all options (`PORT`, `HOST`, `LLM_MODE`, `N8N_CHAT_WEBHOOK`, `N8N_SCRIPT_WEBHOOK`, `OLLAMA_URL`, `OLLAMA_MODEL`, `LLM_API_BASE`, `LLM_API_KEY`, `LLM_MODEL`).

---

## License

[MIT](./LICENSE)
