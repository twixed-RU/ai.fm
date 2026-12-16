import { generateTrackParams, generateIdeaChips } from "./promptGenerator.js";
import { synthesizeTrack } from "./acestepClient.js";

export class RadioEngine {
  constructor(store, { onClientsChanged } = {}) {
    this.store = store;
    this.sseClients = new Set();
    this.onClientsChanged = onClientsChanged || null;

    // Restore current and queued track from persisted history if available
    const tracks = this.store.getTracks();
    const queued = tracks.find((t) => t.status === "queued");
    const lastPlayed = tracks
      .filter((t) => t.status === "played")
      .sort((a, b) => (b.playedAt || b.createdAt) - (a.playedAt || a.createdAt))[0];

    this.currentTrackId = lastPlayed ? lastPlayed.id : null;
    this.nextTrackId = queued ? queued.id : null;

    this.status = this.nextTrackId ? "ready" : "idle";
    this.statusDetail = this.nextTrackId
      ? "Next track buffered & ready"
      : "Ready to stream";
    this.lastError = null;
    this.activeJob = null;
    this._jobSeq = 0;
    this.refreshingIdeas = false;
    this._lastIdeasRefreshAt = 0;
    this._tracksSinceIdeasRefresh = 0;
    this._idleIdeasTimer = null;

    // Heartbeat to keep SSE connections alive across proxies
    this._heartbeat = setInterval(() => {
      for (const res of this.sseClients) {
        try {
          res.write(": ping\n\n");
        } catch {
          this.sseClients.delete(res);
        }
      }
    }, 20_000);
    this._heartbeat.unref?.();
  }

  close() {
    clearInterval(this._heartbeat);
    if (this._idleIdeasTimer) {
      clearTimeout(this._idleIdeasTimer);
      this._idleIdeasTimer = null;
    }
    if (this.activeJob) {
      this.activeJob.controller.abort();
      this.activeJob = null;
    }
    for (const res of this.sseClients) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    this.sseClients.clear();
  }

  addSseClient(res) {
    this.sseClients.add(res);
    this._sendEvent(res, "state", this.getSnapshot());
    this.onClientsChanged?.(this.sseClients.size);
  }

  removeSseClient(res) {
    if (this.sseClients.delete(res)) {
      this.onClientsChanged?.(this.sseClients.size);
    }
  }

  _sendEvent(res, eventName, payload) {
    try {
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
    } catch {
      this.sseClients.delete(res);
    }
  }

  broadcast() {
    const snapshot = this.getSnapshot();
    for (const res of this.sseClients) {
      this._sendEvent(res, "state", snapshot);
    }
  }

  getRadioState() {
    return {
      status: this.status,
      statusDetail: this.statusDetail,
      lastError: this.lastError,
      currentTrackId: this.currentTrackId,
      nextTrackId: this.nextTrackId,
      refreshingIdeas: this.refreshingIdeas,
      generating: this.activeJob
        ? {
            stage: this.activeJob.stage,
            startedAt: this.activeJob.startedAt,
            previewTitle: this.activeJob.previewTitle,
            previewPrompt: this.activeJob.previewPrompt,
            previewBpm: this.activeJob.previewBpm,
            previewKey: this.activeJob.previewKey,
            previewDuration: this.activeJob.previewDuration,
            steeringPrompt: this.activeJob.steeringPrompt,
          }
        : null,
    };
  }

  getSnapshot() {
    return {
      config: this.store.getConfig(),
      radio: this.getRadioState(),
      tracks: this.store.getTracks(),
    };
  }

  _cancelActiveJob() {
    if (this.activeJob) {
      this.activeJob.controller.abort();
      this.activeJob = null;
    }
  }

  _discardQueuedTrack() {
    if (this.nextTrackId) {
      const id = this.nextTrackId;
      this.nextTrackId = null;
      this.store.deleteTrack(id);
    }
  }

