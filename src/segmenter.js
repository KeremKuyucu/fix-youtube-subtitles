(function (root) {
    'use strict';

    const NETFLIX_MAX_CUE_MS = 8200;
    const CLOSING_PUNCT_ONLY_RE = /^[,.;:!?…。，、；：？！؟।")\]」』»]+$/;
    const LEADING_PUNCT_RE = /^([.,;:!?…。，、；：？！،؛؟]+)\s*([\s\S]+)$/;
    const CLAUSE_PUNCT_END_RE = /[,;:—\-،؛、，：]["')\]」』»]*$/;
    const SENTENCE_END_PUNCT_RE = /([.!?…。！？؟।]+)(["')\]」』»]*)$/;
    const ANY_BREAK_PUNCT_END_RE = /[,.;:!?…—\-،؛؟。，、；：？！।]["')\]」』»]*$/;
    const OPEN_QUOTE_CHAR_RE = /^["「『«(\[]$/;
    const LOWERCASE_CONT_RE = /^[a-zğüşöçıà-öø-ÿа-яёіїєґ]/;
    const BRACKET_SOUND_TAG_RE = /(?:\[[^\]\n]{1,60}\]|［[^］\n]{1,60}］|【[^】\n]{1,60}】)/g;
    const HAS_LETTER_OR_NOTE_RE = /[\p{L}♪♫♬]/u;
    const STANDALONE_NOTE_TOKEN_RE = /(?:^|\s)[♪♫♬]+(?=\s|$)/g;
    const STANDALONE_PAREN_SOUND_RE = /^(?:\([^)\n]{1,35}\)|（[^）\n]{1,35}）)$/;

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
                try {
                    const seg = new Intl.Segmenter(profile.code || 'ja', { granularity: 'word' });
                    for (const part of seg.segment(clean)) {
                        const s = part.segment;
                        if (!s || /^\s+$/.test(s)) continue;
                        rawTokens.push(s);
                    }
                } catch (e) {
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
    function extractRawEventsFromJson3(json3Data, stripSoundTags = true) {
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
                    if (stripSoundTags) {
                        cur.text = stripSoundEffectTags(cur.text, subPieces.length === 1);
                        if (!cur.text) continue;
                    }
                    rawEvents.push(cur);
                }
            } else {
                let text = normalizeSubtitleText(ev.segs.map(s => s.utf8 || '').join(''));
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

    function maxPlausibleSpeechDurationMs(textLen, profile, isSingleWordOffset) {
        const isCjk = profile && profile.wordMode === 'cjk';
        if (isSingleWordOffset) {
            return Math.min(1050, Math.max(360, Math.round(textLen * (isCjk ? 210 : 75) + 220)));
        }
        return Math.max(1350, Math.round(textLen * (isCjk ? 200 : 68) + 520));
    }

    function buildTimedTokens(chunks, profile) {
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

            // Clamp YouTube's phantom trailing dDurationMs inflation before silence pauses
            // and on completed sentences whose hold stretches across silent gaps.
            const endsSentence = SENTENCE_END_PUNCT_RE.test(c.text);
            const canClampTail = c.fromWordOffset || !next || next.startMs > spokenEndMs || endsSentence;
            if (canClampTail) {
                const ceiling = maxPlausibleSpeechDurationMs(c.text.length, profile, c.fromWordOffset);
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
                    fromWordOffset: c.fromWordOffset && words.length === 1
                });
                cursor += dur;
            }
        }
        return tokens;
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
        const maxLine = (profile && profile.maxLineChars) || 60;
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
        const maxCueChars = (profile && profile.maxCueChars) || 112;
        const maxLineChars = (profile && profile.maxLineChars) || 60;
        const baseTargetCueChars = (profile && profile.targetCueChars) || 80;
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

                    if (!isCjk && wordCount <= 2 && chars < mediumCueThreshold) {
                        segCost += 2600;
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

                    if (isAbbr) {
                        segCost += 2400;
                    } else if (endsClause) {
                        segCost -= 1500;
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

    function rebalanceContinuousCueTimings(cuesInGroup) {
        if (cuesInGroup.length <= 1) return cuesInGroup;

        const hasSkew = cuesInGroup.some(c => {
            const dur = c.spokenEndMs - c.startMs;
            const cps = c.plainText.length / Math.max(0.1, dur / 1000);
            return dur < 950 || cps > 28;
        });
        if (!hasSkew) return cuesInGroup;

        // Preserve true word-level ASR timings when all tokens carry real tOffsetMs
        const allExact = cuesInGroup.every(c => c.hasExactWords);
        if (allExact) return cuesInGroup;

        const groupStart = cuesInGroup[0].startMs;
        const groupEnd = cuesInGroup[cuesInGroup.length - 1].spokenEndMs;
        const totalSpan = groupEnd - groupStart;
        const totalGap = cuesInGroup.slice(0, -1).reduce((s, c, idx) => s + Math.max(0, cuesInGroup[idx + 1].startMs - c.spokenEndMs), 0);
        if (totalGap > 200) return cuesInGroup;

        const totalChars = cuesInGroup.reduce((s, c) => s + Math.max(1, c.plainText.length), 0);
        let cursor = groupStart;
        return cuesInGroup.map((c, idx) => {
            const propDur = totalSpan * (Math.max(1, c.plainText.length) / totalChars);
            const rawDur = c.spokenEndMs - c.startMs;
            const blendedDur = propDur * 0.75 + rawDur * 0.25;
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

    function mergeOrphanAndMicroCues(rawCues, profile) {
        const mergedCues = [];
        const isCjk = profile && profile.wordMode === 'cjk';
        const maxCueChars = (profile && profile.maxCueChars) || 116;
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

                // Same-sentence trailing orphan ("too.", "you know?", "left to right.", "you fail.")
                const isSameSentTrailingOrphan = !prevEndsSent && gap <= 300 && (
                    cur.plainText.length <= tailMaxChars || curDur < 750 || (!isCjk && curWords <= 2)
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
        const rawEvents = extractRawEventsFromJson3(json3Data, stripSoundTags);
        const chunks = repairChunkBoundaries(rawEvents);
        const tokens = buildTimedTokens(chunks, profile);
        if (tokens.length === 0) return { cues: [], segments: [], srt: '' };

        // Step 1: Group tokens into natural sentences or genuine silence-delimited clauses
        const groups = [];
        let groupStart = 0;
        let inQuotes = false;

        for (let i = 0; i < tokens.length; i++) {
            const tok = tokens[i];
            const qc = (tok.word.match(/"/g) || []).length;
            if (qc % 2 === 1) inQuotes = !inQuotes;

            const isLast = (i === tokens.length - 1);
            const dangling = isNoBreakAfterWord(tok.word, profile);
            const hardPause = tok.gapAfterMs >= (dangling ? 2200 : 1450);
            const softPause = !dangling && (
                (tok.gapAfterMs >= 850 && CLAUSE_PUNCT_END_RE.test(tok.word) && (i - groupStart >= 3)) ||
                (tok.gapAfterMs >= 1150 && (i - groupStart >= 4))
            );
            const sentenceEnd = isSentenceBoundary(tokens, i, inQuotes, profile);

            if (isLast || hardPause || softPause || sentenceEnd) {
                groups.push([groupStart, i]);
                groupStart = i + 1;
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
            rawCues = rawCues.concat(rebalanceContinuousCueTimings(groupCues));
        }

        // Step 3: Absorb residual same-sentence orphans & ultra-short micro-reactions
        const mergedCues = mergeOrphanAndMicroCues(rawCues, profile);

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
            // (Skip when exact word-level tOffsetMs already established precise spoken end.)
            const hasSilenceAfter = !nextCue || (nextCue.startMs - cue.spokenEndMs > 200);
            const endsSentence = SENTENCE_END_PUNCT_RE.test(cue.plainText);
            if (!cue.hasExactWords && (hasSilenceAfter || endsSentence)) {
                const maxHoldMs = Math.max(1450, Math.round(cue.plainText.length * (isCjk ? 205 : 70) + 550));
                if (dur > maxHoldMs) {
                    displayEndMs = cue.startMs + maxHoldMs;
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

    const api = {
        restructureJson3Subtitles,
        buildSrtFromCues,
        computeWordTimings,
        tokenizeWordsForLanguage,
        formatTwoLinesBalanced,
        repairChunkBoundaries,
        stripSoundEffectTags,
        formatSrtTime
    };

    root.FixYtSubSegmenter = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
