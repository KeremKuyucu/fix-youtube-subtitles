(function (root) {
    'use strict';

    const SENTENCE_TERMINAL_RE = /[.!?…。「」！？؟؛:;—–-]["'”’)\]}»›]*$/;
    const PURE_TAG_RE = /^[\[(（【][^\]\)）】]{1,48}[\]\)）】]$/;
    const SPEAKER_TURN_PREFIX_RE = /^(?:[-–—]\s+|>>+\s*|>\s+)/;
    const CONTINUATION_GAP_MAX_SEC = 0.85;
    const VALID_CHANNEL_RULES = new Set(['default', 'auto-dub', 'auto-dual', 'disable']);
    const MAX_CHANNEL_RULES = 100;

    /**
     * Determines whether two consecutive cues/segments belong to the same split sentence.
     */
    function isContinuationPair(prevItem, nextItem) {
        if (!prevItem || !nextItem) return false;
        const prevText = String(prevItem.text || '').trim();
        const nextText = String(nextItem.text || '').trim();
        if (!prevText || !nextText) return false;
        if (PURE_TAG_RE.test(prevText) || PURE_TAG_RE.test(nextText)) return false;
        if (SPEAKER_TURN_PREFIX_RE.test(nextText)) return false;
        if (typeof prevItem.end === 'number' && typeof nextItem.start === 'number') {
            if ((nextItem.start - prevItem.end) > CONTINUATION_GAP_MAX_SEC) return false;
        }
        return !SENTENCE_TERMINAL_RE.test(prevText);
    }

    /**
     * Visual-only display formatter: optionally adds trailing/leading "..." when a sentence
     * continues across consecutive cues. Never mutates cue.text (safe for TTS & SRT export).
     */
    function formatDisplayCueText(items, idx, enabled) {
        if (!Array.isArray(items) || idx < 0 || idx >= items.length) return '';
        const raw = String(items[idx] && items[idx].text ? items[idx].text : '');
        if (!enabled) return raw;
        let out = raw.trim();
        if (!out) return raw;
        const hasPrevCont = idx > 0 && isContinuationPair(items[idx - 1], items[idx]);
        const hasNextCont = idx + 1 < items.length && isContinuationPair(items[idx], items[idx + 1]);
        if (hasPrevCont && !/^(?:\.\.\.|…)/.test(out)) {
            out = '...' + out;
        }
        if (hasNextCont && !/(?:\.\.\.|…)$/.test(out)) {
            out = out.replace(/[,،、]\s*$/, '') + '...';
        }
        return out;
    }

    /**
     * Visual-only karaoke word formatter for continuation ellipsis.
     * Supports segmenter word objects (`{ word, start, end }`).
     */
    function applyContinuationEllipsisToWords(segments, segIdx, words, enabled) {
        if (!enabled || !Array.isArray(words) || words.length === 0) return words;
        if (!Array.isArray(segments) || segIdx < 0 || segIdx >= segments.length) return words;
        const hasPrevCont = segIdx > 0 && isContinuationPair(segments[segIdx - 1], segments[segIdx]);
        const hasNextCont = segIdx + 1 < segments.length && isContinuationPair(segments[segIdx], segments[segIdx + 1]);
        if (!hasPrevCont && !hasNextCont) return words;
        const cloned = words.slice();
        if (hasPrevCont) {
            const first = cloned[0];
            if (first && first.word && !/^(?:\.\.\.|…)/.test(first.word)) {
                cloned[0] = { ...first, word: '...' + first.word };
            }
        }
        if (hasNextCont) {
            const lastIdx = cloned.length - 1;
            const last = cloned[lastIdx];
            if (last && last.word && !/(?:\.\.\.|…)$/.test(last.word)) {
                cloned[lastIdx] = { ...last, word: last.word.replace(/[,،、]\s*$/, '') + '...' };
            }
        }
        return cloned;
    }

    /**
     * Normalizes background ducking percentage (0–50%).
     * Represents how much original YouTube audio volume remains while dubbing speaks.
     */
    function normalizeDuckLevel(val) {
        const n = Number(val);
        if (!Number.isFinite(n)) return 15;
        return Math.max(0, Math.min(50, Math.round(n)));
    }

    /**
     * Normalizes a BCP-47 language code to its lowercase primary subtag (e.g. 'en-US' -> 'en').
     */
    function baseLangTag(code) {
        const raw = String(code || '').trim().toLowerCase().replace(/_/g, '-');
        if (!raw) return '';
        if (raw.startsWith('zh-hant') || raw === 'zh-tw' || raw === 'zh-hk') return 'zh-hant';
        if (raw.startsWith('zh')) return 'zh-hans';
        return raw.split('-')[0];
    }

    /**
     * Returns true when source video language already matches target language and auto-skip is enabled.
     * Never skips when target is 'auto' or source is unknown.
     */
    function shouldAutoSkipSameLang(sourceLang, targetLang, autoSkipEnabled) {
        if (!autoSkipEnabled) return false;
        const src = baseLangTag(sourceLang);
        const tgt = baseLangTag(targetLang);
        if (!src || !tgt || tgt === 'auto') return false;
        return src === tgt;
    }

    /**
     * Normalizes a single per-channel rule identifier.
     */
    function normalizeChannelRule(rule) {
        const s = String(rule || 'default').trim().toLowerCase();
        return VALID_CHANNEL_RULES.has(s) ? s : 'default';
    }

    /**
     * Sanitizes and bounds the per-channel rules dictionary stored in chrome.storage.local.
     */
    function normalizeChannelRules(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
        const out = {};
        let count = 0;
        for (const [k, v] of Object.entries(raw)) {
            if (count >= MAX_CHANNEL_RULES) break;
            const key = String(k || '').trim().toLowerCase().slice(0, 96);
            const rule = normalizeChannelRule(v);
            if (!key || rule === 'default') continue;
            out[key] = rule;
            count++;
        }
        return out;
    }

    /**
     * Extracts a stable lowercase channel key from a channel URL, handle, or display name.
     */
    function extractChannelKey(channelHandleOrUrl, fallbackName) {
        const raw = String(channelHandleOrUrl || '').trim();
        if (raw) {
            const handleMatch = raw.match(/@[a-zA-Z0-9._-]+/);
            if (handleMatch) return handleMatch[0].toLowerCase();
            const channelIdMatch = raw.match(/\/channel\/(UC[a-zA-Z0-9_-]+)/i);
            if (channelIdMatch) return channelIdMatch[1].toLowerCase();
            if (raw.startsWith('uc') && raw.length >= 16) return raw.toLowerCase();
        }
        const name = String(fallbackName || '').trim().toLowerCase().replace(/\s+/g, ' ');
        return name ? `name:${name.slice(0, 80)}` : '';
    }

    /**
     * Formats seconds into MM:SS or H:MM:SS for transcript panel rows.
     */
    function formatTimestampMMSS(sec) {
        const total = Math.max(0, Math.floor(Number(sec) || 0));
        const h = Math.floor(total / 3600);
        const m = Math.floor((total % 3600) / 60);
        const s = total % 60;
        const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
        const ss = String(s).padStart(2, '0');
        return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
    }

    const api = {
        SENTENCE_TERMINAL_RE,
        CONTINUATION_GAP_MAX_SEC,
        VALID_CHANNEL_RULES,
        isContinuationPair,
        formatDisplayCueText,
        applyContinuationEllipsisToWords,
        normalizeDuckLevel,
        baseLangTag,
        shouldAutoSkipSameLang,
        normalizeChannelRule,
        normalizeChannelRules,
        extractChannelKey,
        formatTimestampMMSS
    };

    root.FixYtSubHelpers = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : self);
