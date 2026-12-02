(function (root) {
    'use strict';

    /**
     * Hybrid Lexical-Acoustic Speaker Hint & Anchor Memory module (Experimental Dubbing only).
     * Combines lightweight optional Gemini speaker tags ("M1".."M5", "F1".."F5", "S1".."S5")
     * with acoustic WeSpeaker embeddings using contamination detection so LLM merges
     * (e.g. two hosts labeled identically) never corrupt speaker centroids, while verified
     * anchors resolve short, noisy, or uncertain ("[belirsiz]") utterances accurately.
     */

    const VALID_TAG_RE = /^([MFS])([1-5])$/;
    // Strong signals: explicit sport/league/match keywords (safe on title/channel).
    const SPORTS_STRONG_RE = /\b(nba|wnba|euroleague|fiba|basketball|basketbol|football|soccer|futbol|premier\s+league|champions\s+league|europa\s+league|la\s+liga|serie\s+a|bundesliga|ligue\s+1|s[uü]per\s+lig|fifa|uefa|nfl|nhl|mlb|ma[cç]\s+[oö]zeti|derbi)\b/i;
    // Secondary match terms: NEVER sufficient alone (prevents false positives like "red card" in a VFX/movie title).
    const SPORTS_SECONDARY_RE = /\b(playoffs?|halftime|touchdown|slam\s+dunk|three[\s-]pointer|buzzer\s+beater|penalty\s+shootout|free\s+kick|red\s+card|hat[\s-]trick|sma[cç]|faul|goller|goalkeeper|kaleci|rebound|ribaund|[uü][cç]l[uü]k|highlights?|match|ma[cç]|vs\.?)\b/gi;
    const MAX_ANCHOR_TAGS = 10;
    const MAX_EXEMPLARS_PER_TAG = 6;
    const PROMO_LINE_RE = /\b(subscribe|patreon|merch|sponsor|sponsored|promo|discount|coupon|instagram|twitter|tiktok|facebook|discord|follow\s+us|business\s+inquiries|music\s+by|affiliate|download\s+now|check\s+out\s+our|use\s+code|sign\s+up|newsletter|abone\s+ol|sponsorluk|reklam|indirim\s+kodu)\b/i;
    const TIMESTAMP_LINE_RE = /^\s*(?:\d{1,2}:)?\d{1,2}:\d{2}\b/;
    const URL_RE = /(?:https?:\/\/|www\.)\S+/gi;
    const HASHTAG_RE = /#[A-Za-z0-9_ÇĞIİÖŞÜçğıöşü]+/g;

    function dotNorm(a, b) {
        if (!a || !b || a.length !== b.length) return 0;
        let s = 0;
        for (let i = 0; i < a.length; i++) s += a[i] * b[i];
        return s;
    }

    function normalizeVec(vec) {
        if (!vec || vec.length === 0) return null;
        const out = new Float32Array(vec.length);
        let normSq = 0;
        for (let i = 0; i < vec.length; i++) {
            const v = Number(vec[i]) || 0;
            out[i] = v;
            normSq += v * v;
        }
        const inv = normSq > 1e-12 ? (1 / Math.sqrt(normSq)) : 0;
        if (inv > 0) {
            for (let i = 0; i < out.length; i++) out[i] *= inv;
        }
        return out;
    }

    /**
     * Strips URLs, chapter timestamps, hashtags, and sponsor boilerplate from a YouTube
     * description and returns a compact <=maxChars intro snippet (~75-90 tokens) containing
     * host/guest names and show format for Gemini speaker context.
     */
    function extractCompactVideoDescription(rawText, maxChars = 360) {
        if (!rawText) return '';
        const lines = String(rawText).replace(/\r\n/g, '\n').split('\n');
        const kept = [];
        for (let i = 0; i < lines.length; i++) {
            let line = lines[i]
                .replace(URL_RE, ' ')
                .replace(HASHTAG_RE, ' ')
                .replace(/\s+/g, ' ')
                .trim();
            if (!line || line.length < 4) continue;
            if (TIMESTAMP_LINE_RE.test(line)) continue;
            if (PROMO_LINE_RE.test(line)) continue;
            if (/^[\W_]+$/.test(line)) continue;
            kept.push(line);
            if (kept.join(' ').length >= maxChars + 60) break;
        }
        const joined = kept.join(' ').replace(/\s+/g, ' ').trim();
        if (joined.length <= maxChars) return joined;
        const cut = joined.slice(0, maxChars);
        const lastSpace = cut.lastIndexOf(' ');
        return (lastSpace > maxChars * 0.65 ? cut.slice(0, lastSpace) : cut).trim();
    }

    /**
     * Detects whether a video is specifically about a football/basketball/sports match
     * so background TV commentator SKIP tagging activates ONLY on sports match videos.
     * Uses two-tier matching (strong league/sport term OR multiple distinct sports terms)
     * so an accidental word like "red card" or "overtime" in a non-sports video never triggers it.
     */
    function isSportsMatchVideo(title, channelName, description) {
        const titleStr = String(title || '');
        const channelStr = String(channelName || '');
        const descStr = String(description || '').slice(0, 260);
        const header = `${titleStr} ${channelStr}`;
        if (SPORTS_STRONG_RE.test(header)) return true;

        const combined = `${header} ${descStr}`;
        const hasStrongInDesc = SPORTS_STRONG_RE.test(descStr);
        const secondaryMatches = new Set();
        SPORTS_SECONDARY_RE.lastIndex = 0;
        let m;
        while ((m = SPORTS_SECONDARY_RE.exec(combined)) !== null) {
            secondaryMatches.add(m[1].toLowerCase().replace(/\s+/g, ' '));
            if (secondaryMatches.size >= 3) break;
        }
        if (hasStrongInDesc && secondaryMatches.size >= 1) return true;

        // Without any explicit league/sport name, require >= 2 distinct match terms in title alone.
        const titleSecondary = new Set();
        SPORTS_SECONDARY_RE.lastIndex = 0;
        while ((m = SPORTS_SECONDARY_RE.exec(titleStr)) !== null) {
            const tok = m[1].toLowerCase().replace(/\s+/g, ' ');
            // Generic words like "vs", "highlights", "match" alone don't count as sport-specific
            if (tok === 'vs' || tok === 'vs.' || tok === 'highlights' || tok === 'highlight' || tok === 'match') continue;
            titleSecondary.add(tok);
        }
        return titleSecondary.size >= 2;
    }

    /**
     * Normalizes an optional AI speaker tag to M1..M5, F1..F5, S1..S5, or SKIP.
     * Uncertain/omitted tags ("?", "unknown", "belirsiz", "") return ''.
     */
    function normalizeAiSpeakerTag(raw) {
        if (raw === null || raw === undefined) return '';
        const clean = String(raw).trim().toUpperCase().replace(/^\[|\]$/g, '');
        if (!clean || clean === '?' || clean === 'UNKNOWN' || clean === 'BELIRSIZ' || clean === 'BELİRSİZ' || clean === 'NONE') {
            return '';
        }
        if (clean === 'SKIP' || clean === 'COMMENTATOR' || clean === 'ANNOUNCER') {
            return 'SKIP';
        }
        const m = VALID_TAG_RE.exec(clean);
        return m ? `${m[1]}${m[2]}` : '';
    }

    /**
     * Extracts gender hint from an AI tag ('M1' -> 'male', 'F1' -> 'female', 'S1'/'SKIP' -> null).
     */
    function parseTagGender(tag) {
        const norm = normalizeAiSpeakerTag(tag);
        if (!norm || norm === 'SKIP') return null;
        if (norm[0] === 'M') return 'male';
        if (norm[0] === 'F') return 'female';
        return null;
    }

    /**
     * Contamination-guarded acoustic memory keyed by LLM speaker tags.
     * Memory footprint: <= 10 tags * ~7 KB max (~15 KB typical), zero persistence overhead.
     */
    class AiSpeakerAnchorMemory {
        constructor() {
            this.reset();
        }

        reset() {
            /** @type {Map<string, Object>} */
            this.anchors = new Map();
            this.clusterGenderVotes = new Map(); // uid -> { male, female } (contamination-independent)
            this.videoGenderVotes = { male: 0, female: 0 };
            this.rosterHint = '';
            this.rosterCastGender = null; // 'male' | 'female' | 'mixed' | null
            this.observedUnits = new Set();
        }

        /**
         * Stores the video-level AI speaker roster (e.g. "M1=Host; M2=Matt Aitken") and derives
         * whether the identified cast is all-male, all-female, or mixed for early gender guidance.
         */
        setRosterHint(rosterStr) {
            const clean = String(rosterStr || '').trim().slice(0, 220);
            if (!clean) return;
            this.rosterHint = clean;
            const tags = clean.match(/\b[MFS][1-5]\b/gi) || [];
            let hasM = false;
            let hasF = false;
            for (let i = 0; i < tags.length; i++) {
                const c = tags[i][0].toUpperCase();
                if (c === 'M') hasM = true;
                else if (c === 'F') hasF = true;
            }
            if (hasM && !hasF) this.rosterCastGender = 'male';
            else if (hasF && !hasM) this.rosterCastGender = 'female';
            else if (hasM && hasF) this.rosterCastGender = 'mixed';
        }

        getOrCreateAnchor(tag) {
            let entry = this.anchors.get(tag);
            if (entry) return entry;
            if (this.anchors.size >= MAX_ANCHOR_TAGS) return null;
            entry = {
                tag,
                gender: parseTagGender(tag),
                centroid: null,
                exemplars: [],
                weight: 0,
                totalObs: 0,
                coherentHits: 0,
                incoherentHits: 0,
                verified: false,
                contaminated: false,
                clusterVotes: new Map(), // uid -> { weight, count, maxSim }
                lockedClusterUid: 0
            };
            this.anchors.set(tag, entry);
            return entry;
        }

        maxSimToAnchor(entry, normEmb) {
            if (!entry || !normEmb || !entry.centroid) return 0;
            let best = dotNorm(entry.centroid, normEmb);
            for (let i = 0; i < entry.exemplars.length; i++) {
                const s = dotNorm(entry.exemplars[i], normEmb);
                if (s > best) best = s;
            }
            return best;
        }

        /**
         * Feeds a clean acoustic WeSpeaker embedding tagged with an AI speaker hint.
         * Detects when an AI tag conflates multiple real speakers (contamination) and
         * locks pure tags to their matching acoustic speaker cluster UID.
         */
        observeAcoustic(rawTag, normEmb, framesT, matchedClusterUid = 0, matchSim = 0, unitIdx = -1) {
            const tag = normalizeAiSpeakerTag(rawTag);
            if (!tag || tag === 'SKIP' || !normEmb || framesT < 45) return null;
            if (unitIdx >= 0 && this.observedUnits.has(unitIdx)) return this.anchors.get(tag) || null;
            if (unitIdx >= 0) {
                this.observedUnits.add(unitIdx);
                if (this.observedUnits.size > 600) {
                    const first = this.observedUnits.values().next().value;
                    this.observedUnits.delete(first);
                }
            }

            const entry = this.getOrCreateAnchor(tag);
            if (!entry) return null;

            const emb = normalizeVec(normEmb);
            if (!emb) return entry;
            const w = Math.max(45, Number(framesT) || 60);
            entry.totalObs += 1;

            if (!entry.centroid) {
                entry.centroid = emb;
                entry.exemplars.push(emb);
                entry.weight = w;
                entry.coherentHits = 1;
            } else {
                const simToSelf = this.maxSimToAnchor(entry, emb);
                if (simToSelf >= 0.48) {
                    entry.coherentHits += 1;
                    if (!entry.contaminated) {
                        const lr = Math.min(0.22, w / (entry.weight + w));
                        const nextCen = new Float32Array(emb.length);
                        for (let d = 0; d < emb.length; d++) {
                            nextCen[d] = entry.centroid[d] * (1 - lr) + emb[d] * lr;
                        }
                        entry.centroid = normalizeVec(nextCen);
                        entry.weight += w;
                        if (entry.exemplars.length < MAX_EXEMPLARS_PER_TAG && simToSelf < 0.88) {
                            entry.exemplars.push(emb);
                        }
                    }
                } else if (simToSelf < 0.40) {
                    entry.incoherentHits += 1;
                    // Multiple incompatible real voices inside one AI tag (e.g., two hosts merged).
                    // Protect already well-established anchors (>=8 coherent hits) from a few stray LLM tags.
                    const isEstablished = entry.coherentHits >= 8;
                    const minIncoh = isEstablished ? 4 : 2;
                    const maxRatio = isEstablished ? 0.36 : 0.28;
                    if (entry.incoherentHits >= minIncoh && (entry.incoherentHits / entry.totalObs) >= maxRatio) {
                        entry.contaminated = true;
                        entry.verified = false;
                        entry.lockedClusterUid = 0;
                    }
                }
            }

            if (!entry.contaminated && entry.coherentHits >= 2) {
                entry.verified = true;
            }

            // Record video-wide & per-cluster direct gender votes even if a tag merges same-gender hosts
            if (entry.gender) {
                this.videoGenderVotes[entry.gender] += 1;
                if (matchedClusterUid > 0 && matchSim >= 0.30) {
                    const gv = this.clusterGenderVotes.get(matchedClusterUid) || { male: 0, female: 0 };
                    gv[entry.gender] += 1;
                    this.clusterGenderVotes.set(matchedClusterUid, gv);
                }
            }

            if (!entry.contaminated && matchedClusterUid > 0 && matchSim >= 0.46) {
                const prev = entry.clusterVotes.get(matchedClusterUid) || { weight: 0, count: 0, maxSim: 0 };
                prev.weight += w * Math.max(0.5, matchSim);
                prev.count += 1;
                if (matchSim > prev.maxSim) prev.maxSim = matchSim;
                entry.clusterVotes.set(matchedClusterUid, prev);
                this.recomputeLock(entry);
            }

            return entry;
        }

        recomputeLock(entry) {
            if (!entry || entry.contaminated) {
                if (entry) entry.lockedClusterUid = 0;
                return;
            }
            let totalW = 0;
            let bestUid = 0;
            let bestW = 0;
            let bestCount = 0;
            for (const [uid, st] of entry.clusterVotes.entries()) {
                totalW += st.weight;
                if (st.weight > bestW) {
                    bestW = st.weight;
                    bestUid = uid;
                    bestCount = st.count;
                }
            }
            const share = totalW > 0 ? (bestW / totalW) : 0;
            // Require at least 2 consistent observations before locking so a single early cue cannot misfire
            if (bestUid > 0 && bestCount >= 2 && share >= 0.72) {
                entry.lockedClusterUid = bestUid;
            } else {
                entry.lockedClusterUid = 0;
            }
        }

        /**
         * Associates any verified, un-locked AI anchor centroid with a confirmed acoustic cluster
         * when cosine similarity is clearly unambiguous (>= 0.56 with >= 0.08 margin).
         */
        bindConfirmedClusters(speakers) {
            if (!Array.isArray(speakers) || speakers.length === 0) return;
            for (const entry of this.anchors.values()) {
                if (!entry.verified || entry.contaminated || !entry.centroid) continue;
                let bestUid = 0;
                let bestSim = -1;
                let secondSim = -1;
                for (let i = 0; i < speakers.length; i++) {
                    const spk = speakers[i];
                    if (!spk || !spk.uid || !spk.centroid) continue;
                    const sim = dotNorm(entry.centroid, spk.centroid);
                    if (sim > bestSim) {
                        secondSim = bestSim;
                        bestSim = sim;
                        bestUid = spk.uid;
                    } else if (sim > secondSim) {
                        secondSim = sim;
                    }
                }
                if (bestUid > 0 && bestSim >= 0.56 && (speakers.length === 1 || (bestSim - secondSim) >= 0.08)) {
                    if (!entry.lockedClusterUid) {
                        entry.lockedClusterUid = bestUid;
                    }
                }
            }
        }

        /**
         * Returns a clean gender prior for a confirmed cluster UID from direct per-cluster
         * votes plus video-wide single-gender cast context (zero double-counting).
         */
        getSoftGenderPriorForCluster(clusterUid) {
            if (!clusterUid) return null;
            const direct = this.clusterGenderVotes.get(clusterUid) || { male: 0, female: 0 };
            const maleW = direct.male;
            const femaleW = direct.female;
            const total = maleW + femaleW;
            const vm = this.videoGenderVotes.male || 0;
            const vf = this.videoGenderVotes.female || 0;
            const allMaleCast = (vm >= 10 && vf === 0) || (this.rosterCastGender === 'male' && vf === 0);
            const allFemaleCast = (vf >= 10 && vm === 0) || (this.rosterCastGender === 'female' && vm === 0);

            if (total > 0) {
                if (maleW >= 2 && maleW >= femaleW * 2) {
                    return {
                        gender: 'male',
                        confidence: Math.min(1, maleW / 3),
                        castBoost: allMaleCast ? 0.18 : 0,
                        maleVotes: maleW,
                        femaleVotes: femaleW
                    };
                }
                if (femaleW >= 2 && femaleW >= maleW * 2) {
                    return {
                        gender: 'female',
                        confidence: Math.min(1, femaleW / 3),
                        castBoost: allFemaleCast ? 0.18 : 0,
                        maleVotes: maleW,
                        femaleVotes: femaleW
                    };
                }
            }
            // Fallback: if cast roster explicitly identifies single-gender video (e.g. M1=Host; M2=Matt Aitken)
            // and this cluster has no opposite-gender votes, provide a gentle soft prior to guard thin-voiced men
            if (allMaleCast && femaleW === 0) {
                return { gender: 'male', confidence: 0.65, castBoost: 0.14, maleVotes: maleW, femaleVotes: 0 };
            }
            if (allFemaleCast && maleW === 0) {
                return { gender: 'female', confidence: 0.65, castBoost: 0.14, maleVotes: 0, femaleVotes: femaleW };
            }
            return null;
        }

        /**
         * Formats a concise 1-line status summary for DevTools console & Copy Diagnostics.
         */
        getDebugSummary() {
            if (this.anchors.size === 0) return 'none';
            const parts = [];
            for (const [tag, a] of this.anchors.entries()) {
                const st = a.contaminated
                    ? 'contam'
                    : (a.lockedClusterUid ? `locked=u${a.lockedClusterUid}` : (a.verified ? 'verified' : 'learning'));
                parts.push(`${tag}(obs=${a.totalObs},${st})`);
            }
            return parts.join(', ');
        }

        /**
         * Hybrid Lexical-Acoustic resolver for Step 3 of LookaheadSpeakerClusterer.
         *
         * @param {string} rawAiTag - Optional AI tag ('M1'..'S5') or '' when uncertain
         * @param {Array<Object>} speakers - Confirmed acoustic clusters
         * @param {Float32Array|null} normEmb - L2-normalized cue embedding (if available)
         * @param {Object} opts - { dur, isClean, forcedGender, scoreSpeakerFn }
         * @returns {{ cluster: Object|null, sim: number, usedAiHint: boolean, reason: string }}
         */
        resolveClusterAssignment(rawAiTag, speakers, normEmb, opts = {}) {
            if (!Array.isArray(speakers) || speakers.length === 0) {
                return { cluster: null, sim: 0, usedAiHint: false, reason: 'no-speakers' };
            }
            const aiTag = normalizeAiSpeakerTag(rawAiTag);
            const dur = Number(opts.dur) || 0;
            const isClean = opts.isClean !== false;
            const forcedGender = opts.forcedGender || null;
            const scoreSpeakerFn = typeof opts.scoreSpeakerFn === 'function'
                ? opts.scoreSpeakerFn
                : ((spk, emb) => (spk && spk.centroid && emb ? dotNorm(spk.centroid, emb) : 0));

            const eligible = forcedGender
                ? speakers.filter((s) => s && s.gender === forcedGender)
                : speakers;
            const pool = eligible.length > 0 ? eligible : speakers;

            // Case A: No usable acoustic embedding (micro-clip / heavy SFX) -> use verified locked AI tag!
            if (!normEmb) {
                if (aiTag) {
                    const entry = this.anchors.get(aiTag);
                    if (entry && entry.verified && !entry.contaminated && entry.lockedClusterUid > 0) {
                        const locked = pool.find((s) => s.uid === entry.lockedClusterUid);
                        if (locked) {
                            return { cluster: locked, sim: 0, usedAiHint: true, reason: 'ai-locked-no-emb' };
                        }
                    }
                }
                return { cluster: null, sim: 0, usedAiHint: false, reason: 'no-emb' };
            }

            // Compute raw acoustic similarities across all eligible confirmed speakers
            const scored = pool.map((spk) => ({
                spk,
                sim: scoreSpeakerFn(spk, normEmb)
            }));
            scored.sort((a, b) => b.sim - a.sim);
            const best = scored[0];
            const secondSim = scored.length > 1 ? scored[1].sim : -1;

            // Rule 1: Crystal-clear clean acoustic match -> acoustic always wins (never overruled by LLM)
            if (isClean && dur >= 0.85 && best.sim >= 0.64 && (best.sim - secondSim) >= 0.10) {
                return { cluster: best.spk, sim: best.sim, usedAiHint: false, reason: 'acoustic-clear' };
            }

            // Rule 2: Gray-zone / noisy / short clip WITH a valid AI tag -> verified anchor bonus
            if (aiTag) {
                const entry = this.anchors.get(aiTag);
                if (entry && entry.verified && !entry.contaminated) {
                    let targetUid = entry.lockedClusterUid;
                    if (!targetUid && entry.centroid) {
                        let bestCenSim = 0;
                        for (let i = 0; i < pool.length; i++) {
                            const cs = dotNorm(entry.centroid, pool[i].centroid);
                            if (cs > bestCenSim && cs >= 0.54) {
                                bestCenSim = cs;
                                targetUid = pool[i].uid;
                            }
                        }
                    }
                    if (targetUid > 0) {
                        const bonus = (!isClean || dur < 1.0) ? 0.16 : 0.12;
                        let winner = best;
                        let winnerScore = best.sim;
                        for (let i = 0; i < scored.length; i++) {
                            const item = scored[i];
                            // Guard: do not force an AI tag onto a clean, long monologue whose voice clearly mismatches
                            const canApplyBonus = item.spk.uid === targetUid
                                && !(isClean && dur >= 1.8 && item.sim < 0.16);
                            const total = item.sim + (canApplyBonus ? bonus : 0);
                            if (total > winnerScore) {
                                winnerScore = total;
                                winner = item;
                            }
                        }
                        const flipped = winner.spk.uid !== best.spk.uid;
                        return {
                            cluster: winner.spk,
                            sim: winner.sim,
                            usedAiHint: flipped || winner.spk.uid === targetUid,
                            reason: flipped ? 'ai-anchor-tiebreak' : 'ai-anchor-confirmed'
                        };
                    }
                } else if (entry && entry.contaminated && entry.gender && !forcedGender && best.sim < 0.35) {
                    // Contaminated tag (e.g. merged hosts) never pulls clusters; only soft gender tie-break on weak audio
                    const sameGen = scored.find((s) => s.spk.gender === entry.gender && (best.sim - s.sim) <= 0.05);
                    if (sameGen && sameGen.spk.uid !== best.spk.uid) {
                        return { cluster: sameGen.spk, sim: sameGen.sim, usedAiHint: true, reason: 'ai-gender-soft' };
                    }
                }
            }

            // Rule 3: Uncertain/omitted AI tag ("[belirsiz]") -> query accumulated verified anchor memory
            if (!aiTag && this.anchors.size > 0) {
                const anchorBestByUid = new Map();
                for (const entry of this.anchors.values()) {
                    if (!entry.verified || entry.contaminated || !entry.lockedClusterUid || !entry.centroid) continue;
                    const aSim = this.maxSimToAnchor(entry, normEmb);
                    const prev = anchorBestByUid.get(entry.lockedClusterUid) || -1;
                    if (aSim > prev) anchorBestByUid.set(entry.lockedClusterUid, aSim);
                }
                if (anchorBestByUid.size > 0) {
                    let winner = best;
                    let winnerScore = best.sim;
                    for (let i = 0; i < scored.length; i++) {
                        const item = scored[i];
                        const aSim = anchorBestByUid.get(item.spk.uid);
                        const blended = (aSim !== undefined && aSim > item.sim)
                            ? (0.55 * item.sim + 0.45 * aSim)
                            : item.sim;
                        if (blended > winnerScore) {
                            winnerScore = blended;
                            winner = item;
                        }
                    }
                    const flipped = winner.spk.uid !== best.spk.uid;
                    return {
                        cluster: winner.spk,
                        sim: winner.sim,
                        usedAiHint: flipped,
                        reason: flipped ? 'memory-anchor-match' : 'acoustic-default'
                    };
                }
            }

            return { cluster: best.spk, sim: best.sim, usedAiHint: false, reason: 'acoustic-default' };
        }
    }

    const api = {
        VALID_TAG_RE,
        MAX_ANCHOR_TAGS,
        extractCompactVideoDescription,
        isSportsMatchVideo,
        normalizeAiSpeakerTag,
        parseTagGender,
        AiSpeakerAnchorMemory
    };

    root.FixYtSubAiSpeakerHints = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : self);
