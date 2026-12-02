/* Dedicated background Web Worker for PyAnnote Segmentation 3.0, WeSpeaker ResNet34-LM INT8,
 * and ECAPA-TDNN Voice Gender classification. Keeps all heavy WASM neural inference and
 * acoustic DSP completely off both the YouTube UI thread and the Supertonic TTS audio thread.
 */
'use strict';

importScripts('ort.webgpu.min.js', 'speaker-detector.js');

const ortRuntime = self.ort;
const spkApi = self.FixYtSubSpeakerDetector;

if (ortRuntime && ortRuntime.env) {
    ortRuntime.env.logLevel = 'error';
    if (ortRuntime.env.wasm) {
        ortRuntime.env.wasm.proxy = false;
        ortRuntime.env.wasm.numThreads = 1;
        try {
            ortRuntime.env.wasm.wasmPaths = new URL('../tts/', self.location.href).href;
        } catch (e) { }
    }
}

const SESSION_OPTS = {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
    logSeverityLevel: 3,
    logVerbosityLevel: 0
};

let speakerOrt = null;
let speakerInitP = null;
let segOrt = null;
let segInitP = null;
let genderOrt = null;
let genderInitP = null;
let workerPerfMode = false;
let runChain = Promise.resolve();

function modelUrl(relPath) {
    return new URL('../' + relPath, self.location.href).href;
}

function safeDispose(tensor) {
    if (tensor && typeof tensor.dispose === 'function') {
        try { tensor.dispose(); } catch (e) { }
    }
}

async function ensureSpeakerModel() {
    if (speakerOrt) return speakerOrt;
    if (speakerInitP) return speakerInitP;
    speakerInitP = ortRuntime.InferenceSession.create(
        modelUrl('tts/speaker/wespeaker_resnet34_lm_int8.onnx'),
        SESSION_OPTS
    ).then((sess) => {
        speakerOrt = sess;
        return sess;
    }).catch((err) => {
        speakerInitP = null;
        throw err;
    });
    return speakerInitP;
}

async function ensureSegModel() {
    if (segOrt) return segOrt;
    if (segInitP) return segInitP;
    segInitP = ortRuntime.InferenceSession.create(
        modelUrl('tts/speaker/pyannote_seg_fp32.onnx'),
        SESSION_OPTS
    ).then((sess) => {
        segOrt = sess;
        return sess;
    }).catch((err) => {
        segInitP = null;
        throw err;
    });
    return segInitP;
}

async function ensureGenderModel() {
    if (genderOrt) return genderOrt;
    if (genderInitP) return genderInitP;
    genderInitP = ortRuntime.InferenceSession.create(
        modelUrl('tts/speaker/gender_ecapa_q8.onnx'),
        SESSION_OPTS
    ).then((sess) => {
        genderOrt = sess;
        return sess;
    }).catch((err) => {
        genderInitP = null;
        throw err;
    });
    return genderInitP;
}

