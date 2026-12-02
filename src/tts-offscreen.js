(function () {
    'use strict';

    const {
        preprocessSupertonicText,
        encodeSupertonicInputs,
        chunkSupertonicText,
        prepareSupertonicChunks,
        computeSupertonicDurationFactor,
        sampleSupertonicLatent,
        trimAndFadePcm,
        compactInternalPauses,
        timeScalePcmWsola
    } = globalThis.FixYtSubSupertonicFrontend;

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
    let currentDubGain = 1.0;

    let playbackEpoch = 0;
    let stopEpoch = 0;
    let isVideoPaused = false;
    let pausedClip = null;
    let pendingPausedClip = null;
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
        if (!activeSource || !activePlayMeta || !audioCtx || isVideoPaused) return 0;
        const elapsed = Math.max(0, audioCtx.currentTime - activeStartedCtxTime);
        return Math.max(0, activePlayMeta.durationSec - (activeStartOffsetSec + elapsed));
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
        if (!audioCtx) {
            audioCtx = new Ctx({ latencyHint: 'interactive' });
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
        if (audioCtx.state === 'suspended') {
            audioCtx.resume().catch(() => { });
        }
        return audioCtx;
    }

    function createAudioBufferFromPcm(pcm, sampleRate) {
        const ctx = ensureAudioContext();
        if (!ctx || !pcm || pcm.length === 0) return null;
        const buf = ctx.createBuffer(1, pcm.length, sampleRate);
        buf.copyToChannel(pcm, 0);
        return buf;
    }

    function emitEventToTab(tabId, payload) {
        if (!chrome || !chrome.runtime || !chrome.runtime.sendMessage) return;
        chrome.runtime.sendMessage({
            type: 'DUB_OFFSCREEN_EVENT',
            tabId,
            ...payload
        }).catch(() => { });
    }

    function stopActiveAudio(bumpEpoch) {
        if (bumpEpoch) {
            playbackEpoch += 1;
            stopEpoch += 1;
        }
        const src = activeSource;
        const gain = activeGain;
        activeSource = null;
        activeGain = null;
        activePlayMeta = null;
        activeStartedCtxTime = 0;
        activeStartOffsetSec = 0;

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

    function playClipFromEntry(entry, offsetSec, _targetDurationSec, meta, fromQueue = false) {
        stopActiveAudio(false);
        if (isVideoPaused || !entry || !entry.pcm) return false;
        if (fromQueue) {
            if (meta.stopEpoch !== stopEpoch) return false;
        } else if (meta.epoch !== playbackEpoch || meta.stopEpoch !== stopEpoch) {
            return false;
        }

        const ctx = ensureAudioContext();
        // Create AudioBuffer transiently at playback time so cached LRU entries only keep compact Float32Array PCM
        const audioBuf = createAudioBufferFromPcm(entry.pcm, entry.sampleRate);
        if (!ctx || !audioBuf) return false;

        const safeOffset = Math.max(0, Math.min(Math.max(0, audioBuf.duration - 0.04), offsetSec || 0));
        const src = ctx.createBufferSource();
        src.buffer = audioBuf;

        const gain = ctx.createGain();
        if (safeOffset > 0.002 && typeof gain.gain.setValueAtTime === 'function' && typeof gain.gain.linearRampToValueAtTime === 'function') {
            try {
                const now = ctx.currentTime;
                gain.gain.setValueAtTime(0, now);
                gain.gain.linearRampToValueAtTime(currentDubGain, now + 0.006);
            } catch (e) {
                gain.gain.value = currentDubGain;
            }
        } else {
            gain.gain.value = currentDubGain;
        }
        src.connect(gain);
        gain.connect(masterLimiter || ctx.destination);

        activeSource = src;
        activeGain = gain;
        activePlayMeta = { ...meta, durationSec: audioBuf.duration, entry };
        activeStartOffsetSec = safeOffset;
        activeStartedCtxTime = ctx.currentTime;

        src.onended = () => {
            if (activeSource !== src) return;
            const prevMeta = activePlayMeta;
            activeSource = null;
            activeGain = null;
            activePlayMeta = null;
            activeStartedCtxTime = 0;
            activeStartOffsetSec = 0;

            while (queuedNextClips.length > 0 && !isVideoPaused) {
                const nextClip = queuedNextClips.shift();
                if (!nextClip || !nextClip.meta || nextClip.meta.stopEpoch !== stopEpoch) {
                    continue;
                }
                const started = playClipFromEntry(nextClip.entry, 0, nextClip.targetDurationSec, nextClip.meta, true);
                if (started) return;
            }

            emitEventToTab(prevMeta.tabId, {
                event: 'ended',
                reason: 'ended',
                cueIdx: prevMeta.cueIdx,
                playGeneration: prevMeta.playGeneration
            });
        };

        try {
            if (ctx.state === 'suspended') {
                ctx.resume().catch(() => { });
            }
            src.start(0, safeOffset);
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

        async createSessionsForEp(ep, modelSources) {
            const opts = { executionProviders: [ep], graphOptimizationLevel: 'all', logSeverityLevel: 3, logVerbosityLevel: 0 };
            const loadOne = async (src) => {
                if (typeof src === 'string') {
                    return ortRuntime.InferenceSession.create(src, opts);
                }
                const dl = globalThis.FixYtSubModelDownloader;
                const buf = await dl.resolveAssetArrayBuffer(src.relPath);
                return ortRuntime.InferenceSession.create(new Uint8Array(buf), opts);
            };
            // Load sequentially from extension URLs (or Cache API buffers) to avoid WebGPU concurrent-create error & 400MB JS buffer spike
            const dpOrt = await loadOne(modelSources.dp);
            const textEncOrt = await loadOne(modelSources.textEnc);
            const vectorEstOrt = await loadOne(modelSources.vectorEst);
            const vocoderOrt = await loadOne(modelSources.vocoder);
            return { dpOrt, textEncOrt, vectorEstOrt, vocoderOrt };
        }

        async ensureReady(voiceId, updateActiveVoice = true) {
            const targetVoice = normalizeDubVoiceId(voiceId || this.activeVoiceId);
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

                    let useWebGpu = Boolean(typeof navigator !== 'undefined' && navigator.gpu && typeof navigator.gpu.requestAdapter === 'function');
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
                        try {
                            sessions = await this.createSessionsForEp('webgpu', modelUrls);
                            this.activeEp = 'webgpu';
                            this.stepsPerUtterance = this.getStepsPerUtterance();
                        } catch (e) {
                            useWebGpu = false;
                        }
                    }
                    if (!sessions) {
                        sessions = await this.createSessionsForEp('wasm', modelUrls);
                        this.activeEp = 'wasm';
                        this.stepsPerUtterance = this.getStepsPerUtterance();
                    }

                    this.dpOrt = sessions.dpOrt;
                    this.textEncOrt = sessions.textEncOrt;
                    this.vectorEstOrt = sessions.vectorEstOrt;
                    this.vocoderOrt = sessions.vocoderOrt;

                    // Compile WebGPU/WASM shader pipelines with minimal 1-step tiny tensor
                    await this.synthesizeUncached('a.', 0.4, null, false, 1, false, this.activeVoiceId);
                    ensureAudioContext();
                } catch (err) {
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
                        if (this.initPromise) {
                            try { await this.initPromise; } catch (_e) { }
                        }
                        while (this.pendingPlayJob) {
                            await new Promise((r) => setTimeout(r, 20));
                        }
                        return ortRuntime.InferenceSession.create(new Uint8Array(modelBuf), {
                            executionProviders: ['webgpu'],
                            graphOptimizationLevel: 'all',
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
                            const clipMeta = { tabId: job.tabId, cueIdx: job.cueIdx, playGeneration: job.playGeneration, epoch: job.epoch, stopEpoch, voice: reqVoice };
                            const started = playClipFromEntry(entry, 0, catchupTarget, clipMeta, false);
                            if (!started) {
                                emitEventToTab(job.tabId, { event: 'ended', reason: 'play_error', cueIdx: job.cueIdx, playGeneration: job.playGeneration });
                            }
                            job.resolve({ ok: started, durationSec: entry.durationSec, cached: Boolean(cached), ep: this.activeEp, voice: reqVoice });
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

    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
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
            ensureAudioContext();
            if (msg.warmSpeakers) {
                const warmP = runner.warmSpeakerWorker(msg.warmGender !== false);
                if (warmP && typeof warmP.catch === 'function') warmP.catch(() => { });
            }
            runner.ensureReady(msg.voice, true)
                .then(() => sendResponse({ ok: true, ep: runner.activeEp, voice: runner.activeVoiceId, performanceMode: runner.performanceMode }))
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
            }).then((res) => sendResponse(res));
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

            ensureAudioContext();
            runner.schedulePlay({
                tabId: msg.tabId,
                cueIdx: msg.cueIdx,
                text: msg.text || '',
                targetDurationSec: Number(msg.targetDurationSec) || 2.0,
                playGeneration: reqGen,
                epoch: jobEpoch,
                keepContinuation: Boolean(msg.keepContinuation),
                voiceId: reqVoice,
                speakerTempo: normalizeSpeakerTempo(msg.speakerTempo)
            }).then((res) => sendResponse(res));
            return true;
        }

        if (msg.action === 'PAUSE') {
            isVideoPaused = true;
            runner.clearQueues(false);
            if (activeSource && activePlayMeta && audioCtx) {
                const elapsed = Math.max(0, audioCtx.currentTime - activeStartedCtxTime);
                const resumeOffset = activeStartOffsetSec + elapsed;
                if (resumeOffset < activePlayMeta.durationSec - 0.08) {
                    pausedClip = {
                        entry: activePlayMeta.entry,
                        offsetSec: resumeOffset,
                        meta: {
                            tabId: activePlayMeta.tabId,
                            cueIdx: activePlayMeta.cueIdx,
                            playGeneration: activePlayMeta.playGeneration,
                            epoch: activePlayMeta.epoch,
                            stopEpoch: activePlayMeta.stopEpoch,
                            voice: activePlayMeta.voice
                        }
                    };
                }
            }
            stopActiveAudio(false);
            if (audioCtx && typeof audioCtx.suspend === 'function' && audioCtx.state === 'running') {
                setTimeout(() => {
                    if (isVideoPaused && !activeSource && audioCtx && audioCtx.state === 'running') {
                        audioCtx.suspend().catch(() => { });
                    }
                }, 25);
            }
            sendResponse({ ok: true });
            return false;
        }

        if (msg.action === 'RESUME') {
            isVideoPaused = false;
            ensureAudioContext();
            const targetCue = typeof msg.cueIdx === 'number' ? msg.cueIdx : undefined;
            let resumed = false;
            if (pendingPausedClip && pendingPausedClip.meta.epoch === playbackEpoch && (targetCue === undefined || pendingPausedClip.meta.cueIdx === targetCue)) {
                const clip = pendingPausedClip;
                pendingPausedClip = null;
                resumed = playClipFromEntry(clip.entry, 0, clip.targetDurationSec, clip.meta, false);
            } else if (pausedClip && pausedClip.meta.epoch === playbackEpoch && (targetCue === undefined || pausedClip.meta.cueIdx === targetCue)) {
                const clip = pausedClip;
                pausedClip = null;
                resumed = playClipFromEntry(clip.entry, clip.offsetSec, 0, clip.meta, false);
            } else {
                pausedClip = null;
                pendingPausedClip = null;
                resumed = Boolean(runner.pendingPlayJob && runner.pendingPlayJob.epoch === playbackEpoch && (targetCue === undefined || runner.pendingPlayJob.cueIdx === targetCue));
            }
            runner.kickWorker();
            sendResponse({ ok: true, resumed, needsReplay: !resumed });
            return false;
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
            sendResponse({ ok: true, dubGain: currentDubGain });
            return false;
        }

        if (msg.action === 'STOP') {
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
    });
})();
