(function () {
    'use strict';

    const compat = globalThis.FixYtSubCompat || {};
    const {
        POPULAR_LANGUAGES,
        DUB_VOICES,
        DEFAULT_MALE_VOICE_ORDER,
        DEFAULT_FEMALE_VOICE_ORDER,
        normalizeDubGenderMode,
        normalizeDubVoiceOrder,
        normalizeDubVoiceId,
        getDubVoiceMeta,
        formatDubReadyLabel,
        detectBrowserLanguageCode,
        isAutoLanguageCode,
        resolveLanguageCode,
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
    const diagnostics = globalThis.FixYtSubDiagnostics || { record() {}, getEntries() { return []; }, formatReport() { return ''; } };
    const subHelpers = globalThis.FixYtSubHelpers || {};
    const wordLookup = globalThis.FixYtSubWordLookup || null;
    const transcriptPanel = globalThis.FixYtSubTranscriptPanel || null;
    const normalizeDuckLevel = typeof subHelpers.normalizeDuckLevel === 'function'
        ? subHelpers.normalizeDuckLevel
        : (v) => Math.max(0, Math.min(50, Math.round(Number.isFinite(Number(v)) ? Number(v) : 15)));
    const shouldAutoSkipSameLang = typeof subHelpers.shouldAutoSkipSameLang === 'function'
        ? subHelpers.shouldAutoSkipSameLang
        : () => false;
    const normalizeChannelRule = typeof subHelpers.normalizeChannelRule === 'function'
        ? subHelpers.normalizeChannelRule
        : () => 'default';
    const normalizeChannelRules = typeof subHelpers.normalizeChannelRules === 'function'
        ? subHelpers.normalizeChannelRules
        : () => ({});
    const extractChannelKey = typeof subHelpers.extractChannelKey === 'function'
        ? subHelpers.extractChannelKey
        : () => '';
    const isContinuationPair = typeof subHelpers.isContinuationPair === 'function'
        ? subHelpers.isContinuationPair
        : () => false;
    const formatDisplayCueText = typeof subHelpers.formatDisplayCueText === 'function'
        ? subHelpers.formatDisplayCueText
        : (items, idx) => (items && items[idx] ? String(items[idx].text || '') : '');
    const applyContinuationEllipsisToWords = typeof subHelpers.applyContinuationEllipsisToWords === 'function'
        ? subHelpers.applyContinuationEllipsisToWords
        : (_segs, _idx, words) => words;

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
        lastManualLang: DEFAULT_PRIMARY_LANG,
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
        continuationEllipsis: false,
        wordLookupEnabled: false,
        dubPerformanceMode: false,
        autoSkipSameLang: true,
        voiceDubEnabled: false,
        dubVoice: 'm1',
        dubAutoVoice: false,
        dubGenderMode: 'auto',
        dubHideSubtitles: false,
        dubVocalRemoval: false,
        dubMaleOrder: DEFAULT_MALE_VOICE_ORDER.slice(),
        dubFemaleOrder: DEFAULT_FEMALE_VOICE_ORDER.slice(),
        dubVolume: 100,
        dubDuckLevel: 15,
        channelRules: {},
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
    let activeGenerateRunToken = 0;
    let loadedVideoId = '';
    let channelRuleApplyTimer = null;
    const aiTranslationCache = new Map();
    let persistentCacheLoaded = false;
    let lastSrtCache = '';
    let activeSpeakerRoster = '';
    let lastKaraokeKey = '';
    let lastDualRenderKey = '';
    let lastPlainRenderKey = '';
    let lastAppliedFontSize = 0;
    let cachedPlayerEl = null;
    let cachedVideoEl = null;
    let cachedGroupEl = null;
    let cachedTextEl = null;
    let activeOverlayResizeObserver = null;
    let pausedThrottleTimer = null;
    let activeChannelRule = 'default';
    let channelRuleUserTouched = { sub: false, dub: false, dual: false };
    let isGenerating = false;

    function invalidateSubtitleRenderCache(wakeLoop = true) {
        lastKaraokeKey = '';
        lastDualRenderKey = '';
        lastPlainRenderKey = '';
        const txt = cachedTextEl && cachedTextEl.isConnected ? cachedTextEl : document.getElementById('fysText');
        if (txt) txt.dataset.fysRenderedKey = '';
        if (wakeLoop) scheduleSubtitleTick();
    }
    let currentVideoId = '';
    let loadedLang = '';
    let loadedResolvedLang = '';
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
    let favRankMode = false;
    let dubVoicesDrawerOpen = false;
    let favFirstGender = null; // 'male' | 'female' | null
    let favDraftMale = [];
    let favDraftFemale = [];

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

    const ownTimedTextFetchUrls = new Set();

    function fetchYouTubeResource(url) {
        if (url && typeof url === 'string' && url.includes('/api/timedtext')) {
            ownTimedTextFetchUrls.add(url);
            if (ownTimedTextFetchUrls.size > 60) {
                ownTimedTextFetchUrls.delete(ownTimedTextFetchUrls.values().next().value);
            }
        }
        return fetch(url, { credentials: 'include' });
    }

    function recordObservedTimedTextUrl(rawUrl) {
        if (!rawUrl || !rawUrl.includes('/api/timedtext')) return;
        if (ownTimedTextFetchUrls.has(rawUrl)) return;
        try {
            const parsed = new URL(rawUrl);
            // Require explicit v=<videoId> so a trailing request during SPA navigation
            // can never be misattributed to the newly opened video.
            const vid = parsed.searchParams.get('v');
            if (!vid) return;
            const existingUrl = observedTimedTextByVideoId.get(vid);
            if (existingUrl && parsed.searchParams.has('tlang')) {
                try {
                    const existingParsed = new URL(existingUrl);
                    if (!existingParsed.searchParams.has('tlang')) return;
                } catch (e) { }
            }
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
                settings.targetLang = String(settings.targetLang || DEFAULT_PRIMARY_LANG).trim() || DEFAULT_PRIMARY_LANG;
                settings.lastManualLang = (!isAutoLanguageCode(settings.targetLang))
                    ? settings.targetLang
                    : ((!isAutoLanguageCode(settings.lastManualLang) && settings.lastManualLang) ? String(settings.lastManualLang).trim() : DEFAULT_PRIMARY_LANG);
                settings.fontSize = Math.min(56, Math.max(14, Number(settings.fontSize) || 24));
                if (!['karaoke', 'plain'].includes(settings.subtitleMode)) {
                    settings.subtitleMode = 'plain';
                }
                settings.subtitleColor = normalizeHexColor(settings.subtitleColor, STORAGE_DEFAULTS.subtitleColor);
                settings.subtitleBgColor = normalizeBgColor(settings.subtitleBgColor);
                settings.subtitleBgOpacity = normalizeOpacity(settings.subtitleBgOpacity);
                settings.subtitleBorderColor = normalizeBorderColor(settings.subtitleBorderColor);
                settings.dualEnabled = Boolean(settings.dualEnabled);
                settings.dualLang = normalizeDualLang(settings.dualLang, getEffectivePrimaryLang());
                settings.dualOrder = normalizeDualOrder(settings.dualOrder);
                settings.dualSecondaryColor = normalizeHexColor(settings.dualSecondaryColor, STORAGE_DEFAULTS.dualSecondaryColor);
                settings.dualSecondaryScale = normalizeDualScale(settings.dualSecondaryScale);
                settings.stripSoundTags = settings.stripSoundTags !== false;
                settings.continuationEllipsis = Boolean(settings.continuationEllipsis);
                settings.wordLookupEnabled = Boolean(settings.wordLookupEnabled);
                settings.dubPerformanceMode = Boolean(settings.dubPerformanceMode);
                if (mseTimeline) {
                    mseTimeline.maxBufferedSec = settings.dubPerformanceMode ? 50 : 220;
                    mseTimeline.recomputeTotal();
                }
                settings.autoSkipSameLang = settings.autoSkipSameLang !== false;
                settings.dubDuckLevel = normalizeDuckLevel(settings.dubDuckLevel);
                settings.channelRules = normalizeChannelRules(settings.channelRules);
                settings.voiceDubEnabled = Boolean(settings.voiceDubEnabled);
                settings.dubVoice = normalizeDubVoiceId(settings.dubVoice);
                settings.dubAutoVoice = Boolean(settings.dubAutoVoice);
                settings.dubGenderMode = normalizeDubGenderMode(settings.dubGenderMode);
                settings.dubHideSubtitles = Boolean(settings.dubHideSubtitles);
                settings.dubVocalRemoval = Boolean(settings.dubVocalRemoval);
                appliedDubVocalRemoval = settings.dubVocalRemoval;
                settings.dubMaleOrder = normalizeDubVoiceOrder(settings.dubMaleOrder, 'male');
                settings.dubFemaleOrder = normalizeDubVoiceOrder(settings.dubFemaleOrder, 'female');
                if (speakerTracker) {
                    speakerTracker.setVoiceOrders(settings.dubMaleOrder, settings.dubFemaleOrder);
                    if (typeof speakerTracker.setGenderMode === 'function') speakerTracker.setGenderMode(settings.dubGenderMode);
                }
                if (lookaheadClusterer) {
                    lookaheadClusterer.setVoiceOrders(settings.dubMaleOrder, settings.dubFemaleOrder);
                    if (typeof lookaheadClusterer.setGenderMode === 'function') lookaheadClusterer.setGenderMode(settings.dubGenderMode);
                }
                appliedDubVoice = settings.dubVoice;
                settings.dubVolume = normalizeDubVolume(settings.dubVolume);
                if (settings.voiceDubEnabled && supportsVoiceDubbing) {
                    syncMseTapControl(false);
                    syncBackgroundDubTimer();
                    prepareDubEngine(false);
                }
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
            else if (k.startsWith('data-') || k.startsWith('aria-') || k === 'id' || k === 'type' || k === 'dir' || k === 'role' || k === 'min' || k === 'max' || k === 'step') {
                node.setAttribute(k, String(v));
            }
        }
        if (Object.prototype.hasOwnProperty.call(attrs, 'value')) {
            node.value = String(attrs.value);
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
        return Boolean(
            !isAutoLanguageCode(settings.targetLang) &&
            settings.aiTranslateEnabled &&
            settings.geminiApiKey &&
            settings.geminiApiKey.trim()
        );
    }

    function getVideoTitleText() {
        const titleEl = document.querySelector('h1.ytd-watch-metadata, h1.style-scope.ytd-watch-metadata, ytd-reel-player-header-renderer h2');
        return titleEl ? titleEl.textContent.trim().slice(0, 140) : '';
    }

    function shouldRequestAiSpeakerTags() {
        return Boolean(
            supportsVoiceDubbing &&
            isVoiceDubEffectivelyEnabled() &&
            settings.dubAutoVoice &&
            isAiModeReady() &&
            globalThis.FixYtSubAiSpeakerHints
        );
    }

    function getCompactVideoDescriptionText() {
        const hintsApi = globalThis.FixYtSubAiSpeakerHints;
        if (!hintsApi || typeof hintsApi.extractCompactVideoDescription !== 'function') return '';
        let rawDesc = '';
        if (cachedPlayerResponseMeta && cachedPlayerResponseMeta.videoId === getCurrentVideoId() && cachedPlayerResponseMeta.shortDescription) {
            rawDesc = cachedPlayerResponseMeta.shortDescription;
        }
        if (!rawDesc) {
            const descEl = document.querySelector(
                'ytd-watch-metadata #description-inline-expander yt-attributed-string, #description-inline-expander .ytd-text-inline-expander, #description yt-attributed-string, meta[name="description"]'
            );
            if (descEl) {
                rawDesc = descEl.tagName === 'META' ? (descEl.getAttribute('content') || '') : (descEl.textContent || '');
            }
        }
        return hintsApi.extractCompactVideoDescription(rawDesc, 360);
    }

    function getChannelMeta() {
        const linkEl = document.querySelector(
            'ytd-video-owner-renderer ytd-channel-name a, #owner ytd-channel-name a, ytd-reel-player-header-renderer a[href*="/@"], ytd-reel-player-header-renderer a[href*="/channel/"]'
        );
        const name = linkEl ? String(linkEl.textContent || '').trim().slice(0, 80) : '';
        const href = linkEl ? String(linkEl.getAttribute('href') || '').trim() : '';
        const key = extractChannelKey(href, name);
        return { key, name };
    }

    function getCurrentChannelRule() {
        const meta = getChannelMeta();
        if (!meta.key || !settings.channelRules) return 'default';
        return normalizeChannelRule(settings.channelRules[meta.key]);
    }

    function setCurrentChannelRule(rule) {
        const meta = getChannelMeta();
        if (!meta.key) return;
        const normalized = normalizeChannelRule(rule);
        const nextRules = { ...(settings.channelRules || {}) };
        if (normalized === 'default') delete nextRules[meta.key];
        else nextRules[meta.key] = normalized;
        const cleaned = normalizeChannelRules(nextRules);
        saveSettings({ channelRules: cleaned });
        applyChannelRuleBehavior(normalized);
        updateUI();
    }

    function isSubtitlesEffectivelyVisible() {
        if (activeChannelRule === 'disable' && !channelRuleUserTouched.sub) return false;
        return Boolean(settings.subtitlesVisible);
    }

    function isVoiceDubEffectivelyEnabled() {
        if (!supportsVoiceDubbing) return false;
        if (activeChannelRule === 'disable' && !channelRuleUserTouched.dub) return false;
        if (activeChannelRule === 'auto-dub' && !channelRuleUserTouched.dub) return true;
        return Boolean(settings.voiceDubEnabled);
    }

    function isDualEffectivelyEnabled() {
        if (activeChannelRule === 'disable' && !channelRuleUserTouched.dual) return false;
        if (activeChannelRule === 'auto-dual' && !channelRuleUserTouched.dual) return true;
        return Boolean(settings.dualEnabled);
    }

    function applyChannelRuleBehavior(rule) {
        activeChannelRule = normalizeChannelRule(rule);
        channelRuleUserTouched = { sub: false, dub: false, dual: false };
        if (activeChannelRule === 'disable') {
            stopVoiceDubbing(cachedVideoEl && cachedVideoEl.isConnected ? cachedVideoEl : document.querySelector('video'));
        } else if (activeChannelRule === 'auto-dub' && supportsVoiceDubbing) {
            syncMseTapControl(false);
            syncBackgroundDubTimer();
            prepareDubEngine(false);
        } else if (activeChannelRule === 'auto-dual') {
            if (activeCues.length > 0 || lastSourceJson3 || lastRawJson3) {
                ensureSecondaryTrackLoaded();
            }
        }
        invalidateSubtitleRenderCache(true);
    }

    //----------------------------------------
    // VIDEO & TEXT STATE HELPERS
    //----------------------------------------
    function getCurrentVideoId() {
        const params = new URLSearchParams(window.location.search);
        const v = params.get('v');
        if (v) return v;
        const m = window.location.pathname.match(/\/(?:shorts|live|embed)\/([^/?]+)/);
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

    /**
     * Returns the concrete active language code: when "auto" is selected,
     * uses the detected video/caption track language once loaded, or browser UI language beforehand.
     */
    function getEffectivePrimaryLang(langOverride) {
        const code = langOverride !== undefined ? langOverride : settings.targetLang;
        if (!isAutoLanguageCode(code)) {
            return resolveLanguageCode(code, DEFAULT_PRIMARY_LANG);
        }
        if (loadedResolvedLang) return loadedResolvedLang;
        if (lastSourceLang) return resolveLanguageCode(lastSourceLang, DEFAULT_PRIMARY_LANG);
        return DEFAULT_PRIMARY_LANG;
    }

    function normalizeDualLang(raw, primaryCode) {
        const effectivePrimary = isAutoLanguageCode(primaryCode)
            ? getEffectivePrimaryLang(primaryCode)
            : resolveLanguageCode(primaryCode || DEFAULT_PRIMARY_LANG, DEFAULT_PRIMARY_LANG);
        const valid = Array.isArray(POPULAR_LANGUAGES) && POPULAR_LANGUAGES.some((l) => l.code === raw);
        if (!valid || isSameLangCode(raw, effectivePrimary)) return getDefaultSecondaryLang(effectivePrimary);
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

    function showText(elNode, content, fullSentence) {
        if (!elNode) return;
        const effectiveLang = getEffectivePrimaryLang();
        const profile = getLangProfile(effectiveLang);
        elNode.classList.remove('fys-is-dual');
        if (elNode.parentElement) elNode.parentElement.classList.remove('fys-dual-wide');
        elNode.dir = profile.dir;
        const useLookup = Boolean(settings.wordLookupEnabled && wordLookup && typeof wordLookup.renderClickableText === 'function' && !isStatusLock);
        const renderKey = `${useLookup ? 'wl' : 'txt'}:${effectiveLang}:${content}`;
        const hasForeignDom = Boolean(elNode.querySelector('.fys-karaoke-word, .fys-dual-stack'));
        if (hasForeignDom || elNode.dataset.fysRenderedKey !== renderKey || (!useLookup && elNode.firstElementChild !== null)) {
            if (useLookup) {
                wordLookup.renderClickableText(elNode, content, fullSentence || content, effectiveLang);
            } else {
                elNode.textContent = content;
            }
            elNode.dataset.fysRenderedKey = renderKey;
        }
        applySubtitleAppearance(elNode, true);
        elNode.style.visibility = 'visible';
        elNode.style.pointerEvents = 'auto';
        if (typeof settings.posX === 'number' && typeof settings.posY === 'number') {
            applyOverlayPosition(elNode.parentElement, cachedPlayerEl && cachedPlayerEl.isConnected ? cachedPlayerEl : document.querySelector('.html5-video-player'));
        }
    }

    function showTextEl(elNode, isDual = false) {
        if (!elNode) return;
        const profile = getLangProfile(getEffectivePrimaryLang());
        const dualFlag = Boolean(isDual);
        elNode.classList.toggle('fys-is-dual', dualFlag);
        if (elNode.parentElement) elNode.parentElement.classList.toggle('fys-dual-wide', dualFlag);
        elNode.dir = dualFlag ? 'ltr' : profile.dir;
        applySubtitleAppearance(elNode, true);
        elNode.style.visibility = 'visible';
        elNode.style.pointerEvents = 'auto';
        if (typeof settings.posX === 'number' && typeof settings.posY === 'number') {
            applyOverlayPosition(elNode.parentElement, cachedPlayerEl && cachedPlayerEl.isConnected ? cachedPlayerEl : document.querySelector('.html5-video-player'));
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
        elNode.dataset.fysRenderedKey = '';
    }

    function clearStatusBanner() {
        if (statusTimer) {
            clearTimeout(statusTimer);
            statusTimer = null;
        }
        isStatusLock = false;
        isAdStatusBanner = false;
        invalidateSubtitleRenderCache(true);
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
        activeGenerateRunToken++;
        activeAiRunToken++;
        activeDualRunToken++;
        isGenerating = false;
        currentVideoId = newVid || '';
        loadedVideoId = '';
        cachedPlayerResponseMeta = null;
        lastVideoActivatedAt = Date.now();
        if (statusTimer) {
            clearTimeout(statusTimer);
            statusTimer = null;
        }
        if (channelRuleApplyTimer) {
            clearTimeout(channelRuleApplyTimer);
            channelRuleApplyTimer = null;
        }
        clearNoCaptionsVisualAlert();
        hideMiniControlNotice();
        stopVoiceDubbing(document.querySelector('video'));
        dubPrefetchedKeys.clear();
        cachedDubSourceCues = null;
        cachedDubUnitsProfileKey = '';
        cachedDubUnits = [];
        lastSpokenUnitText = '';
        autoDetectedVoiceId = '';
        autoProbeCueIdx = -1;
        autoProbeStartMs = 0;
        if (speakerTracker) speakerTracker.reset(settings.dubVoice, getConfiguredVoiceOrders(), settings.dubGenderMode);
        resetLookaheadSpeakerState(true);
        cleanupDetachedVocalDuckers();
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
        activeSpeakerRoster = '';
        activeChannelRule = 'default';
        channelRuleUserTouched = { sub: false, dub: false, dual: false };
        invalidateSubtitleRenderCache(false);
        if (wordLookup) wordLookup.close(false);
        if (transcriptPanel) transcriptPanel.setCues([], []);
        if (newVid) {
            const ruleTargetVid = newVid;
            channelRuleApplyTimer = setTimeout(() => {
                channelRuleApplyTimer = null;
                if (getCurrentVideoId() !== ruleTargetVid) return;
                const rule = getCurrentChannelRule();
                if (rule !== 'default') applyChannelRuleBehavior(rule);
            }, 350);
        }
        loadedLang = '';
        loadedResolvedLang = '';
        loadedDualLang = '';
        lastTimedTextUrl = '';
        lastTimedTextVideoId = '';
        isStatusLock = false;
        isAdStatusBanner = false;
        const textEl = document.getElementById('fysText');
        if (textEl) {
            textEl.textContent = '';
            hideText(textEl);
        }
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

        const groupChildren = [mainBtn, menuBtn];
        if (supportsVoiceDubbing) {
            const dubPillBtn = el('button', { id: 'fysDubBtn', type: 'button' }, [
                el('span', { className: 'fys-dub-dot' }),
                buildDubSpeakerSvg(),
                el('span', { id: 'fysDubBtnLabel', textContent: 'Dublaj' })
            ]);
            dubPillBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                toggleDubCard();
            });
            groupChildren.push(dubPillBtn);
        }

        const group = el('div', { id: 'fysGroup' }, groupChildren);
        cachedGroupEl = group;

        const ytSubBtn = rightControls.querySelector('.ytp-subtitles-button');
        if (ytSubBtn && ytSubBtn.parentNode) {
            ytSubBtn.parentNode.insertBefore(group, ytSubBtn);
        } else {
            const leftSub = rightControls.querySelector('.ytp-right-controls-left');
            if (leftSub) leftSub.insertBefore(group, leftSub.firstChild);
            else rightControls.insertBefore(group, rightControls.firstChild);
        }

        createControlCard();
        if (supportsVoiceDubbing) createDubCard();
        updateUI();
    }

    function buildDubSpeakerSvg() {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '2.3');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        const p1 = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
        p1.setAttribute('points', '11 5 6 9 2 9 2 15 6 15 11 19 11 5');
        const p2 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        p2.setAttribute('d', 'M15.54 8.46a5 5 0 0 1 0 7.07');
        const p3 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        p3.setAttribute('d', 'M19.07 4.93a10 10 0 0 1 0 14.14');
        svg.appendChild(p1);
        svg.appendChild(p2);
        svg.appendChild(p3);
        return svg;
    }

    function buildFavRankSvg() {
        return svgEl('svg', { width: '13', height: '13', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, [
            svgEl('line', { x1: '9', y1: '6', x2: '20', y2: '6' }),
            svgEl('line', { x1: '9', y1: '12', x2: '20', y2: '12' }),
            svgEl('line', { x1: '9', y1: '18', x2: '20', y2: '18' }),
            svgEl('circle', { cx: '4.5', cy: '6', r: '1.2', fill: 'currentColor', stroke: 'none' }),
            svgEl('circle', { cx: '4.5', cy: '12', r: '1.2', fill: 'currentColor', stroke: 'none' }),
            svgEl('circle', { cx: '4.5', cy: '18', r: '1.2', fill: 'currentColor', stroke: 'none' })
        ]);
    }

    function buildAccordionChevronSvg() {
        return svgEl('svg', { width: '11', height: '11', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, [
            svgEl('polyline', { points: '6 9 12 15 18 9' })
        ]);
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

        // Compact in-player subtitle language selector (all 18 languages + original)
        const langSelect = el('select', { id: 'fysLangSelect', className: 'fys-lang-select' });
        langSelect.addEventListener('change', () => setTargetLangFromPlayer(langSelect.value));
        langSelect.addEventListener('keydown', (e) => e.stopPropagation());
        langSelect.addEventListener('click', (e) => e.stopPropagation());

        const langSection = el('div', { className: 'fys-section' }, [
            el('div', { className: 'fys-lang-row' }, [
                el('span', { id: 'fysLabelLang', className: 'fys-section-label' }),
                langSelect
            ])
        ]);

        // Style segmented switcher (KARAOKE | NORMAL)
        const modeKaraokeBtn = el('button', { id: 'fysModeKaraokeBtn', className: 'fys-seg-btn', type: 'button' });
        const modePlainBtn = el('button', { id: 'fysModePlainBtn', className: 'fys-seg-btn', type: 'button' });

        modeKaraokeBtn.addEventListener('click', () => setSubtitleMode('karaoke'));
        modePlainBtn.addEventListener('click', () => setSubtitleMode('plain'));

        const styleSection = el('div', { className: 'fys-section fys-compact-col' }, [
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

        const sizeSection = el('div', { className: 'fys-section fys-compact-col fys-size-col' }, [
            el('div', { className: 'fys-section-label' }, [
                el('span', { id: 'fysLabelSize' })
            ]),
            el('div', { className: 'fys-stepper' }, [minusBtn, fontValEl, plusBtn, resetBtn])
        ]);

        const styleSizeRow = el('div', { className: 'fys-compact-row' }, [
            styleSection,
            sizeSection
        ]);

        // Clear switch in-player to keep the video's original language (disables translation)
        const origLangToggleBtn = el('button', {
            id: 'fysOriginalLangToggle',
            className: 'fys-toggle-row fys-orig-toggle',
            type: 'button',
            role: 'switch',
            'aria-checked': String(isAutoLanguageCode(settings.targetLang))
        }, [
            el('span', { className: 'fys-toggle-copy' }, [
                el('span', { id: 'fysOrigLangLabel', className: 'fys-toggle-title' }),
                el('span', { id: 'fysOrigLangHint', className: 'fys-toggle-example fys-orig-hint' })
            ]),
            el('span', { className: 'fys-switch-track' }, [
                el('span', { className: 'fys-switch-thumb' })
            ])
        ]);
        origLangToggleBtn.addEventListener('click', handleOriginalLangToggle);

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

        // Optional toggle for adding "..." on split/unfinished subtitle sentences (display-only, never sent to TTS)
        const ellipsisBtn = el('button', {
            id: 'fysEllipsisToggle',
            className: 'fys-toggle-row',
            type: 'button',
            role: 'switch',
            'aria-checked': String(Boolean(settings.continuationEllipsis))
        }, [
            el('span', { className: 'fys-toggle-copy' }, [
                el('span', { id: 'fysEllipsisLabel', className: 'fys-toggle-title' }),
                el('span', { id: 'fysEllipsisExample', className: 'fys-toggle-example' })
            ]),
            el('span', { className: 'fys-switch-track' }, [
                el('span', { className: 'fys-switch-thumb' })
            ])
        ]);
        ellipsisBtn.addEventListener('click', () => setContinuationEllipsis(!settings.continuationEllipsis));

        const wordLookupBtn = el('button', {
            id: 'fysWordLookupToggle',
            className: 'fys-toggle-row',
            type: 'button',
            role: 'switch',
            'aria-checked': String(Boolean(settings.wordLookupEnabled))
        }, [
            el('span', { className: 'fys-toggle-copy' }, [
                el('span', { id: 'fysWordLookupLabel', className: 'fys-toggle-title' }),
                el('span', { id: 'fysWordLookupHint', className: 'fys-toggle-example' })
            ]),
            el('span', { className: 'fys-switch-track' }, [
                el('span', { className: 'fys-switch-thumb' })
            ])
        ]);
        wordLookupBtn.addEventListener('click', () => setWordLookupEnabled(!settings.wordLookupEnabled));

        const perfModeBtn = el('button', {
            id: 'fysPerfModeToggle',
            className: 'fys-toggle-row',
            type: 'button',
            role: 'switch',
            'aria-checked': String(Boolean(settings.dubPerformanceMode))
        }, [
            el('span', { className: 'fys-toggle-copy' }, [
                el('span', { id: 'fysPerfModeLabel', className: 'fys-toggle-title' }),
                el('span', { id: 'fysPerfModeHint', className: 'fys-toggle-example' })
            ]),
            el('span', { className: 'fys-switch-track' }, [
                el('span', { className: 'fys-switch-thumb' })
            ])
        ]);
        perfModeBtn.addEventListener('click', () => setPerformanceMode(!settings.dubPerformanceMode));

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
            origLangToggleBtn,
            el('div', { className: 'fys-hairline' }),
            dualToggleBtn,
            el('div', { className: 'fys-hairline' }),
            soundTagsBtn,
            el('div', { className: 'fys-hairline' }),
            ellipsisBtn,
            el('div', { className: 'fys-hairline' }),
            wordLookupBtn,
            el('div', { className: 'fys-hairline' }),
            perfModeBtn,
            el('div', { className: 'fys-hairline' }),
            aiToggleBtn
        ]);

        // Compact per-channel rule selector
        const channelRuleSelect = el('select', { id: 'fysChannelRuleSelect', className: 'fys-lang-select' });
        channelRuleSelect.addEventListener('change', (e) => {
            e.stopPropagation();
            setCurrentChannelRule(channelRuleSelect.value);
        });
        channelRuleSelect.addEventListener('click', (e) => e.stopPropagation());
        const channelRuleSection = el('div', { id: 'fysChannelRuleSection', className: 'fys-section fys-inline-select-row' }, [
            el('div', { id: 'fysChannelRuleLabel', className: 'fys-label' }),
            channelRuleSelect
        ]);

        // Compact footer buttons (Generate when empty; Transcript + .SRT when loaded)
        const genBtn = el('button', { id: 'fysGenBtn', className: 'fys-primary-btn', type: 'button' });
        genBtn.addEventListener('click', () => {
            toggleCard();
            generateNativeSubtitles(true);
        });

        const transcriptBtn = el('button', { id: 'fysTranscriptBtn', className: 'fys-dl-btn fys-tr-toggle-btn', type: 'button' }, [
            el('span', { id: 'fysTranscriptLabel', textContent: 'Transcript' })
        ]);
        transcriptBtn.addEventListener('click', () => {
            toggleTranscriptPanel();
        });

        const exportSrtBtn = el('button', { id: 'fysExportSrtBtn', className: 'fys-dl-btn', type: 'button' }, [
            buildDownloadSvg(),
            el('span', { id: 'fysExportSrtLabel', textContent: 'SRT' })
        ]);
        exportSrtBtn.addEventListener('click', downloadCurrentSRT);

        const footer = el('div', { className: 'fys-footer' }, [genBtn, transcriptBtn, exportSrtBtn]);

        const cardBody = el('div', { className: 'fys-card-body' }, [
            langSection,
            styleSizeRow,
            el('div', { className: 'fys-hairline' }),
            filterSection,
            el('div', { className: 'fys-hairline' }),
            channelRuleSection,
            footer
        ]);

        const card = el('div', { id: 'fysCard', style: { display: 'none' } }, [
            header,
            cardBody
        ]);

        player.appendChild(card);
    }

    function createDubCard() {
        if (!supportsVoiceDubbing || document.getElementById('fysDubCard')) return;
        const player = document.querySelector('.html5-video-player') || document.body;
        if (!player) return;

        const closeBtn = el('button', { id: 'fysDubCardClose', className: 'fys-close-btn', type: 'button', textContent: '✕' });
        closeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            toggleDubCard(false);
        });

        const header = el('div', { className: 'fys-card-header' }, [
            el('div', { className: 'fys-card-title-wrap' }, [
                el('span', { className: 'fys-logo-badge' }, [buildDubSpeakerSvg()]),
                el('span', { id: 'fysDubCardTitle', className: 'fys-card-title', textContent: 'Sesli Dublaj (TR)' })
            ]),
            el('div', { className: 'fys-header-actions' }, [
                el('span', { id: 'fysDubCardStatusPill', className: 'fys-status-pill' }),
                closeBtn
            ])
        ]);

        const voiceDubBtn = el('button', {
            id: 'fysVoiceDubToggle',
            className: 'fys-toggle-row fys-dub-toggle',
            type: 'button',
            role: 'switch',
            'aria-checked': String(Boolean(settings.voiceDubEnabled))
        }, [
            el('span', { className: 'fys-toggle-copy' }, [
                el('span', { id: 'fysVoiceDubLabel', className: 'fys-toggle-title' }),
                el('span', { id: 'fysVoiceDubHint', className: 'fys-toggle-example fys-dub-hint' })
            ]),
            el('span', { className: 'fys-switch-track' }, [
                el('span', { className: 'fys-switch-thumb' })
            ])
        ]);
        voiceDubBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            handleVoiceDubToggle();
        });

        const curVoiceId = normalizeDubVoiceId(settings.dubVoice);
        function buildInPlayerVoiceBtn(voiceEntry, spanClass) {
            const btn = el('button', {
                id: `fysDubVoice${voiceEntry.id.toUpperCase()}`,
                className: `fys-dub-voice-pill ${spanClass}${curVoiceId === voiceEntry.id ? ' active' : ''}`,
                type: 'button',
                'data-dub-voice': voiceEntry.id,
                textContent: voiceEntry.name,
                'aria-pressed': String(curVoiceId === voiceEntry.id)
            });
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (favRankMode) {
                    handleInPlayerFavVoicePick(voiceEntry.id);
                } else {
                    handleInPlayerDubVoiceSelect(voiceEntry.id);
                }
            });
            return btn;
        }
        const maleVoiceBtns = [
            buildInPlayerVoiceBtn(DUB_VOICES.m1, 'span-2'),
            buildInPlayerVoiceBtn(DUB_VOICES.m2, 'span-2'),
            buildInPlayerVoiceBtn(DUB_VOICES.m3, 'span-2'),
            buildInPlayerVoiceBtn(DUB_VOICES.m4, 'span-3'),
            buildInPlayerVoiceBtn(DUB_VOICES.m5, 'span-3')
        ];
        const femaleVoiceBtns = [
            buildInPlayerVoiceBtn(DUB_VOICES.f1, 'span-2'),
            buildInPlayerVoiceBtn(DUB_VOICES.f2, 'span-2'),
            buildInPlayerVoiceBtn(DUB_VOICES.f3, 'span-2'),
            buildInPlayerVoiceBtn(DUB_VOICES.f4, 'span-3'),
            buildInPlayerVoiceBtn(DUB_VOICES.f5, 'span-3')
        ];

        const dubAutoToggleBtn = el('button', {
            id: 'fysDubAutoToggle',
            className: 'fys-dub-auto-row',
            type: 'button',
            role: 'switch',
            'aria-checked': 'false'
        }, [
            el('span', { id: 'fysDubAutoLabel', className: 'fys-dub-auto-title' }),
            el('span', { className: 'fys-switch-track', 'aria-hidden': 'true' }, [
                el('span', { className: 'fys-switch-thumb' })
            ])
        ]);
        dubAutoToggleBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            handleAutoVoiceToggle();
        });

        function buildGenderModeBtn(id, mode) {
            const btn = el('button', {
                id,
                className: 'fys-dub-mode-btn',
                type: 'button',
                'data-dub-gender-mode': mode
            });
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                handleInPlayerGenderModeSelect(mode);
            });
            return btn;
        }
        const dubSpeakerCard = el('div', { id: 'fysDubSpeakerCard', className: 'fys-dub-speaker-card' }, [
            dubAutoToggleBtn,
            el('div', { id: 'fysDubGenderBar', className: 'fys-dub-mode-bar', role: 'group' }, [
                buildGenderModeBtn('fysDubModeMale', 'male'),
                buildGenderModeBtn('fysDubModeFemale', 'female'),
                buildGenderModeBtn('fysDubModeAuto', 'auto')
            ])
        ]);

        const dubFavBtn = el('button', {
            id: 'fysDubFavBtn',
            className: 'fys-dub-fav-btn',
            type: 'button',
            'aria-pressed': 'false'
        }, [
            buildFavRankSvg(),
            el('span', { id: 'fysDubFavBtnLabel', textContent: 'Favori seslendirmenler' })
        ]);
        dubFavBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            toggleInPlayerFavRankMode();
        });

        const dubFavSaveBtn = el('button', {
            id: 'fysDubFavSaveBtn',
            className: 'fys-dub-fav-save',
            type: 'button'
        });
        dubFavSaveBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            commitInPlayerFavRankMode();
        });

        const dubFavResetBtn = el('button', {
            id: 'fysDubFavResetBtn',
            className: 'fys-dub-fav-sec',
            type: 'button',
            textContent: '↺'
        });
        dubFavResetBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            favDraftMale = [];
            favDraftFemale = [];
            favFirstGender = null;
            updateUI();
        });

        const dubFavCancelBtn = el('button', {
            id: 'fysDubFavCancelBtn',
            className: 'fys-dub-fav-sec',
            type: 'button'
        });
        dubFavCancelBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            cancelInPlayerFavRankMode();
        });

        const dubFavActions = el('div', { id: 'fysDubFavActions', className: 'fys-dub-fav-actions' }, [
            dubFavSaveBtn,
            dubFavResetBtn,
            dubFavCancelBtn
        ]);
        dubFavActions.hidden = true;

        const dubFavBanner = el('div', { id: 'fysDubFavBanner', className: 'fys-dub-fav-banner' });
        dubFavBanner.hidden = true;

        const dubVoicesToggleBtn = el('button', {
            id: 'fysDubVoicesToggle',
            className: 'fys-dub-voices-toggle',
            type: 'button',
            'aria-expanded': 'false',
            'aria-controls': 'fysDubVoicesDrawer'
        }, [
            el('span', { id: 'fysDubVoicesTitle', className: 'fys-dub-voices-title', textContent: 'Seslendirmenler' }),
            el('span', { className: 'fys-dub-voices-right' }, [
                el('span', { id: 'fysDubVoicesActive', className: 'fys-dub-voices-active', textContent: 'Alex' }),
                el('span', { className: 'fys-dub-voices-caret' }, [buildAccordionChevronSvg()])
            ])
        ]);
        dubVoicesToggleBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            dubVoicesDrawerOpen = !dubVoicesDrawerOpen;
            if (!dubVoicesDrawerOpen && favRankMode) cancelInPlayerFavRankMode(false);
            updateUI();
        });

        const dubVoicesDrawer = el('div', { id: 'fysDubVoicesDrawer', className: 'fys-dub-voices-drawer' }, [
            dubFavBtn,
            dubFavBanner,
            el('div', { id: 'fysDubVoiceGrid', className: 'fys-dub-voice-grid' }, [
                el('div', { id: 'fysDubMaleRow', className: 'fys-dub-voice-row' }, [
                    el('div', { className: 'fys-dub-row-head' }, [
                        el('span', { id: 'fysDubMaleLabel', className: 'fys-dub-gender-tag' }),
                        el('span', { id: 'fysDubMaleStepTag', className: 'fys-dub-step-tag' })
                    ]),
                    el('div', { className: 'fys-dub-voice-tray', role: 'group' }, maleVoiceBtns)
                ]),
                el('div', { id: 'fysDubFemaleRow', className: 'fys-dub-voice-row' }, [
                    el('div', { className: 'fys-dub-row-head' }, [
                        el('span', { id: 'fysDubFemaleLabel', className: 'fys-dub-gender-tag' }),
                        el('span', { id: 'fysDubFemaleStepTag', className: 'fys-dub-step-tag' })
                    ]),
                    el('div', { className: 'fys-dub-voice-tray', role: 'group' }, femaleVoiceBtns)
                ])
            ]),
            dubFavActions
        ]);
        dubVoicesDrawer.hidden = true;

        const dubVoicesCard = el('div', { id: 'fysDubVoicesCard', className: 'fys-dub-voices-card' }, [
            dubVoicesToggleBtn,
            dubVoicesDrawer
        ]);

        const dubHideSubsBtn = el('button', {
            id: 'fysDubHideSubsToggle',
            className: 'fys-dub-hide-subs',
            type: 'button',
            role: 'switch',
            'aria-checked': String(Boolean(settings.dubHideSubtitles))
        }, [
            el('span', { id: 'fysDubHideSubsLabel', className: 'fys-dub-hide-subs-title' }),
            el('span', { className: 'fys-switch-track', 'aria-hidden': 'true' }, [
                el('span', { className: 'fys-switch-thumb' })
            ])
        ]);
        dubHideSubsBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            handleDubHideSubsToggle();
        });

        const dubVocalRemovalBtn = el('button', {
            id: 'fysDubVocalRemovalToggle',
            className: 'fys-dub-hide-subs',
            type: 'button',
            role: 'switch',
            'aria-checked': String(Boolean(settings.dubVocalRemoval))
        }, [
            el('span', { className: 'fys-dub-vocal-left' }, [
                el('span', { className: 'fys-dub-vocal-head' }, [
                    el('span', { id: 'fysDubVocalRemovalLabel', className: 'fys-dub-hide-subs-title', textContent: 'AI Vokal Silme' }),
                    el('span', { id: 'fysDubVocalRemovalTag', className: 'fys-dub-exp-pill', textContent: 'DENEYSEL' })
                ]),
                el('span', { id: 'fysDubVocalRemovalHint', className: 'fys-dub-vocal-hint', textContent: 'MDX-Net · WebGPU' })
            ]),
            el('span', { className: 'fys-switch-track', 'aria-hidden': 'true' }, [
                el('span', { className: 'fys-switch-thumb' })
            ])
        ]);
        dubVocalRemovalBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            handleDubVocalRemovalToggle();
        });

        const dubVolumeRow = el('div', {
            id: 'fysDubVolumeRow',
            className: `fys-dub-vol-row${settings.voiceDubEnabled ? '' : ' is-standby'}`,
            style: { display: (supportsVoiceDubbing && settings.voiceDubEnabled) ? 'flex' : 'none' }
        }, [
            dubSpeakerCard,
            dubVoicesCard,
            dubHideSubsBtn,
            dubVocalRemovalBtn,
            el('div', { className: 'fys-dub-sliders-grid' }, [
                el('div', { className: 'fys-dub-vol-box' }, [
                    el('div', { className: 'fys-dub-vol-head' }, [
                        el('span', { id: 'fysDubVolumeLabel', className: 'fys-dub-vol-label' }),
                        el('span', { id: 'fysDubVolumeVal', className: 'fys-dub-vol-val', textContent: `${normalizeDubVolume(settings.dubVolume)}%` })
                    ]),
                    el('input', {
                        id: 'fysDubVolumeSlider',
                        className: 'fys-dub-vol-slider',
                        type: 'range',
                        min: '50',
                        max: '200',
                        step: '5',
                        value: String(normalizeDubVolume(settings.dubVolume))
                    })
                ]),
                el('div', { className: 'fys-dub-vol-box' }, [
                    el('div', { className: 'fys-dub-vol-head' }, [
                        el('span', { id: 'fysDubDuckLabel', className: 'fys-dub-vol-label' }),
                        el('span', { id: 'fysDubDuckVal', className: 'fys-dub-vol-val', textContent: `${normalizeDuckLevel(settings.dubDuckLevel)}%` })
                    ]),
                    el('input', {
                        id: 'fysDubDuckSlider',
                        className: 'fys-dub-vol-slider',
                        type: 'range',
                        min: '0',
                        max: '50',
                        step: '5',
                        value: String(normalizeDuckLevel(settings.dubDuckLevel))
                    })
                ])
            ])
        ]);
        dubVolumeRow.hidden = !supportsVoiceDubbing || !settings.voiceDubEnabled;
        const dubVolSliderEl = dubVolumeRow.querySelector('#fysDubVolumeSlider');
        const dubDuckSliderEl = dubVolumeRow.querySelector('#fysDubDuckSlider');
        dubVolumeRow.addEventListener('click', (e) => e.stopPropagation());
        dubVolSliderEl.addEventListener('input', (e) => {
            e.stopPropagation();
            handleInPlayerDubVolumeInput(e.target.value, false);
        });
        dubVolSliderEl.addEventListener('change', (e) => {
            e.stopPropagation();
            handleInPlayerDubVolumeInput(e.target.value, true);
        });
        dubVolSliderEl.addEventListener('keydown', (e) => e.stopPropagation());
        dubDuckSliderEl.addEventListener('input', (e) => {
            e.stopPropagation();
            const val = normalizeDuckLevel(e.target.value);
            settings.dubDuckLevel = val;
            const valEl = document.getElementById('fysDubDuckVal');
            if (valEl) valEl.textContent = `${val}%`;
        });
        dubDuckSliderEl.addEventListener('change', (e) => {
            e.stopPropagation();
            const val = normalizeDuckLevel(e.target.value);
            saveSettings({ dubDuckLevel: val });
        });
        dubDuckSliderEl.addEventListener('keydown', (e) => e.stopPropagation());

        const dubCardBody = el('div', { className: 'fys-card-body' }, [
            el('div', { className: 'fys-section fys-toggle-stack' }, [
                voiceDubBtn,
                dubVolumeRow
            ])
        ]);

        const dubCard = el('div', { id: 'fysDubCard', style: { display: 'none' } }, [
            header,
            dubCardBody
        ]);
        dubCard.addEventListener('click', (e) => e.stopPropagation());

        player.appendChild(dubCard);
    }

    function toggleCard() {
        const card = document.getElementById('fysCard');
        const dubCard = document.getElementById('fysDubCard');
        if (!card) return;
        const isOpening = card.style.display === 'none' || card.style.display === '';
        if (isOpening && dubCard) {
            dubCard.style.display = 'none';
            if (favRankMode) cancelInPlayerFavRankMode(false);
        }
        card.style.display = isOpening ? 'block' : 'none';
        if (isOpening) updateUI();
    }

    function toggleDubCard(forceState) {
        const dubCard = document.getElementById('fysDubCard');
        const subCard = document.getElementById('fysCard');
        if (!dubCard) return;
        const curOpen = dubCard.style.display === 'block';
        const isOpening = typeof forceState === 'boolean' ? forceState : !curOpen;
        if (isOpening && subCard) subCard.style.display = 'none';
        if (!isOpening && favRankMode) cancelInPlayerFavRankMode(false);
        dubCard.style.display = isOpening ? 'block' : 'none';
        updateUI();
    }

    function updateUI() {
        const ui = getBrowserUiStrings();
        const hasSubs = activeCues.length > 0;
        const isAuto = isAutoLanguageCode(settings.targetLang);
        const effectivePrimary = getEffectivePrimaryLang();
        const langMeta = (isAuto && hasSubs && loadedResolvedLang)
            ? getLanguageMeta(loadedResolvedLang)
            : getLanguageMeta(settings.targetLang);
        const autoMeta = getLanguageMeta('auto');
        const secMeta = getLanguageMeta(normalizeDualLang(settings.dualLang, effectivePrimary));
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
        if (menuBtn) {
            menuBtn.title = (isAuto && hasSubs && loadedResolvedLang)
                ? `${ui.tipMenu} (${autoMeta.name}: ${langMeta.name})`
                : ui.tipMenu;
        }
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

        const labelLang = document.getElementById('fysLabelLang');
        if (labelLang) labelLang.textContent = ui.nativeLangTitle;

        const langSelect = document.getElementById('fysLangSelect');
        if (langSelect) {
            if (langSelect.options.length === 0) {
                for (const item of POPULAR_LANGUAGES) {
                    const opt = document.createElement('option');
                    opt.value = item.code;
                    opt.textContent = `${item.short} · ${item.name}`;
                    langSelect.appendChild(opt);
                }
                const autoOpt = document.createElement('option');
                autoOpt.value = 'auto';
                autoOpt.id = 'fysLangAutoOpt';
                langSelect.appendChild(autoOpt);
            }
            const autoOptEl = document.getElementById('fysLangAutoOpt');
            if (autoOptEl) autoOptEl.textContent = `AUTO · ${ui.keepOriginalTitle || 'Orijinal'}`;
            const curCode = isAuto ? 'auto' : String(settings.targetLang || DEFAULT_PRIMARY_LANG);
            if (!Array.from(langSelect.options).some((o) => o.value === curCode)) {
                const customOpt = document.createElement('option');
                customOpt.value = curCode;
                customOpt.textContent = `${langMeta.short} · ${langMeta.name}`;
                langSelect.insertBefore(customOpt, autoOptEl || null);
            }
            if (langSelect.value !== curCode) langSelect.value = curCode;
            langSelect.title = ui.nativeLangTitle;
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

        const origBtn = document.getElementById('fysOriginalLangToggle');
        const origLabel = document.getElementById('fysOrigLangLabel');
        const origHint = document.getElementById('fysOrigLangHint');
        const origHintText = isAuto
            ? ((hasSubs && loadedResolvedLang)
                ? (ui.keepOriginalHintOn || 'Translation off ({lang})').replace('{lang}', langMeta.short)
                : ui.keepOriginalHintOnIdle)
            : ui.keepOriginalHintOff;
        if (origBtn) {
            origBtn.classList.toggle('active', isAuto);
            origBtn.setAttribute('aria-checked', String(isAuto));
            origBtn.title = `${ui.keepOriginalTitle}: ${origHintText}`;
        }
        if (origLabel) origLabel.textContent = ui.keepOriginalTitle;
        if (origHint) origHint.textContent = origHintText;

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

        const ellipsisBtn = document.getElementById('fysEllipsisToggle');
        const ellipsisLabel = document.getElementById('fysEllipsisLabel');
        const ellipsisEx = document.getElementById('fysEllipsisExample');
        if (ellipsisBtn) {
            const isEllipsisOn = Boolean(settings.continuationEllipsis);
            ellipsisBtn.classList.toggle('active', isEllipsisOn);
            ellipsisBtn.setAttribute('aria-checked', String(isEllipsisOn));
            ellipsisBtn.title = `${ui.continuationEllipsisTitle}: ${ui.continuationEllipsisExample}`;
        }
        if (ellipsisLabel) ellipsisLabel.textContent = ui.continuationEllipsisTitle;
        if (ellipsisEx) ellipsisEx.textContent = ui.continuationEllipsisExample;

        const wordLookupBtn = document.getElementById('fysWordLookupToggle');
        const wordLookupLabel = document.getElementById('fysWordLookupLabel');
        const wordLookupHint = document.getElementById('fysWordLookupHint');
        if (wordLookupBtn) {
            const isWlOn = Boolean(settings.wordLookupEnabled);
            wordLookupBtn.classList.toggle('active', isWlOn);
            wordLookupBtn.setAttribute('aria-checked', String(isWlOn));
            wordLookupBtn.title = `${ui.wordLookupTitle}: ${ui.wordLookupHint}`;
        }
        if (wordLookupLabel) wordLookupLabel.textContent = ui.wordLookupTitle;
        if (wordLookupHint) wordLookupHint.textContent = ui.wordLookupHint;

        const perfModeBtn = document.getElementById('fysPerfModeToggle');
        const perfModeLabel = document.getElementById('fysPerfModeLabel');
        const perfModeHint = document.getElementById('fysPerfModeHint');
        if (perfModeBtn) {
            const isPerfOn = Boolean(settings.dubPerformanceMode);
            perfModeBtn.classList.toggle('active', isPerfOn);
            perfModeBtn.setAttribute('aria-checked', String(isPerfOn));
            perfModeBtn.title = `${ui.performanceModeTitle}: ${ui.performanceModeHint}`;
        }
        if (perfModeLabel) perfModeLabel.textContent = ui.performanceModeTitle;
        if (perfModeHint) perfModeHint.textContent = ui.performanceModeHint;

        const aiBtn = document.getElementById('fysAiToggle');
        const aiLabel = document.getElementById('fysAiLabel');
        const aiOptional = document.getElementById('fysAiOptional');
        const aiHint = document.getElementById('fysAiHint');
        const hasAiKey = Boolean(settings.geminiApiKey && settings.geminiApiKey.trim());
        const aiActive = Boolean(!isAuto && settings.aiTranslateEnabled && hasAiKey);
        if (aiBtn) {
            aiBtn.disabled = isAuto;
            if (isAuto) {
                aiBtn.setAttribute('aria-disabled', 'true');
            } else {
                aiBtn.removeAttribute('aria-disabled');
            }
            aiBtn.classList.toggle('is-disabled', isAuto);
            aiBtn.classList.toggle('active', aiActive);
            aiBtn.classList.toggle('no-key', !isAuto && !hasAiKey);
            aiBtn.setAttribute('aria-checked', String(aiActive));
            aiBtn.title = isAuto
                ? ui.aiDisabledByOrigHint
                : (!hasAiKey ? ui.aiHintNeedKey : ui.aiTitle);
        }
        if (aiLabel) aiLabel.textContent = ui.aiTitle;
        if (aiOptional) aiOptional.textContent = ui.aiOptionalTag;
        if (aiHint) {
            if (isAuto) aiHint.textContent = ui.aiDisabledByOrigHint;
            else if (!hasAiKey) aiHint.textContent = ui.aiGetFreeCta;
            else if (aiActive) aiHint.textContent = ui.aiHintActive;
            else aiHint.textContent = ui.aiHintYoutube;
        }

        const dubPillBtn = document.getElementById('fysDubBtn');
        const dubPillLabel = document.getElementById('fysDubBtnLabel');
        const dubCardEl = document.getElementById('fysDubCard');
        const dubCardTitle = document.getElementById('fysDubCardTitle');
        const dubCardStatusPill = document.getElementById('fysDubCardStatusPill');
        const dubBtn = document.getElementById('fysVoiceDubToggle');
        const dubLabel = document.getElementById('fysVoiceDubLabel');
        const dubHint = document.getElementById('fysVoiceDubHint');
        const dubVolRow = document.getElementById('fysDubVolumeRow');
        const dubMaleLabel = document.getElementById('fysDubMaleLabel');
        const dubFemaleLabel = document.getElementById('fysDubFemaleLabel');
        const dubVolLabel = document.getElementById('fysDubVolumeLabel');
        const dubVolVal = document.getElementById('fysDubVolumeVal');
        const dubVolSlider = document.getElementById('fysDubVolumeSlider');
        const dubAutoBtn = document.getElementById('fysDubAutoToggle');
        const dubAutoLabel = document.getElementById('fysDubAutoLabel');
        const dubSpeakerCard = document.getElementById('fysDubSpeakerCard');
        const dubVoicesCard = document.getElementById('fysDubVoicesCard');
        const dubVoicesToggle = document.getElementById('fysDubVoicesToggle');
        const dubVoicesTitle = document.getElementById('fysDubVoicesTitle');
        const dubVoicesActive = document.getElementById('fysDubVoicesActive');
        const dubVoicesDrawer = document.getElementById('fysDubVoicesDrawer');
        const isDubOn = Boolean(settings.voiceDubEnabled);
        const isDubOpen = Boolean(dubCardEl && dubCardEl.style.display === 'block');

        if (dubPillBtn) {
            dubPillBtn.style.display = supportsVoiceDubbing ? 'inline-flex' : 'none';
            dubPillBtn.classList.toggle('active', isDubOn && !dubEnginePreparing);
            dubPillBtn.classList.toggle('loading', isDubOn && dubEnginePreparing);
            dubPillBtn.classList.toggle('open', isDubOpen);
            dubPillBtn.setAttribute('aria-expanded', String(isDubOpen));
            dubPillBtn.title = ui.dubCardTitle || 'Dublaj';
        }
        if (dubPillLabel) dubPillLabel.textContent = ui.dubBtnLabel || 'Dublaj';
        if (dubCardTitle) dubCardTitle.textContent = ui.dubCardTitle || 'Dublaj';
        if (dubCardStatusPill) {
            if (isDubOn && dubEnginePreparing) {
                dubCardStatusPill.textContent = '...';
                dubCardStatusPill.classList.remove('loaded');
                dubCardStatusPill.classList.add('ai');
            } else if (isDubOn) {
                dubCardStatusPill.textContent = ui.activeChip || 'Aktif';
                dubCardStatusPill.classList.add('loaded');
                dubCardStatusPill.classList.remove('ai');
            } else {
                dubCardStatusPill.textContent = ui.dubStatusOff || ui.aiBadgeOff || 'Kapalı';
                dubCardStatusPill.classList.remove('loaded');
                dubCardStatusPill.classList.remove('ai');
            }
        }

        if (dubBtn) {
            const isAutoVoice = Boolean(settings.dubAutoVoice);
            const genderMode = normalizeDubGenderMode(settings.dubGenderMode);
            settings.dubGenderMode = genderMode;
            settings.dubVoice = normalizeDubVoiceId(settings.dubVoice);
            settings.dubMaleOrder = normalizeDubVoiceOrder(settings.dubMaleOrder, 'male');
            settings.dubFemaleOrder = normalizeDubVoiceOrder(settings.dubFemaleOrder, 'female');
            const defaultAutoVoice = genderMode === 'female'
                ? settings.dubFemaleOrder[0]
                : (genderMode === 'male' ? settings.dubMaleOrder[0] : settings.dubVoice);
            const curVoiceMeta = getDubVoiceMeta(isAutoVoice ? (autoDetectedVoiceId || defaultAutoVoice) : settings.dubVoice);
            dubBtn.style.display = supportsVoiceDubbing ? 'flex' : 'none';
            if (dubVolRow) {
                const showDubControls = Boolean(supportsVoiceDubbing && isDubOn);
                dubVolRow.hidden = !showDubControls;
                dubVolRow.style.display = showDubControls ? 'flex' : 'none';
                dubVolRow.classList.toggle('is-standby', !isDubOn);
            }
            if (supportsVoiceDubbing) {
                const curDubVol = normalizeDubVolume(settings.dubVolume);
                dubBtn.classList.toggle('active', isDubOn);
                dubBtn.setAttribute('aria-checked', String(isDubOn));
                dubBtn.title = ui.dubMasterTitle || 'Sesli Dublaj';
                if (dubLabel) dubLabel.textContent = ui.dubMasterTitle || 'Sesli Dublaj';
                if (dubHint) {
                    if (isDubOn && dubEnginePreparing) {
                        dubHint.textContent = ui.voiceDubPreparing;
                    } else if (isDubOn) {
                        const epTxt = dubReadyEp === 'webgpu' ? 'WebGPU' : (dubReadyEp === 'wasm' ? 'CPU' : '');
                        dubHint.textContent = epTxt
                            ? `${ui.dubStatusReady || 'Hazır'} · ${epTxt}`
                            : (ui.dubStatusReady || 'Hazır');
                    } else {
                        dubHint.textContent = ui.dubStatusOff || 'Kapalı';
                    }
                }
                if (dubSpeakerCard) dubSpeakerCard.classList.toggle('active', isAutoVoice);
                if (dubAutoBtn) {
                    dubAutoBtn.classList.toggle('active', isAutoVoice);
                    dubAutoBtn.setAttribute('aria-checked', String(isAutoVoice));
                }
                if (dubAutoLabel) dubAutoLabel.textContent = ui.dubAutoShortTitle || 'Çoklu seslendirmen';

                const dubHideSubsBtnEl = document.getElementById('fysDubHideSubsToggle');
                const dubHideSubsLabelEl = document.getElementById('fysDubHideSubsLabel');
                const isHideSubsOn = Boolean(settings.dubHideSubtitles);
                if (dubHideSubsBtnEl) {
                    dubHideSubsBtnEl.classList.toggle('active', isHideSubsOn);
                    dubHideSubsBtnEl.setAttribute('aria-checked', String(isHideSubsOn));
                }
                if (dubHideSubsLabelEl) {
                    dubHideSubsLabelEl.textContent = ui.dubHideSubsTitle || 'Dublaj aktifken altyazı gizlensin';
                }

                const dubVocalBtnEl = document.getElementById('fysDubVocalRemovalToggle');
                const dubVocalLabelEl = document.getElementById('fysDubVocalRemovalLabel');
                const dubVocalTagEl = document.getElementById('fysDubVocalRemovalTag');
                const dubVocalHintEl = document.getElementById('fysDubVocalRemovalHint');
                const isVocalRemovalOn = Boolean(settings.dubVocalRemoval);
                if (dubVocalBtnEl) {
                    dubVocalBtnEl.classList.toggle('active', isVocalRemovalOn);
                    dubVocalBtnEl.setAttribute('aria-checked', String(isVocalRemovalOn));
                }
                if (dubVocalLabelEl) dubVocalLabelEl.textContent = ui.dubVocalRemovalTitle || 'AI Vokal Silme';
                if (dubVocalTagEl) dubVocalTagEl.textContent = ui.dubVocalRemovalExpTag || 'DENEYSEL';
                if (dubVocalHintEl) {
                    if (!isVocalRemovalOn) {
                        dubVocalHintEl.textContent = ui.dubVocalRemovalHint || 'MDX-Net · WebGPU (~50 MB)';
                    } else if (mdxStatusText) {
                        dubVocalHintEl.textContent = mdxStatusText;
                    } else if (mdxReady) {
                        dubVocalHintEl.textContent = ui.dubVocalRemovalReady || 'Hazır · Vokalsiz arka plan';
                    } else if (mdxPreparing) {
                        dubVocalHintEl.textContent = 'MDX-Net hazırlanıyor...';
                    } else {
                        dubVocalHintEl.textContent = ui.dubVocalRemovalHint || 'MDX-Net · WebGPU';
                    }
                }

                const modeMaleBtn = document.getElementById('fysDubModeMale');
                const modeFemaleBtn = document.getElementById('fysDubModeFemale');
                const modeAutoBtn = document.getElementById('fysDubModeAuto');
                const modePairs = [
                    [modeMaleBtn, 'male', ui.dubModeMale || 'Sadece Erkek'],
                    [modeFemaleBtn, 'female', ui.dubModeFemale || 'Sadece Kadın'],
                    [modeAutoBtn, 'auto', ui.dubModeAuto || 'Oto Cinsiyet']
                ];
                for (const [mBtn, mKey, mText] of modePairs) {
                    if (!mBtn) continue;
                    const mActive = isAutoVoice && genderMode === mKey;
                    mBtn.textContent = mText;
                    mBtn.classList.toggle('active', mActive);
                    mBtn.setAttribute('aria-pressed', String(mActive));
                }

                const voicesExpanded = Boolean(dubVoicesDrawerOpen || favRankMode);
                if (dubVoicesCard) dubVoicesCard.classList.toggle('open', voicesExpanded);
                if (dubVoicesToggle) dubVoicesToggle.setAttribute('aria-expanded', String(voicesExpanded));
                if (dubVoicesTitle) dubVoicesTitle.textContent = ui.dubVoicesToggle || 'Seslendirmenler';
                if (dubVoicesActive) dubVoicesActive.textContent = curVoiceMeta.name;
                if (dubVoicesDrawer) dubVoicesDrawer.hidden = !voicesExpanded;

                if (dubMaleLabel) dubMaleLabel.textContent = ui.dubVoiceMale || 'ERKEK';
                if (dubFemaleLabel) dubFemaleLabel.textContent = ui.dubVoiceFemale || 'KADIN';

                const favBtn = document.getElementById('fysDubFavBtn');
                const favBtnLabel = document.getElementById('fysDubFavBtnLabel');
                const favBanner = document.getElementById('fysDubFavBanner');
                const favActions = document.getElementById('fysDubFavActions');
                const favSaveBtn = document.getElementById('fysDubFavSaveBtn');
                const favCancelBtn = document.getElementById('fysDubFavCancelBtn');
                const maleRow = document.getElementById('fysDubMaleRow');
                const femaleRow = document.getElementById('fysDubFemaleRow');
                const maleStepTag = document.getElementById('fysDubMaleStepTag');
                const femaleStepTag = document.getElementById('fysDubFemaleStepTag');

                if (favBtnLabel) favBtnLabel.textContent = ui.dubFavBtn || 'Favori seslendirmenler';
                if (favBtn) {
                    favBtn.classList.toggle('active', favRankMode);
                    favBtn.setAttribute('aria-pressed', String(favRankMode));
                }
                if (favSaveBtn) favSaveBtn.textContent = ui.dubFavSaveBtn || 'Sıralamayı kaydet';
                if (favCancelBtn) favCancelBtn.textContent = ui.dubFavCancelBtn || 'İptal';
                if (favActions) favActions.hidden = !favRankMode;

                if (favRankMode) {
                    const mLen = favDraftMale.length;
                    const fLen = favDraftFemale.length;
                    const mDone = mLen >= 5;
                    const fDone = fLen >= 5;
                    const allDone = mDone && fDone;
                    let promptGender = null;
                    let bannerText = '';
                    let bannerClass = 'fys-dub-fav-banner';

                    if (allDone) {
                        bannerText = ui.dubFavAllDone || 'Tüm sıralama hazır! Kaydedebilirsiniz';
                        bannerClass += ' is-complete';
                    } else if (mDone && !fDone) {
                        promptGender = 'female';
                        bannerText = ui.dubFavNextFemale || 'Erkekler tamam! Şimdi KADIN sesleri 1\'den 5\'e seçin';
                        bannerClass += ' is-next-step';
                    } else if (fDone && !mDone) {
                        promptGender = 'male';
                        bannerText = ui.dubFavNextMale || 'Kadınlar tamam! Şimdi ERKEK sesleri 1\'den 5\'e seçin';
                        bannerClass += ' is-next-step';
                    } else if (favFirstGender === 'female') {
                        promptGender = 'female';
                        bannerText = `${ui.dubFavStepFemale || 'Kadın sesleri 1\'den 5\'e sırayla tıklayın'} (${fLen}/5)`;
                    } else {
                        promptGender = 'male';
                        bannerText = `${ui.dubFavStepMale || 'Erkek sesleri 1\'den 5\'e sırayla tıklayın'} (${mLen}/5)`;
                    }

                    if (favBanner) {
                        favBanner.hidden = false;
                        favBanner.className = bannerClass;
                        favBanner.textContent = bannerText;
                    }
                    if (favSaveBtn) {
                        favSaveBtn.classList.toggle('is-ready', allDone);
                    }
                    if (maleRow) {
                        maleRow.classList.toggle('is-fav-prompt', promptGender === 'male');
                        maleRow.classList.toggle('is-fav-done', mDone);
                    }
                    if (femaleRow) {
                        femaleRow.classList.toggle('is-fav-prompt', promptGender === 'female');
                        femaleRow.classList.toggle('is-fav-done', fDone);
                    }
                    if (maleStepTag) {
                        maleStepTag.hidden = false;
                        maleStepTag.className = 'fys-dub-step-tag';
                        if (mDone) {
                            maleStepTag.textContent = `✓ ${ui.dubFavDoneTag || 'Tamamlandı'}`;
                            maleStepTag.classList.add('is-done');
                        } else if (promptGender === 'male' && fDone) {
                            maleStepTag.textContent = ui.dubFavNowTag || 'Şimdi burayı seçin';
                            maleStepTag.classList.add('is-prompt');
                        } else {
                            maleStepTag.textContent = `${mLen}/5`;
                            if (promptGender === 'male') maleStepTag.classList.add('is-prompt');
                        }
                    }
                    if (femaleStepTag) {
                        femaleStepTag.hidden = false;
                        femaleStepTag.className = 'fys-dub-step-tag';
                        if (fDone) {
                            femaleStepTag.textContent = `✓ ${ui.dubFavDoneTag || 'Tamamlandı'}`;
                            femaleStepTag.classList.add('is-done');
                        } else if (promptGender === 'female' && mDone) {
                            femaleStepTag.textContent = ui.dubFavNowTag || 'Şimdi burayı seçin';
                            femaleStepTag.classList.add('is-prompt');
                        } else {
                            femaleStepTag.textContent = `${fLen}/5`;
                            if (promptGender === 'female') femaleStepTag.classList.add('is-prompt');
                        }
                    }
                } else {
                    if (favBanner) favBanner.hidden = true;
                    if (favSaveBtn) favSaveBtn.classList.remove('is-ready');
                    if (maleRow) {
                        maleRow.classList.remove('is-fav-prompt', 'is-fav-done');
                    }
                    if (femaleRow) {
                        femaleRow.classList.remove('is-fav-prompt', 'is-fav-done');
                    }
                    if (maleStepTag) maleStepTag.hidden = true;
                    if (femaleStepTag) femaleStepTag.hidden = true;
                }

                for (const voiceMetaEntry of Object.values(DUB_VOICES)) {
                    const btn = document.getElementById(`fysDubVoice${voiceMetaEntry.id.toUpperCase()}`);
                    if (!btn) continue;
                    const gWord = voiceMetaEntry.gender === 'female' ? (ui.dubVoiceFemaleShort || 'Kadın') : (ui.dubVoiceMaleShort || 'Erkek');
                    const orderList = voiceMetaEntry.gender === 'female' ? settings.dubFemaleOrder : settings.dubMaleOrder;
                    const rankNum = orderList.indexOf(voiceMetaEntry.id) + 1;

                    if (favRankMode) {
                        const draftList = voiceMetaEntry.gender === 'female' ? favDraftFemale : favDraftMale;
                        const pickIdx = draftList.indexOf(voiceMetaEntry.id);
                        const isPicked = pickIdx >= 0;
                        btn.classList.remove('active');
                        btn.classList.toggle('is-flash-picked', isPicked);
                        btn.setAttribute('aria-pressed', String(isPicked));
                        btn.textContent = voiceMetaEntry.name;
                        if (isPicked) {
                            btn.appendChild(el('span', { className: 'fys-flash-rank', textContent: String(pickIdx + 1) }));
                            btn.title = `${voiceMetaEntry.name} (${gWord} · #${pickIdx + 1})`;
                        } else {
                            btn.title = `${voiceMetaEntry.name} (${gWord})`;
                        }
                    } else {
                        const isVoiceActive = curVoiceMeta.id === voiceMetaEntry.id;
                        btn.classList.remove('is-flash-picked');
                        btn.textContent = voiceMetaEntry.name;
                        btn.title = `${voiceMetaEntry.name} (${gWord} · #${rankNum})`;
                        btn.classList.toggle('active', isVoiceActive);
                        btn.setAttribute('aria-pressed', String(isVoiceActive));
                    }
                }

                if (dubVolLabel) dubVolLabel.textContent = ui.dubVolumeShort || ui.dubVolumeLabel;
                if (dubVolVal) dubVolVal.textContent = `${curDubVol}%`;
                if (dubVolSlider && Number(dubVolSlider.value) !== curDubVol) {
                    dubVolSlider.value = String(curDubVol);
                }
                const dubDuckLabel = document.getElementById('fysDubDuckLabel');
                const dubDuckVal = document.getElementById('fysDubDuckVal');
                const dubDuckSlider = document.getElementById('fysDubDuckSlider');
                const curDuck = normalizeDuckLevel(settings.dubDuckLevel);
                if (dubDuckLabel) dubDuckLabel.textContent = ui.dubDuckLevelLabel || 'Background audio';
                if (dubDuckVal) dubDuckVal.textContent = `${curDuck}%`;
                if (dubDuckSlider && Number(dubDuckSlider.value) !== curDuck) {
                    dubDuckSlider.value = String(curDuck);
                }
            }
        }

        const chRuleSection = document.getElementById('fysChannelRuleSection');
        const chRuleLabel = document.getElementById('fysChannelRuleLabel');
        const chRuleSelect = document.getElementById('fysChannelRuleSelect');
        if (chRuleSection && chRuleSelect) {
            const chMeta = getChannelMeta();
            chRuleSection.style.display = chMeta.key ? 'flex' : 'none';
            if (chRuleLabel) chRuleLabel.textContent = ui.channelRuleLabel || 'Channel rule';
            const opts = [
                { val: 'default', label: ui.channelRuleDefault || 'Default' },
                ...(supportsVoiceDubbing ? [{ val: 'auto-dub', label: ui.channelRuleAutoDub || 'Auto dubbing' }] : []),
                { val: 'auto-dual', label: ui.channelRuleAutoDual || 'Auto dual subs' },
                { val: 'disable', label: ui.channelRuleDisable || 'Disable on channel' }
            ];
            if (chRuleSelect.options.length !== opts.length) {
                chRuleSelect.textContent = '';
                for (const o of opts) {
                    chRuleSelect.appendChild(el('option', { value: o.val, textContent: o.label }));
                }
            } else {
                for (let i = 0; i < opts.length; i++) {
                    if (chRuleSelect.options[i].textContent !== opts[i].label) {
                        chRuleSelect.options[i].textContent = opts[i].label;
                    }
                }
            }
            const curRule = getCurrentChannelRule();
            if (chRuleSelect.value !== curRule) chRuleSelect.value = curRule;
        }

        const genBtn = document.getElementById('fysGenBtn');
        const transcriptBtn = document.getElementById('fysTranscriptBtn');
        const transcriptLabel = document.getElementById('fysTranscriptLabel');
        const exportBtn = document.getElementById('fysExportSrtBtn');
        const exportLabel = document.getElementById('fysExportSrtLabel');
        if (genBtn) {
            genBtn.textContent = `⚡ ${ui.btnGenerate}`;
            genBtn.style.display = hasSubs ? 'none' : 'block';
        }
        if (transcriptBtn) {
            if (transcriptLabel) transcriptLabel.textContent = ui.btnTranscript || 'Transcript';
            transcriptBtn.style.display = hasSubs ? 'inline-flex' : 'none';
            transcriptBtn.classList.toggle('is-open', Boolean(transcriptPanel && transcriptPanel.isOpen()));
        }
        if (exportBtn) {
            if (exportLabel) exportLabel.textContent = ui.btnExportSrt;
            exportBtn.style.display = hasSubs ? 'inline-flex' : 'none';
        }
        if (transcriptPanel && transcriptPanel.isOpen()) {
            const sec = (settings.dualEnabled && hasDualTracks && dualSecondaryTexts.length === activeCues.length)
                ? dualSecondaryTexts
                : [];
            transcriptPanel.setCues(activeCues, sec);
        }
    }

    function toggleTranscriptPanel() {
        if (!transcriptPanel) return;
        const ui = getBrowserUiStrings();
        const sec = (settings.dualEnabled && hasDualTracks && dualSecondaryTexts.length === activeCues.length)
            ? dualSecondaryTexts
            : [];
        transcriptPanel.toggle({
            cues: activeCues,
            secondaryTexts: sec,
            labels: {
                title: ui.transcriptTitle || 'Transcript',
                searchPlaceholder: ui.transcriptSearch || 'Search transcript...',
                empty: ui.transcriptEmpty || 'No subtitles loaded yet.',
                noMatch: ui.transcriptNoMatch || 'No matching lines.',
                autoScroll: ui.transcriptAutoScroll || 'Auto-scroll'
            },
            onSeek: (secTime) => {
                const video = cachedVideoEl && cachedVideoEl.isConnected ? cachedVideoEl : document.querySelector('video');
                if (video) {
                    video.currentTime = Math.max(0, secTime);
                    scheduleSubtitleTick();
                }
            },
            onClose: () => updateUI()
        });
        updateUI();
    }

    function setSubtitleMode(mode) {
        if (!['karaoke', 'plain'].includes(mode)) return;
        saveSettings({ subtitleMode: mode });
        invalidateSubtitleRenderCache(true);
        updateUI();
    }

    function updateFontSize(nextVal) {
        const clamped = Math.min(56, Math.max(14, Math.round(nextVal)));
        saveSettings({ fontSize: clamped });
        const textEl = document.getElementById('fysText');
        if (textEl) textEl.style.fontSize = `${clamped}px`;
        lastAppliedFontSize = clamped;
        invalidateSubtitleRenderCache(true);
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
        const effectivePrimary = getEffectivePrimaryLang();
        const dualLang = normalizeDualLang(settings.dualLang, effectivePrimary);
        if (!settings.dualEnabled || !dualLang || isSameLangCode(dualLang, effectivePrimary) || activeCues.length === 0) {
            clearDualTrackState();
            return;
        }
        if (!activeUsingAi && lastRawJson3) {
            rebuildSecondaryFromCache();
            return;
        }
        const primaryProfile = getLangProfile(effectivePrimary);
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
        const effectivePrimary = getEffectivePrimaryLang();
        const dualLang = normalizeDualLang(settings.dualLang, effectivePrimary);
        if (!settings.dualEnabled || !dualLang || isSameLangCode(dualLang, effectivePrimary)) {
            clearDualTrackState();
            return false;
        }

        const origJson3 = lastSourceJson3 || (!lastIsTranslated ? lastRawJson3 : null);
        const origProfile = lastSourceLang
            ? getLangProfile(resolveLanguageCode(lastSourceLang, DEFAULT_PRIMARY_LANG))
            : getLangProfile('en');
        const primaryProfile = getLangProfile(effectivePrimary);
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

        const effectivePrimary = getEffectivePrimaryLang();
        const dualLang = normalizeDualLang(settings.dualLang, effectivePrimary);
        if (!dualLang || isSameLangCode(dualLang, effectivePrimary) || !lastTimedTextUrl) return false;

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
        const effectivePrimary = getEffectivePrimaryLang();
        if (activeUsingAi && lastSourceJson3 && isAiModeReady() && lastIsTranslated) {
            const vid = getCurrentVideoId();
            const sourceProfile = lastSourceLang ? getLangProfile(resolveLanguageCode(lastSourceLang, DEFAULT_PRIMARY_LANG)) : getLangProfile('en');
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
                    resolvedTargetLang: effectivePrimary,
                    stripSoundTags: settings.stripSoundTags !== false,
                    allowFallbackFetch: true
                });
                return;
            }
        }

        if (!lastRawJson3 || loadedLang !== settings.targetLang) return;
        const profile = getLangProfile(effectivePrimary);
        const sourceProfile = lastSourceLang ? getLangProfile(resolveLanguageCode(lastSourceLang, DEFAULT_PRIMARY_LANG)) : profile;
        const { cues, segments, srt } = restructureJson3Subtitles(lastRawJson3, profile, {
            stripSoundTags: settings.stripSoundTags !== false,
            sourceJson3: lastSourceJson3,
            sourceProfile,
            isTranslated: lastIsTranslated
        });
        activeUsingAi = false;
        lastAiSourceCues = [];
        loadedVideoId = getCurrentVideoId();
        activeCues = cues || [];
        activeSegments = segments || [];
        lastSrtCache = srt || '';
        invalidateSubtitleRenderCache(true);
        if (isDualEffectivelyEnabled()) {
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

    function setContinuationEllipsis(enabled) {
        const nextVal = Boolean(enabled);
        saveSettings({ continuationEllipsis: nextVal });
        invalidateSubtitleRenderCache(true);
        updateUI();
    }

    function setWordLookupEnabled(enabled) {
        const nextVal = Boolean(enabled);
        saveSettings({ wordLookupEnabled: nextVal });
        if (!nextVal && wordLookup) {
            wordLookup.close(false);
        }
        invalidateSubtitleRenderCache(true);
        updateUI();
    }

    function applyPerformanceModeChange(enabled) {
        const isPerf = Boolean(enabled);
        settings.dubPerformanceMode = isPerf;
        if (mseTimeline) {
            mseTimeline.maxBufferedSec = isPerf ? 50 : 220;
            mseTimeline.recomputeTotal();
        }
        if (lookaheadRetryTimer) {
            clearTimeout(lookaheadRetryTimer);
            lookaheadRetryTimer = null;
        }
        if (supportsVoiceDubbing && settings.voiceDubEnabled) {
            sendDubMessage({ type: 'DUB_SET_PERF_MODE', performanceMode: isPerf });
            if (settings.dubAutoVoice && cachedDubUnits.length > 0 && dubEngineReady) {
                const vid = document.querySelector('video');
                scheduleLookaheadSpeakerScan(cachedDubUnits, vid ? vid.currentTime || 0 : 0);
            }
        }
    }

    function setPerformanceMode(enabled) {
        const nextVal = Boolean(enabled);
        saveSettings({ dubPerformanceMode: nextVal });
        applyPerformanceModeChange(nextVal);
        updateUI();
    }

    function setTargetLangFromPlayer(nextCode) {
        const cleanCode = String(nextCode || '').trim();
        if (!cleanCode) return;
        if (isAutoLanguageCode(cleanCode)) {
            const manualFallback = (!isAutoLanguageCode(settings.targetLang) && settings.targetLang)
                ? settings.targetLang
                : (settings.lastManualLang || DEFAULT_PRIMARY_LANG);
            saveSettings({
                lastManualLang: manualFallback,
                targetLang: 'auto',
                aiTranslateEnabled: false
            });
            activeUsingAi = false;
        } else {
            const patch = {
                targetLang: cleanCode,
                lastManualLang: cleanCode
            };
            if (normalizeDualLang(settings.dualLang, cleanCode) !== settings.dualLang) {
                patch.dualLang = normalizeDualLang(settings.dualLang, cleanCode);
            }
            saveSettings(patch);
        }
        updateUI();
        if ((activeCues.length > 0 || lastRawJson3 || lastSourceJson3) && loadedLang !== settings.targetLang && !isGenerating) {
            generateNativeSubtitles(false);
        }
    }

    function handleOriginalLangToggle() {
        const currentlyOrig = isAutoLanguageCode(settings.targetLang);
        if (!currentlyOrig) {
            const manualFallback = (!isAutoLanguageCode(settings.targetLang) && settings.targetLang)
                ? settings.targetLang
                : (settings.lastManualLang || DEFAULT_PRIMARY_LANG);
            saveSettings({
                lastManualLang: manualFallback,
                targetLang: 'auto',
                aiTranslateEnabled: false
            });
            activeUsingAi = false;
        } else {
            const restoreLang = (!isAutoLanguageCode(settings.lastManualLang) && settings.lastManualLang)
                ? settings.lastManualLang
                : DEFAULT_PRIMARY_LANG;
            saveSettings({ targetLang: restoreLang });
        }
        updateUI();
        if ((activeCues.length > 0 || lastRawJson3 || lastSourceJson3) && loadedLang !== settings.targetLang && !isGenerating) {
            generateNativeSubtitles(false);
        }
    }

    function handleInPlayerAiToggle() {
        const ui = getBrowserUiStrings();
        if (isAutoLanguageCode(settings.targetLang)) {
            showStatusBanner(`ℹ️ ${ui.aiDisabledByOrigHint}`, 2800);
            updateUI();
            return;
        }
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
            const sourceProfile = lastSourceLang ? getLangProfile(resolveLanguageCode(lastSourceLang, DEFAULT_PRIMARY_LANG)) : getLangProfile('en');
            const srcResult = restructureJson3Subtitles(lastSourceJson3, sourceProfile, {
                stripSoundTags: settings.stripSoundTags !== false
            });
            if (srcResult && srcResult.cues.length > 0) {
                runGeminiProgressiveTranslation({
                    videoId: vid,
                    sourceCues: srcResult.cues,
                    sourceSegments: srcResult.segments,
                    targetLang: settings.targetLang,
                    resolvedTargetLang: getEffectivePrimaryLang(),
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
        const nextVisible = !isSubtitlesEffectivelyVisible();
        channelRuleUserTouched.sub = true;
        saveSettings({ subtitlesVisible: nextVisible });
        const textEl = document.getElementById('fysText');
        if (!nextVisible && textEl) {
            hideText(textEl);
        } else if (nextVisible) {
            turnOffNativeYouTubeCC();
            dubPrefetchedKeys.clear();
        }
        invalidateSubtitleRenderCache(true);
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
        const langMeta = getLanguageMeta(getEffectivePrimaryLang());
        a.download = `${safeTitle}_${langMeta.short}.srt`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        // Delay revokeObjectURL so Firefox's download manager finishes reading the Blob cleanly
        setTimeout(() => URL.revokeObjectURL(url), 4000);
    }

    /**
     * Downloads a complete start-to-finish plain-text AI & Multi-Speaker Dubbing analysis log
     * so the user can inspect Gemini's roster, every line's speaker tag, and acoustic voice assignments
     * without having to watch the entire video first.
     */
    function downloadAiAnalysisReport() {
        const vid = getCurrentVideoId() || 'youtube';
        const title = getVideoTitleText() || vid;
        const chMeta = getChannelMeta();
        const desc = getCompactVideoDescriptionText();
        const fmtTs = (typeof subHelpers.formatTimestampMMSS === 'function')
            ? subHelpers.formatTimestampMMSS
            : (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

        const tagCounts = {};
        let tagged = 0;
        for (let i = 0; i < activeCues.length; i++) {
            const tg = activeCues[i] && activeCues[i].aiSpeakerTag;
            if (tg) {
                tagged++;
                tagCounts[tg] = (tagCounts[tg] || 0) + 1;
            }
        }
        const tagSummary = Object.entries(tagCounts).map(([k, v]) => `${k}=${v}`).join(', ') || 'yok';
        const mapSummary = (lookaheadClusterer && typeof lookaheadClusterer.getDebugSummary === 'function')
            ? lookaheadClusterer.getDebugSummary()
            : 'kapali';

        // Map each dubbing unit assignment by time overlap so every cue shows its resolved voice if analyzed
        const assignedUnits = [];
        if (lookaheadClusterer && lookaheadClusterer.assignedByUnit && cachedDubUnits.length > 0) {
            for (const asg of lookaheadClusterer.assignedByUnit.values()) {
                const u = cachedDubUnits[asg.unitIdx];
                if (u) assignedUnits.push({ start: u.start, end: u.end, asg });
            }
        }
        const findVoiceForTime = (startSec, endSec) => {
            const mid = (startSec + endSec) * 0.5;
            for (let i = 0; i < assignedUnits.length; i++) {
                const it = assignedUnits[i];
                if (mid >= it.start - 0.15 && mid <= it.end + 0.15) return it.asg;
            }
            return null;
        };

        const lines = [
            '======================================================================',
            'FIX YOUTUBE SUBTITLES — AI & COKLU SESLENDIRME ANALIZ RAPORU',
            '======================================================================',
            `Tarih         : ${new Date().toISOString()}`,
            `Video ID      : ${vid}`,
            `Baslik        : ${title}`,
            `Kanal         : ${chMeta.name || '-'} (${chMeta.key || '-'})`,
            `Aciklama Ozeti: ${desc || '(yok)'}`,
            `Diller        : kaynak=${lastSourceLang || '-'} -> hedef=${getEffectivePrimaryLang()}`,
            `AI Ceviri     : ${activeUsingAi ? 'AKTIF' : 'KAPALI (YouTube cevirisi)'}`,
            `AI Kadro      : ${activeSpeakerRoster || '(belirtilmedi)'}`,
            `AI Etiketleri : ${tagged}/${activeCues.length} etiketli (${tagSummary}) | belirsiz=${Math.max(0, activeCues.length - tagged)}`,
            `Akustik Harita: ${mapSummary}`,
            '',
            '----------------------------------------------------------------------',
            'SATIR SATIR DOKUM (BASTAN SONA)',
            '----------------------------------------------------------------------'
        ];

        for (let i = 0; i < activeCues.length; i++) {
            const c = activeCues[i];
            const srcCue = (lastAiSourceCues && lastAiSourceCues[i]) ? lastAiSourceCues[i] : null;
            const num = String(i + 1).padStart(3, '0');
            const ts = `${fmtTs(c.start)}-${fmtTs(c.end)}`;
            const aiTag = c.aiSpeakerTag || 'belirsiz';
            const asg = findVoiceForTime(c.start, c.end);
            const voiceStr = aiTag === 'SKIP'
                ? 'atlandi (arka plan spiker)'
                : (asg
                    ? `${asg.voiceId}(${asg.gender[0]}, ${asg.source}, sim=${Number(asg.sim || 0).toFixed(2)})`
                    : 'henuz-oynatilmadi');
            const trText = String(c.text || '').replace(/\s+/g, ' ').trim();
            const srcText = srcCue ? String(srcCue.text || '').replace(/\s+/g, ' ').trim() : '';
            const ttsText = c.spokenText ? String(c.spokenText).replace(/\s+/g, ' ').trim() : '';
            lines.push(`#${num} [${ts}] [AI: ${aiTag}] [SES: ${voiceStr}]`);
            if (srcText && srcText !== trText) {
                lines.push(`     ORJ: ${srcText}`);
            }
            lines.push(`     CEV: ${trText}`);
            if (ttsText && ttsText !== trText) {
                lines.push(`     TTS: ${ttsText}`);
            }
        }

        const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `FixYtSub_Analysis_${vid}.txt`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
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
        const isShorts = typeof location !== 'undefined' && location.pathname.startsWith('/shorts/');
        if (settings.posTop) {
            overlay.style.top = settings.posTop;
            overlay.style.bottom = 'auto';
        } else {
            overlay.style.bottom = isShorts ? '138px' : (settings.posBottom || '70px');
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
        let hasPointerCapture = false;
        let suppressNextClick = false;
        let pressedWordSpan = null;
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
            hasPointerCapture = false;
            pressedWordSpan = (settings.wordLookupEnabled && e.target && e.target.closest)
                ? e.target.closest('.fys-word-hit')
                : null;
            startClientX = e.clientX;
            startClientY = e.clientY;
            startCenterX = (oRect.left - pRect.left) + oRect.width / 2;
            startCenterY = (oRect.top - pRect.top) + oRect.height / 2;

            // Stop YouTube player from seeing pointerdown on subtitles;
            // defer setPointerCapture until actual drag (>4px) so click e.target stays on .fys-word-hit.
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
                pressedWordSpan = null;
                if (!hasPointerCapture && typeof textEl.setPointerCapture === 'function') {
                    try {
                        textEl.setPointerCapture(e.pointerId);
                        hasPointerCapture = true;
                    } catch (_) { }
                }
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

        function triggerWordLookup(wordSpan) {
            if (!wordSpan || !wordLookup || isStatusLock || !settings.wordLookupEnabled) return;
            const ui = getBrowserUiStrings();
            const clickedLang = String(wordSpan.dataset.fysLang || getEffectivePrimaryLang() || 'en').split('-')[0].toLowerCase();
            const userLang = String(DEFAULT_PRIMARY_LANG || 'en').split('-')[0].toLowerCase();
            const targetLang = (clickedLang && clickedLang !== userLang) ? userLang : 'en';
            wordLookup.open({
                rawWord: wordSpan.dataset.fysWord || wordSpan.textContent || '',
                sentence: wordSpan.dataset.fysSentence || textEl.textContent || '',
                anchorEl: wordSpan,
                playerEl: player,
                videoEl: cachedVideoEl && cachedVideoEl.isConnected ? cachedVideoEl : document.querySelector('video'),
                sourceLang: clickedLang || 'auto',
                targetLang,
                labels: {
                    loading: ui.wordLookupLoading || 'Looking up...',
                    notFound: ui.wordLookupNotFound || 'No definition found.'
                },
                fetchLookup: (payload) => compat.runtimeSendMessage({
                    type: 'LOOKUP_WORD',
                    word: payload.word,
                    sourceLang: payload.sourceLang,
                    targetLang: payload.targetLang
                })
            });
        }

        function finishDrag(e) {
            if (!isDragging) return;
            isDragging = false;
            if (hasPointerCapture && typeof textEl.releasePointerCapture === 'function' && e && e.pointerId !== undefined) {
                try { textEl.releasePointerCapture(e.pointerId); } catch (_) { }
            }
            hasPointerCapture = false;
            if (didMove) {
                suppressNextClick = true;
                setTimeout(() => { suppressNextClick = false; }, 140);
                saveSettings({
                    posX: settings.posX,
                    posY: settings.posY,
                    posTop: null,
                    posBottom: null
                });
            } else if (pressedWordSpan && e && e.type === 'pointerup' && settings.wordLookupEnabled) {
                // Handle word lookup directly on clean pointerup so video pauses immediately
                // and YouTube's player click never races against pause().
                const targetSpan = pressedWordSpan;
                pressedWordSpan = null;
                suppressNextClick = true;
                setTimeout(() => { suppressNextClick = false; }, 180);
                e.preventDefault();
                e.stopPropagation();
                triggerWordLookup(targetSpan);
                return;
            }
            pressedWordSpan = null;
        }

        textEl.addEventListener('pointerup', finishDrag);
        textEl.addEventListener('pointercancel', finishDrag);

        // Prevent YouTube video play/pause click right after dragging or word-lookup click
        textEl.addEventListener('click', (e) => {
            if (suppressNextClick) {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
                return;
            }
            if (settings.wordLookupEnabled && wordLookup && !isStatusLock) {
                const wordSpan = e.target && e.target.closest ? e.target.closest('.fys-word-hit') : null;
                if (wordSpan) {
                    e.preventDefault();
                    e.stopPropagation();
                    e.stopImmediatePropagation();
                    triggerWordLookup(wordSpan);
                }
            }
        }, true);

        // Double-click subtitle to reset smoothly back to default bottom-center
        textEl.addEventListener('dblclick', (e) => {
            if (settings.wordLookupEnabled && e.target && e.target.closest && e.target.closest('.fys-word-hit')) {
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            saveSettings({ posX: null, posY: null, posTop: null, posBottom: '70px' });
            applyOverlayPosition(overlay, player);
        });

        if (activeOverlayResizeObserver) {
            try { activeOverlayResizeObserver.disconnect(); } catch (_e) { }
            activeOverlayResizeObserver = null;
        }
        if (typeof ResizeObserver === 'function') {
            const ro = new ResizeObserver(() => {
                if (!overlay.isConnected) {
                    ro.disconnect();
                    if (activeOverlayResizeObserver === ro) activeOverlayResizeObserver = null;
                    return;
                }
                applyOverlayPosition(overlay, player);
            });
            ro.observe(player);
            activeOverlayResizeObserver = ro;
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
        let translatedFallback = null;
        for (let i = entries.length - 1; i >= 0; i--) {
            const name = entries[i].name;
            if (!name || !name.includes('/api/timedtext')) continue;
            if (ownTimedTextFetchUrls.has(name)) continue;
            try {
                const parsed = new URL(name);
                if (videoId) {
                    const entryVid = parsed.searchParams.get('v');
                    if (!entryVid || entryVid !== videoId) continue;
                }
                if (!parsed.searchParams.has('tlang')) {
                    return name;
                }
                if (!translatedFallback) {
                    translatedFallback = name;
                }
            } catch (e) {
                continue;
            }
        }
        return translatedFallback;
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
        if (videoId && captured) {
            try {
                const parsedVid = new URL(captured).searchParams.get('v');
                if (parsedVid && parsedVid !== videoId) return null;
            } catch (_e) { }
        }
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
     * Identifies the creator's original spoken/caption track from ytInitialPlayerResponse,
     * distinguishing true original tracks from YouTube auto-dubbed tracks (e.g. en-US.10).
     */
    function extractOriginalTrackFromPlayerResponse(pr) {
        try {
            const cap = pr && pr.captions && pr.captions.playerCaptionsTracklistRenderer;
            const tracks = cap && Array.isArray(cap.captionTracks) ? cap.captionTracks : [];
            if (tracks.length === 0) return null;

            const formats = [
                ...((pr.streamingData && Array.isArray(pr.streamingData.adaptiveFormats)) ? pr.streamingData.adaptiveFormats : []),
                ...((pr.streamingData && Array.isArray(pr.streamingData.formats)) ? pr.streamingData.formats : [])
            ];
            let origAudioTrack = null;
            let fallbackNonDubbed = null;
            for (const f of formats) {
                const at = f && f.audioTrack;
                if (!at) continue;
                if (!at.isAutoDubbed) {
                    if (at.audioIsDefault) {
                        origAudioTrack = at;
                        break;
                    }
                    if (/original/i.test(String(at.displayName || ''))) {
                        origAudioTrack = origAudioTrack || at;
                    } else if (!fallbackNonDubbed) {
                        fallbackNonDubbed = at;
                    }
                }
            }
            if (!origAudioTrack) origAudioTrack = fallbackNonDubbed;

            const audioCapTracks = Array.isArray(cap.audioTracks) ? cap.audioTracks : [];
            let chosen = null;

            if (origAudioTrack && origAudioTrack.id) {
                const audioLang = String(origAudioTrack.id).split('.')[0];
                const matchingAudioCap = audioCapTracks.find(a => a && a.audioTrackId === origAudioTrack.id);
                if (matchingAudioCap && Number.isInteger(matchingAudioCap.defaultCaptionTrackIndex)) {
                    const candidate = tracks[matchingAudioCap.defaultCaptionTrackIndex];
                    if (candidate && (!audioLang || isSameLangCode(candidate.languageCode, audioLang))) {
                        chosen = candidate;
                    }
                }
                if (!chosen && audioLang) {
                    chosen = tracks.find(t => !t.kind && t.languageCode && isSameLangCode(t.languageCode, audioLang))
                        || tracks.find(t => t.languageCode && isSameLangCode(t.languageCode, audioLang));
                }
            }

            if (!chosen && audioCapTracks.length > 0) {
                const defAudioIdx = Number.isInteger(cap.defaultAudioTrackIndex) ? cap.defaultAudioTrackIndex : 0;
                const ac = audioCapTracks[defAudioIdx] || audioCapTracks[0];
                if (ac && Number.isInteger(ac.defaultCaptionTrackIndex) && tracks[ac.defaultCaptionTrackIndex]) {
                    chosen = tracks[ac.defaultCaptionTrackIndex];
                }
            }

            if (!chosen) chosen = tracks[0];
            if (!chosen || !chosen.languageCode) return null;
            return {
                languageCode: String(chosen.languageCode),
                kind: chosen.kind ? String(chosen.kind) : '',
                baseUrl: chosen.baseUrl ? String(chosen.baseUrl) : ''
            };
        } catch (e) {
            return null;
        }
    }

    function parsePlayerResponseMetaObject(parsed) {
        const parsedVid = parsed && parsed.videoDetails && parsed.videoDetails.videoId;
        if (!parsedVid) return null;
        const playStatus = parsed.playabilityStatus && parsed.playabilityStatus.status;
        if (playStatus && playStatus !== 'OK') {
            return { videoId: parsedVid, presence: 'unknown', origTrack: null };
        }
        const tracks = parsed.captions
            && parsed.captions.playerCaptionsTracklistRenderer
            && parsed.captions.playerCaptionsTracklistRenderer.captionTracks;
        const presence = Array.isArray(tracks) && tracks.length > 0 ? 'present' : 'absent';
        const shortDescription = String((parsed.videoDetails && parsed.videoDetails.shortDescription) || '').slice(0, 1200);
        return {
            videoId: parsedVid,
            presence,
            shortDescription,
            origTrack: presence === 'present' ? extractOriginalTrackFromPlayerResponse(parsed) : null
        };
    }

    function extractPlayerResponseMetaFromHtml(htmlText, expectedVideoId) {
        if (!htmlText || !htmlText.includes('ytInitialPlayerResponse')) return null;
        const match = /(?:var\s+ytInitialPlayerResponse|window\[['"]ytInitialPlayerResponse['"]\])\s*=\s*\{/.exec(htmlText);
        if (!match) return null;
        const jsonStr = extractJsonObjectAt(htmlText, match.index + match[0].length - 1);
        if (!jsonStr) return null;
        const parsed = JSON.parse(jsonStr);
        const meta = parsePlayerResponseMetaObject(parsed);
        if (!meta) return null;
        if (expectedVideoId && meta.videoId !== expectedVideoId) return null;
        return meta;
    }

    function getPagePlayerMeta(videoId) {
        if (!videoId) return null;
        if (cachedPlayerResponseMeta && cachedPlayerResponseMeta.videoId === videoId) {
            return cachedPlayerResponseMeta;
        }
        try {
            const scripts = document.scripts || [];
            for (let i = 0; i < scripts.length; i++) {
                const s = scripts[i];
                if (!s || s.src) continue;
                const meta = extractPlayerResponseMetaFromHtml(s.textContent, videoId);
                if (meta) {
                    cachedPlayerResponseMeta = meta;
                    return meta;
                }
            }
        } catch (e) { }
        return null;
    }

    async function resolvePlayerResponseMetaAsync(videoId) {
        if (!videoId) return null;
        const syncMeta = getPagePlayerMeta(videoId);
        if (syncMeta && syncMeta.presence !== 'unknown') return syncMeta;
        if (typeof window === 'undefined' || window.location.origin !== 'https://www.youtube.com') {
            return syncMeta;
        }
        try {
            const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const timer = ctrl ? setTimeout(() => ctrl.abort(), 2500) : null;
            try {
                const res = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
                    credentials: 'include',
                    signal: ctrl ? ctrl.signal : undefined
                });
                if (!res || !res.ok) return syncMeta;
                const htmlText = await res.text();
                const meta = extractPlayerResponseMetaFromHtml(htmlText, videoId);
                if (meta) {
                    cachedPlayerResponseMeta = meta;
                    return meta;
                }
            } finally {
                if (timer) clearTimeout(timer);
            }
        } catch (e) { }
        return syncMeta;
    }

    /**
     * Reads embedded ytInitialPlayerResponse on initial watch page loads so videos that
     * genuinely have zero captionTracks fail fast without waiting for YouTube's warmup window.
     * Returns 'present' | 'absent' | 'unknown'.
     */
    function getPageCaptionPresence(videoId) {
        const meta = getPagePlayerMeta(videoId);
        return meta ? meta.presence : 'unknown';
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

    function buildTargetTimedTextUrl(rawUrl, targetLang, playerMeta) {
        const url = new URL(rawUrl);
        const origLang = (url.searchParams.get('lang') || '').toLowerCase();
        const targetLower = String(targetLang || '').toLowerCase();

        if (isAutoLanguageCode(targetLower)) {
            // "Auto (Video Language)" must always preserve the video's true native/ASR language
            // and strip any leftover YouTube session tlang= translation override or auto-dub substitution.
            url.searchParams.delete('tlang');
            const origTrack = playerMeta && playerMeta.origTrack;
            if (origTrack && origTrack.languageCode) {
                const trackLangLower = origTrack.languageCode.toLowerCase();
                if (!origLang || !isSameLangCode(origLang, trackLangLower)) {
                    if (origTrack.baseUrl) {
                        try {
                            const trackUrl = new URL(origTrack.baseUrl);
                            for (const authKey of ['pot', 'potc']) {
                                if (url.searchParams.has(authKey) && !trackUrl.searchParams.has(authKey)) {
                                    trackUrl.searchParams.set(authKey, url.searchParams.get(authKey));
                                }
                            }
                            trackUrl.searchParams.delete('tlang');
                            trackUrl.searchParams.set('fmt', 'json3');
                            return {
                                url: trackUrl.toString(),
                                isTranslated: false,
                                origLang: trackLangLower,
                                resolvedLang: resolveLanguageCode(trackLangLower, DEFAULT_PRIMARY_LANG)
                            };
                        } catch (e) { }
                    } else {
                        url.searchParams.set('lang', origTrack.languageCode);
                        if (origTrack.kind) url.searchParams.set('kind', origTrack.kind);
                        else url.searchParams.delete('kind');
                        url.searchParams.set('fmt', 'json3');
                        return {
                            url: url.toString(),
                            isTranslated: false,
                            origLang: trackLangLower,
                            resolvedLang: resolveLanguageCode(trackLangLower, DEFAULT_PRIMARY_LANG)
                        };
                    }
                }
            }
            url.searchParams.set('fmt', 'json3');
            return {
                url: url.toString(),
                isTranslated: false,
                origLang,
                resolvedLang: origLang
                    ? resolveLanguageCode(origLang, DEFAULT_PRIMARY_LANG)
                    : DEFAULT_PRIMARY_LANG
            };
        }

        const isSameLang = origLang === targetLower ||
            (!targetLower.startsWith('zh') && origLang.startsWith(`${targetLower.split('-')[0]}-`));

        if (isSameLang) {
            url.searchParams.delete('tlang');
        } else {
            url.searchParams.set('tlang', targetLang);
        }
        url.searchParams.set('fmt', 'json3');
        return {
            url: url.toString(),
            isTranslated: !isSameLang,
            origLang,
            resolvedLang: targetLang
        };
    }

    function buildSourceTimedTextUrl(rawUrl) {
        const url = new URL(rawUrl);
        url.searchParams.delete('tlang');
        url.searchParams.set('fmt', 'json3');
        return url.toString();
    }

    async function fetchCaptionPair(timedTextUrl, targetLang, playerMeta) {
        const targetInfo = buildTargetTimedTextUrl(timedTextUrl, targetLang, playerMeta);
        let targetRes = await fetchYouTubeResource(targetInfo.url);
        let usedFallbackCaptured = false;
        if (!targetRes.ok && isAutoLanguageCode(targetLang) && targetInfo.url !== buildTargetTimedTextUrl(timedTextUrl, targetLang, null).url) {
            const fallbackInfo = buildTargetTimedTextUrl(timedTextUrl, targetLang, null);
            const fallbackRes = await fetchYouTubeResource(fallbackInfo.url);
            if (fallbackRes.ok) {
                targetRes = fallbackRes;
                usedFallbackCaptured = true;
                targetInfo.origLang = fallbackInfo.origLang;
                targetInfo.resolvedLang = fallbackInfo.resolvedLang;
            }
        }
        if (!targetInfo.isTranslated || !targetRes.ok || usedFallbackCaptured) {
            return {
                targetRes,
                sourceJson3: null,
                origLang: targetInfo.origLang,
                resolvedLang: targetInfo.resolvedLang,
                isTranslated: targetInfo.isTranslated
            };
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
            resolvedLang: targetInfo.resolvedLang,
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
                    const speakerTags = new Map();
                    if (Array.isArray(v.speakerTags)) {
                        for (const pair of v.speakerTags) {
                            if (Array.isArray(pair) && pair.length === 2 && pair[1]) {
                                speakerTags.set(Number(pair[0]), String(pair[1]));
                            }
                        }
                    }
                    const spokenTexts = new Map();
                    if (Array.isArray(v.spokenTexts)) {
                        for (const pair of v.spokenTexts) {
                            if (Array.isArray(pair) && pair.length === 2 && pair[1]) {
                                spokenTexts.set(Number(pair[0]), String(pair[1]));
                            }
                        }
                    }
                    if (map.size > 0) {
                        aiTranslationCache.set(k, {
                            map,
                            speakerTags,
                            spokenTexts,
                            speakerRoster: typeof v.speakerRoster === 'string' ? v.speakerRoster : '',
                            complete: Boolean(v.complete),
                            updatedAt: v.updatedAt || Date.now()
                        });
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
                const itemOut = {
                    updatedAt: v.updatedAt || Date.now(),
                    complete: Boolean(v.complete),
                    entries: Array.from(v.map.entries())
                };
                if (v.speakerTags && v.speakerTags.size > 0) {
                    itemOut.speakerTags = Array.from(v.speakerTags.entries());
                }
                if (v.spokenTexts && v.spokenTexts.size > 0) {
                    itemOut.spokenTexts = Array.from(v.spokenTexts.entries());
                }
                if (v.speakerRoster) {
                    itemOut.speakerRoster = String(v.speakerRoster).slice(0, 220);
                }
                out[k] = itemOut;
            }
            return out;
        };
        if (typeof compat.storageSet === 'function') {
            let payload = serialize(Math.min(12, AI_MAX_CACHE_ENTRIES));
            try {
                if (JSON.stringify(payload).length > 2200000) {
                    payload = serialize(5);
                }
            } catch (_e) { }
            compat.storageSet({ [AI_PERSIST_CACHE_KEY]: payload }).then((res) => {
                if (res && !res.ok) {
                    // Trim aggressively if local storage is near quota
                    compat.storageSet({ [AI_PERSIST_CACHE_KEY]: serialize(4) });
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

    function applyTranslatedMapToActiveState(sourceCues, sourceSegments, translatedMap, targetProfile, speakerTagMap = null, spokenTextMap = null, expectedVideoId = '') {
        if (expectedVideoId && getCurrentVideoId() !== expectedVideoId) return;
        const nextCues = [];
        const nextSegments = [];
        for (let i = 0; i < sourceCues.length; i++) {
            const srcCue = sourceCues[i];
            const srcSeg = sourceSegments[i];
            const translated = translatedMap.get(srcCue.index);
            const aiTag = (speakerTagMap && speakerTagMap.get(srcCue.index)) || '';
            const spokenText = (spokenTextMap && spokenTextMap.get(srcCue.index)) || '';
            const formattedText = translated
                ? formatTwoLinesBalanced(translated, targetProfile).text
                : srcCue.text;
            nextCues.push({
                ...srcCue,
                text: formattedText,
                origText: srcCue.text,
                spokenText,
                aiSpeakerTag: aiTag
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
        loadedVideoId = expectedVideoId || getCurrentVideoId();
        activeCues = nextCues;
        activeSegments = nextSegments;
        lastSrtCache = buildSrtFromCues(nextCues);
        syncLockedSecondaryTexts();
        invalidateSubtitleRenderCache(true);
        if (transcriptPanel && transcriptPanel.isOpen()) {
            const sec = (isDualEffectivelyEnabled() && hasDualTracks && dualSecondaryTexts.length === activeCues.length)
                ? dualSecondaryTexts
                : [];
            transcriptPanel.setCues(activeCues, sec);
        }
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
            const vidNow = getCurrentVideoId();
            const metaNow = cachedPlayerResponseMeta && cachedPlayerResponseMeta.videoId === vidNow ? cachedPlayerResponseMeta : null;
            const targetInfo = buildTargetTimedTextUrl(lastTimedTextUrl, settings.targetLang, metaNow);
            const res = await fetchYouTubeResource(targetInfo.url);
            if (!res.ok) return;
            const textBody = await res.text();
            if (!textBody || runToken !== activeAiRunToken || (videoId && getCurrentVideoId() !== videoId)) return;
            const json3Data = JSON.parse(textBody);
            lastRawJson3 = json3Data;
            loadedLang = settings.targetLang;
            loadedResolvedLang = isAutoLanguageCode(settings.targetLang)
                ? resolveLanguageCode(targetInfo.resolvedLang || targetInfo.origLang, DEFAULT_PRIMARY_LANG)
                : resolveLanguageCode(settings.targetLang, DEFAULT_PRIMARY_LANG);
            const profile = getLangProfile(loadedResolvedLang);
            const sourceProfile = lastSourceLang ? getLangProfile(resolveLanguageCode(lastSourceLang, DEFAULT_PRIMARY_LANG)) : profile;
            const { cues, segments, srt } = restructureJson3Subtitles(json3Data, profile, {
                stripSoundTags: settings.stripSoundTags !== false,
                sourceJson3: lastSourceJson3,
                sourceProfile,
                isTranslated: targetInfo.isTranslated
            });
            lastAiSourceCues = [];
            loadedVideoId = videoId || getCurrentVideoId();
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

    async function runGeminiProgressiveTranslation({ videoId, sourceCues, sourceSegments, targetLang, resolvedTargetLang, stripSoundTags, allowFallbackFetch, forceReload = false }) {
        const runToken = ++activeAiRunToken;
        aiWaitingSec = 0;
        const ui = getBrowserUiStrings();
        const concreteTargetLang = resolvedTargetLang || (isAutoLanguageCode(targetLang)
            ? getEffectivePrimaryLang(targetLang)
            : resolveLanguageCode(targetLang, DEFAULT_PRIMARY_LANG));
        const langMeta = getLanguageMeta(concreteTargetLang);
        const targetProfile = getLangProfile(concreteTargetLang);
        const cacheKey = `${videoId}|${concreteTargetLang}|${stripSoundTags ? '1' : '0'}`;

        await loadPersistentAiCache();
        if (runToken !== activeAiRunToken || (videoId && getCurrentVideoId() !== videoId)) return false;

        const wantSpeakerTags = shouldRequestAiSpeakerTags();
        const rawCached = forceReload ? null : aiTranslationCache.get(cacheKey);
        const cached = rawCached;
        if (cached && cached.complete && cached.map.size > 0) {
            const tagCount = cached.speakerTags ? cached.speakerTags.size : 0;
            if (wantSpeakerTags) {
                console.info('[Fix YouTube Subtitles] AI Speaker Hints (cache hit):', {
                    videoId,
                    taggedCues: tagCount,
                    totalCues: sourceCues.length,
                    note: tagCount === 0 ? 'Cached before multi-speaker hints were enabled; click Reload/Apply to fetch speaker tags.' : 'Using cached speaker tags.'
                });
                diagnostics.record('ai-speaker', `Cache hit: ${tagCount}/${sourceCues.length} tagged`);
            }
            applyTranslatedMapToActiveState(sourceCues, sourceSegments, cached.map, targetProfile, cached.speakerTags || null, cached.spokenTexts || null, videoId);
            if (cached.speakerRoster) {
                activeSpeakerRoster = String(cached.speakerRoster);
                if (lookaheadClusterer && lookaheadClusterer.aiAnchorMemory && typeof lookaheadClusterer.aiAnchorMemory.setRosterHint === 'function') {
                    lookaheadClusterer.aiAnchorMemory.setRosterHint(activeSpeakerRoster);
                }
            }
            activeUsingAi = true;
            loadedLang = targetLang;
            loadedResolvedLang = concreteTargetLang;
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
        const channelName = getChannelMeta().name;
        const videoDescription = wantSpeakerTags ? getCompactVideoDescriptionText() : '';
        const includeSportsSkip = Boolean(
            wantSpeakerTags &&
            globalThis.FixYtSubAiSpeakerHints &&
            typeof globalThis.FixYtSubAiSpeakerHints.isSportsMatchVideo === 'function' &&
            globalThis.FixYtSubAiSpeakerHints.isSportsMatchVideo(videoTitle, channelName, videoDescription)
        );
        if (wantSpeakerTags) {
            console.info('[Fix YouTube Subtitles] AI Speaker Hints active:', {
                videoId,
                descChars: videoDescription.length,
                sportsSkipMode: includeSportsSkip,
                descPreview: videoDescription.slice(0, 120)
            });
            diagnostics.record('ai-speaker', `Active (desc=${videoDescription.length}ch, sportsSkip=${includeSportsSkip})`);
        }
        const allBatches = buildPriorityBatches(sourceCues, currentSec);
        const translatedMap = cached ? new Map(cached.map) : new Map();
        const speakerTagMap = (cached && cached.speakerTags) ? new Map(cached.speakerTags) : new Map();
        const spokenTextMap = (cached && cached.spokenTexts) ? new Map(cached.spokenTexts) : new Map();
        let sharedSpeakerRoster = (cached && typeof cached.speakerRoster === 'string') ? cached.speakerRoster : '';

        // Filter out batches whose cues are already present in partial cache
        const pendingBatches = allBatches.filter(b => {
            for (let idx = b.start; idx < b.end; idx++) {
                if (!translatedMap.has(sourceCues[idx].index)) return true;
            }
            return false;
        });

        if (pendingBatches.length === 0) {
            applyTranslatedMapToActiveState(sourceCues, sourceSegments, translatedMap, targetProfile, speakerTagMap, spokenTextMap, videoId);
            activeUsingAi = true;
            loadedLang = targetLang;
            loadedResolvedLang = concreteTargetLang;
            isGenerating = false;
            turnOffNativeYouTubeCC();
            rememberAiCache(cacheKey, { map: translatedMap, speakerTags: speakerTagMap, spokenTexts: spokenTextMap, speakerRoster: sharedSpeakerRoster, complete: true }, true);
            showMiniControlNotice(ui.aiStatusLoaded, true, langMeta.short);
            updateUI();
            return true;
        }

        const getBatchIndices = (b) => {
            if (Array.isArray(b.indices)) return b.indices;
            const idxs = [];
            for (let i = b.start; i < b.end; i++) idxs.push(i);
            return idxs;
        };

        const getBatchKey = (b) => (Array.isArray(b.indices)
            ? `idx:${b.indices[0]}:${b.indices.length}:${b.missingRetryDepth || 0}`
            : `rng:${b.start}:${b.end}`);

        const makeBatchRequest = (b, requestRosterFlag = false) => {
            const rawIndices = getBatchIndices(b);
            const neededIndices = rawIndices.filter((i) => sourceCues[i] && !translatedMap.has(sourceCues[i].index));
            if (neededIndices.length === 0) {
                return Promise.resolve({ ok: true, translations: {}, speakerTags: {}, speakerRoster: '', skippedAlreadyTranslated: true });
            }
            const slice = neededIndices.map((i) => sourceCues[i]);
            const firstIdx = neededIndices[0];
            const lastIdx = neededIndices[neededIndices.length - 1];
            const includeSpeakerTagsNow = wantSpeakerTags && shouldRequestAiSpeakerTags();
            const prevContext = sourceCues.slice(Math.max(0, firstIdx - 2), firstIdx).map(c => {
                const clean = c.text.replace(/\n/g, ' ');
                const prevTag = includeSpeakerTagsNow ? speakerTagMap.get(c.index) : '';
                return prevTag ? `[${prevTag}] ${clean}` : clean;
            });
            const nextContext = sourceCues.slice(lastIdx + 1, Math.min(sourceCues.length, lastIdx + 3)).map(c => c.text.replace(/\n/g, ' '));
            const orderedKeys = getOrderedApiKeys();
            const dubbingModeNow = Boolean(supportsVoiceDubbing && settings.voiceDubEnabled);
            return sendGeminiBatchMessage({
                apiKey: orderedKeys[0] || '',
                apiKeys: orderedKeys,
                model: settings.geminiModel || DEFAULT_GEMINI_MODEL,
                targetLangName: langMeta.englishName,
                targetLangCode: concreteTargetLang,
                sourceLangCode: lastSourceLang,
                videoTitle,
                channelName,
                dubbingMode: dubbingModeNow,
                includeSpeakerTags: includeSpeakerTagsNow,
                includeSportsSkip: includeSpeakerTagsNow && includeSportsSkip,
                videoDescription: includeSpeakerTagsNow ? videoDescription : '',
                speakerRoster: includeSpeakerTagsNow ? sharedSpeakerRoster : '',
                requestRoster: Boolean(includeSpeakerTagsNow && requestRosterFlag && !sharedSpeakerRoster),
                prevContext,
                nextContext,
                cues: slice.map(c => {
                    const cleanT = c.text.replace(/\n/g, ' ');
                    if (dubbingModeNow) {
                        const dSec = Number(Math.max(0.4, (c.end || 0) - (c.start || 0)).toFixed(1));
                        return { id: c.index, t: cleanT, d: dSec };
                    }
                    return { id: c.index, t: cleanT };
                })
            });
        };

        // 1. Translate priority window around current playback position FIRST (~2-3s).
        //    If the 60s RPM window is temporarily full, serve YouTube aligned subtitles immediately
        //    so the screen is never blank, wait for reset, and auto-upgrade to Gemini AI!
        const prioBatch = pendingBatches[0];
        let prioResp = await makeBatchRequest(prioBatch, true);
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
            prioResp = await makeBatchRequest(prioBatch, true);
        }

        // Retry priority batch once cleanly (dropping roster meta) or split in half if a single blocked phrase failed it
        if (!prioResp.ok && (prioResp.code === 'parse_error' || prioResp.code === 'server_error')) {
            diagnostics.record('gemini', `Priority retry after ${prioResp.code}: ${prioResp.message || ''}`);
            prioResp = await makeBatchRequest(prioBatch, false);
        }

        if (!prioResp.ok && (prioResp.code === 'content_blocked' || prioResp.code === 'parse_error')) {
            const pIdxs = getBatchIndices(prioBatch);
            if (pIdxs.length > 8) {
                const mid = Math.ceil(pIdxs.length / 2);
                const leftResp = await makeBatchRequest({ indices: pIdxs.slice(0, mid) }, false);
                const rightResp = await makeBatchRequest({ indices: pIdxs.slice(mid) }, false);
                const recovered = {};
                const recTags = {};
                const recSpoken = {};
                for (const subResp of [leftResp, rightResp]) {
                    if (subResp && subResp.ok && subResp.translations) {
                        Object.assign(recovered, subResp.translations);
                        Object.assign(recTags, subResp.speakerTags || {});
                        Object.assign(recSpoken, subResp.spokenTexts || {});
                    }
                }
                if (Object.keys(recovered).length > 0) {
                    prioResp = {
                        ok: true,
                        translations: recovered,
                        speakerTags: recTags,
                        spokenTexts: recSpoken,
                        speakerRoster: (leftResp && leftResp.speakerRoster) || (rightResp && rightResp.speakerRoster) || ''
                    };
                }
            }
        }

        if (runToken !== activeAiRunToken || (videoId && getCurrentVideoId() !== videoId)) {
            if (runToken === activeAiRunToken) {
                isGenerating = false;
                aiWaitingSec = 0;
                updateUI();
            }
            return false;
        }

        if (!prioResp.ok) {
            console.warn('[Fix YouTube Subtitles] Gemini priority batch failed:', prioResp);
            diagnostics.record('gemini', `Priority FAILED (${prioResp.code || 'err'}): ${prioResp.message || ''}`);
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
        for (const [idStr, spoken] of Object.entries(prioResp.spokenTexts || {})) {
            if (spoken) spokenTextMap.set(Number(idStr), String(spoken));
        }
        let prioTagCount = 0;
        const prioTagBreakdown = {};
        for (const [idStr, tag] of Object.entries(prioResp.speakerTags || {})) {
            if (tag) {
                const tStr = String(tag);
                speakerTagMap.set(Number(idStr), tStr);
                prioTagCount++;
                prioTagBreakdown[tStr] = (prioTagBreakdown[tStr] || 0) + 1;
            }
        }
        if (prioResp.speakerRoster && !sharedSpeakerRoster) {
            sharedSpeakerRoster = String(prioResp.speakerRoster).slice(0, 220);
            activeSpeakerRoster = sharedSpeakerRoster;
            if (lookaheadClusterer && lookaheadClusterer.aiAnchorMemory && typeof lookaheadClusterer.aiAnchorMemory.setRosterHint === 'function') {
                lookaheadClusterer.aiAnchorMemory.setRosterHint(activeSpeakerRoster);
            }
            console.info('[Fix YouTube Subtitles] AI Speaker Roster:', sharedSpeakerRoster);
            diagnostics.record('ai-speaker', `Roster: ${sharedSpeakerRoster}`);
        }
        if (wantSpeakerTags) {
            const prioLen = getBatchIndices(prioBatch).length;
            const bdStr = Object.entries(prioTagBreakdown).map(([k, v]) => `${k}:${v}`).join(', ') || 'none';
            console.info('[Fix YouTube Subtitles] AI Speaker Priority:', { tagged: prioTagCount, batchSize: prioLen, tags: prioTagBreakdown, roster: sharedSpeakerRoster || '(none)' });
            diagnostics.record('ai-speaker', `Priority OK: ${prioTagCount}/${prioLen} tagged (${bdStr})`);
        }

        activeUsingAi = true;
        loadedLang = targetLang;
        loadedResolvedLang = concreteTargetLang;
        applyTranslatedMapToActiveState(sourceCues, sourceSegments, translatedMap, targetProfile, speakerTagMap, spokenTextMap, videoId);
        turnOffNativeYouTubeCC();
        isGenerating = false;
        showMiniControlNotice(ui.aiStatusLoaded, true, langMeta.short);
        updateUI();

        const remainingQueue = pendingBatches.slice(1);
        if (remainingQueue.length === 0) {
            rememberAiCache(cacheKey, { map: translatedMap, speakerTags: speakerTagMap, spokenTexts: spokenTextMap, speakerRoster: sharedSpeakerRoster, complete: true }, true);
            return true;
        }

        rememberAiCache(cacheKey, { map: translatedMap, speakerTags: speakerTagMap, spokenTexts: spokenTextMap, speakerRoster: sharedSpeakerRoster, complete: false }, true);

        // 2. Finish remaining batches in background with collision-free sliding-window auto-resume queue
        let sharedWaitUntil = 0;
        let rateLimitedMode = false;
        let activePaceOwner = -1;
        let inFlightCount = 0;
        let fatalStop = false;
        let allOk = true;
        const rateWaitCounts = new Map();
        const server429Counts = new Map();
        const transientErrCounts = new Map();
        const workerCount = Math.min(AI_CONCURRENCY, remainingQueue.length);

        const worker = async (workerIdx) => {
            while (!fatalStop) {
                if (runToken !== activeAiRunToken || (videoId && getCurrentVideoId() !== videoId) || !isAiModeReady()) {
                    allOk = false;
                    return;
                }

                // Once RPM guard triggers, yield non-owner workers so the live owner drains
                // the queue cleanly without 4-worker thundering-herd retries dropping batches.
                if (rateLimitedMode && activePaceOwner !== -1 && workerIdx !== activePaceOwner) {
                    return;
                }

                // Pause cleanly until the 60s rolling RPM slot reopens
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
                if (!batch) {
                    // Wait if sibling workers still have in-flight batches that might retry/split/requeue
                    if (inFlightCount > 0) {
                        const survived = await sleepWithCancel(180, runToken, videoId);
                        if (!survived) {
                            allOk = false;
                            return;
                        }
                        continue;
                    }
                    return;
                }
                const bKey = getBatchKey(batch);

                inFlightCount++;
                let resp;
                try {
                    resp = await makeBatchRequest(batch);
                } finally {
                    inFlightCount--;
                }
                if (runToken !== activeAiRunToken || (videoId && getCurrentVideoId() !== videoId) || !isAiModeReady()) {
                    allOk = false;
                    return;
                }

                if (resp.ok && resp.translations) {
                    if (!resp.skippedAlreadyTranslated) {
                        for (const [idStr, text] of Object.entries(resp.translations)) {
                            translatedMap.set(Number(idStr), text);
                        }
                        for (const [idStr, tag] of Object.entries(resp.speakerTags || {})) {
                            if (tag) speakerTagMap.set(Number(idStr), String(tag));
                        }
                        for (const [idStr, spoken] of Object.entries(resp.spokenTexts || {})) {
                            if (spoken) spokenTextMap.set(Number(idStr), String(spoken));
                        }
                        // Queue any individual cue IDs still missing from this batch so zero lines stay untranslated
                        const batchIndices = getBatchIndices(batch);
                        const missingIndices = batchIndices.filter((i) => sourceCues[i] && !translatedMap.has(sourceCues[i].index));
                        const retryDepth = batch.missingRetryDepth || 0;
                        if (missingIndices.length > 0 && retryDepth < 2) {
                            remainingQueue.push({ indices: missingIndices, missingRetryDepth: retryDepth + 1 });
                        }
                        applyTranslatedMapToActiveState(sourceCues, sourceSegments, translatedMap, targetProfile, speakerTagMap, spokenTextMap, videoId);
                        rememberAiCache(cacheKey, { map: translatedMap, speakerTags: speakerTagMap, spokenTexts: spokenTextMap, speakerRoster: sharedSpeakerRoster, complete: false }, false);
                    }
                    continue;
                }

                // Client-side RPM rolling window guard: normal pacing wait (never drops batch!)
                if (resp.code === 'rate_wait') {
                    rateLimitedMode = true;
                    if (activePaceOwner === -1) activePaceOwner = workerIdx;
                    const waits = (rateWaitCounts.get(bKey) || 0) + 1;
                    if (waits <= 40) {
                        rateWaitCounts.set(bKey, waits);
                        remainingQueue.unshift(batch);
                        const waitMs = Math.max(2000, resp.waitMs || resp.retryAfterMs || 15000);
                        sharedWaitUntil = Math.max(sharedWaitUntil, Date.now() + waitMs + 450);
                        diagnostics.record('gemini', `RPM wait (${Math.ceil(waitMs / 1000)}s) for ${bKey}`);
                        continue;
                    }
                }

                // Server HTTP 429 rate limit: back off and auto-resume up to 8 times
                if (resp.code === 'rate_limit') {
                    rateLimitedMode = true;
                    if (activePaceOwner === -1) activePaceOwner = workerIdx;
                    const tries429 = (server429Counts.get(bKey) || 0) + 1;
                    if (tries429 <= 8) {
                        server429Counts.set(bKey, tries429);
                        remainingQueue.unshift(batch);
                        const waitMs = Math.max(4000, resp.waitMs || resp.retryAfterMs || (15000 * tries429));
                        sharedWaitUntil = Math.max(sharedWaitUntil, Date.now() + Math.min(65000, waitMs) + 450);
                        diagnostics.record('gemini', `429 retry #${tries429} (${Math.ceil(waitMs / 1000)}s) for ${bKey}`);
                        continue;
                    }
                }

                // Parse or safety block on a large batch: split into two smaller halves so one flagged phrase never drops 100 cues
                if (resp.code === 'parse_error' || resp.code === 'content_blocked') {
                    const batchIndices = getBatchIndices(batch);
                    if (batchIndices.length > 20) {
                        const mid = Math.ceil(batchIndices.length / 2);
                        const left = batchIndices.slice(0, mid);
                        const right = batchIndices.slice(mid);
                        remainingQueue.unshift(
                            { indices: left, missingRetryDepth: batch.missingRetryDepth || 0 },
                            { indices: right, missingRetryDepth: batch.missingRetryDepth || 0 }
                        );
                        diagnostics.record('gemini', `Split batch ${bKey} (${batchIndices.length} -> ${left.length}+${right.length}) after ${resp.code}`);
                        continue;
                    }
                    if (resp.code === 'content_blocked') {
                        diagnostics.record('gemini', `Skipped safety-filtered small batch ${bKey}`);
                        allOk = false;
                        continue;
                    }
                }

                // Transient server / network / small parse errors: short backoff retry up to 3 times
                if (resp.code === 'server_error' || resp.code === 'network' || resp.code === 'parse_error') {
                    const errTries = (transientErrCounts.get(bKey) || 0) + 1;
                    if (errTries <= 3) {
                        transientErrCounts.set(bKey, errTries);
                        remainingQueue.unshift(batch);
                        const backoffMs = 2000 * errTries;
                        sharedWaitUntil = Math.max(sharedWaitUntil, Date.now() + backoffMs);
                        diagnostics.record('gemini', `Retry #${errTries} (${resp.code}) for ${bKey}`);
                        continue;
                    }
                }

                if (resp.code === 'daily_limit' || resp.code === 'invalid_key') {
                    fatalStop = true;
                    allOk = false;
                    diagnostics.record('gemini', `Stopped background queue: ${resp.code}`);
                    return;
                }

                diagnostics.record('gemini', `Batch permanently failed (${resp.code || 'unknown'}) for ${bKey}`);
                allOk = false;
            }
        };

        Promise.all(Array.from({ length: workerCount }, (_v, idx) => worker(idx))).then(() => {
            aiWaitingSec = 0;
            if (runToken !== activeAiRunToken || (videoId && getCurrentVideoId() !== videoId)) return;
            const isComplete = allOk && remainingQueue.length === 0 && translatedMap.size >= sourceCues.length;
            rememberAiCache(cacheKey, { map: translatedMap, speakerTags: speakerTagMap, spokenTexts: spokenTextMap, speakerRoster: sharedSpeakerRoster, complete: isComplete }, true);
            updateUI();
            const tagBreakdown = {};
            for (const tag of speakerTagMap.values()) {
                tagBreakdown[tag] = (tagBreakdown[tag] || 0) + 1;
            }
            console.info('[Fix YouTube Subtitles] Gemini AI completed', {
                videoId,
                targetLang,
                translated: translatedMap.size,
                total: sourceCues.length,
                complete: isComplete,
                aiPhonetics: spokenTextMap.size,
                aiSpeakerHints: wantSpeakerTags ? { roster: sharedSpeakerRoster || '(none)', tagged: speakerTagMap.size, tags: tagBreakdown } : 'off'
            });
            if (wantSpeakerTags) {
                diagnostics.record('ai-speaker', `Done: ${speakerTagMap.size}/${sourceCues.length} tagged (${JSON.stringify(tagBreakdown)})`);
            }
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
        const genToken = ++activeGenerateRunToken;
        activeAiRunToken++;
        const langMeta = getLanguageMeta(settings.targetLang);
        const startVideoId = getCurrentVideoId();
        currentVideoId = startVideoId;
        const isStaleRun = () => genToken !== activeGenerateRunToken || (startVideoId && getCurrentVideoId() !== startVideoId);

        isGenerating = true;
        saveSettings({ subtitlesVisible: true });
        showStatusBanner(isAiModeReady() ? `✨ ${ui.aiStatusTranslating}` : `⏳ ${ui.statusFetching}`);
        updateUI();

        try {
            let timedTextResult = await captureTimedTextUrl(startVideoId, false, () => {
                if (isGenerating && !isStaleRun()) {
                    showStatusBanner(`⏳ ${ui.statusWaitingInit}`);
                }
            });
            if (isStaleRun()) return;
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

            const playerMeta = isAutoLanguageCode(settings.targetLang)
                ? await resolvePlayerResponseMetaAsync(startVideoId)
                : getPagePlayerMeta(startVideoId);
            if (isStaleRun()) return;

            const targetInfo = buildTargetTimedTextUrl(timedTextResult, settings.targetLang, playerMeta);
            lastIsTranslated = targetInfo.isTranslated;
            lastSourceLang = targetInfo.origLang || '';
            const resolvedInitialLang = isAutoLanguageCode(settings.targetLang)
                ? resolveLanguageCode(targetInfo.resolvedLang || targetInfo.origLang, DEFAULT_PRIMARY_LANG)
                : resolveLanguageCode(settings.targetLang, DEFAULT_PRIMARY_LANG);

            // Optional Gemini AI path: translate clean original-language cues while keeping 100% original ms timing
            if (isAiModeReady() && targetInfo.isTranslated) {
                const sourceUrl = buildSourceTimedTextUrl(timedTextResult);
                let srcRes = await fetchYouTubeResource(sourceUrl);
                if (isStaleRun()) return;
                if (!srcRes.ok) {
                    timedTextResult = await captureTimedTextUrl(startVideoId, true);
                    if (isStaleRun()) return;
                    if (typeof timedTextResult !== 'string') {
                        showStatusBanner(`❌ ${ui.statusNoNetwork}`, 4500);
                        return;
                    }
                    srcRes = await fetchYouTubeResource(buildSourceTimedTextUrl(timedTextResult));
                    if (isStaleRun()) return;
                    if (!srcRes.ok) throw new Error(`HTTP ${srcRes.status}`);
                }

                const srcBody = await srcRes.text();
                if (isStaleRun()) return;
                if (!srcBody) {
                    showStatusBanner(`❌ ${ui.statusEmpty}`, 4500);
                    return;
                }

                const sourceJson3 = JSON.parse(srcBody);
                lastSourceJson3 = sourceJson3;
                lastRawJson3 = null;

                const sourceProfile = targetInfo.origLang
                    ? getLangProfile(resolveLanguageCode(targetInfo.origLang, DEFAULT_PRIMARY_LANG))
                    : getLangProfile('en');
                const srcResult = restructureJson3Subtitles(sourceJson3, sourceProfile, {
                    stripSoundTags: settings.stripSoundTags !== false
                });

                if (!srcResult || !srcResult.cues || srcResult.cues.length === 0) {
                    showStatusBanner(`❌ ${ui.statusEmpty}`, 4000);
                    return;
                }

                // Hand off generating state cleanly to progressive Gemini runner (with automatic YouTube fallback)
                loadedResolvedLang = resolvedInitialLang;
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
                    resolvedTargetLang: resolvedInitialLang,
                    stripSoundTags: settings.stripSoundTags !== false,
                    allowFallbackFetch: true,
                    forceReload: Boolean(forceReload)
                });
                return;
            }

            // Standard built-in YouTube translation + source-aligned path (zero API key needed)
            let fetched = await fetchCaptionPair(timedTextResult, settings.targetLang, playerMeta);
            if (isStaleRun()) return;
            if (!fetched.targetRes.ok) {
                // Retry fresh capture once in case cached PO token expired
                timedTextResult = await captureTimedTextUrl(startVideoId, true);
                if (isStaleRun()) return;
                if (typeof timedTextResult !== 'string') {
                    showStatusBanner(`❌ ${ui.statusNoNetwork}`, 4500);
                    return;
                }
                fetched = await fetchCaptionPair(timedTextResult, settings.targetLang, playerMeta);
                if (isStaleRun()) return;
                if (!fetched.targetRes.ok) throw new Error(`HTTP ${fetched.targetRes.status}`);
            }

            const textBody = await fetched.targetRes.text();
            if (isStaleRun()) return;
            if (!textBody) {
                showStatusBanner(`❌ ${ui.statusEmpty}`, 4500);
                return;
            }

            const json3Data = JSON.parse(textBody);
            lastRawJson3 = json3Data;
            lastSourceJson3 = fetched.sourceJson3;
            lastSourceLang = fetched.origLang || '';
            lastIsTranslated = fetched.isTranslated;
            activeUsingAi = false;
            loadedLang = settings.targetLang;
            loadedResolvedLang = isAutoLanguageCode(settings.targetLang)
                ? resolveLanguageCode(fetched.resolvedLang || fetched.origLang, DEFAULT_PRIMARY_LANG)
                : resolveLanguageCode(settings.targetLang, DEFAULT_PRIMARY_LANG);

            const profile = getLangProfile(loadedResolvedLang);
            const sourceProfile = fetched.origLang
                ? getLangProfile(resolveLanguageCode(fetched.origLang, DEFAULT_PRIMARY_LANG))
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
                resolvedLang: loadedResolvedLang,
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
                loadedVideoId = '';
                showStatusBanner(`❌ ${ui.statusEmpty}`, 4000);
                return;
            }

            lastAiSourceCues = [];
            loadedVideoId = startVideoId || getCurrentVideoId();
            activeCues = cues;
            activeSegments = segments;
            lastSrtCache = srt;
            lastKaraokeKey = '';
            lastDualRenderKey = '';
            lastPlainRenderKey = '';
            scheduleSubtitleTick();

            if (settings.dualEnabled) {
                ensureSecondaryTrackLoaded();
            } else {
                clearDualTrackState();
            }

            turnOffNativeYouTubeCC();

            const resolvedMeta = getLanguageMeta(loadedResolvedLang);
            const noticeBadge = isAutoLanguageCode(settings.targetLang)
                ? `${langMeta.short} · ${resolvedMeta.short}`
                : langMeta.short;
            showMiniControlNotice(ui.statusLoaded, false, noticeBadge);
        } catch (err) {
            console.error('[Fix YouTube Subtitles]', err);
            if (!isStaleRun()) {
                showStatusBanner(`❌ ${err.message}`, 4500);
            }
        } finally {
            if (genToken === activeGenerateRunToken) {
                isGenerating = false;
                updateUI();
            }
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
            span.className = settings.wordLookupEnabled ? 'fys-karaoke-word fys-word-hit' : 'fys-karaoke-word';
            span.textContent = w.word;
            if (settings.wordLookupEnabled) {
                span.dataset.fysWord = w.word;
                span.dataset.fysLang = getEffectivePrimaryLang();
            }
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
        keyParts.push(settings.wordLookupEnabled ? 'wl:1' : 'wl:0');
        return { frag, key: keyParts.join('|') };
    }

    function renderKaraokeDom(textEl, visibleWords, currentTime, profile, maxLinePx, fontPx) {
        const { frag, key } = buildKaraokeFragment(visibleWords, currentTime, profile, true, maxLinePx, fontPx);
        if (key !== lastKaraokeKey) {
            lastKaraokeKey = key;
            textEl.dataset.fysRenderedKey = '';
            textEl.textContent = '';
            textEl.appendChild(frag);
        }
    }

    // Continuation ellipsis helpers are provided by globalThis.FixYtSubHelpers (src/subtitle-helpers.js)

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
                    const dispWords = applyContinuationEllipsisToWords(dualSegments, activeIdx, words, Boolean(settings.continuationEllipsis));
                    const built = buildKaraokeFragment(getVisibleWordWindow(dispWords, currentTime), currentTime, primaryProfile, true, primaryMaxPx, settings.fontSize);
                    primaryFrag = built.frag;
                    primaryKey = `k:${activeIdx}:${built.key}`;
                    hasPrimary = true;
                } else if (seg.text) {
                    const dispSegText = formatDisplayCueText(dualSegments, activeIdx, Boolean(settings.continuationEllipsis));
                    primaryPlain = wrapLineSnugly(dispSegText, settings.fontSize, primaryMaxPx, primaryProfile);
                    primaryKey = `p:${activeIdx}:${primaryPlain}`;
                    hasPrimary = Boolean(primaryPlain);
                }
            }
        } else {
            activeIdx = findActiveCueIndex(dualCues, currentTime);
            if (activeIdx !== -1) {
                const dispCueText = formatDisplayCueText(dualCues, activeIdx, Boolean(settings.continuationEllipsis));
                primaryPlain = wrapLineSnugly(dispCueText, settings.fontSize, primaryMaxPx, primaryProfile);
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
            lastPlainRenderKey = '';
            return;
        }

        const order = normalizeDualOrder(settings.dualOrder);
        const secColor = normalizeHexColor(settings.dualSecondaryColor, STORAGE_DEFAULTS.dualSecondaryColor);
        const widthBucket = Math.round(primaryMaxPx / 16);
        const wlFlag = settings.wordLookupEnabled ? 1 : 0;
        const dualKey = `${order}|${secColor}|${secScale}|${settings.fontSize}|${widthBucket}|${wlFlag}|${primaryKey}|${secText}`;

        if (dualKey !== lastDualRenderKey) {
            lastDualRenderKey = dualKey;
            lastKaraokeKey = '';
            textEl.dataset.fysRenderedKey = '';
            const stack = document.createElement('div');
            stack.className = 'fys-dual-stack';
            const useLookup = Boolean(settings.wordLookupEnabled && wordLookup && typeof wordLookup.renderClickableText === 'function');
            const primaryLangCode = getEffectivePrimaryLang();
            const secondaryLangCode = normalizeDualLang(settings.dualLang, primaryLangCode);

            let primaryDiv = null;
            if (hasPrimary) {
                primaryDiv = document.createElement('div');
                primaryDiv.className = 'fys-dual-line fys-dual-primary';
                primaryDiv.dir = primaryProfile.dir;
                if (primaryFrag) primaryDiv.appendChild(primaryFrag);
                else if (useLookup) wordLookup.renderClickableText(primaryDiv, primaryPlain, primaryPlain, primaryLangCode);
                else primaryDiv.textContent = primaryPlain;
            }

            let secDiv = null;
            if (secText) {
                secDiv = document.createElement('div');
                secDiv.className = 'fys-dual-line fys-dual-secondary';
                secDiv.dir = dualProfile.dir;
                secDiv.style.color = secColor;
                secDiv.style.fontSize = `${secFontPx}px`;
                if (useLookup) wordLookup.renderClickableText(secDiv, secText, rawSecText || secText, secondaryLangCode);
                else secDiv.textContent = secText;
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

    //----------------------------------------
    // EXPERIMENTAL TURKISH NEURAL VOICE DUBBING & VOCAL-POCKET DUCKING
    //----------------------------------------
    function detectVoiceDubSupport() {
        if (typeof compat.isFirefoxRuntime === 'function' && compat.isFirefoxRuntime()) return false;
        try {
            if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getManifest === 'function') {
                const mf = chrome.runtime.getManifest();
                if (mf && Array.isArray(mf.permissions)) {
                    return mf.permissions.includes('offscreen');
                }
            }
        } catch (e) { }
        return true;
    }

    const supportsVoiceDubbing = detectVoiceDubSupport();
    const SpeakerDetectorApi = (typeof globalThis !== 'undefined' && globalThis.FixYtSubSpeakerDetector) ? globalThis.FixYtSubSpeakerDetector : null;
    const videoAudioGraphMap = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
    const activeVocalDuckGraphs = new Set();
    const dubHookedVideos = typeof WeakSet !== 'undefined' ? new WeakSet() : null;
    let dubPlayGen = 0;
    let lastSpokenCueIdx = -1;
    let lastSpokenUnitText = '';
    let lastDubLoopTime = -1;
    let lastDubLoopWallMs = 0;
    let wasDubVideoPaused = false;
    let dubClipPlaying = false;
    let dubEngineReady = false;
    let dubEnginePreparing = false;
    let dubReadyEp = '';
    let dubReadyLabel = '';
    let appliedDubVoice = 'm1';
    let appliedDubVocalRemoval = false;
    let dubDuckReleaseTimer = null;
    let dubVolSaveTimer = null;
    const MAX_DUB_PREFETCH_KEYS = 48;
    const dubPrefetchedKeys = new Set();
    let cachedDubSourceCues = null;
    let cachedDubUnitsProfileKey = '';
    let cachedDubUnits = [];

    function getConfiguredVoiceOrders() {
        return {
            male: normalizeDubVoiceOrder(settings.dubMaleOrder, 'male'),
            female: normalizeDubVoiceOrder(settings.dubFemaleOrder, 'female')
        };
    }

    let speakerTracker = SpeakerDetectorApi ? new SpeakerDetectorApi.SpeakerVoiceTracker(settings.dubVoice, getConfiguredVoiceOrders(), settings.dubGenderMode) : null;
    let mseTimeline = (SpeakerDetectorApi && SpeakerDetectorApi.MseAudioTimeline) ? new SpeakerDetectorApi.MseAudioTimeline(220) : null;
    let lookaheadClusterer = (SpeakerDetectorApi && SpeakerDetectorApi.LookaheadSpeakerClusterer) ? new SpeakerDetectorApi.LookaheadSpeakerClusterer(settings.dubVoice, getConfiguredVoiceOrders(), settings.dubGenderMode) : null;
    let mseDecodeCtx = null;
    let mseDecodeStereoCtx = null;
    let mseDecodeChain = Promise.resolve();
    let lookaheadJobInFlight = false;
    let lookaheadRunEpoch = 0;
    let lookaheadRetryTimer = null;
    let mseTimelineEpoch = 0;
    const lookaheadSettledUnits = new Set();
    let autoDetectedVoiceId = '';
    let lastSpeakerSampleAtMs = 0;
    let autoProbeCueIdx = -1;
    let autoProbeStartMs = 0;
    let speakerTimeBuf = null;
    let speakerFreqBuf = null;

    // Experimental MDX-Net (UVR-MDX-NET-Inst_Main) lookahead vocal removal state
    const MDX_SR = 44100;
    const MDX_SLOT_STEP_SEC = 5.45;
    const MDX_CHUNK_SAMPLES = 261120; // 1024 * 255 (~5.9211s at 44.1 kHz)
    const MDX_CHUNK_SEC = MDX_CHUNK_SAMPLES / MDX_SR;
    let mdxReady = false;
    let mdxPreparing = false;
    let mdxStatusText = '';
    let mdxJobInFlight = false;
    let mdxRunEpoch = 0;
    const mdxRawSegments = [];
    const mdxInstSlots = new Map();
    const mdxInFlightSlots = new Set();
    const mdxFailedSlots = new Map();
    let mdxLastScanAtMs = 0;
    let mdxDisposeTimer = null;
    let mdxActiveSource = null;
    let mdxActiveSrcGain = null;
    let mdxActiveSlotIdx = -1;
    let mdxActiveStartedCtxTime = 0;
    let mdxActiveStartOffsetSec = 0;
    let mdxActiveRate = 1;
    let mdxActiveOnVideo = false;

    function syncMseTapControl(forceReset = false) {
        if (typeof window === 'undefined' || typeof window.postMessage !== 'function') return;
        const needSpeakerTap = Boolean(settings.dubAutoVoice && mseTimeline);
        const needVocalRemovalTap = Boolean(settings.dubVocalRemoval);
        const enabled = Boolean(supportsVoiceDubbing && settings.voiceDubEnabled && (needSpeakerTap || needVocalRemovalTap));
        try {
            window.postMessage({
                source: 'fys-ext',
                type: 'FYS_MSE_TAP_CONTROL',
                enabled,
                reset: Boolean(forceReset)
            }, '*');
        } catch (e) { }
    }

    function stopMdxInstrumentalPlayback(video, restoreOriginal = true) {
        const prevSrc = mdxActiveSource;
        const prevGain = mdxActiveSrcGain;
        mdxActiveSource = null;
        mdxActiveSrcGain = null;
        mdxActiveSlotIdx = -1;
        mdxActiveStartedCtxTime = 0;
        mdxActiveStartOffsetSec = 0;
        const wasActive = mdxActiveOnVideo;
        mdxActiveOnVideo = false;

        const vid = video || document.querySelector('video');
        const g = vid && videoAudioGraphMap ? videoAudioGraphMap.get(vid) : null;
        const ctx = g && g.ctx ? g.ctx : null;
        if (prevSrc) {
            if (prevGain && ctx) {
                try {
                    const now = ctx.currentTime;
                    prevGain.gain.cancelScheduledValues(now);
                    prevGain.gain.setValueAtTime(prevGain.gain.value, now);
                    prevGain.gain.linearRampToValueAtTime(0, now + 0.025);
                    prevSrc.stop(now + 0.03);
                } catch (_e) {
                    try { prevSrc.stop(0); } catch (_e2) { }
                }
            } else {
                try { prevSrc.stop(0); } catch (_e) { }
            }
        }
        if (g && g.mode === 'webaudio' && g.mdxInstGain && ctx) {
            g.lastTargetInstGain = 0;
            try {
                const now = ctx.currentTime;
                g.mdxInstGain.gain.cancelScheduledValues(now);
                g.mdxInstGain.gain.setValueAtTime(g.mdxInstGain.gain.value, now);
                g.mdxInstGain.gain.linearRampToValueAtTime(0, now + 0.035);
            } catch (_e) { }
        }
        if (wasActive && restoreOriginal && g && g.mode === 'webaudio' && ctx) {
            // Re-apply standard ducking/restore state cleanly when handing audio back to original <video>
            const prevDucked = Boolean(g.isDucked);
            g.isDucked = !prevDucked;
            setVideoDubDucking(vid, prevDucked);
        }
    }

    function resetMdxVocalRemovalState(clearRaw = true) {
        mdxRunEpoch += 1;
        mdxJobInFlight = false;
        mdxLastScanAtMs = 0;
        if (mdxDisposeTimer) {
            clearTimeout(mdxDisposeTimer);
            mdxDisposeTimer = null;
        }
        mdxInFlightSlots.clear();
        mdxFailedSlots.clear();
        mdxInstSlots.clear();
        if (clearRaw) {
            mdxRawSegments.length = 0;
        }
        stopMdxInstrumentalPlayback(document.querySelector('video'), true);
    }

    function addMdxRawStereoSegment(startSec, audioBuf, videoTime) {
        if (!audioBuf || audioBuf.length < 256) return;
        const sr = audioBuf.sampleRate || MDX_SR;
        const ch0 = audioBuf.getChannelData(0);
        const ch1 = audioBuf.numberOfChannels > 1 ? audioBuf.getChannelData(1) : ch0;
        let left;
        let right;
        if (sr === MDX_SR) {
            left = new Float32Array(ch0);
            right = new Float32Array(ch1);
        } else {
            const ratio = sr / MDX_SR;
            const outLen = Math.max(1, Math.round(ch0.length / ratio));
            left = new Float32Array(outLen);
            right = new Float32Array(outLen);
            const maxIdx = ch0.length - 1;
            for (let i = 0; i < outLen; i += 1) {
                const pos = i * ratio;
                const i0 = Math.min(maxIdx, Math.floor(pos));
                const i1 = Math.min(maxIdx, i0 + 1);
                const frac = pos - i0;
                left[i] = ch0[i0] + (ch0[i1] - ch0[i0]) * frac;
                right[i] = ch1[i0] + (ch1[i1] - ch1[i0]) * frac;
            }
        }
        const durSec = left.length / MDX_SR;
        const endSec = startSec + durSec;
        // Replace overlapping duplicate segment if YouTube re-appended same timestamp
        for (let i = mdxRawSegments.length - 1; i >= 0; i -= 1) {
            if (Math.abs(mdxRawSegments[i].startSec - startSec) < 0.08) {
                mdxRawSegments.splice(i, 1);
            }
        }
        mdxRawSegments.push({ startSec, endSec, left, right });
        mdxRawSegments.sort((a, b) => a.startSec - b.startSec);

        if (mdxFailedSlots.size > 0) {
            const sFirst = Math.max(0, Math.floor((startSec - 0.5) / MDX_SLOT_STEP_SEC));
            const sLast = Math.max(sFirst, Math.floor(endSec / MDX_SLOT_STEP_SEC));
            for (let s = sFirst; s <= sLast; s += 1) {
                mdxFailedSlots.delete(s);
            }
        }

        // Keep compact rolling window around playback head so stereo RAM stays bounded (~10 MB max)
        const minKeep = Math.max(0, (Number.isFinite(videoTime) ? videoTime : 0) - 8);
        while (mdxRawSegments.length > 10 && mdxRawSegments[0].endSec < minKeep) {
            mdxRawSegments.shift();
        }
        while (mdxRawSegments.length > 18) {
            mdxRawSegments.shift();
        }
    }

    function extractMdxRawSlot(startSec, durationSec) {
        const totalSamples = Math.min(MDX_CHUNK_SAMPLES, Math.max(4096, Math.round(durationSec * MDX_SR)));
        const endSec = startSec + totalSamples / MDX_SR;
        const spans = [];
        let coveredSamples = 0;
        let lastCoveredEnd = 0;
        let minDst = totalSamples;
        let maxDst = 0;

        // Collect overlap spans before allocating 2.1 MB stereo Float32 buffers
        for (let i = 0; i < mdxRawSegments.length; i += 1) {
            const seg = mdxRawSegments[i];
            if (seg.endSec <= startSec || seg.startSec >= endSec) continue;
            const ovStart = Math.max(startSec, seg.startSec);
            const ovEnd = Math.min(endSec, seg.endSec);
            const dstOff = Math.max(0, Math.round((ovStart - startSec) * MDX_SR));
            const srcOff = Math.max(0, Math.round((ovStart - seg.startSec) * MDX_SR));
            const count = Math.min(
                totalSamples - dstOff,
                seg.left.length - srcOff,
                Math.max(0, Math.round((ovEnd - ovStart) * MDX_SR))
            );
            if (count <= 0) continue;
            spans.push({ seg, srcOff, dstOff, count });
            minDst = Math.min(minDst, dstOff);
            maxDst = Math.max(maxDst, dstOff + count);
            const effStart = Math.max(dstOff, lastCoveredEnd);
            if (dstOff + count > effStart) {
                coveredSamples += (dstOff + count) - effStart;
                lastCoveredEnd = dstOff + count;
            }
        }
        const coverage = coveredSamples / totalSamples;
        const maxLeadGapSamples = Math.round(0.25 * MDX_SR);
        const maxTailGapSamples = Math.round(0.35 * MDX_SR);
        if (coverage < 0.85 || minDst > maxLeadGapSamples || (totalSamples - maxDst) > maxTailGapSamples) {
            return null;
        }

        const left = new Float32Array(totalSamples);
        const right = new Float32Array(totalSamples);
        for (let i = 0; i < spans.length; i += 1) {
            const sp = spans[i];
            left.set(sp.seg.left.subarray(sp.srcOff, sp.srcOff + sp.count), sp.dstOff);
            right.set(sp.seg.right.subarray(sp.srcOff, sp.srcOff + sp.count), sp.dstOff);
        }
        return { left, right, samples: totalSamples };
    }

    function encodeStereoToInt16Base64(left, right) {
        const len = Math.min(left.length, right.length);
        const i16 = new Int16Array(len * 2);
        for (let i = 0; i < len; i += 1) {
            const l = left[i] >= 1 ? 32767 : (left[i] <= -1 ? -32768 : Math.round(left[i] * 32767));
            const r = right[i] >= 1 ? 32767 : (right[i] <= -1 ? -32768 : Math.round(right[i] * 32767));
            i16[i * 2] = l;
            i16[i * 2 + 1] = r;
        }
        const u8 = new Uint8Array(i16.buffer, i16.byteOffset, i16.byteLength);
        const chunks = [];
        for (let i = 0; i < u8.length; i += 8192) {
            chunks.push(String.fromCharCode.apply(null, u8.subarray(i, Math.min(u8.length, i + 8192))));
        }
        return btoa(chunks.join(''));
    }

    function decodeStereoInt16Base64ToAudioBuffer(ctx, b64, sampleRate) {
        if (!ctx || typeof b64 !== 'string' || !b64) return null;
        const bin = atob(b64);
        const byteLen = bin.length & ~3;
        if (byteLen < 4) return null;
        const u8 = new Uint8Array(byteLen);
        for (let i = 0; i < byteLen; i += 1) u8[i] = bin.charCodeAt(i);
        const i16 = new Int16Array(u8.buffer);
        const frames = i16.length >> 1;
        const audioBuf = ctx.createBuffer(2, frames, sampleRate || MDX_SR);
        const outL = audioBuf.getChannelData(0);
        const outR = audioBuf.getChannelData(1);
        for (let i = 0; i < frames; i += 1) {
            outL[i] = i16[i * 2] / 32768.0;
            outR[i] = i16[i * 2 + 1] / 32768.0;
        }
        return audioBuf;
    }

    function prepareMdxVocalRemover(showNotice) {
        if (!supportsVoiceDubbing || !settings.voiceDubEnabled || !settings.dubVocalRemoval) return;
        if (mdxDisposeTimer) {
            clearTimeout(mdxDisposeTimer);
            mdxDisposeTimer = null;
        }
        if (mdxReady || mdxPreparing) return;
        mdxPreparing = true;
        mdxStatusText = 'MDX-Net kontrol ediliyor...';
        updateUI();
        sendDubMessage({ type: 'DUB_MDX_PREPARE' }).then((res) => {
            mdxPreparing = false;
            if (!settings.voiceDubEnabled || !settings.dubVocalRemoval) {
                mdxStatusText = '';
                updateUI();
                return;
            }
            if (res && res.ok) {
                mdxReady = true;
                mdxStatusText = 'Hazır · Vokalsiz arka plan (WebGPU)';
                updateUI();
                if (showNotice) {
                    showMiniControlNotice('AI Vokal Silme (MDX-Net) hazır', false, 'GPU', 2200);
                }
                const vid = document.querySelector('video');
                if (vid) scheduleMdxSeparationScan(vid, false);
                return;
            }
            mdxReady = false;
            const errMsg = (res && res.message) || 'MDX-Net başlatılamadı (WebGPU gerekli)';
            mdxStatusText = errMsg;
            saveSettings({ dubVocalRemoval: false });
            syncMseTapControl(false);
            updateUI();
            if (showNotice) {
                showMiniControlNotice(errMsg, true, 'MDX', 4200);
            }
        });
    }

    function scheduleMdxSeparationScan(video, fromRaf = false) {
        if (!supportsVoiceDubbing || !settings.voiceDubEnabled || !settings.dubVocalRemoval || !mdxReady || mdxJobInFlight || lastAdPlayingState) {
            return;
        }
        const nowMs = Date.now();
        if (fromRaf && (nowMs - mdxLastScanAtMs) < 150) {
            return;
        }
        mdxLastScanAtMs = nowMs;

        const vid = video || document.querySelector('video');
        if (!vid) return;
        const curTime = Math.max(0, vid.currentTime || 0);
        const curSlot = Math.floor(curTime / MDX_SLOT_STEP_SEC);
        const isPerf = Boolean(settings.dubPerformanceMode);
        const minKeepSlot = curSlot - (isPerf ? 1 : 2);
        const maxKeepSlot = curSlot + (isPerf ? 2 : 8);
        const maxLookaheadOffset = isPerf ? 1 : 3;

        // Evict stale separated slots and old failure entries outside playback window
        for (const k of Array.from(mdxInstSlots.keys())) {
            if (k < minKeepSlot || k > maxKeepSlot) {
                mdxInstSlots.delete(k);
            }
        }
        if (mdxFailedSlots.size > 0) {
            for (const k of Array.from(mdxFailedSlots.keys())) {
                if (k < minKeepSlot || k > maxKeepSlot) {
                    mdxFailedSlots.delete(k);
                }
            }
        }

        // Prioritize current slot first, then up to maxLookaheadOffset slots ahead
        let targetSlot = -1;
        let slotPayload = null;
        for (let offset = 0; offset <= maxLookaheadOffset; offset += 1) {
            const cand = curSlot + offset;
            if (mdxInstSlots.has(cand) || mdxInFlightSlots.has(cand) || (mdxFailedSlots.get(cand) || 0) >= 2) continue;
            const slotStart = cand * MDX_SLOT_STEP_SEC;
            const extracted = extractMdxRawSlot(slotStart, MDX_CHUNK_SEC);
            if (extracted) {
                targetSlot = cand;
                slotPayload = extracted;
                break;
            }
        }
        if (targetSlot < 0 || !slotPayload) return;

        const jobEpoch = mdxRunEpoch;
        const slotStart = targetSlot * MDX_SLOT_STEP_SEC;
        mdxJobInFlight = true;
        mdxInFlightSlots.add(targetSlot);
        const b64 = encodeStereoToInt16Base64(slotPayload.left, slotPayload.right);

        sendDubMessage({
            type: 'DUB_MDX_SEPARATE',
            pcmB64: b64,
            sampleRate: MDX_SR,
            slotIdx: targetSlot,
            startSec: slotStart,
            outSamples: slotPayload.samples
        }).then((res) => {
            if (jobEpoch !== mdxRunEpoch) return;
            mdxJobInFlight = false;
            mdxInFlightSlots.delete(targetSlot);
            if (!settings.voiceDubEnabled || !settings.dubVocalRemoval) return;
            if (res && res.ok && res.pcmB64) {
                mdxFailedSlots.delete(targetSlot);
                const liveVid = document.querySelector('video');
                const g = liveVid ? ensureVideoVocalDucker(liveVid) : null;
                const audioCtx = (g && g.ctx) || getMseDecodeContext(true);
                const instBuf = decodeStereoInt16Base64ToAudioBuffer(audioCtx, res.pcmB64, res.sampleRate || MDX_SR);
                if (instBuf) {
                    mdxInstSlots.set(targetSlot, {
                        slotIdx: targetSlot,
                        startSec: slotStart,
                        endSec: slotStart + instBuf.duration,
                        buffer: instBuf
                    });
                    if (res.inferMs) {
                        mdxStatusText = `Aktif · ${res.inferMs}ms/6sn (WebGPU)`;
                        updateUI();
                    }
                    if (liveVid && !liveVid.paused) {
                        syncMdxInstrumentalPlayback(liveVid, dubClipPlaying);
                    }
                }
            } else if (res && res.reason === 'infer_failed') {
                mdxStatusText = `Hata: ${String(res.message || 'WebGPU').slice(0, 48)}`;
                updateUI();
                return;
            } else {
                const fails = (mdxFailedSlots.get(targetSlot) || 0) + 1;
                mdxFailedSlots.set(targetSlot, fails);
                if (res && res.reason === 'not_ready') {
                    mdxReady = false;
                    return;
                }
                if (fails >= 2) return;
            }
            // Chain to next lookahead slot while MSE chunks are available
            const nextVid = document.querySelector('video');
            if (nextVid && settings.voiceDubEnabled && settings.dubVocalRemoval && mdxReady) {
                setTimeout(() => scheduleMdxSeparationScan(nextVid, false), settings.dubPerformanceMode ? 80 : 20);
            }
        }).catch(() => {
            if (jobEpoch !== mdxRunEpoch) return;
            mdxJobInFlight = false;
            mdxInFlightSlots.delete(targetSlot);
            mdxFailedSlots.set(targetSlot, (mdxFailedSlots.get(targetSlot) || 0) + 1);
        });
    }

    function syncMdxInstrumentalPlayback(video, isDubSpeaking) {
        if (!supportsVoiceDubbing || !settings.voiceDubEnabled || !settings.dubVocalRemoval || !mdxReady || lastAdPlayingState || !video || video.paused || video.ended) {
            if (mdxActiveOnVideo || mdxActiveSource) {
                stopMdxInstrumentalPlayback(video, true);
            }
            return false;
        }
        const g = ensureVideoVocalDucker(video);
        if (!g || g.mode !== 'webaudio' || !g.ctx || !g.mdxInstGain) {
            if (mdxActiveOnVideo || mdxActiveSource) stopMdxInstrumentalPlayback(video, true);
            return false;
        }

        const t = Math.max(0, video.currentTime || 0);
        const rate = Math.max(0.5, Math.min(2.0, video.playbackRate || 1));
        const slotIdx = Math.floor(t / MDX_SLOT_STEP_SEC);
        const slot = mdxInstSlots.get(slotIdx);
        if (!slot || !slot.buffer) {
            // Slot not separated yet (e.g. right after seek): fall back smoothly to normal ducking
            if (mdxActiveOnVideo || mdxActiveSource) {
                stopMdxInstrumentalPlayback(video, true);
            }
            return false;
        }

        const ctx = g.ctx;
        if (ctx.state === 'suspended') {
            ctx.resume().catch(() => { });
        }
        const now = ctx.currentTime;
        const targetOffset = Math.max(0, Math.min(Math.max(0, slot.buffer.duration - 0.05), t - slot.startSec));

        // Mute original video vocals+music while vocal-free instrumental track plays
        if (!mdxActiveOnVideo) {
            mdxActiveOnVideo = true;
            try {
                g.duckGain.gain.cancelScheduledValues(now);
                g.duckGain.gain.setValueAtTime(g.duckGain.gain.value, now);
                g.duckGain.gain.linearRampToValueAtTime(0.0001, now + 0.045);
                g.vocalFilter.gain.cancelScheduledValues(now);
                g.vocalFilter.gain.setValueAtTime(g.vocalFilter.gain.value, now);
                g.vocalFilter.gain.linearRampToValueAtTime(0, now + 0.045);
            } catch (_e) { }
        }

        const vidVol = video.muted ? 0 : (Number.isFinite(video.volume) ? Math.max(0, Math.min(1, video.volume)) : 1);
        const targetInstGain = (isDubSpeaking ? 0.62 : 0.95) * vidVol;
        try {
            const prevTarget = Number.isFinite(g.lastTargetInstGain) ? g.lastTargetInstGain : -1;
            if (Math.abs(prevTarget - targetInstGain) > 0.015) {
                g.lastTargetInstGain = targetInstGain;
                g.mdxInstGain.gain.cancelScheduledValues(now);
                g.mdxInstGain.gain.setValueAtTime(g.mdxInstGain.gain.value, now);
                g.mdxInstGain.gain.linearRampToValueAtTime(targetInstGain, now + (isDubSpeaking ? 0.06 : 0.22));
            }
        } catch (_e) { }

        let needRestart = !mdxActiveSource || mdxActiveSlotIdx !== slotIdx || Math.abs(mdxActiveRate - rate) > 0.01;
        if (!needRestart && mdxActiveSource) {
            const estPos = slot.startSec + mdxActiveStartOffsetSec + (now - mdxActiveStartedCtxTime) * mdxActiveRate;
            if (Math.abs(estPos - t) > 0.065) {
                needRestart = true;
            }
        }

        if (needRestart) {
            const oldSrc = mdxActiveSource;
            const oldGain = mdxActiveSrcGain;
            try {
                const src = ctx.createBufferSource();
                src.buffer = slot.buffer;
                src.playbackRate.value = rate;
                const srcGain = ctx.createGain();
                srcGain.gain.setValueAtTime(0, now);
                srcGain.gain.linearRampToValueAtTime(1.0, now + 0.04);
                src.connect(srcGain);
                srcGain.connect(g.mdxInstGain);
                src.start(0, targetOffset);

                mdxActiveSource = src;
                mdxActiveSrcGain = srcGain;
                mdxActiveSlotIdx = slotIdx;
                mdxActiveStartedCtxTime = now;
                mdxActiveStartOffsetSec = targetOffset;
                mdxActiveRate = rate;

                if (oldSrc) {
                    if (oldGain) {
                        oldGain.gain.cancelScheduledValues(now);
                        oldGain.gain.setValueAtTime(oldGain.gain.value, now);
                        oldGain.gain.linearRampToValueAtTime(0, now + 0.04);
                        oldSrc.stop(now + 0.045);
                    } else {
                        oldSrc.stop(0);
                    }
                }
            } catch (_e) {
                stopMdxInstrumentalPlayback(video, true);
                return false;
            }
        }
        return true;
    }

    function applyDubVocalRemovalToggle(nextValRaw, showNotice) {
        if (!supportsVoiceDubbing) return;
        const nextVal = Boolean(nextValRaw);
        settings.dubVocalRemoval = nextVal;
        if (appliedDubVocalRemoval === nextVal) {
            updateUI();
            return;
        }
        appliedDubVocalRemoval = nextVal;
        const vid = document.querySelector('video');
        if (nextVal) {
            if (mdxDisposeTimer) {
                clearTimeout(mdxDisposeTimer);
                mdxDisposeTimer = null;
            }
            syncMseTapControl(false);
            if (settings.voiceDubEnabled) {
                if (mdxReady) {
                    mdxStatusText = 'Hazır · Vokalsiz arka plan (WebGPU)';
                    if (vid && !vid.paused) syncMdxInstrumentalPlayback(vid, dubClipPlaying);
                    scheduleMdxSeparationScan(vid, false);
                } else {
                    mdxStatusText = 'MDX-Net başlatılıyor...';
                    prepareMdxVocalRemover(showNotice);
                }
            } else if (showNotice) {
                showMiniControlNotice('Dublaj açıldığında MDX-Net vokal silme etkinleşecek', false, 'MDX', 2600);
            }
        } else {
            // Stop instrumental playback immediately and release WebGPU ONNX session after 12s grace
            mdxRunEpoch += 1;
            mdxJobInFlight = false;
            mdxInFlightSlots.clear();
            mdxStatusText = '';
            stopMdxInstrumentalPlayback(vid, true);
            syncMseTapControl(false);
            if (mdxDisposeTimer) clearTimeout(mdxDisposeTimer);
            mdxDisposeTimer = setTimeout(() => {
                mdxDisposeTimer = null;
                if (!settings.dubVocalRemoval) {
                    mdxReady = false;
                    mdxInstSlots.clear();
                    mdxRawSegments.length = 0;
                    mdxFailedSlots.clear();
                    sendDubMessage({ type: 'DUB_MDX_DISPOSE' });
                }
            }, 12000);
        }
        updateUI();
    }

    function handleDubVocalRemovalToggle() {
        if (!supportsVoiceDubbing) return;
        const nextVal = !settings.dubVocalRemoval;
        saveSettings({ dubVocalRemoval: nextVal });
        applyDubVocalRemovalToggle(nextVal, true);
    }

    function resetLookaheadSpeakerState(clearMseTimeline = false) {
        lookaheadRunEpoch += 1;
        lookaheadJobInFlight = false;
        if (lookaheadRetryTimer) {
            clearTimeout(lookaheadRetryTimer);
            lookaheadRetryTimer = null;
        }
        lookaheadSettledUnits.clear();
        if (lookaheadClusterer) {
            lookaheadClusterer.reset(settings.dubVoice, getConfiguredVoiceOrders(), settings.dubGenderMode);
        }
        if (clearMseTimeline) {
            mseTimelineEpoch += 1;
            if (mseTimeline) {
                mseTimeline.maxBufferedSec = settings.dubPerformanceMode ? 50 : 220;
                mseTimeline.clear();
            }
            resetMdxVocalRemovalState(true);
            syncMseTapControl(true);
        }
    }

    function float32ToBase64(f32) {
        const bytes = new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength);
        const chunks = [];
        for (let i = 0; i < bytes.length; i += 8192) {
            chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 8192)));
        }
        return btoa(chunks.join(''));
    }

    function float32ToInt16Base64(f32) {
        const i16 = new Int16Array(f32.length);
        for (let i = 0; i < f32.length; i++) {
            const v = f32[i];
            i16[i] = v >= 1 ? 32767 : (v <= -1 ? -32768 : Math.round(v * 32767));
        }
        const bytes = new Uint8Array(i16.buffer, i16.byteOffset, i16.byteLength);
        const chunks = [];
        for (let i = 0; i < bytes.length; i += 8192) {
            chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 8192)));
        }
        return btoa(chunks.join(''));
    }

    function getMseDecodeContext(preferStereo44k = false) {
        const OfflineCtx = typeof OfflineAudioContext !== 'undefined'
            ? OfflineAudioContext
            : (typeof webkitOfflineAudioContext !== 'undefined' ? webkitOfflineAudioContext : null);
        if (preferStereo44k) {
            if (mseDecodeStereoCtx) return mseDecodeStereoCtx;
            if (OfflineCtx) {
                try {
                    mseDecodeStereoCtx = new OfflineCtx(2, MDX_SR, MDX_SR);
                    return mseDecodeStereoCtx;
                } catch (e) { }
            }
        }
        if (mseDecodeCtx) return mseDecodeCtx;
        if (OfflineCtx) {
            try {
                mseDecodeCtx = new OfflineCtx(1, 16000, 16000);
                return mseDecodeCtx;
            } catch (e) { }
        }
        const AudioCtx = typeof AudioContext !== 'undefined' ? AudioContext : null;
        if (AudioCtx) {
            try {
                mseDecodeCtx = new AudioCtx();
                return mseDecodeCtx;
            } catch (e) { }
        }
        return null;
    }

    function buildPooledGenderPayload(needGenderList) {
        if (!mseTimeline || !Array.isArray(needGenderList) || needGenderList.length === 0) return [];
        const maxSamples = 72000; // 4.5s at 16kHz per speaker cluster
        const payload = [];
        for (let i = 0; i < needGenderList.length; i++) {
            const entry = needGenderList[i];
            const cleanOnly = Array.isArray(entry.clips) ? entry.clips.filter((c) => c && c.isClean !== false) : [];
            const clipSource = cleanOnly.length > 0 ? cleanOnly : (entry.clips || []);
            const slices = [];
            let totalLen = 0;
            for (let c = 0; c < clipSource.length && totalLen < maxSamples; c++) {
                const cl = clipSource[c];
                const pcm = mseTimeline.extractSlice16k(cl.startSec, cl.endSec);
                if (!pcm || pcm.length < 3200) continue;
                const take = Math.min(pcm.length, maxSamples - totalLen);
                slices.push(take < pcm.length ? pcm.subarray(0, take) : pcm);
                totalLen += take;
            }
            if (totalLen < 6400) continue;
            const pooled = new Float32Array(totalLen);
            let off = 0;
            for (let s = 0; s < slices.length; s++) {
                pooled.set(slices[s], off);
                off += slices[s].length;
            }
            payload.push({
                uid: entry.uid,
                durSec: Number((totalLen / 16000).toFixed(2)),
                pcm16Int16B64: float32ToInt16Base64(pooled)
            });
        }
        return payload;
    }

    function scheduleLookaheadSpeakerScan(units, videoTime) {
        if (!supportsVoiceDubbing || !settings.voiceDubEnabled || !settings.dubAutoVoice || (!dubEngineReady && !dubEnginePreparing)) return;
        if (!mseTimeline || !lookaheadClusterer || !SpeakerDetectorApi || lookaheadJobInFlight || lookaheadRetryTimer) return;
        if (!Array.isArray(units) || units.length === 0) return;

        const isPerf = Boolean(settings.dubPerformanceMode);
        const isInitialScan = !(lookaheadClusterer.speakers && lookaheadClusterer.speakers.length > 0);
        // On initial cold scan (e.g. toggling dubbing on mid-video), include the last ~3s of already-buffered audio
        // so active speakers lock in immediately before the next cue even starts.
        const backLookSec = isInitialScan ? 3.2 : 1.5;
        let startIdx = 0;
        for (let i = 0; i < units.length; i++) {
            if (units[i].end >= videoTime - backLookSec) {
                startIdx = i;
                break;
            }
        }

        // Normal mode keeps full buffer lookahead; Performance mode caps horizon to +26s ahead
        const batchCap = isPerf ? 4 : (isInitialScan ? 4 : 8);
        const maxWinSec = isPerf ? 10 : (isInitialScan ? 9 : 22);
        const maxLookaheadStartSec = isPerf ? (videoTime + 26) : Infinity;
        const batchMeta = [];
        let firstWinStart = -1;
        for (let i = startIdx; i < units.length && batchMeta.length < batchCap; i++) {
            const u = units[i];
            if (lookaheadSettledUnits.has(u.unitIdx)) continue;
            if (u.start > maxLookaheadStartSec) break;
            if (!mseTimeline.hasCoverage(u.start, u.end)) {
                if (u.start > videoTime + 2.0) break;
                continue;
            }
            const dur = u.end - u.start;
            const padL = dur >= 1.0 ? 0.08 : 0.01;
            const padR = dur >= 1.0 ? 0.05 : 0.01;
            const sliceStart = u.start + padL;
            const sliceEnd = Math.max(sliceStart + 0.12, u.end - padR);
            if (firstWinStart >= 0 && (sliceEnd - firstWinStart > maxWinSec || !mseTimeline.hasCoverage(firstWinStart, sliceEnd))) {
                break;
            }
            if (firstWinStart < 0) firstWinStart = sliceStart;

            batchMeta.push({
                unitIdx: u.unitIdx,
                startSec: sliceStart,
                endSec: sliceEnd,
                dur,
                aiSpeakerTag: u.aiSpeakerTag || '',
                speechRateCps: Number(u.speechRateCps) || 0,
                f0Hz: 0,
                f0P25: 0,
                f0Quantiles: null,
                sub165: 0,
                vtlHz: 0,
                f4Hz: 0,
                voicedFrames: 0,
                framesT: Math.max(0, Math.floor(((sliceEnd - sliceStart) * 16000 - 400) / 160) + 1)
            });
            lookaheadSettledUnits.add(u.unitIdx);
        }

        if (batchMeta.length === 0) return;
        const myEpoch = lookaheadRunEpoch;
        lookaheadJobInFlight = true;

        const genderMode = normalizeDubGenderMode(settings.dubGenderMode);
        // Offload YIN/LPC acoustic extraction to the background speaker Web Worker only in Auto Gender mode
        const computeAcoustics = genderMode === 'auto';

        // Build contiguous audio window for PyAnnote Segmentation 3.0 + WeSpeaker ResNet34-LM in worker
        let audioWindow = null;
        const embedPayload = [];
        const winStart = batchMeta[0].startSec;
        const winEnd = batchMeta[batchMeta.length - 1].endSec;
        const winPcm = (winEnd > winStart && mseTimeline.hasCoverage(winStart, winEnd))
            ? mseTimeline.extractSlice16k(winStart, winEnd)
            : null;

        if (winPcm && winPcm.length >= 4800) {
            audioWindow = {
                startSec: winStart,
                durSec: Number((winPcm.length / 16000).toFixed(3)),
                pcm16Int16B64: float32ToInt16Base64(winPcm)
            };
            for (let i = 0; i < batchMeta.length; i++) {
                const m = batchMeta[i];
                if (m.endSec - m.startSec >= 0.28) {
                    embedPayload.push({ cueIdx: m.unitIdx, startSec: m.startSec, endSec: m.endSec });
                }
            }
        } else {
            // Sparse fallback: send direct 80-bin Fbank per cue
            for (let i = 0; i < batchMeta.length; i++) {
                const m = batchMeta[i];
                const pcm16 = mseTimeline.extractSlice16k(m.startSec, m.endSec);
                if (!pcm16) continue;
                if (computeAcoustics && typeof SpeakerDetectorApi.computeCueYINPitch16k === 'function') {
                    const yin = SpeakerDetectorApi.computeCueYINPitch16k(pcm16, 0, pcm16.length);
                    if (yin) {
                        m.f0Hz = yin.f0Hz;
                        m.f0P25 = yin.f0P25;
                        m.f0Quantiles = yin.f0Quantiles;
                        m.sub165 = yin.sub165;
                        m.vtlHz = yin.vtlHz;
                        m.f4Hz = yin.f4Hz;
                        m.voicedFrames = yin.voicedFrames;
                    }
                }
                const fbank = SpeakerDetectorApi.computeFbank80FromPcm16k(pcm16, 0, pcm16.length);
                if (fbank && fbank.framesT >= 25) {
                    m.framesT = fbank.framesT;
                    embedPayload.push({ cueIdx: m.unitIdx, framesT: fbank.framesT, b64: float32ToBase64(fbank.data) });
                }
            }
        }

        const finishAndContinue = () => {
            lookaheadJobInFlight = false;
            if (myEpoch !== lookaheadRunEpoch || !settings.voiceDubEnabled || !settings.dubAutoVoice || !lookaheadClusterer) {
                return;
            }
            const scheduleNext = () => {
                lookaheadRetryTimer = null;
                if (myEpoch !== lookaheadRunEpoch || !settings.voiceDubEnabled || !settings.dubAutoVoice || !lookaheadClusterer) {
                    return;
                }
                const vid = document.querySelector('video');
                const activeUnits = cachedDubUnits.length > 0 ? cachedDubUnits : [];
                if (vid && activeUnits.length > 0) {
                    scheduleLookaheadSpeakerScan(activeUnits, vid.currentTime || 0);
                }
            };
            if (settings.dubPerformanceMode) {
                if (lookaheadRetryTimer) clearTimeout(lookaheadRetryTimer);
                lookaheadRetryTimer = setTimeout(scheduleNext, 90);
            } else {
                scheduleNext();
            }
        };

        const finalizeBatch = (embResults) => {
            if (myEpoch !== lookaheadRunEpoch || !settings.voiceDubEnabled || !settings.dubAutoVoice || !lookaheadClusterer) {
                lookaheadJobInFlight = false;
                return;
            }
            const byCue = new Map();
            if (Array.isArray(embResults)) {
                for (let i = 0; i < embResults.length; i++) {
                    byCue.set(embResults[i].cueIdx, embResults[i]);
                }
            }
            const clusterItems = batchMeta.map((m) => {
                const res = byCue.get(m.unitIdx);
                const y = (res && res.yin) ? res.yin : null;
                return {
                    unitIdx: m.unitIdx,
                    startSec: m.startSec,
                    endSec: m.endSec,
                    dur: m.dur,
                    aiSpeakerTag: m.aiSpeakerTag || '',
                    speechRateCps: m.speechRateCps || 0,
                    cleanSec: res && Number.isFinite(res.cleanSec) ? res.cleanSec : m.dur,
                    isClean: res && typeof res.isClean === 'boolean' ? res.isClean : true,
                    f0Hz: y ? y.f0Hz : m.f0Hz,
                    f0P25: y ? y.f0P25 : m.f0P25,
                    f0Quantiles: y ? y.f0Quantiles : m.f0Quantiles,
                    sub165: y ? y.sub165 : m.sub165,
                    vtlHz: y ? y.vtlHz : m.vtlHz,
                    f4Hz: y ? y.f4Hz : m.f4Hz,
                    voicedFrames: y ? y.voicedFrames : m.voicedFrames,
                    framesT: res && res.framesT ? res.framesT : m.framesT,
                    emb: res && res.emb ? res.emb : null
                };
            });
            if (activeSpeakerRoster && lookaheadClusterer.aiAnchorMemory && typeof lookaheadClusterer.aiAnchorMemory.setRosterHint === 'function') {
                lookaheadClusterer.aiAnchorMemory.setRosterHint(activeSpeakerRoster);
            }
            lookaheadClusterer.processWindow(clusterItems);
            if (typeof lookaheadClusterer.getDebugSummary === 'function') {
                const summary = lookaheadClusterer.getDebugSummary();
                if (summary && summary !== lookaheadClusterer._lastLoggedSummary) {
                    lookaheadClusterer._lastLoggedSummary = summary;
                    console.info('[Fix YouTube Subtitles] Multi-Speaker Map:', summary);
                    diagnostics.record('speaker-map', summary);
                }
            }

            // Male-only and Female-only modes skip ECAPA-TDNN gender inference completely for maximum speed
            if (normalizeDubGenderMode(settings.dubGenderMode) !== 'auto') {
                finishAndContinue();
                return;
            }

            // Classify gender of newly discovered / unlocked speaker clusters with neural ECAPA-TDNN
            const needGender = typeof lookaheadClusterer.getSpeakersNeedingNeuralGender === 'function'
                ? lookaheadClusterer.getSpeakersNeedingNeuralGender()
                : [];
            const genderItems = buildPooledGenderPayload(needGender);
            if (genderItems.length === 0) {
                finishAndContinue();
                return;
            }

            sendDubMessage({ type: 'DUB_CLASSIFY_GENDER', genderItems })
                .then((gRes) => {
                    if (myEpoch === lookaheadRunEpoch && lookaheadClusterer && gRes && gRes.ok && Array.isArray(gRes.results)) {
                        let anyFlipped = false;
                        for (let i = 0; i < gRes.results.length; i++) {
                            const r = gRes.results[i];
                            if (lookaheadClusterer.applyNeuralGender(r.uid, r.logitDiff, r.durSec)) {
                                anyFlipped = true;
                            }
                        }
                        if (anyFlipped) {
                            dubPrefetchedKeys.clear();
                        }
                        if (typeof lookaheadClusterer.getDebugSummary === 'function') {
                            const summary = lookaheadClusterer.getDebugSummary();
                            if (summary && summary !== lookaheadClusterer._lastLoggedSummary) {
                                lookaheadClusterer._lastLoggedSummary = summary;
                                console.info('[Fix YouTube Subtitles] Multi-Speaker Map (ECAPA):', summary);
                            }
                        }
                    }
                    finishAndContinue();
                })
                .catch(() => finishAndContinue());
        };

        if (embedPayload.length === 0) {
            finalizeBatch([]);
            return;
        }

        const inlineGenderCount = (genderMode === 'auto' && isInitialScan) ? (isPerf ? 1 : 3) : 0;
        sendDubMessage({ type: 'DUB_EMBED_SPEAKERS', cues: embedPayload, audioWindow, computeAcoustics, inlineGenderCount, performanceMode: isPerf })
            .then((res) => finalizeBatch(res && res.ok ? res.results : []))
            .catch(() => finalizeBatch([]));
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('message', (ev) => {
            if (ev.source !== window) return;
            const d = ev && ev.data;
            if (!d || d.source !== 'fys-mse-tap' || d.type !== 'FYS_MSE_CHUNK' || !(d.buf instanceof ArrayBuffer)) return;
            const wantAutoVoice = Boolean(settings.dubAutoVoice && mseTimeline && SpeakerDetectorApi);
            const wantVocalRemoval = Boolean(settings.dubVocalRemoval);
            if (!supportsVoiceDubbing || !settings.voiceDubEnabled || (!wantAutoVoice && !wantVocalRemoval) || lastAdPlayingState) return;

            const startSec = Number(d.startSec);
            const buf = d.buf;
            if (!Number.isFinite(startSec) || buf.byteLength < 64) return;
            const decodeMseEpoch = mseTimelineEpoch;

            mseDecodeChain = mseDecodeChain.then(async () => {
                if (decodeMseEpoch !== mseTimelineEpoch || !settings.voiceDubEnabled) return;
                const needStereo = Boolean(settings.dubVocalRemoval);
                const needSpk = Boolean(settings.dubAutoVoice && mseTimeline && SpeakerDetectorApi);
                if (!needStereo && !needSpk) return;
                const dCtx = getMseDecodeContext(needStereo);
                if (!dCtx || typeof dCtx.decodeAudioData !== 'function') return;
                try {
                    const audioBuf = await dCtx.decodeAudioData(buf);
                    if (decodeMseEpoch !== mseTimelineEpoch) return;
                    const vid = document.querySelector('video');
                    if (needStereo) {
                        addMdxRawStereoSegment(startSec, audioBuf, vid ? vid.currentTime : 0);
                        if (mdxReady) {
                            scheduleMdxSeparationScan(vid);
                        }
                    }
                    if (needSpk && mseTimeline) {
                        const pcm16 = SpeakerDetectorApi.resampleAudioBufferTo16kMono(audioBuf);
                        mseTimeline.addSegment(startSec, pcm16);
                        if (vid && cachedDubUnits.length > 0) {
                            scheduleLookaheadSpeakerScan(cachedDubUnits, vid.currentTime || 0);
                        }
                    }
                } catch (e) { }
            }).catch(() => { });
        });
    }

    function normalizeDubVolume(val) {
        const n = Number(val);
        if (!Number.isFinite(n)) return 100;
        return Math.min(200, Math.max(50, Math.round(n)));
    }

    function applyDubVoiceSwitch(nextVoiceRaw, showToast) {
        const nextVoice = normalizeDubVoiceId(nextVoiceRaw);
        const ui = getBrowserUiStrings();
        settings.dubVoice = nextVoice;
        autoDetectedVoiceId = '';
        autoProbeCueIdx = -1;
        autoProbeStartMs = 0;
        if (speakerTracker) speakerTracker.reset(nextVoice, getConfiguredVoiceOrders(), settings.dubGenderMode);
        resetLookaheadSpeakerState(false);
        syncMseTapControl(false);
        if (appliedDubVoice === nextVoice && !settings.dubAutoVoice) {
            updateUI();
            return;
        }
        appliedDubVoice = nextVoice;
        dubPrefetchedKeys.clear();
        if (dubReadyEp) {
            dubReadyLabel = formatDubReadyLabel(dubReadyEp, nextVoice, ui);
        }
        const vid = document.querySelector('video');
        if (supportsVoiceDubbing && settings.voiceDubEnabled) {
            stopVoiceDubbing(vid);
            sendDubMessage({ type: 'DUB_SET_VOICE', voice: nextVoice });
            if (showToast) {
                const epBadge = dubReadyEp === 'wasm' ? 'CPU' : (dubReadyEp === 'webgpu' ? 'GPU' : 'BETA');
                showMiniControlNotice(formatDubReadyLabel('', nextVoice, ui), false, epBadge, 1800);
            }
        }
        updateUI();
    }

    function applyDubAutoVoiceToggle(nextAuto, showToast) {
        const autoOn = Boolean(nextAuto);
        settings.dubAutoVoice = autoOn;
        const genderMode = normalizeDubGenderMode(settings.dubGenderMode);
        settings.dubGenderMode = genderMode;
        autoProbeCueIdx = -1;
        autoProbeStartMs = 0;
        dubPrefetchedKeys.clear();
        const orders = getConfiguredVoiceOrders();
        if (speakerTracker) speakerTracker.reset(settings.dubVoice, orders, genderMode);
        resetLookaheadSpeakerState(false);
        syncMseTapControl(false);
        const ui = getBrowserUiStrings();
        const vid = document.querySelector('video');
        if (autoOn) {
            if (genderMode === 'female') {
                autoDetectedVoiceId = orders.female[0];
            } else if (genderMode === 'male') {
                autoDetectedVoiceId = orders.male[0];
            } else {
                const baseMeta = getDubVoiceMeta(settings.dubVoice);
                autoDetectedVoiceId = baseMeta.gender === 'female' ? orders.female[0] : orders.male[0];
            }
            if (vid) ensureVideoVocalDucker(vid);
            if (dubReadyEp) {
                dubReadyLabel = formatDubReadyLabel(dubReadyEp, autoDetectedVoiceId, ui);
            }
            if (cachedDubUnits.length > 0 && dubEngineReady) {
                scheduleLookaheadSpeakerScan(cachedDubUnits, vid ? vid.currentTime || 0 : 0);
            }
            if (showToast && supportsVoiceDubbing && settings.voiceDubEnabled) {
                const modeLabel = genderMode === 'male'
                    ? (ui.dubModeMale || 'Sadece Erkek')
                    : (genderMode === 'female' ? (ui.dubModeFemale || 'Sadece Kadın') : (ui.dubModeAuto || 'Oto Cinsiyet'));
                showMiniControlNotice(`${modeLabel} · ${getDubVoiceMeta(autoDetectedVoiceId).name}`, false, 'AI', 1800);
            }
        } else {
            autoDetectedVoiceId = '';
            if (supportsVoiceDubbing) {
                sendDubMessage({ type: 'DUB_SPEAKER_DISPOSE' });
                if (settings.voiceDubEnabled) {
                    stopVoiceDubbing(vid);
                    sendDubMessage({ type: 'DUB_SET_VOICE', voice: normalizeDubVoiceId(settings.dubVoice) });
                }
            }
        }
        updateUI();
    }

    function applyDubGenderMode(nextModeRaw, showToast) {
        const nextMode = normalizeDubGenderMode(nextModeRaw);
        settings.dubGenderMode = nextMode;
        settings.dubAutoVoice = true;
        autoProbeCueIdx = -1;
        autoProbeStartMs = 0;
        dubPrefetchedKeys.clear();
        const orders = getConfiguredVoiceOrders();
        if (speakerTracker) speakerTracker.reset(settings.dubVoice, orders, nextMode);
        resetLookaheadSpeakerState(false);
        syncMseTapControl(false);
        if (nextMode === 'female') {
            autoDetectedVoiceId = orders.female[0];
        } else if (nextMode === 'male') {
            autoDetectedVoiceId = orders.male[0];
        } else {
            const baseMeta = getDubVoiceMeta(settings.dubVoice);
            autoDetectedVoiceId = baseMeta.gender === 'female' ? orders.female[0] : orders.male[0];
        }
        const ui = getBrowserUiStrings();
        if (dubReadyEp) {
            dubReadyLabel = formatDubReadyLabel(dubReadyEp, autoDetectedVoiceId, ui);
        }
        const vid = document.querySelector('video');
        if (supportsVoiceDubbing && settings.voiceDubEnabled) {
            if (vid) ensureVideoVocalDucker(vid);
            stopVoiceDubbing(vid);
            if (cachedDubUnits.length > 0 && dubEngineReady) {
                scheduleLookaheadSpeakerScan(cachedDubUnits, vid ? vid.currentTime || 0 : 0);
            }
            if (showToast) {
                const modeLabel = nextMode === 'male'
                    ? (ui.dubModeMale || 'Sadece Erkek')
                    : (nextMode === 'female' ? (ui.dubModeFemale || 'Sadece Kadın') : (ui.dubModeAuto || 'Oto Cinsiyet'));
                showMiniControlNotice(`${modeLabel} · ${getDubVoiceMeta(autoDetectedVoiceId).name}`, false, 'AI', 1800);
            }
        }
        updateUI();
    }

    function handleInPlayerGenderModeSelect(modeRaw) {
        if (!supportsVoiceDubbing) return;
        const nextMode = normalizeDubGenderMode(modeRaw);
        const needEnableDub = !settings.voiceDubEnabled;
        saveSettings(needEnableDub
            ? { voiceDubEnabled: true, dubAutoVoice: true, dubGenderMode: nextMode }
            : { dubAutoVoice: true, dubGenderMode: nextMode });
        if (needEnableDub) {
            activateVoiceDubbing(true);
        }
        applyDubGenderMode(nextMode, !needEnableDub);
    }

    function applyDubVoiceOrders(nextMaleRaw, nextFemaleRaw, showToast) {
        const dubMaleOrder = normalizeDubVoiceOrder(nextMaleRaw, 'male');
        const dubFemaleOrder = normalizeDubVoiceOrder(nextFemaleRaw, 'female');
        settings.dubMaleOrder = dubMaleOrder;
        settings.dubFemaleOrder = dubFemaleOrder;
        if (speakerTracker && typeof speakerTracker.setVoiceOrders === 'function') {
            speakerTracker.setVoiceOrders(dubMaleOrder, dubFemaleOrder);
        }
        if (lookaheadClusterer && typeof lookaheadClusterer.setVoiceOrders === 'function') {
            lookaheadClusterer.setVoiceOrders(dubMaleOrder, dubFemaleOrder);
        }
        dubPrefetchedKeys.clear();
        if (settings.dubAutoVoice) {
            const gMode = normalizeDubGenderMode(settings.dubGenderMode);
            if (gMode === 'female') {
                autoDetectedVoiceId = dubFemaleOrder[0];
            } else if (gMode === 'male') {
                autoDetectedVoiceId = dubMaleOrder[0];
            } else if (lookaheadClusterer && lookaheadClusterer.speakers && lookaheadClusterer.speakers.length > 0) {
                const activeGender = autoDetectedVoiceId && getDubVoiceMeta(autoDetectedVoiceId).gender === 'female' ? 'female' : 'male';
                autoDetectedVoiceId = activeGender === 'female' ? dubFemaleOrder[0] : dubMaleOrder[0];
            } else if (speakerTracker && speakerTracker.currentVoiceId) {
                autoDetectedVoiceId = speakerTracker.currentVoiceId;
            }
            if (showToast && supportsVoiceDubbing && settings.voiceDubEnabled) {
                const ui = getBrowserUiStrings();
                showMiniControlNotice(ui.dubPrioritySaved || 'Favori ses sırası güncellendi', false, 'TOP 5', 1600);
            }
        }
        updateUI();
    }

    function toggleInPlayerFavRankMode() {
        if (favRankMode) {
            cancelInPlayerFavRankMode(true);
            return;
        }
        dubVoicesDrawerOpen = true;
        favRankMode = true;
        favFirstGender = null;
        favDraftMale = [];
        favDraftFemale = [];
        updateUI();
    }

    function cancelInPlayerFavRankMode(shouldRender = true) {
        favRankMode = false;
        favFirstGender = null;
        favDraftMale = [];
        favDraftFemale = [];
        if (shouldRender) updateUI();
    }

    function handleInPlayerFavVoicePick(voiceIdRaw) {
        const voiceId = normalizeDubVoiceId(voiceIdRaw);
        const meta = getDubVoiceMeta(voiceId);
        const gender = meta.gender === 'female' ? 'female' : 'male';
        const draft = gender === 'female' ? favDraftFemale : favDraftMale;
        const existingIdx = draft.indexOf(voiceId);
        if (existingIdx >= 0) {
            draft.splice(existingIdx, 1);
            if (favDraftMale.length === 0 && favDraftFemale.length === 0) {
                favFirstGender = null;
            }
        } else if (draft.length < 5) {
            if (!favFirstGender) favFirstGender = gender;
            draft.push(voiceId);
        }
        updateUI();
    }

    function commitInPlayerFavRankMode() {
        const curMale = normalizeDubVoiceOrder(settings.dubMaleOrder, 'male');
        const curFemale = normalizeDubVoiceOrder(settings.dubFemaleOrder, 'female');
        const nextMale = favDraftMale.length > 0
            ? normalizeDubVoiceOrder(favDraftMale.concat(curMale.filter((id) => !favDraftMale.includes(id))), 'male')
            : curMale;
        const nextFemale = favDraftFemale.length > 0
            ? normalizeDubVoiceOrder(favDraftFemale.concat(curFemale.filter((id) => !favDraftFemale.includes(id))), 'female')
            : curFemale;
        favRankMode = false;
        favFirstGender = null;
        favDraftMale = [];
        favDraftFemale = [];
        saveSettings({ dubMaleOrder: nextMale, dubFemaleOrder: nextFemale });
        applyDubVoiceOrders(nextMale, nextFemale, true);
    }

    function handleAutoVoiceToggle() {
        if (!supportsVoiceDubbing) return;
        const nextAuto = !settings.dubAutoVoice;
        const needEnableDub = nextAuto && !settings.voiceDubEnabled;
        saveSettings(needEnableDub
            ? { voiceDubEnabled: true, dubAutoVoice: true }
            : { dubAutoVoice: nextAuto });
        if (needEnableDub) {
            activateVoiceDubbing(true);
        }
        applyDubAutoVoiceToggle(nextAuto, !needEnableDub);
    }

    function handleDubHideSubsToggle() {
        if (!supportsVoiceDubbing) return;
        const nextHide = !settings.dubHideSubtitles;
        saveSettings({ dubHideSubtitles: nextHide });
        lastKaraokeKey = '';
        lastDualRenderKey = '';
        if (nextHide && settings.voiceDubEnabled) {
            const textEl = document.getElementById('fysText');
            if (textEl) hideText(textEl);
        }
        updateUI();
    }

    function handleInPlayerDubVoiceSelect(nextVoiceRaw) {
        const nextVoice = normalizeDubVoiceId(nextVoiceRaw);
        if (!settings.dubAutoVoice && normalizeDubVoiceId(settings.dubVoice) === nextVoice) return;
        settings.dubAutoVoice = false;
        saveSettings({ dubVoice: nextVoice, dubAutoVoice: false });
        applyDubVoiceSwitch(nextVoice, true);
    }

    function sampleSpeakerAudio(video, intoProbe, force = false, bodyElapsedMs = 100) {
        if (!settings.voiceDubEnabled || !settings.dubAutoVoice || !speakerTracker || !video) return false;
        const nowMs = Date.now();
        if (!force) {
            if (!intoProbe && (nowMs - lastSpeakerSampleAtMs) < 22) return false;
            if (intoProbe && (nowMs - lastSpeakerSampleAtMs) < 15) return false;
        }
        lastSpeakerSampleAtMs = nowMs;

        const g = ensureVideoVocalDucker(video);
        if (!g || g.mode !== 'webaudio' || !g.speakerAnalyser) return false;
        if (g.ctx && g.ctx.state === 'suspended') {
            g.ctx.resume().catch(() => { });
        }
        const analyser = g.speakerAnalyser;
        if (!speakerTimeBuf || speakerTimeBuf.length !== analyser.fftSize) {
            speakerTimeBuf = new Float32Array(analyser.fftSize);
        }
        if (!speakerFreqBuf || speakerFreqBuf.length !== analyser.frequencyBinCount) {
            speakerFreqBuf = new Float32Array(analyser.frequencyBinCount);
        }
        analyser.getFloatTimeDomainData(speakerTimeBuf);
        analyser.getFloatFrequencyData(speakerFreqBuf);
        // Scale silence gate proportionally to user YouTube volume slider so quiet volume settings still track speech
        const volFactor = Math.max(0.08, getUserVideoVolumeFactor(video));
        const rmsFloor = Math.max(0.0018, 0.009 * volFactor);
        const frame = speakerTracker.analyzer.analyzeFrame(speakerTimeBuf, speakerFreqBuf, (g.ctx && g.ctx.sampleRate) || 44100, rmsFloor);
        if (!frame) return false;
        const elapsedMs = (intoProbe && autoProbeStartMs > 0) ? Math.max(0, nowMs - autoProbeStartMs) : bodyElapsedMs;
        speakerTracker.pushSample(frame, intoProbe, elapsedMs);
        return true;
    }

    function getUserVideoVolumeFactor(video) {
        if (!video) return 1;
        if (video.muted) return 0;
        const g = videoAudioGraphMap && videoAudioGraphMap.get(video);
        if (g && g.mode === 'volume' && g.isDucked) {
            return Math.max(0, Math.min(1, Number.isFinite(g.baseVolume) ? g.baseVolume : 1));
        }
        return Math.max(0, Math.min(1, Number.isFinite(video.volume) ? video.volume : 1));
    }

    function getEffectiveDubGain(video) {
        const sliderScale = normalizeDubVolume(settings.dubVolume) / 100;
        return Number((sliderScale * getUserVideoVolumeFactor(video)).toFixed(4));
    }

    function syncLiveDubGain(video) {
        if (!supportsVoiceDubbing || !settings.voiceDubEnabled) return;
        const vid = video || document.querySelector('video');
        sendDubMessage({ type: 'DUB_SET_VOLUME', dubGain: getEffectiveDubGain(vid) });
    }

    function handleInPlayerDubVolumeInput(rawVal, flushSave) {
        const vol = normalizeDubVolume(rawVal);
        settings.dubVolume = vol;
        const valEl = document.getElementById('fysDubVolumeVal');
        if (valEl) valEl.textContent = `${vol}%`;
        syncLiveDubGain(document.querySelector('video'));
        if (dubVolSaveTimer) {
            clearTimeout(dubVolSaveTimer);
            dubVolSaveTimer = null;
        }
        if (flushSave) {
            saveSettings({ dubVolume: vol });
        } else {
            dubVolSaveTimer = setTimeout(() => {
                dubVolSaveTimer = null;
                saveSettings({ dubVolume: vol });
            }, 120);
        }
    }

    function cleanupDetachedVocalDuckers() {
        for (const entry of activeVocalDuckGraphs) {
            if (!entry.video || entry.video.isConnected === false) {
                activeVocalDuckGraphs.delete(entry);
                if (entry.ctx && typeof entry.ctx.close === 'function') {
                    entry.ctx.close().catch(() => { });
                }
            }
        }
    }

    function sendDubMessage(payload) {
        if (!supportsVoiceDubbing) return Promise.resolve({ ok: false });
        if (typeof compat.runtimeSendMessage === 'function') {
            return compat.runtimeSendMessage(payload);
        }
        return Promise.resolve({ ok: false });
    }

    function prepareDubEngine(showNotice) {
        if (!supportsVoiceDubbing) return;
        const ui = getBrowserUiStrings();
        if (dubEngineReady) {
            if (showNotice) {
                const readyMsg = dubReadyLabel || formatDubReadyLabel(dubReadyEp || 'webgpu', settings.dubVoice, ui);
                showMiniControlNotice(readyMsg, false, readyMsg.includes('CPU') ? 'CPU' : 'GPU', 1800);
            }
            return;
        }
        if (dubEnginePreparing) {
            if (showNotice) showMiniControlNotice(ui.voiceDubPreparing, false, 'BETA', 45000);
            return;
        }
        dubEnginePreparing = true;
        dubReadyEp = '';
        dubReadyLabel = '';
        if (showNotice) {
            showMiniControlNotice(ui.voiceDubPreparing, false, 'BETA', 45000);
        }
        const activeVoice = normalizeDubVoiceId(settings.dubVoice);
        const warmSpeakers = Boolean(settings.dubAutoVoice);
        const warmGender = Boolean(warmSpeakers && normalizeDubGenderMode(settings.dubGenderMode) === 'auto');
        const isPerf = Boolean(settings.dubPerformanceMode);
        sendDubMessage({ type: 'DUB_PREPARE', voice: activeVoice, warmSpeakers, warmGender, performanceMode: isPerf }).then((res) => {
            dubEnginePreparing = false;
            if (!settings.voiceDubEnabled) {
                hideMiniControlNotice();
                return;
            }
            if (res && res.ok) {
                dubEngineReady = true;
                dubReadyEp = res.ep || '';
                lastSpokenCueIdx = -1;
                lastSpokenUnitText = '';
                dubPrefetchedKeys.clear();
                dubReadyLabel = formatDubReadyLabel(dubReadyEp, settings.dubVoice, ui);
                syncLiveDubGain(document.querySelector('video'));
                syncMseTapControl(false);
                if (cachedDubUnits.length > 0) {
                    const vidEl = document.querySelector('video');
                    scheduleLookaheadSpeakerScan(cachedDubUnits, vidEl ? vidEl.currentTime || 0 : 0);
                }
                updateUI();
                if (showNotice) {
                    const epBadge = res.ep === 'webgpu' ? 'GPU' : (res.ep === 'wasm' ? 'CPU' : 'BETA');
                    showMiniControlNotice(dubReadyLabel, false, epBadge, 2200);
                }
                return;
            }
            dubEngineReady = false;
            dubReadyEp = '';
            dubReadyLabel = '';
            const errMsg = String((res && (res.message || res.error)) || '');
            if (errMsg.toLowerCase().includes('context invalidated')) {
                showMiniControlNotice('Eklenti güncellendi — F5 ile sayfayı yenileyin', true, '!', 5000);
            } else {
                showMiniControlNotice(errMsg || 'Ses motoru başlatılamadı', true, '!', 4500);
                saveSettings({ voiceDubEnabled: false });
                updateUI();
            }
        });
    }

    /**
     * Attaches a zero-CPU speech-band peaking attenuator (~1350 Hz) and gain stage to same-origin
     * YouTube MSE streams so background English dialogue ducks cleanly when Turkish dubbing speaks,
     * falling back safely to smooth video.volume ducking if Web Audio cannot attach.
     */
    function ensureVideoVocalDucker(video) {
        if (!video || !videoAudioGraphMap) return null;
        if (videoAudioGraphMap.has(video)) {
            const existing = videoAudioGraphMap.get(video);
            if (existing && existing.mode === 'volume' && !existing.hadSrcUrl && !existing.isDucked) {
                const liveSrc = String(video.currentSrc || video.src || '');
                const expectedPrefix = `blob:${(typeof location !== 'undefined' && location.origin) || 'https://www.youtube.com'}`;
                if (liveSrc.startsWith(expectedPrefix)) {
                    videoAudioGraphMap.delete(video);
                } else {
                    return existing;
                }
            } else {
                if (existing && existing.ctx && existing.ctx.state === 'suspended') {
                    existing.ctx.resume().catch(() => { });
                }
                return existing;
            }
        }
        const srcUrl = String(video.currentSrc || video.src || '');
        const expectedPrefix = `blob:${(typeof location !== 'undefined' && location.origin) || 'https://www.youtube.com'}`;
        const isSameOriginBlob = srcUrl.startsWith(expectedPrefix);
        const AudioCtx = typeof AudioContext !== 'undefined' ? AudioContext : (typeof webkitAudioContext !== 'undefined' ? webkitAudioContext : null);
        if (isSameOriginBlob && AudioCtx) {
            try {
                const ctx = new AudioCtx();
                const source = ctx.createMediaElementSource(video);
                const vocalFilter = ctx.createBiquadFilter();
                vocalFilter.type = 'peaking';
                vocalFilter.frequency.value = 1350;
                vocalFilter.Q.value = 0.62;
                vocalFilter.gain.value = 0;

                const duckGain = ctx.createGain();
                duckGain.gain.value = 1.0;

                // Experimental MDX-Net vocal-free instrumental output bus
                const mdxInstGain = ctx.createGain();
                mdxInstGain.gain.value = 0.0;
                mdxInstGain.connect(ctx.destination);

                // Tap pre-duck raw audio into AnalyserNode so speaker pitch/formant detection hears clean speech even during ducking
                let speakerAnalyser = null;
                if (typeof ctx.createAnalyser === 'function') {
                    speakerAnalyser = ctx.createAnalyser();
                    speakerAnalyser.fftSize = 2048;
                    speakerAnalyser.smoothingTimeConstant = 0;
                    source.connect(speakerAnalyser);
                }

                source.connect(vocalFilter);
                vocalFilter.connect(duckGain);
                duckGain.connect(ctx.destination);

                if (ctx.state === 'suspended') {
                    ctx.resume().catch(() => { });
                }
                cleanupDetachedVocalDuckers();
                const graph = { mode: 'webaudio', ctx, vocalFilter, duckGain, mdxInstGain, lastTargetInstGain: 0, speakerAnalyser, isDucked: false };
                videoAudioGraphMap.set(video, graph);
                activeVocalDuckGraphs.add({ video, ctx });
                return graph;
            } catch (e) { }
        }
        const fallback = {
            mode: 'volume',
            hadSrcUrl: Boolean(srcUrl),
            baseVolume: Number.isFinite(video.volume) ? video.volume : 1,
            programmaticWrites: [],
            lastProgrammaticTarget: null,
            lastProgrammaticAt: 0,
            isDucked: false
        };
        videoAudioGraphMap.set(video, fallback);
        return fallback;
    }

    function recordProgrammaticVolWrite(g, targetVol) {
        const now = Date.now();
        g.lastProgrammaticTarget = targetVol;
        g.lastProgrammaticAt = now;
        g.programmaticWrites.push({ vol: targetVol, expAt: now + 1500 });
        while (g.programmaticWrites.length > 16) g.programmaticWrites.shift();
    }

    function consumeProgrammaticVolMatch(g, actualVol) {
        if (!g || g.mode !== 'volume') return false;
        const now = Date.now();
        while (g.programmaticWrites.length > 0 && g.programmaticWrites[0].expAt < now) {
            g.programmaticWrites.shift();
        }
        const matchIdx = g.programmaticWrites.findIndex((item) => Math.abs(item.vol - actualVol) < 0.008);
        if (matchIdx !== -1) {
            g.programmaticWrites.splice(0, matchIdx + 1);
            return true;
        }
        if (g.lastProgrammaticTarget !== null && now - g.lastProgrammaticAt < 250 && Math.abs(g.lastProgrammaticTarget - actualVol) < 0.008) {
            return true;
        }
        return false;
    }

    function setVideoDubDucking(video, shouldDuck) {
        if (!video || !videoAudioGraphMap) return;
        if (!shouldDuck && !videoAudioGraphMap.has(video)) return;
        const g = ensureVideoVocalDucker(video);
        if (!g || g.isDucked === Boolean(shouldDuck)) return;
        g.isDucked = Boolean(shouldDuck);

        const duckRatio = Math.max(0, Math.min(0.5, normalizeDuckLevel(settings.dubDuckLevel) / 100));

        if (g.mode === 'webaudio' && g.ctx) {
            if (mdxActiveOnVideo && g.mdxInstGain) {
                try {
                    if (g.ctx.state === 'suspended') g.ctx.resume().catch(() => { });
                    const now = g.ctx.currentTime;
                    const ramp = shouldDuck ? 0.06 : 0.22;
                    const vidVol = video.muted ? 0 : (Number.isFinite(video.volume) ? Math.max(0, Math.min(1, video.volume)) : 1);
                    const nextTarget = (shouldDuck ? 0.62 : 0.95) * vidVol;
                    g.lastTargetInstGain = nextTarget;
                    g.mdxInstGain.gain.cancelScheduledValues(now);
                    g.mdxInstGain.gain.setValueAtTime(g.mdxInstGain.gain.value, now);
                    g.mdxInstGain.gain.linearRampToValueAtTime(nextTarget, now + ramp);
                } catch (_e) { }
                return;
            }
            try {
                if (g.ctx.state === 'suspended') g.ctx.resume().catch(() => { });
                const now = g.ctx.currentTime;
                const ramp = shouldDuck ? 0.06 : 0.24;
                g.duckGain.gain.cancelScheduledValues(now);
                g.duckGain.gain.setValueAtTime(g.duckGain.gain.value, now);
                g.duckGain.gain.linearRampToValueAtTime(shouldDuck ? Math.max(0.0001, duckRatio) : 1.0, now + ramp);

                g.vocalFilter.gain.cancelScheduledValues(now);
                g.vocalFilter.gain.setValueAtTime(g.vocalFilter.gain.value, now);
                g.vocalFilter.gain.linearRampToValueAtTime(shouldDuck ? -10.0 : 0, now + ramp);
            } catch (e) {
                diagnostics.record('dub-duck', 'WebAudio duck ramp failed', e);
            }
            return;
        }

        if (shouldDuck) {
            g.baseVolume = Math.max(0.05, Number.isFinite(video.volume) ? video.volume : 1);
            const nextDuckVol = Math.max(0, Math.min(1, g.baseVolume * duckRatio));
            recordProgrammaticVolWrite(g, nextDuckVol);
            video.volume = nextDuckVol;
        } else {
            const nextRestoredVol = Math.max(0, Math.min(1, g.baseVolume));
            recordProgrammaticVolWrite(g, nextRestoredVol);
            video.volume = nextRestoredVol;
        }
    }

    function scheduleDubDuckRelease(video, delayMs = 160) {
        if (dubDuckReleaseTimer) clearTimeout(dubDuckReleaseTimer);
        dubDuckReleaseTimer = setTimeout(() => {
            dubDuckReleaseTimer = null;
            setVideoDubDucking(video || document.querySelector('video'), false);
        }, delayMs);
    }

    function pauseVoiceDubbing(video) {
        if (dubDuckReleaseTimer) {
            clearTimeout(dubDuckReleaseTimer);
            dubDuckReleaseTimer = null;
        }
        wasDubVideoPaused = true;
        dubClipPlaying = false;
        autoProbeCueIdx = -1;
        autoProbeStartMs = 0;
        sendDubMessage({ type: 'DUB_PAUSE', playGeneration: dubPlayGen });
        stopMdxInstrumentalPlayback(video || document.querySelector('video'), false);
        setVideoDubDucking(video || document.querySelector('video'), false);
    }

    function resumeVoiceDubbing(video) {
        if (!wasDubVideoPaused) return;
        wasDubVideoPaused = false;
        if (!settings.voiceDubEnabled || !settings.subtitlesVisible) return;
        const units = cachedDubUnits.length > 0 ? cachedDubUnits : activeCues;
        if (lastSpokenCueIdx >= 0 && lastSpokenCueIdx < units.length) {
            const cue = units[lastSpokenCueIdx];
            const t = video ? video.currentTime : 0;
            if (t >= cue.start - 0.14 && t <= cue.end + 0.35) {
                dubClipPlaying = true;
                setVideoDubDucking(video, true);
                const resumeGen = dubPlayGen;
                sendDubMessage({ type: 'DUB_RESUME', cueIdx: lastSpokenCueIdx, playGeneration: resumeGen })
                    .then((res) => {
                        if (res && res.needsReplay && resumeGen === dubPlayGen && video && !video.paused && settings.voiceDubEnabled) {
                            dubClipPlaying = false;
                            lastSpokenCueIdx = -1;
                            lastSpokenUnitText = '';
                        }
                    });
                return;
            }
        }
        dubClipPlaying = false;
    }

    function stopVoiceDubbing(video) {
        if (dubDuckReleaseTimer) {
            clearTimeout(dubDuckReleaseTimer);
            dubDuckReleaseTimer = null;
        }
        const hadActive = lastSpokenCueIdx !== -1 || wasDubVideoPaused || dubClipPlaying;
        lastSpokenCueIdx = -1;
        lastSpokenUnitText = '';
        autoProbeCueIdx = -1;
        autoProbeStartMs = 0;
        lastDubLoopTime = -1;
        lastDubLoopWallMs = 0;
        wasDubVideoPaused = false;
        dubClipPlaying = false;
        dubPrefetchedKeys.clear();
        dubPlayGen += 1;
        if (hadActive || settings.voiceDubEnabled) {
            sendDubMessage({ type: 'DUB_STOP', playGeneration: dubPlayGen });
        }
        stopMdxInstrumentalPlayback(video || document.querySelector('video'), true);
        setVideoDubDucking(video || document.querySelector('video'), false);
    }

    let lastRafTickMs = 0;
    let dubBgInterval = null;

    function pumpBackgroundVoiceDubbing(videoOverride) {
        if (!supportsVoiceDubbing || !settings.voiceDubEnabled || !settings.subtitlesVisible || isGenerating || activeCues.length === 0) {
            return;
        }
        const vid = getCurrentVideoId();
        if (vid !== currentVideoId || (activeCues.length > 0 && loadedVideoId && (!vid || loadedVideoId !== vid))) {
            resetSubtitlesForNewVideo(vid);
            return;
        }
        const video = videoOverride || document.querySelector('video');
        if (!video) return;
        const player = document.querySelector('#movie_player, .html5-video-player');
        const adNow = syncAdPlaybackState(player);
        const profile = getLangProfile(getEffectivePrimaryLang());
        processVoiceDubbing(video, video.currentTime, adNow, profile);
    }

    function syncBackgroundDubTimer() {
        const shouldRun = Boolean(
            supportsVoiceDubbing
            && settings.voiceDubEnabled
            && typeof document !== 'undefined'
            && document.hidden
        );
        if (shouldRun) {
            if (!dubBgInterval) {
                dubBgInterval = setInterval(() => {
                    if (!settings.voiceDubEnabled || !document.hidden) {
                        clearInterval(dubBgInterval);
                        dubBgInterval = null;
                        return;
                    }
                    pumpBackgroundVoiceDubbing();
                }, 160);
            }
        } else if (dubBgInterval) {
            clearInterval(dubBgInterval);
            dubBgInterval = null;
        }
    }

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('visibilitychange', () => {
            syncBackgroundDubTimer();
            if (document.hidden && settings.voiceDubEnabled) {
                pumpBackgroundVoiceDubbing();
            }
        });
    }

    function ensureSubtitlesReadyForDubbing() {
        if (!getCurrentVideoId() || isYouTubeAdPlaying()) return;
        if (activeCues.length === 0 && !isGenerating) {
            generateNativeSubtitles(false);
        } else if (activeCues.length > 0 && !settings.subtitlesVisible) {
            saveSettings({ subtitlesVisible: true });
        }
    }

    function activateVoiceDubbing(showNotice) {
        const vid = document.querySelector('video');
        hookDubVideoEvents(vid);
        ensureVideoVocalDucker(vid);
        syncMseTapControl(false);
        syncBackgroundDubTimer();
        prepareDubEngine(showNotice);
        if (settings.dubVocalRemoval) {
            prepareMdxVocalRemover(showNotice);
        }
        ensureSubtitlesReadyForDubbing();
        if (settings.dubAutoVoice && mseTimeline) {
            const kickLookaheadNow = () => {
                if (!settings.voiceDubEnabled || !settings.dubAutoVoice) return;
                const vEl = document.querySelector('video');
                const units = cachedDubUnits.length > 0
                    ? cachedDubUnits
                    : (activeCues.length > 0 ? getActiveDubUnits(getLangProfile(getEffectivePrimaryLang())) : []);
                if (units.length > 0) {
                    scheduleLookaheadSpeakerScan(units, vEl ? vEl.currentTime || 0 : 0);
                }
            };
            kickLookaheadNow();
            mseDecodeChain.then(kickLookaheadNow).catch(() => { });
        }
    }

    function hookDubVideoEvents(video) {
        if (!video || !dubHookedVideos || dubHookedVideos.has(video)) return;
        dubHookedVideos.add(video);

        video.addEventListener('timeupdate', () => {
            if (!supportsVoiceDubbing || !settings.voiceDubEnabled) return;
            // Drive dubbing continuously from media playback clock whenever rAF is paused (background tab or occluded window)
            if ((typeof document !== 'undefined' && document.hidden) || (lastRafTickMs > 0 && (Date.now() - lastRafTickMs) > 180)) {
                pumpBackgroundVoiceDubbing(video);
            }
        });
        video.addEventListener('pause', () => {
            if (!supportsVoiceDubbing || !settings.voiceDubEnabled) return;
            pauseVoiceDubbing(video);
        });
        video.addEventListener('play', () => {
            if (!supportsVoiceDubbing || !settings.voiceDubEnabled) return;
            resumeVoiceDubbing(video);
            syncBackgroundDubTimer();
        });
        video.addEventListener('seeking', () => {
            if (!supportsVoiceDubbing) return;
            if (lastSpokenCueIdx !== -1 || wasDubVideoPaused || dubClipPlaying) {
                stopVoiceDubbing(video);
            }
        });
        video.addEventListener('ratechange', () => {
            dubPrefetchedKeys.clear();
        });
        video.addEventListener('volumechange', () => {
            if (!supportsVoiceDubbing) return;
            const g = videoAudioGraphMap && videoAudioGraphMap.get(video);
            const actualVol = Number.isFinite(video.volume) ? video.volume : 1;
            if (g && consumeProgrammaticVolMatch(g, actualVol)) {
                return;
            }
            if (g && g.mode === 'volume') {
                g.baseVolume = actualVol;
            }
            syncLiveDubGain(video);
        });
        const handleEnd = () => {
            if (lastSpokenCueIdx !== -1 || wasDubVideoPaused || dubClipPlaying) {
                stopVoiceDubbing(video);
            }
        };
        video.addEventListener('ended', handleEnd);
        video.addEventListener('emptied', handleEnd);
    }

    function disposeDubEngine(video, hardDispose = false) {
        if (dubBgInterval) {
            clearInterval(dubBgInterval);
            dubBgInterval = null;
        }
        stopVoiceDubbing(video);
        dubEngineReady = false;
        dubEnginePreparing = false;
        dubReadyEp = '';
        dubReadyLabel = '';
        cachedDubSourceCues = null;
        cachedDubUnitsProfileKey = '';
        cachedDubUnits = [];
        lastSpokenUnitText = '';
        autoDetectedVoiceId = '';
        autoProbeCueIdx = -1;
        autoProbeStartMs = 0;
        if (speakerTracker) speakerTracker.reset(settings.dubVoice, getConfiguredVoiceOrders(), settings.dubGenderMode);
        if (hardDispose) {
            resetLookaheadSpeakerState(false);
        } else {
            // Preserve confirmed speakers & neural ECAPA gender locks across same-video off/on toggles
            // so re-enabling dubbing resumes immediately with the exact speaker gender on frame 1.
            lookaheadRunEpoch += 1;
            lookaheadJobInFlight = false;
            if (lookaheadRetryTimer) {
                clearTimeout(lookaheadRetryTimer);
                lookaheadRetryTimer = null;
            }
            if (lookaheadClusterer && lookaheadClusterer.assignedByUnit) {
                for (const unitIdx of Array.from(lookaheadSettledUnits)) {
                    if (!lookaheadClusterer.assignedByUnit.has(unitIdx)) {
                        lookaheadSettledUnits.delete(unitIdx);
                    }
                }
            }
        }
        mdxReady = false;
        mdxPreparing = false;
        mdxStatusText = '';
        resetMdxVocalRemovalState(hardDispose);
        syncMseTapControl(false);
        dubPrefetchedKeys.clear();
        cleanupDetachedVocalDuckers();
        sendDubMessage({ type: hardDispose ? 'DUB_DISPOSE' : 'DUB_STOP' });
    }

    function handleVoiceDubToggle() {
        if (!supportsVoiceDubbing) return;
        const nextVal = !settings.voiceDubEnabled;
        saveSettings({ voiceDubEnabled: nextVal });
        if (nextVal) {
            activateVoiceDubbing(true);
        } else {
            hideMiniControlNotice();
            disposeDubEngine(document.querySelector('video'));
        }
        updateUI();
    }

    const DUB_INTERJECTION_ITEM_RE = /^(?:vay\s+can[ıi]na|vay\s+be|vay\s+arkada[şs]|v+a+y+|v+a+h+(?:\s+v+a+h+)?|o+h+\s+my\s+god|o\.?m\.?g\.?|w+h+o+a+|w+o+w+|a+h+e+m+|a+h+|a{3,}|o+h+|o{3,}|u+h+(?:\s*-?\s*(?:h+u+h+|o+h+))?|u+m+|h+(?:[ıi]+m+|m+|i+m{2,})|h+u+h+|k+h+m+|m+[hı]*m+(?:\s*-?\s*h+m+)?|m{2,}|ı{2,}[hm]*|ı+h+[ıhm]*|ı+m{2,}|ö+h+(?:ö+m*|ü+m*|m+)|e{2,}h*m*|e+h+|e+h+m+|e+r+m+|e+m{2,}|n+u+h+\s*-?\s*u+h+|p+f+|p+ü+f+|p+h+e+w+|p+s+h+|ü+f+|ö+o*f+|t+ü+h+|t+s+k+|ş+ş+t*|s+h+h+|b+r{2,}|z{3,}|g+r{2,}|a+r+g+h+|g+a+h+|g+a+s+p+|s+i+g+h+|h[ıi]+h[ıi]+|h[ıi]\s+h[ıi]|a?(?:ha){1,6}h*|h(?:e){1,6}h*|(?:ha)+h+|(?:he)+h+|o+o+f+|o+f+|u+f+|u+g+h+|e+w+|y+i+k+e+s+|y+u+h+|o+h+a+)$/;
    // Pure non-lexical filled pauses safe to strip even without trailing punctuation ("Hımm bence..." -> "Bence...")
    const DUB_UNAMBIGUOUS_FILLER_TOKEN_RE = /^(?:h+(?:ı+m+|m{2,}|i+m{2,})|ı{2,}[hm]*|ı+h+[ıhm]*|e{2,}h*m*|m{2,}|m+[hı]*m+|u+h{2,}|u+m{2,}|e+r+m+|ö+h+(?:ö+m*|ü+m*|m+)|a+h+e+m+|p+f{2,})$/;
    const DUB_PAREN_SDH_RE = /^(?:güler|gülüyor|gülüşmeler|kahkaha(?:lar)?|alkış(?:lar)?|müzik|mırıldanır|iç\s*çeker|boğaz(?:ını)?\s*temizler|nefes(?:\s*alır)?|öksürür|fısıldar|bağırır|ağlar|horlar|esner|sessizlik|hıçkırır|music|laughs?|laughter|applause|sighs?|chuckles?|coughs?|clears\s*throat|groans?|grunts?|gasps?|snorts?|hums?|panting|breathing|cheering|murmurs?|whispers?|scoffs?)$/i;

    function normalizeDubFilterToken(str) {
        return String(str || '')
            .replace(/[\u0307]/g, '')
            .toLocaleLowerCase('tr-TR')
            .replace(/["'“”‘’()«»*]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function isPureDubInterjectionClause(clauseText) {
        const lower = normalizeDubFilterToken(clauseText);
        if (!lower) return true;
        if (DUB_INTERJECTION_ITEM_RE.test(lower)) return true;

        // Also catch stacked identical/mixed reactions inside one clause (e.g. "Ahh ohh", "Hımm ah")
        const words = lower.split(/\s+/).filter(Boolean);
        if (words.length <= 1 || words.length > 6) return false;
        let idx = 0;
        while (idx < words.length) {
            const pair = idx + 1 < words.length ? `${words[idx]} ${words[idx + 1]}` : '';
            if (pair && DUB_INTERJECTION_ITEM_RE.test(pair)) {
                idx += 2;
                continue;
            }
            if (DUB_INTERJECTION_ITEM_RE.test(words[idx])) {
                idx += 1;
                continue;
            }
            return false;
        }
        return true;
    }

    function trimLeadingUnambiguousFillers(clause) {
        const rawWords = String(clause || '').trim().split(/\s+/).filter(Boolean);
        let startIdx = 0;
        while (startIdx < rawWords.length) {
            const tok = normalizeDubFilterToken(rawWords[startIdx]);
            if (tok && DUB_UNAMBIGUOUS_FILLER_TOKEN_RE.test(tok)) {
                startIdx += 1;
                continue;
            }
            break;
        }
        if (startIdx === 0) return clause;
        return rawWords.slice(startIdx).join(' ');
    }

    function stripUniversalDubInterjections(text) {
        // Keep intra-word hyphens ("uh-huh", "mm-hmm", "30-40") intact while splitting clause delimiters
        const tokens = String(text || '').split(/([.,!?;:…]+|[–—]+|\s+-\s+|(?:^|\s)-(?=\s))/);
        const kept = [];
        let strippedLeading = false;
        for (let i = 0; i < tokens.length; i += 2) {
            const rawClause = (tokens[i] || '').trim();
            const delim = (tokens[i + 1] || '').trim();
            if (!rawClause) continue;
            if (isPureDubInterjectionClause(rawClause)) {
                if (kept.length === 0) {
                    strippedLeading = true;
                } else if (/^[.!?…]+$/.test(delim) && /^[,;:\-–—]+$/.test(kept[kept.length - 1].delim)) {
                    kept[kept.length - 1].delim = delim;
                }
                continue;
            }
            const trimmedClause = trimLeadingUnambiguousFillers(rawClause);
            if (!trimmedClause) {
                if (kept.length === 0) strippedLeading = true;
                continue;
            }
            if (trimmedClause !== rawClause && kept.length === 0) {
                strippedLeading = true;
            }
            kept.push({ clause: trimmedClause, delim });
        }
        let joined = kept
            .map((item) => {
                if (!item.delim) return item.clause;
                if (item.delim === '-' || item.delim === '–' || item.delim === '—') {
                    return `${item.clause} ${item.delim}`;
                }
                return `${item.clause}${item.delim}`;
            })
            .join(' ')
            .replace(/\s+/g, ' ')
            .replace(/^[\s.,!?;:…–—-]+/, '')
            .trim();
        if (strippedLeading && joined && /^[a-zçğıöşü]/.test(joined) && !/^[a-zçğıöşü][A-ZÇĞIİÖŞÜ]/.test(joined)) {
            joined = joined[0].toLocaleUpperCase('tr-TR') + joined.slice(1);
        }
        return joined;
    }

    function extractDubSpeakableText(rawText, profile) {
        let cleaned = collapseCueNewlines(rawText, profile)
            .replace(/\[[^\]]+\]/g, ' ')
            .replace(/\*[^*\n]{1,40}\*/g, ' ')
            .replace(/(?:^|\s)>>+(?=\s|$)/g, ' ')
            .replace(/[♪♫♬]+/g, ' ');
        cleaned = cleaned.replace(/\(([^)\n]{1,45})\)/g, (full, inner) => {
            const trimmedInner = String(inner || '').trim();
            if (!trimmedInner) return ' ';
            if (isPureDubInterjectionClause(trimmedInner) || DUB_PAREN_SDH_RE.test(trimmedInner)) {
                return ' ';
            }
            return full;
        });
        cleaned = cleaned.replace(/\s+/g, ' ').trim();
        if (!cleaned) return '';
        return stripUniversalDubInterjections(cleaned);
    }

    function collectSpeakerArrowStartTimesSec(json3) {
        const times = [];
        const evs = (json3 && Array.isArray(json3.events)) ? json3.events : null;
        if (!evs) return times;
        for (let i = 0; i < evs.length; i++) {
            const ev = evs[i];
            if (!ev || !Array.isArray(ev.segs)) continue;
            const baseMs = typeof ev.tStartMs === 'number' ? ev.tStartMs : 0;
            for (let k = 0; k < ev.segs.length; k++) {
                const u = ev.segs[k] && ev.segs[k].utf8;
                if (u && (u.includes('>>') || (k === 0 && /^\s*[-–—]\s*[A-Za-zÇĞIİÖŞÜçğıöşü"'“]/.test(u)))) {
                    const off = typeof ev.segs[k].tOffsetMs === 'number' ? ev.segs[k].tOffsetMs : 0;
                    times.push((baseMs + off) / 1000);
                }
            }
        }
        return times;
    }

    /**
     * Merges rapid micro-cues ("Herkese selam." 0.28s + next line) into fluent natural phrases
     * so short utterances never get chopped mid-word while keeping exact visual sync.
     */
    function buildDubUnits(cues, profile) {
        const arrowTimes = collectSpeakerArrowStartTimesSec(lastSourceJson3 || lastRawJson3);
        let arrowPtr = 0;
        const items = [];
        for (let i = 0; i < cues.length; i++) {
            const c = cues[i];
            // Sports reaction mode: mute background TV commentator lines in dubbing while keeping subtitles visible on screen
            if (c && c.aiSpeakerTag === 'SKIP') continue;
            const rawTrim = String(c.text || '').trim();
            const hasDashTurn = /^[-–—]\s*[A-Za-zÇĞIİÖŞÜçğıöşü"'“]/.test(rawTrim);
            const dubTextSource = (c.spokenText && String(c.spokenText).trim()) ? c.spokenText : c.text;
            const text = extractDubSpeakableText(dubTextSource, profile);
            if (!text) continue;
            let hasSpeakerArrow = hasDashTurn;
            while (arrowPtr < arrowTimes.length && arrowTimes[arrowPtr] < c.start - 0.65) {
                arrowPtr += 1;
            }
            if (arrowPtr < arrowTimes.length && arrowTimes[arrowPtr] <= c.start + 0.55) {
                hasSpeakerArrow = true;
            }
            const origTrim = String(c.origText || c.text || '').replace(/\s+/g, ' ').trim();
            items.push({ start: c.start, end: c.end, text, origText: origTrim, hasSpeakerArrow, aiSpeakerTag: c.aiSpeakerTag || '' });
        }
        const autoVoiceActive = Boolean(settings.dubAutoVoice);
        const units = [];
        let i = 0;
        while (i < items.length) {
            let start = items[i].start;
            let end = items[i].end;
            let text = items[i].text;
            let origText = items[i].origText;
            let unitAiTag = items[i].aiSpeakerTag || '';
            const hasSpeakerArrow = items[i].hasSpeakerArrow;
            let merges = 0;

            while (i + 1 < items.length && merges < 2) {
                const nxt = items[i + 1];
                if (nxt.hasSpeakerArrow) break;
                if (autoVoiceActive && unitAiTag && nxt.aiSpeakerTag && unitAiTag !== nxt.aiSpeakerTag) break;
                const gap = nxt.start - end;
                if (gap > 0.28) break;
                const curDur = end - start;
                const nxtDur = nxt.end - nxt.start;
                const combinedDur = nxt.end - start;
                const combinedLen = text.length + 1 + nxt.text.length;
                const curEndsSent = /[.!?…]["')\]»]*$/.test(text);
                // In Auto Speaker mode, keep complete sentences separate so speaker changes aren't merged together
                if (autoVoiceActive && curEndsSent) break;

                const curCps = text.length / Math.max(0.35, curDur);
                const nxtCps = nxt.text.length / Math.max(0.35, nxtDur);
                const combinedCps = combinedLen / Math.max(0.35, combinedDur);
                const shouldMerge =
                    (curDur < 1.15 && combinedLen <= 145 && combinedDur <= 6.8) ||
                    (nxtDur < 0.90 && nxt.text.length <= 28 && combinedLen <= 135 && combinedDur <= 5.2) ||
                    (!curEndsSent && curDur < 2.2 && combinedLen <= 130 && combinedDur <= 3.8) ||
                    (!curEndsSent && gap <= 0.22 && curCps > 24 && nxtCps < 23 && combinedCps <= curCps * 0.80 && combinedLen <= 195 && combinedDur <= 7.8);

                if (!shouldMerge) break;
                if (!/[.!?,;:…]["')\]»]*$/.test(text)) {
                    const nextStartsUpper = /^[A-ZÇĞIİÖŞÜ]/.test(nxt.text);
                    if (gap >= 0.14 || nextStartsUpper) {
                        text += ',';
                    }
                }
                text += ' ' + nxt.text;
                if (nxt.origText) origText = origText ? `${origText} ${nxt.origText}` : nxt.origText;
                if (!unitAiTag && nxt.aiSpeakerTag) unitAiTag = nxt.aiSpeakerTag;
                end = Math.max(end, nxt.end);
                i += 1;
                merges += 1;
            }

            const prevUnit = units.length > 0 ? units[units.length - 1] : null;
            const gapBefore = prevUnit ? Math.max(0, start - prevUnit.end) : 99;
            const origSpeakChars = origText.replace(/[^A-Za-z0-9ÇĞIİÖŞÜçğıöşü]/g, '').length;
            const unitDur = Math.max(0.35, end - start);
            const speechRateCps = origSpeakChars >= 10 ? Number((origSpeakChars / unitDur).toFixed(2)) : 0;
            units.push({ unitIdx: units.length, start, end, text, hasSpeakerArrow, aiSpeakerTag: unitAiTag, speechRateCps, gapBefore });
            i += 1;
        }

        for (let u = 0; u < units.length; u++) {
            const cur = units[u];
            const nxt = u + 1 < units.length ? units[u + 1] : null;
            const endsSent = /[.!?…]["')\]»]*$/.test(cur.text);
            const gapAfter = nxt ? (nxt.start - cur.end) : 99;
            cur.keepContinuation = Boolean(!endsSent && nxt && !nxt.hasSpeakerArrow && gapAfter <= 0.25);

            const curDensity = cur.text.length / Math.max(0.4, cur.end - cur.start);
            const maxTailExt = curDensity > 20 ? 0.65 : 0.25;
            let hardEnd = cur.end;
            if (nxt) {
                if (nxt.start < cur.end) {
                    hardEnd = nxt.start;
                } else {
                    hardEnd = Math.min(cur.end + maxTailExt, Math.max(cur.end, nxt.start - 0.04));
                }
            }
            cur.baseWindowSec = Math.min(11.5, Math.max(0.40, hardEnd - cur.start));
        }
        return units;
    }

    function getActiveDubUnits(profile) {
        const profileKey = `${(profile && profile.code) || ''}|${settings.dubAutoVoice ? 'a1' : 'a0'}`;
        if (cachedDubSourceCues !== activeCues || cachedDubUnitsProfileKey !== profileKey) {
            cachedDubSourceCues = activeCues;
            cachedDubUnitsProfileKey = profileKey;
            cachedDubUnits = buildDubUnits(activeCues, profile);
            lookaheadRunEpoch += 1;
            lookaheadJobInFlight = false;
            lookaheadSettledUnits.clear();
            if (lookaheadClusterer) lookaheadClusterer.assignedByUnit.clear();
        }
        return cachedDubUnits;
    }

    function rememberDubPrefetchKey(pfKey) {
        if (dubPrefetchedKeys.has(pfKey)) {
            dubPrefetchedKeys.delete(pfKey);
        }
        dubPrefetchedKeys.add(pfKey);
        while (dubPrefetchedKeys.size > MAX_DUB_PREFETCH_KEYS) {
            const oldest = dubPrefetchedKeys.keys().next().value;
            dubPrefetchedKeys.delete(oldest);
        }
    }

    function findUpcomingCueIdx(cues, t) {
        for (let i = 0; i < cues.length; i++) {
            if (cues[i].start > t) return i;
        }
        return -1;
    }

    function resolveInstantMseVoice(unit, t) {
        if (!mseTimeline || !SpeakerDetectorApi || typeof SpeakerDetectorApi.computeCueYINPitch16k !== 'function' || !SpeakerDetectorApi.LookaheadSpeakerClusterer) {
            return null;
        }
        const gMode = normalizeDubGenderMode(settings.dubGenderMode);
        if (gMode === 'male' || gMode === 'female') {
            const orders = getConfiguredVoiceOrders();
            return {
                voiceId: gMode === 'female' ? orders.female[0] : orders.male[0],
                gender: gMode,
                tempoScale: 1.0
            };
        }
        let pcm16 = null;
        const s0 = Math.max(0, unit.start - 0.10);
        const s1 = Math.min(unit.end, unit.start + 3.2);
        if (s1 - s0 >= 0.35 && mseTimeline.hasCoverage(s0, s1)) {
            pcm16 = mseTimeline.extractSlice16k(s0, s1);
        } else if (!unit.hasSpeakerArrow && unit.gapBefore < 0.75) {
            const back0 = Math.max(0, t - 2.8);
            const back1 = Math.min(unit.end, t + 0.5);
            if (back1 - back0 >= 0.45 && mseTimeline.hasCoverage(back0, back1)) {
                pcm16 = mseTimeline.extractSlice16k(back0, back1);
            }
        }
        if (!pcm16 || pcm16.length < 4800) return null;
        const yin = SpeakerDetectorApi.computeCueYINPitch16k(pcm16, 0, pcm16.length);
        if (!yin || (Number(yin.voicedFrames) || 0) < 3) return null;
        const acc = SpeakerDetectorApi.LookaheadSpeakerClusterer.createAcoustics();
        SpeakerDetectorApi.LookaheadSpeakerClusterer.addCueAcoustics(acc, {
            f0Hz: yin.f0Hz,
            f0P25: yin.f0P25,
            f0Quantiles: yin.f0Quantiles,
            sub165: yin.sub165,
            vtlHz: yin.vtlHz,
            f4Hz: yin.f4Hz,
            voicedFrames: yin.voicedFrames
        });
        const ev = SpeakerDetectorApi.LookaheadSpeakerClusterer.scoreGenderFromAcoustics(acc);
        if (!ev || !ev.hasEvidence) return null;
        // Conservative acoustic threshold before ECAPA-TDNN arrives so thin-voiced men never start female
        const gender = ev.score >= 0.24 ? 'female' : 'male';
        const orders = getConfiguredVoiceOrders();
        return {
            voiceId: gender === 'female' ? orders.female[0] : orders.male[0],
            gender,
            tempoScale: 1.0
        };
    }

    function processVoiceDubbing(video, t, adNow, profile) {
        const sameLangSkipped = shouldAutoSkipSameLang(lastSourceLang, getEffectivePrimaryLang(), settings.autoSkipSameLang !== false);
        if (!isVoiceDubEffectivelyEnabled() || !isSubtitlesEffectivelyVisible() || sameLangSkipped || adNow || !video || activeCues.length === 0) {
            if (lastSpokenCueIdx !== -1 || dubDuckReleaseTimer || wasDubVideoPaused || dubClipPlaying) {
                stopVoiceDubbing(video);
            }
            return;
        }

        hookDubVideoEvents(video);

        // Wait at 100% normal volume until WebGPU/ONNX engine finishes initializing
        if (!dubEngineReady) {
            if (!dubEnginePreparing) prepareDubEngine(true);
            return;
        }

        const rate = Math.max(0.5, video.playbackRate || 1);
        const nowWallMs = Date.now();
        if (lastDubLoopTime >= 0) {
            const mediaDelta = t - lastDubLoopTime;
            const wallDeltaSec = lastDubLoopWallMs > 0 ? Math.max(0, (nowWallMs - lastDubLoopWallMs) / 1000) : 0;
            // Distinguish genuine user seeks from background-tab rAF throttling where mediaDelta tracks wall time
            const isBackwardSeek = mediaDelta < -0.18;
            const isForwardSeek = mediaDelta > 0.55 && Math.abs(mediaDelta - wallDeltaSec * rate) > 0.72;
            if (isBackwardSeek || isForwardSeek) {
                stopVoiceDubbing(video);
            }
        }
        lastDubLoopTime = t;
        lastDubLoopWallMs = nowWallMs;

        if (video.paused) {
            if (!wasDubVideoPaused) {
                pauseVoiceDubbing(video);
            }
            return;
        }
        if (wasDubVideoPaused) {
            resumeVoiceDubbing(video);
        }

        if (settings.dubVocalRemoval) {
            if (!mdxReady && !mdxPreparing) {
                prepareMdxVocalRemover(false);
            } else if (mdxReady) {
                syncMdxInstrumentalPlayback(video, dubClipPlaying);
                scheduleMdxSeparationScan(video, true);
            }
        }

        const units = getActiveDubUnits(profile);
        if (units.length === 0) return;

        const isBgClock = Boolean((typeof document !== 'undefined' && document.hidden) || (lastRafTickMs > 0 && (nowWallMs - lastRafTickMs) > 180));
        const isAutoMode = Boolean(settings.dubAutoVoice && speakerTracker);
        let targetUnitIdx = findActiveCueIndex(units, t);
        const hangoverSec = Math.max(1.2, 1.8 * rate);
        if (dubClipPlaying && targetUnitIdx === -1 && lastSpokenCueIdx >= 0 && lastSpokenCueIdx < units.length && t > units[lastSpokenCueIdx].end + hangoverSec) {
            dubClipPlaying = false;
            setVideoDubDucking(video, false);
        }
        // Pre-trigger early (-100ms foreground, -220ms background/occluded media clock) when ready
        const preTriggerSec = isBgClock ? 0.22 : 0.10;
        if (targetUnitIdx === -1 && !dubClipPlaying) {
            const nextIdx = findUpcomingCueIdx(units, t);
            if (nextIdx !== -1 && (units[nextIdx].start - t) / rate <= preTriggerSec) {
                const hasLookaheadNext = Boolean(
                    isAutoMode &&
                    lookaheadClusterer &&
                    lookaheadClusterer.assignedByUnit &&
                    lookaheadClusterer.assignedByUnit.has(units[nextIdx].unitIdx)
                );
                if (!isAutoMode || hasLookaheadNext || isBgClock) {
                    targetUnitIdx = nextIdx;
                }
            }
        }

        if (isAutoMode) {
            if (mseTimeline) mseTimeline.pruneBefore(t, settings.dubPerformanceMode ? 10 : 25);
            scheduleLookaheadSpeakerScan(units, t);
        }

        const isPendingDispatch = targetUnitIdx !== -1 && (targetUnitIdx !== lastSpokenCueIdx || units[targetUnitIdx].text !== lastSpokenUnitText);
        if (isAutoMode && !isPendingDispatch) {
            const bodyElapsedMs = targetUnitIdx !== -1
                ? Math.max(0, Math.round(((t - units[targetUnitIdx].start) / rate) * 1000))
                : 100;
            sampleSpeakerAudio(video, false, false, bodyElapsedMs);
        }

        // Dispatch active dub unit PLAY first (also re-sync if unit text updated dynamically via progressive AI)
        if (isPendingDispatch) {
            const unit = units[targetUnitIdx];
            const fullWinSec = unit.baseWindowSec / rate;
            const lateOffsetSec = Math.max(0, (t - unit.start) / rate);
            const maxLateSec = isBgClock
                ? Math.min(2.0, Math.max(0.85, fullWinSec * 0.70))
                : Math.min(1.5, Math.max(0.50, fullWinSec * 0.55));
            if (lateOffsetSec <= maxLateSec) {
                let activeVoice = normalizeDubVoiceId(settings.dubVoice);
                let activeTempo = 1.0;
                if (isAutoMode) {
                    const lookaheadPick = lookaheadClusterer ? lookaheadClusterer.assignedByUnit.get(unit.unitIdx) : null;
                    if (lookaheadPick && lookaheadPick.voiceId) {
                        autoProbeCueIdx = -1;
                        autoProbeStartMs = 0;
                        activeVoice = normalizeDubVoiceId(lookaheadPick.voiceId);
                        activeTempo = (lookaheadPick.speakerUid && typeof lookaheadClusterer.getSpeakerTempoScale === 'function')
                            ? lookaheadClusterer.getSpeakerTempoScale(lookaheadPick.speakerUid)
                            : (Number(lookaheadPick.tempoScale) || 1.0);
                        if (speakerTracker) {
                            speakerTracker.currentVoiceId = activeVoice;
                            speakerTracker.currentGender = lookaheadPick.gender || (activeVoice.startsWith('f') ? 'female' : 'male');
                        }
                    } else {
                        // Briefly hold the very first utterance on cold start / post-toggle when lookahead + ECAPA
                        // is actively resolving on buffered MSE audio so Cue 0 starts in the verified speaker voice.
                        const isColdCluster = Boolean(!lookaheadClusterer || !lookaheadClusterer.speakers || lookaheadClusterer.speakers.length === 0 || !autoDetectedVoiceId);
                        const hasBufferedUnit = Boolean(mseTimeline && mseTimeline.hasCoverage(unit.start, Math.min(unit.end, unit.start + 0.45)));
                        if (!isBgClock && isColdCluster && lookaheadJobInFlight && hasBufferedUnit && lateOffsetSec < Math.min(0.48, fullWinSec * 0.24) && (fullWinSec - lateOffsetSec) >= 0.55) {
                            return;
                        }
                        const mseFallback = resolveInstantMseVoice(unit, t);
                        if (mseFallback && mseFallback.voiceId) {
                            autoProbeCueIdx = -1;
                            autoProbeStartMs = 0;
                            activeVoice = normalizeDubVoiceId(mseFallback.voiceId);
                            activeTempo = Number(mseFallback.tempoScale) || 1.0;
                            if (speakerTracker) {
                                speakerTracker.currentVoiceId = activeVoice;
                                speakerTracker.currentGender = mseFallback.gender;
                                speakerTracker.hasObservedSpeech = true;
                            }
                        } else {
                            const liveGraph = ensureVideoVocalDucker(video);
                            const canProbeAudio = Boolean(liveGraph && liveGraph.mode === 'webaudio' && liveGraph.speakerAnalyser);
                            const isContinuingProbe = autoProbeCueIdx === targetUnitIdx;
                            const freshProbeN = isContinuingProbe
                                ? (typeof speakerTracker.getFreshProbeCount === 'function' ? speakerTracker.getFreshProbeCount() : speakerTracker.probeSamples.length)
                                : 0;
                            const isTightContinuation = unit.gapBefore < 0.15 && !unit.hasSpeakerArrow && fullWinSec < 2.2;
                            const adaptiveMaxSec = isTightContinuation
                                ? Math.min(0.14, Math.max(0.06, fullWinSec * 0.18))
                                : Math.min(0.42, Math.max(0.16, fullWinSec * 0.38));
                            const maxHoldProbeSec = freshProbeN < 2
                                ? (isTightContinuation ? adaptiveMaxSec : Math.max(0.22, adaptiveMaxSec))
                                : Math.min(0.215, adaptiveMaxSec);
                            const needsTurnProbe = !isBgClock
                                && canProbeAudio
                                && targetUnitIdx !== lastSpokenCueIdx
                                && speakerTracker.shouldHoldForTurnProbe(unit)
                                && lateOffsetSec < maxHoldProbeSec;
                            if (needsTurnProbe) {
                                let firstEntry = false;
                                if (autoProbeCueIdx !== targetUnitIdx) {
                                    autoProbeCueIdx = targetUnitIdx;
                                    autoProbeStartMs = nowWallMs;
                                    speakerTracker.beginCueProbe(unit);
                                    firstEntry = true;
                                }
                                sampleSpeakerAudio(video, true, firstEntry);
                                const elapsedProbeMs = nowWallMs - autoProbeStartMs;
                                const curFreshN = typeof speakerTracker.getFreshProbeCount === 'function'
                                    ? speakerTracker.getFreshProbeCount()
                                    : speakerTracker.probeSamples.length;
                                const curMaxHoldSec = curFreshN < 2
                                    ? (isTightContinuation ? adaptiveMaxSec : Math.max(0.22, adaptiveMaxSec))
                                    : Math.min(0.215, adaptiveMaxSec);
                                const maxProbeMs = Math.round(curMaxHoldSec * 1000);
                                const ready = typeof speakerTracker.hasReadyProbe === 'function'
                                    ? speakerTracker.hasReadyProbe(elapsedProbeMs)
                                    : speakerTracker.probeSamples.length >= 3;
                                if (!ready && elapsedProbeMs < maxProbeMs) {
                                    return;
                                }
                            } else if (autoProbeCueIdx !== targetUnitIdx) {
                                speakerTracker.beginCueProbe(unit);
                                autoProbeStartMs = nowWallMs - Math.round(lateOffsetSec * 1000);
                                sampleSpeakerAudio(video, true, true);
                            }
                            const picked = speakerTracker.selectVoiceForCue(unit);
                            autoProbeCueIdx = -1;
                            autoProbeStartMs = 0;
                            activeVoice = normalizeDubVoiceId(picked.voiceId);
                        }
                    }
                    if (autoDetectedVoiceId !== activeVoice) {
                        autoDetectedVoiceId = activeVoice;
                        if (dubReadyEp) {
                            dubReadyLabel = formatDubReadyLabel(dubReadyEp, activeVoice, getBrowserUiStrings());
                        }
                        updateUI();
                    }
                }
                lastSpokenCueIdx = targetUnitIdx;
                lastSpokenUnitText = unit.text;
                if (dubDuckReleaseTimer) {
                    clearTimeout(dubDuckReleaseTimer);
                    dubDuckReleaseTimer = null;
                }
                const remSec = Math.max(0.38, fullWinSec - lateOffsetSec);
                dubClipPlaying = true;
                setVideoDubDucking(video, true);
                dubPlayGen += 1;
                const playGenSent = dubPlayGen;
                const isPerfMode = Boolean(settings.dubPerformanceMode);
                sendDubMessage({
                    type: 'DUB_PLAY',
                    cueIdx: targetUnitIdx,
                    text: unit.text,
                    targetDurationSec: remSec,
                    keepContinuation: unit.keepContinuation,
                    playGeneration: playGenSent,
                    dubGain: getEffectiveDubGain(video),
                    voice: activeVoice,
                    speakerTempo: activeTempo,
                    performanceMode: isPerfMode
                }).then((res) => {
                    if (playGenSent === dubPlayGen && (!res || (!res.ok && !res.pausedDeferred))) {
                        dubClipPlaying = false;
                        setVideoDubDucking(video, false);
                    }
                });
            }
        }

        // Pre-synthesize upcoming dub units (fewer in Performance Mode to lower GPU/CPU bursts)
        const isPerfMode = Boolean(settings.dubPerformanceMode);
        const prefetchStart = targetUnitIdx !== -1 ? targetUnitIdx + 1 : findUpcomingCueIdx(units, t);
        const prefetchWindow = isPerfMode ? (isBgClock ? 2 : 1) : (isBgClock ? 4 : 3);
        const waitingInitialCluster = Boolean(isAutoMode && lookaheadJobInFlight && (!lookaheadClusterer || !lookaheadClusterer.speakers || lookaheadClusterer.speakers.length === 0));
        if (prefetchStart >= 0) {
            const fallbackVoice = isAutoMode
                ? normalizeDubVoiceId(autoDetectedVoiceId || (speakerTracker && speakerTracker.currentVoiceId) || settings.dubVoice)
                : normalizeDubVoiceId(settings.dubVoice);
            for (let k = prefetchStart; k < Math.min(units.length, prefetchStart + prefetchWindow); k++) {
                const u = units[k];
                const pfAssigned = isAutoMode && lookaheadClusterer ? lookaheadClusterer.assignedByUnit.get(u.unitIdx) : null;
                if (waitingInitialCluster && !pfAssigned) break;
                if (isAutoMode && !pfAssigned && (u.hasSpeakerArrow || u.gapBefore >= 0.40)) break;
                const pfVoice = pfAssigned ? normalizeDubVoiceId(pfAssigned.voiceId) : fallbackVoice;
                const pfTempo = (pfAssigned && pfAssigned.speakerUid && lookaheadClusterer && typeof lookaheadClusterer.getSpeakerTempoScale === 'function')
                    ? lookaheadClusterer.getSpeakerTempoScale(pfAssigned.speakerUid)
                    : (pfAssigned && Number(pfAssigned.tempoScale) ? Number(pfAssigned.tempoScale) : 1.0);
                const winSec = u.baseWindowSec / rate;
                const pfKey = `${currentVideoId}|${pfVoice}|t${Math.round(pfTempo * 20)}|${k}|${u.text}|${Math.round(winSec * 5)}`;
                if (!dubPrefetchedKeys.has(pfKey)) {
                    rememberDubPrefetchKey(pfKey);
                    sendDubMessage({
                        type: 'DUB_PREFETCH',
                        cueIdx: k,
                        text: u.text,
                        targetDurationSec: winSec,
                        keepContinuation: u.keepContinuation,
                        voice: pfVoice,
                        speakerTempo: pfTempo,
                        performanceMode: isPerfMode
                    });
                }
            }
        }
    }

    function scheduleSubtitleTick() {
        if (pausedThrottleTimer) {
            clearTimeout(pausedThrottleTimer);
            pausedThrottleTimer = null;
            requestAnimationFrame(subtitleLoop);
        }
    }

    function subtitleLoop() {
        pausedThrottleTimer = null;
        lastRafTickMs = Date.now();
        const vid = getCurrentVideoId();
        if (vid !== currentVideoId || (activeCues.length > 0 && loadedVideoId && (!vid || loadedVideoId !== vid))) {
            resetSubtitlesForNewVideo(vid);
        }

        if (!cachedPlayerEl || !cachedPlayerEl.isConnected) {
            cachedPlayerEl = document.querySelector('#movie_player, .html5-video-player');
        }
        const player = cachedPlayerEl;
        const adNow = syncAdPlaybackState(player);

        if (!cachedVideoEl || !cachedVideoEl.isConnected) {
            cachedVideoEl = document.querySelector('video');
            if (cachedVideoEl && !cachedVideoEl.dataset.fysLoopHooked) {
                cachedVideoEl.dataset.fysLoopHooked = '1';
                cachedVideoEl.addEventListener('play', scheduleSubtitleTick);
                cachedVideoEl.addEventListener('seeked', () => {
                    lastPlainRenderKey = '';
                    scheduleSubtitleTick();
                });
                cachedVideoEl.addEventListener('enterpictureinpicture', () => {
                    const ov = document.getElementById('fysOverlay');
                    if (ov && cachedPlayerEl) applyOverlayPosition(ov, cachedPlayerEl);
                });
                cachedVideoEl.addEventListener('leavepictureinpicture', () => {
                    const ov = document.getElementById('fysOverlay');
                    if (ov && cachedPlayerEl) applyOverlayPosition(ov, cachedPlayerEl);
                });
            }
        }
        const video = cachedVideoEl;

        if (!cachedTextEl || !cachedTextEl.isConnected) {
            cachedTextEl = document.getElementById('fysText');
            lastAppliedFontSize = 0;
            lastPlainRenderKey = '';
        }
        const textEl = cachedTextEl;

        if (video && textEl && !isStatusLock && !isGenerating) {
            if (lastAppliedFontSize !== settings.fontSize) {
                textEl.style.fontSize = `${settings.fontSize}px`;
                lastAppliedFontSize = settings.fontSize;
            }
            const effectivePrimary = getEffectivePrimaryLang();
            const profile = getLangProfile(effectivePrimary);

            const subsVisibleNow = isSubtitlesEffectivelyVisible();
            const dubActiveNow = isVoiceDubEffectivelyEnabled();
            const dualEnabledNow = isDualEffectivelyEnabled();

            if (adNow || !subsVisibleNow || activeCues.length === 0) {
                if (textEl.style.visibility !== 'hidden') hideText(textEl);
                lastDualRenderKey = '';
                lastKaraokeKey = '';
                lastPlainRenderKey = '';
                if (lastSpokenCueIdx !== -1 || dubDuckReleaseTimer || wasDubVideoPaused) {
                    stopVoiceDubbing(video);
                }
            } else {
                const t = video.currentTime;
                processVoiceDubbing(video, t, adNow, profile);
                const hideVisualSubsForDub = Boolean(dubActiveNow && settings.dubHideSubtitles);
                if (hideVisualSubsForDub) {
                    if (textEl.style.visibility !== 'hidden') hideText(textEl);
                    lastDualRenderKey = '';
                    lastKaraokeKey = '';
                    lastPlainRenderKey = '';
                } else {
                const isDualActive = Boolean(dualEnabledNow && hasDualTracks && dualCues.length > 0 && dualSecondaryTexts.length === dualCues.length);
                if (isDualActive) {
                    lastPlainRenderKey = '';
                    const dualProfile = getLangProfile(normalizeDualLang(settings.dualLang, effectivePrimary));
                    renderDualSubtitle(textEl, profile, dualProfile, t, player);
                    if (transcriptPanel && transcriptPanel.isOpen()) {
                        transcriptPanel.updateActiveIndex(findActiveCueIndex(activeCues, t));
                    }
                } else {
                    lastDualRenderKey = '';
                    const maxLinePx = getSubtitleMaxLinePx(player, settings.fontSize, false);
                    if (settings.subtitleMode === 'karaoke') {
                        lastPlainRenderKey = '';
                        textEl.style.textAlign = 'center';
                        const segIdx = findActiveSegmentIndex(activeSegments, t);
                        const seg = segIdx !== -1 ? activeSegments[segIdx] : null;
                        if (seg) {
                            const words = (seg.words && seg.words.length > 0)
                                ? seg.words
                                : computeWordTimings(seg.text, seg.start, seg.end, profile);
                            if (words.length > 0) {
                                const dispWords = applyContinuationEllipsisToWords(activeSegments, segIdx, words, Boolean(settings.continuationEllipsis));
                                const windowWords = getVisibleWordWindow(dispWords, t);
                                renderKaraokeDom(textEl, windowWords, t, profile, maxLinePx, settings.fontSize);
                                showTextEl(textEl, false);
                            } else {
                                const dispSegText = formatDisplayCueText(activeSegments, segIdx, Boolean(settings.continuationEllipsis));
                                showText(textEl, wrapLineSnugly(dispSegText, settings.fontSize, maxLinePx, profile), seg.text);
                            }
                        } else {
                            if (textEl.style.visibility !== 'hidden') hideText(textEl);
                            lastKaraokeKey = '';
                        }
                        if (transcriptPanel && transcriptPanel.isOpen()) {
                            transcriptPanel.updateActiveIndex(findActiveCueIndex(activeCues, t));
                        }
                    } else {
                        // Normal clean segmented subtitles with render-key memoization
                        const cueIdx = findActiveCueIndex(activeCues, t);
                        const widthBucket = Math.round(maxLinePx / 16);
                        const plainKey = `${cueIdx}|${settings.fontSize}|${widthBucket}|${settings.continuationEllipsis ? 1 : 0}|${settings.wordLookupEnabled ? 1 : 0}|${effectivePrimary}`;
                        if (plainKey !== lastPlainRenderKey) {
                            lastPlainRenderKey = plainKey;
                            textEl.style.textAlign = 'center';
                            const dispText = cueIdx !== -1 ? formatDisplayCueText(activeCues, cueIdx, Boolean(settings.continuationEllipsis)) : '';
                            const currentLine = dispText ? wrapLineSnugly(dispText, settings.fontSize, maxLinePx, profile) : '';
                            if (currentLine) {
                                showText(textEl, currentLine, activeCues[cueIdx] ? activeCues[cueIdx].text : dispText);
                            } else {
                                hideText(textEl);
                            }
                            if (transcriptPanel && transcriptPanel.isOpen()) {
                                transcriptPanel.updateActiveIndex(cueIdx);
                            }
                        }
                        lastKaraokeKey = '';
                    }
                }
                }
            }
        }

        // Throttle idle/paused/non-watch ticks, and ease active rAF frequency in Performance Mode when not rendering word-level karaoke
        const perfThrottleActive = Boolean(
            settings.dubPerformanceMode
            && !isGenerating
            && (settings.subtitleMode !== 'karaoke' || (isVoiceDubEffectivelyEnabled() && settings.dubHideSubtitles))
        );
        if ((!video || video.paused || !currentVideoId) && !isGenerating) {
            pausedThrottleTimer = setTimeout(() => {
                pausedThrottleTimer = null;
                requestAnimationFrame(subtitleLoop);
            }, (!video || !currentVideoId) ? 320 : 140);
        } else if (perfThrottleActive) {
            pausedThrottleTimer = setTimeout(() => {
                pausedThrottleTimer = null;
                requestAnimationFrame(subtitleLoop);
            }, 45);
        } else {
            requestAnimationFrame(subtitleLoop);
        }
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
            const changedKeys = new Set();
            for (const [k, ch] of Object.entries(changes)) {
                if (k === AI_PERSIST_CACHE_KEY || k === USAGE_STORAGE_KEY) continue;
                const prevVal = settings[k];
                const nextVal = ch.newValue;
                settings[k] = nextVal;
                const sameArray = Array.isArray(prevVal) && Array.isArray(nextVal)
                    && prevVal.length === nextVal.length
                    && prevVal.every((v, i) => v === nextVal[i]);
                if (nextVal === prevVal || sameArray) continue;
                changedKeys.add(k);
                if (k === 'targetLang') langChanged = true;
                if (k === 'stripSoundTags') filterChanged = true;
                if (k === 'aiTranslateEnabled' || k === 'geminiApiKey' || k === 'geminiModel') aiChanged = true;
                if (k === 'dualEnabled' || k === 'dualLang') dualTrackChanged = true;
            }
            settings.targetLang = String(settings.targetLang || DEFAULT_PRIMARY_LANG).trim() || DEFAULT_PRIMARY_LANG;
            settings.lastManualLang = (!isAutoLanguageCode(settings.targetLang))
                ? settings.targetLang
                : ((!isAutoLanguageCode(settings.lastManualLang) && settings.lastManualLang) ? String(settings.lastManualLang).trim() : DEFAULT_PRIMARY_LANG);
            if (!['karaoke', 'plain'].includes(settings.subtitleMode)) {
                settings.subtitleMode = 'plain';
            }
            settings.subtitleColor = normalizeHexColor(settings.subtitleColor, STORAGE_DEFAULTS.subtitleColor);
            settings.subtitleBgColor = normalizeBgColor(settings.subtitleBgColor);
            settings.subtitleBgOpacity = normalizeOpacity(settings.subtitleBgOpacity);
            settings.subtitleBorderColor = normalizeBorderColor(settings.subtitleBorderColor);
            settings.dualEnabled = Boolean(settings.dualEnabled);
            settings.dualLang = normalizeDualLang(settings.dualLang, getEffectivePrimaryLang());
            settings.dualOrder = normalizeDualOrder(settings.dualOrder);
            settings.dualSecondaryColor = normalizeHexColor(settings.dualSecondaryColor, STORAGE_DEFAULTS.dualSecondaryColor);
            settings.dualSecondaryScale = normalizeDualScale(settings.dualSecondaryScale);
            settings.stripSoundTags = settings.stripSoundTags !== false;
            settings.continuationEllipsis = Boolean(settings.continuationEllipsis);
            settings.wordLookupEnabled = Boolean(settings.wordLookupEnabled);
            if (changedKeys.has('wordLookupEnabled') && !settings.wordLookupEnabled && wordLookup) {
                wordLookup.close(false);
            }
            settings.dubPerformanceMode = Boolean(settings.dubPerformanceMode);
            if (changedKeys.has('dubPerformanceMode')) {
                applyPerformanceModeChange(settings.dubPerformanceMode);
            }
            settings.autoSkipSameLang = settings.autoSkipSameLang !== false;
            settings.dubDuckLevel = normalizeDuckLevel(settings.dubDuckLevel);
            settings.channelRules = normalizeChannelRules(settings.channelRules);
            if (changedKeys.has('continuationEllipsis') || changedKeys.has('wordLookupEnabled') || changedKeys.has('subtitleMode')) {
                invalidateSubtitleRenderCache(true);
            }
            settings.voiceDubEnabled = Boolean(settings.voiceDubEnabled);
            settings.dubVoice = normalizeDubVoiceId(settings.dubVoice);
            settings.dubAutoVoice = Boolean(settings.dubAutoVoice);
            settings.dubGenderMode = normalizeDubGenderMode(settings.dubGenderMode);
            settings.dubHideSubtitles = Boolean(settings.dubHideSubtitles);
            settings.dubVocalRemoval = Boolean(settings.dubVocalRemoval);
            if (changedKeys.has('dubVocalRemoval')) {
                applyDubVocalRemovalToggle(settings.dubVocalRemoval, false);
            }
            settings.dubMaleOrder = normalizeDubVoiceOrder(settings.dubMaleOrder, 'male');
            settings.dubFemaleOrder = normalizeDubVoiceOrder(settings.dubFemaleOrder, 'female');
            settings.dubVolume = normalizeDubVolume(settings.dubVolume);
            if (changedKeys.has('dubMaleOrder') || changedKeys.has('dubFemaleOrder')) {
                applyDubVoiceOrders(settings.dubMaleOrder, settings.dubFemaleOrder, false);
            }
            if (changedKeys.has('dubGenderMode')) {
                applyDubGenderMode(settings.dubGenderMode, false);
            } else if (changedKeys.has('dubAutoVoice') && !changedKeys.has('dubVoice')) {
                applyDubAutoVoiceToggle(settings.dubAutoVoice, false);
            }
            if (changedKeys.has('dubVoice') && !settings.dubAutoVoice) {
                applyDubVoiceSwitch(settings.dubVoice, false);
            }
            if (changedKeys.has('dubVolume')) {
                syncLiveDubGain(document.querySelector('video'));
            }
            if (changedKeys.has('voiceDubEnabled')) {
                channelRuleUserTouched.dub = true;
                if (settings.voiceDubEnabled) {
                    activateVoiceDubbing(true);
                } else {
                    hideMiniControlNotice();
                    disposeDubEngine(document.querySelector('video'));
                }
            }
            if (changes.subtitlesVisible) {
                channelRuleUserTouched.sub = true;
            }
            if (changes.dualEnabled) {
                channelRuleUserTouched.dual = true;
            }
            if (changes.dubHideSubtitles && settings.dubHideSubtitles && isVoiceDubEffectivelyEnabled()) {
                const subTextEl = document.getElementById('fysText');
                if (subTextEl) hideText(subTextEl);
            }
            settings.aiTranslateEnabled = Boolean(settings.aiTranslateEnabled);
            settings.geminiApiKey = String(settings.geminiApiKey || '');
            settings.geminiBackupKeys = sanitizeBackupKeys(settings.geminiBackupKeys, settings.geminiApiKey);
            settings.geminiModel = String(settings.geminiModel || DEFAULT_GEMINI_MODEL);
            const textEl = document.getElementById('fysText');
            if (textEl) {
                textEl.style.fontSize = `${settings.fontSize}px`;
                lastAppliedFontSize = settings.fontSize;
                applySubtitleAppearance(textEl, textEl.style.visibility === 'visible');
            }
            invalidateSubtitleRenderCache(true);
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
                const resolvedLang = loadedResolvedLang || (lastSourceLang ? resolveLanguageCode(lastSourceLang, DEFAULT_PRIMARY_LANG) : '');
                return {
                    onWatchPage: Boolean(getCurrentVideoId()),
                    videoId: getCurrentVideoId(),
                    targetLang: settings.targetLang,
                    resolvedLang,
                    dualEnabled: Boolean(settings.dualEnabled),
                    dualLang: normalizeDualLang(settings.dualLang, getEffectivePrimaryLang()),
                    subtitleMode: settings.subtitleMode,
                    fontSize: settings.fontSize,
                    stripSoundTags: settings.stripSoundTags !== false,
                    continuationEllipsis: Boolean(settings.continuationEllipsis),
                    wordLookupEnabled: Boolean(settings.wordLookupEnabled),
                    voiceDubEnabled: Boolean(settings.voiceDubEnabled),
                    dubAutoVoice: Boolean(settings.dubAutoVoice),
                    dubGenderMode: normalizeDubGenderMode(settings.dubGenderMode),
                    dubHideSubtitles: Boolean(settings.dubHideSubtitles),
                    dubAutoLiveVoice: autoDetectedVoiceId || settings.dubVoice,
                    aiTranslateEnabled: Boolean(settings.aiTranslateEnabled),
                    activeUsingAi,
                    hasSubs: activeCues.length > 0,
                    lineCount: activeCues.length,
                    visible: settings.subtitlesVisible,
                    isGenerating
                };
            }
            if (msg.type === 'GET_DIAGNOSTICS') {
                const resolvedLang = loadedResolvedLang || (lastSourceLang ? resolveLanguageCode(lastSourceLang, DEFAULT_PRIMARY_LANG) : '');
                const chMeta = getChannelMeta();
                const manifest = (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getManifest === 'function')
                    ? chrome.runtime.getManifest()
                    : null;
                const tagCounts = {};
                let taggedCueCount = 0;
                for (let i = 0; i < activeCues.length; i++) {
                    const tg = activeCues[i] && activeCues[i].aiSpeakerTag;
                    if (tg) {
                        taggedCueCount++;
                        tagCounts[tg] = (tagCounts[tg] || 0) + 1;
                    }
                }
                const tagListStr = Object.entries(tagCounts).map(([k, v]) => `${k}:${v}`).join(', ');
                const aiSpeakerHintsSummary = supportsVoiceDubbing
                    ? `${shouldRequestAiSpeakerTags() ? 'active' : 'standby'} | ${taggedCueCount}/${activeCues.length} tagged${tagListStr ? ` (${tagListStr})` : ''}`
                    : '';
                const multiSpeakerMapSummary = (lookaheadClusterer && typeof lookaheadClusterer.getDebugSummary === 'function')
                    ? lookaheadClusterer.getDebugSummary()
                    : '';
                const curCacheKey = `${getCurrentVideoId()}|${resolvedLang || getEffectivePrimaryLang()}|${settings.stripSoundTags !== false ? '1' : '0'}`;
                const curCachedAi = aiTranslationCache.get(curCacheKey);
                const activeRosterStr = (curCachedAi && curCachedAi.speakerRoster) ? curCachedAi.speakerRoster : '';
                const speakerAssignments = [];
                if (lookaheadClusterer && lookaheadClusterer.assignedByUnit && cachedDubUnits.length > 0) {
                    const fmtTs = (typeof subHelpers.formatTimestampMMSS === 'function')
                        ? subHelpers.formatTimestampMMSS
                        : (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
                    const entries = Array.from(lookaheadClusterer.assignedByUnit.values()).slice(-10);
                    for (let i = 0; i < entries.length; i++) {
                        const a = entries[i];
                        const u = cachedDubUnits[a.unitIdx];
                        if (!u) continue;
                        const tagLabel = u.aiSpeakerTag || 'belirsiz';
                        const simStr = Number.isFinite(a.sim) ? a.sim.toFixed(2) : '0.00';
                        speakerAssignments.push(`[${fmtTs(u.start)}] ai=${tagLabel} -> ${a.voiceId}(${a.gender[0]}, ${a.source}, sim=${simStr}) "${String(u.text || '').slice(0, 46)}"`);
                    }
                }
                const report = diagnostics.formatReport({
                    version: manifest ? manifest.version : 'unknown',
                    videoId: getCurrentVideoId(),
                    sourceLang: lastSourceLang,
                    targetLang: settings.targetLang,
                    resolvedLang,
                    subtitleMode: settings.subtitleMode,
                    dualEnabled: Boolean(settings.dualEnabled),
                    activeUsingAi,
                    voiceDubEnabled: Boolean(settings.voiceDubEnabled),
                    lineCount: activeCues.length,
                    visible: settings.subtitlesVisible,
                    isGenerating,
                    channelKey: chMeta.key,
                    channelRule: getCurrentChannelRule(),
                    ttsBackend: supportsVoiceDubbing ? (dubEngineReady ? 'ready' : 'standby') : 'disabled',
                    aiSpeakerHints: aiSpeakerHintsSummary,
                    aiSpeakerRoster: activeRosterStr,
                    multiSpeakerMap: multiSpeakerMapSummary,
                    speakerAssignments
                });
                return { ok: true, report };
            }
            if (msg.type === 'SYNC_DUB_DUCK_LEVEL') {
                settings.dubDuckLevel = normalizeDuckLevel(msg.dubDuckLevel);
                const valEl = document.getElementById('fysDubDuckVal');
                const sliderEl = document.getElementById('fysDubDuckSlider');
                if (valEl) valEl.textContent = `${settings.dubDuckLevel}%`;
                if (sliderEl) sliderEl.value = String(settings.dubDuckLevel);
                return { ok: true };
            }
            if (msg.type === 'DOWNLOAD_ANALYSIS_LOG') {
                downloadAiAnalysisReport();
                return { ok: true };
            }
            if (msg.type === 'RUN_GENERATE') {
                generateNativeSubtitles(true);
                return { ok: true };
            }
            if (msg.type === 'SYNC_DUB_VOLUME') {
                settings.dubVolume = normalizeDubVolume(msg.dubVolume);
                const valEl = document.getElementById('fysDubVolumeVal');
                const sliderEl = document.getElementById('fysDubVolumeSlider');
                if (valEl) valEl.textContent = `${settings.dubVolume}%`;
                if (sliderEl) sliderEl.value = String(settings.dubVolume);
                syncLiveDubGain(document.querySelector('video'));
                return { ok: true };
            }
            if (msg.type === 'SYNC_DUB_VOICE') {
                if (msg.dubAutoVoice === false) {
                    settings.dubAutoVoice = false;
                }
                applyDubVoiceSwitch(msg.dubVoice, true);
                return { ok: true, dubVoice: settings.dubVoice };
            }
            if (msg.type === 'SYNC_DUB_AUTO') {
                applyDubAutoVoiceToggle(msg.dubAutoVoice, true);
                return { ok: true, dubAutoVoice: settings.dubAutoVoice, dubAutoLiveVoice: autoDetectedVoiceId || settings.dubVoice };
            }
            if (msg.type === 'SYNC_DUB_GENDER_MODE') {
                applyDubGenderMode(msg.dubGenderMode, true);
                return { ok: true, dubGenderMode: settings.dubGenderMode, dubAutoVoice: settings.dubAutoVoice, dubAutoLiveVoice: autoDetectedVoiceId || settings.dubVoice };
            }
            if (msg.type === 'SYNC_DUB_VOICE_ORDER') {
                applyDubVoiceOrders(msg.dubMaleOrder, msg.dubFemaleOrder, false);
                return { ok: true, dubMaleOrder: settings.dubMaleOrder, dubFemaleOrder: settings.dubFemaleOrder };
            }
            if (msg.type === 'DUB_EVENT') {
                if (msg.event === 'mdx_progress') {
                    const pct = Number(msg.pct) || 0;
                    mdxStatusText = pct >= 100
                        ? 'WebGPU shader derleniyor...'
                        : `MDX-Net indiriliyor %${pct}...`;
                    updateUI();
                    return { ok: true };
                }
                if (msg.event === 'ended' && msg.playGeneration === dubPlayGen) {
                    dubClipPlaying = false;
                    const video = document.querySelector('video');
                    if (!video || video.paused || !settings.voiceDubEnabled) {
                        if (dubDuckReleaseTimer) {
                            clearTimeout(dubDuckReleaseTimer);
                            dubDuckReleaseTimer = null;
                        }
                        setVideoDubDucking(video, false);
                    } else {
                        // In background/occluded tabs where rAF is paused, immediately pump the next cue on clip end!
                        const isBgWake = (typeof document !== 'undefined' && document.hidden)
                            || (lastRafTickMs > 0 && (Date.now() - lastRafTickMs) > 180);
                        if (isBgWake) {
                            pumpBackgroundVoiceDubbing(video);
                        }
                        if (!dubClipPlaying) {
                            scheduleDubDuckRelease(video, 160);
                        }
                    }
                }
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
        const dubCard = document.getElementById('fysDubCard');
        const dubBtn = document.getElementById('fysDubBtn');
        if (dubCard && dubCard.style.display === 'block') {
            if (!dubCard.contains(e.target) && (!dubBtn || !dubBtn.contains(e.target))) {
                if (favRankMode) cancelInPlayerFavRankMode(false);
                dubCard.style.display = 'none';
                updateUI();
            }
        }
        if (wordLookup && wordLookup.isOpen()) {
            const pop = document.getElementById(wordLookup.POPOVER_ID);
            if (!pop || !pop.contains(e.target)) {
                wordLookup.close(true);
            }
        }
    });

    function isEditableEventTarget(target) {
        if (!target) return false;
        const tag = String(target.tagName || '').toUpperCase();
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
        if (target.isContentEditable) return true;
        return false;
    }

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            if (wordLookup && wordLookup.isOpen()) {
                wordLookup.close(true);
                return;
            }
            if (favRankMode) {
                cancelInPlayerFavRankMode(true);
                return;
            }
            const card = document.getElementById('fysCard');
            if (card && card.style.display === 'block') {
                card.style.display = 'none';
            }
            const dubCard = document.getElementById('fysDubCard');
            if (dubCard && dubCard.style.display === 'block') {
                dubCard.style.display = 'none';
                updateUI();
            }
            return;
        }

        if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || isEditableEventTarget(e.target)) return;
        const key = String(e.key || '').toLowerCase();
        if (key === 's') {
            e.preventDefault();
            const nextVis = !isSubtitlesEffectivelyVisible();
            channelRuleUserTouched.sub = true;
            saveSettings({ subtitlesVisible: nextVis });
            invalidateSubtitleRenderCache(true);
            updateUI();
        } else if (key === 'd' && supportsVoiceDubbing) {
            e.preventDefault();
            const nextDub = !isVoiceDubEffectivelyEnabled();
            channelRuleUserTouched.dub = true;
            saveSettings({ voiceDubEnabled: nextDub });
            if (nextDub) activateVoiceDubbing(true);
            else disposeDubEngine(document.querySelector('video'));
            updateUI();
        } else if (key === 'l') {
            e.preventDefault();
            const cur = settings.targetLang;
            const manual = (!isAutoLanguageCode(settings.lastManualLang) && settings.lastManualLang)
                ? settings.lastManualLang
                : DEFAULT_PRIMARY_LANG;
            const nextLang = (cur === manual) ? (manual === 'en' ? 'auto' : 'en') : manual;
            saveSettings({ targetLang: nextLang });
            if (activeCues.length > 0 || lastRawJson3 || lastSourceJson3) {
                generateNativeSubtitles(false);
            }
            updateUI();
        } else if (key === 't') {
            e.preventDefault();
            toggleTranscriptPanel();
        }
    });

    document.addEventListener('fullscreenchange', () => {
        const ov = document.getElementById('fysOverlay');
        const pl = cachedPlayerEl && cachedPlayerEl.isConnected ? cachedPlayerEl : document.querySelector('#movie_player, .html5-video-player');
        if (ov && pl) applyOverlayPosition(ov, pl);
        if (transcriptPanel) transcriptPanel.relayout();
    });

    function extractVideoIdFromNavigateEvent(ev) {
        try {
            const detail = ev && ev.detail;
            const ep = detail && detail.endpoint;
            if (ep && ep.watchEndpoint && ep.watchEndpoint.videoId) {
                return String(ep.watchEndpoint.videoId);
            }
            if (ep && ep.reelWatchEndpoint && ep.reelWatchEndpoint.videoId) {
                return String(ep.reelWatchEndpoint.videoId);
            }
            const rawUrl = detail && typeof detail.url === 'string' ? detail.url : '';
            if (rawUrl) {
                const parsed = new URL(rawUrl, window.location.origin);
                const v = parsed.searchParams.get('v');
                if (v) return v;
                const m = parsed.pathname.match(/\/(?:shorts|live|embed)\/([^/?]+)/);
                return m ? m[1] : '';
            }
        } catch (_e) { }
        return null;
    }

    function handleYouTubeNavigateStart(ev) {
        // Immediately clear old video's subtitles, timers, and dubbing as soon as YouTube
        // starts navigating to a DIFFERENT video or non-watch page (ignores same-video timestamps).
        const destVid = extractVideoIdFromNavigateEvent(ev);
        if (destVid !== null && destVid !== currentVideoId) {
            resetSubtitlesForNewVideo(destVid);
        }
    }

    function handleYouTubeNavigate() {
        const vid = getCurrentVideoId();
        if (vid !== currentVideoId || (activeCues.length > 0 && loadedVideoId && (!vid || loadedVideoId !== vid))) {
            resetSubtitlesForNewVideo(vid);
        }
        createButtons();
        createOverlay();
        ensureAdStateObserver();
    }

    document.addEventListener('yt-navigate-start', handleYouTubeNavigateStart);
    document.addEventListener('yt-navigate-finish', handleYouTubeNavigate);
    document.addEventListener('yt-page-data-updated', handleYouTubeNavigate);
    window.addEventListener('popstate', handleYouTubeNavigate);

    let initDomScheduled = false;
    function initDom() {
        createButtons();
        createOverlay();
        ensureAdStateObserver();
    }

    function scheduleInitDom() {
        if (initDomScheduled) return;
        if (cachedGroupEl && cachedGroupEl.isConnected && cachedTextEl && cachedTextEl.isConnected && observedAdPlayerEl && observedAdPlayerEl.isConnected) {
            return;
        }
        const grp = cachedGroupEl && cachedGroupEl.isConnected ? cachedGroupEl : document.getElementById('fysGroup');
        const txt = cachedTextEl && cachedTextEl.isConnected ? cachedTextEl : document.getElementById('fysText');
        if (grp) cachedGroupEl = grp;
        if (txt) cachedTextEl = txt;
        if (grp && txt && observedAdPlayerEl && observedAdPlayerEl.isConnected) return;
        initDomScheduled = true;
        requestAnimationFrame(() => {
            initDomScheduled = false;
            initDom();
        });
    }

    initTimedTextObserver();
    loadSettings(() => {
        currentVideoId = getCurrentVideoId();
        initDom();
        const obs = new MutationObserver(scheduleInitDom);
        if (document.body) {
            obs.observe(document.body, { childList: true, subtree: true });
        }
        requestAnimationFrame(subtitleLoop);
    });
})();
