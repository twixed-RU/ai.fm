import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";

export function resolveDataDir(rawPath) {
  const trimmed = String(rawPath || "").trim();
  if (!trimmed) {
    return path.join(os.homedir(), ".ai.fm");
  }
  if (trimmed === "~") {
    return os.homedir();
  }
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.resolve(os.homedir(), trimmed.slice(2));
  }
  return path.resolve(trimmed);
}

const VALID_THINKING_LEVELS = new Set(["none", "low", "medium", "high"]);

function normalizeThinkingLevel(val, fallback = "none") {
  const s = String(val || "").trim().toLowerCase();
  return VALID_THINKING_LEVELS.has(s) ? s : fallback;
}

export const DEFAULT_CONFIG = {
  server: {
    host: "127.0.0.1",
    port: 3737,
  },
  promptGenerator: {
    endpointUrl: "http://127.0.0.1:11434/v1/chat/completions",
    apiKey: "",
    modelId: "llama3.2",
    thinkingLevel: "none",
    autoRefreshIdeas: true,
  },
  acestep: {
    endpointUrl: "http://127.0.0.1:8888/v1/audio/run",
    apiKey: "",
    modelId: "audio-cpp/audio.cpp-gguf/ACE-Step1.5-GGUF",
  },
  steering: {
    prompt: "",
    persistent: true,
    ideas: [
      "Latino, post-punk",
      "instrumental",
      "dub techno",
      "late-night Rhodes",
      "dreamy shoegaze vocals",
      "warm lo-fi house",
    ],
  },
};

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmpPath, filePath);
}

function mergeConfig(raw = {}) {
  const rawPort = Number(raw.server?.port);
  return {
    server: {
      host: String(raw.server?.host || DEFAULT_CONFIG.server.host).trim() || DEFAULT_CONFIG.server.host,
      port: Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535 ? rawPort : DEFAULT_CONFIG.server.port,
    },
    promptGenerator: {
      ...DEFAULT_CONFIG.promptGenerator,
      ...(raw.promptGenerator || {}),
      thinkingLevel: normalizeThinkingLevel(raw.promptGenerator?.thinkingLevel, DEFAULT_CONFIG.promptGenerator.thinkingLevel),
      autoRefreshIdeas:
        typeof raw.promptGenerator?.autoRefreshIdeas === "boolean"
          ? raw.promptGenerator.autoRefreshIdeas
          : DEFAULT_CONFIG.promptGenerator.autoRefreshIdeas,
    },
    acestep: {
      ...DEFAULT_CONFIG.acestep,
      ...(raw.acestep || {}),
    },
    steering: {
      ...DEFAULT_CONFIG.steering,
      ...(raw.steering || {}),
      ideas:
        Array.isArray(raw.steering?.ideas) && raw.steering.ideas.length > 0
          ? raw.steering.ideas
          : [...DEFAULT_CONFIG.steering.ideas],
    },
  };
}

/**
 * Parses a RIFF/WAVE buffer to determine exact duration in seconds.
 * Walks chunks safely so non-standard metadata chunks before "data" are handled.
 */
export function parseWavDuration(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 44) return null;
  if (buffer.toString("ascii", 0, 4) !== "RIFF") return null;
  if (buffer.toString("ascii", 8, 12) !== "WAVE") return null;

  let offset = 12;
  let byteRate = 0;
  let dataSize = 0;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString("ascii", offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const dataStart = offset + 8;

    if (chunkId === "fmt " && dataStart + 12 <= buffer.length) {
      byteRate = buffer.readUInt32LE(dataStart + 8);
    } else if (chunkId === "data") {
      dataSize = Math.min(chunkSize, buffer.length - dataStart);
      if (byteRate > 0) break;
    }

    offset = dataStart + chunkSize + (chunkSize % 2);
  }

  if (byteRate > 0 && dataSize > 0) {
    return Math.max(1, Math.round(dataSize / byteRate));
  }
  return null;
}

export class Store {
  constructor(dataDir = resolveDataDir()) {
    this.dataDir = resolveDataDir(dataDir);
    this.audioDir = path.join(this.dataDir, "audio");
    this.configPath = path.join(this.dataDir, "config.json");
    this.tracksPath = path.join(this.dataDir, "tracks.json");

    fs.mkdirSync(this.audioDir, { recursive: true });
    this.config = this._loadConfig();
    this.tracks = this._loadTracks();
  }