  /**
   * Ensures a next track is buffered in the background.
   * When forceRegenerate is true, aborts any in-flight job and discards any stale unplayed buffer track.
   */
  ensureNextTrack({ forceRegenerate = false } = {}) {
    if (forceRegenerate) {
      this._cancelActiveJob();
      this._discardQueuedTrack();
    }

    if (this.nextTrackId && this.store.getTrack(this.nextTrackId)) {
      this.status = "ready";
      this.statusDetail = "Next track buffered & ready";
      this.broadcast();
      return Promise.resolve(this.store.getTrack(this.nextTrackId));
    }

    if (this.activeJob) {
      return this.activeJob.promise;
    }

    const jobId = ++this._jobSeq;
    const controller = new AbortController();
    const cfg = this.store.getConfig();
    const steeringPrompt = cfg.steering.prompt || "";
    const persistent = Boolean(cfg.steering.persistent);

    const job = {
      id: jobId,
      controller,
      stage: "prompt",
      startedAt: Date.now(),
      previewTitle: null,
      previewPrompt: null,
      previewBpm: null,
      previewKey: null,
      previewDuration: null,
      steeringPrompt,
      promise: null,
    };

    this.activeJob = job;
    this.status = "generating_prompt";
    this.statusDetail = "Generating next track parameters...";
    this.lastError = null;
    this.broadcast();

    const run = async () => {
      try {
        const previousTrack = this.currentTrackId ? this.store.getTrack(this.currentTrackId) : null;
        const likedTracks = this.store.getLikedTracks(8);
        const dislikedTracks = this.store.getDislikedTracks(8);
        const recentTracks = this.store.getRecentPlayedTracks(6);

        const prevSteer = (previousTrack?.steeringPrompt || "").trim().toLowerCase();
        const currSteer = steeringPrompt.trim().toLowerCase();
        const steeringChanged = Boolean(currSteer && prevSteer && currSteer !== prevSteer && prevSteer !== "organic stream flow");
        const isExplicitPivot = Boolean(
          steeringChanged || previousTrack?.rating === "disliked"
        );

        const params = await generateTrackParams(
          cfg.promptGenerator,
          {
            steeringPrompt,
            persistent,
            allowInstrumental: cfg.steering.allowInstrumental !== false,
            isExplicitPivot,
            lyricSeeds: cfg.lyricSeeds,
            likedTracks,
            dislikedTracks,
            recentTracks,
            previousTrack,
          },
          { signal: controller.signal }
        );

        if (this.activeJob?.id !== jobId || controller.signal.aborted) {
          return null;
        }

        // If one-shot steering (persistent === false), clear steering once consumed
        if (!persistent && steeringPrompt) {
          this.store.updateSteering({ prompt: "" });
        }

        job.stage = "audio";
        job.previewTitle = params.title;
        job.previewPrompt = params.prompt;
        job.previewBpm = params.bpm;
        job.previewKey = params.key;
        job.previewDuration = params.duration;

        this.status = "generating_audio";
        this.statusDetail = `Synthesizing "${params.title}" with ACE-Step...`;
        this.broadcast();

        const synth = await synthesizeTrack(cfg.acestep, params, { signal: controller.signal });

        if (this.activeJob?.id !== jobId || controller.signal.aborted) {
          return null;
        }

        const id = this.store.generateId();
        const saved = this.store.saveAudioFile(id, synth.audioBuffer, synth.ext);
        console.log(
          `[AI.fm] Generated "${params.title}" -> actual=${saved.parsedDuration ?? "?"}s (target=${params.duration}s)`
        );

        const track = this.store.addTrack({
          id,
          title: params.title,
          prompt: params.prompt,
          lyrics: params.lyrics,
          isInstrumental: params.isInstrumental,
          bpm: params.bpm,
          key: params.key,
          duration: saved.parsedDuration || params.duration,
          plannedDuration: params.duration,
          matchScore: params.matchScore,
          arrangement: params.arrangement,
          steeringPrompt: steeringPrompt || "Organic stream flow",
          modelId: cfg.acestep.modelId,
          clipId: synth.clipId,
          audioFile: saved.fileName,
          status: "queued",
          rating: null,
          createdAt: Date.now(),
          playedAt: null,
        });

        this.nextTrackId = track.id;
        this.activeJob = null;
        this.status = "ready";
        this.statusDetail = `Up next: ${track.title}`;
        this.lastError = null;
        this.broadcast();
        this._maybeScheduleIdleIdeasRefresh();
        return track;
      } catch (err) {
        if (this.activeJob?.id !== jobId || controller.signal.aborted) {
          return null;
        }
        this.activeJob = null;
        this.status = "error";
        this.lastError = err.message || String(err);
        this.statusDetail = `Generation failed: ${this.lastError}`;
        this.broadcast();
        throw err;
      }
    };

    job.promise = run();
    // Prevent unhandled rejection when running purely in background
    job.promise.catch(() => {});
    return job.promise;
  }

  _promoteQueuedTrack() {
    if (!this.nextTrackId) return null;
    const queued = this.store.getTrack(this.nextTrackId);
    if (!queued) {
      this.nextTrackId = null;
      return null;
    }
    const promoted = this.store.updateTrack(queued.id, {
      status: "played",
      playedAt: Date.now(),
    });
    this.currentTrackId = promoted.id;
    this.nextTrackId = null;
    this.broadcast();
    return promoted;
  }

  /**
   * Starts or resumes the continuous radio stream.
   * Ensures a track is playing AND triggers background pre-generation for the following track.
   */
  async startStream() {
    let current = this.currentTrackId ? this.store.getTrack(this.currentTrackId) : null;

    if (!current) {
      if (!this.nextTrackId) {
        const created = await this.ensureNextTrack();
        if (!created) {
          throw new Error(this.lastError || "Could not generate initial track.");
        }
      }
      current = this._promoteQueuedTrack();
    }

    // Immediately pre-generate the next track in the background
    this.ensureNextTrack();
    return current;
  }

