(function () {
    'use strict';

    const rawOffscreenExtApi = (typeof globalThis.browser !== 'undefined' && globalThis.browser && globalThis.browser.runtime)
        ? globalThis.browser
        : (typeof globalThis.chrome !== 'undefined' ? globalThis.chrome : null);

    const FrontendApi = (typeof globalThis !== 'undefined' && globalThis.FixYtSubSupertonicFrontend) || {};
    const {
        preprocessSupertonicText = ((s) => String(s || '')),
        encodeSupertonicInputs = (() => null),
        chunkSupertonicText = ((s) => [String(s || '')]),
        prepareSupertonicChunks = ((s) => [String(s || '')]),
        computeSupertonicDurationFactor = (() => 1),
        sampleSupertonicLatent = (() => new Float32Array(0)),
        trimAndFadePcm = ((pcm) => pcm),
        compactInternalPauses = ((pcm) => ({ pcm })),
        timeScalePcmWsola = ((pcm) => pcm)
    } = FrontendApi;

    const MAX_PCM_CACHE = 48;
    const MAX_PCM_CACHE_PERF = 16;
    const MAX_RAW_CACHE_ENTRIES = 16;
    const MAX_RAW_CACHE_PERF = 10;
    const MAX_VOICE_STYLES_PERF = 3;
    const MAX_PREFETCH_QUEUE = 4;
    const MAX_QUEUED_CLIPS = 2;
    const MAX_NO_CHOP_SPILLOVER_SEC = 0.65;
    const WEBGPU_STEPS = 7;
    const WEBGPU_STEPS_PERF = 5;
    const WASM_STEPS = 5;
    const WASM_STEPS_PERF = 5;
    const VOICE_STYLE_PATHS = {
        m1: 'tts/supertonic3/M1.json',
        m2: 'tts/supertonic3/M2.json',
        m3: 'tts/supertonic3/M3.json',
        m4: 'tts/supertonic3/M4.json',
        m5: 'tts/supertonic3/M5.json',
        f1: 'tts/supertonic3/F1.json',
        f2: 'tts/supertonic3/F2.json',
        f3: 'tts/supertonic3/F3.json',
        f4: 'tts/supertonic3/F4.json',
        f5: 'tts/supertonic3/F5.json'
    };
    const ortRuntime = globalThis.ort;

    function normalizeDubVoiceId(voice) {
        const v = String(voice || '').trim().toLowerCase();
        if (v === 'female') return 'f1';
        if (v === 'male') return 'm1';
        return Object.prototype.hasOwnProperty.call(VOICE_STYLE_PATHS, v) ? v : 'm1';
    }

    // Single-threaded WASM fallback inside MV3 offscreen document for CSP compliance
    try {
        if (ortRuntime && ortRuntime.env) {
            ortRuntime.env.logLevel = 'error';
            if (ortRuntime.env.wasm) {
                ortRuntime.env.wasm.proxy = false;
                ortRuntime.env.wasm.wasmPaths = chrome.runtime.getURL('tts/');
                Object.defineProperty(ortRuntime.env.wasm, 'numThreads', {
                    get: () => 1,
                    set: () => { },
                    configurable: true
                });
            }
        }
    } catch (e) { }

    let audioCtx = null;
    let masterLimiter = null;
    let activeSource = null;
    let activeGain = null;
    let activePlayMeta = null;
    let activeStartedCtxTime = 0;
    let activeStartOffsetSec = 0;
    let activePlaybackRate = 1.0;
    let currentDubGain = 1.0;

    const OFFSCREEN_SESSION_ID = `off_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    let playbackEpoch = 0;
    let stopEpoch = 0;
    let isVideoPaused = false;
    let pausedClip = null;
    let pendingPausedClip = null;
    let activeStreamSession = null;
    const queuedNextClips = [];

    function clampDubGain(val) {
        const num = Number(val);
        if (!Number.isFinite(num)) return 1.0;
        return Math.max(0, Math.min(2.5, num));
    }

    function normalizeSpeakerTempo(val) {
        const num = Number(val);
        if (!Number.isFinite(num) || num <= 0) return 1.0;
        return Math.max(0.90, Math.min(1.12, num));
    }

    function getRemainingPlaybackSec() {
        if (activeStreamSession && audioCtx && !isVideoPaused) {
            return Math.max(0.25, activeStreamSession.nextTime - audioCtx.currentTime);
        }
        if (!activeSource || !activePlayMeta || !audioCtx || isVideoPaused) return 0;
        const rate = Math.max(0.5, activePlaybackRate || 1.0);
        const elapsed = Math.max(0, (audioCtx.currentTime - activeStartedCtxTime) * rate);
        return Math.max(0, (activePlayMeta.durationSec - (activeStartOffsetSec + elapsed)) / rate);
    }

    function getTotalRemainingPlaybackSec() {
        let total = getRemainingPlaybackSec();
        if (isVideoPaused) return total;
        for (let i = 0; i < queuedNextClips.length; i += 1) {
            const q = queuedNextClips[i];
            if (q && q.meta && q.meta.stopEpoch === stopEpoch && q.entry) {
                total += Math.max(0, Number(q.entry.durationSec) || 0);
            }
        }
        return total;
    }

    function getActivePlaybackVoice() {
        if (activeSource && activePlayMeta && activePlayMeta.voice) {
            return activePlayMeta.voice;
        }
        for (let i = queuedNextClips.length - 1; i >= 0; i -= 1) {
            const q = queuedNextClips[i];
            if (q && q.meta && q.meta.stopEpoch === stopEpoch && q.meta.voice) {
                return q.meta.voice;
            }
        }
        return '';
    }

    function clearQueuedClips() {
        queuedNextClips.length = 0;
    }

    function safeDispose(tensor) {
        if (!tensor) return;
        try {
            if (typeof tensor.dispose === 'function') tensor.dispose();
        } catch (e) { }
    }

    function disposeTensorMap(mapObj, keepKey) {
        if (!mapObj || typeof mapObj !== 'object') return;
        for (const [k, v] of Object.entries(mapObj)) {
            if (k !== keepKey) safeDispose(v);
        }
    }

    function ensureAudioContext() {
        const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
        if (!Ctx) return null;
        if (audioCtx && audioCtx.state === 'closed') {
            audioCtx = null;
            masterLimiter = null;
        }
        if (!audioCtx) {
            try {
                audioCtx = new Ctx({ latencyHint: 'interactive' });
            } catch (_e) {
                audioCtx = null;
                masterLimiter = null;
                return null;
            }
            masterLimiter = null;
            if (typeof audioCtx.createDynamicsCompressor === 'function') {
                try {
                    const comp = audioCtx.createDynamicsCompressor();
                    comp.threshold.value = -2.0;
                    comp.knee.value = 6.0;
                    comp.ratio.value = 12.0;
                    comp.attack.value = 0.002;
                    comp.release.value = 0.08;
                    comp.connect(audioCtx.destination);
                    masterLimiter = comp;
                } catch (e) { }
            }
        }
        if (audioCtx.state === 'suspended' || audioCtx.state === 'interrupted') {
            audioCtx.resume().catch(() => { });
        }
        return audioCtx;
    }

    let audioCtxResumePromise = null;

    async function ensureAudioContextReady(timeoutMs = 1500) {
        const ctx = ensureAudioContext();
        if (!ctx) return null;
        if (ctx.state === 'running') return ctx;
        if (audioCtxResumePromise) {
            await audioCtxResumePromise;
            return ensureAudioContext();
        }
        audioCtxResumePromise = (async () => {
            try {
                if (typeof ctx.resume === 'function') {
                    await Promise.race([
                        ctx.resume().catch(() => { }),
                        new Promise((resolve) => setTimeout(resolve, timeoutMs))
                    ]);
                }
            } finally {
                audioCtxResumePromise = null;
            }
        })();
        await audioCtxResumePromise;
        return ensureAudioContext();
    }

    function float32ToInt16Compact(pcm) {
        if (!pcm || pcm.length === 0) return new Int16Array(0);
        if (pcm instanceof Int16Array) return pcm;
        const out = new Int16Array(pcm.length);
        for (let i = 0; i < pcm.length; i += 1) {
            const v = Math.max(-1, Math.min(1, pcm[i] || 0));
            out[i] = v < 0 ? Math.round(v * 32768) : Math.round(v * 32767);
        }
        return out;
    }

    function int16CompactToFloat32(pcm) {
        if (!pcm || pcm.length === 0) return new Float32Array(0);
        if (pcm instanceof Float32Array) return pcm;
        const out = new Float32Array(pcm.length);
        for (let i = 0; i < pcm.length; i += 1) {
            out[i] = pcm[i] / 32768;
        }
        return out;
    }

    function createAudioBufferFromPcm(pcm, sampleRate) {
        const ctx = ensureAudioContext();
        if (!ctx || !pcm || pcm.length === 0) return null;
        const f32 = pcm instanceof Float32Array ? pcm : int16CompactToFloat32(pcm);
        const buf = ctx.createBuffer(1, f32.length, sampleRate);
        buf.copyToChannel(f32, 0);
        return buf;
    }

    function emitEventToTab(tabId, payload) {
        if (typeof globalThis.__fysForwardDubEventToTab === 'function') {
            Promise.resolve(globalThis.__fysForwardDubEventToTab({
                type: 'DUB_OFFSCREEN_EVENT',
                tabId,
                ...payload
            })).catch(() => { });
            return;
        }
        if (!rawOffscreenExtApi || !rawOffscreenExtApi.runtime || typeof rawOffscreenExtApi.runtime.sendMessage !== 'function') return;
        try {
            const p = rawOffscreenExtApi.runtime.sendMessage({
                type: 'DUB_OFFSCREEN_EVENT',
                tabId,
                ...payload
            });
            if (p && typeof p.catch === 'function') p.catch(() => { });
        } catch (_e) { }
    }

    function stopActiveAudio(bumpEpoch) {
        if (bumpEpoch) {
            playbackEpoch += 1;
            stopEpoch += 1;
        }
        if (activeStreamSession) {
            const oldStream = activeStreamSession;
            activeStreamSession = null;
            oldStream.stopAndClear();
        }
        const src = activeSource;
        const gain = activeGain;
        activeSource = null;
        activeGain = null;
        activePlayMeta = null;
        activeStartedCtxTime = 0;
        activeStartOffsetSec = 0;
        activePlaybackRate = 1.0;

        if (src) {
            src.onended = null;
            if (gain && audioCtx) {
                try {
                    const now = audioCtx.currentTime;
                    gain.gain.cancelScheduledValues(now);
                    gain.gain.setValueAtTime(gain.gain.value, now);
                    gain.gain.linearRampToValueAtTime(0, now + 0.018);
                    src.stop(now + 0.02);
                    return;
                } catch (e) { }
            }
            try { src.stop(0); } catch (e) { }
        }
    }

    /**
     * Dequeues and starts the next still-valid queued dubbing clip smoothly without inter-sentence gaps.
     * @returns {boolean} True when a queued clip started playing.
     */
    function drainQueuedNextClip() {
        while (queuedNextClips.length > 0 && !isVideoPaused) {
            const nextClip = queuedNextClips.shift();
            if (!nextClip || !nextClip.meta || nextClip.meta.stopEpoch !== stopEpoch) {
                continue;
            }
            const prepared = prepareQueuedClipForNow(nextClip);
            if (!prepared) continue;
            const started = playClipFromEntry(
                prepared.entry,
                prepared.offsetSec,
                prepared.targetDurationSec,
                prepared.meta,
                true,
                prepared.delaySec,
                prepared.playbackRate
            );
            if (started) return true;
        }
        return false;
    }

    function playClipFromEntry(entry, offsetSec, _targetDurationSec, meta, fromQueue = false, delaySec = 0, playbackRate = 1.0) {
        stopActiveAudio(false);
        if (isVideoPaused || !entry || !entry.pcm) return false;
        if (fromQueue) {
            if (meta.stopEpoch !== stopEpoch) return false;
        } else if (meta.epoch !== playbackEpoch || meta.stopEpoch !== stopEpoch) {
            return false;
        }

        const ctx = ensureAudioContext();
        // Create AudioBuffer transiently at playback time so cached LRU entries only keep compact PCM
        const audioBuf = createAudioBufferFromPcm(entry.pcm, entry.sampleRate);
        if (!ctx || !audioBuf) return false;

        const safeOffset = Math.max(0, Math.min(Math.max(0, audioBuf.duration - 0.04), offsetSec || 0));
        const safeDelay = Math.max(0, Math.min(2.80, Number(delaySec) || 0));
        const safeRate = Math.max(0.5, Math.min(2.2, Number(playbackRate) || 1.0));
        const src = ctx.createBufferSource();
        src.buffer = audioBuf;
        if (src.playbackRate && Math.abs(safeRate - 1.0) > 0.01) {
            src.playbackRate.value = safeRate;
        }

        const gain = ctx.createGain();
        const rampSec = safeOffset > 0.002 ? 0.008 : 0.004;
        if (typeof gain.gain.setValueAtTime === 'function' && typeof gain.gain.linearRampToValueAtTime === 'function') {
            try {
                const startT = safeDelay > 0.002 ? (ctx.currentTime + safeDelay) : ctx.currentTime;
                gain.gain.setValueAtTime(0, startT);
                gain.gain.linearRampToValueAtTime(currentDubGain, startT + rampSec);
            } catch (e) {
                gain.gain.value = currentDubGain;
            }
        } else {
            gain.gain.value = currentDubGain;
        }
        src.connect(gain);
        gain.connect(masterLimiter || ctx.destination);

        const startAtCtxTime = safeDelay > 0.002 ? (ctx.currentTime + safeDelay) : ctx.currentTime;
        activeSource = src;
        activeGain = gain;
        activePlayMeta = { ...meta, durationSec: audioBuf.duration, entry };
        activeStartOffsetSec = safeOffset;
        activeStartedCtxTime = startAtCtxTime;
        activePlaybackRate = safeRate;

        src.onended = () => {
            if (activeSource !== src) return;
            const prevMeta = activePlayMeta;
            activeSource = null;
            activeGain = null;
            activePlayMeta = null;
            activeStartedCtxTime = 0;
            activeStartOffsetSec = 0;
            activePlaybackRate = 1.0;

            if (drainQueuedNextClip()) return;

            emitEventToTab(prevMeta.tabId, {
                event: 'ended',
                reason: 'ended',
                cueIdx: prevMeta.cueIdx,
                playGeneration: prevMeta.playGeneration
            });
        };

        try {
            if (ctx.state === 'suspended' || ctx.state === 'interrupted') {
                ctx.resume().catch(() => { });
            }
            src.start(safeDelay > 0.002 ? startAtCtxTime : 0, safeOffset);
            return true;
        } catch (e) {
            stopActiveAudio(false);
            return false;
        }
    }

    function fitPcmToTarget(sourcePcm, sampleRate, targetDurationSec) {
        if (!sourcePcm || sourcePcm.length === 0 || !Number.isFinite(targetDurationSec) || targetDurationSec <= 0) {
            return sourcePcm;
        }
        const curDur = sourcePcm.length / sampleRate;
        if (curDur <= targetDurationSec + 0.015) {
            return sourcePcm;
        }
        const fitTarget = Math.max(0.32, targetDurationSec - 0.02);
        let fitted = compactInternalPauses(sourcePcm, sampleRate, fitTarget);
        const afterPauseDur = fitted.length / sampleRate;
        if (afterPauseDur > fitTarget + 0.01) {
            fitted = timeScalePcmWsola(fitted, sampleRate, afterPauseDur / fitTarget);
        }
        return fitted;
    }

    class SupertonicDubRunner {
        constructor() {
            this.initPromise = null;
            this.cfgs = null;
            this.indexer = null;
            this.voiceStyleMap = new Map();
            this.voiceStylePromises = new Map();
            this.activeVoiceId = 'm1';
            this.dpOrt = null;
            this.textEncOrt = null;
            this.vectorEstOrt = null;
            this.vocoderOrt = null;
            this.activeEp = 'wasm';
            this.forceWasm = false;
            this.performanceMode = false;
            this.stepsPerUtterance = WASM_STEPS;
            this.pcmCache = new Map();

            // Priority scheduler: latest urgent PLAY job always preempts background PREFETCH jobs
            this.pendingPlayJob = null;
            this.pendingPrefetchQueue = [];
            this.isWorkerRunning = false;
            this.prefetchTimer = null;
            this.voiceResetEpoch = 0;
            this.speakerWorker = null;
            this.speakerWorkerReqId = 0;
            this.speakerWorkerPending = new Map();
            this.speakerOrt = null;
            this.speakerInitPromise = null;
            this.segOrt = null;
            this.segInitPromise = null;
            this.genderOrt = null;
            this.genderInitPromise = null;
            this.speakerRunMutex = Promise.resolve();
            this.mdxOrt = null;
            this.mdxInitPromise = null;
            this.mdxEp = '';
            this.mdxRunMutex = Promise.resolve();
            this.webgpuLock = Promise.resolve();
        }

        /**
         * Serializes all WebGPU InferenceSession.create / InferenceSession.run calls across
         * Supertonic 3 and experimental MDX-Net so onnxruntime-web never throws
         * "Session already started" or collides on the shared WebGPU device queue.
         */
        runWithWebGpuLock(fn) {
            const next = this.webgpuLock.then(fn, fn);
            this.webgpuLock = next.then(() => { }, () => { });
            return next;
        }

        ensureSpeakerWorker() {
            if (typeof Worker === 'undefined' || !chrome || !chrome.runtime || typeof chrome.runtime.getURL !== 'function') {
                return null;
            }
            if (this.speakerWorker) return this.speakerWorker;
            try {
                const w = new Worker(chrome.runtime.getURL('src/speaker-worker.js'));
                w.onmessage = (ev) => {
                    const data = ev && ev.data;
                    if (!data || !data.id) return;
                    const entry = this.speakerWorkerPending.get(data.id);
                    if (!entry) return;
                    this.speakerWorkerPending.delete(data.id);
                    if (data.ok) entry.resolve(data.results || []);
                    else entry.reject(new Error(data.error || 'Speaker worker error'));
                };
                w.onerror = () => {
                    this.terminateSpeakerWorker();
                };
                this.speakerWorker = w;
                return w;
            } catch (e) {
                return null;
            }
        }

        postSpeakerWorker(payload) {
            const w = this.ensureSpeakerWorker();
            if (!w) return null;
            return new Promise((resolve, reject) => {
                const id = ++this.speakerWorkerReqId;
                this.speakerWorkerPending.set(id, { resolve, reject });
                try {
                    w.postMessage({ ...payload, id });
                } catch (err) {
                    this.speakerWorkerPending.delete(id);
                    reject(err);
                }
            });
        }

        terminateSpeakerWorker() {
            const w = this.speakerWorker;
            this.speakerWorker = null;
            if (w) {
                try { w.terminate(); } catch (e) { }
            }
            for (const entry of this.speakerWorkerPending.values()) {
                try { entry.resolve([]); } catch (e) { }
            }
            this.speakerWorkerPending.clear();
        }

        async createWasmAuxSession(relPath) {
            const modelUrl = chrome.runtime.getURL(relPath);
            return ortRuntime.InferenceSession.create(modelUrl, {
                executionProviders: ['wasm'],
                graphOptimizationLevel: 'all',
                logSeverityLevel: 3,
                logVerbosityLevel: 0
            });
        }

        async ensureSpeakerModel() {
            if (this.speakerOrt) return this.speakerOrt;
            if (this.speakerInitPromise) return this.speakerInitPromise;
            this.speakerInitPromise = (async () => {
                try {
                    const sess = await this.createWasmAuxSession('tts/speaker/wespeaker_resnet34_lm_int8.onnx');
                    this.speakerOrt = sess;
                    return sess;
                } catch (err) {
                    this.speakerInitPromise = null;
                    throw err;
                }
            })();
            return this.speakerInitPromise;
        }

        async ensureSegModel() {
            if (this.segOrt) return this.segOrt;
            if (this.segInitPromise) return this.segInitPromise;
            this.segInitPromise = (async () => {
                try {
                    const sess = await this.createWasmAuxSession('tts/speaker/pyannote_seg_fp32.onnx');
                    this.segOrt = sess;
                    return sess;
                } catch (err) {
                    this.segInitPromise = null;
                    throw err;
                }
            })();
            return this.segInitPromise;
        }

        async ensureGenderModel() {
            if (this.genderOrt) return this.genderOrt;
            if (this.genderInitPromise) return this.genderInitPromise;
            this.genderInitPromise = (async () => {
                try {
                    const sess = await this.createWasmAuxSession('tts/speaker/gender_ecapa_q8.onnx');
                    this.genderOrt = sess;
                    return sess;
                } catch (err) {
                    this.genderInitPromise = null;
                    throw err;
                }
            })();
            return this.genderInitPromise;
        }

        decodeInt16Base64ToFloat32(b64) {
            if (typeof b64 !== 'string' || !b64) return new Float32Array(0);
            const binStr = atob(b64);
            const byteLen = binStr.length & ~1;
            if (byteLen < 2) return new Float32Array(0);
            const bytes = new Uint8Array(byteLen);
            for (let b = 0; b < byteLen; b++) bytes[b] = binStr.charCodeAt(b);
            const i16 = new Int16Array(bytes.buffer, 0, byteLen >> 1);
            const f32 = new Float32Array(i16.length);
            for (let i = 0; i < i16.length; i++) f32[i] = i16[i] / 32768.0;
            return f32;
        }

        /**
         * Runs PyAnnote Segmentation 3.0 in contiguous 10-second chunks across a lookahead PCM
         * window, returning per-frame powerset class IDs (0=silence, 1..3=single speaker, 4..6=overlap).
         */
        async runPyannoteWindow(windowPcm16) {
            if (!windowPcm16 || windowPcm16.length < 4800) return null;
            let segSess = null;
            try {
                segSess = await this.ensureSegModel();
            } catch (e) {
                return null;
            }
            if (!segSess) return null;
            const inName = (segSess.inputNames && segSess.inputNames[0]) || 'input_values';
            const outName = (segSess.outputNames && segSess.outputNames[0]) || 'logits';

            const CHUNK_SAMPLES = 160000; // 10.0s native PyAnnote window
            const MIN_CHUNK_SAMPLES = 16000; // 1.0s minimum SincNet/LSTM chunk
            const chunkArrays = [];
            let totalFrames = 0;

            for (let off = 0; off < windowPcm16.length; off += CHUNK_SAMPLES) {
                if (!this.segOrt) break;
                while (this.pendingPlayJob) {
                    await new Promise((r) => setTimeout(r, 15));
                }
                const rawLen = Math.min(CHUNK_SAMPLES, windowPcm16.length - off);
                let chunk = windowPcm16.subarray(off, off + rawLen);
                let padRatio = 1;
                if (rawLen < MIN_CHUNK_SAMPLES) {
                    const padded = new Float32Array(MIN_CHUNK_SAMPLES);
                    padded.set(chunk, 0);
                    chunk = padded;
                    padRatio = rawLen / MIN_CHUNK_SAMPLES;
                }
                const inpT = new ortRuntime.Tensor('float32', chunk, [1, 1, chunk.length]);
                let outMap = null;
                try {
                    outMap = await segSess.run({ [inName]: inpT });
                    const outT = outMap && (outMap[outName] || outMap[Object.keys(outMap)[0]]);
                    if (outT && outT.dims && outT.dims.length === 3) {
                        const nF = outT.dims[1];
                        const nC = outT.dims[2];
                        const validF = Math.max(1, Math.round(nF * padRatio));
                        const clsArr = new Uint8Array(validF);
                        const d = outT.data;
                        for (let f = 0; f < validF; f++) {
                            const base = f * nC;
                            let bestC = 0;
                            let bestV = d[base];
                            for (let c = 1; c < nC; c++) {
                                if (d[base + c] > bestV) {
                                    bestV = d[base + c];
                                    bestC = c;
                                }
                            }
                            clsArr[f] = bestC;
                        }
                        chunkArrays.push(clsArr);
                        totalFrames += validF;
                    }
                } finally {
                    safeDispose(inpT);
                    if (outMap) {
                        for (const t of Object.values(outMap)) safeDispose(t);
                    }
                }
                await new Promise((r) => setTimeout(r, 0));
            }

            if (totalFrames === 0) return null;
            const merged = new Uint8Array(totalFrames);
            let dst = 0;
            for (let i = 0; i < chunkArrays.length; i++) {
                merged.set(chunkArrays[i], dst);
                dst += chunkArrays[i].length;
            }
            return merged;
        }

        warmSpeakerWorker(warmGender = true) {
            return this.postSpeakerWorker({
                action: 'WARM',
                warmGender: Boolean(warmGender),
                performanceMode: Boolean(this.performanceMode),
                skipSegmentation: Boolean(this.performanceMode)
            });
        }

        getStepsPerUtterance() {
            if (this.performanceMode) {
                return this.activeEp === 'webgpu' ? WEBGPU_STEPS_PERF : WASM_STEPS_PERF;
            }
            return this.activeEp === 'webgpu' ? WEBGPU_STEPS : WASM_STEPS;
        }

        trimPcmCacheLimits() {
            const maxCache = this.performanceMode ? MAX_PCM_CACHE_PERF : MAX_PCM_CACHE;
            const maxRaw = this.performanceMode ? MAX_RAW_CACHE_PERF : MAX_RAW_CACHE_ENTRIES;
            while (this.pcmCache.size > maxCache) {
                const oldest = this.pcmCache.keys().next().value;
                this.pcmCache.delete(oldest);
            }
            if (this.pcmCache.size > maxRaw) {
                let dropCount = this.pcmCache.size - maxRaw;
                for (const cachedEntry of this.pcmCache.values()) {
                    if (dropCount <= 0) break;
                    if (cachedEntry && cachedEntry.basePcm) {
                        cachedEntry.basePcm = null;
                    }
                    dropCount -= 1;
                }
            }
        }

        trimVoiceStyleMap(keepVoiceId = '') {
            if (!this.performanceMode) return;
            const keepId = normalizeDubVoiceId(keepVoiceId || this.activeVoiceId);
            while (this.voiceStyleMap.size > MAX_VOICE_STYLES_PERF) {
                let evicted = false;
                for (const [k, entry] of this.voiceStyleMap.entries()) {
                    if (k === keepId || k === this.activeVoiceId) continue;
                    safeDispose(entry && entry.styleTtlTensor);
                    safeDispose(entry && entry.styleDpTensor);
                    this.voiceStyleMap.delete(k);
                    evicted = true;
                    break;
                }
                if (!evicted) break;
            }
        }

        async setPerformanceMode(enabled) {
            const prevPerf = this.performanceMode;
            const nextPerf = Boolean(enabled);
            this.performanceMode = nextPerf;
            if (this.dpOrt) {
                this.stepsPerUtterance = this.getStepsPerUtterance();
            }
            if (nextPerf) {
                this.trimPcmCacheLimits();
                this.trimVoiceStyleMap(this.activeVoiceId);
                if (this.segOrt && typeof this.segOrt.release === 'function') {
                    const s = this.segOrt;
                    this.segOrt = null;
                    this.segInitPromise = null;
                    try { await s.release(); } catch (_e) { }
                }
            }
            if (this.speakerWorker) {
                try {
                    await this.postSpeakerWorker({
                        action: 'SET_PERF_MODE',
                        performanceMode: nextPerf
                    });
                } catch (_e) { }
                // Terminate idle worker on Normal->Performance switch so Chromium reclaims bloated PyAnnote WASM heap
                if (!prevPerf && nextPerf && this.performanceMode && this.speakerWorker && this.speakerWorkerPending.size === 0) {
                    this.terminateSpeakerWorker();
                }
            }
        }

        async extractSpeakerEmbeddings(cueItems, audioWindow = null, computeAcoustics = false, inlineGenderCount = 0) {
            if (!Array.isArray(cueItems) || cueItems.length === 0) return [];
            // Offload heavy PyAnnote + WeSpeaker + acoustic DSP to dedicated OS-thread Web Worker
            // so Supertonic TTS playback never stalls even for 1ms on low-end CPUs.
            const workerPromise = this.postSpeakerWorker({
                action: 'EMBED_SPEAKERS',
                cues: cueItems,
                audioWindow,
                computeAcoustics: Boolean(computeAcoustics),
                inlineGenderCount: Math.max(0, Math.min(4, Number(inlineGenderCount) || 0)),
                performanceMode: Boolean(this.performanceMode),
                skipSegmentation: Boolean(this.performanceMode)
            });
            if (workerPromise) return workerPromise;

            const sess = await this.ensureSpeakerModel();
            if (!sess) return [];
            const inName = (sess.inputNames && sess.inputNames[0]) || 'feats';
            const outName = (sess.outputNames && sess.outputNames[0]) || 'embs';
            const spkApi = typeof globalThis !== 'undefined' ? globalThis.FixYtSubSpeakerDetector : null;

            const runTask = async () => {
                let windowPcm16 = null;
                let windowStartSec = 0;
                let windowDurSec = 0;
                let frameClasses = null;

                if (audioWindow && typeof audioWindow.pcm16Int16B64 === 'string' && spkApi && typeof spkApi.computeFbank80FromPcm16k === 'function') {
                    windowPcm16 = this.decodeInt16Base64ToFloat32(audioWindow.pcm16Int16B64);
                    windowStartSec = Number(audioWindow.startSec) || 0;
                    windowDurSec = windowPcm16.length / 16000;
                    if (!this.performanceMode && windowPcm16.length >= 4800) {
                        frameClasses = await this.runPyannoteWindow(windowPcm16);
                    }
                }

                const results = [];
                for (let i = 0; i < cueItems.length; i++) {
                    if (!this.speakerOrt) break;
                    while (this.pendingPlayJob) {
                        await new Promise((r) => setTimeout(r, 15));
                    }
                    const item = cueItems[i];
                    let T = 0;
                    let feats = null;
                    let cleanSec = null;
                    let overlapRatio = 0;
                    let isClean = true;

                    if (windowPcm16 && Number.isFinite(item && item.startSec) && Number.isFinite(item && item.endSec)) {
                        const relS0 = Math.max(0, item.startSec - windowStartSec);
                        const relS1 = Math.min(windowDurSec, item.endSec - windowStartSec);
                        if (relS1 - relS0 < 0.12) continue;
                        const clean = (frameClasses && typeof spkApi.extractCleanCueFromPyannote === 'function')
                            ? spkApi.extractCleanCueFromPyannote(windowPcm16, windowDurSec, frameClasses, relS0, relS1, 3.5)
                            : (() => {
                                const s0 = Math.floor(relS0 * 16000);
                                const s1 = Math.min(windowPcm16.length, Math.floor(relS1 * 16000));
                                const slice = windowPcm16.subarray(s0, Math.min(s1, s0 + 56000));
                                return { pcm: slice, cleanSec: slice.length / 16000, overlapRatio: 0, isClean: slice.length >= 11200 };
                            })();
                        cleanSec = clean.cleanSec;
                        overlapRatio = clean.overlapRatio;
                        isClean = clean.isClean;
                        const fbank = spkApi.computeFbank80FromPcm16k(clean.pcm, 0, clean.pcm.length);
                        if (!fbank || fbank.framesT < 20) continue;
                        T = fbank.framesT;
                        feats = fbank.data;
                    } else {
                        // Legacy direct-Fbank mode for backward-compatible callers
                        T = Number(item && item.framesT) || 0;
                        const b64 = item && item.b64;
                        if (T < 12 || typeof b64 !== 'string' || !b64) continue;
                        const binStr = atob(b64);
                        const bytes = new Uint8Array(binStr.length);
                        for (let b = 0; b < binStr.length; b++) bytes[b] = binStr.charCodeAt(b);
                        const expectedFloats = T * 80;
                        if (bytes.byteLength < expectedFloats * 4) continue;
                        feats = new Float32Array(bytes.buffer, 0, expectedFloats);
                    }

                    const featsT = new ortRuntime.Tensor('float32', feats, [1, T, 80]);
                    let outMap = null;
                    try {
                        outMap = await sess.run({ [inName]: featsT });
                        const outT = outMap && (outMap[outName] || outMap[Object.keys(outMap)[0]]);
                        const raw = outT && outT.data;
                        if (raw && raw.length > 0) {
                            let sq = 0;
                            for (let k = 0; k < raw.length; k++) sq += raw[k] * raw[k];
                            const inv = sq > 1e-12 ? (1 / Math.sqrt(sq)) : 0;
                            const emb = new Array(raw.length);
                            for (let k = 0; k < raw.length; k++) emb[k] = Number((raw[k] * inv).toFixed(6));
                            results.push({
                                cueIdx: item.cueIdx,
                                framesT: T,
                                emb,
                                cleanSec: cleanSec !== null ? Number(cleanSec.toFixed(3)) : undefined,
                                overlapRatio: Number(overlapRatio.toFixed(3)),
                                isClean
                            });
                        }
                    } finally {
                        safeDispose(featsT);
                        if (outMap) {
                            for (const t of Object.values(outMap)) safeDispose(t);
                        }
                    }
                    await new Promise((r) => setTimeout(r, 0));
                }
                return results;
            };

            const chained = this.speakerRunMutex.then(runTask, runTask);
            this.speakerRunMutex = chained.catch(() => { });
            return chained;
        }

        /**
         * Classifies speaker gender for newly discovered / unlocked speaker clusters using the
         * VoxCeleb2 ECAPA-TDNN ONNX model on pooled clean 16kHz waveforms (up to 4.5s per speaker).
         */
        async classifySpeakerGenders(genderItems) {
            if (!Array.isArray(genderItems) || genderItems.length === 0) return [];
            const workerPromise = this.postSpeakerWorker({
                action: 'CLASSIFY_GENDER',
                genderItems
            });
            if (workerPromise) return workerPromise;

            const sess = await this.ensureGenderModel();
            if (!sess) return [];
            const inName = (sess.inputNames && sess.inputNames[0]) || 'input_values';
            const outName = (sess.outputNames && sess.outputNames[0]) || 'logits';

            const spkApi = typeof globalThis !== 'undefined' ? globalThis.FixYtSubSpeakerDetector : null;
            const runTask = async () => {
                const results = [];
                for (let i = 0; i < genderItems.length; i++) {
                    if (!this.genderOrt) break;
                    while (this.pendingPlayJob) {
                        await new Promise((r) => setTimeout(r, 15));
                    }
                    const item = genderItems[i];
                    const pcm = this.decodeInt16Base64ToFloat32(item && item.pcm16Int16B64);
                    if (pcm.length < 6400) continue; // need >= 0.4s of speech
                    const voiced = (spkApi && typeof spkApi.compactSpeechForGender === 'function')
                        ? spkApi.compactSpeechForGender(pcm)
                        : pcm;
                    const capped = voiced.length > 72000 ? voiced.subarray(0, 72000) : voiced; // cap at 4.5s
                    const inpT = new ortRuntime.Tensor('float32', capped, [1, capped.length]);
                    let outMap = null;
                    try {
                        outMap = await sess.run({ [inName]: inpT });
                        const outT = outMap && (outMap[outName] || outMap[Object.keys(outMap)[0]]);
                        const logits = outT && outT.data;
                        if (logits && logits.length >= 2) {
                            const logitDiff = Number((logits[1] - logits[0]).toFixed(4));
                            results.push({
                                uid: item.uid,
                                durSec: Number((capped.length / 16000).toFixed(2)),
                                logitDiff
                            });
                        }
                    } finally {
                        safeDispose(inpT);
                        if (outMap) {
                            for (const t of Object.values(outMap)) safeDispose(t);
                        }
                    }
                    await new Promise((r) => setTimeout(r, 0));
                }
                return results;
            };

            const chained = this.speakerRunMutex.then(runTask, runTask);
            this.speakerRunMutex = chained.catch(() => { });
            return chained;
        }

        /**
         * Runs PyAnnote 3.0 speaker change detection + WeSpeaker ResNet34-LM + ECAPA-TDNN
         * gender analysis for a Live Translate audio window in the background speaker worker.
         */
        async analyzeLiveSpeakerWindow(windowStartSec, pcm16Int16B64, needGender = true, segmentBounds = null) {
            if (!pcm16Int16B64 || typeof pcm16Int16B64 !== 'string') {
                return { winStartSec: Number(windowStartSec) || 0, winEndSec: Number(windowStartSec) || 0, changePoints: [], changeSpans: [], turns: [] };
            }
            const workerPromise = this.postSpeakerWorker({
                action: 'ANALYZE_LIVE_WINDOW',
                windowStartSec: Number(windowStartSec) || 0,
                pcm16Int16B64,
                needGender: needGender !== false,
                segmentBounds: Array.isArray(segmentBounds) ? segmentBounds : [],
                performanceMode: Boolean(this.performanceMode)
            });
            if (workerPromise) return workerPromise;
            return { winStartSec: Number(windowStartSec) || 0, winEndSec: Number(windowStartSec) || 0, changePoints: [], changeSpans: [], turns: [] };
        }

        /**
         * Audits synthesized 24kHz Gemini Live clone audio with ECAPA-TDNN (~15ms on worker thread)
         * to catch thin-male->female (or female->male) zero-shot cloning flips before playback.
         */
        async auditLiveOutputGender(pcm, sampleRate = 24000) {
            if (!pcm || pcm.length < Math.round(sampleRate * 0.55) || !LiveTranslateApi) return null;
            const sr = Math.max(16000, Number(sampleRate) || 24000);
            const maxSrcLen = Math.min(pcm.length, Math.round(sr * 3.2));
            const startOff = pcm.length > maxSrcLen ? Math.floor((pcm.length - maxSrcLen) * 0.35) : 0;
            const outLen = Math.floor((maxSrcLen * 16000) / sr);
            if (outLen < 6400) return null;
            const pcm16 = new Float32Array(outLen);
            const ratio = sr / 16000;
            for (let i = 0; i < outLen; i += 1) {
                const pos = startOff + i * ratio;
                const idx = Math.floor(pos);
                const frac = pos - idx;
                const s0 = pcm[idx] || 0;
                const s1 = pcm[Math.min(pcm.length - 1, idx + 1)] || s0;
                pcm16[i] = s0 + (s1 - s0) * frac;
            }
            const pcm16Int16B64 = LiveTranslateApi.bytesToBase64(LiveTranslateApi.float32ToInt16PcmBytes(pcm16));
            const resList = await this.classifySpeakerGenders([{ uid: 1, pcm16Int16B64 }]).catch(() => []);
            if (Array.isArray(resList) && resList[0] && Number.isFinite(resList[0].logitDiff)) {
                return resList[0];
            }
            return null;
        }

        async getVoiceStyle(voiceId) {
            const vId = normalizeDubVoiceId(voiceId || this.activeVoiceId);
            if (this.voiceStyleMap.has(vId)) return this.voiceStyleMap.get(vId);
            if (this.voiceStylePromises.has(vId)) return this.voiceStylePromises.get(vId);

            const p = (async () => {
                const relPath = VOICE_STYLE_PATHS[vId] || VOICE_STYLE_PATHS.m1;
                let voiceData;
                const dl = globalThis.FixYtSubModelDownloader;
                if (dl && typeof dl.resolveAssetArrayBuffer === 'function') {
                    const buf = await dl.resolveAssetArrayBuffer(relPath);
                    voiceData = JSON.parse(new TextDecoder().decode(buf));
                } else {
                    const r = await fetch(chrome.runtime.getURL(relPath));
                    if (!r.ok) throw new Error(`Missing voice style ${relPath}`);
                    voiceData = await r.json();
                }
                const styleTtlTensor = new ortRuntime.Tensor(
                    voiceData.style_ttl.type || 'float32',
                    Float32Array.from(voiceData.style_ttl.data.flat(Infinity)),
                    voiceData.style_ttl.dims
                );
                const styleDpTensor = new ortRuntime.Tensor(
                    voiceData.style_dp.type || 'float32',
                    Float32Array.from(voiceData.style_dp.data.flat(Infinity)),
                    voiceData.style_dp.dims
                );
                const entry = { styleTtlTensor, styleDpTensor };
                this.voiceStyleMap.set(vId, entry);
                this.trimVoiceStyleMap(vId);
                return entry;
            })();
            this.voiceStylePromises.set(vId, p);
            try {
                return await p;
            } finally {
                this.voiceStylePromises.delete(vId);
            }
        }

        async releaseSessionSet(sessions) {
            if (!sessions || typeof sessions !== 'object') return;
            const list = [sessions.dpOrt, sessions.textEncOrt, sessions.vectorEstOrt, sessions.vocoderOrt];
            for (const s of list) {
                if (s && typeof s.release === 'function') {
                    try { await s.release(); } catch (_e) { }
                }
            }
        }

        async createSessionsForEp(ep, modelSources) {
            const opts = { executionProviders: [ep], graphOptimizationLevel: 'all', logSeverityLevel: 3, logVerbosityLevel: 0 };
            const created = [];
            const loadOne = async (src) => {
                let sess;
                if (typeof src === 'string') {
                    sess = await ortRuntime.InferenceSession.create(src, opts);
                } else {
                    const dl = globalThis.FixYtSubModelDownloader;
                    const buf = await dl.resolveAssetArrayBuffer(src.relPath);
                    sess = await ortRuntime.InferenceSession.create(new Uint8Array(buf), opts);
                }
                created.push(sess);
                return sess;
            };
            // Load sequentially from extension URLs (or Cache API buffers) to avoid WebGPU concurrent-create error & 400MB JS buffer spike.
            // Release any partially created sessions on error so fallback to WASM never double-allocates VRAM/RAM.
            try {
                const dpOrt = await loadOne(modelSources.dp);
                const textEncOrt = await loadOne(modelSources.textEnc);
                const vectorEstOrt = await loadOne(modelSources.vectorEst);
                const vocoderOrt = await loadOne(modelSources.vocoder);
                return { dpOrt, textEncOrt, vectorEstOrt, vocoderOrt };
            } catch (err) {
                for (const s of created) {
                    if (s && typeof s.release === 'function') {
                        try { await s.release(); } catch (_e) { }
                    }
                }
                throw err;
            }
        }

        async ensureReady(voiceId, updateActiveVoice = true, options = null) {
            const targetVoice = normalizeDubVoiceId(voiceId || this.activeVoiceId);
            if (options && options.forceWasm) {
                this.forceWasm = true;
            }
            if (updateActiveVoice) {
                this.activeVoiceId = targetVoice;
            }
            if (this.dpOrt && this.textEncOrt && this.vectorEstOrt && this.vocoderOrt && this.cfgs && this.indexer) {
                await this.getVoiceStyle(targetVoice);
                return;
            }
            if (this.initPromise) {
                await this.initPromise;
                await this.getVoiceStyle(targetVoice);
                return;
            }

            const forceWasmNow = Boolean(this.forceWasm);
            this.initPromise = (async () => {
                try {
                    if (ortRuntime && ortRuntime.env && ortRuntime.env.wasm) {
                        ortRuntime.env.wasm.wasmPaths = chrome.runtime.getURL('tts/');
                    }

                    const dl = globalThis.FixYtSubModelDownloader;
                    const bundled = dl && typeof dl.hasBundledModels === 'function'
                        ? await dl.hasBundledModels()
                        : true;

                    const fetchJson = async (relPath) => {
                        if (!bundled && dl && typeof dl.resolveAssetArrayBuffer === 'function') {
                            const buf = await dl.resolveAssetArrayBuffer(relPath);
                            return JSON.parse(new TextDecoder().decode(buf));
                        }
                        const r = await fetch(chrome.runtime.getURL(relPath));
                        if (!r.ok) throw new Error(`Missing config ${relPath}`);
                        return r.json();
                    };

                    const [cfgs, indexer] = await Promise.all([
                        fetchJson('tts/supertonic3/tts.json'),
                        fetchJson('tts/supertonic3/unicode_indexer.json'),
                        this.getVoiceStyle(targetVoice)
                    ]);

                    this.cfgs = cfgs;
                    this.indexer = indexer;

                    const modelUrls = bundled
                        ? {
                            dp: chrome.runtime.getURL('tts/supertonic3/duration_predictor.onnx'),
                            textEnc: chrome.runtime.getURL('tts/supertonic3/text_encoder.onnx'),
                            vectorEst: chrome.runtime.getURL('tts/supertonic3/vector_estimator.onnx'),
                            vocoder: chrome.runtime.getURL('tts/supertonic3/vocoder.onnx')
                        }
                        : {
                            dp: { relPath: 'tts/supertonic3/duration_predictor.onnx' },
                            textEnc: { relPath: 'tts/supertonic3/text_encoder.onnx' },
                            vectorEst: { relPath: 'tts/supertonic3/vector_estimator.onnx' },
                            vocoder: { relPath: 'tts/supertonic3/vocoder.onnx' }
                        };

                    let useWebGpu = !forceWasmNow
                        && Boolean(typeof navigator !== 'undefined' && navigator.gpu && typeof navigator.gpu.requestAdapter === 'function');
                    if (useWebGpu) {
                        try {
                            const adapter = await navigator.gpu.requestAdapter();
                            if (!adapter) useWebGpu = false;
                        } catch (e) {
                            useWebGpu = false;
                        }
                    }

                    let sessions = null;
                    if (useWebGpu) {
                        let webGpuSessions = null;
                        try {
                            webGpuSessions = await this.createSessionsForEp('webgpu', modelUrls);
                            this.activeEp = 'webgpu';
                            this.stepsPerUtterance = this.getStepsPerUtterance();
                            this.dpOrt = webGpuSessions.dpOrt;
                            this.textEncOrt = webGpuSessions.textEncOrt;
                            this.vectorEstOrt = webGpuSessions.vectorEstOrt;
                            this.vocoderOrt = webGpuSessions.vocoderOrt;
                            // Validate full WebGPU shader pipeline execution inside try/catch so Dawn WGSL failures cleanly fall back to WASM
                            await this.synthesizeUncached('a.', 0.4, null, false, 1, false, this.activeVoiceId);
                            sessions = webGpuSessions;
                        } catch (e) {
                            useWebGpu = false;
                            this.forceWasm = true;
                            this.dpOrt = null;
                            this.textEncOrt = null;
                            this.vectorEstOrt = null;
                            this.vocoderOrt = null;
                            await this.releaseSessionSet(webGpuSessions);
                            sessions = null;
                        }
                    }
                    if (!sessions) {
                        sessions = await this.createSessionsForEp('wasm', modelUrls);
                        this.activeEp = 'wasm';
                        this.stepsPerUtterance = this.getStepsPerUtterance();
                        this.dpOrt = sessions.dpOrt;
                        this.textEncOrt = sessions.textEncOrt;
                        this.vectorEstOrt = sessions.vectorEstOrt;
                        this.vocoderOrt = sessions.vocoderOrt;
                        await this.synthesizeUncached('a.', 0.4, null, false, 1, false, this.activeVoiceId);
                    }

                    try { ensureAudioContext(); } catch (_e) { }
                } catch (err) {
                    this.dpOrt = null;
                    this.textEncOrt = null;
                    this.vectorEstOrt = null;
                    this.vocoderOrt = null;
                    this.initPromise = null;
                    throw err;
                }
            })();

            await this.initPromise;
            await this.getVoiceStyle(targetVoice);
        }

        getCacheKey(normKey, targetSec, voiceId, tempoScale = 1.0) {
            const vId = normalizeDubVoiceId(voiceId || this.activeVoiceId);
            const bucket = Math.round(Math.max(0.3, targetSec) * 5);
            const tBucket = Math.round(normalizeSpeakerTempo(tempoScale) * 20);
            return `${vId}|t${tBucket}|${normKey}|${bucket}`;
        }

        getCached(normKey, targetSec, voiceId, tempoScale = 1.0) {
            const vId = normalizeDubVoiceId(voiceId || this.activeVoiceId);
            const bucket = Math.round(Math.max(0.3, targetSec) * 5);
            const tBucket = Math.round(normalizeSpeakerTempo(tempoScale) * 20);
            const exactKey = `${vId}|t${tBucket}|${normKey}|${bucket}`;
            let hitKey = this.pcmCache.has(exactKey) ? exactKey : '';
            if (!hitKey) {
                // Reuse nearby prefetched bucket if lateOffsetSec nudged target duration across a 0.2s boundary
                for (const delta of [1, -1, 2, -2, 3]) {
                    const altKey = `${vId}|t${tBucket}|${normKey}|${Math.max(1, bucket + delta)}`;
                    if (this.pcmCache.has(altKey)) {
                        hitKey = altKey;
                        break;
                    }
                }
            }
            if (!hitKey) return null;
            const hit = this.pcmCache.get(hitKey);
            this.pcmCache.delete(hitKey);
            this.pcmCache.set(hitKey, hit);
            return hit;
        }

        putCache(normKey, targetSec, entry, voiceId, tempoScale = 1.0) {
            const key = this.getCacheKey(normKey, targetSec, voiceId, tempoScale);
            if (this.pcmCache.has(key)) this.pcmCache.delete(key);
            this.pcmCache.set(key, entry);
            this.trimPcmCacheLimits();
        }

        async disposeSpeakerResources() {
            this.terminateSpeakerWorker();
            const sessions = [this.speakerOrt, this.segOrt, this.genderOrt];
            this.speakerOrt = null;
            this.speakerInitPromise = null;
            this.segOrt = null;
            this.segInitPromise = null;
            this.genderOrt = null;
            this.genderInitPromise = null;
            for (const s of sessions) {
                if (s && typeof s.release === 'function') {
                    try { await s.release(); } catch (e) { }
                }
            }
        }

        async dispose() {
            this.voiceResetEpoch += 1;
            this.clearQueues(true);
            clearQueuedClips();
            this.pcmCache.clear();
            this.initPromise = null;
            this.cfgs = null;
            this.indexer = null;
            for (const entry of this.voiceStyleMap.values()) {
                safeDispose(entry.styleTtlTensor);
                safeDispose(entry.styleDpTensor);
            }
            this.voiceStyleMap.clear();
            this.voiceStylePromises.clear();

            await this.disposeSpeakerResources();
            const sessions = [this.dpOrt, this.textEncOrt, this.vectorEstOrt, this.vocoderOrt, this.mdxOrt];
            this.dpOrt = null;
            this.textEncOrt = null;
            this.vectorEstOrt = null;
            this.vocoderOrt = null;
            this.mdxOrt = null;
            this.mdxInitPromise = null;
            this.mdxEp = '';
            for (const s of sessions) {
                if (s && typeof s.release === 'function') {
                    try { await s.release(); } catch (e) { }
                }
            }
        }

        /**
         * Lazily downloads (with Cache API persistence) and initializes UVR-MDX-NET-Inst_Main
         * on WebGPU for experimental background vocal removal. Requires a WebGPU adapter so
         * CPU-only systems never stall playback.
         */
        async ensureMdxModel(tabId) {
            const mdxApi = globalThis.FixYtSubMdxVocalRemover;
            if (!mdxApi) {
                return { ok: false, reason: 'missing_module', message: 'MDX-Net modülü yüklenemedi' };
            }
            if (this.mdxOrt) {
                return { ok: true, ep: this.mdxEp || 'webgpu', cached: true };
            }
            if (this.mdxInitPromise) {
                return this.mdxInitPromise;
            }
            this.mdxInitPromise = (async () => {
                try {
                    let hasGpu = Boolean(typeof navigator !== 'undefined' && navigator.gpu && typeof navigator.gpu.requestAdapter === 'function');
                    if (hasGpu) {
                        try {
                            const adapter = await navigator.gpu.requestAdapter();
                            if (!adapter) hasGpu = false;
                        } catch (_e) {
                            hasGpu = false;
                        }
                    }
                    if (!hasGpu) {
                        return { ok: false, reason: 'no_webgpu', message: 'MDX-Net için WebGPU destekli GPU gerekli' };
                    }

                    const modelUrl = mdxApi.MDX_MODEL_URL;
                    const cacheName = mdxApi.MDX_CACHE_NAME;
                    const cacheAvailable = typeof caches !== 'undefined' && typeof caches.open === 'function';
                    let modelBuf = null;
                    let fromCache = false;

                    if (cacheAvailable) {
                        try {
                            const cache = await caches.open(cacheName);
                            const cached = await cache.match(modelUrl);
                            if (cached && cached.ok) {
                                modelBuf = await cached.arrayBuffer();
                                fromCache = true;
                            }
                        } catch (_e) { }
                    }

                    if (!modelBuf) {
                        if (tabId !== undefined) {
                            emitEventToTab(tabId, { event: 'mdx_progress', pct: 0, received: 0, total: 52786726 });
                        }
                        const resp = await fetch(modelUrl);
                        if (!resp || !resp.ok) {
                            return { ok: false, reason: 'download_failed', message: `MDX-Net indirilemedi (HTTP ${resp ? resp.status : 'ağ'})` };
                        }
                        const total = Number(resp.headers.get('content-length') || 52786726);
                        if (resp.body && typeof resp.body.getReader === 'function') {
                            const reader = resp.body.getReader();
                            const chunks = [];
                            let received = 0;
                            let lastPct = -1;
                            while (true) {
                                const { done, value } = await reader.read();
                                if (done) break;
                                if (value) {
                                    chunks.push(value);
                                    received += value.byteLength;
                                    const pct = total > 0 ? Math.min(99, Math.floor((received / total) * 100)) : 0;
                                    if (tabId !== undefined && pct !== lastPct && (pct - lastPct >= 4 || pct === 99)) {
                                        lastPct = pct;
                                        emitEventToTab(tabId, { event: 'mdx_progress', pct, received, total });
                                    }
                                }
                            }
                            const merged = new Uint8Array(received);
                            let off = 0;
                            for (const c of chunks) {
                                merged.set(c, off);
                                off += c.byteLength;
                            }
                            modelBuf = merged.buffer;
                        } else {
                            modelBuf = await resp.arrayBuffer();
                        }

                        if (cacheAvailable && modelBuf && modelBuf.byteLength > 1000000) {
                            try {
                                const cache = await caches.open(cacheName);
                                await cache.put(modelUrl, new Response(modelBuf.slice(0), {
                                    status: 200,
                                    headers: { 'Content-Type': 'application/octet-stream' }
                                }));
                            } catch (_e) { }
                        }
                    }

                    if (!modelBuf || modelBuf.byteLength < 1000000) {
                        return { ok: false, reason: 'corrupt_model', message: 'MDX-Net model dosyası eksik' };
                    }
                    if (tabId !== undefined) {
                        emitEventToTab(tabId, { event: 'mdx_progress', pct: 100, received: modelBuf.byteLength, total: modelBuf.byteLength });
                    }

                    const sess = await this.runWithWebGpuLock(async () => {
                        while (this.pendingPlayJob) {
                            await new Promise((r) => setTimeout(r, 20));
                        }
                        return ortRuntime.InferenceSession.create(new Uint8Array(modelBuf), {
                            executionProviders: ['webgpu'],
                            graphOptimizationLevel: 'extended',
                            logSeverityLevel: 3,
                            logVerbosityLevel: 0
                        });
                    });
                    modelBuf = null;
                    this.mdxOrt = sess;
                    this.mdxEp = 'webgpu';
                    return { ok: true, ep: 'webgpu', cached: fromCache };
                } catch (err) {
                    return { ok: false, reason: 'init_failed', message: (err && err.message) || 'MDX-Net başlatılamadı' };
                } finally {
                    this.mdxInitPromise = null;
                }
            })();
            return this.mdxInitPromise;
        }

        async disposeMdxModel() {
            return this.runWithWebGpuLock(async () => {
                const sess = this.mdxOrt;
                this.mdxOrt = null;
                this.mdxInitPromise = null;
                this.mdxEp = '';
                if (sess && typeof sess.release === 'function') {
                    try { await sess.release(); } catch (_e) { }
                }
            });
        }

        /**
         * Runs UVR-MDX-NET-Inst_Main on one pre-buffered stereo chunk (up to 5.92s at 44.1 kHz).
         * Always yields to urgent Supertonic PLAY jobs so live dubbing never stalls.
         */
        async separateMdxChunk(pcmB64, sampleRate, slotIdx, startSec, outSamples, tabId) {
            const mdxApi = globalThis.FixYtSubMdxVocalRemover;
            if (!mdxApi || !pcmB64) return { ok: false, reason: 'invalid_input' };
            if (!this.mdxOrt) {
                const initRes = await this.ensureMdxModel(tabId);
                if (!initRes || !initRes.ok || !this.mdxOrt) return initRes || { ok: false, reason: 'not_ready' };
            }

            const runTask = async () => {
                if (!this.mdxOrt) return { ok: false, reason: 'disposed' };
                while (this.pendingPlayJob) {
                    await new Promise((r) => setTimeout(r, 15));
                }
                if (!this.mdxOrt) return { ok: false, reason: 'disposed' };

                const t0 = performance.now();
                const decoded = mdxApi.decodeStereoInt16Base64ToFloat32(pcmB64);
                if (!decoded.left || decoded.left.length < 1024) return { ok: false, reason: 'too_short' };

                const srcRate = Number(sampleRate) || mdxApi.MDX_SR;
                const resampled = srcRate === mdxApi.MDX_SR
                    ? decoded
                    : mdxApi.resampleStereo(decoded.left, decoded.right, srcRate, mdxApi.MDX_SR);
                const validSamples = Math.min(mdxApi.MDX_CHUNK_SAMPLES, Math.max(1024, Number(outSamples) || resampled.left.length));
                const inpData = mdxApi.stftStereoToMdxTensor(resampled.left, resampled.right);
                // Yield one turn between CPU STFT and GPU dispatch so offscreen dubbing audio timers never stutter
                await new Promise((r) => setTimeout(r, 0));

                while (this.pendingPlayJob || this.isWorkerRunning) {
                    await new Promise((r) => setTimeout(r, 20));
                }
                if (!this.mdxOrt) return { ok: false, reason: 'disposed' };

                const inName = (this.mdxOrt.inputNames && this.mdxOrt.inputNames[0]) || 'input';
                const outName = (this.mdxOrt.outputNames && this.mdxOrt.outputNames[0]) || 'output';
                let outData = null;
                try {
                    outData = await this.runWithWebGpuLock(async () => {
                        if (!this.mdxOrt) return null;
                        const inpT = new ortRuntime.Tensor('float32', inpData, [1, 4, mdxApi.MDX_DIM_F, mdxApi.MDX_DIM_T]);
                        let outMap = null;
                        try {
                            outMap = await this.mdxOrt.run({ [inName]: inpT });
                            const outT = outMap && (outMap[outName] || outMap[Object.keys(outMap)[0]]);
                            return outT && outT.data ? new Float32Array(outT.data) : null;
                        } finally {
                            safeDispose(inpT);
                            disposeTensorMap(outMap);
                        }
                    });
                } catch (err) {
                    return { ok: false, reason: 'infer_failed', message: (err && err.message) || 'MDX-Net WebGPU hatası' };
                }
                if (!outData) return { ok: false, reason: 'empty_output' };
                await new Promise((r) => setTimeout(r, 0));
                const inst = mdxApi.istftMdxTensorToStereo(outData, validSamples, mdxApi.MDX_COMPENSATE);
                const outB64 = mdxApi.encodeStereoFloat32ToInt16Base64(inst.left, inst.right);
                return {
                    ok: true,
                    slotIdx,
                    startSec,
                    sampleRate: mdxApi.MDX_SR,
                    durationSec: validSamples / mdxApi.MDX_SR,
                    pcmB64: outB64,
                    inferMs: Math.round(performance.now() - t0)
                };
            };

            const next = this.mdxRunMutex.then(runTask, runTask);
            this.mdxRunMutex = next.then(() => { }, () => { });
            return next;
        }

        async synthesizeUncached(rawText, targetDurationSec, isStaleFn, adjustForLiveDelay = false, stepOverride = 0, keepContinuation = false, voiceId = null, parallelWaitSec = 0, speakerTempo = 1.0) {
            return this.runWithWebGpuLock(() => this._synthesizeUncachedInner(
                rawText, targetDurationSec, isStaleFn, adjustForLiveDelay, stepOverride, keepContinuation, voiceId, parallelWaitSec, speakerTempo
            ));
        }

        async _synthesizeUncachedInner(rawText, targetDurationSec, isStaleFn, adjustForLiveDelay = false, stepOverride = 0, keepContinuation = false, voiceId = null, parallelWaitSec = 0, speakerTempo = 1.0) {
            const cfgs = this.cfgs;
            if (!cfgs || !this.dpOrt || !this.textEncOrt || !this.vectorEstOrt || !this.vocoderOrt) {
                return null;
            }
            const targetVoice = normalizeDubVoiceId(voiceId || this.activeVoiceId);
            const safeTempo = normalizeSpeakerTempo(speakerTempo);
            const voiceStyle = await this.getVoiceStyle(targetVoice);
            if (!voiceStyle || !voiceStyle.styleDpTensor || !voiceStyle.styleTtlTensor) {
                return null;
            }
            const sr = cfgs.ae.sample_rate;
            const chunksPrepared = typeof prepareSupertonicChunks === 'function';
            const chunks = chunksPrepared
                ? prepareSupertonicChunks(rawText, 'tr')
                : chunkSupertonicText(rawText);
            if (chunks.length === 0) return { pcm: null, durationSec: 0, sampleRate: sr };

            const stageStartMs = performance.now();
            const stage1Items = [];
            let totalRawDurSec = 0;
            const pcmParts = [];

            try {
                for (let cIdx = 0; cIdx < chunks.length; cIdx += 1) {
                    if (isStaleFn && isStaleFn()) return null;
                    const isLastChunk = cIdx === chunks.length - 1;
                    const encoded = encodeSupertonicInputs(chunks[cIdx], this.indexer, 'tr', isLastChunk ? keepContinuation : false, chunksPrepared);
                    if (encoded.length === 0) continue;

                    const textIdsT = new ortRuntime.Tensor('int64', encoded.ids, [1, encoded.length]);
                    const textMaskT = new ortRuntime.Tensor('float32', encoded.mask, [1, 1, encoded.length]);
                    const item = { textIdsT, textMaskT, rawDur: 0.8 };
                    stage1Items.push(item);

                    let dpRes = null;
                    try {
                        dpRes = await this.dpOrt.run({
                            text_ids: textIdsT,
                            style_dp: voiceStyle.styleDpTensor,
                            text_mask: textMaskT
                        });
                        item.rawDur = Math.max(0.18, Number(dpRes.duration.data[0]) || 0.8);
                    } finally {
                        disposeTensorMap(dpRes);
                    }
                    totalRawDurSec += item.rawDur;
                }

                if (stage1Items.length === 0) return { pcm: null, durationSec: 0, sampleRate: sr };

                const interChunkGapSec = stage1Items.length > 1 ? 0.08 * (stage1Items.length - 1) : 0;
                let effectiveTarget = targetDurationSec;
                if (adjustForLiveDelay) {
                    const elapsedSec = (performance.now() - stageStartMs) / 1000;
                    const estRenderSec = this.activeEp === 'webgpu' ? 0.18 : 0.62;
                    const extraRenderDelay = Math.max(0, (elapsedSec + estRenderSec) - Math.max(0, parallelWaitSec || 0));
                    effectiveTarget = Math.max(0.35, targetDurationSec - extraRenderDelay);
                }
                const durationFactor = computeSupertonicDurationFactor(totalRawDurSec, effectiveTarget, interChunkGapSec, safeTempo);
                const totalStep = stepOverride > 0 ? stepOverride : this.getStepsPerUtterance();

                for (let cIdx = 0; cIdx < stage1Items.length; cIdx += 1) {
                    const { textIdsT, textMaskT, rawDur } = stage1Items[cIdx];
                    let textEncRes = null;
                    let latentMaskT = null;
                    let totalStepT = null;
                    try {
                        if (isStaleFn && isStaleFn()) return null;
                        const durSec = Math.max(0.18, rawDur * durationFactor);
                        textEncRes = await this.textEncOrt.run({
                            text_ids: textIdsT,
                            style_ttl: voiceStyle.styleTtlTensor,
                            text_mask: textMaskT
                        });
                        const textEmbT = textEncRes.text_emb;

                        const { latentBuffer, latentMask, latentDim, latentLen } = sampleSupertonicLatent(durSec, cfgs, cIdx + 1);
                        const latentShape = [1, latentDim, latentLen];
                        latentMaskT = new ortRuntime.Tensor('float32', latentMask, [1, 1, latentLen]);
                        totalStepT = new ortRuntime.Tensor('float32', new Float32Array([totalStep]), [1]);

                        for (let step = 0; step < totalStep; step += 1) {
                            if (isStaleFn && isStaleFn()) return null;
                            const noisyLatentT = new ortRuntime.Tensor('float32', latentBuffer, latentShape);
                            const stepT = new ortRuntime.Tensor('float32', new Float32Array([step]), [1]);
                            let veRes = null;
                            try {
                                veRes = await this.vectorEstOrt.run({
                                    noisy_latent: noisyLatentT,
                                    text_emb: textEmbT,
                                    style_ttl: voiceStyle.styleTtlTensor,
                                    text_mask: textMaskT,
                                    latent_mask: latentMaskT,
                                    total_step: totalStepT,
                                    current_step: stepT
                                });
                                latentBuffer.set(veRes.denoised_latent.data);
                            } finally {
                                safeDispose(noisyLatentT);
                                safeDispose(stepT);
                                disposeTensorMap(veRes);
                            }
                        }

                        if (isStaleFn && isStaleFn()) return null;
                        const finalLatentT = new ortRuntime.Tensor('float32', latentBuffer, latentShape);
                        let vocRes = null;
                        try {
                            vocRes = await this.vocoderOrt.run({ latent: finalLatentT });
                            const wavData = vocRes.wav_tts && vocRes.wav_tts.data;
                            const wavLen = wavData ? Math.min(wavData.length, Math.max(1, Math.floor(sr * durSec))) : 0;
                            if (wavLen > 0) {
                                pcmParts.push(new Float32Array(wavData.subarray(0, wavLen)));
                                if (cIdx < stage1Items.length - 1) {
                                    pcmParts.push(new Float32Array(Math.round(0.08 * sr)));
                                }
                            }
                        } finally {
                            safeDispose(finalLatentT);
                            disposeTensorMap(vocRes);
                        }
                    } finally {
                        safeDispose(latentMaskT);
                        safeDispose(totalStepT);
                        disposeTensorMap(textEncRes);
                    }
                }

                const totalLen = pcmParts.reduce((sum, arr) => sum + arr.length, 0);
                if (totalLen === 0) return { pcm: null, durationSec: 0, sampleRate: sr };
                const merged = new Float32Array(totalLen);
                let offset = 0;
                for (const arr of pcmParts) {
                    merged.set(arr, offset);
                    offset += arr.length;
                }

                const trimmed = trimAndFadePcm(merged, sr);
                let polished = trimmed;
                if (effectiveTarget > 0 && stepOverride === 0) {
                    polished = fitPcmToTarget(trimmed, sr, effectiveTarget);
                }
                const entry = {
                    pcm: polished,
                    basePcm: polished === trimmed ? null : trimmed,
                    sampleRate: sr,
                    durationSec: polished.length / sr
                };
                const cacheKeyText = preprocessSupertonicText(rawText, 'tr', keepContinuation);
                if (cacheKeyText && stepOverride === 0) {
                    this.putCache(cacheKeyText, targetDurationSec, entry, targetVoice, safeTempo);
                }
                return entry;
            } finally {
                // Always free every input tensor across all chunks even on mid-stream preemption
                for (const item of stage1Items) {
                    safeDispose(item.textIdsT);
                    safeDispose(item.textMaskT);
                }
            }
        }

        schedulePlay(job) {
            if (this.prefetchTimer) {
                clearTimeout(this.prefetchTimer);
                this.prefetchTimer = null;
            }
            if (this.pendingPlayJob && this.pendingPlayJob.resolve) {
                this.pendingPlayJob.resolve({ ok: false, superseded: true });
            }
            return new Promise((resolve) => {
                this.pendingPlayJob = { ...job, resolve };
                this.kickWorker();
            });
        }

        schedulePrefetch(job) {
            if (isVideoPaused) return Promise.resolve({ ok: true, skipped: true });
            const dup = this.pendingPrefetchQueue.some((q) => q.cueIdx === job.cueIdx && q.text === job.text && q.voiceId === job.voiceId && q.speakerTempo === job.speakerTempo);
            if (dup) return Promise.resolve({ ok: true });
            this.pendingPrefetchQueue.push(job);
            while (this.pendingPrefetchQueue.length > MAX_PREFETCH_QUEUE) {
                this.pendingPrefetchQueue.shift();
            }
            if (!this.isWorkerRunning && !this.prefetchTimer) {
                this.prefetchTimer = setTimeout(() => {
                    this.prefetchTimer = null;
                    this.kickWorker();
                }, 15);
            }
            return Promise.resolve({ ok: true });
        }

        clearQueues(clearPlay = true) {
            if (this.prefetchTimer) {
                clearTimeout(this.prefetchTimer);
                this.prefetchTimer = null;
            }
            if (clearPlay && this.pendingPlayJob && this.pendingPlayJob.resolve) {
                this.pendingPlayJob.resolve({ ok: false, cleared: true });
                this.pendingPlayJob = null;
            }
            this.pendingPrefetchQueue.length = 0;
        }

        async kickWorker() {
            if (this.isWorkerRunning || isVideoPaused) return;
            this.isWorkerRunning = true;
            try {
                while (!isVideoPaused && (this.pendingPlayJob || this.pendingPrefetchQueue.length > 0)) {
                    if (this.pendingPlayJob) {
                        const job = this.pendingPlayJob;
                        this.pendingPlayJob = null;

                        if (job.epoch !== playbackEpoch || isVideoPaused) {
                            job.resolve({ ok: false, stale: true });
                            continue;
                        }

                        const reqVoice = normalizeDubVoiceId(job.voiceId || this.activeVoiceId);
                        await this.ensureReady(reqVoice, true);
                        if (job.epoch !== playbackEpoch || isVideoPaused) {
                            job.resolve({ ok: false, stale: true });
                            continue;
                        }

                        const keepCont = Boolean(job.keepContinuation);
                        const normKey = preprocessSupertonicText(job.text, 'tr', keepCont);
                        if (!normKey) {
                            emitEventToTab(job.tabId, { event: 'ended', reason: 'empty', cueIdx: job.cueIdx, playGeneration: job.playGeneration });
                            job.resolve({ ok: true, durationSec: 0 });
                            continue;
                        }

                        const activeVoice = getActivePlaybackVoice();
                        const sameVoiceActive = Boolean(activeSource && (!activeVoice || activeVoice === reqVoice));
                        const totalRemBefore = sameVoiceActive ? getTotalRemainingPlaybackSec() : 0;
                        const willQueueBefore = totalRemBefore > 0.04 && totalRemBefore <= MAX_NO_CHOP_SPILLOVER_SEC && queuedNextClips.length < MAX_QUEUED_CLIPS;
                        const preRemSpillover = willQueueBefore ? totalRemBefore : 0;
                        const catchupTarget = Math.max(0.35, job.targetDurationSec - preRemSpillover);

                        let entry = null;
                        const reqTempo = normalizeSpeakerTempo(job.speakerTempo);
                        const cached = this.getCached(normKey, job.targetDurationSec, reqVoice, reqTempo);
                        if (cached) {
                            const liveCatchupTarget = catchupTarget;
                            if (cached.durationSec > liveCatchupTarget + 0.025) {
                                const sourcePcm = cached.basePcm || cached.pcm;
                                const fittedPcm = fitPcmToTarget(sourcePcm, cached.sampleRate, liveCatchupTarget);
                                entry = {
                                    pcm: fittedPcm,
                                    basePcm: cached.basePcm || cached.pcm,
                                    sampleRate: cached.sampleRate,
                                    durationSec: fittedPcm.length / cached.sampleRate
                                };
                            } else {
                                entry = cached;
                            }
                        } else {
                            try {
                                entry = await this.synthesizeUncached(
                                    job.text,
                                    catchupTarget,
                                    () => job.epoch !== playbackEpoch || isVideoPaused,
                                    true,
                                    0,
                                    keepCont,
                                    reqVoice,
                                    preRemSpillover,
                                    reqTempo
                                );
                            } catch (_err) {
                                entry = null;
                            }
                        }

                        if (!entry || !entry.pcm) {
                            emitEventToTab(job.tabId, { event: 'ended', reason: 'stale_or_empty', cueIdx: job.cueIdx, playGeneration: job.playGeneration });
                            job.resolve({ ok: false, stale: true });
                            continue;
                        }
                        if (audioCtx && audioCtx.state !== 'running') {
                            await ensureAudioContextReady();
                        }
                        if (job.epoch !== playbackEpoch) {
                            job.resolve({ ok: false, stale: true });
                            continue;
                        }
                        if (isVideoPaused) {
                            clearQueuedClips();
                            stopEpoch += 1;
                            pendingPausedClip = {
                                entry,
                                targetDurationSec: catchupTarget,
                                meta: { tabId: job.tabId, cueIdx: job.cueIdx, playGeneration: job.playGeneration, epoch: job.epoch, stopEpoch, voice: reqVoice }
                            };
                            job.resolve({ ok: true, pausedDeferred: true });
                            continue;
                        }

                        const remNow = getTotalRemainingPlaybackSec();
                        const postVoice = getActivePlaybackVoice();
                        const allowSameSpeakerSpill = Boolean(activeSource && (!postVoice || postVoice === reqVoice));
                        if (allowSameSpeakerSpill && remNow > 0.04 && remNow <= MAX_NO_CHOP_SPILLOVER_SEC && queuedNextClips.length < MAX_QUEUED_CLIPS) {
                            const finalQueueTarget = Math.max(0.35, job.targetDurationSec - remNow);
                            if (entry.durationSec > finalQueueTarget + 0.03) {
                                const refitPcm = fitPcmToTarget(entry.basePcm || entry.pcm, entry.sampleRate, finalQueueTarget);
                                entry = {
                                    pcm: refitPcm,
                                    basePcm: entry.basePcm || entry.pcm,
                                    sampleRate: entry.sampleRate,
                                    durationSec: refitPcm.length / entry.sampleRate
                                };
                            }
                            const clipMeta = { tabId: job.tabId, cueIdx: job.cueIdx, playGeneration: job.playGeneration, epoch: job.epoch, stopEpoch, voice: reqVoice };
                            queuedNextClips.push({ entry, targetDurationSec: finalQueueTarget, meta: clipMeta });
                            job.resolve({ ok: true, queuedSeamless: true, durationSec: entry.durationSec, cached: Boolean(cached), ep: this.activeEp, voice: reqVoice });
                        } else {
                            clearQueuedClips();
                            stopEpoch += 1;
                            const wallElapsedSec = job.sentWallMs > 0
                                ? Math.max(0, Math.min(8.0, (Date.now() - job.sentWallMs) / 1000))
                                : 0;
                            if (wallElapsedSec > Math.max(0.45, catchupTarget - 0.18)) {
                                // Video already passed this cue while cold WebGPU/ONNX woke up; skip instead of drifting into the next cue
                                emitEventToTab(job.tabId, { event: 'ended', reason: 'skipped_late', cueIdx: job.cueIdx, playGeneration: job.playGeneration });
                                job.resolve({ ok: true, skippedLate: true, durationSec: 0, cached: Boolean(cached), ep: this.activeEp, voice: reqVoice });
                                continue;
                            }
                            let playEntry = entry;
                            let finalBudget = catchupTarget;
                            let startOffSec = 0;
                            if (job.replayAfterPause && job.cueOffsetSec > 0.25 && job.fullWindowSec > 0.8) {
                                const propOff = Math.min(Math.max(0, playEntry.durationSec - 0.35), (job.cueOffsetSec / job.fullWindowSec) * playEntry.durationSec);
                                if (propOff > 0.12 && (playEntry.durationSec - propOff) >= 0.32) {
                                    startOffSec = propOff;
                                }
                            }
                            if (wallElapsedSec > 0.14) {
                                finalBudget = Math.max(0.32, catchupTarget - wallElapsedSec);
                                if (startOffSec === 0 && playEntry.durationSec > finalBudget + 0.04) {
                                    const srcPcm = playEntry.basePcm || playEntry.pcm;
                                    const refitPcm = fitPcmToTarget(srcPcm, playEntry.sampleRate, finalBudget);
                                    playEntry = {
                                        pcm: refitPcm,
                                        basePcm: srcPcm,
                                        sampleRate: playEntry.sampleRate,
                                        durationSec: refitPcm.length / playEntry.sampleRate
                                    };
                                }
                            }
                            const clipMeta = { tabId: job.tabId, cueIdx: job.cueIdx, playGeneration: job.playGeneration, epoch: job.epoch, stopEpoch, voice: reqVoice };
                            const started = playClipFromEntry(playEntry, startOffSec, finalBudget, clipMeta, false);
                            if (!started) {
                                emitEventToTab(job.tabId, { event: 'ended', reason: 'play_error', cueIdx: job.cueIdx, playGeneration: job.playGeneration });
                            }
                            job.resolve({ ok: started, durationSec: playEntry.durationSec, cached: Boolean(cached), ep: this.activeEp, voice: reqVoice });
                        }
                    } else if (!isVideoPaused && this.pendingPrefetchQueue.length > 0) {
                        const pf = this.pendingPrefetchQueue.shift();
                        if (pf.voiceEpoch !== this.voiceResetEpoch) continue;
                        const pfVoice = normalizeDubVoiceId(pf.voiceId || this.activeVoiceId);
                        await this.ensureReady(pfVoice, false);
                        if (this.pendingPlayJob || isVideoPaused || pf.voiceEpoch !== this.voiceResetEpoch) continue;
                        const keepContPf = Boolean(pf.keepContinuation);
                        const pfTempo = normalizeSpeakerTempo(pf.speakerTempo);
                        const normKey = preprocessSupertonicText(pf.text, 'tr', keepContPf);
                        if (!normKey) continue;
                        if (this.getCached(normKey, pf.targetDurationSec, pfVoice, pfTempo)) continue;
                        try {
                            await this.synthesizeUncached(
                                pf.text,
                                pf.targetDurationSec,
                                () => Boolean(this.pendingPlayJob) || isVideoPaused || pf.voiceEpoch !== this.voiceResetEpoch,
                                false,
                                0,
                                keepContPf,
                                pfVoice,
                                0,
                                pfTempo
                            );
                        } catch (_err) { }
                    }
                }
            } finally {
                this.isWorkerRunning = false;
                if (!isVideoPaused && (this.pendingPlayJob || this.pendingPrefetchQueue.length > 0)) {
                    this.kickWorker();
                }
            }
        }
    }

    const runner = new SupertonicDubRunner();
    const LiveTranslateApi = globalThis.FixYtSubLiveTranslate || null;
    const livePool = LiveTranslateApi ? new LiveTranslateApi.LiveKeyPool([]) : null;
    const liveCache = new Map();
    const liveInFlight = new Map();
    let liveEpoch = 0;

    // Persistent IndexedDB audio cache backing liveCache so AFK offscreen disposal or 5-min seek-back
    // restores already-dubbed Int16 clips in ~2ms with zero extra Gemini Live API calls.
    const LIVE_IDB_NAME = 'fysLiveAudioCacheDb';
    const LIVE_IDB_STORE = 'clips';
    const LIVE_IDB_MAX_ENTRIES = 600;
    let liveIdbPromise = null;

    function openLiveAudioIdb() {
        if (typeof indexedDB === 'undefined' || !indexedDB || typeof indexedDB.open !== 'function') {
            return Promise.resolve(null);
        }
        if (liveIdbPromise) return liveIdbPromise;
        liveIdbPromise = new Promise((resolve) => {
            try {
                const req = indexedDB.open(LIVE_IDB_NAME, 1);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains(LIVE_IDB_STORE)) {
                        const store = db.createObjectStore(LIVE_IDB_STORE, { keyPath: 'segKey' });
                        store.createIndex('savedAt', 'savedAt', { unique: false });
                    }
                };
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = () => resolve(null);
            } catch (_e) {
                resolve(null);
            }
        });
        return liveIdbPromise;
    }

    async function idbLoadLiveEntry(segKey) {
        if (!segKey) return null;
        const db = await openLiveAudioIdb();
        if (!db) return null;
        return await new Promise((resolve) => {
            try {
                const tx = db.transaction(LIVE_IDB_STORE, 'readonly');
                const req = tx.objectStore(LIVE_IDB_STORE).get(segKey);
                req.onsuccess = () => {
                    const rec = req.result;
                    if (!rec || !rec.pcmBuf) {
                        resolve(null);
                        return;
                    }
                    const pcm = rec.pcmBuf instanceof Int16Array
                        ? rec.pcmBuf
                        : new Int16Array(rec.pcmBuf);
                    const basePcm = rec.basePcmBuf
                        ? (rec.basePcmBuf instanceof Int16Array ? rec.basePcmBuf : new Int16Array(rec.basePcmBuf))
                        : null;
                    resolve({
                        pcm,
                        basePcm,
                        sampleRate: rec.sampleRate || 24000,
                        durationSec: rec.durationSec || 0,
                        rawDurationSec: rec.rawDurationSec || rec.durationSec || 0,
                        wsolaScale: rec.wsolaScale || 1.0,
                        leadDelaySec: rec.leadDelaySec || 0,
                        voiceName: rec.voiceName || '',
                        scriptMode: rec.scriptMode || '',
                        silent: Boolean(rec.silent),
                        noSpeechFromModel: Boolean(rec.noSpeechFromModel),
                        segStartSec: rec.segStartSec,
                        segEndSec: rec.segEndSec,
                        spokenText: rec.spokenText || '',
                        outputText: rec.outputText || '',
                        inputText: rec.inputText || '',
                        speechSpans: Array.isArray(rec.speechSpans) ? rec.speechSpans : [],
                        keyIndex: -1,
                        totalKeys: 1,
                        keyTail: 'idb',
                        attemptedKeys: [],
                        totalTokens: 0
                    });
                };
                req.onerror = () => resolve(null);
            } catch (_e) {
                resolve(null);
            }
        });
    }

    let idbLiveWriteCount = 0;

    function idbSaveLiveEntry(segKey, entry) {
        if (!segKey || !entry || entry.silent || !entry.pcm || entry.pcm.length === 0) return;
        openLiveAudioIdb().then((db) => {
            if (!db) return;
            try {
                const tx = db.transaction(LIVE_IDB_STORE, 'readwrite');
                const store = tx.objectStore(LIVE_IDB_STORE);
                const pcmI16 = entry.pcm instanceof Int16Array ? entry.pcm : float32ToInt16Compact(entry.pcm);
                const baseI16 = (entry.basePcm && entry.basePcm.length > 0)
                    ? (entry.basePcm instanceof Int16Array ? entry.basePcm : float32ToInt16Compact(entry.basePcm))
                    : null;
                const pcmBuf = (pcmI16.byteOffset === 0 && pcmI16.byteLength === pcmI16.buffer.byteLength)
                    ? pcmI16.buffer
                    : pcmI16.buffer.slice(pcmI16.byteOffset, pcmI16.byteOffset + pcmI16.byteLength);
                const basePcmBuf = baseI16
                    ? ((baseI16.byteOffset === 0 && baseI16.byteLength === baseI16.buffer.byteLength)
                        ? baseI16.buffer
                        : baseI16.buffer.slice(baseI16.byteOffset, baseI16.byteOffset + baseI16.byteLength))
                    : null;
                store.put({
                    segKey,
                    savedAt: Date.now(),
                    segStartSec: Number.isFinite(entry.segStartSec) ? entry.segStartSec : NaN,
                    segEndSec: Number.isFinite(entry.segEndSec) ? entry.segEndSec : NaN,
                    sampleRate: entry.sampleRate || 24000,
                    durationSec: entry.durationSec || 0,
                    rawDurationSec: entry.rawDurationSec || entry.durationSec || 0,
                    wsolaScale: entry.wsolaScale || 1.0,
                    leadDelaySec: entry.leadDelaySec || 0,
                    voiceName: entry.voiceName || '',
                    scriptMode: entry.scriptMode || '',
                    silent: false,
                    noSpeechFromModel: false,
                    spokenText: entry.spokenText || '',
                    outputText: entry.outputText || '',
                    inputText: entry.inputText || '',
                    speechSpans: Array.isArray(entry.speechSpans) ? entry.speechSpans : [],
                    pcmBuf,
                    basePcmBuf
                });
                idbLiveWriteCount += 1;
                if (idbLiveWriteCount % 16 === 0 && typeof store.count === 'function') {
                    const cntReq = store.count();
                    cntReq.onsuccess = () => {
                        const excess = (cntReq.result || 0) - LIVE_IDB_MAX_ENTRIES;
                        if (excess <= 0 || typeof store.index !== 'function') return;
                        const idx = store.index('savedAt');
                        let removed = 0;
                        if (typeof idx.openKeyCursor === 'function') {
                            const curReq = idx.openKeyCursor();
                            curReq.onsuccess = () => {
                                const cursor = curReq.result;
                                if (cursor && removed < excess) {
                                    store.delete(cursor.primaryKey);
                                    removed += 1;
                                    cursor.continue();
                                }
                            };
                        } else if (typeof idx.openCursor === 'function') {
                            const curReq = idx.openCursor();
                            curReq.onsuccess = () => {
                                const cursor = curReq.result;
                                if (cursor && removed < excess) {
                                    cursor.delete();
                                    removed += 1;
                                    cursor.continue();
                                }
                            };
                        }
                    };
                }
            } catch (_e) { }
        }).catch(() => { });
    }
    const liveVoicePreviewCache = new Map();
    let liveVoicePreviewSource = null;
    let liveVoicePreviewGen = 0;

    function stopLiveVoicePreview() {
        if (liveVoicePreviewSource) {
            const oldSrc = liveVoicePreviewSource;
            liveVoicePreviewSource = null;
            try { oldSrc.onended = null; } catch (_e) { }
            try { oldSrc.stop(); } catch (_e) { }
            try { oldSrc.disconnect(); } catch (_e) { }
        }
    }

    /**
     * Smoothly shortens awkward long simultaneous-interpreter thinking stalls (>=360 ms)
     * down to ~165 ms using 14 ms raised-cosine crossfades inside true silence
     * while preserving normal phrasing pauses (185-350 ms) and speaker cadence.
     */
    function smoothLiveThinkingPauses(pcm, sampleRate, maxKeepMs = 165, minGapMs = 360) {
        if (!pcm || pcm.length < 4096 || !Number.isFinite(sampleRate) || sampleRate < 16000) return pcm;
        const frameSamples = Math.max(1, Math.round(sampleRate * 0.005)); // 5ms
        const marginSamples = Math.round(sampleRate * 0.030);
        const minGapSamples = Math.round(sampleRate * (Math.max(200, minGapMs) / 1000));
        const keepSamples = Math.max(Math.round(sampleRate * 0.080), Math.round(sampleRate * (maxKeepMs / 1000)));
        const xfadeSamples = Math.min(Math.round(sampleRate * 0.014), Math.floor(keepSamples / 3));
        if (pcm.length <= marginSamples * 2 + minGapSamples) return pcm;

        const cuts = [];
        let runStart = -1;
        const silSumSqThr = 0.0038 * 0.0038 * frameSamples;
        for (let pos = marginSamples; pos + frameSamples <= pcm.length - marginSamples; pos += frameSamples) {
            let sumSq = 0;
            let pk = 0;
            for (let k = 0; k < frameSamples; k += 1) {
                const v = pcm[pos + k];
                const a = v < 0 ? -v : v;
                if (a > pk) pk = a;
                sumSq += v * v;
            }
            if (sumSq < silSumSqThr && pk < 0.012) {
                if (runStart < 0) runStart = pos;
            } else if (runStart >= 0) {
                const runLen = pos - runStart;
                if (runLen >= minGapSamples) {
                    const keepHead = Math.floor(keepSamples * 0.55);
                    const keepTail = keepSamples - keepHead;
                    const cutStart = runStart + keepHead;
                    const cutEnd = pos - keepTail;
                    if (cutEnd > cutStart + xfadeSamples * 2) {
                        cuts.push({ cutStart, cutEnd });
                    }
                }
                runStart = -1;
            }
        }
        if (cuts.length === 0) return pcm;

        let totalCut = 0;
        for (let i = 0; i < cuts.length; i += 1) {
            totalCut += (cuts[i].cutEnd - cuts[i].cutStart);
        }
        const out = new Float32Array(Math.max(1, pcm.length - totalCut));
        let srcPos = 0;
        let dstPos = 0;
        for (let i = 0; i < cuts.length; i += 1) {
            const { cutStart, cutEnd } = cuts[i];
            const headLen = Math.max(0, cutStart - srcPos);
            if (headLen > 0) {
                out.set(pcm.subarray(srcPos, cutStart), dstPos);
                dstPos += headLen;
            }
            // Crossfade across the seam to keep zero clicks
            const xf = Math.min(xfadeSamples, dstPos, pcm.length - cutEnd);
            for (let j = 0; j < xf; j += 1) {
                const w = 0.5 * (1 - Math.cos((Math.PI * (j + 1)) / (xf + 1)));
                const oldIdx = dstPos - xf + j;
                const newIdx = cutEnd - xf + j;
                if (oldIdx >= 0 && newIdx >= 0 && newIdx < pcm.length) {
                    out[oldIdx] = out[oldIdx] * (1 - w) + pcm[newIdx] * w;
                }
            }
            srcPos = cutEnd;
        }
        const tailLen = Math.max(0, pcm.length - srcPos);
        if (tailLen > 0) {
            out.set(pcm.subarray(srcPos), dstPos);
            dstPos += tailLen;
        }
        return dstPos < out.length ? out.subarray(0, dstPos) : out;
    }

    const SOFTEN_EQ_COEFF_CACHE = new Map();

    /**
     * Gentle 2nd-order peaking EQ (-2.5 dB @ 4.8 kHz, Q=0.9) that takes the piercing edge off
     * shrill/tinny zero-shot voice clones without dulling Turkish consonants.
     */
    function softenHarshHighsPcm(pcm, sampleRate, inPlace = false) {
        if (!pcm || pcm.length < 64 || !Number.isFinite(sampleRate) || sampleRate < 16000) return pcm;
        const f0 = 4800;
        if (f0 >= sampleRate * 0.42) return pcm;
        let coeff = SOFTEN_EQ_COEFF_CACHE.get(sampleRate);
        if (!coeff) {
            const gainDb = -2.5;
            const Q = 0.90;
            const A = Math.pow(10, gainDb / 40);
            const w0 = (2 * Math.PI * f0) / sampleRate;
            const cosW0 = Math.cos(w0);
            const alpha = Math.sin(w0) / (2 * Q);
            const a0 = 1 + alpha / A;
            coeff = {
                nb0: (1 + alpha * A) / a0,
                nb1: (-2 * cosW0) / a0,
                nb2: (1 - alpha * A) / a0,
                na1: (-2 * cosW0) / a0,
                na2: (1 - alpha / A) / a0
            };
            SOFTEN_EQ_COEFF_CACHE.set(sampleRate, coeff);
        }
        const { nb0, nb1, nb2, na1, na2 } = coeff;
        const out = inPlace ? pcm : new Float32Array(pcm.length);
        let x1 = 0;
        let x2 = 0;
        let y1 = 0;
        let y2 = 0;
        for (let i = 0; i < pcm.length; i += 1) {
            const x0 = pcm[i];
            const y0 = nb0 * x0 + nb1 * x1 + nb2 * x2 - na1 * y1 - na2 * y2;
            out[i] = y0;
            x2 = x1;
            x1 = x0;
            y2 = y1;
            y1 = y0;
        }
        return out;
    }

    function findFirstSpeechOnsetSec(pcm, sampleRate) {
        if (!pcm || pcm.length === 0 || !Number.isFinite(sampleRate) || sampleRate <= 0) return 0;
        const hop = Math.max(1, Math.round(sampleRate * 0.01));
        const nFrames = Math.floor(pcm.length / hop);
        const speechSumSqThr = 0.011 * 0.011 * hop;
        let runStart = -1;
        for (let f = 0; f < nFrames; f += 1) {
            const base = f * hop;
            let sq = 0;
            for (let j = 0; j < hop; j += 1) {
                const v = pcm[base + j];
                sq += v * v;
            }
            if (sq >= speechSumSqThr) {
                if (runStart < 0) runStart = f;
                if ((f - runStart + 1) >= 6) {
                    return (runStart * hop) / sampleRate;
                }
            } else {
                runStart = -1;
            }
        }
        return 0;
    }

    /**
     * Measures leading silence / low-energy non-speech preamble (in seconds) inside a 16 kHz
     * source segment so translated Turkish audio & subtitles wait until the original speaker
     * actually begins speaking instead of jumping the gun over intro music or pauses.
     */
    function detectLeadingSpeechDelaySec(pcm16, sampleRate = 16000) {
        if (!pcm16 || pcm16.length < sampleRate * 0.6) return 0;
        const hop = Math.max(1, Math.round(sampleRate * 0.02)); // 20ms
        const nFrames = Math.floor(pcm16.length / hop);
        if (nFrames < 25) return 0;

        // 1st-order ~85 Hz high-pass suppresses low bass/rumble so steady music beds don't trigger frame 0
        const hpAlpha = Math.exp((-2 * Math.PI * 85) / sampleRate);
        let prevX = pcm16[0] || 0;
        let prevY = 0;

        const rmsArr = new Float32Array(nFrames);
        const sorted = [];
        for (let f = 0; f < nFrames; f += 1) {
            const base = f * hop;
            let sq = 0;
            for (let j = 0; j < hop; j += 1) {
                const x = pcm16[base + j] || 0;
                const y = hpAlpha * (prevY + x - prevX);
                prevX = x;
                prevY = y;
                sq += y * y;
            }
            const r = Math.sqrt(sq / hop);
            rmsArr[f] = r;
            sorted.push(r);
        }
        sorted.sort((a, b) => a - b);
        const p20 = sorted[Math.floor(nFrames * 0.20)] || 0;
        const p85 = sorted[Math.floor(nFrames * 0.85)] || 0;
        const p90 = sorted[Math.floor(nFrames * 0.90)] || p85;
        if (p85 < 0.004) return 0;
        const thresh = Math.min(p90 * 0.72, Math.max(0.005, p20 * 1.45, p85 * 0.28));

        // Require at least 3 consecutive 20ms active frames (60ms) so clicks don't false-trigger
        let firstSpeechFrame = 0;
        for (let f = 0; f + 2 < nFrames; f += 1) {
            if (rmsArr[f] >= thresh && rmsArr[f + 1] >= thresh && rmsArr[f + 2] >= thresh) {
                firstSpeechFrame = f;
                break;
            }
        }
        if (firstSpeechFrame < 4) return 0; // < 80ms lead pause is negligible
        const delaySec = (firstSpeechFrame * hop) / sampleRate;
        const maxLeadSec = Math.min(2.6, (pcm16.length / sampleRate) * 0.42);
        return Number(Math.min(maxLeadSec, Math.max(0, delaySec - 0.01)).toFixed(3));
    }

    /**
     * Computes exact playback entry (with tail-slice + WSOLA time fit up to 1.42x),
     * offsetSec, and hardware startDelaySec for a Live Translate segment relative to liveVideoTimeNow.
     * Guarantees zero cumulative overrun drift across consecutive clips and mid-segment seeks.
     */
    function buildTimelineLockedLivePlayback(entry, params) {
        const segStartSec = Number(params.segStartSec) || 0;
        const segEndSec = Math.max(segStartSec + 0.45, Number(params.segEndSec) || (segStartSec + Number(entry.segmentDurationSec || entry.durationSec || 2)));
        const segDurCanonical = Math.max(0.45, segEndSec - segStartSec);
        const maxFitDurationSec = Math.max(segDurCanonical, Number(params.maxFitDurationSec) || segDurCanonical);
        const tailRoomSec = Math.max(0, Math.min(2.2, maxFitDurationSec - segDurCanonical));
        const leadDelaySec = Math.max(0, Math.min(segDurCanonical * 0.42, Number(entry.leadDelaySec) || 0));
        const spokenWinStart = segStartSec + leadDelaySec;
        const spokenWinDur = Math.max(0.45, segEndSec - spokenWinStart);

        const rate = Math.max(0.5, Math.min(2.2, Number(params.playbackRate) || 1.0));
        const liveVideoTimeNow = Number(params.liveVideoTimeNow);
        const queueWaitSec = Math.max(0, Number(params.queueWaitSec) || 0);

        const hasGapAfter = tailRoomSec >= 0.30;
        const maxLateVideoSec = params.fromQueuedTransition
            ? (hasGapAfter
                ? (segEndSec + Math.min(2.6, Math.max(0.95, tailRoomSec + 0.35)))
                : (segEndSec + (segDurCanonical < 1.6 ? 0.38 : 0.72)))
            : (segEndSec + Math.min(1.4, Math.max(0.35, tailRoomSec * 0.75)));
        if (liveVideoTimeNow >= maxLateVideoSec) {
            return { skippedLate: true };
        }

        const hardEndVideoSec = hasGapAfter
            ? (segEndSec + tailRoomSec + (params.fromQueuedTransition ? 0.50 : 0.12))
            : (segEndSec + (params.fromQueuedTransition ? Math.min(0.16, tailRoomSec + 0.09) : Math.min(0.08, tailRoomSec + 0.04)));
        const isTightSlot = tailRoomSec < 0.35;
        const maxNaturalScale = rate > 1.05
            ? Math.min(2.05, rate * 1.35)
            : (params.fromQueuedTransition
                ? (hasGapAfter ? 1.72 : 1.92)
                : (isTightSlot ? 1.88 : 1.72));

        let startDelaySec = 0;
        let offsetVideoSec = 0;
        if (liveVideoTimeNow + queueWaitSec * rate < spokenWinStart) {
            startDelaySec = Math.max(0, Math.min(2.75, ((spokenWinStart - liveVideoTimeNow) / rate) - queueWaitSec));
            offsetVideoSec = 0;
        } else {
            offsetVideoSec = Math.max(0, (liveVideoTimeNow + queueWaitSec * rate) - spokenWinStart);
        }
        // Preserve opening words behind ending sentences ONLY when it fits cleanly without stacking lag
        const queuedBudgetSec = maxLateVideoSec - Math.max(spokenWinStart, liveVideoTimeNow);
        const deadlineIfZeroSec = Math.max(0.38, (hardEndVideoSec - Math.max(spokenWinStart, liveVideoTimeNow)) / rate);
        const fitsZeroWithoutSpill = (entry.durationSec / maxNaturalScale) <= deadlineIfZeroSec + 0.05;
        if (params.fromQueuedTransition && fitsZeroWithoutSpill && (offsetVideoSec <= 0.65 || (offsetVideoSec <= 1.25 && queuedBudgetSec >= 2.2))) {
            offsetVideoSec = 0;
        }

        const srPlay = entry.sampleRate || LiveTranslateApi.DEFAULT_OUTPUT_SAMPLE_RATE;
        const clipOffsetSec = offsetVideoSec > 0.08
            ? offsetVideoSec * (entry.durationSec / spokenWinDur)
            : 0;
        if (clipOffsetSec >= entry.durationSec - 0.14) {
            return { silent: true };
        }

        const remainingClipDur = Math.max(0.14, entry.durationSec - clipOffsetSec);
        const playStartVideoSec = Math.max(spokenWinStart, liveVideoTimeNow + (queueWaitSec + startDelaySec) * rate);
        const deadlineWallSec = Math.max(0.38, (hardEndVideoSec - playStartVideoSec) / rate);

        let playEntry = entry;
        let finalOffsetSec = clipOffsetSec;
        let playRate = rate < 0.96 ? rate : 1.0;

        // Rescale cleanly ONCE from unstretched basePcm when present so cached clips never get double-WSOLA garbling
        const hasCleanBase = Boolean(entry.basePcm && entry.basePcm.length > 64 && entry.durationSec > 0.05);
        const sourcePcmRaw = hasCleanBase ? entry.basePcm : entry.pcm;
        const sourceDurSec = hasCleanBase ? (sourcePcmRaw.length / srPlay) : entry.durationSec;
        const sourceOffsetSec = hasCleanBase
            ? Math.min(Math.max(0, sourceDurSec - 0.14), (clipOffsetSec / Math.max(0.05, entry.durationSec)) * sourceDurSec)
            : clipOffsetSec;
        const sourceRemDur = Math.max(0.14, sourceDurSec - sourceOffsetSec);

        let targetScale = rate > 1.04 ? Math.min(2.05, rate) : 1.0;
        const scaledFromCurrent = remainingClipDur / targetScale;
        if (scaledFromCurrent > deadlineWallSec + 0.06) {
            targetScale = Math.min(maxNaturalScale, Math.max(targetScale, sourceRemDur / Math.max(0.35, deadlineWallSec - 0.02)));
        } else if (tailRoomSec < 0.60 && rate <= 1.04 && spokenWinDur >= 3.2 && sourceRemDur >= 1.8 && sourceRemDur < deadlineWallSec * 0.68) {
            // Match rushed long utterances gently toward the speaker's actual spoken duration
            targetScale = Math.max(0.86, sourceRemDur / Math.max(2.0, deadlineWallSec * 0.85));
        }

        const needsWsola = targetScale > 1.03 || targetScale < 0.96;
        const sourceNeededRatio = sourceRemDur / Math.max(0.35, deadlineWallSec - 0.02);
        const baseNeedsWsola = sourceNeededRatio > 1.04 || rate > 1.04 || targetScale < 0.96;
        if (needsWsola && (hasCleanBase ? baseNeedsWsola : true) && typeof timeScalePcmWsola === 'function') {
            const fullF32 = sourcePcmRaw instanceof Float32Array ? sourcePcmRaw : int16CompactToFloat32(sourcePcmRaw);
            const startSample = Math.max(0, Math.min(fullF32.length - 1, Math.round(sourceOffsetSec * srPlay)));
            const tailSlice = startSample > 0 ? fullF32.subarray(startSample) : fullF32;
            const fittedPcm = timeScalePcmWsola(tailSlice, srPlay, targetScale);
            if (fittedPcm && fittedPcm.length > 0) {
                playEntry = {
                    ...entry,
                    pcm: fittedPcm,
                    durationSec: fittedPcm.length / srPlay
                };
                finalOffsetSec = 0;
            }
        }

        return {
            entry: playEntry,
            offsetSec: finalOffsetSec,
            delaySec: startDelaySec,
            playbackRate: playRate,
            wsolaScale: Number(targetScale.toFixed(3))
        };
    }

    /**
     * Re-evaluates a queued next clip at its actual dequeue moment so any previous-clip
     * overrun never pushes future segments behind video.currentTime.
     */
    function prepareQueuedClipForNow(nextClip) {
        if (!nextClip || !nextClip.entry) return null;
        const meta = nextClip.meta || {};
        if (meta.voice === 'live' && audioCtx && Number.isFinite(nextClip.enqueuedAtCtxTime) && Number.isFinite(nextClip.enqueuedVideoTime)) {
            const rate = Math.max(0.5, Number(nextClip.playbackRate) || 1.0);
            const waitedSec = Math.max(0, audioCtx.currentTime - nextClip.enqueuedAtCtxTime);
            const actualVideoNow = nextClip.enqueuedVideoTime + waitedSec * rate;
            const locked = buildTimelineLockedLivePlayback(nextClip.rawEntry || nextClip.entry, {
                segStartSec: nextClip.segStartSec,
                segEndSec: nextClip.segEndSec,
                maxFitDurationSec: nextClip.maxFitDurationSec,
                liveVideoTimeNow: actualVideoNow,
                queueWaitSec: 0,
                playbackRate: rate,
                fromQueuedTransition: true,
                speakerCountMode: nextClip.speakerCountMode || (meta && meta.speakerCountMode) || ''
            });
            if (!locked || locked.skippedLate || locked.silent || !locked.entry) {
                return null;
            }
            return {
                entry: locked.entry,
                offsetSec: locked.offsetSec,
                delaySec: locked.delaySec,
                playbackRate: locked.playbackRate,
                targetDurationSec: locked.entry.durationSec,
                meta
            };
        }
        return {
            entry: nextClip.entry,
            offsetSec: nextClip.offsetSec || 0,
            delaySec: nextClip.delaySec || 0,
            playbackRate: nextClip.playbackRate || 1.0,
            targetDurationSec: nextClip.targetDurationSec,
            meta
        };
    }

    /**
     * Extracts exact voiced speech spans [{ startSec, endSec }] at 10 ms resolution
     * from final processed PCM so live subtitles lock to actual spoken Turkish syllables.
     */
    function extractSpeechSpans(pcm, sampleRate) {
        if (!pcm || pcm.length === 0 || !Number.isFinite(sampleRate) || sampleRate <= 0) return [];
        const totalDur = pcm.length / sampleRate;
        const hop = Math.max(1, Math.round(sampleRate * 0.010)); // 10ms
        const nFrames = Math.floor(pcm.length / hop);
        if (nFrames < 4) return [{ startSec: 0, endSec: Number(totalDur.toFixed(3)) }];

        const active = new Uint8Array(nFrames);
        const speechSumSqThr = 0.011 * 0.011 * hop;
        for (let f = 0; f < nFrames; f += 1) {
            const base = f * hop;
            let sq = 0;
            for (let j = 0; j < hop; j += 1) {
                const v = pcm[base + j];
                sq += v * v;
            }
            if (sq >= speechSumSqThr) active[f] = 1;
        }
        // Bridge short consonant closures / micro-gaps (< 100ms = 10 frames)
        let gapRun = 0;
        let gapStart = -1;
        for (let f = 0; f < nFrames; f += 1) {
            if (active[f] === 0) {
                if (gapStart < 0) gapStart = f;
                gapRun += 1;
            } else {
                if (gapStart > 0 && gapRun < 10) {
                    for (let k = gapStart; k < f; k += 1) active[k] = 1;
                }
                gapStart = -1;
                gapRun = 0;
            }
        }
        const spans = [];
        let runStart = -1;
        for (let f = 0; f <= nFrames; f += 1) {
            const isOn = f < nFrames && active[f] === 1;
            if (isOn) {
                if (runStart < 0) runStart = f;
            } else if (runStart >= 0) {
                const s0 = Number(((runStart * hop) / sampleRate).toFixed(3));
                const s1 = Number(Math.min(totalDur, (f * hop) / sampleRate).toFixed(3));
                if (s1 - s0 >= 0.06) spans.push({ startSec: s0, endSec: s1 });
                runStart = -1;
            }
        }
        return spans.length > 0 ? spans : [{ startSec: 0, endSec: Number(totalDur.toFixed(3)) }];
    }

    function rememberLiveEntry(segKey, entry, segStartSec = NaN, segEndSec = NaN) {
        if (!segKey || !entry) return;
        let compactEntry = entry;
        if (entry.pcm && entry.pcm.length > 0 && !(entry.pcm instanceof Int16Array)) {
            compactEntry = { ...compactEntry, pcm: float32ToInt16Compact(entry.pcm) };
        }
        if (entry.basePcm && entry.basePcm.length > 0 && !(entry.basePcm instanceof Int16Array)) {
            compactEntry = { ...compactEntry, basePcm: float32ToInt16Compact(entry.basePcm) };
        }
        if (Number.isFinite(segStartSec)) compactEntry.segStartSec = segStartSec;
        if (Number.isFinite(segEndSec)) compactEntry.segEndSec = segEndSec;
        if (liveCache.has(segKey)) liveCache.delete(segKey);
        liveCache.set(segKey, compactEntry);
        idbSaveLiveEntry(segKey, compactEntry);
        // Trim redundant basePcm on older RAM entries beyond newest 32 to cut memory footprint ~45%
        if (liveCache.size > 32) {
            let trimCount = liveCache.size - 32;
            for (const oldEntry of liveCache.values()) {
                if (trimCount <= 0) break;
                trimCount -= 1;
                if (oldEntry && oldEntry.basePcm) {
                    oldEntry.basePcm = null;
                }
            }
        }
        // Keep up to 480 Int16 clips (~60-75 min of video) pinned permanently on the timeline
        while (liveCache.size > 480) {
            const oldest = liveCache.keys().next().value;
            if (oldest === undefined) break;
            const evicted = liveCache.get(oldest);
            if (evicted) {
                evicted.pcm = null;
                evicted.basePcm = null;
            }
            liveCache.delete(oldest);
        }
    }

    function pruneLiveCacheBefore(minKeepSec) {
        const cutoff = Number(minKeepSec);
        if (!Number.isFinite(cutoff) || cutoff <= 0 || liveCache.size === 0) return [];
        const evictedKeys = [];
        for (const [key, entry] of liveCache.entries()) {
            if (activePlayMeta && activePlayMeta.segKey === key) continue;
            if (activeStreamSession && activeStreamSession.segKey === key) continue;
            if (queuedNextClips.some((q) => q && q.meta && q.meta.segKey === key)) continue;
            const endSec = entry && Number.isFinite(entry.segEndSec) ? entry.segEndSec : NaN;
            if (Number.isFinite(endSec) && endSec < cutoff) {
                if (entry) {
                    entry.pcm = null;
                    entry.basePcm = null;
                }
                liveCache.delete(key);
                evictedKeys.push(key);
            }
        }
        return evictedKeys;
    }

    function createLiveStreamPlayer(meta) {
        const ctx = ensureAudioContext();
        const gainNode = ctx ? ctx.createGain() : null;
        if (gainNode && ctx) {
            gainNode.gain.value = currentDubGain;
            gainNode.connect(masterLimiter || ctx.destination);
        }
        const session = {
            cueIdx: meta.cueIdx,
            segKey: meta.segKey || '',
            segStartSec: Number(meta.segStartSec) || 0,
            segEndSec: Number.isFinite(Number(meta.segEndSec)) ? Number(meta.segEndSec) : 0,
            maxFitDurationSec: Number(meta.maxFitDurationSec) || 0,
            leadDelaySec: Math.max(0, Number(meta.leadDelaySec) || 0),
            sentWallMs: Number(meta.sentWallMs) || Date.now(),
            tabId: meta.tabId,
            playGeneration: meta.playGeneration,
            stopEpoch: meta.stopEpoch,
            liveEpoch: meta.liveEpoch,
            voice: 'live',
            gainNode,
            sources: new Set(),
            prebuffer: [],
            started: false,
            hasEnqueuedAudio: false,
            wsDone: false,
            stopped: false,
            flushPending: false,
            streamRate: 1.0,
            nextTime: ctx ? ctx.currentTime : 0,
            _flushStartIfReady() {
                if (this.stopped || this.started || !ctx || !gainNode || isVideoPaused) return;
                if (this.prebuffer.length < 4 && !this.wsDone) return;
                if (ctx.state !== 'running') {
                    if (!this.flushPending) {
                        this.flushPending = true;
                        ensureAudioContextReady().then(() => {
                            this.flushPending = false;
                            this._flushStartIfReady();
                        }).catch(() => { this.flushPending = false; });
                    }
                    return;
                }
                this.started = true;
                const behindSec = Math.max(0, ((Date.now() - this.sentWallMs) / 1000) - 0.55);
                this.streamRate = behindSec > 0.25 ? Math.min(1.12, 1.0 + behindSec * 0.05) : 1.0;
                const leadWaitSec = Math.max(0, Math.min(2.6, (this.leadDelaySec || 0) - ((Date.now() - this.sentWallMs) / 1000)));
                this.nextTime = ctx.currentTime + 0.05 + leadWaitSec;
                const queued = this.prebuffer.splice(0, this.prebuffer.length);
                for (let i = 0; i < queued.length; i += 1) {
                    this._playImmediate(queued[i].f32, queued[i].sr);
                }
            },
            scheduleChunk(f32, sr) {
                if (this.stopped || !ctx || !gainNode || isVideoPaused || !f32 || f32.length === 0) return;
                this.hasEnqueuedAudio = true;
                if (!this.started) {
                    this.prebuffer.push({ f32, sr });
                    this._flushStartIfReady();
                    return;
                }
                this._playImmediate(f32, sr);
            },
            _playImmediate(f32, sr) {
                if (this.stopped || !ctx || !gainNode || isVideoPaused) return;
                if (ctx.state === 'suspended' || ctx.state === 'interrupted') ctx.resume().catch(() => { });
                const hadGap = ctx.currentTime + 0.008 > this.nextTime;
                let chunkPcm = f32;
                if (hadGap && f32.length > 256) {
                    chunkPcm = new Float32Array(f32);
                    const fadeN = Math.min(Math.round(sr * 0.006), Math.floor(chunkPcm.length / 6));
                    for (let i = 0; i < fadeN; i += 1) {
                        const w = 0.5 * (1 - Math.cos((Math.PI * i) / fadeN));
                        chunkPcm[i] *= w;
                    }
                }
                const buf = createAudioBufferFromPcm(chunkPcm, sr);
                if (!buf) return;
                const src = ctx.createBufferSource();
                src.buffer = buf;
                // Lock a single smooth rate for the entire utterance instead of fluctuating per 250ms chunk
                if (src.playbackRate && Math.abs(this.streamRate - 1.0) > 0.01) {
                    src.playbackRate.value = this.streamRate;
                }
                src.connect(gainNode);
                const startAt = Math.max(ctx.currentTime + 0.018, this.nextTime);
                const effRate = src.playbackRate ? (src.playbackRate.value || 1) : 1;
                this.nextTime = startAt + (buf.duration / effRate);
                this.sources.add(src);
                src.onended = () => {
                    this.sources.delete(src);
                    if (this.stopped) return;
                    this.tryDrain();
                };
                try {
                    src.start(startAt);
                } catch (_e) {
                    this.sources.delete(src);
                }
            },
            markWsDone() {
                if (this.stopped) return;
                this.wsDone = true;
                if (!this.started && this.prebuffer.length > 0) {
                    this._flushStartIfReady();
                }
                this.tryDrain();
            },
            tryDrain() {
                if (this.stopped || !this.wsDone || this.sources.size > 0) return;
                if (!this.started && this.hasEnqueuedAudio) return;
                if (activeStreamSession === this) {
                    activeStreamSession = null;
                }
                if (!this.started) return;
                if (drainQueuedNextClip()) return;
                emitEventToTab(this.tabId, {
                    event: 'ended',
                    reason: 'ended',
                    cueIdx: this.cueIdx,
                    playGeneration: this.playGeneration
                });
            },
            stopAndClear() {
                this.stopped = true;
                this.prebuffer.length = 0;
                if (gainNode && ctx) {
                    try {
                        const now = ctx.currentTime;
                        gainNode.gain.cancelScheduledValues(now);
                        gainNode.gain.setValueAtTime(gainNode.gain.value, now);
                        gainNode.gain.linearRampToValueAtTime(0, now + 0.018);
                    } catch (_e) { }
                }
                for (const s of Array.from(this.sources)) {
                    s.onended = null;
                    try { s.stop(ctx ? ctx.currentTime + 0.02 : 0); } catch (_e) { }
                }
                this.sources.clear();
            }
        };
        return session;
    }

    async function resolveLiveTranslateSegment(msg, onAudioChunkFn) {
        if (!LiveTranslateApi || !livePool) {
            throw new Error('Live Translate module unavailable');
        }
        const segKey = String((msg && msg.segKey) || '');
        if (!segKey) throw new Error('Missing segKey');
        if (Array.isArray(msg.apiKeys)) {
            livePool.setKeys(msg.apiKeys);
        }
        const forceRefresh = Boolean(msg && msg.forceRefresh);
        const reqVoiceCheck = (msg && typeof msg.voiceName === 'string') ? msg.voiceName.trim() : '';
        const isCacheVoiceCompatible = (entry) => {
            if (forceRefresh) return false;
            // Invalidate stale voice cache whenever AUDIO_ALIGN or speaker reconciliation reassigned this segment
            // to a different speaker voice (e.g. pre-align Alnilam vs post-align Orus), even on playback hit.
            if (reqVoiceCheck && entry && entry.voiceName && entry.voiceName !== reqVoiceCheck) {
                return false;
            }
            return true;
        };
        if (liveCache.has(segKey)) {
            const cached = liveCache.get(segKey);
            if (isCacheVoiceCompatible(cached)) {
                liveCache.delete(segKey);
                liveCache.set(segKey, cached);
                return { ...cached, cached: true };
            }
            liveCache.delete(segKey);
        }
        const idbHit = !forceRefresh ? await idbLoadLiveEntry(segKey).catch(() => null) : null;
        if (idbHit && idbHit.pcm && idbHit.pcm.length > 0 && isCacheVoiceCompatible(idbHit)) {
            liveCache.set(segKey, idbHit);
            while (liveCache.size > 480) {
                const oldest = liveCache.keys().next().value;
                if (oldest === undefined) break;
                const evicted = liveCache.get(oldest);
                if (evicted) {
                    evicted.pcm = null;
                    evicted.basePcm = null;
                }
                liveCache.delete(oldest);
            }
            return { ...idbHit, cached: true };
        }
        if (liveInFlight.has(segKey)) {
            return await liveInFlight.get(segKey);
        }

        const reqEpoch = liveEpoch;
        const job = (async () => {
            const bytes = (msg && msg.pcmB64) ? LiveTranslateApi.base64ToBytes(msg.pcmB64) : new Uint8Array(0);
            const pcm16Float32 = bytes.length >= 2 ? LiveTranslateApi.int16PcmBytesToFloat32(bytes) : new Float32Array(0);
            const reqModel = (LiveTranslateApi && LiveTranslateApi.LIVE_MODEL_NAME_4) || 'gemini-4-live';
            const isGeneralModel = true;
            const reqGuidedScript = (msg && typeof msg.guidedScript === 'string') ? msg.guidedScript.trim() : '';
            const rawReqScriptMode = (isGeneralModel && reqGuidedScript && LiveTranslateApi && typeof LiveTranslateApi.normalizeLiveScriptMode === 'function')
                ? LiveTranslateApi.normalizeLiveScriptMode(msg.scriptMode)
                : 'audio';
            const hasInputPcm = Boolean(pcm16Float32 && pcm16Float32.length >= 1600);
            // If offscreen restarted cold and a cached-play request omitted PCM, synthesize cleanly
            // from the verified target script in text_only mode instead of throwing empty-slice silence.
            const reqScriptMode = (rawReqScriptMode === 'guided' && reqGuidedScript.replace(/\s+/g, '').length >= 2 && !hasInputPcm)
                ? 'text_only'
                : rawReqScriptMode;
            const isTextOnlyScript = reqScriptMode === 'text_only';
            const isGuidedScript = reqScriptMode === 'guided';
            if (!isTextOnlyScript && !hasInputPcm) {
                throw new Error('Audio slice empty or too short');
            }
            const entrySegStartSec = Number.isFinite(Number(msg.segStartSec)) ? Number(msg.segStartSec) : NaN;
            const entrySegEndSec = Number.isFinite(Number(msg.segEndSec))
                ? Number(msg.segEndSec)
                : (Number.isFinite(entrySegStartSec) && Number.isFinite(Number(msg.segmentDurationSec))
                    ? entrySegStartSec + Number(msg.segmentDurationSec)
                    : NaN);
            let res = await LiveTranslateApi.translateSegmentWithKeyPool(livePool, {
                pcm16Float32: isTextOnlyScript ? null : pcm16Float32,
                targetLang: msg.targetLang || 'tr',
                targetLangName: msg.targetLangName || '',
                sourceLangName: msg.sourceLangName || '',
                voiceName: msg.voiceName || '',
                model: reqModel,
                sensitiveSpeech: Boolean(msg && msg.sensitiveSpeech),
                scriptMode: reqScriptMode,
                guidedScript: reqGuidedScript,
                targetDurationSec: Number(msg && msg.targetDurationSec) || Number(msg && msg.segmentDurationSec) || 0,
                segStartSec: entrySegStartSec,
                segEndSec: entrySegEndSec,
                speakerLabel: (msg && typeof msg.speakerLabel === 'string') ? msg.speakerLabel : '',
                cueTextHint: (msg && typeof msg.cueTextHint === 'string') ? msg.cueTextHint : '',
                prevCueText: (msg && typeof msg.prevCueText === 'string') ? msg.prevCueText : '',
                onAudioChunk: onAudioChunkFn,
                shouldAbort: () => reqEpoch !== liveEpoch
            });
            const attemptedKeys = Array.isArray(res && res.attemptedKeys) ? res.attemptedKeys.slice() : [];
            let selfRepeatCorrected = false;
            // Guided-script silent/empty rescue: when a verified subtitle script exists (e.g. "Adın ne?"),
            // never mute the turn just because reference PCM was quiet or Gemini Live gated audio input;
            // synthesize cleanly from the verified target script in text_only mode.
            if (
                ((res && res.silentInput) || !res || !res.pcm || res.pcm.length === 0)
                && isGuidedScript
                && reqGuidedScript.replace(/\s+/g, '').length >= 2
                && !onAudioChunkFn
                && reqEpoch === liveEpoch
            ) {
                const rescueSilentRes = await LiveTranslateApi.translateSegmentWithKeyPool(livePool, {
                    pcm16Float32: null,
                    targetLang: msg.targetLang || 'tr',
                    targetLangName: msg.targetLangName || '',
                    sourceLangName: msg.sourceLangName || '',
                    voiceName: msg.voiceName || '',
                    model: reqModel,
                    sensitiveSpeech: false,
                    scriptMode: 'text_only',
                    guidedScript: reqGuidedScript,
                    targetDurationSec: Number(msg && msg.targetDurationSec) || Number(msg && msg.segmentDurationSec) || 0,
                    speakerLabel: (msg && typeof msg.speakerLabel === 'string') ? msg.speakerLabel : '',
                    onAudioChunk: null,
                    shouldAbort: () => reqEpoch !== liveEpoch
                }).catch(() => null);
                if (Array.isArray(rescueSilentRes && rescueSilentRes.attemptedKeys)) {
                    attemptedKeys.push(...rescueSilentRes.attemptedKeys);
                }
                if (rescueSilentRes && rescueSilentRes.pcm && rescueSilentRes.pcm.length > 0 && !rescueSilentRes.silentInput) {
                    res = rescueSilentRes;
                    selfRepeatCorrected = true;
                }
            }
            if (res && res.silentInput) {
                const silentEntry = {
                    pcm: new Float32Array(0),
                    sampleRate: res.sampleRate || LiveTranslateApi.DEFAULT_OUTPUT_SAMPLE_RATE,
                    durationSec: 0,
                    silent: true,
                    noSpeechFromModel: Boolean(res.noSpeechFromModel),
                    keyIndex: -1,
                    totalKeys: res.totalKeys || livePool.keys.length || 1,
                    keyTail: '',
                    attemptedKeys,
                    totalTokens: 0,
                    outputText: '',
                    inputText: ''
                };
                rememberLiveEntry(segKey, silentEntry, entrySegStartSec, entrySegEndSec);
                return { ...silentEntry, cached: false };
            }
            if (!res || !res.pcm || res.pcm.length === 0) {
                throw new Error('Gemini Live returned empty audio');
            }

            const sr = res.sampleRate || LiveTranslateApi.DEFAULT_OUTPUT_SAMPLE_RATE;
            const segDurHint = Math.max(1.0, Number(msg.segmentDurationSec) || Number(msg.targetDurationSec) || (hasInputPcm ? (pcm16Float32.length / 16000) : 3.0));
            const reqTgtBase = String(msg.targetLang || 'tr').toLowerCase().split(/[-_]/)[0];
            const computeEffectiveScriptLen = (txt) => {
                const s = String(txt || '');
                if (!s) return 0;
                const cjk = (s.match(/[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF]/g) || []).length;
                const hangul = (s.match(/[\uAC00-\uD7AF]/g) || []).length;
                const dense = (s.match(/[\u0600-\u06FF\u0900-\u097F]/g) || []).length;
                const rest = Math.max(0, s.length - cjk - hangul - dense);
                return Math.round((cjk * 2.4) + (hangul * 1.7) + (dense * 1.15) + rest);
            };
            const effScriptLen = computeEffectiveScriptLen(reqGuidedScript);
            const nonSpaceScriptLen = computeEffectiveScriptLen(reqGuidedScript.replace(/\s+/g, ''));
            const maxSinglePassTextDur = effScriptLen >= 24 ? Math.max(4.4, effScriptLen / 10.5) : 3.6;
            const expectedMinDur = nonSpaceScriptLen >= 16 ? Math.max(0.50, nonSpaceScriptLen / 26.5) : 0.35;

            const hasForeignScriptDrift = (spokenRaw, expectedScript, tLang) => {
                const s = String(spokenRaw || '').trim();
                if (!s) return false;
                const tgt = String(tLang || 'tr').toLowerCase().split(/[-_]/)[0];
                const exp = String(expectedScript || '');
                const latinTargets = new Set(['tr', 'en', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'pl', 'az', 'id', 'ms', 'vi', 'ro', 'sv', 'no', 'da', 'fi', 'cs', 'hu']);
                let foreignRe = null;
                if (latinTargets.has(tgt)) {
                    foreignRe = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\u0400-\u04FF\u0900-\u097F\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/;
                } else if (tgt === 'ru' || tgt === 'uk') {
                    foreignRe = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\u0900-\u097F\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/;
                } else if (tgt === 'ar') {
                    foreignRe = /[\u0400-\u04FF\u0900-\u097F\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/;
                } else if (tgt === 'ja') {
                    foreignRe = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\u0400-\u04FF\u0900-\u097F\uAC00-\uD7AF]/;
                } else if (tgt === 'zh') {
                    foreignRe = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\u0400-\u04FF\u0900-\u097F\u3040-\u30FF\uAC00-\uD7AF]/;
                } else if (tgt === 'ko') {
                    foreignRe = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\u0400-\u04FF\u0900-\u097F\u3040-\u30FF]/;
                } else if (tgt === 'hi') {
                    foreignRe = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\u0400-\u04FF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/;
                }
                if (!foreignRe) return false;
                return foreignRe.test(s) && !foreignRe.test(exp);
            };

            const lowerByTargetLang = (txt) => (
                reqTgtBase === 'tr' ? String(txt || '').toLocaleLowerCase('tr-TR') : String(txt || '').toLowerCase()
            );

            const normalizeTranscriptWords = (txt) => {
                const lowered = lowerByTargetLang(txt);
                const cjkOnly = lowered.replace(/[^\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF]+/g, '');
                if ((reqTgtBase === 'ja' || reqTgtBase === 'zh') && cjkOnly.length >= 2) {
                    const grams = [];
                    for (let gi = 0; gi < cjkOnly.length; gi += 2) {
                        const tok = cjkOnly.slice(gi, gi + 2);
                        if (tok) grams.push(tok);
                    }
                    return grams;
                }
                return lowered.match(/[\p{L}\p{N}]+/gu) || [];
            };

            const hasDroppedGuidedScript = (spokenRaw, expectedScript) => {
                const sRaw = String(spokenRaw || '').trim();
                if (!sRaw || sRaw.length < 3 || nonSpaceScriptLen < 6) return false;
                const sLower = lowerByTargetLang(sRaw);
                const expLower = lowerByTargetLang(expectedScript);
                // Catch prompt meta-instruction leaks (e.g. "ve tonlamayı birebir yansıtarak" or "[SCRIPT]")
                if (/\b(?:script|verbatim|tonlamay[ıi]|yans[ıi]tarak)\b/i.test(sLower) && !/\b(?:script|verbatim|tonlamay[ıi]|yans[ıi]tarak)\b/i.test(expLower)) {
                    return true;
                }
                const expSentences = String(expectedScript || '').split(/(?:[.?!…]+\s+|[\u3002\uFF01\uFF1F\u061F\u0964]+\s*)/).map((p) => p.trim()).filter(Boolean);
                const minTokLen = (reqTgtBase === 'ja' || reqTgtBase === 'zh') ? 2 : 3;
                const minLongTokLen = (reqTgtBase === 'ja' || reqTgtBase === 'zh') ? 2 : 4;
                if (expSentences.length >= 2) {
                    const firstSentWords = normalizeTranscriptWords(expSentences[0]).filter((w) => w.length >= minTokLen);
                    if (firstSentWords.length >= 2) {
                        const anyFirstSentMatched = firstSentWords.some((w) => sLower.includes(w.slice(0, Math.min(w.length, 4))));
                        if (!anyFirstSentMatched) return true;
                    }
                }
                const expWords3 = normalizeTranscriptWords(expectedScript).filter((w) => w.length >= minTokLen);
                if (expWords3.length >= 1 && expWords3.length <= 3) {
                    let shortMatched = 0;
                    for (let wi = 0; wi < expWords3.length; wi += 1) {
                        const stem = expWords3[wi].slice(0, Math.min(expWords3[wi].length, 4));
                        if (sLower.includes(stem)) shortMatched += 1;
                    }
                    if (expWords3.length === 1 && shortMatched === 0) return true;
                    if (expWords3.length >= 2 && shortMatched < Math.min(2, expWords3.length)) return true;
                }
                const expWords = normalizeTranscriptWords(expectedScript).filter((w) => w.length >= minLongTokLen);
                // Require at least one of the FIRST TWO content words so garbled openings ("müdürlüğünü..." for "Konuyu eyaletlere...") are rescued
                if (expWords.length >= 3) {
                    const openSlice = expWords.slice(0, 2);
                    const anyOpenMatched = openSlice.some((w) => sLower.includes(w.slice(0, Math.min(w.length, 5))));
                    if (!anyOpenMatched) return true;
                }
                if (expWords.length >= 4) {
                    let matchedCnt = 0;
                    for (let wi = 0; wi < expWords.length; wi += 1) {
                        const stem = expWords[wi].slice(0, Math.min(expWords[wi].length, 5));
                        if (sLower.includes(stem)) matchedCnt += 1;
                    }
                    if ((matchedCnt / expWords.length) < 0.50) return true;
                }
                return false;
            };

            const hasTranscriptSelfRepeat = (spokenRaw, expectedScript) => {
                const sWords = normalizeTranscriptWords(spokenRaw);
                const eWords = normalizeTranscriptWords(expectedScript);
                if (sWords.length < 2 || eWords.length === 0) return false;
                if (eWords.length === 1) {
                    return sWords.length >= 2 && sWords[0] === sWords[1];
                }
                const countNgramDisjoint = (words, k) => {
                    const counts = new Map();
                    for (let i = 0; i <= words.length - k;) {
                        const gram = words.slice(i, i + k).join(' ');
                        counts.set(gram, (counts.get(gram) || 0) + 1);
                        i += k;
                    }
                    return counts;
                };
                const maxGram = Math.min(4, eWords.length);
                for (let k = maxGram; k >= 2; k -= 1) {
                    const expCounts = countNgramDisjoint(eWords, k);
                    const spCounts = countNgramDisjoint(sWords, k);
                    for (const [gram, spOcc] of spCounts.entries()) {
                        if (spOcc < 2 || gram.length < 6) continue;
                        const expOcc = expCounts.get(gram) || 0;
                        if (spOcc > expOcc) return true;
                    }
                }
                if (sWords.length >= Math.max(eWords.length + 2, Math.ceil(eWords.length * 1.6))) {
                    const expStems = new Map();
                    const spStems = new Map();
                    for (const w of eWords) {
                        if (w.length < 3) continue;
                        const st = w.slice(0, Math.min(w.length, 5));
                        expStems.set(st, (expStems.get(st) || 0) + 1);
                    }
                    for (const w of sWords) {
                        if (w.length < 3) continue;
                        const st = w.slice(0, Math.min(w.length, 5));
                        spStems.set(st, (spStems.get(st) || 0) + 1);
                    }
                    let extraMatchedStems = 0;
                    for (const [st, spOcc] of spStems.entries()) {
                        const expOcc = expStems.get(st) || 0;
                        if (expOcc > 0 && spOcc > expOcc) {
                            if (spOcc >= expOcc + 2 && st.length >= 4) return true;
                            extraMatchedStems += 1;
                        }
                    }
                    if (extraMatchedStems >= 2) return true;
                }
                return false;
            };

            const hasAcousticMidGapDoublePass = (pcmArr, srNow, durSec, slotDurHint) => {
                if (!pcmArr || !srNow || nonSpaceScriptLen < 16) return false;
                if (durSec <= Math.max(2.9, nonSpaceScriptLen / 7.2) || durSec <= Math.max(2.9, slotDurHint * 1.38)) {
                    return false;
                }
                const sp = extractSpeechSpans(pcmArr, srNow);
                if (!Array.isArray(sp) || sp.length < 2) return false;
                for (let gi = 0; gi + 1 < sp.length; gi += 1) {
                    const gapSec = sp[gi + 1].startSec - sp[gi].endSec;
                    if (gapSec < 0.14) continue;
                    let leftDur = 0;
                    let rightDur = 0;
                    for (let li = 0; li <= gi; li += 1) leftDur += Math.max(0, sp[li].endSec - sp[li].startSec);
                    for (let ri = gi + 1; ri < sp.length; ri += 1) rightDur += Math.max(0, sp[ri].endSec - sp[ri].startSec);
                    if (leftDur >= 0.65 && rightDur >= 0.65 && (Math.min(leftDur, rightDur) / Math.max(leftDur, rightDur)) >= 0.55) {
                        return true;
                    }
                }
                return false;
            };

            // Hallucination, foreign-language drift (e.g. Arabic mid-video), truncated/skipped script, and self-repeat guard:
            // covers guided, text_only, and foreign-script drift in audio mode during prefetch.
            let persistentSpokenRepeat = false;
            if (!onAudioChunkFn && reqEpoch === liveEpoch) {
                const spokenProbe = res.spokenText || res.outputText || '';
                const foreignDrift = hasForeignScriptDrift(spokenProbe, reqGuidedScript, msg.targetLang || 'tr');
                const canCheckRamble = (isTextOnlyScript || isGuidedScript) && reqGuidedScript.length > 0;
                const probeTrim = (foreignDrift || canCheckRamble) ? trimAndFadePcm(res.pcm, sr) : null;
                const probeDur = probeTrim
                    ? (probeTrim.length > 0 ? probeTrim.length : res.pcm.length) / sr
                    : (res.pcm.length / sr);
                const ramblingDur = canCheckRamble && (
                    effScriptLen >= 24
                        ? (probeDur > maxSinglePassTextDur && probeDur > Math.max(4.4, segDurHint * 1.42))
                        : (probeDur > Math.max(3.6, segDurHint * 1.85))
                );
                const truncatedDur = Boolean(isGuidedScript && nonSpaceScriptLen >= 16 && probeDur < expectedMinDur);
                const droppedScriptWords = Boolean(isGuidedScript && res.spokenText && hasDroppedGuidedScript(res.spokenText, reqGuidedScript));
                const spokenSelfRepeat = Boolean(canCheckRamble && spokenProbe && hasTranscriptSelfRepeat(spokenProbe, reqGuidedScript));
                const acousticSplitDouble = Boolean(canCheckRamble && !spokenProbe && hasAcousticMidGapDoublePass(probeTrim && probeTrim.length > 0 ? probeTrim : res.pcm, sr, probeDur, segDurHint));
                persistentSpokenRepeat = spokenSelfRepeat || acousticSplitDouble;
                if (foreignDrift || ramblingDur || truncatedDur || droppedScriptWords || spokenSelfRepeat || acousticSplitDouble) {
                    const retryUseTextOnly = Boolean(reqGuidedScript);
                    const retryRepeatRes = await LiveTranslateApi.translateSegmentWithKeyPool(livePool, {
                        pcm16Float32: retryUseTextOnly ? null : pcm16Float32,
                        targetLang: msg.targetLang || 'tr',
                        targetLangName: msg.targetLangName || '',
                        sourceLangName: msg.sourceLangName || '',
                        voiceName: msg.voiceName || '',
                        model: reqModel,
                        sensitiveSpeech: false,
                        scriptMode: retryUseTextOnly ? 'text_only' : 'audio',
                        guidedScript: retryUseTextOnly ? reqGuidedScript : '',
                        targetDurationSec: Number(msg && msg.targetDurationSec) || Number(msg && msg.segmentDurationSec) || 0,
                        speakerLabel: (msg && typeof msg.speakerLabel === 'string') ? msg.speakerLabel : '',
                        onAudioChunk: null,
                        shouldAbort: () => reqEpoch !== liveEpoch
                    }).catch(() => null);
                    if (Array.isArray(retryRepeatRes && retryRepeatRes.attemptedKeys)) {
                        attemptedKeys.push(...retryRepeatRes.attemptedKeys);
                    }
                    if (retryRepeatRes && retryRepeatRes.pcm && retryRepeatRes.pcm.length > 0 && !retryRepeatRes.silentInput) {
                        const rSr = retryRepeatRes.sampleRate || sr;
                        const rTrim = trimAndFadePcm(retryRepeatRes.pcm, rSr);
                        const rDur = (rTrim && rTrim.length > 0 ? rTrim.length : retryRepeatRes.pcm.length) / rSr;
                        const retryProbe = retryRepeatRes.spokenText || retryRepeatRes.outputText || '';
                        const retryForeign = hasForeignScriptDrift(retryProbe, reqGuidedScript, msg.targetLang || 'tr');
                        const retryStillDropped = Boolean(retryRepeatRes.spokenText && hasDroppedGuidedScript(retryRepeatRes.spokenText, reqGuidedScript));
                        const retryStillSelfRepeat = Boolean(canCheckRamble && retryProbe && hasTranscriptSelfRepeat(retryProbe, reqGuidedScript));
                        const acceptTruncatedFix = truncatedDur && rDur >= Math.max(probeDur * 1.15, expectedMinDur * 0.80) && rDur <= maxSinglePassTextDur * 1.18;
                        const acceptDroppedFix = droppedScriptWords && !retryStillDropped && !retryStillSelfRepeat && rDur >= expectedMinDur * 0.78 && rDur <= maxSinglePassTextDur * 1.18;
                        const acceptRambleOrForeignFix = (foreignDrift || ramblingDur || spokenSelfRepeat || acousticSplitDouble)
                            && !retryStillSelfRepeat
                            && (foreignDrift || rDur <= probeDur * 0.85 || (spokenSelfRepeat && rDur <= maxSinglePassTextDur * 1.05));
                        if (!retryForeign && (acceptTruncatedFix || acceptDroppedFix || acceptRambleOrForeignFix)) {
                            res = retryRepeatRes;
                            selfRepeatCorrected = true;
                            persistentSpokenRepeat = false;
                        }
                    }
                }
            }

            // Clone-mode ECAPA-TDNN output gender audit: if Gemini 4 accidentally clones a confirmed
            // male speaker as a female voice (or vice versa), immediately re-synthesize with the
            // cluster's locked same-gender studio voice before the clip ever plays.
            let genderCorrected = false;
            const expGender = msg.expectedGender === 'male' || msg.expectedGender === 'female' ? msg.expectedGender : '';
            const expConf = Number(msg.expectedGenderConfidence) || 0;
            const fallbackVoice = typeof msg.fallbackVoiceName === 'string' ? msg.fallbackVoiceName.trim() : '';
            if (!msg.voiceName && !onAudioChunkFn && reqModel === LiveTranslateApi.LIVE_MODEL_NAME && expGender && expConf >= 0.55 && fallbackVoice && reqEpoch === liveEpoch) {
                const audit = await runner.auditLiveOutputGender(res.pcm, res.sampleRate || LiveTranslateApi.DEFAULT_OUTPUT_SAMPLE_RATE).catch(() => null);
                if (audit && Number.isFinite(audit.logitDiff) && audit.durSec >= 0.45 && reqEpoch === liveEpoch) {
                    const flippedToFemale = expGender === 'male' && audit.logitDiff >= 1.45;
                    const flippedToMale = expGender === 'female' && audit.logitDiff <= -0.50;
                    if (flippedToFemale || flippedToMale) {
                        const retryRes = await LiveTranslateApi.translateSegmentWithKeyPool(livePool, {
                            pcm16Float32,
                            targetLang: msg.targetLang || 'tr',
                            targetLangName: msg.targetLangName || '',
                            sourceLangName: msg.sourceLangName || '',
                            voiceName: fallbackVoice,
                            model: reqModel,
                            onAudioChunk: null,
                            shouldAbort: () => reqEpoch !== liveEpoch
                        }).catch(() => null);
                        if (Array.isArray(retryRes && retryRes.attemptedKeys)) {
                            attemptedKeys.push(...retryRes.attemptedKeys);
                        }
                        if (retryRes && !retryRes.silentInput && retryRes.pcm && retryRes.pcm.length > 0) {
                            res = retryRes;
                            genderCorrected = true;
                        }
                    }
                }
            }
            const activeSr = res.sampleRate || sr;
            let processed = trimAndFadePcm(res.pcm, activeSr);
            if (!processed || processed.length === 0) processed = res.pcm;
            // Tighten dead AI leading silence/breath (>80ms) to a crisp 35ms onset so Word #1 locks tightly to speaker mouth start
            if (processed && processed.length > Math.round(activeSr * 0.55)) {
                const firstOnsetSec = findFirstSpeechOnsetSec(processed, activeSr);
                if (Number.isFinite(firstOnsetSec) && firstOnsetSec > 0.080 && ((processed.length / activeSr) - firstOnsetSec) >= 0.40) {
                    const cutSamples = Math.round((firstOnsetSec - 0.035) * activeSr);
                    if (cutSamples > 0 && cutSamples < processed.length - Math.round(activeSr * 0.35)) {
                        processed = processed.slice(cutSamples);
                        const fadeInN = Math.min(Math.round(activeSr * 0.008), Math.floor(processed.length / 8));
                        for (let i = 0; i < fadeInN; i += 1) {
                            processed[i] *= 0.5 * (1 - Math.cos((Math.PI * i) / fadeInN));
                        }
                    }
                }
            }
            // Safety fallback for persistent self-repeat even after retry: truncate cleanly at the mid-point pause boundary
            if (isTextOnlyScript && processed && (
                (effScriptLen >= 40 && (processed.length / activeSr) > Math.max(4.8, effScriptLen / 10.6))
                || (persistentSpokenRepeat && effScriptLen >= 16 && (processed.length / activeSr) > Math.max(2.6, nonSpaceScriptLen / 8.5))
            )) {
                const durNow = processed.length / activeSr;
                const spansNow = extractSpeechSpans(processed, activeSr);
                if (Array.isArray(spansNow) && spansNow.length >= 2) {
                    let bestCutSec = 0;
                    let bestScore = Infinity;
                    for (let si = 0; si + 1 < spansNow.length; si += 1) {
                        const gStart = spansNow[si].endSec;
                        const gEnd = spansNow[si + 1].startSec;
                        const gDur = gEnd - gStart;
                        const midFrac = ((gStart + gEnd) * 0.5) / durNow;
                        if (gDur >= 0.09 && midFrac >= 0.36 && midFrac <= 0.66) {
                            const score = Math.abs(midFrac - 0.52) - Math.min(0.18, gDur * 0.35);
                            if (score < bestScore) {
                                bestScore = score;
                                bestCutSec = gStart + Math.min(0.05, gDur * 0.45);
                            }
                        }
                    }
                    if (bestCutSec > durNow * 0.35 && (bestCutSec * activeSr) > activeSr * 1.2) {
                        const cutEndN = Math.min(processed.length, Math.round(bestCutSec * activeSr));
                        const truncated = processed.slice(0, cutEndN);
                        const fadeOutN = Math.min(Math.round(activeSr * 0.018), Math.floor(truncated.length / 8));
                        for (let i = 0; i < fadeOutN; i += 1) {
                            truncated[truncated.length - 1 - i] *= 0.5 * (1 - Math.cos((Math.PI * i) / fadeOutN));
                        }
                        processed = truncated;
                        selfRepeatCorrected = true;
                    }
                }
            }
            // Only shorten long dead AI thinking stalls (>=360ms) so Gemini's natural phrasing cadence stays intact
            processed = smoothLiveThinkingPauses(processed, activeSr, 165, 360);
            const ownsProcessedBuf = processed && processed !== res.pcm;
            processed = softenHarshHighsPcm(processed, activeSr, ownsProcessedBuf);
            // Level RMS loudness BEFORE pause compaction & WSOLA so quiet Turkish syllables stay protected
            if (processed && processed.length > 0) {
                let sumSq = 0;
                let pk = 0;
                for (let i = 0; i < processed.length; i += 1) {
                    const v = processed[i];
                    const a = v < 0 ? -v : v;
                    if (a > pk) pk = a;
                    sumSq += v * v;
                }
                const rms = Math.sqrt(sumSq / processed.length);
                if (rms > 0.008 && pk > 0.01) {
                    let gain = Math.max(0.78, Math.min(1.65, 0.145 / rms));
                    if (pk * gain > 0.92) gain = 0.92 / pk;
                    if (Math.abs(gain - 1.0) > 0.04) {
                        const leveled = processed !== res.pcm ? processed : new Float32Array(processed.length);
                        for (let i = 0; i < processed.length; i += 1) {
                            const scaled = processed[i] * gain;
                            leveled[i] = scaled > 0.96 ? 0.96 : (scaled < -0.96 ? -0.96 : scaled);
                        }
                        processed = leveled;
                    }
                }
            }
            // Keep clean un-WSOLA'd copy so playback-time fit never stacks double WSOLA passes
            const baseClean = processed;
            const segDur = Math.max(0.65, Number(msg.segmentDurationSec) || Number(msg.targetDurationSec) || (hasInputPcm ? (pcm16Float32.length / 16000) : (processed ? (processed.length / activeSr) : 3.0)));
            const leadDelaySec = hasInputPcm ? detectLeadingSpeechDelaySec(pcm16Float32, 16000) : 0;
            const rawFit = Math.max(0.65, Number(msg.maxFitDurationSec) || (segDur - 0.08));
            const fitTarget = Math.max(0.60, rawFit - leadDelaySec);
            const rawDur = processed.length / activeSr;
            if (rawDur > fitTarget + 0.08 && typeof compactInternalPauses === 'function') {
                processed = compactInternalPauses(processed, activeSr, fitTarget);
            }
            const afterPauseDur = processed.length / activeSr;
            const hasExplicitSpeakerMode = Boolean(msg && (msg.speakerCountMode === 'multi' || msg.speakerCountMode === 'single'));
            // Short utterances (<=2.5s) lose consonant intelligibility if squeezed past 1.48x; keep >=2.6s up to 1.85x.
            const maxPrefetchSpeed = hasExplicitSpeakerMode
                ? (afterPauseDur < 2.60 ? 1.48 : 1.85)
                : 1.15;
            let prefetchWsolaScale = 1.0;
            if (afterPauseDur > fitTarget + (hasExplicitSpeakerMode ? 0.08 : 0.16)) {
                const ratio = Math.min(maxPrefetchSpeed, afterPauseDur / fitTarget);
                prefetchWsolaScale = Number(ratio.toFixed(3));
                processed = timeScalePcmWsola(processed, activeSr, ratio);
            } else if (hasExplicitSpeakerMode && (rawFit - segDur) < 0.60 && fitTarget >= 3.2 && afterPauseDur >= 1.8 && afterPauseDur < fitTarget * 0.68) {
                const ratio = Math.max(0.86, afterPauseDur / (fitTarget * 0.85));
                prefetchWsolaScale = Number(ratio.toFixed(3));
                processed = timeScalePcmWsola(processed, activeSr, ratio);
            }
            const speechSpans = extractSpeechSpans(processed, activeSr);
            const entry = {
                pcm: processed,
                basePcm: processed === baseClean ? null : baseClean,
                sampleRate: activeSr,
                durationSec: processed.length / activeSr,
                rawDurationSec: Number(rawDur.toFixed(3)),
                wsolaScale: prefetchWsolaScale,
                segmentDurationSec: segDur,
                leadDelaySec,
                speechSpans,
                keyIndex: res.keyIndex,
                totalKeys: res.totalKeys,
                keyTail: res.keyTail || '',
                attemptedKeys,
                totalTokens: res.totalTokens || 0,
                outputText: res.outputText || '',
                spokenText: res.spokenText || '',
                inputText: res.inputText || '',
                debugPrompt: res.debugPrompt || '',
                debugClientText: res.debugClientText || '',
                elapsedMs: res.elapsedMs || 0,
                scriptMode: reqScriptMode,
                voiceName: genderCorrected ? fallbackVoice : (msg.voiceName || ''),
                genderCorrected,
                selfRepeatCorrected
            };
            rememberLiveEntry(segKey, entry, entrySegStartSec, entrySegEndSec);
            return { ...entry, cached: false };
        })().finally(() => {
            if (liveInFlight.get(segKey) === job) {
                liveInFlight.delete(segKey);
            }
        });

        liveInFlight.set(segKey, job);
        return await job;
    }

    function dispatchOffscreenMessage(msg, _sender, sendResponse) {
        if (!msg || msg.target !== 'fys-offscreen') return false;

        if (msg.performanceMode !== undefined && Boolean(msg.performanceMode) !== runner.performanceMode && msg.action !== 'SET_PERF_MODE') {
            runner.setPerformanceMode(msg.performanceMode).catch(() => { });
        }

        if (msg.action === 'SET_PERF_MODE') {
            runner.setPerformanceMode(msg.performanceMode)
                .then(() => sendResponse({ ok: true, performanceMode: runner.performanceMode }))
                .catch(() => sendResponse({ ok: true, performanceMode: runner.performanceMode }));
            return true;
        }

        if (msg.action === 'PREPARE') {
            if (!ortRuntime) {
                sendResponse({
                    ok: false,
                    unsupportedLocalTts: true,
                    error: 'Yerel TTS motoru bu pakette bulunmuyor.'
                });
                return false;
            }
            try { ensureAudioContext(); } catch (_e) { }
            runner.ensureReady(msg.voice, true, { forceWasm: Boolean(msg.forceWasm) })
                .then(() => {
                    if (msg.warmSpeakers) {
                        const warmP = runner.warmSpeakerWorker(msg.warmGender !== false);
                        if (warmP && typeof warmP.catch === 'function') warmP.catch(() => { });
                    }
                    sendResponse({
                        ok: true,
                        ep: runner.activeEp,
                        voice: runner.activeVoiceId,
                        performanceMode: runner.performanceMode,
                        forcedWasm: Boolean(runner.forceWasm)
                    });
                })
                .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : String(err) }));
            return true;
        }

        if (msg.action === 'EMBED_SPEAKERS') {
            runner.extractSpeakerEmbeddings(msg.cues, msg.audioWindow || null, Boolean(msg.computeAcoustics), Number(msg.inlineGenderCount) || 0)
                .then((results) => sendResponse({ ok: true, results }))
                .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : String(err) }));
            return true;
        }

        if (msg.action === 'CLASSIFY_GENDER') {
            runner.classifySpeakerGenders(msg.genderItems)
                .then((results) => sendResponse({ ok: true, results }))
                .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : String(err) }));
            return true;
        }

        if (msg.action === 'MDX_PREPARE') {
            runner.ensureMdxModel(msg.tabId)
                .then((res) => sendResponse(res))
                .catch((err) => sendResponse({ ok: false, message: err && err.message ? err.message : String(err) }));
            return true;
        }

        if (msg.action === 'MDX_SEPARATE') {
            runner.separateMdxChunk(msg.pcmB64, msg.sampleRate, msg.slotIdx, msg.startSec, msg.outSamples, msg.tabId)
                .then((res) => sendResponse(res))
                .catch((err) => sendResponse({ ok: false, message: err && err.message ? err.message : String(err) }));
            return true;
        }

        if (msg.action === 'MDX_DISPOSE') {
            runner.disposeMdxModel()
                .then(() => sendResponse({ ok: true }))
                .catch(() => sendResponse({ ok: true }));
            return true;
        }

        if (msg.action === 'SPEAKER_DISPOSE') {
            runner.disposeSpeakerResources()
                .then(() => sendResponse({ ok: true }))
                .catch(() => sendResponse({ ok: true }));
            return true;
        }

        if (msg.action === 'SET_VOICE') {
            const nextVoice = normalizeDubVoiceId(msg.voice);
            runner.voiceResetEpoch += 1;
            runner.activeVoiceId = nextVoice;
            pausedClip = null;
            pendingPausedClip = null;
            clearQueuedClips();
            runner.clearQueues(true);
            stopActiveAudio(true);
            runner.getVoiceStyle(nextVoice)
                .then(() => sendResponse({ ok: true, voice: nextVoice }))
                .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : String(err) }));
            return true;
        }

        if (msg.action === 'PREFETCH') {
            runner.schedulePrefetch({
                cueIdx: msg.cueIdx,
                text: msg.text || '',
                targetDurationSec: Number(msg.targetDurationSec) || 2.0,
                keepContinuation: Boolean(msg.keepContinuation),
                voiceId: normalizeDubVoiceId(msg.voice || runner.activeVoiceId),
                speakerTempo: normalizeSpeakerTempo(msg.speakerTempo),
                voiceEpoch: runner.voiceResetEpoch
            }).then((res) => sendResponse(res))
                .catch((err) => sendResponse({ ok: false, error: (err && err.message) || String(err) }));
            return true;
        }

        if (msg.action === 'PLAY') {
            const reqGen = Number(msg.playGeneration) || 0;
            const reqVoice = normalizeDubVoiceId(msg.voice || runner.activeVoiceId);
            if (msg.dubGain !== undefined) {
                currentDubGain = clampDubGain(msg.dubGain);
            }
            // Immediately fade out previous speaker when speaker voice changes so old voice never continues over new speaker
            const activeVoiceDiffers = Boolean(activeSource && activePlayMeta && activePlayMeta.voice && activePlayMeta.voice !== reqVoice);
            const queuedVoiceDiffers = queuedNextClips.some((q) => q && q.meta && q.meta.voice && q.meta.voice !== reqVoice);
            if (activeVoiceDiffers || queuedVoiceDiffers) {
                clearQueuedClips();
                stopEpoch += 1;
                if (activeVoiceDiffers) stopActiveAudio(true);
            }
            isVideoPaused = false;
            pausedClip = null;
            pendingPausedClip = null;
            playbackEpoch += 1;
            const jobEpoch = playbackEpoch;

            try { ensureAudioContext(); } catch (_e) { }
            runner.schedulePlay({
                tabId: msg.tabId,
                cueIdx: msg.cueIdx,
                text: msg.text || '',
                targetDurationSec: Number(msg.targetDurationSec) || 2.0,
                sentWallMs: Number(msg.sentWallMs) || Date.now(),
                playbackRate: Number(msg.playbackRate) || 1.0,
                cueOffsetSec: Number(msg.cueOffsetSec) || 0,
                fullWindowSec: Number(msg.fullWindowSec) || 0,
                replayAfterPause: Boolean(msg.replayAfterPause),
                playGeneration: reqGen,
                epoch: jobEpoch,
                keepContinuation: Boolean(msg.keepContinuation),
                voiceId: reqVoice,
                speakerTempo: normalizeSpeakerTempo(msg.speakerTempo)
            }).then((res) => sendResponse(res))
                .catch((err) => sendResponse({ ok: false, error: (err && err.message) || String(err) }));
            return true;
        }

        if (msg.action === 'PAUSE') {
            isVideoPaused = true;
            clearQueuedClips();
            runner.clearQueues(false);
            if (activeSource && activePlayMeta && audioCtx) {
                const rate = Math.max(0.5, activePlaybackRate || 1.0);
                const elapsed = Math.max(0, (audioCtx.currentTime - activeStartedCtxTime) * rate);
                const resumeOffset = activeStartOffsetSec + elapsed;
                if (resumeOffset < activePlayMeta.durationSec - 0.08) {
                    pausedClip = {
                        entry: activePlayMeta.entry,
                        offsetSec: resumeOffset,
                        playbackRate: rate,
                        meta: {
                            tabId: activePlayMeta.tabId,
                            cueIdx: activePlayMeta.cueIdx,
                            segKey: activePlayMeta.segKey || '',
                            segStartSec: activePlayMeta.segStartSec,
                            segEndSec: activePlayMeta.segEndSec,
                            maxFitDurationSec: activePlayMeta.maxFitDurationSec,
                            playGeneration: activePlayMeta.playGeneration,
                            epoch: activePlayMeta.epoch,
                            stopEpoch: activePlayMeta.stopEpoch,
                            voice: activePlayMeta.voice
                        }
                    };
                }
            }
            stopActiveAudio(false);
            // Keep AudioContext warm with zero active sources instead of suspending hardware,
            // avoiding 150-450ms WASAPI wake glitches and frozen currentTime drift after long pauses.
            sendResponse({ ok: true, offscreenSessionId: OFFSCREEN_SESSION_ID });
            return false;
        }

        if (msg.action === 'RESUME') {
            isVideoPaused = false;
            if (msg.clearPausedClip) {
                pausedClip = null;
                pendingPausedClip = null;
                sendResponse({ ok: true, resumed: false, skippedLate: false, needsReplay: false, offscreenSessionId: OFFSCREEN_SESSION_ID });
                return false;
            }
            const ctx = ensureAudioContext();
            const targetCue = typeof msg.cueIdx === 'number' ? msg.cueIdx : undefined;
            const finishResume = () => {
                if (isVideoPaused) {
                    sendResponse({ ok: true, resumed: false, needsReplay: false, offscreenSessionId: OFFSCREEN_SESSION_ID });
                    return;
                }
                let resumed = false;
                let skippedLate = false;
                if (
                    pendingPausedClip
                    && pendingPausedClip.meta.epoch === playbackEpoch
                    && pendingPausedClip.meta.stopEpoch === stopEpoch
                    && (targetCue === undefined || pendingPausedClip.meta.cueIdx === targetCue)
                ) {
                    const clip = pendingPausedClip;
                    pendingPausedClip = null;
                    resumed = playClipFromEntry(clip.entry, 0, clip.targetDurationSec, clip.meta, false);
                } else if (
                    pausedClip
                    && pausedClip.meta.epoch === playbackEpoch
                    && pausedClip.meta.stopEpoch === stopEpoch
                    && (targetCue === undefined || pausedClip.meta.cueIdx === targetCue)
                ) {
                    const clip = pausedClip;
                    pausedClip = null;
                    const reqMediaT = msg.mediaTimeSec !== undefined ? Number(msg.mediaTimeSec) : NaN;
                    const reqRate = Math.max(0.5, Math.min(2.2, Number(msg.playbackRate) || clip.playbackRate || 1.0));
                    if (clip.meta.voice === 'live' && Number.isFinite(reqMediaT) && Number.isFinite(clip.meta.segStartSec)) {
                        const lockedResume = buildTimelineLockedLivePlayback(clip.entry, {
                            segStartSec: clip.meta.segStartSec,
                            segEndSec: clip.meta.segEndSec,
                            maxFitDurationSec: clip.meta.maxFitDurationSec,
                            liveVideoTimeNow: reqMediaT,
                            queueWaitSec: 0,
                            playbackRate: reqRate,
                            speakerCountMode: clip.meta.speakerCountMode || ''
                        });
                        if (!lockedResume || lockedResume.skippedLate || lockedResume.silent || !lockedResume.entry) {
                            skippedLate = Boolean(lockedResume && lockedResume.skippedLate);
                            resumed = false;
                        } else {
                            resumed = playClipFromEntry(
                                lockedResume.entry,
                                lockedResume.offsetSec,
                                0,
                                clip.meta,
                                false,
                                lockedResume.delaySec,
                                lockedResume.playbackRate
                            );
                        }
                    } else {
                        let playOff = clip.offsetSec;
                        const reqCueOff = Number(msg.cueOffsetSec);
                        const fullWin = Number(msg.fullWindowSec);
                        if (Number.isFinite(reqCueOff) && reqCueOff >= 0 && fullWin > 0.5 && clip.entry && clip.entry.durationSec > 0.4) {
                            const mappedOff = (reqCueOff / fullWin) * clip.entry.durationSec;
                            if (Math.abs(mappedOff - playOff) > 0.32) {
                                playOff = mappedOff;
                            }
                        }
                        if (clip.entry && playOff < clip.entry.durationSec - 0.14) {
                            resumed = playClipFromEntry(clip.entry, Math.max(0, playOff), 0, clip.meta, false, 0, reqRate);
                        } else {
                            skippedLate = true;
                            resumed = false;
                        }
                    }
                } else {
                    pausedClip = null;
                    pendingPausedClip = null;
                    resumed = Boolean(runner.pendingPlayJob && runner.pendingPlayJob.epoch === playbackEpoch && (targetCue === undefined || runner.pendingPlayJob.cueIdx === targetCue));
                }
                runner.kickWorker();
                sendResponse({ ok: true, resumed, skippedLate, needsReplay: !resumed && !skippedLate, offscreenSessionId: OFFSCREEN_SESSION_ID });
            };
            if (!ctx || ctx.state === 'running') {
                finishResume();
                return false;
            }
            ensureAudioContextReady().then(finishResume).catch(finishResume);
            return true;
        }

        if (msg.action === 'SET_VOLUME') {
            currentDubGain = clampDubGain(msg.dubGain);
            if (activeGain && audioCtx) {
                try {
                    const now = audioCtx.currentTime;
                    if (typeof activeGain.gain.cancelScheduledValues === 'function') {
                        activeGain.gain.cancelScheduledValues(now);
                    }
                    activeGain.gain.setValueAtTime(activeGain.gain.value, now);
                    activeGain.gain.linearRampToValueAtTime(currentDubGain, now + 0.02);
                } catch (e) {
                    activeGain.gain.value = currentDubGain;
                }
            }
            if (activeStreamSession && activeStreamSession.gainNode && audioCtx) {
                try {
                    const now = audioCtx.currentTime;
                    activeStreamSession.gainNode.gain.cancelScheduledValues(now);
                    activeStreamSession.gainNode.gain.setValueAtTime(activeStreamSession.gainNode.gain.value, now);
                    activeStreamSession.gainNode.gain.linearRampToValueAtTime(currentDubGain, now + 0.02);
                } catch (e) {
                    activeStreamSession.gainNode.gain.value = currentDubGain;
                }
            }
            sendResponse({ ok: true, dubGain: currentDubGain });
            return false;
        }

        function buildLiveSilentPayload(entry, skippedLate = false) {
            return {
                ok: true,
                silent: true,
                skippedLate: Boolean(skippedLate),
                durationSec: entry.durationSec || 0,
                leadDelaySec: entry.leadDelaySec || 0,
                cached: Boolean(entry.cached),
                keyIndex: entry.keyIndex,
                totalKeys: entry.totalKeys,
                keyTail: entry.keyTail || '',
                attemptedKeys: Array.isArray(entry.attemptedKeys) ? entry.attemptedKeys : [],
                totalTokens: entry.totalTokens || 0,
                outputText: entry.outputText || '',
                inputText: entry.inputText || '',
                speechSpans: Array.isArray(entry.speechSpans) ? entry.speechSpans : [],
                offscreenSessionId: OFFSCREEN_SESSION_ID
            };
        }

        if (msg.action === 'LIVE_TRANSLATE_PREFETCH') {
            ensureAudioContext();
            resolveLiveTranslateSegment(msg, null)
                .then((entry) => {
                    if (!entry.silent) {
                        const tokTxt = entry.totalTokens > 0 ? ` · ${entry.totalTokens} tok` : '';
                        const keyTxt = entry.keyTail ? ` (${entry.keyTail})` : '';
                        emitEventToTab(msg.tabId, {
                            event: 'live_status',
                            keyIndex: entry.keyIndex,
                            totalKeys: entry.totalKeys,
                            keyTail: entry.keyTail || '',
                            totalTokens: entry.totalTokens,
                            outputText: entry.outputText,
                            inputText: entry.inputText,
                            statusText: `Hazır · K${(entry.keyIndex || 0) + 1}/${entry.totalKeys || 1}${keyTxt}${tokTxt}`
                        });
                    }
                    sendResponse({
                        ok: true,
                        silent: Boolean(entry.silent),
                        noSpeechFromModel: Boolean(entry.noSpeechFromModel),
                        durationSec: entry.durationSec,
                        rawDurationSec: entry.rawDurationSec || entry.durationSec,
                        wsolaScale: typeof entry.wsolaScale === 'number' ? entry.wsolaScale : 1.0,
                        leadDelaySec: entry.leadDelaySec || 0,
                        cached: Boolean(entry.cached),
                        keyIndex: entry.keyIndex,
                        totalKeys: entry.totalKeys,
                        keyTail: entry.keyTail || '',
                        attemptedKeys: Array.isArray(entry.attemptedKeys) ? entry.attemptedKeys : [],
                        totalTokens: entry.totalTokens || 0,
                        outputText: entry.outputText || '',
                        spokenText: entry.spokenText || '',
                        inputText: entry.inputText || '',
                        debugPrompt: entry.debugPrompt || '',
                        debugClientText: entry.debugClientText || '',
                        elapsedMs: entry.elapsedMs || 0,
                        voiceName: entry.voiceName || '',
                        speechSpans: Array.isArray(entry.speechSpans) ? entry.speechSpans : [],
                        selfRepeatCorrected: Boolean(entry.selfRepeatCorrected),
                        genderCorrected: Boolean(entry.genderCorrected),
                        offscreenSessionId: OFFSCREEN_SESSION_ID
                    });
                })
                .catch((err) => {
                    const errMsg = err && err.message ? err.message : String(err);
                    const errCode = (err && err.code) ? String(err.code) : '';
                    const waitMs = (err && Number(err.waitMs)) || 0;
                    const keyTail = (err && err.keyTail) ? String(err.keyTail) : '';
                    const attemptedKeys = (err && Array.isArray(err.attemptedKeys)) ? err.attemptedKeys : [];
                    if (!/aborted/i.test(errMsg)) {
                        emitEventToTab(msg.tabId, {
                            event: 'live_status',
                            isError: true,
                            keyTail,
                            statusText: `${keyTail ? `${keyTail} · ` : ''}${errMsg}`.slice(0, 96)
                        });
                    }
                    sendResponse({ ok: false, code: errCode, waitMs, error: errMsg, keyTail, attemptedKeys });
                });
            return true;
        }

        if (msg.action === 'LIVE_TRANSLATE_PLAY') {
            const reqGen = Number(msg.playGeneration) || 0;
            if (msg.dubGain !== undefined) {
                currentDubGain = clampDubGain(msg.dubGain);
            }
            isVideoPaused = false;
            pausedClip = null;
            pendingPausedClip = null;
            if (msg.forceRestart) {
                clearQueuedClips();
                stopActiveAudio(true);
            }
            const myStopEpoch = stopEpoch;
            const myLiveEpoch = liveEpoch;
            ensureAudioContext();

            const segKey = String((msg && msg.segKey) || '');
            const reqSegStartSec = Number.isFinite(Number(msg.segStartSec)) ? Number(msg.segStartSec) : NaN;
            const reqSegEndSec = Number.isFinite(Number(msg.segEndSec)) ? Number(msg.segEndSec) : NaN;
            const reqSentWallMs = Number(msg.sentWallMs) || Date.now();
            const reqPlaybackRate = Math.max(0.5, Math.min(2.2, Number(msg.playbackRate) || 1.0));
            const initStartOffset = Math.max(0, Number(msg.startOffsetSec) || 0);
            const initDelaySec = Math.max(0, Number(msg.startDelaySec) || 0);
            const hasExplicitMediaTime = msg.mediaTimeSec !== undefined && Number.isFinite(Number(msg.mediaTimeSec));
            const reqMediaTimeSec = hasExplicitMediaTime
                ? Number(msg.mediaTimeSec)
                : ((Number.isFinite(reqSegStartSec) ? reqSegStartSec : 0) + (initStartOffset > 0 ? initStartOffset : -initDelaySec * reqPlaybackRate));

            const activeKeyNow = activeStreamSession
                ? activeStreamSession.segKey
                : (activePlayMeta ? activePlayMeta.segKey : '');
            const activeSegStartNow = activeStreamSession && Number.isFinite(activeStreamSession.segStartSec)
                ? activeStreamSession.segStartSec
                : (activePlayMeta && Number.isFinite(activePlayMeta.segStartSec) ? activePlayMeta.segStartSec : -1);
            const activeCueNow = activeStreamSession
                ? activeStreamSession.cueIdx
                : (activePlayMeta ? activePlayMeta.cueIdx : -1);
            const hasQueuedLive = queuedNextClips.some((q) => q && q.meta && q.meta.voice === 'live' && q.meta.stopEpoch === stopEpoch);
            const hasActiveLiveNow = Boolean(
                activeStreamSession
                || hasQueuedLive
                || (activeSource && activePlayMeta && activePlayMeta.voice === 'live' && getRemainingPlaybackSec() > 0.04)
            );
            const isEarlierByTimeline = Number.isFinite(reqSegStartSec) && activeSegStartNow >= 0
                ? (reqSegStartSec + 0.05 < activeSegStartNow)
                : (Number(msg.segIdx) < Number(activeCueNow));
            if (hasActiveLiveNow && isEarlierByTimeline) {
                sendResponse({ ok: false, staleOrder: true });
                return false;
            }
            const alreadySame = Boolean(
                (segKey && activeKeyNow && segKey === activeKeyNow)
                || (segKey && queuedNextClips.some((q) => q && q.meta && q.meta.segKey === segKey))
                || (!segKey && (Number(msg.segIdx) === Number(activeCueNow) || queuedNextClips.some((q) => q && q.meta && q.meta.cueIdx === msg.segIdx)))
            );
            if (hasActiveLiveNow && alreadySame) {
                sendResponse({ ok: true, alreadyQueued: true });
                return false;
            }

            // Stream cold active turn chunk-by-chunk ONLY when nothing is playing AND not mid-segment seeking
            let streamPlayer = null;
            if (!hasActiveLiveNow && initStartOffset <= 0.18 && getTotalRemainingPlaybackSec() <= 0.04 && segKey && !liveCache.has(segKey) && !liveInFlight.has(segKey)) {
                stopActiveAudio(false);
                let coldLeadDelaySec = 0;
                if (msg && msg.pcmB64 && LiveTranslateApi && typeof LiveTranslateApi.base64ToBytes === 'function') {
                    const coldBytes = LiveTranslateApi.base64ToBytes(msg.pcmB64);
                    const coldPcm16 = coldBytes.length >= 1600 ? LiveTranslateApi.int16PcmBytesToFloat32(coldBytes) : null;
                    if (coldPcm16 && coldPcm16.length >= 1600) {
                        coldLeadDelaySec = detectLeadingSpeechDelaySec(coldPcm16, 16000);
                    }
                }
                streamPlayer = createLiveStreamPlayer({
                    cueIdx: msg.segIdx,
                    segKey,
                    segStartSec: Number.isFinite(reqSegStartSec) ? reqSegStartSec : 0,
                    segEndSec: Number.isFinite(reqSegEndSec) ? reqSegEndSec : 0,
                    maxFitDurationSec: Number(msg.maxFitDurationSec) || 0,
                    leadDelaySec: coldLeadDelaySec,
                    sentWallMs: reqSentWallMs,
                    tabId: msg.tabId,
                    voiceName: msg.voiceName || '',
                    playGeneration: reqGen,
                    stopEpoch: myStopEpoch,
                    liveEpoch: myLiveEpoch
                });
                activeStreamSession = streamPlayer;
            }

            Promise.all([
                resolveLiveTranslateSegment(msg, streamPlayer ? (f32, sr) => streamPlayer.scheduleChunk(f32, sr) : null),
                ensureAudioContextReady()
            ])
                .then(([entry]) => {
                    if (myStopEpoch !== stopEpoch || myLiveEpoch !== liveEpoch || isVideoPaused) {
                        if (streamPlayer) {
                            if (activeStreamSession === streamPlayer) activeStreamSession = null;
                            streamPlayer.stopAndClear();
                        }
                        const pauseInterrupted = Boolean(isVideoPaused && myStopEpoch === stopEpoch && myLiveEpoch === liveEpoch);
                        const cachedEntry = (segKey && liveCache.has(segKey)) ? liveCache.get(segKey) : null;
                        sendResponse({
                            ok: false,
                            aborted: true,
                            pausedDeferred: pauseInterrupted,
                            cachedInOffscreen: Boolean(cachedEntry && !cachedEntry.silent),
                            durationSec: cachedEntry ? (cachedEntry.durationSec || 0) : 0,
                            leadDelaySec: cachedEntry ? (cachedEntry.leadDelaySec || 0) : 0,
                            keyIndex: cachedEntry ? cachedEntry.keyIndex : 0,
                            totalKeys: cachedEntry ? cachedEntry.totalKeys : 1,
                            keyTail: cachedEntry ? (cachedEntry.keyTail || '') : '',
                            attemptedKeys: (cachedEntry && Array.isArray(cachedEntry.attemptedKeys)) ? cachedEntry.attemptedKeys : [],
                            totalTokens: cachedEntry ? (cachedEntry.totalTokens || 0) : 0,
                            outputText: cachedEntry ? (cachedEntry.outputText || '') : '',
                            inputText: cachedEntry ? (cachedEntry.inputText || '') : '',
                            speechSpans: (cachedEntry && Array.isArray(cachedEntry.speechSpans)) ? cachedEntry.speechSpans : [],
                            offscreenSessionId: OFFSCREEN_SESSION_ID
                        });
                        return;
                    }
                    if (entry.silent || !entry.pcm || entry.pcm.length === 0) {
                        if (streamPlayer) {
                            if (activeStreamSession === streamPlayer) activeStreamSession = null;
                            streamPlayer.stopAndClear();
                        }
                        sendResponse(buildLiveSilentPayload(entry, false));
                        return;
                    }

                    // Compute exact real video media clock AT THIS EXACT MOMENT (absorbs IPC + cold WS latency!)
                    const ipcElapsedSec = Math.max(0, Math.min(25.0, (Date.now() - reqSentWallMs) / 1000));
                    const liveVideoTimeNow = reqMediaTimeSec + ipcElapsedSec * reqPlaybackRate;
                    const segDurCanonical = Math.max(0.5, Number(msg.segmentDurationSec) || Number(entry.segmentDurationSec) || entry.durationSec);
                    const effSegStart = Number.isFinite(reqSegStartSec)
                        ? reqSegStartSec
                        : (hasExplicitMediaTime ? Math.max(0, reqMediaTimeSec - initStartOffset) : 0);
                    const effSegEnd = Number.isFinite(reqSegEndSec) ? Math.max(effSegStart + 0.45, reqSegEndSec) : (effSegStart + segDurCanonical);

                    let started = false;
                    let queuedSeamless = false;
                    let interruptedPrev = false;
                    let finalPlayDurationSec = entry.durationSec;
                    let appliedWsolaScale = entry.wsolaScale || 1.0;
                    let appliedOffsetSec = 0;
                    let appliedDelaySec = 0;
                    if (streamPlayer && activeStreamSession === streamPlayer && streamPlayer.hasEnqueuedAudio) {
                        streamPlayer.markWsDone();
                        started = true;
                    } else {
                        if (streamPlayer) {
                            if (activeStreamSession === streamPlayer) activeStreamSession = null;
                            streamPlayer.stopAndClear();
                            streamPlayer = null;
                        }
                        const meta = {
                            tabId: msg.tabId,
                            cueIdx: msg.segIdx,
                            segKey,
                            segStartSec: effSegStart,
                            segEndSec: effSegEnd,
                            maxFitDurationSec: Number(msg.maxFitDurationSec) || segDurCanonical,
                            speakerCountMode: msg.speakerCountMode || '',
                            voiceName: msg.voiceName || '',
                            playGeneration: reqGen,
                            epoch: playbackEpoch,
                            stopEpoch: myStopEpoch,
                            voice: 'live'
                        };
                        const remSec = getRemainingPlaybackSec();
                        const queuedLiveNow = queuedNextClips.some((q) => q && q.meta && q.meta.voice === 'live' && q.meta.stopEpoch === stopEpoch);
                        const livePlayingNow = Boolean(
                            activeStreamSession
                            || queuedLiveNow
                            || (activeSource && activePlayMeta && activePlayMeta.voice === 'live' && remSec > 0.04)
                        );
                        const curStartNow = activeStreamSession && Number.isFinite(activeStreamSession.segStartSec)
                            ? activeStreamSession.segStartSec
                            : (activePlayMeta && Number.isFinite(activePlayMeta.segStartSec) ? activePlayMeta.segStartSec : -1);
                        const curPlayingCue = activeStreamSession
                            ? activeStreamSession.cueIdx
                            : (activePlayMeta ? activePlayMeta.cueIdx : -1);
                        const curVoiceNameNow = (activeStreamSession && activeStreamSession.voiceName)
                            || (activePlayMeta && activePlayMeta.voiceName)
                            || '';

                        if (livePlayingNow) {
                            const earlierNow = curStartNow >= 0
                                ? (effSegStart + 0.05 < curStartNow)
                                : (Number(msg.segIdx) < Number(curPlayingCue));
                            if (earlierNow) {
                                sendResponse({ ok: false, staleOrder: true });
                                return;
                            }
                            const overlapsActiveOrQueued = (itemMeta, itemStart, itemEnd) => {
                                if (!itemMeta) return false;
                                if (segKey && itemMeta.segKey === segKey) return true;
                                if (!Number.isFinite(itemStart) || !Number.isFinite(itemEnd)) return false;
                                const ov = Math.min(effSegEnd, itemEnd) - Math.max(effSegStart, itemStart);
                                const minDur = Math.max(0.25, Math.min(effSegEnd - effSegStart, itemEnd - itemStart));
                                return ov > minDur * 0.65;
                            };
                            const dupNow = !msg.forceRestart && (
                                (activePlayMeta && overlapsActiveOrQueued(activePlayMeta, activePlayMeta.segStartSec, activePlayMeta.segEndSec))
                                || (activeStreamSession && overlapsActiveOrQueued(activeStreamSession, activeStreamSession.segStartSec, activeStreamSession.segEndSec))
                                || queuedNextClips.some((q) => q && q.meta && overlapsActiveOrQueued(q.meta, q.segStartSec, q.segEndSec))
                            );
                            if (dupNow) {
                                started = true;
                            } else {
                                const spokenStart = effSegStart + (Number(entry.leadDelaySec) || 0);
                                const alreadyIntoNewSeg = Math.max(0, liveVideoTimeNow - spokenStart);
                                const totalRemSec = getTotalRemainingPlaybackSec();
                                const finishAtVideoSec = liveVideoTimeNow + totalRemSec * reqPlaybackRate;
                                const isSpeakerTurnChange = Boolean(
                                    msg.voiceName && curVoiceNameNow && msg.voiceName !== curVoiceNameNow
                                );
                                // Queue without mid-sentence interruption when delay stays bounded,
                                // but never stack >4.2s lag or let an old speaker stall an incoming new speaker by >0.6s.
                                const segTailAllowance = Math.max(0, Number(msg.maxFitDurationSec) ? (Number(msg.maxFitDurationSec) - segDurCanonical) : 0);
                                const maxQueueWaitSec = queuedLiveNow ? 4.4 : 4.0;
                                const maxLateEntrySec = activeStreamSession ? 2.4 : 2.0;
                                const maxQueuedFinishVideoSec = effSegEnd + Math.min(1.6, Math.max(0.95, segTailAllowance + 0.55));
                                const speakerChangeOverrun = isSpeakerTurnChange && alreadyIntoNewSeg >= 0.30 && totalRemSec > 0.60;
                                const fitsQueueDirectly = !speakerChangeOverrun && totalRemSec <= maxQueueWaitSec && (alreadyIntoNewSeg <= maxLateEntrySec || finishAtVideoSec < maxQueuedFinishVideoSec);
                                const preserveActiveSpeechBehind = !speakerChangeOverrun && liveVideoTimeNow <= effSegEnd + 0.35 && totalRemSec <= 4.1 && queuedNextClips.length < 2;
                                if (!msg.forceRestart && (fitsQueueDirectly || preserveActiveSpeechBehind)) {
                                    const lockedQueued = buildTimelineLockedLivePlayback(entry, {
                                        segStartSec: effSegStart,
                                        segEndSec: effSegEnd,
                                        maxFitDurationSec: Number(msg.maxFitDurationSec) || segDurCanonical,
                                        liveVideoTimeNow,
                                        queueWaitSec: fitsQueueDirectly ? totalRemSec : Math.min(totalRemSec, 3.5),
                                        playbackRate: reqPlaybackRate,
                                        fromQueuedTransition: true,
                                        speakerCountMode: msg.speakerCountMode || ''
                                    });
                                    if (!lockedQueued || lockedQueued.skippedLate || lockedQueued.silent || !lockedQueued.entry) {
                                        sendResponse(buildLiveSilentPayload(entry, lockedQueued && lockedQueued.skippedLate));
                                        return;
                                    }
                                    appliedWsolaScale = lockedQueued.wsolaScale || appliedWsolaScale;
                                    appliedOffsetSec = lockedQueued.offsetSec || 0;
                                    appliedDelaySec = lockedQueued.delaySec || 0;
                                    finalPlayDurationSec = lockedQueued.entry.durationSec;
                                    while (queuedNextClips.length >= 2) {
                                        queuedNextClips.shift();
                                    }
                                    const ctxNow = audioCtx ? audioCtx.currentTime : 0;
                                    queuedNextClips.push({
                                        rawEntry: entry,
                                        entry: lockedQueued.entry,
                                        offsetSec: lockedQueued.offsetSec,
                                        delaySec: lockedQueued.delaySec,
                                        playbackRate: lockedQueued.playbackRate,
                                        targetDurationSec: lockedQueued.entry.durationSec,
                                        segStartSec: effSegStart,
                                        segEndSec: effSegEnd,
                                        maxFitDurationSec: Number(msg.maxFitDurationSec) || segDurCanonical,
                                        speakerCountMode: msg.speakerCountMode || '',
                                        enqueuedAtCtxTime: ctxNow,
                                        enqueuedVideoTime: liveVideoTimeNow,
                                        meta
                                    });
                                    queuedSeamless = true;
                                    started = true;
                                } else {
                                    interruptedPrev = true;
                                    clearQueuedClips();
                                    stopActiveAudio(false);
                                    const lockedNow = buildTimelineLockedLivePlayback(entry, {
                                        segStartSec: effSegStart,
                                        segEndSec: effSegEnd,
                                        maxFitDurationSec: Number(msg.maxFitDurationSec) || segDurCanonical,
                                        liveVideoTimeNow,
                                        queueWaitSec: 0,
                                        playbackRate: reqPlaybackRate,
                                        speakerCountMode: msg.speakerCountMode || ''
                                    });
                                    if (!lockedNow || lockedNow.skippedLate || lockedNow.silent || !lockedNow.entry) {
                                        sendResponse(buildLiveSilentPayload(entry, lockedNow && lockedNow.skippedLate));
                                        return;
                                    }
                                    appliedWsolaScale = lockedNow.wsolaScale || appliedWsolaScale;
                                    appliedOffsetSec = lockedNow.offsetSec || 0;
                                    appliedDelaySec = lockedNow.delaySec || 0;
                                    finalPlayDurationSec = lockedNow.entry.durationSec;
                                    started = playClipFromEntry(lockedNow.entry, lockedNow.offsetSec, lockedNow.entry.durationSec, meta, false, lockedNow.delaySec, lockedNow.playbackRate);
                                }
                            }
                        } else {
                            const lockedDirect = buildTimelineLockedLivePlayback(entry, {
                                segStartSec: effSegStart,
                                segEndSec: effSegEnd,
                                maxFitDurationSec: Number(msg.maxFitDurationSec) || segDurCanonical,
                                liveVideoTimeNow,
                                queueWaitSec: 0,
                                playbackRate: reqPlaybackRate,
                                speakerCountMode: msg.speakerCountMode || ''
                            });
                            if (!lockedDirect || lockedDirect.skippedLate || lockedDirect.silent || !lockedDirect.entry) {
                                sendResponse(buildLiveSilentPayload(entry, lockedDirect && lockedDirect.skippedLate));
                                return;
                            }
                            appliedWsolaScale = lockedDirect.wsolaScale || appliedWsolaScale;
                            appliedOffsetSec = lockedDirect.offsetSec || 0;
                            appliedDelaySec = lockedDirect.delaySec || 0;
                            finalPlayDurationSec = lockedDirect.entry.durationSec;
                            started = playClipFromEntry(lockedDirect.entry, lockedDirect.offsetSec, lockedDirect.entry.durationSec, meta, false, lockedDirect.delaySec, lockedDirect.playbackRate);
                        }
                    }
                    const tokTxt = entry.totalTokens > 0 ? ` · ${entry.totalTokens} tok` : '';
                    const voiceTxt = entry.voiceName ? ` · ${entry.voiceName}` : '';
                    const keyTxt = entry.keyTail ? ` (${entry.keyTail})` : '';
                    emitEventToTab(msg.tabId, {
                        event: 'live_status',
                        keyIndex: entry.keyIndex,
                        totalKeys: entry.totalKeys,
                        keyTail: entry.keyTail || '',
                        totalTokens: entry.totalTokens,
                        outputText: entry.outputText,
                        inputText: entry.inputText,
                        statusText: `Aktif${voiceTxt} · K${(entry.keyIndex || 0) + 1}/${entry.totalKeys || 1}${keyTxt}${tokTxt}`
                    });
                    sendResponse({
                        ok: started,
                        durationSec: finalPlayDurationSec,
                        rawDurationSec: entry.rawDurationSec || entry.durationSec,
                        wsolaScale: typeof appliedWsolaScale === 'number' ? appliedWsolaScale : (entry.wsolaScale || 1.0),
                        offsetSec: typeof appliedOffsetSec === 'number' ? appliedOffsetSec : 0,
                        delaySec: typeof appliedDelaySec === 'number' ? appliedDelaySec : 0,
                        voiceName: entry.voiceName || '',
                        scriptMode: entry.scriptMode || '',
                        queuedSeamless,
                        interruptedPrev,
                        leadDelaySec: entry.leadDelaySec || 0,
                        cached: Boolean(entry.cached),
                        keyIndex: entry.keyIndex,
                        totalKeys: entry.totalKeys,
                        keyTail: entry.keyTail || '',
                        attemptedKeys: Array.isArray(entry.attemptedKeys) ? entry.attemptedKeys : [],
                        totalTokens: entry.totalTokens || 0,
                        outputText: entry.outputText || '',
                        spokenText: entry.spokenText || '',
                        inputText: entry.inputText || '',
                        debugPrompt: entry.debugPrompt || '',
                        debugClientText: entry.debugClientText || '',
                        elapsedMs: entry.elapsedMs || 0,
                        speechSpans: Array.isArray(entry.speechSpans) ? entry.speechSpans : [],
                        selfRepeatCorrected: Boolean(entry.selfRepeatCorrected),
                        genderCorrected: Boolean(entry.genderCorrected),
                        offscreenSessionId: OFFSCREEN_SESSION_ID
                    });
                })
                .catch((err) => {
                    if (streamPlayer) {
                        if (activeStreamSession === streamPlayer) activeStreamSession = null;
                        streamPlayer.stopAndClear();
                    }
                    const errMsg = err && err.message ? err.message : String(err);
                    const errCode = (err && err.code) ? String(err.code) : '';
                    const waitMs = (err && Number(err.waitMs)) || 0;
                    const keyTail = (err && err.keyTail) ? String(err.keyTail) : '';
                    const attemptedKeys = (err && Array.isArray(err.attemptedKeys)) ? err.attemptedKeys : [];
                    if (!/aborted/i.test(errMsg)) {
                        emitEventToTab(msg.tabId, {
                            event: 'live_status',
                            isError: true,
                            keyTail,
                            statusText: `${keyTail ? `${keyTail} · ` : ''}${errMsg}`.slice(0, 96)
                        });
                    }
                    sendResponse({ ok: false, code: errCode, waitMs, error: errMsg, keyTail, attemptedKeys });
                });
            return true;
        }

        if (msg.action === 'LIVE_VOICE_PREVIEW_STOP') {
            liveVoicePreviewGen += 1;
            stopLiveVoicePreview();
            sendResponse({ ok: true });
            return false;
        }

        if (msg.action === 'LIVE_VOICE_PREVIEW') {
            if (!LiveTranslateApi) {
                sendResponse({ ok: false, error: 'Live Translate API unavailable' });
                return false;
            }
            const voiceName = String(msg.voiceName || '').trim();
            if (!voiceName) {
                sendResponse({ ok: false, error: 'Voice name is required' });
                return false;
            }
            const targetLang = String(msg.targetLang || 'tr').trim().toLowerCase() || 'tr';
            const targetLangName = String(msg.targetLangName || '').trim();
            const sampleScript = String(msg.guidedScript || '').trim()
                || 'Merhaba, ben bu sesle dublaj yapacağım. Tonumu buradan dinleyebilirsin.';
            const cacheKey = `${voiceName}|${targetLang}`;
            const myPreviewGen = ++liveVoicePreviewGen;
            stopLiveVoicePreview();

            const playPreviewPcm = async (pcmFloat32, sr, wasCached) => {
                if (myPreviewGen !== liveVoicePreviewGen) return { ok: false, aborted: true };
                const ctx = ensureAudioContext();
                if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
                    await ctx.resume().catch(() => { });
                }
                const buf = ctx.createBuffer(1, pcmFloat32.length, sr);
                if (typeof buf.copyToChannel === 'function') {
                    buf.copyToChannel(pcmFloat32, 0);
                } else if (typeof buf.getChannelData === 'function') {
                    buf.getChannelData(0).set(pcmFloat32);
                }
                const src = ctx.createBufferSource();
                src.buffer = buf;
                const gainNode = ctx.createGain();
                const reqGain = Number(msg.dubGain);
                gainNode.gain.value = Number.isFinite(reqGain) ? Math.max(0.05, Math.min(2.0, reqGain)) : currentDubGain;
                src.connect(gainNode);
                gainNode.connect(ctx.destination);
                liveVoicePreviewSource = src;
                src.onended = () => {
                    if (liveVoicePreviewSource === src) {
                        liveVoicePreviewSource = null;
                        emitEventToTab(msg.tabId, {
                            event: 'live_preview_ended',
                            voiceName
                        });
                    }
                };
                src.start();
                return {
                    ok: true,
                    voiceName,
                    durationSec: Number((pcmFloat32.length / sr).toFixed(3)),
                    cached: Boolean(wasCached)
                };
            };

            const cachedEntry = liveVoicePreviewCache.get(cacheKey);
            if (cachedEntry && cachedEntry.pcm && cachedEntry.pcm.length > 0) {
                playPreviewPcm(cachedEntry.pcm, cachedEntry.sampleRate, true)
                    .then((r) => sendResponse(r))
                    .catch((err) => sendResponse({ ok: false, error: (err && err.message) || String(err) }));
                return true;
            }

            // Try bundled offline OGG preview first (0ms latency, 0 API quota, works without API key)
            const tryBundledPreview = async () => {
                if (typeof fetch !== 'function' || !rawOffscreenExtApi || !rawOffscreenExtApi.runtime || typeof rawOffscreenExtApi.runtime.getURL !== 'function') {
                    return null;
                }
                if (!/^[A-Za-z][A-Za-z0-9_-]{1,24}$/.test(voiceName)) return null;
                const localUrl = rawOffscreenExtApi.runtime.getURL(`assets/voice-previews/${voiceName}.ogg`);
                const resp = await fetch(localUrl).catch(() => null);
                if (!resp || !resp.ok) return null;
                const ab = await resp.arrayBuffer();
                if (!ab || ab.byteLength < 100) return null;
                const ctx = ensureAudioContext();
                if (typeof ctx.decodeAudioData !== 'function') return null;
                const decoded = await ctx.decodeAudioData(ab);
                if (!decoded || !decoded.length) return null;
                const ch0 = decoded.getChannelData(0);
                const pcmCopy = new Float32Array(ch0.length);
                pcmCopy.set(ch0);
                return { pcm: pcmCopy, sampleRate: decoded.sampleRate || 24000 };
            };

            tryBundledPreview().then(async (bundled) => {
                if (myPreviewGen !== liveVoicePreviewGen) {
                    sendResponse({ ok: false, aborted: true });
                    return;
                }
                if (bundled && bundled.pcm && bundled.pcm.length > 0) {
                    if (liveVoicePreviewCache.size >= 40) {
                        const oldestKey = liveVoicePreviewCache.keys().next().value;
                        if (oldestKey !== undefined) liveVoicePreviewCache.delete(oldestKey);
                    }
                    liveVoicePreviewCache.set(cacheKey, bundled);
                    const playRes = await playPreviewPcm(bundled.pcm, bundled.sampleRate, true);
                    sendResponse({ ...playRes, bundled: true });
                    return;
                }
                if (livePool && Array.isArray(msg.apiKeys) && msg.apiKeys.length > 0) {
                    livePool.setKeys(msg.apiKeys);
                }
                if (!livePool || !Array.isArray(livePool.keys) || livePool.keys.length === 0) {
                    sendResponse({ ok: false, error: 'Önce AI sekmesinden Gemini API anahtarı ekleyin' });
                    return;
                }
                const res = await LiveTranslateApi.translateSegmentWithKeyPool(livePool, {
                    pcm16Float32: null,
                    targetLang,
                    targetLangName,
                    sourceLangName: '',
                    voiceName,
                    model: LiveTranslateApi.LIVE_MODEL_NAME_4 || 'gemini-4-live',
                    sensitiveSpeech: false,
                    scriptMode: 'text_only',
                    guidedScript: sampleScript,
                    targetDurationSec: 3.4,
                    onAudioChunk: null,
                    shouldAbort: () => myPreviewGen !== liveVoicePreviewGen
                });
                if (myPreviewGen !== liveVoicePreviewGen) {
                    sendResponse({ ok: false, aborted: true });
                    return;
                }
                if (!res || !res.pcm || res.pcm.length === 0) {
                    sendResponse({ ok: false, error: 'Örnek ses üretilemedi' });
                    return;
                }
                const sr = res.sampleRate || LiveTranslateApi.DEFAULT_OUTPUT_SAMPLE_RATE || 24000;
                const trimmed = trimAndFadePcm(res.pcm, sr);
                const finalPcm = (trimmed && trimmed.length > 0) ? trimmed : res.pcm;
                if (liveVoicePreviewCache.size >= 40) {
                    const oldestKey = liveVoicePreviewCache.keys().next().value;
                    if (oldestKey !== undefined) liveVoicePreviewCache.delete(oldestKey);
                }
                liveVoicePreviewCache.set(cacheKey, { pcm: finalPcm, sampleRate: sr });
                const playRes = await playPreviewPcm(finalPcm, sr, false);
                sendResponse(playRes);
            }).catch((err) => {
                sendResponse({ ok: false, error: (err && err.message) || String(err) });
            });
            return true;
        }

        if (msg.action === 'LIVE_ANALYZE_SPEAKERS') {
            runner.analyzeLiveSpeakerWindow(msg.windowStartSec, msg.pcmB64 || '', msg.needGender !== false, msg.segmentBounds || null)
                .then((analysis) => sendResponse({
                    ok: true,
                    analysis,
                    offscreenSessionId: OFFSCREEN_SESSION_ID
                }))
                .catch((err) => sendResponse({
                    ok: false,
                    error: (err && err.message) || 'Live speaker analysis failed',
                    offscreenSessionId: OFFSCREEN_SESSION_ID
                }));
            return true;
        }

        if (msg.action === 'LIVE_PRUNE_CACHE') {
            const evictedKeys = pruneLiveCacheBefore(msg.minKeepSec);
            sendResponse({ ok: true, evictedKeys, offscreenSessionId: OFFSCREEN_SESSION_ID });
            return false;
        }

        if (msg.action === 'LIVE_TRANSLATE_STOP') {
            const shouldAbortPrefetches = msg.abortPrefetches !== false || Boolean(msg.clearCache);
            if (shouldAbortPrefetches) {
                liveEpoch += 1;
                liveInFlight.clear();
            }
            if (msg.clearCache) liveCache.clear();
            isVideoPaused = false;
            pausedClip = null;
            pendingPausedClip = null;
            clearQueuedClips();
            stopActiveAudio(true);
            sendResponse({ ok: true, offscreenSessionId: OFFSCREEN_SESSION_ID });
            return false;
        }

        if (msg.action === 'STOP') {
            liveEpoch += 1;
            liveInFlight.clear();
            isVideoPaused = false;
            pausedClip = null;
            pendingPausedClip = null;
            clearQueuedClips();
            runner.clearQueues(true);
            stopActiveAudio(true);
            sendResponse({ ok: true });
            return false;
        }

        if (msg.action === 'DISPOSE') {
            liveEpoch += 1;
            liveVoicePreviewGen += 1;
            stopLiveVoicePreview();
            liveVoicePreviewCache.clear();
            liveInFlight.clear();
            liveCache.clear();
            isVideoPaused = false;
            pausedClip = null;
            pendingPausedClip = null;
            clearQueuedClips();
            stopActiveAudio(true);
            if (audioCtx && typeof audioCtx.close === 'function') {
                const closing = audioCtx;
                audioCtx = null;
                masterLimiter = null;
                closing.close().catch(() => { });
            }
            runner.dispose()
                .then(() => sendResponse({ ok: true }))
                .catch(() => sendResponse({ ok: true }));
            return true;
        }

        sendResponse({ ok: false, error: 'Unknown action' });
        return false;
    }

    globalThis.__fysDirectOffscreenDispatch = (msg) => new Promise((resolve) => {
        let settled = false;
        const safeResolve = (val) => {
            if (settled) return;
            settled = true;
            resolve(val);
        };
        try {
            const asyncPending = dispatchOffscreenMessage(msg, {}, safeResolve);
            if (asyncPending !== true && !settled) {
                safeResolve({ ok: true });
            }
        } catch (err) {
            safeResolve({ ok: false, error: (err && err.message) || String(err) });
        }
    });

    const runningInBackgroundPage = Boolean(
        rawOffscreenExtApi
        && rawOffscreenExtApi.tabs
        && typeof rawOffscreenExtApi.tabs.sendMessage === 'function'
    );
    if (!runningInBackgroundPage && rawOffscreenExtApi && rawOffscreenExtApi.runtime && rawOffscreenExtApi.runtime.onMessage) {
        rawOffscreenExtApi.runtime.onMessage.addListener(dispatchOffscreenMessage);
    }
})();
