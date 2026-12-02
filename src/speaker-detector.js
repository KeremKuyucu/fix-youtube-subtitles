(function (root) {
    'use strict';

    /**
     * Lightweight, zero-dependency WebAudio acoustic voice analyzer & online
     * multi-speaker clusterer (Experimental). Extracts pitch (F0 via 2x-downsampled YIN)
     * and vocal-tract spectral centroid (300-3400 Hz) while gating out music sub-bass,
     * unvoiced hiss/noise, and silence, then maps detected speakers across the 10
     * Supertonic presets (m1..m5 male, f1..f5 female).
     */

    const MALE_SLOTS = ['m1', 'm2', 'm3', 'm4', 'm5'];
    const FEMALE_SLOTS = ['f1', 'f2', 'f3', 'f4', 'f5'];

    const MIN_VOICE_HZ = 75;
    const MAX_VOICE_HZ = 310;
    const MIN_FRAME_RMS = 0.010;
    const YIN_THRESHOLD = 0.22;
    const YIN_FALLBACK_MAX = 0.26;
    const DB_TO_LN = 0.23025850929940458; // ln(10) / 10

    /**
     * Resolves YIN CMNDF minimum lag with a sub-octave verification step so deep adult
     * male fundamentals (75-130 Hz) are not misclassified on their 2nd harmonic (~160-250 Hz).
     */
    function refineYinDip(cmndf, minTau, maxTau, firstDipTau, globalMinTau, globalMinVal, fallbackMax, strongLowChest = false) {
        let bestTau = -1;
        if (firstDipTau !== -1) {
            bestTau = firstDipTau;
            while (bestTau + 1 <= maxTau && cmndf[bestTau + 1] < cmndf[bestTau]) {
                bestTau += 1;
            }
        } else if (globalMinTau !== -1 && globalMinVal <= fallbackMax) {
            bestTau = globalMinTau;
        }
        if (bestTau === -1) return -1;

        const c2 = bestTau * 2;
        if (c2 <= maxTau) {
            let best2 = c2;
            let min2 = cmndf[best2];
            const lo2 = Math.max(minTau, c2 - 2);
            const hi2 = Math.min(maxTau, c2 + 2);
            for (let k = lo2; k <= hi2; k++) {
                if (cmndf[k] < min2) {
                    min2 = cmndf[k];
                    best2 = k;
                }
            }
            const strictlyDeeper = cmndf[bestTau] >= 0.10 && min2 < cmndf[bestTau] * 0.62;
            const chestConfirmed = strongLowChest && min2 <= Math.min(0.22, cmndf[bestTau] * 1.15);
            if (strictlyDeeper || chestConfirmed) {
                bestTau = best2;
            }
        }
        return bestTau;
    }

    function clamp(val, min, max) {
        return Math.min(max, Math.max(min, val));
    }

    function normalizeGenderMode(rawMode) {
        const m = String(rawMode || '').trim().toLowerCase();
        if (m === 'male' || m === 'female' || m === 'auto') return m;
        return 'auto';
    }

    /**
     * Normalizes a user-configured Top-5 voice priority order for a given gender into
     * a complete deduplicated 5-slot permutation. Falls back to promoting fallbackPreferred
     * to index 0 when no explicit custom order was supplied.
     */
    function normalizeSlotOrder(rawOrder, gender, fallbackPreferred = '') {
        const base = gender === 'female' ? FEMALE_SLOTS : MALE_SLOTS;
        if (Array.isArray(rawOrder) && rawOrder.length > 0) {
            const seen = new Set();
            const out = [];
            for (let i = 0; i < rawOrder.length; i++) {
                const id = String(rawOrder[i] || '').toLowerCase();
                if (base.includes(id) && !seen.has(id)) {
                    seen.add(id);
                    out.push(id);
                }
            }
            for (let i = 0; i < base.length; i++) {
                if (!seen.has(base[i])) out.push(base[i]);
            }
            return out;
        }
        const pref = String(fallbackPreferred || '').toLowerCase();
        if (base.includes(pref)) {
            return [pref, ...base.filter((id) => id !== pref)];
        }
        return base.slice();
    }

    function weightedQuantile(items, q, getVal) {
        if (!items || items.length === 0) return null;
        const sorted = [];
        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            const v = getVal ? getVal(item) : item.v;
            if (!Number.isFinite(v)) continue;
            const w = Math.max(0.05, Number(item.w !== undefined ? item.w : item.weight) || 1);
            sorted.push({ v, w });
        }
        if (sorted.length === 0) return null;
        sorted.sort((a, b) => a.v - b.v);
        let total = 0;
        for (let i = 0; i < sorted.length; i++) total += sorted[i].w;
        const target = total * clamp(q, 0, 1);
        let acc = 0;
        for (let i = 0; i < sorted.length; i++) {
            acc += sorted[i].w;
            if (acc >= target) return sorted[i].v;
        }
        return sorted[sorted.length - 1].v;
    }

    function weightedMedian(items, getVal) {
        const val = weightedQuantile(items, 0.5, getVal);
        return val === null ? 0 : val;
    }

    /**
     * Computes vocal spectral band energy ratios & formant-band centroid (300-3400 Hz)
     * from FFT magnitude dB bins so non-speech booms or broadband noise are rejected.
     */
    function analyzeSpectrumBands(freqDb, sampleRate) {
        if (!freqDb || freqDb.length === 0 || !sampleRate) {
            return { ok: false, centroidHz: 1100, sub165Ratio: null };
        }
        const fftSize = freqDb.length * 2;
        const binHz = sampleRate / fftSize;

        let subBass = 0;
        let chest = 0;
        let sub165Low = 0;
        let sub165Mid = 0;
        let formant = 0;
        let formantWeightedFreq = 0;
        let hiss = 0;

        const maxBin = Math.min(freqDb.length - 1, Math.ceil(8500 / binHz));
        const minBin = Math.max(1, Math.floor(45 / binHz));

        for (let i = minBin; i <= maxBin; i++) {
            const db = freqDb[i];
            if (!Number.isFinite(db) || db <= -115) continue;
            const p = Math.exp(db * DB_TO_LN);
            const f = i * binHz;
            if (f >= 75 && f <= 160) {
                sub165Low += p;
            } else if (f >= 175 && f <= 300) {
                sub165Mid += p;
            }
            if (f < 72) {
                subBass += p;
            } else if (f <= 260) {
                chest += p;
            } else if (f <= 3400) {
                formant += p;
                formantWeightedFreq += f * p;
            } else if (f >= 4000) {
                hiss += p;
            }
        }

        const vocal = chest + formant;
        const total = subBass + vocal + hiss;
        if (total <= 1e-12 || formant <= 1e-12) {
            return { ok: false, centroidHz: 1100, sub165Ratio: null };
        }
        // Reject heavy music sub-bass booms, bright cymbals/applause, or non-vocal noise
        if (subBass > vocal * 1.15) return { ok: false, centroidHz: 1100, sub165Ratio: null };
        if (hiss > formant * 0.95) return { ok: false, centroidHz: 1100, sub165Ratio: null };
        if (vocal / total < 0.45) return { ok: false, centroidHz: 1100, sub165Ratio: null };

        const centroidHz = clamp(formantWeightedFreq / formant, 450, 2600);
        const subBandTotal = sub165Low + sub165Mid;
        const sub165Ratio = subBandTotal > 1e-12 ? (sub165Low / subBandTotal) : null;
        return { ok: true, centroidHz, chestRatio: chest / vocal, sub165Ratio };
    }

    /**
     * Reusable frame analyzer extracting YIN pitch, spectral formant centroid,
     * female probability score (0..1), and voicing confidence without per-frame heap churn.
     */
    class AcousticVoiceAnalyzer {
        constructor() {
            this.dsBuf = new Float32Array(0);
            this.cmndfBuf = new Float32Array(0);
        }

        analyzeFrame(timeDomain, freqDb, sampleRate, rmsFloor = MIN_FRAME_RMS) {
            if (!timeDomain || timeDomain.length < 512 || !sampleRate) return null;

            const safeRmsFloor = clamp(Number(rmsFloor) || MIN_FRAME_RMS, 0.0008, 0.05);
            const n = timeDomain.length;
            let sum = 0;
            for (let i = 0; i < n; i++) sum += timeDomain[i];
            const dc = sum / n;

            let sq = 0;
            for (let i = 0; i < n; i++) {
                const v = timeDomain[i] - dc;
                sq += v * v;
            }
            const rms = Math.sqrt(sq / n);
            if (!Number.isFinite(rms) || rms < safeRmsFloor) return null;

            const spec = freqDb && freqDb.length > 0
                ? analyzeSpectrumBands(freqDb, sampleRate)
                : { ok: true, centroidHz: 1100, chestRatio: 0.3 };
            if (!spec.ok) return null;

            const dsLen = n >> 1;
            if (this.dsBuf.length < dsLen) {
                this.dsBuf = new Float32Array(dsLen);
            }
            const ds = this.dsBuf;
            for (let i = 0; i < dsLen; i++) {
                ds[i] = 0.5 * (timeDomain[i * 2] + timeDomain[i * 2 + 1]) - dc;
            }

            const srDs = sampleRate * 0.5;
            const minTau = Math.max(18, Math.floor(srDs / MAX_VOICE_HZ));
            const maxTau = Math.min(Math.floor(dsLen * 0.5) - 4, Math.ceil(srDs / MIN_VOICE_HZ));
            const winLen = dsLen - maxTau - 2;
            if (winLen < 128 || maxTau <= minTau + 4) return null;

            if (this.cmndfBuf.length <= maxTau) {
                this.cmndfBuf = new Float32Array(maxTau + 2);
            }
            const cmndf = this.cmndfBuf;
            cmndf[0] = 1;

            let runningSum = 0;
            let globalMinTau = -1;
            let globalMinVal = 1e9;
            let firstDipTau = -1;

            for (let tau = 1; tau <= maxTau; tau++) {
                let d = 0;
                for (let j = 0; j < winLen; j++) {
                    const diff = ds[j] - ds[j + tau];
                    d += diff * diff;
                }
                runningSum += d;
                const val = runningSum > 1e-12 ? (d * tau) / runningSum : 1;
                cmndf[tau] = val;

                if (tau >= minTau) {
                    if (val < globalMinVal) {
                        globalMinVal = val;
                        globalMinTau = tau;
                    }
                    if (firstDipTau === -1 && val < YIN_THRESHOLD) {
                        firstDipTau = tau;
                    }
                }
            }

            const strongLowChest = spec.sub165Ratio !== null && spec.sub165Ratio >= 0.20;
            const bestTau = refineYinDip(cmndf, minTau, maxTau, firstDipTau, globalMinTau, globalMinVal, YIN_FALLBACK_MAX, strongLowChest);

            if (bestTau === -1) return null;

            let refinedTau = bestTau;
            if (bestTau > minTau && bestTau < maxTau) {
                const y0 = cmndf[bestTau - 1];
                const y1 = cmndf[bestTau];
                const y2 = cmndf[bestTau + 1];
                const denom = y0 - 2 * y1 + y2;
                if (Math.abs(denom) > 1e-9) {
                    const delta = clamp(0.5 * (y0 - y2) / denom, -0.5, 0.5);
                    refinedTau = bestTau + delta;
                }
            }

            const f0Hz = srDs / refinedTau;
            if (!Number.isFinite(f0Hz) || f0Hz < MIN_VOICE_HZ || f0Hz > MAX_VOICE_HZ) {
                return null;
            }

            const clarity = clamp(1 - cmndf[bestTau], 0, 1);
            // Human modal voice separation centered ~161 Hz (125..208 Hz) so excited male (~152 Hz) stays below hysteresis
            const f0Score = clamp(Math.log2(f0Hz / 125) / Math.log2(208 / 125), 0, 1);
            const centroidScore = clamp((spec.centroidHz - 460) / (920 - 460), 0, 1);
            let femaleScore = 0.90 * f0Score + 0.10 * centroidScore;
            // Dampen false female spikes on tenor males (160..205 Hz) who carry strong <160 Hz chest energy
            if (spec.sub165Ratio !== null && spec.sub165Ratio >= 0.22 && f0Hz < 205) {
                femaleScore = clamp(femaleScore - 0.18 * clamp((spec.sub165Ratio - 0.18) / 0.25, 0, 1), 0, 1);
            }

            return {
                f0Hz,
                centroidHz: spec.centroidHz,
                sub165Ratio: spec.sub165Ratio,
                femaleScore,
                confidence: clarity,
                weight: clarity * clarity * clamp((rms / safeRmsFloor) * 0.28, 0.25, 2.2),
                rms
            };
        }
    }

    /**
     * Stateful per-video speaker tracker mapping acoustic voice signatures cleanly onto
     * Supertonic male (m1..m5) and female (f1..f5) voice presets with turn probing
     * and anti-flicker hysteresis.
     */
    class SpeakerVoiceTracker {
        constructor(initialVoiceId = 'm1', voiceOrders = null, genderMode = 'auto') {
            this.analyzer = new AcousticVoiceAnalyzer();
            this.maleOrder = null;
            this.femaleOrder = null;
            this.genderMode = normalizeGenderMode(genderMode);
            this.reset(initialVoiceId, voiceOrders, genderMode);
        }

        reset(initialVoiceId = 'm1', voiceOrders = null, genderMode = null) {
            const v = String(initialVoiceId || 'm1').toLowerCase();
            this.preferredMale = MALE_SLOTS.includes(v) ? v : 'm1';
            this.preferredFemale = FEMALE_SLOTS.includes(v) ? v : 'f1';
            if (voiceOrders && typeof voiceOrders === 'object') {
                this.maleOrder = Array.isArray(voiceOrders.male) ? normalizeSlotOrder(voiceOrders.male, 'male') : null;
                this.femaleOrder = Array.isArray(voiceOrders.female) ? normalizeSlotOrder(voiceOrders.female, 'female') : null;
            }
            if (genderMode !== null && genderMode !== undefined) {
                this.genderMode = normalizeGenderMode(genderMode);
            }
            this.maleClusters = [];
            this.femaleClusters = [];
            const defaultMale = this.getOrderedSlots('male')[0];
            const defaultFemale = this.getOrderedSlots('female')[0];
            if (this.genderMode === 'male') {
                this.currentGender = 'male';
            } else if (this.genderMode === 'female') {
                this.currentGender = 'female';
            } else {
                this.currentGender = FEMALE_SLOTS.includes(v) ? 'female' : 'male';
            }
            this.currentVoiceId = this.currentGender === 'female' ? defaultFemale : defaultMale;
            this.hasObservedSpeech = false;
            this.turnCount = 0;

            this.probeSamples = [];
            this.liveSamples = [];
            this.prevCueSamples = [];
            this.lastCueEndObservations = [];
            this.currentGapBefore = 99;
        }

        setGenderMode(rawMode) {
            this.genderMode = normalizeGenderMode(rawMode);
            if (this.genderMode === 'male') {
                this.currentGender = 'male';
                this.currentVoiceId = this.getOrderedSlots('male')[0];
            } else if (this.genderMode === 'female') {
                this.currentGender = 'female';
                this.currentVoiceId = this.getOrderedSlots('female')[0];
            }
        }

        /**
         * Updates Top-5 priority slot order for male/female speakers and remaps any active
         * speaker clusters immediately in discovery order.
         */
        setVoiceOrders(maleOrder, femaleOrder) {
            this.maleOrder = Array.isArray(maleOrder) ? normalizeSlotOrder(maleOrder, 'male') : null;
            this.femaleOrder = Array.isArray(femaleOrder) ? normalizeSlotOrder(femaleOrder, 'female') : null;
            const mSlots = this.getOrderedSlots('male');
            const fSlots = this.getOrderedSlots('female');
            const oldToNew = new Map();
            for (let i = 0; i < this.maleClusters.length; i++) {
                const nextId = mSlots[i % mSlots.length];
                oldToNew.set(this.maleClusters[i].voiceId, nextId);
                this.maleClusters[i].voiceId = nextId;
            }
            for (let i = 0; i < this.femaleClusters.length; i++) {
                const nextId = fSlots[i % fSlots.length];
                oldToNew.set(this.femaleClusters[i].voiceId, nextId);
                this.femaleClusters[i].voiceId = nextId;
            }
            if (oldToNew.has(this.currentVoiceId)) {
                this.currentVoiceId = oldToNew.get(this.currentVoiceId);
            } else if (!this.hasObservedSpeech) {
                this.currentVoiceId = this.currentGender === 'female' ? fSlots[0] : mSlots[0];
            }
        }

        beginCueProbe(unit = null) {
            this.currentGapBefore = (unit && Number.isFinite(unit.gapBefore)) ? unit.gapBefore : 0;
            const freshLive = this.liveSamples.filter((s) => !s.isEarlyBleed);
            // Only replace preceding speaker evidence when finished cue had real voiced body (>=4 frames)
            if (freshLive.length >= 4) {
                this.prevCueSamples = freshLive.slice(-24);
            }
            this.probeSamples = [];
            this.liveSamples = [];
        }

        pushSample(frame, intoProbe, elapsedMs = 100) {
            if (!frame) return;
            const bleedWindowMs = this.currentGapBefore < 0.28 ? 90 : 25;
            const isBleed = elapsedMs < bleedWindowMs;
            if (intoProbe) {
                // Downweight onset frames inside tight-boundary overlap window so trailing speaker vowels do not hijack turn detection
                const weighted = isBleed ? { ...frame, weight: frame.weight * 0.22, isEarlyBleed: true } : frame;
                this.probeSamples.push(weighted);
                if (this.probeSamples.length > 24) this.probeSamples.shift();
                if (!isBleed) {
                    this.liveSamples.push(frame);
                    if (this.liveSamples.length > 36) this.liveSamples.shift();
                }
            } else if (!isBleed) {
                this.liveSamples.push(frame);
                if (this.liveSamples.length > 36) this.liveSamples.shift();
            }
        }

        getFreshProbeCount() {
            let freshCount = 0;
            for (let i = 0; i < this.probeSamples.length; i++) {
                if (!this.probeSamples[i].isEarlyBleed) freshCount += 1;
            }
            return freshCount;
        }

        hasReadyProbe(elapsedMs = 0) {
            const freshCount = this.getFreshProbeCount();
            const minThreeMs = this.currentGapBefore >= 0.28 ? 75 : 115;
            if (freshCount >= 3 && elapsedMs >= minThreeMs) return true;
            if (freshCount >= 2 && elapsedMs >= 185) return true;
            return false;
        }

        getOrderedSlots(gender) {
            if (gender === 'female') {
                return this.femaleOrder ? this.femaleOrder.slice() : normalizeSlotOrder(null, 'female', this.preferredFemale);
            }
            return this.maleOrder ? this.maleOrder.slice() : normalizeSlotOrder(null, 'male', this.preferredMale);
        }

        acousticDistance(a, b) {
            // Pitch dominates speaker identity; vowel formant centroid varies widely in short windows so weight it lightly
            const dF0 = Math.log2(clamp(a.f0Hz, 80, 320) / clamp(b.f0Hz, 80, 320)) / 0.34;
            const dCent = Math.log2(clamp(a.centroidHz, 380, 2600) / clamp(b.centroidHz, 380, 2600)) / 1.5;
            return Math.hypot(dF0, dCent);
        }

        assignCluster(gender, medF0, medCentroid, sampleCount, allowNewCluster) {
            const clusters = gender === 'female' ? this.femaleClusters : this.maleClusters;
            const slots = this.getOrderedSlots(gender);
            const sig = { f0Hz: medF0, centroidHz: medCentroid };

            if (clusters.length === 0) {
                const entry = { voiceId: slots[0], f0Hz: medF0, centroidHz: medCentroid, updates: 1 };
                clusters.push(entry);
                return entry.voiceId;
            }

            let bestCluster = clusters[0];
            let bestDist = this.acousticDistance(sig, clusters[0]);
            for (let i = 1; i < clusters.length; i++) {
                const d = this.acousticDistance(sig, clusters[i]);
                if (d < bestDist) {
                    bestDist = d;
                    bestCluster = clusters[i];
                }
            }

            const usedSlots = new Set(clusters.map((c) => c.voiceId));
            const nextFreeSlot = slots.find((s) => !usedSlots.has(s));
            // Require substantial pitch separation (> 0.55 octaves) & rich sample evidence before spawning a 2nd voice of same gender
            // so expressive pitch inflection from one speaker never bounces between two presets.
            const clearClusterPitch = gender === 'female' ? medF0 >= 188 : (medF0 >= 102 && medF0 <= 156);
            const distOctaves = bestCluster ? Math.abs(Math.log2(clamp(medF0, 95, 310) / clamp(bestCluster.f0Hz, 95, 310))) : 0;
            const dCent = bestCluster ? Math.abs(Math.log2(clamp(medCentroid, 380, 2600) / clamp(bestCluster.centroidHz, 380, 2600))) / 1.5 : 0;
            const multiFeatureSplit = distOctaves > 0.47 && dCent >= 0.34 && bestDist > 1.48;

            if (allowNewCluster && clearClusterPitch && nextFreeSlot && clusters.length < 2 && sampleCount >= 4 && (distOctaves > 0.62 || multiFeatureSplit)) {
                const created = { voiceId: nextFreeSlot, f0Hz: medF0, centroidHz: medCentroid, updates: 1 };
                clusters.push(created);
                return created.voiceId;
            }

            // Gentle bounded centroid EMA so initial anchor tracks speaker subtly without runaway drift
            if (bestDist <= 1.15 && bestCluster.updates < 45) {
                const alpha = 0.08;
                bestCluster.f0Hz = bestCluster.f0Hz * (1 - alpha) + medF0 * alpha;
                bestCluster.centroidHz = bestCluster.centroidHz * (1 - alpha) + medCentroid * alpha;
                bestCluster.updates += 1;
            }
            return bestCluster.voiceId;
        }

        shouldHoldForTurnProbe(unit) {
            if (!unit) return false;
            // Probe briefly at turn breaks OR at any standard-length cue onset unless tiny continuation
            if (unit.hasSpeakerArrow || unit.gapBefore >= 0.25 || this.turnCount === 0) return true;
            return (unit.baseWindowSec || 0) >= 1.10;
        }

        evaluateSamples(samples, hasSpeakerArrow, strongOnly) {
            if (!samples || samples.length === 0) return null;
            const medF0 = weightedMedian(samples, (s) => s.f0Hz);
            const medCentroid = weightedMedian(samples, (s) => s.centroidHz);
            const medFemaleScore = weightedMedian(samples, (s) => s.femaleScore);

            let nextGender = this.currentGender;
            if (this.genderMode === 'male') {
                nextGender = 'male';
            } else if (this.genderMode === 'female') {
                nextGender = 'female';
            } else if (!this.hasObservedSpeech) {
                // Use neutral threshold regardless of user's last manual dubVoice preset when in auto mode
                nextGender = medFemaleScore >= 0.62 ? 'female' : 'male';
            } else if (this.currentGender === 'male') {
                const thresh = hasSpeakerArrow ? 0.64 : (strongOnly ? 0.74 : 0.68);
                if (medFemaleScore >= thresh) nextGender = 'female';
            } else {
                const thresh = hasSpeakerArrow ? 0.48 : (strongOnly ? 0.36 : 0.45);
                if (medFemaleScore <= thresh) nextGender = 'male';
            }

            const voiceId = this.assignCluster(
                nextGender,
                medF0,
                medCentroid,
                samples.length,
                Boolean(!strongOnly)
            );
            return { voiceId, gender: nextGender, f0Hz: medF0, centroidHz: medCentroid, femaleScore: medFemaleScore };
        }

        /**
         * Decides the voice preset for a subtitle cue starting now. Uses initial cue probe samples
         * when available, falling back smoothly to the preceding cue's verified speech samples
         * whenever cue onset began with silence and no turn marker was present.
         */
        selectVoiceForCue(unit) {
            this.turnCount += 1;
            const hasArrow = Boolean(unit && unit.hasSpeakerArrow);

            const fresh = this.probeSamples.filter((s) => !s.isEarlyBleed);
            const activeProbe = fresh.length >= 2 ? fresh : this.probeSamples;

            if (activeProbe.length >= 2) {
                const picked = this.evaluateSamples(activeProbe, hasArrow, false);
                if (picked) {
                    this.hasObservedSpeech = true;
                    this.currentVoiceId = picked.voiceId;
                    this.currentGender = picked.gender;
                    return picked;
                }
            }

            // Require >= 2 frames (or high-confidence sustained >200 Hz frame) before flipping on first utterance
            if (activeProbe.length === 1) {
                const s = activeProbe[0];
                const allowSingleFrame = this.hasObservedSpeech
                    ? (!s.isEarlyBleed && s.confidence >= 0.72 && (s.femaleScore >= 0.62 || s.femaleScore <= 0.36))
                    : (!s.isEarlyBleed && s.confidence >= 0.86 && s.femaleScore >= 0.78);
                if (allowSingleFrame) {
                    const picked = this.evaluateSamples(activeProbe, true, true);
                    if (picked) {
                        this.hasObservedSpeech = true;
                        this.currentVoiceId = picked.voiceId;
                        this.currentGender = picked.gender;
                        return picked;
                    }
                }
            }

            // Initial probe was silent/insufficient: always recover from preceding cue's real speech body
            // when this looks like a continuation (e.g. previous cue started silently too, then speaker spoke!)
            if (this.prevCueSamples.length >= 4 && (!hasArrow || (unit && unit.gapBefore < 0.75))) {
                const recent = this.prevCueSamples.slice(-14);
                const picked = this.evaluateSamples(recent, hasArrow, false);
                if (picked) {
                    this.hasObservedSpeech = true;
                    this.currentVoiceId = picked.voiceId;
                    this.currentGender = picked.gender;
                    return picked;
                }
            }

            return {
                voiceId: this.currentVoiceId,
                gender: this.currentGender,
                f0Hz: 0,
                centroidHz: 0,
                femaleScore: this.currentGender === 'female' ? 1 : 0
            };
        }
    }

    // -------------------------------------------------------------------------
    // MSE Lookahead Audio: 16kHz Resampler, Kaldi 80-Bin Fbank, & Multi-Speaker
    // Neural Identity Clusterer (Pairs with CAM++ ONNX embeddings in offscreen)
    // -------------------------------------------------------------------------

    const FBANK_SR = 16000;
    const FBANK_N_FFT = 512;
    const FBANK_WIN_LEN = 400;  // 25 ms
    const FBANK_SHIFT = 160;    // 10 ms
    const FBANK_N_MELS = 80;

    let fbankTables = null;
    function getFbankTables() {
        if (fbankTables) return fbankTables;
        const nSpec = (FBANK_N_FFT >> 1) + 1; // 257

        // Povey window: (0.5 - 0.5*cos(2*pi*n/(N-1)))^0.85
        const win = new Float32Array(FBANK_WIN_LEN);
        for (let i = 0; i < FBANK_WIN_LEN; i++) {
            win[i] = Math.pow(Math.max(0, 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FBANK_WIN_LEN - 1))), 0.85);
        }

        // Sparse 80-bin Kaldi Mel filterbank (20..7600 Hz) storing compact [startBin, weights] per filter
        const hzToMel = (f) => 1127.0 * Math.log(1.0 + f / 700.0);
        const mLow = hzToMel(20.0);
        const mHigh = hzToMel(7600.0);
        const centers = new Float32Array(FBANK_N_MELS + 2);
        for (let i = 0; i < FBANK_N_MELS + 2; i++) {
            centers[i] = mLow + (i / (FBANK_N_MELS + 1)) * (mHigh - mLow);
        }
        const melFilters = [];
        for (let m = 0; m < FBANK_N_MELS; m++) {
            const L = centers[m];
            const C = centers[m + 1];
            const R = centers[m + 2];
            const bins = [];
            let firstK = -1;
            for (let k = 0; k < nSpec; k++) {
                const mel = hzToMel((k * FBANK_SR) / FBANK_N_FFT);
                const w = Math.max(0, Math.min((mel - L) / Math.max(1e-6, C - L), (R - mel) / Math.max(1e-6, R - C)));
                if (w > 1e-6) {
                    if (firstK === -1) firstK = k;
                    bins.push(w);
                }
            }
            melFilters.push({ firstK: Math.max(0, firstK), weights: Float32Array.from(bins) });
        }

        // Radix-2 512-pt FFT bitrev + twiddle tables
        const bitrev = new Uint16Array(FBANK_N_FFT);
        for (let i = 0; i < FBANK_N_FFT; i++) {
            let x = i;
            let y = 0;
            for (let b = 0; b < 9; b++) {
                y = (y << 1) | (x & 1);
                x >>= 1;
            }
            bitrev[i] = y;
        }
        const cosTbl = new Float32Array(FBANK_N_FFT >> 1);
        const sinTbl = new Float32Array(FBANK_N_FFT >> 1);
        for (let i = 0; i < (FBANK_N_FFT >> 1); i++) {
            const ang = (-2 * Math.PI * i) / FBANK_N_FFT;
            cosTbl[i] = Math.cos(ang);
            sinTbl[i] = Math.sin(ang);
        }

        fbankTables = {
            win,
            melFilters,
            bitrev,
            cosTbl,
            sinTbl,
            re: new Float32Array(FBANK_N_FFT),
            im: new Float32Array(FBANK_N_FFT),
            pow: new Float32Array(nSpec),
            pre: new Float32Array(FBANK_WIN_LEN)
        };
        return fbankTables;
    }

    /**
     * Mixes a WebAudio AudioBuffer to mono 16kHz Float32Array using anti-aliased 3:1 box downsampling
     * for standard 48kHz DASH audio or clean linear interpolation for arbitrary rates.
     */
    function resampleAudioBufferTo16kMono(audioBuffer) {
        if (!audioBuffer || !audioBuffer.numberOfChannels || !audioBuffer.length) {
            return new Float32Array(0);
        }
        const sr = Number(audioBuffer.sampleRate) || 48000;
        const len = audioBuffer.length;
        const nCh = audioBuffer.numberOfChannels;
        const mono = new Float32Array(len);
        const chScale = 1 / nCh;
        for (let c = 0; c < nCh; c++) {
            const ch = audioBuffer.getChannelData(c);
            for (let i = 0; i < len; i++) {
                mono[i] += ch[i] * chScale;
            }
        }
        if (sr === FBANK_SR) return mono;
        if (sr === 48000) {
            const outLen = Math.floor(len / 3);
            const out = new Float32Array(outLen);
            for (let i = 0; i < outLen; i++) {
                const j = i * 3;
                out[i] = (mono[j] + mono[j + 1] + mono[j + 2]) * (1 / 3);
            }
            return out;
        }
        const outLen = Math.max(1, Math.floor((len * FBANK_SR) / sr));
        const out = new Float32Array(outLen);
        const step = sr / FBANK_SR;
        for (let i = 0; i < outLen; i++) {
            const srcPos = i * step;
            const i0 = Math.min(len - 1, Math.floor(srcPos));
            const i1 = Math.min(len - 1, i0 + 1);
            const frac = srcPos - i0;
            out[i] = mono[i0] * (1 - frac) + mono[i1] * frac;
        }
        return out;
    }

    // -------------------------------------------------------------------------
    // Precomputed Acoustic Feature Tables (16th-Order LPC Formants + Sub-165Hz)
    // -------------------------------------------------------------------------

    const LPC_ORDER = 16;
    const LPC_N = 512;
    const LPC_F_MIN = 200;
    const LPC_F_STEP = 25;
    const LPC_N_FREQ = 181; // 200..4700 Hz
    const SUB_LOW_FREQS = [78, 94, 110, 126, 142, 158];
    const SUB_MID_FREQS = [175, 193, 211, 229, 247, 265, 283, 300];

    let acousticTables = null;
    function getAcousticTables() {
        if (acousticTables) return acousticTables;
        const hann = new Float32Array(LPC_N);
        for (let i = 0; i < LPC_N; i++) {
            hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (LPC_N - 1));
        }

        const freqs = new Float32Array(LPC_N_FREQ);
        const lpcCos = new Float32Array(LPC_N_FREQ * (LPC_ORDER + 1));
        const lpcSin = new Float32Array(LPC_N_FREQ * (LPC_ORDER + 1));
        for (let fi = 0; fi < LPC_N_FREQ; fi++) {
            const f = LPC_F_MIN + fi * LPC_F_STEP;
            freqs[fi] = f;
            const w = (2 * Math.PI * f) / FBANK_SR;
            const base = fi * (LPC_ORDER + 1);
            for (let k = 0; k <= LPC_ORDER; k++) {
                lpcCos[base + k] = Math.cos(w * k);
                lpcSin[base + k] = Math.sin(w * k);
            }
        }

        const halfN = LPC_N >> 1; // 256 (even sample stride)
        const buildDftBank = (freqList) => {
            const cosB = new Float32Array(freqList.length * halfN);
            const sinB = new Float32Array(freqList.length * halfN);
            for (let fi = 0; fi < freqList.length; fi++) {
                const w = (2 * Math.PI * freqList[fi]) / FBANK_SR;
                const off = fi * halfN;
                for (let j = 0; j < halfN; j++) {
                    const idx = j << 1;
                    cosB[off + j] = Math.cos(w * idx);
                    sinB[off + j] = Math.sin(w * idx);
                }
            }
            return { cosB, sinB, count: freqList.length };
        };

        acousticTables = {
            hann,
            freqs,
            lpcCos,
            lpcSin,
            subLow: buildDftBank(SUB_LOW_FREQS),
            subMid: buildDftBank(SUB_MID_FREQS),
            pre: new Float32Array(LPC_N),
            r: new Float32Array(LPC_ORDER + 1),
            a: new Float32Array(LPC_ORDER + 1),
            aPrev: new Float32Array(LPC_ORDER + 1),
            spec: new Float32Array(LPC_N_FREQ),
            evenWin: new Float32Array(halfN)
        };
        return acousticTables;
    }

    /**
     * Extracts voiced YIN pitch quantiles (f0Hz median, f0P25 lower-quartile, 5-point quantiles),
     * laryngeal chest-band ratio (sub165 = E[90..160Hz] / E[90..300Hz]), and 16th-order LPC
     * vocal-tract length proxy (vtlHz, f4Hz) directly from a 16kHz mono PCM slice.
     *
     * Combining f0P25 + sub165 + LPC formants separates high-tenor males (165-195 Hz conversational
     * median) cleanly from adult females without octave-halving artifacts.
     */
    function computeCueYINPitch16k(pcm16, s0 = 0, s1 = pcm16.length) {
        const empty = {
            f0Hz: null,
            f0P25: null,
            f0Quantiles: null,
            sub165: null,
            vtlHz: null,
            f4Hz: null,
            voicedFrames: 0
        };
        if (!pcm16 || s1 - s0 < 512) return empty;
        const frameLen = (s1 - s0 >= 640) ? 640 : 512;
        const minTau = Math.floor(FBANK_SR / 310); // 51
        const maxTau = Math.ceil(FBANK_SR / 75);   // 214
        const winLen = frameLen - maxTau - 1;
        const cmndf = new Float32Array(maxTau + 1);
        const f0s = [];
        const voicedMeta = [];

        for (let start = s0; start + frameLen <= s1; start += 400) {
            let sum = 0;
            let sq = 0;
            for (let i = 0; i < 512; i++) {
                const v = pcm16[start + i];
                sum += v;
                sq += v * v;
            }
            const rms = Math.sqrt(sq / 512);
            if (!Number.isFinite(rms) || rms < 0.007) continue;
            const dc = sum / 512;

            cmndf[0] = 1;
            let run = 0;
            let firstDip = -1;
            let minTauBest = -1;
            let minValBest = 1e9;

            for (let tau = 1; tau <= maxTau; tau++) {
                let d = 0;
                for (let j = 0; j < winLen; j++) {
                    const df = (pcm16[start + j] - dc) - (pcm16[start + j + tau] - dc);
                    d += df * df;
                }
                run += d;
                const val = run > 1e-12 ? (d * tau) / run : 1;
                cmndf[tau] = val;
                if (tau >= minTau) {
                    if (val < minValBest) {
                        minValBest = val;
                        minTauBest = tau;
                    }
                    if (firstDip === -1 && val < 0.21) {
                        firstDip = tau;
                    }
                }
            }

            const best = refineYinDip(cmndf, minTau, maxTau, firstDip, minTauBest, minValBest, 0.24, false);
            if (best <= 0) continue;

            let refTau = best;
            if (best > minTau && best < maxTau) {
                const y0 = cmndf[best - 1];
                const y1 = cmndf[best];
                const y2 = cmndf[best + 1];
                const den = y0 - 2 * y1 + y2;
                if (Math.abs(den) > 1e-9) {
                    refTau = best + clamp((0.5 * (y0 - y2)) / den, -0.5, 0.5);
                }
            }
            const f0 = FBANK_SR / refTau;
            if (Number.isFinite(f0) && f0 >= 75 && f0 <= 310) {
                f0s.push(f0);
                voicedMeta.push({ start, dc, rms, cmndfVal: cmndf[best] });
            }
        }

        if (f0s.length < 2) {
            return { ...empty, voicedFrames: f0s.length };
        }
        f0s.sort((a, b) => a - b);
        const qAt = (arr, p) => arr[Math.min(arr.length - 1, Math.floor(arr.length * p))];
        const f0Hz = f0s[f0s.length >> 1];
        const f0P25 = qAt(f0s, 0.25);
        const f0Quantiles = [
            qAt(f0s, 0.10),
            f0P25,
            f0Hz,
            qAt(f0s, 0.75),
            qAt(f0s, 0.90)
        ];

        // Evaluate sub-165 Hz chest energy & 16th-order LPC vocal-tract formants on up to 24 clean voiced frames
        const cleanFrames = voicedMeta.filter((m) => m.rms >= 0.011 && m.cmndfVal <= 0.19);
        const pool = cleanFrames.length >= 4 ? cleanFrames : voicedMeta;
        const maxSampleFrames = 24;
        const stride = pool.length > maxSampleFrames ? (pool.length / maxSampleFrames) : 1;

        const tbl = getAcousticTables();
        const { hann, freqs, lpcCos, lpcSin, subLow, subMid, pre, r, a, aPrev, spec, evenWin } = tbl;
        const halfN = LPC_N >> 1;

        const sub165Vals = [];
        const vtlVals = [];
        const f4Vals = [];

        const evalBankEnergy = (bank) => {
            let e = 0;
            const { cosB, sinB, count } = bank;
            for (let fi = 0; fi < count; fi++) {
                let re = 0;
                let im = 0;
                const off = fi * halfN;
                for (let j = 0; j < halfN; j++) {
                    const x = evenWin[j];
                    re += x * cosB[off + j];
                    im -= x * sinB[off + j];
                }
                e += re * re + im * im;
            }
            return e;
        };

        const sampleCount = Math.min(maxSampleFrames, pool.length);
        for (let si = 0; si < sampleCount; si++) {
            const meta = pool[Math.min(pool.length - 1, Math.floor(si * stride))];
            const st = meta.start;
            const dc = meta.dc;

            // 1) Sub-165 Hz chest energy ratio on un-preemphasized Hann-windowed voiced frame
            for (let j = 0; j < halfN; j++) {
                const idx = j << 1;
                evenWin[j] = (pcm16[st + idx] - dc) * hann[idx];
            }
            const eLow = evalBankEnergy(subLow);
            const eMid = evalBankEnergy(subMid);
            if (eLow + eMid > 1e-12) {
                sub165Vals.push(eLow / (eLow + eMid));
            }

            // 2) Pre-emphasized 16th-order Levinson-Durbin LPC vocal-tract envelope
            pre[0] = (pcm16[st] - dc) * hann[0];
            for (let i = 1; i < LPC_N; i++) {
                pre[i] = ((pcm16[st + i] - dc) - 0.97 * (pcm16[st + i - 1] - dc)) * hann[i];
            }
            for (let k = 0; k <= LPC_ORDER; k++) {
                let acc = 0;
                const lim = LPC_N - k;
                for (let i = 0; i < lim; i++) acc += pre[i] * pre[i + k];
                r[k] = acc;
            }
            if (r[0] < 1e-8) continue;

            a[0] = 1;
            for (let k = 1; k <= LPC_ORDER; k++) a[k] = 0;
            let err = r[0];
            let lpcOk = true;
            for (let m = 1; m <= LPC_ORDER; m++) {
                let acc = 0;
                for (let j = 1; j < m; j++) acc += a[j] * r[m - j];
                const kRef = -(r[m] + acc) / err;
                if (!Number.isFinite(kRef) || Math.abs(kRef) >= 0.995) {
                    lpcOk = false;
                    break;
                }
                for (let j = 1; j < m; j++) aPrev[j] = a[j];
                for (let j = 1; j < m; j++) a[j] = aPrev[j] + kRef * aPrev[m - j];
                a[m] = kRef;
                err *= (1 - kRef * kRef);
                if (err <= 1e-12) {
                    lpcOk = false;
                    break;
                }
            }
            if (!lpcOk) continue;

            for (let fi = 0; fi < LPC_N_FREQ; fi++) {
                let re = 1;
                let im = 0;
                const base = fi * (LPC_ORDER + 1);
                for (let k = 1; k <= LPC_ORDER; k++) {
                    re += a[k] * lpcCos[base + k];
                    im -= a[k] * lpcSin[base + k];
                }
                spec[fi] = -Math.log(Math.max(1e-12, re * re + im * im));
            }

            // Monotonic formant peak extraction (250..4650 Hz -> fi = 2..178)
            let f1 = 0;
            let f2 = 0;
            let f3 = 0;
            let f4 = 0;
            for (let fi = 2; fi <= 178; fi++) {
                const v = spec[fi];
                if (v <= spec[fi - 1] || v <= spec[fi + 1]) continue;
                const leftV = spec[Math.max(0, fi - 4)];
                const rightV = spec[Math.min(LPC_N_FREQ - 1, fi + 4)];
                if (v - 0.5 * (leftV + rightV) <= 0.12) continue;
                const f = freqs[fi];
                if (!f1 && f >= 250 && f <= 950) {
                    f1 = f;
                } else if (!f2 && f >= (f1 ? f1 + 350 : 850) && f <= 2550) {
                    f2 = f;
                } else if (!f3 && f >= (f2 ? f2 + 450 : 1950) && f <= 3600) {
                    f3 = f;
                } else if (!f4 && f >= (f3 ? f3 + 550 : 2950) && f <= 4650) {
                    f4 = f;
                    break;
                }
            }
            if (f4 > 0) f4Vals.push(f4);
            if (f1 > 0 && f2 > 0 && f3 > 0) {
                vtlVals.push((f3 / 2.5 + (f4 > 0 ? f4 / 3.5 : f3 / 2.5) + f2 / 1.5) / 3);
            }
        }

        const medianOf = (arr) => {
            if (arr.length === 0) return null;
            arr.sort((x, y) => x - y);
            return arr[arr.length >> 1];
        };

        return {
            f0Hz,
            f0P25,
            f0Quantiles,
            sub165: medianOf(sub165Vals),
            vtlHz: medianOf(vtlVals),
            f4Hz: medianOf(f4Vals),
            voicedFrames: f0s.length
        };
    }

    /**
     * Computes Kaldi/WeSpeaker-compatible 80-bin log Mel Fbank [T, 80] with RMS VAD + CMN
     * for CAM++ ONNX speaker embedding extraction inside offscreen.
     */
    function computeFbank80FromPcm16k(pcm16, s0 = 0, s1 = pcm16.length) {
        if (!pcm16 || s1 - s0 < FBANK_WIN_LEN) return null;
        const tbl = getFbankTables();
        const { win, melFilters, bitrev, cosTbl, sinTbl, re, im, pow, pre } = tbl;
        const nSpec = (FBANK_N_FFT >> 1) + 1;

        const runPass = (applyVad) => {
            const outFrames = [];
            for (let start = s0; start + FBANK_WIN_LEN <= s1; start += FBANK_SHIFT) {
                let sum = 0;
                let sq = 0;
                for (let i = 0; i < FBANK_WIN_LEN; i++) {
                    const v = pcm16[start + i] * 32768.0;
                    sum += v;
                    sq += v * v;
                }
                if (applyVad && Math.sqrt(sq / FBANK_WIN_LEN) < 160.0) continue;

                const dc = sum / FBANK_WIN_LEN;
                const sFirst = pcm16[start] * 32768.0 - dc;
                pre[0] = sFirst * 0.03;
                let prev = sFirst;
                for (let i = 1; i < FBANK_WIN_LEN; i++) {
                    const cur = pcm16[start + i] * 32768.0 - dc;
                    pre[i] = cur - 0.97 * prev;
                    prev = cur;
                }

                for (let i = 0; i < FBANK_WIN_LEN; i++) {
                    re[bitrev[i]] = pre[i] * win[i];
                    im[bitrev[i]] = 0;
                }
                for (let i = FBANK_WIN_LEN; i < FBANK_N_FFT; i++) {
                    re[bitrev[i]] = 0;
                    im[bitrev[i]] = 0;
                }

                for (let size = 2; size <= FBANK_N_FFT; size <<= 1) {
                    const half = size >> 1;
                    const step = FBANK_N_FFT / size;
                    for (let st = 0; st < FBANK_N_FFT; st += size) {
                        for (let k = 0; k < half; k++) {
                            const twIdx = k * step;
                            const wr = cosTbl[twIdx];
                            const wi = sinTbl[twIdx];
                            const i1 = st + k;
                            const i2 = i1 + half;
                            const tr = wr * re[i2] - wi * im[i2];
                            const ti = wr * im[i2] + wi * re[i2];
                            re[i2] = re[i1] - tr;
                            im[i2] = im[i1] - ti;
                            re[i1] += tr;
                            im[i1] += ti;
                        }
                    }
                }

                for (let k = 0; k < nSpec; k++) {
                    const rk = k < FBANK_N_FFT ? re[k] : re[0];
                    const ik = k < FBANK_N_FFT ? im[k] : im[0];
                    pow[k] = rk * rk + ik * ik;
                }

                const melRow = new Float32Array(FBANK_N_MELS);
                for (let m = 0; m < FBANK_N_MELS; m++) {
                    const flt = melFilters[m];
                    let e = 0;
                    const wts = flt.weights;
                    const k0 = flt.firstK;
                    for (let j = 0; j < wts.length; j++) {
                        e += pow[k0 + j] * wts[j];
                    }
                    melRow[m] = Math.log(Math.max(1.1920929e-7, e));
                }
                outFrames.push(melRow);
            }
            return outFrames;
        };

        let frames = runPass(true);
        if (frames.length < 16) {
            frames = runPass(false);
        }
        const T = frames.length;
        if (T < 12) return null;

        // Per-utterance CMN across all valid voiced frames
        const mean = new Float32Array(FBANK_N_MELS);
        for (let t = 0; t < T; t++) {
            const row = frames[t];
            for (let m = 0; m < FBANK_N_MELS; m++) mean[m] += row[m];
        }
        for (let m = 0; m < FBANK_N_MELS; m++) mean[m] /= T;

        const flat = new Float32Array(T * FBANK_N_MELS);
        for (let t = 0; t < T; t++) {
            const row = frames[t];
            const off = t * FBANK_N_MELS;
            for (let m = 0; m < FBANK_N_MELS; m++) {
                flat[off + m] = row[m] - mean[m];
            }
        }
        return { data: flat, framesT: T };
    }

    /**
     * Sliding bounded timeline of decoded 16kHz mono PCM fragments from YouTube MSE audio chunks.
     */
    class MseAudioTimeline {
        constructor(maxBufferedSec = 220) {
            this.maxBufferedSec = maxBufferedSec;
            this.segments = []; // sorted by startSec: { startSec, endSec, pcm16 }
            this.totalSec = 0;
        }

        clear() {
            this.segments = [];
            this.totalSec = 0;
        }

        addSegment(startSec, pcm16) {
            if (!pcm16 || pcm16.length < 160 || !Number.isFinite(startSec)) return;
            const dur = pcm16.length / FBANK_SR;
            const endSec = startSec + dur;
            // Replace any stale overlap from same exact fragment timestamp (e.g. quality switch)
            this.segments = this.segments.filter((s) => !(Math.abs(s.startSec - startSec) < 0.08 && Math.abs(s.endSec - endSec) < 0.25));
            this.segments.push({ startSec, endSec, pcm16 });
            this.segments.sort((a, b) => a.startSec - b.startSec);
            this.recomputeTotal();
        }

        recomputeTotal() {
            let tot = 0;
            for (let i = 0; i < this.segments.length; i++) {
                tot += this.segments[i].pcm16.length / FBANK_SR;
            }
            this.totalSec = tot;
            while (this.totalSec > this.maxBufferedSec && this.segments.length > 1) {
                const dropped = this.segments.shift();
                this.totalSec -= dropped.pcm16.length / FBANK_SR;
            }
        }

        pruneBefore(playheadSec, keepBehindSec = 25) {
            const cutoff = playheadSec - keepBehindSec;
            let removed = false;
            while (this.segments.length > 0 && this.segments[0].endSec < cutoff) {
                this.segments.shift();
                removed = true;
            }
            if (removed) this.recomputeTotal();
        }

        hasCoverage(startSec, endSec) {
            if (endSec <= startSec || this.segments.length === 0) return false;
            let coveredUntil = null;
            for (let i = 0; i < this.segments.length; i++) {
                const seg = this.segments[i];
                if (seg.endSec <= startSec + 0.04) continue;
                if (seg.startSec > startSec + 0.14 && coveredUntil === null) return false;
                if (coveredUntil !== null && seg.startSec > coveredUntil + 0.14) return false;
                coveredUntil = coveredUntil === null ? seg.endSec : Math.max(coveredUntil, seg.endSec);
                if (coveredUntil >= endSec - 0.08) return true;
            }
            return false;
        }

        extractSlice16k(startSec, endSec) {
            if (!this.hasCoverage(startSec, endSec)) return null;
            const totalLen = Math.max(1, Math.round((endSec - startSec) * FBANK_SR));
            const out = new Float32Array(totalLen);
            for (let i = 0; i < this.segments.length; i++) {
                const seg = this.segments[i];
                if (seg.endSec <= startSec || seg.startSec >= endSec) continue;
                const ovStart = Math.max(startSec, seg.startSec);
                const ovEnd = Math.min(endSec, seg.endSec);
                const srcStart = Math.max(0, Math.round((ovStart - seg.startSec) * FBANK_SR));
                const dstStart = Math.max(0, Math.round((ovStart - startSec) * FBANK_SR));
                const copyN = Math.min(seg.pcm16.length - srcStart, totalLen - dstStart, Math.round((ovEnd - ovStart) * FBANK_SR));
                if (copyN > 0) {
                    out.set(seg.pcm16.subarray(srcStart, srcStart + copyN), dstStart);
                }
            }
            return out;
        }
    }

    /**
     * Trims leading/trailing/internal pauses via 20 ms RMS gating (with 1-frame overhang)
     * so neural ECAPA-TDNN gender inference runs on compact voiced speech rather than silence.
     */
    function compactSpeechForGender(pcm) {
        if (!pcm || pcm.length < 6400) return pcm;
        const HOP = 320;
        const nFrames = Math.floor(pcm.length / HOP);
        if (nFrames < 4) return pcm;
        const rmsArr = new Float32Array(nFrames);
        let peak = 0;
        for (let f = 0; f < nFrames; f++) {
            const base = f * HOP;
            let sq = 0;
            for (let i = 0; i < HOP; i++) {
                const v = pcm[base + i];
                sq += v * v;
            }
            const r = Math.sqrt(sq / HOP);
            rmsArr[f] = r;
            if (r > peak) peak = r;
        }
        const gate = Math.max(0.006, peak * 0.08);
        const keep = new Uint8Array(nFrames);
        let keptCount = 0;
        for (let f = 0; f < nFrames; f++) {
            if (rmsArr[f] >= gate) {
                const a = Math.max(0, f - 1);
                const b = Math.min(nFrames - 1, f + 1);
                for (let k = a; k <= b; k++) {
                    if (!keep[k]) {
                        keep[k] = 1;
                        keptCount += 1;
                    }
                }
            }
        }
        const outSamples = keptCount * HOP;
        if (outSamples < 6400 || outSamples >= pcm.length * 0.94) return pcm;
        const out = new Float32Array(outSamples);
        let dst = 0;
        for (let f = 0; f < nFrames; f++) {
            if (!keep[f]) continue;
            out.set(pcm.subarray(f * HOP, f * HOP + HOP), dst);
            dst += HOP;
        }
        return out;
    }

    /**
     * Post-processes PyAnnote Segmentation 3.0 powerset logits [F, 7] (0=silence, 1..3=single speaker,
     * 4..6=overlapping speech) to extract the dominant speaker's pure non-overlapping 16kHz PCM slice
     * for a subtitle cue window, stripping music, laughter, silence, and crosstalk contamination.
     */
    function extractCleanCueFromPyannote(windowPcm16, windowDurSec, frameClasses, cueRelStartSec, cueRelEndSec, maxCleanSec = 3.5) {
        const s0 = clamp(Math.floor(cueRelStartSec * FBANK_SR), 0, windowPcm16.length);
        const s1 = clamp(Math.floor(cueRelEndSec * FBANK_SR), s0, windowPcm16.length);
        const rawSlice = windowPcm16.subarray(s0, s1);
        const rawDurSec = rawSlice.length / FBANK_SR;
        if (!frameClasses || frameClasses.length === 0 || windowDurSec <= 0 || rawSlice.length < 400) {
            return { pcm: rawSlice, cleanSec: rawDurSec, overlapRatio: 0, isClean: rawDurSec >= 0.75 };
        }

        const nF = frameClasses.length;
        const secPerFrame = windowDurSec / nF;
        const f0 = clamp(Math.floor(cueRelStartSec / secPerFrame), 0, nF - 1);
        const f1 = clamp(Math.ceil(cueRelEndSec / secPerFrame), f0 + 1, nF);
        const totalFrames = Math.max(1, f1 - f0);

        const counts = [0, 0, 0, 0];
        let overlapFrames = 0;
        for (let f = f0; f < f1; f++) {
            const c = frameClasses[f];
            if (c >= 1 && c <= 3) counts[c] += 1;
            else if (c >= 4) overlapFrames += 1;
        }

        let domCls = 1;
        if (counts[2] > counts[domCls]) domCls = 2;
        if (counts[3] > counts[domCls]) domCls = 3;
        const domFrames = counts[domCls];
        const cleanSec = domFrames * secPerFrame;
        const overlapRatio = overlapFrames / totalFrames;

        // If PyAnnote found < 0.45s of clean single-speaker speech, fall back to raw slice but flag low cleanliness
        if (cleanSec < 0.45) {
            const capLen = Math.min(rawSlice.length, Math.round(maxCleanSec * FBANK_SR));
            return {
                pcm: rawSlice.length > capLen ? rawSlice.subarray(0, capLen) : rawSlice,
                cleanSec,
                overlapRatio,
                isClean: false
            };
        }

        // Gather contiguous clean runs of domCls (bridging 1-frame micro-dips to preserve stop consonants)
        const runs = [];
        let runStart = -1;
        for (let f = f0; f < f1; f++) {
            const match = frameClasses[f] === domCls
                || (runStart !== -1 && frameClasses[f] === 0 && f + 1 < f1 && frameClasses[f + 1] === domCls);
            if (match) {
                if (runStart === -1) runStart = f;
            } else if (runStart !== -1) {
                runs.push([runStart, f]);
                runStart = -1;
            }
        }
        if (runStart !== -1) runs.push([runStart, f1]);

        const maxSamples = Math.round(maxCleanSec * FBANK_SR);
        let totalSamples = 0;
        const sampleSpans = [];
        for (let i = 0; i < runs.length; i++) {
            const rs = clamp(Math.floor(runs[i][0] * secPerFrame * FBANK_SR), s0, s1);
            const re = clamp(Math.ceil(runs[i][1] * secPerFrame * FBANK_SR), rs, s1);
            if (re - rs >= 160) {
                sampleSpans.push([rs, re]);
                totalSamples += (re - rs);
            }
        }
        if (totalSamples < 4800) {
            const capLen = Math.min(rawSlice.length, maxSamples);
            return { pcm: rawSlice.subarray(0, capLen), cleanSec, overlapRatio, isClean: cleanSec >= 0.75 && overlapRatio < 0.30 };
        }

        const outLen = Math.min(totalSamples, maxSamples);
        const out = new Float32Array(outLen);
        let dst = 0;
        for (let i = 0; i < sampleSpans.length && dst < outLen; i++) {
            const [rs, re] = sampleSpans[i];
            const copyN = Math.min(re - rs, outLen - dst);
            out.set(windowPcm16.subarray(rs, rs + copyN), dst);
            dst += copyN;
        }
        return {
            pcm: out,
            cleanSec: dst / FBANK_SR,
            overlapRatio,
            isClean: cleanSec >= 0.70 && overlapRatio < 0.35
        };
    }

    /**
     * Multi-speaker lookahead clusterer combining Average-Linkage Agglomerative Hierarchical
     * Clustering (AHC) + multi-exemplar WeSpeaker ResNet34-LM identity matching with cluster-level
     * neural ECAPA-TDNN gender classification + acoustic physics fusion. Maps confirmed speakers
     * 1-to-1 onto the user's Top-5 favorite priority slots in chronological appearance order.
     */
    class LookaheadSpeakerClusterer {
        constructor(initialVoiceId = 'm1', voiceOrders = null, genderMode = 'auto') {
            this.sameThresh = 0.35;
            this.centroidUpdateThresh = 0.42;
            this.spawnThresh = 0.30;
            this.ahcMergeThresh = 0.35;
            this.maxExemplars = 8;
            this.maleOrder = null;
            this.femaleOrder = null;
            this.genderMode = normalizeGenderMode(genderMode);
            this.reset(initialVoiceId, voiceOrders, genderMode);
        }

        reset(initialVoiceId = 'm1', voiceOrders = null, genderMode = null) {
            const v = String(initialVoiceId || 'm1').toLowerCase();
            this.preferredMale = MALE_SLOTS.includes(v) ? v : 'm1';
            this.preferredFemale = FEMALE_SLOTS.includes(v) ? v : 'f1';
            if (voiceOrders && typeof voiceOrders === 'object') {
                this.maleOrder = Array.isArray(voiceOrders.male) ? normalizeSlotOrder(voiceOrders.male, 'male') : null;
                this.femaleOrder = Array.isArray(voiceOrders.female) ? normalizeSlotOrder(voiceOrders.female, 'female') : null;
            }
            if (genderMode !== null && genderMode !== undefined) {
                this.genderMode = normalizeGenderMode(genderMode);
            }
            this.speakers = []; // confirmed unified clusters
            this.pendingNodes = []; // unconfirmed rich utterances awaiting AHC confirmation
            this.nextUid = 1;
            this.windowCount = 0;
            if (this.genderMode === 'male') {
                this.curGender = 'male';
            } else if (this.genderMode === 'female') {
                this.curGender = 'female';
            } else {
                this.curGender = FEMALE_SLOTS.includes(v) ? 'female' : 'male';
            }
            this.lastVoiceId = this.getOrderedSlots(this.curGender)[0];
            this.assignedByUnit = new Map();
            this.recentUnitEmbs = new Map(); // bounded unitIdx -> { normEmb, framesT } for retroactive refinement
            const hintsApi = root && root.FixYtSubAiSpeakerHints;
            this.aiAnchorMemory = (hintsApi && typeof hintsApi.AiSpeakerAnchorMemory === 'function')
                ? new hintsApi.AiSpeakerAnchorMemory()
                : null;
        }

        /**
         * Switches speaker gender mode ('male' | 'female' | 'auto') live and immediately remaps
         * all confirmed speakers and cached future cue assignments without re-running embeddings.
         */
        setGenderMode(rawMode) {
            const nextMode = normalizeGenderMode(rawMode);
            this.genderMode = nextMode;
            if (nextMode === 'male' || nextMode === 'female') {
                this.curGender = nextMode;
                for (let i = 0; i < this.speakers.length; i++) {
                    this.speakers[i].gender = nextMode;
                    this.speakers[i].genderLocked = true;
                }
            } else {
                for (let i = 0; i < this.speakers.length; i++) {
                    const spk = this.speakers[i];
                    const ev = LookaheadSpeakerClusterer.scoreClusterGender(spk);
                    // Re-evaluate through reconcileSpeakerGender so AI roster/tag priors stay intact in auto mode
                    spk.genderLocked = false;
                    spk.gender = '';
                    this.reconcileSpeakerGender(spk, ev.hasNeural);
                    if (!spk.gender) {
                        const thresh = ev.hasNeural ? 0.04 : 0.28;
                        spk.gender = ev.hasEvidence ? (ev.score >= thresh ? 'female' : 'male') : 'male';
                    }
                }
            }
            this.reassignAllSpeakerSlots();
        }

        getOrderedSlots(gender) {
            if (gender === 'female') {
                return this.femaleOrder ? this.femaleOrder.slice() : normalizeSlotOrder(null, 'female', this.preferredFemale);
            }
            return this.maleOrder ? this.maleOrder.slice() : normalizeSlotOrder(null, 'male', this.preferredMale);
        }

        /**
         * Updates user-defined Top-5 priority order for male/female voices and immediately remaps
         * all confirmed speakers and cached future cue assignments in discovery order.
         */
        setVoiceOrders(maleOrder, femaleOrder) {
            this.maleOrder = Array.isArray(maleOrder) ? normalizeSlotOrder(maleOrder, 'male') : null;
            this.femaleOrder = Array.isArray(femaleOrder) ? normalizeSlotOrder(femaleOrder, 'female') : null;
            this.reassignAllSpeakerSlots();
        }

        reassignAllSpeakerSlots() {
            const mSlots = this.getOrderedSlots('male');
            const fSlots = this.getOrderedSlots('female');
            const uidToSpeaker = new Map();
            let mi = 0;
            let fi = 0;
            for (let i = 0; i < this.speakers.length; i++) {
                const spk = this.speakers[i];
                if (spk.gender === 'female') {
                    spk.id = fSlots[mi % fSlots.length];
                    mi += 1;
                } else {
                    spk.id = mSlots[fi % mSlots.length];
                    fi += 1;
                }
                uidToSpeaker.set(spk.uid, spk);
            }
            for (const [unitIdx, asg] of this.assignedByUnit.entries()) {
                if (asg && asg.speakerUid && uidToSpeaker.has(asg.speakerUid)) {
                    const spk = uidToSpeaker.get(asg.speakerUid);
                    this.assignedByUnit.set(unitIdx, {
                        ...asg,
                        voiceId: spk.id,
                        gender: spk.gender,
                        tempoScale: Number(spk.tempoScale) || 1.0
                    });
                } else if (asg && !asg.speakerUid) {
                    const fallbackSlot = asg.gender === 'female' ? fSlots[0] : mSlots[0];
                    this.assignedByUnit.set(unitIdx, { ...asg, voiceId: fallbackSlot, tempoScale: 1.0 });
                }
            }
            this.lastVoiceId = this.getOrderedSlots(this.curGender)[0];
        }

        static dot(a, b) {
            let s = 0;
            const n = Math.min(a.length, b.length);
            for (let i = 0; i < n; i++) s += a[i] * b[i];
            return s;
        }

        static normalizeVec(v) {
            let sq = 0;
            for (let i = 0; i < v.length; i++) sq += v[i] * v[i];
            const inv = sq > 1e-12 ? (1 / Math.sqrt(sq)) : 0;
            const out = new Float32Array(v.length);
            for (let i = 0; i < v.length; i++) out[i] = v[i] * inv;
            return out;
        }

        /**
         * Computes speaker match score combining normalized cluster centroid (72%) with the mean
         * of the speaker's top-2 diverse exemplars (28%) so expressive pitch/tone variation matches
         * reliably without drifting centroids toward other speakers.
         */
        static speakerSim(spk, emb) {
            const cenSim = LookaheadSpeakerClusterer.dot(emb, spk.centroid);
            const ex = spk.exemplars;
            if (!ex || ex.length < 2) return cenSim;
            let top1 = -1;
            let top2 = -1;
            for (let i = 0; i < ex.length; i++) {
                const s = LookaheadSpeakerClusterer.dot(emb, ex[i]);
                if (s > top1) {
                    top2 = top1;
                    top1 = s;
                } else if (s > top2) {
                    top2 = s;
                }
            }
            const topAvg = 0.5 * (top1 + top2);
            return 0.72 * cenSim + 0.28 * topAvg;
        }

        static bestMatch(pool, emb, filterGender = null) {
            let bestIdx = -1;
            let bestCluster = null;
            let bestSim = -1;
            if (!emb || !pool || pool.length === 0) return { bestIdx, bestCluster, bestSim };
            for (let i = 0; i < pool.length; i++) {
                const c = pool[i];
                if (filterGender && c.gender !== filterGender) continue;
                const sim = LookaheadSpeakerClusterer.speakerSim(c, emb);
                if (sim > bestSim) {
                    bestSim = sim;
                    bestCluster = c;
                    bestIdx = i;
                }
            }
            return { bestIdx, bestCluster, bestSim };
        }

        /**
         * Average-linkage Agglomerative Hierarchical Clustering (UPGMA) over normalized speaker
         * embeddings. Prevents greedy bridge merges across 4-5+ same-gender speakers.
         */
        static runAhc(nodes, mergeThresh) {
            const n = nodes.length;
            if (n === 0) return [];
            if (n === 1) return [[0]];

            const simMat = new Float32Array(n * n);
            for (let i = 0; i < n; i++) {
                simMat[i * n + i] = 1;
                for (let j = i + 1; j < n; j++) {
                    const s = LookaheadSpeakerClusterer.dot(nodes[i].emb, nodes[j].emb);
                    simMat[i * n + j] = s;
                    simMat[j * n + i] = s;
                }
            }

            const groups = [];
            for (let i = 0; i < n; i++) groups.push([i]);

            while (groups.length > 1) {
                let bi = -1;
                let bj = -1;
                let bestAvg = -1;
                for (let i = 0; i < groups.length; i++) {
                    const ga = groups[i];
                    for (let j = i + 1; j < groups.length; j++) {
                        const gb = groups[j];
                        let sum = 0;
                        for (let a = 0; a < ga.length; a++) {
                            const rowOff = ga[a] * n;
                            for (let b = 0; b < gb.length; b++) {
                                sum += simMat[rowOff + gb[b]];
                            }
                        }
                        const avg = sum / (ga.length * gb.length);
                        if (avg > bestAvg) {
                            bestAvg = avg;
                            bi = i;
                            bj = j;
                        }
                    }
                }
                if (bestAvg < mergeThresh || bi < 0 || bj < 0) break;
                groups[bi] = groups[bi].concat(groups[bj]);
                groups.splice(bj, 1);
            }
            return groups;
        }

        static createAcoustics() {
            return {
                f0Samples: [],
                sub165Samples: [],
                vtlSamples: [],
                f4Samples: [],
                voicedWeight: 0
            };
        }

        static pushBounded(arr, entry, maxLen = 400) {
            arr.push(entry);
            if (arr.length > maxLen) arr.shift();
        }

        static addCueAcoustics(acc, it) {
            if (!acc || !it) return;
            const w = Math.max(1, Number(it.voicedFrames) || Math.round((Number(it.framesT) || 40) * 0.35));
            let addedAny = false;
            if (Array.isArray(it.f0Quantiles) && it.f0Quantiles.length > 0) {
                const qW = w / it.f0Quantiles.length;
                for (let i = 0; i < it.f0Quantiles.length; i++) {
                    const v = it.f0Quantiles[i];
                    if (Number.isFinite(v)) {
                        LookaheadSpeakerClusterer.pushBounded(acc.f0Samples, { v, w: qW }, 500);
                        addedAny = true;
                    }
                }
            } else if (Number.isFinite(it.f0P25) && Number.isFinite(it.f0Hz)) {
                LookaheadSpeakerClusterer.pushBounded(acc.f0Samples, { v: it.f0P25, w: w * 0.5 }, 500);
                LookaheadSpeakerClusterer.pushBounded(acc.f0Samples, { v: it.f0Hz, w: w * 0.5 }, 500);
                addedAny = true;
            } else if (Number.isFinite(it.f0Hz)) {
                LookaheadSpeakerClusterer.pushBounded(acc.f0Samples, { v: it.f0Hz, w }, 500);
                addedAny = true;
            }
            if (Number.isFinite(it.sub165)) {
                LookaheadSpeakerClusterer.pushBounded(acc.sub165Samples, { v: it.sub165, w }, 240);
                addedAny = true;
            }
            if (Number.isFinite(it.vtlHz)) {
                LookaheadSpeakerClusterer.pushBounded(acc.vtlSamples, { v: it.vtlHz, w }, 240);
                addedAny = true;
            }
            if (Number.isFinite(it.f4Hz)) {
                LookaheadSpeakerClusterer.pushBounded(acc.f4Samples, { v: it.f4Hz, w }, 240);
                addedAny = true;
            }
            if (addedAny) acc.voicedWeight += w;
        }

        static mergeAcoustics(dst, src) {
            if (!dst || !src) return;
            for (let i = 0; i < src.f0Samples.length; i++) LookaheadSpeakerClusterer.pushBounded(dst.f0Samples, src.f0Samples[i], 500);
            for (let i = 0; i < src.sub165Samples.length; i++) LookaheadSpeakerClusterer.pushBounded(dst.sub165Samples, src.sub165Samples[i], 240);
            for (let i = 0; i < src.vtlSamples.length; i++) LookaheadSpeakerClusterer.pushBounded(dst.vtlSamples, src.vtlSamples[i], 240);
            for (let i = 0; i < src.f4Samples.length; i++) LookaheadSpeakerClusterer.pushBounded(dst.f4Samples, src.f4Samples[i], 240);
            dst.voicedWeight += src.voicedWeight;
        }

        /**
         * Scores accumulated speaker-cluster acoustics cleanly into female (>0) vs male (<0).
         * Combines three orthogonal zero-overlap cues: lower-quartile pitch (f0P25), laryngeal
         * sub-165 Hz chest energy ratio, and LPC vocal-tract formant spacing (vtlHz, F4).
         * Falls back cleanly to cluster-level f0 P25/P50 when only f0Hz is provided.
         */
        static scoreGenderFromAcoustics(acc) {
            if (!acc) return { score: 0, hasEvidence: false, voicedWeight: 0 };
            const p25 = weightedQuantile(acc.f0Samples, 0.25);
            const p50 = weightedQuantile(acc.f0Samples, 0.50);
            const medSub165 = weightedQuantile(acc.sub165Samples, 0.50);
            const medVtl = weightedQuantile(acc.vtlSamples, 0.50);
            const medF4 = weightedQuantile(acc.f4Samples, 0.50);

            const hasRichFeatures = medSub165 !== null || medVtl !== null || medF4 !== null;
            if (hasRichFeatures) {
                let sum = 0;
                let wSum = 0;
                if (p25 !== null) {
                    sum += 0.45 * clamp((p25 - 169) / 18, -1.2, 1.2);
                    wSum += 0.45;
                }
                if (medSub165 !== null) {
                    sum += 0.30 * clamp((0.168 - medSub165) / 0.065, -1.2, 1.2);
                    wSum += 0.30;
                }
                if (medVtl !== null) {
                    sum += 0.15 * clamp((medVtl - 1143) / 40, -1.0, 1.0);
                    wSum += 0.15;
                }
                if (medF4 !== null) {
                    sum += 0.10 * clamp((medF4 - 3910) / 140, -1.0, 1.0);
                    wSum += 0.10;
                }
                return {
                    score: wSum > 0 ? (sum / wSum) : 0,
                    hasEvidence: wSum > 0,
                    voicedWeight: acc.voicedWeight
                };
            }

            if (p25 !== null && p50 !== null) {
                const score = acc.f0Samples.length >= 2
                    ? (0.65 * clamp((p25 - 168) / 18, -1.2, 1.2) + 0.35 * clamp((p50 - 178) / 20, -1.2, 1.2))
                    : clamp((p50 - 170) / 18, -1.2, 1.2);
                return { score, hasEvidence: true, voicedWeight: acc.voicedWeight };
            }
            return { score: 0, hasEvidence: false, voicedWeight: 0 };
        }

        /**
         * Fuses cluster-level neural ECAPA-TDNN gender logits with acoustic physics.
         * Calibrated around +1.15 logit center (all measured thin/accented men <= +0.37,
         * all measured women >= +2.81) so thin-voiced men never flip to female.
         */
        static scoreClusterGender(spk) {
            const ac = LookaheadSpeakerClusterer.scoreGenderFromAcoustics(spk.acoustics);
            if (spk.neuralGenderWeight > 0) {
                const meanLogit = spk.neuralGenderSum / spk.neuralGenderWeight;
                const neuralScore = clamp((meanLogit - 1.15) / 2.2, -1.5, 1.5);
                if (!ac.hasEvidence) {
                    return { score: neuralScore, hasEvidence: true, hasNeural: true, meanLogit, voicedWeight: ac.voicedWeight };
                }
                const neuralW = Math.abs(meanLogit - 1.15) >= 1.0 ? 0.82 : 0.60;
                const fused = neuralW * neuralScore + (1 - neuralW) * ac.score;
                return { score: fused, hasEvidence: true, hasNeural: true, meanLogit, voicedWeight: ac.voicedWeight };
            }
            return { ...ac, hasNeural: false, meanLogit: 0 };
        }

        addExemplar(spk, emb) {
            if (!spk || !emb) return;
            if (!spk.exemplars) spk.exemplars = [];
            if (spk.exemplars.length === 0) {
                spk.exemplars.push(emb);
                return;
            }
            let maxSim = -1;
            for (let i = 0; i < spk.exemplars.length; i++) {
                const s = LookaheadSpeakerClusterer.dot(emb, spk.exemplars[i]);
                if (s > maxSim) maxSim = s;
            }
            if (spk.exemplars.length < this.maxExemplars && maxSim < 0.86) {
                spk.exemplars.push(emb);
            } else if (spk.exemplars.length >= this.maxExemplars && maxSim < 0.78) {
                // Replace oldest non-seed exemplar to track evolving vocal styles gently
                spk.exemplars.splice(1, 1);
                spk.exemplars.push(emb);
            }
        }

        recordCleanClip(spk, it) {
            if (!spk || !it) return;
            if (!Number.isFinite(it.startSec) || !Number.isFinite(it.endSec) || it.endSec <= it.startSec) return;
            const dur = it.endSec - it.startSec;
            if (dur < 0.65) return;
            if (!spk.cleanClips) spk.cleanClips = [];
            if (spk.cleanClips.some((c) => c.unitIdx === it.unitIdx)) return;
            spk.cleanClips.push({
                unitIdx: it.unitIdx,
                startSec: it.startSec,
                endSec: it.endSec,
                cleanSec: Number(it.cleanSec) || dur,
                isClean: it.isClean !== false
            });
            // Keep top 6 cleanest non-overlapping clips first for pooled ECAPA-TDNN evaluation
            if (spk.cleanClips.length > 6) {
                spk.cleanClips.sort((a, b) => ((b.isClean ? 1 : 0) - (a.isClean ? 1 : 0)) || (b.cleanSec - a.cleanSec));
                spk.cleanClips.length = 6;
            }
        }

        /**
         * Returns confirmed speakers that need neural ECAPA-TDNN gender evaluation.
         * Skips neural gender completely in Male-Only and Female-Only modes (saves RAM & CPU).
         */
        getSpeakersNeedingNeuralGender() {
            if (this.genderMode !== 'auto') return [];
            const need = [];
            for (let i = 0; i < this.speakers.length; i++) {
                const spk = this.speakers[i];
                if (spk.genderLocked) continue;
                if (!spk.cleanClips || spk.cleanClips.length === 0) continue;
                const cleanPool = spk.cleanClips.filter((c) => c.isClean !== false);
                const pool = cleanPool.length > 0 ? cleanPool : spk.cleanClips;
                if (spk.neuralGenderCalls === 0) {
                    need.push({ uid: spk.uid, clips: pool.slice(0, 4) });
                } else if (spk.neuralGenderCalls === 1 && pool.length >= 3 && spk.cueCount >= 3) {
                    need.push({ uid: spk.uid, clips: pool.slice(0, 5) });
                } else if (spk.neuralGenderCalls === 2 && pool.length >= 4 && spk.cueCount >= 6) {
                    const ev = LookaheadSpeakerClusterer.scoreClusterGender(spk);
                    if (!ev.hasEvidence || Math.abs(ev.score) < 0.50) {
                        need.push({ uid: spk.uid, clips: pool.slice(0, 6) });
                    }
                }
            }
            return need;
        }

        /**
         * Applies a neural ECAPA-TDNN gender logit result (logitDiff = logit[female] - logit[male])
         * to a confirmed speaker cluster, updates slot assignment if gender flipped, locks once
         * confident, and retroactively updates cached future cue assignments.
         */
        applyNeuralGender(uid, logitDiff, durSec = 2.5) {
            if (this.genderMode !== 'auto' || !Number.isFinite(logitDiff)) return false;
            const spk = this.speakers.find((s) => s.uid === uid);
            if (!spk) return false;
            const w = clamp(Number(durSec) || 2.0, 0.5, 6.0);
            spk.neuralGenderSum += logitDiff * w;
            spk.neuralGenderWeight += w;
            spk.neuralGenderCalls += 1;

            const changed = this.reconcileSpeakerGender(spk, true);
            if (changed) {
                if (this.windowCount <= 1) {
                    this.speakers.sort((a, b) => a.firstUnitIdx - b.firstUnitIdx);
                    this.reassignAllSpeakerSlots();
                } else {
                    this.refreshCachedUnitAssignments([spk]);
                }
            }
            return changed;
        }

        countByGender(gender) {
            let n = 0;
            for (let i = 0; i < this.speakers.length; i++) {
                if (this.speakers[i].gender === gender) n += 1;
            }
            return n;
        }

        allocateFreeSlot(gender) {
            const slots = this.getOrderedSlots(gender);
            const used = new Set();
            for (let i = 0; i < this.speakers.length; i++) {
                if (this.speakers[i].gender === gender && this.speakers[i].id) {
                    used.add(this.speakers[i].id);
                }
            }
            return slots.find((s) => !used.has(s)) || null;
        }

        reconcileSpeakerGender(spk, fromNeural = false) {
            if (!spk) return false;
            if (this.genderMode === 'male' || this.genderMode === 'female') {
                spk.genderLocked = true;
                if (spk.gender !== this.genderMode) {
                    const nextSlot = this.allocateFreeSlot(this.genderMode);
                    if (nextSlot) {
                        spk.gender = this.genderMode;
                        spk.id = nextSlot;
                        return true;
                    }
                }
                return false;
            }
            if (spk.genderLocked && !fromNeural) return false;
            const ev = LookaheadSpeakerClusterer.scoreClusterGender(spk);
            const aiPrior = (this.aiAnchorMemory && spk.uid)
                ? this.aiAnchorMemory.getSoftGenderPriorForCluster(spk.uid)
                : null;
            if (!ev.hasEvidence && (!aiPrior || aiPrior.confidence < 0.5)) return false;

            // Blend AI contextual gender consensus (±0.52 + optional ±0.18 single-gender cast boost)
            // so thin-voiced men tagged M1..M5 (e.g. ECAPA score +0.46..+0.62) stay male,
            // while unmistakably female voices (ECAPA score >= +0.85) still stay female.
            let effectiveScore = ev.hasEvidence ? ev.score : 0;
            if (aiPrior && aiPrior.confidence >= 0.5) {
                const mag = (0.52 * aiPrior.confidence) + (Number(aiPrior.castBoost) || 0);
                effectiveScore += (aiPrior.gender === 'female' ? mag : -mag);
            }

            let nextGender = spk.gender;
            if (fromNeural) {
                nextGender = effectiveScore >= 0.04 ? 'female' : 'male';
            } else if (spk.gender === 'male' && effectiveScore >= 0.36) {
                nextGender = 'female';
            } else if (spk.gender === 'female' && effectiveScore <= -0.05) {
                nextGender = 'male';
            }

            let changed = false;
            if (nextGender !== spk.gender) {
                const nextSlot = this.allocateFreeSlot(nextGender);
                if (nextSlot) {
                    spk.gender = nextGender;
                    spk.id = nextSlot;
                    changed = true;
                }
            }

            // Lock speaker gender once neural ECAPA-TDNN or rich multi-cue acoustic evidence settles clearly
            if (ev.hasNeural && ((spk.neuralGenderWeight >= 2.2 && Math.abs(effectiveScore) >= 0.48) || spk.neuralGenderCalls >= 3 || (spk.neuralGenderCalls >= 2 && Math.abs(effectiveScore) >= 0.32))) {
                spk.genderLocked = true;
            } else if (!ev.hasNeural && spk.cueCount >= 6 && ev.voicedWeight >= 110 && Math.abs(effectiveScore) >= 0.45) {
                spk.genderLocked = true;
            }
            return changed;
        }

        /**
         * Formats a concise 1-line summary of confirmed speakers + AI anchor memory for diagnostics & console logs.
         */
        getDebugSummary() {
            const spkParts = this.speakers.map((s) => {
                const ev = LookaheadSpeakerClusterer.scoreClusterGender(s);
                const aiP = this.aiAnchorMemory ? this.aiAnchorMemory.getSoftGenderPriorForCluster(s.uid) : null;
                const scStr = ev.hasEvidence ? ev.score.toFixed(2) : 'n/a';
                const aiStr = aiP ? `,ai=${aiP.gender[0]}(${aiP.maleVotes || aiP.femaleVotes})` : '';
                const spdStr = (Number.isFinite(s.tempoScale) && Math.abs(s.tempoScale - 1.0) >= 0.015)
                    ? `,spd=${s.tempoScale.toFixed(2)}`
                    : '';
                return `u${s.uid}:${s.id}(${s.gender[0]},c=${s.cueCount},sc=${scStr}${aiStr}${spdStr})`;
            });
            const anchorsStr = this.aiAnchorMemory ? this.aiAnchorMemory.getDebugSummary() : 'off';
            return `clusters=[${spkParts.join(' ') || 'none'}] anchors=[${anchorsStr}]`;
        }

        /**
         * Retroactively updates already-buffered future unit assignments whenever a new speaker
         * confirms or a cluster's gender resolves via neural ECAPA-TDNN, so cues queued ahead of
         * playback receive the right voice immediately from their first utterance.
         */
        static observeSpeakerTempo(spk, it) {
            if (!spk || !it || it.isClean === false) return;
            const cps = Number(it.speechRateCps);
            const dur = Number(it.dur);
            if (!Number.isFinite(cps) || !Number.isFinite(dur)) return;
            if (dur < 0.85 || cps < 6.0 || cps > 32.0) return;
            const w = clamp(dur, 0.85, 6.0);
            spk.tempoCpsSum = (Number(spk.tempoCpsSum) || 0) + cps * w;
            spk.tempoWeight = (Number(spk.tempoWeight) || 0) + w;
        }

        /**
         * Computes a gentle, clamped per-speaker TTS tempo multiplier (~0.92..1.10) from
         * each speaker's measured original speaking rate relative to both the video mean
         * and a 15.5 chars/sec conversational baseline.
         */
        recomputeSpeakerTempos() {
            let videoCpsSum = 0;
            let videoWeight = 0;
            for (let i = 0; i < this.speakers.length; i++) {
                const s = this.speakers[i];
                if ((s.tempoWeight || 0) > 0) {
                    videoCpsSum += s.tempoCpsSum;
                    videoWeight += s.tempoWeight;
                }
            }
            const baselineCps = 15.5;
            const videoMeanCps = videoWeight >= 4.0 ? (videoCpsSum / videoWeight) : baselineCps;
            const refCps = 0.55 * baselineCps + 0.45 * videoMeanCps;

            for (let i = 0; i < this.speakers.length; i++) {
                const s = this.speakers[i];
                const tw = Number(s.tempoWeight) || 0;
                if (tw < 2.2 || refCps <= 1) {
                    s.tempoScale = 1.0;
                    continue;
                }
                const meanCps = s.tempoCpsSum / tw;
                const confidence = Math.min(1, (tw - 1.5) / 4.5);
                const rawRatio = meanCps / refCps;
                const damped = 1.0 + (rawRatio - 1.0) * 0.38 * confidence;
                s.tempoScale = Number(clamp(damped, 0.92, 1.10).toFixed(3));
            }
        }

        getSpeakerTempoScale(uid) {
            if (!uid) return 1.0;
            const spk = this.speakers.find((s) => s.uid === uid);
            return (spk && Number.isFinite(spk.tempoScale)) ? spk.tempoScale : 1.0;
        }

        refreshCachedUnitAssignments(changedSpeakers) {
            if (!changedSpeakers || changedSpeakers.length === 0) return;
            const changedByUid = new Map(changedSpeakers.map((s) => [s.uid, s]));
            for (const [unitIdx, asg] of this.assignedByUnit.entries()) {
                if (!asg) continue;
                if (asg.speakerUid && changedByUid.has(asg.speakerUid)) {
                    const spk = changedByUid.get(asg.speakerUid);
                    this.assignedByUnit.set(unitIdx, {
                        ...asg,
                        voiceId: spk.id,
                        gender: spk.gender,
                        tempoScale: Number(spk.tempoScale) || 1.0
                    });
                    continue;
                }
                const rec = this.recentUnitEmbs.get(unitIdx);
                if (!rec || !rec.normEmb) continue;
                const m = LookaheadSpeakerClusterer.bestMatch(this.speakers, rec.normEmb);
                if (m.bestCluster && m.bestSim >= this.sameThresh && m.bestSim > (asg.sim || 0) + 0.08) {
                    this.assignedByUnit.set(unitIdx, {
                        ...asg,
                        voiceId: m.bestCluster.id,
                        gender: m.bestCluster.gender,
                        sim: m.bestSim,
                        speakerUid: m.bestCluster.uid,
                        tempoScale: Number(m.bestCluster.tempoScale) || 1.0
                    });
                }
            }
        }

        buildSpeakerFromNodes(groupNodes) {
            const dim = groupNodes[0].emb.length;
            const blended = new Float32Array(dim);
            let totalWeight = 0;
            let firstUnitIdx = Infinity;
            const acc = LookaheadSpeakerClusterer.createAcoustics();
            for (let i = 0; i < groupNodes.length; i++) {
                const nd = groupNodes[i];
                for (let d = 0; d < dim; d++) blended[d] += nd.emb[d] * nd.weight;
                totalWeight += nd.weight;
                if (nd.item.unitIdx < firstUnitIdx) firstUnitIdx = nd.item.unitIdx;
                LookaheadSpeakerClusterer.addCueAcoustics(acc, nd.item);
            }
            const spk = {
                uid: 0,
                id: null,
                gender: 'male',
                genderLocked: false,
                centroid: LookaheadSpeakerClusterer.normalizeVec(blended),
                exemplars: [],
                cleanClips: [],
                weight: totalWeight,
                cueCount: groupNodes.length,
                firstUnitIdx,
                acoustics: acc,
                neuralGenderSum: 0,
                neuralGenderWeight: 0,
                neuralGenderCalls: 0,
                tempoCpsSum: 0,
                tempoWeight: 0,
                tempoScale: 1.0
            };
            // Seed exemplars longest-first for maximum vocal stability
            const sorted = groupNodes.slice().sort((a, b) => b.weight - a.weight);
            for (let i = 0; i < sorted.length; i++) {
                this.addExemplar(spk, sorted[i].emb);
                this.recordCleanClip(spk, sorted[i].item);
                LookaheadSpeakerClusterer.observeSpeakerTempo(spk, sorted[i].item);
            }
            return spk;
        }

        /**
         * Resolves a batch of lookahead cues ({ unitIdx, startSec, endSec, dur, cleanSec, isClean,
         * f0Hz, f0P25, f0Quantiles, sub165, vtlHz, f4Hz, voicedFrames, framesT, emb, genderLogit })
         * using AHC + multi-exemplar speaker matching and caches stable per-unit voice assignments.
         */
        processWindow(items) {
            if (!items || items.length === 0) return [];
            this.windowCount += 1;

            // Step 1: Pre-normalize embeddings and remember recent embeddings for retroactive updates
            for (let i = 0; i < items.length; i++) {
                const it = items[i];
                if (it.emb) {
                    it.normEmb = LookaheadSpeakerClusterer.normalizeVec(it.emb);
                    this.recentUnitEmbs.set(it.unitIdx, { normEmb: it.normEmb, framesT: it.framesT || 0 });
                    if (this.recentUnitEmbs.size > 120) {
                        const firstKey = this.recentUnitEmbs.keys().next().value;
                        this.recentUnitEmbs.delete(firstKey);
                    }
                }
            }

            // Step 2: Select clean utterances suitable for speaker discovery/adaptation
            const rich = items.filter((it) => {
                if (!it.normEmb || it.framesT < 68 || it.dur < 0.85) return false;
                if (it.isClean === false && (Number(it.cleanSec) || 0) < 0.65) return false;
                return true;
            });

            const newlyConfirmed = [];
            const touchedExisting = new Set();

            // Match rich utterances against existing confirmed speakers; collect unmatched into pendingNodes for AHC
            for (let i = 0; i < rich.length; i++) {
                const it = rich[i];
                const emb = it.normEmb;
                if (this.speakers.length > 0) {
                    const { bestCluster, bestSim } = LookaheadSpeakerClusterer.bestMatch(this.speakers, emb);
                    if (bestCluster && bestSim >= this.sameThresh) {
                        if (bestSim >= this.centroidUpdateThresh) {
                            const lr = Math.min(0.18, it.framesT / (bestCluster.weight + it.framesT));
                            const nextCen = new Float32Array(emb.length);
                            for (let d = 0; d < emb.length; d++) {
                                nextCen[d] = bestCluster.centroid[d] * (1 - lr) + emb[d] * lr;
                            }
                            bestCluster.centroid = LookaheadSpeakerClusterer.normalizeVec(nextCen);
                            this.addExemplar(bestCluster, emb);
                        }
                        bestCluster.weight += it.framesT;
                        bestCluster.cueCount += 1;
                        if (it.unitIdx < bestCluster.firstUnitIdx) bestCluster.firstUnitIdx = it.unitIdx;
                        LookaheadSpeakerClusterer.addCueAcoustics(bestCluster.acoustics, it);
                        LookaheadSpeakerClusterer.observeSpeakerTempo(bestCluster, it);
                        this.recordCleanClip(bestCluster, it);
                        if (Number.isFinite(it.genderLogit)) {
                            const gw = clamp(Number(it.genderDurSec || it.cleanSec) || it.dur || 1.5, 0.5, 4.0);
                            bestCluster.neuralGenderSum += it.genderLogit * gw;
                            bestCluster.neuralGenderWeight += gw;
                            bestCluster.neuralGenderCalls += 1;
                        }
                        touchedExisting.add(bestCluster);
                        continue;
                    }
                    if (bestSim >= this.spawnThresh || this.speakers.length >= 10) {
                        continue;
                    }
                }
                this.pendingNodes.push({ emb, weight: it.framesT, item: it });
            }

            // Cap pendingNodes to prevent unbounded O(N^3) growth over long videos
            while (this.pendingNodes.length > 36) {
                this.pendingNodes.shift();
            }

            // Run Average-Linkage AHC over all pendingNodes to discover 1..N distinct speakers simultaneously!
            if (this.pendingNodes.length > 0 && this.speakers.length < 10) {
                const groups = LookaheadSpeakerClusterer.runAhc(this.pendingNodes, this.ahcMergeThresh);
                const survivors = [];
                const totalExisting = this.speakers.length;

                for (let gIdx = 0; gIdx < groups.length; gIdx++) {
                    const idxs = groups[gIdx];
                    const gNodes = idxs.map((idx) => this.pendingNodes[idx]);
                    let totalW = 0;
                    let maxCleanSec = 0;
                    for (let k = 0; k < gNodes.length; k++) {
                        totalW += gNodes[k].weight;
                        const cs = Number(gNodes[k].item.cleanSec) || Number(gNodes[k].item.dur) || 0;
                        if (cs > maxCleanSec) maxCleanSec = cs;
                    }

                    const cand = this.buildSpeakerFromNodes(gNodes);
                    const verify = LookaheadSpeakerClusterer.bestMatch(this.speakers, cand.centroid);

                    const confirmMulti = (totalExisting === 0)
                        ? (gNodes.length >= 2 && totalW >= 155)
                        : ((gNodes.length >= 2 && totalW >= 185) || (gNodes.length >= 3 && totalW >= 165));
                    // Allow a long, clean, completely distinct guest monologue (>=1.95s clean, sim < 0.20) to confirm cleanly
                    const confirmLongSolo = (totalExisting > 0 && gNodes.length === 1 && totalW >= 185 && maxCleanSec >= 1.95 && verify.bestSim < 0.20);

                    if (confirmMulti || confirmLongSolo) {
                        if (!verify.bestCluster || verify.bestSim < this.spawnThresh + 0.03) {
                            for (let k = 0; k < gNodes.length; k++) {
                                if (Number.isFinite(gNodes[k].item.genderLogit)) {
                                    const gw = clamp(Number(gNodes[k].item.genderDurSec || gNodes[k].item.cleanSec) || gNodes[k].item.dur || 1.5, 0.5, 4.0);
                                    cand.neuralGenderSum += gNodes[k].item.genderLogit * gw;
                                    cand.neuralGenderWeight += gw;
                                    cand.neuralGenderCalls += 1;
                                }
                            }
                            newlyConfirmed.push(cand);
                        } else {
                            LookaheadSpeakerClusterer.mergeAcoustics(verify.bestCluster.acoustics, cand.acoustics);
                            verify.bestCluster.tempoCpsSum = (verify.bestCluster.tempoCpsSum || 0) + (cand.tempoCpsSum || 0);
                            verify.bestCluster.tempoWeight = (verify.bestCluster.tempoWeight || 0) + (cand.tempoWeight || 0);
                            verify.bestCluster.weight += cand.weight;
                            verify.bestCluster.cueCount += cand.cueCount;
                            for (let k = 0; k < gNodes.length; k++) {
                                this.recordCleanClip(verify.bestCluster, gNodes[k].item);
                            }
                            touchedExisting.add(verify.bestCluster);
                        }
                    } else {
                        for (let k = 0; k < gNodes.length; k++) survivors.push(gNodes[k]);
                    }
                }
                this.pendingNodes = survivors;
            }

            // Fallback: if no confirmed speaker exists at all yet, promote strongest clean pending utterance
            if (this.speakers.length === 0 && newlyConfirmed.length === 0 && this.pendingNodes.length > 0) {
                let bestIdx = 0;
                for (let k = 1; k < this.pendingNodes.length; k++) {
                    if (this.pendingNodes[k].weight > this.pendingNodes[bestIdx].weight) bestIdx = k;
                }
                if (this.pendingNodes[bestIdx].weight >= 75) {
                    const nd = this.pendingNodes.splice(bestIdx, 1)[0];
                    const cand = this.buildSpeakerFromNodes([nd]);
                    if (Number.isFinite(nd.item.genderLogit)) {
                        const gw = clamp(Number(nd.item.genderDurSec || nd.item.cleanSec) || nd.item.dur || 1.5, 0.5, 4.0);
                        cand.neuralGenderSum += nd.item.genderLogit * gw;
                        cand.neuralGenderWeight += gw;
                        cand.neuralGenderCalls = 1;
                    }
                    newlyConfirmed.push(cand);
                }
            }

            // Feed clean acoustics from shorter utterances matching confirmed/new clusters strongly
            const allActive = newlyConfirmed.length > 0 ? this.speakers.concat(newlyConfirmed) : this.speakers;
            if (allActive.length > 0) {
                for (let i = 0; i < items.length; i++) {
                    const it = items[i];
                    if (!it.normEmb || it.isClean === false || (it.framesT >= 68 && it.dur >= 0.85)) continue;
                    if (it.framesT < 30) continue;
                    const m = LookaheadSpeakerClusterer.bestMatch(allActive, it.normEmb);
                    if (m.bestCluster && m.bestSim >= 0.48) {
                        LookaheadSpeakerClusterer.addCueAcoustics(m.bestCluster.acoustics, it);
                        if (m.bestCluster.uid) touchedExisting.add(m.bestCluster);
                    }
                }
            }

            // Finalize newly confirmed speakers in chronological first-appearance order -> Top-5 slots 1->2->3..
            const changedSpeakers = [];
            newlyConfirmed.sort((a, b) => a.firstUnitIdx - b.firstUnitIdx);
            for (let i = 0; i < newlyConfirmed.length; i++) {
                const spk = newlyConfirmed[i];
                const ev = LookaheadSpeakerClusterer.scoreClusterGender(spk);
                if (this.genderMode === 'male' || this.genderMode === 'female') {
                    spk.gender = this.genderMode;
                    spk.genderLocked = true;
                } else {
                    // Before neural ECAPA-TDNN arrives, require stronger acoustic female score (>=0.28)
                    // so thin-voiced men never flash female before neural confirms them.
                    const initThresh = ev.hasNeural ? 0.04 : 0.28;
                    spk.gender = ev.hasEvidence ? (ev.score >= initThresh ? 'female' : 'male') : this.curGender;
                }
                const slot = this.allocateFreeSlot(spk.gender);
                if (!slot) continue;
                spk.uid = this.nextUid++;
                spk.id = slot;
                if (this.genderMode === 'auto' && ev.hasNeural && spk.neuralGenderWeight >= 2.2 && Math.abs(ev.score) >= 0.48) {
                    spk.genderLocked = true;
                }
                this.speakers.push(spk);
                changedSpeakers.push(spk);
            }

            for (const spk of touchedExisting) {
                if (this.reconcileSpeakerGender(spk, false)) {
                    changedSpeakers.push(spk);
                }
            }

            if (changedSpeakers.length > 0) {
                this.refreshCachedUnitAssignments(changedSpeakers);
            }
            this.recomputeSpeakerTempos();

            // Step 2.5: Update contamination-guarded AI speaker anchor memory from clean acoustic embeddings
            if (this.aiAnchorMemory) {
                for (let i = 0; i < items.length; i++) {
                    const it = items[i];
                    if (!it.aiSpeakerTag || !it.normEmb || (it.framesT || 0) < 45 || it.isClean === false) continue;
                    const m = this.speakers.length > 0
                        ? LookaheadSpeakerClusterer.bestMatch(this.speakers, it.normEmb)
                        : { bestCluster: null, bestSim: 0 };
                    this.aiAnchorMemory.observeAcoustic(
                        it.aiSpeakerTag,
                        it.normEmb,
                        it.framesT || 60,
                        m.bestCluster ? m.bestCluster.uid : 0,
                        m.bestSim || 0,
                        it.unitIdx
                    );
                }
                if (this.speakers.length > 0) {
                    this.aiAnchorMemory.bindConfirmedClusters(this.speakers);
                    // Re-evaluate cluster gender using accumulated AI gender votes (even on thin-voiced men)
                    if (this.genderMode === 'auto') {
                        const priorFlipped = [];
                        for (let sIdx = 0; sIdx < this.speakers.length; sIdx++) {
                            const spk = this.speakers[sIdx];
                            const prior = this.aiAnchorMemory.getSoftGenderPriorForCluster(spk.uid);
                            if (!prior || prior.confidence < 0.66 || prior.gender === spk.gender) continue;
                            const ev = LookaheadSpeakerClusterer.scoreClusterGender(spk);
                            // Allow strong AI consensus to correct borderline thin-voiced ECAPA scores (|ev.score| < 0.72)
                            const isBorderline = !ev.hasEvidence || Math.abs(ev.score) < 0.72;
                            if (isBorderline) {
                                const wasLocked = spk.genderLocked;
                                spk.genderLocked = false;
                                if (this.reconcileSpeakerGender(spk, ev.hasNeural)) {
                                    priorFlipped.push(spk);
                                } else {
                                    spk.genderLocked = wasLocked;
                                }
                            }
                        }
                        if (priorFlipped.length > 0) {
                            this.refreshCachedUnitAssignments(priorFlipped);
                        }
                    }
                }
            }

            // Step 3: Assign every unit cleanly 1-to-1 to confirmed speaker clusters (Hybrid Acoustic + AI Anchor)
            const hasAiMemory = Boolean(this.aiAnchorMemory && this.aiAnchorMemory.anchors.size > 0);
            const results = [];
            for (let i = 0; i < items.length; i++) {
                const it = items[i];
                const forcedGender = (this.genderMode === 'male' || this.genderMode === 'female') ? this.genderMode : null;
                const singleAcc = LookaheadSpeakerClusterer.createAcoustics();
                if (!forcedGender) LookaheadSpeakerClusterer.addCueAcoustics(singleAcc, it);
                const cueEv = forcedGender ? { score: 0, hasEvidence: false } : LookaheadSpeakerClusterer.scoreGenderFromAcoustics(singleAcc);
                const cueNeural = (!forcedGender && Number.isFinite(it.genderLogit)) ? clamp((it.genderLogit - 1.15) / 2.2, -1.5, 1.5) : null;
                const cueScore = cueNeural !== null
                    ? (cueEv.hasEvidence ? (0.75 * cueNeural + 0.25 * cueEv.score) : cueNeural)
                    : cueEv.score;
                const cueHasEv = cueNeural !== null || cueEv.hasEvidence;

                let voiceId = this.lastVoiceId || this.getOrderedSlots(forcedGender || this.curGender)[0];
                let gender = forcedGender || this.curGender;
                let sim = 0;
                let speakerUid = 0;
                let assignmentSource = 'lookahead';

                if (this.speakers.length > 0 && it.normEmb) {
                    const useHybrid = Boolean(hasAiMemory || it.aiSpeakerTag);
                    let best;
                    if (useHybrid && this.aiAnchorMemory) {
                        const resolved = this.aiAnchorMemory.resolveClusterAssignment(
                            it.aiSpeakerTag || '',
                            this.speakers,
                            it.normEmb,
                            {
                                dur: it.dur,
                                isClean: it.isClean,
                                forcedGender,
                                scoreSpeakerFn: LookaheadSpeakerClusterer.speakerSim
                            }
                        );
                        best = resolved.cluster;
                        sim = resolved.sim;
                        if (resolved.usedAiHint) assignmentSource = `hybrid:${resolved.reason}`;
                    } else {
                        const m = LookaheadSpeakerClusterer.bestMatch(this.speakers, it.normEmb);
                        best = m.bestCluster;
                        sim = m.bestSim;
                    }

                    // In auto mode, guard against forcing an isolated opposite-gender utterance onto a mismatched cluster
                    const cueGender = forcedGender || (cueHasEv ? (cueScore >= (cueNeural !== null ? 0.14 : 0.28) ? 'female' : 'male') : best.gender);
                    const simLimit = cueNeural !== null ? 0.28 : 0.16;
                    const scoreFloor = cueNeural !== null ? 0.52 : 0.62;
                    const strongOppositeCue = !forcedGender
                        && sim < simLimit
                        && cueHasEv
                        && Math.abs(cueScore) >= scoreFloor
                        && cueGender !== best.gender
                        && (cueNeural !== null || (Number(it.voicedFrames) || 0) >= 14);
                    if (strongOppositeCue) {
                        const sameGenMatch = LookaheadSpeakerClusterer.bestMatch(this.speakers, it.normEmb, cueGender);
                        if (sameGenMatch.bestCluster && sameGenMatch.bestSim >= 0.20) {
                            voiceId = sameGenMatch.bestCluster.id;
                            gender = sameGenMatch.bestCluster.gender;
                            sim = sameGenMatch.bestSim;
                            speakerUid = sameGenMatch.bestCluster.uid;
                        } else {
                            gender = cueGender;
                            voiceId = this.getOrderedSlots(cueGender)[0];
                        }
                    } else {
                        voiceId = best.id;
                        gender = forcedGender || best.gender;
                        speakerUid = best.uid;
                    }
                } else if (this.speakers.length > 0 && !it.normEmb && hasAiMemory && it.aiSpeakerTag) {
                    const resolved = this.aiAnchorMemory.resolveClusterAssignment(
                        it.aiSpeakerTag,
                        this.speakers,
                        null,
                        { dur: it.dur, isClean: it.isClean, forcedGender }
                    );
                    if (resolved.cluster) {
                        voiceId = resolved.cluster.id;
                        gender = forcedGender || resolved.cluster.gender;
                        speakerUid = resolved.cluster.uid;
                        assignmentSource = `hybrid:${resolved.reason}`;
                    } else {
                        voiceId = this.lastVoiceId || this.speakers[0].id;
                        gender = forcedGender || (FEMALE_SLOTS.includes(voiceId) ? 'female' : 'male');
                    }
                } else if (this.speakers.length === 0) {
                    if (!forcedGender && cueHasEv && (cueNeural !== null ? Math.abs(cueScore) >= 0.18 : Math.abs(cueScore) >= 0.30)) {
                        gender = cueScore >= (cueNeural !== null ? 0.14 : 0.30) ? 'female' : 'male';
                    } else if (!forcedGender && it.aiSpeakerTag && root && root.FixYtSubAiSpeakerHints) {
                        const tagGen = root.FixYtSubAiSpeakerHints.parseTagGender(it.aiSpeakerTag);
                        if (tagGen) gender = tagGen;
                    }
                    voiceId = this.getOrderedSlots(gender)[0];
                } else {
                    voiceId = this.lastVoiceId || this.speakers[0].id;
                    gender = forcedGender || (FEMALE_SLOTS.includes(voiceId) ? 'female' : 'male');
                }

                this.curGender = gender;
                this.lastVoiceId = voiceId;
                const tempoScale = speakerUid ? this.getSpeakerTempoScale(speakerUid) : 1.0;
                const assignment = { unitIdx: it.unitIdx, voiceId, gender, sim, speakerUid, tempoScale, source: assignmentSource };
                this.assignedByUnit.set(it.unitIdx, assignment);
                results.push(assignment);
            }
            return results;
        }
    }

    const api = {
        MALE_SLOTS,
        FEMALE_SLOTS,
        analyzeSpectrumBands,
        AcousticVoiceAnalyzer,
        SpeakerVoiceTracker,
        resampleAudioBufferTo16kMono,
        computeCueYINPitch16k,
        computeFbank80FromPcm16k,
        compactSpeechForGender,
        extractCleanCueFromPyannote,
        MseAudioTimeline,
        LookaheadSpeakerClusterer
    };

    root.FixYtSubSpeakerDetector = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
