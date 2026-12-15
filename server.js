import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Store, resolveDataDir, DEFAULT_LYRIC_SEEDS } from "./lib/store.js";
import { RadioEngine } from "./lib/radioEngine.js";
import { testPromptGenerator } from "./lib/promptGenerator.js";
import { testAcestep } from "./lib/acestepClient.js";
import { canOpenWindow, launchAppWindow } from "./lib/appWindow.js";

function parseCliArgs(argv) {
  const args = { headless: false, browser: "", data: "" };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--help" || token === "-h") {
      console.log(`
AI.fm — Personal Continuous AI Radio

Usage:
  node server.js [--host <addr>] [--port <num>] [--data <dir>] [--headless] [--browser <name>]
  npm start -- --headless

Options:
  -H, --host <addr>     Interface/IP to bind to (default: config.json or 127.0.0.1)
  -p, --port <num>      Port to listen on (default: config.json or 3737)
  -d, --data <dir>      Data directory for config, tracks, and audio (default: ~/.ai.fm)
      --headless        Start server only without opening a browser app window
      --browser <name>  Override default system browser (e.g. firefox, chromium)
  -h, --help            Show this help

Environment variables:
  AIFM_HOST             Interface/IP to bind to
  AIFM_PORT             Port to listen on
  AIFM_DATA             Data directory path (default: ~/.ai.fm)
  AIFM_HEADLESS=1       Disable auto-opening the browser window
  AIFM_BROWSER          Override default system browser

Precedence: CLI flags > Environment variables > <data>/config.json > Defaults
`);
      process.exit(0);
    } else if (token === "--headless") {
      args.headless = true;
    } else if ((token === "--data" || token === "-d") && argv[i + 1]) {
      args.data = argv[++i];
    } else if (token.startsWith("--data=")) {
      args.data = token.slice("--data=".length);
    } else if ((token === "--browser" || token === "-b") && argv[i + 1]) {
      args.browser = argv[++i];
    } else if (token.startsWith("--browser=")) {
      args.browser = token.slice("--browser=".length);
    } else if ((token === "--host" || token === "-H") && argv[i + 1]) {
      args.host = argv[++i];
    } else if (token.startsWith("--host=")) {
      args.host = token.slice("--host=".length);
    } else if ((token === "--port" || token === "-p") && argv[i + 1]) {
      args.port = argv[++i];
    } else if (token.startsWith("--port=")) {
      args.port = token.slice("--port=".length);
    }
  }
  return args;
}

const cli = parseCliArgs(process.argv.slice(2));
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, "public");
const DATA_DIR = resolveDataDir(cli.data || process.env.AIFM_DATA);

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".flac": "audio/flac",
  ".ogg": "audio/ogg",
};

const IS_HEADLESS = Boolean(
  cli.headless ||
    process.env.AIFM_HEADLESS === "1" ||
    String(process.env.AIFM_HEADLESS || "").toLowerCase() === "true"
);
const BROWSER_OVERRIDE = String(cli.browser || process.env.AIFM_BROWSER || "").trim();

let appWindowHandle = null;
let watchdogArmed = false;
let hasSeenAppClient = false;
let disconnectTimer = null;
let isShuttingDown = false;

const store = new Store(DATA_DIR);
const engine = new RadioEngine(store, {
  onClientsChanged(count) {
    if (count > 0) {
      hasSeenAppClient = true;
      if (disconnectTimer) {
        clearTimeout(disconnectTimer);
        disconnectTimer = null;
      }
      return;
    }

    if (watchdogArmed && hasSeenAppClient && !isShuttingDown) {
      // Allow a brief grace window for page reloads (F5) before shutting down
      disconnectTimer = setTimeout(() => {
        if (engine.sseClients.size === 0 && !isShuttingDown) {
          console.log("\n  AI.fm window closed — shutting down server.\n");
          shutdown();
        }
      }, 3000);
      disconnectTimer.unref?.();
    }
  },
});

const savedServerCfg = store.getConfig().server;
const HOST = String(cli.host || process.env.AIFM_HOST || savedServerCfg.host || "127.0.0.1").trim();
const explicitPortRaw = cli.port ?? process.env.AIFM_PORT;
const EXPLICIT_PORT = explicitPortRaw !== undefined && explicitPortRaw !== "";
const parsedInitialPort = Number(EXPLICIT_PORT ? explicitPortRaw : savedServerCfg.port || 3737);
const INITIAL_PORT = Number.isInteger(parsedInitialPort) && parsedInitialPort > 0 && parsedInitialPort <= 65535
  ? parsedInitialPort
  : 3737;

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error("Request body too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function serveStaticFile(req, res, pathname) {
  const target = pathname === "/" ? "/index.html" : pathname;
  const resolved = path.resolve(PUBLIC_DIR, `.${target}`);

  if (!resolved.startsWith(PUBLIC_DIR)) {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }

  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    sendJson(res, 404, { error: "Not found" });
    return;
  }

  const ext = path.extname(resolved).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";
  const stat = fs.statSync(resolved);

  const headers = {
    "Content-Type": contentType,
    "Content-Length": stat.size,
    "Cache-Control": "no-cache",
  };
  if (ext === ".html") {
    headers["Content-Security-Policy"] =
      "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; media-src 'self'; font-src 'self'";
  }
  res.writeHead(200, headers);
  fs.createReadStream(resolved).pipe(res);
}