function decodeInt16Base64ToFloat32(b64) {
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

async function runPyannoteWindow(windowPcm16) {
    if (!windowPcm16 || windowPcm16.length < 4800) return null;
    let sess = null;
    try {
        sess = await ensureSegModel();
    } catch (e) {
        return null;
    }
    if (!sess) return null;
    const inName = (sess.inputNames && sess.inputNames[0]) || 'input_values';
    const outName = (sess.outputNames && sess.outputNames[0]) || 'logits';

    const CHUNK_SAMPLES = 160000; // 10.0s native PyAnnote chunk
    const MIN_CHUNK_SAMPLES = 16000;
    const chunkArrays = [];
    let totalFrames = 0;

    for (let off = 0; off < windowPcm16.length; off += CHUNK_SAMPLES) {
        if (!segOrt) break;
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
            outMap = await sess.run({ [inName]: inpT });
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
        // Cooperative pause so low-end CPUs never starve video decoding or TTS playback
        await new Promise((r) => setTimeout(r, 12));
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

async function runGenderOnPcm(pcm) {
    if (!pcm || pcm.length < 6400) return null;
    const sess = await ensureGenderModel().catch(() => null);
    if (!sess) return null;
    const inName = (sess.inputNames && sess.inputNames[0]) || 'input_values';
    const outName = (sess.outputNames && sess.outputNames[0]) || 'logits';
    const voiced = (spkApi && typeof spkApi.compactSpeechForGender === 'function')
        ? spkApi.compactSpeechForGender(pcm)
        : pcm;
    const capped = voiced.length > 64000 ? voiced.subarray(0, 64000) : voiced;
    const inpT = new ortRuntime.Tensor('float32', capped, [1, capped.length]);
    let outMap = null;
    try {
        outMap = await sess.run({ [inName]: inpT });
        const outT = outMap && (outMap[outName] || outMap[Object.keys(outMap)[0]]);
        const logits = outT && outT.data;
        if (logits && logits.length >= 2) {
            return {
                durSec: Number((capped.length / 16000).toFixed(2)),
                logitDiff: Number((logits[1] - logits[0]).toFixed(4))
            };
        }
    } finally {
        safeDispose(inpT);
        if (outMap) {
            for (const t of Object.values(outMap)) safeDispose(t);
        }
    }
    return null;
}

async function releaseSegModel() {
    const sess = segOrt;
    segOrt = null;
    segInitP = null;
    if (sess && typeof sess.release === 'function') {
        try { await sess.release(); } catch (e) { }
    }
}

async function handleWarm(msg) {
    if (msg && msg.performanceMode !== undefined) {
        workerPerfMode = Boolean(msg.performanceMode);
    }
    const skipSeg = Boolean((msg && msg.skipSegmentation) || workerPerfMode);
    if (!skipSeg) {
        await ensureSegModel().catch(() => null);
    }
    await ensureSpeakerModel().catch(() => null);
    if (msg && msg.warmGender !== false) {
        await ensureGenderModel().catch(() => null);
    }
    return { ok: true };
}

async function handleEmbedSpeakers(msg) {
    if (msg && msg.performanceMode !== undefined) {
        workerPerfMode = Boolean(msg.performanceMode);
    }
    const skipSeg = Boolean((msg && msg.skipSegmentation) || workerPerfMode);
    const cueItems = Array.isArray(msg.cues) ? msg.cues : [];
    if (cueItems.length === 0) return [];
    const sess = await ensureSpeakerModel();
    if (!sess) return [];
    const inName = (sess.inputNames && sess.inputNames[0]) || 'feats';
    const outName = (sess.outputNames && sess.outputNames[0]) || 'embs';
    const audioWindow = msg.audioWindow || null;
    const computeAcoustics = Boolean(msg.computeAcoustics);
    let inlineGenderLeft = Math.max(0, Math.min(4, Number(msg.inlineGenderCount) || 0));

    let windowPcm16 = null;
    let windowStartSec = 0;
    let windowDurSec = 0;
    let frameClasses = null;

    if (audioWindow && typeof audioWindow.pcm16Int16B64 === 'string' && spkApi && typeof spkApi.computeFbank80FromPcm16k === 'function') {
        windowPcm16 = decodeInt16Base64ToFloat32(audioWindow.pcm16Int16B64);
        windowStartSec = Number(audioWindow.startSec) || 0;
        windowDurSec = windowPcm16.length / 16000;
        if (!skipSeg && windowPcm16.length >= 4800) {
            frameClasses = await runPyannoteWindow(windowPcm16);
        }
    }

    // Normal mode uses 2.2s PyAnnote-cleaned slices; Performance mode uses 1.5s without PyAnnote segmentation
    const MAX_EMBED_SEC = skipSeg ? 1.5 : 2.2;
    const breatherMs = skipSeg ? 42 : 16;
    const results = [];

    for (let i = 0; i < cueItems.length; i++) {
        if (!speakerOrt) break;
        const item = cueItems[i];
        let T = 0;
        let feats = null;
        let cleanSec = null;
        let overlapRatio = 0;
        let isClean = true;
        let yin = null;
        let inlineGender = null;

        if (windowPcm16 && Number.isFinite(item && item.startSec) && Number.isFinite(item && item.endSec)) {
            const relS0 = Math.max(0, item.startSec - windowStartSec);
            const relS1 = Math.min(windowDurSec, item.endSec - windowStartSec);
            if (relS1 - relS0 < 0.12) continue;
            const clean = (frameClasses && typeof spkApi.extractCleanCueFromPyannote === 'function')
                ? spkApi.extractCleanCueFromPyannote(windowPcm16, windowDurSec, frameClasses, relS0, relS1, MAX_EMBED_SEC)
                : (() => {
                    const s0 = Math.floor(relS0 * 16000);
                    const s1 = Math.min(windowPcm16.length, Math.floor(relS1 * 16000));
                    const slice = windowPcm16.subarray(s0, Math.min(s1, s0 + Math.round(MAX_EMBED_SEC * 16000)));
                    return { pcm: slice, cleanSec: slice.length / 16000, overlapRatio: 0, isClean: slice.length >= 11200 };
                })();
            cleanSec = clean.cleanSec;
            overlapRatio = clean.overlapRatio;
            isClean = clean.isClean;

            if (computeAcoustics && spkApi && typeof spkApi.computeCueYINPitch16k === 'function' && clean.pcm.length >= 512) {
                yin = spkApi.computeCueYINPitch16k(clean.pcm, 0, clean.pcm.length);
            }
            if (inlineGenderLeft > 0 && clean.pcm.length >= 9600 && (isClean || cleanSec >= 0.75)) {
                inlineGender = await runGenderOnPcm(clean.pcm).catch(() => null);
                if (inlineGender) inlineGenderLeft -= 1;
            }

            const fbank = spkApi.computeFbank80FromPcm16k(clean.pcm, 0, clean.pcm.length);
            if (!fbank || fbank.framesT < 20) {
                if (yin || inlineGender) {
                    results.push({
                        cueIdx: item.cueIdx,
                        framesT: 0,
                        emb: null,
                        cleanSec: Number(cleanSec.toFixed(3)),
                        overlapRatio: Number(overlapRatio.toFixed(3)),
                        isClean,
                        yin,
                        genderLogit: inlineGender ? inlineGender.logitDiff : undefined,
                        genderDurSec: inlineGender ? inlineGender.durSec : undefined
                    });
                }
                continue;
            }
            T = fbank.framesT;
            feats = fbank.data;
        } else {
            // Backward-compatible direct Fbank mode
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
                    isClean,
                    yin,
                    genderLogit: inlineGender ? inlineGender.logitDiff : undefined,
                    genderDurSec: inlineGender ? inlineGender.durSec : undefined
                });
            }
        } finally {
            safeDispose(featsT);
            if (outMap) {
                for (const t of Object.values(outMap)) safeDispose(t);
            }
        }
        // Cooperative breather between cues to keep CPU utilization smooth on low-end laptops
        if (i + 1 < cueItems.length) {
            await new Promise((r) => setTimeout(r, breatherMs));
        }
    }
    return results;
}

