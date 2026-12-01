(function () {
    'use strict';

    const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
    const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
    const USAGE_STORAGE_KEY = 'fysGeminiUsage';
    const MAX_BACKUP_KEYS = 5;

    // Safe client-side guard matching Gemini 3.5 Flash Lite free tier (15 RPM / 500 RPD, UTC-8 reset)
    const RPM_SAFE_LIMIT = 14;
    const RPM_WINDOW_MS = 61000;
    const RPD_SOFT_LIMIT = 500;
    const MAX_RETRY_DELAY_MS = 65000;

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

    function normalizeBucket(raw, nowMs = Date.now()) {
        const today = getQuotaDayKey(nowMs);
        const src = raw && typeof raw === 'object' ? raw : {};
        const cutoff = nowMs - RPM_WINDOW_MS;
        const recent = Array.isArray(src.recentTimestamps)
            ? src.recentTimestamps.filter(ts => typeof ts === 'number' && ts > cutoff && ts <= nowMs + 5000).sort((a, b) => a - b)
            : [];
        const sameDay = src.dayKey === today;
        const dayCount = sameDay && typeof src.dayCount === 'number' && src.dayCount >= 0 ? src.dayCount : 0;
        const dailyExhausted = sameDay ? Boolean(src.dailyExhausted || dayCount >= RPD_SOFT_LIMIT) : false;
        const cooldownUntil = typeof src.cooldownUntil === 'number' && src.cooldownUntil > nowMs ? src.cooldownUntil : 0;
        return { recentTimestamps: recent, dayKey: today, dayCount, dailyExhausted, cooldownUntil };
    }

    function normalizeUsageStore(raw, nowMs = Date.now()) {
        const today = getQuotaDayKey(nowMs);
        const byKey = {};
        if (raw && typeof raw === 'object' && raw.version === 2 && raw.byKey && typeof raw.byKey === 'object') {
            for (const [fp, bucket] of Object.entries(raw.byKey)) {
                const norm = normalizeBucket(bucket, nowMs);
                // Keep active buckets for today or active cooldowns; drop stale unused buckets
                if (norm.recentTimestamps.length > 0 || norm.dayCount > 0 || norm.dailyExhausted || norm.cooldownUntil > nowMs) {
                    byKey[fp] = norm;
                }
            }
        } else if (raw && typeof raw === 'object' && Array.isArray(raw.recentTimestamps)) {
            // Migrate legacy single-bucket state under __default__ cleanly
            const norm = normalizeBucket(raw, nowMs);
            if (norm.dayKey === today && (norm.recentTimestamps.length > 0 || norm.dayCount > 0 || norm.cooldownUntil > nowMs)) {
                byKey.__default__ = norm;
            }
        }
        return { version: 2, byKey };
    }

    function getBucketForKey(apiKey, nowMs = Date.now()) {
        const fp = getKeyFingerprint(apiKey);
        const existing = usageStore.byKey[fp];
        const norm = normalizeBucket(existing, nowMs);
        usageStore.byKey[fp] = norm;
        return norm;
    }

    function loadUsageState() {
        if (usageLoaded) {
            usageStore = normalizeUsageStore(usageStore);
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

    function persistUsageState() {
        if (!hasExtStorage) return;
        usageStore = normalizeUsageStore(usageStore);
        extStorageSet({ [USAGE_STORAGE_KEY]: usageStore });
    }

    function getKeyUsageSnapshot(apiKey, nowMs = Date.now()) {
        const bucket = getBucketForKey(apiKey, nowMs);
        let waitMs = 0;
        if (bucket.cooldownUntil > nowMs) {
            waitMs = Math.max(waitMs, bucket.cooldownUntil - nowMs);
        }
        if (bucket.recentTimestamps.length >= RPM_SAFE_LIMIT) {
            const oldest = bucket.recentTimestamps[0];
            waitMs = Math.max(waitMs, (oldest + RPM_WINDOW_MS) - nowMs);
        }
        const dailyExhausted = Boolean(bucket.dailyExhausted || bucket.dayCount >= RPD_SOFT_LIMIT);
        const clampedWait = Math.max(0, Math.ceil(waitMs));
        return {
            rpmUsed: bucket.recentTimestamps.length,
            rpmLimit: RPM_SAFE_LIMIT,
            rpdUsed: bucket.dayCount,
            rpdLimit: RPD_SOFT_LIMIT,
            waitMs: dailyExhausted ? 0 : clampedWait,
            resetInSec: dailyExhausted ? 0 : Math.max(0, Math.ceil(clampedWait / 1000)),
            dailyExhausted,
            status: dailyExhausted ? 'daily_full' : (clampedWait > 0 ? 'cooldown' : 'ready')
        };
    }

    /**
     * Computes aggregate pool usage across [primary, ...backups].
     * If ANY key in the pool still has free slots, waitMs/resetInSec is 0.
     * Otherwise reports the minimum waitMs until the soonest key resets.
     */
    function getPoolUsageSnapshot(keys, nowMs = Date.now()) {
        const pool = Array.isArray(keys) && keys.length > 0 ? normalizeKeyPool(keys) : ['__default__'];
        const perKey = pool.map(k => getKeyUsageSnapshot(k, nowMs));
        const rpmUsed = perKey.reduce((acc, s) => acc + s.rpmUsed, 0);
        const rpdUsed = perKey.reduce((acc, s) => acc + s.rpdUsed, 0);
        const rpmLimit = RPM_SAFE_LIMIT * perKey.length;
        const rpdLimit = RPD_SOFT_LIMIT * perKey.length;
        const readyIdx = perKey.findIndex(s => s.status === 'ready');
        const readyKeys = perKey.filter(s => s.status === 'ready').length;
        const allDailyExhausted = perKey.length > 0 && perKey.every(s => s.dailyExhausted);

        let waitMs = 0;
        if (readyIdx === -1 && !allDailyExhausted) {
            const nonExhaustedWaits = perKey.filter(s => !s.dailyExhausted && s.waitMs > 0).map(s => s.waitMs);
            waitMs = nonExhaustedWaits.length > 0 ? Math.min(...nonExhaustedWaits) : 0;
        }

        return {
            rpmUsed,
            rpmLimit,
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
                resetInSec: s.resetInSec,
                dailyExhausted: s.dailyExhausted
            }))
        };
    }

    /**
     * Backward-compatible snapshot helper (supports single key string, key array, or default bucket).
     */
    function getUsageSnapshot(keyOrKeys, nowMs = Date.now()) {
        if (typeof keyOrKeys === 'number') {
            return getKeyUsageSnapshot('__default__', keyOrKeys);
        }
        if (Array.isArray(keyOrKeys)) {
            return getPoolUsageSnapshot(keyOrKeys, nowMs);
        }
        return getKeyUsageSnapshot(keyOrKeys || '__default__', nowMs);
    }

    /**
     * Atomically selects the highest-priority key in `keys` that still has quota
     * headroom and reserves one slot inside its 61s sliding window.
     */
    function reserveRequestSlotForPool(keys, options = {}) {
        const pool = normalizeKeyPool(keys);
        const effectivePool = pool.length > 0 ? pool : ['__default__'];
        const countAgainstQuota = options.countAgainstQuota !== false;
        const excludeSet = options.excludeKeys instanceof Set ? options.excludeKeys : new Set();

        const job = async () => {
            await loadUsageState();
            const nowMs = Date.now();
            const eligible = [];

            for (let i = 0; i < effectivePool.length; i++) {
                const k = effectivePool[i];
                if (excludeSet.has(k)) continue;
                const snap = getKeyUsageSnapshot(k, nowMs);
                eligible.push({ apiKey: k, keyIndex: i, snap });
                if (!snap.dailyExhausted && snap.waitMs === 0) {
                    if (countAgainstQuota) {
                        const bucket = getBucketForKey(k, nowMs);
                        bucket.recentTimestamps.push(nowMs);
                        bucket.dayCount += 1;
                        persistUsageState();
                    }
                    return {
                        allowed: true,
                        apiKey: k,
                        keyIndex: i,
                        usage: getPoolUsageSnapshot(effectivePool, nowMs)
                    };
                }
            }

            const poolSnap = getPoolUsageSnapshot(effectivePool, nowMs);
            if (eligible.length === 0) {
                return { allowed: false, code: 'no_more_keys', waitMs: poolSnap.waitMs, usage: poolSnap };
            }

            const allEligibleDaily = eligible.every(e => e.snap.dailyExhausted);
            if (allEligibleDaily) {
                return { allowed: false, code: 'daily_limit', waitMs: 0, usage: poolSnap };
            }

            const waits = eligible.filter(e => !e.snap.dailyExhausted && e.snap.waitMs > 0).map(e => e.snap.waitMs);
            const minWaitMs = waits.length > 0 ? Math.min(...waits) : poolSnap.waitMs;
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

    function applyServerCooldown(delayMs, apiKey = '__default__') {
        const nowMs = Date.now();
        const bucket = getBucketForKey(apiKey, nowMs);
        bucket.cooldownUntil = Math.max(bucket.cooldownUntil, nowMs + delayMs);
        persistUsageState();
    }

    function markKeyDailyExhausted(apiKey = '__default__') {
        const nowMs = Date.now();
        const bucket = getBucketForKey(apiKey, nowMs);
        bucket.dailyExhausted = true;
        bucket.dayCount = Math.max(bucket.dayCount, RPD_SOFT_LIMIT);
        persistUsageState();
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
        return parts.map(p => (p && typeof p.text === 'string' ? p.text : '')).join('');
    }

    function parseTranslationArray(rawText) {
        const cleaned = String(rawText || '')
            .trim()
            .replace(/^```(?:json)?\s*/i, '')
            .replace(/\s*```$/i, '')
            .trim();
        if (!cleaned) return null;

        try {
            const parsed = JSON.parse(cleaned);
            return Array.isArray(parsed) ? parsed : null;
        } catch (e) {
            const start = cleaned.indexOf('[');
            const end = cleaned.lastIndexOf(']');
            if (start !== -1 && end > start) {
                try {
                    const sliced = JSON.parse(cleaned.slice(start, end + 1));
                    return Array.isArray(sliced) ? sliced : null;
                } catch (e2) {
                    return null;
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
        const url = `${API_BASE}/${encodeURIComponent(safeModel)}:generateContent`;
        const triedKeys = new Set();
        let lastFailure = null;

        for (let attempt = 0; attempt < pool.length; attempt++) {
            const slot = await reserveRequestSlotForPool(pool, {
                excludeKeys: triedKeys,
                countAgainstQuota: opts.countAgainstQuota !== false
            });

            if (!slot.allowed) {
                if (slot.code === 'no_more_keys' && lastFailure) {
                    return { ...lastFailure, usage: getPoolUsageSnapshot(pool) };
                }
                const waitMs = slot.waitMs || 0;
                return {
                    ok: false,
                    code: slot.code === 'no_more_keys' ? 'rate_wait' : slot.code,
                    waitMs,
                    retryAfterMs: waitMs,
                    usage: slot.usage,
                    message: slot.code === 'daily_limit'
                        ? 'Daily soft quota reached on all keys'
                        : `RPM guard active (${Math.ceil(waitMs / 1000)}s)`
                };
            }

            const activeKey = slot.apiKey;
            triedKeys.add(activeKey);

            const t0 = Date.now();
            let res;
            let bodyText = '';
            try {
                res = await fetch(url, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'x-goog-api-key': activeKey
                    },
                    body: JSON.stringify(payload)
                });
                bodyText = await res.text();
            } catch (netErr) {
                lastFailure = {
                    ok: false,
                    elapsedMs: Date.now() - t0,
                    code: 'network',
                    usage: getPoolUsageSnapshot(pool),
                    message: netErr && netErr.message ? netErr.message : 'Network error'
                };
                // Network error is shared across all keys; abort failover immediately
                return lastFailure;
            }

            const elapsedMs = Date.now() - t0;
            if (!res.ok) {
                const errInfo = classifyGeminiError(res.status, bodyText, res.headers && res.headers.get('retry-after'));
                if (errInfo.code === 'rate_limit' && errInfo.retryAfterMs > 0) {
                    applyServerCooldown(errInfo.retryAfterMs, activeKey);
                } else if (errInfo.code === 'daily_limit') {
                    markKeyDailyExhausted(activeKey);
                }

                lastFailure = {
                    ok: false,
                    elapsedMs,
                    waitMs: errInfo.retryAfterMs || 0,
                    usage: getPoolUsageSnapshot(pool),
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
                return {
                    ok: false,
                    elapsedMs,
                    code: 'parse_error',
                    status: res.status,
                    usage: getPoolUsageSnapshot(pool),
                    message: 'Invalid JSON response'
                };
            }

            return {
                ok: true,
                elapsedMs,
                data,
                usedKeyIndex: slot.keyIndex,
                usage: getPoolUsageSnapshot(pool)
            };
        }

        return lastFailure || {
            ok: false,
            code: 'rate_wait',
            usage: getPoolUsageSnapshot(pool),
            message: 'No available API key'
        };
    }

    async function handleTestKey(msg) {
        const apiKey = String((msg && msg.apiKey) || '').trim();
        const model = String((msg && msg.model) || DEFAULT_GEMINI_MODEL).trim();
        if (!apiKey) {
            return { ok: false, code: 'invalid_key', message: 'API key is empty' };
        }
        try {
            const result = await callGeminiWithFailover([apiKey], model, {
                contents: [{ role: 'user', parts: [{ text: 'Reply with OK.' }] }],
                generationConfig: { maxOutputTokens: 8, temperature: 0 }
            });
            if (!result.ok) return result;
            return { ok: true, latencyMs: result.elapsedMs, model, usage: result.usage };
        } catch (err) {
            return { ok: false, code: 'network', message: err && err.message ? err.message : 'Network error' };
        }
    }

    function buildBatchPromptPayload(cues, targetLangName, videoTitle, prevContext, nextContext, channelName) {
        const sysLines = [
            `You are a professional YouTube subtitle translator translating captions into natural, idiomatic ${targetLangName}.`,
            videoTitle ? `Video title for domain context: "${videoTitle}".` : '',
            channelName ? `Channel name for speaker/domain context: "${channelName}".` : '',
            'Rules:',
            '- Translate each item\'s "t" field accurately using surrounding cues and context.',
            '- Preserve the EXACT array length and EVERY "id" 1-to-1. Never merge, drop, reorder, or invent items.',
            '- Keep translations concise and natural for on-screen subtitle reading (no notes, no markdown, no hallucinated pet names).',
            '- Keep technical terms, software/brand names, and domain vocabulary accurate for the video topic.',
            '- Return ONLY a valid JSON array: [{"id": <number>, "t": "<translated text>"}].'
        ].filter(Boolean);

        const userLines = [];
        if (Array.isArray(prevContext) && prevContext.length > 0) {
            userLines.push(`Previous context (do NOT include in output): ${prevContext.join(' | ')}`);
        }
        if (Array.isArray(nextContext) && nextContext.length > 0) {
            userLines.push(`Following context (do NOT include in output): ${nextContext.join(' | ')}`);
        }
        userLines.push('Translate this JSON array:');
        userLines.push(JSON.stringify(cues.map(c => ({ id: c.id, t: c.t }))));

        return {
            systemInstruction: { parts: [{ text: sysLines.join('\n') }] },
            contents: [{ role: 'user', parts: [{ text: userLines.join('\n') }] }],
            generationConfig: {
                temperature: 0.2,
                responseMimeType: 'application/json'
            }
        };
    }

    async function handleTranslateBatch(msg) {
        const keyPool = Array.isArray(msg && msg.apiKeys) && msg.apiKeys.length > 0
            ? normalizeKeyPool(msg.apiKeys)
            : normalizeKeyPool(msg && msg.apiKey, msg && msg.backupKeys);
        const model = String((msg && msg.model) || DEFAULT_GEMINI_MODEL).trim();
        const targetLangName = String((msg && msg.targetLangName) || 'English').trim();
        const videoTitle = String((msg && msg.videoTitle) || '').slice(0, 140);
        const channelName = String((msg && msg.channelName) || '').slice(0, 80);
        const cues = Array.isArray(msg && msg.cues) ? msg.cues : [];
        const prevContext = Array.isArray(msg && msg.prevContext) ? msg.prevContext : [];
        const nextContext = Array.isArray(msg && msg.nextContext) ? msg.nextContext : [];

        if (keyPool.length === 0) return { ok: false, code: 'invalid_key', message: 'API key is missing' };
        if (cues.length === 0) {
            await loadUsageState();
            return { ok: true, translations: {}, latencyMs: 0, usage: getPoolUsageSnapshot(keyPool) };
        }

        try {
            const payload = buildBatchPromptPayload(cues, targetLangName, videoTitle, prevContext, nextContext, channelName);
            const first = await callGeminiWithFailover(keyPool, model, payload);
            if (!first.ok) return first;

            const rawText = extractTextFromResponse(first.data);
            const arr = parseTranslationArray(rawText);
            if (!arr) {
                return { ok: false, code: 'parse_error', usage: first.usage, message: 'Model did not return valid JSON array' };
            }

            const translations = {};
            for (const item of arr) {
                if (item && (typeof item.id === 'number' || typeof item.id === 'string') && typeof item.t === 'string') {
                    const numId = Number(item.id);
                    if (Number.isFinite(numId) && item.t.trim()) {
                        translations[numId] = item.t.trim();
                    }
                }
            }

            // If a small subset of IDs were dropped and pool headroom remains, retry missing IDs once
            const missing = cues.filter(c => !(c.id in translations));
            const snap = getPoolUsageSnapshot(keyPool);
            if (missing.length > 0 && missing.length <= Math.max(8, Math.floor(cues.length * 0.25)) && snap.waitMs === 0 && !snap.dailyExhausted) {
                const retryPayload = buildBatchPromptPayload(missing, targetLangName, videoTitle, prevContext, nextContext, channelName);
                const retry = await callGeminiWithFailover(keyPool, model, retryPayload);
                if (retry.ok) {
                    const retryArr = parseTranslationArray(extractTextFromResponse(retry.data));
                    if (retryArr) {
                        for (const item of retryArr) {
                            if (item && typeof item.t === 'string') {
                                const numId = Number(item.id);
                                if (Number.isFinite(numId) && item.t.trim()) {
                                    translations[numId] = item.t.trim();
                                }
                            }
                        }
                    }
                }
            }

            return {
                ok: true,
                translations,
                latencyMs: first.elapsedMs,
                usedKeyIndex: first.usedKeyIndex,
                matchedCount: cues.filter(c => c.id in translations).length,
                totalCount: cues.length,
                usage: getPoolUsageSnapshot(keyPool)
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
        return { ok: true, usage: getPoolUsageSnapshot(pool) };
    }

    function resetUsageForTesting() {
        usageLoaded = true;
        usageStore = { version: 2, byKey: {} };
    }

    const DUB_OFFSCREEN_PATH = 'tts-offscreen.html';
    const DUB_IDLE_UNLOAD_MS = 4 * 60 * 1000;
    let dubOffscreenPromise = null;
    let dubDisposePromise = null;
    let dubIdleTimer = null;
    let dubDispatchSeq = 0;
    let dubSessionEpoch = 0;
    const dubTabLatestState = new Map();

    function clearDubIdleUnload() {
        if (dubIdleTimer) {
            clearTimeout(dubIdleTimer);
            dubIdleTimer = null;
        }
    }

    function scheduleDubIdleUnload(delayMs = DUB_IDLE_UNLOAD_MS) {
        clearDubIdleUnload();
        if (!rawExtApi || !rawExtApi.offscreen) return;
        const scheduledEpoch = dubSessionEpoch;
        dubIdleTimer = setTimeout(() => {
            dubIdleTimer = null;
            if (scheduledEpoch === dubSessionEpoch) {
                closeDubOffscreenDocument();
            }
        }, delayMs);
    }

    async function hasDubOffscreenDocument() {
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

    async function closeDubOffscreenDocument() {
        clearDubIdleUnload();
        if (!rawExtApi || !rawExtApi.offscreen || typeof rawExtApi.offscreen.closeDocument !== 'function') {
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
        if (!rawExtApi || !rawExtApi.offscreen) {
            return { ok: false, supported: false };
        }
        if (action === 'DISPOSE') {
            return closeDubOffscreenDocument();
        }
        dubSessionEpoch += 1;
        if (action === 'PLAY' || action === 'PREFETCH' || action === 'RESUME' || action === 'PREPARE' || action === 'SET_VOICE' || action === 'EMBED_SPEAKERS' || action === 'CLASSIFY_GENDER') {
            scheduleDubIdleUnload();
        } else if (action === 'STOP' || action === 'PAUSE') {
            scheduleDubIdleUnload();
        }

        const tabId = sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : (msg && msg.tabId);
        const stateKey = tabId !== undefined ? tabId : '__global';
        let playSeq = 0;

        if (action === 'PLAY' || action === 'PAUSE' || action === 'STOP' || action === 'RESUME') {
            playSeq = ++dubDispatchSeq;
            dubTabLatestState.set(stateKey, { action, seq: playSeq });
        }

        if (action === 'STOP' || action === 'PAUSE' || action === 'SET_VOLUME' || action === 'SET_VOICE') {
            if (dubOffscreenPromise) {
                try { await dubOffscreenPromise; } catch (e) { }
            }
            const exists = await hasDubOffscreenDocument();
            if (!exists) return { ok: true };
        } else {
            const ready = await ensureDubOffscreenDocument();
            if (!ready) return { ok: false, supported: false };
            if (action === 'PLAY') {
                const latest = dubTabLatestState.get(stateKey);
                if (latest && latest.seq !== playSeq) {
                    return { ok: false, stale: true };
                }
            }
        }

        return globalThis.chrome.runtime.sendMessage({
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
            cues: msg && msg.cues,
            audioWindow: msg && msg.audioWindow,
            computeAcoustics: Boolean(msg && msg.computeAcoustics),
            genderItems: msg && msg.genderItems
        });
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
                    playGeneration: msg.playGeneration
                });
            } catch (e) { }
        }
        return { ok: true };
    }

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
            pairTgt = pairSrc === 'en' ? 'en' : 'en';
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
        try {
            if (typeof caches !== 'undefined' && typeof caches.delete === 'function') {
                const deleted = await caches.delete('fys-tts-models-v1');
                return { ok: true, deleted };
            }
        } catch (_e) {
            // Ignore cache API unavailability
        }
        return { ok: false, deleted: false };
    }

    function dispatchRuntimeMessage(msg, sender) {
        if (!msg || typeof msg.type !== 'string') return undefined;
        if (msg.type === 'GEMINI_TEST_KEY') return handleTestKey(msg);
        if (msg.type === 'GEMINI_TRANSLATE_BATCH') return handleTranslateBatch(msg);
        if (msg.type === 'GEMINI_GET_USAGE') return handleGetUsage(msg);
        if (msg.type === 'LOOKUP_WORD') return handleLookupWord(msg);
        if (msg.type === 'CLEAR_MODEL_CACHE') return handleClearModelCache();
        if (msg.type === 'DUB_PREPARE') return forwardToDubOffscreen('PREPARE', msg, sender);
        if (msg.type === 'DUB_PREFETCH') return forwardToDubOffscreen('PREFETCH', msg, sender);
        if (msg.type === 'DUB_PLAY') return forwardToDubOffscreen('PLAY', msg, sender);
        if (msg.type === 'DUB_PAUSE') return forwardToDubOffscreen('PAUSE', msg, sender);
        if (msg.type === 'DUB_RESUME') return forwardToDubOffscreen('RESUME', msg, sender);
        if (msg.type === 'DUB_STOP') return forwardToDubOffscreen('STOP', msg, sender);
        if (msg.type === 'DUB_SET_VOLUME') return forwardToDubOffscreen('SET_VOLUME', msg, sender);
        if (msg.type === 'DUB_SET_VOICE') return forwardToDubOffscreen('SET_VOICE', msg, sender);
        if (msg.type === 'DUB_EMBED_SPEAKERS') return forwardToDubOffscreen('EMBED_SPEAKERS', msg, sender);
        if (msg.type === 'DUB_CLASSIFY_GENDER') return forwardToDubOffscreen('CLASSIFY_GENDER', msg, sender);
        if (msg.type === 'DUB_DISPOSE') return forwardToDubOffscreen('DISPOSE', msg, sender);
        if (msg.type === 'DUB_OFFSCREEN_EVENT') return forwardDubEventToTab(msg);
        return undefined;
    }

    // Automatically free offscreen WebGPU/ONNX RAM whenever user disables dubbing or closes all YouTube tabs
    if (rawExtApi && rawExtApi.storage && rawExtApi.storage.onChanged) {
        try {
            rawExtApi.storage.onChanged.addListener((changes, area) => {
                if (area === 'local' && changes && changes.voiceDubEnabled && changes.voiceDubEnabled.newValue === false) {
                    closeDubOffscreenDocument();
                }
            });
        } catch (e) { }
    }
    if (rawExtApi && rawExtApi.tabs && rawExtApi.tabs.onRemoved) {
        try {
            rawExtApi.tabs.onRemoved.addListener(async (tabId) => {
                dubTabLatestState.delete(tabId);
                if (!rawExtApi.offscreen || !(await hasDubOffscreenDocument())) return;
                if (typeof rawExtApi.tabs.query === 'function') {
                    rawExtApi.tabs.query({ url: ['https://www.youtube.com/*'] }, (tabs) => {
                        if (globalThis.chrome && globalThis.chrome.runtime && globalThis.chrome.runtime.lastError) return;
                        if (!Array.isArray(tabs) || tabs.length === 0) {
                            closeDubOffscreenDocument();
                        }
                    });
                }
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
            MAX_BACKUP_KEYS,
            RPM_SAFE_LIMIT,
            RPM_WINDOW_MS,
            RPD_SOFT_LIMIT,
            getQuotaDayKey,
            getKeyFingerprint,
            normalizeKeyPool,
            parseRetryDelayMs,
            classifyGeminiError,
            parseTranslationArray,
            buildBatchPromptPayload,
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
            handleGetUsage
        };
    }
})();
