# AI.fm

A lightweight, local-first, **zero-dependency** web app that turns local **ACE-Step 1.5** and any OpenAI-compatible LLM into a continuous, steerable AI radio station.

While the current track plays, AI.fm automatically composes the next set of musical parameters and synthesizes the upcoming track in the background — gradually morphing the vibe like a continuous DJ set while responding to your prompts and `👍` / `👎` feedback.

![AI.fm Screenshot](screenshot.png)

## Features

- **100% Local & Zero Dependencies**: Built strictly with Node.js built-ins and vanilla HTML/CSS/ES modules. No `node_modules`, no bundler, no external CDNs, and a strict `Content-Security-Policy` (`default-src 'self'`).
- **Continuous Lookahead Playback**: Pre-generates the next track in the background with smooth dual-deck crossfade transitions and `Range`-enabled audio seeking.
- **Gradual DJ-Style Morphing**: Retains ~70–80% of the previous track's sonic DNA (keeping BPM and key compatible) and mutates 1–2 elements per track so long sessions evolve smoothly without jarring genre jumps — pivoting only when you steer somewhere new or dislike a track.
- **Steerable Taste Memory**:
  - Enter steering prompts in **PERSISTENT** (station anchor) or **ONE-SHOT** mode, or mix tags with the clickable **IDEAS** chips.
  - Rate tracks (`👍` / `👎`) to pull future generations toward or away from specific vibes. Disliking the currently playing track immediately refreshes the buffered `UP NEXT` track.
- **Vocals, Instrumentals & Organic Length**: The prompt generator chooses track duration organically and mixes vocal and instrumental tracks naturally unless you explicitly specify one.
- **Song Info & Library**: Inspect BPM, key, length, copyable generation prompt, lyrics/arrangement notes, filter by **Liked**, replay past sessions in-place, and download `.wav` files.
- **Built-in Configuration & Connection Testing**: Configure endpoints, API keys, model IDs, LLM thinking level (`None` / `Low` / `Medium` / `High`), and listen address directly in the UI with inline **Test Connection** buttons.

## Requirements

- **Node.js 20+**
- **ACE-Step 1.5** running locally via [Unsloth Studio](https://unsloth.ai/) (`POST /v1/audio/run`, e.g. `audio-cpp/audio.cpp-gguf/ACE-Step1.5-GGUF`)
- An **OpenAI-compatible `/v1/chat/completions`** endpoint (e.g. Ollama, LM Studio, llama.cpp, Unsloth, or any compatible provider)

## Quick Start

```bash
npm start
```

By default, AI.fm listens on `http://127.0.0.1:3737`.

1. Open the app in your browser and click the **Settings (gear)** button.
2. Enter your **Prompt Generator** and **ACE-Step Audio Model** endpoints, model IDs, and API keys (if required).
3. Click **Test Connection** on both sections, then **Save Configuration**.
4. Click **Start Live Stream** (or enter a steering prompt and hit **Queue Next**).

## Configuring Host & Port

Listen address precedence (highest to lowest):

1. **CLI flags**:
   ```bash
   node server.js --host 0.0.0.0 --port 3737
   # or:
   npm start -- --host 0.0.0.0 --port 8080
   ```
2. **Environment variables**:
   ```bash
   AIFM_HOST=0.0.0.0 AIFM_PORT=3737 npm start
   ```
3. **Persisted settings**: **Server Listen Address** in the Settings modal (saved in `data/config.json`).
4. **Defaults**: `127.0.0.1:3737` (auto-increments if no explicit port was set and the default port is busy).

Run `node server.js --help` for full CLI usage.

## Keyboard Shortcuts

| Key | Action |
| --- | --- |
| `Space` | Play / Pause |
| `N` | Next track |
| `P` | Previous track (or restart current if > 4s in) |
| `L` | Like current track |

## Project Structure

```text
AI.fm/
├── server.js               # Node HTTP server, REST API, SSE stream, Range audio streaming
├── package.json            # Zero dependencies, ESM entry point
├── lib/
│   ├── httpClient.js       # Pure node:http/https client with unlimited timeout for synthesis
│   ├── store.js            # Atomic JSON persistence & RIFF/WAVE duration parser
│   ├── promptGenerator.js  # OpenAI-compatible DJ prompt generator with gradual morphing
│   ├── acestepClient.js    # Unsloth Studio /v1/audio/run client + OpenAPI schema discovery
│   └── radioEngine.js      # 1-track lookahead queue, buffer invalidation, SSE broadcaster
└── public/
    ├── index.html          # Main UI & Model Configuration modal
    ├── styles.css          # Dark theme styling (pure CSS, system fonts)
    └── app.js              # Vanilla ES module UI & dual-deck crossfade audio player
```

## Data & Privacy

All runtime state is stored locally in `data/` (gitignored):
- `data/config.json` — model endpoints, API keys, steering settings, and server host/port
- `data/tracks.json` — track metadata, prompts, lyrics, and ratings
- `data/audio/` — generated audio clips (`.wav`)

No telemetry, no CDNs, and no outbound network requests beyond the two model endpoints you configure.
