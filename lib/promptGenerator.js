import { postJson } from "./httpClient.js";

const LYRICAL_SEEDS = [
  "realizing you are finally over someone and feeling unexpectedly light",
  "telling a close friend who moved far away that they still have a home here",
  "wanting to drop everything on a Friday and take a spontaneous road trip",
  "missing the carefree feeling of a summer that went by too fast",
  "laughing off a chaotic day where everything went sideways",
  "falling for someone quietly and wondering if they feel the same way",
  "staying out late with friends and wishing the night would not end",
  "coming home exhausted after a long week and finally unwinding",
  "looking back fondly on a reckless decision you would not undo",
  "forgiving someone quietly so you can stop carrying the weight",
  "feeling restless in a quiet town and dreaming about leaving",
  "celebrating a small personal victory that nobody else noticed",
  "an honest late-night talk where two people finally stop pretending",
  "dancing off stress and refusing to let bad news ruin the evening",
  "missing the version of yourself who was fearless and impatient",
  "how one person makes ordinary, boring days feel worth living",
  "walking away from a routine or job that was slowly draining you",
  "waiting for someone who is always late — annoyed, yet glad when they arrive",
  "the mix of nerves and relief when starting over in a new city",
  "driving for hours just to spend one afternoon with someone you miss",
  "keeping a promise you made to yourself years ago",
  "wanting to slow time down because right now is actually good",
  "admitting you were wrong in an argument and wanting to make it right",
  "enjoying your own company without feeling lonely anymore",
];

let lastSeedIndices = [];

function pickLyricalSeed() {
  const candidates = [];
  for (let i = 0; i < LYRICAL_SEEDS.length; i++) {
    if (!lastSeedIndices.includes(i)) candidates.push(i);
  }
  const pool = candidates.length > 0 ? candidates : LYRICAL_SEEDS.map((_, i) => i);
  const chosen = pool[Math.floor(Math.random() * pool.length)];
  lastSeedIndices.push(chosen);
  if (lastSeedIndices.length > 10) lastSeedIndices.shift();
  return LYRICAL_SEEDS[chosen];
}

function normalizeChatUrl(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) {
    throw new Error("Prompt Generator Endpoint URL is not configured.");
  }
  const url = new URL(trimmed);
  const p = url.pathname.replace(/\/+$/, "");
  if (!p || p === "/v1") {
    url.pathname = `${p}/chat/completions`;
  }
  return url.toString();
}

function extractJsonObject(text) {
  const raw = String(text || "").trim();
  if (!raw) throw new Error("Prompt Generator returned an empty response.");

  try {
    return JSON.parse(raw);
  } catch {
    const fenceMatch = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenceMatch) {
      try {
        return JSON.parse(fenceMatch[1].trim());
      } catch {
        // continue to brace search
      }
    }
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(raw.slice(start, end + 1));
    }
    throw new Error(`Could not parse JSON from Prompt Generator output: ${raw.slice(0, 220)}`);
  }
}

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

/**
 * Formats ONLY sonic/musical metadata (intentionally omitting track titles)
 * so lyrical nouns from previous songs never snowball into an echo chamber.
 */
function formatMusicalSummary(t) {
  const parts = [];
  if (t.bpm) parts.push(`${t.bpm} BPM`);
  if (t.key) parts.push(t.key);
  parts.push(t.isInstrumental ? "instrumental" : "vocal");
  return `- ${parts.join(" · ")} | sound: ${t.prompt}`;
}

function detectVocalGuidance(steeringPrompt, recentTracks) {
  const s = String(steeringPrompt || "").toLowerCase();
  if (/\b(instrumental|no vocals|no singing|without vocals|beats? only)\b/.test(s)) {
    return "Steering explicitly requests INSTRUMENTAL — set isInstrumental: true and lyrics: \"[inst]\".";
  }
  if (/\b(vocal|vocals|lyrics|singing|singer|voice|choir|rap|spoken word)\b/.test(s)) {
    return "Steering explicitly requests VOCALS — set isInstrumental: false and write structured lyrics.";
  }

  const lastThree = recentTracks.slice(0, 3);
  if (lastThree.length >= 3 && lastThree.every((t) => !t.isInstrumental)) {
    return "The last 3 tracks all had vocals — strongly prefer an INSTRUMENTAL track this time (isInstrumental: true, lyrics: \"[inst]\") to give the set breathing room.";
  }
  if (lastThree.length >= 2 && lastThree.every((t) => t.isInstrumental)) {
    return "The last couple of tracks were instrumental — prefer a VOCAL track this time (isInstrumental: false) with grounded, human lyrics.";
  }
  return "Mix vocal and instrumental tracks naturally (~30-40% instrumental across a session).";
}

