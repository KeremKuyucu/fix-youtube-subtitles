(function () {
    'use strict';

    if (typeof window === 'undefined' || window.__fysMseTapInstalled) return;
    window.__fysMseTapInstalled = true;

    const MAX_PENDING_BYTES = 2 * 1024 * 1024;
    const MAX_RECENT_QUEUE_BYTES = 4 * 1024 * 1024;
    const MAX_RECENT_CHUNKS = 20;

    let tapEnabled = false;
    let nextStreamId = 1;
    let recentQueueBytes = 0;
    const recentQueue = [];
    const sbStates = new WeakMap();

    function concatU8(a, b) {
        if (!a || a.length === 0) return b || new Uint8Array(0);
        if (!b || b.length === 0) return a;
        const out = new Uint8Array(a.length + b.length);
        out.set(a, 0);
        out.set(b, a.length);
        return out;
    }

    function readUintBE(u8, pos, len) {
        let val = 0;
        for (let i = 0; i < len; i++) {
            val = val * 256 + u8[pos + i];
        }
        return val;
    }

    /**
     * Reads an EBML VINT value (data size or element length). Returns { len, val, unknown } or null.
     */
    function readEbmlVintSize(u8, pos) {
        if (pos >= u8.length) return null;
        const first = u8[pos];
        if (first === 0) return null;
        let len = 1;
        let mask = 0x80;
        while (len <= 8 && (first & mask) === 0) {
            mask >>= 1;
            len += 1;
        }
        if (len > 8 || pos + len > u8.length) return null;
        let val = first & (mask - 1);
        let allOnes = val === (mask - 1);
        for (let i = 1; i < len; i++) {
            const b = u8[pos + i];
            if (b !== 0xff) allOnes = false;
            val = val * 256 + b;
        }
        return { len, val, unknown: allOnes };
    }

    function findMagic(u8, start, b0, b1, b2, b3) {
        const limit = u8.length - 4;
        for (let i = Math.max(0, start); i <= limit; i++) {
            if (u8[i] === b0 && u8[i + 1] === b1 && u8[i + 2] === b2 && u8[i + 3] === b3) {
                return i;
            }
        }
        return -1;
    }

    function looksLikeWebmCluster(u8, pos) {
        if (pos + 8 > u8.length) return false;
        const sz = readEbmlVintSize(u8, pos + 4);
        if (!sz) return false;
        const childPos = pos + 4 + sz.len;
        if (childPos + 3 > u8.length) return true; // Header truncated across append boundary; check next append
        // Standard WebM Cluster always begins with Timecode (0xE7) or Position/PrevSize nearby
        return u8[childPos] === 0xE7 || findTimecodeInClusterHeader(u8, childPos, Math.min(u8.length, childPos + 32)) >= 0;
    }

    function findTimecodeInClusterHeader(u8, start, limit) {
        let p = start;
        while (p + 2 < limit) {
            const id = u8[p];
            if (id === 0xE7) {
                const sz = readEbmlVintSize(u8, p + 1);
                if (!sz || sz.unknown || sz.val > 8 || p + 1 + sz.len + sz.val > u8.length) return -1;
                return readUintBE(u8, p + 1 + sz.len, sz.val);
            }
            if ((id & 0x80) === 0) break; // Non-1-byte child element stops quick header scan
            const sz = readEbmlVintSize(u8, p + 1);
            if (!sz || sz.unknown) break;
            p = p + 1 + sz.len + sz.val;
        }
        return -1;
    }

    function parseWebmTimecodeScale(initU8) {
        // Element ID 0x2A 0xD7 0xB1 (TimecodeScale in Segment Info)
        const limit = Math.min(initU8.length - 6, 4096);
        for (let i = 0; i <= limit; i++) {
            if (initU8[i] === 0x2A && initU8[i + 1] === 0xD7 && initU8[i + 2] === 0xB1) {
                const sz = readEbmlVintSize(initU8, i + 3);
                if (sz && !sz.unknown && sz.val >= 1 && sz.val <= 8 && i + 3 + sz.len + sz.val <= initU8.length) {
                    const scale = readUintBE(initU8, i + 3 + sz.len, sz.val);
                    if (scale >= 1000 && scale <= 1e9) return scale;
                }
            }
        }
        return 1000000; // Default 1ms = 1,000,000 ns
    }

    function fourccAt(u8, pos) {
        return String.fromCharCode(u8[pos], u8[pos + 1], u8[pos + 2], u8[pos + 3]);
    }

    function parseMp4BoxTimescale(moovU8) {
        // Find child box 'mdhd' recursively inside container boxes (moov -> trak -> mdia -> mdhd)
        const scan = (start, end) => {
            let p = start;
            while (p + 8 <= end) {
                let sz = readUintBE(moovU8, p, 4);
                const tp = fourccAt(moovU8, p + 4);
                let hdr = 8;
                if (sz === 1 && p + 16 <= end) {
                    sz = readUintBE(moovU8, p + 8, 8);
                    hdr = 16;
                }
                if (sz < 8 || p + sz > end) break;
                if (tp === 'mdhd' && p + 24 <= end) {
                    const ver = moovU8[p + 8];
                    const tsOff = ver === 1 ? p + 28 : p + 20;
                    if (tsOff + 4 <= p + sz) {
                        const ts = readUintBE(moovU8, tsOff, 4);
                        if (ts > 0) return ts;
                    }
                }
                if (tp === 'trak' || tp === 'mdia' || tp === 'moov') {
                    const nested = scan(p + hdr, p + sz);
                    if (nested > 0) return nested;
                }
                p += sz;
            }
            return 0;
        };
        return scan(0, moovU8.length) || 48000;
    }

    function parseMp4MoofBaseTimeTicks(moofU8) {
        const scan = (start, end) => {
            let p = start;
            while (p + 8 <= end) {
                const sz = readUintBE(moofU8, p, 4);
                const tp = fourccAt(moofU8, p + 4);
                if (sz < 8 || p + sz > end) break;
                if (tp === 'tfdt' && p + 16 <= end) {
                    const ver = moofU8[p + 8];
                    if (ver === 1 && p + 20 <= p + sz) return readUintBE(moofU8, p + 12, 8);
                    if (ver === 0 && p + 16 <= p + sz) return readUintBE(moofU8, p + 12, 4);
                }
                if (tp === 'moof' || tp === 'traf') {
                    const nested = scan(p + 8, p + sz);
                    if (nested !== null) return nested;
                }
                p += sz;
            }
            return null;
        };
        return scan(0, moofU8.length);
    }

    function enqueueOrEmitCombined(state, bodySlice, startSec, extraBodySlice = null) {
        if (!state.initSegment || !bodySlice || bodySlice.length === 0) return;
        const extraLen = extraBodySlice ? extraBodySlice.length : 0;
        const combined = new Uint8Array(state.initSegment.length + bodySlice.length + extraLen);
        combined.set(state.initSegment, 0);
        combined.set(bodySlice, state.initSegment.length);
        if (extraLen > 0) {
            combined.set(extraBodySlice, state.initSegment.length + bodySlice.length);
        }
        const buf = combined.buffer;

        if (tapEnabled) {
            try {
                window.postMessage({
                    source: 'fys-mse-tap',
                    type: 'FYS_MSE_CHUNK',
                    streamId: state.streamId,
                    codecKind: state.kind,
                    startSec,
                    buf
                }, '*', [buf]);
            } catch (e) { }
            return;
        }

        // Buffer recent segments while inactive so toggling dubbing mid-video decodes already-buffered audio immediately
        recentQueue.push({
            streamId: state.streamId,
            codecKind: state.kind,
            startSec,
            bytes: combined
        });
        recentQueueBytes += combined.byteLength;
        while (recentQueue.length > MAX_RECENT_CHUNKS || recentQueueBytes > MAX_RECENT_QUEUE_BYTES) {
            const dropped = recentQueue.shift();
            if (dropped) recentQueueBytes -= dropped.bytes.byteLength;
        }
    }

    function flushRecentQueue() {
        if (!tapEnabled || recentQueue.length === 0) return;
        while (recentQueue.length > 0) {
            const item = recentQueue.shift();
            recentQueueBytes -= item.bytes.byteLength;
            const buf = (item.bytes.byteOffset === 0 && item.bytes.byteLength === item.bytes.buffer.byteLength)
                ? item.bytes.buffer
                : new Uint8Array(item.bytes).buffer;
            try {
                window.postMessage({
                    source: 'fys-mse-tap',
                    type: 'FYS_MSE_CHUNK',
                    streamId: item.streamId,
                    codecKind: item.codecKind,
                    startSec: item.startSec,
                    buf
                }, '*', [buf]);
            } catch (e) { }
        }
        recentQueueBytes = 0;
    }

    function feedWebmBytes(state, chunkU8, timestampOffset) {
        let buf = concatU8(state.pending, chunkU8);

        // Detect new EBML header (e.g. YouTube quality switch or seek reloading init segment);
        // when initSegment is already known, EBML headers appear at chunk start so avoid scanning 500KB payloads.
        const ebmlScanBuf = state.initSegment && buf.length > 64 ? buf.subarray(0, 64) : buf;
        const ebmlPos = findMagic(ebmlScanBuf, 0, 0x1A, 0x45, 0xDF, 0xA3);
        if (ebmlPos >= 0) {
            const clusterAfter = findMagic(buf, ebmlPos + 8, 0x1F, 0x43, 0xB6, 0x75);
            if (clusterAfter > ebmlPos && looksLikeWebmCluster(buf, clusterAfter)) {
                state.initSegment = buf.slice(ebmlPos, clusterAfter);
                state.timecodeScale = parseWebmTimecodeScale(state.initSegment);
                buf = buf.subarray(clusterAfter);
            } else if (!state.initSegment) {
                state.pending = buf.length > MAX_PENDING_BYTES ? new Uint8Array(0) : new Uint8Array(buf);
                return;
            }
        }

        if (!state.initSegment) {
            const firstCluster = findMagic(buf, 0, 0x1F, 0x43, 0xB6, 0x75);
            if (firstCluster > 0 && looksLikeWebmCluster(buf, firstCluster)) {
                state.initSegment = buf.slice(0, firstCluster);
                state.timecodeScale = parseWebmTimecodeScale(state.initSegment);
                buf = buf.subarray(firstCluster);
            } else {
                state.pending = buf.length > MAX_PENDING_BYTES ? new Uint8Array(0) : new Uint8Array(buf);
                return;
            }
        }

        let pos = 0;
        while (pos + 8 <= buf.length) {
            const cPos = findMagic(buf, pos, 0x1F, 0x43, 0xB6, 0x75);
            if (cPos < 0) {
                pos = Math.max(0, buf.length - 4);
                break;
            }
            const sz = readEbmlVintSize(buf, cPos + 4);
            if (!sz) {
                pos = cPos;
                break;
            }
            const headerEnd = cPos + 4 + sz.len;
            if (sz.unknown) {
                // Unknown cluster size: look for next cluster boundary
                let nextC = findMagic(buf, headerEnd + 4, 0x1F, 0x43, 0xB6, 0x75);
                while (nextC >= 0 && !looksLikeWebmCluster(buf, nextC)) {
                    nextC = findMagic(buf, nextC + 4, 0x1F, 0x43, 0xB6, 0x75);
                }
                if (nextC < 0) {
                    pos = cPos;
                    break;
                }
                const tc = findTimecodeInClusterHeader(buf, headerEnd, Math.min(nextC, headerEnd + 32));
                if (tc >= 0) {
                    const startSec = tc * (state.timecodeScale / 1e9) + timestampOffset;
                    enqueueOrEmitCombined(state, buf.subarray(cPos, nextC), startSec);
                }
                pos = nextC;
            } else {
                const cEnd = headerEnd + sz.val;
                if (cEnd > buf.length) {
                    pos = cPos;
                    break;
                }
                const tc = findTimecodeInClusterHeader(buf, headerEnd, Math.min(cEnd, headerEnd + 32));
                if (tc >= 0) {
                    const startSec = tc * (state.timecodeScale / 1e9) + timestampOffset;
                    enqueueOrEmitCombined(state, buf.subarray(cPos, cEnd), startSec);
                }
                pos = cEnd;
            }
        }

        const rem = buf.subarray(pos);
        state.pending = rem.length > MAX_PENDING_BYTES ? new Uint8Array(0) : new Uint8Array(rem);
    }

    function feedMp4Bytes(state, chunkU8, timestampOffset) {
        const buf = concatU8(state.pending, chunkU8);
        let pos = 0;
        while (pos + 8 <= buf.length) {
            let sz = readUintBE(buf, pos, 4);
            const tp = fourccAt(buf, pos + 4);
            if (sz === 1) {
                if (pos + 16 > buf.length) break;
                sz = readUintBE(buf, pos + 8, 8);
            }
            if (sz < 8 || pos + sz > buf.length) break;

            const box = buf.subarray(pos, pos + sz);
            if (tp === 'ftyp') {
                state.pendingFtyp = new Uint8Array(box);
                state.lastMoof = null;
            } else if (tp === 'moov') {
                state.timescale = parseMp4BoxTimescale(box);
                state.initSegment = state.pendingFtyp ? concatU8(state.pendingFtyp, box) : new Uint8Array(box);
                state.lastMoof = null;
            } else if (tp === 'moof') {
                const ticks = parseMp4MoofBaseTimeTicks(box);
                state.lastMoof = new Uint8Array(box);
                state.lastFragStartSec = ticks !== null
                    ? (ticks / Math.max(1, state.timescale)) + timestampOffset
                    : null;
            } else if (tp === 'mdat') {
                if (state.initSegment && state.lastMoof && state.lastFragStartSec !== null) {
                    enqueueOrEmitCombined(state, state.lastMoof, state.lastFragStartSec, box);
                }
                state.lastMoof = null;
                state.lastFragStartSec = null;
            }
            pos += sz;
        }
        const rem = buf.subarray(pos);
        state.pending = rem.length > MAX_PENDING_BYTES ? new Uint8Array(0) : new Uint8Array(rem);
    }

    function toUint8View(data) {
        if (!data) return null;
        if (data instanceof ArrayBuffer) return new Uint8Array(data);
        if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        return null;
    }

    function installMediaSourceHook(MS) {
        if (!MS || !MS.prototype || typeof MS.prototype.addSourceBuffer !== 'function') return;
        const origAddSb = MS.prototype.addSourceBuffer;
        MS.prototype.addSourceBuffer = function (mimeType) {
            const sb = origAddSb.apply(this, arguments);
            try {
                const mime = String(mimeType || '').toLowerCase();
                if (sb && mime.startsWith('audio/')) {
                    const kind = mime.includes('mp4') ? 'mp4' : 'webm';
                    const state = {
                        streamId: nextStreamId++,
                        kind,
                        initSegment: null,
                        pendingFtyp: null,
                        timecodeScale: 1000000,
                        timescale: 48000,
                        lastMoof: null,
                        lastFragStartSec: null,
                        pending: new Uint8Array(0)
                    };
                    sbStates.set(sb, state);

                    const origAppend = sb.appendBuffer;
                    if (typeof origAppend === 'function') {
                        sb.appendBuffer = function (data) {
                            try {
                                const view = toUint8View(data);
                                if (view && view.length > 0) {
                                    const tsOff = Number.isFinite(this.timestampOffset) ? this.timestampOffset : 0;
                                    if (state.kind === 'mp4') {
                                        feedMp4Bytes(state, view, tsOff);
                                    } else {
                                        feedWebmBytes(state, view, tsOff);
                                    }
                                }
                            } catch (e) { }
                            return origAppend.apply(this, arguments);
                        };
                    }

                    const origAbort = sb.abort;
                    if (typeof origAbort === 'function') {
                        sb.abort = function () {
                            try {
                                state.pending = new Uint8Array(0);
                                state.lastMoof = null;
                            } catch (e) { }
                            return origAbort.apply(this, arguments);
                        };
                    }
                }
            } catch (e) { }
            return sb;
        };
    }

    if (typeof window.MediaSource !== 'undefined') installMediaSourceHook(window.MediaSource);
    if (typeof window.ManagedMediaSource !== 'undefined') installMediaSourceHook(window.ManagedMediaSource);

    // Passive read-only /api/timedtext URL tap so isolated content script gets YouTube's
    // signed PO-token caption URL the exact millisecond base.js opens the XHR/fetch.
    const MAX_RECENT_TIMEDTEXT = 12;
    const recentTimedTextUrls = [];

    function recordMainTimedTextUrl(rawUrl) {
        if (!rawUrl || typeof rawUrl !== 'string' || !rawUrl.includes('/api/timedtext')) return;
        let absUrl = rawUrl;
        try {
            absUrl = new URL(rawUrl, window.location.href).href;
        } catch (_e) { }
        const existingIdx = recentTimedTextUrls.indexOf(absUrl);
        if (existingIdx >= 0) recentTimedTextUrls.splice(existingIdx, 1);
        recentTimedTextUrls.push(absUrl);
        while (recentTimedTextUrls.length > MAX_RECENT_TIMEDTEXT) {
            recentTimedTextUrls.shift();
        }
        try {
            window.postMessage({
                source: 'fys-mse-tap',
                type: 'FYS_TIMEDTEXT_URL',
                url: absUrl
            }, '*');
        } catch (_e) { }
    }

    try {
        if (typeof window.XMLHttpRequest === 'function' && window.XMLHttpRequest.prototype && typeof window.XMLHttpRequest.prototype.open === 'function') {
            const origXhrOpen = window.XMLHttpRequest.prototype.open;
            window.XMLHttpRequest.prototype.open = function (_method, url) {
                try {
                    const urlStr = typeof url === 'string'
                        ? url
                        : (url && typeof url.href === 'string' ? url.href : '');
                    if (urlStr && urlStr.includes('/api/timedtext')) {
                        recordMainTimedTextUrl(urlStr);
                    }
                } catch (_e) { }
                return origXhrOpen.apply(this, arguments);
            };
        }
    } catch (_e) { }

    try {
        if (typeof window.fetch === 'function') {
            const origFetch = window.fetch;
            window.fetch = function (input) {
                try {
                    const urlStr = typeof input === 'string'
                        ? input
                        : (input && typeof input.url === 'string'
                            ? input.url
                            : (input && typeof input.href === 'string' ? input.href : ''));
                    if (urlStr && urlStr.includes('/api/timedtext')) {
                        recordMainTimedTextUrl(urlStr);
                    }
                } catch (_e) { }
                return origFetch.apply(this, arguments);
            };
        }
    } catch (_e) { }

    function handleMainCaptionNudge(videoId, action) {
        try {
            const player = document.getElementById('movie_player') || document.querySelector('.html5-video-player');
            if (!player) return;
            const isAd = Boolean(
                player.classList && (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting'))
            );

            if (action === 'prepare' && typeof player.getPlayerResponse === 'function') {
                try {
                    const pr = player.getPlayerResponse();
                    const prVid = pr && pr.videoDetails && pr.videoDetails.videoId;
                    const playStatus = pr && pr.playabilityStatus && pr.playabilityStatus.status;
                    if (prVid && (!videoId || prVid === videoId) && (!playStatus || playStatus === 'OK')) {
                        const tracks = pr.captions
                            && pr.captions.playerCaptionsTracklistRenderer
                            && pr.captions.playerCaptionsTracklistRenderer.captionTracks;
                        window.postMessage({
                            source: 'fys-mse-tap',
                            type: 'FYS_PLAYER_CAPTION_STATE',
                            videoId: prVid,
                            presence: Array.isArray(tracks) && tracks.length > 0 ? 'present' : 'absent'
                        }, '*');
                    }
                } catch (_e) { }
            }

            if (isAd) return;

            if (action === 'prepare') {
                if (typeof player.loadModule === 'function') {
                    try { player.loadModule('captions'); } catch (_e) { }
                }
                return;
            }

            if (action === 'toggle_on') {
                if (typeof player.loadModule === 'function') {
                    try { player.loadModule('captions'); } catch (_e) { }
                }
                const ccBtn = player.querySelector('.ytp-subtitles-button');
                if (!ccBtn || ccBtn.getAttribute('aria-pressed') !== 'true') {
                    if (typeof player.toggleSubtitles === 'function') {
                        try { player.toggleSubtitles(); } catch (_e) { }
                    } else if (typeof player.getOption === 'function' && typeof player.setOption === 'function') {
                        try {
                            const tracks = player.getOption('captions', 'tracklist');
                            if (Array.isArray(tracks) && tracks.length > 0) {
                                player.setOption('captions', 'track', tracks[0]);
                            }
                        } catch (_e) { }
                    }
                }
                return;
            }

            if (action === 'turn_off') {
                const ccBtn = player.querySelector('.ytp-subtitles-button');
                if (ccBtn && ccBtn.getAttribute('aria-pressed') === 'true') {
                    if (typeof player.toggleSubtitles === 'function') {
                        try { player.toggleSubtitles(); } catch (_e) { }
                    } else {
                        try { ccBtn.click(); } catch (_e) { }
                    }
                }
            }
        } catch (_e) { }
    }

    window.addEventListener('message', (ev) => {
        const d = ev && ev.data;
        if (!d || d.source !== 'fys-ext') return;
        if (d.type === 'FYS_MSE_TAP_CONTROL') {
            if (d.reset) {
                recentQueue.length = 0;
                recentQueueBytes = 0;
            }
            tapEnabled = Boolean(d.enabled);
            if (tapEnabled) {
                flushRecentQueue();
            }
            return;
        }
        if (d.type === 'FYS_TIMEDTEXT_SYNC') {
            for (let i = 0; i < recentTimedTextUrls.length; i++) {
                try {
                    window.postMessage({
                        source: 'fys-mse-tap',
                        type: 'FYS_TIMEDTEXT_URL',
                        url: recentTimedTextUrls[i]
                    }, '*');
                } catch (_e) { }
            }
            return;
        }
        if (d.type === 'FYS_CAPTION_NUDGE') {
            handleMainCaptionNudge(String(d.videoId || ''), String(d.action || ''));
        }
    });
})();
