(function (root) {
    'use strict';

    const SENTENCE_TERMINAL_RE = /[.!?…。「」！？؟।]["'”’)\]}»›]*$/;
    const PURE_TAG_RE = /^[\[(（【][^\]\)）】]{1,48}[\]\)）】]$/;
    const SPEAKER_TURN_PREFIX_RE = /^(?:[-–—]\s+|>>+\s*|>\s+)/;
    const LOWERCASE_START_RE = /^["'«„「『(\[]*[a-zğüşöçıà-öø-ÿа-яёіїєґ]/;
    const CONTINUATION_GAP_MAX_SEC = 1.35;
    const VALID_CHANNEL_RULES = new Set(['default', 'auto-dub', 'auto-dual', 'disable']);
    const MAX_CHANNEL_RULES = 100;
    const AI_LONG_VIDEO_THRESHOLD_SEC = 1800;    // 30 minutes
    const AI_WINDOW_LOOKBACK_SEC = 300;          // 5 minutes behind playhead
    const AI_WINDOW_LOOKAHEAD_SEC = 1800;        // 30 minutes ahead of playhead
    const AI_WINDOW_PREFETCH_MARGIN_SEC = 300;   // Trigger next window when <= 5 min left before untranslated cue
    const AI_WINDOW_BEHIND_TRIGGER_SEC = 30;     // Trigger if playhead or immediate rewind (30s) hits untranslated cue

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
     * Normalizes a 3-state channel override ('default' | 'on' | 'off').
     */
    function normalizeChannelTriState(raw) {
        const s = String(raw || 'default').trim().toLowerCase();
        if (s === 'on' || s === 'true' || s === '1') return 'on';
        if (s === 'off' || s === 'false' || s === '0') return 'off';
        return 'default';
    }

    /**
     * Normalizes a per-channel speaker-count override ('default' | 'single' | 'multi').
     */
    function normalizeChannelSpeakerCount(raw) {
        const s = String(raw || 'default').trim().toLowerCase();
        if (s === 'single' || s === 'multi') return s;
        return 'default';
    }

    /**
     * Normalizes a single per-channel profile object. Returns null when every field
     * matches the default (so clean channels consume zero storage).
     */
    function normalizeChannelProfile(raw, validVoiceIds = null) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
        const rule = normalizeChannelRule(raw.rule);
        const speakerCount = normalizeChannelSpeakerCount(raw.speakerCount);
        let singleVoice = '';
        if (speakerCount === 'single' && typeof raw.singleVoice === 'string') {
            const cleanedVoice = raw.singleVoice.trim().slice(0, 40);
            if (cleanedVoice) {
                if (!validVoiceIds || (typeof validVoiceIds.has === 'function' && validVoiceIds.has(cleanedVoice))) {
                    singleVoice = cleanedVoice;
                }
            }
        }
        const aiTranslate = normalizeChannelTriState(raw.aiTranslate);
        const hideSubs = normalizeChannelTriState(raw.hideSubs);
        const sensitiveSpeech = normalizeChannelTriState(raw.sensitiveSpeech);
        if (
            rule === 'default' &&
            speakerCount === 'default' &&
            !singleVoice &&
            aiTranslate === 'default' &&
            hideSubs === 'default' &&
            sensitiveSpeech === 'default'
        ) {
            return null;
        }
        return {
            rule,
            speakerCount,
            singleVoice,
            aiTranslate,
            hideSubs,
            sensitiveSpeech
        };
    }

    /**
     * Returns true when a per-channel profile overrides at least one setting.
     */
    function isChannelProfileCustomized(profile) {
        return Boolean(normalizeChannelProfile(profile));
    }

    /**
     * Sanitizes and bounds the per-channel profiles map stored in chrome.storage.local.
     */
    function normalizeChannelProfiles(raw, validVoiceIds = null) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
        const out = {};
        let count = 0;
        for (const [k, v] of Object.entries(raw)) {
            if (count >= MAX_CHANNEL_RULES) break;
            const key = String(k || '').trim().toLowerCase().slice(0, 96);
            if (!key) continue;
            const prof = normalizeChannelProfile(v, validVoiceIds);
            if (!prof) continue;
            out[key] = prof;
            count++;
        }
        return out;
    }

    /**
     * Resolves the effective per-channel profile by merging any stored profile with a legacy
     * string `channelRules[key]` entry so older settings continue working seamlessly.
     */
    function resolveChannelProfile(channelProfiles, channelRules, channelKey, validVoiceIds = null) {
        const key = String(channelKey || '').trim().toLowerCase();
        const base = {
            rule: 'default',
            speakerCount: 'default',
            singleVoice: '',
            aiTranslate: 'default',
            hideSubs: 'default',
            sensitiveSpeech: 'default'
        };
        if (!key) return base;
        const stored = (channelProfiles && typeof channelProfiles === 'object')
            ? normalizeChannelProfile(channelProfiles[key], validVoiceIds)
            : null;
        const legacyRule = (channelRules && typeof channelRules === 'object')
            ? normalizeChannelRule(channelRules[key])
            : 'default';
        if (stored) {
            return {
                ...stored,
                rule: stored.rule !== 'default' ? stored.rule : legacyRule
            };
        }
        return {
            ...base,
            rule: legacyRule
        };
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
     * Validates a YouTube channel avatar URL so only safe HTTPS YouTube/Google
     * avatar CDN images are rendered (rejecting placeholders and non-HTTPS URLs).
     * @param {string} rawUrl Candidate avatar src from YouTube owner DOM.
     * @returns {string} Sanitized HTTPS URL or empty string when invalid.
     */
    function normalizeChannelAvatarUrl(rawUrl) {
        const url = String(rawUrl || '').trim();
        if (!url || url.length > 1024) return '';
        if (!/^https:\/\/(?:[a-z0-9-]+\.)?(?:ggpht\.com|googleusercontent\.com)\//i.test(url)) return '';
        return url;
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

    // Digit is optional: Gemini sometimes emits bare `[S:F]` / `[S:M]`, which previously leaked into
    // spoken text and kept the female turn inside a male cue (wrong voice).
    const INLINE_AI_SPEAKER_TAG_RE = /\[S:([MFSmfs][1-8]?)\]\s*/g;

    /**
     * Parses optional inline `[S:M1] ... [S:M2] ...` turn markers emitted by Gemini AI
     * when breaking a multi-speaker subtitle cue into individual speaker turns.
     */
    function parseAiMultiSpeakerMarkup(text) {
        const raw = String(text || '').trim();
        if (!raw) return null;
        INLINE_AI_SPEAKER_TAG_RE.lastIndex = 0;
        const matches = [];
        let m;
        while ((m = INLINE_AI_SPEAKER_TAG_RE.exec(raw)) !== null) {
            const rawTag = m[1].toUpperCase();
            matches.push({ tag: rawTag.length === 1 ? `${rawTag}1` : rawTag, idx: m.index, endIdx: m.index + m[0].length });
        }
        if (matches.length === 0) return null;
        const turns = [];
        // Preserve any spoken text emitted before the first inline [S:...] marker so
        // leading questions/clauses (e.g. "Adın ne? [S:F1] Jean. [S:M1] ...") are never dropped.
        if (matches[0].idx > 0) {
            const leadTxt = raw.slice(0, matches[0].idx).replace(/\s+/g, ' ').trim();
            if (leadTxt) {
                turns.push({ tag: '', text: leadTxt });
            }
        }
        for (let i = 0; i < matches.length; i += 1) {
            const nextStart = i + 1 < matches.length ? matches[i + 1].idx : raw.length;
            const segTxt = raw.slice(matches[i].endIdx, nextStart).replace(/\s+/g, ' ').trim();
            if (segTxt) {
                turns.push({ tag: matches[i].tag, text: segTxt });
            }
        }
        return turns.length > 0 ? turns : null;
    }

    /**
     * Splits a single subtitle cue string at internal dialogue/speaker dash markers
     * (e.g. `And I was like, "I'm a member." -Yeah, yeah... -Of the club.`) into clean turns.
     */
    function splitMidCueSpeakerTurns(text) {
        const raw = String(text || '').replace(/\r/g, '').trim();
        if (!raw) return [];
        const marked = parseAiMultiSpeakerMarkup(raw);
        if (marked && marked.length >= 2) {
            return marked;
        }
        const cleaned = marked ? marked.map((t) => t.text).join(' ') : raw;
        const splitPoints = [];
        const re = /(?:^|\n|\s)(>>+|[-–—](?=\s+[A-Za-zÇĞIİÖŞÜçğıöşü"'\u201C\u00AB]|[A-ZÇĞIİÖŞÜ"'\u201C\u00AB]))/g;
        let match;
        while ((match = re.exec(cleaned)) !== null) {
            const fullIdx = match.index;
            const dashOffset = match[0].length - match[1].length;
            const splitAt = fullIdx + dashOffset;
            if (splitAt <= 1) continue;
            const before = cleaned.slice(0, splitAt).trimEnd();
            if (before.length < 3) continue;
            const afterDash = cleaned.slice(splitAt + match[1].length);
            // Ignore hyphenated lowercase mid-clause artifacts or "--" sentence dashes without clear turn break
            if (/^[-–—]$/.test(match[1]) && /^\s+[a-zçğıöşü]/.test(afterDash) && !/[.!?\n"\u201D»…-]\s*$/.test(before)) {
                continue;
            }
            splitPoints.push(splitAt);
        }
        if (splitPoints.length === 0) {
            return [{ tag: '', text: cleaned.replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim() }];
        }
        const turns = [];
        let cursor = 0;
        for (let i = 0; i <= splitPoints.length; i += 1) {
            const endPos = i < splitPoints.length ? splitPoints[i] : cleaned.length;
            const chunk = cleaned.slice(cursor, endPos).replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim();
            if (chunk) turns.push({ tag: '', text: chunk });
            cursor = endPos;
        }
        return turns.length >= 2 ? turns : [{ tag: '', text: cleaned.replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim() }];
    }

    /**
     * Expands multi-speaker cues (when `multi` speaker mode is enabled) at speaker boundaries
     * with proportional timestamps so each speaker's turn owns a distinct cue slot.
     */
    function expandCuesForMultiSpeaker(cues, sourceCues = null, opts = {}) {
        if (!Array.isArray(cues) || cues.length === 0) {
            return { cues: [], sourceCues: Array.isArray(sourceCues) ? [] : null };
        }
        const allowDashSplit = opts.allowDashSplit !== false;
        const outCues = [];
        const outSrc = Array.isArray(sourceCues) ? [] : null;
        for (let i = 0; i < cues.length; i += 1) {
            const c = cues[i];
            const sc = Array.isArray(sourceCues) ? sourceCues[i] : null;
            if (!c || !Number.isFinite(c.start) || !Number.isFinite(c.end) || c.end <= c.start) continue;
            const marked = parseAiMultiSpeakerMarkup(c.text);
            const rawTurns = (marked && marked.length >= 2)
                ? marked
                : (allowDashSplit ? splitMidCueSpeakerTurns(c.text) : [{ tag: '', text: String(c.text || '').trim() }]);
            const hasSubstantialTurns = rawTurns.length >= 2 && rawTurns.every((tr) => tr.text.replace(/^[-–—>\s]+/, '').length >= 2);
            if (!hasSubstantialTurns) {
                const singleText = marked ? marked.map((t) => t.text).join(' ') : String(c.text || '');
                const singleTag = (marked && marked[0] && marked[0].tag) || c.aiSpeakerTag || '';
                outCues.push({ ...c, index: outCues.length + 1, text: singleText, aiSpeakerTag: singleTag });
                if (outSrc) {
                    outSrc.push(sc ? { ...sc, index: outSrc.length + 1 } : null);
                }
                continue;
            }
            const spokenTurns = c.spokenText ? splitMidCueSpeakerTurns(c.spokenText) : null;
            const srcTurns = sc && sc.text ? splitMidCueSpeakerTurns(sc.text) : null;
            const weights = rawTurns.map((tr) => Math.max(4, tr.text.replace(/^[-–—>\s]+/, '').length));
            const totalW = weights.reduce((a, b) => a + b, 0) || 1;
            let fallbackSrcSlices = null;
            if (sc && typeof sc.text === 'string' && sc.text.trim() && (!srcTurns || srcTurns.length !== rawTurns.length)) {
                const srcWords = sc.text.trim().split(/\s+/).filter(Boolean);
                if (srcWords.length >= rawTurns.length) {
                    fallbackSrcSlices = [];
                    let wCur = 0;
                    let accWeight = 0;
                    for (let si = 0; si < rawTurns.length; si += 1) {
                        accWeight += weights[si];
                        if (si === rawTurns.length - 1) {
                            fallbackSrcSlices.push(srcWords.slice(wCur).join(' '));
                        } else {
                            const remTurns = rawTurns.length - 1 - si;
                            const targetEnd = Math.round(srcWords.length * (accWeight / totalW));
                            const clampedEnd = Math.max(wCur + 1, Math.min(srcWords.length - remTurns, targetEnd));
                            fallbackSrcSlices.push(srcWords.slice(wCur, clampedEnd).join(' '));
                            wCur = clampedEnd;
                        }
                    }
                }
            }
            const dur = Math.max(0.25, c.end - c.start);
            let cursor = c.start;
            let lastDashTag = String(c.aiSpeakerTag || '').trim().toUpperCase();
            for (let ti = 0; ti < rawTurns.length; ti += 1) {
                const share = dur * (weights[ti] / totalW);
                const subStart = Number(cursor.toFixed(3));
                const subEnd = ti === rawTurns.length - 1
                    ? Number(c.end.toFixed(3))
                    : Number(Math.min(c.end - 0.04, Math.max(subStart + 0.22, cursor + share)).toFixed(3));
                cursor = subEnd;
                const explicitTurnTag = String(rawTurns[ti].tag || '').trim().toUpperCase();
                // Critical: for dash-split reply turns (ti > 0) WITHOUT an inline [S:...] tag,
                // NEVER copy the previous speaker's aiSpeakerTag onto the reply — clear it and store
                // dashPrevAiTag so acoustics/contrast assigns the replying speaker's voice instead.
                const isImplicitDashReply = Boolean(ti > 0 && !explicitTurnTag);
                const turnTag = explicitTurnTag || (ti === 0 ? String(c.aiSpeakerTag || '').trim().toUpperCase() : '');
                const dashPrevAiTag = isImplicitDashReply ? lastDashTag : '';
                if (turnTag) lastDashTag = turnTag;
                const subSpoken = (spokenTurns && spokenTurns.length === rawTurns.length)
                    ? spokenTurns[ti].text.replace(INLINE_AI_SPEAKER_TAG_RE, '').trim()
                    : '';
                const subSrcText = (srcTurns && srcTurns.length === rawTurns.length)
                    ? srcTurns[ti].text
                    : (fallbackSrcSlices ? fallbackSrcSlices[ti] : (ti === 0 && sc ? sc.text : ''));
                outCues.push({
                    ...c,
                    index: outCues.length + 1,
                    parentCueIndex: c.index,
                    splitTurnIndex: ti,
                    splitTurnTotal: rawTurns.length,
                    start: subStart,
                    end: Math.max(subStart + 0.12, subEnd),
                    startMs: Math.round(subStart * 1000),
                    endMs: Math.round(Math.max(subStart + 0.12, subEnd) * 1000),
                    text: rawTurns[ti].text,
                    spokenText: subSpoken,
                    aiSpeakerTag: turnTag,
                    dashPrevAiTag,
                    words: []
                });
                if (outSrc) {
                    outSrc.push(sc ? {
                        ...sc,
                        index: outSrc.length + 1,
                        start: subStart,
                        end: Math.max(subStart + 0.12, subEnd),
                        text: subSrcText
                    } : null);
                }
            }
        }
        return { cues: outCues, sourceCues: outSrc };
    }

    /**
     * Groups subtitle cues into natural sentence-boundary windows for
     * stateless Live Translate turns without cutting mid-phrase or merging speaker changes.
     */
    function buildLiveSegmentsFromCues(cues, opts = true) {
        if (!Array.isArray(cues) || cues.length === 0) return [];
        const optObj = (opts && typeof opts === 'object') ? opts : { stripSoundTags: opts };
        const stripSoundTags = optObj.stripSoundTags !== false;
        const speakerCountMode = optObj.speakerCountMode === 'single'
            ? 'single'
            : (optObj.speakerCountMode === 'multi' ? 'multi' : 'default');
        const isMultiMode = speakerCountMode === 'multi';
        const isSingleMode = speakerCountMode === 'single';
        const soundOnlyRe = /^\s*(?:\[[^\]]+\]|\([^)]+\)|♪+|🎵+)\s*$/;
        const segments = [];
        let cur = null;

        const danglingEndRe = /(?:[,;:]|\b(?:and|but|or|so|because|that|which|who|when|while|if|said|says|the|a|an|in|on|at|to|for|of|with|my|our|your|his|her|their|this|ve|ama|fakat|çünkü|ki|ile|dedi|bir|bu|şu))\s*$/i;
        const speakerMarkRe = /^\s*(?:>>+|[-–—](?=\s|[\p{L}"'\u201C\u00AB「『]))/u;
        for (let i = 0; i < cues.length; i += 1) {
            const c = cues[i];
            if (!c || !Number.isFinite(c.start) || !Number.isFinite(c.end) || c.end <= c.start) continue;
            const txt = String(c.text || '').trim();
            if (stripSoundTags && (!txt || soundOnlyRe.test(txt))) continue;

            if (!cur) {
                cur = { start: c.start, end: c.end, cueStartIdx: i, cueEndIdx: i, cueIndices: [i] };
                continue;
            }

            const prevGap = c.start - cur.end;
            const spanWithNext = c.end - cur.start;
            const curDur = cur.end - cur.start;
            const prevCue = cues[cur.cueEndIdx];
            const prevTxt = String((prevCue && prevCue.text) || '').trim();
            const nextStartsLower = LOWERCASE_START_RE.test(txt);
            const endsEllipsisCont = /(?:\.\.\.|…)\s*["'”’)\]}»›]*$/.test(prevTxt) && nextStartsLower && prevGap < 1.35;
            const endsSentence = !endsEllipsisCont && SENTENCE_TERMINAL_RE.test(prevTxt);
            const endsDangling = endsEllipsisCont || (!endsSentence && (danglingEndRe.test(prevTxt) || (nextStartsLower && prevGap < 1.15)));
            const nextStartsSpeaker = speakerMarkRe.test(txt);
            const prevTag = String((prevCue && prevCue.aiSpeakerTag) || '').trim();
            const curTag = String((c && c.aiSpeakerTag) || '').trim();
            const aiTagDiffers = Boolean(prevTag && curTag && prevTag !== curTag);
            const sameConfirmedAiTag = Boolean(prevTag && curTag && prevTag === curTag);
            // Split strictly between sibling sub-turns of the SAME multi-speaker parent cue (or entering a new split cue),
            // but allow the final sub-turn of a split cue to join the next cue when the same speaker continues mid-phrase.
            const midSplitBoundary = Boolean(
                isMultiMode && prevCue && c && (
                    (Number.isFinite(prevCue.parentCueIndex) && Number.isFinite(c.parentCueIndex) && prevCue.parentCueIndex === c.parentCueIndex) ||
                    (Number.isFinite(c.splitTurnIndex) && c.splitTurnIndex > 0) ||
                    (Number.isFinite(c.splitTurnIndex) && (!sameConfirmedAiTag || !endsDangling)) ||
                    (Number.isFinite(prevCue.splitTurnIndex) && (!sameConfirmedAiTag || !endsDangling))
                )
            );

            const prevAudioAligned = Boolean(prevCue && prevCue.audioAligned);
            const curAudioAligned = Boolean(c && c.audioAligned);
            const anyAudioAligned = prevAudioAligned || curAudioAligned;

            const longPauseSplit = anyAudioAligned
                ? (prevGap >= 0.28)
                : (isSingleMode
                    ? (prevGap >= 1.8 || (prevGap >= 1.15 && curDur >= 2.8 && !endsDangling))
                    : (isMultiMode
                        ? (prevGap >= 1.15 || (prevGap >= 0.55 && curDur >= 1.4 && !endsDangling))
                        : (prevGap >= 1.5 || (prevGap >= 0.90 && curDur >= 2.2 && !endsDangling))));
            const speakerSplit = isSingleMode
                ? false
                : ((nextStartsSpeaker && (endsSentence || curDur >= (isMultiMode ? 0.30 : 0.45) || /--\s*$/.test(prevTxt)) && !endsDangling)
                    || aiTagDiffers
                    || midSplitBoundary);
            const naturalSplit = anyAudioAligned
                ? (curDur >= 1.15 && endsSentence)
                : (isSingleMode
                    ? (curDur >= 4.2 && endsSentence)
                    : (isMultiMode
                        ? (curDur >= 2.1 && endsSentence)
                        : (curDur >= 3.2 && endsSentence)));
            const multiDanglingSpanCap = (endsDangling && !aiTagDiffers && prevGap < 1.35) ? 11.5 : 7.2;
            const multiHardSpanCap = (endsDangling && !aiTagDiffers && prevGap < 1.35) ? 11.5 : 8.2;
            const softCapSplit = anyAudioAligned
                ? (spanWithNext > 5.5)
                : (isMultiMode
                    ? (spanWithNext > 5.6 && (!endsDangling || spanWithNext > multiDanglingSpanCap))
                    : (spanWithNext > 12.5 && (!endsDangling || spanWithNext > 14.2)));
            const hardCapSplit = anyAudioAligned
                ? (spanWithNext > 7.5)
                : (isMultiMode ? (spanWithNext > multiHardSpanCap) : (spanWithNext > 14.5));

            if (longPauseSplit || speakerSplit || naturalSplit || softCapSplit || hardCapSplit) {
                segments.push(cur);
                cur = { start: c.start, end: c.end, cueStartIdx: i, cueEndIdx: i, cueIndices: [i] };
            } else {
                cur.end = Math.max(cur.end, c.end);
                cur.cueEndIdx = i;
                cur.cueIndices.push(i);
            }
        }
        if (cur) segments.push(cur);

        // Merge tiny orphan segments into an adjacent same-speaker segment without crossing speaker-change turns
        const minOrphanDur = isMultiMode ? 1.05 : 1.8;
        const maxMergeSpan = isMultiMode ? 6.8 : 11.5;
        const segStartsWithSpeakerMark = (segObj) => {
            const fc = segObj && Array.isArray(segObj.cueIndices) && cues[segObj.cueIndices[0]];
            return Boolean(fc && (speakerMarkRe.test(String(fc.text || '').trim()) || (isMultiMode && Number.isFinite(fc.splitTurnIndex) && fc.splitTurnIndex > 0)));
        };
        const segHasSplitTurn = (segObj) => {
            if (!isMultiMode || !segObj || !Array.isArray(segObj.cueIndices)) return false;
            return segObj.cueIndices.some((ci) => cues[ci] && Number.isFinite(cues[ci].splitTurnIndex));
        };
        const segIsAudioAligned = (segObj) => Boolean(
            segObj && Array.isArray(segObj.cueIndices) && segObj.cueIndices.length > 0
            && segObj.cueIndices.every((ci) => cues[ci] && cues[ci].audioAligned)
        );
        const segBoundaryDiffersByTag = (leftSeg, rightSeg) => {
            if (isSingleMode) return false;
            const lc = leftSeg && Array.isArray(leftSeg.cueIndices) && cues[leftSeg.cueIndices[leftSeg.cueIndices.length - 1]];
            const rc = rightSeg && Array.isArray(rightSeg.cueIndices) && cues[rightSeg.cueIndices[0]];
            const lt = String((lc && lc.aiSpeakerTag) || '').trim();
            const rt = String((rc && rc.aiSpeakerTag) || '').trim();
            return Boolean(lt && rt && lt !== rt);
        };
        const merged = [];
        for (let i = 0; i < segments.length; i += 1) {
            const s = segments[i];
            const dur = s.end - s.start;
            const sAudioAligned = segIsAudioAligned(s);
            const effOrphanDur = sAudioAligned ? 0.72 : minOrphanDur;
            if (dur < effOrphanDur && merged.length > 0 && (isSingleMode || (!segStartsWithSpeakerMark(s) && !segHasSplitTurn(s)))) {
                const prev = merged[merged.length - 1];
                const anyAlignedPair = sAudioAligned || segIsAudioAligned(prev);
                const maxGapForMerge = anyAlignedPair ? 0.25 : 1.8;
                const maxSpanForMerge = anyAlignedPair ? 5.2 : maxMergeSpan;
                if ((isSingleMode || !segHasSplitTurn(prev)) && !segBoundaryDiffersByTag(prev, s) && s.start - prev.end < maxGapForMerge && (s.end - prev.start) <= maxSpanForMerge) {
                    prev.end = Math.max(prev.end, s.end);
                    prev.cueEndIdx = s.cueEndIdx;
                    prev.cueIndices = prev.cueIndices.concat(s.cueIndices);
                    continue;
                }
            }
            merged.push({ ...s, cueIndices: s.cueIndices.slice() });
        }
        const firstAligned = merged.length >= 2 && (segIsAudioAligned(merged[0]) || segIsAudioAligned(merged[1]));
        const firstOrphanLimit = firstAligned ? 0.72 : minOrphanDur;
        if (merged.length >= 2 && (merged[0].end - merged[0].start) < firstOrphanLimit && (isSingleMode || (!segStartsWithSpeakerMark(merged[1]) && !segHasSplitTurn(merged[0]) && !segHasSplitTurn(merged[1]))) && !segBoundaryDiffersByTag(merged[0], merged[1])) {
            const gap01 = merged[1].start - merged[0].end;
            if (gap01 < (firstAligned ? 0.25 : 1.8) && (merged[1].end - merged[0].start) <= (firstAligned ? 5.2 : maxMergeSpan)) {
                merged[1].start = merged[0].start;
                merged[1].cueStartIdx = merged[0].cueStartIdx;
                merged[1].cueIndices = merged[0].cueIndices.concat(merged[1].cueIndices);
                merged.shift();
            }
        }

        const joinContinuationParts = (arr) => {
            if (!Array.isArray(arr) || arr.length === 0) return '';
            let acc = arr[0];
            for (let k = 1; k < arr.length; k += 1) {
                const nxt = arr[k];
                if (LOWERCASE_START_RE.test(nxt)) {
                    acc = acc.replace(/(?:\.\.\.|…)\s*$/, '').trim();
                }
                acc = `${acc} ${nxt}`;
            }
            return acc.replace(/\s+/g, ' ').trim();
        };

        const built = merged.map((s, idx) => {
            const prevEnd = idx > 0 ? merged[idx - 1].end : 0;
            const nextSeg = idx + 1 < merged.length ? merged[idx + 1] : null;
            const nextStart = nextSeg ? nextSeg.start : Infinity;
            const padL = idx === 0 ? Math.min(0.06, s.start) : Math.min(0.06, Math.max(0, (s.start - prevEnd) * 0.4));
            const padR = nextStart < Infinity ? Math.min(0.06, Math.max(0, (nextStart - s.end) * 0.4)) : 0.08;
            const start = Math.max(0, Number((s.start - padL).toFixed(3)));
            const end = Number((s.end + padR).toFixed(3));
            const dur = Number((end - start).toFixed(3));
            const curTailCue = cues[s.cueEndIdx];
            const nextHeadCue = nextSeg ? cues[nextSeg.cueStartIdx] : null;
            const curTag = String((curTailCue && curTailCue.aiSpeakerTag) || '').trim().toUpperCase();
            const nextTag = String((nextHeadCue && nextHeadCue.aiSpeakerTag) || '').trim().toUpperCase();
            const isSpeakerSwitchNext = Boolean(curTag && nextTag && curTag !== nextTag);
            // Allow translated speech to use silence before next same-speaker turn, but keep tight
            // boundary before an incoming different speaker so turn handoff stays crisp and in sync.
            const maxExtraRoom = isSpeakerSwitchNext ? 0.35 : 2.4;
            const nextBoundary = nextStart < Infinity ? Math.max(end, nextStart - 0.06) : (end + 2.0);
            const slotMaxDur = Number(Math.max(dur, Math.min(dur + maxExtraRoom, (nextBoundary - start) - 0.08)).toFixed(3));
            const textParts = [];
            let segAiTag = '';
            let tagConflict = false;
            let hasExplicitSplitTurn = false;
            let allAudioAligned = s.cueIndices.length > 0;
            let anyWeakSpeakerAlign = false;
            for (let ci = s.cueStartIdx; ci <= s.cueEndIdx; ci += 1) {
                const cueObj = cues[ci];
                if (!cueObj || !cueObj.audioAligned) {
                    allAudioAligned = false;
                }
                if (cueObj && cueObj.weakSpeakerAlign) {
                    anyWeakSpeakerAlign = true;
                }
                if (cueObj && Number.isFinite(cueObj.splitTurnIndex)) {
                    hasExplicitSplitTurn = true;
                }
                const cTag = String((cueObj && cueObj.aiSpeakerTag) || '').trim().toUpperCase();
                if (cTag) {
                    if (!segAiTag) segAiTag = cTag;
                    else if (segAiTag !== cTag) tagConflict = true;
                }
                const ct = String(cueObj && cueObj.text || '').trim();
                if (!ct) continue;
                if (stripSoundTags && soundOnlyRe.test(ct)) continue;
                textParts.push(ct);
            }
            return {
                segIdx: idx,
                start,
                end,
                dur,
                slotMaxDur,
                cueStartIdx: s.cueStartIdx,
                cueEndIdx: s.cueEndIdx,
                cueIndices: s.cueIndices.slice(),
                aiSpeakerTag: tagConflict ? '' : segAiTag,
                hasExplicitSplitTurn,
                audioAligned: allAudioAligned,
                weakSpeakerAlign: anyWeakSpeakerAlign,
                text: joinContinuationParts(textParts)
            };
        });

        // Complete dangling 1-3 word sentence tails across over-cap same-speaker segments
        // (e.g. "...bu sana" | "nasıl hissettiriyor? Bu komedi değil...") so sentences never cut mid-verb.
        for (let idx = 0; idx + 1 < built.length; idx += 1) {
            const left = built[idx];
            const right = built[idx + 1];
            const gap = right.start - left.end;
            if (gap > 2.35) continue;
            const lTag = String(left.aiSpeakerTag || '').trim();
            const rTag = String(right.aiSpeakerTag || '').trim();
            if (lTag && rTag && lTag !== rTag) continue;
            if (!lTag && !rTag && !isSingleMode) continue;
            const lText = String(left.text || '').trim();
            const rText = String(right.text || '').trim();
            if (!lText || !rText || /[.?!…]["'”’)\]}»›]*$/.test(lText)) continue;
            const headMatch = /^([^.?!…]{2,28}[.?!])\s+([A-ZÇĞIİÖŞÜ0-9"'\u201C][\s\S]{16,})$/.exec(rText);
            if (!headMatch) continue;
            const headTail = headMatch[1].trim();
            const remRight = headMatch[2].trim();
            const headWords = headTail.split(/\s+/).filter(Boolean);
            if (headWords.length > 3 || !LOWERCASE_START_RE.test(headTail)) continue;
            left.rebalancedSourceKey = lText;
            right.rebalancedSourceKey = rText;
            left.text = `${lText.replace(/[,;:]\s*$/, '')} ${headTail}`.replace(/\s+/g, ' ').trim();
            right.text = remRight;
            left.rebalancedScript = true;
            right.rebalancedScript = true;
        }

        return built;
    }

    /**
     * Refines candidate Live Translate segments using PyAnnote 3.0 millisecond speaker-change
     * boundaries so two different speakers are never bundled into the same audio turn, trims
     * cross-speaker caption edge bleed, and attaches each pure segment's dominant speaker turn.
     */
    const TURN_STARTER_AFTER_COMMA_RE = /^(?:[A-ZÇĞIİÖŞÜ"'\u201C]|merhaba|selam|evet|hayır|hayir|tamam|peki|pekâlâ|pekala|ama|fakat|ancak|çünkü|cunku|aslında|aslinda|bence|yani|pardon|özür|ozur|teşekkür|tesekkur|dur|bekle|bak|dinle|bir\s+saniye|ben\b|sen\b|siz\b|biz\b|o\b|bu\b|şu\b|haydi|hadi)/;

    /**
     * Splits a translated cue string into N parts matching normalized time ratios (0..1),
     * prioritizing full sentence boundaries (. ? !) across a wide ±0.42 window, then strong
     * clause/dialogue commas, then word boundaries only when chunks are substantial.
     */
    function splitTextForSpeakerTurn(text, cutRatios = [], opts = {}) {
        const clean = String(text || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
        if (!clean || !Array.isArray(cutRatios) || cutRatios.length === 0) return [clean];
        const allowWhitespaceFallback = !(opts && opts.allowWhitespaceFallback === false);
        const terminalPunctOnly = Boolean(opts && opts.terminalPunctOnly);
        const subDurationsSec = Array.isArray(opts && opts.subDurationsSec) ? opts.subDurationsSec : null;
        const parts = [];
        let startIdx = 0;
        const n = clean.length;
        for (let rIdx = 0; rIdx < cutRatios.length; rIdx += 1) {
            const ratio = Math.max(0.08, Math.min(0.92, Number(cutRatios[rIdx]) || 0.5));
            const target = Math.round(n * ratio);
            const curSubDur = subDurationsSec && Number.isFinite(subDurationsSec[rIdx]) ? subDurationsSec[rIdx] : 0;
            const nearMinPos = Math.max(startIdx + 6, Math.round(n * Math.max(0.06, ratio - 0.22)));
            const nearMaxPos = Math.min(n - 6, Math.round(n * Math.min(0.94, ratio + 0.22)));
            let cutAt = -1;
            let bestDist = Infinity;

            const scoreSentenceCandidate = (p, ch) => {
                let score = Math.abs(p - target);
                const piece = clean.slice(startIdx, p).trim();
                const rem = clean.slice(p).trim();
                const pieceWords = piece.split(/\s+/).filter(Boolean).length;
                // Penalize cutting right after a tiny 1-3 word opener ("Bekle, bir dakika.") when the speaker
                // actually spoke >= 2.2s and another full sentence/question follows in the same turn.
                if (curSubDur >= 2.2 && piece.length <= 22 && pieceWords <= 3 && (piece.length / curSubDur) < 8.5) {
                    score += 48;
                }
                if (ch === '?' && rem.length >= 10) {
                    score -= 14;
                }
                return score;
            };

            if (terminalPunctOnly) {
                // Full-cue sentence boundary scan (. ? !) so fast questions + stammered replies never cut at an early opener
                const fullMin = Math.max(startIdx + 4, 4);
                const fullMax = Math.min(n - 4, n - 4);
                for (let p = fullMin; p <= fullMax; p += 1) {
                    const ch = clean[p - 1];
                    if ((ch === '.' || ch === '?' || ch === '!') && (clean[p] === ' ' || p >= n - 1)) {
                        // Skip internal dots of "..." ellipsis unless followed by a space after the last dot
                        if (ch === '.' && clean[p] === '.') continue;
                        const sc = scoreSentenceCandidate(p, ch);
                        if (sc < bestDist) {
                            bestDist = sc;
                            cutAt = p;
                        }
                    }
                }
            } else {
                // 1. Tight sentence boundaries (. ? !) within ±0.22 of acoustic turn ratio
                for (let p = nearMinPos; p <= nearMaxPos; p += 1) {
                    const ch = clean[p - 1];
                    if ((ch === '.' || ch === '?' || ch === '!') && (clean[p] === ' ' || p >= n - 1)) {
                        if (ch === '.' && clean[p] === '.') continue;
                        const d = scoreSentenceCandidate(p, ch);
                        if (d < bestDist) {
                            bestDist = d;
                            cutAt = p;
                        }
                    }
                }
                // 1b. Strong dialogue switch within ±0.10: colon/semicolon/dash, or comma opening a question/exclamation/quote
                if (cutAt < 0) {
                    const tightMin = Math.max(startIdx + 6, Math.round(n * Math.max(0.06, ratio - 0.10)));
                    const tightMax = Math.min(n - 6, Math.round(n * Math.min(0.94, ratio + 0.10)));
                    let bestTight = Infinity;
                    for (let p = tightMin; p <= tightMax; p += 1) {
                        const ch = clean[p - 1];
                        if ((ch === ';' || ch === ':' || ch === '—' || ch === '–' || ch === ',') && clean[p] === ' ') {
                            const after = clean.slice(p + 1).trimStart();
                            const isStrongCommaSwitch = ch === ',' && (
                                /^[^,.]{2,}[?!](?:$|[\s"'\u201D])/.test(after)
                                || /^["'\u201C-]/.test(after)
                            );
                            if (ch !== ',' || isStrongCommaSwitch) {
                                const d = Math.abs(p - target);
                                if (d < bestTight) {
                                    bestTight = d;
                                    cutAt = p;
                                }
                            }
                        }
                    }
                }
                // 2. Wide sentence boundaries (. ? !) across ±0.42 so uneven speaking rates never split inside a clause
                if (cutAt < 0) {
                    const sentMinPos = Math.max(startIdx + 6, Math.round(n * Math.max(0.06, ratio - 0.42)));
                    const sentMaxPos = Math.min(n - 6, Math.round(n * Math.min(0.94, ratio + 0.42)));
                    for (let p = sentMinPos; p <= sentMaxPos; p += 1) {
                        const ch = clean[p - 1];
                        if ((ch === '.' || ch === '?' || ch === '!') && (clean[p] === ' ' || p >= n - 1)) {
                            if (ch === '.' && clean[p] === '.') continue;
                            const d = scoreSentenceCandidate(p, ch);
                            if (d < bestDist) {
                                bestDist = d;
                                cutAt = p;
                            }
                        }
                    }
                }
                // 3. Strong clause punctuation (; : — –) or conversational comma within ±0.28
                if (cutAt < 0) {
                    const cMin = Math.max(startIdx + 6, Math.round(n * Math.max(0.06, ratio - 0.28)));
                    const cMax = Math.min(n - 6, Math.round(n * Math.min(0.94, ratio + 0.28)));
                    let bestScore = Infinity;
                    for (let p = cMin; p <= cMax; p += 1) {
                        const ch = clean[p - 1];
                        if ((ch === ';' || ch === ':' || ch === ',' || ch === '—' || ch === '–') && clean[p] === ' ') {
                            const after = clean.slice(p + 1).trimStart();
                            let penalty = 0;
                            if (ch === ',') {
                                const prevWordCount = clean.slice(startIdx, p - 1).trim().split(/\s+/).filter(Boolean).length;
                                if (prevWordCount < 2) penalty += 26;
                                if (!TURN_STARTER_AFTER_COMMA_RE.test(after)) penalty += 14;
                            }
                            const score = Math.abs(p - target) + penalty;
                            if (score < bestScore) {
                                bestScore = score;
                                cutAt = p;
                            }
                        }
                    }
                }
                // 4. Whitespace fallback only when caller allows non-punctuated splitting
                if (cutAt < 0 && allowWhitespaceFallback) {
                    const wMin = Math.max(startIdx + 18, target - 14);
                    const wMax = Math.min(n - 18, target + 14);
                    for (let p = wMin; p <= wMax; p += 1) {
                        if (clean[p] === ' ') {
                            const d = Math.abs(p - target);
                            if (d < bestDist) {
                                bestDist = d;
                                cutAt = p;
                            }
                        }
                    }
                }
            }
            if (cutAt > startIdx + 3 && cutAt < n - 3) {
                const piece = clean.slice(startIdx, cutAt).trim();
                if (piece.length >= 3) {
                    parts.push(piece);
                    startIdx = cutAt;
                    while (startIdx < n && clean[startIdx] === ' ') startIdx += 1;
                }
            }
        }
        const tail = clean.slice(startIdx).trim();
        if (tail) parts.push(tail);
        return parts.length > 0 ? parts : [clean];
    }

    function inferObsGender(turn) {
        if (!turn || typeof turn !== 'object') return '';
        if (turn.gender === 'female' || turn.gender === 'male') return turn.gender;
        const f0 = turn.yin && Number.isFinite(turn.yin.f0Hz) ? turn.yin.f0Hz : NaN;
        const vf = turn.yin && Number.isFinite(turn.yin.voicedFrames) ? turn.yin.voicedFrames : 0;
        if (Number.isFinite(turn.genderLogit)) {
            if (turn.genderLogit >= 2.25) return 'female';
            if (turn.genderLogit >= 1.25 && Number.isFinite(f0) && f0 >= 205 && vf >= 8) return 'female';
            if (turn.genderLogit <= -0.45) return 'male';
            if (turn.genderLogit <= 0.45 && !(Number.isFinite(f0) && f0 >= 195)) return 'male';
            return '';
        }
        if (Number.isFinite(f0) && vf >= 8) {
            if (f0 >= 190) return 'female';
            if (f0 <= 142) return 'male';
        }
        return '';
    }

    /**
     * Refines candidate Live Translate segments using acoustic speaker change points
     * so voice segments never cross mid-sentence into a different speaker, while trimming
     * short edge-bleed overlaps (<=0.72s) instead of creating tiny fragments.
     */
    function refineLiveSegmentsWithSpeakerTurns(segments, analysis, opts = {}) {
        if (!Array.isArray(segments) || segments.length === 0) return [];
        const a = analysis && typeof analysis === 'object' ? analysis : null;
        if (!a || !Number.isFinite(a.winStartSec) || !Number.isFinite(a.winEndSec)) {
            return segments.slice();
        }
        const winStart = a.winStartSec;
        const winEnd = a.winEndSec;
        const rawChangeSpans = Array.isArray(a.changeSpans)
            ? a.changeSpans.filter((sp) => sp && Number.isFinite(sp.tSec)).slice().sort((x, y) => x.tSec - y.tSec)
            : [];
        const changePoints = Array.isArray(a.changePoints)
            ? a.changePoints.filter((cp) => Number.isFinite(cp)).slice().sort((x, y) => x - y)
            : rawChangeSpans.map((sp) => sp.tSec);
        const turns = Array.isArray(a.turns) ? a.turns : [];
        const lockedChecker = typeof opts.isLocked === 'function' ? opts.isLocked : (() => false);
        const minSubDur = Math.max(0.42, Number(opts.minSubDur) || 0.65);
        const edgeTrimMax = Math.max(0.24, Number(opts.edgeTrimMax) || 0.72);

        const dotEmb = (e1, e2) => {
            if (!Array.isArray(e1) || !Array.isArray(e2) || e1.length !== e2.length || e1.length === 0) return -1;
            let s = 0;
            for (let k = 0; k < e1.length; k += 1) s += e1[k] * e2[k];
            return s;
        };

        const findChangeSpanNear = (cp) => {
            let best = null;
            let bestDist = 0.08;
            for (let i = 0; i < rawChangeSpans.length; i += 1) {
                const sp = rawChangeSpans[i];
                const d = Math.abs(sp.tSec - cp);
                if (d < bestDist) {
                    bestDist = d;
                    best = sp;
                }
            }
            return best;
        };

        const findDominantTurn = (s0, s1) => {
            const sumByCls = new Map();
            const bestTurnByCls = new Map();
            let bestAny = null;
            let bestAnyOv = 0;
            for (let i = 0; i < turns.length; i += 1) {
                const tr = turns[i];
                if (!tr || !Number.isFinite(tr.startSec) || !Number.isFinite(tr.endSec)) continue;
                const ov = Math.min(s1, tr.endSec) - Math.max(s0, tr.startSec);
                if (ov <= 0.05) continue;
                if (ov > bestAnyOv) {
                    bestAnyOv = ov;
                    bestAny = tr;
                }
                const cKey = tr.cls !== undefined && tr.cls !== null ? tr.cls : `idx_${i}`;
                sumByCls.set(cKey, (sumByCls.get(cKey) || 0) + ov);
                const prevBest = bestTurnByCls.get(cKey);
                if (!prevBest || ov > prevBest.ov) {
                    bestTurnByCls.set(cKey, { tr, ov });
                }
            }
            let winCls = null;
            let winSum = 0;
            for (const [cKey, totalOv] of sumByCls.entries()) {
                if (totalOv > winSum) {
                    winSum = totalOv;
                    winCls = cKey;
                }
            }
            if (winCls !== null && winSum >= 0.20) {
                const picked = bestTurnByCls.get(winCls);
                return picked ? picked.tr : bestAny;
            }
            return bestAnyOv >= 0.20 ? bestAny : null;
        };

        const out = [];
        const preserveCueOwnership = Boolean(opts && opts.preserveCueOwnership);
        const refCues = Array.isArray(opts && opts.cues) ? opts.cues : null;
        for (let i = 0; i < segments.length; i += 1) {
            const seg = segments[i];
            const overlapsWin = seg.end > winStart + 0.05 && seg.start < winEnd - 0.05;
            if (!overlapsWin || seg.speakerAnalyzed || lockedChecker(seg)) {
                out.push(seg);
                continue;
            }

            if (preserveCueOwnership && Array.isArray(seg.cueIndices) && seg.cueIndices.length > 0) {
                const fullyInsideOwned = seg.start >= winStart - 0.10 && seg.end <= winEnd + 0.15;
                const isAudioAlignedSeg = Boolean(
                    seg.audioAligned
                    || (refCues && seg.cueIndices.every((ci) => refCues[ci] && refCues[ci].audioAligned))
                );
                if (isAudioAlignedSeg) {
                    const domCand = findDominantTurn(seg.start, seg.end);
                    const prevObsOv = seg.speakerObs && Number.isFinite(seg.speakerObs.startSec) && Number.isFinite(seg.speakerObs.endSec)
                        ? Math.max(0, Math.min(seg.end, seg.speakerObs.endSec) - Math.max(seg.start, seg.speakerObs.startSec))
                        : 0;
                    const candOv = domCand && Number.isFinite(domCand.startSec) && Number.isFinite(domCand.endSec)
                        ? Math.max(0, Math.min(seg.end, domCand.endSec) - Math.max(seg.start, domCand.startSec))
                        : 0;
                    const domOwned = (prevObsOv > 0 && candOv < prevObsOv - 0.15) ? seg.speakerObs : (domCand || seg.speakerObs || null);
                    const a0 = domOwned && Number.isFinite(domOwned.cleanStartSec)
                        ? Number(Math.max(seg.start, Math.min(seg.end - 0.25, domOwned.cleanStartSec)).toFixed(3))
                        : seg.start;
                    const a1 = domOwned && Number.isFinite(domOwned.cleanEndSec)
                        ? Number(Math.min(seg.end, Math.max(a0 + 0.25, domOwned.cleanEndSec)).toFixed(3))
                        : seg.end;
                    out.push({
                        ...seg,
                        audioAligned: true,
                        audioStartSec: a0,
                        audioEndSec: a1,
                        speakerAnalyzed: Boolean(fullyInsideOwned || seg.speakerAnalyzed),
                        speakerObs: domOwned
                    });
                    continue;
                }
                // Only split multi-cue segments cleanly along exact cue boundaries when opposite turns match a cue boundary.
                let didBoundarySplit = false;
                if (seg.cueIndices.length >= 2 && refCues && changePoints.length > 0) {
                    const splitCueGroups = [];
                    let curGroup = [seg.cueIndices[0]];
                    for (let gi = 1; gi < seg.cueIndices.length; gi += 1) {
                        const prevC = refCues[seg.cueIndices[gi - 1]];
                        const nextC = refCues[seg.cueIndices[gi]];
                        if (prevC && nextC) {
                            const bMid = (prevC.end + nextC.start) * 0.5;
                            const nearCp = changePoints.some((cp) => cp >= prevC.end - 0.45 && cp <= nextC.start + 0.45 && Math.abs(cp - bMid) <= 0.65);
                            const leftTurn = findDominantTurn(prevC.start, prevC.end);
                            const rightTurn = findDominantTurn(nextC.start, nextC.end);
                            const diffSpeaker = Boolean(
                                leftTurn && rightTurn
                                && (leftTurn.cls !== rightTurn.cls || dotEmb(leftTurn.emb, rightTurn.emb) < 0.52)
                            );
                            if (nearCp && diffSpeaker) {
                                splitCueGroups.push(curGroup);
                                curGroup = [seg.cueIndices[gi]];
                                continue;
                            }
                        }
                        curGroup.push(seg.cueIndices[gi]);
                    }
                    if (curGroup.length > 0) splitCueGroups.push(curGroup);
                    if (splitCueGroups.length > 1) {
                        didBoundarySplit = true;
                        for (let gIdx = 0; gIdx < splitCueGroups.length; gIdx += 1) {
                            const grp = splitCueGroups[gIdx];
                            const firstC = refCues[grp[0]];
                            const lastC = refCues[grp[grp.length - 1]];
                            if (!firstC || !lastC) continue;
                            const gStart = gIdx === 0 ? seg.start : Number(Math.max(seg.start, firstC.start - 0.04).toFixed(3));
                            const gEnd = gIdx === splitCueGroups.length - 1 ? seg.end : Number(Math.min(seg.end, lastC.end + 0.04).toFixed(3));
                            const gTurn = findDominantTurn(gStart, gEnd);
                            const gText = grp.map((ci) => String((refCues[ci] && refCues[ci].text) || '').trim()).filter(Boolean).join(' ').trim();
                            out.push({
                                ...seg,
                                start: gStart,
                                end: gEnd,
                                audioStartSec: gTurn && Number.isFinite(gTurn.cleanStartSec) ? Number(Math.max(gStart, gTurn.cleanStartSec).toFixed(3)) : gStart,
                                audioEndSec: gTurn && Number.isFinite(gTurn.cleanEndSec) ? Number(Math.min(gEnd, gTurn.cleanEndSec).toFixed(3)) : gEnd,
                                dur: Number(Math.max(0.30, gEnd - gStart).toFixed(3)),
                                cueStartIdx: grp[0],
                                cueEndIdx: grp[grp.length - 1],
                                cueIndices: grp,
                                text: gText || seg.text || '',
                                aiSpeakerTag: (firstC && firstC.aiSpeakerTag) || seg.aiSpeakerTag || '',
                                wasSplit: false,
                                speakerAnalyzed: Boolean(fullyInsideOwned),
                                speakerObs: gTurn || seg.speakerObs || null
                            });
                        }
                    }
                }
                if (!didBoundarySplit) {
                    const ownedCps = [];
                    if (changePoints.length > 0) {
                        for (let ci = 0; ci < changePoints.length; ci += 1) {
                            const cp = changePoints[ci];
                            if (cp <= seg.start + 0.65 || cp >= seg.end - 0.65) continue;
                            const lTurn = findDominantTurn(Math.max(seg.start, cp - 4.0), cp);
                            const rTurn = findDominantTurn(cp, Math.min(seg.end, cp + 4.0));
                            const distinct = Boolean(
                                lTurn && rTurn
                                && (lTurn.cls !== rTurn.cls || dotEmb(lTurn.emb, rTurn.emb) < 0.52)
                            );
                            if (distinct) ownedCps.push({ cp, lTurn, rTurn });
                        }
                    }

                    const fc = (refCues && Array.isArray(seg.cueIndices) && seg.cueIndices.length > 0)
                        ? refCues[seg.cueIndices[0]]
                        : null;
                    const textStr = String(seg.text || (fc && (fc.spokenText || fc.text)) || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
                    const srcStr = String((fc && (fc.origText || fc.sourceText)) || '').trim();
                    const aiTag = String(seg.aiSpeakerTag || (fc && fc.aiSpeakerTag) || '').trim().toUpperCase();
                    const aiGender = aiTag.startsWith('F') ? 'female' : (aiTag.startsWith('M') ? 'male' : '');
                    const lenRatio = (srcStr.length >= 40 && textStr.length > 0) ? (textStr.length / srcStr.length) : 1.0;

                    // Case A: Single interior cp where AI already absorbed the leading/trailing bleed into the adjacent cue
                    let handledSingleBleedTrim = false;
                    const segSpanDur = Math.max(0.3, seg.end - seg.start);
                    const isExplicitSplitTurn = Boolean(fc && Number.isFinite(fc.splitTurnIndex) && seg.cueIndices.length === 1);
                    if (ownedCps.length === 1 && textStr && !isExplicitSplitTurn) {
                        const { cp, lTurn, rTurn } = ownedCps[0];
                        const lGen = inferObsGender(lTurn);
                        const rGen = inferObsGender(rTurn);
                        const lDur = cp - seg.start;
                        const rDur = seg.end - cp;
                        const firstSentenceEnd = textStr.search(/[.?!](?:\s|$)/);
                        const hasEarlySentence = firstSentenceEnd > 3 && firstSentenceEnd < textStr.length * 0.42;
                        const bodyNoEndPunct = textStr.replace(/[.?!…]+$/, '');
                        const lastBreakIdx = Math.max(
                            bodyNoEndPunct.lastIndexOf('. '),
                            bodyNoEndPunct.lastIndexOf('? '),
                            bodyNoEndPunct.lastIndexOf('! ')
                        );
                        const hasLateSentence = lastBreakIdx >= Math.round(textStr.length * 0.42)
                            && (textStr.length - lastBreakIdx) >= 6;
                        if (rDur >= 1.05 && aiGender && rGen === aiGender && lGen && lGen !== aiGender && ((lDur <= 3.6 && lenRatio < 0.65 && lDur <= segSpanDur * 0.60) || (lDur <= Math.min(2.9, segSpanDur * 0.45) && !hasEarlySentence))) {
                            const span = findChangeSpanNear(cp);
                            const nextStart = Number(Math.max(seg.start, Math.min(seg.end - 0.65, (span && Number.isFinite(span.rightStartSec)) ? span.rightStartSec : (cp + 0.02))).toFixed(3));
                            const a1 = Number.isFinite(rTurn.cleanEndSec) ? Number(Math.min(seg.end, Math.max(nextStart + 0.25, rTurn.cleanEndSec)).toFixed(3)) : seg.end;
                            out.push({
                                ...seg,
                                start: nextStart,
                                audioStartSec: nextStart,
                                audioEndSec: a1,
                                dur: Number((seg.end - nextStart).toFixed(3)),
                                aiSpeakerTag: aiTag,
                                speakerSplitLocked: true,
                                speakerAnalyzed: Boolean(fullyInsideOwned),
                                speakerObs: rTurn || seg.speakerObs || null
                            });
                            handledSingleBleedTrim = true;
                        } else if (lDur >= 1.05 && aiGender && lGen === aiGender && rGen && rGen !== aiGender && ((rDur <= 3.6 && lenRatio < 0.65 && rDur <= segSpanDur * 0.60) || (rDur <= Math.min(2.9, segSpanDur * 0.45) && !hasLateSentence))) {
                            const span = findChangeSpanNear(cp);
                            const nextEnd = Number(Math.min(seg.end, Math.max(seg.start + 0.65, (span && Number.isFinite(span.leftEndSec)) ? span.leftEndSec : (cp - 0.02))).toFixed(3));
                            const a0 = Number.isFinite(lTurn.cleanStartSec) ? Number(Math.max(seg.start, Math.min(nextEnd - 0.25, lTurn.cleanStartSec)).toFixed(3)) : seg.start;
                            out.push({
                                ...seg,
                                end: nextEnd,
                                audioStartSec: a0,
                                audioEndSec: nextEnd,
                                dur: Number((nextEnd - seg.start).toFixed(3)),
                                aiSpeakerTag: aiTag,
                                speakerSplitLocked: true,
                                speakerAnalyzed: Boolean(fullyInsideOwned),
                                speakerObs: lTurn || seg.speakerObs || null
                            });
                            handledSingleBleedTrim = true;
                        }
                    }

                    // Case B: True mid-cue speaker alternation — split both audio span and text cleanly
                    if (!handledSingleBleedTrim && !isExplicitSplitTurn && ownedCps.length >= 1 && textStr.length >= 12) {
                        const rawCuts = [seg.start];
                        for (let ci = 0; ci < ownedCps.length; ci += 1) {
                            const cp = ownedCps[ci].cp;
                            if ((cp - rawCuts[rawCuts.length - 1]) >= 0.65 && (seg.end - cp) >= 0.65) {
                                rawCuts.push(cp);
                            }
                        }
                        rawCuts.push(seg.end);
                        // Collapse consecutive raw sub-spans that resolve to the same speaker/gender or noisy crowd overlap
                        // so a single speaker's sentence is NEVER chopped at commas/semicolons into multiple voices.
                        const cuts = [rawCuts[0]];
                        const isAiOwnedCue = Boolean(fc && fc.isAiTranslated);
                        const hasInternalSentenceBreak = /[.?!…]\s+\S/.test(textStr);
                        let prevDom = findDominantTurn(rawCuts[0], rawCuts[1]);
                        let prevSubGen = inferObsGender(prevDom);
                        let prevSubTag = (aiGender && prevSubGen && prevSubGen !== aiGender) ? '' : (aiTag || '');
                        for (let ci = 1; ci < rawCuts.length - 1; ci += 1) {
                            const nextDom = findDominantTurn(rawCuts[ci], rawCuts[ci + 1]);
                            const nextSubGen = inferObsGender(nextDom);
                            const nextSubTag = (aiGender && nextSubGen && nextSubGen !== aiGender) ? '' : (aiTag || '');
                            const sameCluster = Boolean(
                                prevDom && nextDom
                                && (
                                    (prevDom.cls === nextDom.cls && (dotEmb(prevDom.emb, nextDom.emb) >= 0.52 || prevSubGen === nextSubGen))
                                    || (prevSubGen && prevSubGen === nextSubGen)
                                )
                            );
                            const sameInconclusiveVoice = Boolean(
                                (!prevSubGen || !nextSubGen)
                                && prevSubGen === nextSubGen
                                && prevSubTag === nextSubTag
                            );
                            const singleSentenceInconclusive = Boolean(
                                !hasInternalSentenceBreak
                                && aiGender
                                && (!prevSubGen || !nextSubGen)
                                && (prevSubGen === aiGender || nextSubGen === aiGender)
                            );
                            const confirmedOppositeGender = Boolean(
                                prevSubGen && nextSubGen && prevSubGen !== nextSubGen
                                && (!prevDom || (prevDom.overlapRatio || 0) <= 0.10)
                                && (!nextDom || (nextDom.overlapRatio || 0) <= 0.10)
                            );
                            if (isAiOwnedCue ? confirmedOppositeGender : (!sameCluster && !sameInconclusiveVoice && !singleSentenceInconclusive)) {
                                cuts.push(rawCuts[ci]);
                                prevDom = nextDom;
                                prevSubGen = nextSubGen;
                                prevSubTag = nextSubTag;
                            }
                        }
                        cuts.push(seg.end);
                        if (cuts.length >= 3) {
                            const buildCutRatios = (cArr) => {
                                const spanDur = Math.max(0.5, cArr[cArr.length - 1] - cArr[0]);
                                const ratios = [];
                                for (let k = 1; k < cArr.length - 1; k += 1) {
                                    ratios.push((cArr[k] - cArr[0]) / spanDur);
                                }
                                return ratios;
                            };
                            const buildSubDurations = (cArr) => {
                                const durs = [];
                                for (let k = 0; k < cArr.length - 1; k += 1) {
                                    durs.push(Math.max(0.2, cArr[k + 1] - cArr[k]));
                                }
                                return durs;
                            };
                            const hasBadStub = (parts) => parts.some((pt, pIdx) => {
                                if (pIdx === parts.length - 1) return false;
                                const trimmed = String(pt || '').trim();
                                return !/[.?!…]$/.test(trimmed) && trimmed.split(/\s+/).filter(Boolean).length < 2;
                            });
                            let effCuts = cuts;
                            let cutRatios = buildCutRatios(effCuts);
                            const splitOptsFor = (cArr) => ({
                                allowWhitespaceFallback: false,
                                terminalPunctOnly: isAiOwnedCue,
                                subDurationsSec: buildSubDurations(cArr)
                            });
                            let splitTexts = splitTextForSpeakerTurn(textStr, cutRatios, splitOptsFor(effCuts));
                            // When a 3+ interval cue has a short edge turn already absorbed into adjacent cue text,
                            // trim that absorbed edge instead of dropping the whole multi-speaker split.
                            if (cuts.length >= 4) {
                                const trailDur = cuts[cuts.length - 1] - cuts[cuts.length - 2];
                                const leadDur = cuts[1] - cuts[0];
                                const fullValid = splitTexts.length === cuts.length - 1 && !hasBadStub(splitTexts);
                                const preferTrimTrail = trailDur <= 2.2 && (!fullValid || lenRatio < 0.78);
                                const preferTrimLead = !preferTrimTrail && leadDur <= 2.2 && (!fullValid || lenRatio < 0.78);
                                if (preferTrimTrail) {
                                    const trimCuts = cuts.slice(0, -1);
                                    const trimRatios = buildCutRatios(trimCuts);
                                    const trimSplits = splitTextForSpeakerTurn(textStr, trimRatios, splitOptsFor(trimCuts));
                                    if (trimSplits.length === trimCuts.length - 1 && !hasBadStub(trimSplits)) {
                                        effCuts = trimCuts;
                                        cutRatios = trimRatios;
                                        splitTexts = trimSplits;
                                    }
                                } else if (preferTrimLead) {
                                    const trimCuts = cuts.slice(1);
                                    const trimRatios = buildCutRatios(trimCuts);
                                    const trimSplits = splitTextForSpeakerTurn(textStr, trimRatios, splitOptsFor(trimCuts));
                                    if (trimSplits.length === trimCuts.length - 1 && !hasBadStub(trimSplits)) {
                                        effCuts = trimCuts;
                                        cutRatios = trimRatios;
                                        splitTexts = trimSplits;
                                    }
                                }
                            }
                            if (splitTexts.length === effCuts.length - 1 && !hasBadStub(splitTexts)) {
                                const origEndCeil = Number.isFinite(seg.slotMaxDur) ? (seg.start + seg.slotMaxDur) : (seg.end + 1.8);
                                for (let k = 0; k < splitTexts.length; k += 1) {
                                    const isFirstEdge = k === 0 && effCuts[0] === seg.start;
                                    const isFinalEdge = k === splitTexts.length - 1 && effCuts[effCuts.length - 1] === seg.end;
                                    const subStart = Number((isFirstEdge ? effCuts[k] : effCuts[k] + 0.02).toFixed(3));
                                    const subEnd = Number((isFinalEdge ? effCuts[k + 1] : effCuts[k + 1] - 0.02).toFixed(3));
                                    const subDur = Number(Math.max(0.35, subEnd - subStart).toFixed(3));
                                    if (subEnd - subStart < 0.35) continue;
                                    const domTurn = findDominantTurn(subStart, subEnd);
                                    const domGen = inferObsGender(domTurn);
                                    const subAiTag = (aiGender && domGen && domGen !== aiGender) ? '' : (aiTag || '');
                                    const isLastPart = k === splitTexts.length - 1;
                                    const subSlotMaxDur = isLastPart
                                        ? Number(Math.max(subDur, Math.min(subDur + 2.2, origEndCeil - subStart)).toFixed(3))
                                        : subDur;
                                    const a0 = domTurn && Number.isFinite(domTurn.cleanStartSec)
                                        ? Number(Math.max(subStart, Math.min(subEnd - 0.25, domTurn.cleanStartSec)).toFixed(3))
                                        : subStart;
                                    const a1 = domTurn && Number.isFinite(domTurn.cleanEndSec)
                                        ? Number(Math.min(subEnd, Math.max(a0 + 0.25, domTurn.cleanEndSec)).toFixed(3))
                                        : subEnd;
                                    const subInside = subStart >= winStart - 0.10 && subEnd <= winEnd + 0.15;
                                    out.push({
                                        ...seg,
                                        start: subStart,
                                        end: subEnd,
                                        audioStartSec: a0,
                                        audioEndSec: a1,
                                        dur: subDur,
                                        slotMaxDur: subSlotMaxDur,
                                        text: splitTexts[k],
                                        aiSpeakerTag: subAiTag,
                                        splitDetectedGender: domGen || '',
                                        wasSplit: false,
                                        speakerSplit: true,
                                        speakerSplitLocked: true,
                                        splitPartIndex: k,
                                        splitPartTotal: splitTexts.length,
                                        isLastSplitPart: isLastPart,
                                        splitFullCueText: textStr,
                                        splitCutRatios: cutRatios,
                                        speakerAnalyzed: Boolean(subInside),
                                        speakerObs: domTurn || seg.speakerObs || null
                                    });
                                }
                                didBoundarySplit = true;
                            }
                        }
                    }

                    if (!handledSingleBleedTrim && !didBoundarySplit) {
                        const domCand = findDominantTurn(seg.start, seg.end);
                        const prevObsOv = seg.speakerObs && Number.isFinite(seg.speakerObs.startSec) && Number.isFinite(seg.speakerObs.endSec)
                            ? Math.max(0, Math.min(seg.end, seg.speakerObs.endSec) - Math.max(seg.start, seg.speakerObs.startSec))
                            : 0;
                        const candOv = domCand && Number.isFinite(domCand.startSec) && Number.isFinite(domCand.endSec)
                            ? Math.max(0, Math.min(seg.end, domCand.endSec) - Math.max(seg.start, domCand.startSec))
                            : 0;
                        // Never overwrite an earlier wider turn observation with a narrow boundary-tail turn from the next window
                        const domOwned = (prevObsOv > 0 && candOv < prevObsOv - 0.15) ? seg.speakerObs : (domCand || seg.speakerObs || null);
                        const a0 = domOwned && Number.isFinite(domOwned.cleanStartSec)
                            ? Number(Math.max(seg.start, Math.min(seg.end - 0.25, domOwned.cleanStartSec)).toFixed(3))
                            : seg.start;
                        const a1 = domOwned && Number.isFinite(domOwned.cleanEndSec)
                            ? Number(Math.min(seg.end, Math.max(a0 + 0.25, domOwned.cleanEndSec)).toFixed(3))
                            : seg.end;
                        out.push({
                            ...seg,
                            audioStartSec: a0,
                            audioEndSec: a1,
                            speakerAnalyzed: Boolean(fullyInsideOwned || seg.speakerAnalyzed),
                            speakerObs: domOwned
                        });
                    }
                }
                continue;
            }

            let curStart = seg.start;
            let curEnd = seg.end;
            let audioLeftFloor = curStart;
            let audioRightCeil = curEnd;
            const relevantCps = changePoints.filter((cp) => cp > curStart + 0.02 && cp < curEnd - 0.02);

            // Trim edge bleed (0..0.72s) when subtitle boundary drifted slightly into adjacent speaker
            if (relevantCps.length > 0) {
                const leadDelta = relevantCps[0] - curStart;
                const remAfter = curEnd - relevantCps[0];
                const shouldTrimLead = leadDelta <= edgeTrimMax
                    && remAfter >= 0.72
                    && (leadDelta < minSubDur || leadDelta <= (curEnd - curStart) * 0.34);
                if (shouldTrimLead) {
                    const span = findChangeSpanNear(relevantCps[0]);
                    const nextVisual = Number((relevantCps[0] + 0.02).toFixed(3));
                    curStart = nextVisual;
                    audioLeftFloor = span && Number.isFinite(span.rightStartSec)
                        ? Math.max(nextVisual, span.rightStartSec)
                        : Number((relevantCps[0] + 0.05).toFixed(3));
                    relevantCps.shift();
                }
            }
            if (relevantCps.length > 0) {
                const lastCp = relevantCps[relevantCps.length - 1];
                const trailDelta = curEnd - lastCp;
                const remBefore = lastCp - curStart;
                const shouldTrimTrail = trailDelta <= edgeTrimMax
                    && remBefore >= 0.72
                    && (trailDelta < minSubDur || trailDelta <= (curEnd - curStart) * 0.34);
                if (shouldTrimTrail) {
                    const span = findChangeSpanNear(lastCp);
                    const prevVisual = Number((lastCp - 0.02).toFixed(3));
                    curEnd = prevVisual;
                    audioRightCeil = span && Number.isFinite(span.leftEndSec)
                        ? Math.min(prevVisual, span.leftEndSec)
                        : Number((lastCp - 0.05).toFixed(3));
                    relevantCps.pop();
                }
            }

            // Split interior speaker switches into pure single-speaker sub-segments
            const cuts = [curStart];
            for (let c = 0; c < relevantCps.length; c += 1) {
                const cp = relevantCps[c];
                const prevCut = cuts[cuts.length - 1];
                if ((cp - prevCut) >= minSubDur && (curEnd - cp) >= minSubDur) {
                    cuts.push(cp);
                }
            }
            cuts.push(curEnd);

            const splitSubCount = cuts.length - 1;
            for (let k = 0; k < splitSubCount; k += 1) {
                const subStart = Number((k === 0 ? cuts[k] : cuts[k] + 0.02).toFixed(3));
                const subEnd = Number((k === cuts.length - 2 ? cuts[k + 1] : cuts[k + 1] - 0.02).toFixed(3));
                if (subEnd - subStart < 0.32) continue;
                const domTurn = findDominantTurn(subStart, subEnd);
                const fullyInside = subStart >= winStart - 0.08 && subEnd <= winEnd + 0.08;
                const subWasSplit = Boolean(seg.wasSplit || splitSubCount > 1);

                let aStart = k === 0 ? Math.max(subStart, audioLeftFloor) : subStart;
                let aEnd = k === cuts.length - 2 ? Math.min(subEnd, audioRightCeil) : subEnd;
                if (k > 0) {
                    const leftSpan = findChangeSpanNear(cuts[k]);
                    aStart = Math.max(subStart, (leftSpan && Number.isFinite(leftSpan.rightStartSec)) ? leftSpan.rightStartSec : (cuts[k] + 0.06));
                }
                if (k < cuts.length - 2) {
                    const rightSpan = findChangeSpanNear(cuts[k + 1]);
                    aEnd = Math.min(subEnd, (rightSpan && Number.isFinite(rightSpan.leftEndSec)) ? rightSpan.leftEndSec : (cuts[k + 1] - 0.05));
                }
                if (domTurn) {
                    if (Number.isFinite(domTurn.cleanStartSec) && domTurn.cleanStartSec > aStart && domTurn.cleanStartSec < subEnd - 0.70) {
                        aStart = Math.max(aStart, domTurn.cleanStartSec);
                    }
                    if (Number.isFinite(domTurn.cleanEndSec) && domTurn.cleanEndSec < aEnd && domTurn.cleanEndSec > subStart + 0.70) {
                        aEnd = Math.min(aEnd, domTurn.cleanEndSec);
                    }
                }
                const minAudioKeep = Math.min(0.68, (subEnd - subStart) * 0.70);
                if (aEnd - aStart < minAudioKeep) {
                    aStart = subStart;
                    aEnd = subEnd;
                }

                out.push({
                    ...seg,
                    text: subWasSplit ? '' : (seg.text || ''),
                    wasSplit: subWasSplit,
                    start: subStart,
                    end: subEnd,
                    audioStartSec: Number(aStart.toFixed(3)),
                    audioEndSec: Number(aEnd.toFixed(3)),
                    dur: Number((subEnd - subStart).toFixed(3)),
                    // Mark analyzed ONLY when wholly inside this window; partial boundary segments must be completed by the next window
                    speakerAnalyzed: Boolean(fullyInside),
                    speakerObs: domTurn || seg.speakerObs || null
                });
            }
        }

        // Coalesce adjacent short (<2.25s) sub-segments proven to belong to the exact same speaker
        // with no speaker switch between them, preventing isolated short-clip voice cloning drift.
        const coalesced = [];
        for (let i = 0; i < out.length; i += 1) {
            const cur = out[i];
            if (coalesced.length > 0) {
                const prev = coalesced[coalesced.length - 1];
                const prevAnalyzed = Boolean(prev.speakerAnalyzed && prev.speakerObs);
                const curAnalyzed = Boolean(cur.speakerAnalyzed && cur.speakerObs);
                const gap = cur.start - prev.end;
                const combinedDur = cur.end - prev.start;
                const eitherShort = (prev.end - prev.start) < 2.25 || (cur.end - cur.start) < 2.25;
                const prevCuesKey = Array.isArray(prev.cueIndices) ? prev.cueIndices.join(',') : '';
                const curCuesKey = Array.isArray(cur.cueIndices) ? cur.cueIndices.join(',') : '';
                // Never coalesce a partial speakerSplit sub-segment across different cueIndices: doing so
                // drops speakerSplit and causes resolveLiveSegmentCues to absorb & duplicate neighbor cues!
                const splitOwnershipConflict = Boolean(
                    ((prev.speakerSplit || cur.speakerSplit) && prevCuesKey !== curCuesKey)
                    || prev.hasExplicitSplitTurn
                    || cur.hasExplicitSplitTurn
                    || prev.audioAligned
                    || cur.audioAligned
                    || prev.rebalancedScript
                    || cur.rebalancedScript
                );
                if (
                    !splitOwnershipConflict
                    && prevAnalyzed && curAnalyzed && eitherShort
                    && gap >= -0.05 && gap <= 1.25 && combinedDur <= 9.2
                    && !lockedChecker(prev) && !lockedChecker(cur)
                ) {
                    const resolveSegTag = (segObj) => {
                        const direct = String(segObj.aiSpeakerTag || '').trim().toUpperCase();
                        if (direct) return direct;
                        if (refCues && Array.isArray(segObj.cueIndices) && segObj.cueIndices.length > 0) {
                            const c0 = refCues[segObj.cueIndices[0]];
                            return String((c0 && c0.aiSpeakerTag) || '').trim().toUpperCase();
                        }
                        return '';
                    };
                    const hasSplitTurnCue = (segObj) => Boolean(
                        refCues && Array.isArray(segObj.cueIndices)
                        && segObj.cueIndices.some((ci) => refCues[ci] && Number.isFinite(refCues[ci].splitTurnIndex))
                    );
                    const prevAiTag = resolveSegTag(prev);
                    const curAiTag = resolveSegTag(cur);
                    const sameOrNoAiTag = !hasSplitTurnCue(prev) && !hasSplitTurnCue(cur)
                        && (!prevAiTag || !curAiTag || prevAiTag === curAiTag);
                    const hasBoundaryCp = changePoints.some((cp) => cp > prev.start + 0.15 && cp < cur.end - 0.15);
                    if (sameOrNoAiTag && !hasBoundaryCp) {
                        const sameTurn = prev.speakerObs.turnStartSec !== undefined
                            ? prev.speakerObs.turnStartSec === cur.speakerObs.turnStartSec
                            : (Math.abs((prev.speakerObs.startSec || 0) - (cur.speakerObs.startSec || 0)) < 0.05 && prev.speakerObs.cls === cur.speakerObs.cls);
                        const cosSim = dotEmb(prev.speakerObs.emb, cur.speakerObs.emb);
                        const oppLg = Number.isFinite(prev.speakerObs.genderLogit) && Number.isFinite(cur.speakerObs.genderLogit)
                            && ((prev.speakerObs.genderLogit >= 1.9 && cur.speakerObs.genderLogit <= 0.45)
                                || (cur.speakerObs.genderLogit >= 1.9 && prev.speakerObs.genderLogit <= 0.45));
                        if (!oppLg && (sameTurn || cosSim >= 0.60)) {
                            const prevText = String(prev.text || '').trim();
                            const curText = String(cur.text || '').trim();
                            const mergedText = prevText && curText ? `${prevText} ${curText}` : (prevText || curText);
                            const prevA0 = Number.isFinite(prev.audioStartSec) ? prev.audioStartSec : prev.start;
                            const curA1 = Number.isFinite(cur.audioEndSec) ? cur.audioEndSec : cur.end;
                            const bestObs = (cur.speakerObs.cleanSec || 0) > (prev.speakerObs.cleanSec || 0) ? cur.speakerObs : prev.speakerObs;
                            const mergedCueIndices = Array.isArray(prev.cueIndices) || Array.isArray(cur.cueIndices)
                                ? Array.from(new Set([...(prev.cueIndices || []), ...(cur.cueIndices || [])])).sort((a, b) => a - b)
                                : undefined;
                            coalesced[coalesced.length - 1] = {
                                ...prev,
                                end: cur.end,
                                audioStartSec: prevA0,
                                audioEndSec: curA1,
                                dur: Number((cur.end - prev.start).toFixed(3)),
                                text: mergedText,
                                ...(mergedCueIndices ? {
                                    cueIndices: mergedCueIndices,
                                    cueStartIdx: mergedCueIndices[0],
                                    cueEndIdx: mergedCueIndices[mergedCueIndices.length - 1]
                                } : {}),
                                speakerObs: bestObs
                            };
                            continue;
                        }
                    }
                }
            }
            coalesced.push(cur);
        }

        // Re-index and recalculate non-overlapping slotMaxDur boundaries cleanly
        for (let i = 0; i < coalesced.length; i += 1) {
            const s = coalesced[i];
            const nextStart = i + 1 < coalesced.length ? coalesced[i + 1].start : Infinity;
            const dur = Number(Math.max(0.30, s.end - s.start).toFixed(3));
            const nextBoundary = nextStart < Infinity ? Math.max(s.end, nextStart - 0.04) : (s.end + 2.0);
            const slotMaxDur = Number(Math.max(dur, Math.min(dur + 2.2, (nextBoundary - s.start) - 0.06)).toFixed(3));
            coalesced[i] = {
                ...s,
                segIdx: i,
                dur,
                slotMaxDur
            };
        }
        return coalesced;
    }

    /**
     * Finds the lowest-energy split timestamp in a buffered 16kHz PCM slice between minSec and maxSec
     * so un-captioned videos can still be chunked cleanly without chopping mid-word.
     */
    function findLowestEnergySplitOffset(pcm16, sampleRate = 16000, minSec = 8.5, maxSec = 14.0) {
        if (!pcm16 || pcm16.length === 0) return minSec;
        const totalSec = pcm16.length / sampleRate;
        if (totalSec <= minSec) return totalSec;
        const hiSec = Math.min(totalSec, maxSec);
        const winSamples = Math.max(320, Math.round(sampleRate * 0.16));
        const hopSamples = Math.max(160, Math.round(sampleRate * 0.04));
        const startSample = Math.max(0, Math.round(minSec * sampleRate));
        const endSample = Math.min(pcm16.length - winSamples, Math.round(hiSec * sampleRate));
        if (endSample <= startSample) return hiSec;

        let bestRms = Infinity;
        let bestCenterSample = Math.round(hiSec * sampleRate);
        for (let s = startSample; s <= endSample; s += hopSamples) {
            let sumSq = 0;
            for (let j = 0; j < winSamples; j += 1) {
                const v = pcm16[s + j];
                sumSq += v * v;
            }
            const rms = sumSq / winSamples;
            if (rms < bestRms) {
                bestRms = rms;
                bestCenterSample = s + Math.floor(winSamples / 2);
            }
        }
        return Number((bestCenterSample / sampleRate).toFixed(3));
    }

    function evaluateLiveWarmupWindow(opts) {
        const o = opts && typeof opts === 'object' ? opts : {};
        const segments = Array.isArray(o.segments) ? o.segments : [];
        const currentTime = Math.max(0, Number(o.currentTime) || 0);
        const readySet = o.readySet && typeof o.readySet.has === 'function' ? o.readySet : new Set();
        const failedSet = o.failedSet && typeof o.failedSet.has === 'function' ? o.failedSet : new Set();
        const buildSegKey = typeof o.buildSegKey === 'function'
            ? o.buildSegKey
            : ((seg) => String(seg && seg.segIdx !== undefined ? seg.segIdx : ''));
        const hasMseCoverage = typeof o.hasMseCoverage === 'function' ? o.hasMseCoverage : (() => false);
        const targetAheadSec = Math.max(8, Math.min(50, Number(o.targetAheadSec) || 35));
        const minContiguousSec = Math.max(5, Math.min(targetAheadSec, Number(o.minContiguousSec) || 30));
        const maxSegments = Math.max(2, Math.min(10, Number(o.maxSegments) || 7));
        const mseStallElapsedMs = Math.max(0, Number(o.mseStallElapsedMs) || 0);
        const mseGraceMs = Math.max(800, Number(o.mseGraceMs) || 2800);

        let startIdx = -1;
        if (segments.length > 0) {
            let lo = 0;
            let hi = segments.length;
            while (lo < hi) {
                const mid = (lo + hi) >> 1;
                if (segments[mid].end < currentTime) lo = mid + 1;
                else hi = mid;
            }
            if (lo < segments.length) {
                startIdx = lo;
            }
        }
        if (startIdx === -1) {
            return {
                needsWarmup: false,
                readyToPlay: true,
                startIdx: -1,
                requiredSegs: [],
                readyCount: 0,
                requiredCount: 0,
                contiguousReadyCount: 0,
                contiguousCoveredSec: 0,
                targetSec: targetAheadSec,
                firstMissingIdx: -1,
                firstMissingHasMse: false,
                blockedByMse: false
            };
        }

        const firstSeg = segments[startIdx];
        const anchorStart = Math.max(currentTime, firstSeg.start);
        const requiredSegs = [];
        let coveredSpanSec = 0;
        for (let k = startIdx; k < segments.length && requiredSegs.length < maxSegments; k += 1) {
            const seg = segments[k];
            requiredSegs.push(seg);
            coveredSpanSec = Math.max(coveredSpanSec, seg.end - anchorStart);
            if (coveredSpanSec >= targetAheadSec && requiredSegs.length >= 2) {
                break;
            }
        }

        let readyCount = 0;
        let readyDurationSec = 0;
        let contiguousReadyCount = 0;
        let contiguousFailedSkipped = 0;
        let contiguousBroken = false;
        let contiguousCoveredSec = 0;
        let firstMissing = null;
        for (let i = 0; i < requiredSegs.length; i += 1) {
            const seg = requiredSegs[i];
            const key = buildSegKey(seg);
            const isReady = readySet.has(key);
            const isFailed = !isReady && failedSet.has(key);
            if (isReady) {
                readyCount += 1;
                readyDurationSec += Math.max(0, seg.dur || (seg.end - seg.start));
            }
            if (!contiguousBroken) {
                if (isReady) {
                    contiguousReadyCount += 1;
                    contiguousCoveredSec = Math.max(contiguousCoveredSec, seg.end - anchorStart);
                } else if (isFailed) {
                    contiguousFailedSkipped += 1;
                } else {
                    contiguousBroken = true;
                    firstMissing = seg;
                }
            }
        }

        const firstKey = buildSegKey(firstSeg);
        const immediateReady = readySet.has(firstKey) || failedSet.has(firstKey);
        const immediateDistanceSec = Math.max(0, firstSeg.start - currentTime);
        const firstMissingHasMse = firstMissing ? Boolean(hasMseCoverage(firstMissing.start, firstMissing.end)) : true;

        let readyToPlay = false;
        if (!firstMissing) {
            readyToPlay = true;
        } else if (contiguousCoveredSec >= minContiguousSec && contiguousReadyCount >= 2) {
            readyToPlay = true;
        } else if (!firstMissingHasMse && mseStallElapsedMs >= mseGraceMs) {
            // Do not deadlock if YouTube stops buffering further MSE audio while paused
            if (contiguousReadyCount >= 1 || mseStallElapsedMs >= mseGraceMs + 700) {
                readyToPlay = true;
            }
        }

        return {
            needsWarmup: !readyToPlay && immediateDistanceSec <= 2.5,
            readyToPlay,
            immediateReady,
            immediateDistanceSec: Number(immediateDistanceSec.toFixed(2)),
            startIdx,
            requiredSegs,
            readyCount,
            requiredCount: requiredSegs.length,
            readyDurationSec: Number(readyDurationSec.toFixed(1)),
            contiguousReadyCount,
            contiguousFailedSkipped,
            contiguousCoveredSec: Number(contiguousCoveredSec.toFixed(1)),
            targetSec: Math.min(targetAheadSec, Math.round(coveredSpanSec || targetAheadSec)),
            firstMissingIdx: firstMissing ? firstMissing.segIdx : -1,
            firstMissingHasMse,
            blockedByMse: Boolean(firstMissing && !firstMissingHasMse)
        };
    }

    /**
     * Splits a translated Live segment transcript into readable 1-2 line subtitle cues aligned
     * to the exact millisecond voiced speech spans of the final played Turkish PCM audio.
     */
    function buildLiveSubtitleCues(opts) {
        const o = opts && typeof opts === 'object' ? opts : {};
        const cleanOut = String(o.outputText || '').replace(/\s+/g, ' ').trim();
        if (!cleanOut) return [];
        const cleanIn = String(o.inputText || '').replace(/\s+/g, ' ').trim();
        const segStart = Math.max(0, Number(o.segStart) || 0);
        const leadDelay = Math.max(0, Number(o.leadDelaySec) || 0);
        const speechAnchorStart = Math.max(0, Number.isFinite(Number(o.speechAnchorSec)) ? Number(o.speechAnchorSec) : (segStart + leadDelay));
        const segEnd = Number.isFinite(Number(o.segEnd)) && Number(o.segEnd) > speechAnchorStart
            ? Number(o.segEnd)
            : (speechAnchorStart + Math.max(0.4, Number(o.audioDurationSec) || 2.0));
        const audioDur = Math.max(0.35, Number(o.audioDurationSec) || (segEnd - speechAnchorStart));
        const maxChars = Math.max(32, Math.min(220, Number(o.maxCharsPerCue) || 88));

        // 1. Split on sentence boundaries first (including CJK 。！？, Arabic ؟, Devanagari ।), then sub-split long sentences cleanly
        const rawSentences = cleanOut.split(/(?:(?<=[.!?…]["'”’)\]]*)\s+|(?<=[。！？؟।]["'”’)\]」』）】»]*)\s*)/).map((s) => s.trim()).filter(Boolean);
        const phrases = [];
        for (let i = 0; i < rawSentences.length; i += 1) {
            const sent = rawSentences[i];
            if (sent.length <= maxChars) {
                phrases.push(sent);
                continue;
            }
            const clauses = sent.split(/(?:(?<=[,;:])\s+|(?<=[、，；：،؛])\s*)/).map((s) => s.trim()).filter(Boolean);
            let acc = '';
            const flushBalanced = (text) => {
                const words = text.split(/\s+/).filter(Boolean);
                if (text.length <= maxChars) {
                    if (text) phrases.push(text);
                    return;
                }
                if (words.length <= 1) {
                    const pieceCount = Math.max(2, Math.ceil(text.length / maxChars));
                    const step = Math.ceil(text.length / pieceCount);
                    for (let ci = 0; ci < text.length; ci += step) {
                        const chunk = text.slice(ci, ci + step).trim();
                        if (chunk) phrases.push(chunk);
                    }
                    return;
                }
                const targetCount = Math.max(2, Math.ceil(text.length / maxChars));
                const targetLen = text.length / targetCount;
                let cur = '';
                for (let w = 0; w < words.length; w += 1) {
                    const cand = cur ? `${cur} ${words[w]}` : words[w];
                    if (cur && cand.length > maxChars && cur.length >= targetLen * 0.55) {
                        phrases.push(cur);
                        cur = words[w];
                    } else {
                        cur = cand;
                    }
                }
                if (cur) phrases.push(cur);
            };
            for (let c = 0; c < clauses.length; c += 1) {
                const cl = clauses[c];
                if (!acc) {
                    if (cl.length > maxChars) flushBalanced(cl);
                    else acc = cl;
                } else if (`${acc} ${cl}`.length <= maxChars) {
                    acc = `${acc} ${cl}`;
                } else {
                    phrases.push(acc);
                    if (cl.length > maxChars) {
                        flushBalanced(cl);
                        acc = '';
                    } else {
                        acc = cl;
                    }
                }
            }
            if (acc) phrases.push(acc);
        }
        if (phrases.length === 0) return [];

        // Merge tiny trailing 1-3 word orphan phrase into previous if reasonable
        if (phrases.length >= 2) {
            const last = phrases[phrases.length - 1];
            const prev = phrases[phrases.length - 2];
            const lastWords = last.split(/\s+/).filter(Boolean).length;
            if ((last.length <= 24 || lastWords <= 3) && !SENTENCE_TERMINAL_RE.test(prev) && (prev.length + 1 + last.length) <= maxChars + 18) {
                phrases[phrases.length - 2] = `${prev} ${last}`;
                phrases.pop();
            }
        }

        // 2. Build monotonic voiced timeline from measured 10ms speechSpans of final played PCM
        const validSpans = [];
        if (Array.isArray(o.speechSpans)) {
            for (let i = 0; i < o.speechSpans.length; i += 1) {
                const sp = o.speechSpans[i];
                if (!sp || !Number.isFinite(sp.startSec) || !Number.isFinite(sp.endSec)) continue;
                const s0 = Math.max(0, Math.min(audioDur, sp.startSec));
                const s1 = Math.max(s0, Math.min(audioDur, sp.endSec));
                if (s1 - s0 >= 0.04) validSpans.push({ startSec: s0, endSec: s1 });
            }
        }
        const spans = validSpans.length > 0 ? validSpans : [{ startSec: 0, endSec: audioDur }];
        let totalVoicedSec = 0;
        for (let i = 0; i < spans.length; i += 1) {
            totalVoicedSec += (spans[i].endSec - spans[i].startSec);
        }
        if (totalVoicedSec <= 0.05) {
            spans.length = 0;
            spans.push({ startSec: 0, endSec: audioDur });
            totalVoicedSec = audioDur;
        }

        const voicedPosToAudioSec = (vPos, snapToNextSpanOnStart) => {
            const clamped = Math.max(0, Math.min(totalVoicedSec, vPos));
            let acc = 0;
            for (let i = 0; i < spans.length; i += 1) {
                const sp = spans[i];
                const len = sp.endSec - sp.startSec;
                if (clamped < acc + len - 0.0005 || i === spans.length - 1) {
                    return sp.startSec + Math.max(0, Math.min(len, clamped - acc));
                }
                if (Math.abs(clamped - (acc + len)) <= 0.0005) {
                    return snapToNextSpanOnStart && i + 1 < spans.length ? spans[i + 1].startSec : sp.endSec;
                }
                acc += len;
            }
            return spans[spans.length - 1].endSec;
        };

        // 3. Distribute phrases proportionally by spoken character weight and snap phrase
        // boundaries to nearby acoustic silence gaps between speechSpans for ms-accurate alignment
        const phraseWeights = phrases.map((p) => {
            const spokenChars = p.replace(/[\s.,!?;:'"“”‘’()\-–—]+/g, '').length;
            return Math.max(4, spokenChars + 2.5);
        });
        const totalWeight = phraseWeights.reduce((a, b) => a + b, 0);

        const spanBoundaries = [];
        let spanVoicedAcc = 0;
        for (let s = 0; s < spans.length - 1; s += 1) {
            spanVoicedAcc += (spans[s].endSec - spans[s].startSec);
            const gapSec = Math.max(0, spans[s + 1].startSec - spans[s].endSec);
            if (gapSec >= 0.06) {
                spanBoundaries.push({ voicedPos: spanVoicedAcc, gapSec, used: false });
            }
        }

        const vBounds = new Array(phrases.length + 1);
        vBounds[0] = 0;
        vBounds[phrases.length] = totalVoicedSec;
        let weightAcc = 0;
        for (let i = 1; i < phrases.length; i += 1) {
            weightAcc += phraseWeights[i - 1];
            const rawV = (weightAcc / totalWeight) * totalVoicedSec;
            const prevPhrase = phrases[i - 1];
            const isSentenceEnd = SENTENCE_TERMINAL_RE.test(prevPhrase);
            const tol = isSentenceEnd
                ? Math.min(0.65, totalVoicedSec * 0.18)
                : Math.min(0.35, totalVoicedSec * 0.11);
            let bestBoundary = null;
            let bestScore = Infinity;
            for (let b = 0; b < spanBoundaries.length; b += 1) {
                const cand = spanBoundaries[b];
                if (cand.used) continue;
                if (cand.voicedPos <= vBounds[i - 1] + 0.08 || cand.voicedPos >= totalVoicedSec - 0.08) continue;
                const dist = Math.abs(cand.voicedPos - rawV);
                if (dist > tol) continue;
                const score = dist - Math.min(0.22, cand.gapSec * 0.25);
                if (score < bestScore) {
                    bestScore = score;
                    bestBoundary = cand;
                }
            }
            if (bestBoundary) {
                bestBoundary.used = true;
                vBounds[i] = bestBoundary.voicedPos;
            } else {
                vBounds[i] = Math.max(vBounds[i - 1] + 0.05, Math.min(totalVoicedSec - 0.05, rawV));
            }
        }

        // Optional proportional split of original inputText for Dual-Subtitle mode
        const inWords = cleanIn ? cleanIn.split(/\s+/).filter(Boolean) : [];
        let inWordCursor = 0;
        let cumWeight = 0;
        const cues = [];

        for (let i = 0; i < phrases.length; i += 1) {
            const pText = phrases[i];
            const w = phraseWeights[i];
            const vStart = vBounds[i];
            cumWeight += w;
            const vEnd = vBounds[i + 1];

            let cStart = Number((speechAnchorStart + voicedPosToAudioSec(vStart, true)).toFixed(3));
            let cEnd = Number((speechAnchorStart + voicedPosToAudioSec(vEnd, false)).toFixed(3));
            if (cues.length > 0 && cStart < cues[cues.length - 1].end) {
                cStart = cues[cues.length - 1].end;
            }
            if (cEnd <= cStart + 0.08) {
                cEnd = Number((cStart + 0.12).toFixed(3));
            }

            // Compute exact per-word karaoke timings mapped onto real voiced spans inside each phrase
            const pWords = pText.split(/\s+/).filter(Boolean);
            const wordWeights = pWords.map((wd) => Math.max(1.5, wd.replace(/[^\p{L}\p{N}]+/gu, '').length + 0.8));
            const sumWW = wordWeights.reduce((a, b) => a + b, 0) || 1;
            const phraseVoicedLen = Math.max(0.02, vEnd - vStart);
            let wAcc = 0;
            const words = [];
            for (let wi = 0; wi < pWords.length; wi += 1) {
                const wv0 = vStart + (wAcc / sumWW) * phraseVoicedLen;
                wAcc += wordWeights[wi];
                const wv1 = vStart + (wAcc / sumWW) * phraseVoicedLen;
                let ws = Number((speechAnchorStart + voicedPosToAudioSec(wv0, true)).toFixed(3));
                let we = Number((speechAnchorStart + voicedPosToAudioSec(wv1, false)).toFixed(3));
                if (words.length > 0 && ws < words[words.length - 1].end) {
                    ws = words[words.length - 1].end;
                }
                if (ws < cStart) ws = cStart;
                if (we < ws + 0.03) we = Number((ws + 0.03).toFixed(3));
                if (we > cEnd) we = cEnd;
                words.push({ text: pWords[wi], start: ws, end: Math.max(ws + 0.02, we) });
            }

            let secondaryText = '';
            if (inWords.length > 0) {
                let targetInEnd = inWords.length;
                if (i < phrases.length - 1) {
                    const rawTarget = Math.min(inWords.length, Math.max(inWordCursor + 1, Math.round((cumWeight / totalWeight) * inWords.length)));
                    const minEnd = Math.min(inWords.length - 1, inWordCursor + 1);
                    const maxEnd = Math.max(minEnd, Math.min(inWords.length - 1, rawTarget + 3));
                    const searchStart = Math.max(minEnd, rawTarget - 3);
                    let bestEnd = rawTarget;
                    let bestScore = Infinity;
                    for (let cand = searchStart; cand <= maxEnd; cand += 1) {
                        let score = Math.abs(cand - rawTarget) * 10;
                        const endW = inWords[cand - 1] || '';
                        const nextW = (inWords[cand] || '').toLowerCase().replace(/^["'(]+/, '');
                        if (/[.!?…]["')]*$/.test(endW)) score -= 32;
                        else if (/[,;:—–-]["')]*$/.test(endW)) score -= 22;
                        if (/^(?:and|but|or|so|because|that|which|who|when|while|if|although|though|however|ve|ama|fakat|çünkü|ancak)$/.test(nextW)) {
                            score -= 12;
                        }
                        if (score < bestScore) {
                            bestScore = score;
                            bestEnd = cand;
                        }
                    }
                    targetInEnd = bestEnd;
                }
                if (targetInEnd > inWordCursor) {
                    secondaryText = inWords.slice(inWordCursor, targetInEnd).join(' ');
                    inWordCursor = targetInEnd;
                }
            }

            cues.push({
                start: cStart,
                end: cEnd,
                text: pText,
                secondaryText,
                words,
                isLive: true
            });
        }
        return cues;
    }

    /**
     * Resolves the exact cue slice and script owned by `segs[idx]` with strict 1-to-1
     * cue ownership (no cue dropped by split ratios and no boundary cue duplicated).
     */
    function resolveLiveSegmentCues(segs, idx, cues, opts = {}) {
        const seg = Array.isArray(segs) ? segs[idx] : null;
        if (!seg) {
            return { script: '', origText: '', nextStartSec: Infinity, slotMaxDur: 0, cueIndices: [], waitingForAi: false, allAlreadySpoken: false };
        }
        const nextSeg = idx + 1 < segs.length ? segs[idx + 1] : null;
        const nextStartSec = nextSeg ? nextSeg.start : Infinity;
        const slotMaxDur = nextStartSec < Infinity
            ? Math.max(seg.end - seg.start, Math.min(20, (nextStartSec - seg.start) - 0.04))
            : (Number(seg.slotMaxDur) || (seg.end - seg.start + 1.8));
        const dispatchedSet = opts && opts.dispatchedCueSet instanceof Set ? opts.dispatchedCueSet : null;
        const requireTranslated = Boolean(opts && opts.requireTranslated);

        if ((seg.speakerSplit === true || seg.rebalancedScript === true) && typeof seg.text === 'string' && seg.text.trim()) {
            const cIdxs = Array.isArray(seg.cueIndices) ? seg.cueIndices : [];
            const ownedList = [];
            const activeOwnedList = [];
            let waitAi = false;
            let alreadyCnt = 0;
            if (Array.isArray(cues) && cues.length > 0) {
                for (let j = 0; j < cIdxs.length; j += 1) {
                    const ci = cIdxs[j];
                    const c = cues[ci];
                    if (!c || !Number.isFinite(c.start) || !Number.isFinite(c.end) || c.end <= c.start) continue;
                    ownedList.push(ci);
                    if (requireTranslated && !c.isAiTranslated && !c.spokenText) {
                        waitAi = true;
                    } else if (seg.rebalancedScript === true && dispatchedSet && dispatchedSet.has(ci)) {
                        alreadyCnt += 1;
                    } else {
                        activeOwnedList.push(ci);
                    }
                }
            }
            const splitTxt = seg.text.trim();
            const allRebalancedSpoken = Boolean(seg.rebalancedScript === true && ownedList.length > 0 && alreadyCnt === ownedList.length);
            return {
                script: (waitAi || allRebalancedSpoken) ? '' : splitTxt,
                origText: '',
                nextStartSec,
                slotMaxDur,
                cueIndices: (!waitAi && (seg.rebalancedScript === true ? !allRebalancedSpoken : seg.isLastSplitPart))
                    ? (seg.rebalancedScript === true ? activeOwnedList : ownedList)
                    : [],
                ownedCueIndices: ownedList,
                waitingForAi: waitAi,
                allAlreadySpoken: allRebalancedSpoken,
                isSplitScript: !waitAi && !allRebalancedSpoken
            };
        }

        const parts = [];
        const origParts = [];
        const ownedIndices = [];
        const activeIndices = [];
        let waitingForAi = false;
        let allOwnedValid = 0;
        let alreadySpokenCount = 0;

        const acceptCueIndex = (ci) => {
            const c = cues[ci];
            if (!c || !Number.isFinite(c.start) || !Number.isFinite(c.end) || c.end <= c.start) return;
            const spokenField = typeof c.spokenText === 'string' ? c.spokenText : '';
            const tClean = String(spokenField || c.text || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
            if (!tClean) return;
            allOwnedValid += 1;
            ownedIndices.push(ci);
            if (requireTranslated && !c.isAiTranslated && !spokenField) {
                waitingForAi = true;
                return;
            }
            if (dispatchedSet && dispatchedSet.has(ci)) {
                alreadySpokenCount += 1;
                return;
            }
            activeIndices.push(ci);
            parts.push(tClean);
            const oClean = String(c.origText || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
            if (oClean) origParts.push(oClean);
        };

        if (Array.isArray(cues) && cues.length > 0) {
            if (Array.isArray(seg.cueIndices) && seg.cueIndices.length > 0) {
                for (let j = 0; j < seg.cueIndices.length; j += 1) {
                    acceptCueIndex(seg.cueIndices[j]);
                }
            } else {
                // Fallback for segments without cueIndices: assign each cue to at most ONE segment (max overlap / midpoint).
                for (let ci = 0; ci < cues.length; ci += 1) {
                    const c = cues[ci];
                    if (!c || !Number.isFinite(c.start) || !Number.isFinite(c.end) || c.end <= c.start) continue;
                    if (c.end < seg.start - 0.15) continue;
                    if (c.start > seg.end + 0.15) break;
                    const ov = Math.min(c.end, seg.end) - Math.max(c.start, seg.start);
                    if (ov <= 0.04) continue;
                    let bestIdx = idx;
                    let bestOv = ov;
                    const mid = (c.start + c.end) * 0.5;
                    for (let k = Math.max(0, idx - 2); k <= Math.min(segs.length - 1, idx + 2); k += 1) {
                        const sk = segs[k];
                        if (!sk) continue;
                        if (mid >= sk.start && mid <= sk.end) {
                            bestIdx = k;
                            break;
                        }
                        const kov = Math.min(c.end, sk.end) - Math.max(c.start, sk.start);
                        if (kov > bestOv + 0.001 || (Math.abs(kov - bestOv) <= 0.001 && k < bestIdx)) {
                            bestOv = kov;
                            bestIdx = k;
                        }
                    }
                    if (bestIdx === idx) {
                        acceptCueIndex(ci);
                    }
                }
            }
        }

        let joinedScript = '';
        for (let k = 0; k < parts.length; k += 1) {
            if (k === 0) {
                joinedScript = parts[0];
            } else {
                if (LOWERCASE_START_RE.test(parts[k])) {
                    joinedScript = joinedScript.replace(/(?:\.\.\.|…)\s*$/, '').trim();
                }
                joinedScript = `${joinedScript} ${parts[k]}`;
            }
        }
        return {
            script: joinedScript.replace(/\s+/g, ' ').trim(),
            origText: origParts.join(' ').trim(),
            nextStartSec,
            slotMaxDur,
            cueIndices: activeIndices,
            ownedCueIndices: ownedIndices,
            waitingForAi,
            allAlreadySpoken: allOwnedValid > 0 && alreadySpokenCount >= allOwnedValid && activeIndices.length === 0
        };
    }

    /**
     * Snaps drifted caption/segment timestamps onto real 10ms speech envelope bounds inside
     * an analyzed MSE audio window so Gemini 4 Live receives exact spoken audio without leading
     * silence or chopped sentence tails.
     */
    function alignCuesAndSegmentsToSpeech(cues, segments, analysis, opts = {}) {
        const result = { snappedCueCount: 0, snappedSegCount: 0, snaps: [] };
        if (!Array.isArray(cues) || cues.length === 0 || !analysis || typeof analysis !== 'object') {
            return result;
        }
        const winStart = Number(analysis.winStartSec);
        const winEnd = Number(analysis.winEndSec);
        const rawSpans = Array.isArray(analysis.speechSpans) ? analysis.speechSpans : [];
        if (!Number.isFinite(winStart) || !Number.isFinite(winEnd) || rawSpans.length === 0) {
            return result;
        }
        const spans = rawSpans
            .filter((sp) => sp && Number.isFinite(sp.startSec) && Number.isFinite(sp.endSec) && sp.endSec > sp.startSec)
            .slice()
            .sort((a, b) => a.startSec - b.startSec);
        if (spans.length === 0) return result;

        const changePoints = Array.isArray(analysis.changePoints)
            ? analysis.changePoints.filter((cp) => Number.isFinite(cp)).slice().sort((a, b) => a - b)
            : [];
        const changeSpans = Array.isArray(analysis.changeSpans)
            ? analysis.changeSpans.filter((sp) => sp && Number.isFinite(sp.tSec)).slice().sort((a, b) => a.tSec - b.tSec)
            : [];
        const analysisTurns = Array.isArray(analysis.turns)
            ? analysis.turns.filter((tr) => tr && Number.isFinite(tr.startSec) && Number.isFinite(tr.endSec))
            : [];
        const isSegLocked = typeof opts.isSegLocked === 'function' ? opts.isSegLocked : (() => false);
        const isCueLocked = typeof opts.isCueLocked === 'function' ? opts.isCueLocked : (() => false);
        const companionCues = Array.isArray(opts.companionCues) ? opts.companionCues : null;
        const companionSegments = Array.isArray(opts.companionSegments) ? opts.companionSegments : null;

        const tagGenderOf = (cueObj) => {
            const tg = String((cueObj && cueObj.aiSpeakerTag) || '').trim().toUpperCase();
            if (tg.startsWith('F')) return 'female';
            if (tg.startsWith('M')) return 'male';
            return '';
        };
        const dotEmb = (e1, e2) => {
            if (!Array.isArray(e1) || !Array.isArray(e2) || e1.length !== e2.length || e1.length === 0) return -1;
            let s = 0;
            for (let k = 0; k < e1.length; k += 1) s += e1[k] * e2[k];
            return s;
        };

        // Track which cues belong to locked segments so we never shift active/playing cues
        const lockedCueSet = new Set();
        if (Array.isArray(segments)) {
            for (let si = 0; si < segments.length; si += 1) {
                const seg = segments[si];
                if (!seg || !isSegLocked(seg)) continue;
                const cIdxs = Array.isArray(seg.cueIndices) ? seg.cueIndices : [];
                for (let j = 0; j < cIdxs.length; j += 1) lockedCueSet.add(cIdxs[j]);
            }
        }
        const cueLocked = (ci) => lockedCueSet.has(ci) || isCueLocked(ci, cues[ci]);

        const syncCompanionAt = (ci, newS, newE) => {
            const c = cues[ci];
            if (!c) return;
            if (!Number.isFinite(c.origStart)) c.origStart = c.start;
            if (!Number.isFinite(c.origEnd)) c.origEnd = c.end;
            c.start = newS;
            c.end = newE;
            c.startMs = Math.round(newS * 1000);
            c.endMs = Math.round(newE * 1000);
            c.speechAligned = true;
            if (companionCues && companionCues.length === cues.length && companionCues[ci]) {
                const cc = companionCues[ci];
                if (!Number.isFinite(cc.origStart)) cc.origStart = cc.start;
                if (!Number.isFinite(cc.origEnd)) cc.origEnd = cc.end;
                cc.start = newS;
                cc.end = newE;
                cc.startMs = c.startMs;
                cc.endMs = c.endMs;
                cc.speechAligned = true;
            }
            if (companionSegments && companionSegments.length === cues.length && companionSegments[ci]) {
                const cs = companionSegments[ci];
                cs.start = newS;
                cs.end = newE;
                cs.words = [];
            }
        };

        const snappedCueIdxSet = new Set();
        const recordSnap = (ci) => {
            const c = cues[ci];
            if (!c || snappedCueIdxSet.has(ci)) return;
            snappedCueIdxSet.add(ci);
            result.snappedCueCount += 1;
            result.snaps.push({
                cueNum: (c.index || (ci + 1)),
                origStart: Number.isFinite(c.origStart) ? c.origStart : c.start,
                origEnd: Number.isFinite(c.origEnd) ? c.origEnd : c.end,
                start: c.start,
                end: c.end
            });
        };

        const boundarySnappedLeft = new Set();
        const boundarySnappedRight = new Set();

        // PASS 1: Cross-speaker acoustic millisecond boundary snapping.
        // Whenever two adjacent cues belong to different speakers and PyAnnote+ECAPA+WeSpeaker
        // located a matching speaker-change transition within [-2.3s .. +2.4s] of the caption boundary,
        // lock BOTH cues directly onto the real spoken millisecond handoff so subtitles & dubbing never drift.
        if (changeSpans.length > 0 && analysisTurns.length > 0) {
            const findTurnEndingNear = (tSec) => {
                let best = null;
                let bestD = 0.65;
                for (let k = 0; k < analysisTurns.length; k += 1) {
                    const tr = analysisTurns[k];
                    if (tr.startSec >= tSec - 0.15) continue;
                    const d = Math.abs(tr.endSec - tSec);
                    if (d < bestD) {
                        bestD = d;
                        best = tr;
                    }
                }
                return best;
            };
            const findTurnStartingNear = (tSec) => {
                let best = null;
                let bestD = 0.65;
                for (let k = 0; k < analysisTurns.length; k += 1) {
                    const tr = analysisTurns[k];
                    if (tr.endSec <= tSec + 0.15) continue;
                    const d = Math.abs(tr.startSec - tSec);
                    if (d < bestD) {
                        bestD = d;
                        best = tr;
                    }
                }
                return best;
            };

            // PASS 0: Joint monotonic alignment for intra-cue multi-turn groups (sharing parentCueIndex,
            // e.g. 3-4 rapid F->M->F->M turns inside one 10-16s caption). Solving all internal boundaries
            // simultaneously prevents middle short turns from failing negative-width checks before their right neighbor shifts.
            for (let gStart = 0; gStart < cues.length; ) {
                const c0 = cues[gStart];
                if (!c0 || c0.audioAligned || !Number.isFinite(c0.parentCueIndex)) {
                    gStart += 1;
                    continue;
                }
                let gEnd = gStart;
                while (gEnd + 1 < cues.length && cues[gEnd + 1] && cues[gEnd + 1].parentCueIndex === c0.parentCueIndex) {
                    gEnd += 1;
                }
                const gLen = gEnd - gStart + 1;
                if (gLen >= 3 && gLen <= 6) {
                    const gFirst = cues[gStart];
                    const gLast = cues[gEnd];
                    let anyLocked = false;
                    for (let m = gStart; m <= gEnd; m += 1) {
                        if (cueLocked(m)) { anyLocked = true; break; }
                    }
                    if (!anyLocked && gFirst.start >= winStart - 0.35 && gLast.end <= winEnd + 0.35) {
                        const candLists = [];
                        let allHaveCands = true;
                        for (let b = 0; b < gLen - 1; b += 1) {
                            const cL = cues[gStart + b];
                            const cR = cues[gStart + b + 1];
                            const origB = (cL.end + cR.start) * 0.5;
                            const lTagGen = tagGenderOf(cL);
                            const rTagGen = tagGenderOf(cR);
                            const oppG = Boolean(lTagGen && rTagGen && lTagGen !== rTagGen);
                            const list = [];
                            for (let k = 0; k < changeSpans.length; k += 1) {
                                const sp = changeSpans[k];
                                const delta = sp.tSec - origB;
                                if (delta < -3.20 || delta > 3.50) continue;
                                if (sp.tSec <= gFirst.start + 0.38 || sp.tSec >= gLast.end - 0.38) continue;
                                const lTurn = findTurnEndingNear(sp.tSec);
                                const rTurn = findTurnStartingNear(sp.tSec);
                                if (!lTurn || !rTurn) continue;
                                const lGen = inferObsGender(lTurn);
                                const rGen = inferObsGender(rTurn);
                                const distinct = lTurn.cls !== rTurn.cls || (Array.isArray(lTurn.emb) && Array.isArray(rTurn.emb) && dotEmb(lTurn.emb, rTurn.emb) < 0.48);
                                let pen = 0;
                                if (oppG) {
                                    const both = (lGen === lTagGen && rGen === rTagGen);
                                    const one = ((lGen === lTagGen && !rGen && distinct) || (!lGen && rGen === rTagGen && distinct));
                                    if (!both && !one) continue;
                                    pen = both ? 0 : 0.45;
                                } else {
                                    if ((lGen && lTagGen && lGen !== lTagGen) || (rGen && rTagGen && rGen !== rTagGen)) continue;
                                    if (!distinct) continue;
                                    pen = 0.25;
                                }
                                const rawLE = Number.isFinite(sp.leftEndSec) ? sp.leftEndSec : (sp.tSec - 0.02);
                                const rawRS = Number.isFinite(sp.rightStartSec) ? sp.rightStartSec : (sp.tSec + 0.02);
                                const candLeftEnd = Number(Math.min(sp.tSec, rawLE).toFixed(3));
                                const candRightStart = Number(Math.max(candLeftEnd + 0.02, rawRS).toFixed(3));
                                list.push({ tSec: sp.tSec, candLeftEnd, candRightStart, cost: Math.abs(delta) + pen });
                            }
                            if (list.length === 0) {
                                allHaveCands = false;
                                break;
                            }
                            candLists.push(list);
                        }
                        if (allHaveCands) {
                            let bestSeq = null;
                            let bestTotalCost = Infinity;
                            const curSeq = [];
                            const searchJoint = (bIdx, prevStartSec, accCost) => {
                                if (accCost >= bestTotalCost) return;
                                if (bIdx === candLists.length) {
                                    if (gLast.end - prevStartSec >= 0.35) {
                                        bestTotalCost = accCost;
                                        bestSeq = curSeq.slice();
                                    }
                                    return;
                                }
                                const list = candLists[bIdx];
                                for (let j = 0; j < list.length; j += 1) {
                                    const cand = list[j];
                                    if (cand.candLeftEnd - prevStartSec < 0.35) continue;
                                    curSeq.push(cand);
                                    searchJoint(bIdx + 1, cand.candRightStart, accCost + cand.cost);
                                    curSeq.pop();
                                }
                            };
                            searchJoint(0, gFirst.start, 0);
                            if (bestSeq && bestSeq.length === gLen - 1) {
                                const starts = [gFirst.start];
                                const ends = [];
                                for (let b = 0; b < bestSeq.length; b += 1) {
                                    ends.push(bestSeq[b].candLeftEnd);
                                    starts.push(bestSeq[b].candRightStart);
                                }
                                ends.push(gLast.end);
                                for (let m = 0; m < gLen; m += 1) {
                                    const ci = gStart + m;
                                    const oldS = cues[ci].start;
                                    const oldE = cues[ci].end;
                                    if (Math.abs(starts[m] - oldS) >= 0.08 || Math.abs(ends[m] - oldE) >= 0.08) {
                                        syncCompanionAt(ci, starts[m], ends[m]);
                                        recordSnap(ci);
                                    }
                                    if (m > 0) boundarySnappedLeft.add(ci);
                                    if (m < gLen - 1) boundarySnappedRight.add(ci);
                                }
                            }
                        }
                    }
                }
                gStart = gEnd + 1;
            }

            for (let i = 0; i + 1 < cues.length; i += 1) {
                const c = cues[i];
                const nextCue = cues[i + 1];
                if (!c || !nextCue || c.audioAligned || nextCue.audioAligned || !Number.isFinite(c.start) || !Number.isFinite(c.end) || !Number.isFinite(nextCue.start) || !Number.isFinite(nextCue.end)) continue;
                if (cueLocked(i) || cueLocked(i + 1)) continue;
                if (boundarySnappedRight.has(i) && boundarySnappedLeft.has(i + 1)) continue;
                const origBoundary = (c.end + nextCue.start) * 0.5;
                if (origBoundary < winStart + 0.10 || origBoundary > winEnd - 0.10) continue;

                const curTag = String(c.aiSpeakerTag || '').trim().toUpperCase();
                const nextTag = String(nextCue.aiSpeakerTag || '').trim().toUpperCase();
                if (!curTag || !nextTag || curTag === nextTag) continue;
                const curGen = tagGenderOf(c);
                const nextGen = tagGenderOf(nextCue);
                const isOppositeGen = Boolean(curGen && nextGen && curGen !== nextGen);
                // Intra-cue proportional [S:...] splits inside 10-16s captions can drift +/-3.2s when target
                // translation compresses English filler; widen search window specifically for split-turn pairs.
                const isIntraSplitPair = Boolean(
                    Number.isFinite(c.parentCueIndex)
                    && Number.isFinite(nextCue.parentCueIndex)
                    && c.parentCueIndex === nextCue.parentCueIndex
                );
                const minDelta = isIntraSplitPair ? -3.20 : -2.50;
                const maxDelta = isIntraSplitPair ? 3.50 : 3.20;

                let bestCand = null;
                let bestScore = Infinity;
                const origLeftDur = Math.max(0.25, c.end - c.start);
                const origRightDur = Math.max(0.25, nextCue.end - nextCue.start);
                for (let k = 0; k < changeSpans.length; k += 1) {
                    const sp = changeSpans[k];
                    const delta = sp.tSec - origBoundary;
                    if (delta < minDelta || delta > maxDelta) continue;
                    const lTurn = findTurnEndingNear(sp.tSec);
                    const rTurn = findTurnStartingNear(sp.tSec);
                    if (!lTurn || !rTurn) continue;
                    const lGen = inferObsGender(lTurn);
                    const rGen = inferObsGender(rTurn);
                    let genderMatchQuality = 0;
                    const distinctTurns = lTurn.cls !== rTurn.cls || (Array.isArray(lTurn.emb) && Array.isArray(rTurn.emb) && dotEmb(lTurn.emb, rTurn.emb) < 0.48);
                    if (isOppositeGen) {
                        const bothMatch = (lGen === curGen && rGen === nextGen);
                        const oneMatchDistinct = (
                            (lGen === curGen && !rGen && distinctTurns)
                            || (!lGen && rGen === nextGen && distinctTurns)
                        );
                        if (!bothMatch && !oneMatchDistinct) continue;
                        genderMatchQuality = bothMatch ? 0 : 0.45;
                    } else {
                        if ((lGen && curGen && lGen !== curGen) || (rGen && nextGen && rGen !== nextGen)) continue;
                        if (!distinctTurns) continue;
                        genderMatchQuality = 0.25;
                    }
                    // Strict anti-skip invariant:
                    // - Moving boundary RIGHT must NEVER skip over nextCue's own speaker inside [origBoundary..sp.tSec]
                    // - Moving boundary LEFT must NEVER steal c's own speaker inside [sp.tSec..origBoundary]
                    if (isOppositeGen && delta > 0.35) {
                        let skippedNextSpeakerSec = 0;
                        for (let ti = 0; ti < analysisTurns.length; ti += 1) {
                            const tr = analysisTurns[ti];
                            const ov = Math.min(sp.tSec, tr.endSec) - Math.max(origBoundary, tr.startSec);
                            if (ov > 0.25 && inferObsGender(tr) === nextGen) {
                                skippedNextSpeakerSec += ov;
                            }
                        }
                        if (skippedNextSpeakerSec >= 0.45) continue;
                    } else if (isOppositeGen && delta < -0.35) {
                        let stoleCurSpeakerSec = 0;
                        for (let ti = 0; ti < analysisTurns.length; ti += 1) {
                            const tr = analysisTurns[ti];
                            const ov = Math.min(origBoundary, tr.endSec) - Math.max(sp.tSec, tr.startSec);
                            if (ov > 0.25 && inferObsGender(tr) === curGen) {
                                stoleCurSpeakerSec += ov;
                            }
                        }
                        if (stoleCurSpeakerSec >= 0.45) continue;
                    }
                    const rawLeftEnd = Number.isFinite(sp.leftEndSec) ? sp.leftEndSec : (sp.tSec - 0.02);
                    const rawRightStart = Number.isFinite(sp.rightStartSec) ? sp.rightStartSec : (sp.tSec + 0.02);
                    const candLeftEnd = Number(Math.min(sp.tSec, rawLeftEnd).toFixed(3));
                    const candRightStart = Number(Math.max(candLeftEnd + 0.02, rawRightStart).toFixed(3));
                    const newLeftDur = candLeftEnd - c.start;
                    const newRightDur = nextCue.end - candRightStart;
                    const minTurnFloor = isIntraSplitPair ? 0.35 : 0.45;
                    const minRatioFloor = isIntraSplitPair ? 0.25 : 0.38;
                    if (newLeftDur < Math.max(minTurnFloor, origLeftDur * minRatioFloor) || newRightDur < Math.max(minTurnFloor, origRightDur * minRatioFloor)) continue;
                    const score = Math.abs(delta) + genderMatchQuality;
                    if (score < bestScore) {
                        bestScore = score;
                        bestCand = { candLeftEnd, candRightStart };
                    }
                }
                if (bestCand) {
                    const dLeft = Math.abs(bestCand.candLeftEnd - c.end);
                    const dRight = Math.abs(bestCand.candRightStart - nextCue.start);
                    if (dLeft >= 0.10 || dRight >= 0.10) {
                        syncCompanionAt(i, c.start, bestCand.candLeftEnd);
                        syncCompanionAt(i + 1, bestCand.candRightStart, nextCue.end);
                        recordSnap(i);
                        recordSnap(i + 1);
                    }
                    boundarySnappedRight.add(i);
                    boundarySnappedLeft.add(i + 1);
                }
            }
        }

        // PASS 2: 10ms speech envelope alignment + late-split short-utterance handoff pullback
        for (let i = 0; i < cues.length; i += 1) {
            const c = cues[i];
            if (!c || c.audioAligned || !Number.isFinite(c.start) || !Number.isFinite(c.end) || c.end <= c.start) continue;
            if (c.end < winStart + 0.05 || c.start > winEnd - 0.05) continue;
            if (cueLocked(i)) continue;
            // Only snap cues predominantly covered by this analyzed audio window
            if (c.start < winStart - 0.25 || c.end > winEnd + 0.25) continue;

            const oldStart = c.start;
            const oldEnd = c.end;
            const oldDur = oldEnd - oldStart;
            const inside = [];
            for (let k = 0; k < spans.length; k += 1) {
                const sp = spans[k];
                if (sp.endSec > oldStart + 0.05 && sp.startSec < oldEnd - 0.05) {
                    inside.push(sp);
                }
            }
            if (inside.length === 0) continue;

            let newStart = oldStart;
            let newEnd = oldEnd;
            const firstSp = inside[0];
            const lastSp = inside[inside.length - 1];
            const prevCue = (i > 0) ? cues[i - 1] : null;
            const nextCue = (i + 1 < cues.length) ? cues[i + 1] : null;
            const nextLocked = nextCue ? cueLocked(i + 1) : true;

            // Trim >= 180ms dead silence before spoken onset, or recover clipped leading onset when free space exists
            if (!boundarySnappedLeft.has(i)) {
                const minKeepStart = Math.min(oldDur, 0.45);
                if (firstSp.startSec > oldStart + 0.18 && (oldEnd - (firstSp.startSec - 0.04)) >= Math.max(0.28, minKeepStart)) {
                    newStart = Math.max(oldStart, Number((firstSp.startSec - 0.04).toFixed(3)));
                } else if (firstSp.startSec < oldStart - 0.14 && (oldStart - firstSp.startSec) <= 1.25) {
                    const prevFloor = (prevCue && Number.isFinite(prevCue.end)) ? (prevCue.end + 0.04) : Math.max(0, winStart);
                    const hasCpInLead = changePoints.some((cp) => cp > firstSp.startSec + 0.05 && cp < oldStart - 0.05);
                    // Never pull a gender-tagged cue backwards into an opposite-gender speaker's audio span
                    const cTagGen = tagGenderOf(c);
                    let leadOppositeGender = false;
                    if (cTagGen && analysisTurns.length > 0) {
                        for (let ti = 0; ti < analysisTurns.length; ti += 1) {
                            const tr = analysisTurns[ti];
                            const ovLead = Math.min(oldStart, tr.endSec) - Math.max(firstSp.startSec, tr.startSec);
                            if (ovLead >= 0.25) {
                                const trGen = inferObsGender(tr);
                                if (trGen && trGen !== cTagGen) {
                                    leadOppositeGender = true;
                                    break;
                                }
                            }
                        }
                    }
                    const targetEarly = Number(Math.max(prevFloor, firstSp.startSec - 0.04).toFixed(3));
                    if (!hasCpInLead && !leadOppositeGender && targetEarly < oldStart - 0.12 && targetEarly >= winStart - 0.05) {
                        newStart = targetEarly;
                    }
                }
            }

            // Detect late-ASR split short utterance handoff (e.g. Cue i ended with completed sentence before a >=0.45s
            // silence gap, followed by a short trailing phrase "Hold on, hold on" that Gemini moved into short Cue i+1).
            let didPullbackHandoff = false;
            if (
                !boundarySnappedRight.has(i)
                && nextCue
                && !nextLocked
                && !boundarySnappedLeft.has(i + 1)
                && inside.length >= 2
                && lastSp.endSec > oldEnd + 0.05
                && Math.abs(nextCue.start - oldEnd) <= 0.30
                && (nextCue.end - nextCue.start) <= 2.60
                && String(nextCue.text || '').trim().length <= 36
            ) {
                let gapIdx = -1;
                for (let k = inside.length - 1; k >= 1; k -= 1) {
                    const gapSec = inside[k].startSec - inside[k - 1].endSec;
                    const prevEndCand = inside[k - 1].endSec;
                    if (gapSec >= 0.45 && prevEndCand >= oldStart + 1.20 && (oldEnd - prevEndCand) >= 0.50 && (oldEnd - prevEndCand) <= 3.00) {
                        gapIdx = k;
                        break;
                    }
                }
                if (gapIdx > 0) {
                    const handoffStart = inside[gapIdx].startSec;
                    const handoffEnd = lastSp.endSec;
                    const prevPhraseEnd = inside[gapIdx - 1].endSec;
                    let afterHandoffSp = null;
                    for (let k = 0; k < spans.length; k += 1) {
                        if (spans[k].startSec >= handoffEnd + 0.05) {
                            afterHandoffSp = spans[k];
                            break;
                        }
                    }
                    const gapAfterHandoff = afterHandoffSp ? (afterHandoffSp.startSec - handoffEnd) : 0.60;
                    const hasCpInGap = changePoints.some((cp) => cp >= prevPhraseEnd - 0.10 && cp <= handoffStart + 0.25);
                    if (gapAfterHandoff >= 0.30 && (hasCpInGap || (oldEnd - handoffStart) >= 0.40)) {
                        newEnd = Number((prevPhraseEnd + 0.05).toFixed(3));
                        const pulledNextStart = Number(Math.max(newEnd + 0.04, handoffStart - 0.04).toFixed(3));
                        const pulledNextEnd = Number(Math.max(pulledNextStart + 0.48, Math.min(nextCue.end, handoffEnd + 0.06)).toFixed(3));
                        syncCompanionAt(i, newStart, newEnd);
                        syncCompanionAt(i + 1, pulledNextStart, pulledNextEnd);
                        recordSnap(i);
                        recordSnap(i + 1);
                        boundarySnappedRight.add(i);
                        boundarySnappedLeft.add(i + 1);
                        boundarySnappedRight.add(i + 1);
                        didPullbackHandoff = true;
                    }
                }
            }
            if (didPullbackHandoff) continue;

            // Extend trailing cutoff or trim trailing silence
            const curTag2 = String(c.aiSpeakerTag || '').trim().toUpperCase();
            const nextTag2 = String((nextCue && nextCue.aiSpeakerTag) || '').trim().toUpperCase();
            const diffSpeakerNext = Boolean(curTag2 && nextTag2 && curTag2 !== nextTag2);
            // If an acoustic speaker change already happened near the tail of this cue ([oldEnd-2.6..oldEnd]),
            // the trailing audio already belongs to a different speaker (mid-cue switch/bleed) — NEVER extend it past nextCue.start!
            const hasTailSpeakerSwitch = changePoints.some((cp) => cp > oldStart + 0.65 && cp >= oldEnd - 2.60 && cp <= oldEnd + 0.05);
            if (!boundarySnappedRight.has(i)) {
                if (lastSp.endSec > oldEnd + 0.10) {
                    const blockPushNext = !nextCue || nextLocked || boundarySnappedLeft.has(i + 1) || diffSpeakerNext || hasTailSpeakerSwitch;
                    const minNextKeep = nextCue ? Math.min(nextCue.end - nextCue.start, 0.55) : 0.45;
                    let extCeil = nextCue
                        ? (blockPushNext ? (nextCue.start - 0.02) : Math.min(nextCue.start + 1.15, nextCue.end - minNextKeep))
                        : Math.min(winEnd, oldEnd + 3.5);
                    // Do not extend across an interior speaker switch belonging to the next speaker
                    for (let cpIdx = 0; cpIdx < changePoints.length; cpIdx += 1) {
                        const cp = changePoints[cpIdx];
                        if (cp > oldEnd + 0.05 && cp < extCeil) {
                            extCeil = Math.min(extCeil, cp - 0.03);
                            break;
                        }
                    }
                    if (nextCue && !blockPushNext) {
                        let nextFirstSp = null;
                        for (let k = 0; k < spans.length; k += 1) {
                            const sp = spans[k];
                            if (sp.startSec >= lastSp.endSec + 0.06 && sp.startSec < nextCue.end + 0.15) {
                                nextFirstSp = sp;
                                break;
                            }
                        }
                        if (nextFirstSp) {
                            extCeil = Math.min(extCeil, nextFirstSp.startSec - 0.06);
                        }
                    }
                    if (extCeil > oldEnd + 0.10) {
                        newEnd = Number(Math.min(extCeil, lastSp.endSec + 0.05).toFixed(3));
                    }
                } else if (lastSp.endSec < oldEnd - 0.15) {
                    const minKeepDur = Math.min(oldDur, 0.48);
                    if ((lastSp.endSec + 0.05 - newStart) >= Math.max(0.28, minKeepDur)) {
                        newEnd = Math.max(newStart + Math.max(0.28, minKeepDur), Number((lastSp.endSec + 0.05).toFixed(3)));
                    }
                }
            }

            if (prevCue && Number.isFinite(prevCue.end)) {
                newStart = Math.max(newStart, Number((prevCue.end + 0.01).toFixed(3)));
            }
            const minFinalDur = Math.min(oldDur, 0.48);
            if (newEnd - newStart < Math.max(0.25, minFinalDur)) continue;

            const dStart = Math.abs(newStart - oldStart);
            const dEnd = Math.abs(newEnd - oldEnd);
            if (dStart >= 0.12 || dEnd >= 0.12) {
                syncCompanionAt(i, newStart, newEnd);
                // If extending end pushed slightly past nextCue.start on an unlocked same-speaker cue, shift nextCue.start cleanly
                const minNextDurAfterPush = nextCue ? Math.min(nextCue.end - nextCue.start, 0.52) : 0.45;
                if (nextCue && !nextLocked && !diffSpeakerNext && !boundarySnappedLeft.has(i + 1) && nextCue.start < newEnd + 0.02 && (nextCue.end - (newEnd + 0.03)) >= Math.max(0.25, minNextDurAfterPush)) {
                    const shiftedStart = Number((newEnd + 0.03).toFixed(3));
                    syncCompanionAt(i + 1, shiftedStart, nextCue.end);
                    recordSnap(i + 1);
                }
                recordSnap(i);
            }
        }

        if (Array.isArray(segments) && segments.length > 0) {
            for (let si = 0; si < segments.length; si += 1) {
                const seg = segments[si];
                if (!seg || seg.audioAligned || isSegLocked(seg) || seg.speakerSplitLocked) continue;
                if (seg.end < winStart + 0.05 || seg.start > winEnd - 0.05) continue;
                const idxs = Array.isArray(seg.cueIndices) ? seg.cueIndices : [];
                if (idxs.length === 0) continue;
                let minS = Infinity;
                let maxE = -Infinity;
                let anyAligned = false;
                for (let j = 0; j < idxs.length; j += 1) {
                    const c = cues[idxs[j]];
                    if (!c || !Number.isFinite(c.start) || !Number.isFinite(c.end)) continue;
                    minS = Math.min(minS, c.start);
                    maxE = Math.max(maxE, c.end);
                    if (c.speechAligned) anyAligned = true;
                }
                if (!Number.isFinite(minS) || !Number.isFinite(maxE) || maxE <= minS) continue;

                const prevSegEnd = (si > 0 && segments[si - 1]) ? segments[si - 1].end : 0;
                const nextSeg = (si + 1 < segments.length) ? segments[si + 1] : null;
                const nextSegStart = nextSeg ? nextSeg.start : Infinity;
                const padL = si === 0 ? Math.min(0.05, minS) : Math.min(0.05, Math.max(0, (minS - prevSegEnd) * 0.35));
                const padR = nextSegStart < Infinity ? Math.min(0.05, Math.max(0, (nextSegStart - maxE) * 0.35)) : 0.06;
                const snappedStart = Math.max(prevSegEnd > 0 ? prevSegEnd + 0.01 : 0, Number((minS - padL).toFixed(3)));
                const snappedEnd = Number((maxE + padR).toFixed(3));
                if (snappedEnd - snappedStart < 0.25) continue;

                if (anyAligned || Math.abs(snappedStart - seg.start) >= 0.12 || Math.abs(snappedEnd - seg.end) >= 0.12) {
                    if (!Number.isFinite(seg.origStart)) seg.origStart = seg.start;
                    if (!Number.isFinite(seg.origEnd)) seg.origEnd = seg.end;
                    seg.start = snappedStart;
                    seg.end = snappedEnd;
                    seg.dur = Number((snappedEnd - snappedStart).toFixed(3));
                    if (Number.isFinite(seg.audioStartSec)) {
                        seg.audioStartSec = Number(Math.max(snappedStart, Math.min(snappedEnd - 0.20, seg.audioStartSec)).toFixed(3));
                    }
                    if (Number.isFinite(seg.audioEndSec)) {
                        seg.audioEndSec = Number(Math.min(snappedEnd, Math.max(snappedStart + 0.20, seg.audioEndSec)).toFixed(3));
                    }
                    const curLastCue = cues[idxs[idxs.length - 1]];
                    const nextFirstCue = (nextSeg && Array.isArray(nextSeg.cueIndices) && nextSeg.cueIndices.length > 0) ? cues[nextSeg.cueIndices[0]] : null;
                    const curSegTag = String((curLastCue && curLastCue.aiSpeakerTag) || seg.aiSpeakerTag || '').trim().toUpperCase();
                    const nextSegTag = String((nextFirstCue && nextFirstCue.aiSpeakerTag) || (nextSeg && nextSeg.aiSpeakerTag) || '').trim().toUpperCase();
                    const isSwitchNext = Boolean(curSegTag && nextSegTag && curSegTag !== nextSegTag);
                    const maxExtra = isSwitchNext ? 0.35 : 2.2;
                    const nextBoundary = nextSegStart < Infinity ? Math.max(snappedEnd, nextSegStart - 0.04) : (snappedEnd + 2.0);
                    seg.slotMaxDur = Number(Math.max(seg.dur, Math.min(seg.dur + maxExtra, (nextBoundary - snappedStart) - 0.06)).toFixed(3));
                    seg.speechAligned = true;
                    result.snappedSegCount += 1;
                }
            }
        }
        return result;
    }

    const LIVE_SYNC_STOP_WORDS = new Set([
        'the', 'and', 'for', 'that', 'this', 'with', 'you', 'your', 'are', 'was', 'were', 'have', 'has',
        'had', 'not', 'but', 'just', 'like', 'well', 'yeah', 'yes', 'okay', 'what', 'how', 'who', 'why',
        'can', 'all', 'out', 'about', 'from', 'they', 'them', 'their', 'here', 'there', 'then', 'than',
        'into', 'going', 'gonna', 'want', 'know', 'think', 'really', 'right', 'actually', 'something'
    ]);

    function extractSyncTokens(textRaw) {
        const words = String(textRaw || '')
            .toLowerCase()
            .replace(/[^a-z0-9çğıöşü']+/gi, ' ')
            .split(/\s+/)
            .map((w) => w.replace(/^'+|'+$/g, ''))
            .filter((w) => w.length >= 3 && !LIVE_SYNC_STOP_WORDS.has(w));
        return Array.from(new Set(words));
    }

    /**
     * Cross-checks Gemini 4 Live's heard inputTranscription against expected source text of `segs[segIdx]`
     * vs immediate neighbor segments to detect caption-vs-audio millisecond drift (subtitle ahead or behind audio).
     */
    function detectLiveInputSyncDrift(segs, segIdx, cues, inputTextRaw) {
        const empty = { drifted: false, direction: '', neighborIdx: -1, ownRatio: 0, neighborRatio: 0 };
        if (!Array.isArray(segs) || segIdx < 0 || segIdx >= segs.length || !Array.isArray(cues)) return empty;
        const heardTokens = extractSyncTokens(inputTextRaw);
        if (heardTokens.length < 2) return empty;

        const collectOrigForSeg = (s) => {
            if (!s) return '';
            const idxs = Array.isArray(s.cueIndices) ? s.cueIndices : [];
            const parts = [];
            for (let j = 0; j < idxs.length; j += 1) {
                const c = cues[idxs[j]];
                if (!c) continue;
                const txt = String(c.origText || c.sourceText || '').trim();
                if (txt) parts.push(txt);
            }
            return parts.join(' ').trim();
        };

        const overlapRatio = (aTokens, bSet) => {
            if (aTokens.length === 0 || bSet.size === 0) return 0;
            let hits = 0;
            for (let i = 0; i < aTokens.length; i += 1) {
                const tok = aTokens[i];
                if (bSet.has(tok)) {
                    hits += 1;
                } else if (tok.length >= 5) {
                    const pfx = tok.slice(0, 5);
                    for (const bt of bSet) {
                        if (bt.startsWith(pfx)) {
                            hits += 1;
                            break;
                        }
                    }
                }
            }
            return hits / aTokens.length;
        };

        const ownSet = new Set(extractSyncTokens(collectOrigForSeg(segs[segIdx])));
        if (ownSet.size === 0) return empty;
        const ownRatio = overlapRatio(heardTokens, ownSet);
        if (ownRatio >= 0.25) return { drifted: false, direction: '', neighborIdx: -1, ownRatio, neighborRatio: 0 };

        let bestDir = '';
        let bestIdx = -1;
        let bestRatio = 0;
        const checkNeighbor = (nIdx, dir) => {
            if (nIdx < 0 || nIdx >= segs.length) return;
            const nSet = new Set(extractSyncTokens(collectOrigForSeg(segs[nIdx])));
            const r = overlapRatio(heardTokens, nSet);
            if (r >= 0.55 && r > bestRatio + 0.05) {
                bestRatio = r;
                bestDir = dir;
                bestIdx = nIdx;
            }
        };
        // If PCM at segIdx heard prev segment's English words, subtitle segIdx is placed TOO EARLY -> shift LATER ('late_audio')
        checkNeighbor(segIdx - 1, 'shift_later');
        // If PCM at segIdx heard next segment's English words, subtitle segIdx is placed TOO LATE -> shift EARLIER ('early_audio')
        checkNeighbor(segIdx + 1, 'shift_earlier');

        if (!bestDir) return { drifted: false, direction: '', neighborIdx: -1, ownRatio, neighborRatio: bestRatio };
        return {
            drifted: true,
            direction: bestDir,
            neighborIdx: bestIdx,
            ownRatio: Number(ownRatio.toFixed(3)),
            neighborRatio: Number(bestRatio.toFixed(3))
        };
    }

    /**
     * Encodes a mono Float32 PCM buffer into a standard 16-bit signed PCM RIFF/WAVE base64 string
     * suitable for Gemini multimodal inlineData (`audio/wav`) requests.
     */
    function encodeFloat32ToWavBase64(pcmFloat32, sampleRate = 16000) {
        if (!pcmFloat32 || typeof pcmFloat32.length !== 'number' || pcmFloat32.length === 0) return '';
        const sr = Math.max(8000, Math.round(Number(sampleRate) || 16000));
        const numSamples = pcmFloat32.length;
        const dataBytes = numSamples * 2;
        const buf = new ArrayBuffer(44 + dataBytes);
        const view = new DataView(buf);
        const writeAscii = (offset, str) => {
            for (let i = 0; i < str.length; i += 1) view.setUint8(offset + i, str.charCodeAt(i));
        };
        writeAscii(0, 'RIFF');
        view.setUint32(4, 36 + dataBytes, true);
        writeAscii(8, 'WAVE');
        writeAscii(12, 'fmt ');
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true);
        view.setUint16(22, 1, true);
        view.setUint32(24, sr, true);
        view.setUint32(28, sr * 2, true);
        view.setUint16(32, 2, true);
        view.setUint16(34, 16, true);
        writeAscii(36, 'data');
        view.setUint32(40, dataBytes, true);
        const isLittleEndian = (() => {
            const b = new ArrayBuffer(2);
            new DataView(b).setInt16(0, 256, true);
            return new Int16Array(b)[0] === 256;
        })();
        if (isLittleEndian) {
            const pcmOut = new Int16Array(buf, 44, numSamples);
            for (let i = 0; i < numSamples; i += 1) {
                const raw = pcmFloat32[i] || 0;
                const clamped = raw > 1 ? 1 : (raw < -1 ? -1 : raw);
                pcmOut[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
            }
        } else {
            let pos = 44;
            for (let i = 0; i < numSamples; i += 1) {
                const raw = pcmFloat32[i] || 0;
                const clamped = raw > 1 ? 1 : (raw < -1 ? -1 : raw);
                view.setInt16(pos, clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767), true);
                pos += 2;
            }
        }
        const bytes = new Uint8Array(buf);
        if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
            return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
        }
        if (typeof bytes.toBase64 === 'function') {
            return bytes.toBase64();
        }
        const chunk = 0x2000;
        const parts = [];
        for (let i = 0; i < bytes.length; i += chunk) {
            parts.push(String.fromCharCode.apply(null, bytes.subarray(i, Math.min(bytes.length, i + chunk))));
        }
        return typeof btoa === 'function' ? btoa(parts.join('')) : '';
    }

    /**
     * Converts raw multimodal Gemini audio-aligned items (`{ s, e, spk, en, tr }`) into monotonic,
     * video-absolute subtitle cues with `audioAligned: true`, auto-detecting whether the model emitted
     * clip-relative (`0..winDur`) or video-absolute (`winStart..winEnd`) timestamps.
     */
    function normalizeAudioAlignedCues(rawItems, winStartSec, winEndSec, opts = {}) {
        if (!Array.isArray(rawItems) || rawItems.length === 0) return [];
        const winS = Math.max(0, Number(winStartSec) || 0);
        const winE = Math.max(winS + 0.5, Number(winEndSec) || (winS + 38));
        const winDur = winE - winS;
        const singleSpeakerMode = opts && opts.speakerCountMode === 'single';
        const audioPrefixSec = Math.max(0, Number(opts && opts.audioPrefixSec) || 0);

        const parsedStarts = [];
        const parsedEnds = [];
        for (let i = 0; i < rawItems.length; i += 1) {
            const it = rawItems[i];
            if (!it || typeof it !== 'object') continue;
            const sv = Number(it.s !== undefined ? it.s : it.start);
            const ev = Number(it.e !== undefined ? it.e : it.end);
            if (Number.isFinite(sv)) {
                parsedStarts.push(sv);
                parsedEnds.push(Number.isFinite(ev) ? ev : sv);
            }
        }
        let detectedTimeBase = 0;
        let modelUsedAbsolute = false;
        if (audioPrefixSec > 0.25 && parsedEnds.length > 0) {
            const maxRawEnd = Math.max(...parsedEnds);
            const minRawStart = Math.min(...parsedStarts);
            const beforePrefixCount = parsedEnds.filter((ev) => ev <= audioPrefixSec - 0.15).length;
            const afterPrefixCount = parsedStarts.length - beforePrefixCount;
            if (winS >= Math.max(12, audioPrefixSec + 6) && minRawStart >= winS - 1.5 && maxRawEnd > audioPrefixSec + winDur + 0.6) {
                detectedTimeBase = winS;
                modelUsedAbsolute = true;
            } else if (afterPrefixCount > 0 && (maxRawEnd > winDur + 0.5 || afterPrefixCount >= beforePrefixCount)) {
                detectedTimeBase = audioPrefixSec;
            } else {
                detectedTimeBase = maxRawEnd <= winDur + 0.6 ? 0 : audioPrefixSec;
            }
        } else {
            modelUsedAbsolute = Boolean(
                winS >= 8
                && parsedStarts.length > 0
                && parsedStarts[0] > winDur * 0.65
                && parsedStarts.every((v) => v >= winS - 1.5)
            );
            detectedTimeBase = modelUsedAbsolute ? winS : 0;
        }

        const stripInlineTag = (str) => {
            const m = /^\s*\[S:([MF]\d{1,2})\]\s*/i.exec(str);
            return m ? { tag: m[1].toUpperCase(), text: str.slice(m[0].length).trim() } : { tag: '', text: str.trim() };
        };

        const rawCues = [];
        for (let i = 0; i < rawItems.length; i += 1) {
            const it = rawItems[i];
            if (!it || typeof it !== 'object') continue;
            const rawS = Number(it.s !== undefined ? it.s : it.start);
            const rawE = Number(it.e !== undefined ? it.e : it.end);
            if (!Number.isFinite(rawS) || !Number.isFinite(rawE)) continue;
            // Discard any reference-header echo cue emitted inside [0 .. audioPrefixSec]
            if (audioPrefixSec > 0.25 && !modelUsedAbsolute && detectedTimeBase >= audioPrefixSec - 0.1 && rawE <= audioPrefixSec - 0.15) {
                continue;
            }

            const rawDstField = it.dst !== undefined ? it.dst : (it.tr !== undefined ? it.tr : (it.t !== undefined ? it.t : (it.text || '')));
            const rawSrcField = it.src !== undefined ? it.src : (it.en !== undefined ? it.en : (it.origText || it.sourceText || ''));
            const trRaw = stripInlineTag(String(rawDstField).replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' '));
            const enRaw = stripInlineTag(String(rawSrcField).replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' '));
            if (!trRaw.text && !enRaw.text) continue;

            let spkTag = String(it.spk || it.speaker || it.aiSpeakerTag || trRaw.tag || enRaw.tag || '').trim().toUpperCase();
            if (!/^[MF]\d{1,2}$/.test(spkTag)) spkTag = '';
            if (singleSpeakerMode) spkTag = '';

            let displayText = trRaw.text || enRaw.text;
            let spokenText = displayText;
            if (displayText.includes('|||')) {
                const segs = displayText.split('|||');
                const left = String(segs[0] || '').trim();
                const right = String(segs[1] || '').trim();
                if (left) displayText = left;
                if (right) spokenText = right;
            }
            const origText = enRaw.text || displayText;

            let absS = modelUsedAbsolute ? rawS : (winS + (rawS - detectedTimeBase));
            let absE = modelUsedAbsolute ? rawE : (winS + (rawE - detectedTimeBase));
            absS = Math.max(Math.max(0, winS - 0.15), Math.min(winE - 0.15, absS));
            absE = Math.max(absS + 0.22, Math.min(winE + 0.35, absE));

            rawCues.push({
                start: Number(absS.toFixed(3)),
                end: Number(absE.toFixed(3)),
                text: displayText,
                spokenText,
                origText,
                sourceText: origText,
                aiSpeakerTag: spkTag
            });
        }

        rawCues.sort((a, b) => (a.start - b.start) || (a.end - b.end));

        const out = [];
        for (let i = 0; i < rawCues.length; i += 1) {
            const cur = rawCues[i];
            if (out.length > 0) {
                const prev = out[out.length - 1];
                const prevSpk = String(prev.aiSpeakerTag || '').trim().toUpperCase();
                const curSpk = String(cur.aiSpeakerTag || '').trim().toUpperCase();
                const sameOrUnsetSpeaker = !prevSpk || !curSpk || prevSpk === curSpk;
                // Skip exact duplicate hallucinated repeats from the same speaker at overlapping timestamps,
                // while preserving genuine cross-speaker echoed replies (e.g. F1 then M1 repeating the same phrase).
                if (sameOrUnsetSpeaker && prev.text.toLowerCase() === cur.text.toLowerCase() && cur.start <= prev.end + 0.15) {
                    continue;
                }
                if (cur.start < prev.end) {
                    const overlap = prev.end - cur.start;
                    if (overlap <= 0.22 && (prev.end - prev.start) >= 0.45) {
                        const mid = Number(((prev.end + cur.start) * 0.5).toFixed(3));
                        prev.end = Math.max(Number((prev.start + 0.22).toFixed(3)), Number((mid - 0.01).toFixed(3)));
                        prev.endMs = Math.round(prev.end * 1000);
                    }
                    cur.start = Number(Math.max(cur.start, prev.end + 0.01).toFixed(3));
                    if (cur.end < cur.start + 0.22) {
                        cur.end = Number(Math.min(winE + 0.35, cur.start + 0.22).toFixed(3));
                    }
                }
            }
            if (cur.end - cur.start < 0.18) continue;
            out.push({
                start: cur.start,
                end: cur.end,
                startMs: Math.round(cur.start * 1000),
                endMs: Math.round(cur.end * 1000),
                text: cur.text,
                spokenText: cur.spokenText,
                origText: cur.origText,
                sourceText: cur.sourceText,
                aiSpeakerTag: cur.aiSpeakerTag,
                isAiTranslated: true,
                audioAligned: true,
                speechAligned: true,
                words: []
            });
        }
        return out;
    }

    /**
     * Seam-safely splices multimodal audio-aligned cues into an existing cue timeline and its
     * parallel original-language source cues without disturbing cues outside `[winStartSec..winEndSec]`.
     */
    function spliceAudioAlignedWindowCues(existingCues, existingSrcCues, alignedCues, winStartSec, winEndSec) {
        const cuesIn = Array.isArray(existingCues) ? existingCues : [];
        const srcIn = Array.isArray(existingSrcCues) ? existingSrcCues : [];
        const alignedIn = Array.isArray(alignedCues) ? alignedCues.filter((c) => c && Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start) : [];
        if (alignedIn.length === 0) {
            return {
                cues: cuesIn.slice(),
                sourceCues: srcIn.slice(),
                replacedCount: 0,
                insertedCount: 0,
                startIdx: -1,
                endIdx: -1
            };
        }
        const winS = Math.max(0, Number(winStartSec) || 0);
        const winE = Math.max(winS + 0.5, Number(winEndSec) || alignedIn[alignedIn.length - 1].end);

        const beforeCues = [];
        const beforeSrc = [];
        const afterCues = [];
        const afterSrc = [];
        let replacedCount = 0;

        const cloneSrcAt = (idx, fallbackCue) => {
            const sc = srcIn[idx];
            if (sc && typeof sc === 'object') return { ...sc };
            return {
                start: fallbackCue.start,
                end: fallbackCue.end,
                startMs: Math.round(fallbackCue.start * 1000),
                endMs: Math.round(fallbackCue.end * 1000),
                text: String(fallbackCue.origText || fallbackCue.sourceText || fallbackCue.text || ''),
                words: []
            };
        };

        for (let i = 0; i < cuesIn.length; i += 1) {
            const c = cuesIn[i];
            if (!c || !Number.isFinite(c.start) || !Number.isFinite(c.end)) continue;
            const mid = (c.start + c.end) * 0.5;
            const isBefore = c.audioAligned
                ? (mid < winS + 0.05)
                : (c.end <= winS + 0.25 || (c.start < winS - 0.5 && mid < winS));
            if (isBefore) {
                beforeCues.push({ ...c });
                beforeSrc.push(cloneSrcAt(i, c));
                continue;
            }
            const isAfter = c.audioAligned
                ? (mid > winE - 0.05)
                : (c.start >= winE - 0.25 || (c.end > winE + 0.5 && mid > winE));
            if (isAfter) {
                afterCues.push({ ...c });
                afterSrc.push(cloneSrcAt(i, c));
                continue;
            }
            replacedCount += 1;
        }

        const prevEnd = beforeCues.length > 0 ? beforeCues[beforeCues.length - 1].end : 0;
        const cleanAligned = [];
        const cleanAlignedSrc = [];
        for (let i = 0; i < alignedIn.length; i += 1) {
            const c = { ...alignedIn[i] };
            if (prevEnd > 0 && c.end <= prevEnd + 0.08) continue;
            if (prevEnd > 0 && c.start < prevEnd + 0.01) {
                c.start = Number((prevEnd + 0.01).toFixed(3));
                c.startMs = Math.round(c.start * 1000);
            }
            if (c.end - c.start < 0.18) continue;
            cleanAligned.push(c);
            cleanAlignedSrc.push({
                start: c.start,
                end: c.end,
                startMs: c.startMs,
                endMs: c.endMs,
                text: String(c.origText || c.sourceText || c.text || ''),
                audioAligned: true,
                speechAligned: true,
                words: []
            });
        }

        if (cleanAligned.length > 0 && afterCues.length > 0) {
            const lastNew = cleanAligned[cleanAligned.length - 1];
            const lastNewSrc = cleanAlignedSrc[cleanAlignedSrc.length - 1];
            const firstAfter = afterCues[0];
            if (firstAfter.start < lastNew.end + 0.01) {
                if (firstAfter.audioAligned) {
                    const clampedEnd = Number(Math.max(lastNew.start + 0.20, firstAfter.start - 0.01).toFixed(3));
                    lastNew.end = clampedEnd;
                    lastNew.endMs = Math.round(clampedEnd * 1000);
                    lastNewSrc.end = clampedEnd;
                    lastNewSrc.endMs = lastNew.endMs;
                } else if (firstAfter.end > lastNew.end + 0.28) {
                    const shiftedStart = Number((lastNew.end + 0.02).toFixed(3));
                    firstAfter.start = shiftedStart;
                    firstAfter.startMs = Math.round(shiftedStart * 1000);
                    if (afterSrc[0]) {
                        afterSrc[0].start = shiftedStart;
                        afterSrc[0].startMs = firstAfter.startMs;
                    }
                } else {
                    const clampedEnd = Number(Math.max(lastNew.start + 0.20, firstAfter.start - 0.01).toFixed(3));
                    lastNew.end = clampedEnd;
                    lastNew.endMs = Math.round(clampedEnd * 1000);
                    lastNewSrc.end = clampedEnd;
                    lastNewSrc.endMs = lastNew.endMs;
                }
            }
        }

        const mergedCues = [...beforeCues, ...cleanAligned, ...afterCues];
        const mergedSrc = [...beforeSrc, ...cleanAlignedSrc, ...afterSrc];
        for (let i = 0; i < mergedCues.length; i += 1) {
            mergedCues[i].index = i + 1;
            if (mergedSrc[i]) mergedSrc[i].index = i + 1;
        }
        return {
            cues: mergedCues,
            sourceCues: mergedSrc,
            replacedCount,
            insertedCount: cleanAligned.length,
            startIdx: beforeCues.length,
            endIdx: beforeCues.length + cleanAligned.length - 1
        };
    }

    /**
     * Stabilizes short-turn neural ECAPA gender outliers using window-local PyAnnote
     * cluster (`cls`) consensus so a single 1s whisper/husky utterance (e.g. a contralto
     * female speaking 1.0s with ECAPA lg=-3.00 inside a cls=3 female cluster averaging
     * lg=+2.12, f0=170Hz across 7.9s) never flips gender or poisons speaker clustering.
     */
    function stabilizeSpeakerTurnsByPyannoteCluster(turns) {
        if (!Array.isArray(turns) || turns.length < 2) return turns;
        const byCls = new Map();
        for (let i = 0; i < turns.length; i += 1) {
            const tr = turns[i];
            if (!tr || typeof tr !== 'object' || tr.cls === undefined || tr.cls === null) continue;
            if (tr.isClean === false || (tr.overlapRatio || 0) > 0.25) continue;
            const cleanSec = Number.isFinite(tr.cleanSec)
                ? tr.cleanSec
                : Math.max(0, (Number(tr.cleanEndSec || tr.endSec) || 0) - (Number(tr.cleanStartSec || tr.startSec) || 0));
            if (cleanSec < 0.45) continue;
            if (!byCls.has(tr.cls)) byCls.set(tr.cls, []);
            byCls.get(tr.cls).push({ tr, cleanSec });
        }
        byCls.forEach((items) => {
            if (items.length < 2) return;
            let totalSec = 0;
            let lgSum = 0;
            let lgWeight = 0;
            const f0List = [];
            for (let i = 0; i < items.length; i += 1) {
                const { tr, cleanSec } = items[i];
                totalSec += cleanSec;
                const w = cleanSec * (cleanSec >= 1.5 ? 1.45 : 1.0);
                if (Number.isFinite(tr.genderLogit)) {
                    lgSum += tr.genderLogit * w;
                    lgWeight += w;
                }
                const f0 = tr.yin && Number.isFinite(tr.yin.f0Hz) && (tr.yin.voicedFrames || 0) >= 6 ? tr.yin.f0Hz : NaN;
                if (Number.isFinite(f0)) {
                    f0List.push({ f0, w: cleanSec });
                }
            }
            if (totalSec < 2.4 || lgWeight <= 0) return;
            const clsLg = lgSum / lgWeight;
            let clsF0 = NaN;
            if (f0List.length > 0) {
                f0List.sort((a, b) => a.f0 - b.f0);
                let f0Tot = 0;
                for (let i = 0; i < f0List.length; i += 1) f0Tot += f0List[i].w;
                let acc = 0;
                for (let i = 0; i < f0List.length; i += 1) {
                    acc += f0List[i].w;
                    if (acc >= f0Tot * 0.5) {
                        clsF0 = f0List[i].f0;
                        break;
                    }
                }
            }
            let consensusGender = '';
            if ((clsLg >= 1.15 && (!Number.isFinite(clsF0) || clsF0 >= 152)) || clsLg >= 1.95) {
                consensusGender = 'female';
            } else if ((clsLg <= -0.65 && (!Number.isFinite(clsF0) || clsF0 <= 152)) || clsLg <= -1.65) {
                consensusGender = 'male';
            }
            if (!consensusGender) return;

            for (let i = 0; i < items.length; i += 1) {
                const { tr, cleanSec } = items[i];
                tr.clsConsensusGender = consensusGender;
                tr.clsConsensusLogit = Number(clsLg.toFixed(3));
                tr.clsConsensusF0 = Number.isFinite(clsF0) ? Math.round(clsF0) : NaN;
                tr.clsCleanSec = Number(totalSec.toFixed(2));
                const rawLg = tr.genderLogit;
                const turnF0 = tr.yin && Number.isFinite(tr.yin.f0Hz) ? tr.yin.f0Hz : NaN;
                if (!Number.isFinite(rawLg)) continue;
                if (cleanSec < 1.75) {
                    const outlierMaleInFemCluster = consensusGender === 'female'
                        && rawLg < 0.25
                        && (!Number.isFinite(turnF0) || turnF0 > 138);
                    const outlierFemInMaleCluster = consensusGender === 'male'
                        && rawLg > 0.85
                        && (!Number.isFinite(turnF0) || turnF0 < 185);
                    if (outlierMaleInFemCluster || outlierFemInMaleCluster) {
                        if (!Number.isFinite(tr.rawGenderLogit)) tr.rawGenderLogit = rawLg;
                        tr.genderLogit = Number(clsLg.toFixed(3));
                    }
                }
            }
        });
        return turns;
    }

    /**
     * Returns true when the video exceeds the long-video threshold (default 30 min)
     * so AI subtitle translation should use a sliding lookback/lookahead window
     * instead of translating an entire multi-hour track upfront.
     */
    function isLongVideoForWindowedAi(sourceCues, videoDurationSec = 0, thresholdSec = AI_LONG_VIDEO_THRESHOLD_SEC) {
        if (!Array.isArray(sourceCues) || sourceCues.length === 0) return false;
        const lastCue = sourceCues[sourceCues.length - 1];
        const lastCueEnd = (lastCue && Number.isFinite(lastCue.end)) ? lastCue.end : 0;
        const dur = Math.max(Number.isFinite(videoDurationSec) ? videoDurationSec : 0, lastCueEnd);
        return dur > thresholdSec;
    }

    /**
     * Computes the active AI translation window around the playhead.
     * - Videos <= 30 min: full video (`windowed: false`, `[0, Infinity]`).
     * - Videos > 30 min: `[max(0, currentSec - 5 min), currentSec + 30 min]`.
     */
    function computeAiTranslationWindow(currentSec, totalDurationSec, opts = {}) {
        const thresholdSec = Number.isFinite(opts.thresholdSec) ? opts.thresholdSec : AI_LONG_VIDEO_THRESHOLD_SEC;
        const lookbackSec = Number.isFinite(opts.lookbackSec) ? Math.max(0, opts.lookbackSec) : AI_WINDOW_LOOKBACK_SEC;
        const lookaheadSec = Number.isFinite(opts.lookaheadSec) ? Math.max(60, opts.lookaheadSec) : AI_WINDOW_LOOKAHEAD_SEC;
        const dur = Number.isFinite(totalDurationSec) ? Math.max(0, totalDurationSec) : 0;
        if (dur <= thresholdSec) {
            return { windowed: false, startSec: 0, endSec: Infinity };
        }
        const cur = Math.max(0, Number.isFinite(currentSec) ? currentSec : 0);
        return {
            windowed: true,
            startSec: Math.max(0, cur - lookbackSec),
            endSec: cur + lookaheadSec
        };
    }

    /**
     * Fast O(log N + K) check for whether an untranslated, unqueued cue lies within
     * the immediate trigger horizon (`[cur - behindTriggerSec .. cur + prefetchMarginSec]`).
     * For a 30-min translated window `[0..30:00]`, this stays false through 24:59 and
     * flips true at 25:00 (5 min before the untranslated boundary) or immediately on seek.
     */
    function needsAiWindowFetchAtTime(sourceCues, translatedMap, coveredCueIds, failedCueIds, currentSec, opts = {}) {
        if (!Array.isArray(sourceCues) || sourceCues.length === 0) return false;
        const cur = Math.max(0, Number.isFinite(currentSec) ? currentSec : 0);
        const prefetchMarginSec = Number.isFinite(opts.prefetchMarginSec) ? Math.max(0, opts.prefetchMarginSec) : AI_WINDOW_PREFETCH_MARGIN_SEC;
        const behindTriggerSec = Number.isFinite(opts.behindTriggerSec) ? Math.max(0, opts.behindTriggerSec) : AI_WINDOW_BEHIND_TRIGGER_SEC;
        const minEndSec = Math.max(0, cur - behindTriggerSec);
        const maxStartSec = cur + prefetchMarginSec;

        // Binary search for the first cue with c.end >= minEndSec
        let lo = 0;
        let hi = sourceCues.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            const c = sourceCues[mid];
            if (c && Number.isFinite(c.end) && c.end < minEndSec) {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }

        for (let i = lo; i < sourceCues.length; i += 1) {
            const c = sourceCues[i];
            if (!c) continue;
            if (Number.isFinite(c.start) && c.start > maxStartSec) break;
            if (Number.isFinite(c.end) && c.end < minEndSec) continue;
            const id = c.index;
            if (translatedMap && translatedMap.has(id)) continue;
            if (coveredCueIds && coveredCueIds.has(id)) continue;
            if (failedCueIds && failedCueIds.has(id)) continue;
            return true;
        }
        return false;
    }

    /**
     * Splits an ascending array of cue indices into contiguous batches of at most `maxSize`,
     * breaking whenever there is a large gap (>8 cues) so Gemini context windows stay coherent.
     */
    function chunkContiguousCueIndices(indexList, maxSize, priorityFirst = false) {
        if (!Array.isArray(indexList) || indexList.length === 0) return [];
        const limit = Math.max(1, Number(maxSize) || 1);
        const batches = [];
        let cur = [];
        for (let i = 0; i < indexList.length; i += 1) {
            const idx = indexList[i];
            const prev = cur.length > 0 ? cur[cur.length - 1] : -1;
            if (cur.length > 0 && (cur.length >= limit || (idx - prev) > 8)) {
                batches.push({ indices: cur, priority: priorityFirst && batches.length === 0 });
                cur = [];
            }
            cur.push(idx);
        }
        if (cur.length > 0) {
            batches.push({ indices: cur, priority: priorityFirst && batches.length === 0 });
        }
        return batches;
    }

    /**
     * Builds priority-first translation batches restricted to `[windowStartSec, windowEndSec]`,
     * excluding already-translated and currently in-flight/queued cue IDs.
     * Order:
     *   1. Immediate priority batch right around `currentSec` (~2-3s latency on play or seek).
     *   2. Forward batches from `currentSec` to `windowEndSec` (chronological).
     *   3. Lookback batches from `currentSec` backward to `windowStartSec` (closest-to-playhead first,
     *      chronological inside each batch).
     */
    function buildWindowedPriorityBatches(sourceCues, currentSec, opts = {}) {
        if (!Array.isArray(sourceCues) || sourceCues.length === 0) return [];
        const prioSize = Math.max(6, Number(opts.priorityBatchSize) || 28);
        const bgSize = Math.max(prioSize, Number(opts.backgroundBatchSize) || 100);
        const windowStartSec = Number.isFinite(opts.windowStartSec) ? Math.max(0, opts.windowStartSec) : 0;
        const windowEndSec = Number.isFinite(opts.windowEndSec) ? opts.windowEndSec : Infinity;
        const translatedMap = opts.translatedMap || null;
        const skipCueIds = opts.skipCueIds || null;
        const cur = Math.max(0, Number.isFinite(currentSec) ? currentSec : 0);

        // Binary search lower bound for c.end >= windowStartSec
        let startIdx = 0;
        if (windowStartSec > 0) {
            let lo = 0;
            let hi = sourceCues.length;
            while (lo < hi) {
                const mid = (lo + hi) >> 1;
                const c = sourceCues[mid];
                if (c && Number.isFinite(c.end) && c.end < windowStartSec) lo = mid + 1;
                else hi = mid;
            }
            startIdx = lo;
        }

        const cand = [];
        for (let i = startIdx; i < sourceCues.length; i += 1) {
            const c = sourceCues[i];
            if (!c) continue;
            if (Number.isFinite(c.start) && c.start > windowEndSec) break;
            if (Number.isFinite(c.end) && c.end < windowStartSec) continue;
            if (translatedMap && translatedMap.has(c.index)) continue;
            if (skipCueIds && skipCueIds.has(c.index)) continue;
            cand.push(i);
        }
        if (cand.length === 0) return [];

        // Locate the candidate closest to currentSec (at or just ahead of playhead)
        let pivotPos = -1;
        for (let k = 0; k < cand.length; k += 1) {
            const c = sourceCues[cand[k]];
            if (c && c.end >= cur - 1) {
                pivotPos = k;
                break;
            }
        }
        // If all remaining untranslated cues in the window are strictly behind playhead (lookback-only),
        // prioritize the ones closest to the playhead (tail of cand).
        let prioPos;
        if (pivotPos === -1) {
            prioPos = Math.max(0, cand.length - prioSize);
        } else {
            prioPos = Math.max(0, pivotPos - 2);
            // Don't pull back across a large discontinuity (>8 source cues) into a stale cluster
            while (prioPos < pivotPos && (cand[prioPos + 1] - cand[prioPos]) > 8) {
                prioPos += 1;
            }
        }

        // Priority slice stops early if there is a discontinuity (>8 cues)
        let prioEnd = prioPos + 1;
        while (prioEnd < cand.length && (prioEnd - prioPos) < prioSize) {
            if ((cand[prioEnd] - cand[prioEnd - 1]) > 8) break;
            prioEnd += 1;
        }

        const batches = [];
        batches.push({ indices: cand.slice(prioPos, prioEnd), priority: true });

        // 2. Forward batches (prioEnd -> end of window)
        const forwardSlice = cand.slice(prioEnd);
        if (forwardSlice.length > 0) {
            const fwdBatches = chunkContiguousCueIndices(forwardSlice, bgSize, false);
            for (let b = 0; b < fwdBatches.length; b += 1) batches.push(fwdBatches[b]);
        }

        // 3. Lookback batches (windowStart -> prioPos), ordered closest-to-playhead first
        if (prioPos > 0) {
            const backSlice = cand.slice(0, prioPos);
            const backChrono = chunkContiguousCueIndices(backSlice, bgSize, false);
            for (let b = backChrono.length - 1; b >= 0; b -= 1) {
                batches.push(backChrono[b]);
            }
        }

        return batches;
    }

    /**
     * Drops not-yet-sent queued batches that lie completely outside the active seek window
     * `[windowStartSec - marginSec, windowEndSec + marginSec]` so rapid seeking on multi-hour
     * videos immediately focuses API quota on the new playback position.
     */
    function pruneOutOfWindowQueuedBatches(queue, sourceCues, windowStartSec, windowEndSec, marginSec = 60) {
        if (!Array.isArray(queue) || queue.length === 0 || !Array.isArray(sourceCues)) {
            return { kept: Array.isArray(queue) ? queue.slice() : [], prunedCueIds: [] };
        }
        const minSec = Math.max(0, (Number.isFinite(windowStartSec) ? windowStartSec : 0) - marginSec);
        const maxSec = Number.isFinite(windowEndSec) ? (windowEndSec + marginSec) : Infinity;
        const kept = [];
        const prunedCueIds = [];

        for (let q = 0; q < queue.length; q += 1) {
            const batch = queue[q];
            const idxs = Array.isArray(batch && batch.indices)
                ? batch.indices
                : (() => {
                    const out = [];
                    if (batch && Number.isFinite(batch.start) && Number.isFinite(batch.end)) {
                        for (let i = batch.start; i < batch.end; i += 1) out.push(i);
                    }
                    return out;
                })();
            if (idxs.length === 0) continue;
            const cFirst = sourceCues[idxs[0]];
            const cLast = sourceCues[idxs[idxs.length - 1]];
            if (!cFirst || !cLast) continue;
            const overlaps = cLast.end >= minSec && cFirst.start <= maxSec;
            if (overlaps) {
                kept.push(batch);
            } else {
                for (let k = 0; k < idxs.length; k += 1) {
                    const c = sourceCues[idxs[k]];
                    if (c && Number.isFinite(c.index)) prunedCueIds.push(c.index);
                }
            }
        }
        return { kept, prunedCueIds };
    }

    const api = {
        SENTENCE_TERMINAL_RE,
        CONTINUATION_GAP_MAX_SEC,
        VALID_CHANNEL_RULES,
        AI_LONG_VIDEO_THRESHOLD_SEC,
        AI_WINDOW_LOOKBACK_SEC,
        AI_WINDOW_LOOKAHEAD_SEC,
        AI_WINDOW_PREFETCH_MARGIN_SEC,
        AI_WINDOW_BEHIND_TRIGGER_SEC,
        isContinuationPair,
        formatDisplayCueText,
        applyContinuationEllipsisToWords,
        normalizeDuckLevel,
        baseLangTag,
        shouldAutoSkipSameLang,
        normalizeChannelRule,
        normalizeChannelRules,
        normalizeChannelTriState,
        normalizeChannelSpeakerCount,
        normalizeChannelProfile,
        normalizeChannelProfiles,
        isChannelProfileCustomized,
        resolveChannelProfile,
        extractChannelKey,
        normalizeChannelAvatarUrl,
        formatTimestampMMSS,
        buildLiveSegmentsFromCues,
        parseAiMultiSpeakerMarkup,
        splitMidCueSpeakerTurns,
        expandCuesForMultiSpeaker,
        splitTextForSpeakerTurn,
        refineLiveSegmentsWithSpeakerTurns,
        stabilizeSpeakerTurnsByPyannoteCluster,
        alignCuesAndSegmentsToSpeech,
        detectLiveInputSyncDrift,
        resolveLiveSegmentCues,
        findLowestEnergySplitOffset,
        evaluateLiveWarmupWindow,
        buildLiveSubtitleCues,
        encodeFloat32ToWavBase64,
        normalizeAudioAlignedCues,
        spliceAudioAlignedWindowCues,
        isLongVideoForWindowedAi,
        computeAiTranslationWindow,
        needsAiWindowFetchAtTime,
        buildWindowedPriorityBatches,
        pruneOutOfWindowQueuedBatches
    };

    root.FixYtSubHelpers = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : self);