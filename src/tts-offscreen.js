(function () {
    'use strict';

    const {
        preprocessSupertonicText,
        encodeSupertonicInputs,
        chunkSupertonicText,
        computeSupertonicDurationFactor,
        sampleSupertonicLatent,
        trimAndFadePcm,
        timeScalePcmWsola
    } = globalThis.FixYtSubSupertonicFrontend;

    const MAX_PCM_CACHE = 36;
    const MAX_PREFETCH_QUEUE = 2;
    const MAX_NO_CHOP_SPILLOVER_SEC = 0.95;
    const WEBGPU_STEPS = 7;
    const WASM_STEPS = 3;
    const DEFAULT_VOICE_PATH = 'tts/supertonic3/M1.json';
    const ortRuntime = globalThis.ort;

    // Single-threaded WASM fallback inside MV3 offscreen document for CSP compliance
    try {
        if (ortRuntime && ortRuntime.env && ortRuntime.env.wasm) {
            ortRuntime.env.wasm.proxy = false;
            ortRuntime.env.wasm.wasmPaths = chrome.runtime.getURL('tts/');
            Object.defineProperty(ortRuntime.env.wasm, 'numThreads', {
                get: () => 1,
                set: () => { },
                configurable: true
            });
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

    let currentGen = 0;
    let isVideoPaused = false;
    let pausedClip = null;
    let pendingPausedClip = null;
    let queuedNextClip = null;

    function clampDubGain(val) {
        const num = Number(val);
        if (!Number.isFinite(num)) return 1.0;
        return Math.max(0, Math.min(2.5, num));
    }

    function getRemainingPlaybackSec() {
        if (!activeSource || !activePlayMeta || !audioCtx || isVideoPaused) return 0;
        const elapsed = Math.max(0, audioCtx.currentTime - activeStartedCtxTime);
        return Math.max(0, activePlayMeta.durationSec - (activeStartOffsetSec + elapsed));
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

    function stopActiveAudio(bumpGen) {
        if (bumpGen) currentGen += 1;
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
                    gain.gain.linearRampToValueAtTime(0, now + 0.008);
                    src.stop(now + 0.01);
                    return;
                } catch (e) { }
            }
            try { src.stop(0); } catch (e) { }
        }
    }

    function playClipFromEntry(entry, offsetSec, _targetDurationSec, meta) {
        stopActiveAudio(false);
        const myGen = meta.playGeneration;
        if (myGen !== currentGen || isVideoPaused || !entry || !entry.pcm) return false;

        const ctx = ensureAudioContext();
        // Create AudioBuffer transiently at playback time so cached LRU entries only keep compact Float32Array PCM
        const audioBuf = createAudioBufferFromPcm(entry.pcm, entry.sampleRate);
        if (!ctx || !audioBuf) return false;

        const safeOffset = Math.max(0, Math.min(Math.max(0, audioBuf.duration - 0.04), offsetSec || 0));
        const src = ctx.createBufferSource();
        src.buffer = audioBuf;

        const gain = ctx.createGain();
        gain.gain.value = currentDubGain;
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

            if (queuedNextClip && !isVideoPaused && queuedNextClip.meta.playGeneration === currentGen) {
                const nextClip = queuedNextClip;
                queuedNextClip = null;
                const started = playClipFromEntry(nextClip.entry, 0, nextClip.targetDurationSec, nextClip.meta);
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

    class SupertonicDubRunner {
        constructor() {
            this.initPromise = null;
            this.cfgs = null;
            this.indexer = null;
            this.styleTtlTensor = null;
            this.styleDpTensor = null;
            this.dpOrt = null;
            this.textEncOrt = null;
            this.vectorEstOrt = null;
            this.vocoderOrt = null;
            this.activeEp = 'wasm';
            this.stepsPerUtterance = WASM_STEPS;
            this.pcmCache = new Map();

            // Priority scheduler: latest urgent PLAY job always preempts background PREFETCH jobs
            this.pendingPlayJob = null;
            this.pendingPrefetchQueue = [];
            this.isWorkerRunning = false;
            this.prefetchTimer = null;
        }

        async createSessionsForEp(ep, modelUrls) {
            const opts = { executionProviders: [ep], graphOptimizationLevel: 'all' };
            // Load sequentially from extension URLs to avoid WebGPU concurrent-create error & 400MB JS buffer spike
            const dpOrt = await ortRuntime.InferenceSession.create(modelUrls.dp, opts);
            const textEncOrt = await ortRuntime.InferenceSession.create(modelUrls.textEnc, opts);
            const vectorEstOrt = await ortRuntime.InferenceSession.create(modelUrls.vectorEst, opts);
            const vocoderOrt = await ortRuntime.InferenceSession.create(modelUrls.vocoder, opts);
            return { dpOrt, textEncOrt, vectorEstOrt, vocoderOrt };
        }

        async ensureReady() {
            if (this.dpOrt && this.textEncOrt && this.vectorEstOrt && this.vocoderOrt && this.cfgs && this.indexer) {
                return;
            }
            if (this.initPromise) return this.initPromise;

            this.initPromise = (async () => {
                try {
                    if (ortRuntime && ortRuntime.env && ortRuntime.env.wasm) {
                        ortRuntime.env.wasm.wasmPaths = chrome.runtime.getURL('tts/');
                    }

                    const fetchJson = async (relPath) => {
                        const r = await fetch(chrome.runtime.getURL(relPath));
                        if (!r.ok) throw new Error(`Missing config ${relPath}`);
                        return r.json();
                    };

                    const [cfgs, indexer, voiceData] = await Promise.all([
                        fetchJson('tts/supertonic3/tts.json'),
                        fetchJson('tts/supertonic3/unicode_indexer.json'),
                        fetchJson(DEFAULT_VOICE_PATH)
                    ]);

                    this.cfgs = cfgs;
                    this.indexer = indexer;
                    this.styleTtlTensor = new ortRuntime.Tensor(
                        voiceData.style_ttl.type || 'float32',
                        Float32Array.from(voiceData.style_ttl.data.flat(Infinity)),
                        voiceData.style_ttl.dims
                    );
                    this.styleDpTensor = new ortRuntime.Tensor(
                        voiceData.style_dp.type || 'float32',
                        Float32Array.from(voiceData.style_dp.data.flat(Infinity)),
                        voiceData.style_dp.dims
                    );

                    const modelUrls = {
                        dp: chrome.runtime.getURL('tts/supertonic3/duration_predictor.onnx'),
                        textEnc: chrome.runtime.getURL('tts/supertonic3/text_encoder.onnx'),
                        vectorEst: chrome.runtime.getURL('tts/supertonic3/vector_estimator.onnx'),
                        vocoder: chrome.runtime.getURL('tts/supertonic3/vocoder.onnx')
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
                            this.stepsPerUtterance = WEBGPU_STEPS;
                        } catch (e) {
                            useWebGpu = false;
                        }
                    }
                    if (!sessions) {
                        sessions = await this.createSessionsForEp('wasm', modelUrls);
                        this.activeEp = 'wasm';
                        this.stepsPerUtterance = WASM_STEPS;
                    }

                    this.dpOrt = sessions.dpOrt;
                    this.textEncOrt = sessions.textEncOrt;
                    this.vectorEstOrt = sessions.vectorEstOrt;
                    this.vocoderOrt = sessions.vocoderOrt;

                    // Compile WebGPU/WASM shader pipelines with minimal 1-step tiny tensor
                    await this.synthesizeUncached('a.', 0.4, null, false, 1);
                    ensureAudioContext();
                } catch (err) {
                    this.initPromise = null;
                    throw err;
                }
            })();

            return this.initPromise;
        }

        getCacheKey(normKey, targetSec) {
            const bucket = Math.round(Math.max(0.3, targetSec) * 5);
            return `${normKey}|${bucket}`;
        }

        getCached(normKey, targetSec) {
            const key = this.getCacheKey(normKey, targetSec);
            const hit = this.pcmCache.get(key);
            if (!hit) return null;
            this.pcmCache.delete(key);
            this.pcmCache.set(key, hit);
            return hit;
        }

        putCache(normKey, targetSec, entry) {
            const key = this.getCacheKey(normKey, targetSec);
            if (this.pcmCache.has(key)) this.pcmCache.delete(key);
            this.pcmCache.set(key, entry);
            while (this.pcmCache.size > MAX_PCM_CACHE) {
                const oldest = this.pcmCache.keys().next().value;
                this.pcmCache.delete(oldest);
            }
        }

        async dispose() {
            this.clearQueues(true);
            this.pcmCache.clear();
            this.initPromise = null;
            this.cfgs = null;
            this.indexer = null;
            safeDispose(this.styleTtlTensor);
            safeDispose(this.styleDpTensor);
            this.styleTtlTensor = null;
            this.styleDpTensor = null;

            const sessions = [this.dpOrt, this.textEncOrt, this.vectorEstOrt, this.vocoderOrt];
            this.dpOrt = null;
            this.textEncOrt = null;
            this.vectorEstOrt = null;
            this.vocoderOrt = null;
            for (const s of sessions) {
                if (s && typeof s.release === 'function') {
                    try { await s.release(); } catch (e) { }
                }
            }
        }

        async synthesizeUncached(rawText, targetDurationSec, isStaleFn, adjustForLiveDelay = false, stepOverride = 0, keepContinuation = false) {
            const cfgs = this.cfgs;
            if (!cfgs || !this.dpOrt || !this.textEncOrt || !this.vectorEstOrt || !this.vocoderOrt) {
                return null;
            }
            const sr = cfgs.ae.sample_rate;
            const chunks = chunkSupertonicText(rawText);
            if (chunks.length === 0) return { pcm: null, durationSec: 0, sampleRate: sr };

            const stageStartMs = performance.now();
            const stage1Items = [];
            let totalRawDurSec = 0;
            const pcmParts = [];

            try {
                for (let cIdx = 0; cIdx < chunks.length; cIdx += 1) {
                    if (isStaleFn && isStaleFn()) return null;
                    const isLastChunk = cIdx === chunks.length - 1;
                    const encoded = encodeSupertonicInputs(chunks[cIdx], this.indexer, 'tr', isLastChunk ? keepContinuation : false);
                    if (encoded.length === 0) continue;

                    const textIdsT = new ortRuntime.Tensor('int64', encoded.ids, [1, encoded.length]);
                    const textMaskT = new ortRuntime.Tensor('float32', encoded.mask, [1, 1, encoded.length]);
                    const item = { textIdsT, textMaskT, rawDur: 0.8 };
                    stage1Items.push(item);

                    let dpRes = null;
                    try {
                        dpRes = await this.dpOrt.run({
                            text_ids: textIdsT,
                            style_dp: this.styleDpTensor,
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
                    const estRenderSec = this.activeEp === 'webgpu' ? 0.24 : 0.75;
                    effectiveTarget = Math.max(0.42, targetDurationSec - elapsedSec - estRenderSec);
                }
                const durationFactor = computeSupertonicDurationFactor(totalRawDurSec, effectiveTarget, interChunkGapSec);
                const totalStep = stepOverride > 0 ? stepOverride : this.stepsPerUtterance;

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
                            style_ttl: this.styleTtlTensor,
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
                                    style_ttl: this.styleTtlTensor,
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

                let polished = trimAndFadePcm(merged, sr);
                if (effectiveTarget > 0 && stepOverride === 0) {
                    const trimmedDur = polished.length / sr;
                    if (trimmedDur > effectiveTarget * 1.04) {
                        const neededSpeed = trimmedDur / Math.max(0.32, effectiveTarget - 0.03);
                        polished = timeScalePcmWsola(polished, sr, neededSpeed);
                    }
                }
                const entry = {
                    pcm: polished,
                    sampleRate: sr,
                    durationSec: polished.length / sr
                };
                const cacheKeyText = preprocessSupertonicText(rawText, 'tr', keepContinuation);
                if (cacheKeyText && stepOverride === 0) {
                    this.putCache(cacheKeyText, targetDurationSec, entry);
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
            const dup = this.pendingPrefetchQueue.some((q) => q.cueIdx === job.cueIdx && q.text === job.text);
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

                        if (job.playGeneration !== currentGen || isVideoPaused) {
                            job.resolve({ ok: false, stale: true });
                            continue;
                        }

                        await this.ensureReady();
                        if (job.playGeneration !== currentGen || isVideoPaused) {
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

                        const remSpillover = Math.min(MAX_NO_CHOP_SPILLOVER_SEC, getRemainingPlaybackSec());
                        const catchupTarget = Math.max(0.42, job.targetDurationSec - remSpillover);

                        let entry = null;
                        const cached = this.getCached(normKey, job.targetDurationSec);
                        if (cached) {
                            if (remSpillover > 0.12 && cached.durationSec > catchupTarget * 1.08) {
                                const neededSpeed = cached.durationSec / Math.max(0.32, catchupTarget - 0.03);
                                const compressedPcm = timeScalePcmWsola(cached.pcm, cached.sampleRate, neededSpeed);
                                entry = {
                                    pcm: compressedPcm,
                                    sampleRate: cached.sampleRate,
                                    durationSec: compressedPcm.length / cached.sampleRate
                                };
                            } else {
                                entry = cached;
                            }
                        } else {
                            entry = await this.synthesizeUncached(
                                job.text,
                                catchupTarget,
                                () => job.playGeneration !== currentGen || isVideoPaused,
                                true,
                                0,
                                keepCont
                            );
                        }

                        if (!entry || !entry.pcm) {
                            emitEventToTab(job.tabId, { event: 'ended', reason: 'stale_or_empty', cueIdx: job.cueIdx, playGeneration: job.playGeneration });
                            job.resolve({ ok: false, stale: true });
                            continue;
                        }
                        if (job.playGeneration !== currentGen) {
                            job.resolve({ ok: false, stale: true });
                            continue;
                        }
                        if (isVideoPaused) {
                            queuedNextClip = null;
                            pendingPausedClip = {
                                entry,
                                targetDurationSec: catchupTarget,
                                meta: { tabId: job.tabId, cueIdx: job.cueIdx, playGeneration: job.playGeneration }
                            };
                            job.resolve({ ok: true, pausedDeferred: true });
                            continue;
                        }

                        const remNow = getRemainingPlaybackSec();
                        const clipMeta = { tabId: job.tabId, cueIdx: job.cueIdx, playGeneration: job.playGeneration };
                        if (activeSource && remNow > 0.04 && remNow <= MAX_NO_CHOP_SPILLOVER_SEC) {
                            queuedNextClip = { entry, targetDurationSec: catchupTarget, meta: clipMeta };
                            job.resolve({ ok: true, queuedSeamless: true, durationSec: entry.durationSec, cached: Boolean(cached), ep: this.activeEp });
                        } else {
                            queuedNextClip = null;
                            const started = playClipFromEntry(entry, 0, catchupTarget, clipMeta);
                            if (!started) {
                                emitEventToTab(job.tabId, { event: 'ended', reason: 'play_error', cueIdx: job.cueIdx, playGeneration: job.playGeneration });
                            }
                            job.resolve({ ok: started, durationSec: entry.durationSec, cached: Boolean(cached), ep: this.activeEp });
                        }
                    } else if (!isVideoPaused && this.pendingPrefetchQueue.length > 0) {
                        const pf = this.pendingPrefetchQueue.shift();
                        await this.ensureReady();
                        if (this.pendingPlayJob || isVideoPaused) continue;
                        const keepContPf = Boolean(pf.keepContinuation);
                        const normKey = preprocessSupertonicText(pf.text, 'tr', keepContPf);
                        if (!normKey) continue;
                        if (this.getCached(normKey, pf.targetDurationSec)) continue;
                        await this.synthesizeUncached(pf.text, pf.targetDurationSec, () => Boolean(this.pendingPlayJob) || isVideoPaused, false, 0, keepContPf);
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

        if (msg.action === 'PREPARE') {
            ensureAudioContext();
            runner.ensureReady()
                .then(() => sendResponse({ ok: true, ep: runner.activeEp }))
                .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : String(err) }));
            return true;
        }

        if (msg.action === 'PREFETCH') {
            runner.schedulePrefetch({
                cueIdx: msg.cueIdx,
                text: msg.text || '',
                targetDurationSec: Number(msg.targetDurationSec) || 2.0,
                keepContinuation: Boolean(msg.keepContinuation)
            }).then((res) => sendResponse(res));
            return true;
        }

        if (msg.action === 'PLAY') {
            const reqGen = Number(msg.playGeneration) || 0;
            if (reqGen < currentGen) {
                sendResponse({ ok: false, stale: true });
                return false;
            }
            if (msg.dubGain !== undefined) {
                currentDubGain = clampDubGain(msg.dubGain);
            }
            isVideoPaused = false;
            pausedClip = null;
            pendingPausedClip = null;
            queuedNextClip = null;
            currentGen = reqGen;

            ensureAudioContext();
            runner.schedulePlay({
                tabId: msg.tabId,
                cueIdx: msg.cueIdx,
                text: msg.text || '',
                targetDurationSec: Number(msg.targetDurationSec) || 2.0,
                playGeneration: reqGen,
                keepContinuation: Boolean(msg.keepContinuation)
            }).then((res) => sendResponse(res));
            return true;
        }

        if (msg.action === 'PAUSE') {
            isVideoPaused = true;
            queuedNextClip = null;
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
                            playGeneration: activePlayMeta.playGeneration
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
            if (pendingPausedClip && pendingPausedClip.meta.playGeneration === currentGen && (targetCue === undefined || pendingPausedClip.meta.cueIdx === targetCue)) {
                const clip = pendingPausedClip;
                pendingPausedClip = null;
                resumed = playClipFromEntry(clip.entry, 0, clip.targetDurationSec, clip.meta);
            } else if (pausedClip && pausedClip.meta.playGeneration === currentGen && (targetCue === undefined || pausedClip.meta.cueIdx === targetCue)) {
                const clip = pausedClip;
                pausedClip = null;
                resumed = playClipFromEntry(clip.entry, clip.offsetSec, 0, clip.meta);
            } else {
                pausedClip = null;
                pendingPausedClip = null;
                resumed = Boolean(runner.pendingPlayJob && runner.pendingPlayJob.playGeneration === currentGen && (targetCue === undefined || runner.pendingPlayJob.cueIdx === targetCue));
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
            queuedNextClip = null;
            runner.clearQueues(true);
            stopActiveAudio(true);
            sendResponse({ ok: true });
            return false;
        }

        if (msg.action === 'DISPOSE') {
            isVideoPaused = false;
            pausedClip = null;
            pendingPausedClip = null;
            queuedNextClip = null;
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