function buildSystemPrompt() {
  return `You are a music producer and songwriter crafting the next track in a continuous, cohesive listening set for ACE-Step 1.5.

Rules:
1. Return ONLY a valid JSON object matching this exact schema:
{
  "title": "Evocative, grounded 2-4 word song title matching the genre/language",
  "prompt": "Rich comma-separated ACE-Step style caption: genre, subgenre, key instruments, rhythm/bass character, production texture, mood, tempo feel, vocal character (or instrumental)",
  "lyrics": "Structured lyrics with [verse], [chorus], [bridge], [outro] tags for vocal tracks, OR '[inst]' for instrumental tracks",
  "isInstrumental": true or false,
  "bpm": integer between 65 and 175,
  "key": "Musical key like 'G Minor', 'D Major', 'F# Minor'",
  "duration": integer seconds between 90 and 240,
  "matchScore": integer between 78 and 99 representing how closely this fits the listener's steering & taste profile,
  "arrangement": [
    "0:00 — short description of opening",
    "0:35 — short description of core groove/motif",
    "1:40 — short description of lift/variation"
  ]
}

2. Duration: Choose "duration" organically based on your musical intuition and the track's structure (e.g., punchy groove ~120-165s, hypnotic dub/ambient/house ~180-240s, tight pop/post-punk ~145-205s).

3. Vocals vs. Instrumental & Songwriting Craft (CRITICAL):
   - Follow the vocal/instrumental guidance in the user message.
   - If instrumental: set "isInstrumental": true, set "lyrics": "[inst]", and include "instrumental" in "prompt".
   - If vocal: set "isInstrumental": false, and write genuine, coherent, singable lyrics using [verse], [chorus], [bridge], [outro] tags (typically 14-26 lines). Match the language/culture of the steering prompt when natural.
   - ONE CLEAR STORY: Commit to a single clear emotional situation and point of view (who is speaking, to whom, and what they actually feel). Every line must logically connect to the line before it — NEVER stack disconnected images or random object descriptions.
   - REAL SONG STRUCTURE:
     * [verse]: Plain, conversational lines that tell the story or build the feeling.
     * [chorus]: A simple, direct, catchy emotional hook (repeat the core hook across choruses like a real song).
     * [bridge]: A short shift in thought or emotional release before the final chorus.
   - MEANING OVER RHYME: NEVER write awkward or nonsensical lines just to force an end-rhyme. Prefer natural spoken phrasing, slant rhymes, or unrhymed lines over forced rhymes. Write like a real human songwriter, not cryptic surrealist poetry.

4. Gradual Sonic Morphing (MUSIC ONLY):
   - Treat the sound like a continuous DJ set that evolves slowly over 10+ tracks rather than jumping randomly between unrelated genres.
   - NORMAL FLOW: Preserve ~70-80% of the previous track's SONIC DNA (groove feel, bass texture, mood, or core instrumentation) and mutate only 1-2 musical elements per track.
   - TEMPO & KEY CONTINUITY: When continuing the flow, keep "bpm" within roughly ±8 BPM of the previous track (or half/double time) and choose a harmonically compatible key (same key, relative major/minor, or adjacent on the Circle of Fifths).
   - EXPLICIT PIVOT: Only make a larger stylistic jump when the listener explicitly changed the steering prompt to a new direction or disliked the previous track.
   - Lean into sonic traits from LIKED sounds and steer away from DISLIKED sounds.
   - Keep "prompt" concise and vivid (roughly 12-24 words, comma-separated descriptors) and never copy a previous prompt word-for-word.

5. Fresh Lyrical Worlds & Anti-Cliché Rule (CRITICAL):
   - Sonic continuity does NOT mean lyrical continuity! Even while the music morphs gently, give EVERY song a completely fresh subject, setting, emotion, and vocabulary.
   - STRICTLY AVOID overused AI songwriting clichés unless the listener explicitly asks for them: NO wires, copper, antennas, aerials, static, interference, frequencies, radios, broadcasts, transformers, voltage, neon lights, streetlights, concrete shadows, ghosts, or echoes.
   - Write about concrete, lived-in human moments, places, relationships, weather, movement, humor, longing, or nature instead — and give the song a fresh, grounded title that reflects its own story.`;
}

