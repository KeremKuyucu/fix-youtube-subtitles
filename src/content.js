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
    const normalizeChannelProfile = typeof subHelpers.normalizeChannelProfile === 'function'
        ? subHelpers.normalizeChannelProfile
        : () => null;
    const normalizeChannelProfiles = typeof subHelpers.normalizeChannelProfiles === 'function'
        ? subHelpers.normalizeChannelProfiles
        : () => ({});
    const isChannelProfileCustomized = typeof subHelpers.isChannelProfileCustomized === 'function'
        ? subHelpers.isChannelProfileCustomized
        : () => false;
    const resolveChannelProfile = typeof subHelpers.resolveChannelProfile === 'function'
        ? subHelpers.resolveChannelProfile
        : () => ({ rule: 'default', speakerCount: 'default', singleVoice: '', aiTranslate: 'default', hideSubs: 'default', sensitiveSpeech: 'default' });
    const extractChannelKey = typeof subHelpers.extractChannelKey === 'function'
        ? subHelpers.extractChannelKey
        : () => '';
    const normalizeChannelAvatarUrl = typeof subHelpers.normalizeChannelAvatarUrl === 'function'
        ? subHelpers.normalizeChannelAvatarUrl
        : (raw) => {
            const u = String(raw || '').trim();
            return (u && u.length <= 1024 && /^https:\/\/(?:[a-z0-9-]+\.)?(?:ggpht\.com|googleusercontent\.com)\//i.test(u)) ? u : '';
        };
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
    const HYDROGEN_GEMINI_MODEL = 'gemini-4-hydrogen';
    const AI_PRIORITY_BATCH_SIZE = 50;
    const AI_BACKGROUND_BATCH_SIZE = 100;
    const AI_HYDROGEN_BACKGROUND_BATCH_SIZE = 180;
    const AI_DUB_PRIORITY_BATCH_SIZE = 14;
    const AI_DUB_BACKGROUND_BATCH_SIZE = 16;
    const AI_DUB_HYDROGEN_BACKGROUND_BATCH_SIZE = 24;
    const AI_CONCURRENCY = 4;
    const AI_HYDROGEN_MAX_CONCURRENCY = 3;

    function normalizeGeminiModelId(raw) {
        return String(raw || '').trim() === HYDROGEN_GEMINI_MODEL
            ? HYDROGEN_GEMINI_MODEL
            : DEFAULT_GEMINI_MODEL;
    }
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
        dubVocalBgDuck: 0,
        dubLiveTranslate: false,
        dubLiveTranslateUserSet: false,
        dubLiveVoiceMode: 'auto_studio',
        dubLiveModel: 'gemini-4-live',
        dubLiveScriptMode: 'guided',
        dubLiveSpeakerCount: 'multi',
        dubLiveSingleVoice: '',
        dubSensitiveSpeech: false,
        dubMaleOrder: DEFAULT_MALE_VOICE_ORDER.slice(),
        dubFemaleOrder: DEFAULT_FEMALE_VOICE_ORDER.slice(),
        dubVolume: 100,
        dubDuckLevel: 15,
        channelRules: {},
        channelProfiles: {},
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
    let lastVideoAudioLang = '';
    let lastMultiTrackUnconfirmedAudio = false;
    let lastIsTranslated = false;
    let activeUsingAi = false;
    let aiWaitingSec = 0;
    let activeAiRunToken = 0;
    let suppressAutoModelRestartUntil = 0;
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
    let activeChannelProfile = null;
    let channelProfileAppliedForVideoId = '';
    let dubEnabledByChannelAutoRule = false;
    let channelViewOpen = false;
    let channelVoiceFilter = 'all';
    let pendingChannelVoiceFocusScroll = false;
    let channelRuleUserTouched = {
        sub: false,
        dub: false,
        dual: false,
        speakerCount: false,
        singleVoice: false,
        ai: false,
        hideSubs: false,
        sensitiveSpeech: false
    };
    let isGenerating = false;
    let aiBackgroundRunToken = 0;
    let activeLongVideoAiSession = null;
    const isAiBackgroundRunning = () => aiBackgroundRunToken !== 0 && aiBackgroundRunToken === activeAiRunToken;

    function clearActiveLongVideoAiSession() {
        if (activeLongVideoAiSession && activeLongVideoAiSession.seekDebounceTimer) {
            clearTimeout(activeLongVideoAiSession.seekDebounceTimer);
            activeLongVideoAiSession.seekDebounceTimer = null;
        }
        activeLongVideoAiSession = null;
    }

    function scheduleLongVideoAiSeekCheck(targetSec) {
        const sess = activeLongVideoAiSession;
        if (!sess || !sess.isLongVideo || sess.runToken !== activeAiRunToken || sess.fatalStop || !activeUsingAi || isGenerating) {
            return;
        }
        if (sess.seekDebounceTimer) {
            clearTimeout(sess.seekDebounceTimer);
            sess.seekDebounceTimer = null;
        }
        const safeSec = Math.max(0, Number.isFinite(targetSec) ? targetSec : 0);
        sess.seekDebounceTimer = setTimeout(() => {
            if (activeLongVideoAiSession !== sess || sess.runToken !== activeAiRunToken) return;
            sess.seekDebounceTimer = null;
            const vidNow = cachedVideoEl && cachedVideoEl.isConnected ? cachedVideoEl : document.querySelector('video');
            const liveSec = (vidNow && Number.isFinite(vidNow.currentTime)) ? vidNow.currentTime : safeSec;
            sess.ensureWindowAt(liveSec, { isSeek: true });
        }, 240);
    }

    let liveEffRefreshMs = 0;
    let liveLastPruneWallMs = 0;
    let liveLastPassiveLookaheadMs = 0;

    function invalidateSubtitleRenderCache(wakeLoop = true) {
        lastKaraokeKey = '';
        lastDualRenderKey = '';
        lastPlainRenderKey = '';
        liveEffRefreshMs = 0;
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
    let dubAccAiOpen = false;
    let dubAccLocalOpen = false;
    let dubAccGeneralOpen = false;
    let favFirstGender = null; // 'male' | 'female' | null
    let favDraftMale = [];
    let favDraftFemale = [];

    const hasExtStorage = typeof compat.hasStorage === 'function'
        ? compat.hasStorage()
        : (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local);
    const observedTimedTextByVideoId = new Map();
    const timedTextWaitersByVideoId = new Map();
    const mainWorldCaptionPresenceByVideoId = new Map();
    let pendingCaptionRetryVideoId = '';
    let pendingCaptionRetryTimer = null;
    let nativeCcCloseTimers = [];
    let nativeCcProbeSafetyTimer = null;
    let lastUserManualNativeCcClickMs = 0;
    const MAX_API_LOG_ENTRIES = 160;
    const apiRequestLog = [];
    const loggedLiveSegKeys = new Set();
    const loggedLiveFailSigs = new Set();

    function formatApiKeyTail(apiKey) {
        const s = String(apiKey || '').trim();
        if (!s) return '';
        return `...${s.length <= 8 ? s : s.slice(-8)}`;
    }

    function recordApiRequestEvents({ kind = 'batch', model = '', label = '', resp = null, keys = [], dedupeKey = '' }) {
        if (!resp || resp.skippedAlreadyTranslated || resp.silent) return;
        if (dedupeKey && loggedLiveSegKeys.has(dedupeKey)) return;
        const list = Array.isArray(resp.attemptedKeys) && resp.attemptedKeys.length > 0
            ? resp.attemptedKeys
            : (() => {
                const idx = Number.isInteger(resp.usedKeyIndex)
                    ? resp.usedKeyIndex
                    : (Number.isInteger(resp.keyIndex) ? resp.keyIndex : -1);
                const tail = resp.usedKeyTail || resp.keyTail || (idx >= 0 ? formatApiKeyTail(keys && keys[idx]) : '');
                if (!tail) return [];
                return [{
                    keyTail: tail,
                    keyIndex: Math.max(0, idx),
                    totalKeys: Array.isArray(keys) && keys.length > 0 ? keys.length : (resp.totalKeys || 1),
                    ok: Boolean(resp.ok),
                    status: resp.status || (resp.ok ? 200 : 0),
                    code: resp.ok ? 'ok' : (resp.code || resp.error || 'err'),
                    elapsedMs: resp.latencyMs || resp.elapsedMs || 0,
                    totalTokens: resp.totalTokens || 0
                }];
            })();
        if (list.length === 0) return;
        if (dedupeKey && resp.ok) {
            if (loggedLiveSegKeys.size >= MAX_API_LOG_ENTRIES) {
                const oldest = loggedLiveSegKeys.values().next().value;
                if (oldest !== undefined) loggedLiveSegKeys.delete(oldest);
            }
            loggedLiveSegKeys.add(dedupeKey);
        }

        const usedModel = String(resp.model || model || DEFAULT_GEMINI_MODEL);
        const nowStr = new Date().toISOString().slice(11, 19);
        for (let i = 0; i < list.length; i += 1) {
            const att = list[i];
            if (!att || !att.keyTail || att.code === 'silent') continue;
            const attModel = String(att.model || usedModel);
            const rawReason = String(
                att.detail
                || att.error
                || (!att.ok && resp && resp.message && list.length === 1 ? resp.message : '')
                || ''
            ).replace(/\s+/g, ' ').trim().slice(0, 110);
            const statusStr = att.ok
                ? 'OK'
                : (att.status > 0 ? `HTTP ${att.status} (${att.code || 'err'})` : String(att.code || att.error || 'err'));
            if (dedupeKey && !att.ok) {
                const failSig = `${dedupeKey}|${att.keyTail}|${statusStr}|${rawReason}`;
                if (loggedLiveFailSigs.has(failSig)) continue;
                if (loggedLiveFailSigs.size >= MAX_API_LOG_ENTRIES) {
                    const oldestSig = loggedLiveFailSigs.values().next().value;
                    if (oldestSig !== undefined) loggedLiveFailSigs.delete(oldestSig);
                }
                loggedLiveFailSigs.add(failSig);
            }
            const reasonPart = (!att.ok && rawReason) ? ` — ${rawReason}` : '';
            const msPart = att.elapsedMs > 0 ? ` ${att.elapsedMs}ms` : '';
            const tokPart = att.totalTokens > 0 ? ` ${att.totalTokens}tok` : '';
            const row = `[${nowStr}] [${attModel}] [${label || kind}] key=${att.keyTail} (#${(att.keyIndex || 0) + 1}) -> ${statusStr}${reasonPart}${msPart}${tokPart}`;
            apiRequestLog.push(row);
            if (apiRequestLog.length > MAX_API_LOG_ENTRIES) {
                apiRequestLog.splice(0, apiRequestLog.length - MAX_API_LOG_ENTRIES);
            }
            diagnostics.record(kind === 'live' ? 'live-api' : 'gemini', `${label || kind} | ${attModel} | key=${att.keyTail} (#${(att.keyIndex || 0) + 1}) -> ${statusStr}${reasonPart}${msPart}${tokPart}`);
            console.info('[Fix YouTube Subtitles] API Request:', row);
        }
    }

    /**
     * Returns true ONLY when a full video-interrupting YouTube ad is playing
     * (ignores non-interrupting bottom banner/companion overlay slots).
     */
    let observedAdPlayerEl = null;
    let adStateObserver = null;
    let lastAdDomProbeMs = 0;
    let lastAdDomProbeResult = false;
    let lastAdDomProbePlayer = null;

    function isYouTubeAdPlaying(playerNode, forceDomProbe = false) {
        const player = playerNode || document.querySelector('#movie_player, .html5-video-player');
        if (!player) return false;
        if (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting')) {
            lastAdDomProbeResult = true;
            lastAdDomProbePlayer = player;
            lastAdDomProbeMs = Date.now();
            return true;
        }
        const nowMs = Date.now();
        if (!forceDomProbe && player === lastAdDomProbePlayer && (nowMs - lastAdDomProbeMs) < 400) {
            return lastAdDomProbeResult;
        }
        lastAdDomProbePlayer = player;
        lastAdDomProbeMs = nowMs;
        let foundAdUi = false;
        const adUi = player.querySelector(
            '.ytp-ad-player-overlay-layout, .ytp-ad-player-overlay-instream-info, .ytp-ad-skip-button-container, .ytp-ad-skip-button-modern, .ytp-ad-preview-container'
        );
        if (adUi) {
            try {
                const cs = getComputedStyle(adUi);
                if (cs.display !== 'none' && cs.visibility !== 'hidden') {
                    const rect = adUi.getBoundingClientRect();
                    if (rect.width > 0 && rect.height > 0) foundAdUi = true;
                }
            } catch (e) { }
        }
        lastAdDomProbeResult = foundAdUi;
        return foundAdUi;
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

    function notifyTimedTextWaiters(vid, url) {
        if (!vid || !url) return;
        const waiters = timedTextWaitersByVideoId.get(vid);
        if (!waiters || waiters.size === 0) return;
        timedTextWaitersByVideoId.delete(vid);
        for (const fn of waiters) {
            try { fn(url); } catch (_e) { }
        }
    }

    function clearPendingCaptionRetry() {
        pendingCaptionRetryVideoId = '';
        if (pendingCaptionRetryTimer) {
            clearTimeout(pendingCaptionRetryTimer);
            pendingCaptionRetryTimer = null;
        }
    }

    function clearPendingNativeCcCloseTimers() {
        if (nativeCcCloseTimers.length > 0) {
            for (const tid of nativeCcCloseTimers) {
                clearTimeout(tid);
            }
            nativeCcCloseTimers = [];
        }
    }

    function setNativeCcProbeHidden(hidden) {
        if (nativeCcProbeSafetyTimer) {
            clearTimeout(nativeCcProbeSafetyTimer);
            nativeCcProbeSafetyTimer = null;
        }
        const player = (cachedPlayerEl && cachedPlayerEl.isConnected)
            ? cachedPlayerEl
            : (document.getElementById('movie_player') || document.querySelector('.html5-video-player'));
        if (!player || !player.classList) return;
        player.classList.toggle('fys-probing-native-cc', Boolean(hidden));
        if (hidden) {
            // Hard safety ceiling so native YouTube captions can never stay hidden if something aborts
            nativeCcProbeSafetyTimer = setTimeout(() => {
                nativeCcProbeSafetyTimer = null;
                try { player.classList.remove('fys-probing-native-cc'); } catch (_e) { }
            }, 6000);
        }
    }

    function postMainWorldCaptionNudge(videoId, action) {
        if (typeof window === 'undefined' || typeof window.postMessage !== 'function') return;
        try {
            window.postMessage({
                source: 'fys-ext',
                type: 'FYS_CAPTION_NUDGE',
                videoId: String(videoId || ''),
                action: String(action || '')
            }, '*');
        } catch (_e) { }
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
            notifyTimedTextWaiters(vid, rawUrl);
            // Auto-recover immediately if captions_warming was pending and timedtext just arrived
            // (either from delayed YouTube init or from the user manually clicking YouTube's CC button).
            if (
                pendingCaptionRetryVideoId === vid
                && !isGenerating
                && activeCues.length === 0
                && !isYouTubeAdPlaying()
                && getCurrentVideoId() === vid
                && (settings.voiceDubEnabled || settings.subtitlesVisible)
            ) {
                clearPendingCaptionRetry();
                Promise.resolve().then(() => {
                    if (
                        !isGenerating
                        && activeCues.length === 0
                        && !isYouTubeAdPlaying()
                        && getCurrentVideoId() === vid
                        && (settings.voiceDubEnabled || settings.subtitlesVisible)
                    ) {
                        generateNativeSubtitles(false);
                    }
                });
            }
        } catch (e) { }
    }

    /**
     * Raises the Performance resource buffer limit, subscribes to MAIN-world instant
     * /api/timedtext XHR/fetch notifications, and passively caches YouTube caption URLs
     * via PerformanceObserver so Firefox's smaller default buffer never drops them.
     */
    function initTimedTextObserver() {
        try {
            if (typeof performance !== 'undefined' && typeof performance.setResourceTimingBufferSize === 'function') {
                performance.setResourceTimingBufferSize(1000);
            }
        } catch (e) { }
        try {
            if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
                window.addEventListener('message', (ev) => {
                    if (ev.source !== window) return;
                    const d = ev && ev.data;
                    if (!d || d.source !== 'fys-mse-tap') return;
                    if (d.type === 'FYS_TIMEDTEXT_URL' && typeof d.url === 'string') {
                        recordObservedTimedTextUrl(d.url);
                    } else if (d.type === 'FYS_PLAYER_CAPTION_STATE' && d.videoId && (d.presence === 'present' || d.presence === 'absent')) {
                        mainWorldCaptionPresenceByVideoId.set(String(d.videoId), d.presence);
                        while (mainWorldCaptionPresenceByVideoId.size > 30) {
                            const oldest = mainWorldCaptionPresenceByVideoId.keys().next().value;
                            mainWorldCaptionPresenceByVideoId.delete(oldest);
                        }
                    }
                });
                if (typeof window.postMessage === 'function') {
                    window.postMessage({ source: 'fys-ext', type: 'FYS_TIMEDTEXT_SYNC' }, '*');
                }
            }
        } catch (e) { }
        try {
            if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
                document.addEventListener('click', (ev) => {
                    if (!ev || !ev.isTrusted || !ev.target || typeof ev.target.closest !== 'function') return;
                    if (ev.target.closest('.ytp-subtitles-button')) {
                        lastUserManualNativeCcClickMs = Date.now();
                        clearPendingNativeCcCloseTimers();
                        setNativeCcProbeHidden(false);
                    }
                }, true);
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
                settings.channelProfiles = normalizeChannelProfiles(settings.channelProfiles, getValidStudioVoiceSet());
                settings.voiceDubEnabled = false;
                settings.dubVoice = normalizeDubVoiceId(settings.dubVoice);
                settings.dubAutoVoice = Boolean(settings.dubAutoVoice);
                settings.dubGenderMode = normalizeDubGenderMode(settings.dubGenderMode);
                settings.dubHideSubtitles = Boolean(settings.dubHideSubtitles);
                settings.dubVocalRemoval = Boolean(settings.dubVocalRemoval);
                settings.dubVocalBgDuck = normalizeDubVocalBgDuck(settings.dubVocalBgDuck);
                appliedDubVocalRemoval = settings.dubVocalRemoval;
                settings.dubLiveTranslateUserSet = Boolean(settings.dubLiveTranslateUserSet);
                settings.dubLiveTranslate = Boolean(settings.dubLiveTranslate);
                appliedDubLiveTranslate = settings.dubLiveTranslate;
                settings.dubLiveVoiceMode = normalizeDubLiveVoiceMode(settings.dubLiveVoiceMode);
                settings.dubLiveModel = normalizeDubLiveModel(settings.dubLiveModel);
                settings.dubLiveScriptMode = normalizeDubLiveScriptMode(settings.dubLiveScriptMode);
                settings.dubLiveSpeakerCount = normalizeDubLiveSpeakerCount(settings.dubLiveSpeakerCount);
                settings.dubLiveSingleVoice = normalizeDubLiveSingleVoice(settings.dubLiveSingleVoice);
                if (liveSpeakerDirector && typeof liveSpeakerDirector.setSpeakerCountMode === 'function') {
                    liveSpeakerDirector.setSpeakerCountMode(settings.dubLiveSpeakerCount);
                }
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
                settings.aiTranslateEnabled = Boolean(settings.aiTranslateEnabled);
                settings.geminiApiKey = String(settings.geminiApiKey || '');
                settings.geminiBackupKeys = sanitizeBackupKeys(settings.geminiBackupKeys, settings.geminiApiKey);
                settings.geminiModel = normalizeGeminiModelId(settings.geminiModel);
                if (supportsVoiceDubbing) {
                    const hasGeminiKeyNow = getOrderedApiKeys().length > 0;
                    if (!supportsLocalTts || (hasGeminiKeyNow && !settings.dubLiveTranslateUserSet && !settings.dubLiveTranslate)) {
                        settings.dubLiveTranslate = true;
                        appliedDubLiveTranslate = true;
                        if (hasGeminiKeyNow && !settings.dubLiveTranslateUserSet) {
                            saveSettings({ dubLiveTranslate: true });
                        }
                    }
                    enforceAiOnlyDubbingState();
                }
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
        const backups = sanitizeBackupKeys(settings.geminiBackupKeys, primary);
        return primary ? [primary, ...backups] : backups;
    }

    function saveSettings(patch) {
        Object.assign(settings, patch);
        if (!hasExtStorage) return;
        // voiceDubEnabled is strictly per-tab session state: never persist or broadcast it via
        // chrome.storage.local, otherwise toggling dubbing in Tab B would wake up and dub every
        // other open YouTube tab simultaneously (competing for Gemini API quota & offscreen audio).
        const persistPatch = (patch && Object.prototype.hasOwnProperty.call(patch, 'voiceDubEnabled'))
            ? Object.fromEntries(Object.entries(patch).filter(([k]) => k !== 'voiceDubEnabled'))
            : patch;
        if (!persistPatch || Object.keys(persistPatch).length === 0) return;
        if (typeof compat.storageSet === 'function') {
            compat.storageSet(persistPatch);
        } else {
            try {
                chrome.storage.local.set(persistPatch);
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
            else if (k === 'hidden') node.hidden = Boolean(v);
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

    function buildGearSvg() {
        return svgEl('svg', {
            class: 'fys-gear-icon',
            width: '12',
            height: '12',
            viewBox: '0 0 24 24',
            fill: 'none',
            stroke: 'currentColor',
            'stroke-width': '2.1',
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
            'aria-hidden': 'true'
        }, [
            svgEl('circle', { cx: '12', cy: '12', r: '3.2' }),
            svgEl('path', {
                d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z'
            })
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

    let sparkSvgUidCounter = 0;

    /**
     * Builds an original faceted prismatic twin-star Gemini-inspired SVG emblem.
     * Uses unique per-instance gradient IDs so hidden cards never break paint
     * references inside other visible SVG instances in the same document.
     * @param {number} [size=15] Rendered width/height in pixels.
     * @returns {SVGSVGElement}
     */
    function buildSparkSvg(size = 15) {
        sparkSvgUidCounter += 1;
        const uid = `fysGem_${sparkSvgUidCounter}`;
        const px = String(size || 15);
        return svgEl('svg', {
            width: px,
            height: px,
            viewBox: '0 0 24 24',
            fill: 'none',
            class: 'fys-ai-spark',
            'aria-hidden': 'true'
        }, [
            svgEl('defs', {}, [
                svgEl('linearGradient', { id: `${uid}_body`, x1: '2', y1: '4', x2: '20', y2: '22', gradientUnits: 'userSpaceOnUse' }, [
                    svgEl('stop', { offset: '0%', 'stop-color': '#38BDF8' }),
                    svgEl('stop', { offset: '36%', 'stop-color': '#4F8BFF' }),
                    svgEl('stop', { offset: '72%', 'stop-color': '#8B5CF6' }),
                    svgEl('stop', { offset: '100%', 'stop-color': '#EC4899' })
                ]),
                svgEl('linearGradient', { id: `${uid}_hi`, x1: '3', y1: '4', x2: '11', y2: '13', gradientUnits: 'userSpaceOnUse' }, [
                    svgEl('stop', { offset: '0%', 'stop-color': '#FFFFFF', 'stop-opacity': '0.84' }),
                    svgEl('stop', { offset: '55%', 'stop-color': '#BAE6FD', 'stop-opacity': '0.32' }),
                    svgEl('stop', { offset: '100%', 'stop-color': '#FFFFFF', 'stop-opacity': '0' })
                ]),
                svgEl('linearGradient', { id: `${uid}_lo`, x1: '10.5', y1: '13', x2: '19.5', y2: '22', gradientUnits: 'userSpaceOnUse' }, [
                    svgEl('stop', { offset: '0%', 'stop-color': '#312E81', 'stop-opacity': '0.42' }),
                    svgEl('stop', { offset: '100%', 'stop-color': '#831843', 'stop-opacity': '0.18' })
                ]),
                svgEl('radialGradient', { id: `${uid}_core`, cx: '10.5', cy: '13', r: '4.2', gradientUnits: 'userSpaceOnUse' }, [
                    svgEl('stop', { offset: '0%', 'stop-color': '#FFFFFF', 'stop-opacity': '0.96' }),
                    svgEl('stop', { offset: '48%', 'stop-color': '#E0F2FE', 'stop-opacity': '0.46' }),
                    svgEl('stop', { offset: '100%', 'stop-color': '#A5B4FC', 'stop-opacity': '0' })
                ]),
                svgEl('linearGradient', { id: `${uid}_twin`, x1: '14.5', y1: '1.5', x2: '22.5', y2: '9.5', gradientUnits: 'userSpaceOnUse' }, [
                    svgEl('stop', { offset: '0%', 'stop-color': '#F472B6' }),
                    svgEl('stop', { offset: '52%', 'stop-color': '#A855F7' }),
                    svgEl('stop', { offset: '100%', 'stop-color': '#38BDF8' })
                ]),
                svgEl('linearGradient', { id: `${uid}_glint`, x1: '17.5', y1: '17.5', x2: '21.5', y2: '21.5', gradientUnits: 'userSpaceOnUse' }, [
                    svgEl('stop', { offset: '0%', 'stop-color': '#67E8F9' }),
                    svgEl('stop', { offset: '100%', 'stop-color': '#818CF8' })
                ])
            ]),
            svgEl('path', {
                d: 'M10.5 3.6C11.4 9.2 14.3 12.1 19.9 13C14.3 13.9 11.4 16.8 10.5 22.4C9.6 16.8 6.7 13.9 1.1 13C6.7 12.1 9.6 9.2 10.5 3.6Z',
                fill: `url(#${uid}_body)`
            }),
            svgEl('path', {
                d: 'M10.5 3.6V13H1.1C6.7 12.1 9.6 9.2 10.5 3.6Z',
                fill: `url(#${uid}_hi)`
            }),
            svgEl('path', {
                d: 'M19.9 13C14.3 13.9 11.4 16.8 10.5 22.4V13H19.9Z',
                fill: `url(#${uid}_lo)`
            }),
            svgEl('path', {
                d: 'M10.5 8.8C11.0 11.2 12.3 12.5 14.7 13C12.3 13.5 11.0 14.8 10.5 17.2C10.0 14.8 8.7 13.5 6.3 13C8.7 12.5 10.0 11.2 10.5 8.8Z',
                fill: `url(#${uid}_core)`
            }),
            svgEl('path', {
                d: 'M18.6 1.3C19.1 3.7 20.3 4.9 22.7 5.4C20.3 5.9 19.1 7.1 18.6 9.5C18.1 7.1 16.9 5.9 14.5 5.4C16.9 4.9 18.1 3.7 18.6 1.3Z',
                fill: `url(#${uid}_twin)`
            }),
            svgEl('circle', {
                cx: '18.6',
                cy: '5.4',
                r: '0.85',
                fill: '#FFFFFF',
                'fill-opacity': '0.88'
            }),
            svgEl('path', {
                d: 'M19.5 17.4C19.7 18.5 20.3 19.1 21.4 19.3C20.3 19.5 19.7 20.1 19.5 21.2C19.3 20.1 18.7 19.5 17.6 19.3C18.7 19.1 19.3 18.5 19.5 17.4Z',
                fill: `url(#${uid}_glint)`
            })
        ]);
    }

    /**
     * Computes live counts for the Gemini HD studio voice catalog so filter pills
     * stay synchronized with male/female classifications automatically.
     * @returns {{ all: number, male: number, female: number }}
     */
    function getStudioVoiceCounts() {
        const catalog = (typeof LIVE_STUDIO_VOICE_CATALOG !== 'undefined' && Array.isArray(LIVE_STUDIO_VOICE_CATALOG))
            ? LIVE_STUDIO_VOICE_CATALOG
            : [];
        if (!catalog.length) return { all: 28, male: 15, female: 13 };
        let male = 0;
        let female = 0;
        for (let i = 0; i < catalog.length; i += 1) {
            if (catalog[i] && catalog[i].gender === 'female') female += 1;
            else male += 1;
        }
        return { all: catalog.length, male, female };
    }

    function isAiTranslateEffectivelyEnabled() {
        if (activeChannelProfile && !channelRuleUserTouched.ai) {
            if (activeChannelProfile.aiTranslate === 'on') return true;
            if (activeChannelProfile.aiTranslate === 'off') return false;
        }
        return Boolean(settings.aiTranslateEnabled);
    }

    function isAiModeReady() {
        return Boolean(
            !isAutoLanguageCode(settings.targetLang) &&
            isAiTranslateEffectivelyEnabled() &&
            settings.geminiApiKey &&
            settings.geminiApiKey.trim()
        );
    }

    function getEffectiveDubSpeakerCount() {
        if (
            activeChannelProfile &&
            !channelRuleUserTouched.speakerCount &&
            (activeChannelProfile.speakerCount === 'single' || activeChannelProfile.speakerCount === 'multi')
        ) {
            return activeChannelProfile.speakerCount;
        }
        return normalizeDubLiveSpeakerCount(settings.dubLiveSpeakerCount);
    }

    function getEffectiveDubSingleVoice() {
        if (getEffectiveDubSpeakerCount() !== 'single') return '';
        if (
            activeChannelProfile &&
            activeChannelProfile.speakerCount === 'single' &&
            activeChannelProfile.singleVoice &&
            !channelRuleUserTouched.singleVoice
        ) {
            return normalizeDubLiveSingleVoice(activeChannelProfile.singleVoice);
        }
        return normalizeDubLiveSingleVoice(settings.dubLiveSingleVoice);
    }

    function isDubHideSubtitlesEffectivelyEnabled() {
        if (activeChannelProfile && !channelRuleUserTouched.hideSubs) {
            if (activeChannelProfile.hideSubs === 'on') return true;
            if (activeChannelProfile.hideSubs === 'off') return false;
        }
        return Boolean(settings.dubHideSubtitles);
    }

    function isDubSensitiveSpeechEffectivelyEnabled() {
        if (activeChannelProfile && !channelRuleUserTouched.sensitiveSpeech) {
            if (activeChannelProfile.sensitiveSpeech === 'on') return true;
            if (activeChannelProfile.sensitiveSpeech === 'off') return false;
        }
        return Boolean(settings.dubSensitiveSpeech);
    }

    function getVideoTitleText() {
        const titleEl = document.querySelector('h1.ytd-watch-metadata, h1.style-scope.ytd-watch-metadata, ytd-reel-player-header-renderer h2');
        return titleEl ? titleEl.textContent.trim().slice(0, 140) : '';
    }

    function shouldRequestAiSpeakerTags() {
        const liveMultiNeedsTags = Boolean(
            settings.dubLiveTranslate &&
            getEffectiveDubSpeakerCount() === 'multi' &&
            normalizeDubLiveVoiceMode(settings.dubLiveVoiceMode) !== 'charon' &&
            normalizeDubLiveVoiceMode(settings.dubLiveVoiceMode) !== 'aoede'
        );
        return Boolean(
            supportsVoiceDubbing &&
            isVoiceDubEffectivelyEnabled() &&
            (settings.dubAutoVoice || liveMultiNeedsTags) &&
            isAiModeReady() &&
            globalThis.FixYtSubAiSpeakerHints
        );
    }

    function hasAiTaggedLiveCues() {
        const src = (Array.isArray(liveEffectiveCues) && liveEffectiveCues.length > 0) ? liveEffectiveCues : activeCues;
        if (!Array.isArray(src) || src.length === 0) return false;
        for (let i = 0; i < src.length; i += 1) {
            const c = src[i];
            const tg = c && c.aiSpeakerTag ? String(c.aiSpeakerTag).trim() : '';
            if (tg && tg !== 'SKIP') return true;
        }
        return false;
    }

    function hasAnyAiTranslatedCue() {
        if (!Array.isArray(activeCues) || activeCues.length === 0) return false;
        for (let i = 0; i < activeCues.length; i += 1) {
            if (activeCues[i] && activeCues[i].isAiTranslated) return true;
        }
        return false;
    }

    function ensureAiSpeakerTagsUpgraded() {
        if (!shouldRequestAiSpeakerTags() || !activeUsingAi || isGenerating || activeCues.length < 2) return false;
        if (hasAiTaggedLiveCues()) return false;
        // Never waste tokens by discarding & re-translating subtitles that CC already translated with Gemini AI.
        // Live dubbing runs AUDIO_ALIGN directly on audio for speaker attribution, and any future untranslated
        // batches (e.g., ongoing background/windowed translation) dynamically pick up speaker tags in-place.
        if (hasAnyAiTranslatedCue() || isAiBackgroundRunning()) return false;
        const vid = getCurrentVideoId();
        if (vid) {
            for (const k of Array.from(aiTranslationCache.keys())) {
                if (k.startsWith(`${vid}|`)) aiTranslationCache.delete(k);
            }
        }
        Promise.resolve().then(() => {
            if (shouldRequestAiSpeakerTags() && activeUsingAi && !isGenerating && !hasAiTaggedLiveCues() && !hasAnyAiTranslatedCue()) {
                generateNativeSubtitles(true);
            }
        });
        return true;
    }

    function getCompactVideoDescriptionText() {
        const hintsApi = globalThis.FixYtSubAiSpeakerHints;
        if (!hintsApi || typeof hintsApi.extractCompactVideoDescription !== 'function') return '';
        const curVid = getCurrentVideoId();
        let rawDesc = '';
        const metaMatch = (cachedPlayerResponseMeta && cachedPlayerResponseMeta.videoId === curVid)
            ? cachedPlayerResponseMeta
            : getPagePlayerMeta(curVid);
        if (metaMatch && metaMatch.shortDescription) {
            rawDesc = metaMatch.shortDescription;
        }
        if (!rawDesc) {
            const watchMetaEl = document.querySelector('ytd-watch-metadata');
            const domVid = watchMetaEl ? String(watchMetaEl.getAttribute('video-id') || '').trim() : '';
            const domMatchesVideo = !curVid || !domVid || domVid === curVid;
            if (domMatchesVideo) {
                const expEl = document.querySelector(
                    'ytd-watch-metadata #description-inline-expander yt-attributed-string, #description-inline-expander .ytd-text-inline-expander, #description yt-attributed-string'
                );
                if (expEl && expEl.textContent) rawDesc = expEl.textContent;
            }
            // Guard meta[name="description"] against stale head tags left over across YouTube SPA navigation
            if (!rawDesc) {
                const canonicalEl = document.querySelector('link[rel="canonical"]');
                const canonicalHref = canonicalEl ? String(canonicalEl.getAttribute('href') || '') : '';
                if (!curVid || canonicalHref.includes(curVid)) {
                    const metaDesc = document.querySelector('meta[name="description"]');
                    if (metaDesc) rawDesc = metaDesc.getAttribute('content') || '';
                }
            }
        }
        return hintsApi.extractCompactVideoDescription(rawDesc, 360);
    }

    function getChannelMeta() {
        const curVid = getCurrentVideoId();
        const watchMetaEl = document.querySelector('ytd-watch-metadata');
        const domVid = watchMetaEl ? String(watchMetaEl.getAttribute('video-id') || '').trim() : '';
        const domMatchesVideo = !curVid || !domVid || domVid === curVid;
        const linkEl = document.querySelector(
            'ytd-video-owner-renderer ytd-channel-name a, #owner ytd-channel-name a, ytd-reel-player-header-renderer a[href*="/@"], ytd-reel-player-header-renderer a[href*="/channel/"]'
        );
        const name = linkEl ? String(linkEl.textContent || '').trim().slice(0, 80) : '';
        const href = linkEl ? String(linkEl.getAttribute('href') || '').trim() : '';
        const key = extractChannelKey(href, name);
        let avatarUrl = '';
        if (domMatchesVideo && key) {
            const ownerRoot = (linkEl && typeof linkEl.closest === 'function')
                ? linkEl.closest('ytd-video-owner-renderer, #owner, ytd-reel-player-header-renderer, yt-reel-channel-bar-view-model')
                : null;
            const avatarCandidates = ownerRoot
                ? ownerRoot.querySelectorAll('yt-img-shadow img#img, #avatar img#img, yt-avatar-shape img, img#img')
                : document.querySelectorAll(
                    'ytd-video-owner-renderer yt-img-shadow img#img, ytd-video-owner-renderer #avatar img#img, ytd-video-owner-renderer yt-avatar-shape img, #owner yt-img-shadow img#img, ytd-reel-player-header-renderer img#img'
                );
            for (let i = 0; i < avatarCandidates.length; i += 1) {
                const imgEl = avatarCandidates[i];
                if (!imgEl || (imgEl.complete && imgEl.naturalWidth === 0)) continue;
                const rawSrc = imgEl.currentSrc || imgEl.getAttribute('src') || imgEl.src || '';
                const safeUrl = normalizeChannelAvatarUrl(rawSrc);
                if (safeUrl) {
                    avatarUrl = safeUrl;
                    break;
                }
            }
        }
        return { key, name, avatarUrl };
    }

    function getValidStudioVoiceSet() {
        if (typeof LIVE_STUDIO_VOICE_CATALOG === 'undefined' || !Array.isArray(LIVE_STUDIO_VOICE_CATALOG)) {
            return null;
        }
        const s = new Set();
        for (let i = 0; i < LIVE_STUDIO_VOICE_CATALOG.length; i += 1) {
            if (LIVE_STUDIO_VOICE_CATALOG[i] && LIVE_STUDIO_VOICE_CATALOG[i].id) {
                s.add(LIVE_STUDIO_VOICE_CATALOG[i].id);
            }
        }
        return s;
    }

    function getCurrentChannelProfile() {
        const meta = getChannelMeta();
        return resolveChannelProfile(settings.channelProfiles, settings.channelRules, meta.key, getValidStudioVoiceSet());
    }

    function getCurrentChannelRule() {
        return getCurrentChannelProfile().rule;
    }

    function updateCurrentChannelProfile(patch = {}) {
        const meta = getChannelMeta();
        if (!meta.key) return;
        const curProf = getCurrentChannelProfile();
        const merged = { ...curProf, ...(patch || {}) };
        if (merged.speakerCount !== 'single') merged.singleVoice = '';
        const validSet = getValidStudioVoiceSet();
        const normalized = normalizeChannelProfile(merged, validSet);

        const nextProfiles = { ...(settings.channelProfiles || {}) };
        const nextRules = { ...(settings.channelRules || {}) };
        if (normalized) {
            nextProfiles[meta.key] = normalized;
            if (normalized.rule !== 'default') nextRules[meta.key] = normalized.rule;
            else delete nextRules[meta.key];
        } else {
            delete nextProfiles[meta.key];
            delete nextRules[meta.key];
        }
        const cleanedProfiles = normalizeChannelProfiles(nextProfiles, validSet);
        const cleanedRules = normalizeChannelRules(nextRules);
        saveSettings({ channelProfiles: cleanedProfiles, channelRules: cleanedRules });

        const touchedFields = Object.keys(patch || {});
        applyChannelProfileBehavior(normalized || resolveChannelProfile({}, {}, '', validSet), touchedFields);
        updateUI();
    }

    function resetCurrentChannelProfile() {
        const meta = getChannelMeta();
        if (!meta.key) return;
        const nextProfiles = { ...(settings.channelProfiles || {}) };
        const nextRules = { ...(settings.channelRules || {}) };
        delete nextProfiles[meta.key];
        delete nextRules[meta.key];
        const validSet = getValidStudioVoiceSet();
        saveSettings({
            channelProfiles: normalizeChannelProfiles(nextProfiles, validSet),
            channelRules: normalizeChannelRules(nextRules)
        });
        applyChannelProfileBehavior(resolveChannelProfile({}, {}, '', validSet), ['rule', 'speakerCount', 'singleVoice', 'aiTranslate', 'hideSubs', 'sensitiveSpeech']);
        updateUI();
    }

    function setCurrentChannelRule(rule) {
        updateCurrentChannelProfile({ rule: normalizeChannelRule(rule) });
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

    function applyChannelProfileBehavior(profile, changedFields = null) {
        const prof = profile || {
            rule: 'default',
            speakerCount: 'default',
            singleVoice: '',
            aiTranslate: 'default',
            hideSubs: 'default',
            sensitiveSpeech: 'default'
        };
        const isFullApply = !Array.isArray(changedFields);
        const fieldChanged = (f) => isFullApply || changedFields.includes(f);
        const prevEffectiveAi = isAiModeReady();
        const prevEffSpeaker = getEffectiveDubSpeakerCount();
        const prevEffSingleVoice = getEffectiveDubSingleVoice();
        const prevEffSensitive = isDubSensitiveSpeechEffectivelyEnabled();

        activeChannelProfile = isChannelProfileCustomized(prof) ? { ...prof } : null;
        if (isFullApply) {
            channelRuleUserTouched = {
                sub: false,
                dub: false,
                dual: false,
                speakerCount: false,
                singleVoice: false,
                ai: false,
                hideSubs: false,
                sensitiveSpeech: false
            };
        } else {
            if (fieldChanged('rule')) {
                channelRuleUserTouched.sub = false;
                channelRuleUserTouched.dub = false;
                channelRuleUserTouched.dual = false;
            }
            if (fieldChanged('speakerCount')) channelRuleUserTouched.speakerCount = false;
            if (fieldChanged('singleVoice')) channelRuleUserTouched.singleVoice = false;
            if (fieldChanged('aiTranslate')) channelRuleUserTouched.ai = false;
            if (fieldChanged('hideSubs')) channelRuleUserTouched.hideSubs = false;
            if (fieldChanged('sensitiveSpeech')) channelRuleUserTouched.sensitiveSpeech = false;
        }

        if (fieldChanged('rule')) {
            activeChannelRule = normalizeChannelRule(prof.rule);
            if (activeChannelRule === 'disable') {
                dubEnabledByChannelAutoRule = false;
                if (settings.voiceDubEnabled) {
                    settings.voiceDubEnabled = false;
                    disposeDubEngine(cachedVideoEl && cachedVideoEl.isConnected ? cachedVideoEl : document.querySelector('video'));
                } else {
                    stopVoiceDubbing(cachedVideoEl && cachedVideoEl.isConnected ? cachedVideoEl : document.querySelector('video'));
                }
            } else if (activeChannelRule === 'auto-dub' && supportsVoiceDubbing) {
                const canLiveAutoDub = Boolean(settings.dubLiveTranslate && getOrderedApiKeys().length > 0);
                const canLocalAutoDub = Boolean(!settings.dubLiveTranslate && supportsLocalTts);
                if (canLiveAutoDub || canLocalAutoDub) {
                    if (!settings.voiceDubEnabled) {
                        dubEnabledByChannelAutoRule = true;
                        settings.voiceDubEnabled = true;
                    }
                    activateVoiceDubbing(!isFullApply, { autoStartPaused: true });
                }
            } else if (activeChannelRule === 'auto-dual') {
                if (activeCues.length > 0 || lastSourceJson3 || lastRawJson3) {
                    ensureSecondaryTrackLoaded();
                }
            } else if (activeChannelRule === 'default' && !isFullApply && dubEnabledByChannelAutoRule) {
                dubEnabledByChannelAutoRule = false;
                if (settings.voiceDubEnabled) {
                    settings.voiceDubEnabled = false;
                    disposeDubEngine(cachedVideoEl && cachedVideoEl.isConnected ? cachedVideoEl : document.querySelector('video'));
                }
            }
        }

        const nextEffSpeaker = getEffectiveDubSpeakerCount();
        const nextEffSingleVoice = getEffectiveDubSingleVoice();
        const nextEffSensitive = isDubSensitiveSpeechEffectivelyEnabled();

        if ((fieldChanged('speakerCount') || fieldChanged('singleVoice')) && (nextEffSpeaker !== prevEffSpeaker || nextEffSingleVoice !== prevEffSingleVoice)) {
            if (liveSpeakerDirector && typeof liveSpeakerDirector.setSpeakerCountMode === 'function') {
                liveSpeakerDirector.setSpeakerCountMode(nextEffSpeaker);
            }
            liveSingleLockedVoice = nextEffSpeaker === 'single' ? nextEffSingleVoice : '';
            if (settings.dubLiveTranslate && isVoiceDubEffectivelyEnabled()) {
                const vid = document.querySelector('video');
                liveWarmupBypassed = false;
                liveSeekAnchorSec = vid ? (vid.currentTime || 0) : -1;
                liveReadySegKeys.clear();
                liveFailedSegKeys.clear();
                liveRetryCountMap.clear();
                rebuildMergedLiveSubtitleCues();
                const stopP = stopVoiceDubbing(vid, { abortPrefetches: true, clearCache: true });
                const restartEpoch = liveTranslateRunEpoch;
                Promise.resolve(stopP).finally(() => {
                    if (restartEpoch !== liveTranslateRunEpoch || !settings.dubLiveTranslate || !isVoiceDubEffectivelyEnabled()) return;
                    const curVid = document.querySelector('video') || vid;
                    scheduleLiveTranslateLookahead(curVid, curVid ? curVid.currentTime : 0);
                });
            }
        }

        if (fieldChanged('sensitiveSpeech') && nextEffSensitive !== prevEffSensitive && settings.dubLiveTranslate && isVoiceDubEffectivelyEnabled()) {
            const vid = document.querySelector('video');
            liveWarmupBypassed = false;
            liveSeekAnchorSec = vid ? (vid.currentTime || 0) : -1;
            liveReadySegKeys.clear();
            liveFailedSegKeys.clear();
            liveRetryCountMap.clear();
            const stopP = stopVoiceDubbing(vid, { abortPrefetches: true, clearCache: true });
            const restartEpoch = liveTranslateRunEpoch;
            Promise.resolve(stopP).finally(() => {
                if (restartEpoch !== liveTranslateRunEpoch || !settings.dubLiveTranslate || !isVoiceDubEffectivelyEnabled()) return;
                const curVid = document.querySelector('video') || vid;
                scheduleLiveTranslateLookahead(curVid, curVid ? curVid.currentTime : 0);
            });
        }

        if (fieldChanged('aiTranslate') && isAiModeReady() !== prevEffectiveAi && !isFullApply) {
            handleAiSettingChanged();
        }

        invalidateSubtitleRenderCache(true);
    }

    function applyChannelRuleBehavior(rule) {
        const prof = { ...getCurrentChannelProfile(), rule: normalizeChannelRule(rule) };
        applyChannelProfileBehavior(prof, ['rule']);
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

    function buildStatusBannerIconSvg(tone) {
        if (tone === 'loading') {
            return svgEl('svg', { width: '16', height: '16', viewBox: '0 0 24 24', fill: 'none', class: 'fys-status-spin', 'aria-hidden': 'true' }, [
                svgEl('circle', { cx: '12', cy: '12', r: '9', stroke: 'currentColor', 'stroke-opacity': '0.26', 'stroke-width': '2.5' }),
                svgEl('path', { d: 'M12 3a9 9 0 0 1 9 9', stroke: 'currentColor', 'stroke-width': '2.5', 'stroke-linecap': 'round' })
            ]);
        }
        if (tone === 'warn') {
            return svgEl('svg', { width: '16', height: '16', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.1', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, [
                svgEl('path', { d: 'M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z' }),
                svgEl('line', { x1: '12', y1: '9', x2: '12', y2: '13' }),
                svgEl('line', { x1: '12', y1: '17', x2: '12.01', y2: '17' })
            ]);
        }
        if (tone === 'error') {
            return svgEl('svg', { width: '16', height: '16', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.1', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, [
                svgEl('circle', { cx: '12', cy: '12', r: '9.5' }),
                svgEl('line', { x1: '15', y1: '9', x2: '9', y2: '15' }),
                svgEl('line', { x1: '9', y1: '9', x2: '15', y2: '15' })
            ]);
        }
        if (tone === 'accent') {
            return svgEl('svg', { width: '16', height: '16', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, [
                svgEl('polygon', { points: '13 2 3 14 12 14 11 22 21 10 12 10 13 2' })
            ]);
        }
        return svgEl('svg', { width: '16', height: '16', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.1', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, [
            svgEl('circle', { cx: '12', cy: '12', r: '9.5' }),
            svgEl('line', { x1: '12', y1: '16', x2: '12', y2: '12' }),
            svgEl('line', { x1: '12', y1: '8', x2: '12.01', y2: '8' })
        ]);
    }

    function clearStatusBannerClasses(elNode) {
        if (!elNode) return;
        elNode.classList.remove(
            'fys-gemini-banner',
            'fys-status-banner',
            'fys-status-banner--loading',
            'fys-status-banner--warn',
            'fys-status-banner--error',
            'fys-status-banner--accent',
            'fys-status-banner--info'
        );
    }

    function showText(elNode, content, fullSentence) {
        if (!elNode) return;
        const effectiveLang = getEffectivePrimaryLang();
        const profile = getLangProfile(effectiveLang);
        elNode.classList.remove('fys-is-dual');
        clearStatusBannerClasses(elNode);
        if (elNode.parentElement) elNode.parentElement.classList.remove('fys-dual-wide');
        elNode.dir = profile.dir;
        const useLookup = Boolean(settings.wordLookupEnabled && wordLookup && typeof wordLookup.renderClickableText === 'function' && !isStatusLock);
        const renderKey = `${useLookup ? 'wl' : 'txt'}:${effectiveLang}:${content}`;
        const hasForeignDom = Boolean(elNode.querySelector('.fys-karaoke-word, .fys-dual-stack, .fys-gem-banner-icon, .fys-status-banner-icon'));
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
        clearStatusBannerClasses(elNode);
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
        clearStatusBannerClasses(elNode);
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
        const textEl = document.getElementById('fysText');
        if (textEl) clearStatusBannerClasses(textEl);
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
            toast.appendChild(el('span', { className: 'fys-mini-spark' }, [buildSparkSvg(14)]));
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

    function showStatusBanner(msg, autoHideMs = 0, isAdNotice = false, options = null) {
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
        const rawMsg = String(msg || '');
        const isGeminiBanner = Boolean((options && options.isGemini) || rawMsg.startsWith('✨'));
        textEl.classList.remove('fys-is-dual', 'fys-light-bg');
        clearStatusBannerClasses(textEl);
        if (textEl.parentElement) textEl.parentElement.classList.remove('fys-dual-wide');
        const profile = getLangProfile(getEffectivePrimaryLang());
        textEl.dir = profile.dir;
        textEl.style.background = '';
        textEl.style.border = '';
        textEl.style.boxShadow = '';
        textEl.style.color = '';
        textEl.textContent = '';
        if (isGeminiBanner) {
            const cleanMsg = rawMsg.replace(/^✨\s*/u, '').trim() || rawMsg;
            textEl.classList.add('fys-gemini-banner');
            textEl.appendChild(el('span', { className: 'fys-gem-banner-icon' }, [buildSparkSvg(18)]));
            textEl.appendChild(el('span', { className: 'fys-gem-banner-text', textContent: cleanMsg }));
            textEl.dataset.fysRenderedKey = `gemini-banner:${cleanMsg}`;
        } else {
            let tone = (options && options.tone) || '';
            if (!tone) {
                if (rawMsg.startsWith('⏳')) tone = 'loading';
                else if (rawMsg.startsWith('⚠️') || rawMsg.startsWith('⚠') || isAdNotice) tone = 'warn';
                else if (rawMsg.startsWith('❌')) tone = 'error';
                else if (rawMsg.startsWith('⚡')) tone = 'accent';
                else tone = 'info';
            }
            const cleanMsg = rawMsg.replace(/^(?:⏳|⚠️|⚠|❌|ℹ️|ℹ|⚡|🔑)\s*/u, '').trim() || rawMsg;
            textEl.classList.add('fys-status-banner', `fys-status-banner--${tone}`);
            textEl.appendChild(el('span', { className: 'fys-status-banner-icon' }, [buildStatusBannerIconSvg(tone)]));
            textEl.appendChild(el('span', { className: 'fys-status-banner-text', textContent: cleanMsg }));
            textEl.dataset.fysRenderedKey = `status-banner:${tone}:${cleanMsg}`;
        }
        textEl.style.visibility = 'visible';
        textEl.style.pointerEvents = 'auto';
        if (typeof settings.posX === 'number' && typeof settings.posY === 'number') {
            applyOverlayPosition(textEl.parentElement, cachedPlayerEl && cachedPlayerEl.isConnected ? cachedPlayerEl : document.querySelector('.html5-video-player'));
        }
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
        clearActiveLongVideoAiSession();
        isGenerating = false;
        currentVideoId = newVid || '';
        loadedVideoId = '';
        cachedPlayerResponseMeta = null;
        apiRequestLog.length = 0;
        loggedLiveSegKeys.clear();
        loggedLiveFailSigs.clear();
        lastVideoActivatedAt = Date.now();
        if (statusTimer) {
            clearTimeout(statusTimer);
            statusTimer = null;
        }
        if (channelRuleApplyTimer) {
            clearTimeout(channelRuleApplyTimer);
            channelRuleApplyTimer = null;
        }
        clearPendingCaptionRetry();
        clearPendingNativeCcCloseTimers();
        setNativeCcProbeHidden(false);
        clearNoCaptionsVisualAlert();
        hideMiniControlNotice();
        const oldSubTextEl = cachedTextEl || document.getElementById('fysText');
        if (oldSubTextEl) {
            hideText(oldSubTextEl);
        }
        stopVoiceDubbing(document.querySelector('video'), { abortPrefetches: true, clearCache: true });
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
        resetLiveTranslateState(true);
        cleanupDetachedVocalDuckers();
        if (settings.voiceDubEnabled) {
            settings.voiceDubEnabled = false;
            saveSettings({ voiceDubEnabled: false });
        }
        if (!newVid) {
            releaseMseDecodeContexts();
            sendDubMessage({ type: 'DUB_VIDEO_CLOSED' });
        }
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
        lastVideoAudioLang = '';
        lastMultiTrackUnconfirmedAudio = false;
        lastIsTranslated = false;
        activeUsingAi = false;
        aiWaitingSec = 0;
        lastSrtCache = '';
        activeSpeakerRoster = '';
        if (typeof liveAiTagVoiceMap !== 'undefined' && liveAiTagVoiceMap) liveAiTagVoiceMap.clear();
        if (typeof liveSingleLockedVoice !== 'undefined') liveSingleLockedVoice = '';
        if (typeof liveEffectiveCues !== 'undefined') liveEffectiveCues = [];
        if (typeof liveAudioAlignedRanges !== 'undefined') liveAudioAlignedRanges.length = 0;
        if (typeof liveAudioAlignedWindows !== 'undefined') liveAudioAlignedWindows.length = 0;
        if (typeof liveAudioAlignInFlight !== 'undefined') {
            liveAudioAlignEpoch += 1;
            liveAudioAlignInFlight = false;
            liveAudioAlignStartedMs = 0;
            liveAudioAlignConsecFails = 0;
            liveAudioAlignCooldownUntilMs = 0;
            liveAudioAlignPermanentError = false;
            if (liveAudioAlignRetryTimer) {
                clearTimeout(liveAudioAlignRetryTimer);
                liveAudioAlignRetryTimer = null;
            }
            if (typeof liveVoiceAnchorSamples !== 'undefined' && liveVoiceAnchorSamples) liveVoiceAnchorSamples.clear();
        }
        if (typeof liveDubTrace !== 'undefined') liveDubTrace.length = 0;
        if (typeof liveChronoLog !== 'undefined') {
            liveChronoLog.length = 0;
            liveChronoSeq = 0;
            lastChronoSubKey = '';
        }
        if (typeof liveSpeakerDirector !== 'undefined' && liveSpeakerDirector && typeof liveSpeakerDirector.reset === 'function') {
            liveSpeakerDirector.reset(settings.dubGenderMode, getEffectiveDubSpeakerCount());
        }
        activeChannelRule = 'default';
        activeChannelProfile = null;
        channelProfileAppliedForVideoId = '';
        channelViewOpen = false;
        if (dubEnabledByChannelAutoRule) {
            dubEnabledByChannelAutoRule = false;
            if (settings.voiceDubEnabled) {
                settings.voiceDubEnabled = false;
                stopVoiceDubbing(cachedVideoEl && cachedVideoEl.isConnected ? cachedVideoEl : document.querySelector('video'));
            }
        }
        channelRuleUserTouched = {
            sub: false,
            dub: false,
            dual: false,
            speakerCount: false,
            singleVoice: false,
            ai: false,
            hideSubs: false,
            sensitiveSpeech: false
        };
        invalidateSubtitleRenderCache(false);
        if (wordLookup) wordLookup.close(false);
        if (transcriptPanel) transcriptPanel.setCues([], []);
        if (newVid) {
            scheduleChannelProfileApply(newVid);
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
            el('span', { id: 'fysMainIconSlot', className: 'fys-cc-dot' }),
            el('span', { id: 'fysMainBtnLabel', textContent: 'CC' })
        ]);
        mainBtn.addEventListener('click', handleMainButtonClick);

        const langMeta = getLanguageMeta(settings.targetLang);
        const menuBtn = el('button', { id: 'fysMenuBtn', type: 'button' }, [
            el('span', { id: 'fysPillLang', textContent: langMeta.short }),
            buildGearSvg()
        ]);
        menuBtn.addEventListener('click', toggleCard);

        const groupChildren = [mainBtn];
        if (supportsVoiceDubbing) {
            const dubPillBtn = el('button', { id: 'fysDubBtn', type: 'button' }, [
                el('span', { id: 'fysDubIconSlot', className: 'fys-dub-dot', 'data-fys-dub-icon-mode': 'dot' }),
                buildDubSpeakerSvg(),
                el('span', { id: 'fysDubBtnLabel', textContent: 'Dublaj' })
            ]);
            dubPillBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                toggleDubCard();
            });
            groupChildren.push(dubPillBtn);
        }
        groupChildren.push(menuBtn);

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

    function buildChannelIconSvg() {
        return svgEl('svg', {
            width: '14',
            height: '14',
            viewBox: '0 0 24 24',
            fill: 'none',
            stroke: 'currentColor',
            'stroke-width': '2.1',
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
            'aria-hidden': 'true'
        }, [
            svgEl('rect', { x: '2.5', y: '4.5', width: '19', height: '13', rx: '2.5' }),
            svgEl('path', { d: 'M8 21h8' }),
            svgEl('path', { d: 'M12 17.5V21' })
        ]);
    }

    /**
     * Builds a 24x24 channel icon slot containing both the TV fallback SVG and a
     * hidden channel avatar <img> so missing/broken images never cause layout shifts.
     * @param {string} id DOM element id for the slot wrapper.
     * @param {string} [extraClass=''] Optional extra CSS class name.
     * @returns {HTMLSpanElement}
     */
    function buildChannelAvatarSlot(id, extraClass = '') {
        const img = document.createElement('img');
        img.className = 'fys-ch-avatar-img';
        img.alt = '';
        img.draggable = false;
        img.decoding = 'async';
        img.referrerPolicy = 'no-referrer';
        img.hidden = true;
        const fallback = el('span', { className: 'fys-ch-icon-fallback', 'aria-hidden': 'true' }, [
            buildChannelIconSvg()
        ]);
        return el('span', {
            id,
            className: `fys-ch-open-icon${extraClass ? ` ${extraClass}` : ''}`
        }, [fallback, img]);
    }

    /**
     * Syncs a channel icon slot with the active channel's avatar URL, keeping the TV
     * fallback SVG displayed until the image decodes cleanly and reverting on error.
     * @param {HTMLElement|null} slotEl Slot built by buildChannelAvatarSlot.
     * @param {string} avatarUrl Candidate avatar URL.
     * @param {string} [channelName=''] Channel display name for alt text.
     */
    function syncChannelAvatarSlot(slotEl, avatarUrl, channelName = '') {
        if (!slotEl) return;
        const fallback = slotEl.querySelector('.fys-ch-icon-fallback');
        const img = slotEl.querySelector('.fys-ch-avatar-img');
        if (!fallback || !img) return;
        const cleanUrl = normalizeChannelAvatarUrl(avatarUrl);
        if (!cleanUrl) {
            slotEl.dataset.fysAvatarUrl = '';
            slotEl.classList.remove('has-avatar');
            img.hidden = true;
            if (img.hasAttribute('src')) img.removeAttribute('src');
            fallback.hidden = false;
            return;
        }
        if (slotEl.dataset.fysAvatarUrl === cleanUrl) {
            if (channelName && img.alt !== channelName) img.alt = channelName;
            return;
        }
        slotEl.dataset.fysAvatarUrl = cleanUrl;
        slotEl.classList.remove('has-avatar');
        img.hidden = true;
        fallback.hidden = false;
        img.alt = channelName || '';
        img.onload = () => {
            if (slotEl.dataset.fysAvatarUrl !== cleanUrl) return;
            if (img.naturalWidth > 0) {
                img.hidden = false;
                fallback.hidden = true;
                slotEl.classList.add('has-avatar');
            }
        };
        img.onerror = () => {
            if (slotEl.dataset.fysAvatarUrl !== cleanUrl) return;
            img.hidden = true;
            fallback.hidden = false;
            slotEl.classList.remove('has-avatar');
        };
        img.src = cleanUrl;
        if (img.complete && img.naturalWidth > 0) {
            img.hidden = false;
            fallback.hidden = true;
            slotEl.classList.add('has-avatar');
        }
    }

    function buildBackArrowSvg() {
        return svgEl('svg', {
            width: '14',
            height: '14',
            viewBox: '0 0 24 24',
            fill: 'none',
            stroke: 'currentColor',
            'stroke-width': '2.4',
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
            'aria-hidden': 'true'
        }, [
            svgEl('path', { d: 'M15 18l-6-6 6-6' })
        ]);
    }

    function createControlCard() {
        if (document.getElementById('fysCard')) return;
        const player = document.querySelector('.html5-video-player') || document.body;
        if (!player) return;

        const closeBtn = el('button', { id: 'fysCardClose', className: 'fys-close-btn', type: 'button', textContent: '✕' });
        closeBtn.addEventListener('click', toggleCard);

        const header = el('div', { id: 'fysCardMainHeader', className: 'fys-card-header' }, [
            el('div', { className: 'fys-card-title-wrap' }, [
                el('span', { className: 'fys-logo-badge' }, [buildBrandMarkSvg()]),
                el('span', { id: 'fysCardBrand', className: 'fys-card-title', textContent: 'Fix YouTube Subtitles' })
            ]),
            el('div', { className: 'fys-header-actions' }, [
                el('span', { id: 'fysCardStatusPill', className: 'fys-status-pill' }),
                closeBtn
            ])
        ]);

        const chBackBtn = el('button', { id: 'fysChannelBackBtn', className: 'fys-ch-back-btn', type: 'button', 'aria-label': 'Geri' }, [
            buildBackArrowSvg()
        ]);
        chBackBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            channelViewOpen = false;
            updateUI();
        });
        const chCloseBtn = el('button', { id: 'fysChannelCloseBtn', className: 'fys-close-btn', type: 'button', textContent: '✕' });
        chCloseBtn.addEventListener('click', toggleCard);

        const channelHeader = el('div', { id: 'fysCardChannelHeader', className: 'fys-card-header fys-ch-header', hidden: true }, [
            el('div', { className: 'fys-card-title-wrap fys-ch-header-left' }, [
                chBackBtn,
                buildChannelAvatarSlot('fysChannelHeaderIcon', 'fys-ch-header-icon'),
                el('div', { className: 'fys-ch-header-titles' }, [
                    el('span', { id: 'fysChannelViewName', className: 'fys-card-title fys-ch-name', textContent: 'Kanal Ayarları' }),
                    el('span', { id: 'fysChannelViewSub', className: 'fys-ch-sub', textContent: 'Kanal Ayarları' })
                ])
            ]),
            el('div', { className: 'fys-header-actions' }, [chCloseBtn])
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
                el('span', { id: 'fysOrigLangHint', className: 'fys-toggle-example fys-orig-hint', hidden: true })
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
                el('span', { id: 'fysDualHint', className: 'fys-toggle-example fys-dual-hint', hidden: true })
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
                el('span', { id: 'fysEllipsisExample', className: 'fys-toggle-example', hidden: true })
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
                el('span', { id: 'fysWordLookupHint', className: 'fys-toggle-example', hidden: true })
            ]),
            el('span', { className: 'fys-switch-track' }, [
                el('span', { className: 'fys-switch-thumb' })
            ])
        ]);
        wordLookupBtn.addEventListener('click', () => setWordLookupEnabled(!settings.wordLookupEnabled));

        // Video içi arayüzde Performans modu butonu gösterilmez (ayar arka planda & popup'ta korunur)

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
                    buildSparkSvg(15),
                    el('span', { id: 'fysAiLabel', className: 'fys-toggle-title' }),
                    el('span', { id: 'fysAiOptional', className: 'fys-ai-optional', hidden: true })
                ]),
                el('span', { id: 'fysAiHint', className: 'fys-toggle-example fys-ai-hint', hidden: true })
            ]),
            el('span', { className: 'fys-switch-track' }, [
                el('span', { className: 'fys-switch-thumb' })
            ])
        ]);
        aiToggleBtn.addEventListener('click', handleInPlayerAiToggle);

        const aiModelLiteBtn = el('button', {
            id: 'fysAiModelLite',
            className: 'fys-ai-model-btn active',
            type: 'button',
            'data-ai-model': DEFAULT_GEMINI_MODEL,
            'aria-pressed': 'true'
        }, [
            el('span', { id: 'fysAiModelLiteName', className: 'fys-choice-title', textContent: '3.5 Flash-Lite' }),
            el('span', { id: 'fysAiModelLiteSub', className: 'fys-choice-sub', textContent: 'Hızlı · Yüksek kota' })
        ]);
        const aiModelHydrogenBtn = el('button', {
            id: 'fysAiModelHydrogen',
            className: 'fys-ai-model-btn',
            type: 'button',
            'data-ai-model': HYDROGEN_GEMINI_MODEL,
            'aria-pressed': 'false'
        }, [
            el('span', { id: 'fysAiModelHydrogenName', className: 'fys-choice-title', textContent: 'Gemini 4 Hydrogen' }),
            el('span', { id: 'fysAiModelHydrogenSub', className: 'fys-choice-sub', textContent: 'Yüksek kalite' })
        ]);
        [aiModelLiteBtn, aiModelHydrogenBtn].forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                handleInPlayerAiModelSelect(btn.getAttribute('data-ai-model'));
            });
        });
        const aiModelBar = el('div', {
            id: 'fysAiModelBar',
            className: 'fys-ai-model-bar',
            role: 'radiogroup',
            hidden: true
        }, [aiModelLiteBtn, aiModelHydrogenBtn]);

        // Categorized Card 1: Language & Display
        const catLangCard = el('div', { className: 'fys-cat-card' }, [
            el('div', { id: 'fysCatLangLabel', className: 'fys-cat-label', textContent: 'DİL VE GÖRÜNÜM', hidden: true }),
            langSection,
            el('div', { className: 'fys-hairline' }),
            styleSizeRow
        ]);

        // Categorized Card 2: Subtitle Behavior Toggles
        const catSubsCard = el('div', { className: 'fys-cat-card' }, [
            el('div', { id: 'fysCatSubsLabel', className: 'fys-cat-label', textContent: 'ALTYAZI SEÇENEKLERİ' }),
            el('div', { className: 'fys-section fys-toggle-stack' }, [
                origLangToggleBtn,
                el('div', { className: 'fys-hairline' }),
                dualToggleBtn,
                el('div', { className: 'fys-hairline' }),
                soundTagsBtn,
                el('div', { className: 'fys-hairline' }),
                ellipsisBtn,
                el('div', { className: 'fys-hairline' }),
                wordLookupBtn
            ])
        ]);

        // Clean clickable per-channel settings launcher (opens dedicated channel sub-view)
        const channelRuleSelect = el('select', { id: 'fysChannelRuleSelect', className: 'fys-lang-select', hidden: true });
        channelRuleSelect.addEventListener('change', (e) => {
            e.stopPropagation();
            setCurrentChannelRule(channelRuleSelect.value);
        });
        const channelOpenBtn = el('button', {
            id: 'fysChannelOpenBtn',
            className: 'fys-ch-open-btn',
            type: 'button'
        }, [
            el('span', { className: 'fys-ch-open-left' }, [
                buildChannelAvatarSlot('fysChannelOpenIcon'),
                el('span', { id: 'fysChannelRuleLabel', className: 'fys-ch-open-title', textContent: 'Kanal Ayarları' })
            ]),
            el('span', { className: 'fys-ch-open-right' }, [
                el('span', { id: 'fysChannelCustomBadge', className: 'fys-ch-custom-pill', textContent: 'Özel', hidden: true }),
                el('span', { className: 'fys-ch-open-chev', textContent: '›', 'aria-hidden': 'true' })
            ])
        ]);
        channelOpenBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            prepareChannelVoiceFocus();
            channelViewOpen = true;
            updateUI();
        });
        const channelRuleSection = el('div', { id: 'fysChannelRuleSection', className: 'fys-section' }, [
            channelOpenBtn,
            channelRuleSelect
        ]);
        const catChannelCard = el('div', { id: 'fysCatChannelCard', className: 'fys-cat-card fys-cat-card--channel' }, [
            channelRuleSection
        ]);

        // Dedicated per-channel settings sub-view inside #fysCard
        const buildChBtn = (id, cls, label, onClick) => {
            const btn = el('button', { id, className: cls, type: 'button', textContent: label });
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                onClick();
            });
            return btn;
        };

        const chSpeakerGrid = el('div', { id: 'fysChSpeakerGrid', className: 'fys-ch-grid fys-ch-grid--3', role: 'group' }, [
            buildChBtn('fysChSpkDefault', 'fys-ch-pill', 'Varsayılan', () => updateCurrentChannelProfile({ speakerCount: 'default' })),
            buildChBtn('fysChSpkSingle', 'fys-ch-pill', 'Tek Konuşmacı', () => {
                prepareChannelVoiceFocus();
                updateCurrentChannelProfile({ speakerCount: 'single' });
            }),
            buildChBtn('fysChSpkMulti', 'fys-ch-pill', 'Çoklu', () => updateCurrentChannelProfile({ speakerCount: 'multi' }))
        ]);

        const buildChVoiceFilterBtn = (id, filterVal, label) => {
            const btn = el('button', {
                id,
                className: `fys-dub-sv-filter-btn${channelVoiceFilter === filterVal ? ' active' : ''}`,
                type: 'button',
                textContent: label
            });
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                channelVoiceFilter = filterVal;
                renderChannelVoiceList();
                updateUI();
            });
            return btn;
        };

        const chVoiceCounts = getStudioVoiceCounts();
        const chVoiceWrap = el('div', { id: 'fysChVoiceWrap', className: 'fys-ch-voice-wrap', hidden: true }, [
            el('div', { className: 'fys-dub-sv-head' }, [
                el('span', { className: 'fys-cat-label', textContent: 'SABİT SESLENDİRMEN' }),
                el('span', { id: 'fysChVoiceBadge', className: 'fys-dub-sv-active-pill', textContent: 'Otomatik' })
            ]),
            el('div', { className: 'fys-dub-sv-filters', role: 'group' }, [
                buildChVoiceFilterBtn('fysChVoiceFilterAll', 'all', `Tümü (${chVoiceCounts.all})`),
                buildChVoiceFilterBtn('fysChVoiceFilterMale', 'male', `Erkek (${chVoiceCounts.male})`),
                buildChVoiceFilterBtn('fysChVoiceFilterFemale', 'female', `Kadın (${chVoiceCounts.female})`)
            ]),
            el('div', { id: 'fysChVoiceList', className: 'fys-dub-sv-list fys-ch-voice-list' })
        ]);

        const chSpeakerCard = el('div', { id: 'fysChSpeakerCard', className: 'fys-cat-card' }, [
            el('div', { className: 'fys-cat-label', textContent: 'KONUŞMACI MODU' }),
            chSpeakerGrid,
            chVoiceWrap
        ]);

        const chRuleGrid = el('div', { id: 'fysChRuleGrid', className: 'fys-ch-grid fys-ch-grid--2', role: 'group' }, [
            buildChBtn('fysChRuleDefault', 'fys-ch-pill', 'Varsayılan', () => updateCurrentChannelProfile({ rule: 'default' })),
            ...(supportsVoiceDubbing ? [buildChBtn('fysChRuleAutoDub', 'fys-ch-pill', 'Oto Dublaj', () => updateCurrentChannelProfile({ rule: 'auto-dub' }))] : []),
            buildChBtn('fysChRuleAutoDual', 'fys-ch-pill', 'Oto Çift Dil', () => updateCurrentChannelProfile({ rule: 'auto-dual' })),
            buildChBtn('fysChRuleDisable', 'fys-ch-pill', 'Kanalda Kapalı', () => updateCurrentChannelProfile({ rule: 'disable' }))
        ]);

        const chAutoCard = el('div', { id: 'fysChAutoCard', className: 'fys-cat-card' }, [
            el('div', { className: 'fys-cat-label', textContent: 'KANAL AÇILINCA' }),
            chRuleGrid
        ]);

        const buildTriPrefRow = (rowId, title, prefix, field, labels) => el('div', { id: rowId, className: 'fys-ch-pref-row' }, [
            el('span', { className: 'fys-ch-pref-label', textContent: title }),
            el('div', { className: 'fys-ch-tri', role: 'group' }, [
                buildChBtn(`${prefix}Default`, 'fys-ch-tri-btn', labels[0], () => updateCurrentChannelProfile({ [field]: 'default' })),
                buildChBtn(`${prefix}On`, 'fys-ch-tri-btn', labels[1], () => updateCurrentChannelProfile({ [field]: 'on' })),
                buildChBtn(`${prefix}Off`, 'fys-ch-tri-btn', labels[2], () => updateCurrentChannelProfile({ [field]: 'off' }))
            ])
        ]);

        const chPrefsChildren = [
            buildTriPrefRow('fysChPrefAiRow', 'Gemini AI Çeviri', 'fysChAi', 'aiTranslate', ['Genel', 'Açık', 'Kapalı'])
        ];
        if (supportsVoiceDubbing) {
            chPrefsChildren.push(
                el('div', { className: 'fys-hairline' }),
                buildTriPrefRow('fysChPrefHideSubsRow', 'Dublajda Altyazı', 'fysChHideSubs', 'hideSubs', ['Genel', 'Gizle', 'Göster']),
                el('div', { className: 'fys-hairline' }),
                buildTriPrefRow('fysChPrefSensitiveRow', 'Kısık Sesler', 'fysChSens', 'sensitiveSpeech', ['Genel', 'Açık', 'Kapalı'])
            );
        }

        const chPrefsCard = el('div', { id: 'fysChPrefsCard', className: 'fys-cat-card' }, [
            el('div', { className: 'fys-cat-label', textContent: 'KANAL TERCİHLERİ' }),
            el('div', { className: 'fys-ch-prefs-stack' }, chPrefsChildren)
        ]);

        const chResetBtn = el('button', {
            id: 'fysChResetBtn',
            className: 'fys-ch-reset-btn',
            type: 'button',
            textContent: '↺ Bu Kanalın Ayarlarını Sıfırla'
        });
        chResetBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            resetCurrentChannelProfile();
        });

        const channelView = el('div', { id: 'fysChannelView', className: 'fys-card-body fys-ch-view', hidden: true }, [
            ...(supportsVoiceDubbing ? [chSpeakerCard] : []),
            chAutoCard,
            chPrefsCard,
            chResetBtn
        ]);

        // Categorized Card 3: Clean single-row Gemini AI toggle
        const catAiCard = el('div', { className: 'fys-cat-card fys-cat-card--compact' }, [
            el('div', { id: 'fysCatAiLabel', className: 'fys-cat-label', textContent: 'YAPAY ZEKA VE KANAL', hidden: true }),
            el('div', { className: 'fys-section fys-toggle-stack' }, [
                aiToggleBtn,
                aiModelBar
            ])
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

        const cardBody = el('div', { id: 'fysCardMainBody', className: 'fys-card-body' }, [
            catLangCard,
            catSubsCard,
            catAiCard,
            catChannelCard,
            footer
        ]);

        const card = el('div', { id: 'fysCard', style: { display: 'none' } }, [
            header,
            channelHeader,
            cardBody,
            channelView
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

        const curVocalBgDuck = normalizeDubVocalBgDuck(settings.dubVocalBgDuck);
        const dubVocalBgDuckSlider = el('input', {
            id: 'fysDubVocalBgDuckSlider',
            className: 'fys-dub-vol-slider fys-dub-vocal-duck-slider',
            type: 'range',
            min: '0',
            max: '70',
            step: '5',
            value: String(curVocalBgDuck),
            'aria-label': 'Dublajda arka plan sesini hafif kıs'
        });
        const dubVocalBgDuckWrap = el('div', {
            id: 'fysDubVocalBgDuckWrap',
            className: 'fys-dub-vocal-duck-wrap',
            style: { display: (supportsLocalTts && settings.dubVocalRemoval) ? 'flex' : 'none' }
        }, [
            el('div', { className: 'fys-dub-vocal-duck-head' }, [
                el('span', { id: 'fysDubVocalBgDuckLabel', className: 'fys-dub-vocal-duck-label', textContent: 'Arka Planı Hafif Kıs' }),
                el('span', {
                    id: 'fysDubVocalBgDuckVal',
                    className: 'fys-dub-vocal-duck-val',
                    textContent: formatDubVocalBgDuckBadge(curVocalBgDuck)
                })
            ]),
            dubVocalBgDuckSlider,
            el('span', {
                id: 'fysDubVocalBgDuckNote',
                className: 'fys-dub-vocal-duck-note',
                textContent: '%0 = normal ham video sesi · Dublaj konuşurken arka planı kısar'
            })
        ]);
        dubVocalBgDuckWrap.addEventListener('click', (e) => e.stopPropagation());
        dubVocalBgDuckSlider.addEventListener('input', (e) => {
            e.stopPropagation();
            handleDubVocalBgDuckInput(e.target.value, false);
        });
        dubVocalBgDuckSlider.addEventListener('change', (e) => {
            e.stopPropagation();
            handleDubVocalBgDuckInput(e.target.value, true);
        });
        dubVocalBgDuckSlider.addEventListener('keydown', (e) => e.stopPropagation());

        const dubLiveTranslateBtn = el('button', {
            id: 'fysDubLiveTranslateToggle',
            className: 'fys-dub-hide-subs',
            type: 'button',
            role: 'switch',
            'aria-checked': String(Boolean(settings.dubLiveTranslate))
        }, [
            el('span', { className: 'fys-dub-vocal-left' }, [
                el('span', { className: 'fys-dub-vocal-head' }, [
                    el('span', { id: 'fysDubLiveTranslateLabel', className: 'fys-dub-hide-subs-title', textContent: 'Gemini 4 Live Çeviri' }),
                    el('span', { id: 'fysDubLiveTranslateTag', className: 'fys-dub-exp-pill', textContent: 'DENEYSEL' })
                ]),
                el('span', { id: 'fysDubLiveTranslateHint', className: 'fys-dub-vocal-hint', textContent: 'Ses→Ses · Çoklu Anahtar' })
            ]),
            el('span', { className: 'fys-switch-track', 'aria-hidden': 'true' }, [
                el('span', { className: 'fys-switch-thumb' })
            ])
        ]);
        dubLiveTranslateBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            handleDubLiveTranslateToggle();
        });

        const buildLiveVoiceModeBtn = (id, modeVal, defaultLabel, defaultSub = '') => {
            const btn = el('button', {
                id,
                className: 'fys-dub-mode-btn fys-choice-btn',
                type: 'button',
                'aria-pressed': String(normalizeDubLiveVoiceMode(settings.dubLiveVoiceMode) === modeVal)
            }, [
                el('span', { className: 'fys-choice-title', textContent: defaultLabel }),
                el('span', { className: 'fys-choice-sub', textContent: defaultSub })
            ]);
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                applyDubLiveVoiceMode(modeVal, true);
            });
            return btn;
        };

        const dubLiveVoiceBar = el('div', {
            id: 'fysDubLiveVoiceBar',
            className: 'fys-dub-mode-bar fys-choice-grid',
            role: 'group',
            style: { display: settings.dubLiveTranslate ? 'grid' : 'none', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }
        }, [
            buildLiveVoiceModeBtn('fysDubLiveVoiceAutoStudio', 'auto_studio', 'Otomatik Ses', 'Konuşana uygun'),
            buildLiveVoiceModeBtn('fysDubLiveVoiceCharon', 'charon', 'Sabit Erkek', 'Tek erkek sesi'),
            buildLiveVoiceModeBtn('fysDubLiveVoiceAoede', 'aoede', 'Sabit Kadın', 'Tek kadın sesi')
        ]);

        const buildLiveScriptBtn = (id, sModeVal, defaultLabel, defaultSub = '') => {
            const btn = el('button', {
                id,
                className: 'fys-dub-mode-btn fys-choice-btn',
                type: 'button',
                'aria-pressed': String(normalizeDubLiveScriptMode(settings.dubLiveScriptMode) === sModeVal)
            }, [
                el('span', { className: 'fys-choice-title', textContent: defaultLabel }),
                el('span', { className: 'fys-choice-sub', textContent: defaultSub })
            ]);
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                applyDubLiveScriptMode(sModeVal, true);
            });
            return btn;
        };

        const dubLiveScriptBar = el('div', {
            id: 'fysDubLiveScriptBar',
            className: 'fys-dub-mode-bar fys-choice-grid',
            role: 'group',
            style: { display: settings.dubLiveTranslate ? 'grid' : 'none', gridTemplateColumns: '1fr 1fr' }
        }, [
            buildLiveScriptBtn('fysDubLiveScriptGuided', 'guided', 'Ses + Altyazı', 'Duygu & tonu korur'),
            buildLiveScriptBtn('fysDubLiveScriptTextOnly', 'text_only', 'Yalnızca Metin', 'Daha hızlı okur')
        ]);

        const buildLiveSpeakerBtn = (id, countVal, defaultLabel, defaultSub = '') => {
            const btn = el('button', {
                id,
                className: 'fys-dub-mode-btn fys-choice-btn',
                type: 'button',
                'aria-pressed': String(normalizeDubLiveSpeakerCount(settings.dubLiveSpeakerCount) === countVal)
            }, [
                el('span', { className: 'fys-choice-title', textContent: defaultLabel }),
                el('span', { className: 'fys-choice-sub', textContent: defaultSub })
            ]);
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                applyDubLiveSpeakerCount(countVal, true);
            });
            return btn;
        };

        const dubLiveSpeakerBar = el('div', {
            id: 'fysDubLiveSpeakerBar',
            className: 'fys-dub-mode-bar fys-choice-grid',
            role: 'group',
            style: { display: 'grid', gridTemplateColumns: '1fr 1fr' }
        }, [
            buildLiveSpeakerBtn('fysDubLiveSpeakerSingle', 'single', 'Tek Konuşmacı', 'Tek sabit ses (28 ses)'),
            buildLiveSpeakerBtn('fysDubLiveSpeakerMulti', 'multi', 'Çoklu Konuşmacı', 'Kişiye özel ayrı ses')
        ]);

        const buildSingleVoiceFilterBtn = (id, filterVal, label) => {
            const btn = el('button', {
                id,
                className: `fys-dub-sv-filter-btn${liveSingleVoiceFilter === filterVal ? ' active' : ''}`,
                type: 'button',
                textContent: label
            });
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                liveSingleVoiceFilter = filterVal;
                renderDubLiveSingleVoiceList();
                updateUI();
            });
            return btn;
        };

        const dubVoiceCounts = getStudioVoiceCounts();
        const dubLiveSingleVoiceFilters = el('div', {
            id: 'fysDubLiveSingleVoiceFilters',
            className: 'fys-dub-sv-filters',
            role: 'group'
        }, [
            buildSingleVoiceFilterBtn('fysDubSvFilterAll', 'all', `Tümü (${dubVoiceCounts.all})`),
            buildSingleVoiceFilterBtn('fysDubSvFilterMale', 'male', `Erkek (${dubVoiceCounts.male})`),
            buildSingleVoiceFilterBtn('fysDubSvFilterFemale', 'female', `Kadın (${dubVoiceCounts.female})`)
        ]);

        const dubLiveSingleVoiceStatus = el('div', {
            id: 'fysDubSvStatus',
            className: 'fys-dub-sv-status',
            style: { display: 'none' }
        });

        const dubLiveSingleVoiceList = el('div', {
            id: 'fysDubLiveSingleVoiceList',
            className: 'fys-dub-sv-list'
        });

        const dubLiveSingleVoiceGroup = el('div', {
            id: 'fysDubLiveSingleVoiceGroup',
            className: 'fys-dub-sub-group fys-dub-sv-wrap',
            style: { display: (settings.dubLiveTranslate && normalizeDubLiveSpeakerCount(settings.dubLiveSpeakerCount) === 'single') ? 'flex' : 'none' }
        }, [
            el('div', { className: 'fys-dub-sv-head' }, [
                el('span', { id: 'fysDubLiveSingleVoiceLabel', className: 'fys-dub-sub-label', textContent: 'SESLENDİRMEN SEÇİMİ' }),
                el('span', { id: 'fysDubLiveSingleVoiceBadge', className: 'fys-dub-sv-active-pill', textContent: normalizeDubLiveSingleVoice(settings.dubLiveSingleVoice) || 'Otomatik' })
            ]),
            dubLiveSingleVoiceFilters,
            dubLiveSingleVoiceStatus,
            dubLiveSingleVoiceList
        ]);

        const dubSensitiveSpeechBtn = el('button', {
            id: 'fysDubSensitiveSpeechToggle',
            className: 'fys-dub-hide-subs',
            type: 'button',
            role: 'switch',
            'aria-checked': String(Boolean(settings.dubSensitiveSpeech)),
            style: { display: settings.dubLiveTranslate ? 'flex' : 'none' }
        }, [
            el('span', { className: 'fys-dub-vocal-left' }, [
                el('span', { className: 'fys-dub-vocal-head' }, [
                    el('span', { id: 'fysDubSensitiveSpeechLabel', className: 'fys-dub-hide-subs-title', textContent: 'Kısık / Arka Plan Sesleri Algıla' })
                ]),
                el('span', { id: 'fysDubSensitiveSpeechHint', className: 'fys-dub-vocal-hint', textContent: 'Hafif konuşmaları yükseltir · Gürültü artabilir' })
            ]),
            el('span', { className: 'fys-switch-track', 'aria-hidden': 'true' }, [
                el('span', { className: 'fys-switch-thumb' })
            ])
        ]);
        dubSensitiveSpeechBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            handleDubSensitiveSpeechToggle();
        });

        const buildAccCaret = () => {
            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.setAttribute('width', '12');
            svg.setAttribute('height', '12');
            svg.setAttribute('viewBox', '0 0 24 24');
            svg.setAttribute('fill', 'none');
            svg.setAttribute('stroke', 'currentColor');
            svg.setAttribute('stroke-width', '2.5');
            svg.setAttribute('stroke-linecap', 'round');
            svg.setAttribute('stroke-linejoin', 'round');
            const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
            poly.setAttribute('points', '6 9 12 15 18 9');
            svg.appendChild(poly);
            return el('span', { className: 'fys-dub-acc-caret', 'aria-hidden': 'true' }, [svg]);
        };

        const buildLiveFieldGroup = (id, labelId, labelText, child) => el('div', {
            id,
            className: 'fys-dub-sub-group',
            style: { display: settings.dubLiveTranslate ? 'flex' : 'none' }
        }, [
            el('span', { id: labelId, className: 'fys-dub-sub-label', textContent: labelText }),
            child
        ]);

        const dubLiveOptionsWrap = el('div', {
            id: 'fysDubLiveOptionsWrap',
            className: 'fys-dub-live-opts',
            style: { display: settings.dubLiveTranslate ? 'flex' : 'none' }
        }, [
            buildLiveFieldGroup('fysDubLiveScriptGroup', 'fysDubLiveScriptGroupLabel', 'ÇEVİRİ MODU', dubLiveScriptBar),
            buildLiveFieldGroup('fysDubLiveSpeakerGroup', 'fysDubLiveSpeakerGroupLabel', 'KONUŞMACI SAYISI', dubLiveSpeakerBar),
            dubLiveSingleVoiceGroup,
            buildLiveFieldGroup('fysDubLiveVoiceGroup', 'fysDubLiveVoiceGroupLabel', 'SES PROFİLİ', dubLiveVoiceBar),
            dubSensitiveSpeechBtn
        ]);

        const buildAccSection = (cfg) => {
            const headBtn = el('button', {
                id: cfg.btnId,
                className: 'fys-dub-acc-btn',
                type: 'button',
                'aria-expanded': 'false',
                'aria-controls': cfg.bodyId
            }, [
                el('span', { className: 'fys-dub-acc-left' }, [
                    el('span', { id: cfg.titleId, className: 'fys-dub-acc-title', textContent: cfg.title }),
                    el('span', { id: cfg.descId, className: 'fys-dub-acc-desc', textContent: cfg.desc })
                ]),
                el('span', { className: 'fys-dub-acc-right' }, [
                    el('span', { id: cfg.badgeId, className: 'fys-dub-acc-badge', textContent: cfg.badge || '' }),
                    buildAccCaret()
                ])
            ]);
            const bodyEl = el('div', {
                id: cfg.bodyId,
                className: 'fys-dub-acc-body',
                hidden: true
            }, cfg.children);
            const cardEl = el('div', {
                id: cfg.cardId,
                className: 'fys-dub-acc-card'
            }, [headBtn, bodyEl]);
            headBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                cfg.onToggle();
                updateUI();
            });
            return cardEl;
        };

        const dubAccAiCard = buildAccSection({
            cardId: 'fysDubAccAiCard',
            btnId: 'fysDubAccAiBtn',
            titleId: 'fysDubAccAiTitle',
            descId: 'fysDubAccAiDesc',
            badgeId: 'fysDubAccAiBadge',
            bodyId: 'fysDubAccAiBody',
            title: 'YAPAY ZEKA DUBLAJ',
            desc: 'Gemini ile ilgili ayarlar',
            badge: settings.dubLiveTranslate ? 'Aktif' : 'Kapalı',
            children: [dubLiveTranslateBtn, dubLiveOptionsWrap],
            onToggle: () => { dubAccAiOpen = !dubAccAiOpen; }
        });

        const dubAccLocalCard = buildAccSection({
            cardId: 'fysDubAccLocalCard',
            btnId: 'fysDubAccLocalBtn',
            titleId: 'fysDubAccLocalTitle',
            descId: 'fysDubAccLocalDesc',
            badgeId: 'fysDubAccLocalBadge',
            bodyId: 'fysDubAccLocalBody',
            title: 'CİHAZ İÇİ DUBLAJ',
            desc: 'API gerekmeden yerel seslendirme',
            badge: 'Oto',
            children: [
                el('div', {
                    id: 'fysDubLocalStandbyHint',
                    className: 'fys-dub-local-note',
                    hidden: !settings.dubLiveTranslate,
                    textContent: 'Gemini Live aktifken bu bölüm beklemede kalır'
                }),
                dubSpeakerCard,
                dubVoicesCard
            ],
            onToggle: () => { dubAccLocalOpen = !dubAccLocalOpen; }
        });

        const dubAccGenCard = buildAccSection({
            cardId: 'fysDubAccGenCard',
            btnId: 'fysDubAccGenBtn',
            titleId: 'fysDubAccGenTitle',
            descId: 'fysDubAccGenDesc',
            badgeId: 'fysDubAccGenBadge',
            bodyId: 'fysDubAccGenBody',
            title: 'GENEL SEÇENEKLER',
            desc: 'Altyazı gizleme ve AI vokal silme',
            badge: 'Ayarlar',
            children: [dubHideSubsBtn, dubVocalRemovalBtn, dubVocalBgDuckWrap],
            onToggle: () => { dubAccGeneralOpen = !dubAccGeneralOpen; }
        });

        const dubVolumeRow = el('div', {
            id: 'fysDubVolumeRow',
            className: `fys-dub-vol-row${settings.voiceDubEnabled ? '' : ' is-standby'}`,
            style: { display: supportsVoiceDubbing ? 'flex' : 'none' }
        }, [
            dubAccAiCard,
            dubAccLocalCard,
            dubAccGenCard,
            el('div', { className: 'fys-dub-sliders-card' }, [
                el('span', { id: 'fysDubSlidersTitle', className: 'fys-dub-sub-label', textContent: 'SES SEVİYELERİ' }),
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
                    el('div', { id: 'fysDubDuckBox', className: 'fys-dub-vol-box' }, [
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
        if (!isOpening) {
            channelViewOpen = false;
        }
        card.style.display = isOpening ? 'block' : 'none';
        updateUI();
        if (isOpening) {
            const chCheck = getChannelMeta();
            if (chCheck.key && !chCheck.avatarUrl) {
                setTimeout(() => {
                    const cNow = document.getElementById('fysCard');
                    if (cNow && cNow.style.display === 'block' && getChannelMeta().avatarUrl) {
                        updateUI();
                    }
                }, 650);
            }
        }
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
            const isMainActive = !isGenerating && !adPlaying && !isNoCaptionsAlert && hasSubs && settings.subtitlesVisible;
            const isGeminiSubActive = Boolean(isMainActive && isAiModeReady());
            mainBtn.classList.toggle('loading', isGenerating);
            mainBtn.classList.toggle('is-ad', adPlaying && !isGenerating);
            mainBtn.classList.toggle('is-no-captions', isNoCaptionsAlert && !isGenerating && !adPlaying);
            mainBtn.classList.toggle('is-just-synced', isJustSynced && !isGenerating && !adPlaying && hasSubs);
            mainBtn.classList.toggle('active', isMainActive);
            mainBtn.classList.toggle('is-gemini-active', isGeminiSubActive);
            mainBtn.setAttribute('aria-pressed', String(isMainActive));
            const iconSlot = document.getElementById('fysMainIconSlot');
            const wantIconMode = isGenerating ? 'spin' : (isGeminiSubActive ? 'gemini' : 'dot');
            if (iconSlot && iconSlot.dataset.fysIconMode !== wantIconMode) {
                const nextIcon = wantIconMode === 'spin'
                    ? buildSpinnerIcon()
                    : (wantIconMode === 'gemini'
                        ? el('span', { className: 'fys-pill-gemini-slot' }, [buildSparkSvg(13)])
                        : el('span', { className: 'fys-cc-dot' }));
                nextIcon.id = 'fysMainIconSlot';
                nextIcon.dataset.fysIconMode = wantIconMode;
                iconSlot.replaceWith(nextIcon);
            }
            const mainLbl = document.getElementById('fysMainBtnLabel');
            const desiredMainLbl = ui.mainBtnLabel || 'CC';
            if (mainLbl && mainLbl.textContent !== desiredMainLbl) {
                mainLbl.textContent = desiredMainLbl;
            }
            mainBtn.title = adPlaying
                ? ui.statusAdPlaying
                : (isGenerating
                    ? ui.statusFetching
                    : (isMainActive ? (ui.tipMainOn || ui.tipMain) : (ui.tipMainOff || ui.tipMain)));
        }

        const menuBtn = document.getElementById('fysMenuBtn');
        const pillLang = document.getElementById('fysPillLang');
        const cardElNow = document.getElementById('fysCard');
        const isCardOpenNow = Boolean(cardElNow && cardElNow.style.display === 'block');
        if (menuBtn) {
            const menuTip = (isAuto && hasSubs && loadedResolvedLang)
                ? `${ui.tipMenu} (${autoMeta.name}: ${langMeta.name})`
                : ui.tipMenu;
            menuBtn.title = menuTip;
            menuBtn.setAttribute('aria-label', menuTip);
            menuBtn.setAttribute('aria-expanded', String(isCardOpenNow));
            menuBtn.classList.toggle('open', isCardOpenNow);
        }
        const cardCloseBtn = document.getElementById('fysCardClose');
        if (cardCloseBtn) {
            cardCloseBtn.title = ui.langCloseBtn || 'Close';
            cardCloseBtn.setAttribute('aria-label', ui.langCloseBtn || 'Close');
        }
        const dubCloseBtn = document.getElementById('fysDubCardClose');
        if (dubCloseBtn) {
            dubCloseBtn.title = ui.langCloseBtn || 'Close';
            dubCloseBtn.setAttribute('aria-label', ui.langCloseBtn || 'Close');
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
            btnK.title = ui.tipModeKaraoke || ui.modeKaraoke;
            btnP.title = ui.tipModePlain || ui.modePlain;
            btnK.classList.toggle('active', settings.subtitleMode === 'karaoke');
            btnP.classList.toggle('active', settings.subtitleMode === 'plain');
            btnK.setAttribute('aria-pressed', String(settings.subtitleMode === 'karaoke'));
            btnP.setAttribute('aria-pressed', String(settings.subtitleMode === 'plain'));
        }

        const labelSize = document.getElementById('fysLabelSize');
        const fontVal = document.getElementById('fysFontVal');
        const fontMinus = document.getElementById('fysFontMinus');
        const fontPlus = document.getElementById('fysFontPlus');
        const fontReset = document.getElementById('fysFontReset');
        if (labelSize) labelSize.textContent = ui.sizeTitle;
        if (fontVal) fontVal.textContent = `${settings.fontSize}px`;
        if (fontMinus) {
            fontMinus.title = ui.fontMinusTip || 'Decrease font size';
            fontMinus.setAttribute('aria-label', ui.fontMinusTip || 'Decrease font size');
        }
        if (fontPlus) {
            fontPlus.title = ui.fontPlusTip || 'Increase font size';
            fontPlus.setAttribute('aria-label', ui.fontPlusTip || 'Increase font size');
        }
        if (fontReset) {
            fontReset.title = ui.resetTitle;
            fontReset.setAttribute('aria-label', ui.resetTitle);
        }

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
        if (dualLabel) dualLabel.textContent = `${ui.dualTitle} (${langMeta.short}+${secMeta.short})`;
        if (dualHint) {
            dualHint.textContent = pairHint;
            dualHint.hidden = true;
        }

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

        const aiBtn = document.getElementById('fysAiToggle');
        const aiLabel = document.getElementById('fysAiLabel');
        const aiOptional = document.getElementById('fysAiOptional');
        const aiHint = document.getElementById('fysAiHint');
        const hasAiKey = Boolean(settings.geminiApiKey && settings.geminiApiKey.trim());
        const aiActive = Boolean(!isAuto && isAiTranslateEffectivelyEnabled() && hasAiKey);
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
        const activeGeminiModel = normalizeGeminiModelId(settings.geminiModel);
        const isHydroModel = activeGeminiModel === HYDROGEN_GEMINI_MODEL;
        if (aiHint) {
            if (isAuto) aiHint.textContent = ui.aiDisabledByOrigHint;
            else if (!hasAiKey) aiHint.textContent = ui.aiGetFreeCta;
            else if (aiActive) aiHint.textContent = isHydroModel ? ui.aiModelActiveNote : ui.aiHintActive;
            else aiHint.textContent = ui.aiHintYoutube;
        }
        const catLangLbl = document.getElementById('fysCatLangLabel');
        const catSubsLbl = document.getElementById('fysCatSubsLabel');
        const catAiLbl = document.getElementById('fysCatAiLabel');
        if (catLangLbl && ui.catLangAppearance) catLangLbl.textContent = ui.catLangAppearance;
        if (catSubsLbl && ui.catSubOptions) catSubsLbl.textContent = ui.catSubOptions;
        if (catAiLbl && ui.catAiChannel) catAiLbl.textContent = ui.catAiChannel;

        const aiModelBar = document.getElementById('fysAiModelBar');
        if (aiModelBar) {
            aiModelBar.hidden = true;
            const liteBtn = document.getElementById('fysAiModelLite');
            const hydroBtn = document.getElementById('fysAiModelHydrogen');
            const liteNameEl = document.getElementById('fysAiModelLiteName');
            const liteSubEl = document.getElementById('fysAiModelLiteSub');
            const hydroNameEl = document.getElementById('fysAiModelHydrogenName');
            const hydroSubEl = document.getElementById('fysAiModelHydrogenSub');
            if (liteBtn) {
                if (liteNameEl) liteNameEl.textContent = ui.aiModelLiteShort;
                if (liteSubEl) liteSubEl.textContent = ui.aiModelLiteMeta;
                liteBtn.title = ui.aiModelLiteTip || ui.aiModelLiteMeta;
                liteBtn.classList.toggle('active', !isHydroModel);
                liteBtn.setAttribute('aria-pressed', String(!isHydroModel));
            }
            if (hydroBtn) {
                if (hydroNameEl) hydroNameEl.textContent = ui.aiModelHydrogenShort;
                if (hydroSubEl) hydroSubEl.textContent = ui.aiModelHydrogenMeta;
                hydroBtn.title = ui.aiModelHydrogenTip || ui.aiModelHydrogenMeta;
                hydroBtn.classList.toggle('active', isHydroModel);
                hydroBtn.setAttribute('aria-pressed', String(isHydroModel));
            }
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
            const isDubActiveReady = Boolean(isDubOn && !dubEnginePreparing);
            const isGeminiDubActive = Boolean(isDubActiveReady && settings.dubLiveTranslate && getOrderedApiKeys().length > 0);
            dubPillBtn.style.display = supportsVoiceDubbing ? 'inline-flex' : 'none';
            dubPillBtn.classList.toggle('active', isDubActiveReady);
            dubPillBtn.classList.toggle('is-gemini-active', isGeminiDubActive);
            dubPillBtn.classList.toggle('loading', isDubOn && dubEnginePreparing);
            dubPillBtn.classList.toggle('open', isDubOpen);
            dubPillBtn.setAttribute('aria-expanded', String(isDubOpen));
            const dubIconSlot = document.getElementById('fysDubIconSlot');
            const wantDubIconMode = isGeminiDubActive ? 'gemini' : 'dot';
            if (dubIconSlot && dubIconSlot.dataset.fysDubIconMode !== wantDubIconMode) {
                const nextDubIcon = wantDubIconMode === 'gemini'
                    ? el('span', { className: 'fys-pill-gemini-slot' }, [buildSparkSvg(13)])
                    : el('span', { className: 'fys-dub-dot' });
                nextDubIcon.id = 'fysDubIconSlot';
                nextDubIcon.dataset.fysDubIconMode = wantDubIconMode;
                dubIconSlot.replaceWith(nextDubIcon);
            }
            const dubTip = isDubOn
                ? (ui.tipDubBtnActive || ui.tipDubBtn || ui.dubCardTitle || 'Dublaj')
                : (ui.tipDubBtn || ui.dubCardTitle || 'Dublaj');
            dubPillBtn.title = dubTip;
            dubPillBtn.setAttribute('aria-label', dubTip);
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
                const showDubControls = Boolean(supportsVoiceDubbing);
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
                const formatHumanLiveUiHint = (raw) => {
                    const txt = String(raw || '').replace(/\s*·\s*K\d+\/\d+\s*(?:\([^)]+\))?/gi, '').trim();
                    if (!txt || /^Aktif$/i.test(txt)) return 'Canlı seslendirme aktif';
                    return txt;
                };
                if (dubHint) {
                    const hasLiveKeysNow = getOrderedApiKeys().length > 0;
                    if (isDubOn && settings.dubLiveTranslate) {
                        dubHint.textContent = hasLiveKeysNow ? 'Açık · Gemini 4 Live aktif' : 'Gemini 4 Live · Anahtar gerekli';
                    } else if (isDubOn && dubEnginePreparing) {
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
                const isHideSubsOn = isDubHideSubtitlesEffectivelyEnabled();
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
                const isVocalRemovalOn = Boolean(supportsLocalTts && settings.dubVocalRemoval);
                if (dubVocalBtnEl) {
                    dubVocalBtnEl.style.display = supportsLocalTts ? 'flex' : 'none';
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
                        dubVocalHintEl.textContent = mdxBridgeActiveOnVideo
                            ? 'Anlık filtre aktif · MDX-Net hazırlanıyor...'
                            : 'MDX-Net hazırlanıyor...';
                    } else {
                        dubVocalHintEl.textContent = ui.dubVocalRemovalHint || 'MDX-Net · WebGPU';
                    }
                }
                const dubVocalBgDuckWrapEl = document.getElementById('fysDubVocalBgDuckWrap');
                const dubVocalBgDuckValEl = document.getElementById('fysDubVocalBgDuckVal');
                const dubVocalBgDuckSliderEl = document.getElementById('fysDubVocalBgDuckSlider');
                const curVocalBgDuckUi = normalizeDubVocalBgDuck(settings.dubVocalBgDuck);
                if (dubVocalBgDuckWrapEl) {
                    dubVocalBgDuckWrapEl.style.display = isVocalRemovalOn ? 'flex' : 'none';
                }
                if (dubVocalBgDuckValEl) {
                    dubVocalBgDuckValEl.textContent = formatDubVocalBgDuckBadge(curVocalBgDuckUi);
                }
                if (dubVocalBgDuckSliderEl && Number(dubVocalBgDuckSliderEl.value) !== curVocalBgDuckUi) {
                    dubVocalBgDuckSliderEl.value = String(curVocalBgDuckUi);
                }

                const dubLiveBtnEl = document.getElementById('fysDubLiveTranslateToggle');
                const dubLiveLabelEl = document.getElementById('fysDubLiveTranslateLabel');
                const dubLiveTagEl = document.getElementById('fysDubLiveTranslateTag');
                const dubLiveHintEl = document.getElementById('fysDubLiveTranslateHint');
                const isLiveTransOn = Boolean(settings.dubLiveTranslate);
                const liveKeysCount = getOrderedApiKeys().length;
                if (dubHint && isDubOn && settings.dubLiveTranslate) {
                    dubHint.textContent = liveKeysCount > 0 ? 'Açık · Gemini 4 Live aktif' : (ui.dubLiveTranslateNoKeys || 'Önce Gemini API anahtarı ekleyin');
                }
                if (dubLiveBtnEl) {
                    dubLiveBtnEl.classList.toggle('active', isLiveTransOn);
                    dubLiveBtnEl.setAttribute('aria-checked', String(isLiveTransOn));
                }
                if (dubLiveLabelEl) dubLiveLabelEl.textContent = ui.dubLiveTranslateTitle || 'Gemini 4 Live Çeviri';
                if (dubLiveTagEl) dubLiveTagEl.textContent = ui.dubLiveTranslateExpTag || 'BETA';
                if (dubLiveHintEl) {
                    if (isLiveTransOn && liveKeysCount === 0) {
                        dubLiveHintEl.textContent = ui.dubLiveTranslateNoKeys || 'Önce AI sekmesinden Gemini API anahtarı ekleyin';
                    } else if (isLiveTransOn && liveTranslateStatusText) {
                        dubLiveHintEl.textContent = formatHumanLiveUiHint(liveTranslateStatusText);
                    } else {
                        const baseLiveHint = ui.dubLiveTranslateHint || 'Videoyu dinleyip doğal tonla anlık seslendirir';
                        dubLiveHintEl.textContent = liveKeysCount > 0 ? `${baseLiveHint} (${liveKeysCount} anahtar)` : baseLiveHint;
                    }
                }
                const liveVoiceBarEl = document.getElementById('fysDubLiveVoiceBar');
                const activeLiveVoiceMode = normalizeDubLiveVoiceMode(settings.dubLiveVoiceMode);
                if (liveVoiceBarEl) {
                    liveVoiceBarEl.style.display = isLiveTransOn ? 'grid' : 'none';
                }
                const liveVoicePairs = [
                    [document.getElementById('fysDubLiveVoiceAutoStudio'), 'auto_studio', ui.dubLiveVoiceAutoStudio || 'Otomatik Ses', ui.dubLiveVoiceAutoSub || 'Konuşana uygun', ui.dubLiveVoiceAutoStudioTip || ''],
                    [document.getElementById('fysDubLiveVoiceCharon'), 'charon', ui.dubLiveVoiceMale || 'Sabit Erkek', ui.dubLiveVoiceMaleSub || 'Tek erkek sesi', ui.dubLiveVoiceMale || ''],
                    [document.getElementById('fysDubLiveVoiceAoede'), 'aoede', ui.dubLiveVoiceFemale || 'Sabit Kadın', ui.dubLiveVoiceFemaleSub || 'Tek kadın sesi', ui.dubLiveVoiceFemale || '']
                ];
                const activeLiveModel = normalizeDubLiveModel(settings.dubLiveModel);
                for (const [lvBtn, lvKey, lvText, lvSub, lvTip] of liveVoicePairs) {
                    if (!lvBtn) continue;
                    const lvActive = activeLiveVoiceMode === lvKey;
                    const tSpan = lvBtn.querySelector('.fys-choice-title');
                    const sSpan = lvBtn.querySelector('.fys-choice-sub');
                    if (tSpan) tSpan.textContent = lvText;
                    else lvBtn.textContent = lvText;
                    if (sSpan) sSpan.textContent = lvSub;
                    if (lvTip) lvBtn.title = lvTip;
                    lvBtn.classList.toggle('active', lvActive);
                    lvBtn.setAttribute('aria-pressed', String(lvActive));
                }
                const liveOptsWrapEl = document.getElementById('fysDubLiveOptionsWrap');
                if (liveOptsWrapEl) {
                    liveOptsWrapEl.style.display = isLiveTransOn ? 'flex' : 'none';
                }
                for (const gId of ['fysDubLiveScriptGroup', 'fysDubLiveSpeakerGroup', 'fysDubLiveVoiceGroup']) {
                    const gEl = document.getElementById(gId);
                    if (gEl) gEl.style.display = isLiveTransOn ? 'flex' : 'none';
                }
                const liveScriptBarEl = document.getElementById('fysDubLiveScriptBar');
                const activeLiveScriptMode = normalizeDubLiveScriptMode(settings.dubLiveScriptMode);
                if (liveScriptBarEl) {
                    liveScriptBarEl.style.display = isLiveTransOn ? 'grid' : 'none';
                }
                const liveScriptPairs = [
                    [document.getElementById('fysDubLiveScriptGuided'), 'guided', ui.dubLiveScriptGuided || 'Ses + Altyazı', ui.dubLiveScriptGuidedSub || 'Duygu & tonu korur', ui.dubLiveScriptGuidedTip || ''],
                    [document.getElementById('fysDubLiveScriptTextOnly'), 'text_only', ui.dubLiveScriptTextOnly || 'Yalnızca Metin', ui.dubLiveScriptTextOnlySub || 'Daha hızlı okur', ui.dubLiveScriptTextOnlyTip || '']
                ];
                for (const [lsBtn, lsKey, lsText, lsSub, lsTip] of liveScriptPairs) {
                    if (!lsBtn) continue;
                    const lsActive = activeLiveScriptMode === lsKey;
                    const tSpan = lsBtn.querySelector('.fys-choice-title');
                    const sSpan = lsBtn.querySelector('.fys-choice-sub');
                    if (tSpan) tSpan.textContent = lsText;
                    else lsBtn.textContent = lsText;
                    if (sSpan) sSpan.textContent = lsSub;
                    if (lsTip) lsBtn.title = lsTip;
                    lsBtn.classList.toggle('active', lsActive);
                    lsBtn.setAttribute('aria-pressed', String(lsActive));
                }
                const liveSpeakerBarEl = document.getElementById('fysDubLiveSpeakerBar');
                const activeLiveSpeakerCount = getEffectiveDubSpeakerCount();
                if (liveSpeakerBarEl) {
                    liveSpeakerBarEl.style.display = isLiveTransOn ? 'grid' : 'none';
                }
                const liveSpeakerPairs = [
                    [document.getElementById('fysDubLiveSpeakerSingle'), 'single', ui.dubLiveSpeakerSingle || 'Tek Konuşmacı', ui.dubLiveSpeakerSingleSub || 'Tek sabit ses', ui.dubLiveSpeakerSingleTip || ''],
                    [document.getElementById('fysDubLiveSpeakerMulti'), 'multi', ui.dubLiveSpeakerMulti || 'Çoklu Konuşmacı', ui.dubLiveSpeakerMultiSub || 'Kişiye özel ayrı ses', ui.dubLiveSpeakerMultiTip || '']
                ];
                for (const [lspBtn, lspKey, lspText, lspSub, lspTip] of liveSpeakerPairs) {
                    if (!lspBtn) continue;
                    const lspActive = activeLiveSpeakerCount === lspKey;
                    const tSpan = lspBtn.querySelector('.fys-choice-title');
                    const sSpan = lspBtn.querySelector('.fys-choice-sub');
                    if (tSpan) tSpan.textContent = lspText;
                    else lspBtn.textContent = lspText;
                    if (sSpan) sSpan.textContent = lspSub;
                    if (lspTip) lspBtn.title = lspTip;
                    lspBtn.classList.toggle('active', lspActive);
                    lspBtn.setAttribute('aria-pressed', String(lspActive));
                }
                const activeSingleVoice = getEffectiveDubSingleVoice();
                const showSingleVoicePicker = Boolean(isLiveTransOn && activeLiveSpeakerCount === 'single');
                const singleVoiceGroupEl = document.getElementById('fysDubLiveSingleVoiceGroup');
                if (singleVoiceGroupEl) {
                    singleVoiceGroupEl.style.display = showSingleVoicePicker ? 'flex' : 'none';
                }
                const singleVoiceLabelEl = document.getElementById('fysDubLiveSingleVoiceLabel');
                if (singleVoiceLabelEl && ui.dubLiveSingleVoiceTitle) {
                    singleVoiceLabelEl.textContent = ui.dubLiveSingleVoiceTitle;
                }
                const singleVoiceBadgeEl = document.getElementById('fysDubLiveSingleVoiceBadge');
                if (singleVoiceBadgeEl) {
                    singleVoiceBadgeEl.textContent = activeSingleVoice || (ui.dubModeAuto || 'Otomatik');
                }
                const liveVoiceGroupEl = document.getElementById('fysDubLiveVoiceGroup');
                if (liveVoiceGroupEl && showSingleVoicePicker && activeSingleVoice) {
                    liveVoiceGroupEl.style.display = 'none';
                }
                if (showSingleVoicePicker && isDubOpen) {
                    const fPairs = [
                        ['fysDubSvFilterAll', 'all'],
                        ['fysDubSvFilterMale', 'male'],
                        ['fysDubSvFilterFemale', 'female']
                    ];
                    for (const [fId, fKey] of fPairs) {
                        const fb = document.getElementById(fId);
                        if (fb) fb.classList.toggle('active', liveSingleVoiceFilter === fKey);
                    }
                    const svStatusEl = document.getElementById('fysDubSvStatus');
                    if (svStatusEl) {
                        if (livePreviewVoiceId && livePreviewState === 'loading') {
                            svStatusEl.style.display = 'flex';
                            svStatusEl.className = 'fys-dub-sv-status is-loading';
                            svStatusEl.textContent = `⏳ ${livePreviewVoiceId} örnek sesi hazırlanıyor, lütfen bekleyiniz...`;
                        } else {
                            svStatusEl.style.display = 'none';
                            svStatusEl.textContent = '';
                        }
                    }
                    renderDubLiveSingleVoiceList();
                }
                const sensitiveSpeechBtnEl = document.getElementById('fysDubSensitiveSpeechToggle');
                const sensitiveSpeechLabelEl = document.getElementById('fysDubSensitiveSpeechLabel');
                const sensitiveSpeechHintEl = document.getElementById('fysDubSensitiveSpeechHint');
                const isSensitiveSpeechOn = isDubSensitiveSpeechEffectivelyEnabled();
                if (sensitiveSpeechBtnEl) {
                    sensitiveSpeechBtnEl.style.display = isLiveTransOn ? 'flex' : 'none';
                    sensitiveSpeechBtnEl.classList.toggle('active', isSensitiveSpeechOn);
                    sensitiveSpeechBtnEl.setAttribute('aria-checked', String(isSensitiveSpeechOn));
                }
                if (sensitiveSpeechLabelEl) {
                    sensitiveSpeechLabelEl.textContent = ui.dubSensitiveSpeechTitle || 'Kısık / Arka Plan Sesleri Algıla';
                }
                if (sensitiveSpeechHintEl) {
                    sensitiveSpeechHintEl.textContent = isSensitiveSpeechOn
                        ? (ui.dubSensitiveSpeechHintOn || 'Aktif · Kısık ve arka plan konuşmaları da çevrilir')
                        : (ui.dubSensitiveSpeechHintOff || 'Hafif konuşmaları yükseltir · Gürültü artabilir');
                }

                // Update 3 main category accordions + standalone volume header
                const accAiCardEl = document.getElementById('fysDubAccAiCard');
                const accAiBtnEl = document.getElementById('fysDubAccAiBtn');
                const accAiBodyEl = document.getElementById('fysDubAccAiBody');
                const accAiTitleEl = document.getElementById('fysDubAccAiTitle');
                const accAiDescEl = document.getElementById('fysDubAccAiDesc');
                const accAiBadgeEl = document.getElementById('fysDubAccAiBadge');
                if (accAiTitleEl) accAiTitleEl.textContent = ui.dubAccAiTitle || 'YAPAY ZEKA DUBLAJ';
                if (accAiDescEl) accAiDescEl.textContent = ui.dubAccAiDesc || 'Gemini ile ilgili ayarlar';
                if (accAiBadgeEl) {
                    accAiBadgeEl.textContent = isLiveTransOn ? getDubLiveModelLabel(activeLiveModel) : (ui.dubStatusOff || 'Kapalı');
                    accAiBadgeEl.classList.toggle('is-active', isLiveTransOn);
                }
                if (accAiCardEl) {
                    accAiCardEl.classList.toggle('open', dubAccAiOpen);
                    accAiCardEl.classList.toggle('has-active', isLiveTransOn);
                }
                if (accAiBtnEl) accAiBtnEl.setAttribute('aria-expanded', String(dubAccAiOpen));
                if (accAiBodyEl) accAiBodyEl.hidden = !dubAccAiOpen;

                const accLocalCardEl = document.getElementById('fysDubAccLocalCard');
                const accLocalBtnEl = document.getElementById('fysDubAccLocalBtn');
                const accLocalBodyEl = document.getElementById('fysDubAccLocalBody');
                const accLocalTitleEl = document.getElementById('fysDubAccLocalTitle');
                const accLocalDescEl = document.getElementById('fysDubAccLocalDesc');
                const accLocalBadgeEl = document.getElementById('fysDubAccLocalBadge');
                const localStandbyHintEl = document.getElementById('fysDubLocalStandbyHint');
                if (accLocalTitleEl) accLocalTitleEl.textContent = ui.dubAccLocalTitle || 'CİHAZ İÇİ DUBLAJ';
                if (accLocalDescEl) accLocalDescEl.textContent = ui.dubAccLocalDesc || 'API gerekmeden yerel seslendirme';
                if (accLocalBadgeEl) {
                    const genderTag = genderMode === 'male' ? (ui.dubModeMaleShort || 'Erkek') : (genderMode === 'female' ? (ui.dubModeFemaleShort || 'Kadın') : (ui.dubModeAutoShort || 'Oto'));
                    accLocalBadgeEl.textContent = isLiveTransOn
                        ? (ui.dubBadgeStandby || 'Beklemede')
                        : (isAutoVoice ? `${ui.dubAutoVoiceShort || 'Oto'} · ${genderTag}` : curVoiceMeta.name);
                    accLocalBadgeEl.classList.toggle('is-active', !isLiveTransOn);
                }
                if (localStandbyHintEl) {
                    localStandbyHintEl.hidden = !isLiveTransOn;
                    if (ui.dubLocalStandbyHint) localStandbyHintEl.textContent = ui.dubLocalStandbyHint;
                }
                if (accLocalCardEl) {
                    accLocalCardEl.hidden = !supportsLocalTts;
                    accLocalCardEl.style.display = supportsLocalTts ? 'flex' : 'none';
                    accLocalCardEl.classList.toggle('open', dubAccLocalOpen);
                    accLocalCardEl.classList.toggle('has-active', !isLiveTransOn);
                }
                if (accLocalBtnEl) accLocalBtnEl.setAttribute('aria-expanded', String(dubAccLocalOpen));
                if (accLocalBodyEl) accLocalBodyEl.hidden = !dubAccLocalOpen;

                const accGenCardEl = document.getElementById('fysDubAccGenCard');
                const accGenBtnEl = document.getElementById('fysDubAccGenBtn');
                const accGenBodyEl = document.getElementById('fysDubAccGenBody');
                const accGenTitleEl = document.getElementById('fysDubAccGenTitle');
                const accGenDescEl = document.getElementById('fysDubAccGenDesc');
                const accGenBadgeEl = document.getElementById('fysDubAccGenBadge');
                if (accGenTitleEl) accGenTitleEl.textContent = ui.dubAccGenTitle || 'GENEL SEÇENEKLER';
                if (accGenDescEl) {
                    accGenDescEl.textContent = supportsLocalTts
                        ? (ui.dubAccGenDesc || 'Altyazı gizleme ve AI vokal silme')
                        : (ui.dubAccGenDescAiOnly || 'Dublaj aktifken altyazıyı gizle');
                }
                const activeGenCount = (isHideSubsOn ? 1 : 0) + (isVocalRemovalOn ? 1 : 0);
                if (accGenBadgeEl) {
                    accGenBadgeEl.textContent = isVocalRemovalOn
                        ? (isHideSubsOn ? (ui.dubBadgeVocalHide || 'Konuşma Sil + Gizle') : (ui.dubBadgeVocal || 'Konuşma Sil'))
                        : (isHideSubsOn ? (ui.dubBadgeSubsHidden || 'Altyazı Gizli') : (ui.dubBadgeStandard || 'Standart'));
                    accGenBadgeEl.classList.toggle('is-active', activeGenCount > 0);
                }
                if (accGenCardEl) {
                    accGenCardEl.classList.toggle('open', dubAccGeneralOpen);
                    accGenCardEl.classList.toggle('has-active', activeGenCount > 0);
                }
                if (accGenBtnEl) accGenBtnEl.setAttribute('aria-expanded', String(dubAccGeneralOpen));
                if (accGenBodyEl) accGenBodyEl.hidden = !dubAccGeneralOpen;

                const slidersTitleEl = document.getElementById('fysDubSlidersTitle');
                if (slidersTitleEl) slidersTitleEl.textContent = ui.dubSlidersTitle || 'SES SEVİYELERİ';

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
                    const mActive = (isAutoVoice || isLiveTransOn) && genderMode === mKey;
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
                if (dubVolSlider) {
                    dubVolSlider.setAttribute('aria-label', ui.dubVolumeShort || ui.dubVolumeLabel || 'Dubbing Volume');
                    if (Number(dubVolSlider.value) !== curDubVol) dubVolSlider.value = String(curDubVol);
                }
                const dubDuckBox = document.getElementById('fysDubDuckBox');
                const dubDuckLabel = document.getElementById('fysDubDuckLabel');
                const dubDuckVal = document.getElementById('fysDubDuckVal');
                const dubDuckSlider = document.getElementById('fysDubDuckSlider');
                const curDuck = normalizeDuckLevel(settings.dubDuckLevel);
                if (dubDuckLabel) dubDuckLabel.textContent = ui.dubDuckLevelLabel || 'Original Video Audio';
                if (dubDuckBox) {
                    dubDuckBox.classList.toggle('is-overridden', isVocalRemovalOn);
                    dubDuckBox.title = isVocalRemovalOn
                        ? 'Orijinal Konuşmayı Temizle açıkken video sesi normal seviyededir; kısma ayarı yukarıdaki kaydırıcıdan yapılır.'
                        : '';
                }
                if (dubDuckVal) dubDuckVal.textContent = isVocalRemovalOn ? 'Normal' : `${curDuck}%`;
                if (dubDuckSlider) {
                    dubDuckSlider.disabled = isVocalRemovalOn;
                    dubDuckSlider.setAttribute('aria-label', ui.dubDuckLevelLabel || 'Original Video Audio');
                    if (Number(dubDuckSlider.value) !== curDuck) dubDuckSlider.value = String(curDuck);
                }
                const dubFavResetEl = document.getElementById('fysDubFavResetBtn');
                if (dubFavResetEl) {
                    dubFavResetEl.title = ui.dubFavResetTip || ui.dubPriorityReset || 'Reset';
                    dubFavResetEl.setAttribute('aria-label', ui.dubFavResetTip || ui.dubPriorityReset || 'Reset');
                }
            }
        }

        const chCardWrap = document.getElementById('fysCatChannelCard');
        const chRuleSection = document.getElementById('fysChannelRuleSection');
        const chRuleLabel = document.getElementById('fysChannelRuleLabel');
        const chCustomBadge = document.getElementById('fysChannelCustomBadge');
        const chMeta = getChannelMeta();
        const chProf = getCurrentChannelProfile();
        const chCustomized = Boolean(chMeta.key && isChannelProfileCustomized(chProf));
        if (chCardWrap) {
            chCardWrap.style.display = chMeta.key ? 'flex' : 'none';
        }
        if (chRuleSection) {
            chRuleSection.style.display = chMeta.key ? 'flex' : 'none';
        }
        if (chRuleLabel) {
            const cleanChName = chMeta.name ? chMeta.name.trim() : '';
            chRuleLabel.textContent = cleanChName ? `${cleanChName} · Ayarlar` : 'Kanal Ayarları';
        }
        syncChannelAvatarSlot(document.getElementById('fysChannelOpenIcon'), chMeta.avatarUrl, chMeta.name);
        syncChannelAvatarSlot(document.getElementById('fysChannelHeaderIcon'), chMeta.avatarUrl, chMeta.name);
        if (chCustomBadge) {
            chCustomBadge.hidden = !chCustomized;
        }
        if (!chMeta.key && channelViewOpen) {
            channelViewOpen = false;
        }

        const mainHeaderEl = document.getElementById('fysCardMainHeader');
        const chHeaderEl = document.getElementById('fysCardChannelHeader');
        const mainBodyEl = document.getElementById('fysCardMainBody');
        const chViewEl = document.getElementById('fysChannelView');
        if (mainHeaderEl) mainHeaderEl.hidden = channelViewOpen;
        if (chHeaderEl) chHeaderEl.hidden = !channelViewOpen;
        if (mainBodyEl) mainBodyEl.hidden = channelViewOpen;
        if (chViewEl) chViewEl.hidden = !channelViewOpen;

        if (channelViewOpen && chMeta.key) {
            const chNameEl = document.getElementById('fysChannelViewName');
            if (chNameEl) chNameEl.textContent = chMeta.name || chMeta.key;
            const setActiveBtn = (id, isActive) => {
                const b = document.getElementById(id);
                if (!b) return;
                b.classList.toggle('active', Boolean(isActive));
                b.setAttribute('aria-pressed', String(Boolean(isActive)));
            };
            setActiveBtn('fysChSpkDefault', chProf.speakerCount === 'default');
            setActiveBtn('fysChSpkSingle', chProf.speakerCount === 'single');
            setActiveBtn('fysChSpkMulti', chProf.speakerCount === 'multi');

            const chVoiceWrapEl = document.getElementById('fysChVoiceWrap');
            if (chVoiceWrapEl) {
                const showVoicePicker = chProf.speakerCount === 'single';
                chVoiceWrapEl.hidden = !showVoicePicker;
                if (showVoicePicker) {
                    const chVoiceBadgeEl = document.getElementById('fysChVoiceBadge');
                    if (chVoiceBadgeEl) chVoiceBadgeEl.textContent = chProf.singleVoice || 'Otomatik';
                    setActiveBtn('fysChVoiceFilterAll', channelVoiceFilter === 'all');
                    setActiveBtn('fysChVoiceFilterMale', channelVoiceFilter === 'male');
                    setActiveBtn('fysChVoiceFilterFemale', channelVoiceFilter === 'female');
                    renderChannelVoiceList();
                }
            }

            setActiveBtn('fysChRuleDefault', chProf.rule === 'default');
            setActiveBtn('fysChRuleAutoDub', chProf.rule === 'auto-dub');
            setActiveBtn('fysChRuleAutoDual', chProf.rule === 'auto-dual');
            setActiveBtn('fysChRuleDisable', chProf.rule === 'disable');

            setActiveBtn('fysChAiDefault', chProf.aiTranslate === 'default');
            setActiveBtn('fysChAiOn', chProf.aiTranslate === 'on');
            setActiveBtn('fysChAiOff', chProf.aiTranslate === 'off');

            setActiveBtn('fysChHideSubsDefault', chProf.hideSubs === 'default');
            setActiveBtn('fysChHideSubsOn', chProf.hideSubs === 'on');
            setActiveBtn('fysChHideSubsOff', chProf.hideSubs === 'off');

            setActiveBtn('fysChSensDefault', chProf.sensitiveSpeech === 'default');
            setActiveBtn('fysChSensOn', chProf.sensitiveSpeech === 'on');
            setActiveBtn('fysChSensOff', chProf.sensitiveSpeech === 'off');

            const chResetEl = document.getElementById('fysChResetBtn');
            if (chResetEl) {
                chResetEl.disabled = !chCustomized;
            }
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
            const trOpen = Boolean(transcriptPanel && transcriptPanel.isOpen());
            if (transcriptLabel) transcriptLabel.textContent = ui.btnTranscript || 'Transcript';
            transcriptBtn.style.display = hasSubs ? 'inline-flex' : 'none';
            transcriptBtn.classList.toggle('is-open', trOpen);
            transcriptBtn.setAttribute('aria-pressed', String(trOpen));
            transcriptBtn.title = ui.tipTranscript || ui.btnTranscript || 'Transcript';
        }
        if (exportBtn) {
            if (exportLabel) exportLabel.textContent = ui.btnExportSrt;
            exportBtn.style.display = hasSubs ? 'inline-flex' : 'none';
            exportBtn.title = ui.tipExportSrt || ui.btnExportSrt;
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
        const useLiveCues = Boolean(settings.dubLiveTranslate && isVoiceDubEffectivelyEnabled() && liveMergedSubtitleCues.length > 0);
        const panelCues = useLiveCues ? liveMergedSubtitleCues : activeCues;
        const sec = useLiveCues
            ? (settings.dualEnabled ? liveMergedSubtitleCues.map((c) => c.secondaryText || '') : [])
            : ((settings.dualEnabled && hasDualTracks && dualSecondaryTexts.length === activeCues.length) ? dualSecondaryTexts : []);
        transcriptPanel.toggle({
            cues: panelCues,
            secondaryTexts: sec,
            labels: {
                title: ui.transcriptTitle || 'Transcript',
                searchPlaceholder: ui.transcriptSearch || 'Search transcript...',
                empty: ui.transcriptEmpty || 'No subtitles loaded yet.',
                noMatch: ui.transcriptNoMatch || 'No matching lines.',
                autoScroll: ui.transcriptAutoScroll || 'Auto-scroll',
                autoScrollShort: ui.transcriptAutoScrollShort || 'Follow',
                close: ui.langCloseBtn || 'Close'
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

    function resetDubbingForTargetLangChange() {
        if (!supportsVoiceDubbing) return;
        const vid = document.querySelector('video');
        stopVoiceDubbing(vid, { abortPrefetches: true, clearCache: true });
        resetLiveTranslateState(true);
        sendDubMessage({ type: 'DUB_LIVE_STOP', clearCache: true, abortPrefetches: true });
    }

    function setTargetLangFromPlayer(nextCode) {
        const cleanCode = String(nextCode || '').trim();
        if (!cleanCode) return;
        const prevLang = settings.targetLang;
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
        if (prevLang !== settings.targetLang) {
            resetDubbingForTargetLangChange();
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
            openQuickApiKeyModal({
                onSaved: () => {
                    handleAiSettingChanged();
                    updateUI();
                }
            });
            return;
        }
        const nextVal = !isAiTranslateEffectivelyEnabled();
        channelRuleUserTouched.ai = true;
        saveSettings({ aiTranslateEnabled: nextVal });
        handleAiSettingChanged();
    }

    function handleInPlayerAiModelSelect(rawModel) {
        if (isAutoLanguageCode(settings.targetLang)) return;
        const hasKey = Boolean(settings.geminiApiKey && settings.geminiApiKey.trim());
        if (!hasKey) return;
        const nextModel = normalizeGeminiModelId(rawModel);
        if (normalizeGeminiModelId(settings.geminiModel) === nextModel) return;
        saveSettings({ geminiModel: nextModel });
        handleAiSettingChanged();
    }

    function handleAiSettingChanged() {
        activeAiRunToken++;
        clearActiveLongVideoAiSession();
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
    async function downloadAiAnalysisReport() {
        const vid = getCurrentVideoId() || 'youtube';
        if (vid !== 'youtube' && (!cachedPlayerResponseMeta || cachedPlayerResponseMeta.videoId !== vid)) {
            await resolvePlayerResponseMetaAsync(vid).catch(() => null);
        }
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

        const apiKeyCounts = {};
        for (let i = 0; i < apiRequestLog.length; i += 1) {
            const m = /key=(\.\.\.[^\s]+)/.exec(apiRequestLog[i]);
            if (m) apiKeyCounts[m[1]] = (apiKeyCounts[m[1]] || 0) + 1;
        }
        const apiKeySummary = Object.entries(apiKeyCounts).map(([k, v]) => `${k}=${v}`).join(', ') || 'yok';
        const dualLangEff = normalizeDualLang(settings.dualLang, getEffectivePrimaryLang());
        const liveSpeakerCountNow = getEffectiveDubSpeakerCount();
        const liveModelNow = normalizeDubLiveModel(settings.dubLiveModel);
        const liveScriptNow = normalizeDubLiveScriptMode(settings.dubLiveScriptMode);
        const liveVoiceNow = normalizeDubLiveVoiceMode(settings.dubLiveVoiceMode);
        const aiTagVoicePairs = [];
        liveAiTagVoiceMap.forEach((vName, kTag) => {
            aiTagVoicePairs.push(`${kTag}->${vName}`);
        });
        const liveDirectorClusters = (liveSpeakerDirector && Array.isArray(liveSpeakerDirector.speakers))
            ? liveSpeakerDirector.speakers.map((sp) => `S${sp.uid}:${sp.gender}(${sp.studioVoiceName || '?'},turns=${sp.turnCount})`).join(', ')
            : '';
        const subtitleSrcKind = `orj=${lastSourceLang || '-'} (ses=${lastVideoAudioLang || '-'})`;
        const trSourceMethod = activeUsingAi
            ? `Gemini AI (${normalizeGeminiModelId(settings.geminiModel)})`
            : (lastIsTranslated ? 'YouTube Oto-Ceviri (tlang=)' : 'Videonun Kendi Dili');
        const dualMismatchSamples = [];
        if (settings.dualEnabled && hasDualTracks && dualCues.length > 0) {
            const checkMax = Math.min(dualCues.length, dualSecondaryTexts.length);
            for (let di = 0; di < checkMax; di += 1) {
                const dc = dualCues[di];
                const ds = dualSecondaryTexts[di] || '';
                if (!dc || !ds) continue;
                const dDur = Math.max(0.1, dc.end - dc.start);
                if (dc.text && ds && Math.max(dc.text.length, ds.length) / Math.max(1, Math.min(dc.text.length, ds.length)) > 3.8 && dDur > 1.5) {
                    dualMismatchSamples.push(`dual#${di + 1} [${fmtTs(dc.start)}-${fmtTs(dc.end)}] oranı dengesiz: P="${dc.text.slice(0, 48)}" | S="${ds.slice(0, 48)}"`);
                    if (dualMismatchSamples.length >= 12) break;
                }
            }
        }

        const lines = [
            '======================================================================',
            'FIX YOUTUBE SUBTITLES — TAM TESHIS & ANALIZ RAPORU (analiz.txt)',
            '======================================================================',
            `Tarih         : ${new Date().toISOString()}`,
            `Video ID      : ${vid}`,
            `Baslik        : ${title}`,
            `Kanal         : ${chMeta.name || '-'} (${chMeta.key || '-'})`,
            `Aciklama Ozeti: ${desc || '(yok)'}`,
            `Altyazi Kaynak: ${subtitleSrcKind} -> hedef=${getEffectivePrimaryLang()} | Ceviri Yontemi: ${trSourceMethod}`,
            `Cift Dil      : ${settings.dualEnabled ? `ACIK (${getEffectivePrimaryLang()}+${dualLangEff}, hasDual=${hasDualTracks}, dualCues=${dualCues.length}, sec=${dualSecondaryTexts.length})` : 'KAPALI'}`,
            `Canli Dublaj  : ${settings.dubLiveTranslate ? 'ACIK' : 'KAPALI'} | Model=${liveModelNow} | Betik=${liveScriptNow} | Ses=${liveVoiceNow} | KonusmaciMod=${liveSpeakerCountNow} | Cinsiyet=${normalizeDubGenderMode(settings.dubGenderMode)}`,
            `Live Segment  : effectiveCues=${(liveEffectiveCues && liveEffectiveCues.length) || activeCues.length} | liveSegments=${liveSegments.length} | kilitliTekSes=${liveSingleLockedVoice || 'yok'}`,
            `AI Ceviri     : ${activeUsingAi ? `AKTIF (${normalizeGeminiModelId(settings.geminiModel)})` : 'KAPALI (YouTube cevirisi)'}`,
            `AI Kadro      : ${activeSpeakerRoster || '(belirtilmedi)'}`,
            `AI Etiketleri : ${tagged}/${activeCues.length} etiketli (${tagSummary}) | belirsiz=${Math.max(0, activeCues.length - tagged)}`,
            `AI->StudyoMap : ${aiTagVoicePairs.join(', ') || 'yok'}`,
            `Live KumeMap  : ${liveDirectorClusters || 'henuz yok'}`,
            `Akustik Harita: ${mapSummary}`,
            `API Istekleri : ${apiRequestLog.length} istek | Anahtar ozeti: ${apiKeySummary}`,
            '',
            ...(dualMismatchSamples.length > 0
                ? [
                    '----------------------------------------------------------------------',
                    'CIFT DIL HIZALAMA UYARILARI',
                    '----------------------------------------------------------------------',
                    ...dualMismatchSamples,
                    ''
                ]
                : []),
            ...(liveChronoLog.length > 0
                ? [
                    '----------------------------------------------------------------------',
                    `KRONOLOJIK CANLI SUREC LOGU (${liveChronoLog.length} kayit — %100 eksiksiz, milisaniye hassasiyetli)`,
                    '----------------------------------------------------------------------',
                    ...liveChronoLog,
                    ''
                ]
                : []),
            ...(liveDubTrace.length > 0
                ? [
                    '----------------------------------------------------------------------',
                    `CANLI DUBLAJ PERFORMANS & SENKRON LOGU (${liveDubTrace.length} kayit)`,
                    '----------------------------------------------------------------------',
                    ...liveDubTrace,
                    ''
                ]
                : []),
            ...(apiRequestLog.length > 0
                ? [
                    '----------------------------------------------------------------------',
                    'API ISTEKLERI (SON 8 HANE)',
                    '----------------------------------------------------------------------',
                    ...apiRequestLog,
                    ''
                ]
                : []),
            '----------------------------------------------------------------------',
            'SATIR SATIR DOKUM (BASTAN SONA)',
            '----------------------------------------------------------------------'
        ];

        const findLiveVoiceForTime = (startSec, endSec) => {
            if (!Array.isArray(liveSegments) || liveSegments.length === 0) return '';
            const mid = (startSec + endSec) * 0.5;
            for (let si = 0; si < liveSegments.length; si += 1) {
                const ls = liveSegments[si];
                if (!ls) continue;
                if (mid >= ls.start - 0.12 && mid <= ls.end + 0.12) {
                    const v = ls.resolvedVoiceName || (liveSpeakerDirector && ls.speakerUid ? (liveSpeakerDirector.getAssignmentForSpeaker(ls.speakerUid) || {}).studioVoiceName : '');
                    if (v) return ls.speakerUid ? `canli:${v}(S${ls.speakerUid})` : `canli:${v}`;
                }
            }
            return '';
        };
        for (let i = 0; i < activeCues.length; i++) {
            const c = activeCues[i];
            const srcCue = (lastAiSourceCues && lastAiSourceCues[i]) ? lastAiSourceCues[i] : null;
            const num = String(i + 1).padStart(3, '0');
            const ts = `${fmtTs(c.start)}-${fmtTs(c.end)}`;
            const snapStr = (Number.isFinite(c.origStart) && Number.isFinite(c.origEnd))
                ? ` [SNAP: ${c.origStart.toFixed(2)}-${c.origEnd.toFixed(2)}->${c.start.toFixed(2)}-${c.end.toFixed(2)}]`
                : '';
            const rawTag = c.aiSpeakerTag || 'belirsiz';
            const aiTag = c.acousticCorrectedFrom ? `${c.acousticCorrectedFrom}->${rawTag}(ses)` : rawTag;
            const mappedStudio = rawTag && liveAiTagVoiceMap.get(rawTag) ? liveAiTagVoiceMap.get(rawTag) : '';
            const asg = findVoiceForTime(c.start, c.end);
            const liveVoiceInfo = (!asg && rawTag === 'belirsiz') ? findLiveVoiceForTime(c.start, c.end) : '';
            const voiceStr = rawTag === 'SKIP'
                ? 'atlandi (arka plan spiker)'
                : (asg
                    ? `${asg.voiceId}(${asg.gender[0]}, ${asg.source}, sim=${Number(asg.sim || 0).toFixed(2)})`
                    : (mappedStudio ? `studyo:${mappedStudio}` : (liveVoiceInfo || 'henuz-oynatilmadi')));
            const trText = String(c.text || '').replace(/\s+/g, ' ').trim();
            const srcText = srcCue ? String(srcCue.text || '').replace(/\s+/g, ' ').trim() : '';
            const dualSec = (settings.dualEnabled && dualSecondaryTexts && dualSecondaryTexts[i]) ? String(dualSecondaryTexts[i]).replace(/\s+/g, ' ').trim() : '';
            const ttsText = c.spokenText ? String(c.spokenText).replace(/\s+/g, ' ').trim() : '';
            lines.push(`#${num} [${ts}] (${(Math.max(0, c.end - c.start)).toFixed(2)}s)${snapStr} [AI: ${aiTag}] [SES: ${voiceStr}]`);
            if (srcText && srcText !== trText) {
                lines.push(`     ORJ : ${srcText}`);
            } else if (dualSec && dualSec !== trText) {
                lines.push(`     ORJ2: ${dualSec}`);
            }
            lines.push(`     CEV : ${trText}`);
            if (ttsText && ttsText !== trText) {
                lines.push(`     TTS : ${ttsText}`);
            }
        }

        if (settings.dualEnabled && hasDualTracks && dualCues.length > 0 && !activeUsingAi) {
            lines.push('');
            lines.push('----------------------------------------------------------------------');
            lines.push(`CIFT DIL ESLEME DOKUMU (dualCues=${dualCues.length}, ilk 120 veya degisenler)`);
            lines.push('----------------------------------------------------------------------');
            for (let di = 0; di < Math.min(dualCues.length, 300); di += 1) {
                const dc = dualCues[di];
                const ds = String((dualSecondaryTexts && dualSecondaryTexts[di]) || '').replace(/\s+/g, ' ').trim();
                const dt = String((dc && dc.text) || '').replace(/\s+/g, ' ').trim();
                lines.push(`D#${String(di + 1).padStart(3, '0')} [${fmtTs(dc.start)}-${fmtTs(dc.end)}] TR="${dt}" || SEC="${ds}"`);
            }
        }

        const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `analiz_${vid}.txt`;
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
            const asrTrack = tracks.find(t => t && t.kind === 'asr' && t.languageCode);
            const confirmedAudioLang = (origAudioTrack && origAudioTrack.id)
                ? String(origAudioTrack.id).split('.')[0]
                : (asrTrack && asrTrack.languageCode ? String(asrTrack.languageCode) : '');
            let chosen = null;

            if (origAudioTrack && origAudioTrack.id) {
                const audioLang = String(origAudioTrack.id).split('.')[0];
                const matchingAudioCap = audioCapTracks.find(a => a && a.audioTrackId === origAudioTrack.id);
                let defaultCandidate = null;
                if (matchingAudioCap && Number.isInteger(matchingAudioCap.defaultCaptionTrackIndex)) {
                    const candidate = tracks[matchingAudioCap.defaultCaptionTrackIndex];
                    if (candidate && (!audioLang || isSameLangCode(candidate.languageCode, audioLang))) {
                        defaultCandidate = candidate;
                    }
                }
                // Respect YouTube's primary default track when it is already a manual track
                // (avoids picking secondary commentary/SDH manual tracks over the primary one).
                if (defaultCandidate && !defaultCandidate.kind) {
                    chosen = defaultCandidate;
                }
                if (!chosen && audioLang) {
                    chosen = tracks.find(t => !t.kind && t.languageCode && isSameLangCode(t.languageCode, audioLang)) || null;
                }
                if (!chosen && defaultCandidate) {
                    chosen = defaultCandidate;
                }
                if (!chosen && audioLang) {
                    chosen = tracks.find(t => t.languageCode && isSameLangCode(t.languageCode, audioLang)) || null;
                }
            }

            // YouTube generates kind="asr" ONLY for the video's spoken audio language — check BEFORE defaultCaptionTrackIndex
            // because defaultCaptionTrackIndex follows viewer UI/IP locale (e.g. "tr" captions on English videos in Turkey).
            if (!chosen && asrTrack && asrTrack.languageCode) {
                chosen = tracks.find(t => !t.kind && t.languageCode && isSameLangCode(t.languageCode, asrTrack.languageCode))
                    || asrTrack;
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
                baseUrl: chosen.baseUrl ? String(chosen.baseUrl) : '',
                audioLanguageCode: confirmedAudioLang ? confirmedAudioLang.toLowerCase() : '',
                hasMultipleTracks: tracks.length > 1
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
        const origTrack = presence === 'present' ? extractOriginalTrackFromPlayerResponse(parsed) : null;
        return {
            videoId: parsedVid,
            presence,
            shortDescription,
            audioLang: origTrack && origTrack.audioLanguageCode ? origTrack.audioLanguageCode : '',
            hasMultipleCaptionTracks: Boolean(origTrack && origTrack.hasMultipleTracks),
            origTrack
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
     * Checks live MAIN-world playerResponse caption state first (SPA-accurate), then falls back
     * to embedded ytInitialPlayerResponse so videos with zero captionTracks fail fast.
     * Returns 'present' | 'absent' | 'unknown'.
     */
    function getPageCaptionPresence(videoId) {
        if (videoId && mainWorldCaptionPresenceByVideoId.has(videoId)) {
            return mainWorldCaptionPresenceByVideoId.get(videoId);
        }
        const meta = getPagePlayerMeta(videoId);
        return meta ? meta.presence : 'unknown';
    }

    function getNativeYouTubeCCButton() {
        return document.querySelector('#movie_player .ytp-subtitles-button') || document.querySelector('.ytp-subtitles-button');
    }

    function clickNativeYouTubeCCButton(ccBtn) {
        if (!ccBtn) return false;
        try {
            ccBtn.click();
            return true;
        } catch (_e) {
            return false;
        }
    }

    /**
     * Turns off YouTube's native CC immediately after we capture /api/timedtext, plus runs
     * two short follow-up checks in case YouTube updates aria-pressed asynchronously.
     * Stops immediately if a real user manually clicks native CC (e.isTrusted).
     */
    function closeNativeYouTubeCCAfterCapture(videoId, verifyAsyncClose) {
        clearPendingNativeCcCloseTimers();
        const closeStartedMs = Date.now();
        turnOffNativeYouTubeCC();

        const isStillPressed = () => {
            const btn = getNativeYouTubeCCButton();
            return Boolean(btn && btn.getAttribute('aria-pressed') === 'true');
        };

        if (!verifyAsyncClose && !isStillPressed()) {
            setNativeCcProbeHidden(false);
            return;
        }

        const scheduleSweep = (delayMs, isFinal) => {
            const tid = setTimeout(() => {
                nativeCcCloseTimers = nativeCcCloseTimers.filter((id) => id !== tid);
                if (lastUserManualNativeCcClickMs >= closeStartedMs) {
                    setNativeCcProbeHidden(false);
                    return;
                }
                if (videoId && getCurrentVideoId() !== videoId) {
                    setNativeCcProbeHidden(false);
                    return;
                }
                if (isStillPressed()) {
                    turnOffNativeYouTubeCC();
                    if (isFinal && isStillPressed()) {
                        postMainWorldCaptionNudge(videoId, 'turn_off');
                    }
                }
                if (isFinal || !isStillPressed()) {
                    setNativeCcProbeHidden(false);
                }
            }, delayMs);
            nativeCcCloseTimers.push(tid);
        };

        scheduleSweep(120, false);
        scheduleSweep(420, true);
    }

    async function pollForTimedTextOrAbort(videoId, timeoutMs, stopPredicate) {
        const earlyFound = getObservedOrPerformanceTimedTextUrl(videoId);
        if (earlyFound) return { status: 'found', url: earlyFound };

        const deadline = Date.now() + Math.max(0, timeoutMs);
        let resolvedFromWaiter = '';
        let waiterWake = null;
        const onInstantTimedText = (url) => {
            resolvedFromWaiter = url;
            if (waiterWake) {
                const fn = waiterWake;
                waiterWake = null;
                fn();
            }
        };

        if (videoId) {
            let set = timedTextWaitersByVideoId.get(videoId);
            if (!set) {
                set = new Set();
                timedTextWaitersByVideoId.set(videoId, set);
            }
            set.add(onInstantTimedText);
        }

        try {
            while (Date.now() < deadline) {
                const waitSlice = Math.min(55, Math.max(12, deadline - Date.now()));
                await new Promise((resolve) => {
                    let done = false;
                    const finish = () => {
                        if (done) return;
                        done = true;
                        clearTimeout(tid);
                        if (waiterWake === finish) waiterWake = null;
                        resolve();
                    };
                    const tid = setTimeout(finish, waitSlice);
                    waiterWake = finish;
                    if (resolvedFromWaiter) finish();
                });
                if (isYouTubeAdPlaying()) return { status: 'abort', error: 'ad_playing' };
                if (videoId && getCurrentVideoId() !== videoId) return { status: 'abort', error: 'navigated' };
                const foundUrl = resolvedFromWaiter || getObservedOrPerformanceTimedTextUrl(videoId);
                if (foundUrl) return { status: 'found', url: foundUrl };
                if (stopPredicate && stopPredicate()) return { status: 'matched' };
            }
            const finalUrl = resolvedFromWaiter || getObservedOrPerformanceTimedTextUrl(videoId);
            if (finalUrl) return { status: 'found', url: finalUrl };
            return { status: 'timeout' };
        } finally {
            if (videoId) {
                const set = timedTextWaitersByVideoId.get(videoId);
                if (set) {
                    set.delete(onInstantTimedText);
                    if (set.size === 0) timedTextWaitersByVideoId.delete(videoId);
                }
            }
        }
    }

    /**
     * Captures YouTube's authenticated /api/timedtext URL (including PO-token query params)
     * by waking YouTube's captions module, directly triggering YouTube's native CC button,
     * receiving the URL immediately via MAIN-world XHR/fetch tap + PerformanceObserver,
     * and automatically closing YouTube's native CC button right after capture.
     */
    async function captureTimedTextUrl(videoId, forceCapture, onWarmupWaiting) {
        if (isYouTubeAdPlaying()) return { error: 'ad_playing' };
        if (!forceCapture && lastTimedTextUrl && lastTimedTextVideoId === videoId) {
            closeNativeYouTubeCCAfterCapture(videoId, false);
            return lastTimedTextUrl;
        }
        if (!forceCapture) {
            const earlyReady = getObservedOrPerformanceTimedTextUrl(videoId);
            if (earlyReady) {
                closeNativeYouTubeCCAfterCapture(videoId, false);
                return saveCapturedTimedTextUrl(videoId, earlyReady);
            }
        }

        // Wake YouTube's lazy captions module and fetch live SPA-accurate playerResponse caption presence
        postMainWorldCaptionNudge(videoId, 'prepare');

        const startMs = Date.now();
        const elapsedSinceActivation = startMs - lastVideoActivatedAt;
        const warmupLeft = Math.max(0, PLAYER_CAPTION_WARMUP_MS - elapsedSinceActivation);
        const getCurrentCaptionState = () => getPageCaptionPresence(videoId);
        const initialCaptionState = getCurrentCaptionState();
        // Always keep a minimum active click/hydration budget (3.2s) even after >8.5s on SPA pages,
        // while still failing fast in 0ms when captions are confirmed 'absent' + button unavailable.
        const warmupWindowMs = initialCaptionState === 'present'
            ? Math.max(PLAYER_CAPTION_WARMUP_MS, warmupLeft)
            : Math.max(warmupLeft, 3200);
        const warmupDeadline = startMs + warmupWindowMs;
        const listenDeadline = Math.max(warmupDeadline, startMs + 5000);

        const cachedResourceUrl = getObservedOrPerformanceTimedTextUrl(videoId);
        if (forceCapture) {
            if (videoId) observedTimedTextByVideoId.delete(videoId);
            try {
                performance.clearResourceTimings();
            } catch (e) { }
        }

        let warmupNotified = false;
        let didCycleActiveOnce = false;
        let didMainToggleNudge = false;
        let lastEnableClickMs = 0;
        let weToggledNativeCc = false;
        let capturedUrl = '';

        const maybeNotifyWarmup = () => {
            if (!warmupNotified && Date.now() - startMs >= 850 && typeof onWarmupWaiting === 'function') {
                warmupNotified = true;
                onWarmupWaiting();
            }
        };

        try {
            while (true) {
                if (isYouTubeAdPlaying()) return { error: 'ad_playing' };
                if (videoId && getCurrentVideoId() !== videoId) return { error: 'navigated' };

                const capturedNow = getObservedOrPerformanceTimedTextUrl(videoId);
                if (capturedNow) {
                    capturedUrl = saveCapturedTimedTextUrl(videoId, capturedNow) || '';
                    if (capturedUrl) return capturedUrl;
                }

                const ccBtn = getNativeYouTubeCCButton();
                const now = Date.now();
                const pageCaptionState = getCurrentCaptionState();

                if (!ccBtn) {
                    if (now < warmupDeadline) {
                        maybeNotifyWarmup();
                        await sleepMs(250);
                        continue;
                    }
                    return { error: 'no_button' };
                }

                if (isYouTubeCaptionsUnavailable(ccBtn)) {
                    // Only fast-fail as 'no_captions' when BOTH button is dimmed/unavailable AND page confirms absent (or warmup ended)
                    if (pageCaptionState !== 'absent' && now < warmupDeadline) {
                        maybeNotifyWarmup();
                        await sleepMs(260);
                        continue;
                    }
                    if (cachedResourceUrl && !forceCapture) {
                        capturedUrl = saveCapturedTimedTextUrl(videoId, cachedResourceUrl) || '';
                        if (capturedUrl) return capturedUrl;
                    }
                    return { error: pageCaptionState === 'present' ? 'captions_warming' : 'no_captions' };
                }

                const isPressed = ccBtn.getAttribute('aria-pressed') === 'true';
                if (!isPressed) {
                    if (now - lastEnableClickMs >= 900) {
                        const isRetryClick = lastEnableClickMs > 0;
                        lastEnableClickMs = now;
                        if (!weToggledNativeCc) {
                            weToggledNativeCc = true;
                            setNativeCcProbeHidden(true);
                        }
                        // Trigger YouTube's original subtitle button directly for fastest timedtext emission
                        clickNativeYouTubeCCButton(ccBtn);
                        if (isRetryClick && !didMainToggleNudge) {
                            didMainToggleNudge = true;
                            postMainWorldCaptionNudge(videoId, 'toggle_on');
                        }
                    }
                    const pressWait = await pollForTimedTextOrAbort(
                        videoId,
                        550,
                        () => ccBtn.getAttribute('aria-pressed') === 'true'
                    );
                    if (pressWait.status === 'abort') return { error: pressWait.error };
                    if (pressWait.status === 'found') {
                        capturedUrl = saveCapturedTimedTextUrl(videoId, pressWait.url) || '';
                        if (capturedUrl) return capturedUrl;
                    }

                    if (ccBtn.getAttribute('aria-pressed') !== 'true') {
                        if (Date.now() < listenDeadline) {
                            maybeNotifyWarmup();
                            await sleepMs(220);
                            continue;
                        }
                        if (cachedResourceUrl) {
                            capturedUrl = saveCapturedTimedTextUrl(videoId, cachedResourceUrl) || '';
                            if (capturedUrl) return capturedUrl;
                        }
                        return { error: 'captions_warming' };
                    }
                } else if (!didCycleActiveOnce) {
                    didCycleActiveOnce = true;
                    if (!forceCapture) {
                        const passiveWait = await pollForTimedTextOrAbort(videoId, 220);
                        if (passiveWait.status === 'abort') return { error: passiveWait.error };
                        if (passiveWait.status === 'found') {
                            capturedUrl = saveCapturedTimedTextUrl(videoId, passiveWait.url) || '';
                            if (capturedUrl) return capturedUrl;
                        }
                    }
                    // Cycle native CC OFF -> ON once to force YouTube to emit a fresh /api/timedtext URL
                    if (!weToggledNativeCc) {
                        weToggledNativeCc = true;
                        setNativeCcProbeHidden(true);
                    }
                    clickNativeYouTubeCCButton(ccBtn);
                    await sleepMs(220);
                    if (isYouTubeAdPlaying()) return { error: 'ad_playing' };
                    if (videoId && getCurrentVideoId() !== videoId) return { error: 'navigated' };
                    const midWait = getObservedOrPerformanceTimedTextUrl(videoId);
                    if (midWait) {
                        capturedUrl = saveCapturedTimedTextUrl(videoId, midWait) || '';
                        if (capturedUrl) return capturedUrl;
                    }
                    clickNativeYouTubeCCButton(ccBtn);
                    lastEnableClickMs = Date.now();
                    await sleepMs(100);
                }

                // Passively wait in 800ms chunks (wakes in <5ms when MAIN-world XHR tap captures /api/timedtext)
                const remainingListen = Math.max(0, listenDeadline - Date.now());
                if (remainingListen > 0) {
                    maybeNotifyWarmup();
                    const netWait = await pollForTimedTextOrAbort(videoId, Math.min(800, remainingListen));
                    if (netWait.status === 'abort') return { error: netWait.error };
                    if (netWait.status === 'found') {
                        capturedUrl = saveCapturedTimedTextUrl(videoId, netWait.url) || '';
                        if (capturedUrl) return capturedUrl;
                    }
                    if (Date.now() < listenDeadline) {
                        continue;
                    }
                }

                if (cachedResourceUrl) {
                    capturedUrl = saveCapturedTimedTextUrl(videoId, cachedResourceUrl) || '';
                    if (capturedUrl) return capturedUrl;
                }
                const finalCaptionState = getCurrentCaptionState();
                if (isYouTubeCaptionsUnavailable(ccBtn)) {
                    return { error: finalCaptionState === 'present' ? 'captions_warming' : 'no_captions' };
                }
                // Button is enabled/bright, so captions exist on this video — never falsely claim 'no_captions'
                return { error: ccBtn.getAttribute('aria-pressed') !== 'true' ? 'captions_warming' : 'no_network' };
            }
        } finally {
            const btnNow = getNativeYouTubeCCButton();
            const isPressedNow = Boolean(btnNow && btnNow.getAttribute('aria-pressed') === 'true');
            if (capturedUrl || weToggledNativeCc) {
                closeNativeYouTubeCCAfterCapture(videoId, weToggledNativeCc || isPressedNow);
            } else {
                setNativeCcProbeHidden(false);
            }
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

    function upgradeAsrUrlToManualTrack(rawUrl, playerMeta) {
        try {
            const url = new URL(rawUrl);
            if ((url.searchParams.get('kind') || '').toLowerCase() !== 'asr') return rawUrl;
            const origTrack = playerMeta && playerMeta.origTrack;
            if (!origTrack || origTrack.kind || !origTrack.baseUrl || !origTrack.languageCode) return rawUrl;
            const curLang = (url.searchParams.get('lang') || '').toLowerCase();
            if (curLang && !isSameLangCode(origTrack.languageCode, curLang)) return rawUrl;
            const manualUrl = new URL(origTrack.baseUrl);
            for (const authKey of ['pot', 'potc']) {
                if (url.searchParams.has(authKey) && !manualUrl.searchParams.has(authKey)) {
                    manualUrl.searchParams.set(authKey, url.searchParams.get(authKey));
                }
            }
            manualUrl.searchParams.delete('tlang');
            manualUrl.searchParams.set('fmt', 'json3');
            return manualUrl.toString();
        } catch (_e) {
            return rawUrl;
        }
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

    function sendGeminiAudioAlignMessage(payload) {
        if (typeof compat.runtimeSendMessage === 'function') {
            return compat.runtimeSendMessage({ type: 'GEMINI_AUDIO_ALIGN_WINDOW', ...payload });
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
                    itemOut.speakerRoster = String(v.speakerRoster).slice(0, 480);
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
        const speakerCountMode = typeof getEffectiveDubSpeakerCount === 'function'
            ? getEffectiveDubSpeakerCount()
            : normalizeDubLiveSpeakerCount(settings.dubLiveSpeakerCount);
        const stripMarkerRe = /\[S:([MFS][1-8]?)\]\s*/gi;
        const prevCueStateBySrcIdx = new Map();
        const prevCueStateByTimeKey = new Map();
        const prevSplitCueStateByKey = new Map();
        const prevMatchesSourceLen = Array.isArray(activeCues) && activeCues.length === sourceCues.length;
        const makeCueTimeKey = (s, e) => `${Math.round((Number(s) || 0) * 100)}|${Math.round((Number(e) || 0) * 100)}`;
        if (Array.isArray(activeCues)) {
            for (let pi = 0; pi < activeCues.length; pi += 1) {
                const pc = activeCues[pi];
                // Audio-aligned cues belong exclusively to liveAudioAlignedWindows (re-spliced below)
                // and carry renumbered post-splice indices; NEVER copy their timestamps onto sourceCues
                // or a shifted index will move future cues backwards into an already-aligned window and delete them!
                if (!pc || pc.audioAligned) continue;
                if (!pc.speechAligned && !pc.acousticCorrectedFrom && !Number.isFinite(pc.origStart)) continue;
                const snapState = {
                    start: pc.start,
                    end: pc.end,
                    startMs: pc.startMs,
                    endMs: pc.endMs,
                    origStart: pc.origStart,
                    origEnd: pc.origEnd,
                    speechAligned: Boolean(pc.speechAligned),
                    acousticCorrectedFrom: pc.acousticCorrectedFrom || '',
                    aiSpeakerTag: pc.aiSpeakerTag || ''
                };
                if (Number.isFinite(pc.parentCueIndex) && Number.isFinite(pc.splitTurnIndex)) {
                    const splitKey = `${pc.parentCueIndex}|${pc.splitTurnIndex}|${pc.splitTurnTotal || 0}`;
                    if (!prevSplitCueStateByKey.has(splitKey)) {
                        prevSplitCueStateByKey.set(splitKey, snapState);
                    }
                    continue;
                }
                const refS = Number.isFinite(pc.origStart) ? pc.origStart : pc.start;
                const refE = Number.isFinite(pc.origEnd) ? pc.origEnd : pc.end;
                const tKey = makeCueTimeKey(refS, refE);
                if (!prevCueStateByTimeKey.has(tKey)) {
                    prevCueStateByTimeKey.set(tKey, snapState);
                }
                const keyIdx = (prevMatchesSourceLen && sourceCues[pi])
                    ? sourceCues[pi].index
                    : pc.index;
                if (prevMatchesSourceLen && Number.isFinite(keyIdx) && !prevCueStateBySrcIdx.has(keyIdx)) {
                    prevCueStateBySrcIdx.set(keyIdx, snapState);
                }
            }
        }
        const preCues = [];
        const preSrcCues = [];
        for (let i = 0; i < sourceCues.length; i++) {
            const srcCue = sourceCues[i];
            let prevSaved = prevCueStateBySrcIdx.get(srcCue.index)
                || prevCueStateByTimeKey.get(makeCueTimeKey(srcCue.start, srcCue.end))
                || null;
            if (prevSaved) {
                const refS = Number.isFinite(prevSaved.origStart) ? prevSaved.origStart : prevSaved.start;
                const refE = Number.isFinite(prevSaved.origEnd) ? prevSaved.origEnd : prevSaved.end;
                if (Math.abs(refS - srcCue.start) > 2.5 || Math.abs(refE - srcCue.end) > 2.5) {
                    prevSaved = null;
                }
            }
            const translated = translatedMap.get(srcCue.index);
            const rawAiTag = (speakerTagMap && speakerTagMap.get(srcCue.index)) || '';
            const aiTag = (prevSaved && prevSaved.acousticCorrectedFrom) ? prevSaved.aiSpeakerTag : rawAiTag;
            const spokenText = (spokenTextMap && spokenTextMap.get(srcCue.index)) || '';
            const hasMultiMarkup = Boolean(translated && typeof subHelpers.parseAiMultiSpeakerMarkup === 'function' && (subHelpers.parseAiMultiSpeakerMarkup(translated) || []).length >= 2);
            const rawPrimary = hasMultiMarkup
                ? String(translated)
                : (translated
                    ? formatTwoLinesBalanced(String(translated).replace(stripMarkerRe, ''), targetProfile).text
                    : srcCue.text);
            preCues.push({
                ...srcCue,
                ...(prevSaved && prevSaved.speechAligned ? {
                    start: prevSaved.start,
                    end: prevSaved.end,
                    startMs: prevSaved.startMs,
                    endMs: prevSaved.endMs,
                    origStart: prevSaved.origStart,
                    origEnd: prevSaved.origEnd,
                    speechAligned: true
                } : {}),
                ...(prevSaved && prevSaved.acousticCorrectedFrom ? { acousticCorrectedFrom: prevSaved.acousticCorrectedFrom } : {}),
                text: rawPrimary,
                origText: srcCue.text,
                spokenText: hasMultiMarkup ? spokenText : String(spokenText || '').replace(stripMarkerRe, '').trim(),
                aiSpeakerTag: aiTag,
                isAiTranslated: Boolean(translated)
            });
            preSrcCues.push(srcCue);
        }

        let finalCues = preCues;
        let finalSrcCues = preSrcCues;
        if (typeof subHelpers.expandCuesForMultiSpeaker === 'function') {
            if (speakerCountMode === 'multi') {
                const allowDashSplit = Boolean(settings.voiceDubEnabled && settings.dubLiveTranslate);
                const expanded = subHelpers.expandCuesForMultiSpeaker(preCues, preSrcCues, { allowDashSplit });
                finalCues = expanded.cues.map((ec) => {
                    const splitKey = (Number.isFinite(ec.parentCueIndex) && Number.isFinite(ec.splitTurnIndex))
                        ? `${ec.parentCueIndex}|${ec.splitTurnIndex}|${ec.splitTurnTotal || 0}`
                        : '';
                    const savedSplit = splitKey ? prevSplitCueStateByKey.get(splitKey) : null;
                    return {
                        ...ec,
                        ...(savedSplit && savedSplit.speechAligned ? {
                            start: savedSplit.start,
                            end: savedSplit.end,
                            startMs: savedSplit.startMs,
                            endMs: savedSplit.endMs,
                            origStart: savedSplit.origStart,
                            origEnd: savedSplit.origEnd,
                            speechAligned: true
                        } : {}),
                        ...(savedSplit && savedSplit.acousticCorrectedFrom ? {
                            acousticCorrectedFrom: savedSplit.acousticCorrectedFrom,
                            aiSpeakerTag: savedSplit.aiSpeakerTag || ec.aiSpeakerTag
                        } : {}),
                        text: ec.isAiTranslated ? formatTwoLinesBalanced(ec.text, targetProfile).text : ec.text
                    };
                });
                finalSrcCues = expanded.sourceCues || preSrcCues;
            } else {
                // Single speaker mode: strip any multi-speaker markup cleanly without splitting cues
                finalCues = preCues.map((c) => {
                    const cleanT = String(c.text || '').replace(stripMarkerRe, '').replace(/\s+/g, ' ').trim();
                    return {
                        ...c,
                        text: c.isAiTranslated ? formatTwoLinesBalanced(cleanT, targetProfile).text : cleanT,
                        spokenText: String(c.spokenText || '').replace(stripMarkerRe, '').replace(/\s+/g, ' ').trim()
                    };
                });
            }
        }

        if (Array.isArray(liveAudioAlignedWindows) && liveAudioAlignedWindows.length > 0 && typeof subHelpers.spliceAudioAlignedWindowCues === 'function') {
            let splicedCues = finalCues;
            let splicedSrc = finalSrcCues;
            for (let wi = 0; wi < liveAudioAlignedWindows.length; wi += 1) {
                const aw = liveAudioAlignedWindows[wi];
                if (!aw || !Array.isArray(aw.cues) || aw.cues.length === 0) continue;
                const spRes = subHelpers.spliceAudioAlignedWindowCues(splicedCues, splicedSrc, aw.cues, aw.startSec, aw.endSec);
                splicedCues = spRes.cues;
                splicedSrc = spRes.sourceCues;
            }
            finalCues = splicedCues;
            finalSrcCues = splicedSrc;
        }

        const expandedSameAsSource = finalCues.length === sourceSegments.length;
        const nextSegments = finalCues.map((c, idx) => {
            const srcSeg = expandedSameAsSource ? sourceSegments[idx] : null;
            return {
                start: (c.audioAligned || c.speechAligned) ? c.start : (srcSeg ? srcSeg.start : c.start),
                end: (c.audioAligned || c.speechAligned) ? c.end : (srcSeg ? srcSeg.end : c.end),
                text: c.text,
                // Translated target language has different word count/order than source tOffsetMs words
                words: []
            };
        });
        lastAiSourceCues = finalSrcCues;
        loadedVideoId = expectedVideoId || getCurrentVideoId();
        activeCues = finalCues;
        activeSegments = nextSegments;
        syncLiveDirectorRosterConstraint();
        lastSrtCache = buildSrtFromCues(finalCues);
        syncLockedSecondaryTexts();
        invalidateSubtitleRenderCache(true);
        if (transcriptPanel && transcriptPanel.isOpen()) {
            const sec = (isDualEffectivelyEnabled() && hasDualTracks && dualSecondaryTexts.length === activeCues.length)
                ? dualSecondaryTexts
                : [];
            transcriptPanel.setCues(activeCues, sec);
        }
        if (settings.dubLiveTranslate && settings.voiceDubEnabled && normalizeDubLiveScriptMode(settings.dubLiveScriptMode) !== 'audio') {
            Promise.resolve().then(() => {
                if (!settings.dubLiveTranslate || !settings.voiceDubEnabled || normalizeDubLiveScriptMode(settings.dubLiveScriptMode) === 'audio') return;
                const liveVid = document.querySelector('video');
                if (liveVid) scheduleLiveTranslateLookahead(liveVid, liveVid.currentTime || 0, { ignoreCueWait: true });
            });
        }
    }

    /**
     * Builds priority-first translation batches centered around the user's current video time
     * so subtitles around the playhead appear in ~2-3s while the rest finishes in background.
     */
    function buildPriorityBatches(sourceCues, currentSec, backgroundBatchSize = AI_BACKGROUND_BATCH_SIZE, priorityBatchSize = AI_PRIORITY_BATCH_SIZE) {
        const prioSize = Math.max(6, Number(priorityBatchSize) || AI_PRIORITY_BATCH_SIZE);
        const bgSize = Math.max(prioSize, Number(backgroundBatchSize) || AI_BACKGROUND_BATCH_SIZE);
        const total = sourceCues.length;
        if (total === 0) return [];

        let curIdx = 0;
        for (let i = 0; i < total; i++) {
            if (sourceCues[i].end >= currentSec - 1) {
                curIdx = i;
                break;
            }
        }

        const prioStart = Math.max(0, curIdx - 2);
        const prioEnd = Math.min(total, prioStart + prioSize);
        const batches = [{ start: prioStart, end: prioEnd, priority: true }];

        // Queue cues after the priority window first, then wrap around to earlier cues
        for (let pos = prioEnd; pos < total; pos += bgSize) {
            batches.push({ start: pos, end: Math.min(total, pos + bgSize), priority: false });
        }
        for (let pos = 0; pos < prioStart; pos += bgSize) {
            batches.push({ start: pos, end: Math.min(prioStart, pos + bgSize), priority: false });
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
        clearActiveLongVideoAiSession();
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
        let activeGeminiModel = normalizeGeminiModelId(settings.geminiModel);
        let isHydrogenModel = activeGeminiModel === HYDROGEN_GEMINI_MODEL;
        let cacheKey = `${videoId}|${concreteTargetLang}|${stripSoundTags ? '1' : '0'}${isHydrogenModel ? '|h4' : ''}`;

        const applyAutoModelFallbackIfNeeded = (resp) => {
            if (!resp || !resp.ok || resp.fallbackFromModel !== HYDROGEN_GEMINI_MODEL || resp.model !== DEFAULT_GEMINI_MODEL) {
                return;
            }
            activeGeminiModel = DEFAULT_GEMINI_MODEL;
            isHydrogenModel = false;
            cacheKey = `${videoId}|${concreteTargetLang}|${stripSoundTags ? '1' : '0'}`;
            const reasonShort = resp.fallbackReasonLabel
                || (resp.fallbackStatus > 0 ? `HTTP ${resp.fallbackStatus}` : (resp.fallbackReason || '503'));
            const noticeMsg = (ui.aiHydrogenAutoFallback || 'Gemini 4 Hydrogen unavailable ({reason}) — switched to 3.5 Flash-Lite')
                .replace('{reason}', reasonShort);
            if (normalizeGeminiModelId(settings.geminiModel) !== DEFAULT_GEMINI_MODEL) {
                suppressAutoModelRestartUntil = Date.now() + 2500;
                settings.geminiModel = DEFAULT_GEMINI_MODEL;
                saveSettings({ geminiModel: DEFAULT_GEMINI_MODEL });
            }
            diagnostics.record('gemini', `Auto-fallback: gemini-4-hydrogen (${reasonShort}) -> gemini-3.5-flash-lite`);
            showStatusBanner(`⚡ ${noticeMsg}`, 4800);
            updateUI();
        };

        await loadPersistentAiCache();
        if (runToken !== activeAiRunToken || (videoId && getCurrentVideoId() !== videoId)) return false;

        clearActiveLongVideoAiSession();

        const wantSpeakerTags = shouldRequestAiSpeakerTags();
        const rawCached = forceReload ? null : aiTranslationCache.get(cacheKey);
        // Never discard an existing AI translation cache just because speaker tags weren't requested on the
        // first CC-only pass — avoids burning duplicate Gemini tokens when Dubbing starts after CC.
        const cached = rawCached;
        const video = document.querySelector('video');
        const currentSec = video ? (video.currentTime || 0) : 0;
        const lastCueEndSec = (sourceCues.length > 0 && Number.isFinite(sourceCues[sourceCues.length - 1].end))
            ? sourceCues[sourceCues.length - 1].end
            : 0;
        const totalDurationSec = Math.max(
            (video && Number.isFinite(video.duration)) ? video.duration : 0,
            lastCueEndSec
        );
        const isLongVideo = typeof subHelpers.isLongVideoForWindowedAi === 'function'
            ? subHelpers.isLongVideoForWindowedAi(sourceCues, totalDurationSec)
            : (totalDurationSec > 1800);

        if (cached && cached.complete && cached.map.size > 0) {
            const tagCount = cached.speakerTags ? cached.speakerTags.size : 0;
            if (wantSpeakerTags) {
                console.info('[Fix YouTube Subtitles] AI Speaker Hints (cache hit):', {
                    videoId,
                    taggedCues: tagCount,
                    totalCues: sourceCues.length,
                    note: tagCount === 0 ? 'Reusing existing AI subtitle translation without re-translating.' : 'Using cached speaker tags.'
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
        showStatusBanner(ui.aiStatusTranslating, 0, false, { isGemini: true });
        updateUI();

        const videoTitle = getVideoTitleText();
        const channelName = getChannelMeta().name;
        if (wantSpeakerTags && videoId && (!cachedPlayerResponseMeta || cachedPlayerResponseMeta.videoId !== videoId)) {
            await resolvePlayerResponseMetaAsync(videoId).catch(() => null);
            if (runToken !== activeAiRunToken || (videoId && getCurrentVideoId() !== videoId)) return false;
        }
        let videoDescription = wantSpeakerTags ? getCompactVideoDescriptionText() : '';
        let includeSportsSkip = Boolean(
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
        const getLiveBatchSizes = () => {
            const tightNow = Boolean(shouldRequestAiSpeakerTags() || (supportsVoiceDubbing && settings.voiceDubEnabled));
            return {
                prioBatchSize: tightNow ? AI_DUB_PRIORITY_BATCH_SIZE : AI_PRIORITY_BATCH_SIZE,
                bgBatchSize: tightNow
                    ? (isHydrogenModel ? AI_DUB_HYDROGEN_BACKGROUND_BATCH_SIZE : AI_DUB_BACKGROUND_BATCH_SIZE)
                    : (isHydrogenModel ? AI_HYDROGEN_BACKGROUND_BATCH_SIZE : AI_BACKGROUND_BATCH_SIZE)
            };
        };
        const { prioBatchSize, bgBatchSize } = getLiveBatchSizes();
        const translatedMap = cached ? new Map(cached.map) : new Map();
        const speakerTagMap = (cached && cached.speakerTags) ? new Map(cached.speakerTags) : new Map();
        const spokenTextMap = (cached && cached.spokenTexts) ? new Map(cached.spokenTexts) : new Map();
        let sharedSpeakerRoster = (cached && typeof cached.speakerRoster === 'string') ? cached.speakerRoster : '';

        const initWindow = (isLongVideo && typeof subHelpers.computeAiTranslationWindow === 'function')
            ? subHelpers.computeAiTranslationWindow(currentSec, totalDurationSec)
            : { windowed: false, startSec: 0, endSec: Infinity };
        if (isLongVideo) {
            diagnostics.record(
                'gemini',
                `Long-video windowed AI active (dur=${Math.round(totalDurationSec)}s, init=[${Math.round(initWindow.startSec)}..${Math.round(initWindow.endSec)}]s @ t=${Math.round(currentSec)}s)`
            );
        }

        const pendingBatches = typeof subHelpers.buildWindowedPriorityBatches === 'function'
            ? subHelpers.buildWindowedPriorityBatches(sourceCues, currentSec, {
                priorityBatchSize: prioBatchSize,
                backgroundBatchSize: bgBatchSize,
                windowStartSec: initWindow.startSec,
                windowEndSec: initWindow.endSec,
                translatedMap
            })
            : buildPriorityBatches(sourceCues, currentSec, bgBatchSize, prioBatchSize).filter((b) => {
                for (let idx = b.start; idx < b.end; idx++) {
                    if (!translatedMap.has(sourceCues[idx].index)) return true;
                }
                return false;
            });

        const getBatchIndices = (b) => {
            if (Array.isArray(b.indices)) return b.indices;
            const idxs = [];
            for (let i = b.start; i < b.end; i++) idxs.push(i);
            return idxs;
        };

        const getBatchKey = (b) => (Array.isArray(b.indices)
            ? `idx:${b.indices[0]}:${b.indices.length}:${b.missingRetryDepth || 0}`
            : `rng:${b.start}:${b.end}`);

        const formatClockBrief = (sec) => {
            const s = Math.max(0, Math.floor(Number(sec) || 0));
            const h = Math.floor(s / 3600);
            const m = Math.floor((s % 3600) / 60);
            const r = s % 60;
            return h > 0
                ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
                : `${m}:${String(r).padStart(2, '0')}`;
        };

        const makeBatchRequest = (b, requestRosterFlag = false) => {
            const rawIndices = getBatchIndices(b);
            const neededIndices = rawIndices.filter((i) => sourceCues[i] && !translatedMap.has(sourceCues[i].index));
            if (neededIndices.length === 0) {
                return Promise.resolve({ ok: true, translations: {}, speakerTags: {}, speakerRoster: '', skippedAlreadyTranslated: true });
            }
            const slice = neededIndices.map((i) => sourceCues[i]);
            const firstIdx = neededIndices[0];
            const lastIdx = neededIndices[neededIndices.length - 1];
            // Read speaker-tag requirement dynamically so enabling Dubbing mid-session upgrades future batches
            // in place without ever re-translating already-completed cues.
            const includeSpeakerTagsNow = shouldRequestAiSpeakerTags();
            if (includeSpeakerTagsNow && !videoDescription) {
                videoDescription = getCompactVideoDescriptionText();
                includeSportsSkip = Boolean(
                    globalThis.FixYtSubAiSpeakerHints &&
                    typeof globalThis.FixYtSubAiSpeakerHints.isSportsMatchVideo === 'function' &&
                    globalThis.FixYtSubAiSpeakerHints.isSportsMatchVideo(videoTitle, channelName, videoDescription)
                );
            }
            const prevContext = sourceCues.slice(Math.max(0, firstIdx - 2), firstIdx).map(c => {
                const clean = c.text.replace(/\n/g, ' ');
                const prevTag = includeSpeakerTagsNow ? speakerTagMap.get(c.index) : '';
                return prevTag ? `[${prevTag}] ${clean}` : clean;
            });
            const nextContext = sourceCues.slice(lastIdx + 1, Math.min(sourceCues.length, lastIdx + 3)).map(c => c.text.replace(/\n/g, ' '));
            const orderedKeys = getOrderedApiKeys();
            const dubbingModeNow = Boolean(supportsVoiceDubbing && settings.voiceDubEnabled);
            const batchStartWallMs = Date.now();
            const firstCueObjB = slice[0];
            const lastCueObjB = slice[slice.length - 1];
            const batchLabel = b && b.priority ? 'oncelik' : 'arkaplan';
            recordChronoEvent(
                'API_BATCH_REQ',
                `model=${activeGeminiModel} tip=${batchLabel} adet=${slice.length} id=[${firstCueObjB ? firstCueObjB.index : '?'}..${lastCueObjB ? lastCueObjB.index : '?'}] zaman=[${firstCueObjB && Number.isFinite(firstCueObjB.start) ? firstCueObjB.start.toFixed(2) : '?'}..${lastCueObjB && Number.isFinite(lastCueObjB.end) ? lastCueObjB.end.toFixed(2) : '?'}] speakerTags=${includeSpeakerTagsNow} dubMode=${dubbingModeNow} rosterReq=${Boolean(includeSpeakerTagsNow && requestRosterFlag && !sharedSpeakerRoster)}`
            );
            return sendGeminiBatchMessage({
                apiKey: orderedKeys[0] || '',
                apiKeys: orderedKeys,
                model: activeGeminiModel,
                targetLangName: langMeta.englishName,
                targetLangCode: concreteTargetLang,
                sourceLangCode: lastSourceLang,
                videoTitle,
                channelName,
                dubbingMode: dubbingModeNow,
                skipDubPhonetics: Boolean(dubbingModeNow && settings.dubLiveTranslate),
                includeSpeakerTags: includeSpeakerTagsNow,
                speakerCountMode: getEffectiveDubSpeakerCount(),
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
            }).then((resp) => {
                const batchElapsedMs = Date.now() - batchStartWallMs;
                const batchDetails = [];
                if (resp && resp.debugPrompt) {
                    if (resp.debugPrompt.system) batchDetails.push(`PROMPT_SYSTEM:\n${resp.debugPrompt.system}`);
                    if (resp.debugPrompt.user) batchDetails.push(`PROMPT_USER:\n${resp.debugPrompt.user}`);
                }
                if (resp && typeof resp.debugRawOutput === 'string' && resp.debugRawOutput) {
                    batchDetails.push(`RAW_OUTPUT:\n${resp.debugRawOutput}`);
                }
                if (resp && typeof resp.debugRetryRawOutput === 'string' && resp.debugRetryRawOutput) {
                    batchDetails.push(`RETRY_RAW_OUTPUT:\n${resp.debugRetryRawOutput}`);
                }
                if (resp && resp.speakerRoster) {
                    batchDetails.push(`ROSTER: ${resp.speakerRoster}`);
                }
                recordChronoEvent(
                    'API_BATCH_RES',
                    `model=${(resp && resp.model) || activeGeminiModel} tip=${batchLabel} ok=${Boolean(resp && resp.ok)} key=${(resp && resp.usedKeyTail) || '-'} sure=${(resp && resp.latencyMs) || batchElapsedMs}ms eslesen=${(resp && resp.matchedCount) || 0}/${(resp && resp.totalCount) || slice.length}${resp && resp.shiftRepairedFromId !== undefined ? ` shiftOnarim=id#${resp.shiftRepairedFromId}+` : ''}${resp && !resp.ok ? ` HATA=${resp.code || ''} ${resp.message || ''}` : ''}`,
                    batchDetails
                );
                recordApiRequestEvents({
                    kind: 'batch',
                    model: activeGeminiModel,
                    label: batchLabel,
                    resp,
                    keys: orderedKeys
                });
                applyAutoModelFallbackIfNeeded(resp);
                return resp;
            });
        };

        // Shared session controller managing background workers AND dynamic 30-min sliding windows
        // for long (>30 min) videos across continuous playback and arbitrary manual seeks.
        const session = {
            runToken,
            videoId,
            isLongVideo,
            totalDurationSec,
            remainingQueue: [],
            queuedCueIds: new Set(),
            inFlightCueIds: new Set(),
            failedCueIds: new Set(),
            workersRunning: false,
            fatalStop: false,
            cooldownUntilMs: 0,
            lastCheckWallMs: 0,
            seekDebounceTimer: null,
            ensureWindowAt: null
        };

        const addCueIdsToSet = (batch, targetSet) => {
            const idxs = getBatchIndices(batch);
            for (let k = 0; k < idxs.length; k += 1) {
                const c = sourceCues[idxs[k]];
                if (c && Number.isFinite(c.index)) targetSet.add(c.index);
            }
        };
        const removeCueIdsFromSet = (batch, targetSet) => {
            const idxs = getBatchIndices(batch);
            for (let k = 0; k < idxs.length; k += 1) {
                const c = sourceCues[idxs[k]];
                if (c && Number.isFinite(c.index)) targetSet.delete(c.index);
            }
        };
        const enqueueBatch = (batch, toFront = false) => {
            if (!batch) return;
            addCueIdsToSet(batch, session.queuedCueIds);
            if (toFront) session.remainingQueue.unshift(batch);
            else session.remainingQueue.push(batch);
        };

        // Shared worker pacing state across bursts for this session
        let sharedWaitUntil = 0;
        let rateLimitedMode = false;
        let activePaceOwner = -1;
        let inFlightCount = 0;
        let allOk = true;
        const rateWaitCounts = new Map();
        const server429Counts = new Map();
        const transientErrCounts = new Map();

        const startBackgroundWorkers = () => {
            if (session.workersRunning || session.fatalStop || session.remainingQueue.length === 0) return;
            if (runToken !== activeAiRunToken || (videoId && getCurrentVideoId() !== videoId) || !isAiModeReady()) return;

            session.workersRunning = true;
            aiBackgroundRunToken = runToken;
            activePaceOwner = -1;
            const orderedKeyCount = Math.max(1, getOrderedApiKeys().length);
            const maxConcurrency = isHydrogenModel ? Math.min(orderedKeyCount, AI_HYDROGEN_MAX_CONCURRENCY) : AI_CONCURRENCY;
            const workerCount = Math.min(maxConcurrency, Math.max(1, session.remainingQueue.length));

            const worker = async (workerIdx) => {
                while (!session.fatalStop) {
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

                    const curVidForPrio = document.querySelector('video');
                    const curPlayT = curVidForPrio ? (curVidForPrio.currentTime || 0) : -1;
                    let batch = null;
                    if (session.remainingQueue.length > 0) {
                        // Explicit priority batches (e.g. right after a manual seek on a 9h video) always win first
                        const prioQueueIdx = session.remainingQueue.findIndex((qb) => qb && qb.priority);
                        if (prioQueueIdx >= 0) {
                            batch = session.remainingQueue.splice(prioQueueIdx, 1)[0];
                        } else if (session.remainingQueue.length > 1 && Number.isFinite(curPlayT) && curPlayT >= 0) {
                            let bestQueueIdx = -1;
                            let bestDist = Infinity;
                            for (let qi = 0; qi < session.remainingQueue.length; qi += 1) {
                                const qb = session.remainingQueue[qi];
                                const idxs = getBatchIndices(qb);
                                if (idxs.length === 0) continue;
                                const cFirst = sourceCues[idxs[0]];
                                const cLast = sourceCues[idxs[idxs.length - 1]];
                                if (!cFirst || !cLast) continue;
                                if (cFirst.start <= curPlayT + 1.0 && cLast.end >= curPlayT - 1.0) {
                                    bestQueueIdx = qi;
                                    break;
                                }
                                if (cLast.end >= curPlayT - 1.0) {
                                    const d = Math.max(0, cFirst.start - curPlayT);
                                    if (d < bestDist) {
                                        bestDist = d;
                                        bestQueueIdx = qi;
                                    }
                                }
                            }
                            if (bestQueueIdx >= 0) {
                                batch = session.remainingQueue.splice(bestQueueIdx, 1)[0];
                            }
                        }
                    }
                    if (!batch) batch = session.remainingQueue.shift();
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
                    removeCueIdsFromSet(batch, session.queuedCueIds);
                    const bKey = getBatchKey(batch);

                    inFlightCount++;
                    addCueIdsToSet(batch, session.inFlightCueIds);
                    let resp;
                    try {
                        resp = await makeBatchRequest(batch, !sharedSpeakerRoster);
                    } finally {
                        inFlightCount--;
                        removeCueIdsFromSet(batch, session.inFlightCueIds);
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
                            if (resp.speakerRoster) {
                                const mergedBgRoster = mergeSpeakerRosterStrings(sharedSpeakerRoster, resp.speakerRoster);
                                if (mergedBgRoster && mergedBgRoster !== sharedSpeakerRoster) {
                                    sharedSpeakerRoster = mergedBgRoster;
                                    activeSpeakerRoster = mergeSpeakerRosterStrings(activeSpeakerRoster, mergedBgRoster);
                                    if (lookaheadClusterer && lookaheadClusterer.aiAnchorMemory && typeof lookaheadClusterer.aiAnchorMemory.setRosterHint === 'function') {
                                        lookaheadClusterer.aiAnchorMemory.setRosterHint(activeSpeakerRoster);
                                    }
                                }
                            }
                            // Queue any individual cue IDs still missing from this batch so zero lines stay untranslated
                            const batchIndices = getBatchIndices(batch);
                            const missingIndices = batchIndices.filter((i) => sourceCues[i] && !translatedMap.has(sourceCues[i].index));
                            const retryDepth = batch.missingRetryDepth || 0;
                            if (missingIndices.length > 0 && retryDepth < 2) {
                                enqueueBatch({ indices: missingIndices, missingRetryDepth: retryDepth + 1 }, false);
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
                            enqueueBatch(batch, true);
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
                            enqueueBatch(batch, true);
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
                            enqueueBatch({ indices: right, missingRetryDepth: batch.missingRetryDepth || 0 }, true);
                            enqueueBatch({ indices: left, missingRetryDepth: batch.missingRetryDepth || 0 }, true);
                            diagnostics.record('gemini', `Split batch ${bKey} (${batchIndices.length} -> ${left.length}+${right.length}) after ${resp.code}`);
                            continue;
                        }
                        if (resp.code === 'content_blocked') {
                            addCueIdsToSet(batch, session.failedCueIds);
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
                            enqueueBatch(batch, true);
                            const backoffMs = 2000 * errTries;
                            sharedWaitUntil = Math.max(sharedWaitUntil, Date.now() + backoffMs);
                            diagnostics.record('gemini', `Retry #${errTries} (${resp.code}) for ${bKey}`);
                            continue;
                        }
                    }

                    if (resp.code === 'daily_limit' || resp.code === 'invalid_key') {
                        session.fatalStop = true;
                        session.cooldownUntilMs = Date.now() + 600000;
                        session.remainingQueue.length = 0;
                        session.queuedCueIds.clear();
                        allOk = false;
                        diagnostics.record('gemini', `Stopped background queue: ${resp.code}`);
                        return;
                    }

                    addCueIdsToSet(batch, session.failedCueIds);
                    session.cooldownUntilMs = Math.max(session.cooldownUntilMs, Date.now() + 25000);
                    diagnostics.record('gemini', `Batch permanently failed (${resp.code || 'unknown'}) for ${bKey}`);
                    allOk = false;
                }
            };

            Promise.all(Array.from({ length: workerCount }, (_v, idx) => worker(idx))).then(() => {
                session.workersRunning = false;
                aiWaitingSec = 0;
                if (aiBackgroundRunToken === runToken) {
                    aiBackgroundRunToken = 0;
                }
                if (runToken !== activeAiRunToken || (videoId && getCurrentVideoId() !== videoId)) return;
                // Guard against a seek/window expansion enqueuing new batches right as workers exited
                if (!session.fatalStop && session.remainingQueue.length > 0 && isAiModeReady()) {
                    startBackgroundWorkers();
                    return;
                }
                const isComplete = allOk && session.remainingQueue.length === 0 && translatedMap.size >= sourceCues.length;
                rememberAiCache(cacheKey, { map: translatedMap, speakerTags: speakerTagMap, spokenTexts: spokenTextMap, speakerRoster: sharedSpeakerRoster, complete: isComplete }, true);
                updateUI();
                const tagBreakdown = {};
                for (const tag of speakerTagMap.values()) {
                    tagBreakdown[tag] = (tagBreakdown[tag] || 0) + 1;
                }
                console.info('[Fix YouTube Subtitles] Gemini AI window/batch completed', {
                    videoId,
                    targetLang,
                    longVideoWindowed: isLongVideo,
                    translated: translatedMap.size,
                    total: sourceCues.length,
                    complete: isComplete,
                    aiPhonetics: spokenTextMap.size,
                    aiSpeakerHints: shouldRequestAiSpeakerTags() ? { roster: sharedSpeakerRoster || '(none)', tagged: speakerTagMap.size, tags: tagBreakdown } : 'off'
                });
                if (shouldRequestAiSpeakerTags()) {
                    diagnostics.record('ai-speaker', `Done: ${speakerTagMap.size}/${sourceCues.length} tagged (${JSON.stringify(tagBreakdown)})`);
                }
            });
        };

        session.ensureWindowAt = (playSec, opts = {}) => {
            const isSeek = Boolean(opts && opts.isSeek);
            if (!isLongVideo || runToken !== activeAiRunToken || (videoId && getCurrentVideoId() !== videoId) || !isAiModeReady() || session.fatalStop) {
                return false;
            }
            const nowMs = Date.now();
            if (!isSeek) {
                if (nowMs - session.lastCheckWallMs < 1500) return false;
                if (nowMs < session.cooldownUntilMs) return false;
            }
            session.lastCheckWallMs = nowMs;

            const safeSec = Math.max(0, Number.isFinite(playSec) ? playSec : 0);
            const win = typeof subHelpers.computeAiTranslationWindow === 'function'
                ? subHelpers.computeAiTranslationWindow(safeSec, totalDurationSec)
                : { windowed: true, startSec: Math.max(0, safeSec - 300), endSec: safeSec + 1800 };

            // On manual seek, immediately prune far-away queued (not-yet-sent) batches so quota focuses on new position
            if (isSeek && session.remainingQueue.length > 0 && typeof subHelpers.pruneOutOfWindowQueuedBatches === 'function') {
                const pruned = subHelpers.pruneOutOfWindowQueuedBatches(session.remainingQueue, sourceCues, win.startSec, win.endSec, 60);
                session.remainingQueue.length = 0;
                for (let k = 0; k < pruned.kept.length; k += 1) session.remainingQueue.push(pruned.kept[k]);
                for (let k = 0; k < pruned.prunedCueIds.length; k += 1) session.queuedCueIds.delete(pruned.prunedCueIds[k]);
            }

            const coveredIds = new Set();
            for (const id of session.inFlightCueIds) coveredIds.add(id);
            for (const id of session.queuedCueIds) coveredIds.add(id);

            const shouldFetch = typeof subHelpers.needsAiWindowFetchAtTime === 'function'
                ? subHelpers.needsAiWindowFetchAtTime(sourceCues, translatedMap, coveredIds, session.failedCueIds, safeSec)
                : false;
            if (!shouldFetch) return false;

            const skipIds = new Set(coveredIds);
            for (const id of session.failedCueIds) skipIds.add(id);
            const sizesNow = getLiveBatchSizes();
            const newBatches = typeof subHelpers.buildWindowedPriorityBatches === 'function'
                ? subHelpers.buildWindowedPriorityBatches(sourceCues, safeSec, {
                    priorityBatchSize: sizesNow.prioBatchSize,
                    backgroundBatchSize: sizesNow.bgBatchSize,
                    windowStartSec: win.startSec,
                    windowEndSec: win.endSec,
                    translatedMap,
                    skipCueIds: skipIds
                })
                : [];
            if (newBatches.length === 0) return false;

            if (isSeek) {
                // Prepend new seek batches in order so Batch 0 (around playhead) runs immediately next
                for (let b = newBatches.length - 1; b >= 0; b -= 1) {
                    enqueueBatch(newBatches[b], true);
                }
                const cueAtPlayheadUntranslated = typeof subHelpers.needsAiWindowFetchAtTime === 'function'
                    ? subHelpers.needsAiWindowFetchAtTime(sourceCues, translatedMap, null, session.failedCueIds, safeSec, { prefetchMarginSec: 15, behindTriggerSec: 2 })
                    : true;
                if (cueAtPlayheadUntranslated) {
                    showMiniControlNotice(`✨ ${formatClockBrief(safeSec)} · ${ui.aiStatusTranslating}`, false, langMeta.short, 2400);
                }
            } else {
                for (let b = 0; b < newBatches.length; b += 1) {
                    const nb = { ...newBatches[b], priority: false };
                    enqueueBatch(nb, false);
                }
            }
            diagnostics.record(
                'gemini',
                `Long-video ${isSeek ? 'seek' : 'prefetch'} @ ${formatClockBrief(safeSec)} [${formatClockBrief(win.startSec)}..${formatClockBrief(win.endSec)}]: +${newBatches.length} batches`
            );
            startBackgroundWorkers();
            return true;
        };

        if (pendingBatches.length === 0) {
            activeUsingAi = true;
            loadedLang = targetLang;
            loadedResolvedLang = concreteTargetLang;
            isGenerating = false;
            if (isLongVideo) activeLongVideoAiSession = session;
            applyTranslatedMapToActiveState(sourceCues, sourceSegments, translatedMap, targetProfile, speakerTagMap, spokenTextMap, videoId);
            turnOffNativeYouTubeCC();
            const isAllCached = translatedMap.size >= sourceCues.length;
            rememberAiCache(cacheKey, { map: translatedMap, speakerTags: speakerTagMap, spokenTexts: spokenTextMap, speakerRoster: sharedSpeakerRoster, complete: isAllCached }, true);
            showMiniControlNotice(ui.aiStatusLoaded, true, langMeta.short);
            updateUI();
            return true;
        }

        // 1. Translate priority window around current playback position FIRST (~2-3s).
        //    If the 60s RPM window is temporarily full, serve YouTube aligned subtitles immediately
        //    so the screen is never blank, wait for reset, and auto-upgrade to Gemini AI!
        const prioBatch = pendingBatches[0];
        addCueIdsToSet(prioBatch, session.inFlightCueIds);
        let prioResp;
        let temporaryFallbackShown = false;
        try {
            prioResp = await makeBatchRequest(prioBatch, true);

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
        } finally {
            removeCueIdsFromSet(prioBatch, session.inFlightCueIds);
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
        if (prioResp.speakerRoster) {
            const mergedPrioRoster = mergeSpeakerRosterStrings(sharedSpeakerRoster, prioResp.speakerRoster);
            if (mergedPrioRoster && mergedPrioRoster !== sharedSpeakerRoster) {
                sharedSpeakerRoster = mergedPrioRoster;
                activeSpeakerRoster = sharedSpeakerRoster;
                if (lookaheadClusterer && lookaheadClusterer.aiAnchorMemory && typeof lookaheadClusterer.aiAnchorMemory.setRosterHint === 'function') {
                    lookaheadClusterer.aiAnchorMemory.setRosterHint(activeSpeakerRoster);
                }
                console.info('[Fix YouTube Subtitles] AI Speaker Roster:', sharedSpeakerRoster);
                diagnostics.record('ai-speaker', `Roster: ${sharedSpeakerRoster}`);
            }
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
        if (isLongVideo) activeLongVideoAiSession = session;
        applyTranslatedMapToActiveState(sourceCues, sourceSegments, translatedMap, targetProfile, speakerTagMap, spokenTextMap, videoId);
        turnOffNativeYouTubeCC();
        isGenerating = false;
        showMiniControlNotice(ui.aiStatusLoaded, true, langMeta.short);
        updateUI();

        const initialTail = pendingBatches.slice(1);
        const postPrioVid = document.querySelector('video');
        const postPrioSec = (postPrioVid && Number.isFinite(postPrioVid.currentTime)) ? postPrioVid.currentTime : currentSec;
        const userJumpedDuringPrio = isLongVideo && Math.abs(postPrioSec - currentSec) > 60;
        if (userJumpedDuringPrio) {
            rememberAiCache(cacheKey, { map: translatedMap, speakerTags: speakerTagMap, spokenTexts: spokenTextMap, speakerRoster: sharedSpeakerRoster, complete: false }, true);
            session.ensureWindowAt(postPrioSec, { isSeek: true });
            return true;
        }
        if (initialTail.length === 0) {
            aiBackgroundRunToken = 0;
            const isCompleteNow = translatedMap.size >= sourceCues.length;
            rememberAiCache(cacheKey, { map: translatedMap, speakerTags: speakerTagMap, spokenTexts: spokenTextMap, speakerRoster: sharedSpeakerRoster, complete: isCompleteNow }, true);
            return true;
        }

        rememberAiCache(cacheKey, { map: translatedMap, speakerTags: speakerTagMap, spokenTexts: spokenTextMap, speakerRoster: sharedSpeakerRoster, complete: false }, true);
        for (let bi = 0; bi < initialTail.length; bi += 1) {
            enqueueBatch(initialTail[bi], false);
        }
        startBackgroundWorkers();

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
        clearActiveLongVideoAiSession();
        const langMeta = getLanguageMeta(settings.targetLang);
        const startVideoId = getCurrentVideoId();
        currentVideoId = startVideoId;
        const isStaleRun = () => genToken !== activeGenerateRunToken || (startVideoId && getCurrentVideoId() !== startVideoId);

        isGenerating = true;
        saveSettings({ subtitlesVisible: true });
        if (isAiModeReady()) {
            showStatusBanner(ui.aiStatusTranslating, 0, false, { isGemini: true });
        } else {
            showStatusBanner(`⏳ ${ui.statusFetching}`);
        }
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
                } else if (errKey === 'captions_warming' && startVideoId) {
                    // Keep listening for late /api/timedtext arrival (or manual native CC click) and
                    // schedule one quiet auto-retry when auto-dub / dubbing is active.
                    const retryAlreadyScheduled = pendingCaptionRetryVideoId === startVideoId;
                    pendingCaptionRetryVideoId = startVideoId;
                    if (!retryAlreadyScheduled && settings.voiceDubEnabled && !forceReload) {
                        if (pendingCaptionRetryTimer) clearTimeout(pendingCaptionRetryTimer);
                        pendingCaptionRetryTimer = setTimeout(() => {
                            pendingCaptionRetryTimer = null;
                            if (
                                pendingCaptionRetryVideoId === startVideoId
                                && !isGenerating
                                && activeCues.length === 0
                                && !isYouTubeAdPlaying()
                                && getCurrentVideoId() === startVideoId
                                && settings.voiceDubEnabled
                            ) {
                                generateNativeSubtitles(true);
                            }
                        }, 2600);
                    }
                }
                return;
            }
            clearPendingCaptionRetry();

            const capturedUrlInfo = (() => {
                try {
                    const u = new URL(timedTextResult);
                    return {
                        lang: (u.searchParams.get('lang') || '').toLowerCase(),
                        kind: (u.searchParams.get('kind') || '').toLowerCase()
                    };
                } catch (_e) {
                    return { lang: '', kind: '' };
                }
            })();
            const resolvedTargetCheck = isAutoLanguageCode(settings.targetLang)
                ? ''
                : resolveLanguageCode(settings.targetLang, DEFAULT_PRIMARY_LANG);
            const mayBeLocaleSubtitleOverride = Boolean(
                capturedUrlInfo.lang &&
                capturedUrlInfo.kind !== 'asr' &&
                resolvedTargetCheck &&
                isSameLangCode(capturedUrlInfo.lang, resolvedTargetCheck)
            );
            const playerMeta = (isAutoLanguageCode(settings.targetLang) || mayBeLocaleSubtitleOverride || capturedUrlInfo.kind === 'asr')
                ? await resolvePlayerResponseMetaAsync(startVideoId)
                : getPagePlayerMeta(startVideoId);
            if (isStaleRun()) return;

            const preferredTimedTextUrl = upgradeAsrUrlToManualTrack(timedTextResult, playerMeta);
            const usingUpgradedManual = preferredTimedTextUrl !== timedTextResult;
            const targetInfo = buildTargetTimedTextUrl(preferredTimedTextUrl, settings.targetLang, playerMeta);
            lastIsTranslated = targetInfo.isTranslated;
            lastSourceLang = targetInfo.origLang || '';
            lastVideoAudioLang = (playerMeta && playerMeta.audioLang)
                ? playerMeta.audioLang
                : (capturedUrlInfo.kind === 'asr' && capturedUrlInfo.lang ? capturedUrlInfo.lang : '');
            lastMultiTrackUnconfirmedAudio = Boolean(!lastVideoAudioLang && playerMeta && playerMeta.hasMultipleCaptionTracks);
            const resolvedInitialLang = isAutoLanguageCode(settings.targetLang)
                ? resolveLanguageCode(targetInfo.resolvedLang || targetInfo.origLang, DEFAULT_PRIMARY_LANG)
                : resolveLanguageCode(settings.targetLang, DEFAULT_PRIMARY_LANG);

            // Optional Gemini AI path: translate clean original-language cues while keeping 100% original ms timing
            if (isAiModeReady() && targetInfo.isTranslated) {
                let activeSourceUrl = buildSourceTimedTextUrl(preferredTimedTextUrl);
                let srcRes = await fetchYouTubeResource(activeSourceUrl);
                if (isStaleRun()) return;
                let srcBody = srcRes.ok ? await srcRes.text() : '';
                if (isStaleRun()) return;
                if ((!srcRes.ok || !srcBody) && usingUpgradedManual) {
                    activeSourceUrl = buildSourceTimedTextUrl(timedTextResult);
                    srcRes = await fetchYouTubeResource(activeSourceUrl);
                    if (isStaleRun()) return;
                    srcBody = srcRes.ok ? await srcRes.text() : '';
                    if (isStaleRun()) return;
                }
                if (!srcRes.ok) {
                    timedTextResult = await captureTimedTextUrl(startVideoId, true);
                    if (isStaleRun()) return;
                    if (typeof timedTextResult !== 'string') {
                        showStatusBanner(`❌ ${ui.statusNoNetwork}`, 4500);
                        return;
                    }
                    const retryPreferredUrl = upgradeAsrUrlToManualTrack(timedTextResult, playerMeta);
                    srcRes = await fetchYouTubeResource(buildSourceTimedTextUrl(retryPreferredUrl));
                    if (isStaleRun()) return;
                    srcBody = srcRes.ok ? await srcRes.text() : '';
                    if (isStaleRun()) return;
                    if ((!srcRes.ok || !srcBody) && retryPreferredUrl !== timedTextResult) {
                        srcRes = await fetchYouTubeResource(buildSourceTimedTextUrl(timedTextResult));
                        if (isStaleRun()) return;
                        srcBody = srcRes.ok ? await srcRes.text() : '';
                        if (isStaleRun()) return;
                    }
                    if (!srcRes.ok) throw new Error(`HTTP ${srcRes.status}`);
                }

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
            let fetched = await fetchCaptionPair(preferredTimedTextUrl, settings.targetLang, playerMeta);
            if (isStaleRun()) return;
            let textBody = fetched.targetRes.ok ? await fetched.targetRes.text() : '';
            if (isStaleRun()) return;
            if ((!fetched.targetRes.ok || !textBody) && usingUpgradedManual) {
                fetched = await fetchCaptionPair(timedTextResult, settings.targetLang, playerMeta);
                if (isStaleRun()) return;
                textBody = fetched.targetRes.ok ? await fetched.targetRes.text() : '';
                if (isStaleRun()) return;
            }
            if (!fetched.targetRes.ok) {
                // Retry fresh capture once in case cached PO token expired
                timedTextResult = await captureTimedTextUrl(startVideoId, true);
                if (isStaleRun()) return;
                if (typeof timedTextResult !== 'string') {
                    showStatusBanner(`❌ ${ui.statusNoNetwork}`, 4500);
                    return;
                }
                const retryPreferredYtUrl = upgradeAsrUrlToManualTrack(timedTextResult, playerMeta);
                fetched = await fetchCaptionPair(retryPreferredYtUrl, settings.targetLang, playerMeta);
                if (isStaleRun()) return;
                textBody = fetched.targetRes.ok ? await fetched.targetRes.text() : '';
                if (isStaleRun()) return;
                if ((!fetched.targetRes.ok || !textBody) && retryPreferredYtUrl !== timedTextResult) {
                    fetched = await fetchCaptionPair(timedTextResult, settings.targetLang, playerMeta);
                    if (isStaleRun()) return;
                    textBody = fetched.targetRes.ok ? await fetched.targetRes.text() : '';
                    if (isStaleRun()) return;
                }
                if (!fetched.targetRes.ok) throw new Error(`HTTP ${fetched.targetRes.status}`);
            }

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
        const n = segments ? segments.length : 0;
        if (n === 0) return -1;
        let lo = 0;
        let hi = n - 1;
        let ans = -1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (segments[mid].start <= currentTime) {
                ans = mid;
                lo = mid + 1;
            } else {
                hi = mid - 1;
            }
        }
        if (ans === -1) return -1;
        // Scan a small backwards neighborhood in case an earlier segment overlaps currentTime
        let earliest = -1;
        for (let i = ans; i >= 0 && (ans - i) <= 4; i -= 1) {
            const seg = segments[i];
            if (currentTime >= seg.start && currentTime <= seg.end) {
                earliest = i;
            } else if (seg.end < currentTime - 1.5) {
                break;
            }
        }
        return earliest;
    }

    function findActiveCueIndex(cues, currentTime) {
        return findActiveSegmentIndex(cues, currentTime);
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

    let cachedPlayerWidthPx = 960;
    let cachedPlayerWidthNode = null;
    let cachedPlayerWidthAtMs = 0;
    const karaokeBreakCache = new Map();

    function getSubtitleMaxLinePx(playerNode, fontPx, isDual) {
        const nowMs = Date.now();
        if (playerNode && (playerNode !== cachedPlayerWidthNode || (nowMs - cachedPlayerWidthAtMs) >= 450)) {
            const w = playerNode.clientWidth;
            if (w > 0) cachedPlayerWidthPx = w;
            cachedPlayerWidthNode = playerNode;
            cachedPlayerWidthAtMs = nowMs;
        }
        const pW = cachedPlayerWidthPx || 960;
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
        if (!visibleWords || visibleWords.length < 2 || !maxLinePx) return new Set();
        const bucketPx = Math.round(maxLinePx / 16) * 16;
        let wordsSig = `${fontPx}|${bucketPx}|${isCjk ? 1 : 0}|`;
        for (let i = 0; i < visibleWords.length; i += 1) {
            const w = visibleWords[i];
            wordsSig += `${w.word || ''}${w.newlineBefore ? '\n' : (w.spaceBefore ? ' ' : '')}\u0001`;
        }
        const cachedBreaks = karaokeBreakCache.get(wordsSig);
        if (cachedBreaks) return cachedBreaks;
        const breaks = new Set();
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
        if (totalW <= bucketPx) {
            if (karaokeBreakCache.size > 120) karaokeBreakCache.clear();
            karaokeBreakCache.set(wordsSig, breaks);
            return breaks;
        }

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
        if (karaokeBreakCache.size > 120) karaokeBreakCache.clear();
        karaokeBreakCache.set(wordsSig, breaks);
        return breaks;
    }

    function computeKaraokeKeyOnly(visibleWords, currentTime, profile, collapseNewlines = false, maxLinePx = 0, fontPx = 24) {
        const isCjk = profile && profile.wordMode === 'cjk';
        const autoBreaks = collapseNewlines
            ? computeKaraokeBreakSet(visibleWords, fontPx, maxLinePx, isCjk)
            : new Set();
        const keyParts = [];
        for (let i = 0; i < visibleWords.length; i += 1) {
            const w = visibleWords[i];
            let state = '0';
            if (currentTime >= w.start && currentTime <= w.end) state = '1';
            else if (currentTime > w.end) state = '2';
            keyParts.push(w.word + ':' + state);
        }
        if (autoBreaks.size > 0) {
            keyParts.push('@' + Array.from(autoBreaks).join(','));
        }
        keyParts.push(settings.wordLookupEnabled ? 'wl:1' : 'wl:0');
        return { key: keyParts.join('|'), autoBreaks };
    }

    function buildKaraokeFragment(visibleWords, currentTime, profile, collapseNewlines = false, maxLinePx = 0, fontPx = 24, precomputedBreaks = null) {
        const keyParts = [];
        const frag = document.createDocumentFragment();
        const isCjk = profile && profile.wordMode === 'cjk';
        const autoBreaks = precomputedBreaks || (collapseNewlines
            ? computeKaraokeBreakSet(visibleWords, fontPx, maxLinePx, isCjk)
            : new Set());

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
        const { key, autoBreaks } = computeKaraokeKeyOnly(visibleWords, currentTime, profile, true, maxLinePx, fontPx);
        if (key !== lastKaraokeKey) {
            const { frag } = buildKaraokeFragment(visibleWords, currentTime, profile, true, maxLinePx, fontPx, autoBreaks);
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
                    : (seg.words = computeWordTimings(seg.text, seg.start, seg.end, primaryProfile));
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

    /**
     * Renders millisecond-aligned Gemini Live Translate subtitles (plain, karaoke, or dual
     * with original spoken inputText) directly onto the YouTube video overlay.
     */
    function renderLiveSubtitle(textEl, primaryProfile, dualEnabledNow, effectivePrimary, currentTime, playerNode) {
        const expectedPrefix = getActiveLiveSegKeyPrefix();
        if (liveMergedSubtitlePrefix !== expectedPrefix) {
            rebuildMergedLiveSubtitleCues();
        }
        const cues = liveMergedSubtitleCues;
        const cueIdx = findActiveCueIndex(cues, currentTime);
        if (cueIdx === -1) {
            if (textEl.style.visibility !== 'hidden') hideText(textEl);
            lastDualRenderKey = '';
            lastKaraokeKey = '';
            lastPlainRenderKey = '';
            if (transcriptPanel && transcriptPanel.isOpen()) {
                transcriptPanel.updateActiveIndex(-1);
            }
            return;
        }

        const cue = cues[cueIdx];
        const rawSecText = dualEnabledNow && cue.secondaryText ? cue.secondaryText : '';
        if (rawSecText) {
            lastPlainRenderKey = '';
            const dualProfile = getLangProfile(normalizeDualLang(settings.dualLang, effectivePrimary));
            const primaryMaxPx = getSubtitleMaxLinePx(playerNode, settings.fontSize, true);
            let primaryFrag = null;
            let primaryPlain = '';
            let primaryKey = '';
            let hasPrimary = false;

            if (settings.subtitleMode === 'karaoke') {
                const words = (cue.words && cue.words.length > 0)
                    ? cue.words
                    : computeWordTimings(cue.text, cue.start, cue.end, primaryProfile);
                if (words.length > 0) {
                    const dispWords = applyContinuationEllipsisToWords(cues, cueIdx, words, Boolean(settings.continuationEllipsis));
                    const built = buildKaraokeFragment(getVisibleWordWindow(dispWords, currentTime), currentTime, primaryProfile, true, primaryMaxPx, settings.fontSize);
                    primaryFrag = built.frag;
                    primaryKey = `lk:${liveSubtitleVersion}:${cueIdx}:${built.key}`;
                    hasPrimary = true;
                }
            }
            if (!hasPrimary && cue.text) {
                const dispCueText = formatDisplayCueText(cues, cueIdx, Boolean(settings.continuationEllipsis));
                primaryPlain = wrapLineSnugly(dispCueText, settings.fontSize, primaryMaxPx, primaryProfile);
                primaryKey = `lp:${liveSubtitleVersion}:${cueIdx}:${primaryPlain}`;
                hasPrimary = Boolean(primaryPlain);
            }

            const secScale = normalizeDualScale(settings.dualSecondaryScale);
            const secFontPx = Math.max(11, Math.round(settings.fontSize * (secScale / 100)));
            const secMaxPx = getSubtitleMaxLinePx(playerNode, secFontPx, true);
            const secText = wrapLineSnugly(rawSecText, secFontPx, secMaxPx, dualProfile);
            const order = normalizeDualOrder(settings.dualOrder);
            const secColor = normalizeHexColor(settings.dualSecondaryColor, STORAGE_DEFAULTS.dualSecondaryColor);
            const widthBucket = Math.round(primaryMaxPx / 16);
            const wlFlag = settings.wordLookupEnabled ? 1 : 0;
            const dualKey = `live|${liveSubtitleVersion}|${order}|${secColor}|${secScale}|${settings.fontSize}|${widthBucket}|${wlFlag}|${primaryKey}|${secText}`;

            if (dualKey !== lastDualRenderKey) {
                lastDualRenderKey = dualKey;
                lastKaraokeKey = '';
                textEl.dataset.fysRenderedKey = '';
                const stack = document.createElement('div');
                stack.className = 'fys-dual-stack';
                const useLookup = Boolean(settings.wordLookupEnabled && wordLookup && typeof wordLookup.renderClickableText === 'function');
                const secondaryLangCode = normalizeDualLang(settings.dualLang, effectivePrimary);

                let primaryDiv = null;
                if (hasPrimary) {
                    primaryDiv = document.createElement('div');
                    primaryDiv.className = 'fys-dual-line fys-dual-primary';
                    primaryDiv.dir = primaryProfile.dir;
                    if (primaryFrag) primaryDiv.appendChild(primaryFrag);
                    else if (useLookup) wordLookup.renderClickableText(primaryDiv, primaryPlain, cue.text || primaryPlain, effectivePrimary);
                    else primaryDiv.textContent = primaryPlain;
                }

                const secDiv = document.createElement('div');
                secDiv.className = 'fys-dual-line fys-dual-secondary';
                secDiv.dir = dualProfile.dir;
                secDiv.style.color = secColor;
                secDiv.style.fontSize = `${secFontPx}px`;
                if (useLookup) wordLookup.renderClickableText(secDiv, secText, rawSecText, secondaryLangCode);
                else secDiv.textContent = secText;

                if (order === 'secondary-top') {
                    stack.appendChild(secDiv);
                    if (primaryDiv) stack.appendChild(primaryDiv);
                } else {
                    if (primaryDiv) stack.appendChild(primaryDiv);
                    stack.appendChild(secDiv);
                }

                textEl.textContent = '';
                textEl.appendChild(stack);
            }
            textEl.style.textAlign = 'center';
            showTextEl(textEl, true);
        } else {
            lastDualRenderKey = '';
            const maxLinePx = getSubtitleMaxLinePx(playerNode, settings.fontSize, false);
            if (settings.subtitleMode === 'karaoke') {
                lastPlainRenderKey = '';
                textEl.style.textAlign = 'center';
                const words = (cue.words && cue.words.length > 0)
                    ? cue.words
                    : computeWordTimings(cue.text, cue.start, cue.end, primaryProfile);
                if (words.length > 0) {
                    const dispWords = applyContinuationEllipsisToWords(cues, cueIdx, words, Boolean(settings.continuationEllipsis));
                    const windowWords = getVisibleWordWindow(dispWords, currentTime);
                    renderKaraokeDom(textEl, windowWords, currentTime, primaryProfile, maxLinePx, settings.fontSize);
                    showTextEl(textEl, false);
                } else {
                    const dispSegText = formatDisplayCueText(cues, cueIdx, Boolean(settings.continuationEllipsis));
                    showText(textEl, wrapLineSnugly(dispSegText, settings.fontSize, maxLinePx, primaryProfile), cue.text);
                }
            } else {
                const widthBucket = Math.round(maxLinePx / 16);
                const plainKey = `live|${liveSubtitleVersion}|${cueIdx}|${settings.fontSize}|${widthBucket}|${settings.continuationEllipsis ? 1 : 0}|${settings.wordLookupEnabled ? 1 : 0}|${effectivePrimary}`;
                if (plainKey !== lastPlainRenderKey) {
                    lastPlainRenderKey = plainKey;
                    textEl.style.textAlign = 'center';
                    const dispText = formatDisplayCueText(cues, cueIdx, Boolean(settings.continuationEllipsis));
                    const currentLine = dispText ? wrapLineSnugly(dispText, settings.fontSize, maxLinePx, primaryProfile) : '';
                    if (currentLine) {
                        showText(textEl, currentLine, cue.text || dispText);
                    } else {
                        hideText(textEl);
                    }
                }
                lastKaraokeKey = '';
            }
        }

        if (transcriptPanel && transcriptPanel.isOpen()) {
            transcriptPanel.updateActiveIndex(cueIdx);
        }
    }

    //----------------------------------------
    // EXPERIMENTAL TURKISH NEURAL VOICE DUBBING & VOCAL-POCKET DUCKING
    //----------------------------------------
    function detectVoiceDubSupport() {
        if (typeof compat.isFirefoxRuntime === 'function' && compat.isFirefoxRuntime()) return true;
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
    let supportsLocalTts = !(typeof compat.isFirefoxRuntime === 'function' && compat.isFirefoxRuntime());
    function enforceAiOnlyDubbingState() {
        if (supportsLocalTts) return;
        if (settings.dubVocalRemoval) {
            settings.dubVocalRemoval = false;
            appliedDubVocalRemoval = false;
        }
        if (!settings.dubLiveTranslate) {
            settings.dubLiveTranslate = true;
            appliedDubLiveTranslate = true;
        }
    }
    if (supportsVoiceDubbing && typeof sendDubMessage === 'function') {
        sendDubMessage({ type: 'DUB_GET_CAPABILITIES' }).then((caps) => {
            if (!caps || !caps.ok) return;
            const nextLocal = Boolean(caps.supportsLocalTts);
            if (nextLocal !== supportsLocalTts) {
                supportsLocalTts = nextLocal;
                enforceAiOnlyDubbingState();
                if (typeof updateUI === 'function') updateUI();
            }
        }).catch(() => { });
    }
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
    let appliedDubLiveTranslate = false;
    let liveTranslateRunEpoch = 0;
    let liveTranslateStatusText = '';
    let liveCachedVideoKey = '';
    let liveCachedVideoVid = '';
    let liveCachedVideoIsTranslated = false;
    let liveSegments = [];
    let liveUnCaptionedCursorSec = -1;
    let liveActiveSegKey = '';
    let liveActiveSegStartSec = -1;
    let liveActiveSegEndSec = -1;
    const MAX_LIVE_PREFETCH_KEYS = 600;
    const livePrefetchedSegKeys = new Set();
    const liveReadySegKeys = new Set();
    const liveInFlightSegKeys = new Set();
    const liveFailedSegKeys = new Set();
    const liveDispatchedSegKeys = new Set();
    const liveDispatchedCueIndices = new Set();
    const MAX_LIVE_DISPATCHED_SPANS = 240;
    const liveDispatchedSpans = [];
    const liveRetryCountMap = new Map();
    const liveSubtitleCuesByKey = new Map();
    let liveMergedSubtitleCues = [];
    let liveMergedSubtitlePrefix = '';
    let liveSubtitleVersion = 0;
    let liveRetryTimer = null;
    let liveRateCooldownUntilMs = 0;
    let liveAutoPausedForWarmup = false;
    let liveInternalPauseInProgress = false;
    let liveInternalPauseAtMs = 0;
    let liveInternalPlayInProgress = false;
    let liveWarmupBypassed = false;
    let liveWarmupStartedMs = 0;
    let liveWaitForCuesStartMs = 0;
    let liveLastWarmupNoticeKey = '';
    let dubLiveHasStartedOnce = false;
    let dubWarmupLockPulseTimer = null;
    let liveMseMaxCoveredEndSec = 0;
    let liveMseLastGrowthMs = 0;
    let lastLiveOffscreenSessionId = '';
    let dubPausedAtWallMs = 0;
    let lastVideoPlayAtMs = 0;
    let dubAllowLateReplayCueIdx = -1;
    let liveLastPruneSec = -1;
    let livePendingForceRestart = false;
    let liveSeekAnchorSec = -1;
    let liveSeekPrunedAnchorSec = -1;
    let liveSpeakerAnalysisInFlight = false;
    let liveSpeakerAnalysisEpoch = 0;
    let liveSpeakerAnalysisStartedMs = 0;
    let liveSpeakerAnalysisConsecFails = 0;
    const liveAnalyzedRanges = [];
    let liveAudioAlignInFlight = false;
    let liveAudioAlignEpoch = 0;
    let liveAudioAlignStartedMs = 0;
    let liveAudioAlignConsecFails = 0;
    let liveAudioAlignCooldownUntilMs = 0;
    let liveAudioAlignPermanentError = false;
    let liveAudioAlignRetryTimer = null;
    const liveAudioAlignedRanges = [];
    const liveAudioAlignedWindows = [];
    const liveVoiceAnchorSamples = new Map();
    const liveAiTagVoiceMap = new Map();
    let liveSingleLockedVoice = '';
    let liveEffectiveCues = [];
    const MAX_LIVE_DUB_TRACE = 260;
    const liveDubTrace = [];
    const MAX_CHRONO_LOG_ENTRIES = 50000;
    const liveChronoLog = [];
    let liveChronoSeq = 0;
    let lastChronoSubKey = '';

    function formatChronoVideoMs(sec) {
        if (!Number.isFinite(sec) || sec < 0) return '--:--.---';
        const totalMs = Math.round(sec * 1000);
        const mins = Math.floor(totalMs / 60000);
        const secs = Math.floor((totalMs % 60000) / 1000);
        const ms = totalMs % 1000;
        return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
    }

    /**
     * Records a lossless, millisecond-timestamped chronological event (wall clock + video clock)
     * with optional full multi-line details (API prompts, raw model outputs, speaker turns, video actions).
     */
    function recordChronoEvent(category, summary, details = null, videoTimeOverride = NaN) {
        if (!category && !summary) return;
        const now = new Date();
        const wallStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}.${String(now.getMilliseconds()).padStart(3, '0')}`;
        let vidT = Number(videoTimeOverride);
        if (!Number.isFinite(vidT)) {
            const vEl = (typeof document !== 'undefined') ? document.querySelector('video') : null;
            vidT = (vEl && Number.isFinite(vEl.currentTime)) ? vEl.currentTime : NaN;
        }
        const vidStr = formatChronoVideoMs(vidT);
        liveChronoSeq += 1;
        const seqStr = String(liveChronoSeq).padStart(5, '0');
        let entry = `[${wallStr}] [VID ${vidStr}] [#${seqStr}] [${String(category || 'INFO').toUpperCase()}] ${String(summary || '')}`;
        if (Array.isArray(details) && details.length > 0) {
            const indented = details
                .filter((d) => d !== null && d !== undefined && String(d).length > 0)
                .map((d) => String(d).split('\n').map((ln) => `    | ${ln}`).join('\n'))
                .join('\n');
            if (indented) entry += `\n${indented}`;
        } else if (typeof details === 'string' && details.length > 0) {
            entry += `\n${details.split('\n').map((ln) => `    | ${ln}`).join('\n')}`;
        }
        liveChronoLog.push(entry);
        if (liveChronoLog.length > MAX_CHRONO_LOG_ENTRIES) {
            liveChronoLog.shift();
        }
    }

    function recordLiveDubEvent(line) {
        if (!line) return;
        liveDubTrace.push(String(line));
        if (liveDubTrace.length > MAX_LIVE_DUB_TRACE) {
            liveDubTrace.shift();
        }
    }
    let liveSpeakerDirector = (SpeakerDetectorApi && SpeakerDetectorApi.LiveSpeakerVoiceDirector)
        ? new SpeakerDetectorApi.LiveSpeakerVoiceDirector(settings.dubGenderMode, settings.dubLiveSpeakerCount)
        : null;

    function getSegmentAudioBounds(seg) {
        if (!seg) return { startSec: 0, endSec: 0 };
        const a0 = Number.isFinite(seg.audioStartSec) ? seg.audioStartSec : seg.start;
        const a1 = Number.isFinite(seg.audioEndSec) ? seg.audioEndSec : seg.end;
        if (a1 - a0 >= 0.45) return { startSec: a0, endSec: a1 };
        return { startSec: seg.start, endSec: seg.end };
    }

    function extractSegmentAudioSlice16k(seg) {
        const b = getSegmentAudioBounds(seg);
        return extractLiveAudioSlice16k(b.startSec, b.endSec);
    }

    function normalizeDubLiveVoiceMode(raw) {
        if (raw === 'charon' || raw === 'aoede') return raw;
        return 'auto_studio';
    }

    function normalizeDubLiveModel(_raw) {
        return 'gemini-4-live';
    }

    function getDubLiveModelLabel(_raw) {
        return 'Gemini 4 Live';
    }

    function normalizeDubLiveScriptMode(raw) {
        if (raw === 'text_only') return 'text_only';
        return 'guided';
    }

    function normalizeDubLiveSpeakerCount(raw) {
        return raw === 'single' ? 'single' : 'multi';
    }

    const LIVE_STUDIO_VOICE_CATALOG = [
        { id: 'Charon', gender: 'male', trait: 'Tok Bariton' },
        { id: 'Fenrir', gender: 'male', trait: 'Dinamik Genç' },
        { id: 'Puck', gender: 'male', trait: 'Canlı Tenor' },
        { id: 'Orus', gender: 'male', trait: 'Kararlı Bariton' },
        { id: 'Algenib', gender: 'male', trait: 'Derin Bas' },
        { id: 'Alnilam', gender: 'male', trait: 'Güçlü Tok' },
        { id: 'Enceladus', gender: 'male', trait: 'Bilge Derin' },
        { id: 'Iapetus', gender: 'male', trait: 'Sıcak Orta' },
        { id: 'Algieba', gender: 'male', trait: 'Akıcı Sıcak' },
        { id: 'Umbriel', gender: 'male', trait: 'Rahat Doğal' },
        { id: 'Schedar', gender: 'male', trait: 'Net Anlatıcı' },
        { id: 'Achird', gender: 'male', trait: 'Genç Enerjik' },
        { id: 'Rasalgethi', gender: 'male', trait: 'Olgun Ciddi' },
        { id: 'Zubenelgenubi', gender: 'male', trait: 'Hızlı Net' },
        { id: 'Pulcherrima', gender: 'male', trait: 'Belirgin Net' },
        { id: 'Aoede', gender: 'female', trait: 'Sıcak Doğal' },
        { id: 'Kore', gender: 'female', trait: 'Olgun Net' },
        { id: 'Leda', gender: 'female', trait: 'Genç Tatlı' },
        { id: 'Zephyr', gender: 'female', trait: 'Hafif Canlı' },
        { id: 'Achernar', gender: 'female', trait: 'Yumuşak Sıcak' },
        { id: 'Despina', gender: 'female', trait: 'Zarif Yumuşak' },
        { id: 'Laomedeia', gender: 'female', trait: 'Neşeli Genç' },
        { id: 'Autonoe', gender: 'female', trait: 'Parlak Genç' },
        { id: 'Callirrhoe', gender: 'female', trait: 'Dengeli Net' },
        { id: 'Erinome', gender: 'female', trait: 'Ciddi Olgun' },
        { id: 'Gacrux', gender: 'female', trait: 'Güçlü Olgun' },
        { id: 'Sulafat', gender: 'female', trait: 'Samimi Sıcak' },
        { id: 'Vindemiatrix', gender: 'female', trait: 'Sakin Yumuşak' }
    ];
    const LIVE_STUDIO_VOICE_BY_LOWER = new Map(LIVE_STUDIO_VOICE_CATALOG.map((v) => [v.id.toLowerCase(), v.id]));
    let liveSingleVoiceFilter = 'all';
    let livePreviewVoiceId = '';
    let livePreviewState = 'idle'; // 'idle' | 'loading' | 'playing'

    function normalizeDubLiveSingleVoice(raw) {
        const key = String(raw || '').trim().toLowerCase();
        if (!key) return '';
        return LIVE_STUDIO_VOICE_BY_LOWER.get(key) || '';
    }

    function stopLiveStudioVoicePreview() {
        livePreviewVoiceId = '';
        livePreviewState = 'idle';
        sendDubMessage({ type: 'DUB_LIVE_VOICE_PREVIEW_STOP' });
        updateUI();
    }

    function previewLiveStudioVoice(voiceIdRaw) {
        const voiceId = normalizeDubLiveSingleVoice(voiceIdRaw);
        if (!voiceId) return;
        if (livePreviewVoiceId === voiceId && (livePreviewState === 'loading' || livePreviewState === 'playing')) {
            stopLiveStudioVoicePreview();
            return;
        }
        const apiKeys = getOrderedApiKeys();
        livePreviewVoiceId = voiceId;
        livePreviewState = 'loading';
        updateUI();
        const targetLang = getEffectivePrimaryLang() || 'tr';
        const targetMeta = getLanguageMeta(targetLang);
        const sampleScript = targetLang.startsWith('tr')
            ? 'Merhaba, ben bu sesle dublaj yapacağım. Tonumu buradan dinleyebilirsin.'
            : 'Hello, this is a voice sample for your video dubbing.';
        sendDubMessage({
            type: 'DUB_LIVE_VOICE_PREVIEW',
            voiceName: voiceId,
            apiKeys,
            targetLang,
            targetLangName: (targetMeta && targetMeta.englishName) || '',
            guidedScript: sampleScript,
            dubGain: normalizeDubVolume(settings.dubVolume) / 100,
            liveModel: normalizeDubLiveModel(settings.dubLiveModel)
        }).then((res) => {
            if (livePreviewVoiceId !== voiceId) return;
            if (res && res.ok) {
                livePreviewState = 'playing';
                updateUI();
            } else {
                livePreviewVoiceId = '';
                livePreviewState = 'idle';
                updateUI();
                if (res && res.error && !res.aborted) {
                    showMiniControlNotice(`Örnek ses: ${String(res.error).slice(0, 72)}`, false, 'LIVE', 2800);
                }
            }
        }).catch(() => {
            if (livePreviewVoiceId === voiceId) {
                livePreviewVoiceId = '';
                livePreviewState = 'idle';
                updateUI();
            }
        });
    }

    function renderDubLiveSingleVoiceList() {
        const listEl = document.getElementById('fysDubLiveSingleVoiceList');
        if (!listEl) return;
        const prevScrollTop = listEl.scrollTop;
        const activeVoice = getEffectiveDubSingleVoice();
        listEl.textContent = '';

        // 1) Automatic option row
        const autoRow = el('div', {
            className: `fys-dub-sv-row${!activeVoice ? ' active' : ''}`
        }, [
            el('button', {
                type: 'button',
                className: 'fys-dub-sv-select',
                'aria-pressed': String(!activeVoice)
            }, [
                el('span', { className: 'fys-dub-sv-gender auto', textContent: 'O' }),
                el('span', { className: 'fys-dub-sv-info' }, [
                    el('span', { className: 'fys-dub-sv-name', textContent: 'Otomatik' }),
                    el('span', { className: 'fys-dub-sv-trait', textContent: 'Ses profiline göre akıllı seçim' })
                ])
            ])
        ]);
        autoRow.firstChild.addEventListener('click', (e) => {
            e.stopPropagation();
            applyDubLiveSingleVoice('', true);
        });
        listEl.appendChild(autoRow);

        for (let i = 0; i < LIVE_STUDIO_VOICE_CATALOG.length; i += 1) {
            const v = LIVE_STUDIO_VOICE_CATALOG[i];
            if (liveSingleVoiceFilter !== 'all' && v.gender !== liveSingleVoiceFilter) continue;
            const isSelected = activeVoice === v.id;
            const isThisPreview = livePreviewVoiceId === v.id;
            const isLoading = isThisPreview && livePreviewState === 'loading';
            const isPlaying = isThisPreview && livePreviewState === 'playing';
            const selectBtn = el('button', {
                type: 'button',
                className: 'fys-dub-sv-select',
                'aria-pressed': String(isSelected)
            }, [
                el('span', {
                    className: `fys-dub-sv-gender ${v.gender}`,
                    textContent: v.gender === 'female' ? 'K' : 'E'
                }),
                el('span', { className: 'fys-dub-sv-info' }, [
                    el('span', { className: 'fys-dub-sv-name', textContent: v.id }),
                    el('span', { className: 'fys-dub-sv-trait', textContent: v.trait })
                ])
            ]);
            selectBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                applyDubLiveSingleVoice(v.id, true);
            });
            const playBtn = el('button', {
                type: 'button',
                className: `fys-dub-sv-play${isLoading ? ' loading' : (isPlaying ? ' playing' : '')}`,
                title: isPlaying ? 'Örnek sesi durdur' : `${v.id} sesini dinle`,
                'aria-label': isPlaying ? 'Örnek sesi durdur' : `${v.id} sesini dinle`,
                textContent: isLoading ? '…' : (isPlaying ? '■' : '▶')
            });
            playBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                previewLiveStudioVoice(v.id);
            });
            listEl.appendChild(el('div', {
                className: `fys-dub-sv-row${isSelected ? ' active' : ''}`
            }, [selectBtn, playBtn]));
        }
        listEl.scrollTop = prevScrollTop;
    }

    /**
     * When opening Channel Settings with a previously chosen fixed voice, switches the voice
     * filter tab to that voice's gender (instead of "Tümü (28)") and marks the list to scroll
     * directly to the selected voice row.
     */
    function prepareChannelVoiceFocus() {
        const chProf = getCurrentChannelProfile();
        const activeVoice = chProf && chProf.singleVoice ? String(chProf.singleVoice).trim() : '';
        if (!activeVoice) {
            channelVoiceFilter = 'all';
            pendingChannelVoiceFocusScroll = false;
            return;
        }
        const catalog = typeof LIVE_STUDIO_VOICE_CATALOG !== 'undefined' ? LIVE_STUDIO_VOICE_CATALOG : [];
        const voiceMeta = catalog.find((v) => v && v.id === activeVoice);
        channelVoiceFilter = (voiceMeta && (voiceMeta.gender === 'male' || voiceMeta.gender === 'female'))
            ? voiceMeta.gender
            : 'all';
        pendingChannelVoiceFocusScroll = true;
    }

    /**
     * Renders the 28-voice Gemini HD studio voice selector inside the per-channel settings view
     * (only shown when this channel's speaker mode is set to Single Speaker).
     */
    function renderChannelVoiceList() {
        const listEl = document.getElementById('fysChVoiceList');
        if (!listEl || typeof LIVE_STUDIO_VOICE_CATALOG === 'undefined') return;
        const prevScrollTop = listEl.scrollTop;
        const chProf = getCurrentChannelProfile();
        const activeVoice = chProf.singleVoice || '';
        listEl.textContent = '';

        const autoRow = el('div', {
            className: `fys-dub-sv-row${!activeVoice ? ' active' : ''}`
        }, [
            el('button', {
                type: 'button',
                className: 'fys-dub-sv-select',
                'aria-pressed': String(!activeVoice)
            }, [
                el('span', { className: 'fys-dub-sv-gender auto', textContent: 'O' }),
                el('span', { className: 'fys-dub-sv-info' }, [
                    el('span', { className: 'fys-dub-sv-name', textContent: 'Otomatik' }),
                    el('span', { className: 'fys-dub-sv-trait', textContent: 'Genel ayarı / akıllı seçimi kullan' })
                ])
            ])
        ]);
        autoRow.firstChild.addEventListener('click', (e) => {
            e.stopPropagation();
            updateCurrentChannelProfile({ speakerCount: 'single', singleVoice: '' });
        });
        listEl.appendChild(autoRow);

        let selectedRowEl = null;
        for (let i = 0; i < LIVE_STUDIO_VOICE_CATALOG.length; i += 1) {
            const v = LIVE_STUDIO_VOICE_CATALOG[i];
            if (channelVoiceFilter !== 'all' && v.gender !== channelVoiceFilter) continue;
            const isSelected = activeVoice === v.id;
            const isThisPreview = livePreviewVoiceId === v.id;
            const isLoading = isThisPreview && livePreviewState === 'loading';
            const isPlaying = isThisPreview && livePreviewState === 'playing';
            const selectBtn = el('button', {
                type: 'button',
                className: 'fys-dub-sv-select',
                'aria-pressed': String(isSelected)
            }, [
                el('span', {
                    className: `fys-dub-sv-gender ${v.gender}`,
                    textContent: v.gender === 'female' ? 'K' : 'E'
                }),
                el('span', { className: 'fys-dub-sv-info' }, [
                    el('span', { className: 'fys-dub-sv-name', textContent: v.id }),
                    el('span', { className: 'fys-dub-sv-trait', textContent: v.trait })
                ])
            ]);
            selectBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                updateCurrentChannelProfile({ speakerCount: 'single', singleVoice: v.id });
            });
            const playBtn = el('button', {
                type: 'button',
                className: `fys-dub-sv-play${isLoading ? ' loading' : (isPlaying ? ' playing' : '')}`,
                title: isPlaying ? 'Örnek sesi durdur' : `${v.id} sesini dinle`,
                'aria-label': isPlaying ? 'Örnek sesi durdur' : `${v.id} sesini dinle`,
                textContent: isLoading ? '…' : (isPlaying ? '■' : '▶')
            });
            playBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                previewLiveStudioVoice(v.id);
            });
            const rowEl = el('div', {
                className: `fys-dub-sv-row${isSelected ? ' active' : ''}`
            }, [selectBtn, playBtn]);
            if (isSelected) selectedRowEl = rowEl;
            listEl.appendChild(rowEl);
        }

        if (pendingChannelVoiceFocusScroll) {
            pendingChannelVoiceFocusScroll = false;
            if (selectedRowEl) {
                const centerSelectedRow = () => {
                    if (!listEl.isConnected || !selectedRowEl.isConnected) return;
                    const rowTop = selectedRowEl.offsetTop - listEl.offsetTop;
                    const targetTop = Math.max(0, rowTop - Math.max(0, (listEl.clientHeight - selectedRowEl.offsetHeight) / 2));
                    listEl.scrollTop = targetTop;
                };
                centerSelectedRow();
                if (typeof requestAnimationFrame === 'function') {
                    requestAnimationFrame(centerSelectedRow);
                }
            } else {
                listEl.scrollTop = 0;
            }
        } else {
            listEl.scrollTop = prevScrollTop;
        }
    }

    const ALL_FEMALE_STUDIO_VOICES = new Set([
        'Aoede', 'Kore', 'Leda', 'Zephyr',
        'Achernar', 'Despina', 'Laomedeia', 'Autonoe', 'Callirrhoe', 'Erinome', 'Gacrux', 'Sulafat', 'Vindemiatrix'
    ]);

    function isFemaleStudioVoiceName(vName) {
        const clean = String(vName || '').trim();
        if (!clean) return false;
        if (SpeakerDetectorApi && typeof SpeakerDetectorApi.isFemaleStudioVoice === 'function') {
            return SpeakerDetectorApi.isFemaleStudioVoice(clean);
        }
        return ALL_FEMALE_STUDIO_VOICES.has(clean);
    }

    function lookupRosterEntryByTag(aiTag) {
        const tag = String(aiTag || '').trim().toUpperCase();
        if (tag && activeSpeakerRoster) {
            const re = new RegExp(`(?:^|[;|,\\n])\\s*${tag}\\s*=\\s*([^;|\\n]+)`, 'i');
            const m = re.exec(activeSpeakerRoster);
            if (m && m[1]) return m[1].trim();
        }
        return '';
    }

    function getOrAssignAiTagStudioVoice(aiTagRaw, genderHint = '', extraTraitText = '', acousticsObs = null, suggestedVoice = '') {
        let tag = String(aiTagRaw || '').trim().toUpperCase();
        if (!tag || tag === 'SKIP') return '';
        // If the AI roster explicitly caps speakers of this gender (e.g. M1 only, or M1..M3 on Corridor Crew),
        // never allocate a phantom extra studio voice (e.g. M2/Orus on 1-male or M4/Puck on 3-male roster).
        const tagNumMatch = /^([MF])([2-9])$/.exec(tag);
        if (tagNumMatch) {
            const gForTag = tagNumMatch[1] === 'F' ? 'female' : 'male';
            const tagNum = Number(tagNumMatch[2]);
            const maxIdx = getRosterMaxIndexForGender(gForTag);
            if (maxIdx > 0 && tagNum > maxIdx) {
                tag = `${tagNumMatch[1]}${maxIdx === 1 ? 1 : maxIdx}`;
            }
        }
        if (liveAiTagVoiceMap.has(tag)) return liveAiTagVoiceMap.get(tag);
        const malePool = (SpeakerDetectorApi && Array.isArray(SpeakerDetectorApi.LIVE_MALE_STUDIO_VOICES) && SpeakerDetectorApi.LIVE_MALE_STUDIO_VOICES.length > 0)
            ? SpeakerDetectorApi.LIVE_MALE_STUDIO_VOICES
            : ['Charon', 'Fenrir', 'Puck', 'Orus'];
        const femalePool = (SpeakerDetectorApi && Array.isArray(SpeakerDetectorApi.LIVE_FEMALE_STUDIO_VOICES) && SpeakerDetectorApi.LIVE_FEMALE_STUDIO_VOICES.length > 0)
            ? SpeakerDetectorApi.LIVE_FEMALE_STUDIO_VOICES
            : ['Aoede', 'Kore', 'Leda', 'Zephyr'];
        const isFemale = tag.startsWith('F') || genderHint === 'female';
        const isUnresolvedGenderTag = tag.startsWith('S') && genderHint !== 'female' && genderHint !== 'male';
        const genderStr = isFemale ? 'female' : 'male';
        const pool = isFemale ? femalePool : malePool;
        const usedVoices = new Set();
        liveAiTagVoiceMap.forEach((v) => usedVoices.add(v));

        const cleanSuggested = String(suggestedVoice || '').trim();
        if (cleanSuggested && pool.includes(cleanSuggested) && !usedVoices.has(cleanSuggested)) {
            if (!isUnresolvedGenderTag) liveAiTagVoiceMap.set(tag, cleanSuggested);
            return cleanSuggested;
        }

        const rosterDesc = lookupRosterEntryByTag(tag);
        const combinedHint = [rosterDesc, extraTraitText].filter(Boolean).join(' ').trim();
        let chosen = '';
        if (SpeakerDetectorApi && typeof SpeakerDetectorApi.inferVoiceTraitProfile === 'function' && typeof SpeakerDetectorApi.pickBestStudioVoiceForProfile === 'function') {
            const trait = SpeakerDetectorApi.inferVoiceTraitProfile({
                gender: genderStr,
                textHint: combinedHint,
                acoustics: acousticsObs
            });
            if (trait) {
                chosen = SpeakerDetectorApi.pickBestStudioVoiceForProfile(genderStr, trait, usedVoices);
            }
        }
        if (!chosen) {
            const numMatch = /([1-8])$/.exec(tag);
            const idxHint = numMatch ? Math.max(0, Number(numMatch[1]) - 1) : 0;
            chosen = pool[idxHint % pool.length];
            if (usedVoices.has(chosen)) {
                for (let i = 0; i < pool.length; i += 1) {
                    if (!usedVoices.has(pool[i])) {
                        chosen = pool[i];
                        break;
                    }
                }
            }
        }
        if (!isUnresolvedGenderTag) {
            liveAiTagVoiceMap.set(tag, chosen);
        }
        return chosen;
    }

    function getDubLiveScriptModeLabel(raw) {
        const m = normalizeDubLiveScriptMode(raw);
        if (m === 'guided') return 'Altyazı + Duygu';
        if (m === 'text_only') return 'Yalnızca Metin';
        return 'Sesli Çeviri';
    }

    function usesExtensionSubsForLive() {
        return normalizeDubLiveScriptMode(settings.dubLiveScriptMode) !== 'audio' && activeCues.length > 0;
    }

    function canUseLiveAudioSubtitleAlign() {
        if (!supportsVoiceDubbing || !settings.voiceDubEnabled || !settings.dubLiveTranslate) return false;
        if (!usesExtensionSubsForLive() || !isAiModeReady()) return false;
        // Single-speaker mode has no multi-speaker diarization to perform; skip heavy 15-40s multimodal
        // AUDIO_ALIGN WAV calls so already-translated subtitles start dubbing in seconds.
        if (getEffectiveDubSpeakerCount() === 'single') return false;
        if (normalizeDubLiveScriptMode(settings.dubLiveScriptMode) === 'text_only') return false;
        if (!mseTimeline || typeof mseTimeline.extractSlice16k !== 'function') return false;
        if (liveAudioAlignPermanentError || liveAudioAlignConsecFails >= 6) return false;
        if (getOrderedApiKeys().length === 0) return false;
        if (typeof subHelpers.encodeFloat32ToWavBase64 !== 'function'
            || typeof subHelpers.normalizeAudioAlignedCues !== 'function'
            || typeof subHelpers.spliceAudioAlignedWindowCues !== 'function') {
            return false;
        }
        return true;
    }

    function isUsingPureAiSpeakerAlign() {
        return canUseLiveAudioSubtitleAlign();
    }

    function needsLiveAudioSubtitleAlign() {
        if (!canUseLiveAudioSubtitleAlign()) return false;
        if (liveAudioAlignCooldownUntilMs > 0 && Date.now() < liveAudioAlignCooldownUntilMs) return false;
        return true;
    }

    function isLiveRangeAudioAligned(startSec, endSec) {
        if (liveAudioAlignedRanges.length === 0) return false;
        const s0 = Number(startSec) || 0;
        const s1 = Number(endSec) || s0;
        for (let i = 0; i < liveAudioAlignedRanges.length; i += 1) {
            const r = liveAudioAlignedRanges[i];
            if (s0 >= r[0] - 0.15 && s1 <= r[1] + 0.15) return true;
        }
        return false;
    }

    function recordLiveAudioAlignedRange(startSec, endSec) {
        let s0 = Math.max(0, Number(startSec) || 0);
        const s1 = Math.max(s0, Number(endSec) || s0);
        if (s1 <= s0) return;
        // If a merged live segment straddles s0 (e.g. its first cue ended just before t-1.5s
        // so AUDIO_ALIGN started at its second cue), cover that straddling segment's start so
        // lookahead never permanently orphans it and deadlocks warmup.
        if (Array.isArray(liveSegments) && liveSegments.length > 0) {
            for (let i = 0; i < liveSegments.length; i += 1) {
                const seg = liveSegments[i];
                if (!seg || !Number.isFinite(seg.start) || !Number.isFinite(seg.end)) continue;
                if (seg.start < s0 && seg.end > s0 + 0.15 && seg.start >= s0 - 4.5) {
                    s0 = Math.max(0, seg.start);
                }
            }
        }
        liveAudioAlignedRanges.push([s0, s1]);
        liveAudioAlignedRanges.sort((a, b) => a[0] - b[0]);
        for (let i = 1; i < liveAudioAlignedRanges.length; i += 1) {
            if (liveAudioAlignedRanges[i][0] <= liveAudioAlignedRanges[i - 1][1] + 0.25) {
                liveAudioAlignedRanges[i - 1][1] = Math.max(liveAudioAlignedRanges[i - 1][1], liveAudioAlignedRanges[i][1]);
                liveAudioAlignedRanges.splice(i, 1);
                i -= 1;
            }
        }
        if (liveAudioAlignedRanges.length > 64) {
            liveAudioAlignedRanges.splice(0, liveAudioAlignedRanges.length - 64);
        }
    }

    function needsLiveSpeakerAnalysis() {
        if (!supportsVoiceDubbing || !settings.voiceDubEnabled || !settings.dubLiveTranslate) return false;
        // Pure AI speaker diarization + acoustic voice anchors own gender & speaker IDs whenever audio-align is active.
        if (isUsingPureAiSpeakerAlign()) return false;
        // Fixed single-speaker voice requires no local speaker diarization or gender probing.
        if (getEffectiveDubSpeakerCount() === 'single' && getEffectiveDubSingleVoice()) return false;
        if (liveSpeakerAnalysisConsecFails >= 2) return false;
        const mode = normalizeDubLiveVoiceMode(settings.dubLiveVoiceMode);
        if (mode !== 'auto_studio' && mode !== 'clone') return false;
        // Fallback path when audio-align is unavailable (e.g. text_only or permanently failed):
        // run MSE PyAnnote + WeSpeaker + ECAPA + speech-envelope analysis.
        return true;
    }

    function isLiveRangeAnalyzed(startSec, endSec) {
        if (liveAnalyzedRanges.length === 0) return false;
        const s0 = Number(startSec) || 0;
        const s1 = Number(endSec) || s0;
        for (let i = 0; i < liveAnalyzedRanges.length; i += 1) {
            const r = liveAnalyzedRanges[i];
            if (s0 >= r[0] - 0.15 && s1 <= r[1] + 0.15) return true;
        }
        return false;
    }

    function recordLiveAnalyzedRange(startSec, endSec) {
        const s0 = Math.max(0, Number(startSec) || 0);
        const s1 = Math.max(s0, Number(endSec) || s0);
        if (s1 <= s0) return;
        liveAnalyzedRanges.push([s0, s1]);
        liveAnalyzedRanges.sort((a, b) => a[0] - b[0]);
        for (let i = 1; i < liveAnalyzedRanges.length; i += 1) {
            if (liveAnalyzedRanges[i][0] <= liveAnalyzedRanges[i - 1][1] + 0.25) {
                liveAnalyzedRanges[i - 1][1] = Math.max(liveAnalyzedRanges[i - 1][1], liveAnalyzedRanges[i][1]);
                liveAnalyzedRanges.splice(i, 1);
                i -= 1;
            }
        }
        if (liveAnalyzedRanges.length > 64) {
            liveAnalyzedRanges.splice(0, liveAnalyzedRanges.length - 64);
        }
    }

    function normalizeLiveSpanText(text) {
        return String(text || '')
            .toLocaleLowerCase('tr-TR')
            .replace(/[^\p{L}\p{N}]+/gu, ' ')
            .trim();
    }

    function recordLiveDispatchedSpan(startSec, endSec, segKey, text) {
        const s = Number(startSec);
        const e = Number(endSec);
        if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return;
        const normText = normalizeLiveSpanText(text);
        for (let i = liveDispatchedSpans.length - 1; i >= 0; i -= 1) {
            if (liveDispatchedSpans[i].segKey === segKey) {
                liveDispatchedSpans.splice(i, 1);
            }
        }
        liveDispatchedSpans.push({ start: s, end: e, segKey: String(segKey || ''), normText });
        if (liveDispatchedSpans.length > MAX_LIVE_DISPATCHED_SPANS) {
            liveDispatchedSpans.splice(0, liveDispatchedSpans.length - MAX_LIVE_DISPATCHED_SPANS);
        }
    }

    function wasLiveSpanAlreadyDispatched(seg, text) {
        if (!seg || !Number.isFinite(seg.start) || !Number.isFinite(seg.end) || liveDispatchedSpans.length === 0) return false;
        const curStart = seg.start;
        const curEnd = seg.end;
        const curDur = Math.max(0.25, curEnd - curStart);
        const curNorm = normalizeLiveSpanText(text);
        for (let i = liveDispatchedSpans.length - 1; i >= 0; i -= 1) {
            const sp = liveDispatchedSpans[i];
            if (sp.end < curStart - 0.1) continue;
            const ov = Math.min(sp.end, curEnd) - Math.max(sp.start, curStart);
            if (ov < 0.25) continue;
            const spDur = Math.max(0.25, sp.end - sp.start);
            const covOfCur = ov / curDur;
            const ovRatio = ov / Math.min(curDur, spDur);
            if (covOfCur >= 0.72) return true;
            if (ovRatio >= 0.55 && curNorm && sp.normText && (curNorm === sp.normText || sp.normText.includes(curNorm) || curNorm.includes(sp.normText))) {
                return true;
            }
        }
        return false;
    }

    function pruneLiveDispatchedFromSec(fromSec = 0) {
        const anchor = Number(fromSec);
        if (!Number.isFinite(anchor) || anchor <= 0.25) {
            liveDispatchedSegKeys.clear();
            liveDispatchedCueIndices.clear();
            liveDispatchedSpans.length = 0;
            return;
        }
        // On a seek to anchor, forget only cues/segments at or after anchor so earlier cues don't replay unnecessarily
        for (const ci of Array.from(liveDispatchedCueIndices)) {
            const c = activeCues && activeCues[ci];
            if (!c || !Number.isFinite(c.end) || c.end >= anchor - 0.35) {
                liveDispatchedCueIndices.delete(ci);
            }
        }
        for (const k of Array.from(liveDispatchedSegKeys)) {
            const m = String(k).match(/\|s?(\d+)_(\d+)$/);
            const kEnd = m ? Number(m[2]) / 100 : Infinity;
            if (!Number.isFinite(kEnd) || kEnd >= anchor - 0.35) {
                liveDispatchedSegKeys.delete(k);
            }
        }
        for (let i = liveDispatchedSpans.length - 1; i >= 0; i -= 1) {
            const sp = liveDispatchedSpans[i];
            if (!sp || !Number.isFinite(sp.end) || sp.end >= anchor - 0.35) {
                liveDispatchedSpans.splice(i, 1);
            }
        }
    }

    function inferGenderFromAiTag(tagRaw) {
        const tag = String(tagRaw || '').trim().toUpperCase();
        if (!tag || tag === 'SKIP') return '';
        if (tag.startsWith('F') || tag.includes('FEMALE') || tag.includes('KADIN')) return 'female';
        if (tag.startsWith('M') || tag.includes('MALE') || tag.includes('ERKEK')) return 'male';
        return '';
    }

    function mergeSpeakerRosterStrings(baseRoster, incomingRoster) {
        const base = String(baseRoster || '').trim();
        const inc = String(incomingRoster || '').trim();
        if (!inc) return base.slice(0, 480);
        if (!base) return inc.slice(0, 480);
        const splitRe = /\s*[;\n]+\s*|\s*,\s*(?=[MFS][1-9]\s*=)/i;
        const existingKeys = new Set();
        const baseParts = base.split(splitRe).map((p) => p.trim()).filter(Boolean);
        for (let i = 0; i < baseParts.length; i += 1) {
            const eqIdx = baseParts[i].indexOf('=');
            if (eqIdx > 0) {
                const k = baseParts[i].slice(0, eqIdx).trim().toUpperCase();
                if (k) existingKeys.add(k);
            }
        }
        const additions = [];
        const incParts = inc.split(splitRe).map((p) => p.trim()).filter(Boolean);
        for (let i = 0; i < incParts.length; i += 1) {
            const eqIdx = incParts[i].indexOf('=');
            if (eqIdx <= 0) continue;
            const k = incParts[i].slice(0, eqIdx).trim().toUpperCase();
            if (k && !existingKeys.has(k)) {
                existingKeys.add(k);
                additions.push(incParts[i]);
            }
        }
        if (additions.length === 0) return base.slice(0, 480);
        return `${base}; ${additions.join('; ')}`.slice(0, 480);
    }

    function getRosterMaxIndexForGender(genderStr) {
        const prefix = genderStr === 'female' ? 'F' : (genderStr === 'male' ? 'M' : '');
        if (!prefix) return 0;
        const rosterStr = String(activeSpeakerRoster || '');
        if (!rosterStr || /\bS[1-8]\s*=/i.test(rosterStr)) return 0;
        const rosterRe = new RegExp(`\\b${prefix}([1-9])\\s*=`, 'gi');
        let maxIdx = 0;
        let rm;
        while ((rm = rosterRe.exec(rosterStr)) !== null) {
            const n = Number(rm[1]);
            if (n > maxIdx) maxIdx = n;
        }
        if (maxIdx === 0) return 0;
        if (typeof activeCues !== 'undefined' && Array.isArray(activeCues)) {
            const cueTagRe = new RegExp(`^${prefix}([1-9])$`);
            for (let i = 0; i < activeCues.length; i += 1) {
                const c = activeCues[i];
                if (!c || c.acousticCorrectedFrom) continue;
                const tg = String(c.aiSpeakerTag || '').trim().toUpperCase();
                if (!tg) continue;
                if (/^S[1-8]$/.test(tg)) return 0;
                const cm = cueTagRe.exec(tg);
                if (cm) {
                    const n = Number(cm[1]);
                    if (n > maxIdx) maxIdx = n;
                }
            }
        }
        return maxIdx;
    }

    function isRosterSingleOfGender(genderStr) {
        return getRosterMaxIndexForGender(genderStr) === 1;
    }

    function pickOppositeAiTag(targetGender, assigned, cueListRef) {
        const prefix = targetGender === 'female' ? 'F' : 'M';
        // Reuse the cluster's own already-bound same-gender AI tag (e.g. M2 Vivek) instead of collapsing onto M1,
        // unless the AI roster explicitly defines only 1 speaker of this gender (e.g. M1=Rob; F1=Jen).
        if (!isRosterSingleOfGender(targetGender) && assigned && assigned.boundAiTag && String(assigned.boundAiTag).toUpperCase().startsWith(prefix)) {
            return String(assigned.boundAiTag).toUpperCase();
        }
        const candidates = [];
        liveAiTagVoiceMap.forEach((_v, k) => {
            if (String(k).toUpperCase().startsWith(prefix)) candidates.push(String(k).toUpperCase());
        });
        if (candidates.length === 0 && Array.isArray(cueListRef)) {
            for (let i = 0; i < cueListRef.length; i += 1) {
                const tg = String((cueListRef[i] && cueListRef[i].aiSpeakerTag) || '').trim().toUpperCase();
                if (tg.startsWith(prefix) && !candidates.includes(tg)) {
                    candidates.push(tg);
                    if (candidates.length >= 2) break;
                }
            }
        }
        // Preserve a distinct 3rd narrator/host cluster when 2 main speakers already fill F1/M1,
        // unless the AI roster explicitly defines only 1 speaker of this gender (e.g. M1=Rob; F1=Jen).
        if (!isRosterSingleOfGender(targetGender) && assigned && assigned.speakerUid >= 3 && assigned.turnCount >= 1 && assigned.gender === targetGender && liveAiTagVoiceMap.size >= 2) {
            const altTag = `${prefix}2`;
            if (!liveAiTagVoiceMap.has(altTag) || candidates.length <= 1) {
                return altTag;
            }
        }
        return candidates[0] || `${prefix}1`;
    }

    /**
     * Reconciles a text-guessed AI speaker tag against clean PyAnnote+WeSpeaker+ECAPA+YIN
     * evidence so rapid banter errors (e.g. text guessing M1 for Zendaya) are overridden by actual voice acoustics.
     */
    function inferRosterAllowedGender() {
        const roster = String(activeSpeakerRoster || '').trim();
        // If ANY speaker in the roster or cues has an unconfirmed-gender tag (S1..S8, e.g. "S1=Jean (gender unconfirmed)"),
        // NEVER lock the video to single-gender mode — acoustics must be allowed to resolve S1 to female or male!
        if (/\bS[1-8]\s*=/i.test(roster)) return null;
        let hasM = /\bM[1-8]\s*=/i.test(roster);
        let hasF = /\bF[1-8]\s*=/i.test(roster);
        if (Array.isArray(activeCues)) {
            let taggedCount = 0;
            for (let i = 0; i < activeCues.length; i += 1) {
                const tg = String((activeCues[i] && activeCues[i].aiSpeakerTag) || '').trim().toUpperCase();
                if (!tg || tg === 'SKIP') continue;
                if (/^S[1-8]$/.test(tg)) return null;
                if (!hasM && !hasF) {
                    taggedCount += 1;
                    if (tg.startsWith('M')) hasM = true;
                    else if (tg.startsWith('F')) hasF = true;
                    if (hasM && hasF) return null;
                }
            }
            if (!hasM && !hasF && taggedCount < 3) return null;
        }
        if (hasM && !hasF) return 'male';
        if (hasF && !hasM) return 'female';
        return null;
    }

    /**
     * Resolves text-unconfirmed speaker tags (S1..S8, e.g. "S1=Jean (gender unconfirmed)") into canonical
     * F1..F8 / M1..M8 tags using clean PyAnnote + ECAPA + YIN turns BEFORE boundary snapping and prefetching.
     */
    function resolveUncertainSpeakerTagsFromAnalysis(cueListRef, analysis) {
        if (!Array.isArray(cueListRef) || cueListRef.length === 0 || !analysis || !Array.isArray(analysis.turns) || analysis.turns.length === 0) {
            return [];
        }
        const winStart = Number(analysis.winStartSec);
        const winEnd = Number(analysis.winEndSec);
        if (!Number.isFinite(winStart) || !Number.isFinite(winEnd)) return [];

        const statsByTag = new Map();
        for (let i = 0; i < cueListRef.length; i += 1) {
            const c = cueListRef[i];
            if (!c || !Number.isFinite(c.start) || !Number.isFinite(c.end)) continue;
            if (c.end < winStart - 0.1 || c.start > winEnd + 0.1) continue;
            const tg = String(c.aiSpeakerTag || '').trim().toUpperCase();
            if (!/^S[1-8]$/.test(tg)) continue;
            for (let ti = 0; ti < analysis.turns.length; ti += 1) {
                const tr = analysis.turns[ti];
                if (!tr || !Number.isFinite(tr.startSec) || !Number.isFinite(tr.endSec)) continue;
                if ((tr.overlapRatio || 0) > 0.35) continue;
                const ov = Math.min(c.end, tr.endSec) - Math.max(c.start, tr.startSec);
                if (ov < 0.55) continue;
                const lg = tr.genderLogit;
                const f0 = tr.yin && Number.isFinite(tr.yin.f0Hz) ? tr.yin.f0Hz : NaN;
                const vf = tr.yin && Number.isFinite(tr.yin.voicedFrames) ? tr.yin.voicedFrames : 0;
                const highF0 = Number.isFinite(f0) && f0 >= 225 && vf >= 6;
                let femW = 0;
                let maleW = 0;
                if (Number.isFinite(lg)) {
                    if (lg >= 2.15) femW += ov * 1.4;
                    else if (lg <= -0.45 && !highF0) maleW += ov * 1.4;
                }
                if (Number.isFinite(f0) && vf >= 8) {
                    if (f0 >= 188) femW += ov * 0.9;
                    else if (f0 <= 142) maleW += ov * 0.9;
                }
                if (femW === 0 && maleW === 0) continue;
                const cur = statsByTag.get(tg) || { femW: 0, maleW: 0, maxLg: -99, minLg: 99, f0Sum: 0, f0Cnt: 0 };
                cur.femW += femW;
                cur.maleW += maleW;
                if (Number.isFinite(lg)) {
                    cur.maxLg = Math.max(cur.maxLg, lg);
                    cur.minLg = Math.min(cur.minLg, lg);
                }
                if (Number.isFinite(f0) && vf >= 6) {
                    cur.f0Sum += f0;
                    cur.f0Cnt += 1;
                }
                statsByTag.set(tg, cur);
            }
        }
        if (statsByTag.size === 0) return [];

        const usedTags = new Set();
        for (let i = 0; i < cueListRef.length; i += 1) {
            const tg = String((cueListRef[i] && cueListRef[i].aiSpeakerTag) || '').trim().toUpperCase();
            if (/^[MF][1-8]$/.test(tg)) usedTags.add(tg);
        }
        liveAiTagVoiceMap.forEach((_v, k) => {
            if (/^[MF][1-8]$/.test(k)) usedTags.add(k);
        });

        const promotions = [];
        for (const [sTag, st] of statsByTag.entries()) {
            let resolvedGender = '';
            if (st.femW >= 0.95 && st.femW >= st.maleW * 1.65) resolvedGender = 'female';
            else if (st.maleW >= 0.95 && st.maleW >= st.femW * 1.65) resolvedGender = 'male';
            if (!resolvedGender) continue;
            const prefix = resolvedGender === 'female' ? 'F' : 'M';
            let canonicalTag = '';
            for (let n = 1; n <= 8; n += 1) {
                const cand = `${prefix}${n}`;
                if (!usedTags.has(cand)) {
                    canonicalTag = cand;
                    break;
                }
            }
            if (!canonicalTag) continue;
            usedTags.add(canonicalTag);

            for (let i = 0; i < cueListRef.length; i += 1) {
                if (cueListRef[i] && String(cueListRef[i].aiSpeakerTag || '').trim().toUpperCase() === sTag) {
                    cueListRef[i].aiSpeakerTag = canonicalTag;
                }
            }
            if (Array.isArray(activeCues) && activeCues !== cueListRef) {
                for (let i = 0; i < activeCues.length; i += 1) {
                    if (activeCues[i] && String(activeCues[i].aiSpeakerTag || '').trim().toUpperCase() === sTag) {
                        activeCues[i].aiSpeakerTag = canonicalTag;
                    }
                }
            }
            if (Array.isArray(liveSegments)) {
                for (let i = 0; i < liveSegments.length; i += 1) {
                    if (liveSegments[i] && String(liveSegments[i].aiSpeakerTag || '').trim().toUpperCase() === sTag) {
                        liveSegments[i].aiSpeakerTag = canonicalTag;
                    }
                }
            }
            if (activeSpeakerRoster) {
                const reRoster = new RegExp(`\\b${sTag}\\s*=`, 'gi');
                activeSpeakerRoster = activeSpeakerRoster.replace(reRoster, `${canonicalTag}=`);
            }
            liveAiTagVoiceMap.delete(sTag);
            promotions.push({
                fromTag: sTag,
                toTag: canonicalTag,
                gender: resolvedGender,
                lg: resolvedGender === 'female' ? st.maxLg : st.minLg,
                f0: st.f0Cnt > 0 ? Math.round(st.f0Sum / st.f0Cnt) : NaN
            });
        }
        if (promotions.length > 0) {
            syncLiveDirectorRosterConstraint();
        }
        return promotions;
    }

    function syncLiveDirectorRosterConstraint() {
        if (liveSpeakerDirector && typeof liveSpeakerDirector.setRosterGenderConstraint === 'function') {
            liveSpeakerDirector.setRosterGenderConstraint(inferRosterAllowedGender());
        }
    }

    function applyAcousticAiTagOverride(seg, rawAiTag, obs, assigned, cueListRef) {
        const cleanTag = String(rawAiTag || '').trim().toUpperCase();
        if (!seg || !obs || !cleanTag || cleanTag === 'SKIP' || !/^[MFS][1-8]$/.test(cleanTag)) {
            return { tag: cleanTag, overridden: false };
        }
        if (seg.acousticOverrideFrom) {
            return { tag: cleanTag, overridden: false };
        }
        // Short unaligned intra-cue [S:...] split replies (e.g. "-Jean." inside a 10s parent cue) have
        // character-proportional start/end timestamps that can sit away from actual word onset; trust the explicit [S:...] tag
        // unless acoustic boundary snapping has already locked the turn onto its true spoken audio span.
        const fcCheck = (Array.isArray(cueListRef) && Array.isArray(seg.cueIndices) && seg.cueIndices.length === 1)
            ? cueListRef[seg.cueIndices[0]]
            : null;
        const isWeakSpeakerAligned = Boolean(seg.weakSpeakerAlign || (fcCheck && fcCheck.weakSpeakerAlign));
        if ((seg.audioAligned || (fcCheck && fcCheck.audioAligned)) && !isWeakSpeakerAligned) {
            return { tag: cleanTag, overridden: false };
        }
        if (fcCheck && Number.isFinite(fcCheck.splitTurnIndex)) {
            const wordCnt = String(seg.text || fcCheck.text || '').trim().split(/\s+/).filter(Boolean).length;
            const isMiddleProportionalTurn = Number.isFinite(fcCheck.splitTurnTotal)
                && fcCheck.splitTurnTotal >= 3
                && fcCheck.splitTurnIndex > 0
                && fcCheck.splitTurnIndex < fcCheck.splitTurnTotal - 1;
            if (
                (wordCnt <= 1 && (seg.dur || 0) <= 1.25) ||
                (isMiddleProportionalTurn && (seg.dur || 0) <= 1.50 && wordCnt <= 3) ||
                (!fcCheck.speechAligned && ((seg.dur || 0) <= 1.35 || wordCnt <= 1))
            ) {
                return { tag: cleanTag, overridden: false };
            }
        }
        // Guard against unsplit multi-segment PyAnnote turns bleeding from an adjacent opposite-speaker turn
        // (e.g. Vivek 104..108.3s + [S:F1] Jean 108.3..112.1s merged into one 7.5s TURN#1): never overwrite
        // an explicit [S:...] turn or neighbor-contrasted cue using a turn that extends >1.25s across the boundary.
        const segDurEst = Math.max(0.3, (seg.end || 0) - (seg.start || 0));
        const turnBleedLeft = Math.max(0, (seg.start || 0) - (Number(obs.startSec) || 0));
        const turnBleedRight = Math.max(0, (Number(obs.endSec) || 0) - (seg.end || 0));
        if (fcCheck && Number.isFinite(fcCheck.splitTurnIndex) && (turnBleedLeft > 1.15 || turnBleedRight > 1.15)) {
            return { tag: cleanTag, overridden: false };
        }
        if (obs.isClean === false || (obs.cleanSec || 0) < 0.45 || (obs.overlapRatio || 0) > 0.35) {
            return { tag: cleanTag, overridden: false };
        }
        const aiGender = inferGenderFromAiTag(cleanTag);
        const isUnknownTag = /^S[1-8]$/.test(cleanTag);
        if (!aiGender && !isUnknownTag) return { tag: cleanTag, overridden: false };
        if (!isUnknownTag && Array.isArray(cueListRef) && Array.isArray(seg.cueIndices) && seg.cueIndices.length > 0) {
            const firstCi = seg.cueIndices[0];
            const lastCi = seg.cueIndices[seg.cueIndices.length - 1];
            const prevCueTag = firstCi > 0 && cueListRef[firstCi - 1] ? String(cueListRef[firstCi - 1].aiSpeakerTag || '').trim().toUpperCase() : '';
            const nextCueTag = lastCi + 1 < cueListRef.length && cueListRef[lastCi + 1] ? String(cueListRef[lastCi + 1].aiSpeakerTag || '').trim().toUpperCase() : '';
            const prevCueGen = inferGenderFromAiTag(prevCueTag);
            const nextCueGen = inferGenderFromAiTag(nextCueTag);
            if ((turnBleedLeft > 1.25 && prevCueGen && prevCueGen !== aiGender) || (turnBleedRight > 1.25 && nextCueGen && nextCueGen !== aiGender) || ((turnBleedLeft + turnBleedRight) > segDurEst + 1.8 && ((prevCueGen && prevCueGen !== aiGender) || (nextCueGen && nextCueGen !== aiGender)))) {
                return { tag: cleanTag, overridden: false };
            }
        }

        let femVotes = 0;
        let maleVotes = 0;
        const lg = obs.genderLogit;
        if (Number.isFinite(lg)) {
            if (lg >= 2.10) femVotes += 1;
            else if (lg <= -0.35) maleVotes += 1;
        }
        const f0 = obs.yin && Number.isFinite(obs.yin.f0Hz) ? obs.yin.f0Hz : NaN;
        const vf = obs.yin && Number.isFinite(obs.yin.voicedFrames) ? obs.yin.voicedFrames : 0;
        if (Number.isFinite(f0)) {
            if (f0 >= 182 && vf >= 8) femVotes += 1;
            else if (f0 <= 142 && vf >= 10) maleVotes += 1;
        }
        const hasStrongDir = Boolean(assigned && assigned.speakerUid > 0 && (assigned.confidence || 0) >= 0.60 && (assigned.gender === 'female' || assigned.gender === 'male'));
        if (hasStrongDir) {
            if (assigned.gender === 'female') femVotes += 1;
            else maleVotes += 1;
        }

        const isAudioAlignedCue = Boolean(
            (seg.audioAligned || (fcCheck && fcCheck.audioAligned))
            && !seg.weakSpeakerAlign
            && !(fcCheck && fcCheck.weakSpeakerAlign)
        );
        // For text-only guessed cues (when AUDIO_ALIGN did not run), a single clean, high-confidence ECAPA
        // turn with non-contradictory F0 (e.g. contralto female voice f0=169Hz with lg=+3.45) is strong
        // enough to earn the second vote and override a text-guessed opposite-gender tag.
        if (!isAudioAlignedCue && (obs.cleanSec || 0) >= 0.85 && (obs.overlapRatio || 0) <= 0.12 && Number.isFinite(lg)) {
            if (maleVotes === 0 && lg >= 2.95 && (!Number.isFinite(f0) || f0 >= 152)) {
                femVotes += 1;
            } else if (femVotes === 0 && lg <= -2.60 && (!Number.isFinite(f0) || f0 <= 152)) {
                maleVotes += 1;
            }
        }
        let targetGender = isUnknownTag
            ? ((femVotes >= 2 && maleVotes === 0) ? 'female' : ((maleVotes >= 2 && femVotes === 0) ? 'male' : ''))
            : ((aiGender === 'male' && femVotes >= 2 && maleVotes === 0)
                ? 'female'
                : ((aiGender === 'female' && maleVotes >= 2 && femVotes === 0) ? 'male' : ''));
        // High-pitched energetic men (e.g. Vivek f0=221Hz with ECAPA lg=+0.04) must never flip M->F without positive ECAPA support;
        // husky/contralto women on short turns (e.g. Jennifer Lawrence "On my feet." 1.0s f0=154Hz) must never flip F->M
        // when pitch is above male baritone range (>144Hz) or PyAnnote window cluster consensus already confirms female.
        if (!isUnknownTag) {
            if (targetGender && obs.clsConsensusGender && obs.clsConsensusGender === aiGender) {
                targetGender = '';
            }
            if (targetGender === 'male' && Number.isFinite(f0) && f0 > 144 && (obs.cleanSec || 0) < 2.2) {
                targetGender = '';
            }
            if (Number.isFinite(lg)) {
                if (targetGender === 'female' && lg < 1.20) targetGender = '';
                if (targetGender === 'male' && lg > -0.45) targetGender = '';
            }
        }
        // When multimodal Gemini ALREADY listened directly to the 16 kHz audio (`audioAligned: true`),
        // require overwhelming clean unanimous acoustic evidence before flipping opposite gender (protecting
        // high-pitched female phrases like f0=275Hz where ECAPA misfires negative logit), while keeping
        // WeSpeaker same-gender identity separation (reconcileSameGenderAiTag, e.g. M1 Charlie vs M2 Vivek) 100% active.
        if (isAudioAlignedCue && !isUnknownTag && targetGender) {
            const strongAudioAlignedMtoF = Boolean(
                targetGender === 'female'
                && (obs.cleanSec || 0) >= 0.70
                && (obs.overlapRatio || 0) <= 0.15
                && Number.isFinite(lg) && lg >= 2.60
                && Number.isFinite(f0) && f0 >= 195 && vf >= 8
            );
            const strongAudioAlignedFtoM = Boolean(
                targetGender === 'male'
                && (obs.cleanSec || 0) >= 0.70
                && (obs.overlapRatio || 0) <= 0.18
                && !(Number.isFinite(f0) && f0 >= 200)
                && (
                    (Number.isFinite(lg) && lg <= -1.65)
                    || (Number.isFinite(lg) && lg <= -0.55 && Number.isFinite(f0) && f0 <= 194 && vf >= 8 && hasStrongDir && assigned.gender === 'male')
                )
            );
            if (!strongAudioAlignedMtoF && !strongAudioAlignedFtoM) {
                targetGender = '';
            }
        }

        let newTag = '';
        let sameGenderReconciled = null;
        const isTagAllowedByRosterCap = (candTag, genderKey) => {
            const maxForG = getRosterMaxIndexForGender(genderKey);
            if (maxForG <= 0) return true;
            const mIdx = /^[MF]([1-9])$/i.exec(String(candTag || '').trim());
            return !mIdx || Number(mIdx[1]) <= maxForG;
        };
        if (targetGender) {
            newTag = pickOppositeAiTag(targetGender, assigned, cueListRef);
            if (
                newTag
                && !isRosterSingleOfGender(targetGender)
                && liveSpeakerDirector
                && typeof liveSpeakerDirector.reconcileSameGenderAiTag === 'function'
                && assigned
                && assigned.speakerUid > 0
                && assigned.gender === targetGender
            ) {
                const postReconciled = liveSpeakerDirector.reconcileSameGenderAiTag(assigned.speakerUid, newTag, obs);
                if (postReconciled && postReconciled.tag && isTagAllowedByRosterCap(postReconciled.tag, targetGender)) {
                    newTag = postReconciled.tag;
                    if (!liveAiTagVoiceMap.has(newTag)) {
                        getOrAssignAiTagStudioVoice(newTag, targetGender, '', obs && obs.yin, postReconciled.studioVoiceName || '');
                    }
                }
            }
        } else if (
            !isRosterSingleOfGender(aiGender)
            && liveSpeakerDirector
            && typeof liveSpeakerDirector.reconcileSameGenderAiTag === 'function'
            && assigned
            && assigned.speakerUid > 0
            && assigned.gender === aiGender
        ) {
            // Reconcile distinct same-gender speakers (e.g. M1 Charlie vs M2 Vivek) when WeSpeaker
            // clearly separates the turn's cluster from the already-bound M1/F1 cluster, without ever
            // inventing phantom tags beyond the explicit AI roster count (e.g. M4 on a 3-male M1..M3 roster).
            sameGenderReconciled = liveSpeakerDirector.reconcileSameGenderAiTag(assigned.speakerUid, cleanTag, obs);
            if (
                sameGenderReconciled
                && sameGenderReconciled.tag
                && sameGenderReconciled.tag !== cleanTag
                && isTagAllowedByRosterCap(sameGenderReconciled.tag, aiGender)
            ) {
                newTag = sameGenderReconciled.tag;
                if (!liveAiTagVoiceMap.has(newTag)) {
                    const newTagGender = inferGenderFromAiTag(newTag);
                    getOrAssignAiTagStudioVoice(newTag, newTagGender, '', obs && obs.yin, sameGenderReconciled.studioVoiceName || '');
                }
            }
        }
        if (!newTag || newTag === cleanTag) return { tag: cleanTag, overridden: false };

        seg.acousticOverrideFrom = cleanTag;
        seg.aiSpeakerTag = newTag;
        if (seg.speakerSplit || seg.wasSplit) {
            return {
                tag: newTag,
                overridden: true,
                fromTag: cleanTag,
                lg,
                f0,
                dirGender: assigned ? assigned.gender : '',
                dirConf: assigned ? (assigned.confidence || 0) : 0
            };
        }
        const idxs = Array.isArray(seg.cueIndices) ? seg.cueIndices : [];
        for (let i = 0; i < idxs.length; i += 1) {
            const ci = idxs[i];
            if (Array.isArray(cueListRef) && cueListRef[ci]) {
                if (!cueListRef[ci].acousticCorrectedFrom) cueListRef[ci].acousticCorrectedFrom = cleanTag;
                cueListRef[ci].aiSpeakerTag = newTag;
            }
            if (Array.isArray(activeCues) && activeCues !== cueListRef) {
                // Both activeCues and cueListRef are post-expansion arrays of identical length; index 1-to-1 by ci
                // (never use 1-based pre-expansion parentCueIndex, which would overwrite unrelated earlier cues!).
                if (activeCues.length === (Array.isArray(cueListRef) ? cueListRef.length : 0) && activeCues[ci]) {
                    if (!activeCues[ci].acousticCorrectedFrom) activeCues[ci].acousticCorrectedFrom = cleanTag;
                    activeCues[ci].aiSpeakerTag = newTag;
                }
            }
        }
        return {
            tag: newTag,
            overridden: true,
            fromTag: cleanTag,
            lg,
            f0,
            dirGender: assigned ? assigned.gender : '',
            dirConf: assigned ? (assigned.confidence || 0) : 0
        };
    }

    function lookupRosterSpeakerLabel(aiTag, resolvedGender, acousticsObs = null) {
        const tag = String(aiTag || '').trim().toUpperCase();
        const entry = lookupRosterEntryByTag(tag);
        const acStyle = (SpeakerDetectorApi && typeof SpeakerDetectorApi.describeVoiceStyleFromAcoustics === 'function' && acousticsObs)
            ? SpeakerDetectorApi.describeVoiceStyleFromAcoustics(acousticsObs, resolvedGender)
            : '';
        if (entry) {
            return acStyle && !/[()]/.test(entry)
                ? `${tag} (${entry}, ${acStyle})`
                : `${tag} (${entry})`;
        }
        if (acStyle) return acStyle;
        if (tag && resolvedGender) return `${tag} (${resolvedGender})`;
        return resolvedGender || tag || '';
    }

    function resolveLiveSegmentVoiceMeta(seg) {
        const mode = normalizeDubLiveVoiceMode(settings.dubLiveVoiceMode);
        const gMode = normalizeDubGenderMode(settings.dubGenderMode);
        const speakerCountMode = getEffectiveDubSpeakerCount();
        normalizeDubLiveModel(settings.dubLiveModel);
        const usesGeneralLive = true;
        const chosenSingleVoice = speakerCountMode === 'single'
            ? getEffectiveDubSingleVoice()
            : '';
        if (chosenSingleVoice) {
            const singleGender = ALL_FEMALE_STUDIO_VOICES.has(chosenSingleVoice) ? 'female' : 'male';
            return {
                voiceName: chosenSingleVoice,
                expectedGender: singleGender,
                expectedGenderConfidence: 1.0,
                fallbackVoiceName: chosenSingleVoice,
                speakerLabel: singleGender
            };
        }
        if (mode === 'charon') {
            return { voiceName: 'Charon', expectedGender: 'male', expectedGenderConfidence: 1.0, fallbackVoiceName: 'Charon', speakerLabel: 'male' };
        }
        if (mode === 'aoede') {
            return { voiceName: 'Aoede', expectedGender: 'female', expectedGenderConfidence: 1.0, fallbackVoiceName: 'Aoede', speakerLabel: 'female' };
        }

        const cueListRef = (Array.isArray(liveEffectiveCues) && liveEffectiveCues.length > 0) ? liveEffectiveCues : activeCues;
        const firstCueObj = (seg && Array.isArray(seg.cueIndices) && seg.cueIndices.length > 0) ? cueListRef[seg.cueIndices[0]] : null;
        // On acoustically split segments (speakerSplit), never fall back to the parent cue's cleared aiSpeakerTag.
        let aiTag = (seg && seg.speakerSplit)
            ? String(seg.aiSpeakerTag || '').trim().toUpperCase()
            : String((seg && seg.aiSpeakerTag) || (firstCueObj && firstCueObj.aiSpeakerTag) || '').trim().toUpperCase();
        const dashPrevAiTag = (!aiTag && firstCueObj && firstCueObj.dashPrevAiTag)
            ? String(firstCueObj.dashPrevAiTag).trim().toUpperCase()
            : '';

        const assigned = (liveSpeakerDirector && seg && seg.speakerUid)
            ? liveSpeakerDirector.getAssignmentForSpeaker(seg.speakerUid)
            : (liveSpeakerDirector && typeof liveSpeakerDirector.getLastAssignment === 'function'
                ? liveSpeakerDirector.getLastAssignment()
                : null);

        if (speakerCountMode === 'multi' && gMode === 'auto' && seg && seg.speakerObs && aiTag) {
            const corr = applyAcousticAiTagOverride(seg, aiTag, seg.speakerObs, assigned, cueListRef);
            if (corr && corr.tag) aiTag = corr.tag;
        }

        const segAcoustics = (seg && seg.speakerObs && seg.speakerObs.yin) ? seg.speakerObs.yin : null;
        const splitConfirmedGen = (seg && seg.speakerSplit && (seg.splitDetectedGender === 'female' || seg.splitDetectedGender === 'male'))
            ? seg.splitDetectedGender
            : '';
        if (!aiTag && splitConfirmedGen && speakerCountMode === 'multi' && gMode === 'auto') {
            const compatAssigned = (assigned && assigned.gender === splitConfirmedGen) ? assigned : null;
            aiTag = pickOppositeAiTag(splitConfirmedGen, compatAssigned, cueListRef);
        }
        const obsGender = splitConfirmedGen || ((seg && seg.speakerObs && Number.isFinite(seg.speakerObs.genderLogit))
            ? (seg.speakerObs.genderLogit >= 2.05 ? 'female' : (seg.speakerObs.genderLogit <= 0.40 ? 'male' : ''))
            : '');
        const hasHardOppositeNeural = Boolean(
            splitConfirmedGen
            || (seg && seg.speakerObs && Number.isFinite(seg.speakerObs.genderLogit)
                && (seg.speakerObs.genderLogit >= 2.25 || seg.speakerObs.genderLogit <= -1.20))
        );
        // Fast non-blocking hint for text_only segments when PyAnnote hasn't run yet: AI speaker tag -> instant MSE YIN pitch
        let cueTagGender = '';
        if (!obsGender && gMode === 'auto' && aiTag) {
            cueTagGender = inferGenderFromAiTag(aiTag);
        }
        let yinHintGender = '';
        if (!obsGender && !cueTagGender && gMode === 'auto' && seg && mseTimeline && (!assigned || !assigned.speakerUid)) {
            const yinVoice = resolveInstantMseVoice({ start: seg.start, end: seg.end, gapBefore: 1.0 }, seg.start);
            if (yinVoice && (yinVoice.gender === 'female' || yinVoice.gender === 'male')) {
                yinHintGender = yinVoice.gender;
            }
        }
        const effectiveObsGender = obsGender || cueTagGender || yinHintGender;
        const fallbackGender = gMode === 'female'
            ? 'female'
            : (gMode === 'male'
                ? 'male'
                : ((hasHardOppositeNeural && effectiveObsGender)
                    ? effectiveObsGender
                    : (assigned && (assigned.speakerUid > 0 || !effectiveObsGender) ? assigned.gender : (effectiveObsGender || (assigned ? assigned.gender : '')))));
        const rosterGenderConstraint = (gMode === 'auto') ? inferRosterAllowedGender() : null;

        // Single-speaker mode: lock one consistent studio voice across the whole video and never flip randomly
        if (speakerCountMode === 'single') {
            if (!liveSingleLockedVoice) {
                const targetSingleG = (fallbackGender === 'female') ? 'female' : 'male';
                const singleHintTxt = [lookupRosterEntryByTag(aiTag || (targetSingleG === 'female' ? 'F1' : 'M1')), activeSpeakerRoster, getVideoTitleText()].filter(Boolean).join(' ');
                let traitPicked = '';
                if (SpeakerDetectorApi && typeof SpeakerDetectorApi.inferVoiceTraitProfile === 'function' && typeof SpeakerDetectorApi.pickBestStudioVoiceForProfile === 'function') {
                    const trait = SpeakerDetectorApi.inferVoiceTraitProfile({
                        gender: targetSingleG,
                        textHint: singleHintTxt,
                        acoustics: segAcoustics
                    });
                    if (trait) {
                        traitPicked = SpeakerDetectorApi.pickBestStudioVoiceForProfile(targetSingleG, trait);
                    }
                }
                const candidateSingle = traitPicked || ((assigned && assigned.studioVoiceName && (!effectiveObsGender || assigned.gender === effectiveObsGender))
                    ? assigned.studioVoiceName
                    : (targetSingleG === 'female' ? 'Aoede' : 'Charon'));
                liveSingleLockedVoice = candidateSingle;
            } else if (gMode === 'male') {
                liveSingleLockedVoice = isFemaleStudioVoiceName(liveSingleLockedVoice) ? 'Charon' : liveSingleLockedVoice;
            } else if (gMode === 'female') {
                liveSingleLockedVoice = isFemaleStudioVoiceName(liveSingleLockedVoice) ? liveSingleLockedVoice : 'Aoede';
            }
            const lockedGender = isFemaleStudioVoiceName(liveSingleLockedVoice) ? 'female' : 'male';
            const gConf = (gMode === 'male' || gMode === 'female') ? 1.0 : 0.85;
            return {
                voiceName: (mode === 'auto_studio' || usesGeneralLive) ? liveSingleLockedVoice : '',
                expectedGender: lockedGender,
                expectedGenderConfidence: gConf,
                fallbackVoiceName: liveSingleLockedVoice,
                speakerLabel: lookupRosterSpeakerLabel(aiTag || (lockedGender === 'female' ? 'F1' : 'M1'), lockedGender, segAcoustics)
            };
        }

        if (!aiTag && dashPrevAiTag && speakerCountMode === 'multi' && gMode === 'auto') {
            // Never let a short/unmeasured turn (e.g. "-Jean." 0.43s) inherit the previous speaker's cluster;
            // require own clean acoustics & explicit seg.speakerUid before letting acoustics override dash contrast.
            const hasOwnCleanObs = Boolean(seg && seg.speakerObs && (seg.speakerObs.cleanSec || 0) >= 0.68 && seg.speakerObs.isClean !== false);
            const hasStrongDashAcoustics = Boolean(
                hasOwnCleanObs && (
                    obsGender
                    || (seg && seg.speakerUid > 0 && assigned && assigned.speakerUid === seg.speakerUid && (assigned.confidence || 0) >= 0.70)
                )
            );
            if (!hasStrongDashAcoustics) {
                const prevDashG = inferGenderFromAiTag(dashPrevAiTag);
                const oppDashG = prevDashG === 'female' ? 'male' : (prevDashG === 'male' ? 'female' : '');
                if (oppDashG) {
                    aiTag = pickOppositeAiTag(oppDashG, assigned, cueListRef);
                }
            }
        }

        // Multi-speaker mode: keep AI speaker identity (M1/M2/F1/F2) and acoustic LiveSpeakerVoiceDirector
        // clusters unified on the exact same studio voice so tagged and untagged turns never switch voices.
        let studioVoice = '';
        const hasExplicitAiSpeaker = Boolean(aiTag && aiTag !== 'SKIP' && /^(?:[MF][1-8]|S[1-8])$/.test(aiTag));
        const hasSameGenderAssigned = Boolean(
            assigned && assigned.speakerUid > 0 && assigned.studioVoiceName
            && (!aiTag || inferGenderFromAiTag(aiTag) === assigned.gender)
        );
        if (hasExplicitAiSpeaker) {
            const suggestedDirVoice = (hasSameGenderAssigned && seg && seg.speakerUid === assigned.speakerUid) ? assigned.studioVoiceName : '';
            studioVoice = getOrAssignAiTagStudioVoice(aiTag, obsGender || cueTagGender || fallbackGender, '', segAcoustics, suggestedDirVoice);
            if (liveSpeakerDirector && typeof liveSpeakerDirector.bindPreferredVoice === 'function' && seg && seg.speakerUid > 0 && assigned && assigned.gender === (isFemaleStudioVoiceName(studioVoice) ? 'female' : 'male')) {
                liveSpeakerDirector.bindPreferredVoice(seg.speakerUid, studioVoice, aiTag);
            }
        } else if (assigned && assigned.speakerUid > 0 && assigned.studioVoiceName && (!effectiveObsGender || assigned.gender === effectiveObsGender || (!hasHardOppositeNeural && (assigned.confidence || 0) >= 0.72))) {
            const singleTagForAssigned = isRosterSingleOfGender(assigned.gender) ? (assigned.gender === 'female' ? 'F1' : 'M1') : '';
            studioVoice = (singleTagForAssigned && liveAiTagVoiceMap.get(singleTagForAssigned)) || assigned.studioVoiceName;
        } else if (aiTag && aiTag !== 'SKIP') {
            studioVoice = getOrAssignAiTagStudioVoice(aiTag, fallbackGender || cueTagGender, '', segAcoustics);
        }
        if (!studioVoice) {
            const singleTagFallback = isRosterSingleOfGender(fallbackGender) ? (fallbackGender === 'female' ? 'F1' : 'M1') : '';
            studioVoice = (singleTagFallback && liveAiTagVoiceMap.get(singleTagFallback))
                || ((assigned && assigned.studioVoiceName && (!effectiveObsGender || assigned.gender === effectiveObsGender))
                    ? assigned.studioVoiceName
                    : (fallbackGender === 'female' ? 'Aoede' : 'Charon'));
        }
        if (rosterGenderConstraint === 'male' && isFemaleStudioVoiceName(studioVoice)) {
            if (!assigned || assigned.turnCount < 2 || assigned.confidence < 0.85) {
                studioVoice = 'Charon';
            }
        } else if (rosterGenderConstraint === 'female' && studioVoice && !isFemaleStudioVoiceName(studioVoice)) {
            if (!assigned || assigned.turnCount < 2 || assigned.confidence < 0.85) {
                studioVoice = 'Aoede';
            }
        }
        const resolvedGender = studioVoice
            ? (isFemaleStudioVoiceName(studioVoice) ? 'female' : 'male')
            : (fallbackGender || 'male');
        const genderConf = (gMode === 'male' || gMode === 'female')
            ? 1.0
            : Math.max(assigned ? (assigned.confidence || 0) : 0, obsGender ? 0.72 : (cueTagGender ? 0.65 : 0));
        const speakerLabel = lookupRosterSpeakerLabel(aiTag, resolvedGender, segAcoustics);
        if (mode === 'auto_studio' || usesGeneralLive) {
            return {
                voiceName: studioVoice,
                expectedGender: resolvedGender,
                expectedGenderConfidence: genderConf,
                fallbackVoiceName: studioVoice,
                speakerLabel
            };
        }
        return {
            voiceName: '',
            expectedGender: resolvedGender,
            expectedGenderConfidence: genderConf,
            fallbackVoiceName: studioVoice,
            speakerLabel
        };
    }

    function getLiveApiVoiceName() {
        const mode = normalizeDubLiveVoiceMode(settings.dubLiveVoiceMode);
        if (mode === 'charon') return 'Charon';
        if (mode === 'aoede') return 'Aoede';
        return '';
    }

    function getActiveLiveSegKeyPrefix() {
        const vid = currentVideoId || 'video';
        const lang = getEffectivePrimaryLang() || 'tr';
        const vMode = normalizeDubLiveVoiceMode(settings.dubLiveVoiceMode);
        const gMode = normalizeDubGenderMode(settings.dubGenderMode);
        normalizeDubLiveModel(settings.dubLiveModel);
        const mTag = 'g4l';
        const sMode = normalizeDubLiveScriptMode(settings.dubLiveScriptMode);
        const sTag = sMode === 'guided'
            ? (activeUsingAi ? 'gda' : 'gd')
            : (sMode === 'text_only' ? (activeUsingAi ? 'txa' : 'tx') : 'au');
        const scTag = getEffectiveDubSpeakerCount() === 'single' ? 's1' : 'm2';
        const aiTagFlag = (vMode !== 'charon' && vMode !== 'aoede' && hasAiTaggedLiveCues()) ? 'at1' : 'at0';
        return `${vid}|${lang}|${mTag}|${sTag}|${scTag}|${aiTagFlag}|${vMode}|${gMode}|`;
    }

    function clearLiveSubtitleCues() {
        const hadAny = liveSubtitleCuesByKey.size > 0 || liveMergedSubtitleCues.length > 0;
        liveSubtitleCuesByKey.clear();
        liveMergedSubtitleCues = [];
        liveMergedSubtitlePrefix = '';
        if (!hadAny) return;
        liveSubtitleVersion += 1;
        invalidateSubtitleRenderCache(false);
        if (transcriptPanel && transcriptPanel.isOpen()) {
            const sec = (settings.dualEnabled && hasDualTracks && dualSecondaryTexts.length === activeCues.length)
                ? dualSecondaryTexts
                : [];
            transcriptPanel.setCues(activeCues, sec);
        }
    }

    function rebuildMergedLiveSubtitleCues() {
        if (usesExtensionSubsForLive()) {
            const hadLiveCues = liveMergedSubtitleCues.length > 0 || Boolean(liveMergedSubtitlePrefix);
            liveMergedSubtitlePrefix = '';
            liveMergedSubtitleCues = [];
            if (hadLiveCues) {
                liveSubtitleVersion += 1;
                invalidateSubtitleRenderCache(false);
                if (transcriptPanel && transcriptPanel.isOpen()) {
                    const sec = (settings.dualEnabled && hasDualTracks && dualSecondaryTexts.length === activeCues.length)
                        ? dualSecondaryTexts
                        : [];
                    transcriptPanel.setCues(activeCues, sec);
                }
            }
            return;
        }
        const prefix = getActiveLiveSegKeyPrefix();
        liveMergedSubtitlePrefix = prefix;
        const collected = [];
        liveSubtitleCuesByKey.forEach((entry, key) => {
            if (!key.startsWith(prefix) || !entry || !Array.isArray(entry.cues)) return;
            for (let i = 0; i < entry.cues.length; i += 1) {
                collected.push({ ...entry.cues[i] });
            }
        });
        collected.sort((a, b) => (a.start - b.start) || (a.end - b.end));
        for (let i = 1; i < collected.length; i += 1) {
            const prev = collected[i - 1];
            const cur = collected[i];
            if (prev.end > cur.start) {
                prev.end = Number(Math.max(prev.start + 0.05, cur.start - 0.001).toFixed(3));
            }
        }
        liveMergedSubtitleCues = collected;
        liveSubtitleVersion += 1;
        if (transcriptPanel && transcriptPanel.isOpen() && settings.dubLiveTranslate && isVoiceDubEffectivelyEnabled()) {
            const sec = settings.dualEnabled ? collected.map((c) => c.secondaryText || '') : [];
            transcriptPanel.setCues(collected, sec);
        }
    }

    function storeLiveSubtitleCuesForSegment(seg, segKey, res) {
        if (!seg || !segKey || !res || !res.ok) return;
        if (usesExtensionSubsForLive()) return;
        const outputText = typeof res.outputText === 'string' ? res.outputText.trim() : '';
        if (!outputText) {
            if (liveSubtitleCuesByKey.delete(segKey)) {
                rebuildMergedLiveSubtitleCues();
            }
            return;
        }
        if (typeof subHelpers.buildLiveSubtitleCues !== 'function') return;
        const cues = subHelpers.buildLiveSubtitleCues({
            outputText,
            inputText: typeof res.inputText === 'string' ? res.inputText : '',
            segStart: seg.start,
            segEnd: seg.end,
            leadDelaySec: Number(res.leadDelaySec) || 0,
            audioDurationSec: Number(res.durationSec) || 0,
            speechSpans: Array.isArray(res.speechSpans) ? res.speechSpans : [],
            maxCharsPerCue: 185
        });
        if (!Array.isArray(cues) || cues.length === 0) return;
        if (liveSubtitleCuesByKey.has(segKey)) liveSubtitleCuesByKey.delete(segKey);
        liveSubtitleCuesByKey.set(segKey, { segStart: seg.start, segEnd: seg.end, cues });
        while (liveSubtitleCuesByKey.size > MAX_LIVE_PREFETCH_KEYS) {
            const oldestKey = liveSubtitleCuesByKey.keys().next().value;
            if (oldestKey === undefined) break;
            liveSubtitleCuesByKey.delete(oldestKey);
        }
        rebuildMergedLiveSubtitleCues();
    }

    function releaseMseDecodeContexts() {
        const ctx1 = mseDecodeCtx;
        const ctx2 = mseDecodeStereoCtx;
        mseDecodeCtx = null;
        mseDecodeStereoCtx = null;
        if (ctx1 && typeof ctx1.close === 'function') {
            try { ctx1.close().catch(() => { }); } catch (_e) { }
        }
        if (ctx2 && typeof ctx2.close === 'function') {
            try { ctx2.close().catch(() => { }); } catch (_e) { }
        }
    }

    function clearActiveLivePlaybackState() {
        liveActiveSegKey = '';
        liveActiveSegStartSec = -1;
        liveActiveSegEndSec = -1;
    }

    const liveReadySpanByKey = new Map();
    const liveReadyVoiceByKey = new Map();
    const liveInFlightSpanByKey = new Map();
    const dubStandardPreparedSpans = [];
    let lastRenderedDubProgressSig = '';

    function computeWarmupEtaText(elapsedMs, readyCount, requiredCount, phaseKind) {
        const safeElapsedSec = Math.max(0, Number(elapsedMs) || 0) / 1000;
        const done = Math.max(0, Number(readyCount) || 0);
        const total = Math.max(1, Number(requiredCount) || 1);
        const remaining = Math.max(0, total - done);
        if (phaseKind === 'cues' || phaseKind === 'ai' || phaseKind === 'mse') {
            return '~8 sn kaldı';
        }
        if (remaining <= 0) return 'Başlıyor...';
        let estSec = remaining * 3.0;
        if (done >= 1 && safeElapsedSec >= 1.2) {
            const perDoneSec = safeElapsedSec / done;
            const rateEst = remaining * Math.min(8.5, Math.max(1.5, perDoneSec));
            estSec = (estSec * 0.35) + (rateEst * 0.65);
        }
        const rounded = Math.max(1, Math.min(45, Math.round(estSec)));
        return `~${rounded} sn kaldı`;
    }

    function ensureDubWarmupBanner() {
        if (typeof document === 'undefined') return null;
        let banner = document.getElementById('fysDubWarmupBanner');
        if (banner) return banner;
        const player = cachedPlayerEl || document.querySelector('.html5-video-player, #movie_player');
        if (!player) return null;

        const titleEl = el('span', { id: 'fysDubWarmupTitle', className: 'fys-dub-warmup-title', textContent: 'Hazırlanıyor...' });
        const pctEl = el('span', { id: 'fysDubWarmupPct', className: 'fys-dub-warmup-pct', textContent: '%10' });
        const etaEl = el('span', { id: 'fysDubWarmupEta', className: 'fys-dub-warmup-eta', textContent: '~8 sn' });
        const fillEl = el('div', { id: 'fysDubWarmupFill', className: 'fys-dub-warmup-fill' });
        const subEl = el('span', { id: 'fysDubWarmupSub', className: 'fys-dub-warmup-sub', textContent: 'Hazır olunca otomatik başlayacak' });
        const cancelBtn = el('button', { id: 'fysDubWarmupCancelBtn', className: 'fys-dub-warmup-cancel', type: 'button', textContent: 'Dublajı Kapat' });
        cancelBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (settings.voiceDubEnabled) {
                handleVoiceDubToggle();
            }
        });

        const tipEl = el('div', { id: 'fysDubWarmupTip', className: 'fys-dub-warmup-tip' }, [
            el('span', { className: 'fys-dub-warmup-tip-badge', textContent: 'İpucu' }),
            el('span', {
                className: 'fys-dub-warmup-tip-text',
                textContent: 'Farklı Gmail hesaplarından yedek API ekleyerek günlük kotanızı artırabilirsiniz.'
            })
        ]);

        banner = el('div', { id: 'fysDubWarmupBanner', className: 'fys-dub-warmup-banner', hidden: true }, [
            el('div', { className: 'fys-dub-warmup-top' }, [
                el('div', { className: 'fys-dub-warmup-title-wrap' }, [
                    el('span', { className: 'fys-dub-warmup-icon', 'aria-hidden': 'true' }, [buildSparkSvg(18)]),
                    titleEl
                ]),
                el('div', { className: 'fys-dub-warmup-badges' }, [
                    pctEl,
                    etaEl
                ])
            ]),
            el('div', { className: 'fys-dub-warmup-track' }, [fillEl]),
            el('div', { className: 'fys-dub-warmup-foot' }, [
                subEl,
                cancelBtn
            ]),
            tipEl
        ]);
        banner.addEventListener('click', (e) => e.stopPropagation());
        player.appendChild(banner);
        return banner;
    }

    function updateDubWarmupBanner(opts = {}) {
        const banner = ensureDubWarmupBanner();
        if (!banner) return;
        banner.hidden = false;
        const titleEl = document.getElementById('fysDubWarmupTitle');
        const pctEl = document.getElementById('fysDubWarmupPct');
        const etaEl = document.getElementById('fysDubWarmupEta');
        const fillEl = document.getElementById('fysDubWarmupFill');
        const subEl = document.getElementById('fysDubWarmupSub');
        const tipEl = document.getElementById('fysDubWarmupTip');
        if (tipEl) tipEl.hidden = getOrderedApiKeys().length >= 6;
        if (titleEl && typeof opts.title === 'string') titleEl.textContent = opts.title;
        if (etaEl && typeof opts.etaText === 'string') etaEl.textContent = opts.etaText;
        if (subEl && typeof opts.sub === 'string') subEl.textContent = opts.sub;
        if (Number.isFinite(Number(opts.pct))) {
            const p = Math.max(6, Math.min(100, Math.round(Number(opts.pct))));
            if (fillEl) fillEl.style.width = `${p}%`;
            if (pctEl) pctEl.textContent = `%${p}`;
        }
        if (opts.lockAlert) {
            banner.classList.remove('is-locked-pulse');
            void banner.offsetWidth;
            banner.classList.add('is-locked-pulse');
            if (dubWarmupLockPulseTimer) clearTimeout(dubWarmupLockPulseTimer);
            dubWarmupLockPulseTimer = setTimeout(() => {
                dubWarmupLockPulseTimer = null;
                banner.classList.remove('is-locked-pulse');
            }, 1500);
        }
    }

    function hideDubWarmupBanner() {
        if (dubWarmupLockPulseTimer) {
            clearTimeout(dubWarmupLockPulseTimer);
            dubWarmupLockPulseTimer = null;
        }
        const banner = typeof document !== 'undefined' ? document.getElementById('fysDubWarmupBanner') : null;
        if (banner) {
            banner.classList.remove('is-locked-pulse');
            banner.hidden = true;
        }
    }

    function recordStandardDubSpan(startSec, endSec) {
        const s = Number(startSec);
        const e = Number(endSec);
        if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s + 0.08) return;
        dubStandardPreparedSpans.push({ start: Math.max(0, s), end: e });
        if (dubStandardPreparedSpans.length > 360) {
            dubStandardPreparedSpans.shift();
        }
        refreshDubProgressOverlay();
    }

    function clearDubPreparedTimeline() {
        liveReadySpanByKey.clear();
        liveReadyVoiceByKey.clear();
        dubStandardPreparedSpans.length = 0;
        lastRenderedDubProgressSig = '';
        refreshDubProgressOverlay();
    }

    let lastDubProgressRafMs = 0;

    function refreshDubProgressOverlay(videoOverride, fromRaf = false) {
        if (typeof document === 'undefined') return;
        if (fromRaf) {
            const nowMs = Date.now();
            if ((nowMs - lastDubProgressRafMs) < 650) return;
            lastDubProgressRafMs = nowMs;
        }
        const player = cachedPlayerEl || document.querySelector('.html5-video-player, #movie_player');
        const bar = (player && player.querySelector('.ytp-progress-bar')) || document.querySelector('.ytp-progress-bar');
        const vid = videoOverride || document.querySelector('video');
        const dur = vid && Number.isFinite(vid.duration) ? vid.duration : 0;
        const existing = bar ? bar.querySelector('#fysDubProgressOverlay') : document.getElementById('fysDubProgressOverlay');

        if (!supportsVoiceDubbing || !settings.voiceDubEnabled || !bar || dur <= 1) {
            if (existing) {
                existing.hidden = true;
                existing.textContent = '';
            }
            lastRenderedDubProgressSig = '';
            return;
        }

        const rawSpans = settings.dubLiveTranslate
            ? Array.from(liveReadySpanByKey.values())
            : dubStandardPreparedSpans;
        if (!rawSpans || rawSpans.length === 0) {
            if (existing) {
                existing.hidden = true;
                existing.textContent = '';
            }
            lastRenderedDubProgressSig = '';
            return;
        }

        const sorted = [];
        for (let i = 0; i < rawSpans.length; i += 1) {
            const sp = rawSpans[i];
            if (!sp) continue;
            const s = Math.max(0, Math.min(dur, Number(sp.start)));
            const e = Math.max(0, Math.min(dur, Number(sp.end)));
            if (e > s + 0.05) sorted.push({ start: s, end: e });
        }
        if (sorted.length === 0) {
            if (existing) {
                existing.hidden = true;
                existing.textContent = '';
            }
            lastRenderedDubProgressSig = '';
            return;
        }
        sorted.sort((a, b) => a.start - b.start);
        const merged = [sorted[0]];
        for (let i = 1; i < sorted.length; i += 1) {
            const prev = merged[merged.length - 1];
            const cur = sorted[i];
            if (cur.start <= prev.end + 0.35) {
                if (cur.end > prev.end) prev.end = cur.end;
            } else {
                merged.push(cur);
            }
        }

        const sig = `${Math.round(dur * 2)}|${merged.map((m) => `${m.start.toFixed(1)}-${m.end.toFixed(1)}`).join(',')}`;
        if (existing && !existing.hidden && sig === lastRenderedDubProgressSig) {
            return;
        }
        lastRenderedDubProgressSig = sig;

        let overlay = existing;
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = 'fysDubProgressOverlay';
            overlay.className = 'fys-dub-progress-overlay';
            overlay.setAttribute('aria-hidden', 'true');
            bar.appendChild(overlay);
        }
        overlay.hidden = false;
        const frag = document.createDocumentFragment();
        for (let i = 0; i < merged.length; i += 1) {
            const m = merged[i];
            const leftPct = (m.start / dur) * 100;
            const widthPct = Math.max(0.25, ((m.end - m.start) / dur) * 100);
            const segEl = document.createElement('span');
            segEl.className = 'fys-dub-progress-seg';
            segEl.style.left = `${leftPct.toFixed(3)}%`;
            segEl.style.width = `${widthPct.toFixed(3)}%`;
            frag.appendChild(segEl);
        }
        overlay.replaceChildren(frag);
    }

    function syncLiveOffscreenSession(res, opts = {}) {
        if (res && res.offscreenMissing && lastLiveOffscreenSessionId) {
            lastLiveOffscreenSessionId = '';
            // Persistent IndexedDB (fysLiveAudioCacheDb) retains all dubbed clips across MV3 offscreen
            // idle unloads, so NEVER wipe liveReadySegKeys or yellow timeline spans on respawn.
            liveInFlightSegKeys.clear();
            liveInFlightSpanByKey.clear();
            clearActiveLivePlaybackState();
            return;
        }
        const sid = res && typeof res.offscreenSessionId === 'string' ? res.offscreenSessionId : '';
        if (!sid) return;
        const preserveSegKey = opts && typeof opts.preserveSegKey === 'string' ? opts.preserveSegKey : '';
        const reqSentAtMs = Number(opts && opts.reqSentAtMs) || 0;
        if (lastLiveOffscreenSessionId && lastLiveOffscreenSessionId !== sid) {
            // Preserve sibling in-flight requests dispatched in the current burst to the respawned session
            const cutoffMs = reqSentAtMs > 0 ? (reqSentAtMs - 4000) : 0;
            for (const k of Array.from(liveInFlightSegKeys)) {
                if (preserveSegKey && k === preserveSegKey) continue;
                const spanMeta = liveInFlightSpanByKey.get(k);
                const kSentAtMs = spanMeta && Number(spanMeta.sentAtMs) ? Number(spanMeta.sentAtMs) : 0;
                if (cutoffMs > 0 && kSentAtMs >= cutoffMs) continue;
                liveInFlightSegKeys.delete(k);
                liveInFlightSpanByKey.delete(k);
            }
            if (!preserveSegKey || liveActiveSegKey !== preserveSegKey) {
                clearActiveLivePlaybackState();
            }
            if (settings.voiceDubEnabled) {
                const curVid = document.querySelector('video');
                sendDubMessage({ type: 'DUB_SET_VOLUME', dubGain: getEffectiveDubGain(curVid) });
                sendDubMessage({ type: 'DUB_SET_PERF_MODE', performanceMode: Boolean(settings.dubPerformanceMode) });
            }
        }
        lastLiveOffscreenSessionId = sid;
    }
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
    let mdxVocalTimeline = (SpeakerDetectorApi && SpeakerDetectorApi.MseAudioTimeline) ? new SpeakerDetectorApi.MseAudioTimeline(220) : null;
    let lookaheadClusterer = (SpeakerDetectorApi && SpeakerDetectorApi.LookaheadSpeakerClusterer) ? new SpeakerDetectorApi.LookaheadSpeakerClusterer(settings.dubVoice, getConfiguredVoiceOrders(), settings.dubGenderMode) : null;
    let mseDecodeCtx = null;
    let mseDecodeStereoCtx = null;
    let mseDecodeChain = Promise.resolve();
    let msePendingDecodes = 0;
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

    // Experimental MDX-Net (UVR-MDX-NET-Inst_Main) lookahead vocal removal + 0ms Mid-Side instant bridge state
    const MDX_SR = 44100;
    const MDX_SLOT_STEP_SEC = 5.45;
    const MDX_CHUNK_SAMPLES = 261120; // 1024 * 255 (~5.9211s at 44.1 kHz)
    const MDX_CHUNK_SEC = MDX_CHUNK_SAMPLES / MDX_SR;
    const MAX_MDX_ENCODED_RING_BYTES = 2.5 * 1024 * 1024;
    const MAX_MDX_ENCODED_RING_CHUNKS = 18;
    let mdxReady = false;
    let mdxPreparing = false;
    let mdxStatusText = '';
    let mdxJobInFlight = false;
    let mdxRunEpoch = 0;
    const mdxRawSegments = [];
    const mdxEncodedRing = [];
    let mdxEncodedRingBytes = 0;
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
    let mdxBridgeActiveOnVideo = false;

    function normalizeDubVocalBgDuck(val) {
        const n = Number(val);
        if (!Number.isFinite(n)) return 0;
        return Math.min(70, Math.max(0, Math.round(n / 5) * 5));
    }

    function formatDubVocalBgDuckBadge(val) {
        const clean = normalizeDubVocalBgDuck(val);
        return clean === 0 ? '%0 · Ham Ses' : `-%${clean}`;
    }

    /**
     * Computes background volume multiplier when Vocal Removal is active.
     * At 0% (default), video background plays at 100% normal raw volume even during dubbing speech.
     */
    function getVocalRemovalBgMultiplier(isDubSpeaking) {
        if (!isDubSpeaking) return 1.0;
        const duckPct = normalizeDubVocalBgDuck(settings.dubVocalBgDuck);
        return Math.max(0.25, 1.0 - (duckPct / 100));
    }

    function getVocalRemovalInstGain(video, isDubSpeaking) {
        const vidVol = (video && video.muted)
            ? 0
            : (video && Number.isFinite(video.volume) ? Math.max(0, Math.min(1, video.volume)) : 1);
        return getVocalRemovalBgMultiplier(isDubSpeaking) * vidVol;
    }

    function handleDubVocalBgDuckInput(rawVal, commitSave) {
        const val = normalizeDubVocalBgDuck(rawVal);
        settings.dubVocalBgDuck = val;
        const valEl = document.getElementById('fysDubVocalBgDuckVal');
        if (valEl) valEl.textContent = formatDubVocalBgDuckBadge(val);
        const vid = document.querySelector('video');
        if (vid && settings.voiceDubEnabled && settings.dubVocalRemoval) {
            const g = videoAudioGraphMap ? videoAudioGraphMap.get(vid) : null;
            if (g && g.mode === 'webaudio' && g.ctx && g.ctx.state === 'running') {
                const now = g.ctx.currentTime;
                if (mdxActiveOnVideo && g.mdxInstGain) {
                    const nextTarget = getVocalRemovalInstGain(vid, dubClipPlaying);
                    g.lastTargetInstGain = nextTarget;
                    try {
                        g.mdxInstGain.gain.cancelScheduledValues(now);
                        g.mdxInstGain.gain.setValueAtTime(g.mdxInstGain.gain.value, now);
                        g.mdxInstGain.gain.linearRampToValueAtTime(nextTarget, now + 0.05);
                    } catch (_e) { }
                } else if (mdxBridgeActiveOnVideo && g.bridgeGain) {
                    const nextBridge = getVocalRemovalBgMultiplier(dubClipPlaying);
                    g.lastTargetBridgeGain = nextBridge;
                    try {
                        g.bridgeGain.gain.cancelScheduledValues(now);
                        g.bridgeGain.gain.setValueAtTime(g.bridgeGain.gain.value, now);
                        g.bridgeGain.gain.linearRampToValueAtTime(nextBridge, now + 0.05);
                    } catch (_e) { }
                }
            }
        }
        if (commitSave) {
            saveSettings({ dubVocalBgDuck: val });
        }
    }

    function clearMdxEncodedRing() {
        mdxEncodedRing.length = 0;
        mdxEncodedRingBytes = 0;
    }

    /**
     * Keeps a lightweight (~2.5 MB max) compressed MSE audio packet ring while vocal removal is OFF
     * so toggling "Orijinal Konuşmayı Temizle" ON mid-video decodes & separates the current playback
     * position immediately instead of waiting 15-40s for YouTube to fetch new MSE chunks.
     */
    function pushMdxEncodedRing(startSec, buf, videoTime) {
        if (!buf || buf.byteLength < 64 || buf.byteLength > 640 * 1024) return;
        const copy = new Uint8Array(buf.slice(0));
        for (let i = mdxEncodedRing.length - 1; i >= 0; i -= 1) {
            if (Math.abs(mdxEncodedRing[i].startSec - startSec) < 0.08) {
                mdxEncodedRingBytes -= mdxEncodedRing[i].bytes.byteLength;
                mdxEncodedRing.splice(i, 1);
            }
        }
        mdxEncodedRing.push({ startSec, bytes: copy });
        mdxEncodedRingBytes += copy.byteLength;
        mdxEncodedRing.sort((a, b) => a.startSec - b.startSec);

        const minKeep = Math.max(0, (Number.isFinite(videoTime) ? videoTime : 0) - 12);
        while (mdxEncodedRing.length > 6 && (mdxEncodedRing[0].startSec + 12) < minKeep) {
            const dropped = mdxEncodedRing.shift();
            if (dropped) mdxEncodedRingBytes -= dropped.bytes.byteLength;
        }
        while (mdxEncodedRing.length > MAX_MDX_ENCODED_RING_CHUNKS || mdxEncodedRingBytes > MAX_MDX_ENCODED_RING_BYTES) {
            const dropped = mdxEncodedRing.shift();
            if (dropped) mdxEncodedRingBytes -= dropped.bytes.byteLength;
        }
    }

    function hydrateMdxStereoFromEncodedRing(video) {
        if (mdxEncodedRing.length === 0 || !settings.voiceDubEnabled || !settings.dubVocalRemoval) return;
        const vid = video || document.querySelector('video');
        const curTime = vid ? Math.max(0, vid.currentTime || 0) : 0;
        // Prioritize packets closest to current playback time so current slot finishes first
        const candidates = mdxEncodedRing
            .filter((item) => item && item.bytes && item.startSec <= curTime + 22 && (item.startSec + 15) >= curTime - 8)
            .sort((a, b) => Math.abs(a.startSec - curTime) - Math.abs(b.startSec - curTime))
            .slice(0, 6);
        clearMdxEncodedRing();
        if (candidates.length === 0) return;

        const decodeEpoch = mseTimelineEpoch;
        const runEpoch = mdxRunEpoch;
        const dCtx = getMseDecodeContext(true);
        if (!dCtx || typeof dCtx.decodeAudioData !== 'function') return;

        for (let i = 0; i < candidates.length; i += 1) {
            const item = candidates[i];
            const rawCopy = item.bytes.buffer.slice(item.bytes.byteOffset, item.bytes.byteOffset + item.bytes.byteLength);
            mseDecodeChain = mseDecodeChain.then(async () => {
                if (decodeEpoch !== mseTimelineEpoch || runEpoch !== mdxRunEpoch || !settings.voiceDubEnabled || !settings.dubVocalRemoval) return;
                try {
                    const audioBuf = await dCtx.decodeAudioData(rawCopy);
                    if (decodeEpoch !== mseTimelineEpoch || runEpoch !== mdxRunEpoch) return;
                    const liveVid = document.querySelector('video');
                    addMdxRawStereoSegment(item.startSec, audioBuf, liveVid ? liveVid.currentTime : curTime);
                    if (mdxReady) {
                        scheduleMdxSeparationScan(liveVid || vid, false);
                    }
                } catch (_e) { }
            }).catch(() => { });
        }
    }

    /**
     * Lazily attaches a native C++ Web Audio Mid-Side vocal suppression bridge to the video graph.
     * Preserves stereo Side (L - R) music/SFX + Mid bass (<210Hz) + Mid air (>4.6kHz) while
     * suppressing centered dialogue (210Hz-4.6kHz) at 0ms latency until MDX-Net slots arrive.
     */
    function ensureInstantVocalBridge(g) {
        if (!g || g.mode !== 'webaudio' || !g.ctx || !g.source) return false;
        if (g.bridgeGain) return true;
        try {
            const ctx = g.ctx;
            const splitter = ctx.createChannelSplitter(2);
            const merger = ctx.createChannelMerger(2);

            const invR = ctx.createGain();
            invR.gain.value = -1.0;

            const sideL = ctx.createGain();
            sideL.gain.value = 0.5;
            const sideR = ctx.createGain();
            sideR.gain.value = -1.0;

            const midSum = ctx.createGain();
            midSum.gain.value = 0.5;
            const midLow = ctx.createBiquadFilter();
            midLow.type = 'lowpass';
            midLow.frequency.value = 210;
            midLow.Q.value = 0.707;

            const midHigh = ctx.createBiquadFilter();
            midHigh.type = 'highpass';
            midHigh.frequency.value = 4600;
            midHigh.Q.value = 0.707;

            // Gentle -20dB floor keeps pure mono videos natural rather than dead silent during the ~0.5s bridge
            const midFloor = ctx.createGain();
            midFloor.gain.value = 0.10;

            const midOut = ctx.createGain();
            midOut.gain.value = 1.0;

            const bridgeGain = ctx.createGain();
            bridgeGain.gain.value = 0.0;

            g.source.connect(splitter);
            // Side = (L - R)/2 -> +Side on L, -Side on R
            splitter.connect(sideL, 0);
            splitter.connect(invR, 1);
            invR.connect(sideL);
            sideL.connect(sideR);
            sideL.connect(merger, 0, 0);
            sideR.connect(merger, 0, 1);

            // Mid = (L + R)/2 -> keep bass + highs + faint floor, strip centered vocal band
            splitter.connect(midSum, 0);
            splitter.connect(midSum, 1);
            midSum.connect(midLow);
            midSum.connect(midHigh);
            midSum.connect(midFloor);
            midLow.connect(midOut);
            midHigh.connect(midOut);
            midFloor.connect(midOut);
            midOut.connect(merger, 0, 0);
            midOut.connect(merger, 0, 1);

            merger.connect(bridgeGain);
            bridgeGain.connect(ctx.destination);

            g.bridgeGain = bridgeGain;
            g.lastTargetBridgeGain = 0;
            return true;
        } catch (_e) {
            return false;
        }
    }

    function setInstantVocalBridgeActive(video, active, isDubSpeaking) {
        const vid = video || document.querySelector('video');
        const g = vid && videoAudioGraphMap ? videoAudioGraphMap.get(vid) : null;
        if (!active) {
            const wasBridge = mdxBridgeActiveOnVideo;
            mdxBridgeActiveOnVideo = false;
            if (g && g.mode === 'webaudio' && g.bridgeGain && g.ctx) {
                g.lastTargetBridgeGain = 0;
                try {
                    const now = g.ctx.currentTime;
                    g.bridgeGain.gain.cancelScheduledValues(now);
                    g.bridgeGain.gain.setValueAtTime(g.bridgeGain.gain.value, now);
                    g.bridgeGain.gain.linearRampToValueAtTime(0, now + 0.04);
                } catch (_e) { }
            }
            if (wasBridge && !mdxActiveOnVideo && g && g.mode === 'webaudio' && g.ctx) {
                const prevDucked = Boolean(g.isDucked);
                g.isDucked = !prevDucked;
                setVideoDubDucking(vid, prevDucked);
            }
            return false;
        }

        const graph = ensureVideoVocalDucker(vid);
        if (!graph || graph.mode !== 'webaudio' || !graph.ctx || !ensureInstantVocalBridge(graph)) {
            mdxBridgeActiveOnVideo = false;
            return false;
        }
        const ctx = graph.ctx;
        if (ctx.state !== 'running') {
            if (typeof ctx.resume === 'function') ctx.resume().catch(() => { });
            return false;
        }
        const now = ctx.currentTime;
        if (!mdxBridgeActiveOnVideo) {
            mdxBridgeActiveOnVideo = true;
            try {
                graph.duckGain.gain.cancelScheduledValues(now);
                graph.duckGain.gain.setValueAtTime(graph.duckGain.gain.value, now);
                graph.duckGain.gain.linearRampToValueAtTime(0.0001, now + 0.04);
                graph.vocalFilter.gain.cancelScheduledValues(now);
                graph.vocalFilter.gain.setValueAtTime(graph.vocalFilter.gain.value, now);
                graph.vocalFilter.gain.linearRampToValueAtTime(0, now + 0.04);
            } catch (_e) { }
        }
        const targetBridge = getVocalRemovalBgMultiplier(isDubSpeaking);
        const prevTarget = Number.isFinite(graph.lastTargetBridgeGain) ? graph.lastTargetBridgeGain : -1;
        if (Math.abs(prevTarget - targetBridge) > 0.015) {
            graph.lastTargetBridgeGain = targetBridge;
            try {
                graph.bridgeGain.gain.cancelScheduledValues(now);
                graph.bridgeGain.gain.setValueAtTime(graph.bridgeGain.gain.value, now);
                graph.bridgeGain.gain.linearRampToValueAtTime(targetBridge, now + (isDubSpeaking ? 0.055 : 0.20));
            } catch (_e) { }
        }
        return true;
    }

    function syncMseTapControl(forceReset = false) {
        if (typeof window === 'undefined' || typeof window.postMessage !== 'function') return;
        const needSpeakerTap = Boolean(settings.dubAutoVoice && mseTimeline);
        const needVocalRemovalTap = Boolean(settings.dubVocalRemoval);
        const needLiveTranslateTap = Boolean(settings.dubLiveTranslate && mseTimeline && SpeakerDetectorApi);
        const enabled = Boolean(supportsVoiceDubbing && settings.voiceDubEnabled && (needSpeakerTap || needVocalRemovalTap || needLiveTranslateTap));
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
        const wasActive = mdxActiveOnVideo || mdxBridgeActiveOnVideo;
        mdxActiveOnVideo = false;
        mdxBridgeActiveOnVideo = false;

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
        if (g && g.mode === 'webaudio' && ctx) {
            const now = ctx.currentTime;
            if (g.mdxInstGain) {
                g.lastTargetInstGain = 0;
                try {
                    g.mdxInstGain.gain.cancelScheduledValues(now);
                    g.mdxInstGain.gain.setValueAtTime(g.mdxInstGain.gain.value, now);
                    g.mdxInstGain.gain.linearRampToValueAtTime(0, now + 0.035);
                } catch (_e) { }
            }
            if (g.bridgeGain) {
                g.lastTargetBridgeGain = 0;
                try {
                    g.bridgeGain.gain.cancelScheduledValues(now);
                    g.bridgeGain.gain.setValueAtTime(g.bridgeGain.gain.value, now);
                    g.bridgeGain.gain.linearRampToValueAtTime(0, now + 0.035);
                } catch (_e) { }
            }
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
            clearMdxEncodedRing();
            if (mdxVocalTimeline) mdxVocalTimeline.clear();
        }
        stopMdxInstrumentalPlayback(document.querySelector('video'), true);
    }

    function addMdxRawStereoSegment(startSec, audioBuf, videoTime) {
        if (!audioBuf || audioBuf.length < 256) return;
        // Store at native sampleRate (typically 48kHz) with zero main-thread resampling;
        // tts-offscreen.js handles 48kHz->44.1kHz resampling off the YouTube page thread.
        const sr = Number(audioBuf.sampleRate) || MDX_SR;
        const ch0 = audioBuf.getChannelData(0);
        const ch1 = audioBuf.numberOfChannels > 1 ? audioBuf.getChannelData(1) : ch0;
        const left = new Float32Array(ch0);
        const right = new Float32Array(ch1);
        const durSec = left.length / sr;
        const endSec = startSec + durSec;
        // Replace overlapping duplicate segment if YouTube re-appended same timestamp
        for (let i = mdxRawSegments.length - 1; i >= 0; i -= 1) {
            if (Math.abs(mdxRawSegments[i].startSec - startSec) < 0.08) {
                mdxRawSegments.splice(i, 1);
            }
        }
        mdxRawSegments.push({ startSec, endSec, sampleRate: sr, left, right });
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
        while (mdxRawSegments.length > 8 && mdxRawSegments[0].endSec < minKeep) {
            mdxRawSegments.shift();
        }
        while (mdxRawSegments.length > 14) {
            mdxRawSegments.shift();
        }
    }

    function extractMdxRawSlot(startSec, durationSec, allowPartialAtSec = -1) {
        let slotSr = MDX_SR;
        const endSecApprox = startSec + durationSec;
        for (let i = 0; i < mdxRawSegments.length; i += 1) {
            const seg = mdxRawSegments[i];
            if (seg.endSec > startSec && seg.startSec < endSecApprox && seg.sampleRate) {
                slotSr = seg.sampleRate;
                break;
            }
        }
        const maxNativeSamples = Math.round(MDX_CHUNK_SEC * slotSr);
        const totalSamples = Math.min(maxNativeSamples, Math.max(4096, Math.round(durationSec * slotSr)));
        const endSec = startSec + totalSamples / slotSr;
        const spans = [];
        let coveredSamples = 0;
        let lastCoveredEnd = 0;
        let minDst = totalSamples;
        let maxDst = 0;

        // Collect overlap spans before allocating stereo Float32 buffers
        for (let i = 0; i < mdxRawSegments.length; i += 1) {
            const seg = mdxRawSegments[i];
            if (seg.endSec <= startSec || seg.startSec >= endSec) continue;
            if ((seg.sampleRate || MDX_SR) !== slotSr) continue;
            const ovStart = Math.max(startSec, seg.startSec);
            const ovEnd = Math.min(endSec, seg.endSec);
            const dstOff = Math.max(0, Math.round((ovStart - startSec) * slotSr));
            const srcOff = Math.max(0, Math.round((ovStart - seg.startSec) * slotSr));
            const count = Math.min(
                totalSamples - dstOff,
                seg.left.length - srcOff,
                Math.max(0, Math.round((ovEnd - ovStart) * slotSr))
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
        const maxLeadGapSamples = Math.round(0.25 * slotSr);
        const maxTailGapSamples = Math.round(0.35 * slotSr);
        const isFull = coverage >= 0.85 && minDst <= maxLeadGapSamples && (totalSamples - maxDst) <= maxTailGapSamples;
        if (!isFull) {
            // For the active playback slot, allow immediate partial separation as soon as >=1.5s covers
            // the playhead so MDX-Net activates right away instead of blocking for a full 5.92s buffer.
            if (allowPartialAtSec < 0) return null;
            const minCovSec = coveredSamples / slotSr;
            const covStartSec = startSec + (minDst / slotSr);
            const covEndSec = startSec + (maxDst / slotSr);
            if (minCovSec < 1.5 || covStartSec > allowPartialAtSec + 0.15 || covEndSec < allowPartialAtSec + 1.0) {
                return null;
            }
        }

        const left = new Float32Array(totalSamples);
        const right = new Float32Array(totalSamples);
        for (let i = 0; i < spans.length; i += 1) {
            const sp = spans[i];
            left.set(sp.seg.left.subarray(sp.srcOff, sp.srcOff + sp.count), sp.dstOff);
            right.set(sp.seg.right.subarray(sp.srcOff, sp.srcOff + sp.count), sp.dstOff);
        }
        const outSamples44k = Math.min(MDX_CHUNK_SAMPLES, Math.max(4096, Math.round((totalSamples / slotSr) * MDX_SR)));
        return { left, right, samples: outSamples44k, sampleRate: slotSr, isPartial: !isFull };
    }

    function encodeStereoToInt16Base64(left, right) {
        const len = Math.min(left.length, right.length);
        const i16 = new Int16Array(len * 2);
        for (let i = 0; i < len; i += 1) {
            const lv = left[i];
            const rv = right[i];
            i16[i * 2] = lv >= 1 ? 32767 : (lv <= -1 ? -32768 : ((lv * 32767) | 0));
            i16[i * 2 + 1] = rv >= 1 ? 32767 : (rv <= -1 ? -32768 : ((rv * 32767) | 0));
        }
        const u8 = new Uint8Array(i16.buffer, i16.byteOffset, i16.byteLength);
        const chunks = [];
        for (let i = 0; i < u8.length; i += 0x8000) {
            chunks.push(String.fromCharCode.apply(null, u8.subarray(i, Math.min(u8.length, i + 0x8000))));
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
        mdxStatusText = mdxBridgeActiveOnVideo
            ? 'Anlık filtre aktif · MDX-Net hazırlanıyor...'
            : 'MDX-Net hazırlanıyor...';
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
                if (vid) {
                    hydrateMdxStereoFromEncodedRing(vid);
                    scheduleMdxSeparationScan(vid, false);
                }
                return;
            }
            mdxReady = false;
            const errMsg = (res && res.message) || 'MDX-Net başlatılamadı (WebGPU gerekli)';
            mdxStatusText = errMsg;
            saveSettings({ dubVocalRemoval: false });
            stopMdxInstrumentalPlayback(document.querySelector('video'), true);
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
        if (fromRaf && (nowMs - mdxLastScanAtMs) < 180) {
            return;
        }
        mdxLastScanAtMs = nowMs;

        const vid = video || document.querySelector('video');
        if (!vid) return;
        const curTime = Math.max(0, vid.currentTime || 0);
        const curSlot = Math.floor(curTime / MDX_SLOT_STEP_SEC);
        const isPerf = Boolean(settings.dubPerformanceMode);
        const minKeepSlot = curSlot - 1;
        const maxKeepSlot = curSlot + (isPerf ? 2 : 5);
        // 2 slots ahead (~11s) is >20x GPU infer time and keeps GPU/RAM load light
        const maxLookaheadOffset = isPerf ? 1 : 2;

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

        // Prioritize current slot first (allowing fast partial separation if full 5.92s isn't buffered yet),
        // then up to maxLookaheadOffset full lookahead slots ahead.
        let targetSlot = -1;
        let slotPayload = null;
        for (let offset = 0; offset <= maxLookaheadOffset; offset += 1) {
            const cand = curSlot + offset;
            const existingSlot = mdxInstSlots.get(cand);
            if (mdxInFlightSlots.has(cand) || (mdxFailedSlots.get(cand) || 0) >= 2) continue;
            if (existingSlot && !existingSlot.isPartial) continue;
            const slotStart = cand * MDX_SLOT_STEP_SEC;
            const allowPartialAt = (offset === 0 && !existingSlot) ? curTime : -1;
            const extracted = extractMdxRawSlot(slotStart, MDX_CHUNK_SEC, allowPartialAt);
            if (extracted) {
                if (existingSlot && existingSlot.isPartial && extracted.isPartial) continue;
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
            sampleRate: slotPayload.sampleRate || MDX_SR,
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
                        buffer: instBuf,
                        isPartial: Boolean(slotPayload.isPartial)
                    });
                    // Derive clean 16kHz vocal stem gently (-7dB music duck) so Live Translate stays artifact-free
                    if (mdxVocalTimeline && slotPayload && slotPayload.left && slotPayload.right) {
                        const iL = instBuf.getChannelData(0);
                        const iR = instBuf.numberOfChannels > 1 ? instBuf.getChannelData(1) : iL;
                        const slotRate = slotPayload.sampleRate || MDX_SR;
                        const instDurSamples = Math.min(iL.length, iR.length);
                        const srcLen = Math.min(slotPayload.left.length, slotPayload.right.length);
                        if (instDurSamples >= 4410 && srcLen >= 4410) {
                            const outLen16 = Math.max(1, Math.floor((instDurSamples * 16000) / MDX_SR));
                            const vocal16k = new Float32Array(outLen16);
                            const stepInst = MDX_SR / 16000;
                            const stepSrc = slotRate / 16000;
                            const maxInstIdx = instDurSamples - 1;
                            const maxSrcIdx = srcLen - 1;
                            for (let i = 0; i < outLen16; i += 1) {
                                const ci = Math.min(maxInstIdx, Math.round(i * stepInst));
                                const m1 = Math.max(0, ci - 1);
                                const p1 = Math.min(maxInstIdx, ci + 1);
                                const si = Math.min(maxSrcIdx, Math.round(i * stepSrc));
                                const sm1 = Math.max(0, si - 1);
                                const sp1 = Math.min(maxSrcIdx, si + 1);
                                const vPrev = 0.5 * ((slotPayload.left[sm1] - 0.55 * iL[m1]) + (slotPayload.right[sm1] - 0.55 * iR[m1]));
                                const vMid = 0.5 * ((slotPayload.left[si] - 0.55 * iL[ci]) + (slotPayload.right[si] - 0.55 * iR[ci]));
                                const vNext = 0.5 * ((slotPayload.left[sp1] - 0.55 * iL[p1]) + (slotPayload.right[sp1] - 0.55 * iR[p1]));
                                const s = 0.25 * vPrev + 0.50 * vMid + 0.25 * vNext;
                                vocal16k[i] = Math.max(-1, Math.min(1, s));
                            }
                            mdxVocalTimeline.addSegment(slotStart, vocal16k);
                        }
                    }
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
            // Chain quickly if current slot still isn't ready; pace background lookahead gently to avoid browser jank
            const nextVid = document.querySelector('video');
            if (nextVid && settings.voiceDubEnabled && settings.dubVocalRemoval && mdxReady) {
                const nextCurSlot = Math.floor(Math.max(0, nextVid.currentTime || 0) / MDX_SLOT_STEP_SEC);
                const urgent = !mdxInstSlots.has(nextCurSlot);
                const delayMs = urgent ? 15 : (settings.dubPerformanceMode ? 160 : 90);
                setTimeout(() => scheduleMdxSeparationScan(nextVid, false), delayMs);
            }
        }).catch(() => {
            if (jobEpoch !== mdxRunEpoch) return;
            mdxJobInFlight = false;
            mdxInFlightSlots.delete(targetSlot);
            mdxFailedSlots.set(targetSlot, (mdxFailedSlots.get(targetSlot) || 0) + 1);
        });
    }

    function syncMdxInstrumentalPlayback(video, isDubSpeaking) {
        if (!supportsVoiceDubbing || !settings.voiceDubEnabled || !settings.dubVocalRemoval || lastAdPlayingState || !video || video.paused || video.ended) {
            if (mdxActiveOnVideo || mdxBridgeActiveOnVideo || mdxActiveSource) {
                stopMdxInstrumentalPlayback(video, true);
            }
            return false;
        }
        const g = ensureVideoVocalDucker(video);
        if (!g || g.mode !== 'webaudio' || !g.ctx || !g.mdxInstGain) {
            if (mdxActiveOnVideo || mdxBridgeActiveOnVideo || mdxActiveSource) stopMdxInstrumentalPlayback(video, true);
            return false;
        }

        const t = Math.max(0, video.currentTime || 0);
        const rate = Math.max(0.5, Math.min(2.0, video.playbackRate || 1));
        const slotIdx = Math.floor(t / MDX_SLOT_STEP_SEC);
        const slot = mdxReady ? mdxInstSlots.get(slotIdx) : null;
        if (!slot || !slot.buffer) {
            // Neural MDX slot not ready yet (cold start / mid-video toggle / seek):
            // activate 0ms Mid-Side Web Audio bridge immediately so vocals vanish without waiting!
            if (mdxActiveOnVideo || mdxActiveSource) {
                const prevSrc = mdxActiveSource;
                const prevGain = mdxActiveSrcGain;
                mdxActiveSource = null;
                mdxActiveSrcGain = null;
                mdxActiveSlotIdx = -1;
                mdxActiveOnVideo = false;
                if (prevSrc) {
                    try {
                        const nowStop = g.ctx.currentTime;
                        if (prevGain) {
                            prevGain.gain.cancelScheduledValues(nowStop);
                            prevGain.gain.setValueAtTime(prevGain.gain.value, nowStop);
                            prevGain.gain.linearRampToValueAtTime(0, nowStop + 0.03);
                            prevSrc.stop(nowStop + 0.035);
                        } else {
                            prevSrc.stop(0);
                        }
                    } catch (_e) { }
                }
                if (g.mdxInstGain) {
                    g.lastTargetInstGain = 0;
                    try {
                        const nowStop = g.ctx.currentTime;
                        g.mdxInstGain.gain.cancelScheduledValues(nowStop);
                        g.mdxInstGain.gain.setValueAtTime(g.mdxInstGain.gain.value, nowStop);
                        g.mdxInstGain.gain.linearRampToValueAtTime(0, nowStop + 0.035);
                    } catch (_e) { }
                }
            }
            return setInstantVocalBridgeActive(video, true, isDubSpeaking);
        }

        const ctx = g.ctx;
        if (ctx.state !== 'running') {
            if (typeof ctx.resume === 'function') {
                ctx.resume().catch(() => { });
            }
            if (mdxActiveOnVideo || mdxBridgeActiveOnVideo || mdxActiveSource) {
                stopMdxInstrumentalPlayback(video, true);
            }
            return false;
        }
        const now = ctx.currentTime;
        const targetOffset = Math.max(0, Math.min(Math.max(0, slot.buffer.duration - 0.05), t - slot.startSec));

        // Smoothly hand off from 0ms instant bridge (or raw video) to full neural MDX-Net instrumental
        if (mdxBridgeActiveOnVideo) {
            mdxBridgeActiveOnVideo = false;
            if (g.bridgeGain) {
                g.lastTargetBridgeGain = 0;
                try {
                    g.bridgeGain.gain.cancelScheduledValues(now);
                    g.bridgeGain.gain.setValueAtTime(g.bridgeGain.gain.value, now);
                    g.bridgeGain.gain.linearRampToValueAtTime(0, now + 0.045);
                } catch (_e) { }
            }
        }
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

        const targetInstGain = getVocalRemovalInstGain(video, isDubSpeaking);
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
                // Engage 0ms instant bridge immediately while hydrating cached MSE audio + starting MDX-Net
                if (vid && !vid.paused) syncMdxInstrumentalPlayback(vid, dubClipPlaying);
                hydrateMdxStereoFromEncodedRing(vid);
                if (mdxReady) {
                    mdxStatusText = 'Hazır · Vokalsiz arka plan (WebGPU)';
                    scheduleMdxSeparationScan(vid, false);
                } else {
                    mdxStatusText = 'Anlık filtre aktif · MDX-Net hazırlanıyor...';
                    prepareMdxVocalRemover(showNotice);
                }
            } else if (showNotice) {
                showMiniControlNotice('Dublaj açıldığında vokal silme anında etkinleşecek', false, 'MDX', 2600);
            }
        } else {
            // Stop instrumental & instant bridge immediately; keep WebGPU session warm for 45s grace before releasing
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
            }, 45000);
        }
        updateUI();
    }

    function handleDubVocalRemovalToggle() {
        if (!supportsVoiceDubbing) return;
        const nextVal = !settings.dubVocalRemoval;
        saveSettings({ dubVocalRemoval: nextVal });
        applyDubVocalRemovalToggle(nextVal, true);
    }

    function resetLiveTranslateState(clearSegments = true) {
        liveTranslateRunEpoch += 1;
        liveActiveSegKey = '';
        liveActiveSegStartSec = -1;
        liveActiveSegEndSec = -1;
        liveLastPruneSec = -1;
        liveAutoPausedForWarmup = false;
        liveInternalPauseInProgress = false;
        liveInternalPlayInProgress = false;
        liveWarmupBypassed = false;
        liveSeekPrunedAnchorSec = -1;
        liveWarmupStartedMs = 0;
        liveWaitForCuesStartMs = 0;
        liveLastWarmupNoticeKey = '';
        hideDubWarmupBanner();
        if (liveRetryTimer) {
            clearTimeout(liveRetryTimer);
            liveRetryTimer = null;
        }
        liveRateCooldownUntilMs = 0;
        liveInFlightSegKeys.clear();
        liveInFlightSpanByKey.clear();
        if (clearSegments) {
            dubLiveHasStartedOnce = false;
            livePrefetchedSegKeys.clear();
            liveReadySegKeys.clear();
            liveReadySpanByKey.clear();
            liveReadyVoiceByKey.clear();
            liveFailedSegKeys.clear();
            liveDispatchedSegKeys.clear();
            liveDispatchedCueIndices.clear();
            liveDispatchedSpans.length = 0;
            liveRetryCountMap.clear();
            clearLiveSubtitleCues();
            liveCachedVideoKey = '';
            liveSegments = [];
            liveUnCaptionedCursorSec = -1;
            liveSpeakerAnalysisEpoch += 1;
            liveSpeakerAnalysisInFlight = false;
            liveSpeakerAnalysisStartedMs = 0;
            liveSpeakerAnalysisConsecFails = 0;
            liveAnalyzedRanges.length = 0;
            liveAudioAlignEpoch += 1;
            liveAudioAlignInFlight = false;
            liveAudioAlignStartedMs = 0;
            liveAudioAlignConsecFails = 0;
            liveAudioAlignCooldownUntilMs = 0;
            liveAudioAlignPermanentError = false;
            if (liveAudioAlignRetryTimer) {
                clearTimeout(liveAudioAlignRetryTimer);
                liveAudioAlignRetryTimer = null;
            }
            liveAudioAlignedRanges.length = 0;
            liveAudioAlignedWindows.length = 0;
            liveVoiceAnchorSamples.clear();
            if (liveSpeakerDirector) liveSpeakerDirector.reset(settings.dubGenderMode);
        }
    }

    function applyDubLiveTranslateToggle(nextValRaw, showNotice) {
        if (!supportsVoiceDubbing) return;
        const nextVal = !supportsLocalTts ? true : Boolean(nextValRaw);
        settings.dubLiveTranslate = nextVal;
        if (appliedDubLiveTranslate === nextVal) {
            updateUI();
            return;
        }
        appliedDubLiveTranslate = nextVal;
        const vid = document.querySelector('video');
        stopVoiceDubbing(vid);
        syncMseTapControl(false);
        if (nextVal) {
            resetLiveTranslateState(true);
            const keys = getOrderedApiKeys();
            if (keys.length === 0) {
                liveTranslateStatusText = 'Önce AI sekmesinden Gemini API anahtarı ekleyin';
                if (showNotice) {
                    showMiniControlNotice(liveTranslateStatusText, true, 'LIVE', 3200);
                }
            } else {
                liveTranslateStatusText = `Hazır · ${keys.length} anahtar havuzu`;
                if (settings.voiceDubEnabled) {
                    const ui = getBrowserUiStrings();
                    dubReadyEp = 'live';
                    dubReadyLabel = liveTranslateStatusText;
                    if (showNotice) {
                        showMiniControlNotice(`${ui.dubLiveTranslateTitle || 'Gemini 4 Live Çeviri'} (${keys.length} anahtar)`, false, 'LIVE', 2600);
                    }
                } else if (showNotice) {
                    showMiniControlNotice('Dublaj açıldığında Gemini 4 Live Çeviri etkinleşecek', false, 'LIVE', 2600);
                }
            }
            ensureAiSpeakerTagsUpgraded();
        } else {
            liveTranslateStatusText = '';
            resetLiveTranslateState(true);
            sendDubMessage({ type: 'DUB_LIVE_STOP', clearCache: true });
            sendDubMessage({ type: 'DUB_SPEAKER_DISPOSE' });
            if (settings.voiceDubEnabled && !dubEngineReady && !dubEnginePreparing) {
                prepareDubEngine(false);
            }
        }
        updateUI();
    }

    function handleDubLiveTranslateToggle() {
        if (!supportsVoiceDubbing) return;
        if (!supportsLocalTts) {
            if (!settings.dubLiveTranslate) {
                settings.dubLiveTranslate = true;
                saveSettings({ dubLiveTranslate: true });
                applyDubLiveTranslateToggle(true, true);
            } else {
                showMiniControlNotice('Bu pakette yalnızca Yapay Zeka Dublaj motoru bulunur', false, 'LIVE', 2200);
            }
            return;
        }
        const nextVal = !settings.dubLiveTranslate;
        settings.dubLiveTranslateUserSet = true;
        saveSettings({ dubLiveTranslate: nextVal, dubLiveTranslateUserSet: true });
        applyDubLiveTranslateToggle(nextVal, true);
        if (nextVal && !(settings.geminiApiKey && settings.geminiApiKey.trim())) {
            openQuickApiKeyModal({
                onSaved: () => {
                    liveTranslateStatusText = `Hazır · ${getOrderedApiKeys().length} anahtar havuzu`;
                    updateUI();
                }
            });
        }
    }

    function applyDubSensitiveSpeechToggle(nextValRaw, showNotice) {
        if (!supportsVoiceDubbing) return;
        const nextVal = Boolean(nextValRaw);
        const changed = Boolean(settings.dubSensitiveSpeech) !== nextVal;
        settings.dubSensitiveSpeech = nextVal;
        if (changed && settings.dubLiveTranslate && settings.voiceDubEnabled) {
            const vid = document.querySelector('video');
            liveWarmupBypassed = false;
            liveSeekAnchorSec = vid ? (vid.currentTime || 0) : -1;
            liveReadySegKeys.clear();
            liveFailedSegKeys.clear();
            liveRetryCountMap.clear();
            rebuildMergedLiveSubtitleCues();
            invalidateSubtitleRenderCache(false);
            const stopP = stopVoiceDubbing(vid, { abortPrefetches: true, clearCache: true });
            const restartEpoch = liveTranslateRunEpoch;
            Promise.resolve(stopP).finally(() => {
                if (restartEpoch !== liveTranslateRunEpoch || !settings.dubLiveTranslate || !settings.voiceDubEnabled) return;
                const curVid = document.querySelector('video') || vid;
                scheduleLiveTranslateLookahead(curVid, curVid ? curVid.currentTime : 0);
            });
            if (showNotice) {
                showMiniControlNotice(
                    nextVal ? 'Kısık / Arka Plan Ses Algılama: Açık' : 'Kısık / Arka Plan Ses Algılama: Kapalı',
                    false,
                    'LIVE',
                    2400
                );
            }
        }
        updateUI();
    }

    function handleDubSensitiveSpeechToggle() {
        if (!supportsVoiceDubbing) return;
        const nextVal = !isDubSensitiveSpeechEffectivelyEnabled();
        channelRuleUserTouched.sensitiveSpeech = true;
        saveSettings({ dubSensitiveSpeech: nextVal });
        applyDubSensitiveSpeechToggle(nextVal, true);
    }

    function applyDubLiveVoiceMode(nextModeRaw, showNotice) {
        if (!supportsVoiceDubbing) return;
        const nextMode = normalizeDubLiveVoiceMode(nextModeRaw);
        const curModel = normalizeDubLiveModel(settings.dubLiveModel);
        const changed = settings.dubLiveVoiceMode !== nextMode || settings.dubLiveModel !== curModel;
        settings.dubLiveVoiceMode = nextMode;
        settings.dubLiveModel = 'gemini-4-live';
        if (changed) {
            saveSettings({ dubLiveVoiceMode: nextMode, dubLiveModel: 'gemini-4-live' });
        }
        if (changed && settings.dubLiveTranslate && settings.voiceDubEnabled) {
            const vid = document.querySelector('video');
            liveWarmupBypassed = false;
            liveSeekAnchorSec = vid ? (vid.currentTime || 0) : -1;
            rebuildMergedLiveSubtitleCues();
            invalidateSubtitleRenderCache(false);
            const stopP = stopVoiceDubbing(vid, { abortPrefetches: true, clearCache: false });
            const restartEpoch = liveTranslateRunEpoch;
            if (nextMode === 'charon' || nextMode === 'aoede') {
                sendDubMessage({ type: 'DUB_SPEAKER_DISPOSE' });
            }
            Promise.resolve(stopP).finally(() => {
                if (restartEpoch !== liveTranslateRunEpoch || !settings.dubLiveTranslate || !settings.voiceDubEnabled) return;
                const curVid = document.querySelector('video') || vid;
                scheduleLiveTranslateLookahead(curVid, curVid ? curVid.currentTime : 0);
            });
            if (showNotice) {
                const modeTitle = nextMode === 'auto_studio'
                    ? 'Akıllı Çoklu Stüdyo'
                    : (nextMode === 'charon' ? 'Sabit Erkek (Charon)' : 'Sabit Kadın (Aoede)');
                showMiniControlNotice(`Live Ses: ${modeTitle}`, false, 'LIVE', 2800);
            }
        }
        updateUI();
    }

    function applyDubLiveModel(_nextModelRaw, showNotice) {
        if (!supportsVoiceDubbing) return;
        const nextModel = 'gemini-4-live';
        const changed = settings.dubLiveModel !== nextModel;
        settings.dubLiveModel = nextModel;
        if (changed) {
            saveSettings({ dubLiveModel: nextModel });
            if (settings.dubLiveTranslate && settings.voiceDubEnabled) {
                const vid = document.querySelector('video');
                liveWarmupBypassed = false;
                liveSeekAnchorSec = vid ? (vid.currentTime || 0) : -1;
                rebuildMergedLiveSubtitleCues();
                invalidateSubtitleRenderCache(false);
                const stopP = stopVoiceDubbing(vid, { abortPrefetches: true, clearCache: false });
                const restartEpoch = liveTranslateRunEpoch;
                Promise.resolve(stopP).finally(() => {
                    if (restartEpoch !== liveTranslateRunEpoch || !settings.dubLiveTranslate || !settings.voiceDubEnabled) return;
                    const curVid = document.querySelector('video') || vid;
                    scheduleLiveTranslateLookahead(curVid, curVid ? curVid.currentTime : 0);
                });
            }
            if (showNotice) {
                showMiniControlNotice(`Live Model: ${getDubLiveModelLabel(nextModel)}`, false, 'LIVE', 2200);
            }
        }
        updateUI();
    }

    function applyDubLiveScriptMode(nextModeRaw, showNotice) {
        if (!supportsVoiceDubbing) return;
        const nextMode = normalizeDubLiveScriptMode(nextModeRaw);
        const curModel = normalizeDubLiveModel(settings.dubLiveModel);
        const changed = normalizeDubLiveScriptMode(settings.dubLiveScriptMode) !== nextMode || settings.dubLiveModel !== curModel;
        settings.dubLiveScriptMode = nextMode;
        settings.dubLiveModel = 'gemini-4-live';
        if (changed) {
            saveSettings({ dubLiveScriptMode: nextMode, dubLiveModel: 'gemini-4-live' });
        }
        if (changed && settings.dubLiveTranslate && settings.voiceDubEnabled) {
            const vid = document.querySelector('video');
            liveWarmupBypassed = false;
            liveSeekAnchorSec = vid ? (vid.currentTime || 0) : -1;
            rebuildMergedLiveSubtitleCues();
            invalidateSubtitleRenderCache(false);
            const stopP = stopVoiceDubbing(vid, { abortPrefetches: true, clearCache: false });
            const restartEpoch = liveTranslateRunEpoch;
            Promise.resolve(stopP).finally(() => {
                if (restartEpoch !== liveTranslateRunEpoch || !settings.dubLiveTranslate || !settings.voiceDubEnabled) return;
                const curVid = document.querySelector('video') || vid;
                scheduleLiveTranslateLookahead(curVid, curVid ? curVid.currentTime : 0);
            });
            if (showNotice) {
                showMiniControlNotice(`Live Betik: ${getDubLiveScriptModeLabel(nextMode)}`, false, 'LIVE', 2400);
            }
        }
        updateUI();
    }

    function applyDubLiveSpeakerCount(nextCountRaw, showNotice) {
        if (!supportsVoiceDubbing) return;
        const nextCount = normalizeDubLiveSpeakerCount(nextCountRaw);
        channelRuleUserTouched.speakerCount = true;
        const changed = normalizeDubLiveSpeakerCount(settings.dubLiveSpeakerCount) !== nextCount;
        settings.dubLiveSpeakerCount = nextCount;
        if (liveSpeakerDirector && typeof liveSpeakerDirector.setSpeakerCountMode === 'function') {
            liveSpeakerDirector.setSpeakerCountMode(nextCount);
        }
        liveSingleLockedVoice = '';
        liveCachedVideoKey = '';
        if (changed) {
            saveSettings({ dubLiveSpeakerCount: nextCount });
        }
        if (changed && settings.dubLiveTranslate && settings.voiceDubEnabled) {
            const vid = document.querySelector('video');
            liveWarmupBypassed = false;
            liveSeekAnchorSec = vid ? (vid.currentTime || 0) : -1;
            rebuildMergedLiveSubtitleCues();
            invalidateSubtitleRenderCache(false);
            const stopP = stopVoiceDubbing(vid, { abortPrefetches: true, clearCache: false });
            const restartEpoch = liveTranslateRunEpoch;
            Promise.resolve(stopP).finally(() => {
                if (restartEpoch !== liveTranslateRunEpoch || !settings.dubLiveTranslate || !settings.voiceDubEnabled) return;
                const curVid = document.querySelector('video') || vid;
                scheduleLiveTranslateLookahead(curVid, curVid ? curVid.currentTime : 0);
            });
            if (showNotice) {
                const label = nextCount === 'single' ? 'Tek Konuşmacı Modu' : 'Birden Fazla Konuşmacı Modu';
                showMiniControlNotice(label, false, 'LIVE', 2500);
            }
            if (nextCount === 'multi') {
                ensureAiSpeakerTagsUpgraded();
            }
        }
        updateUI();
    }

    function applyDubLiveSingleVoice(voiceIdRaw, showNotice) {
        if (!supportsVoiceDubbing) return;
        const nextVoice = normalizeDubLiveSingleVoice(voiceIdRaw);
        channelRuleUserTouched.singleVoice = true;
        const changed = normalizeDubLiveSingleVoice(settings.dubLiveSingleVoice) !== nextVoice;
        settings.dubLiveSingleVoice = nextVoice;
        liveSingleLockedVoice = nextVoice;
        if (changed) {
            saveSettings({ dubLiveSingleVoice: nextVoice });
        }
        if (changed && settings.dubLiveTranslate && settings.voiceDubEnabled && getEffectiveDubSpeakerCount() === 'single') {
            const vid = document.querySelector('video');
            liveWarmupBypassed = false;
            liveSeekAnchorSec = vid ? (vid.currentTime || 0) : -1;
            const stopP = stopVoiceDubbing(vid, { abortPrefetches: true, clearCache: true });
            const restartEpoch = liveTranslateRunEpoch;
            Promise.resolve(stopP).finally(() => {
                if (restartEpoch !== liveTranslateRunEpoch || !settings.dubLiveTranslate || !settings.voiceDubEnabled) return;
                const curVid = document.querySelector('video') || vid;
                scheduleLiveTranslateLookahead(curVid, curVid ? curVid.currentTime : 0);
            });
            if (showNotice) {
                showMiniControlNotice(nextVoice ? `Seslendirmen: ${nextVoice}` : 'Seslendirmen: Otomatik', false, 'LIVE', 2400);
            }
        } else if (changed && showNotice) {
            showMiniControlNotice(nextVoice ? `Seslendirmen: ${nextVoice}` : 'Seslendirmen: Otomatik', false, 'LIVE', 2200);
        }
        updateUI();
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
            liveMseMaxCoveredEndSec = 0;
            liveMseLastGrowthMs = Date.now();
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
            const wantLiveTranslate = Boolean(settings.dubLiveTranslate && mseTimeline && SpeakerDetectorApi);
            if (!supportsVoiceDubbing || !settings.voiceDubEnabled || (!wantAutoVoice && !wantVocalRemoval && !wantLiveTranslate) || lastAdPlayingState) return;

            const startSec = Number(d.startSec);
            const buf = d.buf;
            if (!Number.isFinite(startSec) || buf.byteLength < 64) return;
            // Cache compact compressed packet when vocal removal is off so toggling it ON mid-video has instant audio
            if (supportsLocalTts && !wantVocalRemoval) {
                const curVidForRing = document.querySelector('video');
                pushMdxEncodedRing(startSec, buf, curVidForRing ? curVidForRing.currentTime : startSec);
            }
            const decodeMseEpoch = mseTimelineEpoch;
            msePendingDecodes += 1;

            mseDecodeChain = mseDecodeChain.then(async () => {
                try {
                    if (decodeMseEpoch !== mseTimelineEpoch || !settings.voiceDubEnabled) return;
                    const needStereo = Boolean(settings.dubVocalRemoval);
                    const needSpk = Boolean(settings.dubAutoVoice && mseTimeline && SpeakerDetectorApi);
                    const needLive = Boolean(settings.dubLiveTranslate && mseTimeline && SpeakerDetectorApi);
                    if (!needStereo && !needSpk && !needLive) return;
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
                        if ((needSpk || needLive) && mseTimeline) {
                            const pcm16 = SpeakerDetectorApi.resampleAudioBufferTo16kMono(audioBuf);
                            mseTimeline.addSegment(startSec, pcm16);
                            const coveredEnd = startSec + (pcm16 ? (pcm16.length / 16000) : 0);
                            const vidNowT = vid ? (vid.currentTime || 0) : 0;
                            if (coveredEnd > liveMseMaxCoveredEndSec + 0.25 || coveredEnd >= vidNowT - 0.5) {
                                liveMseMaxCoveredEndSec = Math.max(liveMseMaxCoveredEndSec, coveredEnd);
                                liveMseLastGrowthMs = Date.now();
                            }
                            if (needSpk && vid && cachedDubUnits.length > 0) {
                                scheduleLookaheadSpeakerScan(cachedDubUnits, vid.currentTime || 0);
                            }
                            if (needLive && vid) {
                                scheduleLiveTranslateLookahead(vid, vid.currentTime || 0);
                            }
                        }
                    } catch (e) { }
                } finally {
                    msePendingDecodes = Math.max(0, msePendingDecodes - 1);
                }
            }).catch(() => {
                msePendingDecodes = Math.max(0, msePendingDecodes - 1);
            });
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
        if (liveSpeakerDirector) liveSpeakerDirector.setGenderMode(nextMode);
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
            if (settings.dubLiveTranslate) {
                liveWarmupBypassed = false;
                liveSeekAnchorSec = vid ? (vid.currentTime || 0) : -1;
                rebuildMergedLiveSubtitleCues();
                invalidateSubtitleRenderCache(false);
                stopVoiceDubbing(vid, { abortPrefetches: true, clearCache: false });
                scheduleLiveTranslateLookahead(vid, vid ? vid.currentTime || 0 : 0);
            } else {
                stopVoiceDubbing(vid);
                if (cachedDubUnits.length > 0 && dubEngineReady) {
                    scheduleLookaheadSpeakerScan(cachedDubUnits, vid ? vid.currentTime || 0 : 0);
                }
            }
            if (showToast) {
                const modeLabel = nextMode === 'male'
                    ? (ui.dubModeMale || 'Sadece Erkek')
                    : (nextMode === 'female' ? (ui.dubModeFemale || 'Sadece Kadın') : (ui.dubModeAuto || 'Oto Cinsiyet'));
                showMiniControlNotice(settings.dubLiveTranslate ? `Live Cinsiyet: ${modeLabel}` : `${modeLabel} · ${getDubVoiceMeta(autoDetectedVoiceId).name}`, false, settings.dubLiveTranslate ? 'LIVE' : 'AI', 1800);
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
        const nextHide = !isDubHideSubtitlesEffectivelyEnabled();
        channelRuleUserTouched.hideSubs = true;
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
        const rmsFloor = isDubSensitiveSpeechEffectivelyEnabled()
            ? Math.max(0.0007, 0.0038 * volFactor)
            : Math.max(0.0018, 0.009 * volFactor);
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

    function isChannelClosedErr(errMsg) {
        const low = String(errMsg || '').toLowerCase();
        return low.includes('message channel closed')
            || low.includes('message port closed')
            || low.includes('receiving end does not exist')
            || low.includes('could not establish connection');
    }

    function prepareDubEngine(showNotice, retryAttempt = 0) {
        if (!supportsVoiceDubbing) return;
        const ui = getBrowserUiStrings();
        if (dubEngineReady) {
            if (showNotice) {
                const readyMsg = dubReadyLabel || formatDubReadyLabel(dubReadyEp || 'webgpu', settings.dubVoice, ui);
                showMiniControlNotice(readyMsg, false, readyMsg.includes('CPU') ? 'CPU' : 'GPU', 1800);
            }
            return;
        }
        if (dubEnginePreparing && retryAttempt === 0) {
            if (showNotice) showMiniControlNotice(ui.voiceDubPreparing, false, 'BETA', 45000);
            return;
        }
        dubEnginePreparing = true;
        dubReadyEp = '';
        dubReadyLabel = '';
        if (showNotice && retryAttempt === 0) {
            showMiniControlNotice(ui.voiceDubPreparing, false, 'BETA', 45000);
        }
        const activeVoice = normalizeDubVoiceId(settings.dubVoice);
        const warmSpeakers = Boolean(settings.dubAutoVoice);
        const warmGender = Boolean(warmSpeakers && normalizeDubGenderMode(settings.dubGenderMode) === 'auto');
        const isPerf = Boolean(settings.dubPerformanceMode);
        sendDubMessage({ type: 'DUB_PREPARE', voice: activeVoice, warmSpeakers, warmGender, performanceMode: isPerf }).then((res) => {
            if (!settings.voiceDubEnabled) {
                dubEnginePreparing = false;
                hideMiniControlNotice();
                return;
            }
            if (res && res.ok) {
                dubEnginePreparing = false;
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
                if (settings.dubVocalRemoval && !mdxReady && !mdxPreparing) {
                    prepareMdxVocalRemover(showNotice);
                }
                updateUI();
                if (showNotice) {
                    const epBadge = res.ep === 'webgpu' ? 'GPU' : (res.ep === 'wasm' ? 'CPU' : 'BETA');
                    showMiniControlNotice(dubReadyLabel, false, epBadge, 2200);
                }
                return;
            }
            const errMsg = String((res && (res.message || res.error)) || '');
            if (retryAttempt < 1 && isChannelClosedErr(errMsg)) {
                setTimeout(() => {
                    if (!settings.voiceDubEnabled || dubEngineReady) {
                        dubEnginePreparing = false;
                        return;
                    }
                    prepareDubEngine(showNotice, retryAttempt + 1);
                }, 250);
                return;
            }
            dubEnginePreparing = false;
            dubEngineReady = false;
            dubReadyEp = '';
            dubReadyLabel = '';
            if (errMsg.toLowerCase().includes('context invalidated')) {
                showMiniControlNotice('Eklenti güncellendi — F5 ile sayfayı yenileyin', true, '!', 5000);
            } else {
                const displayMsg = isChannelClosedErr(errMsg)
                    ? 'Ses motoru başlatılamadı (arka plan kanalı kapandı) — Tarayıcı Grafik Hızlandırma veya tekrar deneme önerilir'
                    : (errMsg || 'Ses motoru başlatılamadı');
                showMiniControlNotice(displayMsg, true, '!', 5000);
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
                const graph = {
                    mode: 'webaudio',
                    ctx,
                    source,
                    vocalFilter,
                    duckGain,
                    mdxInstGain,
                    bridgeGain: null,
                    lastTargetInstGain: 0,
                    lastTargetBridgeGain: 0,
                    speakerAnalyser,
                    isDucked: false
                };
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
        recordChronoEvent(
            'VIDEO_DUCK',
            `ducked=${Boolean(shouldDuck)} mode=${g.mode} duckRatio=${duckRatio.toFixed(2)} mdx=${Boolean(mdxActiveOnVideo)} curVol=${Number.isFinite(video.volume) ? video.volume.toFixed(2) : 'na'}`,
            null,
            video.currentTime
        );

        if (g.mode === 'webaudio' && g.ctx) {
            const setOrRampParam = (param, targetVal, rampSec) => {
                if (!param) return;
                if (g.ctx.state !== 'running') {
                    param.value = targetVal;
                    return;
                }
                const now = g.ctx.currentTime;
                param.cancelScheduledValues(now);
                param.setValueAtTime(param.value, now);
                param.linearRampToValueAtTime(targetVal, now + rampSec);
            };
            if (mdxActiveOnVideo && g.mdxInstGain) {
                try {
                    if (g.ctx.state !== 'running' && typeof g.ctx.resume === 'function') g.ctx.resume().catch(() => { });
                    const ramp = shouldDuck ? 0.06 : 0.22;
                    const nextTarget = getVocalRemovalInstGain(video, shouldDuck);
                    g.lastTargetInstGain = nextTarget;
                    setOrRampParam(g.mdxInstGain.gain, nextTarget, ramp);
                } catch (_e) { }
                return;
            }
            if (mdxBridgeActiveOnVideo && g.bridgeGain) {
                try {
                    if (g.ctx.state !== 'running' && typeof g.ctx.resume === 'function') g.ctx.resume().catch(() => { });
                    const ramp = shouldDuck ? 0.055 : 0.20;
                    const nextBridge = getVocalRemovalBgMultiplier(shouldDuck);
                    g.lastTargetBridgeGain = nextBridge;
                    setOrRampParam(g.bridgeGain.gain, nextBridge, ramp);
                } catch (_e) { }
                return;
            }
            try {
                if (g.ctx.state !== 'running' && typeof g.ctx.resume === 'function') g.ctx.resume().catch(() => { });
                const ramp = shouldDuck ? 0.06 : 0.24;
                setOrRampParam(g.duckGain.gain, shouldDuck ? Math.max(0.0001, duckRatio) : 1.0, ramp);
                setOrRampParam(g.vocalFilter.gain, shouldDuck ? -10.0 : 0, ramp);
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

    let dubPausedKeepaliveTimer = null;

    function stopDubPausedKeepalive() {
        if (dubPausedKeepaliveTimer) {
            clearInterval(dubPausedKeepaliveTimer);
            dubPausedKeepaliveTimer = null;
        }
    }

    function pauseVoiceDubbing(video) {
        if (dubDuckReleaseTimer) {
            clearTimeout(dubDuckReleaseTimer);
            dubDuckReleaseTimer = null;
        }
        wasDubVideoPaused = true;
        dubPausedAtWallMs = Date.now();
        recordChronoEvent('VIDEO_CTRL', `PAUSE_DUB playGen=${dubPlayGen}`, null, video ? video.currentTime : NaN);
        dubClipPlaying = false;
        liveSeekAnchorSec = -1;
        autoProbeCueIdx = -1;
        autoProbeStartMs = 0;
        sendDubMessage({ type: 'DUB_PAUSE', playGeneration: dubPlayGen }).then(syncLiveOffscreenSession);
        stopMdxInstrumentalPlayback(video || document.querySelector('video'), true);
        setVideoDubDucking(video || document.querySelector('video'), false);
        // Keep SW & offscreen state anchored while user pauses AFK with Live dubbing active (<30s SW idle limit)
        stopDubPausedKeepalive();
        if (settings.voiceDubEnabled && settings.dubLiveTranslate) {
            dubPausedKeepaliveTimer = setInterval(() => {
                if (!settings.voiceDubEnabled || !settings.dubLiveTranslate || !wasDubVideoPaused) {
                    stopDubPausedKeepalive();
                    return;
                }
                sendDubMessage({ type: 'DUB_KEEPALIVE', liveTranslate: true });
            }, 18000);
        }
    }

    function resumeVoiceDubbing(video) {
        stopDubPausedKeepalive();
        if (!wasDubVideoPaused) return;
        wasDubVideoPaused = false;
        const pauseElapsedMs = dubPausedAtWallMs > 0 ? Math.max(0, Date.now() - dubPausedAtWallMs) : 0;
        dubPausedAtWallMs = 0;
        if (!settings.voiceDubEnabled || (!settings.subtitlesVisible && !settings.dubLiveTranslate)) return;
        const t = video ? video.currentTime : 0;
        const rate = Math.max(0.5, (video && video.playbackRate) || 1);
        recordChronoEvent('VIDEO_CTRL', `RESUME_DUB pauseElapsed=${pauseElapsedMs}ms rate=${rate.toFixed(2)} live=${Boolean(settings.dubLiveTranslate)}`, null, t);
        if (settings.dubLiveTranslate) {
            // Re-anchor cleanly to exact video.currentTime on any pause >= 450ms or post-seek resume
            // to eliminate clock drift and ensure backward-seeked yellow segments replay cleanly.
            if (pauseElapsedMs >= 450 || !liveActiveSegKey) {
                const pruneAnchorSec = liveSeekAnchorSec >= 0 ? Math.min(liveSeekAnchorSec, t) : t;
                dubClipPlaying = false;
                clearActiveLivePlaybackState();
                liveSeekAnchorSec = -1;
                liveSeekPrunedAnchorSec = -1;
                pruneLiveDispatchedFromSec(pruneAnchorSec);
                liveWarmupBypassed = false;
                lastDubLoopTime = t;
                lastDubLoopWallMs = Date.now();
                dubPlayGen += 1;
                const activeIdxAtT = findLiveSegmentAt(liveSegments, t);
                const remAtT = activeIdxAtT !== -1
                    ? Math.max(0, (liveSegments[activeIdxAtT].end - Math.max(t, liveSegments[activeIdxAtT].start)) / rate)
                    : 0;
                if (activeIdxAtT !== -1 && remAtT >= 0.35) {
                    const activeKeyAtT = buildLiveSegKey(liveSegments[activeIdxAtT]);
                    liveDispatchedSegKeys.delete(activeKeyAtT);
                    livePendingForceRestart = true;
                    if (video) scheduleLiveTranslateLookahead(video, t, { ignoreCueWait: true });
                    scheduleSubtitleTick();
                } else {
                    livePendingForceRestart = true;
                    const resumeEpoch = liveTranslateRunEpoch;
                    sendDubMessage({
                        type: 'DUB_LIVE_STOP',
                        playGeneration: dubPlayGen,
                        clearCache: false,
                        abortPrefetches: false
                    }).then((stopRes) => {
                        syncLiveOffscreenSession(stopRes);
                        if (resumeEpoch === liveTranslateRunEpoch && video && settings.voiceDubEnabled && settings.dubLiveTranslate) {
                            scheduleLiveTranslateLookahead(video, video.currentTime || t, { ignoreCueWait: true });
                            scheduleSubtitleTick();
                        }
                    });
                    scheduleSubtitleTick();
                }
                return;
            }
            if (liveActiveSegKey && liveActiveSegStartSec >= 0 && t >= liveActiveSegStartSec - 0.14 && t <= liveActiveSegEndSec + 0.50) {
                dubClipPlaying = true;
                setVideoDubDucking(video, true);
                lastDubLoopTime = t;
                lastDubLoopWallMs = Date.now();
                const resumeGen = dubPlayGen;
                const activeSegObj = liveSegments.find((s) => buildLiveSegKey(s) === liveActiveSegKey) || null;
                sendDubMessage({
                    type: 'DUB_RESUME',
                    cueIdx: activeSegObj ? activeSegObj.segIdx : -1,
                    mediaTimeSec: t,
                    playbackRate: rate,
                    playGeneration: resumeGen
                }).then((res) => {
                    syncLiveOffscreenSession(res);
                    if (resumeGen !== dubPlayGen || !video || video.paused || !settings.voiceDubEnabled) return;
                    if (res && res.skippedLate) {
                        dubClipPlaying = false;
                        clearActiveLivePlaybackState();
                        setVideoDubDucking(video, false);
                    } else if (res && res.needsReplay) {
                        dubClipPlaying = false;
                        clearActiveLivePlaybackState();
                        livePendingForceRestart = true;
                        scheduleSubtitleTick();
                    }
                });
                return;
            }
            dubClipPlaying = false;
            clearActiveLivePlaybackState();
            lastDubLoopTime = t;
            lastDubLoopWallMs = Date.now();
            return;
        }
        const units = cachedDubUnits.length > 0 ? cachedDubUnits : activeCues;
        if (lastSpokenCueIdx >= 0 && lastSpokenCueIdx < units.length) {
            const cue = units[lastSpokenCueIdx];
            if (t >= cue.start - 0.14 && t <= cue.end + 0.35) {
                dubClipPlaying = true;
                setVideoDubDucking(video, true);
                lastDubLoopTime = t;
                lastDubLoopWallMs = Date.now();
                const pausedCueIdx = lastSpokenCueIdx;
                const resumeGen = dubPlayGen;
                sendDubMessage({
                    type: 'DUB_RESUME',
                    cueIdx: pausedCueIdx,
                    cueOffsetSec: Math.max(0, t - cue.start),
                    fullWindowSec: Math.max(0.4, cue.end - cue.start),
                    mediaTimeSec: t,
                    playbackRate: rate,
                    playGeneration: resumeGen
                }).then((res) => {
                    if (resumeGen !== dubPlayGen || !video || video.paused || !settings.voiceDubEnabled) return;
                    if (res && res.skippedLate) {
                        dubClipPlaying = false;
                        setVideoDubDucking(video, false);
                    } else if (res && res.needsReplay) {
                        dubClipPlaying = false;
                        dubAllowLateReplayCueIdx = pausedCueIdx;
                        lastSpokenCueIdx = -1;
                        lastSpokenUnitText = '';
                        scheduleSubtitleTick();
                    }
                });
                return;
            }
        }
        dubClipPlaying = false;
        lastDubLoopTime = t;
        lastDubLoopWallMs = Date.now();
    }

    function isLiveTimeAlreadyPinned(t) {
        if (!Array.isArray(liveSegments) || liveSegments.length === 0) return false;
        const idx = findLiveSegmentAt(liveSegments, t);
        if (idx === -1) return false;
        return liveReadySegKeys.has(buildLiveSegKey(liveSegments[idx]));
    }

    function stopVoiceDubbing(video, opts = {}) {
        stopDubPausedKeepalive();
        if (dubDuckReleaseTimer) {
            clearTimeout(dubDuckReleaseTimer);
            dubDuckReleaseTimer = null;
        }
        const abortPrefetches = opts.abortPrefetches !== false;
        const clearCache = Boolean(opts.clearCache);
        const hadActive = lastSpokenCueIdx !== -1 || Boolean(liveActiveSegKey) || wasDubVideoPaused || dubClipPlaying || liveAutoPausedForWarmup;
        lastSpokenCueIdx = -1;
        lastSpokenUnitText = '';
        dubAllowLateReplayCueIdx = -1;
        liveActiveSegKey = '';
        liveActiveSegStartSec = -1;
        liveActiveSegEndSec = -1;
        autoProbeCueIdx = -1;
        autoProbeStartMs = 0;
        lastDubLoopTime = -1;
        lastDubLoopWallMs = 0;
        wasDubVideoPaused = false;
        dubClipPlaying = false;
        dubPrefetchedKeys.clear();
        if (clearCache || !settings.voiceDubEnabled) {
            hideDubWarmupBanner();
            clearDubPreparedTimeline();
        } else {
            refreshDubProgressOverlay(video);
        }
        if (settings.dubLiveTranslate) {
            liveAutoPausedForWarmup = false;
            liveInternalPauseInProgress = false;
            liveInternalPlayInProgress = false;
            liveWarmupStartedMs = 0;
            liveWaitForCuesStartMs = 0;
            liveLastWarmupNoticeKey = '';
            if (clearCache) {
                liveLastPruneSec = -1;
                dubLiveHasStartedOnce = false;
            }
            if (abortPrefetches || clearCache) {
                hideDubWarmupBanner();
                liveTranslateRunEpoch += 1;
                liveSpeakerAnalysisEpoch += 1;
                liveSpeakerAnalysisInFlight = false;
                liveSpeakerAnalysisStartedMs = 0;
                liveSpeakerAnalysisConsecFails = 0;
                if (liveRetryTimer) {
                    clearTimeout(liveRetryTimer);
                    liveRetryTimer = null;
                }
                liveRateCooldownUntilMs = 0;
                liveInFlightSegKeys.forEach((k) => {
                    if (!liveReadySegKeys.has(k)) livePrefetchedSegKeys.delete(k);
                });
                liveInFlightSegKeys.clear();
                liveInFlightSpanByKey.clear();
            }
        }
        dubPlayGen += 1;
        const skipRemoteStop = Boolean(opts && opts.skipRemoteStop);
        const stopPromise = (!skipRemoteStop && (hadActive || settings.voiceDubEnabled || clearCache))
            ? sendDubMessage({
                type: settings.dubLiveTranslate ? 'DUB_LIVE_STOP' : 'DUB_STOP',
                playGeneration: dubPlayGen,
                clearCache,
                abortPrefetches
            }).then(syncLiveOffscreenSession)
            : Promise.resolve();
        stopMdxInstrumentalPlayback(video || document.querySelector('video'), true);
        setVideoDubDucking(video || document.querySelector('video'), false);
        return stopPromise;
    }

    let lastRafTickMs = 0;
    let subtitleRafPending = false;
    let dubBgInterval = null;

    function pumpBackgroundVoiceDubbing(videoOverride) {
        if (!supportsVoiceDubbing || !settings.voiceDubEnabled || isGenerating) {
            return;
        }
        if (!settings.dubLiveTranslate && (!settings.subtitlesVisible || activeCues.length === 0)) {
            return;
        }
        const vid = getCurrentVideoId();
        if (vid !== currentVideoId || (activeCues.length > 0 && loadedVideoId && (!vid || loadedVideoId !== vid))) {
            resetSubtitlesForNewVideo(vid);
            return;
        }
        const video = videoOverride || document.querySelector('video');
        if (!video) return;
        // Do not run AUDIO_ALIGN / Gemini Live prefetching in a hidden tab whose video is paused
        // (unless actively warming up from an auto-pause on this tab).
        if (typeof document !== 'undefined' && document.hidden && video.paused && !liveAutoPausedForWarmup) {
            return;
        }
        const player = cachedPlayerEl && cachedPlayerEl.isConnected
            ? cachedPlayerEl
            : document.querySelector('#movie_player, .html5-video-player');
        if (player) cachedPlayerEl = player;
        const adNow = syncAdPlaybackState(player);
        const effectivePrimary = getEffectivePrimaryLang();
        const profile = getLangProfile(effectivePrimary);
        processVoiceDubbing(video, video.currentTime, adNow, profile);
        // Keep visible subtitles continuously synced even when Chrome pauses requestAnimationFrame
        // (e.g., background/occluded tab or post-AFK pause transition), and revive rAF when foregrounded.
        const textEl = (cachedTextEl && cachedTextEl.isConnected) ? cachedTextEl : document.getElementById('fysText');
        if (textEl) cachedTextEl = textEl;
        const rafStale = !lastRafTickMs || (Date.now() - lastRafTickMs) > 150;
        if (textEl && !isStatusLock && !isGenerating && rafStale) {
            const subsVisibleNow = isSubtitlesEffectivelyVisible();
            const dubActiveNow = isVoiceDubEffectivelyEnabled();
            const dualEnabledNow = isDualEffectivelyEnabled();
            const liveDubActiveNow = Boolean(settings.dubLiveTranslate && dubActiveNow && !adNow);
            try {
                if ((adNow || !subsVisibleNow || activeCues.length === 0) && !liveDubActiveNow) {
                    if (textEl.style.visibility !== 'hidden') hideText(textEl);
                    lastDualRenderKey = '';
                    lastKaraokeKey = '';
                    lastPlainRenderKey = '';
                } else {
                    renderSubtitlesForTick(video, textEl, player, video.currentTime, adNow, effectivePrimary, profile, subsVisibleNow, dubActiveNow, dualEnabledNow, liveDubActiveNow);
                }
            } catch (_subErr) { }
        }
        if ((typeof document === 'undefined' || !document.hidden) && !subtitleRafPending && !pausedThrottleTimer) {
            scheduleSubtitleTick();
        }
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
                return;
            }
            if (!document.hidden) {
                lastPlainRenderKey = '';
                lastDualRenderKey = '';
                lastKaraokeKey = '';
                scheduleSubtitleTick();
            }
            if (!document.hidden && supportsVoiceDubbing && settings.voiceDubEnabled) {
                const vid = document.querySelector('video');
                if (vid && (vid.paused || wasDubVideoPaused)) {
                    lastDubLoopTime = vid.currentTime || 0;
                    lastDubLoopWallMs = Date.now();
                }
                if (vid && settings.dubLiveTranslate) {
                    const curT = vid.currentTime || 0;
                    scheduleLiveTranslateLookahead(vid, curT, { ignoreCueWait: true });
                    // Immediately resume warmup/playback and subtitle sync when returning from a background tab
                    pumpBackgroundVoiceDubbing(vid);
                }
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

    function activateVoiceDubbing(showNotice, opts = null) {
        const autoStartPaused = Boolean(showNotice || (opts && opts.autoStartPaused));
        enforceAiOnlyDubbingState();
        // Claim exclusive active-dubbing ownership for this tab so any other open YouTube tab
        // yields cleanly instead of competing for shared Gemini API keys & offscreen audio.
        sendDubMessage({ type: 'DUB_CLAIM_ACTIVE_TAB' });
        const vid = document.querySelector('video');
        hookDubVideoEvents(vid);
        ensureVideoVocalDucker(vid);
        syncMseTapControl(false);
        syncBackgroundDubTimer();
        if (settings.dubLiveTranslate) {
            liveActiveSegKey = '';
            liveActiveSegStartSec = -1;
            liveActiveSegEndSec = -1;
            lastDubLoopTime = -1;
            lastDubLoopWallMs = 0;
            liveWarmupBypassed = false;
            liveAutoPausedForWarmup = false;
            dubLiveHasStartedOnce = false;
            liveWarmupStartedMs = 0;
            hideDubWarmupBanner();
            liveSeekAnchorSec = vid ? (vid.currentTime || 0) : -1;
            liveMseLastGrowthMs = Date.now();
            const keys = getOrderedApiKeys();
            if (keys.length === 0) {
                liveTranslateStatusText = 'Önce AI sekmesinden Gemini API anahtarı ekleyin';
                if (showNotice) showMiniControlNotice(liveTranslateStatusText, true, 'LIVE', 3200);
            } else {
                liveTranslateStatusText = `Hazır · ${keys.length} anahtar havuzu`;
                dubReadyEp = 'live';
                dubReadyLabel = liveTranslateStatusText;
                if (showNotice) showMiniControlNotice(`${getDubLiveModelLabel(settings.dubLiveModel)} aktif (${keys.length} anahtar)`, false, 'LIVE', 2600);
                // When starting dubbing explicitly or via channel auto-dub while paused, enter warmup
                // immediately so dubbing begins preparing right away and auto-plays once ready.
                if (autoStartPaused && vid && vid.paused && !isYouTubeAdPlaying()) {
                    wasDubVideoPaused = false;
                    liveAutoPausedForWarmup = true;
                    liveWarmupStartedMs = Date.now();
                }
                if (vid) {
                    scheduleLiveTranslateLookahead(vid, vid.currentTime || 0, { ignoreCueWait: true });
                    scheduleSubtitleTick();
                }
            }
        } else {
            prepareDubEngine(showNotice);
        }
        if (settings.dubVocalRemoval && (settings.dubLiveTranslate || dubEngineReady)) {
            prepareMdxVocalRemover(showNotice);
        }
        ensureSubtitlesReadyForDubbing();
        if (settings.dubLiveTranslate) {
            ensureAiSpeakerTagsUpgraded();
        }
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
            if ((typeof document === 'undefined' || !document.hidden) && ((!subtitleRafPending && !pausedThrottleTimer) || (lastRafTickMs > 0 && (Date.now() - lastRafTickMs) > 240))) {
                scheduleSubtitleTick();
            }
            if (activeUsingAi && activeLongVideoAiSession && activeLongVideoAiSession.isLongVideo && !isGenerating) {
                activeLongVideoAiSession.ensureWindowAt(video.currentTime || 0, { isSeek: false });
            }
            if (!supportsVoiceDubbing || !settings.voiceDubEnabled) return;
            // Drive dubbing & subtitles continuously from media playback clock whenever rAF is paused (background tab or occluded window)
            if ((typeof document !== 'undefined' && document.hidden) || (lastRafTickMs > 0 && (Date.now() - lastRafTickMs) > 180)) {
                pumpBackgroundVoiceDubbing(video);
            }
        });
        video.addEventListener('pause', () => {
            if (!supportsVoiceDubbing || !settings.voiceDubEnabled) return;
            const wasInternalPause = liveInternalPauseInProgress;
            liveInternalPauseInProgress = false;
            lastDubLoopTime = video.currentTime || 0;
            lastDubLoopWallMs = Date.now();
            if (wasInternalPause || liveAutoPausedForWarmup) {
                liveInternalPauseAtMs = lastDubLoopWallMs;
                return;
            }
            pauseVoiceDubbing(video);
        });
        video.addEventListener('play', () => {
            if (!supportsVoiceDubbing || !settings.voiceDubEnabled) return;
            lastVideoPlayAtMs = Date.now();
            lastDubLoopTime = video.currentTime || 0;
            lastDubLoopWallMs = lastVideoPlayAtMs;
            if (liveInternalPlayInProgress) {
                liveInternalPlayInProgress = false;
                wasDubVideoPaused = false;
            } else if (liveAutoPausedForWarmup) {
                // Keep video locked paused until initial dubbing buffer is ready so playback cannot jump ahead silent
                const sinceInternalPauseMs = lastVideoPlayAtMs - liveInternalPauseAtMs;
                liveInternalPauseInProgress = true;
                liveInternalPauseAtMs = lastVideoPlayAtMs;
                video.pause();
                if (sinceInternalPauseMs >= 350) {
                    updateDubWarmupBanner({
                        sub: 'Ön dublaj bitene kadar video oynatılamaz · lütfen bekleyin',
                        lockAlert: true
                    });
                }
                return;
            }
            resumeVoiceDubbing(video);
            syncBackgroundDubTimer();
        });
        video.addEventListener('seeking', () => {
            if (!supportsVoiceDubbing) return;
            const targetT = video.currentTime || 0;
            const jumpDist = lastDubLoopTime >= 0 ? Math.abs(targetT - lastDubLoopTime) : 0;
            const keepPrefetchesAlive = !settings.dubLiveTranslate || isLiveTimeAlreadyPinned(targetT) || jumpDist <= 90;
            liveWarmupBypassed = false;
            liveAutoPausedForWarmup = false;
            dubLiveHasStartedOnce = false;
            liveWarmupStartedMs = 0;
            hideDubWarmupBanner();
            liveWaitForCuesStartMs = 0;
            dubPausedAtWallMs = 0;
            livePendingForceRestart = jumpDist > 0.5 || !settings.dubLiveTranslate;
            liveSeekAnchorSec = targetT;
            liveMseLastGrowthMs = Date.now();
            if (lastSpokenCueIdx !== -1 || Boolean(liveActiveSegKey) || wasDubVideoPaused || dubClipPlaying || settings.dubLiveTranslate) {
                stopVoiceDubbing(video, { abortPrefetches: !keepPrefetchesAlive, clearCache: false });
            }
            if (settings.voiceDubEnabled && settings.dubLiveTranslate) {
                scheduleLiveTranslateLookahead(video, targetT);
            }
        });
        video.addEventListener('seeked', () => {
            if (!supportsVoiceDubbing || !settings.voiceDubEnabled) return;
            const settledT = video.currentTime || 0;
            lastDubLoopTime = settledT;
            lastDubLoopWallMs = Date.now();
            liveSeekAnchorSec = settledT;
            liveMseLastGrowthMs = lastDubLoopWallMs;
            if (settings.dubLiveTranslate) {
                // Prune dispatched keys/spans/cues immediately on seeked (even while paused) so resuming
                // after a paused backward seek over already-dubbed yellow segments always replays them.
                liveSeekPrunedAnchorSec = settledT;
                pruneLiveDispatchedFromSec(settledT);
                livePendingForceRestart = true;
            }
            if (video.paused) {
                wasDubVideoPaused = true;
                dubPausedAtWallMs = lastDubLoopWallMs;
                if (settings.dubLiveTranslate) {
                    scheduleLiveTranslateLookahead(video, settledT, { ignoreCueWait: true });
                }
            } else {
                wasDubVideoPaused = false;
                if (settings.dubLiveTranslate) {
                    scheduleLiveTranslateLookahead(video, settledT, { ignoreCueWait: true });
                }
                scheduleSubtitleTick();
            }
        });
        video.addEventListener('waiting', () => {
            if (!supportsVoiceDubbing || !settings.voiceDubEnabled || !settings.dubLiveTranslate) return;
            // Ignore transient decoder hiccups right after seek/warmup resume so Sentence #1 is never killed with pausedDeferred
            if (lastVideoPlayAtMs > 0 && (Date.now() - lastVideoPlayAtMs) < 550) return;
            if (!video.paused && !wasDubVideoPaused && dubClipPlaying && Boolean(liveActiveSegKey)) {
                pauseVoiceDubbing(video);
            }
        });
        video.addEventListener('playing', () => {
            if (!supportsVoiceDubbing || !settings.voiceDubEnabled || !settings.dubLiveTranslate) return;
            if (wasDubVideoPaused && !video.paused && !liveAutoPausedForWarmup) {
                resumeVoiceDubbing(video);
            }
        });
        video.addEventListener('ratechange', () => {
            dubPrefetchedKeys.clear();
            lastDubLoopTime = video.currentTime || 0;
            lastDubLoopWallMs = Date.now();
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

    function disposeDubEngine(video, hardDispose = false, opts = {}) {
        const skipRemoteStop = Boolean(opts && opts.skipRemoteStop);
        if (dubBgInterval) {
            clearInterval(dubBgInterval);
            dubBgInterval = null;
        }
        stopVoiceDubbing(video, { abortPrefetches: true, clearCache: Boolean(hardDispose), skipRemoteStop });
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
        if (hardDispose) {
            mdxReady = false;
            mdxPreparing = false;
            mdxStatusText = '';
        }
        resetMdxVocalRemovalState(hardDispose);
        resetLiveTranslateState(hardDispose);
        syncMseTapControl(false);
        dubPrefetchedKeys.clear();
        cleanupDetachedVocalDuckers();
        if (!skipRemoteStop) {
            if (settings.dubLiveTranslate || hardDispose) {
                sendDubMessage({ type: 'DUB_LIVE_STOP', clearCache: Boolean(hardDispose) });
            }
            sendDubMessage({ type: hardDispose ? 'DUB_DISPOSE' : 'DUB_STOP' });
            sendDubMessage({ type: 'DUB_RELEASE_ACTIVE_TAB' });
        }
    }

    function needsGeminiKeyForDub() {
        const hasKey = Boolean(settings.geminiApiKey && settings.geminiApiKey.trim());
        if (hasKey) return false;
        return !supportsLocalTts || Boolean(settings.dubLiveTranslate);
    }

    function openQuickApiKeyModal(options = {}) {
        const existing = document.getElementById('fysQuickApiBackdrop');
        if (existing) {
            const existingInput = existing.querySelector('.fys-qapi-input');
            if (existingInput) existingInput.focus();
            return;
        }
        const ui = getBrowserUiStrings();
        const onSaved = typeof options.onSaved === 'function' ? options.onSaved : null;

        const closeModal = () => {
            const node = document.getElementById('fysQuickApiBackdrop');
            if (node && node.parentNode) node.parentNode.removeChild(node);
            document.removeEventListener('keydown', onEscKey, true);
        };

        const onEscKey = (ev) => {
            if (ev.key === 'Escape') {
                ev.preventDefault();
                ev.stopPropagation();
                closeModal();
            }
        };

        const closeBtn = el('button', {
            type: 'button',
            className: 'fys-qapi-close',
            textContent: '✕',
            'aria-label': ui.langCloseBtn || 'Close'
        });
        closeBtn.addEventListener('click', closeModal);

        const keyInput = el('input', {
            type: 'text',
            className: 'fys-qapi-input',
            placeholder: ui.aiKeyPlaceholder || 'AIza... anahtarını yapıştır',
            autocomplete: 'off',
            spellcheck: 'false'
        });
        ['keydown', 'keyup', 'keypress'].forEach((evtName) => {
            keyInput.addEventListener(evtName, (ev) => {
                ev.stopPropagation();
                if (evtName === 'keydown' && ev.key === 'Enter') {
                    ev.preventDefault();
                    saveBtn.click();
                }
            });
        });

        const errEl = el('div', {
            className: 'fys-qapi-error',
            hidden: true,
            textContent: ''
        });

        const saveBtn = el('button', {
            type: 'button',
            className: 'fys-qapi-save',
            textContent: ui.aiBtnSave || 'Kaydet'
        });

        saveBtn.addEventListener('click', async (ev) => {
            ev.stopPropagation();
            const val = String(keyInput.value || '').trim().replace(/^["']+|["']+$/g, '');
            if (!val) {
                errEl.textContent = ui.aiKeyInvalid || 'Lütfen bir API anahtarı yapıştırın.';
                errEl.hidden = false;
                keyInput.focus();
                return;
            }
            errEl.hidden = true;
            saveBtn.disabled = true;
            const origSaveLabel = saveBtn.textContent;
            saveBtn.textContent = ui.aiBtnTesting || 'Test...';

            let testResp = null;
            try {
                testResp = await compat.runtimeSendMessage({
                    type: 'GEMINI_TEST_KEY',
                    apiKey: val,
                    model: 'gemini-3.5-flash-lite'
                });
            } catch (_e) {
                testResp = null;
            }

            saveBtn.disabled = false;
            saveBtn.textContent = origSaveLabel;

            if (!testResp || !testResp.ok) {
                errEl.textContent = (testResp && testResp.error) || ui.aiKeyInvalid || 'API anahtarı doğrulanamadı.';
                errEl.hidden = false;
                keyInput.focus();
                return;
            }

            saveSettings({
                geminiApiKey: val,
                aiTranslateEnabled: true,
                dubLiveTranslate: true
            });
            closeModal();
            if (onSaved) onSaved();
        });

        const studioBtn = el('button', {
            type: 'button',
            className: 'fys-qapi-studio-btn',
            textContent: ui.aiOpenStudioBtn || 'Google AI Studio Aç ↗'
        });
        studioBtn.addEventListener('click', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            window.open('https://aistudio.google.com/apikey', '_blank', 'noopener,noreferrer');
        });

        const modal = el('div', {
            id: 'fysQuickApiModal',
            role: 'dialog',
            'aria-modal': 'true'
        }, [
            el('div', { className: 'fys-qapi-head' }, [
                el('div', { className: 'fys-qapi-title-wrap' }, [
                    buildSparkSvg(16),
                    el('span', { className: 'fys-qapi-title', textContent: 'Gemini API' }),
                    el('span', { className: 'fys-qapi-pill', textContent: ui.aiFreeTag || 'Ücretsiz' })
                ]),
                closeBtn
            ]),
            el('div', { className: 'fys-qapi-timeline' }, [
                el('div', { className: 'fys-qapi-step' }, [
                    el('span', { className: 'fys-qapi-dot fys-qapi-dot--blue', 'aria-hidden': 'true' }),
                    el('span', {}, [
                        el('strong', { textContent: ui.aiStep1Title || 'Giriş yap' }),
                        document.createTextNode(` · ${ui.aiStep1Sub || 'Gmail ile'}`)
                    ]),
                    studioBtn
                ]),
                el('div', { className: 'fys-qapi-step' }, [
                    el('span', { className: 'fys-qapi-dot fys-qapi-dot--purple', 'aria-hidden': 'true' }),
                    el('span', {}, [
                        el('strong', { textContent: ui.aiStep2Sub || 'Create API key' }),
                        document.createTextNode(` · ${ui.aiStep2Title || 'Oluştur ve kopyala'}`)
                    ])
                ]),
                el('div', { className: 'fys-qapi-step' }, [
                    el('span', { className: 'fys-qapi-dot fys-qapi-dot--green', 'aria-hidden': 'true' }),
                    el('span', {}, [
                        el('strong', { textContent: ui.aiStep3Title || 'Yapıştır' }),
                        document.createTextNode(` · ${ui.aiStep3Sub || 'Aşağıya kaydet'}`)
                    ])
                ])
            ]),
            el('div', { className: 'fys-qapi-input-row' }, [
                keyInput,
                saveBtn
            ]),
            errEl
        ]);

        ['click', 'mousedown', 'pointerdown'].forEach((evtName) => {
            modal.addEventListener(evtName, (ev) => ev.stopPropagation());
        });

        const backdrop = el('div', { id: 'fysQuickApiBackdrop' }, [modal]);
        backdrop.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (ev.target === backdrop) closeModal();
        });

        const host = document.fullscreenElement || document.body;
        if (host) {
            host.appendChild(backdrop);
            document.addEventListener('keydown', onEscKey, true);
            setTimeout(() => keyInput.focus(), 20);
        }
    }

    function handleVoiceDubToggle() {
        if (!supportsVoiceDubbing) return;
        const nextVal = !settings.voiceDubEnabled;
        if (nextVal && needsGeminiKeyForDub()) {
            openQuickApiKeyModal({
                onSaved: () => {
                    channelRuleUserTouched.dub = true;
                    dubEnabledByChannelAutoRule = false;
                    saveSettings({ voiceDubEnabled: true });
                    activateVoiceDubbing(true);
                    updateUI();
                }
            });
            return;
        }
        channelRuleUserTouched.dub = true;
        dubEnabledByChannelAutoRule = false;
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
        const isTr = getEffectivePrimaryLang() === 'tr';
        const cleaned = String(str || '').replace(/[\u0307]/g, '');
        return (isTr ? cleaned.toLocaleLowerCase('tr-TR') : cleaned.toLowerCase())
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
            const isTr = getEffectivePrimaryLang() === 'tr';
            joined = (isTr ? joined[0].toLocaleUpperCase('tr-TR') : joined[0].toUpperCase()) + joined.slice(1);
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
        const n = cues ? cues.length : 0;
        if (n === 0) return -1;
        let lo = 0;
        let hi = n;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (cues[mid].start <= t) lo = mid + 1;
            else hi = mid;
        }
        return lo < n ? lo : -1;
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

    function rememberLiveKeyBounded(targetSet, key, maxLimit = MAX_LIVE_PREFETCH_KEYS) {
        if (!targetSet || !key) return;
        if (targetSet.has(key)) targetSet.delete(key);
        targetSet.add(key);
        while (targetSet.size > maxLimit) {
            const oldest = targetSet.values().next().value;
            if (oldest === undefined) break;
            targetSet.delete(oldest);
        }
    }

    function rememberLivePrefetchKey(pfKey) {
        rememberLiveKeyBounded(livePrefetchedSegKeys, pfKey, MAX_LIVE_PREFETCH_KEYS);
    }

    function buildLiveSegKey(seg) {
        return `${getActiveLiveSegKeyPrefix()}${Math.round(seg.start * 100)}_${Math.round(seg.end * 100)}`;
    }

    function extractLiveAudioSlice16k(startSec, endSec) {
        if (settings.dubVocalRemoval && mdxReady && mdxVocalTimeline && mdxVocalTimeline.hasCoverage(startSec, endSec)) {
            const vocalSlice = mdxVocalTimeline.extractSlice16k(startSec, endSec);
            if (vocalSlice && vocalSlice.length >= 1600) {
                return vocalSlice;
            }
        }
        if (mseTimeline && mseTimeline.hasCoverage(startSec, endSec)) {
            return mseTimeline.extractSlice16k(startSec, endSec);
        }
        return null;
    }

    function ensureLiveTranslateSegments(t) {
        const stripSound = settings.stripSoundTags !== false;
        const speakerCountMode = getEffectiveDubSpeakerCount();
        if (activeCues.length > 0 && typeof subHelpers.buildLiveSegmentsFromCues === 'function') {
            const firstCue = activeCues[0];
            const lastCue = activeCues[activeCues.length - 1];
            const fStart = (firstCue && Number.isFinite(firstCue.origStart))
                ? firstCue.origStart.toFixed(2)
                : (firstCue && Number.isFinite(firstCue.start) ? firstCue.start.toFixed(2) : '0');
            const lEnd = (lastCue && Number.isFinite(lastCue.origEnd))
                ? lastCue.origEnd.toFixed(2)
                : (lastCue && Number.isFinite(lastCue.end) ? lastCue.end.toFixed(2) : '0');
            let aiTaggedCount = 0;
            let audioAlignedCount = 0;
            for (let ai = 0; ai < activeCues.length; ai += 1) {
                const ac = activeCues[ai];
                if (!ac) continue;
                if (ac.aiSpeakerTag && ac.aiSpeakerTag !== 'SKIP') aiTaggedCount += 1;
                if (ac.audioAligned) audioAlignedCount += 1;
            }
            const key = `${currentVideoId}|${activeCues.length}|${audioAlignedCount}|${stripSound ? 1 : 0}|${speakerCountMode}|${aiTaggedCount}|${fStart}|${lEnd}|${lastIsTranslated ? 1 : 0}`;
            const buildEffectiveCues = () => (
                (speakerCountMode === 'multi' && typeof subHelpers.expandCuesForMultiSpeaker === 'function')
                    ? subHelpers.expandCuesForMultiSpeaker(activeCues, null, { allowDashSplit: true }).cues
                    : activeCues
            );
            syncLiveDirectorRosterConstraint();
            if (liveCachedVideoKey !== key) {
                const prevSegs = liveSegments;
                const prevWasCaptionless = Array.isArray(prevSegs) && prevSegs.length > 0 && prevSegs.some((s) => !Array.isArray(s.cueIndices) || s.cueIndices.length === 0);
                const sameVidRebuild = Boolean(liveCachedVideoVid && liveCachedVideoVid === (currentVideoId || ''));
                const switchedToTranslated = Boolean(sameVidRebuild && !liveCachedVideoIsTranslated && lastIsTranslated);
                const keepActiveDuringSameVidRebuild = Boolean(sameVidRebuild && !prevWasCaptionless && !switchedToTranslated && dubClipPlaying && liveActiveSegKey);
                liveCachedVideoKey = key;
                liveCachedVideoVid = currentVideoId || '';
                liveCachedVideoIsTranslated = Boolean(lastIsTranslated);
                liveEffectiveCues = buildEffectiveCues();
                liveSegments = subHelpers.buildLiveSegmentsFromCues(liveEffectiveCues, { stripSoundTags: stripSound, speakerCountMode });
                if (!keepActiveDuringSameVidRebuild) {
                    liveActiveSegKey = '';
                    liveActiveSegStartSec = -1;
                    liveActiveSegEndSec = -1;
                }
                livePrefetchedSegKeys.clear();
                liveDispatchedCueIndices.clear();
                liveAnalyzedRanges.length = 0;

                if (prevWasCaptionless || switchedToTranslated) {
                    // Wipe preliminary captionless/untranslated state cleanly so stale mode=audio prefetches,
                    // in-flight speaker worker jobs & clusters never poison AI-guided subtitle segments.
                    liveTranslateRunEpoch += 1;
                    liveSpeakerAnalysisEpoch += 1;
                    liveSpeakerAnalysisInFlight = false;
                    liveSpeakerAnalysisStartedMs = 0;
                    liveSpeakerAnalysisConsecFails = 0;
                    liveInFlightSegKeys.clear();
                    liveInFlightSpanByKey.clear();
                    liveReadySegKeys.clear();
                    liveReadySpanByKey.clear();
                    liveReadyVoiceByKey.clear();
                    liveFailedSegKeys.clear();
                    liveDispatchedSegKeys.clear();
                    liveWarmupBypassed = false;
                    liveMseLastGrowthMs = Date.now();
                    if (prevWasCaptionless && liveSpeakerDirector) {
                        liveSpeakerDirector.reset(settings.dubGenderMode, speakerCountMode);
                    }
                } else if (sameVidRebuild && Array.isArray(prevSegs) && prevSegs.length > 0 && liveSegments.length > 0) {
                    // Carry over confirmed acoustic speakers, snapped speech bounds & speakerSplit groups across background AI updates
                    let prevCursor = 0;
                    const carriedSegs = [];
                    for (let ns = 0; ns < liveSegments.length; ns += 1) {
                        const curS = liveSegments[ns];
                        const curStart = Number.isFinite(curS.origStart) ? curS.origStart : curS.start;
                        const curEnd = Number.isFinite(curS.origEnd) ? curS.origEnd : curS.end;
                        while (prevCursor < prevSegs.length) {
                            const ps0 = prevSegs[prevCursor];
                            const pEnd0 = Number.isFinite(ps0.origEnd) ? ps0.origEnd : ps0.end;
                            if (pEnd0 < curStart - 0.5) prevCursor += 1;
                            else break;
                        }
                        let matchedPrev = null;
                        const splitGroup = [];
                        const curCueSet = new Set(Array.isArray(curS.cueIndices) ? curS.cueIndices : []);
                        for (let pi = prevCursor; pi < prevSegs.length; pi += 1) {
                            const ps = prevSegs[pi];
                            const pStart = Number.isFinite(ps.origStart) ? ps.origStart : ps.start;
                            const pEnd = Number.isFinite(ps.origEnd) ? ps.origEnd : ps.end;
                            if (pStart > curEnd + 0.5) break;
                            const sharesCue = Array.isArray(ps.cueIndices) && ps.cueIndices.some((ci) => curCueSet.has(ci));
                            const fitsRange = ps.start >= curStart - 0.55 && ps.end <= curEnd + 0.55;
                            if (ps.speakerSplit && (fitsRange || (sharesCue && ps.end > curStart + 0.15 && ps.start < curEnd - 0.15))) {
                                splitGroup.push(ps);
                                continue;
                            }
                            const ov = Math.min(curEnd, pEnd) - Math.max(curStart, pStart);
                            const minD = Math.max(0.2, Math.min(curEnd - curStart, pEnd - pStart));
                            if (!matchedPrev && ov >= minD * 0.80 && Math.abs(curStart - pStart) <= 0.45 && Math.abs(curEnd - pEnd) <= 0.45) {
                                matchedPrev = ps;
                            }
                        }
                        if (!matchedPrev && !curS.audioAligned && splitGroup.length >= 2) {
                            const joinedNewText = String(curS.text || '').trim();
                            const reSplitCarry = (joinedNewText && typeof subHelpers.splitTextForSpeakerTurn === 'function' && Array.isArray(splitGroup[0].splitCutRatios))
                                ? subHelpers.splitTextForSpeakerTurn(joinedNewText, splitGroup[0].splitCutRatios)
                                : null;
                            for (let sgIdx = 0; sgIdx < splitGroup.length; sgIdx += 1) {
                                const sg = splitGroup[sgIdx];
                                const cloned = {
                                    ...sg,
                                    segIdx: carriedSegs.length,
                                    cueStartIdx: curS.cueStartIdx,
                                    cueEndIdx: curS.cueEndIdx,
                                    cueIndices: Array.isArray(curS.cueIndices) ? curS.cueIndices.slice() : [],
                                    text: (reSplitCarry && reSplitCarry.length === splitGroup.length) ? reSplitCarry[sgIdx] : sg.text,
                                    splitFullCueText: joinedNewText || sg.splitFullCueText
                                };
                                if (cloned.speakerAnalyzed) recordLiveAnalyzedRange(cloned.start, cloned.end);
                                carriedSegs.push(cloned);
                            }
                            continue;
                        }
                        if (matchedPrev && Boolean(matchedPrev.audioAligned) === Boolean(curS.audioAligned)) {
                            if (matchedPrev.speakerObs) curS.speakerObs = matchedPrev.speakerObs;
                            if (matchedPrev.speakerUid) curS.speakerUid = matchedPrev.speakerUid;
                            if (matchedPrev.resolvedVoiceName) curS.resolvedVoiceName = matchedPrev.resolvedVoiceName;
                            if (matchedPrev.acousticOverrideFrom && !curS.aiSpeakerTag) {
                                curS.acousticOverrideFrom = matchedPrev.acousticOverrideFrom;
                                curS.aiSpeakerTag = matchedPrev.aiSpeakerTag;
                            }
                            if (matchedPrev.speakerAnalyzed) {
                                curS.speakerAnalyzed = true;
                                recordLiveAnalyzedRange(curS.start, curS.end);
                            }
                            if (matchedPrev.speechAligned && !curS.audioAligned) {
                                if (!Number.isFinite(curS.origStart)) curS.origStart = curS.start;
                                if (!Number.isFinite(curS.origEnd)) curS.origEnd = curS.end;
                                const nextFloor = ns + 1 < liveSegments.length ? liveSegments[ns + 1].end - 0.15 : Infinity;
                                const prevCeil = carriedSegs.length > 0 ? carriedSegs[carriedSegs.length - 1].end + 0.01 : 0;
                                if (matchedPrev.start >= prevCeil && matchedPrev.end <= nextFloor && matchedPrev.end > matchedPrev.start + 0.25) {
                                    curS.start = matchedPrev.start;
                                    curS.end = matchedPrev.end;
                                    curS.dur = Number((curS.end - curS.start).toFixed(3));
                                    curS.slotMaxDur = matchedPrev.slotMaxDur || curS.dur;
                                    curS.speechAligned = true;
                                }
                            }
                        }
                        curS.segIdx = carriedSegs.length;
                        carriedSegs.push(curS);
                    }
                    if (carriedSegs.length > 0) {
                        liveSegments = carriedSegs;
                    }
                }
            } else if ((Date.now() - liveEffRefreshMs) >= 700) {
                // Throttled: rebuilding effective cues + refreshing every segment text each animation frame
                // is O(cues) per frame and caused heavy stutter/desync on long (600+ cue) videos.
                liveEffRefreshMs = Date.now();
                const prevEffCues = Array.isArray(liveEffectiveCues) ? liveEffectiveCues : [];
                const rebuiltEff = buildEffectiveCues();
                if (prevEffCues.length === rebuiltEff.length) {
                    for (let ei = 0; ei < rebuiltEff.length; ei += 1) {
                        const pe = prevEffCues[ei];
                        const ne = rebuiltEff[ei];
                        if (!pe || !ne) continue;
                        if (pe.speechAligned && !ne.speechAligned) {
                            ne.origStart = Number.isFinite(pe.origStart) ? pe.origStart : ne.start;
                            ne.origEnd = Number.isFinite(pe.origEnd) ? pe.origEnd : ne.end;
                            ne.start = pe.start;
                            ne.end = pe.end;
                            ne.startMs = pe.startMs;
                            ne.endMs = pe.endMs;
                            ne.speechAligned = true;
                        }
                        if (pe.audioAligned) ne.audioAligned = true;
                        if (pe.weakSpeakerAlign) ne.weakSpeakerAlign = true;
                        if (pe.acousticCorrectedFrom && !ne.acousticCorrectedFrom) {
                            ne.acousticCorrectedFrom = pe.acousticCorrectedFrom;
                            ne.aiSpeakerTag = pe.aiSpeakerTag || ne.aiSpeakerTag;
                        }
                    }
                }
                liveEffectiveCues = rebuiltEff;
                // Keep existing segment boundaries/prefetch cache intact while refreshing text after progressive AI updates
                for (let si = 0; si < liveSegments.length; si += 1) {
                    const ls = liveSegments[si];
                    if (ls && Array.isArray(ls.cueIndices) && ls.cueIndices.length > 0) {
                        const refreshedParts = [];
                        for (let ci = 0; ci < ls.cueIndices.length; ci += 1) {
                            const ac = liveEffectiveCues[ls.cueIndices[ci]];
                            const rawT = ac ? String(ac.text || '').trim() : '';
                            if (rawT) refreshedParts.push(rawT);
                        }
                        if (refreshedParts.length > 0) {
                            const joinedRaw = refreshedParts.join(' ').replace(/\s+/g, ' ').trim();
                            if (ls.speakerSplit && ls.splitFullCueText) {
                                if (joinedRaw !== ls.splitFullCueText && typeof subHelpers.splitTextForSpeakerTurn === 'function' && Array.isArray(ls.splitCutRatios)) {
                                    const reSplit = subHelpers.splitTextForSpeakerTurn(joinedRaw, ls.splitCutRatios);
                                    if (reSplit.length === ls.splitPartTotal && reSplit[ls.splitPartIndex]) {
                                        ls.text = reSplit[ls.splitPartIndex];
                                        ls.splitFullCueText = joinedRaw;
                                    }
                                }
                            } else if (ls.rebalancedScript && ls.rebalancedSourceKey) {
                                // Keep rebalanced dangling-tail sentence intact while underlying cue text is unchanged
                                if (joinedRaw !== ls.rebalancedSourceKey) {
                                    ls.rebalancedScript = false;
                                    ls.text = joinedRaw;
                                }
                            } else {
                                ls.text = joinedRaw;
                            }
                        }
                    }
                }
            }
            return liveSegments;
        }
        liveEffectiveCues = [];

        // Fallback for caption-less videos: preserve existing timeline regions across seeks and chunk newly visited spans
        if (!mseTimeline || typeof mseTimeline.extractSlice16k !== 'function') return [];
        const hasSegAtT = liveSegments.some((s) => t >= s.start - 0.5 && t <= s.end + 1.0);
        if (!hasSegAtT) {
            let cursor = Math.max(0, t);
            for (let i = liveSegments.length - 1; i >= 0; i -= 1) {
                const s = liveSegments[i];
                if (s.end <= cursor && cursor - s.end < 1.5) {
                    cursor = s.end;
                    break;
                }
            }
            liveUnCaptionedCursorSec = cursor;
        } else if (liveUnCaptionedCursorSec < 0) {
            liveUnCaptionedCursorSec = Math.max(0, t);
        } else {
            // Continue extending contiguous chain ahead of current playhead
            let chainEnd = -1;
            for (let i = 0; i < liveSegments.length; i += 1) {
                const s = liveSegments[i];
                if (t >= s.start - 0.5 && t <= s.end + 1.0) {
                    chainEnd = s.end;
                    for (let j = i + 1; j < liveSegments.length; j += 1) {
                        if (liveSegments[j].start <= chainEnd + 0.5) {
                            chainEnd = Math.max(chainEnd, liveSegments[j].end);
                        } else {
                            break;
                        }
                    }
                    break;
                }
            }
            if (chainEnd >= 0) liveUnCaptionedCursorSec = chainEnd;
        }

        let addedAny = false;
        while (liveSegments.length < 360) {
            const segStart = liveUnCaptionedCursorSec;
            const nextExisting = liveSegments.find((s) => s.start > segStart + 0.25);
            const hardLimitEnd = nextExisting ? nextExisting.start : Infinity;
            if (hardLimitEnd - segStart < 3.0) break;
            const probeEnd = Math.min(hardLimitEnd, segStart + 9.2);
            const minNeed = Math.min(5.5, hardLimitEnd - segStart);
            if (!mseTimeline.hasCoverage(segStart, segStart + minNeed)) break;
            const availEnd = mseTimeline.hasCoverage(segStart, probeEnd) ? probeEnd : (segStart + minNeed);
            const slice = mseTimeline.extractSlice16k(segStart, availEnd);
            if (!slice || slice.length < 16000 * Math.min(4.5, minNeed - 0.3)) break;
            const splitDur = (availEnd >= hardLimitEnd - 0.05)
                ? (hardLimitEnd - segStart)
                : (typeof subHelpers.findLowestEnergySplitOffset === 'function'
                    ? subHelpers.findLowestEnergySplitOffset(slice, 16000, Math.min(5.5, availEnd - segStart), Math.min(9.0, availEnd - segStart))
                    : Math.min(7.5, slice.length / 16000));
            const segEnd = Number(Math.min(hardLimitEnd, segStart + splitDur).toFixed(3));
            const dur = Number((segEnd - segStart).toFixed(3));
            if (dur < 1.0) break;
            liveSegments.push({
                segIdx: liveSegments.length,
                start: Number(segStart.toFixed(3)),
                end: segEnd,
                dur,
                slotMaxDur: dur
            });
            addedAny = true;
            liveUnCaptionedCursorSec = segEnd;
            if (segEnd - t > 75.0) break;
        }
        if (addedAny) {
            liveSegments.sort((a, b) => a.start - b.start);
            for (let i = 0; i < liveSegments.length; i += 1) {
                liveSegments[i].segIdx = i;
            }
        }
        return liveSegments;
    }

    /**
     * Binary search: index of the last segment whose start <= t (segments are sorted by start).
     * Replaces per-frame linear scans that became expensive on long videos.
     */
    function lastLiveSegStartingAtOrBefore(segments, t) {
        let lo = 0;
        let hi = segments.length - 1;
        let ans = -1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (segments[mid].start <= t) {
                ans = mid;
                lo = mid + 1;
            } else {
                hi = mid - 1;
            }
        }
        return ans;
    }

    function findLiveSegmentAt(segments, t) {
        if (!Array.isArray(segments) || segments.length === 0) return -1;
        const last = lastLiveSegStartingAtOrBefore(segments, t);
        // Check a few earlier neighbours to preserve first-match semantics with small overlaps
        for (let i = Math.max(0, last - 3); i <= last; i += 1) {
            if (t >= segments[i].start && t <= segments[i].end) return i;
        }
        return -1;
    }

    function findUpcomingLiveSegmentIdx(segments, t) {
        if (!Array.isArray(segments) || segments.length === 0) return -1;
        const next = lastLiveSegStartingAtOrBefore(segments, t) + 1;
        return next < segments.length ? next : -1;
    }

    /**
     * Sends a 16 kHz mono WAV slice + YouTube's original rough captions for a ~25-40s window to
     * multimodal Gemini (`GEMINI_AUDIO_ALIGN_WINDOW`), returning Whisper-grade millisecond sentence/turn
     * timestamps, audio-verified speaker tags (M1/F1/...), and target-language translations.
     */
    function scheduleLiveAudioSubtitleAlign(video, t, horizonSec, opts) {
        if (!needsLiveAudioSubtitleAlign() || !mseTimeline || !Array.isArray(activeCues) || activeCues.length === 0) {
            return false;
        }
        const userGeminiModel = normalizeGeminiModelId(settings.geminiModel);
        const requestedModel = userGeminiModel === 'gemini-4-hydrogen' ? 'gemini-4-hydrogen' : 'gemini-3.8-flash';
        const alignTimeoutMs = requestedModel === 'gemini-4-hydrogen' ? 58000 : 52000;
        if (liveAudioAlignInFlight) {
            if (liveAudioAlignStartedMs > 0 && (Date.now() - liveAudioAlignStartedMs) > alignTimeoutMs) {
                liveAudioAlignEpoch += 1;
                liveAudioAlignInFlight = false;
                liveAudioAlignStartedMs = 0;
            } else {
                return false;
            }
        }

        const minRelevantEnd = Math.max(0, t - 1.5);
        let firstIdx = -1;
        for (let i = 0; i < activeCues.length; i += 1) {
            const c = activeCues[i];
            if (!c || !Number.isFinite(c.start) || !Number.isFinite(c.end) || c.end <= c.start) continue;
            if (c.end < minRelevantEnd) continue;
            if (c.start > t + horizonSec) break;
            if (c.audioAligned || isLiveRangeAudioAligned(c.start, c.end)) continue;
            firstIdx = i;
            break;
        }
        if (firstIdx === -1) return false;

        const winStart = Math.max(0, Number(activeCues[firstIdx].start.toFixed(3)));
        // Keep align slices <=32s (~36.5s total with voice-anchor prefix) so gemini-3.5-flash completes in ~9-11s
        // instead of timing out on 44s clips and falling back to weak flash-lite diarization.
        const maxWinDur = 32.0;
        const collectedIndices = [];
        let winEnd = winStart;
        let nextUncollectedIdx = firstIdx;
        for (let ci = firstIdx; ci < activeCues.length; ci += 1) {
            const c = activeCues[ci];
            if (!c || !Number.isFinite(c.start) || !Number.isFinite(c.end) || c.end <= c.start) {
                nextUncollectedIdx = ci + 1;
                continue;
            }
            if (c.audioAligned || isLiveRangeAudioAligned(c.start, c.end)) break;
            const candEnd = Number(c.end.toFixed(3));
            if (collectedIndices.length > 0 && (candEnd - winStart) > maxWinDur) break;
            const cappedEnd = Math.min(winStart + maxWinDur + 1.5, candEnd);
            if (!mseTimeline.hasCoverage(winStart, cappedEnd)) break;
            collectedIndices.push(ci);
            winEnd = cappedEnd;
            nextUncollectedIdx = ci + 1;
        }
        if (collectedIndices.length === 0 || (winEnd - winStart) < 1.2) return false;

        // If the last collected rough cue ends mid-sentence without terminal punctuation and the next rough cue
        // continues immediately, extend the audio clip by <=3.0s so a sentence crossing ~38s stays unbroken.
        let trailingHintCue = null;
        const lastColCue = activeCues[collectedIndices[collectedIndices.length - 1]];
        const nextAfterCue = nextUncollectedIdx < activeCues.length ? activeCues[nextUncollectedIdx] : null;
        if (
            lastColCue && nextAfterCue && !nextAfterCue.audioAligned
            && !/[.?!…]["'”’)\]}»›]*$/.test(String(lastColCue.origText || lastColCue.text || '').trim())
            && (nextAfterCue.start - winEnd) <= 0.65
            && (winEnd - winStart) <= 39.5
        ) {
            const extEnd = Number(Math.min(nextAfterCue.end, winEnd + 3.0, winStart + 41.5).toFixed(3));
            if (extEnd > winEnd + 0.5 && mseTimeline.hasCoverage(winStart, extEnd)) {
                winEnd = extEnd;
                const nextSrcC = (Array.isArray(lastAiSourceCues) && lastAiSourceCues.length === activeCues.length) ? lastAiSourceCues[nextUncollectedIdx] : null;
                const nextRawWords = String((nextSrcC && nextSrcC.text) || nextAfterCue.origText || nextAfterCue.text || '').trim().split(/\s+/).slice(0, 12).join(' ');
                if (nextRawWords) {
                    trailingHintCue = { start: nextAfterCue.start, end: winEnd, text: nextRawWords };
                }
            }
        }

        // If MSE is actively filling on initial load/seek and we only have a short slice (<14s) with more cues right after,
        // wait briefly (<=1.5s since last MSE growth) so Gemini gets a rich ~25-40s conversational window.
        const hasMoreUnaligned = nextUncollectedIdx < activeCues.length
            && activeCues[nextUncollectedIdx]
            && !activeCues[nextUncollectedIdx].audioAligned;
        const mseStillGrowing = Boolean(
            (typeof msePendingDecodes === 'number' && msePendingDecodes > 0)
            || (liveMseLastGrowthMs > 0 && (Date.now() - liveMseLastGrowthMs) < 1400)
        );
        if (hasMoreUnaligned && (winEnd - winStart) < 14.0 && mseStillGrowing) {
            return false;
        }

        const pcm16 = extractLiveAudioSlice16k(winStart, winEnd);
        if (!pcm16 || pcm16.length < 4800) return false;

        // Build Cross-Window Voice Reference Collage on subsequent windows so Gemini directly hears
        // previously assigned speakers (M1/F1/M2/...) side-by-side with new dialogue for 100% consistent IDs.
        const speakerCountMode = getEffectiveDubSpeakerCount();
        let finalPcm16 = pcm16;
        let audioPrefixSec = 0;
        const voiceAnchors = [];
        if (winStart > 0.5 && speakerCountMode === 'multi' && liveVoiceAnchorSamples.size > 0) {
            const orderedAnchors = Array.from(liveVoiceAnchorSamples.values())
                .filter((a) => a && a.pcm16k && a.pcm16k.length >= 4800)
                .slice(0, 5);
            if (orderedAnchors.length > 0) {
                const leadSil = 2400; // 0.15s
                const interSil = 4000; // 0.25s between speakers
                const tailGap = 7200; // 0.45s clean separation before target window
                let prefixLen = leadSil;
                for (let ai = 0; ai < orderedAnchors.length; ai += 1) {
                    prefixLen += orderedAnchors[ai].pcm16k.length;
                    prefixLen += (ai === orderedAnchors.length - 1) ? tailGap : interSil;
                }
                const collage = new Float32Array(prefixLen + pcm16.length);
                let cursor = leadSil;
                for (let ai = 0; ai < orderedAnchors.length; ai += 1) {
                    const anc = orderedAnchors[ai];
                    collage.set(anc.pcm16k, cursor);
                    const sSec = Number((cursor / 16000).toFixed(3));
                    const eSec = Number(((cursor + anc.pcm16k.length) / 16000).toFixed(3));
                    voiceAnchors.push({
                        tag: anc.tag,
                        desc: anc.desc || '',
                        startSec: sSec,
                        endSec: eSec
                    });
                    cursor += anc.pcm16k.length;
                    cursor += (ai === orderedAnchors.length - 1) ? tailGap : interSil;
                }
                collage.set(pcm16, prefixLen);
                finalPcm16 = collage;
                audioPrefixSec = Number((prefixLen / 16000).toFixed(3));
            }
        }
        const wavB64 = subHelpers.encodeFloat32ToWavBase64(finalPcm16, 16000);
        if (!wavB64) return false;

        const rawCuesPayload = [];
        for (let i = 0; i < collectedIndices.length; i += 1) {
            const ci = collectedIndices[i];
            const c = activeCues[ci];
            const srcC = (Array.isArray(lastAiSourceCues) && lastAiSourceCues.length === activeCues.length) ? lastAiSourceCues[ci] : null;
            const rawText = String((srcC && srcC.text) || c.origText || c.sourceText || c.text || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
            if (!rawText) continue;
            rawCuesPayload.push({
                start: c.start,
                end: c.end,
                text: rawText
            });
        }
        if (trailingHintCue) {
            rawCuesPayload.push(trailingHintCue);
        }
        if (rawCuesPayload.length === 0) return false;

        const orderedKeys = getOrderedApiKeys();
        if (orderedKeys.length === 0) return false;
        const targetLang = getEffectivePrimaryLang() || 'en';
        const targetMeta = getLanguageMeta(targetLang);
        const targetProfile = getLangProfile(targetLang);
        const targetLangName = (targetMeta && targetMeta.englishName) || (targetProfile && targetProfile.englishName) || 'English';
        const sourceLangName = getDubbingSourceLangEnglishName();
        const videoTitle = getVideoTitleText();
        const channelName = getChannelMeta().name;
        const videoDescription = speakerCountMode === 'multi' ? getCompactVideoDescriptionText() : '';
        const includeSportsSkip = Boolean(
            speakerCountMode === 'multi'
            && globalThis.FixYtSubAiSpeakerHints
            && typeof globalThis.FixYtSubAiSpeakerHints.isSportsMatchVideo === 'function'
            && globalThis.FixYtSubAiSpeakerHints.isSportsMatchVideo(videoTitle, channelName, videoDescription)
        );

        liveAudioAlignInFlight = true;
        liveAudioAlignStartedMs = Date.now();
        const myAlignEpoch = ++liveAudioAlignEpoch;
        const anEpoch = liveTranslateRunEpoch;
        const alignVid = getCurrentVideoId();
        const reqStartMs = Date.now();
        const anchorSummary = voiceAnchors.length > 0
            ? ` anchors=[${voiceAnchors.map((a) => `${a.tag}@${a.startSec.toFixed(1)}..${a.endSec.toFixed(1)}`).join(',')}] prefix=${audioPrefixSec.toFixed(2)}s`
            : '';
        recordChronoEvent(
            'AUDIO_ALIGN_REQ',
            `win=[${winStart.toFixed(3)}..${winEnd.toFixed(3)}] (${(winEnd - winStart).toFixed(2)}s) rawCues=${rawCuesPayload.length} model=${requestedModel} spkMode=${speakerCountMode}${anchorSummary}`,
            null,
            t
        );

        const collectVoiceAnchorsFromAlignedCues = (cuesList) => {
            if (speakerCountMode !== 'multi' || !Array.isArray(cuesList) || cuesList.length === 0) return;
            for (let ci = 0; ci < cuesList.length; ci += 1) {
                const fc = cuesList[ci];
                if (!fc || !fc.aiSpeakerTag) continue;
                const tag = String(fc.aiSpeakerTag).trim().toUpperCase();
                if (!/^[MF]\d{1,2}$/.test(tag)) continue;
                const dur = (Number(fc.end) || 0) - (Number(fc.start) || 0);
                const hasSample = liveVoiceAnchorSamples.has(tag);
                if (dur < (hasSample ? 0.90 : 0.55)) continue;
                // Avoid sampling right next to an opposite speaker boundary
                const prevC = ci > 0 ? cuesList[ci - 1] : null;
                const nextC = ci + 1 < cuesList.length ? cuesList[ci + 1] : null;
                const leftPad = (prevC && String(prevC.aiSpeakerTag || '').trim().toUpperCase() !== tag) ? 0.09 : 0.04;
                const rightPad = (nextC && String(nextC.aiSpeakerTag || '').trim().toUpperCase() !== tag) ? 0.09 : 0.04;
                const s0 = Number(fc.start) + leftPad;
                const s1 = Math.min(Number(fc.end) - rightPad, s0 + 1.80);
                if (s1 - s0 < 0.42) continue;
                const rawSlice = extractLiveAudioSlice16k(s0, s1);
                if (!rawSlice || rawSlice.length < 6400) continue;
                let sumSq = 0;
                let peak = 0;
                for (let k = 0; k < rawSlice.length; k += 1) {
                    const v = rawSlice[k];
                    sumSq += v * v;
                    const av = Math.abs(v);
                    if (av > peak) peak = av;
                }
                const rms = Math.sqrt(sumSq / rawSlice.length);
                if (rms < 0.004 || peak < 0.015) continue;
                const quality = Math.min(1.8, rawSlice.length / 16000) * Math.min(1.6, rms * 18);
                const prevAnc = liveVoiceAnchorSamples.get(tag);
                if (prevAnc && quality <= prevAnc.quality * 1.15) continue;
                const gain = rms < 0.08 ? Math.min(3.2, 0.08 / rms, 0.85 / Math.max(0.01, peak)) : 1.0;
                const normSlice = new Float32Array(rawSlice.length);
                const fadeN = Math.min(320, Math.floor(rawSlice.length / 8));
                for (let k = 0; k < rawSlice.length; k += 1) {
                    let s = Math.max(-0.92, Math.min(0.92, rawSlice[k] * gain));
                    if (k < fadeN) s *= k / fadeN;
                    else if (k >= rawSlice.length - fadeN) s *= (rawSlice.length - 1 - k) / fadeN;
                    normSlice[k] = s;
                }
                liveVoiceAnchorSamples.set(tag, {
                    tag,
                    desc: lookupRosterEntryByTag(tag) || (tag.startsWith('F') ? 'female' : 'male'),
                    quality,
                    pcm16k: normSlice
                });
                if (liveVoiceAnchorSamples.size > 6) {
                    const firstKey = liveVoiceAnchorSamples.keys().next().value;
                    if (firstKey && firstKey !== tag) liveVoiceAnchorSamples.delete(firstKey);
                }
            }
        };

        const scheduleAlignRetry = (delayMs) => {
            if (liveAudioAlignRetryTimer) {
                clearTimeout(liveAudioAlignRetryTimer);
                liveAudioAlignRetryTimer = null;
            }
            liveAudioAlignRetryTimer = setTimeout(() => {
                liveAudioAlignRetryTimer = null;
                if (anEpoch !== liveTranslateRunEpoch || !settings.voiceDubEnabled || !settings.dubLiveTranslate) return;
                const curVid = document.querySelector('video');
                if (!curVid) return;
                scheduleLiveAudioSubtitleAlign(curVid, curVid.currentTime || t, horizonSec, opts);
                if (liveAutoPausedForWarmup) {
                    const playerEl = cachedPlayerEl || document.querySelector('#movie_player, .html5-video-player');
                    processLiveTranslateDubbing(curVid, curVid.currentTime || 0, syncAdPlaybackState(playerEl));
                }
            }, Math.max(400, delayMs));
        };

        Promise.race([
            sendGeminiAudioAlignMessage({
                wavB64,
                winStartSec: winStart,
                winEndSec: winEnd,
                audioPrefixSec,
                voiceAnchors,
                rawCues: rawCuesPayload,
                targetLangCode: targetLang,
                targetLangName,
                sourceLangName,
                videoTitle,
                channelName,
                videoDescription,
                speakerRoster: activeSpeakerRoster,
                speakerCountMode,
                includeSportsSkip,
                includeDubPhonetics: false,
                isWarmup: Boolean(liveAutoPausedForWarmup || !dubLiveHasStartedOnce),
                model: requestedModel,
                apiKey: orderedKeys[0] || '',
                backupKeys: orderedKeys.slice(1)
            }),
            new Promise((resolve) => setTimeout(() => resolve({ ok: false, code: 'timeout', message: 'Audio align timeout' }), alignTimeoutMs))
        ]).then((res) => {
            const elapsedMs = Date.now() - reqStartMs;
            if (myAlignEpoch === liveAudioAlignEpoch) {
                liveAudioAlignInFlight = false;
                liveAudioAlignStartedMs = 0;
            }
            if (res && typeof res === 'object') {
                recordApiRequestEvents({
                    kind: 'batch',
                    model: res.model || requestedModel,
                    label: `audio-align ${winStart.toFixed(0)}-${winEnd.toFixed(0)}s`,
                    resp: res,
                    keys: orderedKeys
                });
            }
            if (anEpoch !== liveTranslateRunEpoch || (alignVid && getCurrentVideoId() !== alignVid)) return;

            if (res && res.ok && Array.isArray(res.rawItems) && res.rawItems.length > 0) {
                const normalized = subHelpers.normalizeAudioAlignedCues(res.rawItems, winStart, winEnd, { speakerCountMode, audioPrefixSec });
                if (normalized.length > 0) {
                    liveAudioAlignConsecFails = 0;
                    liveAudioAlignCooldownUntilMs = 0;
                    const alignModelUsed = String(res.model || requestedModel || '').trim().toLowerCase();
                    const isWeakAlignModel = /lite/i.test(alignModelUsed);
                    const formattedCues = normalized.map((nc) => ({
                        ...nc,
                        weakSpeakerAlign: isWeakAlignModel,
                        text: formatTwoLinesBalanced(nc.text, targetProfile).text
                    }));
                    const spliced = subHelpers.spliceAudioAlignedWindowCues(
                        activeCues,
                        lastAiSourceCues,
                        formattedCues,
                        winStart,
                        winEnd
                    );
                    activeCues = spliced.cues;
                    lastAiSourceCues = spliced.sourceCues;
                    activeSegments = activeCues.map((c) => ({
                        start: c.start,
                        end: c.end,
                        text: c.text,
                        words: []
                    }));
                    activeUsingAi = true;

                    for (let wi = liveAudioAlignedWindows.length - 1; wi >= 0; wi -= 1) {
                        const aw = liveAudioAlignedWindows[wi];
                        if (aw && aw.startSec >= winStart - 0.15 && aw.endSec <= winEnd + 0.15) {
                            liveAudioAlignedWindows.splice(wi, 1);
                        }
                    }
                    liveAudioAlignedWindows.push({ startSec: winStart, endSec: winEnd, cues: formattedCues });
                    liveAudioAlignedWindows.sort((a, b) => a.startSec - b.startSec);

                    if (res.roster && typeof res.roster === 'string' && res.roster.trim()) {
                        activeSpeakerRoster = mergeSpeakerRosterStrings(activeSpeakerRoster, res.roster);
                        if (lookaheadClusterer && lookaheadClusterer.aiAnchorMemory && typeof lookaheadClusterer.aiAnchorMemory.setRosterHint === 'function') {
                            lookaheadClusterer.aiAnchorMemory.setRosterHint(activeSpeakerRoster);
                        }
                    }
                    if (!isWeakAlignModel) {
                        collectVoiceAnchorsFromAlignedCues(formattedCues);
                    }
                    syncLiveDirectorRosterConstraint();
                    // Invalidate any pre-align cached ready clips inside this newly aligned window (not yet playing)
                    // so corrected speaker tags / timestamps never replay a stale wrong-speaker cached voice.
                    const curAlignVidEl = document.querySelector('video');
                    const curAlignPlayT = curAlignVidEl ? (curAlignVidEl.currentTime || 0) : t;
                    const alignVidPaused = !curAlignVidEl || curAlignVidEl.paused;
                    for (const [rk, rSpan] of Array.from(liveReadySpanByKey.entries())) {
                        if (!rSpan || rSpan.end < winStart - 0.5 || rSpan.start > winEnd + 0.5) continue;
                        if (rk === liveActiveSegKey || liveDispatchedSegKeys.has(rk)) continue;
                        if (!alignVidPaused && rSpan.start <= curAlignPlayT + 2.0) continue;
                        liveReadySegKeys.delete(rk);
                        liveReadySpanByKey.delete(rk);
                        liveReadyVoiceByKey.delete(rk);
                        livePrefetchedSegKeys.delete(rk);
                    }
                    lastSrtCache = buildSrtFromCues(activeCues);
                    syncLockedSecondaryTexts();
                    invalidateSubtitleRenderCache(true);
                    if (transcriptPanel && transcriptPanel.isOpen()) {
                        const sec = (isDualEffectivelyEnabled() && hasDualTracks && dualSecondaryTexts.length === activeCues.length)
                            ? dualSecondaryTexts
                            : [];
                        transcriptPanel.setCues(activeCues, sec);
                    }
                    recordLiveAudioAlignedRange(winStart, winEnd);
                    liveCachedVideoKey = '';

                    recordLiveDubEvent(`AUDIO_ALIGN win=[${winStart.toFixed(2)}..${winEnd.toFixed(2)}] ${res.model || requestedModel} ${elapsedMs}ms cues=${formattedCues.length}`);
                    recordChronoEvent(
                        'AUDIO_ALIGN_RES',
                        `win=[${winStart.toFixed(3)}..${winEnd.toFixed(3)}] model=${res.model || requestedModel} sure=${elapsedMs}ms cues=${formattedCues.length} replaced=${spliced.replacedCount} anchors=${liveVoiceAnchorSamples.size} roster="${res.roster || ''}"`,
                        formattedCues.map((fc, fi) => `CUE#${fi + 1} [${fc.start.toFixed(3)}..${fc.end.toFixed(3)}] [${fc.aiSpeakerTag || '-'}] EN="${fc.origText}" | TR="${String(fc.spokenText || fc.text).replace(/\s+/g, ' ')}"`)
                    );
                } else {
                    liveAudioAlignConsecFails += 1;
                    const delayMs = liveAutoPausedForWarmup ? 1200 : Math.min(18000, 4000 * Math.pow(2, Math.max(0, liveAudioAlignConsecFails - 1)));
                    liveAudioAlignCooldownUntilMs = Date.now() + delayMs;
                    if (liveAudioAlignConsecFails >= 2) {
                        recordLiveAudioAlignedRange(winStart, winEnd);
                    } else {
                        scheduleAlignRetry(delayMs);
                    }
                    recordChronoEvent('AUDIO_ALIGN_RES', `win=[${winStart.toFixed(3)}..${winEnd.toFixed(3)}] sure=${elapsedMs}ms HATA=empty_normalized fails=${liveAudioAlignConsecFails}`);
                }
            } else {
                const failCode = (res && (res.code || res.message)) || 'fail';
                if (res && res.code === 'invalid_key') {
                    liveAudioAlignPermanentError = true;
                    recordLiveAudioAlignedRange(winStart, winEnd);
                } else if (res && res.code === 'rate_wait') {
                    // Transient per-model quota/cooldown wait: never increment failure strike count or
                    // permanently abandon this window; wait out the requested cooldown and retry cleanly.
                    const waitDelayMs = Math.max(1500, Math.min(25000, Number(res.waitMs) || 6000));
                    liveAudioAlignCooldownUntilMs = Date.now() + waitDelayMs;
                    scheduleAlignRetry(waitDelayMs);
                } else {
                    liveAudioAlignConsecFails += 1;
                    const isFullChainWarmupTimeout = Boolean(
                        res && res.code === 'timeout' && (liveAutoPausedForWarmup || !dubLiveHasStartedOnce)
                    );
                    const delayMs = liveAutoPausedForWarmup ? 1400 : Math.min(18000, 4000 * Math.pow(2, Math.max(0, liveAudioAlignConsecFails - 1)));
                    liveAudioAlignCooldownUntilMs = Date.now() + delayMs;
                    // On a full-chain timeout during warmup (all 3 models already timed out), release this
                    // window immediately instead of burning another 30-40s retrying the same timed-out slice.
                    if (isFullChainWarmupTimeout || liveAudioAlignConsecFails >= 2) {
                        recordLiveAudioAlignedRange(winStart, winEnd);
                    } else {
                        scheduleAlignRetry(delayMs);
                    }
                }
                recordChronoEvent(
                    'AUDIO_ALIGN_RES',
                    `win=[${winStart.toFixed(3)}..${winEnd.toFixed(3)}] sure=${elapsedMs}ms HATA=${failCode} fails=${liveAudioAlignConsecFails}`
                );
            }

            if (settings.voiceDubEnabled && settings.dubLiveTranslate) {
                const curVid = document.querySelector('video');
                scheduleLiveTranslateLookahead(curVid, curVid ? curVid.currentTime : t, opts);
                if (liveAutoPausedForWarmup && curVid) {
                    const playerEl = cachedPlayerEl || document.querySelector('#movie_player, .html5-video-player');
                    processLiveTranslateDubbing(curVid, curVid.currentTime || 0, syncAdPlaybackState(playerEl));
                }
            }
        }).catch((err) => {
            if (myAlignEpoch === liveAudioAlignEpoch) {
                liveAudioAlignInFlight = false;
                liveAudioAlignStartedMs = 0;
            }
            if (anEpoch !== liveTranslateRunEpoch) return;
            liveAudioAlignConsecFails += 1;
            const delayMs = liveAutoPausedForWarmup ? 1400 : Math.min(18000, 4000 * Math.pow(2, Math.max(0, liveAudioAlignConsecFails - 1)));
            liveAudioAlignCooldownUntilMs = Date.now() + delayMs;
            if (liveAudioAlignConsecFails >= 2) {
                recordLiveAudioAlignedRange(winStart, winEnd);
            } else {
                scheduleAlignRetry(delayMs);
            }
            recordChronoEvent('AUDIO_ALIGN_RES', `win=[${winStart.toFixed(3)}..${winEnd.toFixed(3)}] HATA=${(err && err.message) || 'exception'} fails=${liveAudioAlignConsecFails}`);
            if (settings.voiceDubEnabled && settings.dubLiveTranslate) {
                const curVid = document.querySelector('video');
                scheduleLiveTranslateLookahead(curVid, curVid ? curVid.currentTime : t, opts);
            }
        });
        return true;
    }

    /**
     * Runs lightweight single-pass PyAnnote 3.0 + WeSpeaker + ECAPA analysis in an isolated
     * background Web Worker (10-18s windows, max 1 job in flight) before Live Translate prefetches
     * a window, splitting mixed-speaker turns at millisecond precision and locking speaker genders.
     */
    function scheduleLiveSpeakerAnalysis(video, t, segs, startIdx, maxIdx, horizonSec, opts) {
        const weakAlignOnly = Boolean(opts && opts.weakAlignOnly);
        if (!mseTimeline) return false;
        if (weakAlignOnly) {
            if (!supportsVoiceDubbing || !settings.voiceDubEnabled || !settings.dubLiveTranslate) return false;
            if (liveSpeakerAnalysisConsecFails >= 2) return false;
            if (getEffectiveDubSpeakerCount() !== 'multi' || normalizeDubGenderMode(settings.dubGenderMode) !== 'auto') return false;
        } else if (!needsLiveSpeakerAnalysis()) {
            return false;
        }
        if (liveSpeakerAnalysisInFlight) {
            if (liveSpeakerAnalysisStartedMs > 0 && (Date.now() - liveSpeakerAnalysisStartedMs) > 20000) {
                liveSpeakerAnalysisEpoch += 1;
                liveSpeakerAnalysisInFlight = false;
                liveSpeakerAnalysisStartedMs = 0;
                liveSpeakerAnalysisConsecFails = 0;
            } else {
                return false;
            }
        }
        const waitForAudioAlign = needsLiveAudioSubtitleAlign();
        let firstSeg = null;
        for (let k = startIdx; k <= maxIdx; k += 1) {
            const s = segs[k];
            if (k > startIdx + 1 && (s.start - t) > horizonSec) break;
            if (weakAlignOnly && !s.weakSpeakerAlign) continue;
            if (waitForAudioAlign && !s.audioAligned && !isLiveRangeAudioAligned(s.start, s.end)) continue;
            if (s.speakerAnalyzed || isLiveRangeAnalyzed(s.start, s.end)) continue;
            if (!mseTimeline.hasCoverage(s.start, s.end)) continue;
            firstSeg = s;
            break;
        }
        if (!firstSeg) return false;

        const preWinStart = Math.max(0, Number((firstSeg.start - 0.15).toFixed(3)));
        const winStart = mseTimeline.hasCoverage(preWinStart, firstSeg.end)
            ? preWinStart
            : Number(Math.max(0, firstSeg.start).toFixed(3));
        const maxWinDur = settings.dubPerformanceMode ? 12.0 : 18.0;
        let winEnd = Math.min(winStart + maxWinDur, firstSeg.end + 0.15);
        for (let k = startIdx; k <= maxIdx; k += 1) {
            const s = segs[k];
            if (s.end <= winStart) continue;
            if (s.end > winStart + maxWinDur) break;
            if (mseTimeline.hasCoverage(winStart, s.end + 0.10)) {
                winEnd = Math.max(winEnd, s.end + 0.10);
            } else {
                break;
            }
        }
        // Keep intra-cue multi-turn groups (sharing parentCueIndex, e.g. 4 rapid turns inside one 11s caption)
        // intact inside ONE speaker analysis window so Pass 0 can jointly align all F<->M boundaries cleanly.
        const cueListWin = (Array.isArray(liveEffectiveCues) && liveEffectiveCues.length > 0) ? liveEffectiveCues : activeCues;
        const segParentId = (segObj) => {
            if (!segObj || !Array.isArray(segObj.cueIndices) || segObj.cueIndices.length === 0) return NaN;
            const cObj = cueListWin[segObj.cueIndices[0]];
            return (cObj && Number.isFinite(cObj.parentCueIndex)) ? cObj.parentCueIndex : NaN;
        };
        let tailSeg = null;
        for (let k = startIdx; k <= maxIdx; k += 1) {
            const s = segs[k];
            if (s.end > winStart && s.start < winEnd) tailSeg = s;
        }
        const tailPid = segParentId(tailSeg);
        if (Number.isFinite(tailPid)) {
            let groupMinS = tailSeg.start;
            let groupMaxE = tailSeg.end;
            for (let k = 0; k < segs.length; k += 1) {
                if (segParentId(segs[k]) === tailPid) {
                    groupMinS = Math.min(groupMinS, segs[k].start);
                    groupMaxE = Math.max(groupMaxE, segs[k].end);
                }
            }
            if (groupMaxE > winEnd + 0.05) {
                if ((groupMaxE - winStart) <= maxWinDur + 5.5 && mseTimeline.hasCoverage(winStart, groupMaxE + 0.10)) {
                    winEnd = groupMaxE + 0.10;
                } else if ((groupMinS - winStart) >= 5.0) {
                    winEnd = Math.max(winStart + 5.0, groupMinS - 0.02);
                }
            }
        }
        winEnd = Number(Math.min(winStart + maxWinDur + 5.5, winEnd).toFixed(3));
        const pcm16 = extractLiveAudioSlice16k(winStart, winEnd);
        if (!pcm16 || pcm16.length < 4800) {
            recordLiveAnalyzedRange(winStart, winEnd);
            firstSeg.speakerAnalyzed = true;
            return false;
        }

        liveSpeakerAnalysisInFlight = true;
        liveSpeakerAnalysisStartedMs = Date.now();
        const myAnalysisEpoch = ++liveSpeakerAnalysisEpoch;
        const anEpoch = liveTranslateRunEpoch;
        const needGender = normalizeDubGenderMode(settings.dubGenderMode) === 'auto';
        const segmentBounds = [];
        for (let k = 0; k < liveSegments.length; k += 1) {
            const ls = liveSegments[k];
            if (ls.end >= winStart + 0.1 && ls.start <= winEnd - 0.1) {
                segmentBounds.push({ startSec: ls.start, endSec: ls.end });
            }
        }
        const spkReqStartMs = Date.now();
        recordChronoEvent(
            'SPEAKER_REQ',
            `win=[${winStart.toFixed(3)}..${winEnd.toFixed(3)}] (${(winEnd - winStart).toFixed(2)}s) needGender=${needGender} segBounds=${segmentBounds.length}`,
            segmentBounds.map((sb, bi) => `bound#${bi + 1}: [${sb.startSec.toFixed(3)}..${sb.endSec.toFixed(3)}]`),
            t
        );
        Promise.race([
            sendDubMessage({
                type: 'DUB_LIVE_ANALYZE_SPEAKERS',
                windowStartSec: winStart,
                pcmB64: float32ToInt16Base64(pcm16),
                needGender,
                segmentBounds,
                performanceMode: Boolean(settings.dubPerformanceMode)
            }),
            new Promise((resolve) => setTimeout(() => resolve({ ok: false, timedOut: true }), 20000))
        ]).then((res) => {
            const spkElapsedMs = Date.now() - spkReqStartMs;
            if (res && res.ok && res.analysis) {
                const aTurns = Array.isArray(res.analysis.turns) ? res.analysis.turns : [];
                if (typeof subHelpers.stabilizeSpeakerTurnsByPyannoteCluster === 'function') {
                    subHelpers.stabilizeSpeakerTurnsByPyannoteCluster(aTurns);
                }
                const aSpans = Array.isArray(res.analysis.changeSpans) ? res.analysis.changeSpans : [];
                const spkDetails = [
                    ...aTurns.map((tr, ti) => `TURN#${ti + 1} [${Number(tr.startSec || 0).toFixed(3)}..${Number(tr.endSec || 0).toFixed(3)}] clean=[${Number(tr.cleanStartSec || tr.startSec || 0).toFixed(3)}..${Number(tr.cleanEndSec || tr.endSec || 0).toFixed(3)}] cls=${tr.cls} lg=${Number.isFinite(tr.genderLogit) ? tr.genderLogit.toFixed(2) : 'na'}${Number.isFinite(tr.rawGenderLogit) ? `(raw=${tr.rawGenderLogit.toFixed(2)})` : ''} f0=${tr.yin && Number.isFinite(tr.yin.f0Hz) ? Math.round(tr.yin.f0Hz) : 'na'} ov=${Number(tr.overlapRatio || 0).toFixed(2)}`),
                    ...aSpans.map((sp, si) => `CHANGE_SPAN#${si + 1} t=${Number(sp.tSec || 0).toFixed(3)} L=${Number(sp.leftEndSec || 0).toFixed(3)} R=${Number(sp.rightStartSec || 0).toFixed(3)} overlap=${Boolean(sp.hasOverlap)}`)
                ];
                recordChronoEvent(
                    'SPEAKER_RES',
                    `win=[${winStart.toFixed(3)}..${winEnd.toFixed(3)}] sure=${spkElapsedMs}ms turns=${aTurns.length} changeSpans=${aSpans.length} speechSpans=${Array.isArray(res.analysis.speechSpans) ? res.analysis.speechSpans.length : 0}`,
                    spkDetails
                );
            } else {
                recordChronoEvent(
                    'SPEAKER_RES',
                    `win=[${winStart.toFixed(3)}..${winEnd.toFixed(3)}] sure=${spkElapsedMs}ms HATA=${(res && (res.error || (res.timedOut ? 'timedOut' : 'fail'))) || 'no_resp'}`
                );
            }
            if (myAnalysisEpoch === liveSpeakerAnalysisEpoch) {
                liveSpeakerAnalysisInFlight = false;
                liveSpeakerAnalysisStartedMs = 0;
            }
            syncLiveOffscreenSession(res);
            if (anEpoch !== liveTranslateRunEpoch) return;
            recordLiveAnalyzedRange(winStart, winEnd);
            if (res && res.ok && res.analysis && typeof subHelpers.refineLiveSegmentsWithSpeakerTurns === 'function') {
                liveSpeakerAnalysisConsecFails = 0;
                const cueListRef = (Array.isArray(liveEffectiveCues) && liveEffectiveCues.length > 0) ? liveEffectiveCues : activeCues;
                const checkSpanLockedOverlap = (span, segObj) => {
                    if (!span || !segObj) return false;
                    const ov = Math.min(span.end, segObj.end) - Math.max(span.start, segObj.start);
                    const minD = Math.max(0.25, Math.min(span.end - span.start, segObj.end - segObj.start));
                    return ov >= minD * 0.72 && Math.abs(span.start - segObj.start) <= 0.60 && Math.abs(span.end - segObj.end) <= 0.75;
                };
                const isLiveSegLocked = (s) => {
                    const k = buildLiveSegKey(s);
                    if ((liveActiveSegKey && k === liveActiveSegKey) || liveDispatchedSegKeys.has(k) || liveReadySegKeys.has(k) || liveInFlightSegKeys.has(k)) {
                        return true;
                    }
                    for (const span of liveReadySpanByKey.values()) {
                        if (checkSpanLockedOverlap(span, s)) return true;
                    }
                    for (const span of liveInFlightSpanByKey.values()) {
                        if (checkSpanLockedOverlap(span, s)) return true;
                    }
                    return false;
                };
                // 0) Resolve gender-uncertain AI tags (S1..S8) using clean acoustic turns FIRST so
                //    cross-speaker millisecond snapping immediately knows F1 vs M1 and locks exact handoffs.
                if (getEffectiveDubSpeakerCount() === 'multi' && normalizeDubGenderMode(settings.dubGenderMode) === 'auto') {
                    const resolvedUncertain = resolveUncertainSpeakerTagsFromAnalysis(cueListRef, res.analysis);
                    for (let rui = 0; rui < resolvedUncertain.length; rui += 1) {
                        const rp = resolvedUncertain[rui];
                        const rpMsg = `SES_COZUM ${rp.fromTag}->${rp.toTag} (${rp.gender}, lg=${Number.isFinite(rp.lg) ? rp.lg.toFixed(2) : 'na'} f0=${Number.isFinite(rp.f0) ? rp.f0 : 'na'})`;
                        recordLiveDubEvent(rpMsg);
                        recordChronoEvent('SES_DUZELTME', rpMsg);
                    }
                }
                // 1) Snap cue & segment timestamps onto real acoustic speech & cross-speaker millisecond boundaries FIRST
                //    so subsequent turn refinement & speaker observations read pure aligned audio without cross-speaker bleed.
                if (typeof subHelpers.alignCuesAndSegmentsToSpeech === 'function' && usesExtensionSubsForLive()) {
                    const alignRes = subHelpers.alignCuesAndSegmentsToSpeech(cueListRef, liveSegments, res.analysis, {
                        isSegLocked: isLiveSegLocked,
                        companionCues: (cueListRef !== activeCues ? activeCues : null),
                        companionSegments: (Array.isArray(activeSegments) && activeSegments.length === cueListRef.length) ? activeSegments : null
                    });
                    if (alignRes && (alignRes.snappedCueCount > 0 || alignRes.snappedSegCount > 0)) {
                        invalidateSubtitleRenderCache(false);
                        const snapPreview = (alignRes.snaps || []).slice(0, 4).map((sn) => `#${sn.cueNum}[${sn.origStart.toFixed(2)}..${sn.origEnd.toFixed(2)}->${sn.start.toFixed(2)}..${sn.end.toFixed(2)}]`).join(' ');
                        recordLiveDubEvent(`SNAP win=[${winStart.toFixed(2)}..${winEnd.toFixed(2)}] cues=${alignRes.snappedCueCount} segs=${alignRes.snappedSegCount} ${snapPreview}`);
                        recordChronoEvent(
                            'SNAP',
                            `win=[${winStart.toFixed(3)}..${winEnd.toFixed(3)}] cues=${alignRes.snappedCueCount} segs=${alignRes.snappedSegCount}`,
                            (alignRes.snaps || []).map((sn) => `cue#${sn.cueNum}: [${sn.origStart.toFixed(3)}..${sn.origEnd.toFixed(3)}] -> [${sn.start.toFixed(3)}..${sn.end.toFixed(3)}]`)
                        );
                    }
                }
                // 2) Refine remaining mid-cue speaker switches & attach clean dominant speaker observations
                const refined = subHelpers.refineLiveSegmentsWithSpeakerTurns(liveSegments, res.analysis, {
                    preserveCueOwnership: usesExtensionSubsForLive(),
                    cues: cueListRef,
                    isLocked: isLiveSegLocked
                });
                if (Array.isArray(refined) && refined.length > 0) {
                    liveSegments = refined;
                    // Sync any single-cue Case-A edge bleed trim back to on-screen cues & karaoke segments
                    let bleedSynced = false;
                    for (let ri = 0; ri < liveSegments.length; ri += 1) {
                        const rs = liveSegments[ri];
                        if (!rs || !rs.speakerSplitLocked || rs.speakerSplit || !Array.isArray(rs.cueIndices) || rs.cueIndices.length !== 1) continue;
                        if (rs.end < winStart + 0.05 || rs.start > winEnd - 0.05) continue;
                        const ci = rs.cueIndices[0];
                        const cObj = cueListRef[ci];
                        if (!cObj || (Math.abs(cObj.start - rs.start) < 0.14 && Math.abs(cObj.end - rs.end) < 0.14)) continue;
                        if (!Number.isFinite(cObj.origStart)) cObj.origStart = cObj.start;
                        if (!Number.isFinite(cObj.origEnd)) cObj.origEnd = cObj.end;
                        cObj.start = rs.start;
                        cObj.end = rs.end;
                        cObj.startMs = Math.round(rs.start * 1000);
                        cObj.endMs = Math.round(rs.end * 1000);
                        cObj.speechAligned = true;
                        if (cueListRef !== activeCues && activeCues.length === cueListRef.length && activeCues[ci]) {
                            if (!Number.isFinite(activeCues[ci].origStart)) activeCues[ci].origStart = activeCues[ci].start;
                            if (!Number.isFinite(activeCues[ci].origEnd)) activeCues[ci].origEnd = activeCues[ci].end;
                            activeCues[ci].start = rs.start;
                            activeCues[ci].end = rs.end;
                            activeCues[ci].startMs = cObj.startMs;
                            activeCues[ci].endMs = cObj.endMs;
                            activeCues[ci].speechAligned = true;
                        }
                        if (Array.isArray(activeSegments) && activeSegments.length === cueListRef.length && activeSegments[ci]) {
                            activeSegments[ci].start = rs.start;
                            activeSegments[ci].end = rs.end;
                            activeSegments[ci].words = [];
                        }
                        bleedSynced = true;
                    }
                    if (bleedSynced) invalidateSubtitleRenderCache(false);
                }
                const winSegs = [];
                for (let i = 0; i < liveSegments.length; i += 1) {
                    const s = liveSegments[i];
                    if (s.end < winStart - 0.1 || s.start > winEnd + 0.1) continue;
                    const covered = s.start >= winStart - 0.10 && s.end <= winEnd + 0.10;
                    if (liveSpeakerDirector && s.speakerObs && !s.speakerUid) winSegs.push(s);
                    if (covered) s.speakerAnalyzed = true;
                }
                if (liveSpeakerDirector) {
                    // Assign cleanest, lowest-overlap segments first so mixed transitions never poison initial speaker centroids.
                    winSegs.sort((a, b) => {
                        const sa = ((a.speakerObs && a.speakerObs.cleanSec) || a.dur || 0) - ((a.speakerObs && a.speakerObs.overlapRatio) || 0) * 2.5;
                        const sb = ((b.speakerObs && b.speakerObs.cleanSec) || b.dur || 0) - ((b.speakerObs && b.speakerObs.overlapRatio) || 0) * 2.5;
                        return sb - sa;
                    });
                    for (let i = 0; i < winSegs.length; i += 1) {
                        const s = winSegs[i];
                        const assigned = liveSpeakerDirector.assignTurn(s.speakerObs);
                        if (assigned && assigned.speakerUid) {
                            s.speakerUid = assigned.speakerUid;
                        }
                    }
                    // Pass-2 reconcile: if later turns inside this lookahead window promoted a pending
                    // speaker into a confirmed cluster, retroactively attach it before prefetch begins.
                    if (typeof liveSpeakerDirector.matchConfirmedSpeaker === 'function') {
                        for (let i = 0; i < liveSegments.length; i += 1) {
                            const s = liveSegments[i];
                            if (s.end < winStart - 0.1 || s.start > winEnd + 0.1 || !s.speakerObs) continue;
                            if (isLiveSegLocked(s)) continue;
                            const matched = liveSpeakerDirector.matchConfirmedSpeaker(s.speakerObs);
                            if (matched && matched.speakerUid && matched.speakerUid !== s.speakerUid) {
                                s.speakerUid = matched.speakerUid;
                            }
                        }
                    }
                    if (getEffectiveDubSpeakerCount() === 'multi' && normalizeDubGenderMode(settings.dubGenderMode) === 'auto') {
                        const curVidRef = document.querySelector('video');
                        const curPlayT = curVidRef ? (curVidRef.currentTime || 0) : t;
                        for (let i = 0; i < liveSegments.length; i += 1) {
                            const s = liveSegments[i];
                            if (s.end < winStart - 0.1 || s.start > winEnd + 0.1 || !s.speakerObs) continue;
                            const sKeyNow = buildLiveSegKey(s);
                            const isInFlightOrPlaying = (liveActiveSegKey && sKeyNow === liveActiveSegKey)
                                || liveDispatchedSegKeys.has(sKeyNow)
                                || liveInFlightSegKeys.has(sKeyNow);
                            if (isInFlightOrPlaying) continue;
                            const wasReadyWithOldVoice = liveReadySegKeys.has(sKeyNow);
                            if (wasReadyWithOldVoice && s.start <= curPlayT + 3.0) continue;
                            const fc = (Array.isArray(s.cueIndices) && s.cueIndices.length > 0) ? cueListRef[s.cueIndices[0]] : null;
                            const curTag = (s.speakerSplit
                                ? String(s.aiSpeakerTag || '')
                                : String(s.aiSpeakerTag || (fc && fc.aiSpeakerTag) || '')).trim().toUpperCase();
                            if (!curTag) continue;
                            const dirAsgn = s.speakerUid ? liveSpeakerDirector.getAssignmentForSpeaker(s.speakerUid) : null;
                            const ov = applyAcousticAiTagOverride(s, curTag, s.speakerObs, dirAsgn, cueListRef);
                            if (ov && ov.overridden) {
                                const ovMsg = `SES_DUZELTME #${(s.segIdx || i) + 1} [${s.start.toFixed(2)}..${s.end.toFixed(2)}] ${ov.fromTag}->${ov.tag} (lg=${Number.isFinite(ov.lg) ? ov.lg.toFixed(2) : 'na'} f0=${Number.isFinite(ov.f0) ? Math.round(ov.f0) : 'na'} dir=${ov.dirGender}(${ov.dirConf.toFixed(2)}))`;
                                recordLiveDubEvent(ovMsg);
                                recordChronoEvent('SES_DUZELTME', ovMsg);
                                if (wasReadyWithOldVoice && s.start > curPlayT + 3.0) {
                                    const nextMeta = resolveLiveSegmentVoiceMeta(s);
                                    if (nextMeta && nextMeta.voiceName && s.resolvedVoiceName && nextMeta.voiceName !== s.resolvedVoiceName) {
                                        liveReadySegKeys.delete(sKeyNow);
                                        liveReadySpanByKey.delete(sKeyNow);
                                        livePrefetchedSegKeys.delete(sKeyNow);
                                        s.forceVoiceRefresh = true;
                                    }
                                }
                            }
                            const finalTag = String((ov && ov.tag) || curTag).trim().toUpperCase();
                            const finalTagGender = inferGenderFromAiTag(finalTag);
                            if (finalTag && dirAsgn && dirAsgn.speakerUid > 0 && (dirAsgn.confidence || 0) >= 0.55 && finalTagGender && dirAsgn.gender === finalTagGender && typeof liveSpeakerDirector.bindPreferredVoice === 'function') {
                                const acVoice = getOrAssignAiTagStudioVoice(finalTag, finalTagGender, '', s.speakerObs && s.speakerObs.yin, dirAsgn.studioVoiceName);
                                if (acVoice) {
                                    liveSpeakerDirector.bindPreferredVoice(dirAsgn.speakerUid, acVoice, finalTag);
                                }
                            }
                        }
                    }
                }
            } else {
                liveSpeakerAnalysisConsecFails += 1;
                // Graceful fallback: never block Live Translate if speaker worker is unavailable or timed out
                for (let i = 0; i < liveSegments.length; i += 1) {
                    const s = liveSegments[i];
                    if (s.end >= winStart - 0.1 && s.start <= winEnd + 0.1) {
                        s.speakerAnalyzed = true;
                    }
                }
            }
            if (settings.voiceDubEnabled && settings.dubLiveTranslate) {
                const curVid = document.querySelector('video');
                scheduleLiveTranslateLookahead(curVid, curVid ? curVid.currentTime : t, opts);
                if (liveAutoPausedForWarmup && curVid) {
                    const playerEl = cachedPlayerEl || document.querySelector('#movie_player, .html5-video-player');
                    processLiveTranslateDubbing(curVid, curVid.currentTime || 0, syncAdPlaybackState(playerEl));
                }
            }
        }).catch(() => {
            if (myAnalysisEpoch === liveSpeakerAnalysisEpoch) {
                liveSpeakerAnalysisInFlight = false;
                liveSpeakerAnalysisStartedMs = 0;
            }
            if (anEpoch !== liveTranslateRunEpoch) return;
            liveSpeakerAnalysisConsecFails += 1;
            recordLiveAnalyzedRange(winStart, winEnd);
            for (let i = 0; i < liveSegments.length; i += 1) {
                const s = liveSegments[i];
                if (s.end >= winStart - 0.1 && s.start <= winEnd + 0.1) {
                    s.speakerAnalyzed = true;
                }
            }
            if (settings.voiceDubEnabled && settings.dubLiveTranslate) {
                const curVid = document.querySelector('video');
                scheduleLiveTranslateLookahead(curVid, curVid ? curVid.currentTime : t, opts);
            }
        });
        return true;
    }

    function getLiveSegmentTextContext(segs, idx) {
        if (!Array.isArray(segs) || idx < 0 || idx >= segs.length) return { cueTextHint: '', prevCueText: '' };
        const seg = segs[idx];
        const sourceCues = (lastAiSourceCues && lastAiSourceCues.length === activeCues.length)
            ? lastAiSourceCues
            : (!activeUsingAi ? activeCues : []);
        const collectTextForSeg = (s) => {
            if (!s) return '';
            if (!s.wasSplit && typeof s.text === 'string' && s.text.trim() && !activeUsingAi) {
                return s.text.trim();
            }
            if (!Array.isArray(sourceCues) || sourceCues.length === 0) return '';
            const parts = [];
            for (let i = 0; i < sourceCues.length; i += 1) {
                const c = sourceCues[i];
                if (!c || !Number.isFinite(c.start) || !Number.isFinite(c.end)) continue;
                const overlap = Math.min(c.end, s.end) - Math.max(c.start, s.start);
                if (overlap <= 0.08) continue;
                if (s.wasSplit) {
                    const cueDur = Math.max(0.1, c.end - c.start);
                    // Only attach cues predominantly belonging to this split sub-segment so Sentence 1 is never repeated into Sentence 2
                    if ((overlap / cueDur) < 0.58) continue;
                } else if (!(c.end > s.start + 0.08 && c.start < s.end - 0.08)) {
                    continue;
                }
                const txt = String(c.text || '').trim();
                if (txt) parts.push(txt);
            }
            return parts.join(' ').replace(/\s+/g, ' ').trim();
        };
        const sanitize = (s, maxLen) => String(s || '').replace(/[\r\n]+/g, ' ').replace(/"/g, "'").trim().slice(0, maxLen);
        const cueTextHint = sanitize(collectTextForSeg(seg), 260);
        let prevCueText = '';
        if (idx > 0 && (seg.start - segs[idx - 1].end) <= 3.0) {
            prevCueText = sanitize(collectTextForSeg(segs[idx - 1]), 140);
        }
        return { cueTextHint, prevCueText };
    }

    /**
     * Resolves target-language verbatim script & AI-translation readiness for a Live segment
     * when running in 'guided' (Altyazı + Duygu) or 'text_only' (Yalnızca Metin) mode.
     */
    function getLiveSegmentScriptInfo(segs, idx, filterDispatched = false) {
        const reqMode = normalizeDubLiveScriptMode(settings.dubLiveScriptMode);
        const cueSource = (Array.isArray(liveEffectiveCues) && liveEffectiveCues.length > 0) ? liveEffectiveCues : activeCues;
        if (reqMode === 'audio' || !Array.isArray(segs) || idx < 0 || idx >= segs.length || cueSource.length === 0) {
            return { scriptMode: 'audio', guidedScript: '', pendingAiTranslation: false, cueIndices: [], allAlreadySpoken: false, skipEmptyScript: false };
        }
        const seg = segs[idx];
        const soundOnlyRe = /^\s*(?:\[[^\]]+\]|\([^)]+\)|♪+|🎵+)\s*$/;
        const stripSound = settings.stripSoundTags !== false;
        const aiStillRunning = Boolean(isAiModeReady() && lastIsTranslated && (isGenerating || isAiBackgroundRunning()));
        let pendingAiTranslation = Boolean(aiStillRunning && !activeUsingAi);
        const owned = (typeof subHelpers.resolveLiveSegmentCues === 'function')
            ? subHelpers.resolveLiveSegmentCues(segs, idx, cueSource, {
                requireTranslated: Boolean(aiStillRunning && activeUsingAi),
                dispatchedCueSet: filterDispatched ? liveDispatchedCueIndices : null
            })
            : null;
        const parts = [];
        const usedCueIndices = [];
        if (owned) {
            if (owned.waitingForAi) pendingAiTranslation = true;
            if (owned.isSplitScript && owned.script) {
                const cleanSplit = String(owned.script || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
                if (cleanSplit && !(stripSound && soundOnlyRe.test(cleanSplit))) {
                    parts.push(cleanSplit);
                }
                for (let j = 0; j < owned.cueIndices.length; j += 1) {
                    usedCueIndices.push(owned.cueIndices[j]);
                }
            } else {
                const preferCleanDisplay = Boolean(settings.dubLiveTranslate);
                for (let j = 0; j < owned.cueIndices.length; j += 1) {
                    const ci = owned.cueIndices[j];
                    const c = cueSource[ci];
                    if (!c) continue;
                    const rawTxt = preferCleanDisplay
                        ? String((c.text && String(c.text).trim()) || c.spokenText || '').trim()
                        : String((c.spokenText && String(c.spokenText).trim()) || c.text || '').trim();
                    const cleanTxt = rawTxt.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
                    if (!cleanTxt) continue;
                    if (stripSound && soundOnlyRe.test(cleanTxt)) continue;
                    parts.push(cleanTxt);
                    usedCueIndices.push(ci);
                }
            }
        } else {
            const cIndices = Array.isArray(seg.cueIndices) ? seg.cueIndices : [];
            const preferCleanDisplay = Boolean(settings.dubLiveTranslate);
            for (let j = 0; j < cIndices.length; j += 1) {
                const ci = cIndices[j];
                const c = cueSource[ci];
                if (!c || (filterDispatched && liveDispatchedCueIndices.has(ci))) continue;
                if (aiStillRunning && c.isAiTranslated === false && !c.spokenText) pendingAiTranslation = true;
                const cleanTxt = (preferCleanDisplay
                    ? String((c.text && String(c.text).trim()) || c.spokenText || '')
                    : String((c.spokenText && String(c.spokenText).trim()) || c.text || '')).replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
                if (!cleanTxt || (stripSound && soundOnlyRe.test(cleanTxt))) continue;
                parts.push(cleanTxt);
                usedCueIndices.push(ci);
            }
        }
        const guidedScript = parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 600);
        const allAlreadySpoken = Boolean(owned && owned.allAlreadySpoken);
        if (!guidedScript) {
            return {
                scriptMode: reqMode,
                guidedScript: '',
                pendingAiTranslation,
                cueIndices: usedCueIndices,
                allAlreadySpoken,
                skipEmptyScript: !pendingAiTranslation
            };
        }
        return {
            scriptMode: reqMode,
            guidedScript,
            pendingAiTranslation,
            cueIndices: usedCueIndices,
            allAlreadySpoken,
            skipEmptyScript: false
        };
    }

    function scheduleLiveTranslateLookahead(video, tOverride, opts) {
        const reqLiveScriptModeNow = normalizeDubLiveScriptMode(settings.dubLiveScriptMode);
        const textOnlyReady = reqLiveScriptModeNow === 'text_only' && activeCues.length > 0;
        if (!supportsVoiceDubbing || !settings.voiceDubEnabled || !settings.dubLiveTranslate || (!mseTimeline && !textOnlyReady)) return;
        if (video && video.seeking) return;
        const o = opts && typeof opts === 'object' ? opts : {};
        const apiKeys = getOrderedApiKeys();
        if (apiKeys.length === 0) return;
        const cueWaitBudgetMs = reqLiveScriptModeNow !== 'audio' ? 15000 : 2500;
        if (activeCues.length === 0 && isGenerating && !liveWaitForCuesStartMs) {
            liveWaitForCuesStartMs = Date.now();
        }
        if (!o.ignoreCueWait && activeCues.length === 0 && isGenerating && liveWaitForCuesStartMs > 0 && (Date.now() - liveWaitForCuesStartMs) < cueWaitBudgetMs) {
            return;
        }
        const t = Number.isFinite(tOverride) ? tOverride : (video ? video.currentTime : 0);
        const segs = ensureLiveTranslateSegments(t);
        if (segs.length === 0) return;

        let idx = findLiveSegmentAt(segs, t);
        if (idx === -1) idx = findUpcomingLiveSegmentIdx(segs, t);
        if (idx === -1) return;

        const targetLang = getEffectivePrimaryLang() || 'en';
        const targetLangMeta = getLanguageMeta(targetLang);
        const targetLangName = (targetLangMeta && targetLangMeta.englishName) || '';
        const sourceLangName = getDubbingSourceLangEnglishName();
        const fastBootBurst = !dubLiveHasStartedOnce;
        const maxConcurrent = settings.dubPerformanceMode
            ? Math.min(4, Math.max(fastBootBurst ? 3 : 2, apiKeys.length + 1))
            : (fastBootBurst
                ? Math.min(6, Math.max(4, apiKeys.length + 3))
                : Math.min(textOnlyReady ? 10 : 6, Math.max(textOnlyReady ? 6 : 4, apiKeys.length + (textOnlyReady ? 5 : 3))));
        const horizonSec = settings.dubPerformanceMode ? 25 : 45;
        const maxIdx = Math.min(segs.length - 1, idx + (settings.dubPerformanceMode ? 6 : 10));
        const needAudioAlignSched = needsLiveAudioSubtitleAlign();
        const needAudioAlignGuard = isUsingPureAiSpeakerAlign();
        const needSpeakerGuard = needsLiveSpeakerAnalysis();
        const canVerifyWeakAlignLocally = Boolean(
            !needSpeakerGuard
            && mseTimeline
            && liveSpeakerAnalysisConsecFails < 2
            && getEffectiveDubSpeakerCount() === 'multi'
            && normalizeDubGenderMode(settings.dubGenderMode) === 'auto'
            && !inferRosterAllowedGender()
        );
        let hasPendingWeakAlignSeg = false;
        if (canVerifyWeakAlignLocally) {
            for (let wk = idx; wk <= maxIdx; wk += 1) {
                const ws = segs[wk];
                if (!ws) continue;
                if (wk > idx + 1 && (ws.start - t) > horizonSec) break;
                if (ws.weakSpeakerAlign && !ws.speakerAnalyzed && !isLiveRangeAnalyzed(ws.start, ws.end) && mseTimeline.hasCoverage(ws.start, ws.end)) {
                    hasPendingWeakAlignSeg = true;
                    break;
                }
            }
        }

        if (needAudioAlignSched && mseTimeline) {
            scheduleLiveAudioSubtitleAlign(video, t, horizonSec, o);
        }
        if (needSpeakerGuard && mseTimeline) {
            scheduleLiveSpeakerAnalysis(video, t, segs, idx, maxIdx, horizonSec, o);
        } else if (hasPendingWeakAlignSeg) {
            // AUDIO_ALIGN fell back to weak flash-lite on an upcoming window — verify speaker gender
            // locally with PyAnnote + ECAPA + YIN before prefetching so inverted M1/F1 tags are fixed!
            scheduleLiveSpeakerAnalysis(video, t, segs, idx, maxIdx, horizonSec, { ...o, weakAlignOnly: true });
        }
        if (liveRateCooldownUntilMs > Date.now()) {
            return;
        }

        for (let k = idx; k <= maxIdx; k += 1) {
            if (liveInFlightSegKeys.size >= maxConcurrent) break;
            const seg = segs[k];
            if (k > idx + 1 && (seg.start - t) > horizonSec) break;
            const segHasMse = Boolean(mseTimeline && typeof mseTimeline.hasCoverage === 'function' && mseTimeline.hasCoverage(seg.start, seg.end));
            const isTabHiddenNow = typeof document !== 'undefined' && Boolean(document.hidden);
            const hasUnresolvedSTags = Array.isArray(liveEffectiveCues) && liveEffectiveCues.some((c) => c && /^S[1-8]$/i.test(String(c.aiSpeakerTag || '').trim()));
            // Never bypass MSE/PyAnnote with text_only in a hidden tab, while MSE decodes are still in-flight,
            // for upcoming segments (>t+2.2s during playback), or while S1..S8 tags still await resolution.
            // During paused warmup, if MSE delivers no audio for this range for >=2.2s (e.g. backward seek to
            // an already-buffered region or reload mid-video), fall back cleanly to text_only across the warmup
            // window regardless of any stale forward liveMseMaxCoveredEndSec high-water mark.
            const mseAlreadyAheadWithoutThis = Boolean(
                !segHasMse
                && !isTabHiddenNow
                && msePendingDecodes === 0
                && !(hasUnresolvedSTags && t < 2.0)
                && (
                    (!liveAutoPausedForWarmup && seg.start <= t + 2.2 && liveMseMaxCoveredEndSec > seg.end + 2.0 && t > 2.0 && (Date.now() - (liveMseLastGrowthMs || 0)) >= 1800)
                    || (liveAutoPausedForWarmup && seg.start <= t + 6.0 && liveWarmupStartedMs > 0 && (Date.now() - liveWarmupStartedMs) >= 2200 && (Date.now() - (liveMseLastGrowthMs || 0)) >= 1800)
                )
            );
            // While AUDIO_ALIGN is active, do NOT prefetch future unaligned text_only segments ahead of MSE/AUDIO_ALIGN
            // (which wasted Live API quota on wrong text-guessed speakers and poisoned the voice cache), unless MSE
            // genuinely skipped past this early segment (mseAlreadyAheadWithoutThis).
            if (needAudioAlignGuard && !mseAlreadyAheadWithoutThis && !seg.audioAligned && !isLiveRangeAudioAligned(seg.start, seg.end)) {
                continue;
            }
            const segScript = getLiveSegmentScriptInfo(segs, k, false);
            if (segScript.pendingAiTranslation || segScript.skipEmptyScript) continue;
            const useShortTurnTextOnly = Boolean(
                segScript.scriptMode === 'guided' && segScript.guidedScript && (seg.dur < 2.6 || segScript.guidedScript.length < 44)
            );
            const useMissingMseTextFallback = Boolean(
                segScript.scriptMode === 'guided' && segScript.guidedScript && !segHasMse && mseAlreadyAheadWithoutThis
            );
            const effPrefetchScriptMode = (useMissingMseTextFallback || useShortTurnTextOnly) ? 'text_only' : segScript.scriptMode;
            const needMseForGender = effPrefetchScriptMode !== 'text_only';
            const needWeakAlignVerify = Boolean(canVerifyWeakAlignLocally && seg.weakSpeakerAlign && segHasMse);
            if (((needSpeakerGuard && needMseForGender) || needWeakAlignVerify) && !seg.speakerAnalyzed && !isLiveRangeAnalyzed(seg.start, seg.end)) {
                continue;
            }
            const segKey = buildLiveSegKey(seg);
            const voiceMeta = resolveLiveSegmentVoiceMeta(seg);
            const readyVoicePrev = liveReadyVoiceByKey.get(segKey) || '';
            if (liveReadySegKeys.has(segKey) && voiceMeta && voiceMeta.voiceName && readyVoicePrev && readyVoicePrev !== voiceMeta.voiceName) {
                liveReadySegKeys.delete(segKey);
                liveReadySpanByKey.delete(segKey);
                liveReadyVoiceByKey.delete(segKey);
                livePrefetchedSegKeys.delete(segKey);
                seg.forceVoiceRefresh = true;
            }
            if (liveReadySegKeys.has(segKey) || liveInFlightSegKeys.has(segKey) || liveFailedSegKeys.has(segKey)) continue;
            const pcm16 = (mseTimeline && effPrefetchScriptMode !== 'text_only') ? extractSegmentAudioSlice16k(seg) : null;
            const hasPcm16 = Boolean(pcm16 && pcm16.length >= 1600);
            if (effPrefetchScriptMode !== 'text_only' && !hasPcm16) continue;
            const pcmB64 = hasPcm16 ? float32ToInt16Base64(pcm16) : '';

            const forceRefreshVoice = Boolean(seg.forceVoiceRefresh);
            if (forceRefreshVoice) seg.forceVoiceRefresh = false;
            const segTextCtx = getLiveSegmentTextContext(segs, k);
            rememberLivePrefetchKey(segKey);
            const pfEpoch = liveTranslateRunEpoch;
            const pfReqStartMs = Date.now();
            liveInFlightSegKeys.add(segKey);
            liveInFlightSpanByKey.set(segKey, { start: seg.start, end: seg.end, sentAtMs: pfReqStartMs });
            const pfModel = normalizeDubLiveModel(settings.dubLiveModel);
            recordChronoEvent(
                'API_LIVE_REQ',
                `PREFETCH #${(seg.segIdx || 0) + 1} [${seg.start.toFixed(3)}..${seg.end.toFixed(3)}] (${seg.dur.toFixed(2)}s/${(seg.slotMaxDur || seg.dur).toFixed(2)}s) model=${pfModel} mode=${effPrefetchScriptMode} voice=${voiceMeta.voiceName || 'clone'} spkLabel="${voiceMeta.speakerLabel || ''}" pcm=${hasPcm16 ? (pcm16.length / 16000).toFixed(2) + 's' : '0s'}`,
                segScript.guidedScript ? [`GUIDED_SCRIPT: ${segScript.guidedScript}`] : null,
                t
            );
            Promise.race([
                sendDubMessage({
                    type: 'DUB_LIVE_PREFETCH',
                    segKey,
                    segIdx: seg.segIdx,
                    segStartSec: seg.start,
                    segEndSec: seg.end,
                    targetLang,
                    targetLangName,
                    sourceLangName,
                    apiKeys,
                    voiceName: voiceMeta.voiceName,
                    forceRefresh: forceRefreshVoice,
                    expectedGender: voiceMeta.expectedGender,
                    expectedGenderConfidence: voiceMeta.expectedGenderConfidence,
                    fallbackVoiceName: voiceMeta.fallbackVoiceName,
                    speakerLabel: voiceMeta.speakerLabel || '',
                    liveModel: pfModel,
                    speakerCountMode: getEffectiveDubSpeakerCount(),
                    sensitiveSpeech: isDubSensitiveSpeechEffectivelyEnabled(),
                    scriptMode: effPrefetchScriptMode,
                    guidedScript: segScript.guidedScript,
                    cueTextHint: segTextCtx.cueTextHint,
                    prevCueText: segTextCtx.prevCueText,
                    pcmB64,
                    segmentDurationSec: seg.dur,
                    maxFitDurationSec: seg.slotMaxDur || seg.dur,
                    targetDurationSec: seg.dur
                }),
                new Promise((resolve) => setTimeout(() => resolve({ ok: false, error: 'Live prefetch IPC timeout' }), 52000))
            ]).then((res) => {
                liveInFlightSegKeys.delete(segKey);
                liveInFlightSpanByKey.delete(segKey);
                syncLiveOffscreenSession(res, { reqSentAtMs: pfReqStartMs });
                const pfElapsedMs = Date.now() - pfReqStartMs;
                const pfErrDetail = res ? (res.error || res.message || res.reason || (res.aborted ? 'aborted' : '')) : 'NO_RESP';
                const pfDetails = [];
                if (res && res.debugPrompt) pfDetails.push(`LIVE_PROMPT:\n${res.debugPrompt}`);
                if (res && res.debugClientText) pfDetails.push(`LIVE_CLIENT_TEXT:\n${res.debugClientText}`);
                if (res && res.spokenText) pfDetails.push(`LIVE_SPOKEN_TEXT: ${res.spokenText}`);
                if (res && res.outputText && res.outputText !== res.spokenText) pfDetails.push(`LIVE_OUTPUT_TEXT: ${res.outputText}`);
                if (res && res.inputText) pfDetails.push(`LIVE_INPUT_TEXT: ${res.inputText}`);
                recordChronoEvent(
                    'API_LIVE_RES',
                    `PREFETCH #${(seg.segIdx || 0) + 1} [${seg.start.toFixed(3)}..${seg.end.toFixed(3)}] ok=${Boolean(res && res.ok)} cached=${Boolean(res && res.cached)} silent=${Boolean(res && res.silent)} key=${(res && res.keyTail) || '-'} sure=${(res && res.elapsedMs) || pfElapsedMs}ms voice=${(res && res.voiceName) || voiceMeta.voiceName || 'clone'} raw=${Number((res && (res.rawDurationSec || res.durationSec)) || 0).toFixed(2)}s fit=${Number((res && res.durationSec) || 0).toFixed(2)}s wsola=${Number((res && res.wsolaScale) || 1).toFixed(2)}x lead=${Number((res && res.leadDelaySec) || 0).toFixed(2)}s tok=${(res && res.totalTokens) || 0} repeatFix=${Boolean(res && res.selfRepeatCorrected)} genderFix=${Boolean(res && res.genderCorrected)}${pfErrDetail ? ` ERR=${pfErrDetail}` : ''}`,
                    pfDetails
                );
                if (!res || (!res.cached && !res.silent)) {
                    recordApiRequestEvents({
                        kind: 'live',
                        model: normalizeDubLiveModel(settings.dubLiveModel),
                        label: `live#${(seg.segIdx || 0) + 1}`,
                        resp: res,
                        keys: apiKeys,
                        dedupeKey: segKey
                    });
                    const errDetail = res ? (res.error || res.message || res.reason || (res.aborted ? 'aborted' : '')) : '';
                    if (res && res.ok && voiceMeta) {
                        seg.resolvedVoiceName = res.voiceName || voiceMeta.voiceName || voiceMeta.fallbackVoiceName || '';
                    }
                    const trSnap = res
                        ? `PREFETCH #${(seg.segIdx || 0) + 1} [${seg.start.toFixed(2)}..${seg.end.toFixed(2)} (${seg.dur.toFixed(2)}s/${(seg.slotMaxDur || seg.dur).toFixed(2)}s)] voice=${voiceMeta.voiceName || 'clone'} mode=${segScript.scriptMode} raw=${Number(res.rawDurationSec || res.durationSec || 0).toFixed(2)}s fit=${Number(res.durationSec || 0).toFixed(2)}s wsola=${Number(res.wsolaScale || 1).toFixed(2)}x tok=${res.totalTokens || 0}${errDetail ? ` ERR=${errDetail}` : ''} | txt="${String(segScript.guidedScript || seg.text || '').slice(0, 70)}"`
                        : `PREFETCH #${(seg.segIdx || 0) + 1} [${seg.start.toFixed(2)}..${seg.end.toFixed(2)}] NO_RESP`;
                    recordLiveDubEvent(trSnap);
                }
                if (pfEpoch !== liveTranslateRunEpoch) return;
                if (res && res.ok) {
                    // Gemini 4 Live audio-text sync verification: check whether inputTranscription heard an adjacent
                    // cue's English words (caption ahead/behind audio); if drifted on an upcoming unlocked segment,
                    // shift boundary toward real spoken onset and re-prefetch once cleanly.
                    let triggeredSyncResnap = false;
                    if (
                        effPrefetchScriptMode === 'guided'
                        && !res.cached
                        && res.inputText
                        && !seg.syncDriftChecked
                        && typeof subHelpers.detectLiveInputSyncDrift === 'function'
                    ) {
                        seg.syncDriftChecked = true;
                        const curTNow = (document.querySelector('video') || video || {}).currentTime || t;
                        const curSegIdx = liveSegments.indexOf(seg);
                        const cueRefSync = (Array.isArray(liveEffectiveCues) && liveEffectiveCues.length > 0) ? liveEffectiveCues : activeCues;
                        if (curSegIdx >= 0 && seg.start > curTNow + 0.8 && !liveDispatchedSegKeys.has(segKey) && liveActiveSegKey !== segKey) {
                            const drift = subHelpers.detectLiveInputSyncDrift(liveSegments, curSegIdx, cueRefSync, res.inputText);
                            if (drift && drift.drifted && drift.neighborIdx >= 0) {
                                const nb = liveSegments[drift.neighborIdx];
                                const shiftDelta = drift.direction === 'shift_later'
                                    ? Math.min(1.4, Math.max(0.45, seg.dur * 0.45))
                                    : -Math.min(1.4, Math.max(0.45, seg.dur * 0.45));
                                const candStart = Number(Math.max(0, seg.start + shiftDelta).toFixed(3));
                                const candEnd = Number(Math.max(candStart + 0.45, seg.end + shiftDelta).toFixed(3));
                                const nextFloorOk = (curSegIdx + 1 >= liveSegments.length) || candEnd <= liveSegments[curSegIdx + 1].end - 0.35;
                                const prevCeilOk = (curSegIdx === 0) || candStart >= liveSegments[curSegIdx - 1].start + 0.35;
                                if (nb && nextFloorOk && prevCeilOk && mseTimeline && mseTimeline.hasCoverage(candStart, candEnd)) {
                                    recordChronoEvent(
                                        'SYNC_DRIFT',
                                        `seg=#${(seg.segIdx || curSegIdx) + 1} dir=${drift.direction} delta=${shiftDelta.toFixed(2)}s [${seg.start.toFixed(3)}..${seg.end.toFixed(3)}]->[${candStart.toFixed(3)}..${candEnd.toFixed(3)}] heard="${String(res.inputText).slice(0, 72)}"`
                                    );
                                    seg.start = candStart;
                                    seg.end = candEnd;
                                    seg.dur = Number((candEnd - candStart).toFixed(3));
                                    seg.audioStartSec = candStart;
                                    seg.audioEndSec = candEnd;
                                    if (Array.isArray(seg.cueIndices) && seg.cueIndices.length === 1) {
                                        const ciS = seg.cueIndices[0];
                                        if (cueRefSync[ciS]) {
                                            cueRefSync[ciS].start = candStart;
                                            cueRefSync[ciS].end = candEnd;
                                            cueRefSync[ciS].startMs = Math.round(candStart * 1000);
                                            cueRefSync[ciS].endMs = Math.round(candEnd * 1000);
                                        }
                                        if (activeCues.length === cueRefSync.length && activeCues[ciS]) {
                                            activeCues[ciS].start = candStart;
                                            activeCues[ciS].end = candEnd;
                                            activeCues[ciS].startMs = Math.round(candStart * 1000);
                                            activeCues[ciS].endMs = Math.round(candEnd * 1000);
                                        }
                                        if (Array.isArray(activeSegments) && activeSegments.length === cueRefSync.length && activeSegments[ciS]) {
                                            activeSegments[ciS].start = candStart;
                                            activeSegments[ciS].end = candEnd;
                                            activeSegments[ciS].words = [];
                                        }
                                        invalidateSubtitleRenderCache(false);
                                    }
                                    livePrefetchedSegKeys.delete(segKey);
                                    triggeredSyncResnap = true;
                                }
                            }
                        }
                    }
                    if (!triggeredSyncResnap) {
                        rememberLiveKeyBounded(liveReadySegKeys, segKey, MAX_LIVE_PREFETCH_KEYS);
                        liveReadySpanByKey.set(segKey, { start: seg.start, end: seg.end });
                        const readyVoiceSaved = String((res && res.voiceName) || (voiceMeta && voiceMeta.voiceName) || '').trim();
                        if (readyVoiceSaved) liveReadyVoiceByKey.set(segKey, readyVoiceSaved);
                        liveFailedSegKeys.delete(segKey);
                        liveRetryCountMap.delete(segKey);
                        storeLiveSubtitleCuesForSegment(seg, segKey, res);
                        refreshDubProgressOverlay(video);
                    }
                } else if (res && res.error && /aborted/i.test(res.error)) {
                    livePrefetchedSegKeys.delete(segKey);
                } else {
                    const errCode = res && res.code ? String(res.code) : '';
                    const waitMsFromRes = Number(res && res.waitMs) || 0;
                    const isRateWait = Boolean(
                        errCode === 'rate_wait'
                        || errCode === 'rate_limit'
                        || errCode === 'quota'
                        || /cooling down|tpm limit|rate_wait|quota|429|resource_exhausted/i.test(pfErrDetail)
                    );
                    if (isRateWait) {
                        livePrefetchedSegKeys.delete(segKey);
                        const retryDelayMs = Math.min(35000, Math.max(4000, waitMsFromRes > 0 ? (waitMsFromRes + 350) : 12000));
                        liveRateCooldownUntilMs = Math.max(liveRateCooldownUntilMs, Date.now() + retryDelayMs);
                        if (!liveRetryTimer) {
                            const retryEpoch = liveTranslateRunEpoch;
                            liveRetryTimer = setTimeout(() => {
                                liveRetryTimer = null;
                                if (Date.now() >= liveRateCooldownUntilMs) liveRateCooldownUntilMs = 0;
                                if (retryEpoch === liveTranslateRunEpoch && settings.voiceDubEnabled && settings.dubLiveTranslate) {
                                    const rv = document.querySelector('video');
                                    scheduleLiveTranslateLookahead(rv, rv ? rv.currentTime : t, o);
                                }
                            }, retryDelayMs);
                        }
                    } else {
                        const prevRetries = liveRetryCountMap.get(segKey) || 0;
                        if (prevRetries < 1 && errCode !== 'invalid_keys') {
                            liveRetryCountMap.set(segKey, prevRetries + 1);
                            livePrefetchedSegKeys.delete(segKey);
                            if (!liveRetryTimer) {
                                const retryEpoch = liveTranslateRunEpoch;
                                liveRetryTimer = setTimeout(() => {
                                    liveRetryTimer = null;
                                    if (retryEpoch === liveTranslateRunEpoch && settings.voiceDubEnabled && settings.dubLiveTranslate) {
                                        const rv = document.querySelector('video');
                                        scheduleLiveTranslateLookahead(rv, rv ? rv.currentTime : t, o);
                                    }
                                }, 1800);
                            }
                        } else {
                            liveFailedSegKeys.add(segKey);
                        }
                    }
                }
                if (settings.voiceDubEnabled && settings.dubLiveTranslate) {
                    const curVid = document.querySelector('video');
                    if (liveRateCooldownUntilMs <= Date.now()) {
                        scheduleLiveTranslateLookahead(curVid, curVid ? curVid.currentTime : t, o);
                    }
                    if (curVid && (liveAutoPausedForWarmup || !curVid.paused)) {
                        const playerEl = cachedPlayerEl || document.querySelector('#movie_player, .html5-video-player');
                        processLiveTranslateDubbing(curVid, curVid.currentTime || 0, syncAdPlaybackState(playerEl));
                    }
                }
            });
        }
    }

    function getDubbingSourceLanguage() {
        // Spoken audio language (from audioTrack or kind="asr") prevents fan-translated UI captions
        // (e.g. manual "tr" subtitles on an English video) from falsely triggering same-language skip.
        if (lastVideoAudioLang) return lastVideoAudioLang;
        if (lastMultiTrackUnconfirmedAudio) return '';
        return lastSourceLang || '';
    }

    function getDubbingSourceLangEnglishName() {
        let srcCode = getDubbingSourceLanguage();
        if (!srcCode) {
            const meta = (typeof getCurrentVideoId === 'function') ? getPagePlayerMeta(getCurrentVideoId()) : null;
            srcCode = (meta && meta.audioLang) || lastSourceLang || '';
        }
        if (!srcCode) return '';
        const meta = getLanguageMeta(resolveLanguageCode(srcCode, 'en'));
        return (meta && meta.englishName) || '';
    }

    function processLiveTranslateDubbing(video, t, adNow) {
        const sameLangSkipped = shouldAutoSkipSameLang(getDubbingSourceLanguage(), getEffectivePrimaryLang(), settings.autoSkipSameLang !== false);
        if (!isVoiceDubEffectivelyEnabled() || sameLangSkipped || adNow || !video) {
            if (Boolean(liveActiveSegKey) || dubDuckReleaseTimer || wasDubVideoPaused || dubClipPlaying || liveAutoPausedForWarmup) {
                stopVoiceDubbing(video);
            }
            return;
        }
        if (video.seeking) {
            lastDubLoopWallMs = Date.now();
            return;
        }

        hookDubVideoEvents(video);
        refreshDubProgressOverlay(video, true);
        const rate = Math.max(0.5, video.playbackRate || 1);
        const nowWallMs = Date.now();
        if (lastDubLoopTime >= 0) {
            const mediaDelta = t - lastDubLoopTime;
            const wallDeltaSec = lastDubLoopWallMs > 0 ? Math.max(0, (nowWallMs - lastDubLoopWallMs) / 1000) : 0;
            const isBackwardSeek = mediaDelta < -0.18;
            // Ignore genuine buffer stalls (mediaDelta < wallDeltaSec * rate) and tiny post-pause wake jitter
            const isForwardSeek = !wasDubVideoPaused && mediaDelta > 1.05 && (mediaDelta - wallDeltaSec * rate) > 0.52 && (wallDeltaSec <= 2.5 || Math.abs(mediaDelta) >= 1.2);
            if (isBackwardSeek || isForwardSeek) {
                const keepPrefetches = isLiveTimeAlreadyPinned(t) || Math.abs(mediaDelta) <= 90;
                liveWarmupBypassed = false;
                liveAutoPausedForWarmup = false;
                liveWarmupStartedMs = 0;
                liveWaitForCuesStartMs = 0;
                liveSeekAnchorSec = t;
                liveMseLastGrowthMs = nowWallMs;
                stopVoiceDubbing(video, { abortPrefetches: !keepPrefetches, clearCache: false });
            }
        }
        lastDubLoopTime = t;
        lastDubLoopWallMs = nowWallMs;

        if (video.paused && !liveAutoPausedForWarmup) {
            if (!wasDubVideoPaused) pauseVoiceDubbing(video);
            scheduleLiveTranslateLookahead(video, t);
            return;
        }

        const apiKeys = getOrderedApiKeys();
        if (apiKeys.length === 0) {
            if (liveTranslateStatusText !== 'Önce AI sekmesinden Gemini API anahtarı ekleyin') {
                liveTranslateStatusText = 'Önce AI sekmesinden Gemini API anahtarı ekleyin';
                updateUI();
            }
            return;
        }

        const reqScriptHoldMode = normalizeDubLiveScriptMode(settings.dubLiveScriptMode);
        const cueHoldMaxMs = reqScriptHoldMode !== 'audio' ? 15000 : 2500;
        if (activeCues.length === 0 && isGenerating && !liveWarmupBypassed) {
            if (!liveWaitForCuesStartMs) liveWaitForCuesStartMs = nowWallMs;
            const canHoldForCues = liveAutoPausedForWarmup || (!video.paused && !dubClipPlaying && !liveActiveSegKey);
            if (canHoldForCues && (nowWallMs - liveWaitForCuesStartMs) < cueHoldMaxMs) {
                if (!video.paused) {
                    liveAutoPausedForWarmup = true;
                    liveInternalPauseInProgress = true;
                    video.pause();
                } else {
                    liveAutoPausedForWarmup = true;
                }
                if (liveTranslateStatusText !== 'Altyazılar hazırlanıyor...') {
                    liveTranslateStatusText = 'Altyazılar hazırlanıyor...';
                    dubReadyLabel = liveTranslateStatusText;
                    updateUI();
                }
                updateDubWarmupBanner({
                    title: 'Altyazılar yükleniyor...',
                    sub: 'Video altyazıları alınıyor · Bitince otomatik başlar',
                    etaText: '~8 sn kaldı',
                    pct: 12
                });
                return;
            }
        }

        const segs = ensureLiveTranslateSegments(t);
        if (segs.length === 0) {
            if (liveTranslateStatusText !== 'Ses tamponu bekleniyor...') {
                liveTranslateStatusText = 'Ses tamponu bekleniyor...';
                updateUI();
            }
            return;
        }

        if (usesExtensionSubsForLive() && isAiModeReady() && lastIsTranslated && (isGenerating || isAiBackgroundRunning())) {
            let aiCheckIdx = findLiveSegmentAt(segs, t);
            if (aiCheckIdx === -1) aiCheckIdx = findUpcomingLiveSegmentIdx(segs, t);
            if (aiCheckIdx !== -1 && (segs[aiCheckIdx].start - t) <= 12.0) {
                const aiScript = getLiveSegmentScriptInfo(segs, aiCheckIdx);
                if (aiScript.pendingAiTranslation) {
                    if (needsLiveAudioSubtitleAlign()) {
                        scheduleLiveTranslateLookahead(video, t, { ignoreCueWait: true });
                    }
                    if (!video.paused) {
                        if (liveSeekAnchorSec < 0) liveSeekAnchorSec = t;
                        liveAutoPausedForWarmup = true;
                        liveInternalPauseInProgress = true;
                        const waitSegRef = segs[aiCheckIdx];
                        recordChronoEvent('VIDEO_CTRL', `AUTO_PAUSE_UNTRANSLATED seg=#${((waitSegRef && waitSegRef.segIdx) || 0) + 1} [${waitSegRef.start.toFixed(3)}..${waitSegRef.end.toFixed(3)}]`, null, t);
                        video.pause();
                    } else {
                        liveAutoPausedForWarmup = true;
                    }
                    const aiWaitLabel = 'AI altyazısı çevriliyor...';
                    if (liveTranslateStatusText !== aiWaitLabel) {
                        liveTranslateStatusText = aiWaitLabel;
                        dubReadyLabel = aiWaitLabel;
                        updateUI();
                    }
                    updateDubWarmupBanner({
                        title: 'Altyazılar çevriliyor...',
                        sub: 'Gemini AI çevirisi tamamlanınca otomatik başlar',
                        etaText: '~7 sn kaldı',
                        pct: 20
                    });
                    return;
                }
            }
        }

        const isMidStreamCatchup = t > 18 && liveSeekAnchorSec < 0 && liveReadySegKeys.size > 0;
        const isInitialFastWarmup = !dubLiveHasStartedOnce && !isMidStreamCatchup;
        const isTextOnlyWarmup = normalizeDubLiveScriptMode(settings.dubLiveScriptMode) === 'text_only' && usesExtensionSubsForLive();
        if (liveSeekAnchorSec >= 0) {
            if (liveSeekAnchorSec !== liveSeekPrunedAnchorSec) {
                liveSeekPrunedAnchorSec = liveSeekAnchorSec;
                pruneLiveDispatchedFromSec(liveSeekAnchorSec);
            }
        } else {
            liveSeekPrunedAnchorSec = -1;
        }
        const warmTargetAheadSec = isInitialFastWarmup
            ? (isTextOnlyWarmup ? 10 : 12)
            : (isMidStreamCatchup ? (isTextOnlyWarmup ? 16 : 24) : (isTextOnlyWarmup ? 20 : 32));
        const warmMinContigSec = isInitialFastWarmup
            ? (isTextOnlyWarmup ? 6 : 8)
            : (isMidStreamCatchup ? (isTextOnlyWarmup ? 10 : 16) : (isTextOnlyWarmup ? 12 : 24));
        const warmMaxSegs = isInitialFastWarmup
            ? (isTextOnlyWarmup ? 2 : 3)
            : (isMidStreamCatchup ? (isTextOnlyWarmup ? 3 : 5) : (isTextOnlyWarmup ? 4 : 6));
        const warmup = typeof subHelpers.evaluateLiveWarmupWindow === 'function'
            ? subHelpers.evaluateLiveWarmupWindow({
                segments: segs,
                currentTime: t,
                readySet: liveReadySegKeys,
                failedSet: liveFailedSegKeys,
                buildSegKey: buildLiveSegKey,
                hasMseCoverage: isTextOnlyWarmup ? (() => true) : ((s, e) => Boolean(mseTimeline && mseTimeline.hasCoverage(s, e))),
                targetAheadSec: warmTargetAheadSec,
                minContiguousSec: warmMinContigSec,
                maxSegments: warmMaxSegs,
                mseStallElapsedMs: Math.max(0, nowWallMs - (liveMseLastGrowthMs || liveWarmupStartedMs || nowWallMs)),
                mseGraceMs: 4200
            })
            : { needsWarmup: false, readyToPlay: true, immediateReady: true };

        const shouldHoldForWarmup = !liveWarmupBypassed && (
            liveAutoPausedForWarmup
            || (!video.paused && !dubClipPlaying && !liveActiveSegKey && warmup.needsWarmup && !warmup.immediateReady)
        );
        if (shouldHoldForWarmup) {
            if (!liveWarmupStartedMs) {
                liveWarmupStartedMs = nowWallMs;
                if (!liveMseLastGrowthMs) liveMseLastGrowthMs = nowWallMs;
            }
            scheduleLiveTranslateLookahead(video, t, { ignoreCueWait: true });
            const warmupElapsedMs = liveWarmupStartedMs > 0 ? (nowWallMs - liveWarmupStartedMs) : 0;
            const forceReleaseStalledWarmup = Boolean(
                !warmup.readyToPlay && (
                    (warmup.readyCount >= 2 && warmupElapsedMs >= 16000)
                    || (warmup.readyCount >= 1 && warmupElapsedMs >= 26000)
                )
            );
            if (!warmup.readyToPlay && !forceReleaseStalledWarmup) {
                // On a fresh seek before YouTube delivers MSE audio for the target spot, allow <=550ms before pausing cleanly at seek anchor
                if (warmup.blockedByMse && warmup.readyCount === 0 && !video.paused && !liveAutoPausedForWarmup && (nowWallMs - liveWarmupStartedMs) < 550) {
                    setVideoDubDucking(video, true);
                    const waitMseLabel = 'Video sesi tamponlanıyor...';
                    if (liveTranslateStatusText !== waitMseLabel) {
                        liveTranslateStatusText = waitMseLabel;
                        dubReadyLabel = waitMseLabel;
                        updateUI();
                    }
                    updateDubWarmupBanner({
                        title: 'Video sesi alınıyor...',
                        sub: 'Orijinal ses analizi hazırlanıyor · Otomatik başlar',
                        etaText: '~6 sn kaldı',
                        pct: 26
                    });
                    return;
                }
                if (!video.paused) {
                    // Snap cleanly back to seek anchor if playhead slipped while waiting for MSE bytes
                    if (liveSeekAnchorSec >= 0 && t > liveSeekAnchorSec + 0.12 && t < liveSeekAnchorSec + 3.2) {
                        try { video.currentTime = liveSeekAnchorSec; } catch (_e) { }
                    }
                    liveAutoPausedForWarmup = true;
                    liveInternalPauseInProgress = true;
                    video.pause();
                } else {
                    liveAutoPausedForWarmup = true;
                }
                const readySecRound = Math.max(Math.round(warmup.contiguousCoveredSec), Math.round(warmup.readyDurationSec));
                const isMseWait = warmup.blockedByMse && warmup.readyCount === 0;
                const isAudioAlignWait = Boolean(!isMseWait && (liveAudioAlignInFlight || (isUsingPureAiSpeakerAlign() && liveAudioAlignConsecFails < 2 && !isLiveRangeAudioAligned(t, t + 1.5))) && warmup.readyCount === 0);
                const isSpkAnalyzeWait = Boolean(!isMseWait && !isAudioAlignWait && liveSpeakerAnalysisInFlight && warmup.readyCount === 0);
                const warmLabel = isMseWait
                    ? 'Video sesi alınıyor...'
                    : (isAudioAlignWait
                        ? 'Konuşmacılar ve zamanlama hizalanıyor...'
                        : (isSpkAnalyzeWait
                            ? 'Konuşmacı sesi analiz ediliyor...'
                            : `Sesler üretiliyor (${warmup.readyCount}/${warmup.requiredCount} blok)...`));
                const pctNow = isMseWait
                    ? 26
                    : (isAudioAlignWait
                        ? 36
                        : (isSpkAnalyzeWait
                            ? 34
                            : Math.max(42, Math.min(96, 42 + (warmup.readyCount / Math.max(1, warmup.requiredCount)) * 54))));
                const etaLabel = computeWarmupEtaText(
                    nowWallMs - (liveWarmupStartedMs || nowWallMs),
                    warmup.readyCount,
                    warmup.requiredCount,
                    isMseWait ? 'mse' : 'audio'
                );
                const warmSubText = isMseWait
                    ? 'Orijinal ses akışı tamponlanıyor · Otomatik başlar'
                    : (isAudioAlignWait
                        ? 'Gemini ses ve konuşmacı senkronu yapılıyor...'
                        : (isSpkAnalyzeWait
                            ? 'Ses tonu ve konuşmacı profili belirleniyor...'
                            : `${warmup.readyCount}/${warmup.requiredCount} blok hazır (${readySecRound}/${warmup.targetSec} sn) · Hazır olunca başlar`));
                updateDubWarmupBanner({
                    title: warmLabel,
                    sub: warmSubText,
                    etaText: etaLabel,
                    pct: pctNow
                });
                const noticeKey = `${warmup.readyCount}/${warmup.requiredCount}/${warmup.targetSec}/${warmup.blockedByMse ? 1 : 0}`;
                if (liveTranslateStatusText !== warmLabel || liveLastWarmupNoticeKey !== noticeKey) {
                    liveTranslateStatusText = warmLabel;
                    dubReadyLabel = warmLabel;
                    liveLastWarmupNoticeKey = noticeKey;
                    updateUI();
                }
                return;
            }
            liveAutoPausedForWarmup = false;
            liveWarmupStartedMs = 0;
            liveSeekAnchorSec = -1;
            liveLastWarmupNoticeKey = '';
            dubLiveHasStartedOnce = true;
            livePendingForceRestart = true;
            hideDubWarmupBanner();
            const readySecFinal = Math.max(Math.round(warmup.contiguousCoveredSec), Math.round(warmup.readyDurationSec));
            const fullWarmReady = warmup.contiguousReadyCount >= 2 && (!warmup.blockedByMse || readySecFinal >= 8);
            const readyMsg = fullWarmReady
                ? `Ön ses hazır (${readySecFinal} sn) · Oynatılıyor`
                : 'Canlı akış başlatılıyor...';
            liveTranslateStatusText = readyMsg;
            dubReadyLabel = readyMsg;
            showMiniControlNotice(readyMsg, false, 'LIVE', 2000);
            updateUI();
            if (video.paused) {
                wasDubVideoPaused = false;
                lastVideoPlayAtMs = nowWallMs;
                recordChronoEvent('VIDEO_CTRL', `AUTO_PLAY_WARMUP readySec=${readySecFinal}s fullWarm=${fullWarmReady}`, null, t);
                sendDubMessage({ type: 'DUB_RESUME', clearPausedClip: true, playGeneration: dubPlayGen }).then(syncLiveOffscreenSession);
                liveInternalPlayInProgress = true;
                const playPromise = video.play();
                if (playPromise && typeof playPromise.catch === 'function') {
                    playPromise.catch(() => {
                        liveInternalPlayInProgress = false;
                        // If Chrome blocks autoplay in a hidden background tab, stay cleanly paused in warmup
                        // until visibilitychange brings the tab forward so audio never starts out of sync.
                        if (typeof document !== 'undefined' && document.hidden && video.paused) {
                            liveAutoPausedForWarmup = true;
                            dubLiveHasStartedOnce = false;
                        }
                    });
                }
            }
        }

        if (wasDubVideoPaused) {
            resumeVoiceDubbing(video);
        }

        if (settings.dubVocalRemoval) {
            syncMdxInstrumentalPlayback(video, dubClipPlaying);
            if (!mdxReady && !mdxPreparing) {
                prepareMdxVocalRemover(false);
            } else if (mdxReady) {
                scheduleMdxSeparationScan(video, true);
            }
        }

        let targetIdx = findLiveSegmentAt(segs, t);
        const isBgClockLive = Boolean((typeof document !== 'undefined' && document.hidden) || (lastRafTickMs > 0 && (nowWallMs - lastRafTickMs) > 180));
        if (targetIdx === -1 && !dubClipPlaying) {
            const nextIdx = findUpcomingLiveSegmentIdx(segs, t);
            // In a background tab where Chrome throttles timers to ~1000ms, pre-schedule the next CACHED
            // segment up to 1.15s early with sample-accurate startDelaySec so segment starts are never missed.
            const lookaheadLeadSec = (isBgClockLive && nextIdx !== -1 && liveReadySegKeys.has(buildLiveSegKey(segs[nextIdx]))) ? 1.15 : 0.06;
            if (nextIdx !== -1 && (segs[nextIdx].start - t) / rate <= lookaheadLeadSec) {
                targetIdx = nextIdx;
            }
        }
        if (dubClipPlaying && liveActiveSegEndSec >= 0 && t > liveActiveSegEndSec + (targetIdx === -1 ? Math.max(5.5, 5.5 * rate) : Math.max(2.8, 2.8 * rate))) {
            dubClipPlaying = false;
            clearActiveLivePlaybackState();
            setVideoDubDucking(video, false);
        }

        if (targetIdx !== -1) {
            const seg = segs[targetIdx];
            const segKey = buildLiveSegKey(seg);
            const isAlreadyActiveSeg = Boolean(
                liveActiveSegKey === segKey
                || liveDispatchedSegKeys.has(segKey)
                || (liveActiveSegStartSec >= 0 && seg.start + 0.05 < liveActiveSegStartSec)
                || wasLiveSpanAlreadyDispatched(seg, seg.spokenText || seg.text)
            );
            if (!isAlreadyActiveSeg) {
                const isPreCached = liveReadySegKeys.has(segKey);
                const isTextOnlyPlay = normalizeDubLiveScriptMode(settings.dubLiveScriptMode) === 'text_only' && usesExtensionSubsForLive();
                // If playback reaches an untranslated segment cleanly (e.g. seek/partial MSE wake), warm it up instead of breaking sync
                if (!isPreCached && !liveFailedSegKeys.has(segKey) && !liveWarmupBypassed && !liveAutoPausedForWarmup && !dubClipPlaying && (!video.paused || liveInternalPlayInProgress)) {
                    const hasSegMse = isTextOnlyPlay || Boolean(mseTimeline && mseTimeline.hasCoverage(seg.start, seg.end));
                    if (hasSegMse) {
                        liveActiveSegKey = '';
                        liveActiveSegStartSec = -1;
                        liveActiveSegEndSec = -1;
                        liveSeekAnchorSec = t;
                        liveWarmupStartedMs = nowWallMs;
                        liveMseLastGrowthMs = nowWallMs;
                        liveAutoPausedForWarmup = true;
                        liveInternalPauseInProgress = true;
                        recordChronoEvent('VIDEO_CTRL', `AUTO_PAUSE_UNTRANSLATED seg=#${((seg && seg.segIdx) || 0) + 1} [${seg.start.toFixed(3)}..${seg.end.toFixed(3)}]`, null, t);
                        video.pause();
                        scheduleLiveTranslateLookahead(video, t, { ignoreCueWait: true });
                        return;
                    }
                }
                // Never clobber liveActiveSegKey or duplicate an in-flight prefetch while previous dubbing audio is still active;
                // lookahead callback triggers processLiveTranslateDubbing immediately as soon as the clip lands.
                if (!isPreCached && liveInFlightSegKeys.has(segKey) && dubClipPlaying && liveActiveSegKey && liveActiveSegKey !== segKey && liveActiveSegEndSec >= 0 && t <= liveActiveSegEndSec + 0.5) {
                    return;
                }
                const startOffsetSec = Math.max(0, t - seg.start);
                const startDelaySec = t < seg.start ? Math.max(0, (seg.start - t) / rate) : 0;
                const fullWinSec = seg.dur / rate;
                const remWinSec = Math.max(0, (seg.end - Math.max(t, seg.start)) / rate);
                const isShortGuidedTurn = Boolean(usesExtensionSubsForLive() && seg.dur >= 0.20 && String(seg.text || '').trim().length >= 2);
                if (remWinSec >= 0.35 || (startOffsetSec <= 0.25 && fullWinSec >= 0.5) || (isShortGuidedTurn && remWinSec >= 0.18 && startOffsetSec <= 0.18)) {
                    const playScript = getLiveSegmentScriptInfo(segs, targetIdx, true);
                    if (playScript.pendingAiTranslation && !isPreCached) {
                        if (!video.paused) {
                            liveAutoPausedForWarmup = true;
                            liveInternalPauseInProgress = true;
                            recordChronoEvent('VIDEO_CTRL', `AUTO_PAUSE_AI_PENDING seg=#${(seg.segIdx || 0) + 1} [${seg.start.toFixed(3)}..${seg.end.toFixed(3)}]`, null, t);
                            video.pause();
                        }
                        if (liveTranslateStatusText !== 'AI altyazısı hazırlanıyor...') {
                            liveTranslateStatusText = 'AI altyazısı hazırlanıyor...';
                            dubReadyLabel = liveTranslateStatusText;
                            updateUI();
                        }
                        return;
                    }
                    if (playScript.allAlreadySpoken || playScript.skipEmptyScript) {
                        liveActiveSegKey = segKey;
                        liveActiveSegStartSec = seg.start;
                        liveActiveSegEndSec = seg.end;
                        liveDispatchedSegKeys.add(segKey);
                        return;
                    }
                    let pcmB64 = '';
                    const useShortPlayTextOnly = Boolean(
                        playScript.scriptMode === 'guided' && playScript.guidedScript && (seg.dur < 2.6 || playScript.guidedScript.length < 44)
                    );
                    let effPlayScriptMode = useShortPlayTextOnly ? 'text_only' : playScript.scriptMode;
                    const needPcmForPlay = !isPreCached || !lastLiveOffscreenSessionId || livePendingForceRestart;
                    const pcm16 = (needPcmForPlay && mseTimeline && effPlayScriptMode !== 'text_only') ? extractSegmentAudioSlice16k(seg) : null;
                    if (pcm16 && pcm16.length >= 1600) {
                        pcmB64 = float32ToInt16Base64(pcm16);
                    }
                    if (!pcmB64 && !isPreCached && effPlayScriptMode === 'guided' && playScript.guidedScript && (liveMseMaxCoveredEndSec > seg.end + 0.5 || (liveWarmupStartedMs > 0 && (nowWallMs - liveWarmupStartedMs) >= 1200))) {
                        effPlayScriptMode = 'text_only';
                    }
                    if (!pcmB64 && !isPreCached && effPlayScriptMode !== 'text_only') {
                        if (liveTranslateStatusText !== 'Ses tamponu bekleniyor...') {
                            liveTranslateStatusText = 'Ses tamponu bekleniyor...';
                            updateUI();
                        }
                        return;
                    }

                    liveActiveSegKey = segKey;
                    liveActiveSegStartSec = seg.start;
                    liveActiveSegEndSec = seg.end;
                    liveDispatchedSegKeys.add(segKey);
                    recordLiveDispatchedSpan(seg.start, seg.end, segKey, playScript.guidedScript || seg.text);
                    const dispatchedCueList = Array.isArray(playScript.cueIndices) ? playScript.cueIndices.slice() : [];
                    for (let ciIdx = 0; ciIdx < dispatchedCueList.length; ciIdx += 1) {
                        liveDispatchedCueIndices.add(dispatchedCueList[ciIdx]);
                    }
                    liveSeekAnchorSec = -1;
                    liveSeekPrunedAnchorSec = -1;
                    if (dubDuckReleaseTimer) {
                        clearTimeout(dubDuckReleaseTimer);
                        dubDuckReleaseTimer = null;
                    }
                    const remSec = Math.max(0.5, remWinSec);
                    const playReqStartMs = Date.now();
                    rememberLivePrefetchKey(segKey);
                    if (!isPreCached) {
                        liveInFlightSegKeys.add(segKey);
                        liveInFlightSpanByKey.set(segKey, { start: seg.start, end: seg.end, sentAtMs: playReqStartMs });
                    }
                    dubClipPlaying = true;
                    setVideoDubDucking(video, true);
                    dubPlayGen += 1;
                    const playGenSent = dubPlayGen;
                    const liveEpochSent = liveTranslateRunEpoch;

                    const playVoiceMeta = resolveLiveSegmentVoiceMeta(seg);
                    const playTextCtx = getLiveSegmentTextContext(segs, targetIdx);
                    const playTargetLang = getEffectivePrimaryLang() || 'en';
                    const playLangMeta = getLanguageMeta(playTargetLang);
                    const reqForceRestart = livePendingForceRestart;
                    livePendingForceRestart = false;
                    recordChronoEvent(
                        'PLAY_REQ',
                        `#${(seg.segIdx || 0) + 1} [${seg.start.toFixed(3)}..${seg.end.toFixed(3)}] tNow=${t.toFixed(3)}s cached=${isPreCached} off=${startOffsetSec.toFixed(3)}s dly=${startDelaySec.toFixed(3)}s voice=${playVoiceMeta.voiceName || 'clone'} mode=${effPlayScriptMode} forceRestart=${reqForceRestart} | txt="${String(playScript.guidedScript || seg.text || '')}"`,
                        null,
                        t
                    );
                    sendDubMessage({
                        type: 'DUB_LIVE_PLAY',
                        segKey,
                        segIdx: seg.segIdx,
                        segStartSec: seg.start,
                        segEndSec: seg.end,
                        mediaTimeSec: t,
                        sentWallMs: nowWallMs,
                        targetLang: playTargetLang,
                        targetLangName: (playLangMeta && playLangMeta.englishName) || '',
                        sourceLangName: getDubbingSourceLangEnglishName(),
                        apiKeys,
                        voiceName: playVoiceMeta.voiceName,
                        expectedGender: playVoiceMeta.expectedGender,
                        expectedGenderConfidence: playVoiceMeta.expectedGenderConfidence,
                        fallbackVoiceName: playVoiceMeta.fallbackVoiceName,
                        speakerLabel: playVoiceMeta.speakerLabel || '',
                        liveModel: normalizeDubLiveModel(settings.dubLiveModel),
                        speakerCountMode: normalizeDubLiveSpeakerCount(settings.dubLiveSpeakerCount),
                        sensitiveSpeech: Boolean(settings.dubSensitiveSpeech),
                        scriptMode: effPlayScriptMode,
                        guidedScript: playScript.guidedScript,
                        cueTextHint: playTextCtx.cueTextHint,
                        prevCueText: playTextCtx.prevCueText,
                        pcmB64,
                        segmentDurationSec: seg.dur,
                        maxFitDurationSec: seg.slotMaxDur || seg.dur,
                        targetDurationSec: remSec,
                        startOffsetSec,
                        startDelaySec,
                        playbackRate: rate,
                        forceRestart: reqForceRestart,
                        playGeneration: playGenSent,
                        dubGain: getEffectiveDubGain(video)
                    }).then((res) => {
                        liveInFlightSegKeys.delete(segKey);
                        liveInFlightSpanByKey.delete(segKey);
                        syncLiveOffscreenSession(res, { preserveSegKey: (res && res.ok) ? segKey : '', reqSentAtMs: playReqStartMs });
                        if (res && res.ok && !res.silent && !res.skippedLate) {
                            seg.resolvedVoiceName = res.voiceName || playVoiceMeta.voiceName || playVoiceMeta.fallbackVoiceName || '';
                        }
                        if (res) {
                            const playFlagAll = res.skippedLate
                                ? 'SKIPPED_LATE'
                                : (res.silent
                                    ? 'SILENT'
                                    : (res.pausedDeferred
                                        ? 'PAUSED_DEFERRED'
                                        : (res.staleOrder || res.stale
                                            ? 'STALE'
                                            : (res.alreadyQueued
                                                ? 'ALREADY_QUEUED'
                                                : (res.queuedSeamless
                                                    ? 'PLAY_QUEUED'
                                                    : (res.interruptedPrev ? 'PLAY_INTERRUPT' : (res.ok ? 'PLAY' : 'FAIL')))))));
                            const playDetails = [];
                            if (!res.cached && res.debugPrompt) playDetails.push(`LIVE_PROMPT:\n${res.debugPrompt}`);
                            if (!res.cached && res.debugClientText) playDetails.push(`LIVE_CLIENT_TEXT:\n${res.debugClientText}`);
                            if (!res.cached && res.spokenText) playDetails.push(`LIVE_SPOKEN_TEXT: ${res.spokenText}`);
                            recordChronoEvent(
                                'PLAY_RES',
                                `${playFlagAll} #${(seg.segIdx || 0) + 1} [${seg.start.toFixed(3)}..${seg.end.toFixed(3)}] ipc=${Date.now() - playReqStartMs}ms cached=${Boolean(res.cached)} voice=${res.voiceName || playVoiceMeta.voiceName || 'clone'} raw=${Number(res.rawDurationSec || res.durationSec || 0).toFixed(2)}s play=${Number(res.durationSec || 0).toFixed(2)}s wsola=${Number(res.wsolaScale || 1).toFixed(2)}x off=${Number(res.offsetSec || 0).toFixed(3)}s dly=${Number(res.delaySec || 0).toFixed(3)}s${res.error ? ` ERR=${res.error}` : ''}`,
                                playDetails
                            );
                        }
                        if (res && !res.alreadyQueued && !res.pausedDeferred && !res.staleOrder && !res.stale) {
                            const playFlag = res.skippedLate ? 'SKIPPED_LATE' : (res.silent ? 'SILENT' : (res.ok ? 'PLAY' : 'FAIL'));
                            recordLiveDubEvent(`${playFlag} #${(seg.segIdx || 0) + 1} [${seg.start.toFixed(2)}..${seg.end.toFixed(2)}] tNow=${t.toFixed(2)}s voice=${res.voiceName || playVoiceMeta.voiceName || 'clone'} raw=${Number(res.rawDurationSec || res.durationSec || 0).toFixed(2)}s play=${Number(res.durationSec || 0).toFixed(2)}s wsola=${Number(res.wsolaScale || 1).toFixed(2)}x off=${Number(res.offsetSec || 0).toFixed(2)}s dly=${Number(res.delaySec || 0).toFixed(2)}s${res.error ? ` ERR=${res.error}` : ''} | betik="${String(playScript.guidedScript || seg.text || '').slice(0, 65)}"`);
                        }
                        if (res && !res.cached && !res.silent && !res.alreadyQueued && !res.pausedDeferred && !res.staleOrder && !res.stale) {
                            recordApiRequestEvents({
                                kind: 'live',
                                model: normalizeDubLiveModel(settings.dubLiveModel),
                                label: `live#${(seg.segIdx || 0) + 1}`,
                                resp: res,
                                keys: apiKeys,
                                dedupeKey: segKey
                            });
                        }
                        if (liveEpochSent === liveTranslateRunEpoch && res && (res.ok || (res.pausedDeferred && res.cachedInOffscreen))) {
                            rememberLiveKeyBounded(liveReadySegKeys, segKey, MAX_LIVE_PREFETCH_KEYS);
                            liveReadySpanByKey.set(segKey, { start: seg.start, end: seg.end });
                            liveFailedSegKeys.delete(segKey);
                            liveRetryCountMap.delete(segKey);
                            storeLiveSubtitleCuesForSegment(seg, segKey, res);
                            refreshDubProgressOverlay(video);
                        } else if (liveEpochSent === liveTranslateRunEpoch && res && !res.ok && !res.pausedDeferred && !res.staleOrder && !res.stale) {
                            liveReadySegKeys.delete(segKey);
                            liveReadySpanByKey.delete(segKey);
                            refreshDubProgressOverlay(video);
                        }
                        // Never keep liveActiveSegKey or dubClipPlaying locked when playback was deferred, aborted, silent, or rejected
                        if (playGenSent === dubPlayGen && liveEpochSent === liveTranslateRunEpoch && (!res || !res.ok || res.silent || res.skippedLate)) {
                            const retryableFailure = !res || (!res.ok && !res.pausedDeferred && !res.staleOrder && !res.stale && !res.alreadyQueued && !res.skippedLate);
                            if (retryableFailure) {
                                liveDispatchedSegKeys.delete(segKey);
                                for (let si = liveDispatchedSpans.length - 1; si >= 0; si -= 1) {
                                    if (liveDispatchedSpans[si].segKey === segKey) {
                                        liveDispatchedSpans.splice(si, 1);
                                    }
                                }
                                for (let ciIdx = 0; ciIdx < dispatchedCueList.length; ciIdx += 1) {
                                    liveDispatchedCueIndices.delete(dispatchedCueList[ciIdx]);
                                }
                            }
                            if (liveActiveSegKey === segKey) {
                                clearActiveLivePlaybackState();
                            }
                            dubClipPlaying = false;
                            setVideoDubDucking(video, false);
                        }
                    });
                }
            }
        }

        if (nowWallMs - liveLastPruneWallMs >= 2000) {
            liveLastPruneWallMs = nowWallMs;
            if (mseTimeline) {
                mseTimeline.pruneBefore(t, settings.dubPerformanceMode ? 18 : 45);
            }
            if (mdxVocalTimeline) {
                mdxVocalTimeline.pruneBefore(t, settings.dubPerformanceMode ? 12 : 30);
            }
        }
        // Keep entire video's dubbed clips cached in normal mode so seeking back from 5:00 -> 0:00
        // replays 100% from cache with zero API calls; only prune old clips when Performance Mode is enabled.
        if (settings.dubPerformanceMode) {
            const keepBehindLiveSec = 180;
            if (t > keepBehindLiveSec + 10 && (liveLastPruneSec < 0 || Math.abs(t - liveLastPruneSec) >= 5.0)) {
                liveLastPruneSec = t;
                const pruneEpoch = liveTranslateRunEpoch;
                sendDubMessage({
                    type: 'DUB_LIVE_PRUNE_CACHE',
                    minKeepSec: Math.max(0, t - keepBehindLiveSec)
                }).then((pRes) => {
                    if (pruneEpoch !== liveTranslateRunEpoch || !pRes || !Array.isArray(pRes.evictedKeys)) return;
                    for (let ekIdx = 0; ekIdx < pRes.evictedKeys.length; ekIdx += 1) {
                        const ek = pRes.evictedKeys[ekIdx];
                        liveReadySegKeys.delete(ek);
                        liveReadySpanByKey.delete(ek);
                        livePrefetchedSegKeys.delete(ek);
                        liveRetryCountMap.delete(ek);
                    }
                    refreshDubProgressOverlay(video);
                });
            }
        }
        if ((nowWallMs - liveLastPassiveLookaheadMs) >= 160) {
            liveLastPassiveLookaheadMs = nowWallMs;
            scheduleLiveTranslateLookahead(video, t);
        }
    }

    function processVoiceDubbing(video, t, adNow, profile) {
        if (settings.dubLiveTranslate) {
            processLiveTranslateDubbing(video, t, adNow);
            return;
        }
        const sameLangSkipped = shouldAutoSkipSameLang(getDubbingSourceLanguage(), getEffectivePrimaryLang(), settings.autoSkipSameLang !== false);
        if (!isVoiceDubEffectivelyEnabled() || !isSubtitlesEffectivelyVisible() || sameLangSkipped || adNow || !video || activeCues.length === 0) {
            if (lastSpokenCueIdx !== -1 || dubDuckReleaseTimer || wasDubVideoPaused || dubClipPlaying) {
                stopVoiceDubbing(video);
            }
            return;
        }
        if (video.seeking) {
            lastDubLoopWallMs = Date.now();
            return;
        }

        hookDubVideoEvents(video);
        refreshDubProgressOverlay(video, true);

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
            // Distinguish genuine user seeks from buffer stalls, background throttling, or pause-wake jitter
            const isBackwardSeek = mediaDelta < -0.18;
            const isForwardSeek = !wasDubVideoPaused && mediaDelta > 0.55 && (mediaDelta - wallDeltaSec * rate) > 0.72 && (wallDeltaSec <= 2.5 || Math.abs(mediaDelta) >= 1.2);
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
            syncMdxInstrumentalPlayback(video, dubClipPlaying);
            if (!mdxReady && !mdxPreparing) {
                prepareMdxVocalRemover(false);
            } else if (mdxReady) {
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
            const isPausedReplay = targetUnitIdx === dubAllowLateReplayCueIdx && (fullWinSec - lateOffsetSec) >= 0.35;
            if (lateOffsetSec <= maxLateSec || isPausedReplay) {
                dubAllowLateReplayCueIdx = -1;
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
                    cueOffsetSec: lateOffsetSec > 0.25 ? lateOffsetSec : 0,
                    fullWindowSec: fullWinSec,
                    replayAfterPause: isPausedReplay,
                    sentWallMs: nowWallMs,
                    playbackRate: rate,
                    keepContinuation: unit.keepContinuation,
                    playGeneration: playGenSent,
                    dubGain: getEffectiveDubGain(video),
                    voice: activeVoice,
                    speakerTempo: activeTempo,
                    performanceMode: isPerfMode
                }).then((res) => {
                    if (res && res.ok) {
                        recordStandardDubSpan(unit.start, unit.end);
                    }
                    if (playGenSent === dubPlayGen && (!res || res.skippedLate || (!res.ok && !res.pausedDeferred))) {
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
                    }).then((pfRes) => {
                        if (pfRes && pfRes.ok) {
                            recordStandardDubSpan(u.start, u.end);
                        }
                    }).catch(() => { });
                }
            }
        }
    }

    function scheduleSubtitleTick() {
        if (pausedThrottleTimer) {
            clearTimeout(pausedThrottleTimer);
            pausedThrottleTimer = null;
        }
        if (!subtitleRafPending && typeof requestAnimationFrame === 'function') {
            subtitleRafPending = true;
            requestAnimationFrame(subtitleLoop);
        }
    }

    function renderSubtitlesForTick(video, textEl, player, t, adNow, effectivePrimary, profile, subsVisibleNow, dubActiveNow, dualEnabledNow, liveDubActiveNow) {
        const useLiveOverlaySubs = Boolean(liveDubActiveNow && !usesExtensionSubsForLive());
        const hideVisualSubsForDub = Boolean(
            liveDubActiveNow
                ? (!subsVisibleNow || isDubHideSubtitlesEffectivelyEnabled())
                : (dubActiveNow && isDubHideSubtitlesEffectivelyEnabled())
        );
        if (hideVisualSubsForDub) {
            if (textEl.style.visibility !== 'hidden') hideText(textEl);
            lastDualRenderKey = '';
            lastKaraokeKey = '';
            lastPlainRenderKey = '';
        } else if (useLiveOverlaySubs) {
            renderLiveSubtitle(textEl, profile, dualEnabledNow, effectivePrimary, t, player);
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
                    const kSubKey = seg ? `K:${segIdx}:${seg.start.toFixed(2)}:${seg.end.toFixed(2)}` : 'K:NONE';
                    if (kSubKey !== lastChronoSubKey) {
                        lastChronoSubKey = kSubKey;
                        if (seg) {
                            recordChronoEvent('SUB_DISPLAY', `mode=karaoke cue=#${segIdx + 1} [${seg.start.toFixed(3)}..${seg.end.toFixed(3)}] txt="${String(seg.text || '').replace(/\s+/g, ' ').trim()}"`, null, t);
                        } else {
                            recordChronoEvent('SUB_DISPLAY', 'mode=karaoke HIDE', null, t);
                        }
                    }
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
                        const pCue = cueIdx !== -1 ? activeCues[cueIdx] : null;
                        const pSubKey = pCue ? `P:${cueIdx}:${pCue.start.toFixed(2)}:${pCue.end.toFixed(2)}` : 'P:NONE';
                        if (pSubKey !== lastChronoSubKey) {
                            lastChronoSubKey = pSubKey;
                            if (pCue) {
                                recordChronoEvent('SUB_DISPLAY', `mode=plain cue=#${cueIdx + 1} [${pCue.start.toFixed(3)}..${pCue.end.toFixed(3)}] txt="${String(pCue.text || '').replace(/\s+/g, ' ').trim()}"`, null, t);
                            } else {
                                recordChronoEvent('SUB_DISPLAY', 'mode=plain HIDE', null, t);
                            }
                        }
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

    function subtitleLoop() {
        subtitleRafPending = false;
        pausedThrottleTimer = null;
        lastRafTickMs = Date.now();
        let video = null;
        try {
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
                    cachedVideoEl.addEventListener('playing', scheduleSubtitleTick);
                    cachedVideoEl.addEventListener('seeked', () => {
                        lastPlainRenderKey = '';
                        lastDualRenderKey = '';
                        scheduleLongVideoAiSeekCheck(cachedVideoEl ? (cachedVideoEl.currentTime || 0) : 0);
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
            video = cachedVideoEl;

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
                const liveDubActiveNow = Boolean(settings.dubLiveTranslate && dubActiveNow && !adNow);

                if ((adNow || !subsVisibleNow || activeCues.length === 0) && !liveDubActiveNow) {
                    if (textEl.style.visibility !== 'hidden') hideText(textEl);
                    lastDualRenderKey = '';
                    lastKaraokeKey = '';
                    lastPlainRenderKey = '';
                    if (lastSpokenCueIdx !== -1 || Boolean(liveActiveSegKey) || dubDuckReleaseTimer || wasDubVideoPaused) {
                        stopVoiceDubbing(video);
                    }
                } else {
                    const t = video.currentTime;
                    if (activeUsingAi && activeLongVideoAiSession && activeLongVideoAiSession.isLongVideo && !adNow && !isGenerating) {
                        activeLongVideoAiSession.ensureWindowAt(t, { isSeek: false });
                    }
                    processVoiceDubbing(video, t, adNow, profile);
                    renderSubtitlesForTick(video, textEl, player, t, adNow, effectivePrimary, profile, subsVisibleNow, dubActiveNow, dualEnabledNow, liveDubActiveNow);
                }
            }
        } catch (loopErr) {
            try {
                recordLiveDubEvent(`SUB_LOOP_ERR ${(loopErr && loopErr.message) || 'err'}`);
            } catch (_ignore) { }
        } finally {
            // Throttle idle/paused/non-watch ticks, and ease active rAF frequency in Performance Mode when not rendering word-level karaoke
            const perfThrottleActive = Boolean(
                settings.dubPerformanceMode
                && !isGenerating
                && (settings.subtitleMode !== 'karaoke' || (isVoiceDubEffectivelyEnabled() && isDubHideSubtitlesEffectivelyEnabled()))
            );
            if ((!video || video.paused || !currentVideoId) && !isGenerating) {
                pausedThrottleTimer = setTimeout(() => {
                    pausedThrottleTimer = null;
                    if (!subtitleRafPending && typeof requestAnimationFrame === 'function') {
                        subtitleRafPending = true;
                        requestAnimationFrame(subtitleLoop);
                    }
                }, (!video || !currentVideoId) ? 320 : 140);
            } else if (perfThrottleActive) {
                pausedThrottleTimer = setTimeout(() => {
                    pausedThrottleTimer = null;
                    if (!subtitleRafPending && typeof requestAnimationFrame === 'function') {
                        subtitleRafPending = true;
                        requestAnimationFrame(subtitleLoop);
                    }
                }, 45);
            } else if (!subtitleRafPending && typeof requestAnimationFrame === 'function') {
                subtitleRafPending = true;
                requestAnimationFrame(subtitleLoop);
            }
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
                if (k === AI_PERSIST_CACHE_KEY || k === USAGE_STORAGE_KEY || k === 'voiceDubEnabled') continue;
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
                if (k === 'aiTranslateEnabled' || k === 'geminiApiKey') aiChanged = true;
                if (k === 'geminiModel' && Date.now() >= suppressAutoModelRestartUntil) aiChanged = true;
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
            settings.channelProfiles = normalizeChannelProfiles(settings.channelProfiles, getValidStudioVoiceSet());
            if (changedKeys.has('channelProfiles') || changedKeys.has('channelRules')) {
                activeChannelProfile = isChannelProfileCustomized(getCurrentChannelProfile()) ? getCurrentChannelProfile() : null;
            }
            if (changedKeys.has('continuationEllipsis') || changedKeys.has('wordLookupEnabled') || changedKeys.has('subtitleMode')) {
                invalidateSubtitleRenderCache(true);
            }
            settings.voiceDubEnabled = Boolean(settings.voiceDubEnabled);
            settings.dubVoice = normalizeDubVoiceId(settings.dubVoice);
            settings.dubAutoVoice = Boolean(settings.dubAutoVoice);
            settings.dubGenderMode = normalizeDubGenderMode(settings.dubGenderMode);
            settings.dubHideSubtitles = Boolean(settings.dubHideSubtitles);
            settings.dubVocalRemoval = Boolean(settings.dubVocalRemoval);
            settings.dubVocalBgDuck = normalizeDubVocalBgDuck(settings.dubVocalBgDuck);
            if (!supportsLocalTts) settings.dubVocalRemoval = false;
            if (changedKeys.has('dubVocalRemoval') && supportsLocalTts) {
                applyDubVocalRemovalToggle(settings.dubVocalRemoval, false);
            }
            if (changedKeys.has('dubVocalBgDuck') && supportsLocalTts) {
                handleDubVocalBgDuckInput(settings.dubVocalBgDuck, false);
            }
            settings.dubLiveTranslateUserSet = Boolean(settings.dubLiveTranslateUserSet);
            const keysNowOnChange = getOrderedApiKeys();
            if (
                supportsVoiceDubbing
                && (changedKeys.has('geminiApiKey') || changedKeys.has('geminiBackupKeys'))
                && keysNowOnChange.length > 0
                && !settings.dubLiveTranslateUserSet
                && !settings.dubLiveTranslate
            ) {
                settings.dubLiveTranslate = true;
                changedKeys.add('dubLiveTranslate');
                saveSettings({ dubLiveTranslate: true });
            }
            settings.dubLiveTranslate = Boolean(settings.dubLiveTranslate);
            if (!supportsLocalTts && !settings.dubLiveTranslate) {
                settings.dubLiveTranslate = true;
            }
            if (changedKeys.has('dubLiveTranslate')) {
                applyDubLiveTranslateToggle(settings.dubLiveTranslate, false);
            }
            settings.dubLiveVoiceMode = normalizeDubLiveVoiceMode(settings.dubLiveVoiceMode);
            settings.dubLiveModel = normalizeDubLiveModel(settings.dubLiveModel);
            settings.dubLiveScriptMode = normalizeDubLiveScriptMode(settings.dubLiveScriptMode);
            settings.dubLiveSpeakerCount = normalizeDubLiveSpeakerCount(settings.dubLiveSpeakerCount);
            settings.dubSensitiveSpeech = Boolean(settings.dubSensitiveSpeech);
            if (changedKeys.has('dubSensitiveSpeech')) {
                applyDubSensitiveSpeechToggle(settings.dubSensitiveSpeech, false);
            }
            if ((changedKeys.has('dubLiveVoiceMode') || changedKeys.has('dubLiveModel') || changedKeys.has('dubLiveScriptMode') || changedKeys.has('dubLiveSpeakerCount')) && settings.dubLiveTranslate && settings.voiceDubEnabled) {
                const vidEl = document.querySelector('video');
                liveWarmupBypassed = false;
                liveSeekAnchorSec = vidEl ? (vidEl.currentTime || 0) : -1;
                rebuildMergedLiveSubtitleCues();
                invalidateSubtitleRenderCache(false);
                const stopP = stopVoiceDubbing(vidEl, { abortPrefetches: true, clearCache: false });
                const restartEpoch = liveTranslateRunEpoch;
                if (settings.dubLiveVoiceMode === 'charon' || settings.dubLiveVoiceMode === 'aoede') {
                    sendDubMessage({ type: 'DUB_SPEAKER_DISPOSE' });
                }
                Promise.resolve(stopP).finally(() => {
                    if (restartEpoch !== liveTranslateRunEpoch || !settings.dubLiveTranslate || !settings.voiceDubEnabled) return;
                    const curVid = document.querySelector('video') || vidEl;
                    scheduleLiveTranslateLookahead(curVid, curVid ? curVid.currentTime : 0);
                });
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
            settings.geminiModel = normalizeGeminiModelId(settings.geminiModel);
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
            if (langChanged) {
                resetDubbingForTargetLangChange();
            }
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
                    dubVocalRemoval: Boolean(settings.dubVocalRemoval),
                    dubLiveTranslate: Boolean(settings.dubLiveTranslate),
                    dubLiveStatusText: liveTranslateStatusText,
                    dubAutoLiveVoice: autoDetectedVoiceId || settings.dubVoice,
                    aiTranslateEnabled: Boolean(settings.aiTranslateEnabled),
                    activeUsingAi,
                    hasSubs: activeCues.length > 0 || liveMergedSubtitleCues.length > 0,
                    chronoLogCount: liveChronoLog.length,
                    lineCount: (settings.dubLiveTranslate && isVoiceDubEffectivelyEnabled() && !usesExtensionSubsForLive() && liveMergedSubtitleCues.length > 0)
                        ? liveMergedSubtitleCues.length
                        : activeCues.length,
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
                const curCacheKey = `${getCurrentVideoId()}|${resolvedLang || getEffectivePrimaryLang()}|${settings.stripSoundTags !== false ? '1' : '0'}${normalizeGeminiModelId(settings.geminiModel) === HYDROGEN_GEMINI_MODEL ? '|h4' : ''}`;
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
                    speakerAssignments,
                    apiRequests: apiRequestLog.slice(-40)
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
            if (msg.type === 'SET_VOICE_DUB_ENABLED') {
                if (!supportsVoiceDubbing) return { ok: false };
                const nextVal = Boolean(msg.voiceDubEnabled);
                if (nextVal !== Boolean(settings.voiceDubEnabled)) {
                    channelRuleUserTouched.dub = true;
                    settings.voiceDubEnabled = nextVal;
                    if (nextVal) {
                        activateVoiceDubbing(true);
                    } else {
                        hideMiniControlNotice();
                        disposeDubEngine(document.querySelector('video'));
                    }
                    updateUI();
                }
                return { ok: true, voiceDubEnabled: Boolean(settings.voiceDubEnabled) };
            }
            if (msg.type === 'DUB_YIELD_TO_OTHER_TAB') {
                if (settings.voiceDubEnabled) {
                    settings.voiceDubEnabled = false;
                    hideMiniControlNotice();
                    disposeDubEngine(document.querySelector('video'), false, { skipRemoteStop: true });
                    updateUI();
                }
                return { ok: true };
            }
            if (msg.type === 'DUB_EVENT') {
                if (msg.event === 'ended' || msg.isError) {
                    recordChronoEvent('OFFSCREEN_EVT', `event=${msg.event} reason=${msg.reason || ''} cueIdx=${msg.cueIdx !== undefined ? msg.cueIdx : '-'} playGen=${msg.playGeneration !== undefined ? msg.playGeneration : '-'} status="${msg.statusText || ''}"`);
                }
                if (msg.event === 'live_preview_ended') {
                    if (!msg.voiceName || livePreviewVoiceId === msg.voiceName) {
                        livePreviewVoiceId = '';
                        livePreviewState = 'idle';
                        updateUI();
                    }
                    return { ok: true };
                }
                if (msg.event === 'live_status') {
                    const nextStatus = String(msg.statusText || '');
                    if (msg.isError && nextStatus) {
                        diagnostics.record('live-translate', nextStatus);
                    }
                    if (!liveAutoPausedForWarmup || msg.isError) {
                        liveTranslateStatusText = nextStatus;
                        if (settings.voiceDubEnabled && settings.dubLiveTranslate) {
                            dubReadyLabel = liveTranslateStatusText || 'Gemini 4 Live';
                        }
                        updateUI();
                    }
                    return { ok: true };
                }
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
            if (nextDub && needsGeminiKeyForDub()) {
                openQuickApiKeyModal({
                    onSaved: () => {
                        channelRuleUserTouched.dub = true;
                        saveSettings({ voiceDubEnabled: true });
                        activateVoiceDubbing(true);
                        updateUI();
                    }
                });
                return;
            }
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

    /**
     * Waits for the active video's real channel metadata DOM to settle (guarding against
     * stale previous-channel DOM during YouTube SPA transitions), then applies the saved
     * per-channel profile (auto-dub, speaker mode, fixed voice, AI translate, etc.).
     * @param {string} targetVid Active YouTube video ID.
     */
    function scheduleChannelProfileApply(targetVid) {
        if (!targetVid) return;
        if (channelRuleApplyTimer) {
            clearTimeout(channelRuleApplyTimer);
            channelRuleApplyTimer = null;
        }
        const retryDelays = [250, 500, 850, 1300, 2000];
        const tryApply = (attempt = 0) => {
            if (getCurrentVideoId() !== targetVid) return;
            if (channelProfileAppliedForVideoId === targetVid) return;
            const watchMetaEl = document.querySelector('ytd-watch-metadata');
            const domVid = watchMetaEl ? String(watchMetaEl.getAttribute('video-id') || '').trim() : '';
            const domMatchesVideo = !domVid || domVid === targetVid;
            const metaNow = getChannelMeta();
            if ((!domMatchesVideo || !metaNow.key) && attempt < retryDelays.length - 1) {
                channelRuleApplyTimer = setTimeout(() => {
                    channelRuleApplyTimer = null;
                    tryApply(attempt + 1);
                }, retryDelays[attempt + 1]);
                return;
            }
            if (!domMatchesVideo || !metaNow.key) return;
            channelProfileAppliedForVideoId = targetVid;
            const prof = getCurrentChannelProfile();
            if (isChannelProfileCustomized(prof)) {
                applyChannelProfileBehavior(prof);
                updateUI();
            }
        };
        channelRuleApplyTimer = setTimeout(() => {
            channelRuleApplyTimer = null;
            tryApply(0);
        }, retryDelays[0]);
    }

    function handleYouTubeNavigate() {
        const vid = getCurrentVideoId();
        if (vid !== currentVideoId || (activeCues.length > 0 && loadedVideoId && (!vid || loadedVideoId !== vid))) {
            resetSubtitlesForNewVideo(vid);
        } else if (vid && channelProfileAppliedForVideoId !== vid) {
            scheduleChannelProfileApply(vid);
        }
        createButtons();
        createOverlay();
        ensureAdStateObserver();
    }

    function handlePageHideCleanup() {
        const subTextEl = cachedTextEl || document.getElementById('fysText');
        if (subTextEl) hideText(subTextEl);
        if (statusTimer) {
            clearTimeout(statusTimer);
            statusTimer = null;
        }
        if (adStateObserver) {
            try { adStateObserver.disconnect(); } catch (_e) { }
            adStateObserver = null;
            observedAdPlayerEl = null;
        }
        settings.voiceDubEnabled = false;
        resetLiveTranslateState(true);
        resetLookaheadSpeakerState(true);
        releaseMseDecodeContexts();
        activeCues = [];
        activeSegments = [];
        dualCues = [];
        dualSegments = [];
        dualSecondaryTexts = [];
        sendDubMessage({ type: 'DUB_VIDEO_CLOSED' });
    }

    document.addEventListener('yt-navigate-start', handleYouTubeNavigateStart);
    document.addEventListener('yt-navigate-finish', handleYouTubeNavigate);
    document.addEventListener('yt-page-data-updated', handleYouTubeNavigate);
    window.addEventListener('popstate', handleYouTubeNavigate);
    window.addEventListener('pagehide', handlePageHideCleanup);

    let initDomScheduled = false;
    function initDom() {
        createButtons();
        createOverlay();
        ensureAdStateObserver();
    }

    function scheduleInitDom() {
        if (initDomScheduled) return;
        if (!getCurrentVideoId()) return;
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
        if (currentVideoId) {
            scheduleChannelProfileApply(currentVideoId);
        }
        const obs = new MutationObserver(scheduleInitDom);
        if (document.body) {
            obs.observe(document.body, { childList: true, subtree: true });
        }
        requestAnimationFrame(subtitleLoop);
    });
})();
