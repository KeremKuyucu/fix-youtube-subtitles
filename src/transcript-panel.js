(function (root) {
    'use strict';

    const PANEL_ID = 'fysTranscriptPanel';
    const helpers = root.FixYtSubHelpers || {};

    let panelEl = null;
    let listEl = null;
    let searchInput = null;
    let countBadgeEl = null;
    let autoScrollBtn = null;
    let openState = false;
    let autoScroll = true;
    let userHovering = false;
    let currentCues = [];
    let currentSecondary = [];
    let currentActiveIdx = -1;
    let currentFilter = '';
    let rowEls = [];
    let onSeekCallback = null;
    let onCloseCallback = null;
    let uiLabels = {};

    function createEl(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    function fmtTime(sec) {
        if (typeof helpers.formatTimestampMMSS === 'function') {
            return helpers.formatTimestampMMSS(sec);
        }
        const total = Math.max(0, Math.floor(Number(sec) || 0));
        const m = Math.floor(total / 60);
        const s = total % 60;
        return `${m}:${String(s).padStart(2, '0')}`;
    }

    /**
     * Resolves the best mount host for the transcript panel:
     * docks inside YouTube #secondary-inner / #secondary in normal watch layout,
     * or floats inside the video player in fullscreen / theater / Shorts mode.
     */
    function resolveMountTarget() {
        const isFullscreen = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
        const isShorts = typeof location !== 'undefined' && location.pathname.startsWith('/shorts/');
        if (!isFullscreen && !isShorts) {
            const secondaryInner = document.querySelector('#secondary-inner, ytd-watch-flexy #secondary');
            if (secondaryInner && secondaryInner.offsetWidth >= 260) {
                return { host: secondaryInner, floating: false };
            }
        }
        const player = document.querySelector('#movie_player, .html5-video-player');
        if (player) {
            return { host: player, floating: true };
        }
        return { host: document.body, floating: true };
    }

    function ensurePanel() {
        if (panelEl && panelEl.isConnected) return panelEl;

        const panel = createEl('section', 'fys-transcript-panel');
        panel.id = PANEL_ID;
        panel.setAttribute('aria-label', uiLabels.title || 'Transcript');
        panel.addEventListener('click', (e) => e.stopPropagation());
        panel.addEventListener('keydown', (e) => e.stopPropagation());

        const header = createEl('div', 'fys-tr-header');
        const titleRow = createEl('div', 'fys-tr-title-row');
        const titleEl = createEl('span', 'fys-tr-title', uiLabels.title || 'Transcript');
        countBadgeEl = createEl('span', 'fys-tr-count', '0');
        titleRow.append(titleEl, countBadgeEl);

        const actions = createEl('div', 'fys-tr-actions');
        autoScrollBtn = createEl('button', 'fys-tr-icon-btn is-active', uiLabels.autoScrollShort || 'Follow');
        autoScrollBtn.type = 'button';
        autoScrollBtn.title = uiLabels.autoScroll || 'Auto-scroll';
        autoScrollBtn.setAttribute('aria-label', uiLabels.autoScroll || 'Auto-scroll');
        autoScrollBtn.setAttribute('aria-pressed', 'true');
        autoScrollBtn.addEventListener('click', () => {
            autoScroll = !autoScroll;
            autoScrollBtn.classList.toggle('is-active', autoScroll);
            autoScrollBtn.setAttribute('aria-pressed', String(autoScroll));
        });

        const closeBtn = createEl('button', 'fys-tr-icon-btn', '×');
        closeBtn.type = 'button';
        closeBtn.title = uiLabels.close || 'Close';
        closeBtn.setAttribute('aria-label', uiLabels.close || 'Close');
        closeBtn.addEventListener('click', () => {
            close();
            if (typeof onCloseCallback === 'function') onCloseCallback();
        });

        actions.append(autoScrollBtn, closeBtn);
        header.append(titleRow, actions);

        const searchWrap = createEl('div', 'fys-tr-search-wrap');
        searchInput = createEl('input', 'fys-tr-search');
        searchInput.type = 'search';
        searchInput.placeholder = uiLabels.searchPlaceholder || 'Search transcript…';
        searchInput.value = currentFilter;
        searchInput.addEventListener('input', () => {
            currentFilter = searchInput.value.trim().toLowerCase();
            renderRows();
        });
        searchWrap.appendChild(searchInput);

        listEl = createEl('div', 'fys-tr-list');
        listEl.addEventListener('mouseenter', () => { userHovering = true; });
        listEl.addEventListener('mouseleave', () => { userHovering = false; });

        panel.append(header, searchWrap, listEl);
        panelEl = panel;
        mountPanel();
        return panel;
    }

    function mountPanel() {
        if (!panelEl) return;
        const { host, floating } = resolveMountTarget();
        if (!host) return;
        panelEl.classList.toggle('is-floating', floating);
        if (floating) {
            if (panelEl.parentNode !== host) host.appendChild(panelEl);
        } else {
            if (panelEl.parentNode !== host || host.firstChild !== panelEl) {
                host.insertBefore(panelEl, host.firstChild);
            }
        }
    }

    function renderRows() {
        if (!listEl) return;
        listEl.textContent = '';
        rowEls = [];

        if (!currentCues || currentCues.length === 0) {
            listEl.appendChild(createEl('div', 'fys-tr-empty', uiLabels.empty || 'No subtitles loaded yet.'));
            if (countBadgeEl) countBadgeEl.textContent = '0';
            return;
        }

        const frag = document.createDocumentFragment();
        let shown = 0;

        for (let i = 0; i < currentCues.length; i++) {
            const cue = currentCues[i];
            const primary = String(cue && cue.text ? cue.text : '').trim();
            const secondary = Array.isArray(currentSecondary) && currentSecondary[i]
                ? String(currentSecondary[i]).trim()
                : '';

            if (currentFilter) {
                const hay = `${primary} ${secondary}`.toLowerCase();
                if (!hay.includes(currentFilter)) {
                    rowEls.push(null);
                    continue;
                }
            }

            const row = createEl('button', 'fys-tr-row');
            row.type = 'button';
            if (i === currentActiveIdx) row.classList.add('is-active');

            const timeEl = createEl('span', 'fys-tr-time', fmtTime(cue.start));
            const textWrap = createEl('span', 'fys-tr-texts');
            textWrap.appendChild(createEl('span', 'fys-tr-primary', primary));
            if (secondary) {
                textWrap.appendChild(createEl('span', 'fys-tr-secondary', secondary));
            }

            row.append(timeEl, textWrap);
            row.addEventListener('click', () => {
                if (typeof onSeekCallback === 'function') {
                    onSeekCallback(Number(cue.start) || 0, i);
                }
            });

            frag.appendChild(row);
            rowEls.push(row);
            shown++;
        }

        if (shown === 0) {
            listEl.appendChild(createEl('div', 'fys-tr-empty', uiLabels.noMatch || 'No matching lines.'));
        } else {
            listEl.appendChild(frag);
        }
        if (countBadgeEl) {
            countBadgeEl.textContent = currentFilter ? `${shown}/${currentCues.length}` : String(currentCues.length);
        }
    }

    function open(opts = {}) {
        if (opts.labels) uiLabels = opts.labels;
        if (typeof opts.onSeek === 'function') onSeekCallback = opts.onSeek;
        if (typeof opts.onClose === 'function') onCloseCallback = opts.onClose;
        openState = true;
        ensurePanel();
        mountPanel();
        panelEl.style.display = 'flex';
        if (Array.isArray(opts.cues)) {
            currentCues = opts.cues;
            currentSecondary = Array.isArray(opts.secondaryTexts) ? opts.secondaryTexts : [];
        }
        renderRows();
        updateActiveIndex(currentActiveIdx, true);
    }

    function close() {
        openState = false;
        if (panelEl) {
            panelEl.style.display = 'none';
        }
    }

    function toggle(opts = {}) {
        if (openState && panelEl && panelEl.isConnected && panelEl.style.display !== 'none') {
            close();
            return false;
        }
        open(opts);
        return true;
    }

    function isOpen() {
        return Boolean(openState && panelEl && panelEl.isConnected && panelEl.style.display !== 'none');
    }

    function setCues(cues, secondaryTexts = []) {
        currentCues = Array.isArray(cues) ? cues : [];
        currentSecondary = Array.isArray(secondaryTexts) ? secondaryTexts : [];
        currentActiveIdx = -1;
        if (currentCues.length === 0) {
            currentFilter = '';
            if (searchInput) searchInput.value = '';
        }
        if (isOpen()) {
            mountPanel();
            renderRows();
        }
    }

    function updateActiveIndex(idx, forceScroll = false) {
        if (idx === currentActiveIdx && !forceScroll) return;
        const prevRow = currentActiveIdx >= 0 ? rowEls[currentActiveIdx] : null;
        if (prevRow) prevRow.classList.remove('is-active');
        currentActiveIdx = idx;
        if (!isOpen()) return;
        const nextRow = idx >= 0 ? rowEls[idx] : null;
        if (nextRow) {
            nextRow.classList.add('is-active');
            if ((autoScroll && !userHovering) || forceScroll) {
                try {
                    nextRow.scrollIntoView({ block: 'nearest', behavior: forceScroll ? 'auto' : 'smooth' });
                } catch (_e) {
                    // Ignore scrollIntoView edge errors
                }
            }
        }
    }

    function relayout() {
        if (isOpen()) {
            mountPanel();
        }
    }

    const api = {
        PANEL_ID,
        open,
        close,
        toggle,
        isOpen,
        setCues,
        updateActiveIndex,
        relayout
    };

    root.FixYtSubTranscriptPanel = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : self);
