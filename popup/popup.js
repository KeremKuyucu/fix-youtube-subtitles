(function () {
    'use strict';

    const compat = globalThis.FixYtSubCompat || {};
    const {
        POPULAR_LANGUAGES,
        detectBrowserLanguageCode,
        getLanguageMeta,
        getBrowserUiStrings,
        getPreviewData
    } = globalThis.FixYtSubLanguages;

    const MAX_BACKUP_KEYS = 5;
    const YOUTUBE_ORIGIN_PERM = { origins: ['https://www.youtube.com/*'] };
    const GEMINI_ORIGIN_PERM = { origins: ['https://generativelanguage.googleapis.com/*'] };

    const DEFAULTS = {
        targetLang: detectBrowserLanguageCode(),
        subtitleMode: 'plain',
        fontSize: 24,
        stripSoundTags: true,
        aiTranslateEnabled: false,
        geminiApiKey: '',
        geminiBackupKeys: [],
        geminiModel: 'gemini-3.5-flash-lite',
        subtitlesVisible: true
    };

    const state = { ...DEFAULTS };
    let activeTabId = null;
    let tabStatus = null;
    let hasYoutubePermission = true;
    let langDrawerOpen = false;
    let aiDrawerOpen = false;
    let aiTesting = false;
    let aiBackupTesting = false;
    let aiFeedback = { text: '', kind: '' };
    let aiBackupFeedback = { text: '', kind: '' };
    let aiUsage = null;
    let usageTimer = null;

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
                if (out.length >= MAX_BACKUP_KEYS) break;
            }
        }
        return out;
    }

    function getOrderedApiKeys() {
        const primary = String(state.geminiApiKey || '').trim();
        if (!primary) return [];
        return [primary, ...sanitizeBackupKeys(state.geminiBackupKeys, primary)];
    }

    function maskApiKey(key) {
        const k = String(key || '').trim();
        if (k.length <= 10) return `${k.slice(0, 3)}…${k.slice(-2)}`;
        return `${k.slice(0, 6)}…${k.slice(-4)}`;
    }

    function savePatch(patch) {
        Object.assign(state, patch);
        compat.storageSet(patch);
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

        const primaryLabel = document.getElementById('popAiPrimaryLabel');
        primaryLabel.hidden = !hasKey;
        primaryLabel.textContent = ui.aiPrimaryLabel;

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

        // Render backup API summary bar & progressive 1-at-a-time backup slots (ONLY visible once primary key exists)
        const backups = hasKey ? sanitizeBackupKeys(state.geminiBackupKeys, state.geminiApiKey) : [];
        const backupBar = document.getElementById('popAiBackupBar');
        const backupBarCount = document.getElementById('popAiBackupBarCount');
        const backupBarBtn = document.getElementById('popAiBackupBarBtn');
        const backupSection = document.getElementById('popAiBackupSection');
        const backupCount = document.getElementById('popAiBackupCount');
        const backupList = document.getElementById('popAiBackupList');
        const backupAddRow = document.getElementById('popAiBackupAddRow');
        const backupInput = document.getElementById('popAiBackupInput');
        const backupAddBtn = document.getElementById('popAiBackupAddBtn');
        const backupFullNote = document.getElementById('popAiBackupFullNote');
        const backupFeedbackEl = document.getElementById('popAiBackupFeedback');

        backupBar.hidden = !hasKey;
        backupSection.hidden = !hasKey;
        if (hasKey) {
            const countText = `${backups.length}/${MAX_BACKUP_KEYS}`;
            document.getElementById('popAiBackupBarTitle').textContent = ui.aiBackupTitle;
            backupBarCount.textContent = countText;
            backupBarCount.classList.toggle('has-items', backups.length > 0);
            document.getElementById('popAiBackupTipBar').textContent = ui.aiBackupTooltip;
            document.getElementById('popAiBackupBarAction').textContent = backups.length > 0 ? ui.aiBackupManageBtn : `+ ${ui.aiBackupAddBtn}`;
            backupBarBtn.classList.toggle('open', shouldShowDrawer);

            document.getElementById('popAiBackupTitle').textContent = ui.aiBackupTitle;
            backupCount.textContent = countText;
            backupCount.classList.toggle('has-items', backups.length > 0);
            document.getElementById('popAiBackupTipDrawer').textContent = ui.aiBackupTooltip;

            backupList.textContent = '';
            backupList.hidden = backups.length === 0;
            const perKeyStatuses = (aiUsage && Array.isArray(aiUsage.perKey)) ? aiUsage.perKey : [];
            backups.forEach((bKey, idx) => {
                const row = document.createElement('div');
                row.className = 'ai-backup-item';

                const left = document.createElement('span');
                left.className = 'ai-backup-item-left';

                const idxBadge = document.createElement('span');
                idxBadge.className = 'ai-backup-idx';
                idxBadge.textContent = `#${idx + 1}`;

                const maskSpan = document.createElement('span');
                maskSpan.className = 'ai-backup-mask';
                maskSpan.textContent = maskApiKey(bKey);

                left.appendChild(idxBadge);
                left.appendChild(maskSpan);

                const right = document.createElement('span');
                right.className = 'ai-backup-item-right';

                const statusInfo = perKeyStatuses[idx + 1];
                const dot = document.createElement('span');
                dot.className = `ai-backup-dot${statusInfo && statusInfo.status !== 'ready' ? ' ' + statusInfo.status : ''}`;
                right.appendChild(dot);

                const delBtn = document.createElement('button');
                delBtn.type = 'button';
                delBtn.className = 'ai-backup-del-btn';
                delBtn.textContent = '✕';
                delBtn.title = ui.aiBackupRemoveTitle;
                delBtn.setAttribute('aria-label', ui.aiBackupRemoveTitle);
                delBtn.addEventListener('click', () => {
                    const nextBackups = backups.filter((_, i) => i !== idx);
                    aiBackupFeedback = { text: '', kind: '' };
                    savePatch({ geminiBackupKeys: nextBackups });
                    fetchGeminiUsage();
                });
                right.appendChild(delBtn);

                row.appendChild(left);
                row.appendChild(right);
                backupList.appendChild(row);
            });

            const canAddMore = backups.length < MAX_BACKUP_KEYS;
            backupAddRow.hidden = !canAddMore;
            backupFullNote.hidden = canAddMore;
            backupFullNote.textContent = ui.aiBackupMaxReached;
            if (canAddMore) {
                backupInput.placeholder = ui.aiBackupPlaceholder.replace('{n}', String(backups.length + 1));
                backupAddBtn.disabled = aiBackupTesting;
                backupAddBtn.textContent = aiBackupTesting ? ui.aiBtnTesting : ui.aiBackupAddBtn;
            }

            backupFeedbackEl.hidden = !aiBackupFeedback.text;
            backupFeedbackEl.textContent = aiBackupFeedback.text || '';
            backupFeedbackEl.className = `ai-feedback ai-backup-feedback${aiBackupFeedback.kind ? ' ' + aiBackupFeedback.kind : ''}`;
        }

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

        if (!hasYoutubePermission) {
            statusChip.textContent = ui.readyChip;
            statusChip.classList.remove('loaded');
            bottomBar.style.display = 'flex';
            applyBtn.disabled = false;
            applyBtn.textContent = `🔐 ${ui.btnGrantYoutube}`;
        } else if (tabStatus && tabStatus.onWatchPage) {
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
        compat.runtimeSendMessage({ type: 'GEMINI_GET_USAGE', apiKeys: getOrderedApiKeys() }).then((resp) => {
            if (!resp || !resp.ok) return;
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
        compat.tabsQuery({ active: true, currentWindow: true }).then((tabs) => {
            const tab = tabs && tabs[0];
            if (!tab || !tab.url || !tab.url.startsWith('https://www.youtube.com/')) {
                activeTabId = null;
                tabStatus = null;
                render();
                return;
            }
            activeTabId = tab.id;
            compat.tabsSendMessage(tab.id, { type: 'GET_STATUS' }).then((resp) => {
                tabStatus = resp || null;
                render();
            });
        });
    }

    function checkYoutubePermission() {
        compat.permissionsContains(YOUTUBE_ORIGIN_PERM).then((granted) => {
            hasYoutubePermission = Boolean(granted);
            render();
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
            aiBackupFeedback = { text: '', kind: '' };
            render();
            if (aiDrawerOpen) {
                setTimeout(() => document.getElementById('popAiKeyInput').focus(), 20);
            }
        });

        document.getElementById('popAiBackupBarBtn').addEventListener('click', () => {
            aiDrawerOpen = !aiDrawerOpen;
            if (aiDrawerOpen) langDrawerOpen = false;
            aiBackupFeedback = { text: '', kind: '' };
            render();
            if (aiDrawerOpen) {
                const bInp = document.getElementById('popAiBackupInput');
                if (bInp && !document.getElementById('popAiBackupAddRow').hidden) {
                    setTimeout(() => bInp.focus(), 20);
                }
            }
        });

        document.getElementById('popAiEyeBtn').addEventListener('click', () => {
            const inp = document.getElementById('popAiKeyInput');
            inp.type = inp.type === 'password' ? 'text' : 'password';
        });

        document.getElementById('popAiBackupEyeBtn').addEventListener('click', () => {
            const inp = document.getElementById('popAiBackupInput');
            inp.type = inp.type === 'password' ? 'text' : 'password';
        });

        async function ensureGeminiHostPermission() {
            const already = await compat.permissionsContains(GEMINI_ORIGIN_PERM);
            if (already) return true;
            return Boolean(await compat.permissionsRequest(GEMINI_ORIGIN_PERM));
        }

        async function handleSaveAndTestKey() {
            const ui = getBrowserUiStrings();
            const rawKey = document.getElementById('popAiKeyInput').value.trim();
            if (!rawKey) {
                aiFeedback = { text: ui.aiKeyInvalid, kind: 'err' };
                render();
                return;
            }

            const hasHost = await ensureGeminiHostPermission();
            if (!hasHost) {
                aiFeedback = { text: `✕ ${ui.aiPermDenied}`, kind: 'err' };
                render();
                return;
            }

            aiTesting = true;
            aiFeedback = { text: ui.aiBtnTesting, kind: '' };
            render();

            const resp = await compat.runtimeSendMessage({
                type: 'GEMINI_TEST_KEY',
                apiKey: rawKey,
                model: state.geminiModel || 'gemini-3.5-flash-lite'
            });
            aiTesting = false;
            if (!resp) {
                aiFeedback = { text: ui.aiKeyNetwork, kind: 'err' };
                render();
                return;
            }
            if (resp.ok) {
                aiFeedback = { text: `✓ ${ui.aiBadgeConnected} (${resp.latencyMs}ms)`, kind: 'ok' };
                const cleanedBackups = sanitizeBackupKeys(state.geminiBackupKeys, rawKey);
                aiDrawerOpen = false;
                savePatch({ geminiApiKey: rawKey, geminiBackupKeys: cleanedBackups, aiTranslateEnabled: true });
                fetchGeminiUsage();
            } else {
                const errText = resp.code === 'invalid_key'
                    ? ui.aiKeyInvalid
                    : (resp.code === 'rate_limit' ? ui.aiKeyRateLimit : ui.aiKeyNetwork);
                aiFeedback = { text: `✕ ${errText}`, kind: 'err' };
                render();
            }
        }

        async function handleAddBackupKey() {
            const ui = getBrowserUiStrings();
            const existingBackups = sanitizeBackupKeys(state.geminiBackupKeys, state.geminiApiKey);
            if (existingBackups.length >= MAX_BACKUP_KEYS) return;

            const inp = document.getElementById('popAiBackupInput');
            const rawKey = inp.value.trim();
            if (!rawKey) {
                aiBackupFeedback = { text: ui.aiKeyInvalid, kind: 'err' };
                render();
                return;
            }
            if (rawKey === String(state.geminiApiKey || '').trim() || existingBackups.includes(rawKey)) {
                aiBackupFeedback = { text: `✕ ${ui.aiBackupDuplicate}`, kind: 'err' };
                render();
                return;
            }

            const hasHost = await ensureGeminiHostPermission();
            if (!hasHost) {
                aiBackupFeedback = { text: `✕ ${ui.aiPermDenied}`, kind: 'err' };
                render();
                return;
            }

            aiBackupTesting = true;
            aiBackupFeedback = { text: ui.aiBtnTesting, kind: '' };
            render();

            const resp = await compat.runtimeSendMessage({
                type: 'GEMINI_TEST_KEY',
                apiKey: rawKey,
                model: state.geminiModel || 'gemini-3.5-flash-lite'
            });
            aiBackupTesting = false;
            if (!resp) {
                aiBackupFeedback = { text: `✕ ${ui.aiKeyNetwork}`, kind: 'err' };
                render();
                return;
            }
            if (resp.ok) {
                const nextBackups = [...existingBackups, rawKey].slice(0, MAX_BACKUP_KEYS);
                inp.value = '';
                aiBackupFeedback = {
                    text: `✓ ${ui.aiBackupAdded.replace('{n}', String(nextBackups.length))} (${resp.latencyMs}ms)`,
                    kind: 'ok'
                };
                savePatch({ geminiBackupKeys: nextBackups });
                fetchGeminiUsage();
            } else {
                const errText = resp.code === 'invalid_key'
                    ? ui.aiKeyInvalid
                    : (resp.code === 'rate_limit' ? ui.aiKeyRateLimit : ui.aiKeyNetwork);
                aiBackupFeedback = { text: `✕ ${errText}`, kind: 'err' };
                render();
            }
        }

        document.getElementById('popAiSaveBtn').addEventListener('click', handleSaveAndTestKey);
        document.getElementById('popAiKeyInput').addEventListener('keydown', (e) => {
            if (e.key === 'Enter') handleSaveAndTestKey();
        });

        document.getElementById('popAiBackupAddBtn').addEventListener('click', handleAddBackupKey);
        document.getElementById('popAiBackupInput').addEventListener('keydown', (e) => {
            if (e.key === 'Enter') handleAddBackupKey();
        });

        document.getElementById('popAiClearBtn').addEventListener('click', () => {
            aiDrawerOpen = false;
            aiFeedback = { text: '', kind: '' };
            aiBackupFeedback = { text: '', kind: '' };
            document.getElementById('popAiKeyInput').value = '';
            document.getElementById('popAiBackupInput').value = '';
            savePatch({ geminiApiKey: '', geminiBackupKeys: [], aiTranslateEnabled: false });
            fetchGeminiUsage();
        });

        document.getElementById('popApplyBtn').addEventListener('click', async () => {
            if (!hasYoutubePermission) {
                const granted = await compat.permissionsRequest(YOUTUBE_ORIGIN_PERM);
                hasYoutubePermission = Boolean(granted);
                render();
                if (hasYoutubePermission) queryActiveYouTubeTab();
                return;
            }
            if (!activeTabId) return;
            await compat.tabsSendMessage(activeTabId, { type: 'RUN_GENERATE' });
            window.close();
        });

        compat.storageGet(DEFAULTS).then((stored) => {
            if (stored) Object.assign(state, stored);
            if (!['karaoke', 'plain'].includes(state.subtitleMode)) state.subtitleMode = 'plain';
            state.stripSoundTags = state.stripSoundTags !== false;
            state.aiTranslateEnabled = Boolean(state.aiTranslateEnabled);
            state.geminiApiKey = String(state.geminiApiKey || '');
            state.geminiBackupKeys = sanitizeBackupKeys(state.geminiBackupKeys, state.geminiApiKey);
            render();
            checkYoutubePermission();
            queryActiveYouTubeTab();
            fetchGeminiUsage();
        });

        compat.onStorageChanged((changes, area) => {
            if (area === 'local' && changes.fysGeminiUsage) {
                fetchGeminiUsage();
            }
        });
    });
})();
