import { postJson, request } from "./httpClient.js";

// Cache discovered payload strategy per runUrl
const endpointCapabilities = new Map();

const DURATION_KEYS = [
  "duration_seconds",
  "duration_sec",
  "duration_s",
  "audio_duration",
  "duration",
  "length_seconds",
  "target_duration",
  "seconds",
  "length",
];
const BPM_KEYS = ["bpm", "tempo"];
const KEY_KEYS = ["keyscale", "key_scale", "keyScale", "key"];

function resolveAcestepUrls(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) {
    throw new Error("ACE-Step Endpoint URL is not configured.");
  }
  const url = new URL(trimmed);
  const origin = url.origin;
  const pathname = url.pathname.replace(/\/+$/, "");
  if (!pathname) {
    url.pathname = "/v1/audio/run";
  }
  return {
    origin,
    pathname: url.pathname,
    runUrl: url.toString(),
  };
}

function buildAuthHeaders(apiKey) {
  const headers = {};
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

function inferExtension(clipUrl, contentType) {
  const cleanUrl = String(clipUrl || "").split("?")[0].toLowerCase();
  if (cleanUrl.endsWith(".mp3")) return "mp3";
  if (cleanUrl.endsWith(".flac")) return "flac";
  if (cleanUrl.endsWith(".ogg")) return "ogg";
  if (cleanUrl.endsWith(".wav")) return "wav";

  const ct = String(contentType || "").toLowerCase();
  if (ct.includes("mpeg") || ct.includes("mp3")) return "mp3";
  if (ct.includes("flac")) return "flac";
  if (ct.includes("ogg")) return "ogg";
  return "wav";
}

function resolveSchema(spec, schema) {
  if (!schema || typeof schema !== "object") return null;
  if (schema.$ref && typeof schema.$ref === "string" && schema.$ref.startsWith("#/")) {
    const parts = schema.$ref.slice(2).split("/");
    let cur = spec;
    for (const p of parts) {
      cur = cur?.[p];
    }
    return resolveSchema(spec, cur);
  }
  if (Array.isArray(schema.allOf)) {
    const merged = { properties: {} };
    for (const sub of schema.allOf) {
      const resolved = resolveSchema(spec, sub);
      if (resolved?.properties) Object.assign(merged.properties, resolved.properties);
    }
    return merged;
  }
  return schema;
}

function findMatchingKey(propNames, candidates) {
  const lowerMap = new Map(propNames.map((k) => [k.toLowerCase(), k]));
  for (const c of candidates) {
    if (lowerMap.has(c.toLowerCase())) return lowerMap.get(c.toLowerCase());
  }
  return null;
}

/**
 * Queries FastAPI/Unsloth's `/openapi.json` once per endpoint to discover the exact
 * field names accepted by POST /v1/audio/run (e.g. `duration_seconds` vs `duration`).
 */
async function discoverEndpointSchema(origin, pathname, headers) {
  try {
    const res = await request(`${origin}/openapi.json`, {
      method: "GET",
      headers,
      timeoutMs: 3000,
    });
    if (!res.ok) return null;
    const spec = res.json();
    const pathItem = spec?.paths?.[pathname] || spec?.paths?.["/v1/audio/run"];
    const rawSchema = pathItem?.post?.requestBody?.content?.["application/json"]?.schema;
    const schema = resolveSchema(spec, rawSchema);
    if (!schema?.properties) return null;

    const topProps = Object.keys(schema.properties);
    const mapping = {
      durationKey: findMatchingKey(topProps, DURATION_KEYS),
      bpmKey: findMatchingKey(topProps, BPM_KEYS),
      keyscaleKey: findMatchingKey(topProps, KEY_KEYS),
      nestedContainer: null,
      allProps: topProps,
    };

    // Check if duration/bpm live inside a nested options/params/settings object
    if (!mapping.durationKey) {
      for (const containerKey of ["params", "options", "settings", "extra", "arguments"]) {
        if (schema.properties[containerKey]) {
          const sub = resolveSchema(spec, schema.properties[containerKey]);
          if (sub?.properties) {
            const subProps = Object.keys(sub.properties);
            const subDur = findMatchingKey(subProps, DURATION_KEYS);
            if (subDur) {
              mapping.nestedContainer = containerKey;
              mapping.durationKey = subDur;
              mapping.bpmKey = mapping.bpmKey || findMatchingKey(subProps, BPM_KEYS);
              mapping.keyscaleKey = mapping.keyscaleKey || findMatchingKey(subProps, KEY_KEYS);
              break;
            }
          }
        }
      }
    }

    console.log(
      `[AI.fm] Discovered ${pathname} schema fields (${topProps.join(", ")}) -> duration=${mapping.durationKey || "none"}, bpm=${mapping.bpmKey || "none"}, key=${mapping.keyscaleKey || "none"}`
    );
    return mapping;
  } catch {
    return null;
  }
}

function buildPayloadCandidates(basePayload, params, schemaMapping) {
  const candidates = [];

  if (schemaMapping && (schemaMapping.durationKey || schemaMapping.bpmKey || schemaMapping.keyscaleKey)) {
    const payload = { ...basePayload };
    const target = schemaMapping.nestedContainer
      ? (payload[schemaMapping.nestedContainer] = {})
      : payload;

    if (schemaMapping.durationKey && params.duration) {
      target[schemaMapping.durationKey] = params.duration;
    }
    if (schemaMapping.bpmKey && params.bpm) {
      target[schemaMapping.bpmKey] = params.bpm;
    }
    if (schemaMapping.keyscaleKey && params.key) {
      target[schemaMapping.keyscaleKey] = params.key;
    }
    candidates.push({ name: "openapi-discovered", payload });
  }

  // audio.cpp / ACE-Step 1.5 full metadata payload (uses duration_seconds, bpm, keyscale)
  candidates.push({
    name: "audiocpp-full",
    payload: {
      ...basePayload,
      ...(params.duration ? { duration_seconds: params.duration, duration: params.duration } : {}),
      ...(params.bpm ? { bpm: params.bpm } : {}),
      ...(params.key ? { keyscale: params.key } : {}),
    },
  });

  // audio.cpp duration_seconds only
  if (params.duration) {
    candidates.push({
      name: "duration_seconds",
      payload: { ...basePayload, duration_seconds: params.duration },
    });
    candidates.push({
      name: "duration",
      payload: { ...basePayload, duration: params.duration },
    });
  }

  // Strict 5-field baseline from acestep_example.txt
  candidates.push({
    name: "strict-5-field",
    payload: basePayload,
  });

  return candidates;
}

/**
 * Generates an audio clip via Unsloth Studio's ACE-Step 1.5 `/v1/audio/run` route.
 * Uses timeoutMs: 0 so long runs never hit fetch's default 5-minute headers/body timeout.
 */
export async function synthesizeTrack(cfg, params, { signal } = {}) {
  const { origin, pathname, runUrl } = resolveAcestepUrls(cfg.endpointUrl);
  const model = String(cfg.modelId || "audio-cpp/audio.cpp-gguf/ACE-Step1.5-GGUF").trim();
  const headers = buildAuthHeaders(cfg.apiKey);

  // Include subtle musical cues in text while keeping the prompt natural for ACE-Step 1.5
  const textParts = [params.prompt];
  if (params.bpm && !/\bbpm\b/i.test(params.prompt)) {
    textParts.push(`${params.bpm} BPM`);
  }
  if (params.key && !new RegExp(params.key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i").test(params.prompt)) {
    textParts.push(params.key);
  }
  const text = textParts.join(", ");

  const strictPayload = {
    workflow: "music",
    model,
    mode: "song",
    text,
    lyrics: params.lyrics || "[inst]",
  };

  let cap = endpointCapabilities.get(runUrl);
  if (!cap) {
    const schemaMapping = await discoverEndpointSchema(origin, pathname, headers);
    cap = { schemaMapping, preferredTier: null };
    endpointCapabilities.set(runUrl, cap);
  }

  const allCandidates = buildPayloadCandidates(strictPayload, params, cap.schemaMapping);
  const ordered = cap.preferredTier
    ? [
        ...allCandidates.filter((c) => c.name === cap.preferredTier),
        ...allCandidates.filter((c) => c.name !== cap.preferredTier),
      ]
    : allCandidates;

  let res = null;
  let usedTier = null;

  for (const candidate of ordered) {
    console.log(
      `[AI.fm] ACE-Step request "${params.title}" (target=${params.duration}s, bpm=${params.bpm}, key=${params.key}) [${candidate.name}]`
    );
    res = await postJson(runUrl, candidate.payload, { headers, timeoutMs: 0, signal });
    if (res.ok) {
      usedTier = candidate.name;
      cap.preferredTier = usedTier;
      break;
    }
    if (res.status !== 400 && res.status !== 422) {
      break;
    }
    console.warn(
      `[AI.fm] ACE-Step [${candidate.name}] returned HTTP ${res.status}: ${res.text().slice(0, 200)} — trying fallback`
    );
  }

  if (!res || !res.ok) {
    throw new Error(`ACE-Step HTTP ${res?.status || 0}: ${res ? res.text().slice(0, 300) : "No response"}`);
  }

  const result = res.json();
  const clip = Array.isArray(result?.clips) && result.clips.length > 0 ? result.clips[0] : null;
  const clipUrl = clip?.url || result?.url;
  if (!clipUrl) {
    throw new Error(`ACE-Step response did not include any audio clips: ${JSON.stringify(result).slice(0, 240)}`);
  }

  const downloadUrl = new URL(clipUrl, origin).toString();
  const audioRes = await request(downloadUrl, {
    method: "GET",
    headers,
    timeoutMs: 0,
    signal,
  });

  if (!audioRes.ok) {
    throw new Error(`Failed to download clip (${audioRes.status}): ${audioRes.text().slice(0, 200)}`);
  }

  const ext = inferExtension(clipUrl, audioRes.headers["content-type"]);

  return {
    audioBuffer: audioRes.buffer,
    clipId: clip?.id || null,
    ext,
  };
}

/**
 * Tests ACE-Step / Unsloth Studio reachability and auth without triggering audio synthesis.
 */
export async function testAcestep(cfg) {
  const start = Date.now();
  let origin;
  try {
    ({ origin } = resolveAcestepUrls(cfg.endpointUrl));
  } catch (err) {
    return { ok: false, latencyMs: 0, message: err.message };
  }

  const headers = buildAuthHeaders(cfg.apiKey);
  const probes = [`${origin}/v1/models`, `${origin}/health`, `${origin}/`];

  try {
    for (const probeUrl of probes) {
      const res = await request(probeUrl, {
        method: "GET",
        headers,
        timeoutMs: 10_000,
      });

      const latencyMs = Date.now() - start;

      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          status: res.status,
          latencyMs,
          message: `Authentication failed (HTTP ${res.status}) — check your API key.`,
        };
      }

      if (res.ok) {
        let detail = `Reachable at ${origin} (${latencyMs}ms)`;
        if (probeUrl.endsWith("/v1/models")) {
          try {
            const data = res.json();
            const list = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : [];
            const ids = list.map((m) => m?.id || m).filter(Boolean);
            const target = String(cfg.modelId || "").trim();
            if (target && ids.length > 0) {
              const found = ids.some((id) => String(id) === target);
              detail = found
                ? `Connected (${latencyMs}ms) · Model found in server list`
                : `Connected (${latencyMs}ms) · ${ids.length} model(s) listed (endpoint ready)`;
            } else if (ids.length > 0) {
              detail = `Connected (${latencyMs}ms) · ${ids.length} model(s) available`;
            }
          } catch {
            // plain OK response
          }
        }
        return { ok: true, status: res.status, latencyMs, message: detail };
      }

      if (res.status !== 404) {
        return {
          ok: false,
          status: res.status,
          latencyMs,
          message: `HTTP ${res.status}: ${res.text().slice(0, 180) || res.statusText}`,
        };
      }
    }

    return {
      ok: false,
      latencyMs: Date.now() - start,
      message: `Server responded with 404 at ${origin}. Check the Endpoint URL.`,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      message: err.message || String(err),
    };
  }
}
