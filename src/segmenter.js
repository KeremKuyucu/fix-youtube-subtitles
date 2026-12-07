(function (root) {
    'use strict';

    const NETFLIX_MAX_CUE_MS = 14500;
    const CLOSING_PUNCT_ONLY_RE = /^[,.;:!?…。，、；：？！؟।")\]」』»]+$/;
    const LEADING_PUNCT_RE = /^([.,;:!?…。，、；：？！،؛؟]+)\s*([\s\S]+)$/;
    const CLAUSE_PUNCT_END_RE = /[,;:—\-،؛、，：]["')\]」』»]*$/;
    const SENTENCE_END_PUNCT_RE = /([.!?…。！？؟।]+)(["')\]」』»]*)$/;
    const ANY_BREAK_PUNCT_END_RE = /[,.;:!?…—\-،؛؟。，、；：？！।]["')\]」』»]*$/;
    const OPEN_QUOTE_CHAR_RE = /^["「『«(\[]$/; const LOWERCASE_CONT_RE = /^[a-zğüşöçıà-öø-ÿа-яёіїєґ]/; const BRACKET_SOUND_TAG_RE = /(?:\[[^\]\n]{1,60}\]|［[^］\n]{1,60}］|【[^】\n]{1,60}】)/g;
    const HAS_LETTER_OR_NOTE_RE = /[\p{L}♪♫♬]/u;
    const STANDALONE_NOTE_TOKEN_RE = /(?:^|\s)[♪♫♬]+(?=\s|$)/g;
    const STANDALONE_PAREN_SOUND_RE = /^(?:\([^)\n]{1,35}\)|（[^）\n]{1,35}）)$/;
    const SPEAKER_ARROW_RE = /(?:^|\s)>>+(?=\s|$)/g;

    function startsWithLowercaseContinuation(word) {
        if (!word) return false;
        const stripped = String(word).replace(/^["'«„「『(\[]+/, '');
        return LOWERCASE_CONT_RE.test(stripped);
    }

    /**
     * Removes YouTube broadcast speaker-change chevrons (">>", ">> >>") from display text
     * while collapsing redundant whitespace.
     */
    function stripSpeakerArrows(str) {
        if (!str || str.indexOf('>>') === -1) return str || '';
        return str.replace(SPEAKER_ARROW_RE, ' ').replace(/\s+/g, ' ').trim();
    }

    /**
     * Removes non-speech sound/SDH tags like [Music], [Laughing], [Applause], [Müzik],
     * standalone music notes, and standalone short parenthesized cues like (laughs),
     * while preserving profanity placeholders like [ __ ] and spoken parenthetical text.
     */
    function stripSoundEffectTags(str, isWholeEvent) {
        if (!str) return '';
        let removed = false;
        let out = str.replace(BRACKET_SOUND_TAG_RE, (match) => {
            const inner = match.slice(1, -1).trim();
            if (!inner || !HAS_LETTER_OR_NOTE_RE.test(inner)) return match;
            removed = true;
            return ' ';
        });

        out = out.replace(STANDALONE_NOTE_TOKEN_RE, () => {
            removed = true;
            return ' ';
        });

        const trimmed = out.replace(/\s+/g, ' ').trim();
        if (isWholeEvent && STANDALONE_PAREN_SOUND_RE.test(trimmed)) {
            const inner = trimmed.slice(1, -1).trim();
            const wordCount = inner.split(/\s+/).filter(Boolean).length;
            if (inner && HAS_LETTER_OR_NOTE_RE.test(inner) && !/\d/.test(inner) && wordCount <= 4) {
                return '';
            }
        }

        if (!removed) return trimmed;
        return trimmed
            .replace(/\s+([,.;:!?…。，、；：？！])/g, '$1')
            .replace(/^[-–—:,;]\s*$/, '')
            .trim();
    }

    function decodeHtmlEntities(str) {
        if (!str || str.indexOf('&') === -1) return str || '';
        return str
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/&#x27;/gi, "'")
            .replace(/&nbsp;/g, ' ');
    }

    function normalizeSubtitleText(str) {
        return decodeHtmlEntities(str || '')
            .replace(/[\u200B-\u200D\uFEFF]/g, '')
            .replace(/\s+/g, ' ')
            .trim();
    }

    const INTL_WORD_SEGMENTER_CACHE = new Map();

    function getCachedIntlWordSegmenter(locale) {
        const key = String(locale || 'ja');
        if (INTL_WORD_SEGMENTER_CACHE.has(key)) return INTL_WORD_SEGMENTER_CACHE.get(key);
        try {
            const seg = new Intl.Segmenter(key, { granularity: 'word' });
            INTL_WORD_SEGMENTER_CACHE.set(key, seg);
            return seg;
        } catch (_e) {
            INTL_WORD_SEGMENTER_CACHE.set(key, null);
            return null;
        }
    }

    function cleanTokenForBreakEval(word) {
        return word
            .toLowerCase()
            .replace(/^["'«„「『(\[]+|[,.;:!?…。，、；：？！،؛؟"'»」』)\]]+$/g, '');
    }

    function formatSrtTime(ms) {
        const safeMs = Math.max(0, Math.round(ms));
        const hours = Math.floor(safeMs / 3600000);
        const minutes = Math.floor((safeMs % 3600000) / 60000);
        const seconds = Math.floor((safeMs % 60000) / 1000);
        const millis = safeMs % 1000;
        return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
    }

    function tokenizeWordsForLanguage(text, profile) {
        const clean = normalizeSubtitleText(text);
        if (!clean) return [];

        if (profile && profile.wordMode === 'cjk') {
            let rawTokens = [];
            if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
                const seg = getCachedIntlWordSegmenter(profile.code || 'ja');
                if (seg) {
                    for (const part of seg.segment(clean)) {
                        const s = part.segment;
                        if (!s || /^\s+$/.test(s)) continue;
                        rawTokens.push(s);
                    }
                } else {
                    rawTokens = Array.from(clean.replace(/\s+/g, ''));
                }
            } else {
                rawTokens = Array.from(clean.replace(/\s+/g, ''));
            }

            // Attach trailing punctuation/closing quotes to preceding token,
            // and leading opening quotes to following token so breaks never strand punctuation.
            const merged = [];
            let pendingPrefix = '';
            for (let i = 0; i < rawTokens.length; i++) {
                let tok = rawTokens[i];
                if (/^[「『("'\[]$/.test(tok)) {
                    pendingPrefix += tok;
                    continue;
                }
                if (CLOSING_PUNCT_ONLY_RE.test(tok) && merged.length > 0 && !pendingPrefix) {
                    merged[merged.length - 1] += tok;
                    continue;
                }
                if (pendingPrefix) {
                    tok = pendingPrefix + tok;
                    pendingPrefix = '';
                }
                merged.push(tok);
            }
            if (pendingPrefix && merged.length > 0) {
                merged[merged.length - 1] += pendingPrefix;
            }
            return merged;
        }

        return clean.split(' ').filter(Boolean);
    }

    function needsSpaceBetween(prevTok, nextTok, profile) {
        if (!prevTok || !nextTok) return false;
        if (profile && profile.wordMode === 'cjk') {
            return /[A-Za-z0-9]$/.test(prevTok) && /^[A-Za-z0-9]/.test(nextTok);
        }
        return true;
    }

    function joinTokens(tokens, profile) {
        if (!tokens || tokens.length === 0) return '';
        let out = tokens[0];
        for (let i = 1; i < tokens.length; i++) {
            out += (needsSpaceBetween(tokens[i - 1], tokens[i], profile) ? ' ' : '') + tokens[i];
        }
        return out;
    }

    function measureTokenJoinLength(tokens, start, end, profile) {
        let len = 0;
        for (let i = start; i <= end; i++) {
            if (i > start && needsSpaceBetween(tokens[i - 1], tokens[i], profile)) {
                len += 1;
            }
            len += tokens[i].length;
        }
        return len;
    }

    function isAbbreviation(word, profile) {
        if (!profile || !profile.abbreviations || profile.abbreviations.length === 0) return false;
        const clean = word.replace(/\.$/, '');
        return profile.abbreviations.some(abbr => abbr.toLowerCase() === clean.toLowerCase());
    }

    function isNoBreakAfterWord(word, profile) {
        if (!profile || !profile.noBreakAfter) return false;
        // Punctuation (comma, period, question mark, etc.) overrides noBreakAfter
        if (ANY_BREAK_PUNCT_END_RE.test(word) && !isAbbreviation(word, profile)) return false;
        const clean = cleanTokenForBreakEval(word);
        return profile.noBreakAfter.has(clean);
    }

    /**
     * Extract raw events from YouTube json3, preserving word-level tOffsetMs timings
     * whenever present (typical of ASR tracks) so silence tails and Karaoke sync are exact.
     */
    function extractRawEventsFromJson3(json3Data, stripSoundTags = true, keepSpeakerArrows = false) {
        const rawEvents = [];
        for (const ev of (json3Data && json3Data.events) || []) {
            if (!ev.segs || ev.segs.length === 0) continue;

            const startMs = typeof ev.tStartMs === 'number' ? ev.tStartMs : 0;
            const durationMs = (typeof ev.dDurationMs === 'number' && ev.dDurationMs > 0) ? ev.dDurationMs : 2000;
            const eventEndMs = startMs + durationMs;

            // Detect whether this event carries true word-level tOffsetMs offsets
            let offsetCount = 0;
            for (let k = 0; k < ev.segs.length; k++) {
                if (typeof ev.segs[k].tOffsetMs === 'number' && ev.segs[k].tOffsetMs > 0) {
                    offsetCount++;
                }
            }

            if (offsetCount >= 1 && ev.segs.length >= 2) {
                const subPieces = [];
                let bracketDepth = 0;
                const countOpens = (s) => (s.match(/[\[［【]/g) || []).length;
                const countCloses = (s) => (s.match(/[\]］】]/g) || []).length;

                for (let k = 0; k < ev.segs.length; k++) {
                    const seg = ev.segs[k];
                    const rawUtf8 = decodeHtmlEntities(seg.utf8 || '');
                    const trimmed = rawUtf8.replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
                    if (!trimmed) continue;

                    const hasLeadingSpace = /^\s/.test(rawUtf8);
                    const offMs = typeof seg.tOffsetMs === 'number' ? Math.max(0, seg.tOffsetMs) : 0;
                    const pieceStart = startMs + offMs;

                    // Keep multi-word bracketed tags (e.g. "[Upbeat" + " music" + " playing]") unified
                    if (bracketDepth > 0 && subPieces.length > 0) {
                        subPieces[subPieces.length - 1].text += (hasLeadingSpace ? ' ' : '') + trimmed;
                        bracketDepth = Math.max(0, bracketDepth + countOpens(trimmed) - countCloses(trimmed));
                        continue;
                    }

                    // Attach suffix/contraction/punctuation without leading space onto preceding piece
                    if (!hasLeadingSpace && subPieces.length > 0 && (/^['’]/.test(trimmed) || CLOSING_PUNCT_ONLY_RE.test(trimmed))) {
                        subPieces[subPieces.length - 1].text += trimmed;
                        bracketDepth = Math.max(0, bracketDepth + countOpens(trimmed) - countCloses(trimmed));
                        continue;
                    }

                    subPieces.push({
                        startMs: pieceStart,
                        endMs: eventEndMs,
                        text: trimmed,
                        fromWordOffset: true
                    });
                    bracketDepth = Math.max(0, bracketDepth + countOpens(trimmed) - countCloses(trimmed));
                }

                for (let p = 0; p < subPieces.length; p++) {
                    const cur = subPieces[p];
                    const nxt = subPieces[p + 1];
                    if (nxt && nxt.startMs > cur.startMs) {
                        cur.endMs = nxt.startMs;
                    } else {
                        cur.endMs = Math.max(cur.startMs + 80, eventEndMs);
                    }
                    if (!keepSpeakerArrows) {
                        cur.text = stripSpeakerArrows(cur.text);
                        if (!cur.text) continue;
                    }
                    if (stripSoundTags) {
                        cur.text = stripSoundEffectTags(cur.text, subPieces.length === 1);
                        if (!cur.text) continue;
                    }
                    rawEvents.push(cur);
                }
            } else {
                let text = normalizeSubtitleText(ev.segs.map(s => s.utf8 || '').join(''));
                if (!keepSpeakerArrows) {
                    text = stripSpeakerArrows(text);
                }
                if (stripSoundTags) {
                    text = stripSoundEffectTags(text, true);
                }
                if (!text) continue;
                rawEvents.push({
                    startMs,
                    endMs: eventEndMs,
                    text,
                    fromWordOffset: false
                });
            }
        }
        return rawEvents;
    }

    function repairChunkBoundaries(rawEvents) {
        const cleaned = [];
        for (const ev of rawEvents) {
            const text = normalizeSubtitleText(ev.text);
            if (!text) continue;
            const startMs = typeof ev.startMs === 'number' ? ev.startMs : 0;
            const endMs = (typeof ev.endMs === 'number' && ev.endMs > startMs) ? ev.endMs : startMs + 2000;
            cleaned.push({ startMs, endMs, text, fromWordOffset: Boolean(ev.fromWordOffset) });
        }
        cleaned.sort((a, b) => a.startMs - b.startMs);

        const chunks = [];
        let openQuotesCount = 0;
        const countQuotes = (s) => (s.match(/"/g) || []).length;

        for (let i = 0; i < cleaned.length; i++) {
            const cur = { ...cleaned[i] };

            if (chunks.length > 0) {
                const prev = chunks[chunks.length - 1];

                // Pure punctuation / closing quote attaches to previous chunk while advancing endMs
                if (CLOSING_PUNCT_ONLY_RE.test(cur.text)) {
                    prev.text = (prev.text + cur.text).trim();
                    prev.endMs = Math.max(prev.endMs, cur.endMs);
                    openQuotesCount += countQuotes(cur.text);
                    continue;
                }

                // Move leading punctuation from next chunk onto previous chunk
                const leadMatch = cur.text.match(LEADING_PUNCT_RE);
                if (leadMatch) {
                    prev.text = (prev.text + leadMatch[1]).trim();
                    cur.text = leadMatch[2].trim();
                } else if (openQuotesCount % 2 === 1) {
                    const closeQMatch = cur.text.match(/^"([.,;:!?…]*)\s+([\s\S]+)$/);
                    if (closeQMatch) {
                        prev.text = (prev.text + '"' + closeQMatch[1]).trim();
                        cur.text = closeQMatch[2].trim();
                        openQuotesCount++;
                    } else if (/^"([.,;:!?…]*)$/.test(cur.text)) {
                        prev.text = (prev.text + cur.text).trim();
                        prev.endMs = Math.max(prev.endMs, cur.endMs);
                        openQuotesCount++;
                        continue;
                    }
                }

                // Move dangling opening quote at end of previous chunk to start of current chunk
                if ((openQuotesCount % 2 === 1) && /\s"$/.test(prev.text)) {
                    prev.text = prev.text.slice(0, -1).trim();
                    cur.text = ('"' + cur.text).trim();
                } else if ((openQuotesCount % 2 === 1) && OPEN_QUOTE_CHAR_RE.test(prev.text)) {
                    chunks.pop();
                    cur.text = (prev.text + cur.text).trim();
                }
            }

            if (cur.text) {
                openQuotesCount += countQuotes(cur.text);
                chunks.push(cur);
            }
        }

        return chunks;
    }

    /**
     * Returns true only when a piece represents a true single spoken word/token
     * rather than a multi-word translated line carrying a single line-break tOffsetMs.
     */
    function isSingleWordPiece(text, profile) {
        if (!text) return false;
        if (profile && profile.wordMode === 'cjk') {
            return text.length <= 5 && !/\s/.test(text);
        }
        return !/\s/.test(text) && text.length <= 24;
    }

    function maxPlausibleSpeechDurationMs(textLen, profile, isSingleWordOffset) {
        const isCjk = profile && profile.wordMode === 'cjk';
        if (isSingleWordOffset) {
            return Math.min(1050, Math.max(360, Math.round(textLen * (isCjk ? 210 : 75) + 220)));
        }
        return Math.max(1350, Math.round(textLen * (isCjk ? 200 : 68) + 520));
    }

    function buildTimedTokens(chunks, profile, opts = {}) {
        const hasSourceTimeline = Boolean(opts && opts.hasSourceTimeline);
        const tokens = [];
        for (let i = 0; i < chunks.length; i++) {
            const c = chunks[i];
            const next = chunks[i + 1];
            let spokenEndMs = c.endMs;
            let gapAfterMs = 0;

            if (next) {
                if (next.startMs > c.endMs) {
                    spokenEndMs = c.endMs;
                } else if (next.startMs > c.startMs) {
                    spokenEndMs = next.startMs;
                } else {
                    spokenEndMs = Math.max(c.startMs + 80, c.endMs);
                }
            } else {
                spokenEndMs = Math.max(c.startMs + 200, c.endMs);
            }

            const isTrueSingleWord = Boolean(c.fromWordOffset && isSingleWordPiece(c.text, profile));
            const endsSentence = SENTENCE_END_PUNCT_RE.test(c.text);
            const rawGapAfter = next ? (next.startMs - spokenEndMs) : Infinity;

            // Clamp YouTube's phantom trailing dDurationMs inflation only when:
            // - true single-word tOffsetMs token (never cap multi-word translated lines at 1.05s!), OR
            // - single-track mode cleanly at a sentence end or multi-second silence (>=1650ms) so an
            //   intra-sentence 500-1400ms breath pause never turns into an artificial >1850ms gap.
            const midSentPauseOnly = !isTrueSingleWord && !hasSourceTimeline && !endsSentence && Boolean(next) && rawGapAfter < 1650;
            const canClampTail = isTrueSingleWord
                || (!hasSourceTimeline && !midSentPauseOnly && (!next || rawGapAfter >= 450 || endsSentence));
            if (canClampTail) {
                const ceiling = maxPlausibleSpeechDurationMs(c.text.length, profile, isTrueSingleWord);
                if (spokenEndMs - c.startMs > ceiling) {
                    spokenEndMs = c.startMs + ceiling;
                }
            }

            if (next && next.startMs > spokenEndMs) {
                gapAfterMs = next.startMs - spokenEndMs;
            }

            const words = tokenizeWordsForLanguage(c.text, profile);
            if (words.length === 0) continue;

            const totalDuration = Math.max(50, spokenEndMs - c.startMs);
            const totalChars = words.reduce((sum, w) => sum + Math.max(1, w.length), 0);
            let cursor = c.startMs;

            for (let wIdx = 0; wIdx < words.length; wIdx++) {
                const w = words[wIdx];
                const dur = totalDuration * (Math.max(1, w.length) / totalChars);
                const wStart = Math.round(cursor);
                const wEnd = wIdx === words.length - 1 ? Math.round(spokenEndMs) : Math.round(cursor + dur);
                tokens.push({
                    word: w,
                    startMs: wStart,
                    endMs: Math.max(wStart + 20, wEnd),
                    gapAfterMs: wIdx === words.length - 1 ? gapAfterMs : 0,
                    fromWordOffset: isTrueSingleWord && words.length === 1
                });
                cursor += dur;
            }
        }
        return tokens;
    }

    /**
     * Extracts timestamps of genuinely empty / newline-only YouTube placeholder events
     * (excluding sound-effect tags like [Music]) emitted when YouTube's tlang= server
     * defers an SOV-translated sentence onto a later event.
     */
    function extractDeferredPlaceholderStarts(json3Data) {
        const starts = [];
        for (const ev of (json3Data && json3Data.events) || []) {
            if (!ev.segs || ev.segs.length === 0) continue;
            if (ev.aAppend === 1) continue;
            const rawJoined = decodeHtmlEntities(ev.segs.map(s => s.utf8 || '').join(''));
            const trimmed = rawJoined.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
            const dur = typeof ev.dDurationMs === 'number' ? ev.dDurationMs : 0;
            if (!trimmed && typeof ev.tStartMs === 'number' && dur >= 250) {
                starts.push(ev.tStartMs);
            }
        }
        starts.sort((a, b) => a - b);
        return starts;
    }

    /**
     * Builds ground-truth spoken utterance and continuous speech-span intervals
     * from the original-language YouTube json3 track so auto-translated tracks
     * (e.g. EN -> TR/JA/KO/DE) can recover from YouTube's SOV-deferred late starts
     * and phantom mid-sentence gaps without pulling captions into real silence or [Music].
     */
    function buildSourceSpeechTimeline(sourceJson3, sourceProfile, stripSoundTags) {
        if (!sourceJson3 || !Array.isArray(sourceJson3.events) || sourceJson3.events.length === 0) {
            return null;
        }
        // Keep ">>" speaker-change markers on the source track so speaker turns delimit utterances cleanly
        const raw = extractRawEventsFromJson3(sourceJson3, stripSoundTags, true);
        const srcChunks = repairChunkBoundaries(raw);
        const srcTokens = buildTimedTokens(srcChunks, sourceProfile, { hasSourceTimeline: false });
        if (srcTokens.length === 0) return null;

        const utterances = [];
        let uStart = srcTokens[0].startMs;
        let inQuotes = false;
        for (let i = 0; i < srcTokens.length; i++) {
            const tok = srcTokens[i];
            const nextTok = srcTokens[i + 1];
            const qc = (tok.word.match(/"/g) || []).length;
            if (qc % 2 === 1) inQuotes = !inQuotes;
            const isLast = i === srcTokens.length - 1;
            const sentEnd = isSentenceBoundary(srcTokens, i, inQuotes, sourceProfile);
            // Respect YouTube speaker-change markers (">>" and "- ") and real silences, but never
            // split a single English sentence mid-clause on a 450-900ms ASR breath gap.
            const nextSpeakerChange = !isLast && (
                (/^>>/.test(nextTok.word) && (tok.gapAfterMs >= 250 || i > 0))
                || ((sentEnd || tok.gapAfterMs >= 250) && /^[-–—]$/.test(nextTok.word) && i > 0)
            );
            const nextLowerCont = !isLast && startsWithLowercaseContinuation(nextTok.word);
            const clausePause = !nextLowerCont && tok.gapAfterMs >= 950 && CLAUSE_PUNCT_END_RE.test(tok.word);
            const realPause = tok.gapAfterMs >= (nextLowerCont ? 1650 : 1300);
            if (isLast || realPause || clausePause || sentEnd || nextSpeakerChange) {
                utterances.push({
                    startMs: uStart,
                    endMs: Math.max(uStart + 100, tok.endMs),
                    endsSentence: Boolean(sentEnd),
                    nextStartsSpeaker: Boolean(nextSpeakerChange)
                });
                if (!isLast) {
                    uStart = nextTok.startMs;
                    if (realPause || nextSpeakerChange) inQuotes = false;
                }
            }
        }

        const spans = [];
        for (const u of utterances) {
            const prev = spans[spans.length - 1];
            if (prev && u.startMs - prev.endMs < 750) {
                prev.endMs = Math.max(prev.endMs, u.endMs);
            } else {
                spans.push({ startMs: u.startMs, endMs: u.endMs });
            }
        }
        return { utterances, spans };
    }

    function measureCoveredSpeechMs(spans, rangeStart, rangeEnd) {
        if (!spans || spans.length === 0 || rangeEnd <= rangeStart) return 0;
        let lo = 0;
        let hi = spans.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (spans[mid].endMs <= rangeStart) lo = mid + 1;
            else hi = mid;
        }
        let covered = 0;
        for (let i = lo; i < spans.length; i++) {
            const s = spans[i];
            if (s.startMs >= rangeEnd) break;
            covered += Math.min(rangeEnd, s.endMs) - Math.max(rangeStart, s.startMs);
        }
        return covered;
    }

    function findUtteranceIndexAt(utterances, tMs) {
        if (!utterances || utterances.length === 0) return -1;
        let lo = 0;
        let hi = utterances.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (utterances[mid].startMs <= tMs + 150) lo = mid + 1;
            else hi = mid;
        }
        let bestIdx = -1;
        let bestDist = Infinity;
        for (let i = lo - 1; i >= 0; i--) {
            const u = utterances[i];
            if (tMs >= u.startMs - 150 && tMs <= u.endMs + 260) {
                const dist = (tMs >= u.startMs && tMs <= u.endMs)
                    ? 0
                    : Math.min(Math.abs(tMs - u.startMs), Math.abs(tMs - u.endMs)) + 1;
                if (dist < bestDist) {
                    bestDist = dist;
                    bestIdx = i;
                    if (dist === 0) break;
                }
            } else if (u.endMs + 260 < tMs && (lo - i) > 6) {
                break;
            }
        }
        return bestIdx;
    }

    /**
     * Aligns translated chunks onto the original-language speech timeline:
     * 0. Normalizes YouTube's overlapping 4-6s rolling dDurationMs windows first so
     *    bloated earlier chunks never mask late-starting SOV-deferred chunks.
     * 1. Pulls back late-starting SOV-deferred chunks to the exact unclaimed onset
     *    of their covering source utterance (respecting real silences).
     * 2. Closes phantom mid-sentence gaps where source speech is continuous.
     * 3. Trims bloated translated tails that linger into confirmed source silence.
     */
    function alignTranslatedChunksWithSource(chunks, timeline, targetProfile) {
        if (!timeline || !timeline.utterances.length || !chunks || chunks.length === 0) {
            return chunks;
        }
        const { utterances, spans } = timeline;
        const isCjk = targetProfile && targetProfile.wordMode === 'cjk';
        const targetMsPerChar = isCjk ? 140 : 52;
        const aligned = chunks.map(c => ({ ...c }));

        // Pass 0: Trim raw YouTube rolling overlaps (dDurationMs = 4-6s) and clip
        // sentence-ending chunks whose rolling hold bleeds past their own source utterance.
        for (let i = 0; i < aligned.length; i++) {
            const cur = aligned[i];
            const next = i < aligned.length - 1 ? aligned[i + 1] : null;
            if (next && cur.endMs > next.startMs - 20) {
                cur.endMs = Math.max(cur.startMs + 80, next.startMs - 20);
            }

            const startUIdx = findUtteranceIndexAt(utterances, cur.startMs);
            if (startUIdx !== -1 && SENTENCE_END_PUNCT_RE.test(cur.text)) {
                const startU = utterances[startUIdx];
                const plausibleDur = Math.max(1200, Math.round(cur.text.length * (isCjk ? 175 : 62) + 420));
                if (cur.endMs > startU.endMs + 400 && (cur.endMs - cur.startMs) > plausibleDur) {
                    const nextU = startUIdx + 1 < utterances.length ? utterances[startUIdx + 1] : null;
                    // Clip when a later distinct utterance starts inside cur's bloated tail
                    // AND the next translated chunk actually belongs to that next utterance
                    // (never clip when cur itself translates nextU and next starts much later!),
                    // or when real silence follows startU.
                    const nextOwnsNextU = Boolean(next && nextU && next.startMs < nextU.endMs - 200);
                    const bleedsIntoNextUtt = nextOwnsNextU && nextU.startMs > cur.startMs + 280 && cur.endMs > nextU.startMs + 250;
                    const silentAfterStartU = nextU
                        ? (nextU.startMs - startU.endMs >= 350 && (!next || next.startMs < nextU.endMs - 200))
                        : true;
                    if (bleedsIntoNextUtt || silentAfterStartU) {
                        const minHold = Math.min(950, Math.max(580, cur.text.length * (isCjk ? 120 : 42)));
                        const targetEnd = Math.max(cur.startMs + minHold, startU.endMs + 300);
                        if (targetEnd < cur.endMs) {
                            cur.endMs = targetEnd;
                        }
                    }
                }
            }
        }

        // Pass 1-3: Align chunk starts & ends cleanly to source utterances and spans
        for (let i = 0; i < aligned.length; i++) {
            const cur = aligned[i];
            const prev = i > 0 ? aligned[i - 1] : null;
            const next = i < aligned.length - 1 ? aligned[i + 1] : null;
            const origStartMs = cur.startMs;
            let minAllowedStart = prev ? (prev.endMs + 20) : 0;
            let gapBefore = prev ? (cur.startMs - prev.endMs) : cur.startMs;

            // Step 1: Check covering source utterance for cur.startMs — even if prev's
            // untrimmed tail still bled up to cur.startMs!
            const uIdx = findUtteranceIndexAt(utterances, cur.startMs);
            if (uIdx !== -1) {
                const u = utterances[uIdx];
                // If prev's tail bled into u.startMs while cur sits later inside u (e.g. SOV deferral),
                // reclaim the bloated overlap from prev down to safeClip while preserving prev's min read time.
                if (prev && u.startMs < cur.startMs - 250 && prev.endMs > u.startMs - 20 && u.startMs > prev.startMs + 280) {
                    const prevNeeded = Math.max(620, Math.min(950, Math.round(prev.text.length * (isCjk ? 125 : 44))));
                    const safeClip = Math.max(u.startMs - 20, prev.startMs + prevNeeded);
                    const curDurNow = cur.endMs - cur.startMs;
                    const curNeeded = Math.max(1100, cur.text.length * targetMsPerChar);
                    if (safeClip < cur.startMs - 200 && safeClip < prev.endMs && (curDurNow < curNeeded || SENTENCE_END_PUNCT_RE.test(prev.text))) {
                        prev.endMs = safeClip;
                        minAllowedStart = prev.endMs + 20;
                        gapBefore = cur.startMs - prev.endMs;
                    }
                }

                if (gapBefore >= 200) {
                    let targetStart = Math.max(minAllowedStart, u.startMs);

                    // If YouTube's tlang= server deferred an entire SOV sentence to the final
                    // clause (leaving preceding continuous / intra-sentence utterances unclaimed),
                    // walk backward along unclaimed utterances up to the sentence/speaker boundary.
                    const durAfterSnap = cur.endMs - targetStart;
                    const neededMs = cur.text.length * targetMsPerChar;
                    if (durAfterSnap < neededMs * 0.90 && uIdx > 0) {
                        let walkIdx = uIdx - 1;
                        let headU = u;
                        while (walkIdx >= 0) {
                            const prevU = utterances[walkIdx];
                            if (!prevU || prevU.startMs < minAllowedStart || prevU.endMs > cur.startMs) break;
                            if (prevU.nextStartsSpeaker) break;
                            const gapBetweenU = headU.startMs - prevU.endMs;
                            const canBridge = (!prevU.endsSentence && gapBetweenU < 1650) || gapBetweenU < 750;
                            if (!canBridge) break;
                            targetStart = Math.max(minAllowedStart, prevU.startMs);
                            headU = prevU;
                            walkIdx -= 1;
                        }
                    }

                    if (targetStart < cur.startMs) {
                        // Ensure we don't jump backward across a real multi-second silence void
                        const spanLen = origStartMs - targetStart;
                        const activeMs = Math.max(
                            measureCoveredSpeechMs(spans, targetStart, origStartMs),
                            measureCoveredSpeechMs(utterances, targetStart, origStartMs)
                        );
                        if (spanLen <= 450 || activeMs >= spanLen * 0.55) {
                            cur.startMs = targetStart;
                        }
                    }
                }
            } else if (prev && gapBefore >= 200) {
                // Chunk sits inside continuous source speech even if right past an utterance boundary
                const activeMs = Math.max(
                    measureCoveredSpeechMs(spans, prev.endMs, cur.startMs),
                    measureCoveredSpeechMs(utterances, prev.endMs, cur.startMs)
                );
                if (activeMs >= gapBefore * 0.75) {
                    cur.startMs = minAllowedStart;
                }
            }

            // Step 2: Close remaining phantom mid-speech gap only when continuing the same sentence
            // OR when cur is still severely compressed — never drag a comfortable new sentence
            // backward across a completed previous sentence boundary.
            if (prev) {
                const remGap = cur.startMs - prev.endMs;
                const prevEndedSent = SENTENCE_END_PUNCT_RE.test(prev.text);
                const curDur = cur.endMs - cur.startMs;
                const neededMs = cur.text.length * targetMsPerChar;
                const stillCompressed = curDur < neededMs * 0.75;
                if (remGap >= 180 && (!prevEndedSent || stillCompressed)) {
                    const activeMs = Math.max(
                        measureCoveredSpeechMs(spans, prev.endMs, cur.startMs),
                        measureCoveredSpeechMs(utterances, prev.endMs, cur.startMs)
                    );
                    const realSilenceMs = remGap - activeMs;
                    const maxAllowSilence = prevEndedSent ? 320 : 650;
                    const minActiveRatio = prevEndedSent ? 0.65 : 0.45;
                    if (realSilenceMs < maxAllowSilence && activeMs >= remGap * minActiveRatio) {
                        cur.startMs = prev.endMs + 20;
                    }
                }
            }

            // Step 3: Clamp endMs against confirmed source silence, or gently extend
            // a truncated tail up to the end of its covering utterance if space allows.
            const nextLimit = next ? (next.startMs - 20) : Infinity;
            const endUIdx = findUtteranceIndexAt(utterances, Math.max(origStartMs, cur.endMs - 80));
            if (endUIdx !== -1) {
                const endU = utterances[endUIdx];
                // Anchor tail-silence checks to the chunk's final speech span (endU) so reclaiming
                // an early SOV onset across an intra-sentence pause never truncates its ending.
                let covSpan = null;
                for (let s = 0; s < spans.length; s++) {
                    if (endU.endMs - 80 <= spans[s].endMs + 150 && endU.startMs >= spans[s].startMs - 150) {
                        covSpan = spans[s];
                        break;
                    }
                }
                if (!covSpan) {
                    for (let s = 0; s < spans.length; s++) {
                        if (cur.startMs <= spans[s].endMs + 150 && cur.endMs >= spans[s].startMs - 150) {
                            covSpan = spans[s];
                        }
                    }
                }
                const targetEndLimit = Math.min(endU.endMs, nextLimit);
                if (covSpan && cur.endMs > covSpan.endMs + 550) {
                    const silentTail = cur.endMs - covSpan.endMs;
                    const activeInTail = measureCoveredSpeechMs(spans, covSpan.endMs, cur.endMs);
                    if (silentTail > 550 && activeInTail < 120) {
                        cur.endMs = Math.max(cur.startMs + 850, covSpan.endMs + 350);
                    }
                } else if (targetEndLimit > cur.endMs + 180) {
                    const curDur = cur.endMs - cur.startMs;
                    const idealMax = Math.max(1800, cur.text.length * (isCjk ? 200 : 72) + 550);
                    if (curDur < idealMax) {
                        cur.endMs = Math.min(targetEndLimit, cur.startMs + idealMax);
                    }
                }
            }

            if (cur.endMs <= cur.startMs + 80) {
                cur.endMs = Math.min(nextLimit, cur.startMs + 350);
                if (cur.endMs <= cur.startMs + 40) cur.endMs = cur.startMs + 80;
            }
        }

        return aligned;
    }

    /**
     * Fallback recovery when sourceJson3 is unavailable on a translated track:
     * trims rolling overlaps and pulls severely compressed chunks back onto unclaimed
     * empty/newline placeholder timestamps emitted by YouTube's tlang server.
     */
    function recoverDeferredChunksFromPlaceholders(chunks, placeholderStarts, targetProfile) {
        if (!chunks || chunks.length === 0 || !placeholderStarts || placeholderStarts.length === 0) {
            return chunks;
        }
        const isCjk = targetProfile && targetProfile.wordMode === 'cjk';
        const targetMsPerChar = isCjk ? 140 : 52;
        const aligned = chunks.map(c => ({ ...c }));

        for (let i = 0; i < aligned.length; i++) {
            const cur = aligned[i];
            const prev = i > 0 ? aligned[i - 1] : null;
            const next = i < aligned.length - 1 ? aligned[i + 1] : null;

            if (next && cur.endMs > next.startMs - 20) {
                cur.endMs = Math.max(cur.startMs + 80, next.startMs - 20);
            }

            const curDur = cur.endMs - cur.startMs;
            const neededMs = Math.max(1200, cur.text.length * targetMsPerChar);
            if (curDur >= neededMs * 0.85) continue;

            // Find the earliest unclaimed placeholder within [prevSafeEnd, cur.startMs - 300] (up to 15s back for multi-line SOV deferrals)
            let prevSafeEnd = 0;
            if (prev) {
                const prevMinComfortEnd = prev.startMs + Math.max(580, Math.round(prev.text.length * (isCjk ? 115 : 40)));
                prevSafeEnd = Math.min(prev.endMs, prevMinComfortEnd);
            }
            const windowMin = Math.max(prevSafeEnd, cur.startMs - 15000);
            const windowMax = cur.startMs - 300;
            let bestPh = -1;
            const windowPhs = [];
            for (let p = 0; p < placeholderStarts.length; p++) {
                const ts = placeholderStarts[p];
                if (ts >= windowMin && ts <= windowMax) {
                    windowPhs.push(ts);
                }
            }
            if (windowPhs.length > 0) {
                // Walk backward from the latest placeholder so we don't bridge across a >7s non-speech void
                bestPh = windowPhs[windowPhs.length - 1];
                let anchorMs = cur.startMs;
                for (let wp = windowPhs.length - 1; wp >= 0; wp -= 1) {
                    if (anchorMs - windowPhs[wp] > 7000) break;
                    bestPh = windowPhs[wp];
                    anchorMs = windowPhs[wp];
                }
            }
            if (bestPh !== -1) {
                if (prev && prev.endMs > bestPh - 20) {
                    prev.endMs = Math.max(prev.startMs + 550, bestPh - 20);
                }
                cur.startMs = prev ? Math.max(prev.endMs + 20, bestPh) : bestPh;
            }
        }
        return aligned;
    }

    function isSentenceBoundary(tokens, idx, inQuotesAfterTok, profile) {
        const tok = tokens[idx];
        const next = tokens[idx + 1];
        if (!next) return true;

        const w = tok.word;

        if (/^\[[^\]]+\]$/.test(w)) {
            return tok.gapAfterMs >= 300 || /^\[[^\]]+\]$/.test(next.word);
        }
        if (/^\[[^\]]+\]$/.test(next.word) && SENTENCE_END_PUNCT_RE.test(w)) {
            return true;
        }

        const punctMatch = w.match(SENTENCE_END_PUNCT_RE);
        if (!punctMatch) return false;

        const punct = punctMatch[1];
        const closingQuote = punctMatch[2] || '';

        if (punct === '.' && isAbbreviation(w, profile)) return false;
        if (inQuotesAfterTok) return false;

        const nextFirstChar = next.word.replace(/^["'«„「『(\[]+/, '')[0] || '';
        if ((closingQuote.includes('"') || closingQuote.includes('」') || closingQuote.includes('»')) && LOWERCASE_CONT_RE.test(nextFirstChar)) {
            return false;
        }

        if (punct === '...' || punct === '…') {
            return /^[A-ZĞÜŞÖÇİА-ЯЁ"\[「『0-9]/.test(next.word) || tok.gapAfterMs >= 350;
        }

        return true;
    }

    function formatTwoLinesBalanced(text, profile) {
        const clean = text.trim();
        const maxLine = (profile && profile.maxLineChars) || 92;
        if (clean.length <= maxLine) {
            return { text: clean, maxLineLen: clean.length, fitsLines: true, hasBadBreak: false, breakWordIdx: -1 };
        }

        const words = tokenizeWordsForLanguage(clean, profile);
        if (words.length < 2) {
            return { text: clean, maxLineLen: clean.length, fitsLines: clean.length <= maxLine, hasBadBreak: false, breakWordIdx: -1 };
        }

        let bestIdx = -1;
        let bestScore = Infinity;
        let bestMaxLine = Infinity;
        let bestHasBadBreak = false;
        const minBalancedFragment = profile && profile.wordMode === 'cjk' ? 5 : 14;

        for (let i = 0; i < words.length - 1; i++) {
            const l1 = measureTokenJoinLength(words, 0, i, profile);
            const l2 = measureTokenJoinLength(words, i + 1, words.length - 1, profile);
            const maxL = Math.max(l1, l2);
            const minL = Math.min(l1, l2);

            let score = Math.abs(l1 - l2) * 3.8;
            if (l1 <= l2 && l2 - l1 <= 10) score -= 18;

            if (l1 > maxLine) score += (l1 - maxLine) * 160 + 1400;
            if (l2 > maxLine) score += (l2 - maxLine) * 160 + 1400;

            if (i === 0 && l1 < minBalancedFragment) score += 650;
            if (i === words.length - 2 && l2 < minBalancedFragment) score += 650;
            if (words.length > 3 && i === 0) score += 240;
            if (words.length > 3 && i === words.length - 2) score += 350;

            const curWord = words[i];
            const nextWord = words[i + 1];
            const curClean = cleanTokenForBreakEval(curWord);
            const nextClean = cleanTokenForBreakEval(nextWord);

            const isAbbr = isAbbreviation(curWord, profile);
            const endsWithPunct = !isAbbr && (CLAUSE_PUNCT_END_RE.test(curWord) || SENTENCE_END_PUNCT_RE.test(curWord));
            let isBadBreak = false;

            if (isAbbr) {
                score += 900;
                isBadBreak = true;
            } else if (endsWithPunct) {
                // Only reward comma/clause break strongly when both resulting lines stay balanced
                score -= (minL >= minBalancedFragment ? 480 : 110);
            }

            if (/"$/.test(curWord) && LOWERCASE_CONT_RE.test(nextWord)) {
                score += 550;
                isBadBreak = true;
            }
            if (!endsWithPunct && profile && profile.noBreakAfter && profile.noBreakAfter.has(curClean)) {
                score += 960;
                isBadBreak = true;
            }
            if (profile && profile.noBreakBefore && profile.noBreakBefore.has(nextClean)) {
                score += 760;
                isBadBreak = true;
            }
            if (profile && profile.breakBefore && profile.breakBefore.has(nextClean)) score -= 280;
            else if (profile && profile.softBreakBefore && profile.softBreakBefore.has(nextClean)) score -= 130;
            if (/^\[/.test(curWord) && !/\]$/.test(curWord)) {
                score += 650;
                isBadBreak = true;
            }

            if (score < bestScore) {
                bestScore = score;
                bestIdx = i;
                bestMaxLine = maxL;
                bestHasBadBreak = isBadBreak;
            }
        }

        if (bestIdx === -1) {
            return { text: clean, maxLineLen: clean.length, fitsLines: clean.length <= maxLine, hasBadBreak: false, breakWordIdx: -1 };
        }

        const line1 = joinTokens(words.slice(0, bestIdx + 1), profile);
        const line2 = joinTokens(words.slice(bestIdx + 1), profile);
        return {
            text: `${line1}\n${line2}`,
            maxLineLen: bestMaxLine,
            fitsLines: bestMaxLine <= maxLine,
            hasBadBreak: bestHasBadBreak,
            breakWordIdx: bestIdx + 1
        };
    }

    function findOptimalCueBreaks(tokens, startIdx, endIdx, profile) {
        const maxCueChars = (profile && profile.maxCueChars) || 195;
        const maxLineChars = (profile && profile.maxLineChars) || 92;
        const baseTargetCueChars = (profile && profile.targetCueChars) || 145;
        const isCjk = profile && profile.wordMode === 'cjk';
        const shortCueThreshold = isCjk ? 8 : 22;
        const mediumCueThreshold = isCjk ? 14 : 36;
        const CUE_BASE_COST = 2400;

        const len = endIdx - startIdx + 1;
        if (len <= 0) return [];

        const quoteAfter = new Array(len);
        let q = 0;
        for (let i = 0; i < len; i++) {
            const qc = (tokens[startIdx + i].word.match(/"/g) || []).length;
            q = (q + qc) % 2;
            quoteAfter[i] = q === 1;
        }

        const sliceText = (a, b) => joinTokens(
            tokens.slice(startIdx + a, startIdx + b + 1).map(t => t.word),
            profile
        );

        const fullText = sliceText(0, len - 1);
        const fullLayout = formatTwoLinesBalanced(fullText, profile);
        const fullDur = tokens[endIdx].endMs - tokens[startIdx].startMs;
        if (fullLayout.fitsLines && fullText.length <= maxCueChars && fullDur <= NETFLIX_MAX_CUE_MS) {
            return [[startIdx, endIdx]];
        }

        // Dynamic balanced target length prevents lopsided splits like 94ch + 23ch + 40ch
        const minCuesByChars = Math.ceil(fullText.length / Math.max(20, maxCueChars * 0.88));
        const minCuesByDur = Math.ceil(fullDur / (NETFLIX_MAX_CUE_MS * 0.9));
        const estCueCount = Math.max(2, minCuesByChars, minCuesByDur);
        const dynamicTargetChars = Math.min(
            Math.max(baseTargetCueChars, maxCueChars - 12),
            Math.max(shortCueThreshold + 12, Math.round(fullText.length / estCueCount))
        );

        const totalGroupMs = Math.max(500, fullDur);
        const totalGroupChars = Math.max(1, fullText.length);

        const dpCost = new Array(len + 1).fill(Infinity);
        const dpNext = new Array(len + 1).fill(-1);
        dpCost[len] = 0;

        for (let i = len - 1; i >= 0; i--) {
            let chars = 0;
            for (let j = i; j < len; j++) {
                const tokWord = tokens[startIdx + j].word;
                if (j > i && needsSpaceBetween(tokens[startIdx + j - 1].word, tokWord, profile)) {
                    chars += 1;
                }
                chars += tokWord.length;
                if (j > i && chars > maxCueChars) break;

                const candidateText = sliceText(i, j);
                const layout = formatTwoLinesBalanced(candidateText, profile);
                if (j > i && !layout.fitsLines && layout.maxLineLen > maxLineChars + 6) {
                    break;
                }

                const rawDur = tokens[startIdx + j].endMs - tokens[startIdx + i].startMs;
                const estDur = totalGroupMs * (chars / totalGroupChars);
                if (j > i && rawDur > NETFLIX_MAX_CUE_MS && estDur > NETFLIX_MAX_CUE_MS) break;

                let segCost = CUE_BASE_COST;
                if (!layout.fitsLines) {
                    segCost += (layout.maxLineLen - maxLineChars) * 1600 + 4200;
                }
                if (layout.hasBadBreak) {
                    segCost += 1200;
                }

                const diff = chars - dynamicTargetChars;
                segCost += diff * diff * 0.45;

                // Symmetric short-cue & orphan-tail protection for EVERY cue in a multi-cue split
                const isSplitPart = (i > 0 || j < len - 1);
                const wordCount = j - i + 1;
                if (isSplitPart) {
                    if (chars < shortCueThreshold) segCost += 4200;
                    else if (chars < mediumCueThreshold) segCost += 1200;

                    if (!isCjk && wordCount <= 3 && chars < mediumCueThreshold) {
                        segCost += (wordCount <= 2 ? 2600 : 1500);
                    }

                    const effDur = Math.max(rawDur, estDur * 0.7);
                    if (effDur < 1100) segCost += (1100 - effDur) * 5;
                }

                if (j < len - 1) {
                    const tok = tokens[startIdx + j];
                    const nextTok = tokens[startIdx + j + 1];
                    const curWord = tok.word;
                    const curClean = cleanTokenForBreakEval(curWord);
                    const nextClean = cleanTokenForBreakEval(nextTok.word);

                    const isAbbr = isAbbreviation(curWord, profile);
                    const endsClause = !isAbbr && CLAUSE_PUNCT_END_RE.test(curWord);
                    const endsSentence = !isAbbr && SENTENCE_END_PUNCT_RE.test(curWord);

                    const remWords = len - 1 - j;
                    const remChars = sliceText(j + 1, len - 1).length;
                    const leavesShortTail = remChars < mediumCueThreshold || (!isCjk && remWords <= 3 && remChars < mediumCueThreshold + 8);
                    const hasBalancedSides = chars >= mediumCueThreshold && !leavesShortTail;

                    if (isAbbr) {
                        segCost += 2400;
                    } else if (endsClause) {
                        segCost -= hasBalancedSides ? 1500 : 350;
                    } else if (endsSentence) {
                        segCost -= 2000;
                    }

                    if (!endsClause && !endsSentence && profile && profile.noBreakAfter && profile.noBreakAfter.has(curClean)) {
                        segCost += 2600;
                    }
                    if (profile && profile.noBreakBefore && profile.noBreakBefore.has(nextClean)) {
                        segCost += 2200;
                    }
                    if (profile && profile.breakBefore && profile.breakBefore.has(nextClean)) {
                        segCost -= 1150;
                    } else if (profile && profile.softBreakBefore && profile.softBreakBefore.has(nextClean)) {
                        segCost -= 450;
                    }
                    if (/"$/.test(curWord) && LOWERCASE_CONT_RE.test(nextTok.word)) segCost += 2400;
                    if (quoteAfter[j]) segCost += 950;
                    if (tok.gapAfterMs >= 220) segCost -= Math.min(1000, tok.gapAfterMs);
                }

                const total = segCost + dpCost[j + 1];
                if (total < dpCost[i]) {
                    dpCost[i] = total;
                    dpNext[i] = j + 1;
                }
            }
        }

        const ranges = [];
        let cur = 0;
        while (cur < len) {
            const nxt = dpNext[cur] === -1 ? cur + 1 : dpNext[cur];
            ranges.push([startIdx + cur, startIdx + nxt - 1]);
            cur = nxt;
        }
        return ranges;
    }

    function rebalanceContinuousCueTimings(cuesInGroup, isTranslated) {
        if (cuesInGroup.length <= 1) return cuesInGroup;

        let maxCps = 0;
        let minDur = Infinity;
        for (const c of cuesInGroup) {
            const dur = c.spokenEndMs - c.startMs;
            const cps = c.plainText.length / Math.max(0.1, dur / 1000);
            if (cps > maxCps) maxCps = cps;
            if (dur < minDur) minDur = dur;
        }
        if (minDur >= 950 && maxCps <= 28) return cuesInGroup;

        // Preserve true word-level ASR timings when all tokens carry real tOffsetMs
        const allExact = cuesInGroup.every(c => c.hasExactWords);
        if (allExact) return cuesInGroup;

        const groupStart = cuesInGroup[0].startMs;
        const groupEnd = cuesInGroup[cuesInGroup.length - 1].spokenEndMs;
        const totalSpan = groupEnd - groupStart;
        const totalGap = cuesInGroup.slice(0, -1).reduce((s, c, idx) => s + Math.max(0, cuesInGroup[idx + 1].startMs - c.spokenEndMs), 0);
        if (totalGap > (isTranslated ? 450 : 200)) return cuesInGroup;

        const totalChars = cuesInGroup.reduce((s, c) => s + Math.max(1, c.plainText.length), 0);
        const propWeight = (isTranslated || maxCps > 34) ? 0.88 : 0.75;
        let cursor = groupStart;
        return cuesInGroup.map((c, idx) => {
            const propDur = totalSpan * (Math.max(1, c.plainText.length) / totalChars);
            const rawDur = c.spokenEndMs - c.startMs;
            const blendedDur = propDur * propWeight + rawDur * (1 - propWeight);
            const start = Math.round(cursor);
            const end = idx === cuesInGroup.length - 1 ? groupEnd : Math.round(cursor + blendedDur);
            cursor += blendedDur;
            return {
                ...c,
                startMs: start,
                spokenEndMs: Math.max(start + 250, end)
            };
        });
    }

    /**
     * Smooths severe CPS spikes and micro-flashes (<750ms) between back-to-back translated
     * cues inside continuous speech across two passes so surplus duration cascades cleanly.
     */
    function rebalanceSkewedTranslatedNeighbors(mergedCues, profile) {
        if (!mergedCues || mergedCues.length < 2) return mergedCues;
        const isCjk = profile && profile.wordMode === 'cjk';
        const fastCpsThreshold = isCjk ? 11 : 30;
        const severeCpsThreshold = isCjk ? 14 : 38;
        const comfortMsPerChar = isCjk ? 145 : 46; // ~21.7 cps Latin
        const donorFloorMsPerChar = isCjk ? 115 : 35; // <= ~28.5 cps donor ceiling
        const cues = mergedCues.map(c => ({ ...c }));

        for (let pass = 0; pass < 2; pass++) {
            for (let i = 0; i < cues.length - 1; i++) {
                const a = cues[i];
                const b = cues[i + 1];
                const gap = b.startMs - a.spokenEndMs;
                if (gap > 160) continue;

                const durA = Math.max(100, a.spokenEndMs - a.startMs);
                const durB = Math.max(100, b.spokenEndMs - b.startMs);
                const cpsA = a.plainText.length / (durA / 1000);
                const cpsB = b.plainText.length / (durB / 1000);
                const minComfortA = Math.max(1050, a.plainText.length * comfortMsPerChar);
                const minComfortB = Math.max(1050, b.plainText.length * comfortMsPerChar);
                const minFloorA = Math.max(850, a.plainText.length * donorFloorMsPerChar);
                const minFloorB = Math.max(850, b.plainText.length * donorFloorMsPerChar);

                const bSevere = cpsB > severeCpsThreshold || durB < 750;
                const aSevere = cpsA > severeCpsThreshold || durA < 750;

                if ((cpsB > fastCpsThreshold || durB < 900) && cpsA < cpsB * 0.78) {
                    const donorMin = bSevere ? minFloorA : minComfortA;
                    if (durA > donorMin + 150) {
                        const needB = Math.max(0, minComfortB - durB);
                        const slackA = durA - donorMin;
                        const shift = Math.min(needB, slackA, 1400);
                        if (shift >= 120) {
                            const boundary = Math.round(a.spokenEndMs - shift);
                            a.spokenEndMs = boundary;
                            b.startMs = boundary + 20;
                            a.hasExactWords = false;
                            b.hasExactWords = false;
                        }
                    }
                } else if ((cpsA > fastCpsThreshold || durA < 900) && cpsB < cpsA * 0.78) {
                    const donorMin = aSevere ? minFloorB : minComfortB;
                    if (durB > donorMin + 150) {
                        const needA = Math.max(0, minComfortA - durA);
                        const slackB = durB - donorMin;
                        const shift = Math.min(needA, slackB, 1400);
                        if (shift >= 120) {
                            const boundary = Math.round(a.spokenEndMs + shift);
                            a.spokenEndMs = boundary;
                            b.startMs = boundary + 20;
                            a.hasExactWords = false;
                            b.hasExactWords = false;
                        }
                    }
                }
            }
        }
        return cues;
    }

    function mergeOrphanAndMicroCues(rawCues, profile) {
        const mergedCues = [];
        const isCjk = profile && profile.wordMode === 'cjk';
        const maxCueChars = (profile && profile.maxCueChars) || 195;
        const shortA = isCjk ? 12 : 26;
        const shortB = isCjk ? 16 : 34;
        const maxMicroCombined = isCjk ? 28 : 58;
        const tailMaxChars = isCjk ? 10 : 22;

        const combineTwo = (cur, nxt) => {
            const sep = (isCjk && !(/[A-Za-z0-9]$/.test(cur.plainText) && /^[A-Za-z0-9]/.test(nxt.plainText))) ? '' : ' ';
            return {
                ...cur,
                plainText: `${cur.plainText}${sep}${nxt.plainText}`,
                spokenEndMs: nxt.spokenEndMs,
                gapAfterMs: nxt.gapAfterMs,
                tokens: (cur.tokens || []).concat(nxt.tokens || []),
                hasExactWords: Boolean(cur.hasExactWords && nxt.hasExactWords)
            };
        };

        for (let i = 0; i < rawCues.length; i++) {
            const cur = { ...rawCues[i] };

            if (mergedCues.length > 0) {
                const prev = mergedCues[mergedCues.length - 1];
                const prevEndsSent = SENTENCE_END_PUNCT_RE.test(prev.plainText);
                const gap = cur.startMs - prev.spokenEndMs;
                const curDur = cur.spokenEndMs - cur.startMs;
                const curWords = isCjk ? cur.plainText.length : cur.plainText.split(' ').length;

                // Same-sentence trailing orphan ("too.", "you know?", "tam puan veriyorum.")
                const isSameSentTrailingOrphan = !prevEndsSent && gap <= 380 && (
                    cur.plainText.length <= tailMaxChars
                    || curDur < 850
                    || (!isCjk && curWords <= 3 && cur.plainText.length <= (tailMaxChars + 8))
                );
                if (isSameSentTrailingOrphan) {
                    const cand = combineTwo(prev, cur);
                    const candDur = cand.spokenEndMs - cand.startMs;
                    if (cand.plainText.length <= maxCueChars && candDur <= NETFLIX_MAX_CUE_MS && formatTwoLinesBalanced(cand.plainText, profile).fitsLines) {
                        mergedCues[mergedCues.length - 1] = cand;
                        continue;
                    }
                }
            }

            if (i < rawCues.length - 1) {
                const nxt = rawCues[i + 1];
                const curDur = cur.spokenEndMs - cur.startMs;
                const nxtDur = nxt.spokenEndMs - nxt.startMs;
                const gap = nxt.startMs - cur.spokenEndMs;
                const curEndsSent = SENTENCE_END_PUNCT_RE.test(cur.plainText);

                // Same-sentence short intro clause ("Cuz at the end of the day,", "which was kind of cool,")
                const isSameSentShortIntro = !curEndsSent && gap <= 300 && cur.plainText.length <= shortA && curDur <= 1900;
                if (isSameSentShortIntro) {
                    const cand = combineTwo(cur, nxt);
                    const candDur = cand.spokenEndMs - cand.startMs;
                    if (cand.plainText.length <= maxCueChars && candDur <= NETFLIX_MAX_CUE_MS && formatTwoLinesBalanced(cand.plainText, profile).fitsLines) {
                        mergedCues.push(cand);
                        i++;
                        continue;
                    }
                }

                // True micro-reactions across brief sentences ("Woah." + "He's done it.")
                const bothShort = cur.plainText.length <= shortA && nxt.plainText.length <= shortB;
                const isMicro = (curDur < 850 && cur.plainText.length <= shortA) || (nxtDur < 800 && nxt.plainText.length <= Math.round(shortB * 0.6));
                if (isMicro && bothShort && gap <= 220) {
                    const cand = combineTwo(cur, nxt);
                    const candDur = cand.spokenEndMs - cand.startMs;
                    if (cand.plainText.length <= maxMicroCombined && candDur <= 4500) {
                        mergedCues.push(cand);
                        i++;
                        continue;
                    }
                }
            }

            mergedCues.push(cur);
        }
        return mergedCues;
    }

    function buildExactWordsForCue(cueTokens, formattedText, breakWordIdx, profile) {
        if (!cueTokens || cueTokens.length === 0) return [];
        const lineWords = tokenizeWordsForLanguage(formattedText.replace(/\n+/g, ' '), profile);
        // Only bind exact token timestamps directly when token count aligns with displayed words
        if (lineWords.length !== cueTokens.length) return [];

        const result = [];
        for (let i = 0; i < cueTokens.length; i++) {
            const tok = cueTokens[i];
            const isNewline = breakWordIdx > 0 && i === breakWordIdx;
            result.push({
                word: tok.word,
                newlineBefore: isNewline,
                spaceBefore: !isNewline && i > 0 && needsSpaceBetween(cueTokens[i - 1].word, tok.word, profile),
                start: Math.round(tok.startMs) / 1000,
                end: Math.round(tok.endMs) / 1000
            });
        }
        return result;
    }

    function restructureJson3Subtitles(json3Data, profile, options = {}) {
        const stripSoundTags = options && typeof options.stripSoundTags === 'boolean' ? options.stripSoundTags : true;
        const sourceJson3 = options && options.sourceJson3 ? options.sourceJson3 : null;
        const sourceProfile = (options && options.sourceProfile) || profile;
        const sourceTimeline = sourceJson3
            ? buildSourceSpeechTimeline(sourceJson3, sourceProfile, stripSoundTags)
            : null;
        const isTranslated = Boolean(sourceTimeline || (options && options.isTranslated));

        const rawEvents = extractRawEventsFromJson3(json3Data, stripSoundTags);
        let chunks = repairChunkBoundaries(rawEvents);
        if (sourceTimeline) {
            chunks = alignTranslatedChunksWithSource(chunks, sourceTimeline, profile);
        } else if (isTranslated) {
            const placeholderStarts = extractDeferredPlaceholderStarts(json3Data);
            chunks = recoverDeferredChunksFromPlaceholders(chunks, placeholderStarts, profile);
        }
        const tokens = buildTimedTokens(chunks, profile, { hasSourceTimeline: Boolean(sourceTimeline) });
        if (tokens.length === 0) return { cues: [], segments: [], srt: '' };

        // Step 1: Group tokens into natural sentences or genuine silence-delimited clauses
        const groups = [];
        let groupStart = 0;
        let groupChars = 0;
        let inQuotes = false;
        const maxGroupChars = (profile && profile.maxCueChars) || 195;

        for (let i = 0; i < tokens.length; i++) {
            const tok = tokens[i];
            if (i > groupStart && needsSpaceBetween(tokens[i - 1].word, tok.word, profile)) {
                groupChars += 1;
            }
            groupChars += tok.word.length;

            const qc = (tok.word.match(/"/g) || []).length;
            if (qc % 2 === 1) inQuotes = !inQuotes;

            const isLast = (i === tokens.length - 1);
            const nextTokenSpeakerDash = !isLast && i > groupStart && /^(?:>>+|[-–—](?=[A-Za-zÇĞIİÖŞÜçğıöşü"'\u201C\u00AB]|\s*$))/.test(tokens[i + 1].word);
            const dangling = isNoBreakAfterWord(tok.word, profile);
            // When source timeline is present, verify that any apparent pause is real silence
            // rather than a YouTube tlang deferral gap inside continuous speech.
            let effectiveGapMs = tok.gapAfterMs;
            if (sourceTimeline && effectiveGapMs >= 500 && !isLast) {
                const nextStart = tokens[i + 1].startMs;
                const activeSpeechMs = measureCoveredSpeechMs(sourceTimeline.spans, tok.endMs, nextStart);
                effectiveGapMs = Math.max(0, effectiveGapMs - activeSpeechMs);
            }

            const nextLowerCont = !isLast && startsWithLowercaseContinuation(tokens[i + 1].word);
            const curGroupDurMs = tok.endMs - tokens[groupStart].startMs;
            const withinSingleCueBudget = groupChars < maxGroupChars * 0.85 && curGroupDurMs < 11500;

            const hardPause = effectiveGapMs >= (dangling ? 2200 : (nextLowerCont && withinSingleCueBudget ? 1850 : 1450));
            const softPause = !dangling && !(nextLowerCont && withinSingleCueBudget) && (
                (effectiveGapMs >= 950 && CLAUSE_PUNCT_END_RE.test(tok.word) && (i - groupStart >= 3)) ||
                (effectiveGapMs >= 1250 && (i - groupStart >= 4))
            );
            const sentenceEnd = isSentenceBoundary(tokens, i, inQuotes, profile);
            const speakerBoundary = nextTokenSpeakerDash && (SENTENCE_END_PUNCT_RE.test(tok.word) || CLAUSE_PUNCT_END_RE.test(tok.word) || effectiveGapMs >= 160 || (i - groupStart >= 1));

            if (isLast || hardPause || softPause || sentenceEnd || speakerBoundary) {
                groups.push([groupStart, i]);
                groupStart = i + 1;
                groupChars = 0;
                if (hardPause) inQuotes = false;
            }
        }

        // Step 2: Balanced syntactic DP break points within each sentence
        let rawCues = [];
        for (const [gStart, gEnd] of groups) {
            const ranges = findOptimalCueBreaks(tokens, gStart, gEnd, profile);
            const groupCues = ranges.map(([rStart, rEnd]) => {
                const sliceToks = tokens.slice(rStart, rEnd + 1);
                const plainText = joinTokens(sliceToks.map(t => t.word), profile);
                const startMs = sliceToks[0].startMs;
                const spokenEndMs = Math.max(startMs + 250, sliceToks[sliceToks.length - 1].endMs);
                const hasExactWords = sliceToks.length > 1 && sliceToks.every(t => t.fromWordOffset);
                return {
                    startMs,
                    spokenEndMs,
                    plainText,
                    tokens: sliceToks,
                    hasExactWords,
                    gapAfterMs: sliceToks[sliceToks.length - 1].gapAfterMs || 0
                };
            });
            rawCues = rawCues.concat(rebalanceContinuousCueTimings(groupCues, isTranslated));
        }

        // Step 3: Absorb residual same-sentence orphans & ultra-short micro-reactions
        let mergedCues = mergeOrphanAndMicroCues(rawCues, profile);
        if (isTranslated) {
            mergedCues = rebalanceSkewedTranslatedNeighbors(mergedCues, profile);
        }

        // Step 4: Final balanced two-line layout + clean reading window & silence clamping
        const cues = [];
        const segments = [];
        const isCjk = profile && profile.wordMode === 'cjk';

        for (let i = 0; i < mergedCues.length; i++) {
            const cue = mergedCues[i];
            const nextCue = mergedCues[i + 1];
            const layout = formatTwoLinesBalanced(cue.plainText, profile);
            const formattedText = layout.text;

            let displayEndMs = cue.spokenEndMs;
            const dur = displayEndMs - cue.startMs;

            // Clamp bloated silent tails when followed by silence or after completed sentences
            // (Skip when exact word-level tOffsetMs already established precise spoken end, or when
            //  source timeline confirms active speech is still ongoing through displayEndMs.)
            const hasSilenceAfter = !nextCue || (nextCue.startMs - cue.spokenEndMs > 200);
            const endsSentence = SENTENCE_END_PUNCT_RE.test(cue.plainText);
            if (!cue.hasExactWords && (hasSilenceAfter || endsSentence)) {
                const maxHoldMs = Math.max(1450, Math.round(cue.plainText.length * (isCjk ? 205 : 70) + 550));
                if (dur > maxHoldMs) {
                    const clampedEnd = cue.startMs + maxHoldMs;
                    const activeInTail = sourceTimeline
                        ? measureCoveredSpeechMs(sourceTimeline.spans, clampedEnd, displayEndMs)
                        : 0;
                    if (!sourceTimeline || activeInTail < (displayEndMs - clampedEnd) * 0.5) {
                        displayEndMs = clampedEnd;
                    }
                }
            }

            // Gentle minimum reading hold when silence space allows
            const curDur = displayEndMs - cue.startMs;
            const targetMinMs = Math.min(2000, Math.max(950, cue.plainText.length * (isCjk ? 150 : 52)));
            if (curDur < targetMinMs) {
                const maxAllowedEnd = nextCue ? (nextCue.startMs - 50) : (displayEndMs + 550);
                const paddedEnd = Math.min(cue.startMs + targetMinMs, displayEndMs + 550, maxAllowedEnd);
                if (paddedEnd > displayEndMs) {
                    displayEndMs = paddedEnd;
                }
            }

            // Guarantee crisp 20ms separation (zero overlaps)
            if (nextCue && displayEndMs > nextCue.startMs - 20) {
                displayEndMs = Math.max(cue.startMs + 100, nextCue.startMs - 20);
                if (displayEndMs > nextCue.startMs) displayEndMs = nextCue.startMs;
            }

            const startSec = Math.round(cue.startMs) / 1000;
            const displayEndSec = Math.round(displayEndMs) / 1000;
            const spokenEndSec = Math.round(Math.min(displayEndMs, cue.spokenEndMs)) / 1000;
            const exactWords = cue.hasExactWords
                ? buildExactWordsForCue(cue.tokens, formattedText, layout.breakWordIdx, profile)
                : [];

            cues.push({
                index: i + 1,
                startMs: cue.startMs,
                endMs: displayEndMs,
                start: startSec,
                end: displayEndSec,
                text: formattedText
            });

            segments.push({
                start: startSec,
                end: Math.max(startSec + 0.1, spokenEndSec),
                text: formattedText,
                words: exactWords
            });
        }

        return { cues, segments, srt: buildSrtFromCues(cues) };
    }

    function buildSrtFromCues(cues) {
        if (!cues || cues.length === 0) return '';
        let out = '';
        for (let i = 0; i < cues.length; i++) {
            const c = cues[i];
            out += `${i + 1}\n${formatSrtTime(c.startMs)} --> ${formatSrtTime(c.endMs)}\n${c.text}\n\n`;
        }
        return out;
    }

    function computeWordTimings(text, segStart, segEnd, profile) {
        const lines = String(text || '').split('\n');
        const words = [];
        for (let li = 0; li < lines.length; li++) {
            const lineTokens = tokenizeWordsForLanguage(lines[li], profile);
            for (let wi = 0; wi < lineTokens.length; wi++) {
                words.push({
                    word: lineTokens[wi],
                    newlineBefore: li > 0 && wi === 0
                });
            }
        }
        if (words.length === 0) return [];

        const totalDuration = Math.max(0.05, segEnd - segStart);
        const totalChars = words.reduce((sum, w) => sum + w.word.length, 0) || 1;
        const result = [];
        let cursor = segStart;

        for (let i = 0; i < words.length; i++) {
            const w = words[i];
            const wordDuration = totalDuration * (w.word.length / totalChars);
            result.push({
                word: w.word,
                newlineBefore: w.newlineBefore,
                spaceBefore: !w.newlineBefore && i > 0 && needsSpaceBetween(words[i - 1].word, w.word, profile),
                start: Math.round(cursor * 1000) / 1000,
                end: Math.round((cursor + wordDuration) * 1000) / 1000
            });
            cursor += wordDuration;
        }
        return result;
    }

    /**
     * Collapses explicit hard line breaks inside a formatted cue into a single
     * horizontal string, respecting CJK vs space-delimited joining rules.
     */
    function collapseCueNewlines(text, profile) {
        const parts = String(text || '')
            .split(/\n+/)
            .map(s => s.trim())
            .filter(Boolean);
        if (parts.length <= 1) return parts[0] || '';
        let out = parts[0];
        for (let i = 1; i < parts.length; i++) {
            out += (needsSpaceBetween(parts[i - 1], parts[i], profile) ? ' ' : '') + parts[i];
        }
        return out;
    }

    /**
     * Splits a secondary subtitle string into `weights.length` syntactically clean
     * pieces proportional to the temporal weights of the primary cues it spans.
     */
    function splitTextIntoSyntacticParts(text, weights, profile) {
        const clean = collapseCueNewlines(text, profile);
        const k = Array.isArray(weights) ? weights.length : 0;
        if (!clean || k <= 1) return clean ? [clean] : [];

        const words = tokenizeWordsForLanguage(clean, profile);
        if (words.length < k) return null;

        const totalWeight = weights.reduce((sum, w) => sum + Math.max(1, w), 0) || 1;
        const totalChars = measureTokenJoinLength(words, 0, words.length - 1, profile) || 1;
        const parts = [];
        let cursor = 0;
        let cumWeight = 0;

        for (let p = 0; p < k - 1; p++) {
            cumWeight += Math.max(1, weights[p]);
            const targetChars = totalChars * (cumWeight / totalWeight);
            const remainingParts = k - 1 - p;
            const maxEnd = words.length - 1 - remainingParts;

            let bestIdx = cursor;
            let bestScore = Infinity;

            for (let i = cursor; i <= maxEnd; i++) {
                const charsSoFar = measureTokenJoinLength(words, 0, i, profile);
                const partLen = measureTokenJoinLength(words, cursor, i, profile);
                const partWords = i - cursor + 1;
                const remWordsAfter = words.length - 1 - i;
                const remCharsAfter = measureTokenJoinLength(words, i + 1, words.length - 1, profile);
                const isCjkLang = Boolean(profile && profile.wordMode === 'cjk');
                const minChunkChars = isCjkLang ? 6 : 18;
                let score = Math.abs(charsSoFar - targetChars) * 6;

                if (partLen < minChunkChars || (!isCjkLang && partWords <= 2 && partLen < minChunkChars + 6)) {
                    score += 480;
                }
                if (p === k - 2 && (remCharsAfter < minChunkChars || (!isCjkLang && remWordsAfter <= 2 && remCharsAfter < minChunkChars + 6))) {
                    score += 520;
                }

                const curWord = words[i];
                const nextWord = words[i + 1];
                const curClean = cleanTokenForBreakEval(curWord);
                const nextClean = cleanTokenForBreakEval(nextWord);
                const isAbbr = isAbbreviation(curWord, profile);

                if (isAbbr) {
                    score += 420;
                } else if (SENTENCE_END_PUNCT_RE.test(curWord)) {
                    score -= 360;
                } else if (CLAUSE_PUNCT_END_RE.test(curWord)) {
                    score -= (partLen >= minChunkChars && remCharsAfter >= minChunkChars) ? 220 : 60;
                }

                if (!isAbbr && !ANY_BREAK_PUNCT_END_RE.test(curWord) && profile && profile.noBreakAfter && profile.noBreakAfter.has(curClean)) {
                    score += 360;
                }
                if (profile && profile.noBreakBefore && profile.noBreakBefore.has(nextClean)) {
                    score += 300;
                }
                if (profile && profile.breakBefore && profile.breakBefore.has(nextClean)) {
                    score -= 140;
                } else if (profile && profile.softBreakBefore && profile.softBreakBefore.has(nextClean)) {
                    score -= 70;
                }

                if (score < bestScore) {
                    bestScore = score;
                    bestIdx = i;
                }
            }

            parts.push(joinTokens(words.slice(cursor, bestIdx + 1), profile));
            cursor = bestIdx + 1;
        }

        parts.push(joinTokens(words.slice(cursor), profile));
        return parts;
    }

    const DUAL_NUMBER_RE = /\d+(?:[.,]\d+)?/g;
    const DUAL_COGNATE_RE = /[\p{L}\p{N}]{3,}/gu;

    function extractDualAnchors(text) {
        const str = String(text || '').trim();
        const numbers = [];
        const numMatches = str.match(DUAL_NUMBER_RE);
        if (numMatches) {
            for (const m of numMatches) {
                numbers.push(m.replace(',', '.'));
            }
        }

        let mood = '';
        if (/[?؟？]["')\]」』»]*$/.test(str)) mood = '?';
        else if (/[!！]["')\]」』»]*$/.test(str)) mood = '!';
        else if (/[.。…]["')\]」』»]*$/.test(str)) mood = '.';
        else if (/[,،、;:]["')\]」』»]*$/.test(str)) mood = ',';

        const cognates = new Set();
        const tokMatches = str.match(DUAL_COGNATE_RE);
        if (tokMatches) {
            for (const t of tokMatches) {
                if (t.length >= 4 || (/^[A-Z0-9]{3,}$/.test(t) && /[A-Z]/.test(t))) {
                    cognates.add(t.toLowerCase());
                }
            }
        }
        const hasSpeakerDash = /^(?:>>+|[-–—](?=\s|[A-Za-zÇĞIİÖŞÜçğıöşü"'\u201C\u00AB]))/.test(str);
        return { numbers, mood, cognates, hasSpeakerDash };
    }

    /**
     * Extracts atomic complete-sentence / pause-delimited units for Dual-Language
     * alignment WITHOUT micro-merging separate sentences or prematurely splitting
     * complete sentences at single-language 60-char bounds.
     */
    function extractDualSentenceUnits(json3Data, profile, options = {}) {
        const stripSoundTags = options && typeof options.stripSoundTags === 'boolean' ? options.stripSoundTags : true;
        const sourceTimeline = (options && options.sourceTimeline) || null;
        const isTranslated = Boolean(options && options.isTranslated);

        const rawEvents = extractRawEventsFromJson3(json3Data, stripSoundTags);
        let chunks = repairChunkBoundaries(rawEvents);
        if (sourceTimeline && isTranslated) {
            chunks = alignTranslatedChunksWithSource(chunks, sourceTimeline, profile);
        } else if (isTranslated) {
            const placeholderStarts = extractDeferredPlaceholderStarts(json3Data);
            chunks = recoverDeferredChunksFromPlaceholders(chunks, placeholderStarts, profile);
        }
        const tokens = buildTimedTokens(chunks, profile, { hasSourceTimeline: Boolean(sourceTimeline && isTranslated) });
        if (tokens.length === 0) return [];

        const units = [];
        let groupStart = 0;
        let groupChars = 0;
        let inQuotes = false;
        const dualCharBudget = (profile && profile.wordMode === 'cjk') ? 56 : 145;

        for (let i = 0; i < tokens.length; i++) {
            const tok = tokens[i];
            if (i > groupStart && needsSpaceBetween(tokens[i - 1].word, tok.word, profile)) {
                groupChars += 1;
            }
            groupChars += tok.word.length;

            const qc = (tok.word.match(/"/g) || []).length;
            if (qc % 2 === 1) inQuotes = !inQuotes;

            const isLast = (i === tokens.length - 1);
            const nextTokenSpeakerDash = !isLast && i > groupStart && /^(?:>>+|[-–—](?=[A-Za-zÇĞIİÖŞÜçğıöşü"'\u201C\u00AB]|\s*$))/.test(tokens[i + 1].word);
            const dangling = isNoBreakAfterWord(tok.word, profile);
            let effectiveGapMs = tok.gapAfterMs;
            if (sourceTimeline && isTranslated && effectiveGapMs >= 450 && !isLast) {
                const nextStart = tokens[i + 1].startMs;
                const activeSpeechMs = measureCoveredSpeechMs(sourceTimeline.spans, tok.endMs, nextStart);
                effectiveGapMs = Math.max(0, effectiveGapMs - activeSpeechMs);
            }

            const nextLowerCont = !isLast && startsWithLowercaseContinuation(tokens[i + 1].word);
            const curDurMs = tok.endMs - tokens[groupStart].startMs;
            const withinDualBudget = groupChars < dualCharBudget && curDurMs < 7800;

            const hardPause = effectiveGapMs >= (dangling ? 2000 : (nextLowerCont && withinDualBudget ? 1750 : 1250));
            const softPause = !dangling && !(nextLowerCont && withinDualBudget) && (
                (effectiveGapMs >= 850 && CLAUSE_PUNCT_END_RE.test(tok.word) && (i - groupStart >= 3)) ||
                (effectiveGapMs >= 1100 && (i - groupStart >= 4))
            );
            const sentenceEnd = isSentenceBoundary(tokens, i, inQuotes, profile);
            const speakerBoundary = nextTokenSpeakerDash && (SENTENCE_END_PUNCT_RE.test(tok.word) || CLAUSE_PUNCT_END_RE.test(tok.word) || effectiveGapMs >= 160 || (i - groupStart >= 1));

            if (isLast || hardPause || softPause || sentenceEnd || speakerBoundary) {
                const sliceToks = tokens.slice(groupStart, i + 1);
                const text = joinTokens(sliceToks.map(t => t.word), profile);
                if (text) {
                    const startMs = sliceToks[0].startMs;
                    const endMs = Math.max(startMs + 150, sliceToks[sliceToks.length - 1].endMs);
                    const hasExactWords = sliceToks.length > 1 && sliceToks.every(t => t.fromWordOffset);
                    units.push({
                        startMs,
                        endMs,
                        text,
                        tokens: sliceToks,
                        hasExactWords,
                        anchors: extractDualAnchors(text)
                    });
                }
                groupStart = i + 1;
                groupChars = 0;
                if (hardPause) inQuotes = false;
            }
        }
        return units;
    }

    function mergeDualUnitSlice(units, startIdx, count, profile, includeTokens = true) {
        if (count === 1) {
            const u = units[startIdx];
            return {
                startMs: u.startMs,
                endMs: u.endMs,
                text: u.text,
                tokens: includeTokens ? (u.tokens || []) : [],
                hasExactWords: Boolean(u.hasExactWords),
                anchors: u.anchors,
                internalGapMs: 0
            };
        }
        let text = units[startIdx].text;
        let tokens = includeTokens && units[startIdx].tokens ? units[startIdx].tokens.slice() : [];
        let hasExactWords = Boolean(units[startIdx].hasExactWords);
        let maxGap = 0;
        let hasSpeakerCross = false;
        let hasSentenceCross = false;
        for (let k = 1; k < count; k++) {
            const prev = units[startIdx + k - 1];
            const cur = units[startIdx + k];
            maxGap = Math.max(maxGap, Math.max(0, cur.startMs - prev.endMs));
            if (cur.anchors && cur.anchors.hasSpeakerDash) hasSpeakerCross = true;
            if (SENTENCE_END_PUNCT_RE.test(prev.text)) hasSentenceCross = true;
            text += (needsSpaceBetween(text, cur.text, profile) ? ' ' : '') + cur.text;
            if (includeTokens && cur.tokens) tokens = tokens.concat(cur.tokens);
            hasExactWords = hasExactWords && Boolean(cur.hasExactWords);
        }
        return {
            startMs: units[startIdx].startMs,
            endMs: units[startIdx + count - 1].endMs,
            text,
            tokens,
            hasExactWords,
            anchors: extractDualAnchors(text),
            internalGapMs: maxGap,
            hasSpeakerCross,
            hasSentenceCross
        };
    }

    function computeDualPairCost(pMerged, sMerged, di, dj, expectedRatio, pIsCjk, sIsCjk) {
        const pMaxMergeChars = pIsCjk ? 72 : 185;
        const sMaxMergeChars = sIsCjk ? 72 : 185;
        if ((di > 1 && (pMerged.hasSpeakerCross || pMerged.text.length > pMaxMergeChars || pMerged.internalGapMs > 1400 || (pMerged.endMs - pMerged.startMs) > 9500))
            || (dj > 1 && (sMerged.hasSpeakerCross || sMerged.text.length > sMaxMergeChars || sMerged.internalGapMs > 1400 || (sMerged.endMs - sMerged.startMs) > 9500))) {
            return Infinity;
        }
        if ((di > 1 && dj === 1 && pMerged.hasSentenceCross) || (dj > 1 && di === 1 && sMerged.hasSentenceCross)) {
            return Infinity;
        }

        const gap = Math.max(0, Math.max(pMerged.startMs, sMerged.startMs) - Math.min(pMerged.endMs, sMerged.endMs));
        if (gap > 2200) return Infinity;

        const ov = Math.max(0, Math.min(pMerged.endMs, sMerged.endMs) - Math.max(pMerged.startMs, sMerged.startMs));
        const union = Math.max(1, Math.max(pMerged.endMs, sMerged.endMs) - Math.min(pMerged.startMs, sMerged.startMs));
        const iou = ov / union;
        const pMid = (pMerged.startMs + pMerged.endMs) / 2;
        const sMid = (sMerged.startMs + sMerged.endMs) / 2;
        const midDiff = Math.abs(pMid - sMid);

        const scale = (di + dj) / 2;
        let cost = ((1 - iou) * 900 + midDiff * 0.42 + gap * 0.85) * scale;
        // Strongly discourage pairing completely non-overlapping units across silent/applause pauses (prevents +1 timeline shifts)
        if (ov === 0 && gap > 250) {
            cost += (750 + gap * 1.1) * scale;
        }

        // Empirical Gale-Church log length-ratio cost (scaled by cell cardinality)
        const pLen = Math.max(1, pMerged.text.length);
        const sLen = Math.max(1, sMerged.text.length);
        const expectedS = Math.max(2, pLen * expectedRatio);
        const logErr = Math.abs(Math.log(sLen / expectedS));
        cost += logErr * logErr * 660 * scale;

        // Universal anchor scoring: shared numbers (normalized decimals), mood (?/!), cognates
        const pA = pMerged.anchors;
        const sA = sMerged.anchors;
        if (pA.numbers.length > 0 || sA.numbers.length > 0) {
            const sNumPool = sA.numbers.slice();
            let matchedNums = 0;
            for (const n of pA.numbers) {
                const idx = sNumPool.indexOf(n);
                if (idx !== -1) {
                    matchedNums++;
                    sNumPool.splice(idx, 1);
                }
            }
            const unmatchedNums = (pA.numbers.length - matchedNums) + sNumPool.length;
            cost -= matchedNums * 880;
            cost += unmatchedNums * 560;
        }

        if (pA.mood && sA.mood) {
            const pTerminal = pA.mood === '.' || pA.mood === '?' || pA.mood === '!';
            const sTerminal = sA.mood === '.' || sA.mood === '?' || sA.mood === '!';
            if (pA.mood === sA.mood && (pA.mood === '?' || pA.mood === '!')) {
                cost -= 360;
            } else if (pA.mood === '.' && sA.mood === '.') {
                cost -= 140;
            } else if ((pA.mood === '?' && sA.mood !== '?') || (sA.mood === '?' && pA.mood !== '?')) {
                cost += 180;
            } else if ((pTerminal && sA.mood === ',') || (sTerminal && pA.mood === ',')) {
                cost += 220;
            }
        }

        if (pA.cognates.size > 0 && sA.cognates.size > 0) {
            let sharedCogs = 0;
            for (const c of pA.cognates) {
                if (sA.cognates.has(c)) {
                    sharedCogs++;
                    if (sharedCogs >= 3) break;
                }
            }
            cost -= sharedCogs * 320;
        }

        if (pA.hasSpeakerDash && sA.hasSpeakerDash) {
            cost -= 120;
        } else if (di === 1 && dj === 1 && pA.hasSpeakerDash !== sA.hasSpeakerDash) {
            cost += 180;
        }

        // Transition complexity penalty (1:1 strongly preferred unless 1:2 / 2:1 / 2:2 resolves a real mismatch)
        if (di === 1 && dj === 1) {
            // Optimal 1:1 base
        } else if ((di === 2 && dj === 1) || (di === 1 && dj === 2)) {
            const internalGap = di === 2 ? pMerged.internalGapMs : sMerged.internalGapMs;
            cost += 320 + internalGap * 0.55;
        } else if (di === 2 && dj === 2) {
            cost += 920 + (pMerged.internalGapMs + sMerged.internalGapMs) * 0.9;
        }

        return cost;
    }

    /**
     * Banded monotonic Dynamic Programming aligner matching primary sentence units
     * against secondary sentence units (1:1, 2:1, 1:2, 2:2, 1:0, 0:1). Guarantees
     * strictly monotonic order and zero secondary-text duplication across cues.
     */
    function alignDualSentenceUnitsDP(pUnits, sUnits, primaryProfile, secondaryProfile) {
        const M = pUnits.length;
        const N = sUnits.length;
        if (M === 0) return [];
        if (N === 0) {
            return pUnits.map((_, i) => ({
                di: 1,
                dj: 0,
                pMerged: mergeDualUnitSlice(pUnits, i, 1, primaryProfile),
                sMerged: null
            }));
        }

        const pIsCjk = Boolean(primaryProfile && primaryProfile.wordMode === 'cjk');
        const sIsCjk = Boolean(secondaryProfile && secondaryProfile.wordMode === 'cjk');
        const totalPChars = pUnits.reduce((sum, u) => sum + Math.max(1, u.text.length), 0);
        const totalSChars = sUnits.reduce((sum, u) => sum + Math.max(1, u.text.length), 0);
        const expectedRatio = Math.min(4.0, Math.max(0.25, totalSChars / Math.max(1, totalPChars)));

        // Compute tight time-guided band [jMin[i], jMax[i]] for O(M) speed on long videos
        const jMin = new Int32Array(M + 1);
        const jMax = new Int32Array(M + 1);
        const PAD_INDICES = 14;
        const TIME_BAND_MS = 6500;
        let lo = 0;
        let hi = 0;
        for (let i = 0; i < M; i++) {
            const p = pUnits[i];
            while (lo < N && sUnits[lo].endMs < p.startMs - TIME_BAND_MS) lo++;
            while (hi < N && sUnits[hi].startMs <= p.endMs + TIME_BAND_MS) hi++;
            jMin[i] = Math.max(0, lo - PAD_INDICES);
            jMax[i] = Math.min(N, hi + PAD_INDICES);
        }
        jMin[M] = Math.max(0, N - PAD_INDICES);
        jMax[M] = N;

        // Ensure monotone band continuity so (0, 0) -> (M, N) is always reachable
        jMin[0] = 0;
        for (let i = 1; i <= M; i++) {
            if (jMin[i] > jMax[i - 1]) jMin[i] = jMax[i - 1];
            if (jMax[i] < jMin[i]) jMax[i] = jMin[i];
        }
        jMax[M] = N;
        for (let i = M - 1; i >= 0; i--) {
            if (jMax[i] < jMin[i + 1]) jMax[i] = jMin[i + 1];
            if (jMin[i] > jMax[i]) jMin[i] = jMax[i];
        }

        const dp = new Array(M + 1);
        const prevStep = new Array(M + 1);
        for (let i = 0; i <= M; i++) {
            const width = jMax[i] - jMin[i] + 1;
            dp[i] = new Float64Array(width);
            dp[i].fill(Infinity);
            prevStep[i] = new Int8Array(width); // encoded (di << 3) | dj
        }
        dp[0][0] = 0;

        // Precompute merged 1-unit & 2-unit descriptors once (O(M+N)) so the DP inner loop allocates zero objects
        const pOne = new Array(M);
        const pTwo = new Array(M);
        for (let i = 0; i < M; i++) {
            pOne[i] = mergeDualUnitSlice(pUnits, i, 1, primaryProfile, false);
            if (i + 1 < M) pTwo[i] = mergeDualUnitSlice(pUnits, i, 2, primaryProfile, false);
        }
        const sOne = new Array(N);
        const sTwo = new Array(N);
        for (let j = 0; j < N; j++) {
            sOne[j] = mergeDualUnitSlice(sUnits, j, 1, secondaryProfile, false);
            if (j + 1 < N) sTwo[j] = mergeDualUnitSlice(sUnits, j, 2, secondaryProfile, false);
        }

        const SKIP_COST = 1850;
        const STEPS = [
            [1, 1],
            [1, 2],
            [2, 1],
            [2, 2],
            [1, 0],
            [0, 1]
        ];

        for (let i = 0; i <= M; i++) {
            const rowMin = jMin[i];
            const rowMax = jMax[i];
            const rowDp = dp[i];
            for (let j = rowMin; j <= rowMax; j++) {
                const curCost = rowDp[j - rowMin];
                if (!Number.isFinite(curCost)) continue;

                for (let st = 0; st < STEPS.length; st++) {
                    const di = STEPS[st][0];
                    const dj = STEPS[st][1];
                    const ni = i + di;
                    const nj = j + dj;
                    if (ni > M || nj > N) continue;
                    if (nj < jMin[ni] || nj > jMax[ni]) continue;

                    let stepCost;
                    if (di === 0 || dj === 0) {
                        stepCost = SKIP_COST;
                    } else {
                        const pMerged = di === 1 ? pOne[i] : pTwo[i];
                        const sMerged = dj === 1 ? sOne[j] : sTwo[j];
                        if (pMerged.startMs - sMerged.endMs > 2200 || sMerged.startMs - pMerged.endMs > 2200) continue;
                        stepCost = computeDualPairCost(pMerged, sMerged, di, dj, expectedRatio, pIsCjk, sIsCjk);
                        if (!Number.isFinite(stepCost)) continue;
                    }

                    const nextTotal = curCost + stepCost;
                    const off = nj - jMin[ni];
                    if (nextTotal < dp[ni][off]) {
                        dp[ni][off] = nextTotal;
                        prevStep[ni][off] = (di << 3) | dj;
                    }
                }
            }
        }

        // Backtrack optimal alignment path from (M, N) -> (0, 0)
        const aligned = [];
        let ci = M;
        let cj = N;
        if (!Number.isFinite(dp[M][N - jMin[M]])) {
            // Ultra-rare fallback if timestamps were completely disjoint
            for (let i = 0; i < M; i++) {
                aligned.push({ di: 1, dj: 0, pMerged: mergeDualUnitSlice(pUnits, i, 1, primaryProfile), sMerged: null });
            }
            return aligned;
        }

        while (ci > 0 || cj > 0) {
            const code = prevStep[ci][cj - jMin[ci]];
            const di = code >> 3;
            const dj = code & 7;
            if (di === 0 && dj === 0) break;
            const pi = ci - di;
            const pj = cj - dj;
            if (di > 0) {
                const pMerged = mergeDualUnitSlice(pUnits, pi, di, primaryProfile);
                const sMerged = dj > 0 ? mergeDualUnitSlice(sUnits, pj, dj, secondaryProfile) : null;
                aligned.push({ di, dj, pMerged, sMerged });
            }
            ci = pi;
            cj = pj;
        }

        aligned.reverse();
        return aligned;
    }

    /**
     * Symmetrically splits only genuinely run-on unpunctuated dual pairs (>165ch
     * or >9s) into the exact same chunk count K across both languages, keeping
     * normal complete sentences intact so SOV <-> SVO word order never tears.
     */
    function expandRunOnDualPair(pair, primaryProfile, secondaryProfile, masterStartMs, masterEndMs) {
        const pText = pair.pMerged.text;
        const sText = pair.sMerged ? pair.sMerged.text : '';
        const pIsCjk = Boolean(primaryProfile && primaryProfile.wordMode === 'cjk');
        const sIsCjk = Boolean(secondaryProfile && secondaryProfile.wordMode === 'cjk');
        const pMax = pIsCjk ? 65 : 165;
        const sMax = sIsCjk ? 65 : 165;
        const dur = Math.max(200, masterEndMs - masterStartMs);

        if (pText.length <= pMax && sText.length <= sMax && dur <= 9000) {
            return [{
                startMs: masterStartMs,
                spokenEndMs: masterEndMs,
                primaryText: pText,
                secondaryText: sText,
                tokens: pair.pMerged.tokens,
                hasExactWords: pair.pMerged.hasExactWords
            }];
        }

        const pTarget = pIsCjk ? 45 : 115;
        const sTarget = sIsCjk ? 45 : 115;
        const k = Math.min(6, Math.max(
            2,
            Math.ceil(pText.length / pTarget),
            Math.ceil(sText.length / sTarget),
            Math.ceil(dur / 7500)
        ));

        const uniformWeights = new Array(k).fill(1);
        const pParts = splitTextIntoSyntacticParts(pText, uniformWeights, primaryProfile);
        if (!pParts || pParts.length < 2) {
            return [{
                startMs: masterStartMs,
                spokenEndMs: masterEndMs,
                primaryText: pText,
                secondaryText: sText,
                tokens: pair.pMerged.tokens,
                hasExactWords: pair.pMerged.hasExactWords
            }];
        }

        const pWeights = pParts.map((part) => Math.max(1, part.length));
        const sParts = sText ? splitTextIntoSyntacticParts(sText, pWeights, secondaryProfile) : null;
        const totalW = pWeights.reduce((a, b) => a + b, 0) || 1;
        const out = [];
        let cursor = masterStartMs;
        for (let idx = 0; idx < pParts.length; idx++) {
            const share = dur * (pWeights[idx] / totalW);
            const partStart = Math.round(cursor);
            const partEnd = idx === pParts.length - 1 ? masterEndMs : Math.round(cursor + share);
            cursor += share;
            out.push({
                startMs: partStart,
                spokenEndMs: Math.max(partStart + 200, partEnd),
                primaryText: pParts[idx],
                secondaryText: (sParts && sParts[idx]) ? sParts[idx] : (idx === 0 ? sText : ''),
                tokens: [],
                hasExactWords: false
            });
        }
        return out;
    }

    /**
     * Rejoins consecutive Dual-Mode aligned pairs that belong to the same split sentence
     * (e.g. comma/breath pause before a lowercase continuation like "on this," + "because...")
     * while staying safely within readable dual-caption length and duration bounds.
     */
    function mergeSplitDualSentencePairs(alignedPairs, primaryProfile, secondaryProfile, secondaryIsSource) {
        if (!Array.isArray(alignedPairs) || alignedPairs.length < 2) return alignedPairs || [];
        const pIsCjk = Boolean(primaryProfile && primaryProfile.wordMode === 'cjk');
        const sIsCjk = Boolean(secondaryProfile && secondaryProfile.wordMode === 'cjk');
        const pMax = pIsCjk ? 65 : 165;
        const sMax = sIsCjk ? 65 : 165;

        const merged = [alignedPairs[0]];
        for (let i = 1; i < alignedPairs.length; i++) {
            const prev = merged[merged.length - 1];
            const cur = alignedPairs[i];

            const prevP = prev.pMerged;
            const curP = cur.pMerged;
            const prevS = prev.sMerged;
            const curS = cur.sMerged;

            const prevPEndsSent = SENTENCE_END_PUNCT_RE.test(prevP.text);
            const prevSEndsSent = prevS ? SENTENCE_END_PUNCT_RE.test(prevS.text) : false;

            const curPStartsLower = startsWithLowercaseContinuation(curP.text);
            const curSStartsLower = curS ? startsWithLowercaseContinuation(curS.text) : false;
            const prevPClauseEnd = CLAUSE_PUNCT_END_RE.test(prevP.text);
            const prevSClauseEnd = prevS ? CLAUSE_PUNCT_END_RE.test(prevS.text) : false;
            const trackHasCase = /^[A-ZĞÜŞÖÇİА-ЯЁ"«„「『(\[]/.test(prevP.text)
                || Boolean(prevS && /^[A-ZĞÜŞÖÇİА-ЯЁ"«„「『(\[]/.test(prevS.text));

            const curPStartsDash = /^(?:>>+|[-–—](?=\s|[A-Za-zÇĞIİÖŞÜçğıöşü"'\u201C\u00AB]))/.test(curP.text);
            const curSStartsDash = Boolean(curS && /^(?:>>+|[-–—](?=\s|[A-Za-zÇĞIİÖŞÜçğıöşü"'\u201C\u00AB]))/.test(curS.text));
            const isContinuation = !prevPEndsSent && !prevSEndsSent && !curPStartsDash && !curSStartsDash && (
                prevPClauseEnd || prevSClauseEnd
                || (trackHasCase && (curPStartsLower || curSStartsLower))
            );

            if (isContinuation) {
                const prevEnd = (secondaryIsSource && prevS) ? prevS.endMs : prevP.endMs;
                const curStart = (secondaryIsSource && curS) ? curS.startMs : curP.startMs;
                const prevStart = (secondaryIsSource && prevS) ? prevS.startMs : prevP.startMs;
                const curEnd = (secondaryIsSource && curS) ? curS.endMs : curP.endMs;
                const gapMs = curStart - prevEnd;
                const totalDurMs = curEnd - prevStart;

                const pSep = needsSpaceBetween(prevP.text, curP.text, primaryProfile) ? ' ' : '';
                const nextPText = prevP.text + pSep + curP.text;

                let nextSText = '';
                if (prevS && curS) {
                    const sSep = needsSpaceBetween(prevS.text, curS.text, secondaryProfile) ? ' ' : '';
                    nextSText = prevS.text + sSep + curS.text;
                } else if (prevS) {
                    nextSText = prevS.text;
                } else if (curS) {
                    nextSText = curS.text;
                }

                if (gapMs <= 1300 && totalDurMs <= 9000 && nextPText.length <= pMax && nextSText.length <= sMax) {
                    const combinedP = {
                        startMs: prevP.startMs,
                        endMs: curP.endMs,
                        text: nextPText,
                        tokens: (prevP.tokens || []).concat(curP.tokens || []),
                        hasExactWords: Boolean(prevP.hasExactWords && curP.hasExactWords),
                        anchors: extractDualAnchors(nextPText),
                        internalGapMs: Math.max(prevP.internalGapMs || 0, curP.internalGapMs || 0, Math.max(0, curP.startMs - prevP.endMs))
                    };
                    const combinedS = (prevS || curS) ? {
                        startMs: prevS ? prevS.startMs : curS.startMs,
                        endMs: curS ? curS.endMs : prevS.endMs,
                        text: nextSText,
                        tokens: ((prevS && prevS.tokens) || []).concat((curS && curS.tokens) || []),
                        hasExactWords: Boolean(prevS && curS && prevS.hasExactWords && curS.hasExactWords),
                        anchors: extractDualAnchors(nextSText),
                        internalGapMs: Math.max((prevS && prevS.internalGapMs) || 0, (curS && curS.internalGapMs) || 0)
                    } : null;

                    merged[merged.length - 1] = {
                        di: (prev.di || 1) + (cur.di || 1),
                        dj: (prev.dj || 0) + (cur.dj || 0),
                        pMerged: combinedP,
                        sMerged: combinedS
                    };
                    continue;
                }
            }

            merged.push(cur);
        }
        return merged;
    }

    /**
     * Dedicated Dual-Language Bilingual Engine (runs ONLY when Dual Mode is ON,
     * leaving single-language `restructureJson3Subtitles` 100% untouched):
     * - Extracts atomic sentence units from both languages (no mismatched micro-merges).
     * - Aligns them globally via monotonic Gale-Church + Time + Anchor DP (zero
     *   duplication, SOV <-> SVO sentence integrity preserved).
     * - Locks BOTH languages to a single ground-truth audio master clock (0ms drift).
     */
    function buildDualSyncedTracks(primaryJson3, secondaryJson3, primaryProfile, secondaryProfile, options = {}) {
        const stripSoundTags = options && typeof options.stripSoundTags === 'boolean' ? options.stripSoundTags : true;
        const primaryIsSource = Boolean(options && options.primaryIsSource);
        const secondaryIsSource = Boolean(options && options.secondaryIsSource);
        const sourceJson3 = (options && options.sourceJson3)
            || (primaryIsSource ? primaryJson3 : (secondaryIsSource ? secondaryJson3 : null));
        const sourceProfile = (options && options.sourceProfile)
            || (primaryIsSource ? primaryProfile : (secondaryIsSource ? secondaryProfile : primaryProfile));

        const sourceTimeline = sourceJson3
            ? buildSourceSpeechTimeline(sourceJson3, sourceProfile, stripSoundTags)
            : null;

        const pUnits = extractDualSentenceUnits(primaryJson3, primaryProfile, {
            stripSoundTags,
            sourceTimeline,
            isTranslated: !primaryIsSource
        });
        const sUnits = secondaryJson3
            ? extractDualSentenceUnits(secondaryJson3, secondaryProfile, {
                stripSoundTags,
                sourceTimeline,
                isTranslated: !secondaryIsSource
            })
            : [];

        if (pUnits.length === 0) {
            return { cues: [], segments: [], secondaryTexts: [], srt: '' };
        }

        const rawAlignedPairs = alignDualSentenceUnitsDP(pUnits, sUnits, primaryProfile, secondaryProfile);
        const alignedPairs = mergeSplitDualSentencePairs(rawAlignedPairs, primaryProfile, secondaryProfile, secondaryIsSource);
        const expanded = [];

        for (let i = 0; i < alignedPairs.length; i++) {
            const pair = alignedPairs[i];
            let masterStartMs = pair.pMerged.startMs;
            let masterEndMs = pair.pMerged.endMs;
            let keepExactPrimaryWords = primaryIsSource && pair.pMerged.hasExactWords;

            // Lock both languages onto the ground-truth original audio speaker timeline!
            if (secondaryIsSource && pair.sMerged) {
                masterStartMs = pair.sMerged.startMs;
                masterEndMs = pair.sMerged.endMs;
                keepExactPrimaryWords = false;
            }

            const pieces = expandRunOnDualPair(pair, primaryProfile, secondaryProfile, masterStartMs, masterEndMs);
            for (const pc of pieces) {
                if (!keepExactPrimaryWords) {
                    pc.hasExactWords = false;
                    pc.tokens = [];
                }
                expanded.push(pc);
            }
        }

        const cues = [];
        const segments = [];
        const secondaryTexts = [];
        const isCjk = primaryProfile && primaryProfile.wordMode === 'cjk';

        for (let i = 0; i < expanded.length; i++) {
            const item = expanded[i];
            const nextItem = expanded[i + 1];
            let displayEndMs = item.spokenEndMs;
            const dur = displayEndMs - item.startMs;

            // Clamp bloated silent tails when followed by silence
            const hasSilenceAfter = !nextItem || (nextItem.startMs - item.spokenEndMs > 220);
            if (!item.hasExactWords && hasSilenceAfter) {
                const maxHoldMs = Math.max(1500, Math.round(item.primaryText.length * (isCjk ? 210 : 72) + 600));
                if (dur > maxHoldMs) {
                    const clampedEnd = item.startMs + maxHoldMs;
                    const activeInTail = sourceTimeline
                        ? measureCoveredSpeechMs(sourceTimeline.spans, clampedEnd, displayEndMs)
                        : 0;
                    if (!sourceTimeline || activeInTail < (displayEndMs - clampedEnd) * 0.5) {
                        displayEndMs = clampedEnd;
                    }
                }
            }

            // Gentle minimum reading hold when silence space allows
            const curDur = displayEndMs - item.startMs;
            const targetMinMs = Math.min(2200, Math.max(950, item.primaryText.length * (isCjk ? 150 : 52)));
            if (curDur < targetMinMs) {
                const maxAllowedEnd = nextItem ? (nextItem.startMs - 50) : (displayEndMs + 550);
                const paddedEnd = Math.min(item.startMs + targetMinMs, displayEndMs + 550, maxAllowedEnd);
                if (paddedEnd > displayEndMs) {
                    displayEndMs = paddedEnd;
                }
            }

            // Guarantee crisp 20ms separation (zero overlaps, 0ms skew between languages)
            if (nextItem && displayEndMs > nextItem.startMs - 20) {
                displayEndMs = Math.max(item.startMs + 100, nextItem.startMs - 20);
                if (displayEndMs > nextItem.startMs) displayEndMs = nextItem.startMs;
            }

            const startSec = Math.round(item.startMs) / 1000;
            const displayEndSec = Math.round(displayEndMs) / 1000;
            const spokenEndSec = Math.round(Math.min(displayEndMs, item.spokenEndMs)) / 1000;
            const exactWords = item.hasExactWords
                ? buildExactWordsForCue(item.tokens, item.primaryText, -1, primaryProfile)
                : [];

            cues.push({
                index: i + 1,
                startMs: item.startMs,
                endMs: displayEndMs,
                start: startSec,
                end: displayEndSec,
                text: item.primaryText
            });

            segments.push({
                start: startSec,
                end: Math.max(startSec + 0.1, spokenEndSec),
                text: item.primaryText,
                words: exactWords
            });

            secondaryTexts.push(item.secondaryText || '');
        }

        return { cues, segments, secondaryTexts, srt: buildSrtFromCues(cues) };
    }

    /**
     * Aligns pre-existing primary cues (e.g. Gemini AI translated cues) against
     * secondary cues using the same monotonic DP (zero secondary duplication).
     */
    function pairSecondaryCuesToPrimary(primaryCues, secondaryCues, secondaryProfile, primaryProfile) {
        if (!Array.isArray(primaryCues) || primaryCues.length === 0) return [];
        const result = new Array(primaryCues.length).fill('');
        if (!Array.isArray(secondaryCues) || secondaryCues.length === 0) return result;

        const pUnits = primaryCues.map((p) => {
            const sMs = typeof p.startMs === 'number' ? p.startMs : Math.round((p.start || 0) * 1000);
            const eMs = typeof p.endMs === 'number' ? p.endMs : Math.round((p.end || 0) * 1000);
            const text = collapseCueNewlines(p.text, primaryProfile);
            return { startMs: sMs, endMs: Math.max(sMs + 50, eMs), text, tokens: [], hasExactWords: false, anchors: extractDualAnchors(text) };
        });

        const sUnits = secondaryCues
            .map((s) => {
                const sMs = typeof s.startMs === 'number' ? s.startMs : Math.round((s.start || 0) * 1000);
                const eMs = typeof s.endMs === 'number' ? s.endMs : Math.round((s.end || 0) * 1000);
                const text = collapseCueNewlines(s.text, secondaryProfile);
                return { startMs: sMs, endMs: Math.max(sMs + 50, eMs), text, tokens: [], hasExactWords: false, anchors: extractDualAnchors(text) };
            })
            .filter((s) => Boolean(s.text));

        if (sUnits.length === 0) return result;

        // Run monotonic DP allowing (1,1), (1,2), (2,1), (2,2), (1,0), (0,1); when DP pairs (2,1),
        // split the single secondary text cleanly across those 2 fixed primary cues so zero text repeats.
        const aligned = alignDualSentenceUnitsDP(pUnits, sUnits, primaryProfile, secondaryProfile);
        let pCursor = 0;
        for (const grp of aligned) {
            const di = grp.di || 1;
            const sText = grp.sMerged ? grp.sMerged.text : '';
            if (di === 1) {
                result[pCursor] = sText;
            } else if (sText) {
                const w0 = Math.max(1, pUnits[pCursor].text.length);
                const w1 = Math.max(1, pUnits[pCursor + 1].text.length);
                const parts = splitTextIntoSyntacticParts(sText, [w0, w1], secondaryProfile);
                if (parts && parts.length === 2) {
                    result[pCursor] = parts[0];
                    result[pCursor + 1] = parts[1];
                } else {
                    result[pCursor] = sText;
                    result[pCursor + 1] = '';
                }
            }
            pCursor += di;
        }
        return result;
    }

    const api = {
        restructureJson3Subtitles,
        buildDualSyncedTracks,
        buildSrtFromCues,
        computeWordTimings,
        tokenizeWordsForLanguage,
        formatTwoLinesBalanced,
        collapseCueNewlines,
        pairSecondaryCuesToPrimary,
        repairChunkBoundaries,
        stripSoundEffectTags,
        formatSrtTime
    };

    root.FixYtSubSegmenter = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);