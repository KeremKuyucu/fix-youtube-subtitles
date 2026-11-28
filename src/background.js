(function () {
    'use strict';

    const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
    const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
    const USAGE_STORAGE_KEY = 'fysGeminiUsage';

    // Safe client-side guard matching Gemini 3.5 Flash Lite free tier (15 RPM / 500 RPD, UTC-8 reset)
    const RPM_SAFE_LIMIT = 14;
    const RPM_WINDOW_MS = 61000;
    const RPD_SOFT_LIMIT = 500;
    const MAX_RETRY_DELAY_MS = 65000;

    let usageLoaded = false;
    let usageState = {
        recentTimestamps: [],
        dayKey: '',
        dayCount: 0,
        cooldownUntil: 0
    };
    let slotMutex = Promise.resolve();

    const hasChromeStorage = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;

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

    function normalizeUsageState(raw, nowMs = Date.now()) {
        const today = getQuotaDayKey(nowMs);
        const src = raw && typeof raw === 'object' ? raw : {};
        const cutoff = nowMs - RPM_WINDOW_MS;
        const recent = Array.isArray(src.recentTimestamps)
            ? src.recentTimestamps.filter(ts => typeof ts === 'number' && ts > cutoff && ts <= nowMs + 5000).sort((a, b) => a - b)
            : [];
        const sameDay = src.dayKey === today;
        const dayCount = sameDay && typeof src.dayCount === 'number' && src.dayCount >= 0 ? src.dayCount : 0;
        const cooldownUntil = typeof src.cooldownUntil === 'number' && src.cooldownUntil > nowMs ? src.cooldownUntil : 0;
        return { recentTimestamps: recent, dayKey: today, dayCount, cooldownUntil };
    }

    function loadUsageState() {
        if (usageLoaded) {
            usageState = normalizeUsageState(usageState);
            return Promise.resolve(usageState);
        }
        if (!hasChromeStorage) {
            usageLoaded = true;
            usageState = normalizeUsageState(usageState);
            return Promise.resolve(usageState);
        }
        return new Promise((resolve) => {
            try {
                chrome.storage.local.get({ [USAGE_STORAGE_KEY]: null }, (res) => {
                    usageLoaded = true;
                    usageState = normalizeUsageState(res && res[USAGE_STORAGE_KEY]);
                    resolve(usageState);
                });
            } catch (e) {
                usageLoaded = true;
                usageState = normalizeUsageState(usageState);
                resolve(usageState);
            }
        });
    }

    function persistUsageState() {
        if (!hasChromeStorage) return;
        try {
            chrome.storage.local.set({ [USAGE_STORAGE_KEY]: usageState });
        } catch (e) { }
    }

    function getUsageSnapshot(nowMs = Date.now()) {
        usageState = normalizeUsageState(usageState, nowMs);
        let waitMs = 0;
        if (usageState.cooldownUntil > nowMs) {
            waitMs = Math.max(waitMs, usageState.cooldownUntil - nowMs);
        }
        if (usageState.recentTimestamps.length >= RPM_SAFE_LIMIT) {
            const oldest = usageState.recentTimestamps[0];
            waitMs = Math.max(waitMs, (oldest + RPM_WINDOW_MS) - nowMs);
        }
        return {
            rpmUsed: usageState.recentTimestamps.length,
            rpmLimit: RPM_SAFE_LIMIT,
            rpdUsed: usageState.dayCount,
            rpdLimit: RPD_SOFT_LIMIT,
            waitMs: Math.max(0, Math.ceil(waitMs)),
            resetInSec: Math.max(0, Math.ceil(waitMs / 1000)),
            dailyExhausted: usageState.dayCount >= RPD_SOFT_LIMIT
        };
    }

    /**
     * Atomically checks and reserves one Gemini API slot inside the 60s rolling window.
     * Prevents concurrent workers from bursting past 14 RPM.
     */
    function reserveRequestSlot(options = {}) {
        const countAgainstQuota = options.countAgainstQuota !== false;
        const job = async () => {
            await loadUsageState();
            const nowMs = Date.now();
            const snap = getUsageSnapshot(nowMs);

            if (snap.dailyExhausted) {
                return { allowed: false, code: 'daily_limit', waitMs: 0, usage: snap };
            }
            if (snap.waitMs > 0) {
                return { allowed: false, code: 'rate_wait', waitMs: snap.waitMs, usage: snap };
            }

            if (countAgainstQuota) {
                usageState.recentTimestamps.push(nowMs);
                usageState.dayCount += 1;
                persistUsageState();
            }
            return { allowed: true, usage: getUsageSnapshot(nowMs) };
        };

        const chained = slotMutex.then(job, job);
        slotMutex = chained.then(() => { }, () => { });
        return chained;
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

    function applyServerCooldown(delayMs) {
        const nowMs = Date.now();
        usageState = normalizeUsageState(usageState, nowMs);
        usageState.cooldownUntil = Math.max(usageState.cooldownUntil, nowMs + delayMs);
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

    async function callGeminiGenerate(apiKey, model, payload, opts = {}) {
        const slot = await reserveRequestSlot({ countAgainstQuota: opts.countAgainstQuota !== false });
        if (!slot.allowed) {
            return {
                ok: false,
                code: slot.code,
                waitMs: slot.waitMs,
                retryAfterMs: slot.waitMs,
                usage: slot.usage,
                message: slot.code === 'daily_limit' ? 'Daily soft quota reached' : `RPM guard active (${Math.ceil(slot.waitMs / 1000)}s)`
            };
        }

        const safeModel = String(model || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;
        const url = `${API_BASE}/${encodeURIComponent(safeModel)}:generateContent`;
        const t0 = Date.now();
        const res = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': apiKey
            },
            body: JSON.stringify(payload)
        });
        const elapsedMs = Date.now() - t0;
        const bodyText = await res.text();
        if (!res.ok) {
            const errInfo = classifyGeminiError(res.status, bodyText, res.headers && res.headers.get('retry-after'));
            if (errInfo.code === 'rate_limit' && errInfo.retryAfterMs > 0) {
                applyServerCooldown(errInfo.retryAfterMs);
            }
            return { ok: false, elapsedMs, usage: getUsageSnapshot(), ...errInfo };
        }
        let data;
        try {
            data = JSON.parse(bodyText);
        } catch (e) {
            return { ok: false, elapsedMs, code: 'parse_error', status: res.status, usage: getUsageSnapshot(), message: 'Invalid JSON response' };
        }
        return { ok: true, elapsedMs, data, usage: getUsageSnapshot() };
    }

    async function handleTestKey(msg) {
        const apiKey = String((msg && msg.apiKey) || '').trim();
        const model = String((msg && msg.model) || DEFAULT_GEMINI_MODEL).trim();
        if (!apiKey) {
            return { ok: false, code: 'invalid_key', message: 'API key is empty' };
        }
        try {
            const result = await callGeminiGenerate(apiKey, model, {
                contents: [{ role: 'user', parts: [{ text: 'Reply with OK.' }] }],
                generationConfig: { maxOutputTokens: 8, temperature: 0 }
            });
            if (!result.ok) return result;
            return { ok: true, latencyMs: result.elapsedMs, model, usage: result.usage };
        } catch (err) {
            return { ok: false, code: 'network', message: err && err.message ? err.message : 'Network error' };
        }
    }

    function buildBatchPromptPayload(cues, targetLangName, videoTitle, prevContext, nextContext) {
        const sysLines = [
            `You are a professional YouTube subtitle translator translating captions into natural, idiomatic ${targetLangName}.`,
            videoTitle ? `Video title for domain context: "${videoTitle}".` : '',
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
        const apiKey = String((msg && msg.apiKey) || '').trim();
        const model = String((msg && msg.model) || DEFAULT_GEMINI_MODEL).trim();
        const targetLangName = String((msg && msg.targetLangName) || 'English').trim();
        const videoTitle = String((msg && msg.videoTitle) || '').slice(0, 140);
        const cues = Array.isArray(msg && msg.cues) ? msg.cues : [];
        const prevContext = Array.isArray(msg && msg.prevContext) ? msg.prevContext : [];
        const nextContext = Array.isArray(msg && msg.nextContext) ? msg.nextContext : [];

        if (!apiKey) return { ok: false, code: 'invalid_key', message: 'API key is missing' };
        if (cues.length === 0) {
            await loadUsageState();
            return { ok: true, translations: {}, latencyMs: 0, usage: getUsageSnapshot() };
        }

        try {
            const payload = buildBatchPromptPayload(cues, targetLangName, videoTitle, prevContext, nextContext);
            const first = await callGeminiGenerate(apiKey, model, payload);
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

            // If a small subset of IDs were dropped and quota headroom remains, retry missing IDs once
            const missing = cues.filter(c => !(c.id in translations));
            const snap = getUsageSnapshot();
            if (missing.length > 0 && missing.length <= Math.max(8, Math.floor(cues.length * 0.25)) && snap.waitMs === 0 && !snap.dailyExhausted) {
                const retryPayload = buildBatchPromptPayload(missing, targetLangName, videoTitle, prevContext, nextContext);
                const retry = await callGeminiGenerate(apiKey, model, retryPayload);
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
                matchedCount: cues.filter(c => c.id in translations).length,
                totalCount: cues.length,
                usage: getUsageSnapshot()
            };
        } catch (err) {
            return { ok: false, code: 'network', message: err && err.message ? err.message : 'Network error' };
        }
    }

    async function handleGetUsage() {
        await loadUsageState();
        return { ok: true, usage: getUsageSnapshot() };
    }

    function resetUsageForTesting() {
        usageLoaded = true;
        usageState = normalizeUsageState(null);
    }

    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
        chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
            if (!msg || typeof msg.type !== 'string') return;
            if (msg.type === 'GEMINI_TEST_KEY') {
                handleTestKey(msg).then(sendResponse);
                return true;
            }
            if (msg.type === 'GEMINI_TRANSLATE_BATCH') {
                handleTranslateBatch(msg).then(sendResponse);
                return true;
            }
            if (msg.type === 'GEMINI_GET_USAGE') {
                handleGetUsage().then(sendResponse);
                return true;
            }
        });
    }

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = {
            DEFAULT_GEMINI_MODEL,
            RPM_SAFE_LIMIT,
            RPM_WINDOW_MS,
            RPD_SOFT_LIMIT,
            getQuotaDayKey,
            parseRetryDelayMs,
            classifyGeminiError,
            parseTranslationArray,
            buildBatchPromptPayload,
            reserveRequestSlot,
            applyServerCooldown,
            getUsageSnapshot,
            resetUsageForTesting,
            handleTestKey,
            handleTranslateBatch,
            handleGetUsage
        };
    }
})();
