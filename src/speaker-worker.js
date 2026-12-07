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

/**
 * Aligns local PyAnnote speaker IDs (1..3) of a new 10s chunk onto the previous chunk's
 * local speaker IDs using the 1.5s overlap region so a single speaker never triggers a
 * fake speaker-change boundary every 10 seconds.
 */
function alignPyannoteChunkClasses(prevClasses, nextClasses, overlapFrames) {
    if (!prevClasses || !nextClasses || overlapFrames < 4) return nextClasses;
    const ov = Math.min(overlapFrames, prevClasses.length, nextClasses.length);
    const prevOff = prevClasses.length - ov;
    // Build 3x3 co-occurrence matrix for single-speaker classes 1..3
    const mat = [
        [0, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 0]
    ];
    let totalSingle = 0;
    for (let i = 0; i < ov; i += 1) {
        const a = prevClasses[prevOff + i];
        const b = nextClasses[i];
        if (a >= 1 && a <= 3 && b >= 1 && b <= 3) {
            mat[b][a] += 1;
            totalSingle += 1;
        }
    }
    if (totalSingle < 4) return nextClasses;

    const perms = [
        [0, 1, 2, 3],
        [0, 1, 3, 2],
        [0, 2, 1, 3],
        [0, 2, 3, 1],
        [0, 3, 1, 2],
        [0, 3, 2, 1]
    ];
    let bestPerm = perms[0];
    let bestScore = -1;
    for (let p = 0; p < perms.length; p += 1) {
        const perm = perms[p];
        const sc = mat[1][perm[1]] + mat[2][perm[2]] + mat[3][perm[3]];
        if (sc > bestScore) {
            bestScore = sc;
            bestPerm = perm;
        }
    }
    if (bestPerm[1] === 1 && bestPerm[2] === 2 && bestPerm[3] === 3) return nextClasses;
    const mapped = new Uint8Array(nextClasses.length);
    for (let i = 0; i < nextClasses.length; i += 1) {
        const c = nextClasses[i];
        mapped[i] = (c >= 1 && c <= 3) ? bestPerm[c] : c;
    }
    return mapped;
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
    const OVERLAP_SAMPLES = 24000; // 1.5s overlap to align local speaker IDs cleanly across chunks
    const STEP_SAMPLES = CHUNK_SAMPLES - OVERLAP_SAMPLES; // 8.5s hop
    const MIN_CHUNK_SAMPLES = 16000;
    const chunkArrays = [];
    let prevFullCls = null;
    let totalFrames = 0;

    for (let off = 0; off < windowPcm16.length; off += STEP_SAMPLES) {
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
                let clsArr = new Uint8Array(validF);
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
                if (prevFullCls && off > 0) {
                    const ovFrames = Math.round(validF * (OVERLAP_SAMPLES / Math.max(1, rawLen)));
                    clsArr = alignPyannoteChunkClasses(prevFullCls, clsArr, ovFrames);
                    const nonOv = clsArr.subarray(Math.min(clsArr.length, ovFrames));
                    if (nonOv.length > 0) {
                        chunkArrays.push(nonOv);
                        totalFrames += nonOv.length;
                    }
                } else {
                    chunkArrays.push(clsArr);
                    totalFrames += clsArr.length;
                }
                prevFullCls = clsArr;
            }
        } finally {
            safeDispose(inpT);
            if (outMap) {
                for (const t of Object.values(outMap)) safeDispose(t);
            }
        }
        if (off + rawLen >= windowPcm16.length) break;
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

