/**
 * PROJECT IGNITION — Hybrid Real-Sample & Multi-Harmonic Engine Audio Manager
 * Plays real local CC-BY-3.0 vehicle engine recordings (start/idle/rev MP3s)
 * modulated in real time via Web Audio playbackRate, filter sweeps, and per-vehicle
 * harmonic synthesis — with synchronous Android/iOS gesture unlocking, continuous
 * hold-to-rev physics, non-overlapping session management, and clean node teardown.
 */

import { sharedAssetCache } from './asset-cache.js';

const STORAGE_VOLUME_KEY = 'ignition_audio_volume';
const STORAGE_MUTED_KEY = 'ignition_audio_muted';

export class AudioManager {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.compressor = null;
    this.noiseBuffer = null;

    const rawVol = localStorage.getItem(STORAGE_VOLUME_KEY);
    const savedVol = rawVol !== null ? Number(rawVol) : NaN;
    this.volume = Number.isFinite(savedVol) && savedVol >= 0 && savedVol <= 1 ? savedVol : 0.78;
    this.muted = localStorage.getItem(STORAGE_MUTED_KEY) === 'true';

    this.bufferCache = new Map(); // url -> AudioBuffer
    this.pendingFetches = new Map(); // url -> Promise<AudioBuffer|null>