  _loadConfig() {
    if (!fs.existsSync(this.configPath)) {
      const cfg = mergeConfig();
      writeJsonAtomic(this.configPath, cfg);
      return cfg;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.configPath, "utf8"));
      return mergeConfig(parsed);
    } catch {
      const cfg = mergeConfig();
      writeJsonAtomic(this.configPath, cfg);
      return cfg;
    }
  }

  _loadTracks() {
    if (!fs.existsSync(this.tracksPath)) {
      writeJsonAtomic(this.tracksPath, []);
      return [];
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.tracksPath, "utf8"));
      if (!Array.isArray(parsed)) return [];
      // Filter out any track whose audio file disappeared on disk
      return parsed.filter((t) => t && t.id && this.audioExists(t.audioFile));
    } catch {
      return [];
    }
  }

  _saveConfig() {
    writeJsonAtomic(this.configPath, this.config);
  }

  _saveTracks() {
    writeJsonAtomic(this.tracksPath, this.tracks);
  }

  getConfig() {
    return structuredClone(this.config);
  }

  updateModelConfig({ server, promptGenerator, acestep }) {
    if (server) {
      const nextHost = String(server.host ?? this.config.server.host).trim();
      const nextPort = Number(server.port ?? this.config.server.port);
      this.config.server = {
        host: nextHost || DEFAULT_CONFIG.server.host,
        port: Number.isInteger(nextPort) && nextPort > 0 && nextPort <= 65535 ? nextPort : this.config.server.port,
      };
    }
    if (promptGenerator) {
      this.config.promptGenerator = {
        ...this.config.promptGenerator,
        endpointUrl: String(promptGenerator.endpointUrl ?? this.config.promptGenerator.endpointUrl).trim(),
        apiKey: String(promptGenerator.apiKey ?? this.config.promptGenerator.apiKey).trim(),
        modelId: String(promptGenerator.modelId ?? this.config.promptGenerator.modelId).trim(),
        thinkingLevel: normalizeThinkingLevel(
          promptGenerator.thinkingLevel,
          this.config.promptGenerator.thinkingLevel
        ),
        autoRefreshIdeas:
          typeof promptGenerator.autoRefreshIdeas === "boolean"
            ? promptGenerator.autoRefreshIdeas
            : this.config.promptGenerator.autoRefreshIdeas,
      };
    }
    if (acestep) {
      this.config.acestep = {
        ...this.config.acestep,
        endpointUrl: String(acestep.endpointUrl ?? this.config.acestep.endpointUrl).trim(),
        apiKey: String(acestep.apiKey ?? this.config.acestep.apiKey).trim(),
        modelId: String(acestep.modelId ?? this.config.acestep.modelId).trim(),
      };
    }
    this._saveConfig();
    return this.getConfig();
  }

  updateSteering({ prompt, persistent, ideas }) {
    if (typeof prompt === "string") {
      this.config.steering.prompt = prompt.trim();
    }
    if (typeof persistent === "boolean") {
      this.config.steering.persistent = persistent;
    }
    if (Array.isArray(ideas) && ideas.length > 0) {
      this.config.steering.ideas = ideas.map((s) => String(s).trim()).filter(Boolean).slice(0, 10);
    }
    this._saveConfig();
    return this.getConfig();
  }

  generateId() {
    return crypto.randomUUID();
  }

  audioPath(fileName) {
    if (!fileName) return null;
    const safe = path.basename(fileName);
    return path.join(this.audioDir, safe);
  }

  audioExists(fileName) {
    const p = this.audioPath(fileName);
    return Boolean(p && fs.existsSync(p));
  }

  saveAudioFile(id, buffer, ext = "wav") {
    fs.mkdirSync(this.audioDir, { recursive: true });
    const safeExt = String(ext || "wav").replace(/[^a-z0-9]/gi, "").toLowerCase() || "wav";
    const fileName = `${id}.${safeExt}`;
    const fullPath = this.audioPath(fileName);
    fs.writeFileSync(fullPath, buffer);
    const parsedDuration = safeExt === "wav" ? parseWavDuration(buffer) : null;
    return { fileName, fullPath, parsedDuration };
  }

  addTrack(track) {
    this.tracks.unshift(track);
    this._saveTracks();
    return structuredClone(track);
  }

  getTracks() {
    return structuredClone(this.tracks);
  }

  getTrack(id) {
    const t = this.tracks.find((item) => item.id === id);
    return t ? structuredClone(t) : null;
  }

  updateTrack(id, patch) {
    const idx = this.tracks.findIndex((item) => item.id === id);
    if (idx === -1) return null;
    this.tracks[idx] = { ...this.tracks[idx], ...patch };
    this._saveTracks();
    return structuredClone(this.tracks[idx]);
  }

  deleteTrack(id) {
    const idx = this.tracks.findIndex((item) => item.id === id);
    if (idx === -1) return false;
    const [removed] = this.tracks.splice(idx, 1);
    this._saveTracks();
    if (removed?.audioFile) {
      const p = this.audioPath(removed.audioFile);
      if (p && fs.existsSync(p)) {
        try {
          fs.unlinkSync(p);
        } catch {
          // ignore unlink error
        }
      }
    }
    return true;
  }

  getLikedTracks(limit = 8) {
    return this.tracks
      .filter((t) => t.rating === "liked")
      .slice(0, limit)
      .map((t) => structuredClone(t));
  }

  getDislikedTracks(limit = 8) {
    return this.tracks
      .filter((t) => t.rating === "disliked")
      .slice(0, limit)
      .map((t) => structuredClone(t));
  }

  getRecentPlayedTracks(limit = 6) {
    return this.tracks
      .filter((t) => t.status === "played")
      .sort((a, b) => (b.playedAt || b.createdAt) - (a.playedAt || a.createdAt))
      .slice(0, limit)
      .map((t) => structuredClone(t));
  }
}
