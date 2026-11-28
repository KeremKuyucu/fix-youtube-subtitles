(function () {
    'use strict';

    const {
        POPULAR_LANGUAGES,
        detectBrowserLanguageCode,
        getLanguageMeta,
        getBrowserUiStrings,
        getPreviewData
    } = globalThis.FixYtSubLanguages;

    const DEFAULTS = {
        targetLang: detectBrowserLanguageCode(),
        subtitleMode: 'plain',
        fontSize: 24,
        stripSoundTags: true,
        aiTranslateEnabled: false,
        geminiApiKey: '',
        geminiModel: 'gemini-3.5-flash-lite',
        subtitlesVisible: true
    };

    const state = { ...DEFAULTS };
    let activeTabId = null;
    let tabStatus = null;
    let langDrawerOpen = false;
    let aiDrawerOpen = false;
    let aiTesting = false;
    let aiFeedback = { text: '', kind: '' };
    let aiUsage = null;
    let usageTimer = null;

    function savePatch(patch) {
        Object.assign(state, patch);
        chrome.storage.local.set(patch);
        render();
    }

    /**
     * Maps overlay subtitle font size (14px..56px) proportionally into
     * the compact preview monitor (11.5px..19.5px) so size steps stay readable.
     */
    function computePreviewFontPx(fontSize) {
        const clamped = Math.min(56, Math.max(14, Number(fontSize) || 24));
        return (11 + ((clamped - 14) / 42) * 9.5).toFixed(1);
    }

    function renderPreview(ui, meta) {
        const preview = getPreviewData(state.targetLang);
        const styleName = state.subtitleMode === 'karaoke' ? ui.modeKaraoke : ui.modePlain;
        const aiReady = Boolean(state.aiTranslateEnabled && state.geminiApiKey && state.geminiApiKey.trim());

        document.getElementById('previewLabel').textContent = preview.label;
        document.getElementById('previewMeta').textContent = `${meta.short} · ${styleName} · ${state.fontSize}px${aiReady ? ' · AI' : ''}`;

        const subLine = document.getElementById('previewSubLine');
        subLine.dir = preview.dir || 'ltr';
        subLine.style.fontSize = `${computePreviewFontPx(state.fontSize)}px`;
        subLine.textContent = '';

        const isKaraoke = state.subtitleMode === 'karaoke';
        preview.words.forEach((word, index) => {
            const span = document.createElement('span');
            span.className = 'preview-word';
            if (isKaraoke) {
                if (index < preview.highlight) span.classList.add('spoken');
                else if (index === preview.highlight) span.classList.add('active');
            }
            span.textContent = word;
            subLine.appendChild(span);
            if (preview.join && index < preview.words.length - 1) {
                subLine.appendChild(document.createTextNode(preview.join));
            }
        });
    }

    function render() {
        const ui = getBrowserUiStrings();
        const browserMeta = getLanguageMeta(detectBrowserLanguageCode());
        const meta = getLanguageMeta(state.targetLang);

        document.documentElement.lang = browserMeta.code;
        document.documentElement.dir = browserMeta.dir || 'ltr';
        document.getElementById('topLangChip').textContent = meta.short;
        document.getElementById('popLangCodeBadge').textContent = meta.short;
        document.getElementById('topLangActiveName').textContent = meta.name;
        document.getElementById('langSectionTitle').textContent = ui.nativeLangTitle;
        document.getElementById('langSectionDesc').textContent = ui.nativeLangHint;
        document.getElementById('popLangChangeLabel').textContent = langDrawerOpen ? ui.langCloseBtn : ui.langChangeBtn;
        const langTrigger = document.getElementById('popLangTrigger');
        const langDrawer = document.getElementById('popLangDrawer');
        langTrigger.classList.toggle('open', langDrawerOpen);
        langTrigger.setAttribute('aria-expanded', String(langDrawerOpen));
        langDrawer.hidden = !langDrawerOpen;
        document.getElementById('styleSectionTitle').textContent = ui.styleTitle;
        document.getElementById('sizeSectionTitle').textContent = ui.sizeTitle;
        document.getElementById('popModeKaraoke').textContent = ui.modeKaraoke;
        document.getElementById('popModePlain').textContent = ui.modePlain;
        document.getElementById('popFontVal').textContent = `${state.fontSize}px`;
        document.getElementById('popFontReset').title = ui.resetTitle;

        const soundToggle = document.getElementById('popSoundTagsToggle');
        const isStripOn = state.stripSoundTags !== false;
        soundToggle.classList.toggle('active', isStripOn);
        soundToggle.setAttribute('aria-checked', String(isStripOn));
        soundToggle.title = `${ui.soundTagsTitle}: ${ui.soundTagsExample}`;
        document.getElementById('popSoundTagsLabel').textContent = ui.soundTagsTitle;
        document.getElementById('popSoundTagsExample').textContent = ui.soundTagsExample;

        // Render Gemini AI translation card & key drawer
        const hasKey = Boolean(state.geminiApiKey && state.geminiApiKey.trim());
        const isAiOn = Boolean(state.aiTranslateEnabled);
        const aiCard = document.getElementById('popAiCard');
        const aiToggle = document.getElementById('popAiToggle');
        const aiBadge = document.getElementById('popAiBadge');
        const aiEditBtn = document.getElementById('popAiEditKeyBtn');
        const aiOnboardBtn = document.getElementById('popAiOnboardBtn');
        const aiGuide = document.getElementById('popAiGuide');
        const aiDrawer = document.getElementById('popAiDrawer');
        const aiInput = document.getElementById('popAiKeyInput');
        const aiSaveBtn = document.getElementById('popAiSaveBtn');
        const aiFeedbackEl = document.getElementById('popAiFeedback');
        const aiClearBtn = document.getElementById('popAiClearBtn');
        const aiGetKeyLink = document.getElementById('popAiGetKeyLink');

        aiCard.classList.toggle('active', isAiOn && hasKey);
        aiToggle.classList.toggle('active', isAiOn && hasKey);
        aiToggle.setAttribute('aria-checked', String(isAiOn && hasKey));
        document.getElementById('popAiTitle').textContent = ui.aiTitle;
        document.getElementById('popAiOptional').textContent = ui.aiOptionalTag;

        aiBadge.className = 'ai-badge';
        if (isAiOn && hasKey) {
            aiBadge.hidden = false;
            aiBadge.textContent = ui.aiBadgeConnected;
            aiBadge.classList.add('connected');
        } else if (hasKey) {
            aiBadge.hidden = false;
            aiBadge.textContent = ui.aiHintYoutube;
        } else {
            aiBadge.hidden = true;
            aiBadge.textContent = '';
        }

        const shouldShowDrawer = aiDrawerOpen || (isAiOn && !hasKey);
        aiCard.classList.toggle('drawer-open', shouldShowDrawer);
        aiOnboardBtn.hidden = hasKey;
        aiOnboardBtn.classList.toggle('open', shouldShowDrawer);
        document.getElementById('popAiOnboardLabel').textContent = ui.aiGetFreeCta;
        document.getElementById('popAiNoCardPill').textContent = ui.aiNoCardTag;

        aiGuide.hidden = hasKey;
        document.getElementById('popAiStep1Title').textContent = ui.aiStep1Title;
        document.getElementById('popAiStep1Sub').textContent = ui.aiStep1Sub;
        document.getElementById('popAiStep2Title').textContent = ui.aiStep2Title;
        document.getElementById('popAiStep2Sub').textContent = ui.aiStep2Sub;
        document.getElementById('popAiStep3Title').textContent = ui.aiStep3Title;
        document.getElementById('popAiStep3Sub').textContent = ui.aiStep3Sub;
        document.getElementById('popAiStudioBtn').textContent = ui.aiOpenStudioBtn;

        aiDrawer.hidden = !shouldShowDrawer;
        aiEditBtn.hidden = !hasKey;
        aiEditBtn.title = ui.aiEditKeyTitle;
        aiEditBtn.classList.toggle('open', shouldShowDrawer);

        aiInput.placeholder = ui.aiKeyPlaceholder;
        if (document.activeElement !== aiInput && aiInput.value !== (state.geminiApiKey || '')) {
            aiInput.value = state.geminiApiKey || '';
        }
        aiSaveBtn.disabled = aiTesting;
        aiSaveBtn.textContent = aiTesting ? ui.aiBtnTesting : ui.aiBtnSave;
        aiClearBtn.hidden = !hasKey;
        aiClearBtn.textContent = ui.aiBtnClear;
        aiGetKeyLink.hidden = !hasKey;
        aiGetKeyLink.textContent = ui.aiBtnGetKey;

        aiFeedbackEl.textContent = aiFeedback.text || '';
        aiFeedbackEl.className = `ai-feedback${aiFeedback.kind ? ' ' + aiFeedback.kind : ''}`;
        document.getElementById('popAiMetaRow').hidden = !aiFeedback.text && !hasKey;

        // Show clean countdown strip ONLY when rate-limit cooldown or daily limit is active
        const usageStrip = document.getElementById('popAiUsageStrip');
        const usageWait = document.getElementById('popAiUsageWait');
        if (hasKey && isAiOn && aiUsage && aiUsage.resetInSec > 0) {
            usageStrip.hidden = false;
            usageWait.textContent = ui.aiUsageWait.replace('{sec}', String(aiUsage.resetInSec));
        } else if (hasKey && isAiOn && aiUsage && aiUsage.dailyExhausted) {
            usageStrip.hidden = false;
            usageWait.textContent = ui.aiUsageDailyFull;
        } else {
            usageStrip.hidden = true;
            usageWait.textContent = '';
        }

        const grid = document.getElementById('langGrid');
        grid.textContent = '';
        for (const lang of POPULAR_LANGUAGES) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `lang-btn${lang.code === state.targetLang ? ' active' : ''}`;
            btn.title = `${lang.name} (${lang.englishName})`;

            const codeSpan = document.createElement('span');
            codeSpan.className = 'lang-code';
            codeSpan.textContent = lang.short;

            const nameSpan = document.createElement('span');
            nameSpan.className = 'lang-label';
            nameSpan.textContent = lang.name;

            btn.appendChild(codeSpan);
            btn.appendChild(nameSpan);
            btn.addEventListener('click', () => {
                langDrawerOpen = false;
                savePatch({ targetLang: lang.code });
            });
            grid.appendChild(btn);
        }

        for (const btn of document.querySelectorAll('.seg-btn')) {
            btn.classList.toggle('active', btn.dataset.mode === state.subtitleMode);
        }

        renderPreview(ui, meta);

        const statusChip = document.getElementById('topStatusChip');
        const bottomBar = document.getElementById('popBottomBar');
        const applyBtn = document.getElementById('popApplyBtn');

        if (tabStatus && tabStatus.onWatchPage) {
            statusChip.textContent = tabStatus.hasSubs
                ? (tabStatus.activeUsingAi ? ui.aiActiveChip : ui.activeChip)
                : ui.readyChip;
            statusChip.classList.toggle('loaded', Boolean(tabStatus.hasSubs));
            if (tabStatus.hasSubs) {
                bottomBar.style.display = 'none';
            } else {
                bottomBar.style.display = 'flex';
                applyBtn.disabled = false;
                applyBtn.textContent = `⚡ ${ui.btnApplyTab}`;
            }
        } else {
            statusChip.textContent = ui.readyChip;
            statusChip.classList.remove('loaded');
            bottomBar.style.display = 'flex';
            applyBtn.disabled = true;
            applyBtn.textContent = ui.statusOpenYt;
        }
    }

    function fetchGeminiUsage() {
        if (!chrome.runtime || !chrome.runtime.sendMessage) return;
        chrome.runtime.sendMessage({ type: 'GEMINI_GET_USAGE' }, (resp) => {
            if (chrome.runtime.lastError || !resp || !resp.ok) return;
            aiUsage = resp.usage;
            render();
            if (aiUsage && aiUsage.resetInSec > 0 && !usageTimer) {
                usageTimer = setInterval(() => {
                    if (!aiUsage || aiUsage.resetInSec <= 0) {
                        clearInterval(usageTimer);
                        usageTimer = null;
                        fetchGeminiUsage();
                        return;
                    }
                    aiUsage.resetInSec = Math.max(0, aiUsage.resetInSec - 1);
                    if (aiUsage.resetInSec === 0) {
                        clearInterval(usageTimer);
                        usageTimer = null;
                        fetchGeminiUsage();
                    } else {
                        render();
                    }
                }, 1000);
            }
        });
    }

    function queryActiveYouTubeTab() {
        if (!chrome.tabs || !chrome.tabs.query) return;
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            const tab = tabs && tabs[0];
            if (!tab || !tab.url || !tab.url.startsWith('https://www.youtube.com/')) {
                activeTabId = null;
                tabStatus = null;
                render();
                return;
            }
            activeTabId = tab.id;
            chrome.tabs.sendMessage(tab.id, { type: 'GET_STATUS' }, (resp) => {
                if (chrome.runtime.lastError || !resp) {
                    tabStatus = null;
                } else {
                    tabStatus = resp;
                }
                render();
            });
        });
    }

    document.addEventListener('DOMContentLoaded', () => {
        document.getElementById('popLangTrigger').addEventListener('click', () => {
            langDrawerOpen = !langDrawerOpen;
            if (langDrawerOpen) aiDrawerOpen = false;
            render();
        });

        for (const btn of document.querySelectorAll('.seg-btn')) {
            btn.addEventListener('click', () => savePatch({ subtitleMode: btn.dataset.mode }));
        }
        document.getElementById('popFontMinus').addEventListener('click', () => {
            savePatch({ fontSize: Math.max(14, state.fontSize - 2) });
        });
        document.getElementById('popFontPlus').addEventListener('click', () => {
            savePatch({ fontSize: Math.min(56, state.fontSize + 2) });
        });
        document.getElementById('popFontReset').addEventListener('click', () => {
            savePatch({ fontSize: 24 });
        });
        document.getElementById('popSoundTagsToggle').addEventListener('click', () => {
            savePatch({ stripSoundTags: !(state.stripSoundTags !== false) });
        });

        document.getElementById('popAiToggle').addEventListener('click', () => {
            const hasKey = Boolean(state.geminiApiKey && state.geminiApiKey.trim());
            if (!hasKey) {
                aiDrawerOpen = !aiDrawerOpen;
                if (aiDrawerOpen) langDrawerOpen = false;
                aiFeedback = { text: '', kind: '' };
                render();
                if (aiDrawerOpen) {
                    setTimeout(() => document.getElementById('popAiKeyInput').focus(), 20);
                }
                return;
            }
            const nextOn = !state.aiTranslateEnabled;
            if (!nextOn) aiDrawerOpen = false;
            aiFeedback = { text: '', kind: '' };
            savePatch({ aiTranslateEnabled: nextOn });
        });

        document.getElementById('popAiOnboardBtn').addEventListener('click', () => {
            aiDrawerOpen = !aiDrawerOpen;
            if (aiDrawerOpen) langDrawerOpen = false;
            aiFeedback = { text: '', kind: '' };
            render();
            if (aiDrawerOpen) {
                setTimeout(() => document.getElementById('popAiKeyInput').focus(), 20);
            }
        });

        document.getElementById('popAiEditKeyBtn').addEventListener('click', () => {
            aiDrawerOpen = !aiDrawerOpen;
            if (aiDrawerOpen) langDrawerOpen = false;
            aiFeedback = { text: '', kind: '' };
            render();
            if (aiDrawerOpen) {
                setTimeout(() => document.getElementById('popAiKeyInput').focus(), 20);
            }
        });

        document.getElementById('popAiEyeBtn').addEventListener('click', () => {
            const inp = document.getElementById('popAiKeyInput');
            inp.type = inp.type === 'password' ? 'text' : 'password';
        });

        function handleSaveAndTestKey() {
            const ui = getBrowserUiStrings();
            const rawKey = document.getElementById('popAiKeyInput').value.trim();
            if (!rawKey) {
                aiFeedback = { text: ui.aiKeyInvalid, kind: 'err' };
                render();
                return;
            }
            aiTesting = true;
            aiFeedback = { text: ui.aiBtnTesting, kind: '' };
            render();

            chrome.runtime.sendMessage({
                type: 'GEMINI_TEST_KEY',
                apiKey: rawKey,
                model: state.geminiModel || 'gemini-3.5-flash-lite'
            }, (resp) => {
                aiTesting = false;
                if (chrome.runtime.lastError || !resp) {
                    aiFeedback = { text: ui.aiKeyNetwork, kind: 'err' };
                    render();
                    return;
                }
                if (resp.ok) {
                    aiFeedback = { text: `✓ ${ui.aiBadgeConnected} (${resp.latencyMs}ms)`, kind: 'ok' };
                    if (resp.usage) aiUsage = resp.usage;
                    aiDrawerOpen = false;
                    savePatch({ geminiApiKey: rawKey, aiTranslateEnabled: true });
                } else {
                    const errText = resp.code === 'invalid_key'
                        ? ui.aiKeyInvalid
                        : (resp.code === 'rate_limit' ? ui.aiKeyRateLimit : ui.aiKeyNetwork);
                    aiFeedback = { text: `✕ ${errText}`, kind: 'err' };
                    render();
                }
            });
        }

        document.getElementById('popAiSaveBtn').addEventListener('click', handleSaveAndTestKey);
        document.getElementById('popAiKeyInput').addEventListener('keydown', (e) => {
            if (e.key === 'Enter') handleSaveAndTestKey();
        });

        document.getElementById('popAiClearBtn').addEventListener('click', () => {
            aiDrawerOpen = false;
            aiFeedback = { text: '', kind: '' };
            document.getElementById('popAiKeyInput').value = '';
            savePatch({ geminiApiKey: '', aiTranslateEnabled: false });
        });

        document.getElementById('popApplyBtn').addEventListener('click', () => {
            if (!activeTabId) return;
            chrome.tabs.sendMessage(activeTabId, { type: 'RUN_GENERATE' }, () => {
                void chrome.runtime.lastError;
                window.close();
            });
        });

        chrome.storage.local.get(DEFAULTS, (stored) => {
            if (stored) Object.assign(state, stored);
            if (!['karaoke', 'plain'].includes(state.subtitleMode)) state.subtitleMode = 'plain';
            state.stripSoundTags = state.stripSoundTags !== false;
            state.aiTranslateEnabled = Boolean(state.aiTranslateEnabled);
            state.geminiApiKey = String(state.geminiApiKey || '');
            render();
            queryActiveYouTubeTab();
            fetchGeminiUsage();
        });

        if (chrome.storage && chrome.storage.onChanged) {
            chrome.storage.onChanged.addListener((changes, area) => {
                if (area === 'local' && changes.fysGeminiUsage) {
                    fetchGeminiUsage();
                }
            });
        }
    });
})();
