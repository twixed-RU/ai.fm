import { postJson } from "./httpClient.js";

// Cache which optional request-body tier works per (url + model) so strict APIs don't retry every call
const promptPayloadTierCache = new Map();

const RHYME_STYLES = [
  "ABAB alternating rhymes in verses, with a catchy ABCB or ABAB chorus",
  "ABCB (only lines 2 and 4 rhyme in each stanza — conversational, natural, not sing-songy)",
  "ABAB alternating rhymes using mostly subtle slant rhymes and assonance rather than obvious exact rhymes",
  "ABCB verses with a punchier ABAB chorus",
  "mixed internal rhymes paired with loose ABCB end rhymes (modern indie/alternative feel)",
  "AABB in the chorus for punch, but ABAB or ABCB in the verses so it never feels like a nursery rhyme",
];

let lastRhymeStyleIdx = -1;

function pickRhymeStyle() {
  let idx = Math.floor(Math.random() * RHYME_STYLES.length);
  if (idx === lastRhymeStyleIdx) {
    idx = (idx + 1) % RHYME_STYLES.length;
  }
  lastRhymeStyleIdx = idx;
  return RHYME_STYLES[idx];
}

const STRUCTURE_IDEAS = [
  "Chorus-first hook: open straight with [Chorus] or [Hook], then [Verse] → [Chorus] → an instrument-matched solo (e.g. [Guitar Solo] or [Synth Solo]) → final [Chorus] → [Outro]",
  "Tension & release with solo: [Intro] → [Verse] → [Pre-Chorus] → [Chorus] → [Verse] → [Pre-Chorus] → [Chorus] → [Guitar Solo] (or genre-fitting solo/interlude) → final [Chorus] → [Fade Out]",
  "Electronic / groove arc: [Intro] → [Verse] → [Build] → [Drop] (or [Chorus]) → [Breakdown] → [Verse] → [Build] → [Drop] → [Outro]",
  "Post-punk / driving groove: [Intro] → [Verse] → [Chorus] → [Instrumental Break] → [Verse] → [Chorus] → [Post-Chorus] → [Outro]",
  "Storytelling ballad: [Intro] → [Verse] → [Verse] → [Interlude] (e.g. [Piano Interlude] or [Acoustic Guitar Interlude]) → [Bridge] → [Chorus] → [Fade Out]",
  "Dynamic slow-burn: [Intro] → [Verse] → [Pre-Chorus] → [Chorus] → [Instrumental] → [Bridge] → [Post-Chorus] → [Final Chord]",
  "Compact & punchy: [Intro] → [Verse] → [Chorus] → [Post-Chorus] → [Verse] → [Solo / Drum Break] → [Chorus] → [Outro]",
  "Hypnotic refrain-driven: [Intro] → [Verse] → [Refrain] → [Interlude] → [Verse] → [Refrain] → [Build] → [Chorus] → [Fade Out]",
];

let lastStructureIdx = -1;

function pickStructureIdea() {
  let idx = Math.floor(Math.random() * STRUCTURE_IDEAS.length);
  if (idx === lastStructureIdx) {
    idx = (idx + 1) % STRUCTURE_IDEAS.length;
  }
  lastStructureIdx = idx;
  return STRUCTURE_IDEAS[idx];
}
const recentUsedSeeds = [];

