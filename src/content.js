(function () {
    'use strict';

    const compat = globalThis.FixYtSubCompat || {};
    const {
        POPULAR_LANGUAGES,
        detectBrowserLanguageCode,
        getDefaultSecondaryLang,
        getLanguageMeta,
        getLangProfile,
        getBrowserUiStrings
    } = globalThis.FixYtSubLanguages;
    const {
        restructureJson3Subtitles,
        buildDualSyncedTracks,
        buildSrtFromCues,
        computeWordTimings,
        formatTwoLinesBalanced,
        collapseCueNewlines,
        pairSecondaryCuesToPrimary
    } = globalThis.FixYtSubSegmenter;

    const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
    const AI_PRIORITY_BATCH_SIZE = 50;
    const AI_BACKGROUND_BATCH_SIZE = 100;
    const AI_CONCURRENCY = 4;
    const AI_MAX_CACHE_ENTRIES = 15;
    const AI_PERSIST_CACHE_KEY = 'fysAiVideoCache';
    const USAGE_STORAGE_KEY = 'fysGeminiUsage';
    const DUAL_SCALE_OPTIONS = [75, 85, 100];

    const DEFAULT_PRIMARY_LANG = detectBrowserLanguageCode();
    const STORAGE_DEFAULTS = {
        targetLang: DEFAULT_PRIMARY_LANG,
        subtitleMode: 'plain', // 'karaoke' | 'plain'
        fontSize: 24,
        subtitleColor: '#FFFFFF',
        subtitleBgColor: '#0A0A0A',
        subtitleBgOpacity: 80,
        subtitleBorderColor: 'transparent',
        dualEnabled: false,
        dualLang: getDefaultSecondaryLang(DEFAULT_PRIMARY_LANG),
        dualOrder: 'primary-top',
        dualSecondaryColor: '#FFE066',
        dualSecondaryScale: 85,
        stripSoundTags: true,
        aiTranslateEnabled: false,
        geminiApiKey: '',
        geminiBackupKeys: [],
        geminiModel: DEFAULT_GEMINI_MODEL,
        subtitlesVisible: true,
        posX: null,
        posY: null,
        posTop: null,
        posBottom: '70px'
    };

    const settings = { ...STORAGE_DEFAULTS };

    let activeCues = [];
    let activeSegments = [];
    let dualCues = [];
    let dualSegments = [];
    let dualSecondaryTexts = [];
    let hasDualTracks = false;
    let activeSecondaryCues = [];
    let lastAiSourceCues = [];
    let lastRawJson3 = null;
    let lastSourceJson3 = null;
    let lastSecondaryJson3 = null;
    let lastSourceLang = '';
    let lastIsTranslated = false;
    let activeUsingAi = false;
    let aiWaitingSec = 0;
    let activeAiRunToken = 0;
    let activeDualRunToken = 0;
    const aiTranslationCache = new Map();
    let persistentCacheLoaded = false;
    let lastSrtCache = '';
    let lastKaraokeKey = '';
    let lastDualRenderKey = '';
    let isGenerating = false;
    let currentVideoId = '';
    let loadedLang = '';
    let loadedDualLang = '';
    const PLAYER_CAPTION_WARMUP_MS = 8500;
    let lastTimedTextUrl = '';
    let lastTimedTextVideoId = '';
    let statusTimer = null;
    let isStatusLock = false;
    let isAdStatusBanner = false;
    let lastAdPlayingState = false;
    let lastVideoActivatedAt = Date.now();
    let cachedPlayerResponseMeta = null;
    let isNoCaptionsAlert = false;
    let noCaptionsAlertTimer = null;
    let isJustSynced = false;
    let justSyncedTimer = null;
    let miniToastTimer = null;
    let measureTextCtx = null;
    const wrappedLineCache = new Map();

    const hasExtStorage = typeof compat.hasStorage === 'function'
        ? compat.hasStorage()
        : (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local);
    const observedTimedTextByVideoId = new Map();

    /**
     * Returns true ONLY when a full video-interrupting YouTube ad is playing
     * (ignores non-interrupting bottom banner/companion overlay slots).
     */
    let observedAdPlayerEl = null;
    let adStateObserver = null;

    function isYouTubeAdPlaying(playerNode) {
        const player = playerNode || document.querySelector('#movie_player, .html5-video-player');
        if (!player) return false;
        if (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting')) {
            return true;
        }
        const adUi = player.querySelector(
            '.ytp-ad-player-overlay-layout, .ytp-ad-player-overlay-instream-info, .ytp-ad-skip-button-container, .ytp-ad-skip-button-modern, .ytp-ad-preview-container'
        );
        if (adUi) {
            try {
                const cs = getComputedStyle(adUi);
                if (cs.display !== 'none' && cs.visibility !== 'hidden') {
                    const rect = adUi.getBoundingClientRect();
                    if (rect.width > 0 && rect.height > 0) return true;
                }
            } catch (e) { }
        }
        return false;
    }

    /**
     * Synchronizes subtitle visibility and button state with YouTube ad playback transitions.
     * Clears non-ad status toasts when an ad starts so stale captions/notices hide immediately,
     * and dismisses ad warnings as soon as normal video playback resumes.
     */
    function syncAdPlaybackState(playerNode) {
        const player = playerNode || document.querySelector('#movie_player, .html5-video-player');
        const adNow = isYouTubeAdPlaying(player);
        if (adNow === lastAdPlayingState) {
            return adNow;
        }
        lastAdPlayingState = adNow;
        const textEl = document.getElementById('fysText');
        if (adNow) {
            if (!isAdStatusBanner && !isGenerating) {
                if (statusTimer) {
                    clearTimeout(statusTimer);
                    statusTimer = null;
                }
                isStatusLock = false;
                if (textEl) {
                    hideText(textEl);
                }
            }
        } else {
            lastVideoActivatedAt = Date.now();
            clearAdBannerIfActive();
        }
        lastDualRenderKey = '';
        lastKaraokeKey = '';
        updateUI();
        return adNow;
    }

    /**
     * Attaches a class MutationObserver to YouTube's active player element so ad transitions
     * hide or restore subtitles synchronously even if rAF is throttled.
     */
    function ensureAdStateObserver() {
        const player = document.querySelector('#movie_player, .html5-video-player');
        if (!player) return;
        if (player !== observedAdPlayerEl) {
            if (adStateObserver) {
                adStateObserver.disconnect();
            }
            observedAdPlayerEl = player;
            adStateObserver = new MutationObserver(() => {
                syncAdPlaybackState(observedAdPlayerEl);
            });
            adStateObserver.observe(player, { attributes: true, attributeFilter: ['class'] });
        }
        syncAdPlaybackState(player);
    }

    function fetchYouTubeResource(url) {
        return fetch(url, { credentials: 'include' });
    }

    function recordObservedTimedTextUrl(rawUrl) {
        if (!rawUrl || !rawUrl.includes('/api/timedtext')) return;
        try {
            const parsed = new URL(rawUrl);
            const vid = parsed.searchParams.get('v') || getCurrentVideoId();
            if (!vid) return;
            if (observedTimedTextByVideoId.has(vid)) observedTimedTextByVideoId.delete(vid);
            observedTimedTextByVideoId.set(vid, rawUrl);
            while (observedTimedTextByVideoId.size > 20) {
                const oldest = observedTimedTextByVideoId.keys().next().value;
                observedTimedTextByVideoId.delete(oldest);
            }
        } catch (e) { }
    }

    /**
     * Raises the Performance resource buffer limit and passively caches YouTube
     * /api/timedtext URLs via PerformanceObserver so Firefox's smaller default
     * buffer never drops caption URLs during long watch sessions.
     */
    function initTimedTextObserver() {
        try {
            if (typeof performance !== 'undefined' && typeof performance.setResourceTimingBufferSize === 'function') {
                performance.setResourceTimingBufferSize(1000);
            }
        } catch (e) { }
        try {
            if (typeof PerformanceObserver === 'function') {
                const po = new PerformanceObserver((list) => {
                    for (const entry of list.getEntries()) {
                        if (entry && entry.name && entry.name.includes('/api/timedtext')) {
                            recordObservedTimedTextUrl(entry.name);
                        }
                    }
                });
                try {
                    po.observe({ type: 'resource', buffered: true });
                } catch (e1) {
                    po.observe({ entryTypes: ['resource'] });
                }
            }
        } catch (e) { }
    }

    function loadSettings(callback) {
        if (!hasExtStorage) {
            if (callback) callback();
            return;
        }
        const queryDefaults = { ...STORAGE_DEFAULTS, dualLang: '' };
        const getter = typeof compat.storageGet === 'function'
            ? compat.storageGet(queryDefaults)
            : new Promise((resolve) => chrome.storage.local.get(queryDefaults, resolve));
        getter.then((stored) => {
            if (stored) {
                Object.assign(settings, stored);
                settings.fontSize = Math.min(56, Math.max(14, Number(settings.fontSize) || 24));
                if (!['karaoke', 'plain'].includes(settings.subtitleMode)) {
                    settings.subtitleMode = 'plain';
                }
                settings.subtitleColor = normalizeHexColor(settings.subtitleColor, STORAGE_DEFAULTS.subtitleColor);
                settings.subtitleBgColor = normalizeBgColor(settings.subtitleBgColor);
                settings.subtitleBgOpacity = normalizeOpacity(settings.subtitleBgOpacity);
                settings.subtitleBorderColor = normalizeBorderColor(settings.subtitleBorderColor);
                settings.dualEnabled = Boolean(settings.dualEnabled);
                settings.dualLang = normalizeDualLang(settings.dualLang, settings.targetLang);
                settings.dualOrder = normalizeDualOrder(settings.dualOrder);
                settings.dualSecondaryColor = normalizeHexColor(settings.dualSecondaryColor, STORAGE_DEFAULTS.dualSecondaryColor);
                settings.dualSecondaryScale = normalizeDualScale(settings.dualSecondaryScale);
                settings.stripSoundTags = settings.stripSoundTags !== false;
                settings.aiTranslateEnabled = Boolean(settings.aiTranslateEnabled);
                settings.geminiApiKey = String(settings.geminiApiKey || '');
                settings.geminiBackupKeys = sanitizeBackupKeys(settings.geminiBackupKeys, settings.geminiApiKey);
                settings.geminiModel = String(settings.geminiModel || DEFAULT_GEMINI_MODEL);
            }
            if (callback) callback();
        }).catch(() => {
            if (callback) callback();
        });
    }

    function sanitizeBackupKeys(rawList, primaryKey) {
        const primary = String(primaryKey || '').trim();
        const seen = new Set(primary ? [primary] : []);
        const out = [];
        if (Array.isArray(rawList)) {
            for (const item of rawList) {
                const k = String(item || '').trim();
                if (!k || seen.has(k)) continue;
                seen.add(k);
                out.push(k);
                if (out.length >= 5) break;
            }
        }
        return out;
    }

    function getOrderedApiKeys() {
        const primary = String(settings.geminiApiKey || '').trim();
        if (!primary) return [];
        return [primary, ...sanitizeBackupKeys(settings.geminiBackupKeys, primary)];
    }

    function saveSettings(patch) {
        Object.assign(settings, patch);
        if (!hasExtStorage) return;
        if (typeof compat.storageSet === 'function') {
            compat.storageSet(patch);
        } else {
            try {
                chrome.storage.local.set(patch);
            } catch (e) { }
        }
    }

    //----------------------------------------
    // SAFE DOM / SVG CREATION HELPERS (CSP-Safe)
    //----------------------------------------
    function el(tag, attrs = {}, children = []) {
        const node = document.createElement(tag);
        for (const [k, v] of Object.entries(attrs)) {
            if (k === 'className') node.className = v;
            else if (k === 'textContent') node.textContent = v;
            else if (k === 'title') node.title = v;
            else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
            else if (k.startsWith('data-') || k.startsWith('aria-') || k === 'id' || k === 'type' || k === 'dir' || k === 'role') {
                node.setAttribute(k, String(v));
            }
        }
        for (const child of children) {
            if (child !== null && child !== undefined) {
                node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
            }
        }
        return node;
    }

    function svgEl(tag, attrs = {}, children = []) {
        const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
        for (const [k, v] of Object.entries(attrs)) {
            node.setAttribute(k, String(v));
        }
        for (const child of children) {
            if (child) node.appendChild(child);
        }
        return node;
    }

    function buildSpinnerIcon() {
        return svgEl('svg', { width: '11', height: '11', viewBox: '0 0 24 24', fill: 'none', class: 'fys-spin' }, [
            svgEl('circle', { cx: '12', cy: '12', r: '9.5', stroke: 'rgba(181, 115, 20, 0.28)', 'stroke-width': '3' }),
            svgEl('path', { d: 'M12 2.5C6.753 2.5 2.5 6.753 2.5 12', stroke: '#b87314', 'stroke-width': '3', 'stroke-linecap': 'round' })
        ]);
    }

    function buildBrandMarkSvg() {
        return svgEl('svg', { width: '20', height: '20', viewBox: '0 0 128 128', class: 'fys-brand-svg' }, [
            svgEl('rect', { x: '2', y: '2', width: '124', height: '124', rx: '28', fill: '#1E2129', stroke: '#3D4250', 'stroke-width': '4' }),
            svgEl('rect', { x: '21', y: '29', width: '49', height: '16', rx: '8', fill: '#FF3B4E' }),
            svgEl('rect', { x: '76', y: '29', width: '31', height: '16', rx: '8', fill: '#7D8394' }),
            svgEl('path', { d: 'M54 55 L64 65 L74 55', fill: 'none', stroke: '#FF3B4E', 'stroke-width': '7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
            svgEl('rect', { x: '19', y: '76', width: '90', height: '23', rx: '11.5', fill: '#FAF7F0' })
        ]);
    }

    function buildCaretDownSvg() {
        return svgEl('svg', { width: '8', height: '5', viewBox: '0 0 10 6', fill: 'currentColor' }, [
            svgEl('path', { d: 'M0 0l5 6 5-6z' })
        ]);
    }

    function buildResetSvg() {
        return svgEl('svg', { width: '13', height: '13', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.3', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, [
            svgEl('path', { d: 'M3 12a9 9 0 1 0 3-6.7L3 8' }),
            svgEl('path', { d: 'M3 3v5h5' })
        ]);
    }

    function buildDownloadSvg() {
        return svgEl('svg', { width: '14', height: '14', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.3', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, [
            svgEl('path', { d: 'M12 3v12' }),
            svgEl('path', { d: 'M7 10l5 5 5-5' }),
            svgEl('path', { d: 'M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2' })
        ]);
    }

    function buildSparkSvg() {
        return svgEl('svg', { width: '12', height: '12', viewBox: '0 0 24 24', fill: 'currentColor', class: 'fys-ai-spark' }, [
            svgEl('path', { d: 'M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z' })
        ]);
    }

    function isAiModeReady() {
        return Boolean(settings.aiTranslateEnabled && settings.geminiApiKey && settings.geminiApiKey.trim());
    }

    function getVideoTitleText() {
        const titleEl = document.querySelector('h1.ytd-watch-metadata, h1.style-scope.ytd-watch-metadata');
        return titleEl ? titleEl.textContent.trim().slice(0, 140) : '';
    }

    //----------------------------------------
    // VIDEO & TEXT STATE HELPERS
    //----------------------------------------
    function getCurrentVideoId() {
        const params = new URLSearchParams(window.location.search);
        const v = params.get('v');
        if (v) return v;
        const m = window.location.pathname.match(/\/shorts\/([^/?]+)/);
        return m ? m[1] : '';
    }

    function normalizeHexColor(raw, fallback) {
        const s = String(raw || '').trim();
        if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toUpperCase();
        if (/^#[0-9a-fA-F]{3}$/.test(s)) {
            return ('#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toUpperCase();
        }
        return fallback;
    }

    function normalizeBgColor(raw) {
        const s = String(raw || '').trim().toLowerCase();
        if (s === 'transparent' || s === 'none') return 'transparent';
        return normalizeHexColor(raw, STORAGE_DEFAULTS.subtitleBgColor);
    }

    function normalizeBorderColor(raw) {
        const s = String(raw || '').trim().toLowerCase();
        if (!s || s === 'transparent' || s === 'none') return 'transparent';
        return normalizeHexColor(raw, STORAGE_DEFAULTS.subtitleBorderColor);
    }

    function normalizeOpacity(raw) {
        const n = Number(raw);
        if (!Number.isFinite(n)) return STORAGE_DEFAULTS.subtitleBgOpacity;
        return Math.min(100, Math.max(0, Math.round(n)));
    }

    function normalizeDualLang(raw, primaryCode) {
        const valid = Array.isArray(POPULAR_LANGUAGES) && POPULAR_LANGUAGES.some((l) => l.code === raw);
        if (!valid || raw === primaryCode) return getDefaultSecondaryLang(primaryCode);
        return raw;
    }

    function normalizeDualOrder(raw) {
        return raw === 'secondary-top' ? 'secondary-top' : 'primary-top';
    }

    function normalizeDualScale(raw) {
        const n = Number(raw);
        return DUAL_SCALE_OPTIONS.includes(n) ? n : STORAGE_DEFAULTS.dualSecondaryScale;
    }

    function isSameLangCode(langA, langB) {
        const a = String(langA || '').trim().toLowerCase().replace('_', '-');
        const b = String(langB || '').trim().toLowerCase().replace('_', '-');
        if (!a || !b) return false;
        if (a === b) return true;
        if (a.startsWith('zh') || b.startsWith('zh')) return a.startsWith('zh') && b.startsWith('zh');
        return a.split('-')[0] === b.split('-')[0];
    }

    function isLightBgHex(hex) {
        if (!hex || hex === 'transparent') return false;
        const r = parseInt(hex.slice(1, 3), 16);
        const g = parseInt(hex.slice(3, 5), 16);
        const b = parseInt(hex.slice(5, 7), 16);
        return (0.299 * r + 0.587 * g + 0.114 * b) > 168;
    }

    function resolveSubtitleBackground() {
        const bgHex = normalizeBgColor(settings.subtitleBgColor);
        const op = normalizeOpacity(settings.subtitleBgOpacity);
        if (bgHex === 'transparent' || op <= 0) return { css: 'transparent', isLight: false };
        const r = parseInt(bgHex.slice(1, 3), 16);
        const g = parseInt(bgHex.slice(3, 5), 16);
        const b = parseInt(bgHex.slice(5, 7), 16);
        return {
            css: `rgba(${r}, ${g}, ${b}, ${op / 100})`,
            isLight: op >= 55 && isLightBgHex(bgHex)
        };
    }

    function resolveSubtitleBorderCss() {
        const borderHex = normalizeBorderColor(settings.subtitleBorderColor);
        if (borderHex === 'transparent') return null;
        const r = parseInt(borderHex.slice(1, 3), 16);
        const g = parseInt(borderHex.slice(3, 5), 16);
        const b = parseInt(borderHex.slice(5, 7), 16);
        return {
            border: `1px solid rgba(${r}, ${g}, ${b}, 0.28)`,
            boxShadow: `inset 0 0 8px rgba(${r}, ${g}, ${b}, 0.11)`
        };
    }

    function applySubtitleAppearance(elNode, applyBackground = true) {
        if (!elNode) return;
        const textColor = normalizeHexColor(settings.subtitleColor, STORAGE_DEFAULTS.subtitleColor);
        const secColor = normalizeHexColor(settings.dualSecondaryColor, STORAGE_DEFAULTS.dualSecondaryColor);
        const bg = resolveSubtitleBackground();
        const borderStyle = resolveSubtitleBorderCss();
        elNode.style.setProperty('--fys-sub-color', textColor);
        elNode.style.setProperty('--fys-sub-secondary-color', secColor);
        elNode.style.color = textColor;
        elNode.classList.toggle('fys-light-bg', bg.isLight);
        if (applyBackground) {
            elNode.style.background = bg.css;
            if (borderStyle) {
                elNode.style.border = borderStyle.border;
                elNode.style.boxShadow = borderStyle.boxShadow;
            } else {
                elNode.style.border = 'none';
                elNode.style.boxShadow = 'none';
            }
        }
    }

    function showText(elNode, content) {
        if (!elNode) return;
        const profile = getLangProfile(settings.targetLang);
        elNode.classList.remove('fys-is-dual');
        if (elNode.parentElement) elNode.parentElement.classList.remove('fys-dual-wide');
        elNode.dir = profile.dir;
        if (elNode.firstElementChild !== null || elNode.textContent !== content) {
            elNode.textContent = content;
        }
        applySubtitleAppearance(elNode, true);
        elNode.style.visibility = 'visible';
        elNode.style.pointerEvents = 'auto';
        if (typeof settings.posX === 'number' && typeof settings.posY === 'number') {
            applyOverlayPosition(elNode.parentElement, document.querySelector('.html5-video-player'));
        }
    }

    function showTextEl(elNode, isDual = false) {
        if (!elNode) return;
        const profile = getLangProfile(settings.targetLang);
        const dualFlag = Boolean(isDual);
        elNode.classList.toggle('fys-is-dual', dualFlag);
        if (elNode.parentElement) elNode.parentElement.classList.toggle('fys-dual-wide', dualFlag);
        elNode.dir = dualFlag ? 'ltr' : profile.dir;
        applySubtitleAppearance(elNode, true);
        elNode.style.visibility = 'visible';
        elNode.style.pointerEvents = 'auto';
        if (typeof settings.posX === 'number' && typeof settings.posY === 'number') {
            applyOverlayPosition(elNode.parentElement, document.querySelector('.html5-video-player'));
        }
    }

    function hideText(elNode) {
        if (!elNode) return;
        elNode.classList.remove('fys-is-dual');
        if (elNode.parentElement) elNode.parentElement.classList.remove('fys-dual-wide');
        elNode.style.visibility = 'hidden';
        elNode.style.pointerEvents = 'none';
        elNode.style.background = 'transparent';
        elNode.style.border = 'none';
        elNode.style.boxShadow = 'none';
        elNode.textContent = '';
    }

    function clearStatusBanner() {
        if (statusTimer) {
            clearTimeout(statusTimer);
            statusTimer = null;
        }
        isStatusLock = false;
        isAdStatusBanner = false;
        lastDualRenderKey = '';
        lastKaraokeKey = '';
    }

    function hideMiniControlNotice() {
        if (miniToastTimer) {
            clearTimeout(miniToastTimer);
            miniToastTimer = null;
        }
        const existing = document.getElementById('fysMiniToast');
        if (existing) {
            existing.classList.remove('is-visible');
        }
    }

    /**
     * Displays a featherweight frosted confirmation pill directly above the player CC bar
     * and unlocks the main subtitle slot immediately so real captions start at 0ms.
     */
    function showMiniControlNotice(msg, isAi = false, langShort = '', durationMs = 2300) {
        clearStatusBanner();
        const player = document.querySelector('#movie_player, .html5-video-player');
        if (!player || !msg) return;

        isJustSynced = true;
        if (justSyncedTimer) clearTimeout(justSyncedTimer);
        justSyncedTimer = setTimeout(() => {
            justSyncedTimer = null;
            isJustSynced = false;
            updateUI();
        }, 1200);

        let toast = document.getElementById('fysMiniToast');
        if (!toast) {
            toast = el('div', { id: 'fysMiniToast' });
            player.appendChild(toast);
        } else if (toast.parentElement !== player) {
            player.appendChild(toast);
        }

        toast.className = isAi ? 'is-ai' : '';
        toast.textContent = '';
        if (isAi) {
            toast.appendChild(el('span', { className: 'fys-mini-spark' }, [buildSparkSvg()]));
        } else {
            toast.appendChild(el('span', { className: 'fys-mini-dot' }));
        }
        toast.appendChild(el('span', { className: 'fys-mini-text', textContent: msg }));
        if (langShort) {
            toast.appendChild(el('span', { className: 'fys-mini-lang', textContent: langShort }));
        }

        const group = document.getElementById('fysGroup');
        if (group) {
            const pRect = player.getBoundingClientRect();
            const gRect = group.getBoundingClientRect();
            if (pRect.width > 0 && gRect.width > 0) {
                const rightPx = Math.max(12, Math.round(pRect.right - gRect.right));
                const bottomPx = Math.max(54, Math.round(pRect.bottom - gRect.top + 10));
                toast.style.right = `${rightPx}px`;
                toast.style.bottom = `${bottomPx}px`;
            }
        }

        if (miniToastTimer) {
            clearTimeout(miniToastTimer);
            miniToastTimer = null;
        }
        requestAnimationFrame(() => {
            if (toast) toast.classList.add('is-visible');
        });
        miniToastTimer = setTimeout(() => {
            miniToastTimer = null;
            if (toast) toast.classList.remove('is-visible');
        }, durationMs);
    }

    function clearNoCaptionsVisualAlert() {
        if (noCaptionsAlertTimer) {
            clearTimeout(noCaptionsAlertTimer);
            noCaptionsAlertTimer = null;
        }
        isNoCaptionsAlert = false;
        for (const btn of document.querySelectorAll('.ytp-subtitles-button.fys-yt-no-captions')) {
            btn.classList.remove('fys-yt-no-captions');
        }
        const mainBtn = document.getElementById('fysMainBtn');
        if (mainBtn) mainBtn.classList.remove('is-no-captions');
    }

    function triggerNoCaptionsVisualAlert(durationMs = 4500) {
        clearNoCaptionsVisualAlert();
        isNoCaptionsAlert = true;
        const ccBtn = document.querySelector('#movie_player .ytp-subtitles-button') || document.querySelector('.ytp-subtitles-button');
        if (ccBtn) ccBtn.classList.add('fys-yt-no-captions');
        updateUI();
        noCaptionsAlertTimer = setTimeout(() => {
            noCaptionsAlertTimer = null;
            clearNoCaptionsVisualAlert();
            updateUI();
        }, durationMs);
    }

    function showStatusBanner(msg, autoHideMs = 0, isAdNotice = false) {
        const textEl = document.getElementById('fysText');
        if (!textEl) return;
        if (statusTimer) {
            clearTimeout(statusTimer);
            statusTimer = null;
        }
        isStatusLock = true;
        isAdStatusBanner = Boolean(isAdNotice);
        lastDualRenderKey = '';
        lastKaraokeKey = '';
        textEl.style.fontSize = `${settings.fontSize}px`;
        showText(textEl, msg);
        if (autoHideMs > 0) {
            statusTimer = setTimeout(() => {
                statusTimer = null;
                isStatusLock = false;
                isAdStatusBanner = false;
                if (!isGenerating && (activeCues.length === 0 || isYouTubeAdPlaying())) {
                    hideText(textEl);
                }
            }, autoHideMs);
        }
    }

    function clearAdBannerIfActive() {
        if (!isAdStatusBanner) return;
        if (statusTimer) {
            clearTimeout(statusTimer);
            statusTimer = null;
        }
        isStatusLock = false;
        isAdStatusBanner = false;
        const textEl = document.getElementById('fysText');
        if (textEl) {
            hideText(textEl);
        }
    }

    function resetSubtitlesForNewVideo(newVid) {
        activeAiRunToken++;
        activeDualRunToken++;
        currentVideoId = newVid;
        lastVideoActivatedAt = Date.now();
        clearNoCaptionsVisualAlert();
        hideMiniControlNotice();
        isJustSynced = false;
        if (justSyncedTimer) {
            clearTimeout(justSyncedTimer);
            justSyncedTimer = null;
        }
        activeCues = [];
        activeSegments = [];
        dualCues = [];
        dualSegments = [];
        dualSecondaryTexts = [];
        hasDualTracks = false;
        activeSecondaryCues = [];
        lastAiSourceCues = [];
        lastRawJson3 = null;
        lastSourceJson3 = null;
        lastSecondaryJson3 = null;
        lastSourceLang = '';
        lastIsTranslated = false;
        activeUsingAi = false;
        aiWaitingSec = 0;
        lastSrtCache = '';
        lastKaraokeKey = '';
        lastDualRenderKey = '';
        loadedLang = '';
        loadedDualLang = '';
        lastTimedTextUrl = '';
        lastTimedTextVideoId = '';
        isStatusLock = false;
        isAdStatusBanner = false;
        const textEl = document.getElementById('fysText');
        if (textEl) hideText(textEl);
        updateUI();
    }

    //----------------------------------------
    // PLAYER BAR CONTROLS & COMPACT CARD
    //----------------------------------------
    function createButtons() {
        const rightControls = document.querySelector('.ytp-right-controls');
        if (!rightControls || document.getElementById('fysGroup')) return;

        const mainBtn = el('button', { id: 'fysMainBtn', type: 'button' }, [
            el('span', { className: 'fys-cc-dot' }),
            el('span', { textContent: 'CC' })
        ]);
        mainBtn.addEventListener('click', handleMainButtonClick);

        const langMeta = getLanguageMeta(settings.targetLang);
        const menuBtn = el('button', { id: 'fysMenuBtn', type: 'button' }, [
            el('span', { id: 'fysPillLang', textContent: langMeta.short }),
            buildCaretDownSvg()
        ]);
        menuBtn.addEventListener('click', toggleCard);

        const group = el('div', { id: 'fysGroup' }, [mainBtn, menuBtn]);

        const ytSubBtn = rightControls.querySelector('.ytp-subtitles-button');
        if (ytSubBtn && ytSubBtn.parentNode) {
            ytSubBtn.parentNode.insertBefore(group, ytSubBtn);
        } else {
            const leftSub = rightControls.querySelector('.ytp-right-controls-left');
            if (leftSub) leftSub.insertBefore(group, leftSub.firstChild);
            else rightControls.insertBefore(group, rightControls.firstChild);
        }

        createControlCard();
        updateUI();
    }

    function createControlCard() {
        if (document.getElementById('fysCard')) return;
        const player = document.querySelector('.html5-video-player') || document.body;
        if (!player) return;

        const closeBtn = el('button', { id: 'fysCardClose', className: 'fys-close-btn', type: 'button', textContent: '✕' });
        closeBtn.addEventListener('click', toggleCard);

        const header = el('div', { className: 'fys-card-header' }, [
            el('div', { className: 'fys-card-title-wrap' }, [
                el('span', { className: 'fys-logo-badge' }, [buildBrandMarkSvg()]),
                el('span', { id: 'fysCardBrand', className: 'fys-card-title', textContent: 'Fix YouTube Subtitles' })
            ]),
            el('div', { className: 'fys-header-actions' }, [
                el('span', { id: 'fysCardStatusPill', className: 'fys-status-pill' }),
                closeBtn
            ])
        ]);

        // Style segmented switcher (KARAOKE | NORMAL)
        const modeKaraokeBtn = el('button', { id: 'fysModeKaraokeBtn', className: 'fys-seg-btn', type: 'button' });
        const modePlainBtn = el('button', { id: 'fysModePlainBtn', className: 'fys-seg-btn', type: 'button' });

        modeKaraokeBtn.addEventListener('click', () => setSubtitleMode('karaoke'));
        modePlainBtn.addEventListener('click', () => setSubtitleMode('plain'));

        const styleSection = el('div', { className: 'fys-section' }, [
            el('div', { className: 'fys-section-label' }, [
                el('span', { id: 'fysLabelStyle' })
            ]),
            el('div', { className: 'fys-segmented' }, [
                modeKaraokeBtn,
                modePlainBtn
            ])
        ]);

        // Compact inline size stepper [−] 36px [+] [↺] + drag hint
        const minusBtn = el('button', { id: 'fysFontMinus', className: 'fys-step-btn', type: 'button', textContent: '−' });
        const fontValEl = el('span', { id: 'fysFontVal', className: 'fys-font-val', textContent: `${settings.fontSize}px` });
        const plusBtn = el('button', { id: 'fysFontPlus', className: 'fys-step-btn', type: 'button', textContent: '+' });
        const resetBtn = el('button', { id: 'fysFontReset', className: 'fys-reset-icon-btn', type: 'button' }, [
            buildResetSvg()
        ]);

        minusBtn.addEventListener('click', () => updateFontSize(settings.fontSize - 2));
        plusBtn.addEventListener('click', () => updateFontSize(settings.fontSize + 2));
        resetBtn.addEventListener('click', () => updateFontSize(24));

        const sizeSection = el('div', { className: 'fys-section' }, [
            el('div', { className: 'fys-size-row' }, [
                el('span', { id: 'fysLabelSize', className: 'fys-section-label' }),
                el('div', { className: 'fys-stepper' }, [minusBtn, fontValEl, plusBtn, resetBtn])
            ])
        ]);

        // Quick borderless toggle for Dual-Language subtitles (TR + EN, FR + EN, etc.)
        const dualToggleBtn = el('button', {
            id: 'fysDualToggle',
            className: 'fys-toggle-row fys-dual-toggle',
            type: 'button',
            role: 'switch',
            'aria-checked': String(Boolean(settings.dualEnabled))
        }, [
            el('span', { className: 'fys-toggle-copy' }, [
                el('span', { id: 'fysDualLabel', className: 'fys-toggle-title' }),
                el('span', { id: 'fysDualHint', className: 'fys-toggle-example fys-dual-hint' })
            ]),
            el('span', { className: 'fys-switch-track' }, [
                el('span', { className: 'fys-switch-thumb' })
            ])
        ]);
        dualToggleBtn.addEventListener('click', () => setDualEnabled(!settings.dualEnabled));

        // Clear toggle for hiding sound/music tags ([Music] [Laughing])
        const soundTagsBtn = el('button', {
            id: 'fysSoundTagsToggle',
            className: 'fys-toggle-row',
            type: 'button',
            role: 'switch',
            'aria-checked': String(settings.stripSoundTags !== false)
        }, [
            el('span', { className: 'fys-toggle-copy' }, [
                el('span', { id: 'fysSoundTagsLabel', className: 'fys-toggle-title' }),
                el('span', { id: 'fysSoundTagsExample', className: 'fys-toggle-example' })
            ]),
            el('span', { className: 'fys-switch-track' }, [
                el('span', { className: 'fys-switch-thumb' })
            ])
        ]);
        soundTagsBtn.addEventListener('click', () => setStripSoundTags(!settings.stripSoundTags));

        // Clear toggle for optional Gemini AI translation (uses user's own API key from popup)
        const aiToggleBtn = el('button', {
            id: 'fysAiToggle',
            className: 'fys-toggle-row fys-ai-toggle',
            type: 'button',
            role: 'switch',
            'aria-checked': String(isAiModeReady())
        }, [
            el('span', { className: 'fys-toggle-copy' }, [
                el('span', { className: 'fys-ai-title-wrap' }, [
                    buildSparkSvg(),
                    el('span', { id: 'fysAiLabel', className: 'fys-toggle-title' }),
                    el('span', { id: 'fysAiOptional', className: 'fys-ai-optional' })
                ]),
                el('span', { id: 'fysAiHint', className: 'fys-toggle-example fys-ai-hint' })
            ]),
            el('span', { className: 'fys-switch-track' }, [
                el('span', { className: 'fys-switch-thumb' })
            ])
        ]);
        aiToggleBtn.addEventListener('click', handleInPlayerAiToggle);

        const filterSection = el('div', { className: 'fys-section fys-toggle-stack' }, [
            dualToggleBtn,
            el('div', { className: 'fys-hairline' }),
            soundTagsBtn,
            el('div', { className: 'fys-hairline' }),
            aiToggleBtn
        ]);

        // Compact footer buttons (Generate when empty; Download .SRT when loaded)
        const genBtn = el('button', { id: 'fysGenBtn', className: 'fys-primary-btn', type: 'button' });
        genBtn.addEventListener('click', () => {
            toggleCard();
            generateNativeSubtitles(true);
        });

        const exportSrtBtn = el('button', { id: 'fysExportSrtBtn', className: 'fys-dl-btn', type: 'button' }, [
            buildDownloadSvg(),
            el('span', { id: 'fysExportSrtLabel', textContent: 'SRT' })
        ]);
        exportSrtBtn.addEventListener('click', downloadCurrentSRT);

        const footer = el('div', { className: 'fys-footer' }, [genBtn, exportSrtBtn]);

        const cardBody = el('div', { className: 'fys-card-body' }, [
            styleSection,
            sizeSection,
            el('div', { className: 'fys-hairline' }),
            filterSection,
            footer
        ]);

        const card = el('div', { id: 'fysCard', style: { display: 'none' } }, [
            header,
            cardBody
        ]);

        player.appendChild(card);
    }

    function toggleCard() {
        const card = document.getElementById('fysCard');
        if (!card) return;
        const isOpening = card.style.display === 'none' || card.style.display === '';
        card.style.display = isOpening ? 'block' : 'none';
        if (isOpening) updateUI();
    }

    function updateUI() {
        const ui = getBrowserUiStrings();
        const langMeta = getLanguageMeta(settings.targetLang);
        const secMeta = getLanguageMeta(normalizeDualLang(settings.dualLang, settings.targetLang));
        const hasSubs = activeCues.length > 0;
        const adPlaying = isYouTubeAdPlaying();

        const mainBtn = document.getElementById('fysMainBtn');
        if (mainBtn) {
            mainBtn.textContent = '';
            mainBtn.classList.toggle('loading', isGenerating);
            mainBtn.classList.toggle('is-ad', adPlaying && !isGenerating);
            mainBtn.classList.toggle('is-no-captions', isNoCaptionsAlert && !isGenerating && !adPlaying);
            mainBtn.classList.toggle('is-just-synced', isJustSynced && !isGenerating && !adPlaying && hasSubs);
            mainBtn.classList.toggle('active', !isGenerating && !adPlaying && !isNoCaptionsAlert && hasSubs && settings.subtitlesVisible);
            mainBtn.appendChild(isGenerating ? buildSpinnerIcon() : el('span', { className: 'fys-cc-dot' }));
            mainBtn.appendChild(el('span', { textContent: 'CC' }));
            mainBtn.title = adPlaying ? ui.statusAdPlaying : (isGenerating ? ui.statusFetching : ui.tipMain);
        }

        const menuBtn = document.getElementById('fysMenuBtn');
        const pillLang = document.getElementById('fysPillLang');
        if (menuBtn) menuBtn.title = ui.tipMenu;
        if (pillLang) pillLang.textContent = settings.dualEnabled ? `${langMeta.short}+${secMeta.short}` : langMeta.short;

        const statusPill = document.getElementById('fysCardStatusPill');
        if (statusPill) {
            if (aiWaitingSec > 0) {
                statusPill.textContent = `⏳ ${aiWaitingSec}s`;
                statusPill.classList.toggle('loaded', hasSubs);
                statusPill.classList.add('ai');
            } else {
                statusPill.textContent = hasSubs
                    ? (activeUsingAi ? ui.aiActiveChip : ui.activeChip)
                    : ui.readyChip;
                statusPill.classList.toggle('loaded', hasSubs);
                statusPill.classList.toggle('ai', hasSubs && activeUsingAi);
            }
        }

        const labelStyle = document.getElementById('fysLabelStyle');
        if (labelStyle) labelStyle.textContent = ui.styleTitle;

        const btnK = document.getElementById('fysModeKaraokeBtn');
        const btnP = document.getElementById('fysModePlainBtn');
        if (btnK && btnP) {
            btnK.textContent = ui.modeKaraoke;
            btnP.textContent = ui.modePlain;
            btnK.classList.toggle('active', settings.subtitleMode === 'karaoke');
            btnP.classList.toggle('active', settings.subtitleMode === 'plain');
        }

        const labelSize = document.getElementById('fysLabelSize');
        const fontVal = document.getElementById('fysFontVal');
        const fontReset = document.getElementById('fysFontReset');
        if (labelSize) labelSize.textContent = ui.sizeTitle;
        if (fontVal) fontVal.textContent = `${settings.fontSize}px`;
        if (fontReset) fontReset.title = ui.resetTitle;

        const dualBtn = document.getElementById('fysDualToggle');
        const dualLabel = document.getElementById('fysDualLabel');
        const dualHint = document.getElementById('fysDualHint');
        const isDualOn = Boolean(settings.dualEnabled);
        const pairHint = (ui.dualHintPair || '{a} + {b}')
            .replace('{a}', langMeta.short)
            .replace('{b}', secMeta.short);
        if (dualBtn) {
            dualBtn.classList.toggle('active', isDualOn);
            dualBtn.setAttribute('aria-checked', String(isDualOn));
            dualBtn.title = `${ui.dualTitle}: ${pairHint}`;
        }
        if (dualLabel) dualLabel.textContent = ui.dualTitle;
        if (dualHint) dualHint.textContent = pairHint;

        const soundBtn = document.getElementById('fysSoundTagsToggle');
        const soundLabel = document.getElementById('fysSoundTagsLabel');
        const soundEx = document.getElementById('fysSoundTagsExample');
        if (soundBtn) {
            const isStripOn = settings.stripSoundTags !== false;
            soundBtn.classList.toggle('active', isStripOn);
            soundBtn.setAttribute('aria-checked', String(isStripOn));
            soundBtn.title = `${ui.soundTagsTitle}: ${ui.soundTagsExample}`;
        }
        if (soundLabel) soundLabel.textContent = ui.soundTagsTitle;
        if (soundEx) soundEx.textContent = ui.soundTagsExample;

        const aiBtn = document.getElementById('fysAiToggle');
        const aiLabel = document.getElementById('fysAiLabel');
        const aiOptional = document.getElementById('fysAiOptional');
        const aiHint = document.getElementById('fysAiHint');
        const hasAiKey = Boolean(settings.geminiApiKey && settings.geminiApiKey.trim());
        const aiActive = Boolean(settings.aiTranslateEnabled && hasAiKey);
        if (aiBtn) {
            aiBtn.classList.toggle('active', aiActive);
            aiBtn.classList.toggle('no-key', !hasAiKey);
            aiBtn.setAttribute('aria-checked', String(aiActive));
            aiBtn.title = !hasAiKey ? ui.aiHintNeedKey : ui.aiTitle;
        }
        if (aiLabel) aiLabel.textContent = ui.aiTitle;
        if (aiOptional) aiOptional.textContent = ui.aiOptionalTag;
        if (aiHint) {
            if (!hasAiKey) aiHint.textContent = ui.aiGetFreeCta;
            else if (aiActive) aiHint.textContent = ui.aiHintActive;
            else aiHint.textContent = ui.aiHintYoutube;
        }

        const genBtn = document.getElementById('fysGenBtn');
        const exportBtn = document.getElementById('fysExportSrtBtn');
        const exportLabel = document.getElementById('fysExportSrtLabel');
        if (genBtn) {
            genBtn.textContent = `⚡ ${ui.btnGenerate}`;
            genBtn.style.display = hasSubs ? 'none' : 'block';
        }
        if (exportBtn) {
            if (exportLabel) exportLabel.textContent = ui.btnExportSrt;
            exportBtn.style.display = hasSubs ? 'inline-flex' : 'none';
        }
    }

    function setSubtitleMode(mode) {
        if (!['karaoke', 'plain'].includes(mode)) return;
        saveSettings({ subtitleMode: mode });
        lastKaraokeKey = '';
        lastDualRenderKey = '';
        updateUI();
    }

    function updateFontSize(nextVal) {
        const clamped = Math.min(56, Math.max(14, Math.round(nextVal)));
        saveSettings({ fontSize: clamped });
        const textEl = document.getElementById('fysText');
        if (textEl) textEl.style.fontSize = `${clamped}px`;
        updateUI();
    }

    function clearDualTrackState() {
        dualCues = [];
        dualSegments = [];
        dualSecondaryTexts = [];
        hasDualTracks = false;
        activeSecondaryCues = [];
        lastDualRenderKey = '';
    }

    /**
     * Synchronizes locked dual tracks for Gemini AI mode (1:1 source cue lock
     * when dualLang matches the video's original language, or monotonic DP
     * alignment when pairing with a third language).
     */
    function syncLockedSecondaryTexts() {
        const dualLang = normalizeDualLang(settings.dualLang, settings.targetLang);
        if (!settings.dualEnabled || !dualLang || dualLang === settings.targetLang || activeCues.length === 0) {
            clearDualTrackState();
            return;
        }
        if (!activeUsingAi && lastRawJson3) {
            rebuildSecondaryFromCache();
            return;
        }
        const primaryProfile = getLangProfile(settings.targetLang);
        const dualProfile = getLangProfile(dualLang);
        if (activeUsingAi && isSameLangCode(lastSourceLang, dualLang) && lastAiSourceCues.length === activeCues.length) {
            dualCues = activeCues;
            dualSegments = activeSegments;
            dualSecondaryTexts = lastAiSourceCues.map((c) => collapseCueNewlines(c.text, dualProfile));
            hasDualTracks = dualCues.length > 0 && dualSecondaryTexts.some(Boolean);
            lastDualRenderKey = '';
            return;
        }
        if (activeSecondaryCues.length > 0) {
            dualCues = activeCues;
            dualSegments = activeSegments;
            dualSecondaryTexts = pairSecondaryCuesToPrimary(activeCues, activeSecondaryCues, dualProfile, primaryProfile);
            hasDualTracks = dualCues.length > 0 && dualSecondaryTexts.some(Boolean);
            lastDualRenderKey = '';
            return;
        }
        dualCues = [];
        dualSegments = [];
        dualSecondaryTexts = [];
        hasDualTracks = false;
        lastDualRenderKey = '';
    }

    /**
     * Rebuilds the dedicated Dual-Language DP-aligned tracks synchronously from
     * in-memory cached json3 without altering the untouched single-language cues.
     */
    function rebuildSecondaryFromCache() {
        const dualLang = normalizeDualLang(settings.dualLang, settings.targetLang);
        if (!settings.dualEnabled || !dualLang || dualLang === settings.targetLang) {
            clearDualTrackState();
            return false;
        }

        const origJson3 = lastSourceJson3 || (!lastIsTranslated ? lastRawJson3 : null);
        const origProfile = lastSourceLang
            ? getLangProfile(detectBrowserLanguageCode(lastSourceLang))
            : getLangProfile('en');
        const primaryProfile = getLangProfile(settings.targetLang);
        const dualProfile = getLangProfile(dualLang);
        const stripSoundTags = settings.stripSoundTags !== false;

        let secJson3 = null;
        let secondaryIsSource = false;
        if (origJson3 && isSameLangCode(lastSourceLang, dualLang)) {
            secJson3 = origJson3;
            secondaryIsSource = true;
            loadedDualLang = dualLang;
        } else if (lastSecondaryJson3 && loadedDualLang === dualLang) {
            secJson3 = lastSecondaryJson3;
            secondaryIsSource = false;
        } else {
            return false;
        }

        // Standard mode: run the dedicated bilingual monotonic DP engine directly on both raw json3 tracks
        if (!activeUsingAi && lastRawJson3) {
            const dualRes = buildDualSyncedTracks(lastRawJson3, secJson3, primaryProfile, dualProfile, {
                stripSoundTags,
                sourceJson3: origJson3,
                sourceProfile: origProfile,
                primaryIsSource: !lastIsTranslated,
                secondaryIsSource
            });
            dualCues = (dualRes && dualRes.cues) || [];
            dualSegments = (dualRes && dualRes.segments) || [];
            dualSecondaryTexts = (dualRes && dualRes.secondaryTexts) || [];
            hasDualTracks = dualCues.length > 0 && dualSecondaryTexts.some(Boolean);
            lastDualRenderKey = '';
            return hasDualTracks;
        }

        // Gemini AI mode: build secondary cues from secJson3 and lock onto Gemini's activeCues
        const res = restructureJson3Subtitles(secJson3, dualProfile, {
            stripSoundTags,
            sourceJson3: secondaryIsSource ? null : origJson3,
            sourceProfile: origProfile,
            isTranslated: !secondaryIsSource && Boolean(origJson3)
        });
        activeSecondaryCues = (res && res.cues) || [];
        syncLockedSecondaryTexts();
        return hasDualTracks || activeSecondaryCues.length > 0;
    }

    /**
     * Ensures the secondary subtitle track is ready whenever Dual-Language mode
     * is active. Reuses the original source json3 immediately when possible, or
     * fetches the secondary language translation sequentially without disturbing
     * primary subtitle playback.
     */
    async function ensureSecondaryTrackLoaded() {
        if (!settings.dualEnabled) {
            clearDualTrackState();
            return false;
        }
        if (rebuildSecondaryFromCache()) return true;

        const dualLang = normalizeDualLang(settings.dualLang, settings.targetLang);
        if (!dualLang || dualLang === settings.targetLang || !lastTimedTextUrl) return false;

        const token = ++activeDualRunToken;
        const startVid = getCurrentVideoId();
        const dualInfo = buildTargetTimedTextUrl(lastTimedTextUrl, dualLang);

        // Brief pause after primary fetch to avoid PO-token collisions on timedtext
        await new Promise((r) => setTimeout(r, 120));
        if (token !== activeDualRunToken || (startVid && getCurrentVideoId() !== startVid) || !settings.dualEnabled) {
            return false;
        }

        let secJson3 = null;
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                const res = await fetchYouTubeResource(dualInfo.url);
                if (res && res.ok) {
                    const body = await res.text();
                    if (body) {
                        secJson3 = JSON.parse(body);
                        break;
                    }
                }
            } catch (e) {
                secJson3 = null;
            }
            if (attempt === 0) await new Promise((r) => setTimeout(r, 180));
        }

        if (token !== activeDualRunToken || (startVid && getCurrentVideoId() !== startVid) || !settings.dualEnabled) {
            return false;
        }
        if (!secJson3) return false;

        lastSecondaryJson3 = secJson3;
        loadedDualLang = dualLang;
        return rebuildSecondaryFromCache();
    }

    function setDualEnabled(enabled) {
        const nextVal = Boolean(enabled);
        saveSettings({ dualEnabled: nextVal });
        lastKaraokeKey = '';
        lastDualRenderKey = '';
        if (nextVal) {
            if (activeCues.length > 0 || lastSourceJson3 || lastRawJson3) {
                ensureSecondaryTrackLoaded();
            }
        } else {
            clearDualTrackState();
        }
        updateUI();
    }

    /**
     * Re-runs subtitle segmentation immediately from cached in-memory json3
     * whenever the user toggles sound-tag filtering, avoiding any network refetch.
     */
    function rebuildActiveSubtitlesFromCache() {
        if (activeUsingAi && lastSourceJson3 && isAiModeReady() && lastIsTranslated) {
            const vid = getCurrentVideoId();
            const sourceProfile = lastSourceLang ? getLangProfile(detectBrowserLanguageCode(lastSourceLang)) : getLangProfile('en');
            const srcResult = restructureJson3Subtitles(lastSourceJson3, sourceProfile, {
                stripSoundTags: settings.stripSoundTags !== false
            });
            if (srcResult && srcResult.cues.length > 0) {
                if (settings.dualEnabled) ensureSecondaryTrackLoaded();
                runGeminiProgressiveTranslation({
                    videoId: vid,
                    sourceCues: srcResult.cues,
                    sourceSegments: srcResult.segments,
                    targetLang: settings.targetLang,
                    stripSoundTags: settings.stripSoundTags !== false,
                    allowFallbackFetch: true
                });
                return;
            }
        }

        if (!lastRawJson3 || loadedLang !== settings.targetLang) return;
        const profile = getLangProfile(settings.targetLang);
        const sourceProfile = lastSourceLang ? getLangProfile(detectBrowserLanguageCode(lastSourceLang)) : profile;
        const { cues, segments, srt } = restructureJson3Subtitles(lastRawJson3, profile, {
            stripSoundTags: settings.stripSoundTags !== false,
            sourceJson3: lastSourceJson3,
            sourceProfile,
            isTranslated: lastIsTranslated
        });
        activeUsingAi = false;
        lastAiSourceCues = [];
        activeCues = cues || [];
        activeSegments = segments || [];
        lastSrtCache = srt || '';
        lastKaraokeKey = '';
        lastDualRenderKey = '';
        if (settings.dualEnabled) {
            rebuildSecondaryFromCache();
        }
        if (activeCues.length === 0) {
            const textEl = document.getElementById('fysText');
            if (textEl) hideText(textEl);
        }
    }

    function setStripSoundTags(enabled) {
        const nextVal = Boolean(enabled);
        saveSettings({ stripSoundTags: nextVal });
        rebuildActiveSubtitlesFromCache();
        updateUI();
    }

    function handleInPlayerAiToggle() {
        const ui = getBrowserUiStrings();
        const hasKey = Boolean(settings.geminiApiKey && settings.geminiApiKey.trim());
        if (!hasKey) {
            showStatusBanner(`🔑 ${ui.aiHintNeedKey}`, 3000);
            return;
        }
        const nextVal = !settings.aiTranslateEnabled;
        saveSettings({ aiTranslateEnabled: nextVal });
        handleAiSettingChanged();
    }

    function handleAiSettingChanged() {
        activeAiRunToken++;
        const hasActiveTrack = activeCues.length > 0 || Boolean(lastSourceJson3) || Boolean(lastRawJson3);
        if (!hasActiveTrack || isGenerating) {
            updateUI();
            return;
        }
        if (isAiModeReady() && lastIsTranslated && lastSourceJson3) {
            const vid = getCurrentVideoId();
            const sourceProfile = lastSourceLang ? getLangProfile(detectBrowserLanguageCode(lastSourceLang)) : getLangProfile('en');
            const srcResult = restructureJson3Subtitles(lastSourceJson3, sourceProfile, {
                stripSoundTags: settings.stripSoundTags !== false
            });
            if (srcResult && srcResult.cues.length > 0) {
                runGeminiProgressiveTranslation({
                    videoId: vid,
                    sourceCues: srcResult.cues,
                    sourceSegments: srcResult.segments,
                    targetLang: settings.targetLang,
                    stripSoundTags: settings.stripSoundTags !== false,
                    allowFallbackFetch: true
                });
                return;
            }
        }

        // Turning AI off (or key cleared): restore YouTube native track immediately from cache or refetch
        activeUsingAi = false;
        if (lastRawJson3 && loadedLang === settings.targetLang) {
            rebuildActiveSubtitlesFromCache();
            updateUI();
        } else {
            generateNativeSubtitles(false);
        }
    }

    function handleMainButtonClick() {
        if (isYouTubeAdPlaying()) {
            const ui = getBrowserUiStrings();
            showStatusBanner(`⚠️ ${ui.statusAdPlaying}`, 3200, true);
            updateUI();
            return;
        }
        if (activeCues.length === 0) {
            generateNativeSubtitles(false);
            return;
        }
        const nextVisible = !settings.subtitlesVisible;
        saveSettings({ subtitlesVisible: nextVisible });
        const textEl = document.getElementById('fysText');
        if (!nextVisible && textEl) {
            hideText(textEl);
        }
        updateUI();
    }

    function downloadCurrentSRT() {
        const srtText = lastSrtCache || buildSrtFromCues(activeCues);
        if (!srtText) return;
        const blob = new Blob(['\uFEFF' + srtText], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        const titleEl = document.querySelector('h1.ytd-watch-metadata, h1.style-scope.ytd-watch-metadata');
        const safeTitle = titleEl
            ? titleEl.textContent.trim().replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, '_').slice(0, 80)
            : (currentVideoId || 'youtube_subtitles');
        const langMeta = getLanguageMeta(settings.targetLang);
        a.download = `${safeTitle}_${langMeta.short}.srt`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        // Delay revokeObjectURL so Firefox's download manager finishes reading the Blob cleanly
        setTimeout(() => URL.revokeObjectURL(url), 4000);
    }

    //----------------------------------------
    // OVERLAY & FREE 2D DRAGGABLE SYSTEM
    //----------------------------------------
    function applyOverlayPosition(overlay, player) {
        if (!overlay || !player) return;
        const pW = player.clientWidth || 640;
        const pH = player.clientHeight || 360;
        const hasFreeXY = typeof settings.posX === 'number' && Number.isFinite(settings.posX)
            && typeof settings.posY === 'number' && Number.isFinite(settings.posY);

        if (hasFreeXY) {
            const maxHalfRatio = overlay.classList.contains('fys-dual-wide') ? 0.47 : 0.46;
            const halfW = Math.min((overlay.offsetWidth || 0) / 2, pW * maxHalfRatio);
            const halfH = Math.min((overlay.offsetHeight || 0) / 2, pH * 0.42);
            const minX = Math.min(pW / 2, halfW + 10);
            const maxX = Math.max(pW / 2, pW - halfW - 10);
            const minY = Math.min(pH / 2, halfH + 10);
            const maxY = Math.max(pH / 2, pH - halfH - 12);
            const pxX = Math.min(maxX, Math.max(minX, (settings.posX / 100) * pW));
            const pxY = Math.min(maxY, Math.max(minY, (settings.posY / 100) * pH));

            overlay.style.left = `${(pxX / pW * 100).toFixed(2)}%`;
            overlay.style.top = `${(pxY / pH * 100).toFixed(2)}%`;
            overlay.style.bottom = 'auto';
            overlay.style.transform = 'translate(-50%, -50%)';
            return;
        }

        overlay.style.left = '50%';
        overlay.style.transform = 'translateX(-50%)';
        if (settings.posTop) {
            overlay.style.top = settings.posTop;
            overlay.style.bottom = 'auto';
        } else {
            overlay.style.bottom = settings.posBottom || '70px';
            overlay.style.top = 'auto';
        }
    }

    function createOverlay() {
        if (document.getElementById('fysOverlay')) return;
        const player = document.querySelector('.html5-video-player');
        if (!player) return;

        const overlay = el('div', { id: 'fysOverlay' });
        const textEl = el('div', { id: 'fysText' });
        textEl.style.fontSize = `${settings.fontSize}px`;
        overlay.appendChild(textEl);
        player.appendChild(overlay);
        applyOverlayPosition(overlay, player);

        let isDragging = false;
        let didMove = false;
        let suppressNextClick = false;
        let startClientX = 0;
        let startClientY = 0;
        let startCenterX = 0;
        let startCenterY = 0;

        textEl.addEventListener('pointerdown', (e) => {
            if (e.button !== 0 || textEl.style.visibility === 'hidden') return;
            const pRect = player.getBoundingClientRect();
            const oRect = overlay.getBoundingClientRect();
            if (!pRect.width || !pRect.height) return;

            isDragging = true;
            didMove = false;
            startClientX = e.clientX;
            startClientY = e.clientY;
            startCenterX = (oRect.left - pRect.left) + oRect.width / 2;
            startCenterY = (oRect.top - pRect.top) + oRect.height / 2;

            if (typeof textEl.setPointerCapture === 'function') {
                try { textEl.setPointerCapture(e.pointerId); } catch (_) { }
            }
            e.preventDefault();
            e.stopPropagation();
        });

        textEl.addEventListener('pointermove', (e) => {
            if (!isDragging) return;
            const pRect = player.getBoundingClientRect();
            if (!pRect.width || !pRect.height) return;

            const dx = e.clientX - startClientX;
            const dy = e.clientY - startClientY;
            if (!didMove && Math.hypot(dx, dy) > 4) {
                didMove = true;
            }
            if (!didMove) return;

            const maxHalfRatio = overlay.classList.contains('fys-dual-wide') ? 0.47 : 0.46;
            const halfW = Math.min((overlay.offsetWidth || 0) / 2, pRect.width * maxHalfRatio);
            const halfH = Math.min((overlay.offsetHeight || 0) / 2, pRect.height * 0.42);
            const minX = Math.min(pRect.width / 2, halfW + 10);
            const maxX = Math.max(pRect.width / 2, pRect.width - halfW - 10);
            const minY = Math.min(pRect.height / 2, halfH + 10);
            const maxY = Math.max(pRect.height / 2, pRect.height - halfH - 12);

            let nextX = startCenterX + dx;
            const nextY = Math.min(maxY, Math.max(minY, startCenterY + dy));
            // Subtle magnetic snap when close to horizontal center
            if (Math.abs(nextX - pRect.width / 2) <= 10) {
                nextX = pRect.width / 2;
            }
            nextX = Math.min(maxX, Math.max(minX, nextX));

            const pctX = Number(((nextX / pRect.width) * 100).toFixed(2));
            const pctY = Number(((nextY / pRect.height) * 100).toFixed(2));
            settings.posX = pctX;
            settings.posY = pctY;
            overlay.style.left = `${pctX}%`;
            overlay.style.top = `${pctY}%`;
            overlay.style.bottom = 'auto';
            overlay.style.transform = 'translate(-50%, -50%)';
        });

        function finishDrag(e) {
            if (!isDragging) return;
            isDragging = false;
            if (typeof textEl.releasePointerCapture === 'function' && e && e.pointerId !== undefined) {
                try { textEl.releasePointerCapture(e.pointerId); } catch (_) { }
            }
            if (didMove) {
                suppressNextClick = true;
                setTimeout(() => { suppressNextClick = false; }, 120);
                saveSettings({
                    posX: settings.posX,
                    posY: settings.posY,
                    posTop: null,
                    posBottom: null
                });
            }
        }

        textEl.addEventListener('pointerup', finishDrag);
        textEl.addEventListener('pointercancel', finishDrag);

        // Prevent YouTube video play/pause click right after dragging subtitle
        textEl.addEventListener('click', (e) => {
            if (suppressNextClick) {
                e.preventDefault();
                e.stopPropagation();
            }
        }, true);

        // Double-click subtitle to reset smoothly back to default bottom-center
        textEl.addEventListener('dblclick', (e) => {
            e.preventDefault();
            e.stopPropagation();
            saveSettings({ posX: null, posY: null, posTop: null, posBottom: '70px' });
            applyOverlayPosition(overlay, player);
        });

        if (typeof ResizeObserver === 'function') {
            const ro = new ResizeObserver(() => applyOverlayPosition(overlay, player));
            ro.observe(player);
        }
    }

    //----------------------------------------
    // IN-MEMORY YOUTUBE TIMEDTEXT CAPTURE & TRANSLATE
    //----------------------------------------
    function isYouTubeCaptionsUnavailable(ccBtn) {
        if (!ccBtn) return true;
        if (ccBtn.disabled || ccBtn.getAttribute('aria-disabled') === 'true') return true;
        try {
            const cs = getComputedStyle(ccBtn);
            if (cs.display === 'none' || cs.visibility === 'hidden') return true;
            const op = parseFloat(cs.opacity);
            if (Number.isFinite(op) && op < 0.55) return true;
        } catch (e) { }
        const tip = [
            ccBtn.getAttribute('data-title-no-tooltip'),
            ccBtn.getAttribute('tooltip-title'),
            ccBtn.getAttribute('data-tooltip-text'),
            ccBtn.getAttribute('title'),
            ccBtn.getAttribute('aria-label')
        ].filter(Boolean).join(' ').toLowerCase();
        if (/(unavailable|kullanılamıyor|no disponible|nicht verfügbar|indisponible|indisponível|non disponibili|niet beschikbaar|недоступ|غير متوفر|利用できません|사용할 수 없|不可用|उपलब्ध नहीं|niedostępne|недоступні|otillgänglig|tidak tersedia)/i.test(tip)) {
            return true;
        }
        return false;
    }

    function getMatchingTimedTextUrl(entries, videoId) {
        for (let i = entries.length - 1; i >= 0; i--) {
            const name = entries[i].name;
            if (!name || !name.includes('/api/timedtext')) continue;
            if (videoId) {
                try {
                    const parsed = new URL(name);
                    const entryVid = parsed.searchParams.get('v');
                    if (entryVid && entryVid !== videoId) continue;
                } catch (e) {
                    continue;
                }
            }
            return name;
        }
        return null;
    }

    function sleepMs(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    function getObservedOrPerformanceTimedTextUrl(videoId) {
        const observed = videoId ? observedTimedTextByVideoId.get(videoId) : null;
        if (observed) return observed;
        return getMatchingTimedTextUrl(performance.getEntriesByType('resource'), videoId);
    }

    function saveCapturedTimedTextUrl(videoId, captured) {
        recordObservedTimedTextUrl(captured);
        lastTimedTextUrl = captured;
        lastTimedTextVideoId = videoId;
        return captured;
    }

    /**
     * Extracts a balanced JSON object literal from serialized script text while ignoring braces inside strings.
     */
    function extractJsonObjectAt(text, startIdx) {
        if (startIdx < 0 || text[startIdx] !== '{') return null;
        let depth = 0;
        let inString = false;
        let escaped = false;
        for (let i = startIdx; i < text.length; i++) {
            const ch = text[i];
            if (inString) {
                if (escaped) {
                    escaped = false;
                } else if (ch === '\\') {
                    escaped = true;
                } else if (ch === '"') {
                    inString = false;
                }
                continue;
            }
            if (ch === '"') {
                inString = true;
            } else if (ch === '{') {
                depth++;
            } else if (ch === '}') {
                depth--;
                if (depth === 0) {
                    return text.slice(startIdx, i + 1);
                }
            }
        }
        return null;
    }

    /**
     * Reads embedded ytInitialPlayerResponse on initial watch page loads so videos that
     * genuinely have zero captionTracks fail fast without waiting for YouTube's warmup window.
     * Returns 'present' | 'absent' | 'unknown'.
     */
    function getPageCaptionPresence(videoId) {
        if (!videoId) return 'unknown';
        if (cachedPlayerResponseMeta && cachedPlayerResponseMeta.videoId === videoId) {
            return cachedPlayerResponseMeta.presence;
        }
        try {
            const scripts = document.scripts || [];
            for (let i = 0; i < scripts.length; i++) {
                const s = scripts[i];
                if (!s || s.src) continue;
                const text = s.textContent;
                if (!text || !text.includes('ytInitialPlayerResponse')) continue;
                const match = /(?:var\s+ytInitialPlayerResponse|window\[['"]ytInitialPlayerResponse['"]\])\s*=\s*\{/.exec(text);
                if (!match) continue;
                const jsonStr = extractJsonObjectAt(text, match.index + match[0].length - 1);
                if (!jsonStr) continue;
                const parsed = JSON.parse(jsonStr);
                const parsedVid = parsed && parsed.videoDetails && parsed.videoDetails.videoId;
                if (!parsedVid) continue;
                const playStatus = parsed.playabilityStatus && parsed.playabilityStatus.status;
                if (playStatus && playStatus !== 'OK') {
                    cachedPlayerResponseMeta = { videoId: parsedVid, presence: 'unknown' };
                } else {
                    const tracks = parsed.captions
                        && parsed.captions.playerCaptionsTracklistRenderer
                        && parsed.captions.playerCaptionsTracklistRenderer.captionTracks;
                    const presence = Array.isArray(tracks) && tracks.length > 0 ? 'present' : 'absent';
                    cachedPlayerResponseMeta = { videoId: parsedVid, presence };
                }
                if (cachedPlayerResponseMeta.videoId === videoId) {
                    return cachedPlayerResponseMeta.presence;
                }
            }
        } catch (e) { }
        return 'unknown';
    }

    async function pollForTimedTextOrAbort(videoId, timeoutMs, stopPredicate) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            await sleepMs(Math.min(60, Math.max(15, deadline - Date.now())));
            if (isYouTubeAdPlaying()) return { status: 'abort', error: 'ad_playing' };
            if (videoId && getCurrentVideoId() !== videoId) return { status: 'abort', error: 'navigated' };
            const foundUrl = getObservedOrPerformanceTimedTextUrl(videoId);
            if (foundUrl) return { status: 'found', url: foundUrl };
            if (stopPredicate && stopPredicate()) return { status: 'matched' };
        }
        return { status: 'timeout' };
    }

    /**
     * Captures YouTube's authenticated /api/timedtext URL (including PO-token query params).
     * Never reports "no_captions" when YouTube's CC button is enabled/bright, and avoids
     * repeatedly toggling CC off/on so YouTube's own request is never interrupted.
     */
    async function captureTimedTextUrl(videoId, forceCapture, onWarmupWaiting) {
        if (isYouTubeAdPlaying()) return { error: 'ad_playing' };
        if (!forceCapture && lastTimedTextUrl && lastTimedTextVideoId === videoId) {
            return lastTimedTextUrl;
        }
        if (!forceCapture) {
            const earlyReady = getObservedOrPerformanceTimedTextUrl(videoId);
            if (earlyReady) return saveCapturedTimedTextUrl(videoId, earlyReady);
        }

        const pageCaptionState = getPageCaptionPresence(videoId);
        const startMs = Date.now();
        const elapsedSinceActivation = startMs - lastVideoActivatedAt;
        const warmupLeft = Math.max(0, PLAYER_CAPTION_WARMUP_MS - elapsedSinceActivation);
        const warmupWindowMs = pageCaptionState === 'present'
            ? Math.max(PLAYER_CAPTION_WARMUP_MS, warmupLeft)
            : warmupLeft;
        const warmupDeadline = startMs + warmupWindowMs;
        const listenDeadline = Math.max(warmupDeadline, startMs + 3500);

        const cachedResourceUrl = getObservedOrPerformanceTimedTextUrl(videoId);
        if (forceCapture) {
            if (videoId) observedTimedTextByVideoId.delete(videoId);
            try {
                performance.clearResourceTimings();
            } catch (e) { }
        }

        let warmupNotified = false;
        let didCycleActiveOnce = false;
        let lastEnableClickMs = 0;

        const maybeNotifyWarmup = () => {
            if (!warmupNotified && Date.now() - startMs >= 850 && typeof onWarmupWaiting === 'function') {
                warmupNotified = true;
                onWarmupWaiting();
            }
        };

        while (true) {
            if (isYouTubeAdPlaying()) return { error: 'ad_playing' };
            if (videoId && getCurrentVideoId() !== videoId) return { error: 'navigated' };

            const capturedNow = getObservedOrPerformanceTimedTextUrl(videoId);
            if (capturedNow) return saveCapturedTimedTextUrl(videoId, capturedNow);

            const ccBtn = document.querySelector('#movie_player .ytp-subtitles-button') || document.querySelector('.ytp-subtitles-button');
            const now = Date.now();

            if (!ccBtn) {
                if (now < warmupDeadline) {
                    maybeNotifyWarmup();
                    await sleepMs(300);
                    continue;
                }
                return { error: 'no_button' };
            }

            if (isYouTubeCaptionsUnavailable(ccBtn)) {
                // Only fast-fail as 'no_captions' when BOTH button is dimmed/unavailable AND page confirms absent (or warmup ended)
                if (pageCaptionState !== 'absent' && now < warmupDeadline) {
                    maybeNotifyWarmup();
                    await sleepMs(300);
                    continue;
                }
                if (cachedResourceUrl && !forceCapture) return saveCapturedTimedTextUrl(videoId, cachedResourceUrl);
                return { error: pageCaptionState === 'present' ? 'captions_warming' : 'no_captions' };
            }

            const isPressed = ccBtn.getAttribute('aria-pressed') === 'true';
            if (!isPressed) {
                if (now - lastEnableClickMs >= 1100) {
                    lastEnableClickMs = now;
                    ccBtn.click();
                }
                const pressWait = await pollForTimedTextOrAbort(
                    videoId,
                    420,
                    () => ccBtn.getAttribute('aria-pressed') === 'true'
                );
                if (pressWait.status === 'abort') return { error: pressWait.error };
                if (pressWait.status === 'found') return saveCapturedTimedTextUrl(videoId, pressWait.url);

                if (ccBtn.getAttribute('aria-pressed') !== 'true') {
                    if (Date.now() < warmupDeadline) {
                        maybeNotifyWarmup();
                        await sleepMs(300);
                        continue;
                    }
                    if (cachedResourceUrl) return saveCapturedTimedTextUrl(videoId, cachedResourceUrl);
                    return { error: 'captions_warming' };
                }
            } else if (!didCycleActiveOnce) {
                didCycleActiveOnce = true;
                if (!forceCapture) {
                    const passiveWait = await pollForTimedTextOrAbort(videoId, 260);
                    if (passiveWait.status === 'abort') return { error: passiveWait.error };
                    if (passiveWait.status === 'found') return saveCapturedTimedTextUrl(videoId, passiveWait.url);
                }
                // Cycle CC OFF -> ON once to force YouTube to emit a fresh /api/timedtext URL, then only listen
                ccBtn.click();
                await sleepMs(260);
                if (isYouTubeAdPlaying()) return { error: 'ad_playing' };
                if (videoId && getCurrentVideoId() !== videoId) return { error: 'navigated' };
                const midWait = getObservedOrPerformanceTimedTextUrl(videoId);
                if (midWait) return saveCapturedTimedTextUrl(videoId, midWait);
                ccBtn.click();
                lastEnableClickMs = Date.now();
                await sleepMs(120);
            }

            // Passively wait in 900ms chunks without toggling CC off/on so pending YouTube requests finish cleanly
            const remainingListen = Math.max(0, listenDeadline - Date.now());
            if (remainingListen > 0) {
                maybeNotifyWarmup();
                const netWait = await pollForTimedTextOrAbort(videoId, Math.min(900, remainingListen));
                if (netWait.status === 'abort') return { error: netWait.error };
                if (netWait.status === 'found') return saveCapturedTimedTextUrl(videoId, netWait.url);
                if (Date.now() < listenDeadline) {
                    continue;
                }
            }

            if (cachedResourceUrl) return saveCapturedTimedTextUrl(videoId, cachedResourceUrl);
            if (isYouTubeCaptionsUnavailable(ccBtn)) {
                return { error: pageCaptionState === 'present' ? 'captions_warming' : 'no_captions' };
            }
            // Button is enabled/bright, so captions exist on this video — never falsely claim 'no_captions'
            return { error: ccBtn.getAttribute('aria-pressed') !== 'true' ? 'captions_warming' : 'no_network' };
        }
    }

    function buildTargetTimedTextUrl(rawUrl, targetLang) {
        const url = new URL(rawUrl);
        const origLang = (url.searchParams.get('lang') || '').toLowerCase();
        const targetLower = targetLang.toLowerCase();

        const isSameLang = origLang === targetLower ||
            (!targetLower.startsWith('zh') && origLang.startsWith(`${targetLower.split('-')[0]}-`));

        if (isSameLang) {
            url.searchParams.delete('tlang');
        } else {
            url.searchParams.set('tlang', targetLang);
        }
        url.searchParams.set('fmt', 'json3');
        return { url: url.toString(), isTranslated: !isSameLang, origLang };
    }

    function buildSourceTimedTextUrl(rawUrl) {
        const url = new URL(rawUrl);
        url.searchParams.delete('tlang');
        url.searchParams.set('fmt', 'json3');
        return url.toString();
    }

    async function fetchCaptionPair(timedTextUrl, targetLang) {
        const targetInfo = buildTargetTimedTextUrl(timedTextUrl, targetLang);
        const targetRes = await fetchYouTubeResource(targetInfo.url);
        if (!targetInfo.isTranslated || !targetRes.ok) {
            return { targetRes, sourceJson3: null, origLang: targetInfo.origLang, isTranslated: targetInfo.isTranslated };
        }

        // Fetch original-language timing track sequentially after targetRes to avoid
        // concurrent PO-token collisions on YouTube's timedtext endpoint.
        const sourceUrl = buildSourceTimedTextUrl(timedTextUrl);
        let sourceJson3 = null;
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                const srcRes = await fetchYouTubeResource(sourceUrl);
                if (srcRes && srcRes.ok) {
                    const srcBody = await srcRes.text();
                    if (srcBody) {
                        sourceJson3 = JSON.parse(srcBody);
                        break;
                    }
                }
            } catch (e) {
                sourceJson3 = null;
            }
            if (attempt === 0) await new Promise(r => setTimeout(r, 150));
        }

        return {
            targetRes,
            sourceJson3,
            origLang: targetInfo.origLang,
            isTranslated: true
        };
    }

    function sendGeminiBatchMessage(payload) {
        if (typeof compat.runtimeSendMessage === 'function') {
            return compat.runtimeSendMessage({ type: 'GEMINI_TRANSLATE_BATCH', ...payload });
        }
        return Promise.resolve({ ok: false, code: 'network', message: 'Runtime messaging unavailable' });
    }

    function loadPersistentAiCache() {
        if (persistentCacheLoaded || !hasExtStorage) {
            persistentCacheLoaded = true;
            return Promise.resolve();
        }
        const getter = typeof compat.storageGet === 'function'
            ? compat.storageGet({ [AI_PERSIST_CACHE_KEY]: null })
            : new Promise((resolve) => chrome.storage.local.get({ [AI_PERSIST_CACHE_KEY]: null }, resolve));
        return getter.then((res) => {
            persistentCacheLoaded = true;
            const stored = res && res[AI_PERSIST_CACHE_KEY];
            if (stored && typeof stored === 'object') {
                const pairs = Object.entries(stored)
                    .filter(([, v]) => v && Array.isArray(v.entries))
                    .sort((a, b) => (a[1].updatedAt || 0) - (b[1].updatedAt || 0));
                for (const [k, v] of pairs) {
                    const map = new Map();
                    for (const pair of v.entries) {
                        if (Array.isArray(pair) && pair.length === 2) {
                            map.set(Number(pair[0]), String(pair[1]));
                        }
                    }
                    if (map.size > 0) {
                        aiTranslationCache.set(k, { map, complete: Boolean(v.complete), updatedAt: v.updatedAt || Date.now() });
                    }
                }
            }
        }).catch(() => {
            persistentCacheLoaded = true;
        });
    }

    function persistAiCacheToStorage() {
        if (!hasExtStorage) return;
        const serialize = (limit) => {
            const entries = Array.from(aiTranslationCache.entries()).slice(-limit);
            const out = {};
            for (const [k, v] of entries) {
                if (!v || !v.map || v.map.size === 0) continue;
                out[k] = {
                    updatedAt: v.updatedAt || Date.now(),
                    complete: Boolean(v.complete),
                    entries: Array.from(v.map.entries())
                };
            }
            return out;
        };
        if (typeof compat.storageSet === 'function') {
            compat.storageSet({ [AI_PERSIST_CACHE_KEY]: serialize(AI_MAX_CACHE_ENTRIES) }).then((res) => {
                if (res && !res.ok) {
                    // Trim aggressively if local storage is near quota
                    compat.storageSet({ [AI_PERSIST_CACHE_KEY]: serialize(6) });
                }
            });
            return;
        }
        try {
            chrome.storage.local.set({ [AI_PERSIST_CACHE_KEY]: serialize(AI_MAX_CACHE_ENTRIES) });
        } catch (e) { }
    }

    function rememberAiCache(key, entry, shouldPersist = false) {
        if (aiTranslationCache.has(key)) aiTranslationCache.delete(key);
        aiTranslationCache.set(key, { ...entry, updatedAt: Date.now() });
        while (aiTranslationCache.size > AI_MAX_CACHE_ENTRIES) {
            const oldestKey = aiTranslationCache.keys().next().value;
            aiTranslationCache.delete(oldestKey);
        }
        if (shouldPersist) persistAiCacheToStorage();
    }

    /**
     * Sleeps for waitMs while checking every 500ms whether the current AI run was
     * cancelled (navigation, mode toggle, or newer run), reporting remaining seconds.
     */
    async function sleepWithCancel(waitMs, runToken, videoId, onTick) {
        const deadline = Date.now() + Math.max(0, waitMs);
        while (true) {
            if (runToken !== activeAiRunToken || (videoId && getCurrentVideoId() !== videoId) || !isAiModeReady()) {
                return false;
            }
            const rem = deadline - Date.now();
            if (rem <= 0) return true;
            if (onTick) onTick(Math.ceil(rem / 1000));
            await new Promise(r => setTimeout(r, Math.min(500, rem)));
        }
    }

    function applyTranslatedMapToActiveState(sourceCues, sourceSegments, translatedMap, targetProfile) {
        const nextCues = [];
        const nextSegments = [];
        for (let i = 0; i < sourceCues.length; i++) {
            const srcCue = sourceCues[i];
            const srcSeg = sourceSegments[i];
            const translated = translatedMap.get(srcCue.index);
            const formattedText = translated
                ? formatTwoLinesBalanced(translated, targetProfile).text
                : srcCue.text;
            nextCues.push({
                ...srcCue,
                text: formattedText
            });
            nextSegments.push({
                start: srcSeg ? srcSeg.start : srcCue.start,
                end: srcSeg ? srcSeg.end : srcCue.end,
                text: formattedText,
                // Translated target language has different word count/order than source tOffsetMs words
                words: []
            });
        }
        lastAiSourceCues = sourceCues;
        activeCues = nextCues;
        activeSegments = nextSegments;
        lastSrtCache = buildSrtFromCues(nextCues);
        lastKaraokeKey = '';
        syncLockedSecondaryTexts();
    }

    /**
     * Builds priority-first translation batches centered around the user's current video time
     * so subtitles around the playhead appear in ~2-3s while the rest finishes in background.
     */
    function buildPriorityBatches(sourceCues, currentSec) {
        const total = sourceCues.length;
        if (total === 0) return [];

        let curIdx = 0;
        for (let i = 0; i < total; i++) {
            if (sourceCues[i].end >= currentSec - 1) {
                curIdx = i;
                break;
            }
        }

        const prioStart = Math.max(0, curIdx - 3);
        const prioEnd = Math.min(total, prioStart + AI_PRIORITY_BATCH_SIZE);
        const batches = [{ start: prioStart, end: prioEnd, priority: true }];

        // Queue cues after the priority window first, then wrap around to earlier cues
        for (let pos = prioEnd; pos < total; pos += AI_BACKGROUND_BATCH_SIZE) {
            batches.push({ start: pos, end: Math.min(total, pos + AI_BACKGROUND_BATCH_SIZE), priority: false });
        }
        for (let pos = 0; pos < prioStart; pos += AI_BACKGROUND_BATCH_SIZE) {
            batches.push({ start: pos, end: Math.min(prioStart, pos + AI_BACKGROUND_BATCH_SIZE), priority: false });
        }
        return batches;
    }

    function turnOffNativeYouTubeCC() {
        const ccBtn = document.querySelector('#movie_player .ytp-subtitles-button') || document.querySelector('.ytp-subtitles-button');
        if (ccBtn && ccBtn.getAttribute('aria-pressed') === 'true') {
            ccBtn.click();
        }
    }

    async function fallbackToYouTubeTranslation(videoId, runToken, showNotice) {
        if (runToken !== activeAiRunToken || (videoId && getCurrentVideoId() !== videoId)) return;
        const ui = getBrowserUiStrings();
        activeUsingAi = false;

        if (lastRawJson3 && loadedLang === settings.targetLang) {
            rebuildActiveSubtitlesFromCache();
            turnOffNativeYouTubeCC();
            if (showNotice) showStatusBanner(`⚠️ ${ui.aiStatusFallback}`, 3500);
            updateUI();
            return;
        }

        if (!lastTimedTextUrl) return;
        try {
            const targetInfo = buildTargetTimedTextUrl(lastTimedTextUrl, settings.targetLang);
            const res = await fetchYouTubeResource(targetInfo.url);
            if (!res.ok) return;
            const textBody = await res.text();
            if (!textBody || runToken !== activeAiRunToken) return;
            const json3Data = JSON.parse(textBody);
            lastRawJson3 = json3Data;
            loadedLang = settings.targetLang;
            const profile = getLangProfile(settings.targetLang);
            const sourceProfile = lastSourceLang ? getLangProfile(detectBrowserLanguageCode(lastSourceLang)) : profile;
            const { cues, segments, srt } = restructureJson3Subtitles(json3Data, profile, {
                stripSoundTags: settings.stripSoundTags !== false,
                sourceJson3: lastSourceJson3,
                sourceProfile,
                isTranslated: targetInfo.isTranslated
            });
            lastAiSourceCues = [];
            activeCues = cues || [];
            activeSegments = segments || [];
            lastSrtCache = srt || '';
            lastKaraokeKey = '';
            if (settings.dualEnabled) {
                syncLockedSecondaryTexts();
            }
            turnOffNativeYouTubeCC();
            if (showNotice) showStatusBanner(`⚠️ ${ui.aiStatusFallback}`, 3500);
            updateUI();
        } catch (e) {
            console.error('[Fix YouTube Subtitles] Fallback failed:', e);
        }
    }

    async function runGeminiProgressiveTranslation({ videoId, sourceCues, sourceSegments, targetLang, stripSoundTags, allowFallbackFetch }) {
        const runToken = ++activeAiRunToken;
        aiWaitingSec = 0;
        const ui = getBrowserUiStrings();
        const langMeta = getLanguageMeta(targetLang);
        const targetProfile = getLangProfile(targetLang);
        const cacheKey = `${videoId}|${targetLang}|${stripSoundTags ? '1' : '0'}`;

        await loadPersistentAiCache();
        if (runToken !== activeAiRunToken || (videoId && getCurrentVideoId() !== videoId)) return false;

        const cached = aiTranslationCache.get(cacheKey);
        if (cached && cached.complete && cached.map.size > 0) {
            applyTranslatedMapToActiveState(sourceCues, sourceSegments, cached.map, targetProfile);
            activeUsingAi = true;
            loadedLang = targetLang;
            turnOffNativeYouTubeCC();
            showMiniControlNotice(ui.aiStatusLoaded, true, langMeta.short);
            updateUI();
            return true;
        }

        isGenerating = true;
        showStatusBanner(`✨ ${ui.aiStatusTranslating}`);
        updateUI();

        const video = document.querySelector('video');
        const currentSec = video ? video.currentTime : 0;
        const videoTitle = getVideoTitleText();
        const allBatches = buildPriorityBatches(sourceCues, currentSec);
        const translatedMap = cached ? new Map(cached.map) : new Map();

        // Filter out batches whose cues are already present in partial cache
        const pendingBatches = allBatches.filter(b => {
            for (let idx = b.start; idx < b.end; idx++) {
                if (!translatedMap.has(sourceCues[idx].index)) return true;
            }
            return false;
        });

        if (pendingBatches.length === 0) {
            applyTranslatedMapToActiveState(sourceCues, sourceSegments, translatedMap, targetProfile);
            activeUsingAi = true;
            loadedLang = targetLang;
            isGenerating = false;
            turnOffNativeYouTubeCC();
            rememberAiCache(cacheKey, { map: translatedMap, complete: true }, true);
            showMiniControlNotice(ui.aiStatusLoaded, true, langMeta.short);
            updateUI();
            return true;
        }

        const makeBatchRequest = (b) => {
            const slice = sourceCues.slice(b.start, b.end);
            const prevContext = sourceCues.slice(Math.max(0, b.start - 2), b.start).map(c => c.text.replace(/\n/g, ' '));
            const nextContext = sourceCues.slice(b.end, Math.min(sourceCues.length, b.end + 2)).map(c => c.text.replace(/\n/g, ' '));
            const orderedKeys = getOrderedApiKeys();
            return sendGeminiBatchMessage({
                apiKey: orderedKeys[0] || '',
                apiKeys: orderedKeys,
                model: settings.geminiModel || DEFAULT_GEMINI_MODEL,
                targetLangName: langMeta.englishName,
                targetLangCode: targetLang,
                sourceLangCode: lastSourceLang,
                videoTitle,
                prevContext,
                nextContext,
                cues: slice.map(c => ({ id: c.index, t: c.text.replace(/\n/g, ' ') }))
            });
        };

        // 1. Translate priority window around current playback position FIRST (~2-3s).
        //    If the 60s RPM window is temporarily full, serve YouTube aligned subtitles immediately
        //    so the screen is never blank, wait for reset, and auto-upgrade to Gemini AI!
        const prioBatch = pendingBatches[0];
        let prioResp = await makeBatchRequest(prioBatch);
        let temporaryFallbackShown = false;

        for (let waitAttempt = 0; waitAttempt < 2 && !prioResp.ok && (prioResp.code === 'rate_wait' || prioResp.code === 'rate_limit'); waitAttempt++) {
            const waitMs = Math.max(2000, prioResp.waitMs || prioResp.retryAfterMs || 15000);
            const waitSec = Math.ceil(waitMs / 1000);
            isGenerating = false;
            if (!temporaryFallbackShown && allowFallbackFetch) {
                temporaryFallbackShown = true;
                await fallbackToYouTubeTranslation(videoId, runToken, false);
            }
            showStatusBanner(`⏳ ${ui.aiStatusQuotaWait.replace('{sec}', String(waitSec))}`, 3500);
            const survived = await sleepWithCancel(waitMs + 300, runToken, videoId, (remSec) => {
                if (aiWaitingSec !== remSec) {
                    aiWaitingSec = remSec;
                    updateUI();
                }
            });
            aiWaitingSec = 0;
            updateUI();
            if (!survived) return false;
            prioResp = await makeBatchRequest(prioBatch);
        }

        if (runToken !== activeAiRunToken || (videoId && getCurrentVideoId() !== videoId)) {
            isGenerating = false;
            aiWaitingSec = 0;
            updateUI();
            return false;
        }

        if (!prioResp.ok) {
            console.warn('[Fix YouTube Subtitles] Gemini priority batch failed:', prioResp);
            isGenerating = false;
            aiWaitingSec = 0;
            const failMsg = prioResp.code === 'daily_limit' ? ui.aiStatusDailyLimit : ui.aiStatusFallback;
            if (allowFallbackFetch && !temporaryFallbackShown) {
                await fallbackToYouTubeTranslation(videoId, runToken, false);
            }
            showStatusBanner(`⚠️ ${failMsg}`, 3800);
            updateUI();
            return false;
        }

        for (const [idStr, text] of Object.entries(prioResp.translations || {})) {
            translatedMap.set(Number(idStr), text);
        }

        activeUsingAi = true;
        loadedLang = targetLang;
        applyTranslatedMapToActiveState(sourceCues, sourceSegments, translatedMap, targetProfile);
        turnOffNativeYouTubeCC();
        isGenerating = false;
        showMiniControlNotice(ui.aiStatusLoaded, true, langMeta.short);
        updateUI();

        const remainingQueue = pendingBatches.slice(1);
        if (remainingQueue.length === 0) {
            rememberAiCache(cacheKey, { map: translatedMap, complete: true }, true);
            return true;
        }

        rememberAiCache(cacheKey, { map: translatedMap, complete: false }, true);

        // 2. Finish remaining batches in background with sliding-window auto-resume queue
        let sharedWaitUntil = 0;
        let fatalStop = false;
        let allOk = true;
        const retryCounts = new Map();
        const workerCount = Math.min(AI_CONCURRENCY, remainingQueue.length);

        const worker = async () => {
            while (!fatalStop) {
                if (runToken !== activeAiRunToken || (videoId && getCurrentVideoId() !== videoId) || !isAiModeReady()) {
                    allOk = false;
                    return;
                }

                // Pause cleanly if another worker hit the 60s rolling RPM guard
                const nowMs = Date.now();
                if (sharedWaitUntil > nowMs) {
                    const survived = await sleepWithCancel(sharedWaitUntil - nowMs, runToken, videoId, (remSec) => {
                        if (aiWaitingSec !== remSec) {
                            aiWaitingSec = remSec;
                            updateUI();
                        }
                    });
                    aiWaitingSec = 0;
                    updateUI();
                    if (!survived) {
                        allOk = false;
                        return;
                    }
                    continue;
                }

                const batch = remainingQueue.shift();
                if (!batch) return;

                const resp = await makeBatchRequest(batch);
                if (runToken !== activeAiRunToken || (videoId && getCurrentVideoId() !== videoId) || !isAiModeReady()) {
                    allOk = false;
                    return;
                }

                if (resp.ok && resp.translations) {
                    for (const [idStr, text] of Object.entries(resp.translations)) {
                        translatedMap.set(Number(idStr), text);
                    }
                    applyTranslatedMapToActiveState(sourceCues, sourceSegments, translatedMap, targetProfile);
                    rememberAiCache(cacheKey, { map: translatedMap, complete: false }, false);
                    continue;
                }

                if (resp.code === 'rate_wait' || resp.code === 'rate_limit') {
                    const tries = (retryCounts.get(batch.start) || 0) + 1;
                    if (tries <= 4) {
                        retryCounts.set(batch.start, tries);
                        remainingQueue.unshift(batch);
                        const waitMs = Math.max(2500, resp.waitMs || resp.retryAfterMs || 15000);
                        sharedWaitUntil = Math.max(sharedWaitUntil, Date.now() + waitMs + 350);
                        continue;
                    }
                }

                if (resp.code === 'daily_limit' || resp.code === 'invalid_key') {
                    fatalStop = true;
                    allOk = false;
                    return;
                }

                allOk = false;
            }
        };

        Promise.all(Array.from({ length: workerCount }, () => worker())).then(() => {
            aiWaitingSec = 0;
            if (runToken !== activeAiRunToken || (videoId && getCurrentVideoId() !== videoId)) return;
            const isComplete = allOk && remainingQueue.length === 0;
            rememberAiCache(cacheKey, { map: translatedMap, complete: isComplete }, true);
            updateUI();
            console.info('[Fix YouTube Subtitles] Gemini AI completed', {
                videoId,
                targetLang,
                translated: translatedMap.size,
                total: sourceCues.length,
                complete: isComplete
            });
        });

        return true;
    }

    async function generateNativeSubtitles(forceReload = false) {
        if (isGenerating) return;
        const ui = getBrowserUiStrings();
        clearNoCaptionsVisualAlert();
        if (isYouTubeAdPlaying()) {
            showStatusBanner(`⚠️ ${ui.statusAdPlaying}`, 3200, true);
            updateUI();
            return;
        }
        activeAiRunToken++;
        const langMeta = getLanguageMeta(settings.targetLang);
        const startVideoId = getCurrentVideoId();
        currentVideoId = startVideoId;

        isGenerating = true;
        saveSettings({ subtitlesVisible: true });
        showStatusBanner(isAiModeReady() ? `✨ ${ui.aiStatusTranslating}` : `⏳ ${ui.statusFetching}`);
        updateUI();

        try {
            let timedTextResult = await captureTimedTextUrl(startVideoId, false, () => {
                if (isGenerating && (!startVideoId || getCurrentVideoId() === startVideoId)) {
                    showStatusBanner(`⏳ ${ui.statusWaitingInit}`);
                }
            });
            if (typeof timedTextResult !== 'string') {
                const errKey = timedTextResult && timedTextResult.error;
                if (errKey === 'navigated') return;
                const msg = errKey === 'ad_playing'
                    ? ui.statusAdPlaying
                    : (errKey === 'captions_warming'
                        ? ui.statusCaptionsWarming
                        : (errKey === 'no_button'
                            ? ui.statusNoButton
                            : (errKey === 'no_captions' ? ui.statusNoCaptions : ui.statusNoNetwork)));
                const prefix = (errKey === 'ad_playing' || errKey === 'captions_warming') ? '⚠️' : '❌';
                const hideMs = errKey === 'ad_playing' ? 3200 : (errKey === 'captions_warming' ? 5000 : 4500);
                showStatusBanner(`${prefix} ${msg}`, hideMs, errKey === 'ad_playing');
                if (errKey === 'no_captions') {
                    triggerNoCaptionsVisualAlert(hideMs);
                }
                return;
            }

            const targetInfo = buildTargetTimedTextUrl(timedTextResult, settings.targetLang);
            lastIsTranslated = targetInfo.isTranslated;
            lastSourceLang = targetInfo.origLang || '';

            // Optional Gemini AI path: translate clean original-language cues while keeping 100% original ms timing
            if (isAiModeReady() && targetInfo.isTranslated) {
                const sourceUrl = buildSourceTimedTextUrl(timedTextResult);
                let srcRes = await fetchYouTubeResource(sourceUrl);
                if (!srcRes.ok) {
                    timedTextResult = await captureTimedTextUrl(startVideoId, true);
                    if (typeof timedTextResult !== 'string') {
                        showStatusBanner(`❌ ${ui.statusNoNetwork}`, 4500);
                        return;
                    }
                    srcRes = await fetchYouTubeResource(buildSourceTimedTextUrl(timedTextResult));
                    if (!srcRes.ok) throw new Error(`HTTP ${srcRes.status}`);
                }

                const srcBody = await srcRes.text();
                if (!srcBody) {
                    showStatusBanner(`❌ ${ui.statusEmpty}`, 4500);
                    return;
                }
                if (startVideoId && getCurrentVideoId() !== startVideoId) return;

                const sourceJson3 = JSON.parse(srcBody);
                lastSourceJson3 = sourceJson3;
                lastRawJson3 = null;

                const sourceProfile = targetInfo.origLang
                    ? getLangProfile(detectBrowserLanguageCode(targetInfo.origLang))
                    : getLangProfile('en');
                const srcResult = restructureJson3Subtitles(sourceJson3, sourceProfile, {
                    stripSoundTags: settings.stripSoundTags !== false
                });

                if (!srcResult || !srcResult.cues || srcResult.cues.length === 0) {
                    showStatusBanner(`❌ ${ui.statusEmpty}`, 4000);
                    return;
                }

                // Hand off generating state cleanly to progressive Gemini runner (with automatic YouTube fallback)
                isGenerating = false;
                if (settings.dualEnabled) {
                    ensureSecondaryTrackLoaded();
                } else {
                    clearDualTrackState();
                }
                await runGeminiProgressiveTranslation({
                    videoId: startVideoId,
                    sourceCues: srcResult.cues,
                    sourceSegments: srcResult.segments,
                    targetLang: settings.targetLang,
                    stripSoundTags: settings.stripSoundTags !== false,
                    allowFallbackFetch: true
                });
                return;
            }

            // Standard built-in YouTube translation + source-aligned path (zero API key needed)
            let fetched = await fetchCaptionPair(timedTextResult, settings.targetLang);
            if (!fetched.targetRes.ok) {
                // Retry fresh capture once in case cached PO token expired
                timedTextResult = await captureTimedTextUrl(startVideoId, true);
                if (typeof timedTextResult !== 'string') {
                    showStatusBanner(`❌ ${ui.statusNoNetwork}`, 4500);
                    return;
                }
                fetched = await fetchCaptionPair(timedTextResult, settings.targetLang);
                if (!fetched.targetRes.ok) throw new Error(`HTTP ${fetched.targetRes.status}`);
            }

            const textBody = await fetched.targetRes.text();
            if (!textBody) {
                showStatusBanner(`❌ ${ui.statusEmpty}`, 4500);
                return;
            }
            if (startVideoId && getCurrentVideoId() !== startVideoId) return;

            const json3Data = JSON.parse(textBody);
            lastRawJson3 = json3Data;
            lastSourceJson3 = fetched.sourceJson3;
            lastSourceLang = fetched.origLang || '';
            lastIsTranslated = fetched.isTranslated;
            activeUsingAi = false;
            loadedLang = settings.targetLang;

            const profile = getLangProfile(settings.targetLang);
            const sourceProfile = fetched.origLang
                ? getLangProfile(detectBrowserLanguageCode(fetched.origLang))
                : profile;
            const { cues, segments, srt } = restructureJson3Subtitles(json3Data, profile, {
                stripSoundTags: settings.stripSoundTags !== false,
                sourceJson3: fetched.sourceJson3,
                sourceProfile,
                isTranslated: fetched.isTranslated
            });

            console.info('[Fix YouTube Subtitles]', {
                origLang: fetched.origLang,
                targetLang: settings.targetLang,
                isTranslated: fetched.isTranslated,
                hasSourceTimeline: Boolean(fetched.sourceJson3),
                targetEvents: (json3Data && json3Data.events && json3Data.events.length) || 0,
                sourceEvents: (fetched.sourceJson3 && fetched.sourceJson3.events && fetched.sourceJson3.events.length) || 0,
                cues: (cues && cues.length) || 0
            });

            if (!cues || cues.length === 0) {
                activeCues = [];
                activeSegments = [];
                lastSrtCache = '';
                showStatusBanner(`❌ ${ui.statusEmpty}`, 4000);
                return;
            }

            lastAiSourceCues = [];
            activeCues = cues;
            activeSegments = segments;
            lastSrtCache = srt;
            lastKaraokeKey = '';
            lastDualRenderKey = '';

            if (settings.dualEnabled) {
                ensureSecondaryTrackLoaded();
            } else {
                clearDualTrackState();
            }

            turnOffNativeYouTubeCC();

            showMiniControlNotice(ui.statusLoaded, false, langMeta.short);
        } catch (err) {
            console.error('[Fix YouTube Subtitles]', err);
            showStatusBanner(`❌ ${err.message}`, 4500);
        } finally {
            isGenerating = false;
            updateUI();
        }
    }

    //----------------------------------------
    // RENDERING LOOP (KARAOKE / PLAIN / DUAL)
    //----------------------------------------
    function findActiveSegmentIndex(segments, currentTime) {
        for (let i = 0; i < segments.length; i++) {
            const seg = segments[i];
            if (currentTime >= seg.start && currentTime <= seg.end) return i;
        }
        return -1;
    }

    function findActiveCueIndex(cues, currentTime) {
        for (let i = 0; i < cues.length; i++) {
            const cue = cues[i];
            if (currentTime >= cue.start && currentTime <= cue.end) return i;
        }
        return -1;
    }

    function getVisibleWordWindow(words, currentTime) {
        if (!words || words.length === 0) return [];
        let activeIdx = -1;
        for (let i = 0; i < words.length; i++) {
            if (currentTime >= words[i].start && currentTime <= words[i].end) {
                activeIdx = i;
                break;
            }
            if (currentTime < words[i].start) {
                activeIdx = Math.max(0, i - 1);
                break;
            }
        }
        if (activeIdx === -1 && currentTime >= words[words.length - 1].end) {
            activeIdx = words.length - 1;
        }
        const WINDOW = 24;
        let startIdx = Math.max(0, activeIdx - Math.floor(WINDOW / 2));
        let endIdx = Math.min(words.length, startIdx + WINDOW);
        if (endIdx - startIdx < WINDOW) startIdx = Math.max(0, endIdx - WINDOW);
        return words.slice(startIdx, endIdx);
    }

    function measureTextWidthPx(text, fontPx) {
        if (!text) return 0;
        if (!measureTextCtx && typeof document !== 'undefined') {
            try {
                const canvas = document.createElement('canvas');
                measureTextCtx = canvas.getContext('2d');
            } catch (e) { }
        }
        if (measureTextCtx) {
            measureTextCtx.font = `${fontPx}px "YouTube Noto", "Segoe UI", Roboto, Arial, sans-serif`;
            return measureTextCtx.measureText(text).width;
        }
        return text.length * fontPx * 0.56;
    }

    function getSubtitleMaxLinePx(playerNode, fontPx, isDual) {
        const pW = (playerNode && playerNode.clientWidth) ? playerNode.clientWidth : 960;
        const ratio = isDual ? 0.86 : 0.84;
        const hPad = Math.max(16, fontPx * 1.4);
        return Math.max(180, pW * ratio - hPad);
    }

    /**
     * Wraps a single cue line into balanced visual lines whenever it exceeds the player's
     * available horizontal span, so fit-content boxes hug text tightly without dead side wings.
     */
    function wrapLineSnugly(rawText, fontPx, maxLinePx, profile) {
        const clean = collapseCueNewlines(rawText, profile);
        if (!clean) return '';
        const bucketPx = Math.round(maxLinePx / 16) * 16;
        const cacheKey = `${clean}|${fontPx}|${bucketPx}|${(profile && profile.wordMode) || 'space'}`;
        const hit = wrappedLineCache.get(cacheKey);
        if (hit !== undefined) return hit;

        const totalW = measureTextWidthPx(clean, fontPx);
        let result = clean;
        if (totalW > bucketPx) {
            const isCjk = profile && profile.wordMode === 'cjk';
            const lineCount = Math.max(2, Math.ceil(totalW / bucketPx));
            if (isCjk) {
                const targetW = totalW / lineCount;
                const lines = [];
                let buf = '';
                for (let i = 0; i < clean.length; i++) {
                    const next = buf + clean[i];
                    const nextW = measureTextWidthPx(next, fontPx);
                    const hitSplit = buf.length > 0 && (nextW > bucketPx || (lines.length < lineCount - 1 && nextW >= targetW));
                    if (hitSplit) {
                        lines.push(buf);
                        buf = clean[i];
                    } else {
                        buf = next;
                    }
                }
                if (buf) lines.push(buf);
                result = lines.join('\n');
            } else {
                const words = clean.split(/\s+/).filter(Boolean);
                if (words.length >= 2) {
                    if (lineCount === 2) {
                        let bestIdx = 1;
                        let bestScore = Infinity;
                        for (let i = 1; i < words.length; i++) {
                            const left = words.slice(0, i).join(' ');
                            const right = words.slice(i).join(' ');
                            const wL = measureTextWidthPx(left, fontPx);
                            const wR = measureTextWidthPx(right, fontPx);
                            const overflowPenalty = (Math.max(wL, wR) > bucketPx) ? 10000 : 0;
                            const score = overflowPenalty + Math.abs(wL - wR);
                            if (score < bestScore) {
                                bestScore = score;
                                bestIdx = i;
                            }
                        }
                        result = words.slice(0, bestIdx).join(' ') + '\n' + words.slice(bestIdx).join(' ');
                    } else {
                        const targetW = Math.min(bucketPx, (totalW / lineCount) * 1.1);
                        const lines = [];
                        let cur = words[0];
                        for (let i = 1; i < words.length; i++) {
                            const candidate = cur + ' ' + words[i];
                            if (measureTextWidthPx(candidate, fontPx) > targetW) {
                                lines.push(cur);
                                cur = words[i];
                            } else {
                                cur = candidate;
                            }
                        }
                        if (cur) lines.push(cur);
                        result = lines.join('\n');
                    }
                }
            }
        }

        if (wrappedLineCache.size > 120) wrappedLineCache.clear();
        wrappedLineCache.set(cacheKey, result);
        return result;
    }

    function computeKaraokeBreakSet(visibleWords, fontPx, maxLinePx, isCjk) {
        const breaks = new Set();
        if (!visibleWords || visibleWords.length < 2 || !maxLinePx) return breaks;
        const bucketPx = Math.round(maxLinePx / 16) * 16;
        const joinTokens = (from, to) => {
            let out = '';
            for (let i = from; i < to; i++) {
                const w = visibleWords[i];
                if (i > from) {
                    if (w.newlineBefore) {
                        const prev = visibleWords[i - 1].word || '';
                        if (!isCjk || (/[A-Za-z0-9]$/.test(prev) && /^[A-Za-z0-9]/.test(w.word || ''))) out += ' ';
                    } else if (w.spaceBefore) {
                        out += ' ';
                    }
                }
                out += w.word || '';
            }
            return out;
        };
        const totalW = measureTextWidthPx(joinTokens(0, visibleWords.length), fontPx);
        if (totalW <= bucketPx) return breaks;

        const lineCount = Math.max(2, Math.ceil(totalW / bucketPx));
        if (lineCount === 2) {
            let bestIdx = 1;
            let bestScore = Infinity;
            for (let i = 1; i < visibleWords.length; i++) {
                const wL = measureTextWidthPx(joinTokens(0, i), fontPx);
                const wR = measureTextWidthPx(joinTokens(i, visibleWords.length), fontPx);
                const overflowPenalty = (Math.max(wL, wR) > bucketPx) ? 10000 : 0;
                const score = overflowPenalty + Math.abs(wL - wR);
                if (score < bestScore) {
                    bestScore = score;
                    bestIdx = i;
                }
            }
            breaks.add(bestIdx);
        } else {
            const targetW = Math.min(bucketPx, (totalW / lineCount) * 1.1);
            let lineStart = 0;
            for (let i = 1; i < visibleWords.length; i++) {
                if (measureTextWidthPx(joinTokens(lineStart, i + 1), fontPx) > targetW) {
                    breaks.add(i);
                    lineStart = i;
                }
            }
        }
        return breaks;
    }

    function buildKaraokeFragment(visibleWords, currentTime, profile, collapseNewlines = false, maxLinePx = 0, fontPx = 24) {
        const keyParts = [];
        const frag = document.createDocumentFragment();
        const isCjk = profile && profile.wordMode === 'cjk';
        const autoBreaks = collapseNewlines
            ? computeKaraokeBreakSet(visibleWords, fontPx, maxLinePx, isCjk)
            : new Set();

        for (let i = 0; i < visibleWords.length; i++) {
            const w = visibleWords[i];
            if (autoBreaks.has(i)) {
                frag.appendChild(document.createElement('br'));
            } else if (w.newlineBefore && i > 0) {
                if (collapseNewlines) {
                    const prevW = visibleWords[i - 1].word || '';
                    const needSp = !isCjk || (/[A-Za-z0-9]$/.test(prevW) && /^[A-Za-z0-9]/.test(w.word || ''));
                    if (needSp) frag.appendChild(document.createTextNode(' '));
                } else {
                    frag.appendChild(document.createElement('br'));
                }
            } else if (w.spaceBefore && i > 0) {
                frag.appendChild(document.createTextNode(' '));
            }
            const span = document.createElement('span');
            span.className = 'fys-karaoke-word';
            span.textContent = w.word;
            let state = '0';
            if (currentTime >= w.start && currentTime <= w.end) {
                span.classList.add('active');
                state = '1';
            } else if (currentTime > w.end) {
                span.classList.add('spoken');
                state = '2';
            }
            keyParts.push(w.word + ':' + state);
            frag.appendChild(span);
        }
        if (autoBreaks.size > 0) {
            keyParts.push('@' + Array.from(autoBreaks).join(','));
        }
        return { frag, key: keyParts.join('|') };
    }

    function renderKaraokeDom(textEl, visibleWords, currentTime, profile, maxLinePx, fontPx) {
        const { frag, key } = buildKaraokeFragment(visibleWords, currentTime, profile, true, maxLinePx, fontPx);
        if (key !== lastKaraokeKey) {
            lastKaraokeKey = key;
            textEl.textContent = '';
            textEl.appendChild(frag);
        }
    }

    function renderDualSubtitle(textEl, primaryProfile, dualProfile, currentTime, playerNode) {
        let activeIdx = -1;
        let primaryFrag = null;
        let primaryPlain = '';
        let primaryKey = '';
        let hasPrimary = false;
        const primaryMaxPx = getSubtitleMaxLinePx(playerNode, settings.fontSize, true);

        if (settings.subtitleMode === 'karaoke') {
            activeIdx = findActiveSegmentIndex(dualSegments, currentTime);
            if (activeIdx !== -1) {
                const seg = dualSegments[activeIdx];
                const words = (seg.words && seg.words.length > 0)
                    ? seg.words
                    : computeWordTimings(seg.text, seg.start, seg.end, primaryProfile);
                if (words.length > 0) {
                    const built = buildKaraokeFragment(getVisibleWordWindow(words, currentTime), currentTime, primaryProfile, true, primaryMaxPx, settings.fontSize);
                    primaryFrag = built.frag;
                    primaryKey = `k:${activeIdx}:${built.key}`;
                    hasPrimary = true;
                } else if (seg.text) {
                    primaryPlain = wrapLineSnugly(seg.text, settings.fontSize, primaryMaxPx, primaryProfile);
                    primaryKey = `p:${activeIdx}:${primaryPlain}`;
                    hasPrimary = Boolean(primaryPlain);
                }
            }
        } else {
            activeIdx = findActiveCueIndex(dualCues, currentTime);
            if (activeIdx !== -1) {
                primaryPlain = wrapLineSnugly(dualCues[activeIdx].text, settings.fontSize, primaryMaxPx, primaryProfile);
                primaryKey = `p:${activeIdx}:${primaryPlain}`;
                hasPrimary = Boolean(primaryPlain);
            }
        }

        const secScale = normalizeDualScale(settings.dualSecondaryScale);
        const secFontPx = Math.max(11, Math.round(settings.fontSize * (secScale / 100)));
        const secMaxPx = getSubtitleMaxLinePx(playerNode, secFontPx, true);
        // Pull locked secondary line by the EXACT same active cue index (0ms skew!)
        const rawSecText = activeIdx !== -1 ? (dualSecondaryTexts[activeIdx] || '') : '';
        const secText = rawSecText ? wrapLineSnugly(rawSecText, secFontPx, secMaxPx, dualProfile) : '';

        if (!hasPrimary && !secText) {
            hideText(textEl);
            lastKaraokeKey = '';
            lastDualRenderKey = '';
            return;
        }

        const order = normalizeDualOrder(settings.dualOrder);
        const secColor = normalizeHexColor(settings.dualSecondaryColor, STORAGE_DEFAULTS.dualSecondaryColor);
        const widthBucket = Math.round(primaryMaxPx / 16);
        const dualKey = `${order}|${secColor}|${secScale}|${settings.fontSize}|${widthBucket}|${primaryKey}|${secText}`;

        if (dualKey !== lastDualRenderKey) {
            lastDualRenderKey = dualKey;
            lastKaraokeKey = '';
            const stack = document.createElement('div');
            stack.className = 'fys-dual-stack';

            let primaryDiv = null;
            if (hasPrimary) {
                primaryDiv = document.createElement('div');
                primaryDiv.className = 'fys-dual-line fys-dual-primary';
                primaryDiv.dir = primaryProfile.dir;
                if (primaryFrag) primaryDiv.appendChild(primaryFrag);
                else primaryDiv.textContent = primaryPlain;
            }

            let secDiv = null;
            if (secText) {
                secDiv = document.createElement('div');
                secDiv.className = 'fys-dual-line fys-dual-secondary';
                secDiv.dir = dualProfile.dir;
                secDiv.style.color = secColor;
                secDiv.style.fontSize = `${secFontPx}px`;
                secDiv.textContent = secText;
            }

            if (order === 'secondary-top') {
                if (secDiv) stack.appendChild(secDiv);
                if (primaryDiv) stack.appendChild(primaryDiv);
            } else {
                if (primaryDiv) stack.appendChild(primaryDiv);
                if (secDiv) stack.appendChild(secDiv);
            }

            textEl.textContent = '';
            textEl.appendChild(stack);
        }

        textEl.style.textAlign = 'center';
        showTextEl(textEl, true);
    }

    function subtitleLoop() {
        const vid = getCurrentVideoId();
        if (vid && vid !== currentVideoId) {
            resetSubtitlesForNewVideo(vid);
        }

        const player = document.querySelector('#movie_player, .html5-video-player');
        const adNow = syncAdPlaybackState(player);

        const video = document.querySelector('video');
        const textEl = document.getElementById('fysText');

        if (video && textEl && !isStatusLock && !isGenerating) {
            textEl.style.fontSize = `${settings.fontSize}px`;
            const profile = getLangProfile(settings.targetLang);

            if (adNow || !settings.subtitlesVisible || activeCues.length === 0) {
                hideText(textEl);
                lastDualRenderKey = '';
                lastKaraokeKey = '';
            } else {
                const t = video.currentTime;
                const isDualActive = Boolean(settings.dualEnabled && hasDualTracks && dualCues.length > 0 && dualSecondaryTexts.length === dualCues.length);
                if (isDualActive) {
                    const dualProfile = getLangProfile(normalizeDualLang(settings.dualLang, settings.targetLang));
                    renderDualSubtitle(textEl, profile, dualProfile, t, player);
                } else {
                    lastDualRenderKey = '';
                    const maxLinePx = getSubtitleMaxLinePx(player, settings.fontSize, false);
                    if (settings.subtitleMode === 'karaoke') {
                        textEl.style.textAlign = 'center';
                        const segIdx = findActiveSegmentIndex(activeSegments, t);
                        const seg = segIdx !== -1 ? activeSegments[segIdx] : null;
                        if (seg) {
                            const words = (seg.words && seg.words.length > 0)
                                ? seg.words
                                : computeWordTimings(seg.text, seg.start, seg.end, profile);
                            if (words.length > 0) {
                                const windowWords = getVisibleWordWindow(words, t);
                                renderKaraokeDom(textEl, windowWords, t, profile, maxLinePx, settings.fontSize);
                                showTextEl(textEl, false);
                            } else {
                                showText(textEl, wrapLineSnugly(seg.text, settings.fontSize, maxLinePx, profile));
                            }
                        } else {
                            hideText(textEl);
                            lastKaraokeKey = '';
                        }
                    } else {
                        // Normal clean segmented subtitles fitted snugly to text width
                        textEl.style.textAlign = 'center';
                        const cueIdx = findActiveCueIndex(activeCues, t);
                        const currentLine = cueIdx !== -1 ? wrapLineSnugly(activeCues[cueIdx].text, settings.fontSize, maxLinePx, profile) : '';
                        if (currentLine) showText(textEl, currentLine);
                        else hideText(textEl);
                        lastKaraokeKey = '';
                    }
                }
            }
        }

        requestAnimationFrame(subtitleLoop);
    }

    //----------------------------------------
    // SYNC WITH TOOLBAR POPUP & YOUTUBE SPA EVENTS
    //----------------------------------------
    if (typeof compat.onStorageChanged === 'function') {
        compat.onStorageChanged((changes, area) => {
            if (area !== 'local') return;
            let langChanged = false;
            let filterChanged = false;
            let aiChanged = false;
            let dualTrackChanged = false;
            for (const [k, ch] of Object.entries(changes)) {
                if (k === AI_PERSIST_CACHE_KEY || k === USAGE_STORAGE_KEY) continue;
                const prevVal = settings[k];
                settings[k] = ch.newValue;
                if (ch.newValue === prevVal) continue;
                if (k === 'targetLang') langChanged = true;
                if (k === 'stripSoundTags') filterChanged = true;
                if (k === 'aiTranslateEnabled' || k === 'geminiApiKey' || k === 'geminiModel') aiChanged = true;
                if (k === 'dualEnabled' || k === 'dualLang') dualTrackChanged = true;
            }
            if (!['karaoke', 'plain'].includes(settings.subtitleMode)) {
                settings.subtitleMode = 'plain';
            }
            settings.subtitleColor = normalizeHexColor(settings.subtitleColor, STORAGE_DEFAULTS.subtitleColor);
            settings.subtitleBgColor = normalizeBgColor(settings.subtitleBgColor);
            settings.subtitleBgOpacity = normalizeOpacity(settings.subtitleBgOpacity);
            settings.subtitleBorderColor = normalizeBorderColor(settings.subtitleBorderColor);
            settings.dualEnabled = Boolean(settings.dualEnabled);
            settings.dualLang = normalizeDualLang(settings.dualLang, settings.targetLang);
            settings.dualOrder = normalizeDualOrder(settings.dualOrder);
            settings.dualSecondaryColor = normalizeHexColor(settings.dualSecondaryColor, STORAGE_DEFAULTS.dualSecondaryColor);
            settings.dualSecondaryScale = normalizeDualScale(settings.dualSecondaryScale);
            settings.stripSoundTags = settings.stripSoundTags !== false;
            settings.aiTranslateEnabled = Boolean(settings.aiTranslateEnabled);
            settings.geminiApiKey = String(settings.geminiApiKey || '');
            settings.geminiBackupKeys = sanitizeBackupKeys(settings.geminiBackupKeys, settings.geminiApiKey);
            settings.geminiModel = String(settings.geminiModel || DEFAULT_GEMINI_MODEL);
            const textEl = document.getElementById('fysText');
            if (textEl) {
                textEl.style.fontSize = `${settings.fontSize}px`;
                applySubtitleAppearance(textEl, textEl.style.visibility === 'visible');
            }
            lastKaraokeKey = '';
            lastDualRenderKey = '';
            if (aiChanged && !langChanged) {
                handleAiSettingChanged();
                return;
            }
            if (filterChanged && !langChanged) {
                rebuildActiveSubtitlesFromCache();
            }
            if (dualTrackChanged && !langChanged) {
                if (settings.dualEnabled && (activeCues.length > 0 || lastSourceJson3 || lastRawJson3)) {
                    ensureSecondaryTrackLoaded();
                } else if (!settings.dualEnabled) {
                    clearDualTrackState();
                }
            }
            updateUI();

            // Automatically reload subtitles in the newly selected language if captions are active
            if (langChanged && (activeCues.length > 0 || lastRawJson3 || lastSourceJson3) && loadedLang !== settings.targetLang && !isGenerating) {
                generateNativeSubtitles(false);
            }
        });
    }

    if (typeof compat.onRuntimeMessage === 'function') {
        compat.onRuntimeMessage((msg) => {
            if (!msg || typeof msg.type !== 'string') return undefined;
            if (msg.type === 'GET_STATUS') {
                return {
                    onWatchPage: Boolean(getCurrentVideoId()),
                    videoId: getCurrentVideoId(),
                    targetLang: settings.targetLang,
                    dualEnabled: Boolean(settings.dualEnabled),
                    dualLang: normalizeDualLang(settings.dualLang, settings.targetLang),
                    subtitleMode: settings.subtitleMode,
                    fontSize: settings.fontSize,
                    stripSoundTags: settings.stripSoundTags !== false,
                    aiTranslateEnabled: Boolean(settings.aiTranslateEnabled),
                    activeUsingAi,
                    hasSubs: activeCues.length > 0,
                    lineCount: activeCues.length,
                    visible: settings.subtitlesVisible,
                    isGenerating
                };
            }
            if (msg.type === 'RUN_GENERATE') {
                generateNativeSubtitles(true);
                return { ok: true };
            }
            return undefined;
        });
    }

    document.addEventListener('click', (e) => {
        const card = document.getElementById('fysCard');
        const menuBtn = document.getElementById('fysMenuBtn');
        if (card && card.style.display === 'block') {
            if (!card.contains(e.target) && (!menuBtn || !menuBtn.contains(e.target))) {
                card.style.display = 'none';
            }
        }
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            const card = document.getElementById('fysCard');
            if (card && card.style.display === 'block') {
                card.style.display = 'none';
            }
        }
    });

    function handleYouTubeNavigate() {
        const vid = getCurrentVideoId();
        if (vid !== currentVideoId) {
            resetSubtitlesForNewVideo(vid);
        }
        createButtons();
        createOverlay();
        ensureAdStateObserver();
    }

    document.addEventListener('yt-navigate-finish', handleYouTubeNavigate);
    window.addEventListener('yt-navigate-finish', handleYouTubeNavigate);

    function initDom() {
        createButtons();
        createOverlay();
        ensureAdStateObserver();
    }

    initTimedTextObserver();
    loadSettings(() => {
        currentVideoId = getCurrentVideoId();
        initDom();
        const obs = new MutationObserver(initDom);
        if (document.body) {
            obs.observe(document.body, { childList: true, subtree: true });
        }
        requestAnimationFrame(subtitleLoop);
    });
})();