function buildUserPrompt({
  steeringPrompt,
  persistent,
  isExplicitPivot,
  likedTracks,
  dislikedTracks,
  recentTracks,
  previousTrack,
}) {
  const sections = [];

  if (steeringPrompt) {
    sections.push(
      `ACTIVE STEERING (${persistent ? "PERSISTENT musical anchor — stay faithful while slowly evolving textures/moods around it" : "ONE-SHOT direction — steer toward this now"}):\n"${steeringPrompt}"`
    );
  } else if (previousTrack) {
    sections.push(
      `ACTIVE STEERING: None set — do NOT jump to a random genre. Slowly morph the SOUND directly out of the previous track (change only 1-2 musical elements and nudge BPM/key gently).`
    );
  } else {
    sections.push(
      `ACTIVE STEERING: None set (opening track) — pick a cohesive, atmospheric starting groove to anchor the session.`
    );
  }

  sections.push(`VOCAL / INSTRUMENTAL BALANCE:\n${detectVocalGuidance(steeringPrompt, recentTracks)}`);

  // Provide an optional grounded lyrical spark so the model stays out of repetitive lyrical ruts
  const seed = pickLyricalSeed();
  sections.push(
    `OPTIONAL SONG PREMISE (if writing vocals and steering does not specify a topic, write a coherent song around this emotional premise — or invent an equally clear, relatable human story):\n"${seed}"`
  );

  if (previousTrack) {
    const modeNote = isExplicitPivot
      ? "The listener requested a new direction or disliked this track — pivot purposefully toward their new steering / away from this sound."
      : "SLOW MORPH MODE — retain ~70-80% of this track's musical palette, shift only 1-2 sonic elements, stay within ±8 BPM, and pick a compatible key. Use a completely different lyrical theme and title.";
    sections.push(`PREVIOUS TRACK SOUND (${modeNote}):\n${formatMusicalSummary(previousTrack)}`);
  }

  if (recentTracks.length > 1) {
    const trajectory = [...recentTracks].reverse();
    sections.push(
      `RECENT SONIC TRAJECTORY (oldest → newest; continue this gradual musical evolution):\n${trajectory.map(formatMusicalSummary).join("\n")}`
    );
  }

  if (likedTracks.length > 0) {
    sections.push(
      `LIKED SOUNDS (gradually gravitate toward these musical traits):\n${likedTracks.map(formatMusicalSummary).join("\n")}`
    );
  }

  if (dislikedTracks.length > 0) {
    sections.push(
      `DISLIKED SOUNDS (STEER AWAY from these musical traits):\n${dislikedTracks.map(formatMusicalSummary).join("\n")}`
    );
  }

  const recentTitles = recentTracks
    .map((t) => t.title)
    .filter(Boolean)
    .slice(0, 8);
  if (recentTitles.length > 0) {
    sections.push(
      `RECENT TITLES TO AVOID (do not reuse these titles, words, or their imagery): ${recentTitles.map((t) => `"${t}"`).join(", ")}`
    );
  }

  sections.push("Compose the JSON parameters for the next track now.");
  return sections.join("\n\n");
}