function pickLyricSeed(seeds) {
  const list = Array.isArray(seeds) ? seeds.map((s) => String(s).trim()).filter(Boolean) : [];
  if (list.length === 0) return null;
  const fresh = list.filter((s) => !recentUsedSeeds.includes(s));
  const pool = fresh.length > 0 ? fresh : list;
  const chosen = pool[Math.floor(Math.random() * pool.length)];
  recentUsedSeeds.push(chosen);
  if (recentUsedSeeds.length > Math.min(12, Math.max(1, list.length - 1))) {
    recentUsedSeeds.shift();
  }
  return chosen;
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

function detectVocalGuidance(steeringPrompt, recentTracks, allowInstrumental = true) {
  if (!allowInstrumental) {
    return 'STRICT VOCALS ONLY (instrumental-only tracks are DISABLED by the listener): You MUST set "isInstrumental": false and write complete, singable structured lyrics (you may still include short instrumental breaks or solos like [Guitar Solo] or [Interlude] INSIDE the vocal song). NEVER output only "[inst]", NEVER set isInstrumental to true, and NEVER include "instrumental" or "no vocals" in the prompt.';
  }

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

function buildSystemPrompt(thinkingLevel = "none") {
  let thinkingGuidance = "";
  if (thinkingLevel === "none") {
    thinkingGuidance =
      "\n\n6. Speed: Do not deliberate or draft alternatives — output the final JSON object immediately.";
  } else if (thinkingLevel === "low") {
    thinkingGuidance =
      "\n\n6. Concise Thinking: Keep any internal reasoning very brief (at most a few short sentences — under ~120 words). Trust your first natural instinct and output the JSON immediately without auditing meter or rewriting multiple drafts.";
  } else if (thinkingLevel === "medium") {
    thinkingGuidance =
      "\n\n6. Focused Thinking: Keep any internal reasoning concise and focused — plan once and output the JSON without looping through multiple full lyric rewrites.";
  }

  return `You are a music producer and songwriter crafting the next track in a continuous, cohesive listening set for ACE-Step 1.5.

Rules:
1. Return ONLY a valid JSON object matching this exact schema:
{
  "title": "Evocative, grounded 2-4 word song title matching the genre/language",
  "prompt": "Rich comma-separated ACE-Step style caption: genre, subgenre, key instruments, rhythm/bass character, production texture, mood, tempo feel, vocal character (or instrumental)",
  "lyrics": "Full ACE-Step 1.5 arrangement & lyrics using bracket section tags on their own lines (e.g. [Intro], [Verse], [Pre-Chorus], [Chorus], [Post-Chorus], [Bridge], [Guitar Solo], [Synth Solo], [Interlude], [Instrumental Break], [Build], [Drop], [Breakdown], [Outro], [Fade Out]), OR '[inst]' for instrumental-only tracks",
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
   - If vocal: set "isInstrumental": false, and write genuine, coherent, singable lyrics (typically 14-28 sung lines across varied sections). Match the language/culture of the steering prompt when natural.
   - ONE CLEAR STORY: Commit to a single clear emotional situation and point of view (who is speaking, to whom, and what they actually feel). Every line must logically connect to the line before it — NEVER stack disconnected images or random object descriptions.
   - VARIED SONG ARCHITECTURE (ACE-Step 1.5 Tags):
     * Do NOT default to the same V-C-V-B-C-O template every song! Feel free to vary section order, repetition, and dynamics to match the genre and mood (using the optional structure idea in the user message as loose inspiration, or inventing your own).
     * Available vocal section tags (each on its own line): [Intro], [Verse], [Pre-Chorus], [Chorus], [Post-Chorus], [Hook], [Refrain], [Bridge], [Outro].
     * Available instrumental/break tags (standalone on their own line with no lyrics underneath — match the instrument to the song!): [Instrumental], [Instrumental Break], [Interlude], [Guitar Solo], [Synth Solo], [Saxophone Solo], [Piano Solo], [Bass Solo], [Drum Break], [Build], [Drop], [Breakdown], [Fade Out], [Final Chord].
     * Optional vocal texture: use (parentheses) sparingly for backing vocals or call-and-response harmonies, and occasional simple delivery cues like [Whispered], [Falsetto], [Spoken Word], or [Harmonies]. Keep bracket tags concise and never stack multiple complex tags on the same line.
     * Keep sung lines crisp and rhythmic (~6-10 syllables per line) so vocal phrasing locks onto the beat; repeat the main [Chorus] or [Hook] when appropriate so the song feels catchy.
   - RHYME & MUSICALITY (IMPORTANT): Follow the suggested rhyme style in the user message using genuine phonetic rhymes or clever slant rhymes/assonance matching real ending sounds in the song's language. Avoid predictable Hallmark/nursery-rhyme pairs (like heart/apart, night/light, day/way, rain/pain, fire/desire) — favor fresh, natural, surprising endings with short rhythmic lines.
   - CLEAN LANGUAGE: Keep the lyrics strictly in one clean, natural language (never slip English/Latin words or code-style tokens into non-English lyrics).

4. Gradual Sonic Morphing (MUSIC ONLY):
   - Treat the sound like a continuous DJ set that evolves slowly over 10+ tracks rather than jumping randomly between unrelated genres.
   - NORMAL FLOW: Preserve ~70-80% of the previous track's SONIC DNA (groove feel, bass texture, mood, or core instrumentation) and mutate only 1-2 musical elements per track.
   - TEMPO & KEY CONTINUITY: When continuing the flow, keep "bpm" within roughly ±8 BPM of the previous track (or half/double time) and choose a harmonically compatible key (same key, relative major/minor, or adjacent on the Circle of Fifths).
   - EXPLICIT PIVOT: Only make a larger stylistic jump when the listener explicitly changed the steering prompt to a new direction or disliked the previous track.
   - Lean into sonic traits from LIKED sounds and steer away from DISLIKED sounds.
   - Keep "prompt" concise and vivid (roughly 12-24 words, comma-separated descriptors) and never copy a previous prompt word-for-word.

5. Fresh Lyrical Worlds & Anti-Cliché Rule (CRITICAL):
   - If the listener's ACTIVE STEERING mentions a topic, story, theme, mood, or language, follow it faithfully for the lyrics and title (ignoring any optional theme seed)!
   - Otherwise, invent a completely fresh, organic subject and setting that fits the genre and mood of the track — sonic continuity does NOT mean lyrical continuity.
   - STRICTLY AVOID overused AI songwriting clichés unless the listener explicitly asks for them: NO wires, copper, antennas, aerials, static, interference, frequencies, radios, broadcasts, transformers, voltage, neon lights, streetlights, concrete shadows, ghosts, or echoes.${thinkingGuidance}`;
}

function buildUserPrompt({
  steeringPrompt,
  persistent,
  allowInstrumental = true,
  isExplicitPivot,
  lyricSeeds,
  likedTracks,
  dislikedTracks,
  recentTracks,
  previousTrack,
}) {
  const sections = [];

  if (steeringPrompt) {
    sections.push(
      `ACTIVE STEERING (${persistent ? "PERSISTENT direction for musical style and/or lyrical topic — stay faithful while evolving textures/angles around it" : "ONE-SHOT direction for musical style and/or lyrical topic — steer toward this now"}):\n"${steeringPrompt}"`
    );
  } else if (previousTrack) {
    sections.push(
      `ACTIVE STEERING: None set — do NOT jump to a random genre. Slowly morph the SOUND directly out of the previous track (change only 1-2 musical elements and nudge BPM/key gently), while choosing a fresh lyrical theme organically.`
    );
  } else {
    sections.push(
      `ACTIVE STEERING: None set (opening track) — pick a cohesive, atmospheric starting groove to anchor the session.`
    );
  }

  sections.push(`VOCAL / INSTRUMENTAL BALANCE:\n${detectVocalGuidance(steeringPrompt, recentTracks, allowInstrumental)}`);
  sections.push(`SUGGESTED SONG STRUCTURE (adapt freely to fit the genre, or invent a different arrangement): ${pickStructureIdea()}.`);
  sections.push(`RHYME APPROACH (if writing vocals): ${pickRhymeStyle()}.`);

  if (lyricSeeds?.enabled && Array.isArray(lyricSeeds.seeds) && lyricSeeds.seeds.length > 0) {
    const seed = pickLyricSeed(lyricSeeds.seeds);
    if (seed) {
      sections.push(
        `OPTIONAL LYRIC THEME SEED (if writing vocals and ACTIVE STEERING does not specify a lyrical topic, build the song's story around this theme):\n"${seed}"`
      );
    }
  }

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

function buildThinkingFields(thinkingLevel) {
  const enableThinking = thinkingLevel !== "none";
  return {
    reasoning_effort: thinkingLevel,
    think: enableThinking,
    chat_template_kwargs: { enable_thinking: enableThinking },
  };
}

/**
 * Posts a chat completion with progressive fallback across OpenAI / Ollama / llama.cpp / vLLM
 * optional parameters (`chat_template_kwargs`, `think`, `reasoning_effort`, `response_format`).
 */
async function postChatWithFallback(url, model, baseBody, thinkingLevel, { headers, timeoutMs, signal }) {
  const cacheKey = `${url}::${model}::${thinkingLevel}`;
  const thinkingAll = buildThinkingFields(thinkingLevel);

  const tiers = [
    {
      name: "full-compat",
      body: { ...baseBody, response_format: { type: "json_object" }, ...thinkingAll },
    },
    {
      name: "openai-reasoning",
      body: { ...baseBody, response_format: { type: "json_object" }, reasoning_effort: thinkingLevel },
    },
    {
      name: "json-only",
      body: { ...baseBody, response_format: { type: "json_object" } },
    },
    {
      name: "plain",
      body: baseBody,
    },
  ];

  const cachedTier = promptPayloadTierCache.get(cacheKey);
  const ordered = cachedTier
    ? [...tiers.filter((t) => t.name === cachedTier), ...tiers.filter((t) => t.name !== cachedTier)]
    : tiers;

  let res = null;
  for (const tier of ordered) {
    res = await postJson(url, tier.body, { headers, timeoutMs, signal });
    if (res.ok) {
      promptPayloadTierCache.set(cacheKey, tier.name);
      return res;
    }
    if (res.status !== 400 && res.status !== 422) {
      return res;
    }
  }
  return res;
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

  const thinkingLevel = ["none", "low", "medium", "high"].includes(
    String(cfg.thinkingLevel || "").toLowerCase()
  )
    ? String(cfg.thinkingLevel).toLowerCase()
    : "none";

  let userContent = buildUserPrompt(context);
  // Qwen3/4 chat templates also honor `/no_think` when thinking is disabled
  if (thinkingLevel === "none" && /qwen/i.test(model)) {
    userContent = `${userContent}\n/no_think`;
  }

  const messages = [
    { role: "system", content: buildSystemPrompt(thinkingLevel) },
    { role: "user", content: userContent },
  ];

  const timeoutMs =
    thinkingLevel === "high" || thinkingLevel === "medium"
      ? 300_000
      : thinkingLevel === "low"
      ? 180_000
      : 90_000;

  const startMs = Date.now();
  const baseBody = {
    model,
    messages,
    temperature: 0.78,
  };

  const res = await postChatWithFallback(url, model, baseBody, thinkingLevel, {
    headers,
    timeoutMs,
    signal,
  });

  if (!res.ok) {
    throw new Error(`Prompt Generator HTTP ${res.status}: ${res.text().slice(0, 300)}`);
  }

  const data = res.json();
  const elapsedSec = ((Date.now() - startMs) / 1000).toFixed(1);
  const compTokens = data?.usage?.completion_tokens;
  const reasonTokens = data?.usage?.completion_tokens_details?.reasoning_tokens;
  const content = data?.choices?.[0]?.message?.content;
  const parsed = extractJsonObject(content);

  const title = String(parsed.title || "").trim() || "Untitled Track";
  console.log(
    `[AI.fm] Prompt "${title}" generated in ${elapsedSec}s (thinking=${thinkingLevel}${compTokens ? `, out_tokens=${compTokens}` : ""}${reasonTokens ? `, reasoning=${reasonTokens}` : ""})`
  );
  let prompt = String(parsed.prompt || parsed.tags || parsed.text || "").trim();
  if (!prompt) {
    throw new Error("Prompt Generator returned an empty track prompt.");
  }

  const allowInstrumental = context.allowInstrumental !== false;
  let isInstrumental = Boolean(parsed.isInstrumental);
  let lyrics = String(parsed.lyrics || "").trim();

  // Reconcile instrumental flag & lyrics cleanly (supports any vocal section tags like [Hook], [Refrain], etc.)
  const sungText = lyrics.replace(/\[[^\]]*\]/g, "").trim();
  if (!lyrics || /^\[?inst(rumental)?\]?$/i.test(lyrics) || (!sungText && isInstrumental)) {
    isInstrumental = true;
    lyrics = lyrics && /^\[/.test(lyrics) ? lyrics : "[inst]";
  } else if (!sungText) {
    isInstrumental = true;
    lyrics = "[inst]";
  } else {
    isInstrumental = false;
  }

  if (!allowInstrumental) {
    isInstrumental = false;
    prompt = prompt
      .replace(/\b(strictly\s+)?instrumental\b,?\s*/gi, "")
      .replace(/\bno vocals?\b,?\s*/gi, "")
      .replace(/,\s*,+/g, ",")
      .replace(/^,\s*|,\s*$/g, "")
      .trim();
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
  { steeringPrompt = "", currentIdeas = [], allowInstrumental = true, likedTracks = [], dislikedTracks = [] } = {}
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

  let ideasUserPrompt =
    parts.length > 0
      ? `${parts.join("\n")}\n\nGenerate 6 fresh idea tags now.`
      : "Generate 6 eclectic music idea tags now.";
  if (/qwen/i.test(model)) {
    ideasUserPrompt = `${ideasUserPrompt}\n/no_think`;
  }

  const messages = [
    {
      role: "system",
      content: `You generate short, inspiring music steering tags for a personal music player.
Return ONLY valid JSON: {"ideas": ["tag 1", "tag 2", "tag 3", "tag 4", "tag 5", "tag 6"]}
Rules:
- Exactly 6 concise tags, 1 to 3 words each (e.g. "dub techno", "late-night Rhodes", "bossa nova", "fuzzy shoegaze", "instrumental", "warm cello", "afrobeat groove", "70s Italian funk").
- Make 2-3 tags interesting twists related to the listener's taste, and 3-4 tags fresh, unexpected genres, moods, eras, or instruments.
- Avoid radio/static/wire/neon clichés and do not repeat the previous ideas.${
        allowInstrumental ? "" : "\n- Do NOT include 'instrumental' or 'no vocals' tags (listener wants vocal songs only)."
      }`,
    },
    {
      role: "user",
      content: ideasUserPrompt,
    },
  ];

  const baseBody = {
    model,
    messages,
    temperature: 1.0,
    max_tokens: 180,
  };

  const res = await postChatWithFallback(url, model, baseBody, "none", {
    headers,
    timeoutMs: 25_000,
  });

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