async function runGenderOnPcm(pcm, alreadyCompacted = false) {
    if (!pcm || pcm.length < 6400) return null;
    const sess = await ensureGenderModel().catch(() => null);
    if (!sess) return null;
    const inName = (sess.inputNames && sess.inputNames[0]) || 'input_values';
    const outName = (sess.outputNames && sess.outputNames[0]) || 'logits';
    const voiced = (!alreadyCompacted && spkApi && typeof spkApi.compactSpeechForGender === 'function')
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

/**
 * Lightweight single-pass Live Translate speaker diarizer: runs PyAnnote 3.0 in native 10s
 * chunks with cooperative breathers to locate exact millisecond speaker change points, then
 * extracts WeSpeaker ResNet34-LM identity embeddings and optional ECAPA-TDNN gender logits
 * for each pure single-speaker turn inside the window.
 */
async function handleAnalyzeLiveWindow(msg) {
    if (msg && msg.performanceMode !== undefined) {
        workerPerfMode = Boolean(msg.performanceMode);
    }
    const windowStartSec = Number(msg && msg.windowStartSec) || 0;
    const pcm16 = decodeInt16Base64ToFloat32(msg && msg.pcm16Int16B64);
    if (!pcm16 || pcm16.length < 4800) {
        return { winStartSec: windowStartSec, winEndSec: windowStartSec, changePoints: [], changeSpans: [], turns: [] };
    }
    const windowDurSec = pcm16.length / 16000;
    const winEndSec = Number((windowStartSec + windowDurSec).toFixed(3));
    const needGender = msg && msg.needGender !== false;
    const breatherMs = workerPerfMode ? 28 : 14;
    const segmentBounds = Array.isArray(msg && msg.segmentBounds) ? msg.segmentBounds : [];

    const frameClasses = await runPyannoteWindow(pcm16);
    if (!frameClasses || !spkApi || typeof spkApi.detectPyannoteSpeakerTurns !== 'function') {
        return { winStartSec: windowStartSec, winEndSec, changePoints: [], changeSpans: [], turns: [] };
    }

    const { turns } = spkApi.detectPyannoteSpeakerTurns(frameClasses, windowDurSec, {
        minTurnSec: 0.48,
        sameMergeGapSec: 0.45
    });

    const spkSess = await ensureSpeakerModel().catch(() => null);
    const inName = spkSess ? ((spkSess.inputNames && spkSess.inputNames[0]) || 'feats') : 'feats';
    const outName = spkSess ? ((spkSess.outputNames && spkSess.outputNames[0]) || 'embs') : 'embs';

    const dotEmb = (a, b) => {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length === 0) return -1;
        let s = 0;
        for (let k = 0; k < a.length; k += 1) s += a[k] * b[k];
        return s;
    };

    const isOppositeStrongLogit = (lgA, lgB) => {
        if (!Number.isFinite(lgA) || !Number.isFinite(lgB)) return false;
        return (lgA >= 1.95 && lgB <= 0.45) || (lgB >= 1.95 && lgA <= 0.45);
    };

    const runEmbeddingOnPcm = async (pcmSlice) => {
        if (!spkSess || !pcmSlice || pcmSlice.length < 4800 || typeof spkApi.computeFbank80FromPcm16k !== 'function') {
            return null;
        }
        const fbank = spkApi.computeFbank80FromPcm16k(pcmSlice, 0, pcmSlice.length);
        if (!fbank || fbank.framesT < 20) return null;
        const featsT = new ortRuntime.Tensor('float32', fbank.data, [1, fbank.framesT, 80]);
        let outMap = null;
        try {
            outMap = await spkSess.run({ [inName]: featsT });
            const outT = outMap && (outMap[outName] || outMap[Object.keys(outMap)[0]]);
            const raw = outT && outT.data;
            if (raw && raw.length > 0) {
                let sq = 0;
                for (let k = 0; k < raw.length; k += 1) sq += raw[k] * raw[k];
                const inv = sq > 1e-12 ? (1 / Math.sqrt(sq)) : 0;
                const emb = new Array(raw.length);
                for (let k = 0; k < raw.length; k += 1) emb[k] = Number((raw[k] * inv).toFixed(6));
                return emb;
            }
        } catch (_e) {
            return null;
        } finally {
            safeDispose(featsT);
            if (outMap) {
                for (const t of Object.values(outMap)) safeDispose(t);
            }
        }
        return null;
    };

    const buildEnrichedTurn = async (cls, relStart, relEnd, relCleanStart, relCleanEnd) => {
        const s0 = Math.max(0, relCleanStart);
        const s1 = Math.max(s0 + 0.1, relCleanEnd);
        const clean = (typeof spkApi.extractCleanCueFromPyannote === 'function')
            ? spkApi.extractCleanCueFromPyannote(pcm16, windowDurSec, frameClasses, s0, s1, 4.0)
            : (() => {
                const i0 = Math.max(0, Math.floor(s0 * 16000));
                const i1 = Math.min(pcm16.length, Math.floor(s1 * 16000));
                const sl = pcm16.subarray(i0, Math.min(i1, i0 + 64000));
                return { pcm: sl, cleanSec: sl.length / 16000, overlapRatio: 0, isClean: true };
            })();
        const emb = await runEmbeddingOnPcm(clean.pcm);
        let genderRes = null;
        if (needGender && clean.pcm && clean.pcm.length >= 6400) {
            const balancedPcm = typeof spkApi.compactSpeechForGender === 'function'
                ? spkApi.compactSpeechForGender(clean.pcm, 64000, 0.22)
                : clean.pcm;
            genderRes = await runGenderOnPcm(balancedPcm, true).catch(() => null);
        }
        let yin = null;
        if (needGender && clean.pcm && clean.pcm.length >= 512 && typeof spkApi.computeCueYINPitch16k === 'function') {
            yin = spkApi.computeCueYINPitch16k(clean.pcm, 0, clean.pcm.length);
        }
        return {
            cls,
            startSec: Number((windowStartSec + relStart).toFixed(3)),
            endSec: Number((windowStartSec + relEnd).toFixed(3)),
            cleanStartSec: Number((windowStartSec + s0).toFixed(3)),
            cleanEndSec: Number((windowStartSec + s1).toFixed(3)),
            durSec: Number((relEnd - relStart).toFixed(3)),
            cleanSec: Number((clean.cleanSec || 0).toFixed(3)),
            overlapRatio: Number((clean.overlapRatio || 0).toFixed(3)),
            isClean: clean.isClean !== false,
            emb,
            genderLogit: genderRes ? genderRes.logitDiff : undefined,
            genderDurSec: genderRes ? genderRes.durSec : undefined,
            yin
        };
    };

    const enrichedTurns = [];
    for (let i = 0; i < turns.length; i += 1) {
        const tr = turns[i];
        const cStart = Number.isFinite(tr.cleanStartSec) ? tr.cleanStartSec : tr.startSec;
        const cEnd = Number.isFinite(tr.cleanEndSec) ? tr.cleanEndSec : tr.endSec;
        enrichedTurns.push(await buildEnrichedTurn(tr.cls, tr.startSec, tr.endSec, cStart, cEnd));
        if (i + 1 < turns.length) {
            await new Promise((r) => setTimeout(r, breatherMs));
        }
    }

    // 1. Verify PyAnnote speaker-change boundaries with WeSpeaker + gender consistency:
    //    only merge consecutive turns when embedding similarity is high (>=0.60, or >=0.54 without gender conflict).
    const verifiedTurns = [];
    for (let i = 0; i < enrichedTurns.length; i += 1) {
        const cur = enrichedTurns[i];
        if (verifiedTurns.length > 0) {
            const prev = verifiedTurns[verifiedTurns.length - 1];
            const sim = dotEmb(prev.emb, cur.emb);
            const oppositeGender = isOppositeStrongLogit(prev.genderLogit, cur.genderLogit);
            const canMerge = !oppositeGender && (sim >= 0.58 || (sim >= 0.55 && Number.isFinite(prev.genderLogit) && Number.isFinite(cur.genderLogit) && Math.abs(prev.genderLogit - cur.genderLogit) <= 1.0));
            if (canMerge && (cur.startSec - prev.endSec) <= 2.5) {
                const prevDur = Math.max(0.2, prev.cleanSec || prev.durSec || 1);
                const curDur = Math.max(0.2, cur.cleanSec || cur.durSec || 1);
                prev.endSec = Math.max(prev.endSec, cur.endSec);
                prev.cleanEndSec = Math.max(prev.cleanEndSec || prev.endSec, cur.cleanEndSec || cur.endSec);
                prev.durSec = Number((prev.endSec - prev.startSec).toFixed(3));
                prev.cleanSec = Number((prevDur + curDur).toFixed(3));
                prev.isClean = Boolean(prev.isClean || cur.isClean);
                if (curDur > prevDur && cur.emb) prev.emb = cur.emb;
                if (Number.isFinite(cur.genderLogit) && (!Number.isFinite(prev.genderLogit) || curDur > prevDur)) {
                    prev.genderLogit = cur.genderLogit;
                    prev.genderDurSec = cur.genderDurSec;
                }
                continue;
            }
        }
        verifiedTurns.push(cur);
    }

    // 2. Sub-turn WeSpeaker split verification: if a long PyAnnote turn (>3.2s) spans caption boundaries
    //    whose left vs right embeddings or gender diverge cleanly, split it even when PyAnnote missed the switch.
    const subSplitTurns = [];
    const boundaryTimes = [];
    for (let b = 0; b < segmentBounds.length; b += 1) {
        const sb = segmentBounds[b];
        if (!sb) continue;
        if (Number.isFinite(sb.startSec)) boundaryTimes.push(sb.startSec);
        if (Number.isFinite(sb.endSec)) boundaryTimes.push(sb.endSec);
    }
    boundaryTimes.sort((x, y) => x - y);

    for (let i = 0; i < verifiedTurns.length; i += 1) {
        const cur = verifiedTurns[i];
        if (spkSess && (cur.endSec - cur.startSec) >= 2.3) {
            const cands = [];
            for (let b = 0; b < boundaryTimes.length; b += 1) {
                const bt = boundaryTimes[b];
                if (bt >= cur.startSec + 0.75 && bt <= cur.endSec - 0.75) {
                    if (cands.length === 0 || bt - cands[cands.length - 1] >= 0.75) {
                        cands.push(bt);
                    }
                }
            }
            let sliceStart = cur.startSec;
            let didSplit = false;
            const splitPoints = [];
            let prevSub = null;
            const anchors = [sliceStart, ...cands, cur.endSec];
            for (let aIdx = 0; aIdx < anchors.length - 1; aIdx += 1) {
                const segA = anchors[aIdx] - windowStartSec;
                const segB = anchors[aIdx + 1] - windowStartSec;
                if (segB - segA < 0.68) continue;
                const sub = await buildEnrichedTurn(cur.cls, segA, segB, segA + 0.04, segB - 0.04);
                if (prevSub && sub.emb && prevSub.emb) {
                    const subSim = dotEmb(prevSub.emb, sub.emb);
                    const subOpp = isOppositeStrongLogit(prevSub.genderLogit, sub.genderLogit);
                    if (subSim < 0.47 || (subOpp && subSim < 0.56)) {
                        didSplit = true;
                        splitPoints.push(anchors[aIdx]);
                    }
                }
                prevSub = sub;
            }
            if (didSplit && splitPoints.length > 0) {
                const cuts = [cur.startSec, ...splitPoints, cur.endSec];
                for (let c = 0; c < cuts.length - 1; c += 1) {
                    const stRel = cuts[c] - windowStartSec;
                    const enRel = cuts[c + 1] - windowStartSec;
                    const cSt = c === 0 ? Math.max(stRel, (cur.cleanStartSec || cur.startSec) - windowStartSec) : stRel + 0.08;
                    const cEn = c === cuts.length - 2 ? Math.min(enRel, (cur.cleanEndSec || cur.endSec) - windowStartSec) : enRel - 0.08;
                    subSplitTurns.push(await buildEnrichedTurn(cur.cls, stRel, enRel, cSt, cEn));
                }
                continue;
            }
        }
        subSplitTurns.push(cur);
    }

    // 2b. Blind intra-turn WeSpeaker split scanner: catches back-to-back speaker switches missed by
    //     both PyAnnote and caption boundaries (e.g. "Speaker A 0..1.8s -> Speaker B 1.9..5.3s").
    if (spkSess && subSplitTurns.length > 0) {
        const PROBE_DUR = 1.50;
        const PROBE_STEP = 1.85;
        const findValleySec = (approxRelSec, loRelSec, hiRelSec) => {
            const winN = 1920; // 120ms @ 16kHz
            const hopN = 320;  // 20ms
            const sLo = Math.max(0, Math.floor((approxRelSec - 0.24) * 16000), Math.floor(loRelSec * 16000));
            const sHi = Math.min(pcm16.length - winN, Math.floor((approxRelSec + 0.24) * 16000), Math.floor(hiRelSec * 16000));
            if (sHi <= sLo) return approxRelSec;
            let bestPos = Math.floor(approxRelSec * 16000);
            let bestRms = Infinity;
            for (let p = sLo; p <= sHi; p += hopN) {
                let sq = 0;
                for (let j = 0; j < winN; j += 1) sq += pcm16[p + j] * pcm16[p + j];
                if (sq < bestRms) {
                    bestRms = sq;
                    bestPos = p + Math.floor(winN / 2);
                }
            }
            return bestPos / 16000;
        };

        const blindTurns = [];
        for (let i = 0; i < subSplitTurns.length; i += 1) {
            const cur = subSplitTurns[i];
            const relT0 = Math.max(0, cur.startSec - windowStartSec);
            const relT1 = Math.min(windowDurSec, cur.endSec - windowStartSec);
            if ((relT1 - relT0) < 2.60) {
                blindTurns.push(cur);
                continue;
            }
            const probes = [];
            for (let p0 = relT0; p0 + PROBE_DUR <= relT1 - 0.50; p0 += PROBE_STEP) {
                const sl = pcm16.subarray(Math.floor(p0 * 16000), Math.floor((p0 + PROBE_DUR) * 16000));
                const pEmb = await runEmbeddingOnPcm(sl);
                if (pEmb) probes.push({ start: p0, end: p0 + PROBE_DUR, mid: p0 + PROBE_DUR * 0.5, emb: pEmb });
            }
            const tailStart = relT1 - PROBE_DUR;
            if (probes.length === 0 || (tailStart - probes[probes.length - 1].start) >= 0.60) {
                const slTail = pcm16.subarray(Math.floor(tailStart * 16000), Math.floor(relT1 * 16000));
                const tEmb = await runEmbeddingOnPcm(slTail);
                if (tEmb) probes.push({ start: tailStart, end: relT1, mid: tailStart + PROBE_DUR * 0.5, emb: tEmb });
            }
            const splitRels = [];
            for (let k = 0; k + 1 < probes.length; k += 1) {
                const leftP = probes[k];
                const rightP = probes[k + 1];
                if (dotEmb(leftP.emb, rightP.emb) >= 0.40) continue;
                const searchLo = Math.max(relT0 + 0.68, leftP.mid - 0.40);
                const searchHi = Math.min(relT1 - 0.68, rightP.mid + 0.40);
                let bestFlip = (leftP.mid + rightP.mid) * 0.5;
                let prevC = searchLo;
                let prevDiff = null;
                let foundZero = false;
                for (let c = searchLo; c <= searchHi; c += 0.28) {
                    const w0 = Math.max(0, Math.floor((c - 0.60) * 16000));
                    const w1 = Math.min(pcm16.length, Math.floor((c + 0.60) * 16000));
                    if (w1 - w0 < 4800) continue;
                    const wEmb = await runEmbeddingOnPcm(pcm16.subarray(w0, w1));
                    if (!wEmb) continue;
                    const diff = dotEmb(wEmb, leftP.emb) - dotEmb(wEmb, rightP.emb);
                    if (prevDiff !== null && prevDiff > 0 && diff <= 0) {
                        const frac = prevDiff / Math.max(1e-6, prevDiff - diff);
                        bestFlip = prevC + frac * (c - prevC);
                        foundZero = true;
                        break;
                    }
                    prevC = c;
                    prevDiff = diff;
                }
                if (!foundZero && prevDiff !== null && prevDiff <= 0) {
                    bestFlip = searchLo;
                }
                const valley = findValleySec(bestFlip, relT0 + 0.68, relT1 - 0.68);
                const prevCut = splitRels.length > 0 ? splitRels[splitRels.length - 1] : relT0;
                if ((valley - prevCut) >= 0.72 && (relT1 - valley) >= 0.72) {
                    splitRels.push(Number(valley.toFixed(3)));
                }
            }
            if (splitRels.length > 0) {
                const cuts = [relT0, ...splitRels, relT1];
                const rawParts = [];
                for (let c = 0; c < cuts.length - 1; c += 1) {
                    const st = cuts[c];
                    const en = cuts[c + 1];
                    const cSt = c === 0 ? Math.max(st, (cur.cleanStartSec || cur.startSec) - windowStartSec) : Math.min(en - 0.5, st + 0.06);
                    const cEn = c === cuts.length - 2 ? Math.min(en, (cur.cleanEndSec || cur.endSec) - windowStartSec) : Math.max(st + 0.5, en - 0.06);
                    rawParts.push(await buildEnrichedTurn(cur.cls, st, en, cSt, cEn));
                }
                // Re-merge adjacent split halves if the full turns belong to the same speaker (sim >= 0.43 without opposite gender)
                const mergedParts = [];
                for (let p = 0; p < rawParts.length; p += 1) {
                    const part = rawParts[p];
                    if (mergedParts.length > 0) {
                        const prevPart = mergedParts[mergedParts.length - 1];
                        const pSim = dotEmb(prevPart.emb, part.emb);
                        const pOpp = isOppositeStrongLogit(prevPart.genderLogit, part.genderLogit);
                        if (!pOpp && pSim >= 0.43) {
                            const stRel = prevPart.startSec - windowStartSec;
                            const enRel = part.endSec - windowStartSec;
                            const cStRel = (prevPart.cleanStartSec || prevPart.startSec) - windowStartSec;
                            const cEnRel = (part.cleanEndSec || part.endSec) - windowStartSec;
                            mergedParts[mergedParts.length - 1] = await buildEnrichedTurn(cur.cls, stRel, enRel, cStRel, cEnRel);
                            continue;
                        }
                    }
                    mergedParts.push(part);
                }
                blindTurns.push(...mergedParts);
            } else {
                blindTurns.push(cur);
            }
        }
        subSplitTurns.length = 0;
        subSplitTurns.push(...blindTurns);
    }

    // 3. Sliding WeSpeaker onset-bleed guard: if the first 0.55s after a speaker transition still correlates
    //    more strongly with the previous speaker than with the turn body, advance cleanStartSec past the bleed.
    if (spkSess && subSplitTurns.length >= 2) {
        for (let i = 1; i < subSplitTurns.length; i += 1) {
            const prev = subSplitTurns[i - 1];
            const cur = subSplitTurns[i];
            const c0 = (cur.cleanStartSec || cur.startSec) - windowStartSec;
            const c1 = (cur.cleanEndSec || cur.endSec) - windowStartSec;
            if (!prev.emb || (c1 - c0) < 1.60) continue;
            const sOn0 = Math.max(0, Math.floor(c0 * 16000));
            const sOn1 = Math.min(pcm16.length, Math.floor((c0 + 0.55) * 16000));
            const sBd0 = sOn1;
            const sBd1 = Math.min(pcm16.length, Math.floor(Math.min(c1, c0 + 4.5) * 16000));
            if (sOn1 - sOn0 < 4800 || sBd1 - sBd0 < 8000) continue;
            const onsetEmb = await runEmbeddingOnPcm(pcm16.subarray(sOn0, sOn1));
            const bodyEmb = await runEmbeddingOnPcm(pcm16.subarray(sBd0, sBd1));
            if (onsetEmb && bodyEmb) {
                const simPrev = dotEmb(onsetEmb, prev.emb);
                const simBody = dotEmb(onsetEmb, bodyEmb);
                if (simPrev > simBody + 0.08 && simBody < 0.46 && (c1 - (c0 + 0.40)) >= 1.05) {
                    // Advance onset trim anchored near lowest 20ms RMS frame between 0.25s and 0.60s
                    let bestOff = 0.45;
                    let bestRms = Infinity;
                    const hop = 320;
                    for (let dt = 0.25; dt <= 0.60 && (c1 - (c0 + dt)) >= 1.05; dt += 0.02) {
                        const base = Math.floor((c0 + dt) * 16000);
                        if (base + hop > pcm16.length) break;
                        let sq = 0;
                        for (let j = 0; j < hop; j += 1) sq += pcm16[base + j] * pcm16[base + j];
                        const r = Math.sqrt(sq / hop);
                        if (r < bestRms) {
                            bestRms = r;
                            bestOff = dt;
                        }
                    }
                    const trimmed = await buildEnrichedTurn(
                        cur.cls,
                        cur.startSec - windowStartSec,
                        cur.endSec - windowStartSec,
                        c0 + bestOff,
                        c1
                    );
                    subSplitTurns[i] = trimmed;
                }
            }
        }
    }

    const verifiedChangePoints = [];
    const verifiedChangeSpans = [];
    for (let i = 1; i < subSplitTurns.length; i += 1) {
        const prev = subSplitTurns[i - 1];
        const cur = subSplitTurns[i];
        const sim = dotEmb(prev.emb, cur.emb);
        const opp = isOppositeStrongLogit(prev.genderLogit, cur.genderLogit);
        if (sim < 0.60 || opp) {
            const tSec = Number(((prev.endSec + cur.startSec) * 0.5).toFixed(3));
            const leftEndSec = Number((prev.cleanEndSec || prev.endSec).toFixed(3));
            const rightStartSec = Number((cur.cleanStartSec || cur.startSec).toFixed(3));
            verifiedChangePoints.push(tSec);
            verifiedChangeSpans.push({
                tSec,
                leftEndSec,
                rightStartSec,
                hasOverlap: (cur.startSec - prev.endSec) >= 0.04
            });
        }
    }

    const speechSpans = (spkApi && typeof spkApi.extractWindowSpeechSpans16k === 'function')
        ? spkApi.extractWindowSpeechSpans16k(pcm16, windowStartSec)
        : [];

    return {
        winStartSec: windowStartSec,
        winEndSec,
        changePoints: verifiedChangePoints,
        changeSpans: verifiedChangeSpans,
        speechSpans,
        turns: subSplitTurns
    };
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
            } else if (msg.action === 'ANALYZE_LIVE_WINDOW') {
                const results = await handleAnalyzeLiveWindow(msg);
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
