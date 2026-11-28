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
        subtitleMode: 'karaoke',
        fontSize: 24,
        stripSoundTags: true,
        subtitlesVisible: true
    };

    const state = { ...DEFAULTS };
    let activeTabId = null;
    let tabStatus = null;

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

        document.getElementById('previewLabel').textContent = preview.label;
        document.getElementById('previewMeta').textContent = `${meta.short} · ${styleName} · ${state.fontSize}px`;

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
        document.getElementById('topLangActiveName').textContent = meta.name;
        document.getElementById('langSectionTitle').textContent = ui.nativeLangTitle;
        document.getElementById('langSectionDesc').textContent = ui.nativeLangHint;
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
            btn.addEventListener('click', () => savePatch({ targetLang: lang.code }));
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
            statusChip.textContent = tabStatus.hasSubs ? ui.activeChip : ui.readyChip;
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
        document.getElementById('popApplyBtn').addEventListener('click', () => {
            if (!activeTabId) return;
            chrome.tabs.sendMessage(activeTabId, { type: 'RUN_GENERATE' }, () => {
                void chrome.runtime.lastError;
                window.close();
            });
        });

        chrome.storage.local.get(DEFAULTS, (stored) => {
            if (stored) Object.assign(state, stored);
            if (!['karaoke', 'plain'].includes(state.subtitleMode)) state.subtitleMode = 'karaoke';
            state.stripSoundTags = state.stripSoundTags !== false;
            render();
            queryActiveYouTubeTab();
        });
    });
})();
