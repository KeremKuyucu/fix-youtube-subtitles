(function () {
    'use strict';

    const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
    const AUDIO_ALIGN_GEMINI_MODEL = 'gemini-3.8-flash';
    const SECONDARY_AUDIO_ALIGN_GEMINI_MODEL = 'gemini-3.5-flash';
    const HYDROGEN_GEMINI_MODEL = 'gemini-4-hydrogen';
    const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
    const USAGE_STORAGE_KEY = 'fysGeminiUsage';
    const MAX_BACKUP_KEYS = 5;

    // Safe client-side guard defaults matching Gemini 3.5 Flash Lite (15 RPM / 500 RPD)
    const RPM_SAFE_LIMIT = 14;
    const RPM_WINDOW_MS = 61000;
    const RPD_SOFT_LIMIT = 500;
    const MAX_RETRY_DELAY_MS = 65000;

    // Per-model rate-limit profiles (Google AI Studio free-tier limits with safe client margin)
    const MODEL_QUOTA_PROFILES = {
        [DEFAULT_GEMINI_MODEL]: {
            id: DEFAULT_GEMINI_MODEL,
            rpmLimit: 14,
            tpmLimit: 0,
            rpdLimit: 500,
            balancedRotation: false
        },
        [AUDIO_ALIGN_GEMINI_MODEL]: {
            id: AUDIO_ALIGN_GEMINI_MODEL,
            rpmLimit: 10,
            tpmLimit: 240000,
            rpdLimit: 250,
            balancedRotation: true
        },
        [SECONDARY_AUDIO_ALIGN_GEMINI_MODEL]: {
            id: SECONDARY_AUDIO_ALIGN_GEMINI_MODEL,
            rpmLimit: 10,
            tpmLimit: 240000,
            rpdLimit: 250,
            balancedRotation: true
        },
        [HYDROGEN_GEMINI_MODEL]: {
            id: HYDROGEN_GEMINI_MODEL,
            rpmLimit: 5,
            tpmLimit: 240000, // 250K TPM ceiling with 10K headroom
            rpdLimit: 20,
            balancedRotation: true
        }
    };

    function normalizeGeminiModelId(raw) {
        const s = String(raw || '').trim().toLowerCase();
        if (s === HYDROGEN_GEMINI_MODEL || s === 'hydrogen' || s === 'gemini-4') {
            return HYDROGEN_GEMINI_MODEL;
        }
        return DEFAULT_GEMINI_MODEL;
    }

    function normalizeAudioAlignModelId(raw) {
        const s = String(raw || '').trim().toLowerCase();
        if (s === HYDROGEN_GEMINI_MODEL || s === 'hydrogen' || s === 'gemini-4') {
            return HYDROGEN_GEMINI_MODEL;
        }
        if (s === DEFAULT_GEMINI_MODEL) {
            return DEFAULT_GEMINI_MODEL;
        }
        if (s === SECONDARY_AUDIO_ALIGN_GEMINI_MODEL) {
            return SECONDARY_AUDIO_ALIGN_GEMINI_MODEL;
        }
        return AUDIO_ALIGN_GEMINI_MODEL;
    }

    function getModelQuotaProfile(model) {
        const raw = String(model || '').trim().toLowerCase();
        if (raw === AUDIO_ALIGN_GEMINI_MODEL || raw === SECONDARY_AUDIO_ALIGN_GEMINI_MODEL) {
            return MODEL_QUOTA_PROFILES[raw];
        }
        const id = normalizeGeminiModelId(model);
        return MODEL_QUOTA_PROFILES[id] || MODEL_QUOTA_PROFILES[DEFAULT_GEMINI_MODEL];
    }

    /**
     * Formats only the last 8 characters of an API key for non-sensitive request logs.
     */
    function formatApiKeyTail(apiKey) {
        const s = String(apiKey || '').trim();
        if (!s || s === '__default__') return '(yok)';
        return `...${s.length <= 8 ? s : s.slice(-8)}`;
    }

    let usageLoaded = false;
    let usageStore = { version: 2, byKey: {} };
    let slotMutex = Promise.resolve();

    const hasBrowserApi = typeof globalThis.browser !== 'undefined' && Boolean(globalThis.browser && globalThis.browser.runtime);
    const rawExtApi = hasBrowserApi
        ? globalThis.browser
        : (typeof globalThis.chrome !== 'undefined' ? globalThis.chrome : null);
    const hasExtStorage = Boolean(rawExtApi && rawExtApi.storage && rawExtApi.storage.local);

    function extStorageGet(defaults) {
        if (!hasExtStorage) return Promise.resolve({ ...defaults });
        if (hasBrowserApi) {
            return globalThis.browser.storage.local.get(defaults).catch(() => ({ ...defaults }));
        }
        return new Promise((resolve) => {
            try {
                globalThis.chrome.storage.local.get(defaults, (res) => {
                    if (globalThis.chrome.runtime && globalThis.chrome.runtime.lastError) {
                        resolve({ ...defaults });
                        return;
                    }
                    resolve(res || {});
                });
            } catch (e) {
                resolve({ ...defaults });
            }
        });
    }

    function extStorageSet(patch) {
        if (!hasExtStorage) return;
        try {
            if (hasBrowserApi) {
                globalThis.browser.storage.local.set(patch).catch(() => { });
            } else {
                globalThis.chrome.storage.local.set(patch, () => {
                    void (globalThis.chrome.runtime && globalThis.chrome.runtime.lastError);
                });
            }
        } catch (e) { }
    }

    /**
     * Persists a storage patch and awaits completion before risky offscreen GPU/WASM work,
     * falling back after a short safety race if a mock/non-callback environment is used.
     */
    async function extStorageSetAsync(patch) {
        if (!hasExtStorage) return;
        if (hasBrowserApi) {
            await globalThis.browser.storage.local.set(patch).catch(() => { });
            return;
        }
        await new Promise((resolve) => {
            let settled = false;
            const finish = () => {
                if (settled) return;
                settled = true;
                resolve();
            };
            const guardTimer = setTimeout(finish, 40);
            if (guardTimer && typeof guardTimer.unref === 'function') guardTimer.unref();
            try {
                const maybePromise = globalThis.chrome.storage.local.set(patch, () => {
                    void (globalThis.chrome.runtime && globalThis.chrome.runtime.lastError);
                    clearTimeout(guardTimer);
                    finish();
                });
                if (maybePromise && typeof maybePromise.then === 'function') {
                    maybePromise.then(() => {
                        clearTimeout(guardTimer);
                        finish();
                    }).catch(() => {
                        clearTimeout(guardTimer);
                        finish();
                    });
                }
            } catch (_e) {
                clearTimeout(guardTimer);
                finish();
            }
        });
    }

    /**
     * Computes Google AI Studio quota day key (UTC-8 fixed offset as shown in AI Studio usage charts).
     */
    function getQuotaDayKey(nowMs = Date.now()) {
        const shifted = new Date(nowMs - 8 * 3600 * 1000);
        const y = shifted.getUTCFullYear();
        const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
        const d = String(shifted.getUTCDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }

    /**
     * Produces a deterministic non-reversible fingerprint so usage buckets are tracked
     * independently per key without duplicating raw API secrets inside usage storage.
     */
    function getKeyFingerprint(apiKey) {
        const s = String(apiKey || '').trim();
        if (!s || s === '__default__') return '__default__';
        let h1 = 0x811c9dc5;
        let h2 = 0x01000193;
        for (let i = 0; i < s.length; i++) {
            const c = s.charCodeAt(i);
            h1 ^= c;
            h1 = Math.imul(h1, 0x01000193) >>> 0;
            h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
        }
        return `k_${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}_${s.length}`;
    }

    /**
     * Deduplicates and caps the ordered key pool: [primaryKey, ...upTo5BackupKeys].
     */
    function normalizeKeyPool(primaryKey, backupKeys) {
        const out = [];
        const seen = new Set();
        const pushUnique = (val) => {
            const k = String(val || '').trim();
            if (!k || seen.has(k)) return;
            seen.add(k);
            out.push(k);
        };
        if (Array.isArray(primaryKey)) {
            for (const item of primaryKey) {
                if (out.length >= 1 + MAX_BACKUP_KEYS) break;
                pushUnique(item);
            }
            return out;
        }
        pushUnique(primaryKey);
        if (Array.isArray(backupKeys)) {
            for (const item of backupKeys) {
                if (out.length >= 1 + MAX_BACKUP_KEYS) break;
                pushUnique(item);
            }
        }
        return out;
    }

    function getBucketKey(apiKey, model = DEFAULT_GEMINI_MODEL) {
        const fp = getKeyFingerprint(apiKey);
        const normModel = getModelQuotaProfile(model).id;
        // Keep legacy key fingerprint unmodified for default model backward-compatibility
        return normModel === DEFAULT_GEMINI_MODEL ? fp : `${fp}__${normModel}`;
    }

    function getRpdLimitFromBucketKey(bucketKey) {
        if (typeof bucketKey !== 'string') return RPD_SOFT_LIMIT;
        for (const mdl of [HYDROGEN_GEMINI_MODEL, AUDIO_ALIGN_GEMINI_MODEL, SECONDARY_AUDIO_ALIGN_GEMINI_MODEL]) {
            if (bucketKey.endsWith(`__${mdl}`)) {
                return MODEL_QUOTA_PROFILES[mdl].rpdLimit;
            }
        }
        return RPD_SOFT_LIMIT;
    }

    function normalizeBucket(raw, nowMs = Date.now(), rpdLimit = RPD_SOFT_LIMIT) {
        const today = getQuotaDayKey(nowMs);
        const src = raw && typeof raw === 'object' ? raw : {};
        const cutoff = nowMs - RPM_WINDOW_MS;
        const recent = Array.isArray(src.recentTimestamps)
            ? src.recentTimestamps.filter(ts => typeof ts === 'number' && ts > cutoff && ts <= nowMs + 5000).sort((a, b) => a - b)
            : [];
        const recentTokens = Array.isArray(src.recentTokens)
            ? src.recentTokens
                .filter(entry => entry && typeof entry.ts === 'number' && entry.ts > cutoff && entry.ts <= nowMs + 5000 && typeof entry.tokens === 'number' && entry.tokens > 0)
                .sort((a, b) => a.ts - b.ts)
            : [];
        const sameDay = src.dayKey === today;
        const dayCount = sameDay && typeof src.dayCount === 'number' && src.dayCount >= 0 ? src.dayCount : 0;
        const dailyExhausted = sameDay ? Boolean(src.dailyExhausted || dayCount >= rpdLimit) : false;
        const cooldownUntil = typeof src.cooldownUntil === 'number' && src.cooldownUntil > nowMs ? src.cooldownUntil : 0;
        return { recentTimestamps: recent, recentTokens, dayKey: today, dayCount, dailyExhausted, cooldownUntil };
    }

    function normalizeUsageStore(raw, nowMs = Date.now()) {
        const today = getQuotaDayKey(nowMs);
        const byKey = {};
        if (raw && typeof raw === 'object' && raw.version === 2 && raw.byKey && typeof raw.byKey === 'object') {
            for (const [fp, bucket] of Object.entries(raw.byKey)) {
                const norm = normalizeBucket(bucket, nowMs, getRpdLimitFromBucketKey(fp));
                // Keep active buckets for today or active cooldowns; drop stale unused buckets
                if (norm.recentTimestamps.length > 0 || norm.recentTokens.length > 0 || norm.dayCount > 0 || norm.dailyExhausted || norm.cooldownUntil > nowMs) {
                    byKey[fp] = norm;
                }
            }
        } else if (raw && typeof raw === 'object' && Array.isArray(raw.recentTimestamps)) {
            // Migrate legacy single-bucket state under __default__ cleanly
            const norm = normalizeBucket(raw, nowMs, RPD_SOFT_LIMIT);
            if (norm.dayKey === today && (norm.recentTimestamps.length > 0 || norm.dayCount > 0 || norm.cooldownUntil > nowMs)) {
                byKey.__default__ = norm;
            }
        }
        return { version: 2, byKey };
    }

    function getBucketForKey(apiKey, nowMs = Date.now(), model = DEFAULT_GEMINI_MODEL) {
        const bKey = getBucketKey(apiKey, model);
        const rpdLimit = getModelQuotaProfile(model).rpdLimit;
        const existing = usageStore.byKey[bKey];
        const norm = normalizeBucket(existing, nowMs, rpdLimit);
        usageStore.byKey[bKey] = norm;
        return norm;
    }

    let usagePersistTimer = null;

    function loadUsageState() {
        if (usageLoaded) {
            return Promise.resolve(usageStore);
        }
        if (!hasExtStorage) {
            usageLoaded = true;
            usageStore = normalizeUsageStore(usageStore);
            return Promise.resolve(usageStore);
        }
        return extStorageGet({ [USAGE_STORAGE_KEY]: null }).then((res) => {
            usageLoaded = true;
            usageStore = normalizeUsageStore(res && res[USAGE_STORAGE_KEY]);
            return usageStore;
        });
    }

    function persistUsageState(immediate = false) {
        if (!hasExtStorage) return;
        const flush = () => {
            usagePersistTimer = null;
            usageStore = normalizeUsageStore(usageStore);
            extStorageSet({ [USAGE_STORAGE_KEY]: usageStore });
        };
        if (immediate || typeof setTimeout !== 'function') {
            if (usagePersistTimer) {
                clearTimeout(usagePersistTimer);
                usagePersistTimer = null;
            }
            flush();
            return;
        }
        if (usagePersistTimer) return;
        usagePersistTimer = setTimeout(flush, 350);
        if (usagePersistTimer && typeof usagePersistTimer.unref === 'function') {
            usagePersistTimer.unref();
        }
    }

    function getKeyUsageSnapshot(apiKey, nowMs = Date.now(), model = DEFAULT_GEMINI_MODEL) {
        const profile = getModelQuotaProfile(model);
        const bucket = getBucketForKey(apiKey, nowMs, profile.id);
        let waitMs = 0;
        if (bucket.cooldownUntil > nowMs) {
            waitMs = Math.max(waitMs, bucket.cooldownUntil - nowMs);
        }
        if (bucket.recentTimestamps.length >= profile.rpmLimit) {
            const oldest = bucket.recentTimestamps[0];
            waitMs = Math.max(waitMs, (oldest + RPM_WINDOW_MS) - nowMs);
        }
        const tpmUsed = bucket.recentTokens.reduce((acc, item) => acc + item.tokens, 0);
        if (profile.tpmLimit > 0 && tpmUsed >= profile.tpmLimit && bucket.recentTokens.length > 0) {
            const oldestTok = bucket.recentTokens[0];
            waitMs = Math.max(waitMs, (oldestTok.ts + RPM_WINDOW_MS) - nowMs);
        }
        const dailyExhausted = Boolean(bucket.dailyExhausted || bucket.dayCount >= profile.rpdLimit);
        const clampedWait = Math.max(0, Math.ceil(waitMs));
        return {
            rpmUsed: bucket.recentTimestamps.length,
            rpmLimit: profile.rpmLimit,
            tpmUsed,
            tpmLimit: profile.tpmLimit,
            rpdUsed: bucket.dayCount,
            rpdLimit: profile.rpdLimit,
            waitMs: dailyExhausted ? 0 : clampedWait,
            resetInSec: dailyExhausted ? 0 : Math.max(0, Math.ceil(clampedWait / 1000)),
            dailyExhausted,
            status: dailyExhausted ? 'daily_full' : (clampedWait > 0 ? 'cooldown' : 'ready')
        };
    }

    /**
     * Computes aggregate pool usage across [primary, ...backups] for the target model.
     * If ANY key in the pool still has free slots, waitMs/resetInSec is 0.
     * Otherwise reports the minimum waitMs until the soonest key resets.
     */
    function getPoolUsageSnapshot(keys, nowMs = Date.now(), model = DEFAULT_GEMINI_MODEL) {
        const profile = getModelQuotaProfile(model);
        const pool = Array.isArray(keys) && keys.length > 0 ? normalizeKeyPool(keys) : ['__default__'];
        const perKey = pool.map(k => getKeyUsageSnapshot(k, nowMs, profile.id));
        const rpmUsed = perKey.reduce((acc, s) => acc + s.rpmUsed, 0);
        const tpmUsed = perKey.reduce((acc, s) => acc + (s.tpmUsed || 0), 0);
        const rpdUsed = perKey.reduce((acc, s) => acc + s.rpdUsed, 0);
        const rpmLimit = profile.rpmLimit * perKey.length;
        const tpmLimit = profile.tpmLimit > 0 ? profile.tpmLimit * perKey.length : 0;
        const rpdLimit = profile.rpdLimit * perKey.length;
        const readyIdx = perKey.findIndex(s => s.status === 'ready');
        const readyKeys = perKey.filter(s => s.status === 'ready').length;
        const allDailyExhausted = perKey.length > 0 && perKey.every(s => s.dailyExhausted);

        let waitMs = 0;
        if (readyIdx === -1 && !allDailyExhausted) {
            const nonExhaustedWaits = perKey.filter(s => !s.dailyExhausted && s.waitMs > 0).map(s => s.waitMs);
            waitMs = nonExhaustedWaits.length > 0 ? Math.min(...nonExhaustedWaits) : 0;
        }

        return {
            model: profile.id,
            rpmUsed,
            rpmLimit,
            tpmUsed,
            tpmLimit,
            rpdUsed,
            rpdLimit,
            waitMs,
            resetInSec: Math.max(0, Math.ceil(waitMs / 1000)),
            dailyExhausted: allDailyExhausted,
            totalKeys: perKey.length,
            readyKeys,
            activeKeyIndex: readyIdx,
            perKey: perKey.map(s => ({
                status: s.status,
                rpmUsed: s.rpmUsed,
                tpmUsed: s.tpmUsed,
                rpdUsed: s.rpdUsed,
                resetInSec: s.resetInSec,
                dailyExhausted: s.dailyExhausted
            }))
        };
    }

    /**
     * Backward-compatible snapshot helper (supports single key string, key array, or default bucket).
     */
    function getUsageSnapshot(keyOrKeys, nowMs = Date.now(), model = DEFAULT_GEMINI_MODEL) {
        if (typeof keyOrKeys === 'number') {
            return getKeyUsageSnapshot('__default__', keyOrKeys, model);
        }
        if (Array.isArray(keyOrKeys)) {
            return getPoolUsageSnapshot(keyOrKeys, nowMs, model);
        }
        return getKeyUsageSnapshot(keyOrKeys || '__default__', nowMs, model);
    }

    /**
     * Atomically selects the best ready key in `keys` for `model` and reserves one slot
     * inside its 61s sliding window. Tight-quota models (e.g. Gemini 4 Hydrogen: 5 RPM / 250K TPM / 20 RPD)
     * spread requests evenly across ready keys (least rpmUsed/rpdUsed/tpmUsed first) so no single key bottlenecks.
     */
    function reserveRequestSlotForPool(keys, options = {}) {
        const pool = normalizeKeyPool(keys);
        const effectivePool = pool.length > 0 ? pool : ['__default__'];
        const countAgainstQuota = options.countAgainstQuota !== false;
        const excludeSet = options.excludeKeys instanceof Set ? options.excludeKeys : new Set();
        const profile = getModelQuotaProfile(options.model);
        const estTokens = Math.max(0, Math.round(Number(options.estimatedTokens) || 0));

        const job = async () => {
            await loadUsageState();
            const nowMs = Date.now();
            const eligible = [];
            const readyCandidates = [];

            for (let i = 0; i < effectivePool.length; i++) {
                const k = effectivePool[i];
                if (excludeSet.has(k)) continue;
                const snap = getKeyUsageSnapshot(k, nowMs, profile.id);
                const candidate = { apiKey: k, keyIndex: i, snap };
                eligible.push(candidate);
                const fitsEstimatedTpm = profile.tpmLimit <= 0 || estTokens <= 0 || snap.tpmUsed === 0 || (snap.tpmUsed + estTokens) <= profile.tpmLimit;
                if (!snap.dailyExhausted && snap.waitMs === 0 && fitsEstimatedTpm) {
                    readyCandidates.push(candidate);
                    if (!profile.balancedRotation) {
                        break;
                    }
                }
            }

            if (readyCandidates.length > 0) {
                if (profile.balancedRotation && readyCandidates.length > 1) {
                    readyCandidates.sort((a, b) => (
                        (a.snap.rpmUsed - b.snap.rpmUsed)
                        || (a.snap.rpdUsed - b.snap.rpdUsed)
                        || (a.snap.tpmUsed - b.snap.tpmUsed)
                        || (a.keyIndex - b.keyIndex)
                    ));
                }
                const picked = readyCandidates[0];
                let tokenEntryRef = null;
                if (countAgainstQuota) {
                    const bucket = getBucketForKey(picked.apiKey, nowMs, profile.id);
                    bucket.recentTimestamps.push(nowMs);
                    bucket.dayCount += 1;
                    if (profile.tpmLimit > 0 && estTokens > 0) {
                        tokenEntryRef = { ts: nowMs, tokens: estTokens };
                        bucket.recentTokens.push(tokenEntryRef);
                    }
                    persistUsageState();
                }
                return {
                    allowed: true,
                    apiKey: picked.apiKey,
                    keyIndex: picked.keyIndex,
                    tokenEntryTs: tokenEntryRef ? tokenEntryRef.ts : 0,
                    usage: getPoolUsageSnapshot(effectivePool, nowMs, profile.id)
                };
            }

            const poolSnap = getPoolUsageSnapshot(effectivePool, nowMs, profile.id);
            if (eligible.length === 0) {
                return { allowed: false, code: 'no_more_keys', waitMs: poolSnap.waitMs, usage: poolSnap };
            }

            const allEligibleDaily = eligible.every(e => e.snap.dailyExhausted);
            if (allEligibleDaily) {
                return { allowed: false, code: 'daily_limit', waitMs: 0, usage: poolSnap };
            }

            const waits = eligible.filter(e => !e.snap.dailyExhausted && e.snap.waitMs > 0).map(e => e.snap.waitMs);
            const tpmWaits = [];
            if (waits.length === 0 && profile.tpmLimit > 0) {
                for (const e of eligible) {
                    if (e.snap.dailyExhausted) continue;
                    const b = getBucketForKey(e.apiKey, nowMs, profile.id);
                    if (b.recentTokens.length > 0) {
                        tpmWaits.push(Math.max(1000, (b.recentTokens[0].ts + RPM_WINDOW_MS) - nowMs));
                    }
                }
            }
            const minWaitMs = waits.length > 0
                ? Math.min(...waits)
                : (tpmWaits.length > 0 ? Math.min(...tpmWaits) : Math.max(2000, poolSnap.waitMs));
            return { allowed: false, code: 'rate_wait', waitMs: minWaitMs, usage: poolSnap };
        };

        const chained = slotMutex.then(job, job);
        slotMutex = chained.then(() => { }, () => { });
        return chained;
    }

    /**
     * Backward-compatible single-key slot reservation helper.
     */
    function reserveRequestSlot(options = {}) {
        const key = options.apiKey || '__default__';
        return reserveRequestSlotForPool([key], options);
    }

    function recordActualTokenUsage(apiKey, model, entryTs, totalTokens) {
        const profile = getModelQuotaProfile(model);
        const safeTokens = Math.round(Number(totalTokens) || 0);
        if (profile.tpmLimit <= 0 || safeTokens <= 0) return;
        const nowMs = Date.now();
        const bucket = getBucketForKey(apiKey, nowMs, profile.id);
        const target = entryTs > 0
            ? bucket.recentTokens.find(item => item.ts === entryTs)
            : null;
        if (target) {
            target.tokens = safeTokens;
        } else {
            bucket.recentTokens.push({ ts: nowMs, tokens: safeTokens });
        }
        persistUsageState();
    }

    function parseRetryDelayMs(rawBody, retryAfterHeader) {
        if (retryAfterHeader) {
            const num = Number(retryAfterHeader);
            if (Number.isFinite(num) && num > 0) {
                return Math.min(MAX_RETRY_DELAY_MS, Math.ceil(num * 1000) + 500);
            }
            const asDate = Date.parse(retryAfterHeader);
            if (Number.isFinite(asDate) && asDate > Date.now()) {
                return Math.min(MAX_RETRY_DELAY_MS, (asDate - Date.now()) + 500);
            }
        }
        try {
            const parsed = JSON.parse(rawBody || '{}');
            const details = parsed && parsed.error && parsed.error.details;
            if (Array.isArray(details)) {
                for (const d of details) {
                    if (d && typeof d.retryDelay === 'string') {
                        const m = d.retryDelay.match(/([\d.]+)\s*s/i);
                        if (m) return Math.min(MAX_RETRY_DELAY_MS, Math.ceil(parseFloat(m[1]) * 1000) + 800);
                    }
                }
            }
            const msg = (parsed && parsed.error && parsed.error.message) || '';
            const m = msg.match(/retry\s+in\s+([\d.]+)\s*s/i);
            if (m) return Math.min(MAX_RETRY_DELAY_MS, Math.ceil(parseFloat(m[1]) * 1000) + 800);
        } catch (e) { }
        return 15000;
    }

    function applyServerCooldown(delayMs, apiKey = '__default__', model = DEFAULT_GEMINI_MODEL) {
        const nowMs = Date.now();
        const bucket = getBucketForKey(apiKey, nowMs, model);
        bucket.cooldownUntil = Math.max(bucket.cooldownUntil, nowMs + delayMs);
        persistUsageState();
    }

    function markKeyDailyExhausted(apiKey = '__default__', model = DEFAULT_GEMINI_MODEL) {
        const nowMs = Date.now();
        const rpdLimit = getModelQuotaProfile(model).rpdLimit;
        const bucket = getBucketForKey(apiKey, nowMs, model);
        bucket.dailyExhausted = true;
        bucket.dayCount = Math.max(bucket.dayCount, rpdLimit);
        persistUsageState(true);
    }

    function classifyGeminiError(status, rawBody, retryAfterHeader) {
        let message = '';
        try {
            const parsed = JSON.parse(rawBody || '{}');
            message = (parsed && parsed.error && parsed.error.message) || '';
        } catch (e) {
            message = String(rawBody || '').slice(0, 180);
        }

        if (status === 429) {
            const isDaily = /per\s*day|daily|rpd/i.test(message);
            const retryAfterMs = parseRetryDelayMs(rawBody, retryAfterHeader);
            return {
                code: isDaily ? 'daily_limit' : 'rate_limit',
                status,
                retryAfterMs,
                message: message || 'Rate limit exceeded'
            };
        }
        if (status === 401 || status === 403 || (status === 400 && /api key|key not valid|permission/i.test(message))) {
            return { code: 'invalid_key', status, message: message || 'Invalid API key' };
        }
        if (status === 404) {
            return { code: 'model_error', status, message: message || 'Model unavailable' };
        }
        if (status >= 500) {
            return { code: 'server_error', status, message: message || `Server error (${status})` };
        }
        return { code: 'api_error', status, message: message || `HTTP ${status}` };
    }

    function extractTextFromResponse(data) {
        const parts = data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts;
        if (!Array.isArray(parts)) return '';
        // Thinking models (e.g. gemini-4-hydrogen) may emit thought parts alongside JSON output
        const nonThought = parts.filter(p => p && !p.thought && typeof p.text === 'string');
        const chosen = nonThought.length > 0 ? nonThought : parts;
        return chosen.map(p => (p && typeof p.text === 'string' ? p.text : '')).join('');
    }

    function parseTranslationArray(rawText) {
        const cleaned = String(rawText || '')
            .trim()
            .replace(/^```(?:json)?\s*/i, '')
            .replace(/\s*```$/i, '')
            .trim();
        if (!cleaned) return null;

        const unwrap = (val) => {
            if (Array.isArray(val)) return val;
            if (val && typeof val === 'object') {
                // Tolerate wrapper objects like {"roster":"...","translations":[...]}
                const rosterVal = typeof val.roster === 'string'
                    ? val.roster
                    : (typeof val.speakerRoster === 'string' ? val.speakerRoster : '');
                for (const v of Object.values(val)) {
                    if (Array.isArray(v)) {
                        if (rosterVal) {
                            return [{ id: -1, t: rosterVal }, ...v];
                        }
                        return v;
                    }
                }
            }
            return null;
        };

        try {
            return unwrap(JSON.parse(cleaned));
        } catch (e) {
            const start = cleaned.indexOf('[');
            const end = cleaned.lastIndexOf(']');
            if (start !== -1 && end > start) {
                try {
                    return unwrap(JSON.parse(cleaned.slice(start, end + 1)));
                } catch (e2) { }
            }
            // Rescue complete leading JSON objects if MAX_TOKENS truncated a long array mid-entry
            if (start !== -1) {
                let inStr = false;
                let esc = false;
                let depth = 0;
                let lastObjEnd = -1;
                for (let i = start + 1; i < cleaned.length; i++) {
                    const ch = cleaned[i];
                    if (esc) { esc = false; continue; }
                    if (ch === '\\' && inStr) { esc = true; continue; }
                    if (ch === '"') { inStr = !inStr; continue; }
                    if (inStr) continue;
                    if (ch === '{') depth++;
                    else if (ch === '}') {
                        depth--;
                        if (depth === 0) lastObjEnd = i;
                    }
                }
                if (lastObjEnd > start) {
                    try {
                        return unwrap(JSON.parse(`${cleaned.slice(start, lastObjEnd + 1)}]`));
                    } catch (_e3) { }
                }
            }
            return null;
        }
    }

    /**
     * Calls Gemini using the highest-priority available key in `keys`.
     * Automatically fails over to backup keys on RPM cooldown, daily limit, 429, 403, or 5xx.
     */
    async function callGeminiWithFailover(keys, model, payload, opts = {}) {
        const pool = normalizeKeyPool(keys);
        if (pool.length === 0) {
            return { ok: false, code: 'invalid_key', message: 'API key is missing' };
        }

        const safeModel = String(model || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;
        const normModel = (safeModel === AUDIO_ALIGN_GEMINI_MODEL || safeModel === SECONDARY_AUDIO_ALIGN_GEMINI_MODEL)
            ? safeModel
            : normalizeGeminiModelId(safeModel);
        const url = `${API_BASE}/${encodeURIComponent(safeModel)}:generateContent`;
        const triedKeys = new Set();
        const attemptedKeys = [];
        let lastFailure = null;

        let bodyStr = '';
        let estimatedTokens = 0;
        try {
            bodyStr = JSON.stringify(payload);
        } catch (_e) {
            bodyStr = '{}';
        }
        if (getModelQuotaProfile(normModel).tpmLimit > 0 && payload) {
            try {
                // Separate multimodal audio inlineData (~32 tok/sec for 16kHz PCM WAV) from text chars (~3.5 chars/tok)
                // so a 38s WAV clip reserves ~4K realistic tokens instead of inflating to 80K and tripping false rate_wait.
                let textChars = 0;
                let audioTokens = 0;
                const sysParts = payload.systemInstruction && Array.isArray(payload.systemInstruction.parts)
                    ? payload.systemInstruction.parts : [];
                for (let si = 0; si < sysParts.length; si += 1) {
                    if (sysParts[si] && typeof sysParts[si].text === 'string') textChars += sysParts[si].text.length;
                }
                const contents = Array.isArray(payload.contents) ? payload.contents : [];
                for (let ci = 0; ci < contents.length; ci += 1) {
                    const parts = contents[ci] && Array.isArray(contents[ci].parts) ? contents[ci].parts : [];
                    for (let pi = 0; pi < parts.length; pi += 1) {
                        const part = parts[pi];
                        if (!part) continue;
                        if (typeof part.text === 'string') {
                            textChars += part.text.length;
                        } else if (part.inlineData && typeof part.inlineData.data === 'string') {
                            const mime = String(part.inlineData.mimeType || '').toLowerCase();
                            if (mime.startsWith('audio/')) {
                                // Base64 16kHz 16-bit mono WAV: 32,000 raw bytes/sec ≈ 42,667 b64 chars/sec @ ~32 tok/sec
                                audioTokens += Math.max(64, Math.ceil((part.inlineData.data.length / 42667) * 36));
                            } else {
                                audioTokens += 512;
                            }
                        }
                    }
                }
                if (textChars === 0 && audioTokens === 0) {
                    estimatedTokens = Math.min(80000, Math.max(256, Math.ceil((bodyStr.length / 3.5) * 2.15)));
                } else {
                    const textEst = Math.ceil((textChars / 3.5) * 2.15);
                    estimatedTokens = Math.min(80000, Math.max(256, textEst + audioTokens + 512));
                }
            } catch (_e) {
                estimatedTokens = 2000;
            }
        }

        const recordAttempt = (keyTail, keyIndex, ok, status, code, elapsedMs, totalTokens = 0, detail = '') => {
            const cleanDetail = String(detail || '').replace(/\s+/g, ' ').trim().slice(0, 120);
            const entry = {
                model: normModel,
                keyTail,
                keyIndex,
                totalKeys: pool.length,
                ok,
                status,
                code,
                detail: cleanDetail,
                elapsedMs,
                totalTokens
            };
            attemptedKeys.push(entry);
            console.info('[Fix YouTube Subtitles] Gemini API:', {
                model: normModel,
                key: keyTail,
                keyIndex: `${keyIndex + 1}/${pool.length}`,
                ok,
                status,
                code,
                detail: cleanDetail || undefined,
                elapsedMs,
                tokens: totalTokens
            });
            return entry;
        };

        for (let attempt = 0; attempt < pool.length; attempt++) {
            const slot = await reserveRequestSlotForPool(pool, {
                excludeKeys: triedKeys,
                countAgainstQuota: opts.countAgainstQuota !== false,
                model: normModel,
                estimatedTokens
            });

            if (!slot.allowed) {
                if (slot.code === 'no_more_keys' && lastFailure) {
                    return { ...lastFailure, usage: getPoolUsageSnapshot(pool, Date.now(), normModel) };
                }
                const waitMs = slot.waitMs || 0;
                return {
                    ok: false,
                    code: slot.code === 'no_more_keys' ? 'rate_wait' : slot.code,
                    waitMs,
                    retryAfterMs: waitMs,
                    attemptedKeys,
                    usage: slot.usage,
                    message: slot.code === 'daily_limit'
                        ? `Daily soft quota reached on all keys (${normModel})`
                        : `RPM guard active (${Math.ceil(waitMs / 1000)}s)`
                };
            }

            const activeKey = slot.apiKey;
            const keyTail = formatApiKeyTail(activeKey);
            triedKeys.add(activeKey);

            const requestTimeoutMs = Math.max(0, Number(opts && opts.timeoutMs) || 0);
            const t0 = Date.now();
            let res;
            let bodyText = '';
            let abortCtrl = null;
            let timeoutTimer = null;
            try {
                if (requestTimeoutMs > 0 && typeof AbortController === 'function') {
                    abortCtrl = new AbortController();
                }
                const fetchInit = {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'x-goog-api-key': activeKey
                    },
                    body: bodyStr
                };
                if (abortCtrl) fetchInit.signal = abortCtrl.signal;
                const fetchExec = async () => {
                    const r = await fetch(url, fetchInit);
                    const txt = await r.text();
                    return { r, txt };
                };
                let fetched;
                if (requestTimeoutMs > 0) {
                    fetched = await Promise.race([
                        fetchExec(),
                        new Promise((_, reject) => {
                            timeoutTimer = setTimeout(() => {
                                if (abortCtrl) {
                                    try { abortCtrl.abort(); } catch (_e) {}
                                }
                                const toErr = new Error(`Request timed out after ${requestTimeoutMs}ms`);
                                toErr.isRequestTimeout = true;
                                reject(toErr);
                            }, requestTimeoutMs);
                        })
                    ]);
                } else {
                    fetched = await fetchExec();
                }
                res = fetched.r;
                bodyText = fetched.txt;
            } catch (netErr) {
                const elapsedMs = Date.now() - t0;
                const isTimeout = Boolean(
                    (netErr && (netErr.isRequestTimeout || netErr.name === 'AbortError'))
                    || (abortCtrl && abortCtrl.signal && abortCtrl.signal.aborted)
                );
                if (isTimeout) {
                    const cooldownMs = Math.max(0, Number(opts && opts.cooldownOnTimeoutMs) || 0);
                    if (cooldownMs > 0) {
                        for (let pi = 0; pi < pool.length; pi += 1) {
                            applyServerCooldown(cooldownMs, pool[pi], normModel);
                        }
                    }
                    const toDetail = `Request timed out after ${requestTimeoutMs || elapsedMs}ms`;
                    recordAttempt(keyTail, slot.keyIndex, false, 0, 'timeout', elapsedMs, 0, toDetail);
                    lastFailure = {
                        ok: false,
                        elapsedMs,
                        code: 'timeout',
                        rootCode: 'timeout',
                        rootStatus: 0,
                        rootMessage: toDetail,
                        usedKeyIndex: slot.keyIndex,
                        usedKeyTail: keyTail,
                        attemptedKeys,
                        usage: getPoolUsageSnapshot(pool, Date.now(), normModel),
                        message: toDetail
                    };
                    // Stalled endpoint should fail fast to the next fallback model instead of hanging per key
                    return lastFailure;
                }
                const rawNetMsg = netErr && netErr.message ? String(netErr.message) : 'Network error';
                const priorSrv = lastFailure && (lastFailure.rootCode === 'server_error' || lastFailure.code === 'server_error');
                const priorStatus = (lastFailure && (lastFailure.rootStatus || lastFailure.status)) || 503;
                const netDetail = (elapsedMs <= 25 && priorSrv)
                    ? `${rawNetMsg} (browser throttle after HTTP ${priorStatus})`
                    : rawNetMsg;
                recordAttempt(keyTail, slot.keyIndex, false, 0, 'network', elapsedMs, 0, netDetail);
                lastFailure = {
                    ok: false,
                    elapsedMs,
                    code: 'network',
                    rootCode: priorSrv ? 'server_error' : 'network',
                    rootStatus: priorSrv ? priorStatus : 0,
                    rootMessage: priorSrv ? (lastFailure.rootMessage || lastFailure.message || '') : rawNetMsg,
                    usedKeyIndex: slot.keyIndex,
                    usedKeyTail: keyTail,
                    attemptedKeys,
                    usage: getPoolUsageSnapshot(pool, Date.now(), normModel),
                    message: netDetail
                };
                // Network error is shared across all keys; abort failover immediately
                return lastFailure;
            } finally {
                if (timeoutTimer) clearTimeout(timeoutTimer);
            }

            const elapsedMs = Date.now() - t0;
            if (!res.ok) {
                const errInfo = classifyGeminiError(res.status, bodyText, res.headers && res.headers.get('retry-after'));
                if (errInfo.code === 'rate_limit' && errInfo.retryAfterMs > 0) {
                    applyServerCooldown(errInfo.retryAfterMs, activeKey, normModel);
                } else if (errInfo.code === 'daily_limit') {
                    markKeyDailyExhausted(activeKey, normModel);
                } else if (errInfo.code === 'server_error') {
                    // Brief cooldown on normal endpoints, or longer model-wide demotion when caller specifies
                    // cooldownOnServerErrorMs (e.g. overloaded preview align model -> stay on healthy secondary).
                    const srvCoolMs = Math.max(12000, Number(opts && opts.cooldownOnServerErrorMs) || 0);
                    if (srvCoolMs > 12000) {
                        for (let pi = 0; pi < pool.length; pi += 1) {
                            applyServerCooldown(srvCoolMs, pool[pi], normModel);
                        }
                    } else {
                        applyServerCooldown(12000, activeKey, normModel);
                    }
                }

                recordAttempt(keyTail, slot.keyIndex, false, res.status, errInfo.code, elapsedMs, 0, errInfo.message);

                lastFailure = {
                    ok: false,
                    elapsedMs,
                    waitMs: errInfo.retryAfterMs || 0,
                    rootCode: errInfo.code,
                    rootStatus: res.status,
                    rootMessage: errInfo.message,
                    usedKeyIndex: slot.keyIndex,
                    usedKeyTail: keyTail,
                    attemptedKeys,
                    usage: getPoolUsageSnapshot(pool, Date.now(), normModel),
                    ...errInfo
                };

                const canFailover = ['rate_limit', 'daily_limit', 'invalid_key', 'server_error'].includes(errInfo.code);
                if (canFailover && triedKeys.size < pool.length) {
                    continue;
                }
                return lastFailure;
            }

            let data;
            try {
                data = JSON.parse(bodyText);
            } catch (e) {
                recordAttempt(keyTail, slot.keyIndex, false, res.status, 'parse_error', elapsedMs, 0, 'Invalid JSON response');
                return {
                    ok: false,
                    elapsedMs,
                    code: 'parse_error',
                    status: res.status,
                    usedKeyIndex: slot.keyIndex,
                    usedKeyTail: keyTail,
                    attemptedKeys,
                    usage: getPoolUsageSnapshot(pool, Date.now(), normModel),
                    message: 'Invalid JSON response'
                };
            }

            const totalToks = data && data.usageMetadata && data.usageMetadata.totalTokenCount;
            if (totalToks > 0 && opts.countAgainstQuota !== false) {
                recordActualTokenUsage(activeKey, normModel, slot.tokenEntryTs || 0, totalToks);
            }

            recordAttempt(keyTail, slot.keyIndex, true, res.status, 'ok', elapsedMs, totalToks || 0);

            return {
                ok: true,
                elapsedMs,
                data,
                usedKeyIndex: slot.keyIndex,
                usedKeyTail: keyTail,
                attemptedKeys,
                usage: getPoolUsageSnapshot(pool, Date.now(), normModel)
            };
        }

        return lastFailure || {
            ok: false,
            code: 'rate_wait',
            usage: getPoolUsageSnapshot(pool, Date.now(), normModel),
            message: 'No available API key'
        };
    }

    async function handleTestKey(msg) {
        const apiKey = String((msg && msg.apiKey) || '').trim();
        const model = String((msg && msg.model) || DEFAULT_GEMINI_MODEL).trim();
        const keyTail = formatApiKeyTail(apiKey);
        if (!apiKey) {
            return { ok: false, code: 'invalid_key', usedKeyTail: keyTail, message: 'API key is empty' };
        }
        try {
            const result = await callGeminiWithFailover([apiKey], model, {
                contents: [{ role: 'user', parts: [{ text: 'Reply with OK.' }] }],
                generationConfig: { maxOutputTokens: 8, temperature: 0 }
            });
            if (!result.ok) return { ...result, usedKeyTail: result.usedKeyTail || keyTail };
            return { ok: true, latencyMs: result.elapsedMs, model, usedKeyTail: result.usedKeyTail || keyTail, usage: result.usage };
        } catch (err) {
            return { ok: false, code: 'network', usedKeyTail: keyTail, message: err && err.message ? err.message : 'Network error' };
        }
    }

    const AI_SPEAKER_TAG_RE = /^([MFS])([1-8])$/i;
    const INLINE_TAG_LEAK_RE = /^\s*\[(?:M|F|S|VOICE)[1-8]\]\s*/i;
    const INLINE_TURN_MARKER_GLOBAL_RE = /\[S:([MFS][1-8]?)\]\s*/gi;
    // Reject hallucinated non-Latin script characters (Cyrillic/Greek/Hebrew/Arabic/Devanagari/CJK/Hangul/Thai) inside Turkish TTS phonetic field "p"
    const NON_LATIN_TTS_RE = /[\u0370-\u03FF\u0400-\u04FF\u0590-\u06FF\u0900-\u097F\u0E00-\u0E7F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]/;
    const STRAY_LATIN_ACCENT_MAP = {
        á: 'a', à: 'a', â: 'a', ä: 'a', ã: 'a',
        é: 'e', è: 'e', ê: 'e', ë: 'e',
        í: 'i', ì: 'i', î: 'i', ï: 'i',
        ó: 'o', ò: 'o', ô: 'o', õ: 'o',
        ú: 'u', ù: 'u', û: 'u',
        ñ: 'n',
        Á: 'A', À: 'A', Â: 'A', Ä: 'A', Ã: 'A',
        É: 'E', È: 'E', Ê: 'E', Ë: 'E',
        Í: 'I', Ì: 'I', Î: 'I', Ï: 'I',
        Ó: 'O', Ò: 'O', Ô: 'O', Õ: 'O',
        Ú: 'U', Ù: 'U', Û: 'U',
        Ñ: 'N'
    };

    function sanitizePhoneticFieldText(rawP) {
        return String(rawP || '')
            .replace(INLINE_TAG_LEAK_RE, '')
            .replace(/[áàâäãéèêëíìîïóòôõúùûñÁÀÂÄÃÉÈÊËÍÌÎÏÓÒÔÕÚÙÛÑ]/g, (ch) => STRAY_LATIN_ACCENT_MAP[ch] || ch)
            .replace(/\s+/g, ' ')
            .trim();
    }

    function normalizeSpeakerTagFromModel(raw, allowSkip = false) {
        if (typeof raw !== 'string') return '';
        const clean = raw.trim().replace(/^\[|\]$/g, '');
        if (allowSkip && /^(?:SKIP|COMMENTATOR|ANNOUNCER)$/i.test(clean)) return 'SKIP';
        const m = AI_SPEAKER_TAG_RE.exec(clean);
        return m ? `${m[1].toUpperCase()}${m[2]}` : '';
    }

    function sanitizeRosterString(raw) {
        if (typeof raw !== 'string') return '';
        return raw.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 480);
    }

    function buildBatchPromptPayload(cues, targetLangName, videoTitle, prevContext, nextContext, channelName, opts = {}) {
        const includeSpeakerTags = Boolean(opts && opts.includeSpeakerTags);
        const includeSportsSkip = Boolean(includeSpeakerTags && opts && opts.includeSportsSkip);
        const allowMultiTurnSplit = Boolean(includeSpeakerTags && opts && opts.speakerCountMode === 'multi');
        const dubbingMode = Boolean(opts && opts.dubbingMode);
        const includeDubPhonetics = Boolean(dubbingMode && opts && opts.includeDubPhonetics);
        const videoDescription = includeSpeakerTags ? String((opts && opts.videoDescription) || '').slice(0, 380) : '';
        const speakerRoster = includeSpeakerTags ? sanitizeRosterString(opts && opts.speakerRoster) : '';
        const requestRoster = Boolean(includeSpeakerTags && opts && opts.requestRoster);
        const returnShapeDesc = includeSpeakerTags && includeDubPhonetics
            ? '[{"id": <number>, "t": "<translated text>", "s": "<tag or empty string>", "p": "<phonetic Turkish TTS sentence or empty string>"}]'
            : includeSpeakerTags
                ? '[{"id": <number>, "t": "<translated text>", "s": "<tag or empty string>"}]'
                : includeDubPhonetics
                    ? '[{"id": <number>, "t": "<translated text>", "p": "<phonetic Turkish TTS sentence or empty string>"}]'
                    : '[{"id": <number>, "t": "<translated text>"}]';
        const sysLines = [
            `You are a professional YouTube subtitle translator translating captions into natural, idiomatic ${targetLangName}.`,
            videoTitle ? `Video title for domain context: "${videoTitle}".` : '',
            channelName ? `Channel name for speaker/domain context: "${channelName}".` : '',
            videoDescription ? `Video description summary (hosts/guests/roles): "${videoDescription}".` : '',
            speakerRoster ? `Known speaker roster (USE THESE EXACT TAGS CONSISTENTLY): ${speakerRoster}` : '',
            'Rules:',
            '- Translate each item\'s "t" field accurately using surrounding cues and context.',
            '- CRITICAL 1-TO-1 ID LOCK: Preserve EVERY input "id" 1-to-1. YouTube auto-captions often split a single sentence across two consecutive items (item X ends mid-clause and item X+1 continues it). Translate ONLY the exact words physically inside item X\'s "t" into output id X — NEVER pull words or clauses from id X+1 forward into id X, NEVER push words from id X into id X+1, and NEVER shift subsequent translations up or down by 1 id.',
            '- Keep translations concise and natural for on-screen subtitle reading (no notes, no markdown, no hallucinated pet names).',
            '- Keep technical terms, software/brand names, and domain vocabulary accurate for the video topic.',
            dubbingMode
                ? `- Voice dubbing timing (isochronous): each item includes its spoken window "d" in seconds. Phrase translations in crisp, natural spoken ${targetLangName} keeping character length strictly within ~16-17 * d characters (never 25-35 chars/sec bloated literal phrasing!) so dubbing finishes on-time without rushing or falling behind the speaker; trim wordy filler ("konusunda", "bir şekilde", "olduğunda hemfikiriz") while preserving complete meaning.`
                : '',
            includeDubPhonetics
                ? '- Spoken TTS phonetic field "p" (hidden Turkish dubbing pronunciation ONLY — subtitles ALWAYS display "t"): keep "t" in normal standard spelling. NEVER omit "p" when "t" contains ANY foreign/English words, person/character names (e.g. "Simon"->"Saymın", "Matthew McConaughey"->"Metyu Mıkonahi", "Brad Bird"->"Bred Börd", "Jedi"->"Ceday"), cities/places ("Vancouver"->"Venkuvır", "Hawaii"->"Havayi"), movie/game/show titles even if short ("Ray Gun"->"Rey Gan", "Top Gun"->"Tap Gan", "God of War"->"Gad of Vor", "Star Wars"->"Star Vors"), brands/software ("CorelDRAW"->"Korel Dro", "PlayStation"->"Pleysteyşın"), or acronyms ("CGI"->"si ci ay", "CG"->"si ci", "VFX"->"vi ef eks"). Set "p" to the full Turkish sentence with EVERY foreign token respelled using ONLY plain Turkish alphabet letters (a-z, ç, ğ, ı, i, ö, ş, ü — NEVER use non-Latin scripts or accent marks, never drop vowels like "Betlstar", keep spelling identical across lines, keep numbers as digits, keep Turkish words intact). Omit "p" or set "" ONLY when "t" is 100% native Turkish words with zero foreign names, cities, brands, or acronyms.'
                : '',
            includeSpeakerTags
                ? '- Speaker tag field "s": assign the matching speaker tag ("M1".."M5" for male, "F1".."F5" for female, "S1".."S5" ONLY when gender is not textually confirmed) to every line. CRITICAL GENDER & CONTINUITY RULES: (1) Scan ALL items in this batch (and nextContext) BEFORE choosing tags: if an initially unnamed challenger/student/caller states or answers their name later in the dialogue (e.g. "What is your name? Jean."), assign that exact person\'s tag (e.g. F1=Jean) starting from their VERY FIRST line in item 1 — NEVER invent a separate placeholder tag for their earlier lines! (2) NEVER assume an unnamed student, debater, audience questioner, or caller is male ("M2=Male Student"): whenever a speaker\'s gender is not explicitly clear from their name, pronouns, or title/description, you MUST use "S1".."S5" (e.g. "S1=College Student (challenger, gender unconfirmed)"). (3) Give EACH distinct named host, co-host, and guest their own separate tag — NEVER collapse multiple co-hosts under one tag, and keep the exact same tag for the same person across turns. NEVER put bare tags like [M1] inside "t".'
                : '',
            allowMultiTurnSplit
                ? '- Multi-speaker intra-cue split: whenever a SINGLE input item contains 2+ different speakers talking back-to-back — even in unpunctuated YouTube auto-captions without hyphens or punctuation (e.g. an interruption "hold on", echoed counter-question "than a professor? who are you?", or question -> immediate reply like "What is your name? Jean." inside one cue) — split EVERY speaker turn inside "t" (and matching turns inside "p" if "p" is non-empty) starting from index 0 with exact markers `[S:<tag>] ` on EVERY turn including the very first turn, e.g. `"[S:M2] Adın ne? [S:F1] Jean. [S:M2] Peki..."` or `"[S:M1] Bir profesörden ne farkı var? [S:F1] Kimsin ki sen?"`, and set "s" to the first turn tag. NEVER leave untagged text before the first `[S:...]` marker and NEVER drop short questions or 1-word replies. Do NOT use `[S:...]` on single-speaker cues.'
                : '',
            includeSportsSkip
                ? '- First verify from the video title, channel, description, and dialogue whether this video is actually about a sports match (football/basketball/etc.). ONLY if it truly is a sports match video AND a line is spoken by a background TV broadcast commentator / play-by-play announcer (NOT the YouTuber/host reacting), still translate "t" normally for subtitles, but set "s" to "SKIP" so dubbing stays silent. If this is NOT a sports match video, NEVER use "SKIP".'
                : '',
            requestRoster
                ? (includeDubPhonetics
                    ? '- Also include ONE metadata item first with id -1 listing ALL identified speakers separately in compact form, giving each named co-host and guest a distinct tag (NEVER lump co-hosts together as one "Host") AND a brief English age/vocal timbre note in parentheses when inferable (e.g. "M1=Alex (30s upbeat); M2=Darth Vader (very deep heavy bass); F1=Leia (20s youthful sweet)"), {"id": -1, "t": "...", "s": "", "p": ""} (under 240 chars).'
                    : '- Also include ONE metadata item first with id -1 listing ALL identified speakers separately in compact form, giving each named co-host and guest a distinct tag (NEVER lump co-hosts together as one "Host") AND a brief English age/vocal timbre note in parentheses when inferable (e.g. "M1=Alex (30s upbeat); M2=Darth Vader (very deep heavy bass); F1=Leia (20s youthful sweet)"), {"id": -1, "t": "...", "s": ""} (under 240 chars).')
                : '',
            `- Return ONLY a valid JSON array: ${returnShapeDesc}.`
        ].filter(Boolean);

        const userLines = [];
        if (Array.isArray(prevContext) && prevContext.length > 0) {
            userLines.push(`Previous context (do NOT include in output): ${prevContext.join(' | ')}`);
        }
        if (Array.isArray(nextContext) && nextContext.length > 0) {
            userLines.push(`Following context (do NOT include in output): ${nextContext.join(' | ')}`);
        }
        userLines.push('Translate this JSON array:');
        userLines.push(JSON.stringify(cues.map(c => {
            if (dubbingMode && Number.isFinite(c.d) && c.d > 0) {
                return { id: c.id, t: c.t, d: c.d };
            }
            return { id: c.id, t: c.t };
        })));

        const generationConfig = {
            temperature: 0.2,
            responseMimeType: 'application/json'
        };
        if (includeSpeakerTags || includeDubPhonetics) {
            const props = {
                id: { type: 'INTEGER' },
                t: { type: 'STRING' }
            };
            // Keep only id and t required so pure-Turkish lines omit empty "p" (cuts output tokens ~35% & prevents truncation)
            const req = ['id', 't'];
            if (includeSpeakerTags) {
                props.s = { type: 'STRING' };
            }
            if (includeDubPhonetics) {
                props.p = { type: 'STRING' };
            }
            generationConfig.responseSchema = {
                type: 'ARRAY',
                items: {
                    type: 'OBJECT',
                    properties: props,
                    required: req
                }
            };
        }

        return {
            systemInstruction: { parts: [{ text: sysLines.join('\n') }] },
            contents: [{ role: 'user', parts: [{ text: userLines.join('\n') }] }],
            generationConfig
        };
    }

    async function handleTranslateBatch(msg) {
        const keyPool = Array.isArray(msg && msg.apiKeys) && msg.apiKeys.length > 0
            ? normalizeKeyPool(msg.apiKeys)
            : normalizeKeyPool(msg && msg.apiKey, msg && msg.backupKeys);
        const model = String((msg && msg.model) || DEFAULT_GEMINI_MODEL).trim();
        const targetLangName = String((msg && msg.targetLangName) || 'English').trim();
        const targetLangCode = String((msg && msg.targetLangCode) || '').trim().toLowerCase();
        const videoTitle = String((msg && msg.videoTitle) || '').slice(0, 140);
        const channelName = String((msg && msg.channelName) || '').slice(0, 80);
        const includeSpeakerTags = Boolean(msg && msg.includeSpeakerTags);
        const includeSportsSkip = Boolean(includeSpeakerTags && msg && msg.includeSportsSkip);
        const speakerCountMode = (msg && msg.speakerCountMode === 'single') ? 'single' : 'multi';
        const dubbingMode = Boolean(msg && msg.dubbingMode);
        const includeDubPhonetics = Boolean(dubbingMode && !(msg && msg.skipDubPhonetics) && (targetLangCode === 'tr' || /turkish/i.test(targetLangName)));
        const videoDescription = includeSpeakerTags ? String((msg && msg.videoDescription) || '').slice(0, 380) : '';
        const speakerRoster = includeSpeakerTags ? sanitizeRosterString(msg && msg.speakerRoster) : '';
        const requestRoster = Boolean(includeSpeakerTags && msg && msg.requestRoster);
        const promptOpts = includeSpeakerTags
            ? { includeSpeakerTags: true, includeSportsSkip, speakerCountMode, dubbingMode, includeDubPhonetics, videoDescription, speakerRoster, requestRoster }
            : (dubbingMode ? { dubbingMode: true, includeDubPhonetics } : {});
        const cues = Array.isArray(msg && msg.cues) ? msg.cues : [];
        const prevContext = Array.isArray(msg && msg.prevContext) ? msg.prevContext : [];
        const nextContext = Array.isArray(msg && msg.nextContext) ? msg.nextContext : [];

        if (keyPool.length === 0) return { ok: false, code: 'invalid_key', message: 'API key is missing' };
        if (cues.length === 0) {
            await loadUsageState();
            return { ok: true, translations: {}, speakerTags: {}, spokenTexts: {}, speakerRoster: '', latencyMs: 0, usage: getPoolUsageSnapshot(keyPool, Date.now(), model) };
        }

        let extractedRoster = '';
        const collectItems = (arr, translations, speakerTags, spokenTexts) => {
            for (const item of arr) {
                if (item && (typeof item.id === 'number' || typeof item.id === 'string') && typeof item.t === 'string') {
                    const numId = Number(item.id);
                    if (includeSpeakerTags && numId === -1) {
                        const r = sanitizeRosterString(item.t);
                        if (r) extractedRoster = r;
                        continue;
                    }
                    let rawStr = includeSpeakerTags
                        ? item.t.replace(INLINE_TAG_LEAK_RE, '').trim()
                        : item.t.trim();
                    let turnMarkerMatches = rawStr.match(INLINE_TURN_MARKER_GLOBAL_RE) || [];
                    // Leading spoken text before the first inline [S:...] marker (whether 1 or 2+ markers
                    // follow, e.g. "Adın ne? [S:F1] Jean. [S:M1] ...") is ALWAYS a real speaker turn:
                    // prefix the item's own speaker tag so the leading question/clause is never dropped.
                    let prefixedLeadingOwnTag = '';
                    if (includeSpeakerTags && speakerCountMode === 'multi' && turnMarkerMatches.length >= 1 && rawStr.indexOf(turnMarkerMatches[0]) > 2) {
                        const ownTagRaw = item.s !== undefined ? item.s : (item.speaker !== undefined ? item.speaker : item.tag);
                        const ownTag = normalizeSpeakerTagFromModel(ownTagRaw, includeSportsSkip);
                        if (ownTag && /^[MFS][1-8]$/.test(ownTag)) {
                            rawStr = `[S:${ownTag}] ${rawStr}`;
                            prefixedLeadingOwnTag = ownTag;
                            turnMarkerMatches = rawStr.match(INLINE_TURN_MARKER_GLOBAL_RE) || [];
                        }
                    }
                    const normTurnTag = (tTag) => {
                        const up = String(tTag).toUpperCase();
                        return up.length === 1 ? `${up}1` : up;
                    };
                    const keepMultiTurnMarkup = Boolean(includeSpeakerTags && speakerCountMode === 'multi' && turnMarkerMatches.length >= 2);
                    let rescuedInlineTag = '';
                    if (!keepMultiTurnMarkup && turnMarkerMatches.length === 1) {
                        const mFirst = /\[S:([MFS][1-8]?)\]/i.exec(turnMarkerMatches[0]);
                        if (mFirst) rescuedInlineTag = normTurnTag(mFirst[1]);
                    }
                    const cleanedText = keepMultiTurnMarkup
                        ? rawStr.replace(INLINE_TURN_MARKER_GLOBAL_RE, (_m, tTag) => `[S:${normTurnTag(tTag)}] `).replace(/\s+/g, ' ').trim()
                        : rawStr.replace(INLINE_TURN_MARKER_GLOBAL_RE, '').replace(/\s+/g, ' ').trim();
                    if (Number.isFinite(numId) && numId >= 0 && cleanedText) {
                        translations[numId] = cleanedText;
                        if (includeSpeakerTags) {
                            const rawTag = item.s !== undefined ? item.s : (item.speaker !== undefined ? item.speaker : item.tag);
                            const tag = normalizeSpeakerTagFromModel(rawTag, includeSportsSkip) || rescuedInlineTag;
                            if (tag) speakerTags[numId] = tag;
                        }
                        if (includeDubPhonetics && typeof item.p === 'string') {
                            let pSan = sanitizePhoneticFieldText(item.p);
                            if (prefixedLeadingOwnTag && keepMultiTurnMarkup) {
                                const pMatches = pSan.match(INLINE_TURN_MARKER_GLOBAL_RE) || [];
                                if (pMatches.length >= 1 && pSan.indexOf(pMatches[0]) > 2) {
                                    pSan = `[S:${prefixedLeadingOwnTag}] ${pSan}`;
                                }
                            }
                            const cleanedP = keepMultiTurnMarkup
                                ? pSan.replace(INLINE_TURN_MARKER_GLOBAL_RE, (_m, tTag) => `[S:${normTurnTag(tTag)}] `).replace(/\s+/g, ' ').trim()
                                : pSan.replace(INLINE_TURN_MARKER_GLOBAL_RE, '').replace(/\s+/g, ' ').trim();
                            if (
                                cleanedP &&
                                cleanedP !== cleanedText &&
                                !NON_LATIN_TTS_RE.test(cleanedP) &&
                                cleanedP.length >= Math.max(2, Math.floor(cleanedText.length * 0.45)) &&
                                cleanedP.length <= Math.max(56, Math.ceil(cleanedText.length * 2.8))
                            ) {
                                spokenTexts[numId] = cleanedP;
                            }
                        }
                    }
                }
            }
        };

        try {
            const payload = buildBatchPromptPayload(cues, targetLangName, videoTitle, prevContext, nextContext, channelName, promptOpts);
            const debugPrompt = {
                system: (payload && payload.systemInstruction && payload.systemInstruction.parts && payload.systemInstruction.parts[0] && payload.systemInstruction.parts[0].text) || '',
                user: (payload && payload.contents && payload.contents[0] && payload.contents[0].parts && payload.contents[0].parts[0] && payload.contents[0].parts[0].text) || ''
            };
            let effectiveModel = normalizeGeminiModelId(model);
            let first = await callGeminiWithFailover(keyPool, effectiveModel, payload);
            let fallbackMeta = null;

            if (!first.ok && effectiveModel === HYDROGEN_GEMINI_MODEL && ['server_error', 'model_error', 'daily_limit', 'rate_limit', 'rate_wait', 'network'].includes(first.code)) {
                const fallback = await callGeminiWithFailover(keyPool, DEFAULT_GEMINI_MODEL, payload);
                const combinedAttempts = [
                    ...(Array.isArray(first.attemptedKeys) ? first.attemptedKeys : []),
                    ...(Array.isArray(fallback.attemptedKeys) ? fallback.attemptedKeys : [])
                ];
                if (fallback.ok) {
                    const rootStatus = first.rootStatus || first.status || 0;
                    const rootCode = first.rootCode || first.code || 'server_error';
                    const rootDetail = first.rootMessage || first.message || '';
                    const reasonTag = rootStatus > 0 ? `HTTP ${rootStatus}` : rootCode;
                    fallbackMeta = {
                        fallbackFromModel: HYDROGEN_GEMINI_MODEL,
                        fallbackReason: rootCode,
                        fallbackStatus: rootStatus,
                        fallbackDetail: rootDetail,
                        fallbackReasonLabel: reasonTag
                    };
                    effectiveModel = DEFAULT_GEMINI_MODEL;
                    first = { ...fallback, attemptedKeys: combinedAttempts };
                } else {
                    return {
                        ...first,
                        model: effectiveModel,
                        attemptedKeys: combinedAttempts,
                        fallbackAttempted: true,
                        fallbackFailedCode: fallback.code,
                        fallbackFailedDetail: fallback.message,
                        debugPrompt
                    };
                }
            }

            if (!first.ok) return { ...first, model: effectiveModel, debugPrompt };

            const attemptedKeys = Array.isArray(first.attemptedKeys) ? first.attemptedKeys.slice() : [];
            const rawText = extractTextFromResponse(first.data);
            const arr = parseTranslationArray(rawText);
            if (!arr) {
                const blockReason = first.data && first.data.promptFeedback && first.data.promptFeedback.blockReason;
                const finishReason = first.data && first.data.candidates && first.data.candidates[0] && first.data.candidates[0].finishReason;
                if (blockReason || finishReason === 'SAFETY' || finishReason === 'RECITATION' || finishReason === 'PROHIBITED_CONTENT') {
                    return { ok: false, code: 'content_blocked', model: effectiveModel, ...(fallbackMeta || {}), usedKeyIndex: first.usedKeyIndex, usedKeyTail: first.usedKeyTail, attemptedKeys, usage: first.usage, debugPrompt, debugRawOutput: rawText || '', message: `Gemini response filtered (${blockReason || finishReason})` };
                }
                return { ok: false, code: 'parse_error', model: effectiveModel, ...(fallbackMeta || {}), usedKeyIndex: first.usedKeyIndex, usedKeyTail: first.usedKeyTail, attemptedKeys, usage: first.usage, debugPrompt, debugRawOutput: rawText || '', message: 'Model did not return valid JSON array' };
            }

            const translations = {};
            const speakerTags = {};
            const spokenTexts = {};
            collectItems(arr, translations, speakerTags, spokenTexts);

            // Deterministic off-by-one shift detector & auto-repair:
            // On long unpunctuated auto-caption arrays, flash-lite can merge two mid-sentence items and shift
            // all subsequent translations by ±1 cue ID (putting cue i+1's numbers/names onto cue i).
            const extractCueAnchorChecks = (srcText) => {
                const raw = String(srcText || '');
                const checks = [];
                const seen = new Set();
                const addCheck = (key, srcRe, trRe) => {
                    if (seen.has(key)) return;
                    seen.add(key);
                    checks.push({ key, srcRe, trRe });
                };
                const nums = raw.match(/\b\d+\b/g) || [];
                for (let nIdx = 0; nIdx < nums.length; nIdx += 1) {
                    const num = nums[nIdx];
                    const esc = num.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                    const re = new RegExp(`(?:^|[^0-9])${esc}(?:$|[^0-9])`, 'i');
                    addCheck(`num:${num}`, re, re);
                }
                const acr = raw.match(/\b(?:TV|LGBTQ|LGBT|FBI|CIA|NATO|EU|UN|TikTok|YouTube|Instagram|Congress)\b/gi) || [];
                for (let aIdx = 0; aIdx < acr.length; aIdx += 1) {
                    const tok = acr[aIdx].toUpperCase();
                    if (tok === 'CONGRESS') {
                        addCheck('stem:congress', /\bcongress\b/i, /\b(?:congress|kongre|congreso|congrès|kongress)/i);
                    } else if (tok === 'LGBTQ' || tok === 'LGBT') {
                        addCheck('acr:lgbt', /\blgbtq?\b/i, /\blgbt/i);
                    } else {
                        const esc = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                        addCheck(`acr:${tok}`, new RegExp(`\\b${esc}\\b`, 'i'), new RegExp(`\\b${esc}\\b`, 'i'));
                    }
                }
                const propMatches = raw.slice(1).match(/\b[A-Z][a-z]{3,}\b/g) || [];
                const stopProp = new Set(['That', 'This', 'What', 'When', 'Where', 'Which', 'There', 'They', 'Then', 'Well', 'Thank', 'Here', 'Just', 'Look', 'Wait', 'Hold', 'Next', 'Western']);
                for (let pIdx = 0; pIdx < propMatches.length; pIdx += 1) {
                    const prop = propMatches[pIdx];
                    if (stopProp.has(prop)) continue;
                    const stem = prop.slice(0, Math.min(prop.length, 5)).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                    if (stem.length >= 4) {
                        addCheck(`prop:${stem}`, new RegExp(`\\b${stem}`, 'i'), new RegExp(`\\b${stem}`, 'i'));
                    }
                }
                return checks;
            };
            const detectShiftedStartIndex = () => {
                if (cues.length < 5) return -1;
                const cueAnchors = cues.map((c) => extractCueAnchorChecks(c && c.t));
                const pulledEarlyHits = [];
                const pushedLateHits = [];
                for (let i = 0; i < cues.length; i += 1) {
                    const trCur = String(translations[cues[i].id] || '');
                    if (!trCur) continue;
                    const curSrc = String(cues[i].t || '');
                    const prevSrc = i > 0 ? String(cues[i - 1].t || '') : '';
                    const nextSrc = i + 1 < cues.length ? String(cues[i + 1].t || '') : '';
                    if (i + 1 < cues.length) {
                        const nextAnchors = cueAnchors[i + 1];
                        for (let a = 0; a < nextAnchors.length; a += 1) {
                            const chk = nextAnchors[a];
                            if (!chk.srcRe.test(curSrc) && !chk.srcRe.test(prevSrc) && chk.trRe.test(trCur)) {
                                const trNext = String(translations[cues[i + 1].id] || '');
                                const next2Src = i + 2 < cues.length ? String(cues[i + 2].t || '') : '';
                                if (!trNext || !chk.trRe.test(trNext) || chk.srcRe.test(next2Src)) {
                                    pulledEarlyHits.push(i);
                                    break;
                                }
                            }
                        }
                    }
                    if (i > 0) {
                        const prevAnchors = cueAnchors[i - 1];
                        for (let a = 0; a < prevAnchors.length; a += 1) {
                            const chk = prevAnchors[a];
                            if (!chk.srcRe.test(curSrc) && !chk.srcRe.test(nextSrc) && chk.trRe.test(trCur)) {
                                const trPrev = String(translations[cues[i - 1].id] || '');
                                const prev2Src = i >= 2 ? String(cues[i - 2].t || '') : '';
                                if (!trPrev || !chk.trRe.test(trPrev) || chk.srcRe.test(prev2Src)) {
                                    pushedLateHits.push(i - 1);
                                    break;
                                }
                            }
                        }
                    }
                }
                if (pulledEarlyHits.length >= 2) return Math.max(0, pulledEarlyHits[0] - 4);
                if (pushedLateHits.length >= 2) return Math.max(0, pushedLateHits[0] - 2);
                return -1;
            };

            // If a small subset of IDs were dropped OR an off-by-one cue shift occurred and pool headroom remains, repair cleanly
            let debugRetryPrompt = null;
            let debugRetryRawOutput = '';
            let shiftRepairedFromId = null;
            const shiftedStartIdx = detectShiftedStartIndex();
            const snap = getPoolUsageSnapshot(keyPool, Date.now(), effectiveModel);
            if (shiftedStartIdx >= 0 && snap.waitMs === 0 && !snap.dailyExhausted) {
                const repairSlice = cues.slice(shiftedStartIdx);
                shiftRepairedFromId = repairSlice[0] ? repairSlice[0].id : null;
                const REPAIR_CHUNK = 10;
                const repairRawParts = [];
                for (let rPos = 0; rPos < repairSlice.length; rPos += REPAIR_CHUNK) {
                    const chunkCues = repairSlice.slice(rPos, rPos + REPAIR_CHUNK);
                    const absStart = shiftedStartIdx + rPos;
                    const chunkPrev = absStart > 0
                        ? cues.slice(Math.max(0, absStart - 2), absStart).map((c) => String(c.t || '').replace(/\n/g, ' '))
                        : prevContext;
                    const absEnd = absStart + chunkCues.length;
                    const chunkNext = absEnd < cues.length
                        ? cues.slice(absEnd, Math.min(cues.length, absEnd + 2)).map((c) => String(c.t || '').replace(/\n/g, ' '))
                        : nextContext;
                    const chunkOpts = { ...promptOpts, requestRoster: false };
                    const chunkPayload = buildBatchPromptPayload(chunkCues, targetLangName, videoTitle, chunkPrev, chunkNext, channelName, chunkOpts);
                    if (!debugRetryPrompt) {
                        debugRetryPrompt = {
                            system: (chunkPayload && chunkPayload.systemInstruction && chunkPayload.systemInstruction.parts && chunkPayload.systemInstruction.parts[0] && chunkPayload.systemInstruction.parts[0].text) || '',
                            user: (chunkPayload && chunkPayload.contents && chunkPayload.contents[0] && chunkPayload.contents[0].parts && chunkPayload.contents[0].parts[0] && chunkPayload.contents[0].parts[0].text) || ''
                        };
                    }
                    const chunkRes = await callGeminiWithFailover(keyPool, effectiveModel, chunkPayload);
                    if (Array.isArray(chunkRes && chunkRes.attemptedKeys)) {
                        attemptedKeys.push(...chunkRes.attemptedKeys);
                    }
                    if (chunkRes && chunkRes.ok) {
                        const cRaw = extractTextFromResponse(chunkRes.data) || '';
                        repairRawParts.push(cRaw);
                        const cArr = parseTranslationArray(cRaw);
                        if (cArr) {
                            collectItems(cArr, translations, speakerTags, spokenTexts);
                        }
                    } else {
                        break;
                    }
                }
                debugRetryRawOutput = repairRawParts.join('\n---\n');
            }

            const missing = cues.filter(c => !(c.id in translations));
            const snapMissing = getPoolUsageSnapshot(keyPool, Date.now(), effectiveModel);
            if (missing.length > 0 && missing.length <= Math.max(8, Math.floor(cues.length * 0.25)) && snapMissing.waitMs === 0 && !snapMissing.dailyExhausted) {
                const retryPayload = buildBatchPromptPayload(missing, targetLangName, videoTitle, prevContext, nextContext, channelName, { ...promptOpts, requestRoster: false });
                if (!debugRetryPrompt) {
                    debugRetryPrompt = {
                        system: (retryPayload && retryPayload.systemInstruction && retryPayload.systemInstruction.parts && retryPayload.systemInstruction.parts[0] && retryPayload.systemInstruction.parts[0].text) || '',
                        user: (retryPayload && retryPayload.contents && retryPayload.contents[0] && retryPayload.contents[0].parts && retryPayload.contents[0].parts[0] && retryPayload.contents[0].parts[0].text) || ''
                    };
                }
                const retry = await callGeminiWithFailover(keyPool, effectiveModel, retryPayload);
                if (Array.isArray(retry && retry.attemptedKeys)) {
                    attemptedKeys.push(...retry.attemptedKeys);
                }
                if (retry.ok) {
                    const mRaw = extractTextFromResponse(retry.data) || '';
                    debugRetryRawOutput = debugRetryRawOutput ? `${debugRetryRawOutput}\n---\n${mRaw}` : mRaw;
                    const retryArr = parseTranslationArray(mRaw);
                    if (retryArr) {
                        collectItems(retryArr, translations, speakerTags, spokenTexts);
                    }
                }
            }

            return {
                ok: true,
                model: effectiveModel,
                ...(fallbackMeta || {}),
                translations,
                speakerTags,
                spokenTexts,
                speakerRoster: extractedRoster,
                latencyMs: first.elapsedMs,
                usedKeyIndex: first.usedKeyIndex,
                usedKeyTail: first.usedKeyTail,
                attemptedKeys,
                matchedCount: cues.filter(c => c.id in translations).length,
                totalCount: cues.length,
                usage: getPoolUsageSnapshot(keyPool, Date.now(), effectiveModel),
                debugPrompt,
                debugRawOutput: rawText || '',
                ...(shiftRepairedFromId !== null ? { shiftRepairedFromId } : {}),
                ...(debugRetryPrompt ? { debugRetryPrompt, debugRetryRawOutput } : {})
            };
        } catch (err) {
            return { ok: false, code: 'network', message: err && err.message ? err.message : 'Network error' };
        }
    }

    function readConfiguredKeysFromStorage() {
        if (!hasExtStorage) return Promise.resolve([]);
        return extStorageGet({ geminiApiKey: '', geminiBackupKeys: [] })
            .then((res) => normalizeKeyPool(res && res.geminiApiKey, res && res.geminiBackupKeys));
    }

    async function handleGetUsage(msg) {
        await loadUsageState();
        let pool = Array.isArray(msg && msg.apiKeys) && msg.apiKeys.length > 0
            ? normalizeKeyPool(msg.apiKeys)
            : normalizeKeyPool(msg && msg.apiKey, msg && msg.backupKeys);
        if (pool.length === 0) {
            pool = await readConfiguredKeysFromStorage();
        }
        let targetModel = msg && msg.model ? msg.model : '';
        if (!targetModel && hasExtStorage) {
            const st = await extStorageGet({ geminiModel: DEFAULT_GEMINI_MODEL });
            targetModel = (st && st.geminiModel) || DEFAULT_GEMINI_MODEL;
        }
        const normModel = normalizeGeminiModelId(targetModel);
        return { ok: true, model: normModel, usage: getPoolUsageSnapshot(pool, Date.now(), normModel) };
    }

    function resetUsageForTesting() {
        usageLoaded = true;
        usageStore = { version: 2, byKey: {} };
    }

    const DUB_OFFSCREEN_PATH = 'tts-offscreen.html';
    const DUB_IDLE_UNLOAD_MS = 15 * 60 * 1000;
    const DUB_IDLE_UNLOAD_PERF_MS = 5 * 60 * 1000;
    const DUB_IDLE_UNLOAD_LIVE_MS = 30 * 60 * 1000;
    const DUB_WEBGPU_STATE_KEY = 'fysDubWebGpuState';
    const DUB_SW_KEEPALIVE_INTERVAL_MS = 18000;
    const YOUTUBE_VIDEO_URL_RE = /^https:\/\/(?:www\.|m\.)?youtube\.com\/(?:watch|shorts\/|live\/)/i;
    let dubPerformanceMode = false;
    let dubLiveTranslateEnabled = false;
    let dubSettingsLoaded = false;
    let dubOffscreenPromise = null;
    let dubDisposePromise = null;
    let dubIdleTimer = null;
    let dubSwKeepAliveCount = 0;
    let dubSwKeepAliveTimer = null;
    let dubDispatchSeq = 0;
    let dubSessionEpoch = 0;
    const dubTabLatestState = new Map();
    const dubTabControlQueues = new Map();
    const activeDubTabIds = new Set();
    let claimedDubOwnerTabId = null;

    const hasOffscreenApi = Boolean(rawExtApi && rawExtApi.offscreen && typeof rawExtApi.offscreen.createDocument === 'function');
    function hasDirectOffscreenEngine() {
        return typeof globalThis.__fysDirectOffscreenDispatch === 'function';
    }
    let localTtsAssetsPromise = null;
    function detectLocalTtsAssets() {
        if (localTtsAssetsPromise) return localTtsAssetsPromise;
        localTtsAssetsPromise = (async () => {
            if (hasDirectOffscreenEngine() && !hasOffscreenApi) return false;
            if (!rawExtApi || !rawExtApi.runtime || typeof rawExtApi.runtime.getURL !== 'function' || typeof fetch !== 'function') {
                return true;
            }
            const lexUrl = String(rawExtApi.runtime.getURL('src/tr-tts-lexicon.js') || '');
            if (!/^(?:chrome|moz)-extension:\/\//i.test(lexUrl)) {
                return true;
            }
            try {
                const rLex = await fetch(lexUrl);
                if (!rLex || !rLex.ok) return false;
                const cfgUrl = String(rawExtApi.runtime.getURL('tts/supertonic3/tts.json') || '');
                const rCfg = await fetch(cfgUrl);
                return Boolean(rCfg && rCfg.ok);
            } catch (_e) {
                return false;
            }
        })();
        return localTtsAssetsPromise;
    }

    function getCurrentExtVersion() {
        try {
            if (rawExtApi && rawExtApi.runtime && typeof rawExtApi.runtime.getManifest === 'function') {
                const mf = rawExtApi.runtime.getManifest();
                return (mf && mf.version) ? String(mf.version) : '';
            }
        } catch (_e) { }
        return '';
    }

    function createDefaultDubWebGpuState() {
        return {
            forceWasm: false,
            pendingProbe: false,
            crashCount: 0,
            lastCrashAt: 0,
            appVersion: getCurrentExtVersion()
        };
    }

    let dubWebGpuState = createDefaultDubWebGpuState();
    let dubWebGpuStateLoaded = false;

    const dubWebGpuStatePromise = hasExtStorage
        ? extStorageGet({ [DUB_WEBGPU_STATE_KEY]: null }).then((stored) => {
            const raw = stored && stored[DUB_WEBGPU_STATE_KEY];
            const curVer = getCurrentExtVersion();
            if (raw && typeof raw === 'object') {
                // Re-allow WebGPU probing after an extension version update
                if (curVer && raw.appVersion && raw.appVersion !== curVer) {
                    dubWebGpuState = createDefaultDubWebGpuState();
                } else {
                    dubWebGpuState = {
                        forceWasm: Boolean(raw.forceWasm),
                        pendingProbe: Boolean(raw.pendingProbe),
                        crashCount: Number(raw.crashCount) || 0,
                        lastCrashAt: Number(raw.lastCrashAt) || 0,
                        appVersion: curVer || String(raw.appVersion || '')
                    };
                }
            }
            dubWebGpuStateLoaded = true;
        }).catch(() => { dubWebGpuStateLoaded = true; })
        : Promise.resolve().then(() => { dubWebGpuStateLoaded = true; });

    async function ensureDubWebGpuStateLoaded() {
        if (!dubWebGpuStateLoaded) {
            await dubWebGpuStatePromise;
        }
        return dubWebGpuState;
    }

    async function saveDubWebGpuState(patch) {
        await ensureDubWebGpuStateLoaded();
        dubWebGpuState = {
            ...dubWebGpuState,
            ...patch,
            appVersion: getCurrentExtVersion() || dubWebGpuState.appVersion || ''
        };
        await extStorageSetAsync({ [DUB_WEBGPU_STATE_KEY]: { ...dubWebGpuState } });
        return dubWebGpuState;
    }

    function isChannelClosedErrorMessage(errOrMsg) {
        const msg = (errOrMsg && errOrMsg.message ? errOrMsg.message : String(errOrMsg || '')).toLowerCase();
        return msg.includes('message channel closed')
            || msg.includes('message port closed')
            || msg.includes('receiving end does not exist')
            || msg.includes('could not establish connection')
            || msg.includes('disconnected port');
    }

    function pingDubSwKeepAlive() {
        try {
            if (rawExtApi && rawExtApi.runtime && typeof rawExtApi.runtime.getPlatformInfo === 'function') {
                const p = rawExtApi.runtime.getPlatformInfo(() => {
                    void (rawExtApi.runtime && rawExtApi.runtime.lastError);
                });
                if (p && typeof p.catch === 'function') p.catch(() => { });
            }
        } catch (_e) { }
        hasDubOffscreenDocument().catch(() => false);
    }

    function scheduleNextDubSwKeepAlivePing() {
        if (dubSwKeepAliveCount <= 0 || dubSwKeepAliveTimer) return;
        dubSwKeepAliveTimer = setTimeout(() => {
            dubSwKeepAliveTimer = null;
            if (dubSwKeepAliveCount <= 0) return;
            pingDubSwKeepAlive();
            scheduleNextDubSwKeepAlivePing();
        }, DUB_SW_KEEPALIVE_INTERVAL_MS);
        if (dubSwKeepAliveTimer && typeof dubSwKeepAliveTimer.unref === 'function') {
            dubSwKeepAliveTimer.unref();
        }
    }

    /**
     * Keeps the MV3 Service Worker active across >30s cold ONNX/WASM initialization or downloads
     * so long offscreen responses never die mid-flight at Chromium's 30s idle ceiling.
     */
    async function withDubSwKeepAlive(workFn) {
        dubSwKeepAliveCount += 1;
        if (dubSwKeepAliveCount === 1) {
            scheduleNextDubSwKeepAlivePing();
        }
        try {
            return await workFn();
        } finally {
            dubSwKeepAliveCount = Math.max(0, dubSwKeepAliveCount - 1);
            if (dubSwKeepAliveCount === 0 && dubSwKeepAliveTimer) {
                clearTimeout(dubSwKeepAliveTimer);
                dubSwKeepAliveTimer = null;
            }
        }
    }

    function isYouTubeVideoUrl(url) {
        return YOUTUBE_VIDEO_URL_RE.test(String(url || ''));
    }

    /**
     * Queries all currently open tab IDs without requiring the broad `tabs` permission.
     */
    function queryAllOpenTabIds() {
        return new Promise((resolve) => {
            if (!rawExtApi || !rawExtApi.tabs || typeof rawExtApi.tabs.query !== 'function') {
                resolve(null);
                return;
            }
            try {
                let settled = false;
                const done = (tabs) => {
                    if (settled) return;
                    settled = true;
                    if (!Array.isArray(tabs)) {
                        resolve(null);
                        return;
                    }
                    const ids = new Set();
                    for (let i = 0; i < tabs.length; i += 1) {
                        const t = tabs[i];
                        if (t && typeof t.id === 'number') ids.add(t.id);
                    }
                    resolve(ids);
                };
                const maybePromise = rawExtApi.tabs.query({}, (tabs) => {
                    if (globalThis.chrome && globalThis.chrome.runtime && globalThis.chrome.runtime.lastError) {
                        done(null);
                        return;
                    }
                    done(tabs);
                });
                if (maybePromise && typeof maybePromise.then === 'function') {
                    maybePromise.then(done).catch(() => done(null));
                }
            } catch (_e) {
                resolve(null);
            }
        });
    }

    /**
     * Releases Live audio PCM cache and closes the offscreen renderer process immediately
     * when no active dubbing tab remains open.
     */
    async function reclaimDubResourcesForTab(tabId) {
        if (typeof tabId === 'number') {
            dubTabLatestState.delete(tabId);
            activeDubTabIds.delete(tabId);
            if (claimedDubOwnerTabId === tabId) claimedDubOwnerTabId = null;
        }
        if (!rawExtApi || !rawExtApi.offscreen || !(await hasDubOffscreenDocument())) {
            return { ok: true, closed: false };
        }
        const openTabIds = await queryAllOpenTabIds();
        if (openTabIds instanceof Set) {
            for (const trackedId of Array.from(activeDubTabIds)) {
                if (!openTabIds.has(trackedId)) {
                    activeDubTabIds.delete(trackedId);
                    dubTabLatestState.delete(trackedId);
                }
            }
        }
        if (activeDubTabIds.size === 0) {
            await forwardToDubOffscreen('LIVE_TRANSLATE_STOP', { clearCache: true, abortPrefetches: true }, null).catch(() => { });
            await closeDubOffscreenDocument();
            if (hasExtStorage && typeof rawExtApi.storage.local.set === 'function') {
                try { rawExtApi.storage.local.set({ voiceDubEnabled: false }); } catch (_e) { }
            }
            return { ok: true, closed: true };
        }
        return { ok: true, closed: false };
    }

    const dubSettingsPromise = hasExtStorage
        ? extStorageGet({ dubPerformanceMode: false, dubLiveTranslate: false }).then((stored) => {
            if (stored && stored.dubPerformanceMode !== undefined) {
                dubPerformanceMode = Boolean(stored.dubPerformanceMode);
            }
            if (stored && stored.dubLiveTranslate !== undefined) {
                dubLiveTranslateEnabled = Boolean(stored.dubLiveTranslate);
            }
            dubSettingsLoaded = true;
        }).catch(() => { dubSettingsLoaded = true; })
        : Promise.resolve().then(() => { dubSettingsLoaded = true; });

    function clearDubIdleUnload() {
        if (dubIdleTimer) {
            clearTimeout(dubIdleTimer);
            dubIdleTimer = null;
        }
    }

    function scheduleDubIdleUnload(delayMs) {
        if (!rawExtApi || !rawExtApi.offscreen) return;
        const scheduledEpoch = dubSessionEpoch;
        if (!Number.isFinite(delayMs) && !dubSettingsLoaded) {
            dubSettingsPromise.then(() => {
                if (scheduledEpoch === dubSessionEpoch) {
                    scheduleDubIdleUnload();
                }
            }).catch(() => { });
            return;
        }
        const effectiveDelay = Number.isFinite(delayMs)
            ? delayMs
            : (dubLiveTranslateEnabled
                ? DUB_IDLE_UNLOAD_LIVE_MS
                : (dubPerformanceMode ? DUB_IDLE_UNLOAD_PERF_MS : DUB_IDLE_UNLOAD_MS));
        clearDubIdleUnload();
        dubIdleTimer = setTimeout(async () => {
            dubIdleTimer = null;
            if (scheduledEpoch !== dubSessionEpoch) return;
            // Never wipe cached Live dubbing audio while an active YouTube dubbing tab is still open
            // (e.g. user paused and went AFK for 30+ minutes); verify tab liveness before unloading.
            if (dubLiveTranslateEnabled && activeDubTabIds.size > 0 && rawExtApi && rawExtApi.tabs && typeof rawExtApi.tabs.get === 'function') {
                let anyAlive = false;
                for (const tid of Array.from(activeDubTabIds)) {
                    const alive = await new Promise((resolve) => {
                        try {
                            const maybeP = rawExtApi.tabs.get(tid, (tabObj) => {
                                const err = rawExtApi.runtime && rawExtApi.runtime.lastError;
                                resolve(Boolean(!err && tabObj && tabObj.id === tid));
                            });
                            if (maybeP && typeof maybeP.then === 'function') {
                                maybeP.then((tabObj) => resolve(Boolean(tabObj && tabObj.id === tid))).catch(() => resolve(false));
                            }
                        } catch (_e) {
                            resolve(false);
                        }
                    });
                    if (alive) {
                        anyAlive = true;
                    } else {
                        activeDubTabIds.delete(tid);
                    }
                }
                if (anyAlive) {
                    scheduleDubIdleUnload();
                    return;
                }
            }
            if (scheduledEpoch === dubSessionEpoch) {
                await closeDubOffscreenDocument();
            }
        }, effectiveDelay);
    }

    async function hasDubOffscreenDocument() {
        if (hasDirectOffscreenEngine() && !hasOffscreenApi) return true;
        if (!rawExtApi || !rawExtApi.offscreen) return false;
        if (typeof globalThis.chrome !== 'undefined' && globalThis.chrome.runtime && typeof globalThis.chrome.runtime.getContexts === 'function') {
            const offUrl = globalThis.chrome.runtime.getURL(DUB_OFFSCREEN_PATH);
            const ctxs = await globalThis.chrome.runtime.getContexts({
                contextTypes: ['OFFSCREEN_DOCUMENT'],
                documentUrls: [offUrl]
            });
            return Array.isArray(ctxs) && ctxs.length > 0;
        }
        if (typeof rawExtApi.offscreen.hasDocument === 'function') {
            return rawExtApi.offscreen.hasDocument();
        }
        return false;
    }

    async function closeDubOffscreenDocument(options) {
        clearDubIdleUnload();
        const keepPendingProbe = Boolean(options && options.keepPendingProbe);
        if (!keepPendingProbe) {
            await ensureDubWebGpuStateLoaded().catch(() => { });
            if (dubWebGpuState.pendingProbe) {
                await saveDubWebGpuState({ pendingProbe: false }).catch(() => { });
            }
        }
        if (!rawExtApi || !rawExtApi.offscreen || typeof rawExtApi.offscreen.closeDocument !== 'function') {
            if (hasDirectOffscreenEngine()) {
                try {
                    await globalThis.__fysDirectOffscreenDispatch({ target: 'fys-offscreen', action: 'DISPOSE' });
                } catch (_e) { }
            }
            dubTabLatestState.clear();
            dubTabControlQueues.clear();
            activeDubTabIds.clear();
            return { ok: true };
        }
        if (dubDisposePromise) return dubDisposePromise;
        const closeEpoch = ++dubSessionEpoch;

        dubDisposePromise = (async () => {
            if (dubOffscreenPromise) {
                try { await dubOffscreenPromise; } catch (e) { }
            }
            if (closeEpoch !== dubSessionEpoch) return { ok: true, aborted: true };
            if (!(await hasDubOffscreenDocument())) return { ok: true };
            try {
                await Promise.race([
                    globalThis.chrome.runtime.sendMessage({ target: 'fys-offscreen', action: 'DISPOSE' }).catch(() => { }),
                    new Promise((resolve) => setTimeout(resolve, 600))
                ]);
            } catch (e) { }
            if (closeEpoch !== dubSessionEpoch) return { ok: true, aborted: true };
            try {
                if (await hasDubOffscreenDocument()) {
                    await rawExtApi.offscreen.closeDocument();
                }
            } catch (e) { }
            dubTabLatestState.clear();
            dubTabControlQueues.clear();
            activeDubTabIds.clear();
            return { ok: true };
        })();

        try {
            return await dubDisposePromise;
        } finally {
            dubDisposePromise = null;
        }
    }

    async function ensureDubOffscreenDocument() {
        if (!rawExtApi || !rawExtApi.offscreen || typeof rawExtApi.offscreen.createDocument !== 'function') {
            return false;
        }
        if (dubDisposePromise) {
            try { await dubDisposePromise; } catch (e) { }
        }
        if (await hasDubOffscreenDocument()) return true;
        if (dubOffscreenPromise) return dubOffscreenPromise;

        dubOffscreenPromise = (async () => {
            try {
                await rawExtApi.offscreen.createDocument({
                    url: DUB_OFFSCREEN_PATH,
                    reasons: [rawExtApi.offscreen.Reason.AUDIO_PLAYBACK],
                    justification: 'Synthesize and play local Turkish EMA Lightning voiceover aligned to YouTube subtitle cues'
                });
                return true;
            } catch (err) {
                const msg = err && err.message ? err.message.toLowerCase() : '';
                if (msg.includes('single offscreen document')) return true;
                throw err;
            } finally {
                dubOffscreenPromise = null;
            }
        })();

        return dubOffscreenPromise;
    }

    async function forwardToDubOffscreen(action, msg, sender) {
        const directMode = !hasOffscreenApi && hasDirectOffscreenEngine();
        if (!hasOffscreenApi && !directMode) {
            return { ok: false, supported: false };
        }
        if (action === 'DISPOSE') {
            return closeDubOffscreenDocument();
        }
        dubSessionEpoch += 1;
        if (msg && msg.performanceMode !== undefined) {
            dubPerformanceMode = Boolean(msg.performanceMode);
        }
        if (action === 'LIVE_TRANSLATE_PREFETCH' || action === 'LIVE_TRANSLATE_PLAY' || action === 'LIVE_TRANSLATE_STOP' || action === 'LIVE_ANALYZE_SPEAKERS') {
            dubLiveTranslateEnabled = true;
        }
        if (
            action === 'PLAY' || action === 'PREFETCH' || action === 'RESUME' || action === 'PREPARE'
            || action === 'SET_VOICE' || action === 'EMBED_SPEAKERS' || action === 'CLASSIFY_GENDER'
            || action === 'MDX_PREPARE' || action === 'MDX_SEPARATE' || action === 'STOP' || action === 'PAUSE'
            || action === 'LIVE_TRANSLATE_PREFETCH' || action === 'LIVE_TRANSLATE_PLAY' || action === 'LIVE_TRANSLATE_STOP'
            || action === 'LIVE_ANALYZE_SPEAKERS'
        ) {
            scheduleDubIdleUnload();
        }

        const tabId = sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : (msg && msg.tabId);
        const stateKey = tabId !== undefined ? tabId : '__global';
        const isOrderedControl = (
            action === 'PLAY' || action === 'LIVE_TRANSLATE_PLAY' || action === 'PAUSE'
            || action === 'STOP' || action === 'LIVE_TRANSLATE_STOP' || action === 'RESUME' || action === 'SET_VOICE'
        );
        let playSeq = 0;

        if (
            typeof tabId === 'number'
            && (action === 'PREPARE' || action === 'PREFETCH' || action === 'PLAY' || action === 'RESUME'
                || action === 'MDX_PREPARE' || action === 'MDX_SEPARATE'
                || action === 'LIVE_TRANSLATE_PREFETCH' || action === 'LIVE_TRANSLATE_PLAY'
                || action === 'LIVE_ANALYZE_SPEAKERS')
        ) {
            activeDubTabIds.add(tabId);
        }

        if (isOrderedControl) {
            playSeq = ++dubDispatchSeq;
            dubTabLatestState.set(stateKey, { action, seq: playSeq });
        }

        const dispatchCore = async () => {
            if (isOrderedControl) {
                const latest = dubTabLatestState.get(stateKey);
                if (latest && latest.seq !== playSeq) {
                    if (action === 'PLAY' || action === 'LIVE_TRANSLATE_PLAY' || action === 'RESUME') {
                        return { ok: false, stale: true };
                    }
                    if ((action === 'STOP' || action === 'LIVE_TRANSLATE_STOP' || action === 'PAUSE')
                        && (latest.action === 'PLAY' || latest.action === 'LIVE_TRANSLATE_PLAY' || latest.action === 'RESUME')) {
                        // Never let an older stop/pause race behind and kill a newer play/resume
                        return { ok: true, supersededByPlay: true };
                    }
                }
            }

            if (directMode) {
                if (action === 'PLAY' || action === 'LIVE_TRANSLATE_PLAY' || action === 'RESUME') {
                    const latest = dubTabLatestState.get(stateKey);
                    if (latest && latest.seq !== playSeq) {
                        return { ok: false, stale: true };
                    }
                }
            } else if (action === 'STOP' || action === 'LIVE_TRANSLATE_STOP' || action === 'LIVE_VOICE_PREVIEW_STOP' || action === 'LIVE_PRUNE_CACHE' || action === 'PAUSE' || action === 'SET_VOLUME' || action === 'SET_VOICE' || action === 'SET_PERF_MODE' || action === 'MDX_DISPOSE' || action === 'SPEAKER_DISPOSE') {
                if (dubOffscreenPromise) {
                    try { await dubOffscreenPromise; } catch (e) { }
                }
                const exists = await hasDubOffscreenDocument();
                if (!exists) return { ok: true, offscreenMissing: true };
            } else {
                const ready = await ensureDubOffscreenDocument();
                if (!ready) return { ok: false, supported: false };
                if (action === 'PLAY' || action === 'LIVE_TRANSLATE_PLAY' || action === 'RESUME') {
                    const latest = dubTabLatestState.get(stateKey);
                    if (latest && latest.seq !== playSeq) {
                        return { ok: false, stale: true };
                    }
                }
            }

            let attemptForceWasm = false;
            if (action === 'PREPARE') {
                await ensureDubWebGpuStateLoaded();
                if (dubWebGpuState.pendingProbe && !dubWebGpuState.forceWasm) {
                    // Previous PREPARE died before completion (e.g. simultaneous offscreen + SW crash): promote to WASM fallback.
                    await saveDubWebGpuState({
                        forceWasm: true,
                        pendingProbe: false,
                        crashCount: (dubWebGpuState.crashCount || 0) + 1,
                        lastCrashAt: Date.now()
                    });
                }
                attemptForceWasm = Boolean(dubWebGpuState.forceWasm || (msg && msg.forceWasm));
                if (!attemptForceWasm) {
                    await saveDubWebGpuState({ pendingProbe: true });
                }
            }

            const buildPayload = (forceWasmFlag) => ({
                target: 'fys-offscreen',
                action,
                tabId,
                text: msg && msg.text,
                cueIdx: msg && msg.cueIdx,
                targetDurationSec: msg && msg.targetDurationSec,
                playGeneration: msg && msg.playGeneration,
                keepContinuation: Boolean(msg && msg.keepContinuation),
                dubGain: msg && msg.dubGain,
                voice: msg && msg.voice,
                speakerTempo: msg && msg.speakerTempo,
                cues: msg && msg.cues,
                audioWindow: msg && msg.audioWindow,
                computeAcoustics: Boolean(msg && msg.computeAcoustics),
                inlineGenderCount: Number(msg && msg.inlineGenderCount) || 0,
                warmSpeakers: Boolean(msg && msg.warmSpeakers),
                warmGender: msg && msg.warmGender !== false,
                forceWasm: Boolean(forceWasmFlag),
                performanceMode: msg && msg.performanceMode !== undefined ? Boolean(msg.performanceMode) : dubPerformanceMode,
                genderItems: msg && msg.genderItems,
                pcmB64: msg && msg.pcmB64,
                sampleRate: msg && msg.sampleRate,
                slotIdx: msg && msg.slotIdx,
                startSec: msg && msg.startSec,
                outSamples: msg && msg.outSamples,
                segKey: msg && msg.segKey,
                segIdx: msg && msg.segIdx,
                targetLang: msg && msg.targetLang,
                targetLangName: msg && msg.targetLangName,
                sourceLangName: msg && msg.sourceLangName,
                apiKeys: msg && msg.apiKeys,
                segmentDurationSec: msg && msg.segmentDurationSec,
                maxFitDurationSec: msg && msg.maxFitDurationSec,
                startOffsetSec: msg && msg.startOffsetSec,
                startDelaySec: msg && msg.startDelaySec,
                segStartSec: msg && msg.segStartSec,
                segEndSec: msg && msg.segEndSec,
                mediaTimeSec: msg && msg.mediaTimeSec,
                sentWallMs: msg && msg.sentWallMs,
                playbackRate: msg && msg.playbackRate,
                cueOffsetSec: Number(msg && msg.cueOffsetSec) || 0,
                fullWindowSec: Number(msg && msg.fullWindowSec) || 0,
                replayAfterPause: Boolean(msg && msg.replayAfterPause),
                clearPausedClip: Boolean(msg && msg.clearPausedClip),
                forceRestart: Boolean(msg && msg.forceRestart),
                minKeepSec: msg && msg.minKeepSec,
                voiceName: msg && msg.voiceName,
                liveModel: msg && msg.liveModel,
                speakerCountMode: msg && msg.speakerCountMode,
                speakerLabel: msg && typeof msg.speakerLabel === 'string' ? String(msg.speakerLabel).slice(0, 180) : '',
                segmentBounds: Array.isArray(msg && msg.segmentBounds) ? msg.segmentBounds : undefined,
                sensitiveSpeech: Boolean(msg && msg.sensitiveSpeech),
                scriptMode: msg && typeof msg.scriptMode === 'string' ? msg.scriptMode : 'audio',
                guidedScript: msg && typeof msg.guidedScript === 'string' ? String(msg.guidedScript).slice(0, 600) : '',
                cueTextHint: msg && msg.cueTextHint ? String(msg.cueTextHint).slice(0, 260) : '',
                prevCueText: msg && msg.prevCueText ? String(msg.prevCueText).slice(0, 140) : '',
                windowStartSec: msg && msg.windowStartSec,
                needGender: msg && msg.needGender,
                expectedGender: msg && msg.expectedGender,
                expectedGenderConfidence: msg && msg.expectedGenderConfidence,
                fallbackVoiceName: msg && msg.fallbackVoiceName,
                forceRefresh: Boolean(msg && msg.forceRefresh),
                abortPrefetches: msg && msg.abortPrefetches,
                clearCache: Boolean(msg && msg.clearCache)
            });

            if (directMode) {
                return globalThis.__fysDirectOffscreenDispatch(buildPayload(attemptForceWasm));
            }
            if (action !== 'PREPARE' && action !== 'MDX_PREPARE' && action !== 'MDX_SEPARATE') {
                return globalThis.chrome.runtime.sendMessage(buildPayload(attemptForceWasm));
            }

            try {
                const resp = await globalThis.chrome.runtime.sendMessage(buildPayload(attemptForceWasm));
                if (action === 'PREPARE' && dubWebGpuState.pendingProbe) {
                    await saveDubWebGpuState({ pendingProbe: false });
                }
                return resp;
            } catch (err) {
                const offAlive = await hasDubOffscreenDocument().catch(() => false);
                const channelDied = isChannelClosedErrorMessage(err) || !offAlive;
                if (action === 'PREPARE') {
                    if (channelDied && !attemptForceWasm) {
                        await saveDubWebGpuState({
                            forceWasm: true,
                            pendingProbe: false,
                            crashCount: (dubWebGpuState.crashCount || 0) + 1,
                            lastCrashAt: Date.now()
                        });
                        await closeDubOffscreenDocument().catch(() => { });
                        if (typeof tabId === 'number') {
                            activeDubTabIds.add(tabId);
                        }
                        const retryReady = await ensureDubOffscreenDocument();
                        if (!retryReady) return { ok: false, supported: false };
                        try {
                            const retryResp = await globalThis.chrome.runtime.sendMessage(buildPayload(true));
                            if (retryResp && typeof retryResp === 'object') {
                                return { ...retryResp, webgpuRecoveredToWasm: Boolean(retryResp.ok) };
                            }
                            return retryResp;
                        } catch (retryErr) {
                            return {
                                ok: false,
                                code: 'network',
                                reason: 'webgpu_crashed',
                                message: 'Tarayıcı WebGPU/grafik süreci çöktü; CPU (WASM) yedeği de tamamlanamadı. Tekrar deneyin.'
                            };
                        }
                    }
                    if (dubWebGpuState.pendingProbe) {
                        await saveDubWebGpuState({ pendingProbe: false });
                    }
                    if (channelDied) {
                        return {
                            ok: false,
                            code: 'network',
                            reason: 'channel_closed',
                            message: 'Ses motoru başlatılırken arka plan bağlantısı kapandı. Sayfayı yenileyip tekrar deneyin.'
                        };
                    }
                    throw err;
                }
                if (channelDied) {
                    return {
                        ok: false,
                        reason: 'webgpu_crashed',
                        message: 'MDX-Net WebGPU başlatılırken tarayıcı grafik süreci çöktü; AI Vokal Silme kapatıldı.'
                    };
                }
                throw err;
            }
        };

        const needsKeepAlive = (
            action === 'PREPARE' || action === 'MDX_PREPARE'
            || action === 'EMBED_SPEAKERS' || action === 'CLASSIFY_GENDER'
            || action === 'LIVE_TRANSLATE_PREFETCH' || action === 'LIVE_TRANSLATE_PLAY'
            || action === 'LIVE_ANALYZE_SPEAKERS'
        );
        const dispatchNow = needsKeepAlive
            ? () => withDubSwKeepAlive(dispatchCore)
            : dispatchCore;

        if (!isOrderedControl) {
            return dispatchNow();
        }
        const prevQueue = dubTabControlQueues.get(stateKey) || Promise.resolve();
        const nextPromise = prevQueue.catch(() => { }).then(dispatchNow);
        // Never allow a cold multi-second LIVE_TRANSLATE_PLAY WebSocket wait to head-of-line block
        // subsequent PAUSE / STOP / RESUME control messages once dispatchNow has sent the message.
        let gateTimer = null;
        const queueGate = action === 'LIVE_TRANSLATE_PLAY'
            ? Promise.race([
                nextPromise.catch(() => { }),
                new Promise((resolve) => {
                    gateTimer = setTimeout(resolve, 120);
                    if (gateTimer && typeof gateTimer.unref === 'function') gateTimer.unref();
                })
            ]).finally(() => {
                if (gateTimer) {
                    clearTimeout(gateTimer);
                    gateTimer = null;
                }
            })
            : nextPromise;
        const tailSentinel = queueGate.then(() => {
            if (dubTabControlQueues.get(stateKey) === tailSentinel) {
                dubTabControlQueues.delete(stateKey);
            }
        }).catch(() => {
            if (dubTabControlQueues.get(stateKey) === tailSentinel) {
                dubTabControlQueues.delete(stateKey);
            }
        });
        dubTabControlQueues.set(stateKey, tailSentinel);
        return nextPromise;
    }

    async function forwardDubEventToTab(msg) {
        scheduleDubIdleUnload();
        if (typeof msg.tabId === 'number' && rawExtApi && rawExtApi.tabs && typeof rawExtApi.tabs.sendMessage === 'function') {
            try {
                await rawExtApi.tabs.sendMessage(msg.tabId, {
                    type: 'DUB_EVENT',
                    event: msg.event,
                    reason: msg.reason,
                    cueIdx: msg.cueIdx,
                    playGeneration: msg.playGeneration,
                    pct: msg.pct,
                    received: msg.received,
                    total: msg.total,
                    message: msg.message,
                    keyIndex: msg.keyIndex,
                    totalKeys: msg.totalKeys,
                    totalTokens: msg.totalTokens,
                    outputText: msg.outputText,
                    inputText: msg.inputText,
                    statusText: msg.statusText,
                    isError: Boolean(msg.isError)
                });
            } catch (e) { }
        }
        return { ok: true };
    }
    globalThis.__fysForwardDubEventToTab = forwardDubEventToTab;

    async function fetchJsonWithTimeout(url, timeoutMs = 4500) {
        const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
        try {
            const resp = await fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
            if (!resp || !resp.ok) return null;
            return await resp.json();
        } catch (_e) {
            return null;
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    const wordLookupCache = new Map();
    const WORD_LOOKUP_CACHE_MAX = 150;

    function rememberWordLookup(cacheKey, value) {
        if (wordLookupCache.has(cacheKey)) wordLookupCache.delete(cacheKey);
        wordLookupCache.set(cacheKey, value);
        if (wordLookupCache.size > WORD_LOOKUP_CACHE_MAX) {
            const oldestKey = wordLookupCache.keys().next().value;
            if (oldestKey !== undefined) wordLookupCache.delete(oldestKey);
        }
    }

    /**
     * Free-API-only contextual word dictionary/translator (never uses Gemini API quota).
     * Uses public translate gtx endpoint + Free Dictionary API + MyMemory fallback, with LRU cache.
     */
    async function handleLookupWord(msg) {
        const word = String((msg && msg.word) || '').trim().slice(0, 64);
        const rawSrc = String((msg && msg.sourceLang) || 'auto').split('-')[0].toLowerCase() || 'auto';
        let pairTgt = String((msg && msg.targetLang) || 'tr').split('-')[0].toLowerCase() || 'tr';
        if (!word) return { ok: false, error: 'Empty word' };

        const pairSrc = (rawSrc && rawSrc !== 'auto') ? rawSrc : 'auto';
        // If clicked subtitle line is already in targetLang, translate to English (or show EN definition)
        if (pairSrc !== 'auto' && pairSrc === pairTgt) {
            pairTgt = 'en';
        }
        if (pairTgt === 'auto') pairTgt = 'en';

        const cacheKey = `${pairSrc}|${pairTgt}|${word.toLowerCase()}`;
        if (wordLookupCache.has(cacheKey)) {
            return wordLookupCache.get(cacheKey);
        }

        let translation = '';
        let definition = '';
        let partOfSpeech = '';
        let phonetic = '';
        let equivalents = [];
        let detectedSrc = pairSrc;

        // 1. Primary fast free translator + dictionary equivalents (Google Translate public gtx, ~80-140ms)
        if (!(pairSrc === 'en' && pairTgt === 'en')) {
            const gtxUrl = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(pairSrc)}&tl=${encodeURIComponent(pairTgt)}&dt=t&dt=bd&q=${encodeURIComponent(word)}`;
            const gtx = await fetchJsonWithTimeout(gtxUrl, 4000);
            if (Array.isArray(gtx)) {
                if (Array.isArray(gtx[0])) {
                    const joined = gtx[0]
                        .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
                        .join('')
                        .trim();
                    if (joined) translation = joined;
                }
                if (typeof gtx[2] === 'string' && gtx[2]) {
                    detectedSrc = gtx[2].split('-')[0].toLowerCase();
                }
                if (Array.isArray(gtx[1]) && gtx[1][0]) {
                    const firstGroup = gtx[1][0];
                    if (typeof firstGroup[0] === 'string') partOfSpeech = firstGroup[0].trim();
                    if (Array.isArray(firstGroup[1])) {
                        equivalents = firstGroup[1]
                            .map((s) => String(s || '').trim())
                            .filter((s) => s && s.toLowerCase() !== translation.toLowerCase())
                            .slice(0, 5);
                    }
                }
            }
        }

        // 2. Fallback to MyMemory if gtx did not return a translation
        if (!translation && pairSrc !== pairTgt) {
            const mmSrc = pairSrc === 'auto' ? 'en' : pairSrc;
            const mmUrl = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(word)}&langpair=${encodeURIComponent(`${mmSrc}|${pairTgt}`)}`;
            const mm = await fetchJsonWithTimeout(mmUrl, 4500);
            if (mm && mm.responseData && mm.responseData.translatedText) {
                translation = String(mm.responseData.translatedText).trim();
            }
        }

        // 3. Enrich English words with Free Dictionary API definition + phonetic
        if (detectedSrc === 'en' || pairSrc === 'en' || (/^[a-zA-Z'-]+$/.test(word) && word.length >= 2)) {
            const dictUrl = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word.toLowerCase())}`;
            const dict = await fetchJsonWithTimeout(dictUrl, 3500);
            if (Array.isArray(dict) && dict[0]) {
                if (typeof dict[0].phonetic === 'string' && dict[0].phonetic) {
                    phonetic = dict[0].phonetic.trim();
                }
                if (Array.isArray(dict[0].meanings) && dict[0].meanings[0]) {
                    const firstMeaning = dict[0].meanings[0];
                    if (!partOfSpeech && firstMeaning.partOfSpeech) {
                        partOfSpeech = String(firstMeaning.partOfSpeech).trim();
                    }
                    if (Array.isArray(firstMeaning.definitions) && firstMeaning.definitions[0]) {
                        definition = String(firstMeaning.definitions[0].definition || '').trim();
                    }
                }
            }
        }

        if (translation || definition || equivalents.length > 0) {
            const result = {
                ok: true,
                translation: translation || (equivalents[0] || word),
                equivalents,
                partOfSpeech,
                phonetic,
                definition,
                source: definition ? 'Free Dictionary' : 'Free Translate'
            };
            rememberWordLookup(cacheKey, result);
            return result;
        }
        return { ok: false, error: 'No definition found' };
    }

    async function handleClearModelCache() {
        await saveDubWebGpuState(createDefaultDubWebGpuState()).catch(() => { });
        try {
            if (typeof caches !== 'undefined' && typeof caches.delete === 'function') {
                const deleted = await caches.delete('fys-tts-models-v1');
                await caches.delete('fys-mdx-models-v1').catch(() => false);
                return { ok: true, deleted };
            }
        } catch (_e) {
            // Ignore cache API unavailability
        }
        return { ok: false, deleted: false };
    }

    /**
     * Builds a multimodal Gemini generateContent payload combining a 16kHz mono WAV audio slice
     * with YouTube's rough auto-captions to produce Whisper-grade millisecond timestamps, clean
     * sentence/turn splits, audio-heard speaker gender/ID tags, and dubbing-ready translations.
     */
    const AUDIO_ALIGN_LANG_NAMES = {
        tr: 'Turkish', en: 'English', es: 'Spanish', de: 'German', fr: 'French',
        pt: 'Portuguese', it: 'Italian', nl: 'Dutch', ru: 'Russian', ar: 'Arabic',
        ja: 'Japanese', ko: 'Korean', zh: 'Chinese', 'zh-hans': 'Chinese',
        hi: 'Hindi', pl: 'Polish', uk: 'Ukrainian', sv: 'Swedish', id: 'Indonesian'
    };

    function resolveAudioAlignLangName(rawName, rawCode) {
        const cleanName = String(rawName || '').trim();
        if (cleanName && !/^[a-z]{2,3}(?:-[a-z]{2,4})?$/i.test(cleanName)) {
            return cleanName;
        }
        const codeFull = String(rawCode || cleanName || '').trim().toLowerCase().replace(/_/g, '-');
        const codeBase = codeFull.split('-')[0];
        return AUDIO_ALIGN_LANG_NAMES[codeFull] || AUDIO_ALIGN_LANG_NAMES[codeBase] || cleanName || 'English';
    }

    function countAudioAlignSpokenUnits(str) {
        const text = String(str || '').trim();
        if (!text) return 0;
        const cjkMatches = text.match(/[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF]/g);
        const cjkUnits = cjkMatches ? Math.ceil(cjkMatches.length / 2) : 0;
        const nonCjk = text.replace(/[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF]+/g, ' ').trim();
        const spaceUnits = nonCjk ? nonCjk.split(/\s+/).filter(Boolean).length : 0;
        return cjkUnits + spaceUnits;
    }

    function buildAudioAlignPromptPayload(wavB64, winStartSec, winEndSec, rawCues, targetLangName, videoTitle, channelName, opts = {}) {
        const winStart = Math.max(0, Number(winStartSec) || 0);
        const winEnd = Math.max(winStart + 0.5, Number(winEndSec) || (winStart + 38));
        const winDur = winEnd - winStart;
        const durStr = winDur.toFixed(2);
        const speakerCountMode = opts && opts.speakerCountMode === 'single' ? 'single' : 'multi';
        const includeSportsSkip = Boolean(opts && opts.includeSportsSkip);
        const includeDubPhonetics = Boolean(opts && opts.includeDubPhonetics);
        const forceFullCoverage = Boolean(opts && opts.forceFullCoverage);
        const videoDescription = String((opts && opts.videoDescription) || '').slice(0, 320);
        const speakerRoster = sanitizeRosterString(opts && opts.speakerRoster);
        const audioPrefixSec = Math.max(0, Number(opts && opts.audioPrefixSec) || 0);
        const voiceAnchors = Array.isArray(opts && opts.voiceAnchors) ? opts.voiceAnchors : [];
        const hasVoiceAnchors = audioPrefixSec > 0.25 && voiceAnchors.length > 0;
        const wavTotalDurStr = (audioPrefixSec + winDur).toFixed(2);
        const prefixStr = audioPrefixSec.toFixed(2);
        const targetStartNum = hasVoiceAnchors ? audioPrefixSec : 0;
        const targetStartStr = targetStartNum.toFixed(2);
        const targetEndNum = hasVoiceAnchors ? (audioPrefixSec + winDur) : winDur;
        const targetEndStr = targetEndNum.toFixed(2);
        const rawTargetCode = String((opts && opts.targetLangCode) || '').trim().toLowerCase().split(/[-_]/)[0];
        const effTargetLangName = resolveAudioAlignLangName(targetLangName, opts && opts.targetLangCode);
        const effSourceLangName = String((opts && opts.sourceLangName) || '').trim();
        const isTurkishTarget = rawTargetCode === 'tr' || /^turkish$/i.test(effTargetLangName);
        const isCjkTarget = rawTargetCode === 'ja' || rawTargetCode === 'zh' || /^(?:japanese|chinese)$/i.test(effTargetLangName);
        const isKoreanTarget = rawTargetCode === 'ko' || /^korean$/i.test(effTargetLangName);
        const isDenseScriptTarget = rawTargetCode === 'ar' || rawTargetCode === 'hi' || /^(?:arabic|hindi)$/i.test(effTargetLangName);
        const srcKey = isTurkishTarget ? 'en' : 'src';
        const dstKey = isTurkishTarget ? 'tr' : 'dst';
        const budgetCps = isCjkTarget ? 6 : (isKoreanTarget ? 9 : (isDenseScriptTarget ? 13 : 15));
        const quickTurnCharCap = isCjkTarget ? 10 : (isKoreanTarget ? 14 : (isDenseScriptTarget ? 19 : 22));
        const compactCues = (Array.isArray(rawCues) ? rawCues : []).map((c) => {
            const relS = Math.max(0, Math.min(winDur, (Number(c.start) || 0) - winStart));
            const relE = Math.max(relS + 0.1, Math.min(winDur, (Number(c.end) || 0) - winStart));
            return {
                s: Number((targetStartNum + relS).toFixed(2)),
                e: Number((targetStartNum + relE).toFixed(2)),
                t: String(c.text || '').replace(/\s+/g, ' ').trim()
            };
        }).filter((c) => c.t);

        const cueShape = (includeDubPhonetics && isTurkishTarget)
            ? `{"s": ${(targetStartNum + 0.19).toFixed(2)}, "e": ${(targetStartNum + 9.60).toFixed(2)}, "spk": "F1", "${srcKey}": "...", "${dstKey}": "...", "p": "..."}`
            : `{"s": ${(targetStartNum + 0.19).toFixed(2)}, "e": ${(targetStartNum + 9.60).toFixed(2)}, "spk": "F1", "${srcKey}": "...", "${dstKey}": "..."}`;

        const anchorLegend = hasVoiceAnchors
            ? voiceAnchors.map((a) => `   - ${String(a.tag || '').toUpperCase()}${a.desc ? ` (${String(a.desc).slice(0, 48)})` : ''}: listen ONLY as voice sample at [${(Number(a.startSec) || 0).toFixed(2)}s .. ${(Number(a.endSec) || 0).toFixed(2)}s]`).join('\n')
            : '';

        const promptLines = [
            `You are a Whisper-grade audio-to-subtitle timestamp aligner, acoustic speaker diarizer, and ${effTargetLangName} dubbing translator.`,
            videoTitle ? `Video title: "${videoTitle}".` : '',
            channelName ? `Channel: "${channelName}".` : '',
            videoDescription ? `Video context: "${videoDescription}".` : '',
            hasVoiceAnchors
                ? `Attached is a ${wavTotalDurStr}s 16kHz WAV audio file containing TWO sections:\n`
                  + `A) VOICE REFERENCE SAMPLES [${0.00.toFixed(2)}s .. ${prefixStr}s] — DO NOT TRANSCRIBE OR EMIT CUES FOR [${0.00.toFixed(2)}s .. ${prefixStr}s]! These are real voice recordings of previously established speakers:\n${anchorLegend}\n`
                  + `B) TARGET WINDOW [${prefixStr}s .. ${wavTotalDurStr}s] (= video time ${winStart.toFixed(2)}s .. ${winEnd.toFixed(2)}s) — TRANSCRIBE, DIARIZE & ALIGN ONLY SPEECH INSIDE [${prefixStr}s .. ${wavTotalDurStr}s]!`
                : `Attached is a ${durStr}s 16kHz audio clip where clip time 0.000s equals video time ${winStart.toFixed(2)}s.`,
            speakerRoster
                ? `Known speaker roster (COMPARE EVERY VOICE in the target window directly against the ${hasVoiceAnchors ? 'VOICE REFERENCE SAMPLES above and ' : ''}roster; REUSE the EXACT SAME TAG when the same person speaks; assign a NEW tag like M2/F2 whenever a DIFFERENT person speaks — never mislabel a new male speaker as F1 or a female speaker as M1): ${speakerRoster}`
                : '',
            'YouTube\'s rough auto-captions below provide vocabulary hints, but YouTube merges multiple speakers/sentences, drops punctuation, and drifts timestamps.',
            forceFullCoverage
                ? `MANDATORY COMPLETENESS: Your previous draft stopped early! You MUST transcribe and align EVERY SINGLE spoken sentence across the ENTIRE target window from ${targetStartStr}s all the way to ${targetEndStr}s without skipping or truncating the second half!`
                : '',
            'CRITICAL RULES:',
            '1) COMPLETE COVERAGE & WHISPER-STYLE SENTENCE/TURN SPLITTING:',
            hasVoiceAnchors
                ? `   - NEVER emit cues from the reference header [0.00s .. ${prefixStr}s]. Cover 100% of spoken speech across the ENTIRE target window [${targetStartStr}s .. ${targetEndStr}s] — NEVER stop early or drop spoken lines.`
                : `   - Cover 100% of spoken speech across the ENTIRE clip from 0.000s to ${durStr}s — NEVER stop early or drop spoken lines.`,
            `   - STRICT 1-SENTENCE-PER-CUE RULE: Put EVERY single sentence, standalone clause, question, or speaker turn in its OWN JSON cue object! NEVER put 2 sentences separated by ".", "?", "!", "。", "？", "！", or "؟" inside the same cue's "${srcKey}" field — ALWAYS split them into separate cues with each sentence's own exact audible start/end seconds!`,
            '   - Split cleanly at every speaker switch AND at every sentence boundary (. ? ! 。 ？ ！ ؟) or audible pause >= 0.25s even when YouTube omitted punctuation (separate back-to-back statements, quick self-clarifications/re-assertions like two rapid short sentences in a row, rhetorical questions, echoed replies, and short 1-word answers/tag questions like "Yeah?" or "Right?" onto their own cues).',
            '   - NEVER drop quiet, fast, overlapped, or clipped speech fragments (for example when YouTube captions cut off mid-phrase like "I\'m a" right before the next speaker cuts in, listen closely to those milliseconds in the audio and emit the complete heard phrase on its own separate cue rather than skipping it as a false start).',
            `   - Keep "${srcKey}" strictly in the ORIGINAL spoken audio language${effSourceLangName ? ` (${effSourceLangName})` : ''} in its native script (never romanize and never write ${effTargetLangName} inside "${srcKey}"), and NEVER hallucinate duplicate repeated cues from a single continuous clause unless the audio genuinely speaks those words twice.`,
            '2) MILLISECOND TIMESTAMPS:',
            `   - "s" (start) and "e" (end) MUST be in ATTACHED-WAV SECONDS (${targetStartStr} to ${targetEndStr}) pinned to the exact audible speech onset and offset of that cue in the audio.`,
            '   - Strictly monotonic and non-overlapping: next.s >= prev.e - 0.02.',
            speakerCountMode === 'multi'
                ? `3) ACOUSTIC SPEAKER DIARIZATION ("spk"): Listen strictly to the ACTUAL voice timbre, pitch, and vocal identity in the audio!${hasVoiceAnchors ? ` Compare each voice in [${targetStartStr}s .. ${targetEndStr}s] side-by-side against the reference voices in [0.00s .. ${prefixStr}s] so the same voice keeps the exact same ID.` : ''} Use "F1".."F5" ONLY for genuine female voices, "M1".."M5" ONLY for genuine male voices. Pay close attention to lower/deeper male voices vs higher/brighter female voices on every single turn (especially rapid interruptions, rhetorical questions, echoed phrases, and short 1-word replies).`
                : '3) SPEAKER TAG ("spk"): Single-speaker video mode — identify the speaker\'s actual heard gender from the audio as "F1" (female) or "M1" (male) consistently on every cue.',
            includeSportsSkip
                ? '   - ONLY if this is a sports match video and a line is spoken by a background TV broadcast commentator (NOT the reacting host), set "spk" to "SKIP".'
                : '',
            `4) ${effTargetLangName.toUpperCase()} DUBBING TRANSLATION ("${dstKey}"):`,
            `   - Translate each cue's "${srcKey}" into crisp, natural, spoken ${effTargetLangName} that fits cleanly inside ~${budgetCps} * (e - s) characters (e.g. for a quick 1.0-1.5s turn, use tight idiomatic phrasing <= ${quickTurnCharCap} chars with zero redundant filler words so spoken dubbing stays real-time without rushing).`,
            isTurkishTarget
                ? '   - Translate idioms, slang, and discourse emphasis naturally by meaning — NEVER word-for-word literally (e.g. English emphasis ", period," = "kesinlikle / hiç / o kadar", NEVER "nokta"; "schtick/stick" = "numara / rol").'
                : `   - STRICT TARGET LANGUAGE LOCK: EVERY "${dstKey}" value MUST be 100% natural spoken ${effTargetLangName} (NEVER write Turkish or any language other than ${effTargetLangName} inside "${dstKey}"). Translate idioms, slang, and discourse emphasis naturally by meaning — NEVER word-for-word literally.`,
            (includeDubPhonetics && isTurkishTarget)
                ? '   - Optional hidden Turkish TTS phonetic field "p": include ONLY when "tr" contains foreign names, brands, cities, or acronyms (plain Turkish alphabet letters a-z, ç, ğ, ı, i, ö, ş, ü), else omit or "".'
                : '',
            `5) OUTPUT FORMAT: Return ONLY valid JSON: {"roster": "F1=...; M1=...", "cues": [${cueShape}]}`,
            '',
            `YouTube rough reference captions (attached WAV seconds ${targetStartStr}..${targetEndStr}):`,
            JSON.stringify(compactCues)
        ].filter(Boolean).join('\n');

        const generationConfig = {
            temperature: 0.0,
            maxOutputTokens: 8192,
            responseMimeType: 'application/json'
        };
        const targetModel = String((opts && opts.model) || '').trim().toLowerCase();
        const omitThinkingConfig = Boolean(opts && opts.omitThinkingConfig);
        if (!omitThinkingConfig && (targetModel === AUDIO_ALIGN_GEMINI_MODEL || targetModel === SECONDARY_AUDIO_ALIGN_GEMINI_MODEL)) {
            generationConfig.thinkingConfig = { thinkingLevel: 'LOW' };
        }

        return {
            contents: [{
                role: 'user',
                parts: [
                    { inlineData: { mimeType: 'audio/wav', data: wavB64 } },
                    { text: promptLines }
                ]
            }],
            generationConfig
        };
    }

    /**
     * Parses a multimodal audio-alignment JSON response (`{ roster, cues }` or array),
     * rescuing complete leading cue objects if output was truncated mid-JSON.
     */
    function parseAudioAlignResponse(text) {
        if (!text || typeof text !== 'string') return null;
        const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
        if (!cleaned) return null;
        const unwrap = (val) => {
            if (Array.isArray(val)) return { roster: '', cues: val };
            if (val && typeof val === 'object') {
                const roster = sanitizeRosterString(val.roster || val.speakerRoster || '');
                const cues = Array.isArray(val.cues)
                    ? val.cues
                    : (Object.values(val).find((v) => Array.isArray(v)) || []);
                return { roster, cues };
            }
            return null;
        };
        try {
            return unwrap(JSON.parse(cleaned));
        } catch (_e) {
            const objStart = cleaned.indexOf('{');
            const objEnd = cleaned.lastIndexOf('}');
            if (objStart !== -1 && objEnd > objStart) {
                try {
                    return unwrap(JSON.parse(cleaned.slice(objStart, objEnd + 1)));
                } catch (_e2) { }
            }
            const arrStart = cleaned.indexOf('[');
            if (arrStart !== -1) {
                const salvaged = parseTranslationArray(cleaned.slice(arrStart));
                if (Array.isArray(salvaged) && salvaged.length > 0) {
                    const mRoster = /"roster"\s*:\s*"([^"]{1,480})"/.exec(cleaned);
                    return { roster: mRoster ? sanitizeRosterString(mRoster[1]) : '', cues: salvaged };
                }
            }
            return null;
        }
    }

    let secondaryAlignConsecTimeouts = 0;

    async function handleAudioAlignWindow(msg) {
        const keyPool = normalizeKeyPool(msg && msg.apiKey, msg && msg.backupKeys);
        if (keyPool.length === 0) return { ok: false, code: 'invalid_key', message: 'API key is missing' };
        const wavB64 = String((msg && msg.wavB64) || '').trim();
        if (!wavB64 || wavB64.length < 256) return { ok: false, code: 'invalid_audio', message: 'Empty audio slice' };
        const targetLangCode = String((msg && msg.targetLangCode) || '').trim();
        const targetLangName = resolveAudioAlignLangName(msg && msg.targetLangName, targetLangCode);
        const sourceLangName = String((msg && msg.sourceLangName) || '').trim();
        const videoTitle = String((msg && msg.videoTitle) || '').slice(0, 140);
        const channelName = String((msg && msg.channelName) || '').slice(0, 80);
        const winStartSec = Number(msg && msg.winStartSec) || 0;
        const winEndSec = Number(msg && msg.winEndSec) || (winStartSec + 38);
        const rawCues = Array.isArray(msg && msg.rawCues) ? msg.rawCues : [];
        const requestedModel = normalizeAudioAlignModelId(msg && msg.model);
        const failoverChain = requestedModel === HYDROGEN_GEMINI_MODEL
            ? [HYDROGEN_GEMINI_MODEL, AUDIO_ALIGN_GEMINI_MODEL, SECONDARY_AUDIO_ALIGN_GEMINI_MODEL, DEFAULT_GEMINI_MODEL]
            : (requestedModel === AUDIO_ALIGN_GEMINI_MODEL
                ? [AUDIO_ALIGN_GEMINI_MODEL, SECONDARY_AUDIO_ALIGN_GEMINI_MODEL, DEFAULT_GEMINI_MODEL]
                : (requestedModel === SECONDARY_AUDIO_ALIGN_GEMINI_MODEL
                    ? [SECONDARY_AUDIO_ALIGN_GEMINI_MODEL, DEFAULT_GEMINI_MODEL]
                    : [DEFAULT_GEMINI_MODEL]));

        const winDur = Math.max(0.5, winEndSec - winStartSec);
        const countWords = countAudioAlignSpokenUnits;
        let expectedEndRel = 0;
        let rawWordCount = 0;
        for (let i = 0; i < rawCues.length; i += 1) {
            const rc = rawCues[i];
            if (!rc) continue;
            const cS = Number(rc.start) || 0;
            const cE = Number(rc.end) || cS;
            const ov = Math.min(winEndSec, cE) - Math.max(winStartSec, cS);
            const cDur = Math.max(0.2, cE - cS);
            if (ov > 0.1) {
                expectedEndRel = Math.max(expectedEndRel, Math.min(winDur, cE - winStartSec));
                rawWordCount += Math.round(countWords(rc.text) * Math.min(1, ov / cDur));
            }
        }

        const audioPrefixSec = Math.max(0, Number(msg && msg.audioPrefixSec) || 0);
        const voiceAnchors = Array.isArray(msg && msg.voiceAnchors) ? msg.voiceAnchors : [];

        const evaluateCoverage = (cuesArr) => {
            if (!Array.isArray(cuesArr) || cuesArr.length === 0) {
                return { ok: false, maxEndRel: 0, words: 0 };
            }
            const rawStarts = cuesArr.map((it) => Number(it && (it.s !== undefined ? it.s : it.start))).filter(Number.isFinite);
            const rawEnds = cuesArr.map((it) => Number(it && (it.e !== undefined ? it.e : it.end))).filter(Number.isFinite);
            let timeBase = 0;
            if (audioPrefixSec > 0.25 && rawEnds.length > 0) {
                const maxRawEnd = Math.max(...rawEnds);
                const minRawStart = Math.min(...rawStarts);
                const beforePrefixCount = rawEnds.filter((ev) => ev <= audioPrefixSec - 0.15).length;
                const afterPrefixCount = rawStarts.length - beforePrefixCount;
                if (winStartSec >= Math.max(12, audioPrefixSec + 6) && minRawStart >= winStartSec - 1.5 && maxRawEnd > audioPrefixSec + winDur + 0.6) {
                    timeBase = winStartSec;
                } else if (afterPrefixCount > 0 && (maxRawEnd > winDur + 0.5 || afterPrefixCount >= beforePrefixCount)) {
                    timeBase = audioPrefixSec;
                } else {
                    timeBase = maxRawEnd <= winDur + 0.6 ? 0 : audioPrefixSec;
                }
            } else if (winStartSec >= 8 && rawStarts.length > 0 && rawStarts[0] > winDur * 0.65 && rawStarts.every((v) => v >= winStartSec - 1.5)) {
                timeBase = winStartSec;
            }
            let maxEndRel = 0;
            let words = 0;
            for (let i = 0; i < cuesArr.length; i += 1) {
                const it = cuesArr[i];
                if (!it || typeof it !== 'object') continue;
                const rawE = Number(it.e !== undefined ? it.e : it.end);
                const rawS = Number(it.s !== undefined ? it.s : it.start);
                if (audioPrefixSec > 0.25 && timeBase >= audioPrefixSec - 0.1 && Number.isFinite(rawE) && rawE <= audioPrefixSec - 0.15) {
                    continue;
                }
                if (Number.isFinite(rawE)) {
                    const relE = rawE - timeBase;
                    if (relE > maxEndRel) maxEndRel = relE;
                }
                if (Number.isFinite(rawS) || Number.isFinite(rawE)) {
                    const srcField = it.src !== undefined ? it.src : (it.en !== undefined ? it.en : (it.origText || it.dst || it.tr || it.text || ''));
                    words += countWords(srcField);
                }
            }
            const timeOk = winDur < 12 || expectedEndRel < 8 || maxEndRel >= (expectedEndRel - 4.8);
            const wordOk = rawWordCount < 18 || words >= Math.floor(rawWordCount * 0.62);
            return { ok: timeOk && wordOk, maxEndRel, words };
        };

        const explicitReqTimeoutMs = Math.max(0, Number(msg && msg.requestTimeoutMs) || 0);
        const isBackgroundLookaheadWin = winStartSec >= 25 && !Boolean(msg && msg.isWarmup);
        const resolveAlignCallOpts = (fi, forceFullCoverage) => {
            const mdl = failoverChain[fi] || '';
            if (explicitReqTimeoutMs > 0) {
                return {
                    timeoutMs: explicitReqTimeoutMs,
                    cooldownOnTimeoutMs: fi + 1 < failoverChain.length ? 35000 : 0
                };
            }
            const hasMoreFallbacks = fi + 1 < failoverChain.length;
            // Fast-fail overloaded preview gemini-3.8-flash (9.5-11s) and demote for 120s/90s so
            // subsequent windows jump straight to fast, accurate gemini-3.5-flash (5-11s) instead
            // of hanging 20s per window. Never put a timeout cooldown on gemini-3.5-flash so it is
            // never skipped into weak flash-lite on the next window!
            if (mdl === AUDIO_ALIGN_GEMINI_MODEL && hasMoreFallbacks) {
                const fastPrimaryMs = isBackgroundLookaheadWin ? 11000 : 9500;
                return {
                    timeoutMs: forceFullCoverage ? Math.min(fastPrimaryMs, 10000) : fastPrimaryMs,
                    cooldownOnTimeoutMs: 120000,
                    cooldownOnServerErrorMs: 90000
                };
            }
            if (mdl === SECONDARY_AUDIO_ALIGN_GEMINI_MODEL && hasMoreFallbacks) {
                const secMs = isBackgroundLookaheadWin ? 15000 : 13500;
                return {
                    timeoutMs: forceFullCoverage ? Math.min(secMs, 13000) : secMs,
                    cooldownOnTimeoutMs: secondaryAlignConsecTimeouts >= 1 ? 60000 : 0
                };
            }
            let timeoutMs = isBackgroundLookaheadWin
                ? (hasMoreFallbacks ? 18000 : 16000)
                : (hasMoreFallbacks ? 15000 : 13000);
            if (forceFullCoverage) {
                timeoutMs = Math.min(timeoutMs, hasMoreFallbacks ? (isBackgroundLookaheadWin ? 16000 : 12000) : 11000);
            }
            return {
                timeoutMs,
                cooldownOnTimeoutMs: hasMoreFallbacks ? 35000 : 0
            };
        };

        const isThinkingConfigError = (res) => Boolean(
            res && !res.ok && res.code === 'api_error'
            && /thinking/i.test(String(res.message || res.rootMessage || ''))
        );

        const runOneAlignAttempt = async (forceFullCoverage) => {
            const buildPayloadForModel = (mdl, omitThinkingConfig = false) => buildAudioAlignPromptPayload(wavB64, winStartSec, winEndSec, rawCues, targetLangName, videoTitle, channelName, {
                targetLangCode,
                sourceLangName,
                speakerCountMode: msg && msg.speakerCountMode,
                includeSportsSkip: Boolean(msg && msg.includeSportsSkip),
                includeDubPhonetics: Boolean(msg && msg.includeDubPhonetics),
                videoDescription: msg && msg.videoDescription,
                speakerRoster: msg && msg.speakerRoster,
                audioPrefixSec,
                voiceAnchors,
                forceFullCoverage,
                omitThinkingConfig,
                model: mdl
            });
            let effectiveModel = failoverChain[0];
            let first = await callGeminiWithFailover(keyPool, effectiveModel, buildPayloadForModel(effectiveModel, false), resolveAlignCallOpts(0, forceFullCoverage));
            if (effectiveModel === SECONDARY_AUDIO_ALIGN_GEMINI_MODEL) {
                if (first.ok) secondaryAlignConsecTimeouts = 0;
                else if (first.code === 'timeout') secondaryAlignConsecTimeouts += 1;
            }
            let combinedAttempts = Array.isArray(first.attemptedKeys) ? first.attemptedKeys.slice() : [];
            if (isThinkingConfigError(first)) {
                const retryNoThink = await callGeminiWithFailover(keyPool, effectiveModel, buildPayloadForModel(effectiveModel, true), resolveAlignCallOpts(0, forceFullCoverage));
                if (Array.isArray(retryNoThink.attemptedKeys)) {
                    combinedAttempts = combinedAttempts.concat(retryNoThink.attemptedKeys);
                }
                first = { ...retryNoThink, attemptedKeys: combinedAttempts };
            }
            for (let fi = 1; !first.ok && fi < failoverChain.length; fi += 1) {
                const canFailoverErr = ['server_error', 'model_error', 'daily_limit', 'rate_limit', 'rate_wait', 'network', 'timeout'].includes(first.code)
                    || isThinkingConfigError(first);
                if (!canFailoverErr) break;
                const nextMdl = failoverChain[fi];
                let fallback = await callGeminiWithFailover(keyPool, nextMdl, buildPayloadForModel(nextMdl, false), resolveAlignCallOpts(fi, forceFullCoverage));
                if (Array.isArray(fallback.attemptedKeys)) {
                    combinedAttempts = combinedAttempts.concat(fallback.attemptedKeys);
                }
                if (isThinkingConfigError(fallback)) {
                    const fbNoThink = await callGeminiWithFailover(keyPool, nextMdl, buildPayloadForModel(nextMdl, true), resolveAlignCallOpts(fi, forceFullCoverage));
                    if (Array.isArray(fbNoThink.attemptedKeys)) {
                        combinedAttempts = combinedAttempts.concat(fbNoThink.attemptedKeys);
                    }
                    fallback = { ...fbNoThink, attemptedKeys: combinedAttempts };
                }
                // Retry gemini-3.5-flash once ONLY on fast HTTP 503 server_error (never after a 15s timeout,
                // which previously burned 26s+16s=42s per window and stalled playback on AUTO_PAUSE_UNTRANSLATED).
                if (
                    !fallback.ok
                    && nextMdl === SECONDARY_AUDIO_ALIGN_GEMINI_MODEL
                    && isBackgroundLookaheadWin
                    && !explicitReqTimeoutMs
                    && fallback.code === 'server_error'
                ) {
                    const secRetry = await callGeminiWithFailover(keyPool, nextMdl, buildPayloadForModel(nextMdl, false), {
                        timeoutMs: 13500,
                        cooldownOnTimeoutMs: 0
                    });
                    if (Array.isArray(secRetry.attemptedKeys)) {
                        combinedAttempts = combinedAttempts.concat(secRetry.attemptedKeys);
                    }
                    if (secRetry.ok) {
                        fallback = { ...secRetry, attemptedKeys: combinedAttempts };
                    }
                }
                if (nextMdl === SECONDARY_AUDIO_ALIGN_GEMINI_MODEL) {
                    if (fallback.ok) secondaryAlignConsecTimeouts = 0;
                    else if (fallback.code === 'timeout') secondaryAlignConsecTimeouts += 1;
                }
                if (fallback.ok) {
                    effectiveModel = nextMdl;
                    first = { ...fallback, attemptedKeys: combinedAttempts };
                    break;
                }
                const preferFirst = first.code !== 'rate_wait' && fallback.code === 'rate_wait';
                first = { ...(preferFirst ? first : fallback), attemptedKeys: combinedAttempts };
            }
            if (!first.ok) return { ok: false, first, effectiveModel, parsed: null, cov: { ok: false, maxEndRel: 0, words: 0 } };
            const rawText = extractTextFromResponse(first.data).trim();
            const parsed = parseAudioAlignResponse(rawText);
            const cov = evaluateCoverage(parsed && parsed.cues);
            return { ok: true, first, effectiveModel, parsed, cov };
        };

        try {
            const alignAttempt0StartMs = Date.now();
            let best = await runOneAlignAttempt(false);
            if (!best.ok) return { ...best.first, model: best.effectiveModel };

            const attempt0ElapsedMs = Date.now() - alignAttempt0StartMs;
            const hasUsablePartialCues = Boolean(best.parsed && Array.isArray(best.parsed.cues) && best.parsed.cues.length > 0);
            const shouldRetryCoverage = !hasUsablePartialCues || (!best.cov.ok && attempt0ElapsedMs < 16000);
            if (shouldRetryCoverage) {
                const retry = await runOneAlignAttempt(true);
                const mergedAttempts = [
                    ...(Array.isArray(best.first.attemptedKeys) ? best.first.attemptedKeys : []),
                    ...(retry.first && Array.isArray(retry.first.attemptedKeys) ? retry.first.attemptedKeys : [])
                ];
                if (retry.ok && retry.parsed && Array.isArray(retry.parsed.cues) && retry.parsed.cues.length > 0) {
                    const retryBetter = retry.cov.ok || retry.cov.maxEndRel > best.cov.maxEndRel + 2.0 || retry.cov.words > best.cov.words;
                    if (retryBetter) {
                        best = { ...retry, first: { ...retry.first, attemptedKeys: mergedAttempts } };
                    } else {
                        best.first = { ...best.first, attemptedKeys: mergedAttempts };
                    }
                } else {
                    best.first = { ...best.first, attemptedKeys: mergedAttempts };
                }
            }

            if (!best.parsed || !Array.isArray(best.parsed.cues) || best.parsed.cues.length === 0) {
                return {
                    ok: false,
                    code: 'parse_error',
                    model: best.effectiveModel,
                    usedKeyIndex: best.first.usedKeyIndex,
                    usedKeyTail: best.first.usedKeyTail,
                    attemptedKeys: best.first.attemptedKeys,
                    usage: best.first.usage,
                    message: 'Could not parse audio-aligned subtitle JSON'
                };
            }
            if (!best.cov.ok) {
                return {
                    ok: false,
                    code: 'incomplete_coverage',
                    model: best.effectiveModel,
                    usedKeyIndex: best.first.usedKeyIndex,
                    usedKeyTail: best.first.usedKeyTail,
                    attemptedKeys: best.first.attemptedKeys,
                    usage: best.first.usage,
                    message: `Audio alignment truncated early (${best.cov.maxEndRel.toFixed(1)}s/${expectedEndRel.toFixed(1)}s, ${best.cov.words}/${rawWordCount}w)`
                };
            }
            return {
                ok: true,
                model: best.effectiveModel,
                roster: best.parsed.roster || '',
                rawItems: best.parsed.cues,
                latencyMs: best.first.elapsedMs,
                usedKeyIndex: best.first.usedKeyIndex,
                usedKeyTail: best.first.usedKeyTail,
                attemptedKeys: best.first.attemptedKeys,
                totalTokens: (best.first.data && best.first.data.usageMetadata && best.first.data.usageMetadata.totalTokenCount) || 0,
                usage: best.first.usage
            };
        } catch (err) {
            return { ok: false, code: 'network', model: requestedModel, message: (err && err.message) || 'Audio align request failed' };
        }
    }

    function dispatchRuntimeMessage(msg, sender) {
        if (!msg || typeof msg.type !== 'string') return undefined;
        if (msg.type === 'GEMINI_TEST_KEY') return handleTestKey(msg);
        if (msg.type === 'GEMINI_TRANSLATE_BATCH') return handleTranslateBatch(msg);
        if (msg.type === 'GEMINI_AUDIO_ALIGN_WINDOW') return handleAudioAlignWindow(msg);
        if (msg.type === 'GEMINI_GET_USAGE') return handleGetUsage(msg);
        if (msg.type === 'LOOKUP_WORD') return handleLookupWord(msg);
        if (msg.type === 'CLEAR_MODEL_CACHE') return handleClearModelCache();
        if (msg.type === 'DUB_GET_CAPABILITIES') {
            return detectLocalTtsAssets().then((supportsLocalTts) => ({
                ok: true,
                supportsVoiceDubbing: hasOffscreenApi || hasDirectOffscreenEngine(),
                supportsLocalTts: Boolean(supportsLocalTts)
            }));
        }
        if (msg.type === 'DUB_PREPARE') return forwardToDubOffscreen('PREPARE', msg, sender);
        if (msg.type === 'DUB_PREFETCH') return forwardToDubOffscreen('PREFETCH', msg, sender);
        if (msg.type === 'DUB_PLAY') return forwardToDubOffscreen('PLAY', msg, sender);
        if (msg.type === 'DUB_PAUSE') return forwardToDubOffscreen('PAUSE', msg, sender);
        if (msg.type === 'DUB_RESUME') return forwardToDubOffscreen('RESUME', msg, sender);
        if (msg.type === 'DUB_STOP') return forwardToDubOffscreen('STOP', msg, sender);
        if (msg.type === 'DUB_SET_VOLUME') return forwardToDubOffscreen('SET_VOLUME', msg, sender);
        if (msg.type === 'DUB_SET_VOICE') return forwardToDubOffscreen('SET_VOICE', msg, sender);
        if (msg.type === 'DUB_SET_PERF_MODE') return forwardToDubOffscreen('SET_PERF_MODE', msg, sender);
        if (msg.type === 'DUB_EMBED_SPEAKERS') return forwardToDubOffscreen('EMBED_SPEAKERS', msg, sender);
        if (msg.type === 'DUB_CLASSIFY_GENDER') return forwardToDubOffscreen('CLASSIFY_GENDER', msg, sender);
        if (msg.type === 'DUB_MDX_PREPARE') return forwardToDubOffscreen('MDX_PREPARE', msg, sender);
        if (msg.type === 'DUB_MDX_SEPARATE') return forwardToDubOffscreen('MDX_SEPARATE', msg, sender);
        if (msg.type === 'DUB_MDX_DISPOSE') return forwardToDubOffscreen('MDX_DISPOSE', msg, sender);
        if (msg.type === 'DUB_CLAIM_ACTIVE_TAB') {
            const tabId = sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : (msg && msg.tabId);
            clearDubIdleUnload();
            let yieldedOthers = 0;
            if (typeof tabId === 'number') {
                claimedDubOwnerTabId = tabId;
                for (const otherId of Array.from(activeDubTabIds)) {
                    if (otherId === tabId) continue;
                    activeDubTabIds.delete(otherId);
                    dubTabLatestState.delete(otherId);
                    yieldedOthers += 1;
                    if (rawExtApi && rawExtApi.tabs && typeof rawExtApi.tabs.sendMessage === 'function') {
                        try {
                            const p = rawExtApi.tabs.sendMessage(otherId, { type: 'DUB_YIELD_TO_OTHER_TAB' });
                            if (p && typeof p.catch === 'function') p.catch(() => { });
                        } catch (_e) { }
                    }
                }
                activeDubTabIds.add(tabId);
            }
            if (yieldedOthers > 0) {
                return hasDubOffscreenDocument().then((exists) => (
                    exists
                        ? forwardToDubOffscreen('LIVE_TRANSLATE_STOP', { clearCache: false, abortPrefetches: true }, null)
                            .then(() => ({ ok: true, yieldedOthers }))
                            .catch(() => ({ ok: true, yieldedOthers }))
                        : { ok: true, yieldedOthers }
                ));
            }
            return Promise.resolve({ ok: true, yieldedOthers: 0 });
        }
        if (msg.type === 'DUB_RELEASE_ACTIVE_TAB') {
            const tabId = sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : (msg && msg.tabId);
            if (typeof tabId === 'number') {
                activeDubTabIds.delete(tabId);
                dubTabLatestState.delete(tabId);
                if (claimedDubOwnerTabId === tabId) claimedDubOwnerTabId = null;
            }
            if (activeDubTabIds.size === 0) {
                return hasDubOffscreenDocument().then(async (exists) => {
                    if (exists) {
                        await forwardToDubOffscreen('LIVE_TRANSLATE_STOP', { clearCache: true, abortPrefetches: true }, null).catch(() => { });
                        await forwardToDubOffscreen('STOP', {}, null).catch(() => { });
                        scheduleDubIdleUnload(10000);
                    }
                    return { ok: true, releasedAll: true };
                });
            }
            return Promise.resolve({ ok: true, releasedAll: false });
        }
        if (msg.type === 'DUB_KEEPALIVE') {
            const tabId = sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : (msg && msg.tabId);
            if (typeof tabId === 'number') {
                if (claimedDubOwnerTabId !== null && tabId !== claimedDubOwnerTabId) {
                    return Promise.resolve({ ok: false, yielded: true });
                }
                activeDubTabIds.add(tabId);
            }
            if (msg && msg.liveTranslate) dubLiveTranslateEnabled = true;
            scheduleDubIdleUnload();
            return Promise.resolve({ ok: true });
        }
        const senderTabId = sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : (msg && msg.tabId);
        const isNonOwnerStop = Boolean(
            claimedDubOwnerTabId !== null
            && typeof senderTabId === 'number'
            && senderTabId !== claimedDubOwnerTabId
        );
        if (msg.type === 'DUB_LIVE_PREFETCH') {
            if (isNonOwnerStop) return Promise.resolve({ ok: false, aborted: true, reason: 'yielded_to_other_tab' });
            return forwardToDubOffscreen('LIVE_TRANSLATE_PREFETCH', msg, sender);
        }
        if (msg.type === 'DUB_LIVE_PLAY') {
            if (isNonOwnerStop) return Promise.resolve({ ok: false, aborted: true, reason: 'yielded_to_other_tab' });
            return forwardToDubOffscreen('LIVE_TRANSLATE_PLAY', msg, sender);
        }
        if (msg.type === 'DUB_LIVE_VOICE_PREVIEW') return forwardToDubOffscreen('LIVE_VOICE_PREVIEW', msg, sender);
        if (msg.type === 'DUB_LIVE_VOICE_PREVIEW_STOP') return forwardToDubOffscreen('LIVE_VOICE_PREVIEW_STOP', msg, sender);
        if (msg.type === 'DUB_LIVE_ANALYZE_SPEAKERS') {
            if (isNonOwnerStop) return Promise.resolve({ ok: false, aborted: true, reason: 'yielded_to_other_tab' });
            return forwardToDubOffscreen('LIVE_ANALYZE_SPEAKERS', msg, sender);
        }
        if (msg.type === 'DUB_LIVE_STOP') {
            if (isNonOwnerStop) return Promise.resolve({ ok: true, ignoredNonOwner: true });
            return forwardToDubOffscreen('LIVE_TRANSLATE_STOP', msg, sender);
        }
        if (msg.type === 'DUB_LIVE_PRUNE_CACHE') return forwardToDubOffscreen('LIVE_PRUNE_CACHE', msg, sender);
        if (msg.type === 'DUB_VIDEO_CLOSED') {
            const tabId = sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : (msg && msg.tabId);
            return reclaimDubResourcesForTab(tabId);
        }
        if (msg.type === 'DUB_SPEAKER_DISPOSE') {
            if (isNonOwnerStop) return Promise.resolve({ ok: true, ignoredNonOwner: true });
            return forwardToDubOffscreen('SPEAKER_DISPOSE', msg, sender);
        }
        if (msg.type === 'DUB_DISPOSE') {
            if (isNonOwnerStop) return Promise.resolve({ ok: true, ignoredNonOwner: true });
            return forwardToDubOffscreen('DISPOSE', msg, sender);
        }
        if (msg.type === 'DUB_OFFSCREEN_EVENT') return forwardDubEventToTab(msg);
        return undefined;
    }

    // Keep offscreen warm on brief standby (10s) when toggling dubbing off->on, then free 100% WebGPU/ONNX RAM cleanly
    if (rawExtApi && rawExtApi.storage && rawExtApi.storage.onChanged) {
        try {
            rawExtApi.storage.onChanged.addListener(async (changes, area) => {
                if (area !== 'local' || !changes) return;
                if (changes.dubLiveTranslate && changes.dubLiveTranslate.newValue !== undefined) {
                    dubLiveTranslateEnabled = Boolean(changes.dubLiveTranslate.newValue);
                    if (!dubLiveTranslateEnabled && await hasDubOffscreenDocument()) {
                        await forwardToDubOffscreen('LIVE_TRANSLATE_STOP', { clearCache: true, abortPrefetches: true }, null).catch(() => { });
                    }
                }
                if (changes.dubPerformanceMode && changes.dubPerformanceMode.newValue !== undefined) {
                    const nextPerf = Boolean(changes.dubPerformanceMode.newValue);
                    dubPerformanceMode = nextPerf;
                    if (await hasDubOffscreenDocument()) {
                        await forwardToDubOffscreen('SET_PERF_MODE', { performanceMode: nextPerf }, null).catch(() => { });
                    }
                }
                if (!changes.voiceDubEnabled) return;
                if (changes.voiceDubEnabled.newValue === false) {
                    activeDubTabIds.clear();
                    if (await hasDubOffscreenDocument()) {
                        await forwardToDubOffscreen('LIVE_TRANSLATE_STOP', { clearCache: true, abortPrefetches: true }, null).catch(() => { });
                        await forwardToDubOffscreen('STOP', {}, null).catch(() => { });
                        scheduleDubIdleUnload(10000);
                    }
                } else if (changes.voiceDubEnabled.newValue === true) {
                    clearDubIdleUnload();
                }
            });
        } catch (e) { }
    }
    if (rawExtApi && rawExtApi.tabs && rawExtApi.tabs.onRemoved) {
        try {
            rawExtApi.tabs.onRemoved.addListener(async (tabId) => {
                await reclaimDubResourcesForTab(tabId);
            });
        } catch (e) { }
    }
    if (rawExtApi && rawExtApi.tabs && rawExtApi.tabs.onUpdated) {
        try {
            rawExtApi.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
                if (!changeInfo || typeof changeInfo.url !== 'string') return;
                if (isYouTubeVideoUrl(changeInfo.url)) return;
                if (!activeDubTabIds.has(tabId) && !dubTabLatestState.has(tabId)) return;
                await reclaimDubResourcesForTab(tabId);
            });
        } catch (e) { }
    }

    if (rawExtApi && rawExtApi.runtime && rawExtApi.runtime.onMessage) {
        if (hasBrowserApi) {
            // Firefox MV3 native Promise-return message handler
            globalThis.browser.runtime.onMessage.addListener((msg, sender) => {
                const promise = dispatchRuntimeMessage(msg, sender);
                if (!promise) return undefined;
                return promise.catch((err) => ({
                    ok: false,
                    code: 'network',
                    message: (err && err.message) || 'Background error'
                }));
            });
        } else {
            // Chromium MV3 callback message handler
            globalThis.chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
                const promise = dispatchRuntimeMessage(msg, sender);
                if (!promise) return;
                promise
                    .then((resp) => sendResponse(resp))
                    .catch((err) => sendResponse({
                        ok: false,
                        code: 'network',
                        message: (err && err.message) || 'Background error'
                    }));
                return true;
            });
        }
    }

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = {
            DEFAULT_GEMINI_MODEL,
            AUDIO_ALIGN_GEMINI_MODEL,
            SECONDARY_AUDIO_ALIGN_GEMINI_MODEL,
            HYDROGEN_GEMINI_MODEL,
            MODEL_QUOTA_PROFILES,
            normalizeGeminiModelId,
            normalizeAudioAlignModelId,
            getModelQuotaProfile,
            formatApiKeyTail,
            MAX_BACKUP_KEYS,
            RPM_SAFE_LIMIT,
            RPM_WINDOW_MS,
            RPD_SOFT_LIMIT,
            getQuotaDayKey,
            getKeyFingerprint,
            getBucketKey,
            getRpdLimitFromBucketKey,
            normalizeKeyPool,
            parseRetryDelayMs,
            classifyGeminiError,
            parseTranslationArray,
            buildBatchPromptPayload,
            buildAudioAlignPromptPayload,
            parseAudioAlignResponse,
            reserveRequestSlot,
            reserveRequestSlotForPool,
            applyServerCooldown,
            markKeyDailyExhausted,
            getKeyUsageSnapshot,
            getPoolUsageSnapshot,
            getUsageSnapshot,
            callGeminiWithFailover,
            resetUsageForTesting,
            handleTestKey,
            handleTranslateBatch,
            handleAudioAlignWindow,
            handleGetUsage
        };
    }
})();