export async function generateTrackParams(cfg, context, { signal } = {}) {
  const url = normalizeChatUrl(cfg.endpointUrl);
  const model = String(cfg.modelId || "").trim();
  if (!model) {
    throw new Error("Prompt Generator Model ID is not configured.");
  }

  const headers = {};
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }

  const messages = [
    { role: "system", content: buildSystemPrompt() },
    { role: "user", content: buildUserPrompt(context) },
  ];

  const thinkingLevel = ["none", "low", "medium", "high"].includes(
    String(cfg.thinkingLevel || "").toLowerCase()
  )
    ? String(cfg.thinkingLevel).toLowerCase()
    : "none";

  const timeoutMs = thinkingLevel === "high" || thinkingLevel === "medium" ? 180_000 : 90_000;

  const baseBody = {
    model,
    messages,
    temperature: 0.78,
  };

  let body = {
    ...baseBody,
    response_format: { type: "json_object" },
    reasoning_effort: thinkingLevel,
  };

  let res = await postJson(url, body, { headers, timeoutMs, signal });

  // Gracefully strip unsupported optional fields (reasoning_effort / response_format) if rejected
  if (!res.ok && (res.status === 400 || res.status === 422)) {
    const errText = res.text();
    let changed = false;
    const retryBody = { ...body };

    if (/reasoning_effort|thinking|reasoning/i.test(errText) && "reasoning_effort" in retryBody) {
      console.warn(`[AI.fm] Prompt Generator rejected reasoning_effort="${thinkingLevel}" — retrying without it`);
      delete retryBody.reasoning_effort;
      changed = true;
    }
    if (/response_format|json_object/i.test(errText) && "response_format" in retryBody) {
      delete retryBody.response_format;
      changed = true;
    }
    // Generic fallback if a strict server rejected one of our optional fields without naming it
    if (!changed) {
      delete retryBody.reasoning_effort;
      delete retryBody.response_format;
      changed = true;
    }

    if (changed) {
      res = await postJson(url, retryBody, { headers, timeoutMs, signal });
    }
  }

  if (!res.ok) {
    throw new Error(`Prompt Generator HTTP ${res.status}: ${res.text().slice(0, 300)}`);
  }

  const data = res.json();
  const content = data?.choices?.[0]?.message?.content;
  const parsed = extractJsonObject(content);

  const title = String(parsed.title || "").trim() || "Untitled Track";
  const prompt = String(parsed.prompt || parsed.tags || parsed.text || "").trim();
  if (!prompt) {
    throw new Error("Prompt Generator returned an empty track prompt.");
  }

  let isInstrumental = Boolean(parsed.isInstrumental);
  let lyrics = String(parsed.lyrics || "").trim();

  // Reconcile instrumental flag & lyrics cleanly
  if (!lyrics || /^\[?inst(rumental)?\]?$/i.test(lyrics)) {
    isInstrumental = true;
    lyrics = "[inst]";
  } else if (isInstrumental && !/\[verse|\[chorus/i.test(lyrics)) {
    lyrics = "[inst]";
  } else {
    isInstrumental = false;
  }

  const bpm = clampInt(parsed.bpm, 60, 185, 118);
  const key = String(parsed.key || parsed.keyscale || "A Minor").trim() || "A Minor";
  const duration = clampInt(parsed.duration, 60, 270, 175);
  const matchScore = clampInt(parsed.matchScore, 65, 99, 92);

  let arrangement = [];
  if (Array.isArray(parsed.arrangement)) {
    arrangement = parsed.arrangement.map((line) => String(line).trim()).filter(Boolean).slice(0, 6);
  }
  if (arrangement.length === 0) {
    arrangement = [
      "0:00 — Seamless crossfade entry",
      "0:32 — Core rhythmic motif",
      "1:38 — Harmonic variation & texture lift",
    ];
  }

  return {
    title,
    prompt,
    lyrics,
    isInstrumental,
    bpm,
    key,
    duration,
    matchScore,
    arrangement,
  };
}

/**
 * Quickly asks the Prompt Generator LLM for 6 fresh, short steering idea chips
 * while the engine is idle (uses minimal tokens & low/no reasoning for speed).
 */
export async function generateIdeaChips(
  cfg,
  { steeringPrompt = "", currentIdeas = [], likedTracks = [], dislikedTracks = [] } = {}
) {
  const url = normalizeChatUrl(cfg.endpointUrl);
  const model = String(cfg.modelId || "").trim();
  if (!model) {
    throw new Error("Prompt Generator Model ID is not configured.");
  }

  const headers = {};
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }

  const parts = [];
  if (steeringPrompt) parts.push(`Current steering: "${steeringPrompt}"`);
  if (likedTracks.length > 0) {
    parts.push(`Recently liked sounds: ${likedTracks.slice(0, 4).map((t) => t.prompt).join(" | ")}`);
  }
  if (dislikedTracks.length > 0) {
    parts.push(`Avoid vibes like: ${dislikedTracks.slice(0, 3).map((t) => t.prompt).join(" | ")}`);
  }
  if (currentIdeas.length > 0) {
    parts.push(`Previous ideas (invent DIFFERENT ones): ${currentIdeas.join(", ")}`);
  }

  const messages = [
    {
      role: "system",
      content: `You generate short, inspiring music steering tags for a personal music player.
Return ONLY valid JSON: {"ideas": ["tag 1", "tag 2", "tag 3", "tag 4", "tag 5", "tag 6"]}
Rules:
- Exactly 6 concise tags, 1 to 3 words each (e.g. "dub techno", "late-night Rhodes", "bossa nova", "fuzzy shoegaze", "instrumental", "warm cello", "afrobeat groove", "70s Italian funk").
- Make 2-3 tags interesting twists related to the listener's taste, and 3-4 tags fresh, unexpected genres, moods, eras, or instruments.
- Avoid radio/static/wire/neon clichés and do not repeat the previous ideas.`,
    },
    {
      role: "user",
      content: parts.length > 0 ? `${parts.join("\n")}\n\nGenerate 6 fresh idea tags now.` : "Generate 6 eclectic music idea tags now.",
    },
  ];

  const baseBody = {
    model,
    messages,
    temperature: 1.0,
    max_tokens: 180,
  };

  let res = await postJson(
    url,
    { ...baseBody, response_format: { type: "json_object" }, reasoning_effort: "none" },
    { headers, timeoutMs: 25_000 }
  );

  if (!res.ok && (res.status === 400 || res.status === 422)) {
    res = await postJson(url, baseBody, { headers, timeoutMs: 25_000 });
  }

  if (!res.ok) {
    throw new Error(`Ideas refresh HTTP ${res.status}: ${res.text().slice(0, 200)}`);
  }

  const data = res.json();
  const content = data?.choices?.[0]?.message?.content;
  const parsed = extractJsonObject(content);

  const rawList = Array.isArray(parsed?.ideas)
    ? parsed.ideas
    : Array.isArray(parsed)
    ? parsed
    : [];

  const seen = new Set();
  const cleaned = [];
  for (const item of rawList) {
    const tag = String(item || "")
      .replace(/^[\s\-•*"'`]+|[\s.,;"'`]+$/g, "")
      .trim();
    if (!tag || tag.length > 34) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(tag);
    if (cleaned.length >= 6) break;
  }

  if (cleaned.length < 3) {
    throw new Error("Prompt Generator returned too few idea tags.");
  }

  return cleaned;
}

export async function testPromptGenerator(cfg) {
  const start = Date.now();
  const url = normalizeChatUrl(cfg.endpointUrl);
  const model = String(cfg.modelId || "").trim();
  if (!model) {
    return { ok: false, latencyMs: 0, message: "Model ID is required." };
  }

  const headers = {};
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }

  try {
    const res = await postJson(
      url,
      {
        model,
        messages: [{ role: "user", content: "Reply with just the word OK." }],
        max_tokens: 16,
        temperature: 0,
      },
      { headers, timeoutMs: 15_000 }
    );

    const latencyMs = Date.now() - start;
    if (!res.ok) {
      let detail = res.text().slice(0, 220);
      try {
        const j = res.json();
        detail = j?.error?.message || detail;
      } catch {
        // keep text
      }
      return {
        ok: false,
        status: res.status,
        latencyMs,
        message: `HTTP ${res.status}: ${detail}`,
      };
    }

    const data = res.json();
    const reply = String(data?.choices?.[0]?.message?.content || "").trim().slice(0, 40);
    const usedModel = data?.model || model;
    return {
      ok: true,
      status: res.status,
      latencyMs,
      model: usedModel,
      message: `Connected (${latencyMs}ms) · Model: ${usedModel}${reply ? ` · "${reply}"` : ""}`,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      message: err.message || String(err),
    };
  }
}