function serveAudioTrack(req, res, trackId, url) {
  const track = store.getTrack(trackId);
  if (!track || !track.audioFile) {
    sendJson(res, 404, { error: "Track not found" });
    return;
  }

  const filePath = store.audioPath(track.audioFile);
  if (!filePath || !fs.existsSync(filePath)) {
    sendJson(res, 404, { error: "Audio file missing on disk" });
    return;
  }

  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || "audio/wav";
  const isDownload = url.searchParams.get("download") === "1";

  const baseHeaders = {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=3600",
  };

  if (isDownload) {
    const safeTitle = String(track.title || "ai-fm-track")
      .replace(/[^a-z0-9\-_\s]/gi, "")
      .trim()
      .replace(/\s+/g, "_") || "ai-fm-track";
    baseHeaders["Content-Disposition"] = `attachment; filename="${safeTitle}${ext}"`;
  }

  const range = req.headers.range;
  if (range && !isDownload) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match) {
      res.writeHead(416, { "Content-Range": `bytes */${fileSize}` });
      res.end();
      return;
    }

    const start = match[1] ? parseInt(match[1], 10) : 0;
    const end = match[2] ? Math.min(parseInt(match[2], 10), fileSize - 1) : fileSize - 1;

    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= fileSize) {
      res.writeHead(416, { "Content-Range": `bytes */${fileSize}` });
      res.end();
      return;
    }

    res.writeHead(206, {
      ...baseHeaders,
      "Content-Range": `bytes ${start}-${end}/${fileSize}`,
      "Content-Length": end - start + 1,
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    ...baseHeaders,
    "Content-Length": fileSize,
  });
  fs.createReadStream(filePath).pipe(res);
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  const method = req.method || "GET";

  // Server-Sent Events stream
  if (method === "GET" && pathname === "/api/events") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders?.();
    engine.addSseClient(res);
    req.on("close", () => engine.removeSseClient(res));
    return;
  }

  // Initial state snapshot
  if (method === "GET" && pathname === "/api/state") {
    sendJson(res, 200, {
      ...engine.getSnapshot(),
      activeServer: { host: HOST, port: activePort, dataDir: DATA_DIR },
      defaultLyricSeeds: DEFAULT_LYRIC_SEEDS,
    });
    return;
  }

  // Stream / download audio file
  const audioMatch = /^\/api\/audio\/([^/]+)$/.exec(pathname);
  if (method === "GET" && audioMatch) {
    serveAudioTrack(req, res, decodeURIComponent(audioMatch[1]), url);
    return;
  }

  // Save model configuration
  if (method === "POST" && pathname === "/api/config") {
    const body = await readJsonBody(req);
    const config = store.updateModelConfig(body);
    engine.broadcast();
    sendJson(res, 200, { ok: true, config });
    return;
  }

  // Test Prompt Generator or ACE-Step connectivity
  if (method === "POST" && pathname === "/api/config/test") {
    const body = await readJsonBody(req);
    const target = body.target;
    const savedCfg = store.getConfig();

    if (target === "promptGenerator") {
      const cfg = { ...savedCfg.promptGenerator, ...(body.config || {}) };
      const result = await testPromptGenerator(cfg);
      sendJson(res, 200, result);
      return;
    }

    if (target === "acestep") {
      const cfg = { ...savedCfg.acestep, ...(body.config || {}) };
      const result = await testAcestep(cfg);
      sendJson(res, 200, result);
      return;
    }

    sendJson(res, 400, { ok: false, message: "Invalid test target. Expected 'promptGenerator' or 'acestep'." });
    return;
  }

  // Update player preferences (e.g. crossfade toggle)
  if (method === "POST" && pathname === "/api/player") {
    const body = await readJsonBody(req);
    const config = store.updatePlayer(body);
    engine.broadcast();
    sendJson(res, 200, { ok: true, config });
    return;
  }

  // Update steering prompt / persistent flag / ideas
  if (method === "POST" && pathname === "/api/steering") {
    const body = await readJsonBody(req);
    const config = store.updateSteering(body);
    engine.broadcast();
    sendJson(res, 200, { ok: true, config });
    return;
  }

  // Manually refresh IDEAS chips via the Prompt Generator LLM
  if (method === "POST" && pathname === "/api/ideas/refresh") {
    const ideas = await engine.refreshIdeas({ manual: true });
    sendJson(res, 200, { ok: true, ideas, state: engine.getSnapshot() });
    return;
  }

  // Start continuous stream
  if (method === "POST" && pathname === "/api/radio/start") {
    const track = await engine.startStream();
    sendJson(res, 200, { ok: true, track, state: engine.getSnapshot() });
    return;
  }

  // Queue Next (update steering and regenerate buffered next track immediately)
  if (method === "POST" && pathname === "/api/radio/queue-next") {
    const body = await readJsonBody(req);
    const state = engine.queueNext(body);
    sendJson(res, 200, { ok: true, state });
    return;
  }

  // Advance to next track
  if (method === "POST" && pathname === "/api/radio/next") {
    const track = await engine.advanceToNext();
    sendJson(res, 200, { ok: true, track, state: engine.getSnapshot() });
    return;
  }

  // Play a specific track
  const playMatch = /^\/api\/radio\/play\/([^/]+)$/.exec(pathname);
  if (method === "POST" && playMatch) {
    const track = engine.playTrack(decodeURIComponent(playMatch[1]));
    if (!track) {
      sendJson(res, 404, { error: "Track not found" });
      return;
    }
    sendJson(res, 200, { ok: true, track, state: engine.getSnapshot() });
    return;
  }

  // Rate a track ('liked' | 'disliked' | null)
  const rateMatch = /^\/api\/tracks\/([^/]+)\/rate$/.exec(pathname);
  if (method === "POST" && rateMatch) {
    const body = await readJsonBody(req);
    const track = engine.rateTrack(decodeURIComponent(rateMatch[1]), body.rating);
    if (!track) {
      sendJson(res, 404, { error: "Track not found" });
      return;
    }
    sendJson(res, 200, { ok: true, track, state: engine.getSnapshot() });
    return;
  }

  // Delete a track
  const deleteMatch = /^\/api\/tracks\/([^/]+)$/.exec(pathname);
  if (method === "DELETE" && deleteMatch) {
    const ok = engine.deleteTrack(decodeURIComponent(deleteMatch[1]));
    if (!ok) {
      sendJson(res, 404, { error: "Track not found" });
      return;
    }
    sendJson(res, 200, { ok: true, state: engine.getSnapshot() });
    return;
  }

  sendJson(res, 404, { error: `Unknown API route: ${method} ${pathname}` });
}

