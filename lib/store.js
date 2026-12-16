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

export const DEFAULT_LYRIC_SEEDS = [
  "falling for someone unexpectedly during a warm summer night",
  "dancing until sunrise in a crowded courtyard with strangers who feel like old friends",
  "sailing out toward open water and watching the shoreline disappear",
  "missing the carefree magic of a summer that went by too fast",
  "driving down an empty coastal highway with the roof down and the music loud",
  "watching a wild thunderstorm roll across desert hills at dusk",
  "an old photograph that brings back a whole forgotten chapter of youth",
  "a bittersweet goodbye at a train station where neither person wants to leave",
  "chasing a half-remembered dream across unfamiliar streets",
  "a playful, flirtatious crush where both people pretend not to notice",
  "wandering through a noisy night market full of music and spices",
  "realizing you are finally over an old heartbreak and feeling weightless",
  "looking up at a sky full of stars far away from any city",
  "stealing away from a loud party to sit on a quiet rooftop together",
  "a wild, joyful celebration of simply being alive right now",
  "the quiet hush of snow falling on an empty forest road",
  "remembering a reckless teenage adventure you would gladly do again",
  "a love letter to a coastal town where the salt air never fades",
  "getting caught in a sudden warm downpour and deciding to dance in it",
  "two old friends reuniting after years apart as if no time had passed",
  "the hypnotic pull of a bassline that makes the whole room move as one",
  "a mysterious stranger who vanishes before midnight leaves a lasting spell",
  "sitting around a beach bonfire telling tall tales until the embers die",
  "waking up in a sunlit room in a foreign city with nowhere you have to be",
  "a stubborn romantic promise kept across miles of ocean",
  "riding bicycles through golden autumn leaves as the wind picks up",
  "forgiving someone quietly so both of you can finally move on",
  "the electric thrill of hearing your favorite song come on at the right moment",
  "a daydream about disappearing into the mountains for a whole season",
  "swimming in warm moonlit waves while the rest of the world sleeps",
  "an honest late-night confession where two people finally drop their guard",
  "the bittersweet beauty of watching seasons change from an open window",
  "a humorous story about a ridiculously unlucky romantic date that still ended great",
  "finding unexpected beauty in a sleepy harbor town at dawn",
  "the unstoppable momentum of starting a brand-new chapter somewhere sunny",
  "a folk-tale style ballad about a traveler searching for a mythical place",
];

function normalizeThinkingLevel(val, fallback = "none") {
  const s = String(val || "").trim().toLowerCase();
  return VALID_THINKING_LEVELS.has(s) ? s : fallback;
}

function normalizeCrossfadeSeconds(val, fallback = 3) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(10, n));
}