    this.engineSession = null;
    this.isHoldingRev = false;
    this.revRatio = 0; // 0 = idle, 1 = redline
    this.peakRevRatio = 0;
    this.revRafId = 0;
    this.lastFrameMs = 0;
    this.limiterPhase = 0;
    this.burbleCooldownMs = 0;
    this.onRpmChange = null;
  }

  /**
   * Synchronous gesture unlock for Android Chrome / iOS Safari / desktop browsers.
   * Call directly inside pointerdown/click handlers before any async boundary.
   */
  unlockFromGesture() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();

      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -14;
      this.compressor.knee.value = 16;
      this.compressor.ratio.value = 4;
      this.compressor.attack.value = 0.004;
      this.compressor.release.value = 0.14;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.volume;

      this.compressor.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);
      this.noiseBuffer = this._createNoiseBuffer(this.ctx);
    }

    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }

    // Play a 1-sample silent buffer to unlock hardware audio output on mobile WebKit/Android
    try {
      const silentBuf = this.ctx.createBuffer(1, 1, 22050);
      const silentSrc = this.ctx.createBufferSource();
      silentSrc.buffer = silentBuf;
      silentSrc.connect(this.masterGain);
      silentSrc.start(0);
    } catch {
      // Ignore if context is closing
    }

    return this.ctx;
  }

  async _ensureContextReady() {
    const ctx = this.unlockFromGesture();
    if (!ctx) return null;
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        return null;
      }
    }
    return ctx;
  }

  _createNoiseBuffer(ctx) {
    const length = ctx.sampleRate * 2;
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let lastOut = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      data[i] = (lastOut + 0.08 * white) / 1.08;
      lastOut = data[i];
      data[i] *= 2.8;
    }
    return buffer;
  }

  async preloadVehicleAudio(audioManifest) {
    if (!audioManifest?.files) return;
    const version = audioManifest.version || 'audio-v1';
    const urls = Object.values(audioManifest.files).filter(Boolean);
    await Promise.all(urls.map((url) => this._fetchAndDecode(url, version)));
  }

  async _fetchAndDecode(url, version = 'audio-v1') {
    if (!url) return null;
    if (this.bufferCache.has(url)) return this.bufferCache.get(url);
    if (this.pendingFetches.has(url)) return this.pendingFetches.get(url);

    const task = (async () => {
      try {
        // Resolve from persistent IndexedDB audio store first, or download + persist
        const asset = await sharedAssetCache.getOrFetchAudio(url, version);
        if (!asset?.arrayBuffer) return null;
        const ctx = this.ctx || this.unlockFromGesture();
        if (!ctx) return null;
        // Pass a fresh copy because decodeAudioData detaches its input ArrayBuffer
        const decoded = await ctx.decodeAudioData(asset.arrayBuffer.slice(0));
        this.bufferCache.set(url, decoded);
        return decoded;
      } catch {
        return null;
      } finally {
        this.pendingFetches.delete(url);
      }
    })();

    this.pendingFetches.set(url, task);
    return task;
  }

  setVolume(val) {
    this.volume = Math.max(0, Math.min(1, Number(val)));
    localStorage.setItem(STORAGE_VOLUME_KEY, String(this.volume));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.02);
    }
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    localStorage.setItem(STORAGE_MUTED_KEY, String(this.muted));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.02);
    }
  }

  getVolume() {
    return this.volume;
  }

  isMuted() {
    return this.muted;
  }

  hasRealSampleFor(audioManifest) {
    const idleUrl = audioManifest?.files?.idle;
    return Boolean(idleUrl && this.bufferCache.has(idleUrl));
  }

  async playUnlock() {
    const ctx = await this._ensureContextReady();
    if (!ctx) return;
    const now = ctx.currentTime;

    this._tone(1320, 'triangle', now, 0.085, 0.30);
    this._tone(1760, 'sine', now + 0.085, 0.14, 0.34);
    this._mechClick(now + 0.015, 440, 0.24);
  }

  async playLock() {
    const ctx = await this._ensureContextReady();
    if (!ctx) return;
    const now = ctx.currentTime;

    this._tone(1046, 'triangle', now, 0.08, 0.32);
    this._tone(784, 'sine', now + 0.07, 0.12, 0.28);
    this._mechClick(now + 0.01, 240, 0.34);
  }

  async playIndicatorTick(isHigh = true) {
    const ctx = await this._ensureContextReady();
    if (!ctx) return;
    this._mechClick(ctx.currentTime, isHigh ? 1850 : 1320, 0.22);
  }

  async playHeadlightClick(enabled) {
    const ctx = await this._ensureContextReady();
    if (!ctx) return;
    this._mechClick(ctx.currentTime, enabled ? 1240 : 920, 0.20);
  }

  async playLatchSound(opening = true) {
    const ctx = await this._ensureContextReady();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (opening) {
      this._mechClick(now, 460, 0.26);
      this._mechClick(now + 0.055, 780, 0.18);
    } else {
      this._mechClick(now + 0.10, 180, 0.36);
    }
  }

  _tone(freq, type, startTime, duration, peakGain) {
    if (!this.ctx || !this.compressor) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, startTime);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.exponentialRampToValueAtTime(peakGain, startTime + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(this.compressor);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.03);
  }

  _mechClick(startTime, filterHz, peakGain) {
    if (!this.ctx || !this.compressor || !this.noiseBuffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(filterHz, startTime);
    filter.Q.value = 2.6;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.exponentialRampToValueAtTime(peakGain, startTime + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.055);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.compressor);
    src.start(startTime);
    src.stop(startTime + 0.07);
  }

  /**
   * Starts vehicle ignition: cranking + real start recording (if decoded) -> continuous idle loop.
   * Layered with distinct per-vehicle combustion synthesis for accurate character & responsive hold-to-rev.
   */
  async startEngineSequence(audioManifest, onRpmChange = null) {
    this.stopEngineImmediate();
    this.onRpmChange = onRpmChange;

    const ctx = await this._ensureContextReady();
    if (!ctx) return { started: false, usingRealSamples: false };

    const profile = audioManifest?.synthProfile || {
      type: 'v8-biturbo',
      idleRpm: 720,
      redlineRpm: 7200,
      baseHz: 50,
      harmonics: [1, 1.5, 2, 3, 4],
      lopeHz: 7.0,
      roughness: 0.4,
      formantHz: 420,
      filterMaxHz: 2000,
      revUpRate: 1.0,
      revDownRate: 0.85,
      burble: true,
      turboWhine: false,
    };

    // Attempt loading real local CC-BY-3.0 MP3 buffers in parallel (from IndexedDB cache or network)
    const files = audioManifest?.files || {};
    const audioVersion = audioManifest?.version || 'audio-v1';
    const [startBuf, idleBuf, revBuf] = await Promise.all([
      this._fetchAndDecode(files.start, audioVersion),
      this._fetchAndDecode(files.idle, audioVersion),
      this._fetchAndDecode(files.rev, audioVersion),
    ]);

    const now = ctx.currentTime;
    const sessionToken = Symbol('engineSession');
    const engineBus = ctx.createGain();
    engineBus.gain.setValueAtTime(0.0001, now);
    engineBus.connect(this.compressor);

    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = (i * 2) / 256 - 1;
      curve[i] = Math.tanh(x * (profile.roughness > 0.4 ? 3.2 : 2.1));
    }
    shaper.curve = curve;

    const toneFilter = ctx.createBiquadFilter();
    toneFilter.type = 'lowpass';
    toneFilter.frequency.setValueAtTime(profile.formantHz, now);
    toneFilter.Q.value =
      profile.type === 'flat6-na' ||
      profile.type === 'v12-na' ||
      profile.type === 'v8-flatplane-gt3' ||
      profile.type === 'hybrid-v8-na'
        ? 2.4
        : 1.6;

    const synthBus = ctx.createGain();
    synthBus.gain.value = idleBuf ? 0.34 : 0.72; // Subtle harmonic reinforcement when real MP3s are active
    shaper.connect(toneFilter);
    toneFilter.connect(synthBus);
    synthBus.connect(engineBus);

    // 1. Starter cranking transient (distinct cadence)
    const starterOsc = ctx.createOscillator();
    const starterGain = ctx.createGain();
    starterOsc.type = 'sawtooth';
    starterGain.gain.setValueAtTime(0.0001, now);
    const crankStrokes = profile.type === 'v12-na' || profile.type === 'flat6-na' ? 3 : 4;
    const strokeStep = profile.type === 'v12-na' ? 0.115 : 0.14;
    for (let c = 0; c < crankStrokes; c++) {
      const t = now + c * strokeStep;
      starterOsc.frequency.setValueAtTime(140 + profile.baseHz * 0.4, t);
      starterOsc.frequency.linearRampToValueAtTime(210 + profile.baseHz * 0.6, t + 0.06);
      starterGain.gain.exponentialRampToValueAtTime(0.24, t + 0.025);
      starterGain.gain.exponentialRampToValueAtTime(0.04, t + strokeStep - 0.02);
      this._mechClick(t + 0.015, 340, 0.18);
    }
    const crankEnd = crankStrokes * strokeStep;
    starterGain.gain.exponentialRampToValueAtTime(0.0001, now + crankEnd + 0.04);
    starterOsc.connect(starterGain);
    starterGain.connect(this.compressor);
    starterOsc.start(now);
    starterOsc.stop(now + crankEnd + 0.06);

    // 2. Real start recording (CC-BY-3.0 MP3)
    let startSampleSrc = null;
    if (startBuf) {
      startSampleSrc = ctx.createBufferSource();
      startSampleSrc.buffer = startBuf;
      const startSampleGain = ctx.createGain();
      startSampleGain.gain.setValueAtTime(0.001, now);
      startSampleGain.gain.linearRampToValueAtTime(0.88, now + 0.12);
      startSampleGain.gain.setValueAtTime(0.88, now + Math.min(1.3, startBuf.duration - 0.35));
      startSampleGain.gain.exponentialRampToValueAtTime(0.001, now + Math.min(1.85, startBuf.duration));
      startSampleSrc.connect(startSampleGain);
      startSampleGain.connect(this.compressor);
      startSampleSrc.start(now);
    }

    // 3. Real continuous idle + rev MP3 loop sources (crossfaded via revRatio)
    let idleSampleSrc = null;
    let idleSampleGain = null;
    let revSampleSrc = null;
    let revSampleGain = null;
    let sampleFilter = null;

    if (idleBuf) {
      sampleFilter = ctx.createBiquadFilter();
      sampleFilter.type = 'lowpass';
      sampleFilter.frequency.setValueAtTime(1400, now + 0.42);
      sampleFilter.Q.value = 0.9;
      sampleFilter.connect(engineBus);

      idleSampleSrc = ctx.createBufferSource();
      idleSampleSrc.buffer = idleBuf;
      idleSampleSrc.loop = true;
      idleSampleSrc.loopStart = 0.08;
      idleSampleSrc.loopEnd = Math.max(0.5, idleBuf.duration - 0.10);
      idleSampleGain = ctx.createGain();
      idleSampleGain.gain.setValueAtTime(0.82, now + 0.42);
      idleSampleSrc.connect(idleSampleGain);
      idleSampleGain.connect(sampleFilter);
      idleSampleSrc.start(now + 0.42);
    }

    if (revBuf) {
      revSampleSrc = ctx.createBufferSource();
      revSampleSrc.buffer = revBuf;
      revSampleSrc.loop = true;
      revSampleSrc.loopStart = 0.08;
      revSampleSrc.loopEnd = Math.max(0.5, revBuf.duration - 0.10);
      revSampleGain = ctx.createGain();
      revSampleGain.gain.setValueAtTime(0.0001, now + 0.42);
      revSampleSrc.connect(revSampleGain);
      revSampleGain.connect(sampleFilter || engineBus);
      revSampleSrc.start(now + 0.42);
    }

    // 4. Multi-harmonic Combustion Oscillators (unique pitch/timbre per vehicle)
    const oscillators = profile.harmonics.map((mult, idx) => {
      const osc = ctx.createOscillator();
      osc.type = idx % 2 === 0 ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(profile.baseHz * mult, now + 0.40);

      const hGain = ctx.createGain();
      hGain.gain.value = (0.42 / (idx + 0.75)) * (idx <= 1 ? 1.2 : 0.85);
      osc.connect(hGain);
      hGain.connect(shaper);
      osc.start(now + 0.40);
      return { osc, mult };
    });

    // Optional Twin-Turbo Induction Whistle (BMW M4 S58 & Nissan GT-R VR38DETT)
    let turboOsc = null;
    let turboGain = null;
    if (profile.turboWhine) {
      turboOsc = ctx.createOscillator();
      turboOsc.type = 'sine';
      turboOsc.frequency.setValueAtTime(1450, now + 0.42);
      turboGain = ctx.createGain();
      turboGain.gain.setValueAtTime(0.0001, now + 0.42);
      turboOsc.connect(turboGain);
      turboGain.connect(engineBus);
      turboOsc.start(now + 0.42);
    }

    // Idle cam lope modulation
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.frequency.value = profile.lopeHz;
    lfoGain.gain.value = profile.baseHz * 0.055 * profile.roughness;
    lfo.connect(lfoGain);
    oscillators.forEach(({ osc }) => lfoGain.connect(osc.frequency));
    lfo.start(now + 0.42);

    // Exhaust airflow noise layer
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = this.noiseBuffer;
    noiseSrc.loop = true;
    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = 'bandpass';
    noiseFilter.frequency.setValueAtTime(profile.formantHz, now + 0.42);
    noiseFilter.Q.value = 1.2;
    const noiseGain = ctx.createGain();
    noiseGain.gain.value = 0.14;
    noiseSrc.connect(noiseFilter);
    noiseFilter.connect(noiseGain);
    noiseGain.connect(engineBus);
    noiseSrc.start(now + 0.42);

    // Ignition bark -> settle into idle
    const flareHzMult = profile.type === 'v12-na' || profile.type === 'flat6-na' ? 2.4 : 1.95;
    oscillators.forEach(({ osc, mult }) => {
      osc.frequency.setValueAtTime(profile.baseHz * mult * 0.72, now + 0.40);
      osc.frequency.exponentialRampToValueAtTime(profile.baseHz * mult * flareHzMult, now + 0.66);
      osc.frequency.exponentialRampToValueAtTime(profile.baseHz * mult, now + 1.35);
    });

    toneFilter.frequency.setValueAtTime(profile.formantHz * 0.8, now + 0.40);
    toneFilter.frequency.exponentialRampToValueAtTime(profile.formantHz * 2.6, now + 0.66);
    toneFilter.frequency.exponentialRampToValueAtTime(profile.formantHz, now + 1.35);

    engineBus.gain.setValueAtTime(0.0001, now + 0.40);
    engineBus.gain.exponentialRampToValueAtTime(0.68, now + 0.66);
    engineBus.gain.exponentialRampToValueAtTime(0.48, now + 1.35);

    this.revRatio = 0;
    this.peakRevRatio = 0;
    this.isHoldingRev = false;

    this.engineSession = {
      token: sessionToken,
      profile,
      usingRealSamples: Boolean(idleBuf),
      engineBus,
      toneFilter,
      noiseFilter,
      sampleFilter,
      idleSampleSrc,
      idleSampleGain,
      revSampleSrc,
      revSampleGain,
      startSampleSrc,
      oscillators,
      turboOsc,
      turboGain,
      lfo,
      noiseSrc,
    };

    // Animate startup flare RPM up to settle, unless user already starts holding rev
    const flareStartMs = performance.now();
    const flareTick = (tMs) => {
      if (this.engineSession?.token !== sessionToken || this.isHoldingRev) return;
      const elapsed = tMs - flareStartMs;
      let rpm = profile.idleRpm;
      if (elapsed < 400) {
        rpm = Math.round((elapsed / 400) * 320);
      } else if (elapsed < 680) {
        const f = (elapsed - 400) / 280;
        rpm = Math.round(320 + f * (profile.idleRpm * flareHzMult - 320));
      } else if (elapsed < 1350) {
        const f = (elapsed - 680) / 670;
        rpm = Math.round(profile.idleRpm * flareHzMult - f * (profile.idleRpm * (flareHzMult - 1)));
      }
      if (this.onRpmChange) this.onRpmChange(rpm);
      if (elapsed < 1350) {
        requestAnimationFrame(flareTick);
      }
    };
    requestAnimationFrame(flareTick);

    return new Promise((resolve) => {
      setTimeout(() => {
        resolve({
          started: this.engineSession?.token === sessionToken,
          usingRealSamples: Boolean(idleBuf),
        });
      }, 720);
    });
  }

  /**
   * Begins continuous hold-to-rev acceleration loop. Safe against duplicate calls.
   */
  startRev() {
    if (!this.ctx || !this.engineSession) return false;
    if (this.isHoldingRev) return true;

    this.isHoldingRev = true;
    this.peakRevRatio = this.revRatio;
    this.lastFrameMs = performance.now();
    this._ensureRevLoopRunning();
    return true;
  }

  /**
   * Releases throttle; smoothly decelerates RPM & engine acoustics back to idle.
   */
  stopRev(immediate = false) {
    if (!this.isHoldingRev && !immediate) return;
    this.isHoldingRev = false;

    if (immediate) {
      if (this.revRafId) {
        cancelAnimationFrame(this.revRafId);
        this.revRafId = 0;
      }
      this.revRatio = 0;
      this.peakRevRatio = 0;
      return;
    }

    if (this.engineSession && this.peakRevRatio > 0.32 && this.engineSession.profile.burble) {
      const now = this.ctx.currentTime;
      this._mechClick(now + 0.14, 340, 0.24);
      this._mechClick(now + 0.28, 280, 0.19);
      this._mechClick(now + 0.44, 310, 0.14);
    }
    this._ensureRevLoopRunning();
  }

  _ensureRevLoopRunning() {
    if (this.revRafId) return;
    this.lastFrameMs = performance.now();

    const step = (nowMs) => {
      const s = this.engineSession;
      if (!s || !this.ctx) {
        this.revRafId = 0;
        return;
      }

      const dt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
      this.lastFrameMs = nowMs;

      const p = s.profile;
      if (this.isHoldingRev) {
        // Accelerate smoothly toward redline with realistic curve (faster lower down, tapering slightly near top)
        const accel = p.revUpRate * (1.15 - 0.35 * this.revRatio);
        this.revRatio = Math.min(1, this.revRatio + accel * dt);
        this.peakRevRatio = Math.max(this.peakRevRatio, this.revRatio);
      } else {
        this.revRatio = Math.max(0, this.revRatio - p.revDownRate * dt);
      }

      // Realistic rev-limiter bounce when held near redline
      let effectiveRatio = this.revRatio;
      if (this.isHoldingRev && this.revRatio >= 0.94) {
        this.limiterPhase += dt * (p.type === 'flat6-na' || p.type === 'v12-na' ? 38 : 28);
        effectiveRatio = 0.94 + Math.sin(this.limiterPhase) * 0.045;
      }

      this._applyEngineStateFromRatio(s, effectiveRatio);

      const currentRpm = Math.round(
        p.idleRpm + (p.redlineRpm - p.idleRpm) * effectiveRatio
      );
      if (this.onRpmChange) {
        this.onRpmChange(currentRpm);
      }

      if (this.isHoldingRev || this.revRatio > 0.005) {
        this.revRafId = requestAnimationFrame(step);
      } else {
        this.revRatio = 0;
        this.peakRevRatio = 0;
        this._applyEngineStateFromRatio(s, 0);
        if (this.onRpmChange) this.onRpmChange(p.idleRpm);
        this.revRafId = 0;
      }
    };

    this.revRafId = requestAnimationFrame(step);
  }

  _applyEngineStateFromRatio(s, ratio) {
    const now = this.ctx.currentTime;
    const p = s.profile;
    const rpmRatioScale = 1 + ((p.redlineRpm / p.idleRpm) - 1) * ratio * 0.56;

    // Harmonic oscillators follow RPM smoothly
    s.oscillators.forEach(({ osc, mult }) => {
      osc.frequency.setTargetAtTime(p.baseHz * mult * rpmRatioScale, now, 0.03);
    });

    // Tone filter opens progressively with throttle
    const targetFilterHz = p.formantHz + (p.filterMaxHz - p.formantHz) * Math.pow(ratio, 0.85);
    s.toneFilter.frequency.setTargetAtTime(targetFilterHz, now, 0.03);
    s.noiseFilter.frequency.setTargetAtTime(p.formantHz + 1400 * ratio, now, 0.04);

    // Turbo spool whistle (BMW M4 & Nissan GT-R)
    if (s.turboOsc && s.turboGain) {
      s.turboOsc.frequency.setTargetAtTime(1450 + ratio * 3800, now, 0.04);
      s.turboGain.gain.setTargetAtTime(ratio > 0.15 ? 0.045 * ratio : 0.0001, now, 0.04);
    }

    // Crossfade real idle MP3 <-> rev MP3 + sweep playbackRate
    if (s.idleSampleSrc && s.idleSampleGain) {
      const idleVol = Math.max(0.05, 0.82 * (1 - ratio * 0.92));
      s.idleSampleGain.gain.setTargetAtTime(idleVol, now, 0.03);
      s.idleSampleSrc.playbackRate.setTargetAtTime(0.96 + ratio * 0.42, now, 0.04);
    }
    if (s.revSampleSrc && s.revSampleGain) {
      const revVol = ratio < 0.05 ? 0.0001 : 0.92 * Math.min(1, ratio * 1.15);
      s.revSampleGain.gain.setTargetAtTime(revVol, now, 0.03);
      s.revSampleSrc.playbackRate.setTargetAtTime(0.84 + ratio * 0.48, now, 0.04);
    }
    if (s.sampleFilter) {
      s.sampleFilter.frequency.setTargetAtTime(1350 + ratio * 6500, now, 0.04);
    }

    // Overall engine energy swells with RPM
    s.engineBus.gain.setTargetAtTime(0.48 + ratio * 0.36, now, 0.03);
  }

  /**
   * Smoothly stops idle/rev engine audio and tears down all nodes.
   */
  stopEngineSequence() {
    this.isHoldingRev = false;
    if (this.revRafId) {
      cancelAnimationFrame(this.revRafId);
      this.revRafId = 0;
    }

    if (!this.ctx || !this.engineSession) {
      if (this.onRpmChange) this.onRpmChange(0);
      return;
    }

    const s = this.engineSession;
    this.engineSession = null;
    const now = this.ctx.currentTime;
    const startRpm = Math.round(
      s.profile.idleRpm + (s.profile.redlineRpm - s.profile.idleRpm) * this.revRatio
    );
    this.revRatio = 0;

    s.oscillators.forEach(({ osc, mult }) => {
      osc.frequency.cancelScheduledValues(now);
      osc.frequency.setValueAtTime(s.profile.baseHz * mult, now);
      osc.frequency.exponentialRampToValueAtTime(Math.max(18, s.profile.baseHz * mult * 0.32), now + 0.38);
      osc.stop(now + 0.42);
    });

    if (s.idleSampleSrc) {
      try {
        s.idleSampleSrc.playbackRate.setTargetAtTime(0.6, now, 0.08);
        s.idleSampleSrc.stop(now + 0.42);
      } catch {}
    }
    if (s.revSampleSrc) {
      try {
        s.revSampleSrc.playbackRate.setTargetAtTime(0.6, now, 0.08);
        s.revSampleSrc.stop(now + 0.42);
      } catch {}
    }
    if (s.startSampleSrc) {
      try {
        s.startSampleSrc.stop(now + 0.05);
      } catch {}
    }
    if (s.turboOsc) {
      try {
        s.turboOsc.stop(now + 0.35);
      } catch {}
    }

    s.toneFilter.frequency.cancelScheduledValues(now);
    s.toneFilter.frequency.exponentialRampToValueAtTime(120, now + 0.38);

    s.engineBus.gain.cancelScheduledValues(now);
    s.engineBus.gain.setValueAtTime(Math.max(0.01, s.engineBus.gain.value || 0.48), now);
    s.engineBus.gain.exponentialRampToValueAtTime(0.0001, now + 0.40);

    try {
      s.lfo.stop(now + 0.42);
      s.noiseSrc.stop(now + 0.42);
    } catch {}

    this._mechClick(now + 0.04, 210, 0.22);

    const stopStart = performance.now();
    const stopTick = (tMs) => {
      const f = Math.min(1, (tMs - stopStart) / 400);
      if (this.onRpmChange) this.onRpmChange(Math.round(startRpm * (1 - f)));
      if (f < 1 && !this.engineSession) requestAnimationFrame(stopTick);
    };
    requestAnimationFrame(stopTick);
  }

  stopEngineImmediate() {
    this.isHoldingRev = false;
    this.revRatio = 0;
    this.peakRevRatio = 0;
    if (this.revRafId) {
      cancelAnimationFrame(this.revRafId);
      this.revRafId = 0;
    }
    if (!this.engineSession) return;
    const s = this.engineSession;
    this.engineSession = null;
    try {
      s.oscillators.forEach(({ osc }) => osc.stop());
      s.lfo.stop();
      s.noiseSrc.stop();
      if (s.idleSampleSrc) s.idleSampleSrc.stop();
      if (s.revSampleSrc) s.revSampleSrc.stop();
      if (s.startSampleSrc) s.startSampleSrc.stop();
      if (s.turboOsc) s.turboOsc.stop();
      s.engineBus.disconnect();
    } catch {
      // Already stopped
    }
    if (this.onRpmChange) this.onRpmChange(0);
  }

  dispose() {
    this.stopEngineImmediate();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