let activePort = INITIAL_PORT;

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || `${HOST}:${activePort}`}`);
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
    } else {
      serveStaticFile(req, res, url.pathname);
    }
  } catch (err) {
    console.error(`[AI.fm] ${req.method} ${req.url} error:`, err.message);
    if (!res.headersSent) {
      sendJson(res, 500, { error: err.message || "Internal server error" });
    } else {
      res.end();
    }
  }
});

let retriesLeft = EXPLICIT_PORT ? 0 : 20;

server.on("error", (err) => {
  if (err.code === "EADDRINUSE" && retriesLeft > 0) {
    retriesLeft--;
    activePort++;
    server.listen(activePort, HOST);
    return;
  }
  if (err.code === "EADDRINUSE") {
    console.error(`\n  Port ${activePort} on ${HOST} is already in use.`);
    console.error(`  Try running with another port, e.g.: AIFM_PORT=${activePort + 1} npm start\n`);
  } else {
    console.error(`\n  Failed to start AI.fm server: ${err.message}\n`);
  }
  engine.close();
  process.exit(1);
});

server.on("listening", () => {
  const displayHost = HOST === "0.0.0.0" || HOST === "::" ? "127.0.0.1" : HOST;
  const openUrl = `http://${displayHost}:${activePort}`;
  console.log(`\n  AI.fm is live at http://${HOST}:${activePort}`);
  console.log(`  Data directory: ${DATA_DIR}\n`);

  if (!IS_HEADLESS && canOpenWindow()) {
    appWindowHandle = launchAppWindow(openUrl, {
      dataDir: DATA_DIR,
      browser: BROWSER_OVERRIDE,
      onWindowClosed() {
        if (!isShuttingDown) {
          console.log("\n  AI.fm window closed — shutting down server.\n");
          shutdown();
        }
      },
      onFallbackWatchdog() {
        watchdogArmed = true;
      },
    });
  }
});

server.listen(activePort, HOST);

function shutdown() {
  if (isShuttingDown) return;
  isShuttingDown = true;
  if (disconnectTimer) {
    clearTimeout(disconnectTimer);
    disconnectTimer = null;
  }
  appWindowHandle?.close();
  engine.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
