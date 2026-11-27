(function () {
    'use strict';

    const { POPULAR_LANGUAGES, detectBrowserLanguageCode, getLanguageMeta, getBrowserUiStrings } = globalThis.FixYtSubLanguages;

    const DEFAULTS = {
        targetLang: detectBrowserLanguageCode(),
        subtitleMode: 'karaoke',
        fontSize: 24,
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

    function render() {
        const ui = getBrowserUiStrings();
        const browserMeta = getLanguageMeta(detectBrowserLanguageCode());
        const meta = getLanguageMeta(state.targetLang);

        document.documentElement.lang = browserMeta.code;
        document.documentElement.dir = browserMeta.dir || 'ltr';
        document.getElementById('topLangChip').textContent = meta.short;
        document.getElementById('langSectionTitle').textContent = ui.nativeLangTitle;
        document.getElementById('langSectionDesc').textContent = ui.nativeLangHint;
        document.getElementById('styleSectionTitle').textContent = ui.styleTitle;
        document.getElementById('sizeSectionTitle').textContent = ui.sizeTitle;
        document.getElementById('popModeKaraoke').textContent = ui.modeKaraoke;
        document.getElementById('popModePlain').textContent = ui.modePlain;
        document.getElementById('popFontVal').textContent = `${state.fontSize}px`;
        document.getElementById('popFontReset').title = ui.resetTitle;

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
            render();
            queryActiveYouTubeTab();
        });
    });
})();