export const DEFAULT_CONFIG = {
  server: {
    host: "127.0.0.1",
    port: 3737,
  },
  player: {
    crossfade: true,
    crossfadeSeconds: 3,
    repeat: false,
  },
  promptGenerator: {
    endpointUrl: "http://127.0.0.1:11434/v1/chat/completions",
    apiKey: "",
    modelId: "llama3.2",
    thinkingLevel: "none",
    autoRefreshIdeas: true,
  },
  lyricSeeds: {
    enabled: true,
    seeds: [...DEFAULT_LYRIC_SEEDS],
  },
  acestep: {
    endpointUrl: "http://127.0.0.1:8888/v1/audio/run",
    apiKey: "",
    modelId: "audio-cpp/audio.cpp-gguf/ACE-Step1.5-GGUF",
  },
  steering: {
    prompt: "",
    persistent: true,
    allowInstrumental: true,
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
    player: {
      crossfade:
        typeof raw.player?.crossfade === "boolean"
          ? raw.player.crossfade
          : DEFAULT_CONFIG.player.crossfade,
      crossfadeSeconds: normalizeCrossfadeSeconds(
        raw.player?.crossfadeSeconds,
        DEFAULT_CONFIG.player.crossfadeSeconds
      ),
      repeat:
        typeof raw.player?.repeat === "boolean"
          ? raw.player.repeat
          : DEFAULT_CONFIG.player.repeat,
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
    lyricSeeds: {
      enabled:
        typeof raw.lyricSeeds?.enabled === "boolean"
          ? raw.lyricSeeds.enabled
          : DEFAULT_CONFIG.lyricSeeds.enabled,
      seeds: Array.isArray(raw.lyricSeeds?.seeds)
        ? raw.lyricSeeds.seeds.map((s) => String(s).trim()).filter(Boolean)
        : [...DEFAULT_LYRIC_SEEDS],
    },
    acestep: {
      ...DEFAULT_CONFIG.acestep,
      ...(raw.acestep || {}),
    },
    steering: {
      ...DEFAULT_CONFIG.steering,
      ...(raw.steering || {}),
      allowInstrumental:
        typeof raw.steering?.allowInstrumental === "boolean"
          ? raw.steering.allowInstrumental
          : DEFAULT_CONFIG.steering.allowInstrumental,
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

/**
 * Trims excessive leading/trailing dead silence from 16-bit PCM WAV buffers
 * (ACE-Step frequently pads 5-15s of near-zero noise at the end of tracks)
 * and applies a gentle fade-out if the audio stops abruptly right before silence.
 */
export function trimWavSilence(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 44) return buffer;
  if (buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WAVE") {
    return buffer;
  }

  let offset = 12;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let byteRate = 0;
  let blockAlign = 0;
  let bitsPerSample = 0;
  let dataHeaderOff = -1;
  let dataStart = -1;
  let dataSize = 0;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString("ascii", offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkData = offset + 8;

    if (chunkId === "fmt " && chunkData + 16 <= buffer.length) {
      audioFormat = buffer.readUInt16LE(chunkData);
      channels = buffer.readUInt16LE(chunkData + 2);
      sampleRate = buffer.readUInt32LE(chunkData + 4);
      byteRate = buffer.readUInt32LE(chunkData + 8);
      blockAlign = buffer.readUInt16LE(chunkData + 12);
      bitsPerSample = buffer.readUInt16LE(chunkData + 14);
    } else if (chunkId === "data") {
      dataHeaderOff = offset;
      dataStart = chunkData;
      dataSize = Math.min(chunkSize, buffer.length - chunkData);
      break;
    }

    offset = chunkData + chunkSize + (chunkSize % 2);
  }

  // Only trim standard 16-bit PCM WAVs longer than 5 seconds
  if (
    audioFormat !== 1 ||
    bitsPerSample !== 16 ||
    !channels ||
    !sampleRate ||
    !byteRate ||
    !blockAlign ||
    dataStart < 0 ||
    dataSize <= byteRate * 5
  ) {
    return buffer;
  }

  const totalFrames = Math.floor(dataSize / blockAlign);
  const winFrames = Math.max(1, Math.floor(sampleRate * 0.1)); // 100ms windows
  const numWindows = Math.ceil(totalFrames / winFrames);
  const SILENCE_RMS = 0.006;

  const windowRms = (w) => {
    const startFrame = w * winFrames;
    const endFrame = Math.min(totalFrames, startFrame + winFrames);
    const stepFrames = Math.max(1, Math.floor((endFrame - startFrame) / 400));
    let sumSq = 0;
    let count = 0;
    for (let f = startFrame; f < endFrame; f += stepFrames) {
      const base = dataStart + f * blockAlign;
      for (let c = 0; c < channels; c++) {
        const s = buffer.readInt16LE(base + c * 2) / 32768;
        sumSq += s * s;
        count++;
      }
    }
    return count > 0 ? Math.sqrt(sumSq / count) : 0;
  };

  let firstAudible = -1;
  for (let w = 0; w < numWindows; w++) {
    if (windowRms(w) > SILENCE_RMS) {
      firstAudible = w;
      break;
    }
  }
  if (firstAudible === -1) return buffer;

  let lastAudible = firstAudible;
  let lastAudibleRms = 0;
  for (let w = numWindows - 1; w >= firstAudible; w--) {
    const rms = windowRms(w);
    if (rms > SILENCE_RMS) {
      lastAudible = w;
      lastAudibleRms = rms;
      break;
    }
  }

  // Keep a small natural breath at start/end
  const leadTrimFrames = firstAudible > 4 ? (firstAudible - 1) * winFrames : 0;
  const tailPadFrames = Math.floor(sampleRate * 0.5);
  const endFrame = Math.min(totalFrames, (lastAudible + 1) * winFrames + tailPadFrames);
  const keepFrames = endFrame - leadTrimFrames;

  // Don't trim if less than 1.5s would be removed or result is tiny
  const trimmedFrames = totalFrames - keepFrames;
  if (keepFrames < sampleRate * 5 || trimmedFrames < sampleRate * 1.5) {
    return buffer;
  }

  const sliceStart = dataStart + leadTrimFrames * blockAlign;
  const newDataSize = keepFrames * blockAlign;
  const out = Buffer.allocUnsafe(dataStart + newDataSize);

  // Copy original header prefix up to PCM start and patch RIFF + data sizes
  buffer.copy(out, 0, 0, dataStart);
  buffer.copy(out, dataStart, sliceStart, sliceStart + newDataSize);
  out.writeUInt32LE(out.length - 8, 4);
  out.writeUInt32LE(newDataSize, dataHeaderOff + 4);

  // Check if the track ended abruptly right before silence (loud audio within 300ms of cutoff)
  let recentPeakRms = lastAudibleRms;
  for (let w = Math.max(firstAudible, lastAudible - 2); w < lastAudible; w++) {
    recentPeakRms = Math.max(recentPeakRms, windowRms(w));
  }
  const isAbruptEnd = recentPeakRms > 0.08;
  const fadeSec = isAbruptEnd ? 0.8 : 0.15;
  const fadeFrames = Math.min(keepFrames, Math.floor(sampleRate * fadeSec));
  const fadeEndFrame = isAbruptEnd
    ? Math.min(keepFrames, (lastAudible + 1) * winFrames - leadTrimFrames)
    : keepFrames;
  const fadeStartFrame = Math.max(0, fadeEndFrame - fadeFrames);

  for (let f = fadeStartFrame; f < fadeEndFrame; f++) {
    const gain = (fadeEndFrame - f) / Math.max(1, fadeEndFrame - fadeStartFrame);
    const base = dataStart + f * blockAlign;
    for (let c = 0; c < channels; c++) {
      const sample = out.readInt16LE(base + c * 2);
      out.writeInt16LE(Math.round(sample * gain), base + c * 2);
    }
  }

  const trimmedSec = (trimmedFrames / sampleRate).toFixed(1);
  console.log(
    `[AI.fm] Trimmed ${trimmedSec}s of silence from WAV${isAbruptEnd ? " (applied smooth 0.8s fade-out)" : ""}`
  );

  return out;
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

  updateModelConfig({ server, promptGenerator, acestep, lyricSeeds }) {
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
    if (lyricSeeds) {
      this.config.lyricSeeds = {
        enabled:
          typeof lyricSeeds.enabled === "boolean"
            ? lyricSeeds.enabled
            : this.config.lyricSeeds.enabled,
        seeds: Array.isArray(lyricSeeds.seeds)
          ? lyricSeeds.seeds.map((s) => String(s).trim()).filter(Boolean)
          : this.config.lyricSeeds.seeds,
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

  updatePlayer({ crossfade, crossfadeSeconds, repeat }) {
    if (typeof crossfade === "boolean") {
      this.config.player.crossfade = crossfade;
    }
    if (crossfadeSeconds !== undefined) {
      this.config.player.crossfadeSeconds = normalizeCrossfadeSeconds(
        crossfadeSeconds,
        this.config.player.crossfadeSeconds
      );
    }
    if (typeof repeat === "boolean") {
      this.config.player.repeat = repeat;
    }
    this._saveConfig();
    return this.getConfig();
  }

  updateSteering({ prompt, persistent, allowInstrumental, ideas }) {
    if (typeof prompt === "string") {
      this.config.steering.prompt = prompt.trim();
    }
    if (typeof persistent === "boolean") {
      this.config.steering.persistent = persistent;
    }
    if (typeof allowInstrumental === "boolean") {
      this.config.steering.allowInstrumental = allowInstrumental;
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
    const finalBuffer = safeExt === "wav" ? trimWavSilence(buffer) : buffer;
    const fileName = `${id}.${safeExt}`;
    const fullPath = this.audioPath(fileName);
    fs.writeFileSync(fullPath, finalBuffer);
    const parsedDuration = safeExt === "wav" ? parseWavDuration(finalBuffer) : null;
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