  /**
   * Advances playback to the next track in chronological order:
   * - If the user is playing an older track from history, steps forward to the next newer track
   *   (without consuming the buffered UP NEXT track yet).
   * - If already at the newest played track (live head), promotes the buffered UP NEXT track
   *   and immediately kicks off lookahead generation for the following track.
   */
  async advanceToNext() {
    if (this.currentTrackId) {
      const playedNewestFirst = this.store
        .getTracks()
        .filter((t) => t.status === "played")
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      const idx = playedNewestFirst.findIndex((t) => t.id === this.currentTrackId);
      if (idx > 0) {
        const nextHistorical = playedNewestFirst[idx - 1];
        this.currentTrackId = nextHistorical.id;
        this.broadcast();
        this.ensureNextTrack();
        return nextHistorical;
      }
    }

    if (!this.nextTrackId) {
      const created = await this.ensureNextTrack();
      if (!created) {
        throw new Error(this.lastError || "Could not generate next track.");
      }
    }

    const promoted = this._promoteQueuedTrack();
    // Kick off lookahead generation for the following track
    this.ensureNextTrack();
    return promoted;
  }

  /**
   * Selects a specific track (either from history or the currently queued track) to play now.
   */
  playTrack(trackId) {
    const track = this.store.getTrack(trackId);
    if (!track) return null;

    if (track.id === this.nextTrackId) {
      const promoted = this._promoteQueuedTrack();
      this.ensureNextTrack();
      return promoted;
    }

    this.currentTrackId = track.id;
    if (track.status !== "played") {
      this.store.updateTrack(track.id, { status: "played", playedAt: Date.now() });
    }
    this.broadcast();

    // Ensure there's always a next track buffered ready for when this finishes
    this.ensureNextTrack();
    return this.store.getTrack(track.id);
  }

  /**
   * Updates steering prompt & immediately regenerates the next track in the buffer.
   */
  queueNext({ prompt, persistent }) {
    this.store.updateSteering({
      prompt: typeof prompt === "string" ? prompt : undefined,
      persistent: typeof persistent === "boolean" ? persistent : undefined,
    });
    this.broadcast();
    this.ensureNextTrack({ forceRegenerate: true });
    return this.getSnapshot();
  }

  /**
   * Updates a track's rating ('liked' | 'disliked' | null).
   * Disliking the currently playing track automatically refreshes the buffered next track
   * so it steers away immediately.
   */
  rateTrack(trackId, rating) {
    const normalized = rating === "liked" || rating === "disliked" ? rating : null;
    const updated = this.store.updateTrack(trackId, { rating: normalized });
    if (!updated) return null;

    this.broadcast();

    if (normalized === "disliked" && trackId === this.currentTrackId) {
      this.ensureNextTrack({ forceRegenerate: true });
    }
    return updated;
  }

  _maybeScheduleIdleIdeasRefresh() {
    const cfg = this.store.getConfig();
    if (!cfg.promptGenerator?.autoRefreshIdeas) return;

    this._tracksSinceIdeasRefresh++;
    const elapsed = Date.now() - this._lastIdeasRefreshAt;
    // Refresh after the first completed buffer of a session, then every 2 tracks (min 60s apart)
    const shouldRefresh =
      this._lastIdeasRefreshAt === 0 || (this._tracksSinceIdeasRefresh >= 2 && elapsed >= 60_000);
    if (!shouldRefresh) return;

    if (this._idleIdeasTimer) clearTimeout(this._idleIdeasTimer);
    this._idleIdeasTimer = setTimeout(() => {
      this._idleIdeasTimer = null;
      if (!this.activeJob && !this.refreshingIdeas) {
        this.refreshIdeas({ manual: false }).catch(() => {});
      }
    }, 1500);
    this._idleIdeasTimer.unref?.();
  }

  async refreshIdeas({ manual = false } = {}) {
    if (this.refreshingIdeas) return this.store.getConfig().steering.ideas;
    const cfg = this.store.getConfig();
    if (!manual && (!cfg.promptGenerator?.autoRefreshIdeas || this.activeJob)) {
      return cfg.steering.ideas;
    }

    this.refreshingIdeas = true;
    this.broadcast();

    try {
      const ideas = await generateIdeaChips(cfg.promptGenerator, {
        steeringPrompt: cfg.steering.prompt || "",
        currentIdeas: cfg.steering.ideas || [],
        allowInstrumental: cfg.steering.allowInstrumental !== false,
        likedTracks: this.store.getLikedTracks(4),
        dislikedTracks: this.store.getDislikedTracks(3),
      });
      this.store.updateSteering({ ideas });
      this._lastIdeasRefreshAt = Date.now();
      this._tracksSinceIdeasRefresh = 0;
      return ideas;
    } catch (err) {
      if (manual) throw err;
      console.warn(`[AI.fm] Idle ideas refresh skipped: ${err.message}`);
      return cfg.steering.ideas;
    } finally {
      this.refreshingIdeas = false;
      this.broadcast();
    }
  }

  deleteTrack(trackId) {
    const ok = this.store.deleteTrack(trackId);
    if (!ok) return false;
    if (this.currentTrackId === trackId) {
      const nextFallback = this.store.getRecentPlayedTracks(1)[0];
      this.currentTrackId = nextFallback ? nextFallback.id : null;
    }
    if (this.nextTrackId === trackId) {
      this.nextTrackId = null;
      this.status = "idle";
      this.statusDetail = "Ready to stream";
    }
    this.broadcast();
    return true;
  }
}
