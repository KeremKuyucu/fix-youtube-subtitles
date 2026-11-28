(function () {
    'use strict';

    const compat = globalThis.FixYtSubCompat || {};
    const { detectBrowserLanguageCode, getLanguageMeta, getLangProfile, getBrowserUiStrings } = globalThis.FixYtSubLanguages;
    const {
        restructureJson3Subtitles,
        buildSrtFromCues,
        computeWordTimings,
        formatTwoLinesBalanced
    } = globalThis.FixYtSubSegmenter;

    const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
    const AI_PRIORITY_BATCH_SIZE = 50;
    const AI_BACKGROUND_BATCH_SIZE = 100;
    const AI_CONCURRENCY = 4;
    const AI_MAX_CACHE_ENTRIES = 15;
    const AI_PERSIST_CACHE_KEY = 'fysAiVideoCache';
    const USAGE_STORAGE_KEY = 'fysGeminiUsage';

    const STORAGE_DEFAULTS = {
        targetLang: detectBrowserLanguageCode(),
        subtitleMode: 'plain', // 'karaoke' | 'plain'
        fontSize: 24,
        stripSoundTags: true,
        aiTranslateEnabled: false,
        geminiApiKey: '',
        geminiBackupKeys: [],
        geminiModel: DEFAULT_GEMINI_MODEL,
        subtitlesVisible: true,
        posTop: null,
        posBottom: '70px'
    };

    const settings = { ...STORAGE_DEFAULTS };

    let activeCues = [];
    let activeSegments = [];
    let lastRawJson3 = null;
    let lastSourceJson3 = null;
    let lastSourceLang = '';
    let lastIsTranslated = false;
    let activeUsingAi = false;
    let aiWaitingSec = 0;
    let activeAiRunToken = 0;
    const aiTranslationCache = new Map();
    let persistentCacheLoaded = false;
    let lastSrtCache = '';
    let lastKaraokeKey = '';
    let isGenerating = false;
    let currentVideoId = '';
    let loadedLang = '';
    let lastTimedTextUrl = '';
    let lastTimedTextVideoId = '';
    let statusTimer = null;
    let isStatusLock = false;

    const hasExtStorage = typeof compat.hasStorage === 'function'
        ? compat.hasStorage()
        : (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local);
    const observedTimedTextByVideoId = new Map();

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
        const getter = typeof compat.storageGet === 'function'
            ? compat.storageGet(STORAGE_DEFAULTS)
            : new Promise((resolve) => chrome.storage.local.get(STORAGE_DEFAULTS, resolve));
        getter.then((stored) => {
            if (stored) {
                Object.assign(settings, stored);
                settings.fontSize = Math.min(56, Math.max(14, Number(settings.fontSize) || 24));
                if (!['karaoke', 'plain'].includes(settings.subtitleMode)) {
                    settings.subtitleMode = 'plain';
                }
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

    function buildCaretDownSvg() {
        return svgEl('svg', { width: '8', height: '5', viewBox: '0 0 10 6', fill: '#7c4a08' }, [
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

    function showText(elNode, content) {
        if (!elNode) return;
        const profile = getLangProfile(settings.targetLang);
        elNode.dir = profile.dir;
        elNode.textContent = content;
        elNode.style.background = 'rgba(10, 10, 10, 0.80)';
        elNode.style.visibility = 'visible';
        elNode.style.pointerEvents = 'auto';
    }

    function showTextEl(elNode) {
        if (!elNode) return;
        const profile = getLangProfile(settings.targetLang);
        elNode.dir = profile.dir;
        elNode.style.background = 'rgba(10, 10, 10, 0.80)';
        elNode.style.visibility = 'visible';
        elNode.style.pointerEvents = 'auto';
    }

    function hideText(elNode) {
        if (!elNode) return;
        elNode.style.visibility = 'hidden';
        elNode.style.pointerEvents = 'none';
        elNode.style.background = 'transparent';
        elNode.textContent = '';
    }

    function showStatusBanner(msg, autoHideMs = 0) {
        const textEl = document.getElementById('fysText');
        if (!textEl) return;
        if (statusTimer) {
            clearTimeout(statusTimer);
            statusTimer = null;
        }
        isStatusLock = true;
        textEl.style.fontSize = `${settings.fontSize}px`;
        showText(textEl, msg);
        if (autoHideMs > 0) {
            statusTimer = setTimeout(() => {
                statusTimer = null;
                isStatusLock = false;
                if (!isGenerating && activeCues.length === 0) {
                    hideText(textEl);
                }
            }, autoHideMs);
        }
    }

    function resetSubtitlesForNewVideo(newVid) {
        activeAiRunToken++;
        currentVideoId = newVid;
        activeCues = [];
        activeSegments = [];
        lastRawJson3 = null;
        lastSourceJson3 = null;
        lastSourceLang = '';
        lastIsTranslated = false;
        activeUsingAi = false;
        aiWaitingSec = 0;
        lastSrtCache = '';
        lastKaraokeKey = '';
        loadedLang = '';
        lastTimedTextUrl = '';
        lastTimedTextVideoId = '';
        isStatusLock = false;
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
                el('span', { className: 'fys-logo-badge', textContent: 'CC' }),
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

        const filterSection = el('div', { className: 'fys-section fys-toggle-stack' }, [soundTagsBtn, aiToggleBtn]);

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

        const card = el('div', { id: 'fysCard', style: { display: 'none' } }, [
            header,
            styleSection,
            sizeSection,
            filterSection,
            footer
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
        const hasSubs = activeCues.length > 0;

        const mainBtn = document.getElementById('fysMainBtn');
        if (mainBtn) {
            mainBtn.textContent = '';
            mainBtn.classList.toggle('loading', isGenerating);
            mainBtn.classList.toggle('active', !isGenerating && hasSubs && settings.subtitlesVisible);
            mainBtn.appendChild(isGenerating ? buildSpinnerIcon() : el('span', { className: 'fys-cc-dot' }));
            mainBtn.appendChild(el('span', { textContent: 'CC' }));
            mainBtn.title = isGenerating ? ui.statusFetching : ui.tipMain;
        }

        const menuBtn = document.getElementById('fysMenuBtn');
        const pillLang = document.getElementById('fysPillLang');
        if (menuBtn) menuBtn.title = ui.tipMenu;
        if (pillLang) pillLang.textContent = langMeta.short;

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
        updateUI();
    }

    function updateFontSize(nextVal) {
        const clamped = Math.min(56, Math.max(14, Math.round(nextVal)));
        saveSettings({ fontSize: clamped });
        const textEl = document.getElementById('fysText');
        if (textEl) textEl.style.fontSize = `${clamped}px`;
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
        activeCues = cues || [];
        activeSegments = segments || [];
        lastSrtCache = srt || '';
        lastKaraokeKey = '';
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
    // OVERLAY & DRAGGABLE SYSTEM (Non-blocking sides)
    //----------------------------------------
    function createOverlay() {
        if (document.getElementById('fysOverlay')) return;
        const player = document.querySelector('.html5-video-player');
        if (!player) return;

        const overlay = el('div', { id: 'fysOverlay' });
        if (settings.posTop) {
            overlay.style.top = settings.posTop;
            overlay.style.bottom = 'auto';
        } else {
            overlay.style.bottom = settings.posBottom || '70px';
            overlay.style.top = 'auto';
        }

        const textEl = el('div', { id: 'fysText' });
        textEl.style.fontSize = `${settings.fontSize}px`;
        overlay.appendChild(textEl);
        player.appendChild(overlay);

        let isDragging = false;
        let startY = 0;
        let startTop = 0;
        let startBottom = 0;
        let mode = 'bottom';

        textEl.addEventListener('mousedown', (e) => {
            if (e.button !== 0 || textEl.style.visibility === 'hidden') return;
            isDragging = true;
            startY = e.clientY;
            if (overlay.style.top !== 'auto' && overlay.style.top !== '') {
                mode = 'top';
                startTop = parseFloat(overlay.style.top) || 20;
            } else {
                mode = 'bottom';
                startBottom = parseFloat(overlay.style.bottom) || 70;
            }
            e.preventDefault();
        });

        document.addEventListener('mousemove', (e) => {
            if (!isDragging) return;
            const deltaY = e.clientY - startY;
            const playerHeight = player.clientHeight || 480;

            if (mode === 'top') {
                let newTop = Math.min(playerHeight - 80, Math.max(10, startTop + deltaY));
                if (newTop < playerHeight / 2) {
                    overlay.style.top = `${newTop}px`;
                    overlay.style.bottom = 'auto';
                    saveSettings({ posTop: `${newTop}px`, posBottom: null });
                } else {
                    mode = 'bottom';
                    const newBottom = Math.max(10, playerHeight - (newTop + overlay.offsetHeight));
                    overlay.style.bottom = `${newBottom}px`;
                    overlay.style.top = 'auto';
                    saveSettings({ posBottom: `${newBottom}px`, posTop: null });
                    startY = e.clientY;
                    startBottom = newBottom;
                }
            } else {
                let newBottom = Math.min(playerHeight - 80, Math.max(10, startBottom - deltaY));
                if (newBottom < playerHeight / 2) {
                    overlay.style.bottom = `${newBottom}px`;
                    overlay.style.top = 'auto';
                    saveSettings({ posBottom: `${newBottom}px`, posTop: null });
                } else {
                    mode = 'top';
                    const newTop = Math.max(10, playerHeight - (newBottom + overlay.offsetHeight));
                    overlay.style.top = `${newTop}px`;
                    overlay.style.bottom = 'auto';
                    saveSettings({ posTop: `${newTop}px`, posBottom: null });
                    startY = e.clientY;
                    startTop = newTop;
                }
            }
        });

        document.addEventListener('mouseup', () => {
            isDragging = false;
        });
    }

    //----------------------------------------
    // IN-MEMORY YOUTUBE TIMEDTEXT CAPTURE & TRANSLATE
    //----------------------------------------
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

    async function captureTimedTextUrl(videoId, forceCapture) {
        if (!forceCapture && lastTimedTextUrl && lastTimedTextVideoId === videoId) {
            return lastTimedTextUrl;
        }

        const ccBtn = document.querySelector('#movie_player .ytp-subtitles-button') || document.querySelector('.ytp-subtitles-button');
        if (!ccBtn) return { error: 'no_button' };
        if (ccBtn.disabled || ccBtn.getAttribute('aria-disabled') === 'true') {
            return { error: 'no_captions' };
        }

        const observedUrl = videoId ? observedTimedTextByVideoId.get(videoId) : null;
        if (!forceCapture && observedUrl) {
            lastTimedTextUrl = observedUrl;
            lastTimedTextVideoId = videoId;
            return observedUrl;
        }

        const cachedResourceUrl = getMatchingTimedTextUrl(performance.getEntriesByType('resource'), videoId) || observedUrl;
        if (videoId && forceCapture) {
            observedTimedTextByVideoId.delete(videoId);
        }
        try {
            performance.clearResourceTimings();
        } catch (e) { }

        const wasActive = ccBtn.getAttribute('aria-pressed') === 'true';
        if (wasActive) {
            ccBtn.click();
            await new Promise(r => setTimeout(r, 300));
        }
        ccBtn.click();

        let captured = null;
        for (let i = 0; i < 30; i++) {
            await new Promise(r => setTimeout(r, 100));
            if (videoId && getCurrentVideoId() !== videoId) return { error: 'navigated' };
            const match = (videoId && observedTimedTextByVideoId.get(videoId))
                || getMatchingTimedTextUrl(performance.getEntriesByType('resource'), videoId);
            if (match) {
                captured = match;
                break;
            }
        }

        if (!captured && cachedResourceUrl) {
            captured = cachedResourceUrl;
        }
        if (!captured) return { error: 'no_network' };

        recordObservedTimedTextUrl(captured);
        lastTimedTextUrl = captured;
        lastTimedTextVideoId = videoId;
        return captured;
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
        activeCues = nextCues;
        activeSegments = nextSegments;
        lastSrtCache = buildSrtFromCues(nextCues);
        lastKaraokeKey = '';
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
            activeCues = cues || [];
            activeSegments = segments || [];
            lastSrtCache = srt || '';
            lastKaraokeKey = '';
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
            showStatusBanner(`✨ ${ui.aiStatusLoaded.replace('{lang}', langMeta.short)}`, 2000);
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
            showStatusBanner(`✨ ${ui.aiStatusLoaded.replace('{lang}', langMeta.short)}`, 2000);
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
        showStatusBanner(`✨ ${ui.aiStatusLoaded.replace('{lang}', langMeta.short)}`, 2200);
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
        activeAiRunToken++;
        const ui = getBrowserUiStrings();
        const langMeta = getLanguageMeta(settings.targetLang);
        const startVideoId = getCurrentVideoId();
        currentVideoId = startVideoId;

        isGenerating = true;
        saveSettings({ subtitlesVisible: true });
        showStatusBanner(isAiModeReady() ? `✨ ${ui.aiStatusTranslating}` : `⏳ ${ui.statusFetching}`);
        updateUI();

        try {
            let timedTextResult = await captureTimedTextUrl(startVideoId, forceReload && !lastTimedTextUrl);
            if (typeof timedTextResult !== 'string') {
                const errKey = timedTextResult && timedTextResult.error;
                if (errKey === 'navigated') return;
                const msg = errKey === 'no_button'
                    ? ui.statusNoButton
                    : (errKey === 'no_captions' ? ui.statusNoCaptions : ui.statusNoNetwork);
                showStatusBanner(`❌ ${msg}`, 4500);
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

            activeCues = cues;
            activeSegments = segments;
            lastSrtCache = srt;
            lastKaraokeKey = '';

            turnOffNativeYouTubeCC();

            const loadedMsg = ui.statusLoaded
                .replace('{lang}', langMeta.short)
                .replace('{count}', String(cues.length));
            showStatusBanner(`✅ ${loadedMsg}`, 2500);
        } catch (err) {
            console.error('[Fix YouTube Subtitles]', err);
            showStatusBanner(`❌ ${err.message}`, 4500);
        } finally {
            isGenerating = false;
            updateUI();
        }
    }

    //----------------------------------------
    // RENDERING LOOP (KARAOKE / ADDITIVE / PLAIN)
    //----------------------------------------
    function findActiveSegment(currentTime) {
        for (let i = 0; i < activeSegments.length; i++) {
            const seg = activeSegments[i];
            if (currentTime >= seg.start && currentTime <= seg.end) return seg;
        }
        return null;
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

    function renderKaraokeDom(textEl, visibleWords, currentTime) {
        const keyParts = [];
        const frag = document.createDocumentFragment();
        for (let i = 0; i < visibleWords.length; i++) {
            const w = visibleWords[i];
            if (w.newlineBefore && i > 0) {
                frag.appendChild(document.createElement('br'));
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
        const key = keyParts.join('|');
        if (key !== lastKaraokeKey) {
            lastKaraokeKey = key;
            textEl.textContent = '';
            textEl.appendChild(frag);
        }
    }

    function subtitleLoop() {
        const vid = getCurrentVideoId();
        if (vid && vid !== currentVideoId) {
            resetSubtitlesForNewVideo(vid);
        }

        const video = document.querySelector('video');
        const textEl = document.getElementById('fysText');

        if (video && textEl && !isStatusLock && !isGenerating) {
            textEl.style.fontSize = `${settings.fontSize}px`;
            const profile = getLangProfile(settings.targetLang);

            if (!settings.subtitlesVisible || activeCues.length === 0) {
                hideText(textEl);
            } else {
                const t = video.currentTime;
                if (settings.subtitleMode === 'karaoke') {
                    textEl.style.textAlign = 'center';
                    const seg = findActiveSegment(t);
                    if (seg) {
                        const words = (seg.words && seg.words.length > 0)
                            ? seg.words
                            : computeWordTimings(seg.text, seg.start, seg.end, profile);
                        if (words.length > 0) {
                            const windowWords = getVisibleWordWindow(words, t);
                            renderKaraokeDom(textEl, windowWords, t);
                            showTextEl(textEl);
                        } else {
                            showText(textEl, seg.text);
                        }
                    } else {
                        hideText(textEl);
                        lastKaraokeKey = '';
                    }
                } else {
                    // Normal clean segmented subtitles
                    textEl.style.textAlign = 'center';
                    let currentLine = '';
                    for (let i = 0; i < activeCues.length; i++) {
                        if (t >= activeCues[i].start && t <= activeCues[i].end) {
                            currentLine = activeCues[i].text;
                            break;
                        }
                    }
                    if (currentLine) showText(textEl, currentLine);
                    else hideText(textEl);
                    lastKaraokeKey = '';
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
            for (const [k, ch] of Object.entries(changes)) {
                if (k === AI_PERSIST_CACHE_KEY || k === USAGE_STORAGE_KEY) continue;
                const prevVal = settings[k];
                settings[k] = ch.newValue;
                if (ch.newValue === prevVal) continue;
                if (k === 'targetLang') langChanged = true;
                if (k === 'stripSoundTags') filterChanged = true;
                if (k === 'aiTranslateEnabled' || k === 'geminiApiKey' || k === 'geminiModel') aiChanged = true;
            }
            if (!['karaoke', 'plain'].includes(settings.subtitleMode)) {
                settings.subtitleMode = 'plain';
            }
            settings.stripSoundTags = settings.stripSoundTags !== false;
            settings.aiTranslateEnabled = Boolean(settings.aiTranslateEnabled);
            settings.geminiApiKey = String(settings.geminiApiKey || '');
            settings.geminiBackupKeys = sanitizeBackupKeys(settings.geminiBackupKeys, settings.geminiApiKey);
            settings.geminiModel = String(settings.geminiModel || DEFAULT_GEMINI_MODEL);
            const textEl = document.getElementById('fysText');
            if (textEl) textEl.style.fontSize = `${settings.fontSize}px`;
            lastKaraokeKey = '';
            if (aiChanged && !langChanged) {
                handleAiSettingChanged();
                return;
            }
            if (filterChanged && !langChanged) {
                rebuildActiveSubtitlesFromCache();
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
    }

    document.addEventListener('yt-navigate-finish', handleYouTubeNavigate);
    window.addEventListener('yt-navigate-finish', handleYouTubeNavigate);

    function initDom() {
        createButtons();
        createOverlay();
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