async function handleClassifyGender(msg) {
    const genderItems = Array.isArray(msg.genderItems) ? msg.genderItems : [];
    if (genderItems.length === 0) return [];
    const sess = await ensureGenderModel();
    if (!sess) return [];

    const results = [];
    for (let i = 0; i < genderItems.length; i++) {
        if (!genderOrt) break;
        const item = genderItems[i];
        const pcm = decodeInt16Base64ToFloat32(item && item.pcm16Int16B64);
        const res = await runGenderOnPcm(pcm);
        if (res) {
            results.push({
                uid: item.uid,
                durSec: res.durSec,
                logitDiff: res.logitDiff
            });
        }
        if (i + 1 < genderItems.length) {
            await new Promise((r) => setTimeout(r, 16));
        }
    }
    return results;
}

async function handleDispose() {
    const sessions = [speakerOrt, segOrt, genderOrt];
    speakerOrt = null;
    speakerInitP = null;
    segOrt = null;
    segInitP = null;
    genderOrt = null;
    genderInitP = null;
    for (const s of sessions) {
        if (s && typeof s.release === 'function') {
            try { await s.release(); } catch (e) { }
        }
    }
    return { ok: true };
}

self.onmessage = (ev) => {
    const msg = ev && ev.data;
    if (!msg || !msg.id) return;
    const job = async () => {
        try {
            if (msg.action === 'WARM') {
                const res = await handleWarm(msg);
                self.postMessage({ id: msg.id, ok: true, results: res });
            } else if (msg.action === 'EMBED_SPEAKERS') {
                const results = await handleEmbedSpeakers(msg);
                self.postMessage({ id: msg.id, ok: true, results });
            } else if (msg.action === 'CLASSIFY_GENDER') {
                const results = await handleClassifyGender(msg);
                self.postMessage({ id: msg.id, ok: true, results });
            } else if (msg.action === 'SET_PERF_MODE') {
                workerPerfMode = Boolean(msg.performanceMode);
                if (workerPerfMode) {
                    await releaseSegModel();
                }
                self.postMessage({ id: msg.id, ok: true });
            } else if (msg.action === 'DISPOSE') {
                await handleDispose();
                self.postMessage({ id: msg.id, ok: true });
            } else {
                self.postMessage({ id: msg.id, ok: false, error: 'Unknown worker action' });
            }
        } catch (err) {
            self.postMessage({
                id: msg.id,
                ok: false,
                error: err && err.message ? err.message : String(err)
            });
        }
    };
    runChain = runChain.then(job, job);
};
