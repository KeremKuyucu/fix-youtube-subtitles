(function (root) {
    'use strict';

    /**
     * Pure-JS Turkish text preprocessor, safe Supertonic 3 duration fitting,
     * pitch-preserving WSOLA time-scale compression, seeded Gaussian noise sampler,
     * and silence-trimming PCM helpers for Supertonic 3 (Alex / M1).
     */
    const ONES_TR = ['', 'bir', 'iki', 'üç', 'dört', 'beş', 'altı', 'yedi', 'sekiz', 'dokuz'];
    const TENS_TR = ['', 'on', 'yirmi', 'otuz', 'kırk', 'elli', 'altmış', 'yetmiş', 'seksen', 'doksan'];
    const ORDINALS_TR = {
        1: 'birinci',
        2: 'ikinci',
        3: 'üçüncü',
        4: 'dördüncü',
        5: 'beşinci',
        6: 'altıncı',
        7: 'yedinci',
        8: 'sekizinci',
        9: 'dokuzuncu',
        10: 'onuncu'
    };

    const AVAILABLE_LANGS = new Set([
        'en', 'ko', 'ja', 'ar', 'bg', 'cs', 'da', 'de', 'el', 'es',
        'et', 'fi', 'fr', 'hi', 'hr', 'hu', 'id', 'it', 'lt', 'lv',
        'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sv', 'tr', 'uk', 'vi'
    ]);

    // Supertonic 3 demo default speed 1.05 -> durationFactor = 1 / 1.10 ~= 0.909.
    // Never compress flow-matching factor below 0.78 (0.86 for short utterances) because
    // Supertonic reserves ~650-900ms of internal lead/trail padding and drops words if over-squeezed.
    const BASE_DURATION_FACTOR = 1 / 1.1;
    const MIN_DURATION_FACTOR = 0.78;
    const MIN_SHORT_DURATION_FACTOR = 0.86;
    const MAX_WSOLA_SPEED = 1.38;
    const MAX_CHUNK_CHARS = 220;

    function turkishIntToWords(n) {
        if (!Number.isFinite(n) || n < 0) return '';
        const intVal = Math.floor(n);
        if (intVal === 0) return 'sıfır';
        if (intVal >= 1000000) return String(intVal);

        const parts = [];
        const thousands = Math.floor(intVal / 1000);
        const rem = intVal % 1000;

        if (thousands > 0) {
            if (thousands === 1) parts.push('bin');
            else parts.push(turkishIntToWords(thousands), 'bin');
        }

        const hundreds = Math.floor(rem / 100);
        const tensUnit = rem % 100;
        if (hundreds > 0) {
            parts.push(hundreds === 1 ? 'yüz' : `${ONES_TR[hundreds]} yüz`);
        }
        const tens = Math.floor(tensUnit / 10);
        const ones = tensUnit % 10;
        if (tens > 0) parts.push(TENS_TR[tens]);
        if (ones > 0) parts.push(ONES_TR[ones]);

        return parts.join(' ').trim();
    }

    function expandTurkishNumbers(text) {
        return String(text || '')
            .replace(/%\s*(\d{1,6})/g, (_, d) => `yüzde ${turkishIntToWords(Number(d))}`)
            .replace(/(\d{1,6})\s*%/g, (_, d) => `yüzde ${turkishIntToWords(Number(d))}`)
            .replace(/\b(\d{1,2}):(\d{2})\b/g, (_, h, m) => {
                const mNum = Number(m);
                if (mNum === 0) return turkishIntToWords(Number(h));
                if (mNum < 10) return `${turkishIntToWords(Number(h))} sıfır ${turkishIntToWords(mNum)}`;
                return `${turkishIntToWords(Number(h))} ${turkishIntToWords(mNum)}`;
            })
            .replace(/\b(\d{1,3})\.(\d{3})\b/g, (_, a, b) => turkishIntToWords(Number(`${a}${b}`)))
            .replace(/\b(\d{1,4}),(\d{1,2})\b/g, (_, a, b) => `${turkishIntToWords(Number(a))} virgül ${turkishIntToWords(Number(b))}`)
            .replace(/\b([1-9]|10)\.(?=\s+[a-zçğıöşü])/gi, (_, d) => ORDINALS_TR[Number(d)] || turkishIntToWords(Number(d)))
            .replace(/\b\d{1,6}\b/g, (d) => turkishIntToWords(Number(d)));
    }

    function preprocessSupertonicText(rawText, lang = 'tr', keepContinuation = false) {
        let text = String(rawText || '')
            .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069♪♫]+/g, ' ');

        if (lang === 'tr') {
            text = expandTurkishNumbers(text);
        }

        text = text.normalize('NFKD');
        text = text.replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F77F}\u{1F780}-\u{1F7FF}\u{1F800}-\u{1F8FF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F1E6}-\u{1F1FF}]+/gu, '');

        const replacements = {
            '–': '-',
            '‑': '-',
            '—': '-',
            '_': ' ',
            '\u201C': '"',
            '\u201D': '"',
            '\u2018': "'",
            '\u2019': "'",
            '´': "'",
            '`': "'",
            '[': ' ',
            ']': ' ',
            '|': ' ',
            '/': ' ',
            '#': ' ',
            '→': ' ',
            '←': ' '
        };
        for (const [k, v] of Object.entries(replacements)) {
            text = text.replaceAll(k, v);
        }

        text = text.replace(/[♥☆♡©\\]/g, '');
        text = text.replace(/@/g, ' ').replace(/ ,/g, ',').replace(/ \./g, '.').replace(/ !/g, '!').replace(/ \?/g, '?').replace(/ ;/g, ';').replace(/ :/g, ':').replace(/ '/g, "'");
        text = text.replace(/\s+/g, ' ').trim();

        if (!text) return '';
        if (!/[.!?;:,'"')\]}…。」』】〉》›»]$/.test(text)) {
            text += keepContinuation ? ',' : '.';
        }

        const safeLang = AVAILABLE_LANGS.has(lang) ? lang : 'tr';
        return `<${safeLang}>${text}</${safeLang}>`;
    }

    function encodeSupertonicInputs(rawText, indexer, lang = 'tr', keepContinuation = false) {
        const processedText = preprocessSupertonicText(rawText, lang, keepContinuation);
        if (!processedText) {
            return { ids: new BigInt64Array(0), mask: new Float32Array(0), length: 0, processedText: '', unsupportedChars: [] };
        }
        const len = processedText.length;
        const ids = new BigInt64Array(len);
        const mask = new Float32Array(len);
        const unsupportedChars = [];
        for (let i = 0; i < len; i += 1) {
            mask[i] = 1.0;
            const cp = processedText.charCodeAt(i);
            const idx = indexer[cp];
            if (idx === undefined || idx === null || idx === -1) {
                unsupportedChars.push(processedText[i]);
                ids[i] = 0n;
            } else {
                ids[i] = BigInt(idx);
            }
        }
        return { ids, mask, length: len, processedText, unsupportedChars };
    }

    function chunkSupertonicText(text, maxLen = MAX_CHUNK_CHARS) {
        const clean = String(text || '').replace(/\s+/g, ' ').trim();
        if (!clean) return [];
        if (clean.length <= maxLen) return [clean];

        const sentences = clean.split(/(?<=[.!?…])\s+/);
        const chunks = [];
        let current = '';

        for (const sent of sentences) {
            if (!sent) continue;
            if (sent.length > maxLen) {
                if (current) {
                    chunks.push(current.trim());
                    current = '';
                }
                let rest = sent;
                while (rest.length > maxLen) {
                    let cut = rest.lastIndexOf(' ', maxLen);
                    if (cut < Math.floor(maxLen * 0.4)) cut = maxLen;
                    chunks.push(rest.slice(0, cut).trim());
                    rest = rest.slice(cut).trim();
                }
                if (rest) current = rest;
            } else if ((current ? current.length + 1 : 0) + sent.length <= maxLen) {
                current += (current ? ' ' : '') + sent;
            } else {
                if (current) chunks.push(current.trim());
                current = sent;
            }
        }
        if (current) chunks.push(current.trim());
        return chunks;
    }

    /**
     * Computes a safe Supertonic duration factor. Accounts for ~0.65s of fixed internal
     * lead/trail padding inside Supertonic outputs so short utterances ("Geliyorum", "Evet")
     * keep full intelligibility, delegating fine window fitting to post-trim WSOLA.
     */
    function computeSupertonicDurationFactor(rawDurSec, targetWindowSec, pauseSec = 0) {
        if (!Number.isFinite(rawDurSec) || rawDurSec <= 0) return BASE_DURATION_FACTOR;
        if (!Number.isFinite(targetWindowSec) || targetWindowSec <= 0) return BASE_DURATION_FACTOR;

        const minSafe = rawDurSec < 1.85 ? MIN_SHORT_DURATION_FACTOR : MIN_DURATION_FACTOR;
        const estPaddingSec = Math.min(rawDurSec * 0.48, 0.65);
        const estSpeechAtBase = Math.max(0.25, rawDurSec * BASE_DURATION_FACTOR - estPaddingSec);
        const usableTarget = Math.max(0.35, targetWindowSec - pauseSec - 0.04);

        if (estSpeechAtBase <= usableTarget) {
            return BASE_DURATION_FACTOR;
        }
        // Only gently tighten flow factor, leaving excess trim-fit to pitch-preserving WSOLA
        const desiredWithPad = usableTarget + estPaddingSec;
        return Math.max(minSafe, Math.min(BASE_DURATION_FACTOR, desiredWithPad / rawDurSec));
    }

    function sampleSupertonicLatent(durationSec, cfgs, seed = 1) {
        const sr = cfgs.ae.sample_rate;
        const chunkSize = cfgs.ae.base_chunk_size * cfgs.ttl.chunk_compress_factor;
        const wavLen = Math.max(chunkSize, Math.floor(durationSec * sr));
        const latentLen = Math.max(1, Math.floor((wavLen + chunkSize - 1) / chunkSize));
        const latentDim = cfgs.ttl.latent_dim * cfgs.ttl.chunk_compress_factor;
        const total = latentDim * latentLen;
        const latentBuffer = new Float32Array(total);
        const latentMask = new Float32Array(latentLen).fill(1.0);

        let s = (seed >>> 0) || 1;
        const rand = () => {
            s = (s + 0x6d2b79f5) | 0;
            let t = Math.imul(s ^ (s >>> 15), 1 | s);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };

        for (let i = 0; i < total; i += 2) {
            const u1 = Math.max(1e-7, rand());
            const u2 = rand();
            const mag = Math.sqrt(-2.0 * Math.log(u1));
            latentBuffer[i] = mag * Math.cos(2.0 * Math.PI * u2);
            if (i + 1 < total) {
                latentBuffer[i + 1] = mag * Math.sin(2.0 * Math.PI * u2);
            }
        }

        return { latentBuffer, latentMask, latentDim, latentLen };
    }

    function trimAndFadePcm(pcm, sampleRate) {
        if (!pcm || pcm.length === 0) return pcm;
        const threshold = 0.005;
        let first = 0;
        while (first < pcm.length && Math.abs(pcm[first]) < threshold) first += 1;
        if (first >= pcm.length) return pcm;
        let last = pcm.length - 1;
        while (last > first && Math.abs(pcm[last]) < threshold) last -= 1;

        const leadPad = Math.round(sampleRate * 0.004);
        const trailPad = Math.round(sampleRate * 0.008);
        const start = Math.max(0, first - leadPad);
        const end = Math.min(pcm.length, last + 1 + trailPad);
        const out = pcm.slice(start, end);

        const fadeIn = Math.min(Math.round(sampleRate * 0.004), Math.floor(out.length / 4));
        for (let i = 0; i < fadeIn; i += 1) {
            out[i] *= 0.5 * (1 - Math.cos((Math.PI * i) / fadeIn));
        }
        const fadeOut = Math.min(Math.round(sampleRate * 0.010), Math.floor(out.length / 4));
        for (let i = 0; i < fadeOut; i += 1) {
            out[out.length - 1 - i] *= 0.5 * (1 - Math.cos((Math.PI * i) / fadeOut));
        }
        return out;
    }

    /**
     * Pure-JS Waveform Similarity Overlap-Add (WSOLA) time-scale compression.
     * Speeds up already-trimmed speech cleanly up to 1.38x with zero pitch shift.
     */
    function timeScalePcmWsola(pcm, sampleRate, speed) {
        if (!pcm || pcm.length === 0 || !Number.isFinite(speed) || speed <= 1.03) {
            return pcm;
        }
        const safeSpeed = Math.min(MAX_WSOLA_SPEED, speed);
        const winLen = Math.round(sampleRate * 0.032);
        const ovLen = Math.round(sampleRate * 0.010);
        const synHop = winLen - ovLen;
        const searchHalf = Math.round(sampleRate * 0.006);

        if (pcm.length <= winLen * 2) return pcm;

        const outLen = Math.max(winLen, Math.round(pcm.length / safeSpeed));
        const out = new Float32Array(outLen + winLen);

        const fadeIn = new Float32Array(ovLen);
        const fadeOut = new Float32Array(ovLen);
        for (let i = 0; i < ovLen; i += 1) {
            const w = 0.5 * (1 - Math.cos((Math.PI * i) / ovLen));
            fadeIn[i] = w;
            fadeOut[i] = 1 - w;
        }

        out.set(pcm.subarray(0, winLen), 0);
        let outPos = synHop;
        let inPosFloat = synHop * safeSpeed;

        while (outPos + winLen < out.length && Math.round(inPosFloat) + winLen < pcm.length) {
            const nominal = Math.round(inPosFloat);
            const lo = Math.max(0, nominal - searchHalf);
            const hi = Math.min(pcm.length - winLen, nominal + searchHalf);

            let bestOffset = nominal;
            let bestScore = -1e18;
            for (let cand = lo; cand <= hi; cand += 4) {
                let dot = 0;
                let norm = 1e-6;
                for (let k = 0; k < ovLen; k += 4) {
                    const a = out[outPos + k];
                    const b = pcm[cand + k];
                    dot += a * b;
                    norm += b * b;
                }
                const score = dot / Math.sqrt(norm);
                if (score > bestScore) {
                    bestScore = score;
                    bestOffset = cand;
                }
            }

            for (let k = 0; k < ovLen; k += 1) {
                out[outPos + k] = out[outPos + k] * fadeOut[k] + pcm[bestOffset + k] * fadeIn[k];
            }
            out.set(pcm.subarray(bestOffset + ovLen, bestOffset + winLen), outPos + ovLen);

            outPos += synHop;
            inPosFloat += synHop * safeSpeed;
        }

        const actualLen = Math.min(out.length, outPos + ovLen);
        const result = out.slice(0, actualLen);
        const tailFade = Math.min(ovLen, Math.floor(result.length / 4));
        for (let i = 0; i < tailFade; i += 1) {
            result[result.length - 1 - i] *= 0.5 * (1 - Math.cos((Math.PI * i) / tailFade));
        }
        return result;
    }

    const api = {
        BASE_DURATION_FACTOR,
        MIN_DURATION_FACTOR,
        MIN_SHORT_DURATION_FACTOR,
        MAX_WSOLA_SPEED,
        turkishIntToWords,
        expandTurkishNumbers,
        preprocessSupertonicText,
        encodeSupertonicInputs,
        chunkSupertonicText,
        computeSupertonicDurationFactor,
        sampleSupertonicLatent,
        trimAndFadePcm,
        timeScalePcmWsola
    };

    root.FixYtSubSupertonicFrontend = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
