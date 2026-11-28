(function (root) {
    'use strict';

    const NETFLIX_MAX_CUE_MS = 7500;
    const CLOSING_PUNCT_ONLY_RE = /^[,.;:!?…。，、；：？！؟।")\]」』»]+$/;
    const LEADING_PUNCT_RE = /^([.,;:!?…。，、；：？！،؛؟]+)\s*([\s\S]+)$/;
    const CLAUSE_PUNCT_END_RE = /[,;:—\-،؛、，：]["')\]」』»]*$/;
    const SENTENCE_END_PUNCT_RE = /([.!?…。！？؟।]+)(["')\]」』»]*)$/;
    const OPEN_QUOTE_CHAR_RE = /^["「『«(\[]$/;
    const LOWERCASE_CONT_RE = /^[a-zğüşöçıà-öø-ÿа-яёіїєґ]/;

    const PAREN_NON_SPEECH_KW_RE =
        /(?:music|müzi[kğ]|música|musik|musique|musica|muziek|музык|музик|موسيق|音楽|음악|音乐|संगीत|muzyka|laugh|kahkaha|gülüş|risas|lach|rire|risat|смех|сміх|ضحك|笑|웃음|हंसी|śmiech|skratt|tawa|applau|alkış|aplaus|beifall|аплодис|تصفيق|拍手|박수|掌声|तालिय|brawa|sigh|iç\s*çek|cough|öksür|scream|çığlık|singing|şarkı|cheering|tezahürat|groan|inle|gasp|nefes|snort|burun\s*çek|throat|boğaz|bell|zil|silence|inaudible|crosstalk)/i;

    function stripNonSpeechAnnotations(str) {
        if (!str) return '';
        let out = str
            .replace(/[\u200B-\u200D\uFEFF]/g, '')
            // Remove YouTube ASR / CC sound, censors ([ __ ]), and bracketed cues across all languages
            .replace(/\[\s*([^\]\r\n]{1,64}?)\s*\]/g, (full, inner) => (/^\d+(?:[.,]\d+)?$/.test(inner.trim()) ? full : ' '))
            .replace(/［\s*([^］\r\n]{1,64}?)\s*］/g, (full, inner) => (/^\d+(?:[.,]\d+)?$/.test(inner.trim()) ? full : ' '))
            .replace(/【\s*([^】\r\n]{1,64}?)\s*】/g, (full, inner) => (/^\d+(?:[.,]\d+)?$/.test(inner.trim()) ? full : ' '))
            // Remove parenthetical non-speech sound tags when matching known 18-language audio markers
            .replace(/[（(]\s*([^()（）\r\n]{1,48}?)\s*[）)]/g, (full, inner) => (PAREN_NON_SPEECH_KW_RE.test(inner) ? ' ' : full))
            // Remove YouTube ASR speaker transition markers (>> / <<) and musical note symbols
            .replace(/(?:^|\s)(?:>>|<<)(?=\s|$)/g, ' ')
            .replace(/[♪♫♬🎵🎶]+/g, ' ');

        out = out
            .replace(/\s+/g, ' ')
            .replace(/\s+([,.;:!?…。，、；：？！،؛؟])/g, '$1')
            .trim();

        return out;
    }

    function normalizeSubtitleText(str) {
        return stripNonSpeechAnnotations(str);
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
            // Keep ASCII/Latin embedded words readable with a space, no space between CJK chars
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

    function repairChunkBoundaries(rawEvents) {
        const cleaned = [];
        for (const ev of rawEvents) {
            const text = normalizeSubtitleText(ev.text);
            if (!text) continue;
            const startMs = typeof ev.startMs === 'number' ? ev.startMs : 0;
            const endMs = (typeof ev.endMs === 'number' && ev.endMs > startMs) ? ev.endMs : startMs + 2000;
            cleaned.push({ startMs, endMs, text });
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

    function buildTimedTokens(chunks, profile) {
        const tokens = [];
        for (let i = 0; i < chunks.length; i++) {
            const c = chunks[i];
            const next = chunks[i + 1];
            let spokenEndMs = c.endMs;
            let gapAfterMs = 0;

            if (next) {
                if (next.startMs > c.endMs) {
                    gapAfterMs = next.startMs - c.endMs;
                    spokenEndMs = c.endMs;
                } else if (next.startMs > c.startMs) {
                    spokenEndMs = next.startMs;
                } else {
                    spokenEndMs = Math.max(c.startMs + 80, c.endMs);
                }
            } else {
                spokenEndMs = Math.max(c.startMs + 200, c.endMs);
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
                    gapAfterMs: wIdx === words.length - 1 ? gapAfterMs : 0
                });
                cursor += dur;
            }
        }
        return tokens;
    }

    function isAbbreviation(word, profile) {
        if (!profile || !profile.abbreviations || profile.abbreviations.length === 0) return false;
        const clean = word.replace(/\.$/, '');
        return profile.abbreviations.some(abbr => abbr.toLowerCase() === clean.toLowerCase());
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
        const maxLine = (profile && profile.maxLineChars) || 54;
        if (clean.length <= maxLine) {
            return { text: clean, maxLineLen: clean.length, fitsLines: true };
        }

        const words = tokenizeWordsForLanguage(clean, profile);
        if (words.length < 2) {
            return { text: clean, maxLineLen: clean.length, fitsLines: clean.length <= maxLine };
        }

        let bestIdx = -1;
        let bestScore = Infinity;
        let bestMaxLine = Infinity;
        const minBalancedFragment = profile && profile.wordMode === 'cjk' ? 4 : 10;

        for (let i = 0; i < words.length - 1; i++) {
            const l1 = measureTokenJoinLength(words, 0, i, profile);
            const l2 = measureTokenJoinLength(words, i + 1, words.length - 1, profile);
            const maxL = Math.max(l1, l2);

            let score = Math.abs(l1 - l2) * 3;
            if (l1 <= l2 && l2 - l1 <= 8) score -= 12;

            if (l1 > maxLine) score += (l1 - maxLine) * 140 + 1000;
            if (l2 > maxLine) score += (l2 - maxLine) * 140 + 1000;

            if (i === 0 && l1 < minBalancedFragment) score += 250;
            if (i === words.length - 2 && l2 < minBalancedFragment) score += 250;

            const curWord = words[i];
            const nextWord = words[i + 1];
            const curClean = cleanTokenForBreakEval(curWord);
            const nextClean = cleanTokenForBreakEval(nextWord);

            const isAbbr = isAbbreviation(curWord, profile);
            if (isAbbr) {
                score += 700;
            } else if (CLAUSE_PUNCT_END_RE.test(curWord) || SENTENCE_END_PUNCT_RE.test(curWord)) {
                score -= 450;
            }
            if (/"$/.test(curWord) && LOWERCASE_CONT_RE.test(nextWord)) score += 450;
            if (profile && profile.breakBefore.has(nextClean)) score -= 110;
            if (profile && profile.noBreakBefore.has(nextClean)) score += 280;
            if (profile && profile.noBreakAfter.has(curClean)) score += 220;
            if (/^\[/.test(curWord) && !/\]$/.test(curWord)) score += 600;

            if (score < bestScore) {
                bestScore = score;
                bestIdx = i;
                bestMaxLine = maxL;
            }
        }

        if (bestIdx === -1) {
            return { text: clean, maxLineLen: clean.length, fitsLines: clean.length <= maxLine };
        }

        const line1 = joinTokens(words.slice(0, bestIdx + 1), profile);
        const line2 = joinTokens(words.slice(bestIdx + 1), profile);
        return {
            text: `${line1}\n${line2}`,
            maxLineLen: bestMaxLine,
            fitsLines: bestMaxLine <= maxLine
        };
    }

    function findOptimalCueBreaks(tokens, startIdx, endIdx, profile) {
        const maxCueChars = (profile && profile.maxCueChars) || 108;
        const maxLineChars = (profile && profile.maxLineChars) || 54;
        const targetCueChars = (profile && profile.targetCueChars) || 72;
        const shortCueThreshold = profile && profile.wordMode === 'cjk' ? 7 : 18;
        const mediumCueThreshold = profile && profile.wordMode === 'cjk' ? 12 : 30;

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

        const totalGroupMs = Math.max(500, tokens[endIdx].endMs - tokens[startIdx].startMs);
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

                let segCost = 0;
                if (!layout.fitsLines) {
                    segCost += (layout.maxLineLen - maxLineChars) * 1500 + 4000;
                }

                const diff = chars - targetCueChars;
                segCost += diff * diff * 0.25;

                if (chars < shortCueThreshold && j < len - 1) segCost += 2600;
                else if (chars < mediumCueThreshold && j < len - 1) segCost += 700;

                const effDur = Math.max(rawDur, estDur * 0.7);
                if (effDur < 1000 && j < len - 1) segCost += (1000 - effDur) * 4;

                if (j < len - 1) {
                    const tok = tokens[startIdx + j];
                    const nextTok = tokens[startIdx + j + 1];
                    const curWord = tok.word;
                    const curClean = cleanTokenForBreakEval(curWord);
                    const nextClean = cleanTokenForBreakEval(nextTok.word);

                    const isAbbr = isAbbreviation(curWord, profile);
                    if (isAbbr) {
                        segCost += 2200;
                    } else if (CLAUSE_PUNCT_END_RE.test(curWord)) {
                        segCost -= 1600;
                    } else if (SENTENCE_END_PUNCT_RE.test(curWord)) {
                        segCost -= 2000;
                    }

                    if (profile && profile.breakBefore.has(nextClean)) segCost -= 850;
                    if (/"$/.test(curWord) && LOWERCASE_CONT_RE.test(nextTok.word)) segCost += 2400;
                    if (profile && profile.noBreakBefore.has(nextClean)) segCost += 1800;
                    if (profile && profile.noBreakAfter.has(curClean)) segCost += 1400;
                    if (quoteAfter[j]) segCost += 950;
                    if (tok.gapAfterMs >= 250) segCost -= Math.min(900, tok.gapAfterMs);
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

    function mergeMicroReactions(rawCues, profile) {
        const mergedCues = [];
        const shortA = profile && profile.wordMode === 'cjk' ? 12 : 24;
        const shortB = profile && profile.wordMode === 'cjk' ? 16 : 34;
        const maxCombined = profile && profile.wordMode === 'cjk' ? 28 : 56;

        for (let i = 0; i < rawCues.length; i++) {
            const cur = { ...rawCues[i] };
            const curDur = cur.spokenEndMs - cur.startMs;

            if (i < rawCues.length - 1) {
                const nxt = rawCues[i + 1];
                const nxtDur = nxt.spokenEndMs - nxt.startMs;
                const gap = nxt.startMs - cur.spokenEndMs;
                const sep = (profile && profile.wordMode === 'cjk' && !(/[A-Za-z0-9]$/.test(cur.plainText) && /^[A-Za-z0-9]/.test(nxt.plainText))) ? '' : ' ';
                const combinedPlain = `${cur.plainText}${sep}${nxt.plainText}`;
                const combinedDur = nxt.spokenEndMs - cur.startMs;
                const bothShort = cur.plainText.length <= shortA && nxt.plainText.length <= shortB;
                const isMicro = (curDur < 850 && cur.plainText.length <= shortA) || (nxtDur < 800 && nxt.plainText.length <= Math.round(shortB * 0.6));

                if (isMicro && bothShort && gap <= 220 && combinedPlain.length <= maxCombined && combinedDur <= 4500) {
                    cur.plainText = combinedPlain;
                    cur.spokenEndMs = nxt.spokenEndMs;
                    cur.gapAfterMs = nxt.gapAfterMs;
                    mergedCues.push(cur);
                    i++;
                    continue;
                }
            }
            mergedCues.push(cur);
        }
        return mergedCues;
    }

    function restructureJson3Subtitles(json3Data, profile) {
        const rawEvents = [];
        for (const ev of (json3Data && json3Data.events) || []) {
            if (!ev.segs) continue;
            const text = normalizeSubtitleText(ev.segs.map(s => s.utf8 || '').join(''));
            if (!text) continue;

            const startMs = typeof ev.tStartMs === 'number' ? ev.tStartMs : 0;
            const durationMs = (typeof ev.dDurationMs === 'number' && ev.dDurationMs > 0) ? ev.dDurationMs : 2000;
            rawEvents.push({
                startMs,
                endMs: startMs + durationMs,
                text
            });
        }

        const chunks = repairChunkBoundaries(rawEvents);
        const tokens = buildTimedTokens(chunks, profile);
        if (tokens.length === 0) return { cues: [], segments: [], srt: '' };

        // Step 1: Group tokens into natural sentences or pause-delimited clauses
        const groups = [];
        let groupStart = 0;
        let inQuotes = false;

        for (let i = 0; i < tokens.length; i++) {
            const tok = tokens[i];
            const qc = (tok.word.match(/"/g) || []).length;
            if (qc % 2 === 1) inQuotes = !inQuotes;

            const isLast = (i === tokens.length - 1);
            const hardPause = tok.gapAfterMs >= 1100;
            const softPause = tok.gapAfterMs >= 700 && (i - groupStart >= 4);
            const sentenceEnd = isSentenceBoundary(tokens, i, inQuotes, profile);

            if (isLast || hardPause || softPause || sentenceEnd) {
                groups.push([groupStart, i]);
                groupStart = i + 1;
                if (hardPause) inQuotes = false;
            }
        }

        // Step 2: Optimal syntactic DP break points within each sentence
        let rawCues = [];
        for (const [gStart, gEnd] of groups) {
            const ranges = findOptimalCueBreaks(tokens, gStart, gEnd, profile);
            const groupCues = ranges.map(([rStart, rEnd]) => {
                const plainText = joinTokens(tokens.slice(rStart, rEnd + 1).map(t => t.word), profile);
                const startMs = tokens[rStart].startMs;
                const spokenEndMs = Math.max(startMs + 250, tokens[rEnd].endMs);
                return {
                    startMs,
                    spokenEndMs,
                    plainText,
                    gapAfterMs: tokens[rEnd].gapAfterMs || 0
                };
            });
            rawCues = rawCues.concat(rebalanceContinuousCueTimings(groupCues));
        }

        // Step 3: Merge adjacent ultra-short reactions only when both are brief
        const mergedCues = mergeMicroReactions(rawCues, profile);

        // Step 4: Final balanced two-line layout + clean non-overlapping display windows in memory
        const cues = [];
        const segments = [];

        for (let i = 0; i < mergedCues.length; i++) {
            const cue = mergedCues[i];
            const nextCue = mergedCues[i + 1];
            const formattedText = formatTwoLinesBalanced(cue.plainText, profile).text;

            let displayEndMs = cue.spokenEndMs;
            const dur = displayEndMs - cue.startMs;
            const targetMinMs = Math.min(2200, Math.max(1000, cue.plainText.length * 55));

            if (dur < targetMinMs) {
                const maxAllowedEnd = nextCue ? (nextCue.startMs - 60) : (cue.spokenEndMs + 600);
                const paddedEnd = Math.min(cue.startMs + targetMinMs, cue.spokenEndMs + 600, maxAllowedEnd);
                if (paddedEnd > displayEndMs) {
                    displayEndMs = paddedEnd;
                }
            }

            if (nextCue && displayEndMs > nextCue.startMs - 20) {
                displayEndMs = Math.max(cue.startMs + 100, nextCue.startMs - 20);
                if (displayEndMs > nextCue.startMs) displayEndMs = nextCue.startMs;
            }

            const startSec = Math.round(cue.startMs) / 1000;
            const displayEndSec = Math.round(displayEndMs) / 1000;
            const spokenEndSec = Math.round(cue.spokenEndMs) / 1000;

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
                text: formattedText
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
        const cleanLine = normalizeSubtitleText(text.replace(/\n+/g, ' '));
        const words = tokenizeWordsForLanguage(cleanLine, profile);
        if (words.length === 0) return [];

        const totalDuration = Math.max(0.05, segEnd - segStart);
        const totalChars = words.reduce((sum, w) => sum + w.length, 0) || 1;
        const result = [];
        let cursor = segStart;

        for (let i = 0; i < words.length; i++) {
            const w = words[i];
            const wordDuration = totalDuration * (w.length / totalChars);
            result.push({
                word: w,
                spaceBefore: i > 0 && needsSpaceBetween(words[i - 1], w, profile),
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
        stripNonSpeechAnnotations,
        formatSrtTime
    };

    root.FixYtSubSegmenter = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
