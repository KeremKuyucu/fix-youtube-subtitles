(function (root) {
    'use strict';

    const LIVE_MODEL_NAME = 'gemini-4-live';
    const LIVE_MODEL_NAME_4 = 'gemini-4-live';
    const LIVE_MODEL_NAME_38 = 'gemini-4-live';
    const LIVE_MODEL_NAME_35 = 'gemini-4-live';
    const LIVE_WS_ENDPOINT = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
    const LIVE_INPUT_SAMPLE_RATE = 16000;
    const DEFAULT_OUTPUT_SAMPLE_RATE = 24000;
    const CHUNK_SAMPLES_16K = 1600; // 100ms audio per WS realtimeInput frame (API-optimal streaming granularity)
    const PACED_SEND_INTERVAL_MS = 45; // ~2.2x smooth realtime upload without choppy bursts
    const SILENCE_HEARTBEAT_INTERVAL_MS = 120; // ~1x trailing silence keeps server clock ticking smoothly
    const MAX_TRAILING_SILENCE_FRAMES = 96; // Up to ~11.5s trailing clock ticks for Turkish SOV verbs
    const LEADING_SILENCE_SAMPLES = 4000; // 250ms clean silence lead-in prevents VAD clipping first words
    const SILENT_OUTPUT_MS_DONE = 2600; // Consecutive output silence required after complete sentence
    const SILENT_OUTPUT_MS_EARLY_GUARD = 4200; // Longer silence guard if output looks incomplete or shorter than input
    const SILENT_OUTPUT_MS_GENERAL_FALLBACK = 6500; // Conversational Live models emit turnComplete/generationComplete; only fallback on extended silence
    const GENERAL_POST_SPEECH_DONE_MS = 1800; // Wall-clock grace after last active speech when no packets arrive post-audioStreamEnd
    const GENERAL_POST_SPEECH_INCOMPLETE_MS = 3200; // Longer wall-clock grace if general Live output looks incomplete or shorter than input
    const ACTIVE_SPEECH_PEAK_MIN = 0.0055; // Preserve soft Turkish consonants (s/ş/f/h) without treating as silence
    const COOLDOWN_MS = 65000;
    const TPM_WINDOW_MS = 61000;
    const TPM_SOFT_CAP = 16500; // Leave headroom under 20K TPM Live Translate limit
    const TPM_SOFT_CAP_38 = 56000; // Leave headroom under 65K TPM Gemini 3.8 Live limit
    const INACTIVITY_TIMEOUT_MS = 20000;
    const MAX_TURN_TIMEOUT_MS = 50000;

    function normalizeKeyList(rawKeys) {
        const out = [];
        const seen = new Set();
        const list = Array.isArray(rawKeys) ? rawKeys : [rawKeys];
        for (let i = 0; i < list.length; i += 1) {
            const k = String(list[i] || '').trim();
            if (!k || seen.has(k)) continue;
            seen.add(k);
            out.push(k);
            if (out.length >= 6) break; // Primary + up to 5 backup keys
        }
        return out;
    }

    /**
     * Masks an API key down to only its trailing 8 characters for safe per-request logging.
     */
    function formatApiKeyTail(apiKey) {
        const s = String(apiKey || '').trim();
        if (!s) return '(yok)';
        return `...${s.length <= 8 ? s : s.slice(-8)}`;
    }

    function bytesToBase64(u8) {
        const bytes = u8 instanceof Uint8Array ? u8 : new Uint8Array(u8 || 0);
        if (bytes.length === 0) return '';
        if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
            return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
        }
        const chunk = 0x4000;
        let bin = '';
        for (let i = 0; i < bytes.length; i += chunk) {
            const sub = bytes.subarray(i, Math.min(bytes.length, i + chunk));
            bin += String.fromCharCode.apply(null, sub);
        }
        return btoa(bin);
    }

    function base64ToBytes(b64) {
        const clean = String(b64 || '').trim();
        if (!clean) return new Uint8Array(0);
        if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
            return new Uint8Array(Buffer.from(clean, 'base64'));
        }
        const bin = atob(clean);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) {
            out[i] = bin.charCodeAt(i);
        }
        return out;
    }

    const HOST_IS_LITTLE_ENDIAN = (() => {
        try {
            const b = new ArrayBuffer(2);
            new DataView(b).setInt16(0, 256, true);
            return new Int16Array(b)[0] === 256;
        } catch (_e) {
            return true;
        }
    })();
    const SHARED_TEXT_DECODER = typeof TextDecoder === 'function' ? new TextDecoder() : null;
    const INV_32768 = 1 / 32768;

    /**
     * Converts Float32 mono audio [-1, 1] into little-endian 16-bit signed PCM bytes.
     */
    function float32ToInt16PcmBytes(float32) {
        if (!float32 || float32.length === 0) return new Uint8Array(0);
        const len = float32.length;
        const out = new Uint8Array(len * 2);
        if (HOST_IS_LITTLE_ENDIAN) {
            const i16 = new Int16Array(out.buffer);
            for (let i = 0; i < len; i += 1) {
                const v = float32[i] || 0;
                const clamped = v > 1 ? 1 : (v < -1 ? -1 : v);
                i16[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
            }
            return out;
        }
        const view = new DataView(out.buffer);
        for (let i = 0; i < len; i += 1) {
            const clamped = Math.max(-1, Math.min(1, float32[i] || 0));
            const s16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
            view.setInt16(i * 2, s16, true);
        }
        return out;
    }

    /**
     * Converts little-endian 16-bit signed PCM bytes into Float32 mono samples [-1, 1].
     */
    function int16PcmBytesToFloat32(bytes) {
        const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
        const samples = Math.floor(u8.length / 2);
        if (samples <= 0) return new Float32Array(0);
        const out = new Float32Array(samples);
        if (HOST_IS_LITTLE_ENDIAN && (u8.byteOffset & 1) === 0) {
            const i16 = new Int16Array(u8.buffer, u8.byteOffset, samples);
            for (let i = 0; i < samples; i += 1) {
                out[i] = i16[i] * INV_32768;
            }
            return out;
        }
        const view = new DataView(u8.buffer, u8.byteOffset, samples * 2);
        for (let i = 0; i < samples; i += 1) {
            out[i] = view.getInt16(i * 2, true) * INV_32768;
        }
        return out;
    }

    function parsePcmSampleRate(mimeType, fallbackRate = DEFAULT_OUTPUT_SAMPLE_RATE) {
        const m = /rate=(\d{4,6})/i.exec(String(mimeType || ''));
        return m ? Math.max(8000, Math.min(48000, Number(m[1]) || fallbackRate)) : fallbackRate;
    }

    function concatFloat32Chunks(chunks) {
        if (!Array.isArray(chunks) || chunks.length === 0) return new Float32Array(0);
        if (chunks.length === 1) return chunks[0];
        let total = 0;
        for (let i = 0; i < chunks.length; i += 1) {
            total += chunks[i].length;
        }
        const merged = new Float32Array(total);
        let off = 0;
        for (let i = 0; i < chunks.length; i += 1) {
            merged.set(chunks[i], off);
            off += chunks[i].length;
        }
        return merged;
    }

    /**
     * Conditions 16kHz input speech for Gemini Live VAD:
     * - Detects near-silent clips early so empty music/silence slices do not waste API quota.
     * - Applies gentle RMS lift on quiet audio and peak ceiling (0.88) to stop >1.0 clipping distortion.
     * - Adds 250ms digital silence lead-in + 12ms raised-cosine edge fades so first/last phonemes never clip.
     */
    function prepareInputPcmForLive(pcm16Float32, leadSilenceSamples = LEADING_SILENCE_SAMPLES, opts = {}) {
        if (!pcm16Float32 || pcm16Float32.length === 0) {
            return { pcm: new Float32Array(0), isSilent: true, inputRms: 0, inputPeak: 0 };
        }
        const sensitiveSpeech = Boolean(opts && opts.sensitiveSpeech);
        const guidedReferenceOnly = Boolean(opts && opts.guidedReferenceOnly);
        const len = pcm16Float32.length;
        // 1st-order ~80Hz high-pass filter strips low-end rumble/mic thumps before VAD and voice cloning
        const hp = new Float32Array(len);
        const hpAlpha = 0.969;
        let prevX = pcm16Float32[0] || 0;
        let prevY = 0;
        let peak = 0;
        let sumSq = 0;
        for (let i = 0; i < len; i += 1) {
            const x = pcm16Float32[i] || 0;
            const y = hpAlpha * (prevY + x - prevX);
            prevX = x;
            prevY = y;
            hp[i] = y;
            const a = y < 0 ? -y : y;
            if (a > peak) peak = a;
            sumSq += y * y;
        }
        const rms = Math.sqrt(sumSq / len);
        const minPeak = sensitiveSpeech ? 0.0015 : 0.004;
        const minRms = sensitiveSpeech ? 0.00035 : 0.001;
        if (peak < minPeak && rms < minRms) {
            return { pcm: new Float32Array(0), isSilent: true, inputRms: rms, inputPeak: peak };
        }

        let gain = 1.0;
        if (guidedReferenceOnly) {
            // In guided mode, exact words come from the script and PCM is emotion/intonation reference only:
            // keep reference at gentle -12 dBFS so loud English sibilants/crowd noise never slur Turkish diction.
            if (rms > 0.002 && rms < 0.035) {
                gain = Math.min(1.8, 0.04 / rms);
            }
            if (peak * gain > 0.25) {
                gain = 0.25 / peak;
            }
        } else if (sensitiveSpeech) {
            if (rms > 0.0005 && rms < 0.14) {
                gain = Math.min(5.5, 0.14 / rms);
            }
            // In sensitive mode, only hard-cap gain at 2.2x of peak ceiling so soft background speech
            // is still lifted even when a brief louder sound effect exists (soft-clipped below).
            if (peak * gain > 1.9) {
                gain = Math.max(1.0, 1.9 / peak);
            }
        } else {
            if (rms > 0.002 && rms < 0.09) {
                gain = Math.min(2.4, 0.11 / rms);
            }
            if (peak * gain > 0.88) {
                gain = 0.88 / peak;
            }
        }

        const lead = Math.max(0, Math.round(Number(leadSilenceSamples) || 0));
        const out = new Float32Array(lead + len);
        const fadeN = Math.min(Math.round(LIVE_INPUT_SAMPLE_RATE * 0.018), Math.floor(len / 5));
        for (let i = 0; i < len; i += 1) {
            let sample = hp[i] * gain;
            if (sensitiveSpeech && (sample > 0.72 || sample < -0.72)) {
                sample = 0.90 * Math.tanh(sample / 0.90);
            }
            if (fadeN > 0 && i < fadeN) {
                sample *= 0.5 * (1 - Math.cos((Math.PI * i) / fadeN));
            } else if (fadeN > 0 && i >= len - fadeN) {
                const rev = len - 1 - i;
                sample *= 0.5 * (1 - Math.cos((Math.PI * rev) / fadeN));
            }
            out[lead + i] = Math.max(-0.95, Math.min(0.95, sample));
        }
        return { pcm: out, isSilent: false, inputRms: rms, inputPeak: peak, gainApplied: gain };
    }

    const LIVE_STUDIO_VOICE_MAP = {
        auto_studio: '',
        clone: '',
        charon: 'Charon',
        aoede: 'Aoede'
    };

    const LIVE_LANG_NAMES = {
        tr: 'Turkish', en: 'English', de: 'German', es: 'Spanish', fr: 'French',
        it: 'Italian', pt: 'Portuguese', ru: 'Russian', ja: 'Japanese', ko: 'Korean',
        zh: 'Chinese', ar: 'Arabic', hi: 'Hindi', nl: 'Dutch', pl: 'Polish',
        uk: 'Ukrainian', sv: 'Swedish', id: 'Indonesian'
    };

    function normalizeLiveModelName(_rawModel) {
        return LIVE_MODEL_NAME_4;
    }

    function isGeneralLiveModelName(_rawModel) {
        return true;
    }

    function getLiveModelTpmSoftCap(_rawModel) {
        return TPM_SOFT_CAP_38;
    }

    function normalizeLiveVoiceName(rawModeOrName) {
        const s = String(rawModeOrName || '').trim();
        if (!s) return '';
        const lower = s.toLowerCase();
        if (Object.prototype.hasOwnProperty.call(LIVE_STUDIO_VOICE_MAP, lower)) {
            return LIVE_STUDIO_VOICE_MAP[lower];
        }
        if (/^[A-Za-z][A-Za-z0-9_-]{1,24}$/.test(s)) return s;
        return '';
    }

    function estimateLiveTurnTokens(inSec, outSec, isGeneralLive) {
        const safeIn = Math.max(0, Number(inSec) || 0);
        const safeOut = Math.max(0, Number(outSec) || 0);
        if (isGeneralLive) {
            return Math.max(340, Math.round(280 + safeIn * 36 + safeOut * 42));
        }
        return Math.max(250, Math.round(safeIn * 48 + safeOut * 48));
    }

    function buildLive38TranslationInstruction(shortLang, explicitLangName, explicitSourceLangName, sensitiveSpeech = false, opts = {}) {
        const langName = (explicitLangName && String(explicitLangName).trim())
            || LIVE_LANG_NAMES[shortLang]
            || shortLang
            || 'Turkish';
        const srcName = (explicitSourceLangName && String(explicitSourceLangName).trim()) || '';
        const prevText = (opts && typeof opts.prevCueText === 'string') ? opts.prevCueText.replace(/[\r\n]+/g, ' ').trim().slice(0, 140) : '';
        const cueHint = (opts && typeof opts.cueTextHint === 'string') ? opts.cueTextHint.replace(/[\r\n]+/g, ' ').trim().slice(0, 260) : '';
        const srcHint = srcName
            ? (cueHint
                ? ` Incoming audio is spoken ${srcName} dialogue (possibly mixed with film music or sound effects).`
                : ` Incoming audio is spoken ${srcName} dialogue (possibly mixed with film music or sound effects). Even in brief or fragmentary utterances without captions, interpret ambiguous sounds strictly as ${srcName} words—never mishear ${srcName} as another language (such as German, French, or Spanish) unless unmistakably spoken in that language.`)
            : ' Incoming audio is spoken dialogue (most commonly English unless unmistakably spoken in another language, possibly mixed with film music or sound effects). Even in brief utterances without captions, identify words strictly in the actual spoken language without drifting into unrelated languages.';
        const trNote = shortLang === 'tr'
            ? ' For Turkish, speak strictly standard modern Istanbul Turkish ONLY (NEVER Arabic, Persian, Hindi, or other unrelated languages), pronounce proper/sci-fi names naturally as spoken in Turkish (e.g. Jedi sounds like Ceday, Padawan like Padavan, Coruscant like Korusant, Sith like Sit, Darth Vader like Dart Veydır), and translate filmmaking/action terms accurately (e.g. "stunt" / "stunts" means "dublörlük / tehlikeli sahne / akrobasi", NEVER "dublaj").'
            : '';
        const silencePolicy = sensitiveSpeech
            ? 'Even if a voice is soft, whispered, distant, or speaking quietly in the background over music or ambient sound, carefully catch and translate any audible spoken words. Remain silent only when there is truly no spoken dialogue at all.'
            : 'If the audio contains only music, breathing, or sound effects with no clear spoken words, remain completely silent and produce no audio.';
        const prevLine = prevText
            ? ` Prior sentence context (DO NOT re-translate this — use it ONLY for pronoun/topic continuity): "${prevText}".`
            : '';
        const hintLine = cueHint
            ? ` Transcript hint for the incoming audio (translate ALL spoken words completely without shortening): "${cueHint}".`
            : '';
        const timingContextLine = (opts && Number.isFinite(Number(opts.segStartSec)) && Number.isFinite(Number(opts.segEndSec)) && Number(opts.segEndSec) > Number(opts.segStartSec))
            ? ` Aligned speech window: [${Number(opts.segStartSec).toFixed(2)}s-${Number(opts.segEndSec).toFixed(2)}s] (${Math.max(0.2, Number(opts.segEndSec) - Number(opts.segStartSec)).toFixed(2)}s).`
            : '';
        const speakerContextLine = (opts && typeof opts.speakerLabel === 'string' && opts.speakerLabel.trim())
            ? ` Active speaker: ${opts.speakerLabel.trim()}.`
            : '';
        return `You are a literal speech-to-speech translator, NEVER a chatbot or conversational assistant.${srcHint} Listen strictly to the spoken dialogue and IMMEDIATELY speak ONLY its COMPLETE, faithful, full ${langName} translation aloud from start to finish without summarizing, abbreviating, shortening, dropping any clause, or inventing extra sentences.${trNote} ${silencePolicy}${timingContextLine}${speakerContextLine}${prevLine}${hintLine} NEVER reply to or answer the speaker, NEVER give advice or add medical/safety/legal disclaimers, NEVER say filler acknowledgements like "Anladım", "Tamam", "Tabii", "Peki", "Evet", "Got it", or "Understood" unless explicitly literal in context (e.g. "got it" meaning "received/tattooed" -> translate the actual action meaning, NOT "Anladım"), NEVER add commentary, NEVER output formatting tags or emojis, NEVER repeat the source language.`;
    }

    function normalizeLiveScriptMode(raw) {
        if (raw === 'guided' || raw === 'text_only') return raw;
        return 'audio';
    }

    /**
     * Estimates active spoken duration [firstVoice..lastVoice] (in seconds) inside a 16kHz PCM slice
     * so live translation targets actual spoken tempo rather than padded silence margins.
     */
    function measureActiveSpeechSpanSec16k(pcm16Float32, sampleRate = LIVE_INPUT_SAMPLE_RATE) {
        if (!pcm16Float32 || pcm16Float32.length < sampleRate * 0.4) return 0;
        const hop = Math.max(1, Math.round(sampleRate * 0.02));
        const nFrames = Math.floor(pcm16Float32.length / hop);
        if (nFrames < 10) return 0;
        const rmsArr = new Float32Array(nFrames);
        const sorted = [];
        for (let f = 0; f < nFrames; f += 1) {
            const base = f * hop;
            let sq = 0;
            for (let j = 0; j < hop; j += 1) {
                const v = pcm16Float32[base + j] || 0;
                sq += v * v;
            }
            const r = Math.sqrt(sq / hop);
            rmsArr[f] = r;
            sorted.push(r);
        }
        sorted.sort((a, b) => a - b);
        const p20 = sorted[Math.floor(nFrames * 0.20)] || 0;
        const p85 = sorted[Math.floor(nFrames * 0.85)] || 0;
        if (p85 < 0.004) return 0;
        const thr = Math.min(p85 * 0.7, Math.max(0.005, p20 * 1.45, p85 * 0.25));
        let firstF = -1;
        let lastF = -1;
        for (let f = 0; f + 1 < nFrames; f += 1) {
            if (rmsArr[f] >= thr && rmsArr[f + 1] >= thr) {
                if (firstF < 0) firstF = f;
                lastF = f + 1;
            }
        }
        if (firstF < 0 || lastF <= firstF) return 0;
        return Number(Math.max(0.4, ((lastF - firstF + 1) * hop) / sampleRate).toFixed(3));
    }

    function computeEffectiveLatinCharLen(text, langCode = '') {
        const s = String(text || '').trim();
        if (!s) return 0;
        const cjkCount = (s.match(/[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF]/g) || []).length;
        const hangulCount = (s.match(/[\uAC00-\uD7AF]/g) || []).length;
        const denseCount = (s.match(/[\u0600-\u06FF\u0900-\u097F]/g) || []).length;
        const otherCount = Math.max(0, s.length - cjkCount - hangulCount - denseCount);
        const weighted = (cjkCount * 2.4) + (hangulCount * 1.7) + (denseCount * 1.15) + otherCount;
        const base = String(langCode || '').toLowerCase().split(/[-_]/)[0];
        if (cjkCount === 0 && (base === 'ja' || base === 'zh')) return Math.round(s.length * 1.6);
        return Math.round(weighted);
    }

    function computeLivePaceHint(targetDurSec, scriptCharCount = 0) {
        const durVal = Number(targetDurSec);
        const durValid = Number.isFinite(durVal) && durVal > 0;
        const cps = (durValid && scriptCharCount > 0) ? (scriptCharCount / Math.max(0.5, durVal)) : 0;
        const durHint = durValid ? ` in ~${durVal.toFixed(1)}s` : '';
        let paceNote = ' Pronounce every word and opening consonant with crisp, clear studio diction and minimal dead pauses.';
        if (cps >= 21.0) {
            paceNote = ' Keep a fast, brisk broadcast flow with crisp, clear studio diction on every word and opening syllable (never slur or mumble consonants).';
        } else if (cps >= 16.5) {
            paceNote = ' Pronounce every word and opening syllable with crisp, clear studio diction at a brisk, natural broadcast flow with minimal dead pauses.';
        } else if (cps >= 13.5) {
            paceNote = ' Keep a brisk, clear broadcast pace with crisp diction and minimal dead pauses so the line finishes cleanly.';
        } else if (cps > 0 && cps <= 11.5 && durVal >= 3.0) {
            paceNote = ' Match the speaker\'s steady, unhurried conversational rhythm with clear diction across the window.';
        }
        return { durHint, paceNote, durValid, durVal };
    }

    function buildLiveGuidedScriptInstruction(targetLangCode, targetLangName, guidedScript, targetDurSec = 0, ctxOpts = {}) {
        const cleanName = String(targetLangName || '').trim() || LIVE_LANG_NAMES[targetLangCode] || '';
        const langLabel = cleanName
            ? `${cleanName} (${targetLangCode})`
            : (targetLangCode === 'tr' ? 'Turkish (tr)' : targetLangCode);
        const trNote = targetLangCode === 'tr'
            ? ' STRICT LANGUAGE LOCK: Speak 100% pure modern Istanbul Turkish ONLY — NEVER switch into Arabic, Persian, Hindi, English, or any other language even for short words ("D", "Vay", "Evet") or noisy audio.'
            : '';
        const foreignGuard = targetLangCode === 'tr'
            ? '(zero Arabic/foreign words)'
            : (targetLangCode === 'ar' ? '(zero non-Arabic/foreign words)' : '(zero unrelated foreign words)');
        const scriptStr = String(guidedScript || '').trim();
        const effScriptChars = computeEffectiveLatinCharLen(scriptStr, targetLangCode);
        const { durHint, paceNote, durValid } = computeLivePaceHint(targetDurSec, effScriptChars);
        const timingRule = durValid
            ? `\n5) Finish speaking the entire script${durHint}.${paceNote}`
            : '';
        const hasSpan = ctxOpts && Number.isFinite(Number(ctxOpts.segStartSec)) && Number.isFinite(Number(ctxOpts.segEndSec)) && Number(ctxOpts.segEndSec) > Number(ctxOpts.segStartSec);
        const spkStr = (ctxOpts && typeof ctxOpts.speakerLabel === 'string') ? ctxOpts.speakerLabel.replace(/[\r\n]+/g, ' ').trim() : '';
        const spanRule = (hasSpan || spkStr)
            ? `\n6) Context:${hasSpan ? ` [${Number(ctxOpts.segStartSec).toFixed(2)}s-${Number(ctxOpts.segEndSec).toFixed(2)}s]` : ''}${spkStr ? ` Vocal persona / age & timbre: ${spkStr}.` : ''} Use incoming audio ONLY for vocal energy — NEVER translate or speak any words from these rules.`
            : '';
        return (
            `You are a professional native ${langLabel} dubbing voice actor.\n` +
            `CRITICAL RULES:\n` +
            `1) NEVER translate the incoming audio into new wording and NEVER speak any language other than ${langLabel} ${foreignGuard}.\n` +
            `2) NEVER say any greeting, intro, confirmation, or meta-commentary.\n` +
            `3) Start immediately at Word #1 of the EXACT ${langLabel} script below and speak ONLY that script verbatim ONCE from start to finish, then stop immediately.\n` +
            `4) Use the incoming audio strictly as performance reference for speaker emotion, vocal intensity, urgency, intonation, and rhythm.${trNote}${timingRule}${spanRule}\n` +
            `EXACT ${langLabel.toUpperCase()} SCRIPT TO SPEAK VERBATIM:\n` +
            `${guidedScript}`
        );
    }

    function buildLiveTextOnlyScriptInstruction(targetLangCode, targetLangName, targetDurSec, scriptCharCount = 0, ctxOpts = {}) {
        const cleanName = String(targetLangName || '').trim() || LIVE_LANG_NAMES[targetLangCode] || '';
        const langLabel = cleanName
            ? `${cleanName} (${targetLangCode})`
            : (targetLangCode === 'tr' ? 'Turkish (tr)' : targetLangCode);
        const trNote = targetLangCode === 'tr'
            ? ' STRICT LANGUAGE LOCK: Speak 100% natural modern Istanbul Turkish ONLY with crisp articulation and zero Arabic or foreign accent.'
            : '';
        const { paceNote } = computeLivePaceHint(targetDurSec, scriptCharCount);
        const rawSpk = (ctxOpts && typeof ctxOpts.speakerLabel === 'string') ? ctxOpts.speakerLabel.replace(/[\r\n]+/g, ' ').trim() : '';
        const cleanSpk = rawSpk.replace(/^[MFS]\d+\s*\(/i, '').replace(/\)\s*$/, '').trim();
        const personaRule = cleanSpk
            ? ` Tone and timbre: ${cleanSpk}.`
            : '';
        return (
            `You are a single-pass ${langLabel} TTS voice actor.\n` +
            `Output ONLY speech reading the exact ${langLabel} text after "READ ONCE VERBATIM:" ONCE from start to finish.${paceNote}${personaRule}\n` +
            `Begin immediately on the first syllable of that line and stop cleanly right after its last syllable. NEVER speak any instructions, role labels, numbers, greetings, preambles, or commentary.${trNote}`
        );
    }

    /**
     * Builds the initial BidiGenerateContentSetup frame.
     * - gemini-4-live-translate / gemini-3.5-live-translate-preview use translationConfig
     * - gemini-4-live / gemini-3.8-live do not accept translationConfig, so both support `audio` (simultaneous translation),
     *   `guided` (subtitle script + vocal emotion reference), and `text_only` (single-pass TTS) via systemInstruction + prebuiltVoiceConfig.
     */
    function buildLiveTranslateSetup(targetLanguageCode, opts = {}) {
        const lang = String(targetLanguageCode || 'tr').trim() || 'tr';
        const shortLang = lang.split('-')[0].toLowerCase() || 'tr';
        const modelName = normalizeLiveModelName(opts.model);
        const voiceName = normalizeLiveVoiceName(opts.voiceName);
        if (isGeneralLiveModelName(modelName)) {
            const effVoice = voiceName || 'Charon';
            const cleanScript = typeof opts.guidedScript === 'string' ? opts.guidedScript.trim() : '';
            const reqScriptMode = cleanScript ? normalizeLiveScriptMode(opts.scriptMode) : 'audio';
            const instructionText = reqScriptMode === 'text_only'
                ? buildLiveTextOnlyScriptInstruction(shortLang, opts.targetLangName, opts.targetDurationSec, computeEffectiveLatinCharLen(cleanScript, shortLang), {
                    speakerLabel: opts.speakerLabel
                })
                : (reqScriptMode === 'guided'
                    ? buildLiveGuidedScriptInstruction(shortLang, opts.targetLangName, cleanScript, opts.targetDurationSec, {
                        segStartSec: opts.segStartSec,
                        segEndSec: opts.segEndSec,
                        speakerLabel: opts.speakerLabel
                    })
                    : buildLive38TranslationInstruction(
                        shortLang,
                        opts.targetLangName,
                        opts.sourceLangName,
                        Boolean(opts.sensitiveSpeech),
                        {
                            cueTextHint: opts.cueTextHint,
                            prevCueText: opts.prevCueText,
                            segStartSec: opts.segStartSec,
                            segEndSec: opts.segEndSec,
                            speakerLabel: opts.speakerLabel
                        }
                    ));
            return {
                setup: {
                    model: `models/${modelName}`,
                    generationConfig: {
                        responseModalities: ['AUDIO'],
                        speechConfig: {
                            voiceConfig: {
                                prebuiltVoiceConfig: { voiceName: effVoice }
                            }
                        }
                    },
                    systemInstruction: {
                        parts: [{
                            text: instructionText
                        }]
                    },
                    ...(reqScriptMode === 'text_only' ? {} : { inputAudioTranscription: {} }),
                    outputAudioTranscription: {}
                }
            };
        }
        const generationConfig = {
            responseModalities: ['AUDIO'],
            translationConfig: {
                targetLanguageCode: shortLang,
                echoTargetLanguage: false
            }
        };
        if (voiceName) {
            generationConfig.speechConfig = {
                voiceConfig: {
                    prebuiltVoiceConfig: { voiceName }
                }
            };
        }
        const setup = {
            model: `models/${modelName}`,
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            generationConfig
        };
        return { setup };
    }

    function classifyLiveError(errMsg, closeCode = 0) {
        const msg = String(errMsg || '');
        const lower = msg.toLowerCase();
        const isQuota = closeCode === 1013
            || /\b429\b|resource_exhausted|quota|rate limit|tokens per min|tpm|too many requests/.test(lower);
        const isAuth = /\b401\b|\b403\b|api_key_invalid|api key not valid|permission_denied|unauthenticated|unauthorized/.test(lower);
        return { isQuota, isAuth, retryable: isQuota || isAuth || closeCode === 1011 || closeCode === 1006 };
    }

    /**
     * Round-robin multi-key pool across up to 6 Gemini API keys (primary + 5 backup accounts)
     * with isolated per-model rolling TPM accounting and automatic quota cooldown failover.
     */
    class LiveKeyPool {
        constructor(keys = []) {
            this.keys = [];
            this.states = new Map();
            this.cursor = 0;
            this.setKeys(keys);
        }

        setKeys(rawKeys) {
            const next = normalizeKeyList(rawKeys);
            this.keys = next;
            for (const k of next) {
                if (!this.states.has(k)) {
                    this.states.set(k, {
                        cooldownUntil: 0,
                        invalid: false,
                        tokenEvents: [],
                        requests: 0,
                        byModel: new Map()
                    });
                }
            }
            if (this.cursor >= this.keys.length) this.cursor = 0;
        }

        _getModelBucket(st, model) {
            const mKey = normalizeLiveModelName(model);
            if (!st.byModel) st.byModel = new Map();
            if (!st.byModel.has(mKey)) {
                st.byModel.set(mKey, {
                    cooldownUntil: 0,
                    tokenEvents: mKey === LIVE_MODEL_NAME ? st.tokenEvents : []
                });
            }
            return st.byModel.get(mKey);
        }

        _pruneTokens(bucketOrSt, nowMs) {
            const cutoff = nowMs - TPM_WINDOW_MS;
            const list = bucketOrSt && bucketOrSt.tokenEvents;
            if (!list || list.length === 0) return 0;
            let sum = 0;
            let writeIdx = 0;
            for (let i = 0; i < list.length; i += 1) {
                const ev = list[i];
                if (ev.ts > cutoff) {
                    list[writeIdx++] = ev;
                    sum += ev.tokens;
                }
            }
            list.length = writeIdx;
            return sum;
        }

        acquireNext(estimatedTokens = 900, excludeKeys = null, nowMs = Date.now(), model = LIVE_MODEL_NAME) {
            const total = this.keys.length;
            if (total === 0) return { ok: false, reason: 'no_keys', message: 'No Gemini API keys configured' };
            const excl = excludeKeys instanceof Set ? excludeKeys : new Set();
            const normModel = normalizeLiveModelName(model);
            const tpmCap = getLiveModelTpmSoftCap(normModel);

            // Round-robin search preferring keys below cooldown and below per-model soft TPM cap
            for (let pass = 0; pass < 2; pass += 1) {
                for (let step = 0; step < total; step += 1) {
                    const idx = (this.cursor + step) % total;
                    const key = this.keys[idx];
                    if (excl.has(key)) continue;
                    const st = this.states.get(key);
                    if (!st || st.invalid) continue;
                    const bucket = this._getModelBucket(st, normModel);
                    const cdUntil = Math.max(st.cooldownUntil || 0, bucket.cooldownUntil || 0);
                    if (cdUntil > nowMs) continue;
                    const usedTpm = this._pruneTokens(bucket, nowMs);
                    if (pass === 0 && usedTpm + estimatedTokens > tpmCap) continue;

                    this.cursor = (idx + 1) % total;
                    st.requests += 1;
                    const tokenEvent = { ts: nowMs, tokens: estimatedTokens };
                    bucket.tokenEvents.push(tokenEvent);
                    return {
                        ok: true,
                        apiKey: key,
                        keyIndex: idx,
                        totalKeys: total,
                        usedTpmBefore: usedTpm,
                        tokenEvent
                    };
                }
            }

            let minWaitMs = COOLDOWN_MS;
            let validCount = 0;
            for (const key of this.keys) {
                if (excl.has(key)) continue;
                const st = this.states.get(key);
                if (!st || st.invalid) continue;
                validCount += 1;
                const bucket = this._getModelBucket(st, normModel);
                const cdUntil = Math.max(st.cooldownUntil || 0, bucket.cooldownUntil || 0);
                if (cdUntil > nowMs) {
                    minWaitMs = Math.min(minWaitMs, cdUntil - nowMs);
                }
            }
            if (validCount === 0) {
                return { ok: false, reason: 'invalid_keys', message: 'All configured Gemini API keys were rejected or exhausted' };
            }
            return {
                ok: false,
                reason: 'rate_wait',
                waitMs: Math.max(1000, minWaitMs),
                message: `All ${total} keys cooling down (~${Math.ceil(minWaitMs / 1000)}s)`
            };
        }

        recordActualTokens(apiKey, actualTokens, estimatedAlreadyAdded = 0, nowMs = Date.now(), model = LIVE_MODEL_NAME, tokenEvent = null) {
            const actual = Math.max(0, Number(actualTokens) || 0);
            if (tokenEvent && typeof tokenEvent === 'object') {
                tokenEvent.tokens = actual;
                return;
            }
            const st = this.states.get(apiKey);
            if (!st) return;
            const bucket = this._getModelBucket(st, model);
            const delta = Math.max(0, actual - (Number(estimatedAlreadyAdded) || 0));
            if (delta > 0) {
                bucket.tokenEvents.push({ ts: nowMs, tokens: delta });
            }
        }

        markQuotaCooldown(apiKey, durationMs = COOLDOWN_MS, nowMs = Date.now(), model = LIVE_MODEL_NAME) {
            const st = this.states.get(apiKey);
            if (!st) return;
            const bucket = this._getModelBucket(st, model);
            bucket.cooldownUntil = Math.max(bucket.cooldownUntil || 0, nowMs + durationMs);
            if (normalizeLiveModelName(model) === LIVE_MODEL_NAME) {
                st.cooldownUntil = Math.max(st.cooldownUntil, nowMs + durationMs);
            }
        }

        recordTransientQuotaHit(apiKey, model = LIVE_MODEL_NAME) {
            const st = this.states.get(apiKey);
            if (!st) return 1;
            const bucket = this._getModelBucket(st, model);
            bucket.consecutiveTransientQuota = (bucket.consecutiveTransientQuota || 0) + 1;
            return bucket.consecutiveTransientQuota;
        }

        resetTransientQuotaHits(apiKey, model = LIVE_MODEL_NAME) {
            const st = this.states.get(apiKey);
            if (!st) return;
            const bucket = this._getModelBucket(st, model);
            bucket.consecutiveTransientQuota = 0;
        }

        markInvalidKey(apiKey) {
            const st = this.states.get(apiKey);
            if (st) st.invalid = true;
        }
    }

    function readWsPayloadTextSync(data) {
        if (typeof data === 'string') return data;
        if (data instanceof ArrayBuffer) {
            return SHARED_TEXT_DECODER ? SHARED_TEXT_DECODER.decode(new Uint8Array(data)) : '';
        }
        if (ArrayBuffer.isView(data)) {
            return SHARED_TEXT_DECODER
                ? SHARED_TEXT_DECODER.decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
                : '';
        }
        return null;
    }

    async function readWsPayloadText(data) {
        const syncText = readWsPayloadTextSync(data);
        if (syncText !== null) return syncText;
        if (data && typeof data.text === 'function') {
            return await data.text();
        }
        return String(data || '');
    }

    /**
     * Streams a single 16kHz PCM segment through BidiGenerateContent (`gemini-4-live-translate`)
     * over WebSocket and returns decoded output PCM Float32 samples + transcripts.
     */
    function translateSegmentSingleKey({
        apiKey,
        pcm16Float32,
        targetLang = 'tr',
        targetLangName = '',
        sourceLangName = '',
        WebSocketCtor = globalThis.WebSocket,
        timeoutMs = INACTIVITY_TIMEOUT_MS,
        maxTimeoutMs = MAX_TURN_TIMEOUT_MS,
        shouldAbort = null,
        onAudioChunk = null,
        pacedIntervalMs = PACED_SEND_INTERVAL_MS,
        silenceHeartbeatMs = SILENCE_HEARTBEAT_INTERVAL_MS,
        maxTrailingSilenceFrames = MAX_TRAILING_SILENCE_FRAMES,
        leadSilenceSamples = LEADING_SILENCE_SAMPLES,
        voiceName = '',
        endpoint = LIVE_WS_ENDPOINT,
        model = LIVE_MODEL_NAME,
        sensitiveSpeech = false,
        cueTextHint = '',
        prevCueText = '',
        scriptMode = 'audio',
        guidedScript = '',
        targetDurationSec = 0,
        segStartSec = NaN,
        segEndSec = NaN,
        speakerLabel = '',
        preparedPcm = null
    }) {
        return new Promise((resolve, reject) => {
            if (typeof WebSocketCtor !== 'function') {
                reject(new Error('WebSocket API unavailable in runtime'));
                return;
            }
            const normReqModel = normalizeLiveModelName(model);
            const isGeneralLive = isGeneralLiveModelName(normReqModel);
            const cleanGuidedScript = typeof guidedScript === 'string' ? guidedScript.trim() : '';
            const effScriptMode = (isGeneralLive && cleanGuidedScript) ? normalizeLiveScriptMode(scriptMode) : 'audio';
            const isTextOnlyTurn = effScriptMode === 'text_only';

            let prepared = { pcm: new Float32Array(0), isSilent: false, inputRms: 0, inputPeak: 0 };
            if (!isTextOnlyTurn) {
                if (!pcm16Float32 || pcm16Float32.length < 1600) {
                    reject(new Error('Audio segment too short for Live Translate'));
                    return;
                }
                prepared = (preparedPcm && preparedPcm.pcm && preparedPcm.pcm.length > 0)
                    ? preparedPcm
                    : prepareInputPcmForLive(pcm16Float32, leadSilenceSamples, {
                        sensitiveSpeech: Boolean(sensitiveSpeech),
                        guidedReferenceOnly: effScriptMode === 'guided'
                    });
                if (prepared.isSilent || prepared.pcm.length < 1600) {
                    resolve({
                        pcm: new Float32Array(0),
                        sampleRate: DEFAULT_OUTPUT_SAMPLE_RATE,
                        outputText: '',
                        inputText: '',
                        totalTokens: 0,
                        silentInput: true
                    });
                    return;
                }
            }

            const effPacedIntervalMs = Math.min(pacedIntervalMs, 20);
            const effSilenceIntervalMs = effScriptMode === 'guided'
                ? Math.min(silenceHeartbeatMs, 45)
                : (isGeneralLive ? Math.min(silenceHeartbeatMs, 55) : silenceHeartbeatMs);
            const effMaxTrailingSilenceFrames = isGeneralLive ? Math.min(maxTrailingSilenceFrames, 26) : maxTrailingSilenceFrames;
            const activeTrailingSilenceLimit = effScriptMode === 'guided'
                ? Math.min(effMaxTrailingSilenceFrames, 2)
                : (isGeneralLive ? Math.min(effMaxTrailingSilenceFrames, 5) : effMaxTrailingSilenceFrames);
            const inputSpeechSec = isTextOnlyTurn ? 0 : (pcm16Float32.length / LIVE_INPUT_SAMPLE_RATE);
            const activeSpeechSec = isTextOnlyTurn ? 0 : measureActiveSpeechSpanSec16k(pcm16Float32, LIVE_INPUT_SAMPLE_RATE);
            const rawTargetDur = Number(targetDurationSec) || inputSpeechSec || 4.0;
            const baseEffDur = activeSpeechSec > 0.45
                ? Math.max(0.55, Math.min(rawTargetDur, activeSpeechSec + 0.15))
                : Math.max(0.75, rawTargetDur);
            // Never force neural TTS faster than ~16.5 Latin-equivalent chars/sec (which causes mumbled consonants);
            // pitch-locked WSOLA in tts-offscreen handles any extra speedup cleanly without slurring!
            const effGuidedLatinLen = computeEffectiveLatinCharLen(cleanGuidedScript, targetLang);
            const minArticulationSec = effGuidedLatinLen > 0
                ? Math.max(0.80, effGuidedLatinLen / 16.5)
                : 0;
            const effTargetDurSec = Math.max(minArticulationSec, baseEffDur);
            const wsUrl = `${endpoint}?key=${encodeURIComponent(apiKey)}`;
            let ws;
            try {
                ws = new WebSocketCtor(wsUrl);
                try { ws.binaryType = 'arraybuffer'; } catch (_btErr) { }
            } catch (err) {
                reject(err);
                return;
            }

            let settled = false;
            let setupDone = false;
            let setupCompleteSeen = false;
            let speechInputDone = false;
            let audioStreamEndSent = false;
            let turnDoneSeen = false;
            let trailingSentFrames = 0;
            let outputRate = DEFAULT_OUTPUT_SAMPLE_RATE;
            const audioChunks = [];
            let pendingSilenceChunks = [];
            let emittedAudioSamples = 0;
            let hasActiveSpeech = false;
            let sawServerActivity = false;
            let trailingSilentFrames = 0;
            let trailingSilentMs = 0;
            let outputText = '';
            let inputText = '';
            let totalTokens = 0;
            let tailTimer = null;
            let abortCheckTimer = null;
            let sendPaceTimer = null;
            let pumpDueFrame = null;
            let idleTimer = null;
            let hardTimer = null;

            const cleanup = () => {
                if (sendPaceTimer) {
                    clearInterval(sendPaceTimer);
                    sendPaceTimer = null;
                }
                pumpDueFrame = null;
                if (idleTimer) {
                    clearTimeout(idleTimer);
                    idleTimer = null;
                }
                if (hardTimer) {
                    clearTimeout(hardTimer);
                    hardTimer = null;
                }
                if (tailTimer) {
                    clearTimeout(tailTimer);
                    tailTimer = null;
                }
                if (abortCheckTimer) {
                    clearInterval(abortCheckTimer);
                    abortCheckTimer = null;
                }
                try {
                    if (ws && (ws.readyState === 0 || ws.readyState === 1)) {
                        ws.close(1000, 'done');
                    }
                } catch (_e) { }
            };

            const startedAtMs = Date.now();
            let sentSetupPrompt = '';
            let sentClientText = '';
            const fail = (errMsg, closeCode = 0) => {
                if (settled) return;
                settled = true;
                cleanup();
                const err = new Error(errMsg || 'Live Translate WebSocket failed');
                err.closeCode = closeCode;
                const cls = classifyLiveError(err.message, closeCode);
                err.isQuota = cls.isQuota;
                err.isAuth = cls.isAuth;
                err.retryable = cls.retryable;
                reject(err);
            };

            const isOutputSentenceComplete = () => {
                const emittedSec = emittedAudioSamples / Math.max(8000, outputRate);
                const trimmedOut = outputText.trim();
                const endsCompleteSentence = /[.!?…\u3002\uFF01\uFF1F\u061F\u0964]["'”’)\]\u300D\u300F\uFF09\u3011\u00BB]*$/.test(trimmedOut);
                return !(emittedSec < inputSpeechSec * 0.72 || (trimmedOut.length > 8 && !endsCompleteSentence));
            };

            const getGeneralPostSpeechTailWaitMs = () => (
                isOutputSentenceComplete() ? GENERAL_POST_SPEECH_DONE_MS : GENERAL_POST_SPEECH_INCOMPLETE_MS
            );

            const finishSuccess = () => {
                if (settled) return;
                settled = true;
                try {
                    if (!audioStreamEndSent && ws && ws.readyState === 1) {
                        audioStreamEndSent = true;
                        ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
                    }
                } catch (_e) { }
                cleanup();
                const pcmOut = concatFloat32Chunks(audioChunks);
                const outSec = emittedAudioSamples / Math.max(8000, outputRate);
                const fallbackTokens = (audioChunks.length > 0 || sawServerActivity)
                    ? estimateLiveTurnTokens(inputSpeechSec, outSec, isGeneralLive)
                    : 0;
                const effectiveTokens = totalTokens > 0 ? totalTokens : fallbackTokens;
                resolve({
                    pcm: pcmOut,
                    sampleRate: outputRate,
                    spokenText: outputText.trim(),
                    outputText: ((effScriptMode === 'guided' || effScriptMode === 'text_only') && cleanGuidedScript)
                        ? cleanGuidedScript
                        : outputText.trim(),
                    inputText: inputText.trim(),
                    totalTokens: effectiveTokens,
                    tokensEstimated: totalTokens <= 0 && effectiveTokens > 0,
                    elapsedMs: Date.now() - startedAtMs,
                    debugPrompt: sentSetupPrompt,
                    debugClientText: sentClientText
                });
            };

            const finishAsNoSpeech = () => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve({
                    pcm: new Float32Array(0),
                    sampleRate: outputRate,
                    spokenText: '',
                    outputText: '',
                    inputText: '',
                    totalTokens,
                    silentInput: true,
                    noSpeechFromModel: true,
                    elapsedMs: Date.now() - startedAtMs,
                    debugPrompt: sentSetupPrompt,
                    debugClientText: sentClientText
                });
            };

            const resetIdleWatchdog = () => {
                if (idleTimer) clearTimeout(idleTimer);
                idleTimer = setTimeout(() => {
                    if (audioChunks.length > 0) {
                        finishSuccess();
                    } else {
                        fail('Live Translate timed out waiting for response', 0);
                    }
                }, timeoutMs);
            };

            resetIdleWatchdog();
            hardTimer = setTimeout(() => {
                if (audioChunks.length > 0) {
                    finishSuccess();
                } else {
                    fail('Live Translate max turn duration reached', 0);
                }
            }, Math.max(timeoutMs, maxTimeoutMs));

            if (typeof shouldAbort === 'function') {
                abortCheckTimer = setInterval(() => {
                    if (shouldAbort()) {
                        fail('Aborted by playback state', 1000);
                    }
                }, 120);
            }

            const sendAudioFrames = () => {
                if (settled || setupDone || !ws || ws.readyState !== 1) return;
                setupDone = true;
                try {
                    if (isTextOnlyTurn) {
                        speechInputDone = true;
                        audioStreamEndSent = true;
                        sentClientText = `READ ONCE VERBATIM:\n${cleanGuidedScript}`;
                        ws.send(JSON.stringify({
                            clientContent: {
                                turns: [{ role: 'user', parts: [{ text: sentClientText }] }],
                                turnComplete: true
                            }
                        }));
                        resetIdleWatchdog();
                        return;
                    }
                    const pcmBytes = float32ToInt16PcmBytes(prepared.pcm);
                    const frameByteLen = effScriptMode === 'guided' ? (CHUNK_SAMPLES_16K * 8) : (CHUNK_SAMPLES_16K * 2);
                    const silenceB64 = bytesToBase64(new Uint8Array(CHUNK_SAMPLES_16K * 2));
                    const silenceFrameJson = JSON.stringify({
                        realtimeInput: {
                            audio: {
                                data: silenceB64,
                                mimeType: `audio/pcm;rate=${LIVE_INPUT_SAMPLE_RATE}`
                            }
                        }
                    });
                    const audioStreamEndJson = JSON.stringify({ realtimeInput: { audioStreamEnd: true } });
                    let off = 0;

                    const pushSpeechFrame = () => {
                        if (settled || !ws || ws.readyState !== 1) return false;
                        if (typeof shouldAbort === 'function' && shouldAbort()) {
                            fail('Aborted', 1000);
                            return false;
                        }
                        if (off >= pcmBytes.length) {
                            speechInputDone = true;
                            return false;
                        }
                        const slice = pcmBytes.subarray(off, Math.min(pcmBytes.length, off + frameByteLen));
                        off += frameByteLen;
                        if (off >= pcmBytes.length) speechInputDone = true;
                        ws.send(JSON.stringify({
                            realtimeInput: {
                                audio: {
                                    data: bytesToBase64(slice),
                                    mimeType: `audio/pcm;rate=${LIVE_INPUT_SAMPLE_RATE}`
                                }
                            }
                        }));
                        // Refresh inactivity watchdog periodically during slow 8-12s streamed uploads so it
                        // never kills the socket before audioStreamEnd + tailTimer can evaluate server output.
                        if (off % (frameByteLen * 20) === 0 || speechInputDone) {
                            resetIdleWatchdog();
                        }
                        return true;
                    };

                    let lastFrameSentMs = 0;

                    const pumpIfDue = () => {
                        if (settled || turnDoneSeen || audioStreamEndSent || !ws || ws.readyState !== 1) return;
                        if (typeof shouldAbort === 'function' && shouldAbort()) {
                            fail('Aborted', 1000);
                            return;
                        }
                        const nowMs = Date.now();
                        const requiredGap = off < pcmBytes.length ? effPacedIntervalMs : effSilenceIntervalMs;
                        if (lastFrameSentMs > 0 && (nowMs - lastFrameSentMs) < Math.max(10, requiredGap - 8)) {
                            return;
                        }
                        // Catch up gracefully if Chrome background timer clamping delays a tick
                        const maxDuePerTick = effScriptMode === 'guided' ? 6 : 3;
                        const dueFrames = lastFrameSentMs > 0
                            ? Math.max(1, Math.min(maxDuePerTick, Math.floor((nowMs - lastFrameSentMs) / Math.max(12, requiredGap))))
                            : 1;
                        for (let step = 0; step < dueFrames; step += 1) {
                            if (settled || turnDoneSeen || audioStreamEndSent || !ws || ws.readyState !== 1) return;
                            if (off < pcmBytes.length) {
                                pushSpeechFrame();
                                lastFrameSentMs = Date.now();
                                if (speechInputDone) break; // Transition cleanly to 1x silence heartbeat on next tick
                            } else {
                                speechInputDone = true;
                                trailingSentFrames += 1;
                                lastFrameSentMs = Date.now();
                                if (trailingSentFrames > activeTrailingSilenceLimit) {
                                    if (sendPaceTimer) {
                                        clearInterval(sendPaceTimer);
                                        sendPaceTimer = null;
                                    }
                                    pumpDueFrame = null;
                                    audioStreamEndSent = true;
                                    ws.send(audioStreamEndJson);
                                    resetIdleWatchdog();
                                    if (tailTimer) clearTimeout(tailTimer);
                                    const settlePostStream = () => {
                                        if (settled) return;
                                        if (audioChunks.length > 0) finishSuccess();
                                        else if (!inputText.trim() && !outputText.trim()) finishAsNoSpeech();
                                        else fail('Live Translate returned no audio after max silence', 0);
                                    };
                                    const schedulePostStreamTail = (waitMs) => {
                                        if (tailTimer) clearTimeout(tailTimer);
                                        tailTimer = setTimeout(settlePostStream, waitMs);
                                    };
                                    if (isGeneralLive) {
                                        // Conversational Live models emit inputTranscription within ~70-150ms and audio
                                        // within ~0.6-2s when speech exists; if speech already ran and no packets arrive,
                                        // close cleanly in 3.0-4.2s instead of waiting 15s for a delayed turnComplete.
                                        const noSpeechWaitMs = 5500;
                                        const firstSpeechTailMs = 12000;
                                        if (hasActiveSpeech) {
                                            schedulePostStreamTail(getGeneralPostSpeechTailWaitMs());
                                        } else if (sawServerActivity || audioChunks.length > 0) {
                                            schedulePostStreamTail(firstSpeechTailMs);
                                        } else {
                                            tailTimer = setTimeout(() => {
                                                if (settled) return;
                                                if (hasActiveSpeech) {
                                                    schedulePostStreamTail(getGeneralPostSpeechTailWaitMs());
                                                } else if (sawServerActivity || audioChunks.length > 0) {
                                                    schedulePostStreamTail(Math.max(3500, firstSpeechTailMs - noSpeechWaitMs));
                                                } else {
                                                    finishAsNoSpeech();
                                                }
                                            }, noSpeechWaitMs);
                                        }
                                    } else {
                                        // Allow S2ST models enough grace after audioStreamEnd to finish any in-flight clause
                                        schedulePostStreamTail(hasActiveSpeech ? 2600 : 3000);
                                    }
                                    return;
                                }
                                ws.send(silenceFrameJson);
                            }
                        }
                    };

                    if (effPacedIntervalMs > 0 && pcmBytes.length > frameByteLen * 2) {
                        // Send initial chunk burst immediately for fast onset, then stream smooth chunks
                        for (let boot = 0; boot < 2 && pushSpeechFrame(); boot += 1) { }
                        lastFrameSentMs = Date.now();
                        if (!settled) {
                            pumpDueFrame = pumpIfDue;
                            sendPaceTimer = setInterval(pumpIfDue, Math.max(15, Math.min(45, Math.floor(effPacedIntervalMs / 2))));
                        }
                    } else {
                        while (pushSpeechFrame()) { }
                        speechInputDone = true;
                        if (!settled && ws && ws.readyState === 1) {
                            audioStreamEndSent = true;
                            ws.send(silenceFrameJson);
                            ws.send(silenceFrameJson);
                            ws.send(audioStreamEndJson);
                        }
                    }
                } catch (err) {
                    fail(err && err.message ? err.message : 'Failed sending PCM frames');
                }
            };

            ws.onopen = () => {
                if (settled) return;
                if (typeof shouldAbort === 'function' && shouldAbort()) {
                    fail('Aborted before setup', 1000);
                    return;
                }
                try {
                    const setupPayload = buildLiveTranslateSetup(targetLang, {
                        model,
                        voiceName,
                        targetLangName,
                        sourceLangName,
                        sensitiveSpeech: Boolean(sensitiveSpeech),
                        cueTextHint,
                        prevCueText,
                        scriptMode: effScriptMode,
                        guidedScript: cleanGuidedScript,
                        targetDurationSec: effTargetDurSec,
                        segStartSec,
                        segEndSec,
                        speakerLabel
                    });
                    sentSetupPrompt = (setupPayload && setupPayload.setup && setupPayload.setup.systemInstruction && setupPayload.setup.systemInstruction.parts && setupPayload.setup.systemInstruction.parts[0] && setupPayload.setup.systemInstruction.parts[0].text)
                        || JSON.stringify((setupPayload && setupPayload.setup) || {});
                    ws.send(JSON.stringify(setupPayload));
                } catch (err) {
                    fail(err && err.message ? err.message : 'Failed sending setup frame');
                }
            };

            const processWsTextFrame = (rawText) => {
                if (settled || !rawText) return;
                try {
                    const msg = JSON.parse(rawText);

                    if (msg && msg.error) {
                        const code = Number(msg.error.code) || 0;
                        const status = msg.error.status ? `${msg.error.status}: ` : '';
                        fail(`${status}${msg.error.message || 'Live API error'}`, code);
                        return;
                    }

                    if (msg && msg.usageMetadata && Number.isFinite(Number(msg.usageMetadata.totalTokenCount))) {
                        totalTokens = Math.max(totalTokens, Number(msg.usageMetadata.totalTokenCount));
                    }

                    if (msg && msg.setupComplete !== undefined && !setupCompleteSeen) {
                        setupCompleteSeen = true;
                        resetIdleWatchdog();
                        sendAudioFrames();
                        return;
                    }

                    // Keep frame pump ticking directly from network I/O frames even if Chrome clamps offscreen timers
                    if (typeof pumpDueFrame === 'function') {
                        pumpDueFrame();
                    }

                    const sc = msg && msg.serverContent;
                    if (!sc) return;

                    if (sc.usageMetadata && Number.isFinite(Number(sc.usageMetadata.totalTokenCount))) {
                        totalTokens = Math.max(totalTokens, Number(sc.usageMetadata.totalTokenCount));
                    }
                    if (sc.inputTranscription && sc.inputTranscription.text) {
                        inputText += String(sc.inputTranscription.text);
                        sawServerActivity = true;
                        resetIdleWatchdog();
                    }
                    if (sc.outputTranscription && sc.outputTranscription.text) {
                        outputText += String(sc.outputTranscription.text);
                        sawServerActivity = true;
                        resetIdleWatchdog();
                    }

                    const parts = sc.modelTurn && Array.isArray(sc.modelTurn.parts) ? sc.modelTurn.parts : [];
                    for (let i = 0; i < parts.length; i += 1) {
                        const p = parts[i];
                        if (p && p.inlineData && p.inlineData.data) {
                            sawServerActivity = true;
                            outputRate = parsePcmSampleRate(p.inlineData.mimeType, outputRate);
                            const rawBytes = base64ToBytes(p.inlineData.data);
                            const f32 = int16PcmBytesToFloat32(rawBytes);
                            if (f32.length > 0) {
                                let peak = 0;
                                for (let j = 0; j < f32.length; j += 1) {
                                    const absV = f32[j] < 0 ? -f32[j] : f32[j];
                                    if (absV > peak) peak = absV;
                                }
                                if (peak >= ACTIVE_SPEECH_PEAK_MIN) {
                                    resetIdleWatchdog();
                                    hasActiveSpeech = true;
                                    trailingSilentFrames = 0;
                                    trailingSilentMs = 0;
                                    if (audioStreamEndSent && tailTimer) {
                                        clearTimeout(tailTimer);
                                        const activeRefreshMs = isGeneralLive ? getGeneralPostSpeechTailWaitMs() : 2600;
                                        tailTimer = setTimeout(() => {
                                            if (audioChunks.length > 0) finishSuccess();
                                            else fail('Live Translate returned no audio after max silence', 0);
                                        }, activeRefreshMs);
                                    }
                                    if (pendingSilenceChunks.length > 0) {
                                        for (let k = 0; k < pendingSilenceChunks.length; k += 1) {
                                            audioChunks.push(pendingSilenceChunks[k]);
                                            emittedAudioSamples += pendingSilenceChunks[k].length;
                                            if (typeof onAudioChunk === 'function') onAudioChunk(pendingSilenceChunks[k], outputRate);
                                        }
                                        pendingSilenceChunks.length = 0;
                                    }
                                    audioChunks.push(f32);
                                    emittedAudioSamples += f32.length;
                                    if (typeof onAudioChunk === 'function') onAudioChunk(f32, outputRate);
                                } else if (speechInputDone) {
                                    const chunkDurationMs = (f32.length / Math.max(8000, outputRate)) * 1000;
                                    trailingSilentFrames += 1;
                                    trailingSilentMs += chunkDurationMs;
                                    if (hasActiveSpeech && pendingSilenceChunks.length < 10) {
                                        pendingSilenceChunks.push(f32);
                                    }
                                    const seemsIncomplete = !isOutputSentenceComplete();
                                    const neededSilentMs = isGeneralLive
                                        ? SILENT_OUTPUT_MS_GENERAL_FALLBACK
                                        : (seemsIncomplete ? SILENT_OUTPUT_MS_EARLY_GUARD : SILENT_OUTPUT_MS_DONE);
                                    const generalFallbackArmed = !isGeneralLive || audioStreamEndSent || trailingSentFrames >= 18;
                                    if (hasActiveSpeech && generalFallbackArmed && trailingSilentMs >= neededSilentMs && setupCompleteSeen) {
                                        if (pendingSilenceChunks.length > 0) {
                                            const tailPad = pendingSilenceChunks[0];
                                            audioChunks.push(tailPad);
                                            if (typeof onAudioChunk === 'function') onAudioChunk(tailPad, outputRate);
                                            pendingSilenceChunks.length = 0;
                                        }
                                        finishSuccess();
                                        return;
                                    }
                                    // Avoid waiting 20s on clips with genuinely no recognizable speech or transcription
                                    const noSpeechLimitFrames = Math.max(26, Math.round(inputSpeechSec * 3.0));
                                    if (!hasActiveSpeech && !inputText.trim() && !outputText.trim() && trailingSentFrames >= noSpeechLimitFrames && setupCompleteSeen) {
                                        finishAsNoSpeech();
                                        return;
                                    }
                                } else if (hasActiveSpeech) {
                                    const maxHold = typeof onAudioChunk === 'function' ? 1 : 6;
                                    if (pendingSilenceChunks.length < maxHold) {
                                        pendingSilenceChunks.push(f32);
                                    } else if (typeof onAudioChunk === 'function') {
                                        // Keep live stream player clock unbroken during brief mid-utterance hesitations
                                        while (pendingSilenceChunks.length > 0) {
                                            const midSil = pendingSilenceChunks.shift();
                                            audioChunks.push(midSil);
                                            emittedAudioSamples += midSil.length;
                                            onAudioChunk(midSil, outputRate);
                                        }
                                        audioChunks.push(f32);
                                        emittedAudioSamples += f32.length;
                                        onAudioChunk(f32, outputRate);
                                    }
                                }
                            }
                        } else if (p && p.text && !outputText) {
                            outputText += String(p.text);
                        }
                    }

                    const interactionDone = !sc.interactionStatus || sc.interactionStatus === 'IDLE';
                    if ((sc.turnComplete || sc.generationComplete) && interactionDone) {
                        // Never truncate mid-segment in audio mode when Gemini's VAD emits an early
                        // turnComplete for clause #1 before the full PCM slice + audioStreamEnd finish uploading.
                        // Guided mode already has the full script in its prompt, so allow it to finish immediately
                        // without risking a duplicate read.
                        if (!isTextOnlyTurn && effScriptMode !== 'guided' && !audioStreamEndSent) {
                            resetIdleWatchdog();
                        } else {
                            turnDoneSeen = true;
                            if (sendPaceTimer) {
                                clearInterval(sendPaceTimer);
                                sendPaceTimer = null;
                            }
                            pumpDueFrame = null;
                            if (tailTimer) clearTimeout(tailTimer);
                            tailTimer = setTimeout(() => {
                                if (!isTextOnlyTurn && isGeneralLive && audioChunks.length === 0 && !inputText.trim() && !outputText.trim()) {
                                    finishAsNoSpeech();
                                } else {
                                    finishSuccess();
                                }
                            }, sc.generationComplete ? 40 : 65);
                        }
                    }
                } catch (_parseErr) { }
            };

            let wsMsgChain = Promise.resolve();
            ws.onmessage = (event) => {
                if (settled) return;
                const syncText = readWsPayloadTextSync(event && event.data);
                if (syncText !== null) {
                    processWsTextFrame(syncText);
                    return;
                }
                // Preserve strict arrival order for async Blob frames so PCM chunks never reorder
                wsMsgChain = wsMsgChain
                    .then(() => readWsPayloadText(event && event.data))
                    .then((txt) => processWsTextFrame(txt))
                    .catch(() => { });
            };

            ws.onerror = (ev) => {
                if (settled) return;
                const msg = (ev && ev.message) || 'WebSocket connection error';
                fail(msg, 0);
            };

            ws.onclose = (ev) => {
                if (settled) return;
                const code = (ev && typeof ev.code === 'number') ? ev.code : 0;
                const reason = (ev && ev.reason) ? String(ev.reason) : '';
                if (audioChunks.length > 0 && (code === 1000 || code === 1001 || code === 0)) {
                    finishSuccess();
                    return;
                }
                fail(reason || `WebSocket closed (${code || 'unknown'})`, code);
            };
        });
    }

    /**
     * Translates a PCM Float32 16kHz segment with automatic round-robin key rotation
     * and failover across up to 6 Gemini API keys.
     */
    async function translateSegmentWithKeyPool(pool, opts) {
        if (!pool || !(pool instanceof LiveKeyPool)) {
            throw new Error('Invalid LiveKeyPool');
        }
        const rawPcm = opts && opts.pcm16Float32;
        const sensitiveSpeech = Boolean(opts && opts.sensitiveSpeech);
        const reqModel = normalizeLiveModelName(opts && opts.model);
        const isGeneralReq = isGeneralLiveModelName(reqModel);
        const cleanReqScript = (opts && typeof opts.guidedScript === 'string') ? opts.guidedScript.trim() : '';
        const normReqScriptMode = (isGeneralReq && cleanReqScript) ? normalizeLiveScriptMode(opts && opts.scriptMode) : 'audio';
        const isTextOnlyReq = normReqScriptMode === 'text_only';
        const guidedReferenceOnly = Boolean((opts && opts.guidedReferenceOnly) || normReqScriptMode === 'guided');
        let sharedPreparedPcm = null;
        if (!isTextOnlyReq && rawPcm && rawPcm.length >= 1600) {
            const leadSil = opts.leadSilenceSamples !== undefined ? opts.leadSilenceSamples : LEADING_SILENCE_SAMPLES;
            const quickPrep = prepareInputPcmForLive(rawPcm, leadSil, { sensitiveSpeech, guidedReferenceOnly });
            if (quickPrep.isSilent || quickPrep.pcm.length < 1600) {
                return {
                    pcm: new Float32Array(0),
                    sampleRate: DEFAULT_OUTPUT_SAMPLE_RATE,
                    outputText: '',
                    inputText: '',
                    totalTokens: 0,
                    silentInput: true,
                    keyIndex: 0,
                    totalKeys: pool.keys.length || 1,
                    keyTail: '',
                    attemptedKeys: []
                };
            }
            sharedPreparedPcm = quickPrep;
        }
        const durSec = isTextOnlyReq
            ? Math.max(1.5, Number(opts && opts.targetDurationSec) || (rawPcm ? (rawPcm.length / LIVE_INPUT_SAMPLE_RATE) : 6))
            : (rawPcm ? (rawPcm.length / LIVE_INPUT_SAMPLE_RATE) : 10);
        const estTokens = isTextOnlyReq
            ? Math.max(280, estimateLiveTurnTokens(0, durSec, true))
            : Math.max(450, Math.round(durSec * 90 + 180), estimateLiveTurnTokens(durSec, durSec, isGeneralReq));
        const triedKeys = new Set();
        const attemptedKeys = [];
        const maxAttempts = Math.max(1, pool.keys.length);
        let lastErr = null;
        let lastCooldownMs = COOLDOWN_MS;
        let emptySpeechRetries = 0;

        const recordLiveAttempt = (keyTail, slot, ok, code, elapsedMs, extra = {}) => {
            const entry = {
                keyTail,
                keyIndex: slot.keyIndex,
                totalKeys: slot.totalKeys,
                ok,
                code,
                elapsedMs,
                totalTokens: extra.totalTokens || 0,
                error: extra.error || ''
            };
            attemptedKeys.push(entry);
            console.info('[Fix YouTube Live] API Request:', {
                model: reqModel,
                key: keyTail,
                keyIndex: `${slot.keyIndex + 1}/${slot.totalKeys}`,
                ok,
                code,
                elapsedMs,
                tokens: entry.totalTokens
            });
        };

        for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
            if (typeof opts.shouldAbort === 'function' && opts.shouldAbort()) {
                throw new Error('Aborted');
            }
            const slot = pool.acquireNext(estTokens, triedKeys, Date.now(), reqModel);
            if (!slot.ok) {
                const slotErr = new Error(slot.message || slot.reason || 'No available Gemini API key');
                slotErr.attemptedKeys = attemptedKeys;
                slotErr.code = slot.reason || 'rate_wait';
                slotErr.waitMs = Number(slot.waitMs) || 0;
                if (lastErr && lastErr.isQuota) slotErr.isQuota = true;
                throw slotErr;
            }
            const keyTail = formatApiKeyTail(slot.apiKey);
            triedKeys.add(slot.apiKey);
            const t0 = Date.now();

            try {
                const res = await translateSegmentSingleKey({
                    ...opts,
                    model: reqModel,
                    apiKey: slot.apiKey,
                    preparedPcm: sharedPreparedPcm
                });
                const elapsedMs = Date.now() - t0;
                if (res && res.silentInput) {
                    pool.recordActualTokens(slot.apiKey, 0, estTokens, Date.now(), reqModel, slot.tokenEvent);
                } else if (res && res.totalTokens > 0) {
                    pool.recordActualTokens(slot.apiKey, res.totalTokens, estTokens, Date.now(), reqModel, slot.tokenEvent);
                }
                const emptyPcm = Boolean(res && !res.silentInput && (!res.pcm || res.pcm.length === 0));
                const code = (res && res.silentInput) ? 'silent' : (emptyPcm ? 'empty_audio' : 'ok');
                if (!res || !res.silentInput) {
                    recordLiveAttempt(keyTail, slot, !emptyPcm, code, elapsedMs, {
                        totalTokens: (res && res.totalTokens) || 0
                    });
                }
                // If active speech input unexpectedly returned empty audio, retry once on another key
                if (emptyPcm && emptySpeechRetries < 1 && attempt + 1 < maxAttempts) {
                    emptySpeechRetries += 1;
                    continue;
                }
                if (typeof pool.resetTransientQuotaHits === 'function') {
                    pool.resetTransientQuotaHits(slot.apiKey, reqModel);
                }
                return {
                    ...res,
                    keyIndex: slot.keyIndex,
                    totalKeys: slot.totalKeys,
                    keyTail: (res && res.silentInput) ? '' : keyTail,
                    attemptedKeys
                };
            } catch (err) {
                const elapsedMs = Date.now() - t0;
                lastErr = err;
                const code = (err && err.isQuota) ? 'quota' : ((err && err.isAuth) ? 'auth' : 'error');
                recordLiveAttempt(keyTail, slot, false, code, elapsedMs, {
                    error: err && err.message ? err.message.slice(0, 80) : 'error'
                });
                if (err && err.isQuota) {
                    const errText = String(err.message || '').toLowerCase();
                    const isExplicitTpmOrDaily = /tokens per min|tpm|daily|rpd|per day/.test(errText);
                    const isTransientSessionLimit = !isExplicitTpmOrDaily && (
                        err.closeCode === 1013
                        || /concurrent|session|try again|overloaded/.test(errText)
                        || (slot.usedTpmBefore < getLiveModelTpmSoftCap(reqModel) * 0.65)
                    );
                    if (isTransientSessionLimit) {
                        const hitCount = typeof pool.recordTransientQuotaHit === 'function'
                            ? pool.recordTransientQuotaHit(slot.apiKey, reqModel)
                            : 1;
                        lastCooldownMs = hitCount <= 1 ? 5000 : COOLDOWN_MS;
                    } else {
                        lastCooldownMs = COOLDOWN_MS;
                    }
                    pool.markQuotaCooldown(slot.apiKey, lastCooldownMs, Date.now(), reqModel);
                    continue;
                }
                if (err && err.isAuth) {
                    pool.markInvalidKey(slot.apiKey);
                    continue;
                }
                if (err && err.retryable && attempt + 1 < maxAttempts) {
                    continue;
                }
                if (err && typeof err === 'object') {
                    err.attemptedKeys = attemptedKeys;
                    err.keyTail = keyTail;
                }
                throw err;
            }
        }
        const finalErr = lastErr || new Error('All Gemini API keys failed for Live Translate');
        if (typeof finalErr === 'object') {
            finalErr.attemptedKeys = attemptedKeys;
            if (!finalErr.code) {
                finalErr.code = (lastErr && lastErr.isQuota) ? 'rate_wait' : ((lastErr && lastErr.isAuth) ? 'invalid_keys' : '');
            }
            if (!Number.isFinite(finalErr.waitMs) && lastErr && lastErr.isQuota) {
                finalErr.waitMs = lastCooldownMs;
            }
            if (attemptedKeys.length > 0) {
                finalErr.keyTail = attemptedKeys[attemptedKeys.length - 1].keyTail;
            }
        }
        throw finalErr;
    }

    const api = {
        LIVE_MODEL_NAME,
        LIVE_MODEL_NAME_4,
        LIVE_MODEL_NAME_38,
        LIVE_MODEL_NAME_35,
        LIVE_WS_ENDPOINT,
        LIVE_INPUT_SAMPLE_RATE,
        DEFAULT_OUTPUT_SAMPLE_RATE,
        normalizeKeyList,
        formatApiKeyTail,
        normalizeLiveModelName,
        isGeneralLiveModelName,
        getLiveModelTpmSoftCap,
        bytesToBase64,
        base64ToBytes,
        float32ToInt16PcmBytes,
        int16PcmBytesToFloat32,
        parsePcmSampleRate,
        prepareInputPcmForLive,
        normalizeLiveVoiceName,
        normalizeLiveScriptMode,
        measureActiveSpeechSpanSec16k,
        buildLiveTranslateSetup,
        classifyLiveError,
        LiveKeyPool,
        translateSegmentSingleKey,
        translateSegmentWithKeyPool
    };

    if (root) {
        root.FixYtSubLiveTranslate = api;
    }
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
