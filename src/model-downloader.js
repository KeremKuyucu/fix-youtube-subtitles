(function (root) {
    'use strict';

    const CACHE_NAME = 'fys-tts-models-v1';
    const DEFAULT_CDN_BASE = 'https://huggingface.co/gitcodeci19/fix-youtube-subtitles-tts/resolve/main';

    /**
     * Core Supertonic 3 + speaker detection ONNX assets.
     * Bundled builds resolve directly via chrome.runtime.getURL() with zero network calls;
     * lightweight builds can fetch on-demand and persist in Cache API.
     */
    const MODEL_ASSETS = [
        { path: 'tts/supertonic3/tts.json', bytes: 4096 },
        { path: 'tts/supertonic3/unicode_indexer.json', bytes: 262144 },
        { path: 'tts/supertonic3/duration_predictor.onnx', bytes: 1990000 },
        { path: 'tts/supertonic3/text_encoder.onnx', bytes: 36400000 },
        { path: 'tts/supertonic3/vector_estimator.onnx', bytes: 256500000 },
        { path: 'tts/supertonic3/vocoder.onnx', bytes: 101400000 },
        { path: 'tts/supertonic3/M1.json', bytes: 295000 },
        { path: 'tts/supertonic3/M2.json', bytes: 295000 },
        { path: 'tts/supertonic3/M3.json', bytes: 295000 },
        { path: 'tts/supertonic3/M4.json', bytes: 295000 },
        { path: 'tts/supertonic3/M5.json', bytes: 295000 },
        { path: 'tts/supertonic3/F1.json', bytes: 295000 },
        { path: 'tts/supertonic3/F2.json', bytes: 295000 },
        { path: 'tts/supertonic3/F3.json', bytes: 295000 },
        { path: 'tts/supertonic3/F4.json', bytes: 295000 },
        { path: 'tts/supertonic3/F5.json', bytes: 295000 }
    ];

    function normalizeRelPath(relPath) {
        return String(relPath || '').replace(/^\/+/, '');
    }

    function buildRemoteUrl(relPath, baseUrl) {
        const cleanBase = String(baseUrl || DEFAULT_CDN_BASE).replace(/\/+$/, '');
        return `${cleanBase}/${normalizeRelPath(relPath)}`;
    }

    function getRuntimeUrl(relPath) {
        if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getURL === 'function') {
            return chrome.runtime.getURL(normalizeRelPath(relPath));
        }
        return normalizeRelPath(relPath);
    }

    /**
     * Checks whether bundled local TTS weights are present inside the installed extension package.
     */
    async function hasBundledModels() {
        try {
            const probeUrl = getRuntimeUrl('tts/supertonic3/tts.json');
            const resp = await fetch(probeUrl, { method: 'GET' });
            return Boolean(resp && resp.ok);
        } catch (_e) {
            return false;
        }
    }

    /**
     * Resolves an asset as ArrayBuffer:
     * 1) Local bundled extension asset (zero network)
     * 2) Cache API (`fys-tts-models-v1`)
     * 3) Remote CDN download (optional on-demand mode) + persist into Cache API
     */
    async function resolveAssetArrayBuffer(relPath, options = {}) {
        const cleanPath = normalizeRelPath(relPath);

        // 1. Try local bundled package first
        try {
            const localResp = await fetch(getRuntimeUrl(cleanPath));
            if (localResp && localResp.ok) {
                return await localResp.arrayBuffer();
            }
        } catch (_e) {
            // Bundled asset absent — fall through to Cache API / remote CDN
        }

        const remoteUrl = buildRemoteUrl(cleanPath, options.baseUrl);
        const cacheAvailable = typeof caches !== 'undefined' && typeof caches.open === 'function';

        // 2. Try Cache API
        if (cacheAvailable) {
            try {
                const cache = await caches.open(CACHE_NAME);
                const cached = await cache.match(remoteUrl);
                if (cached && cached.ok) {
                    return await cached.arrayBuffer();
                }
            } catch (_e) {
                // Ignore cache read errors and attempt fresh fetch
            }
        }

        if (options.allowRemote === false) {
            throw new Error(`Model asset not found locally or in cache: ${cleanPath}`);
        }

        // 3. Download from CDN with optional streaming progress callback
        const resp = await fetch(remoteUrl);
        if (!resp || !resp.ok) {
            throw new Error(`Model download failed (${resp ? resp.status : 'network'}): ${cleanPath}`);
        }

        const total = Number(resp.headers.get('content-length') || 0);
        let buf;
        if (resp.body && typeof resp.body.getReader === 'function' && typeof options.onProgress === 'function') {
            const reader = resp.body.getReader();
            const chunks = [];
            let received = 0;
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (value) {
                    chunks.push(value);
                    received += value.byteLength;
                    options.onProgress({ path: cleanPath, received, total });
                }
            }
            const merged = new Uint8Array(received);
            let offset = 0;
            for (const c of chunks) {
                merged.set(c, offset);
                offset += c.byteLength;
            }
            buf = merged.buffer;
        } else {
            buf = await resp.arrayBuffer();
            if (typeof options.onProgress === 'function') {
                options.onProgress({ path: cleanPath, received: buf.byteLength, total: total || buf.byteLength });
            }
        }

        if (cacheAvailable) {
            try {
                const cache = await caches.open(CACHE_NAME);
                await cache.put(remoteUrl, new Response(buf.slice(0), {
                    status: 200,
                    headers: { 'Content-Type': cleanPath.endsWith('.json') ? 'application/json' : 'application/octet-stream' }
                }));
            } catch (_e) {
                // Quota or cache write error should not fail playback
            }
        }

        return buf;
    }

    /**
     * Reports current bundled / cached model storage status.
     */
    async function getCacheStatus(baseUrl) {
        const bundled = await hasBundledModels();
        let cachedCount = 0;
        let cachedBytes = 0;
        if (typeof caches !== 'undefined' && typeof caches.open === 'function') {
            try {
                const cache = await caches.open(CACHE_NAME);
                for (const asset of MODEL_ASSETS) {
                    const hit = await cache.match(buildRemoteUrl(asset.path, baseUrl));
                    if (hit && hit.ok) {
                        cachedCount++;
                        const cl = Number(hit.headers.get('content-length') || asset.bytes || 0);
                        cachedBytes += Number.isFinite(cl) ? cl : 0;
                    }
                }
            } catch (_e) {
                // Ignore cache inspection failures
            }
        }
        return {
            bundled,
            cachedCount,
            totalCount: MODEL_ASSETS.length,
            cachedBytes,
            ready: bundled || cachedCount === MODEL_ASSETS.length
        };
    }

    /**
     * Clears all downloaded dubbing model files from Cache API.
     */
    async function clearCachedModels() {
        if (typeof caches === 'undefined' || typeof caches.delete !== 'function') return false;
        try {
            return await caches.delete(CACHE_NAME);
        } catch (_e) {
            return false;
        }
    }

    const api = {
        CACHE_NAME,
        DEFAULT_CDN_BASE,
        MODEL_ASSETS,
        hasBundledModels,
        resolveAssetArrayBuffer,
        getCacheStatus,
        clearCachedModels
    };

    root.FixYtSubModelDownloader = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : self);
