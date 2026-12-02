(function (root) {
    'use strict';

    const POPOVER_ID = 'fysWordPopover';
    let popoverEl = null;
    let activeVideo = null;
    let autoPausedByLookup = false;
    let lookupSeq = 0;

    function createEl(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    /**
     * Cleans punctuation around a clicked subtitle token while preserving Unicode letters.
     */
    function cleanLookupWord(raw) {
        return String(raw || '')
            .replace(/^[\s"'“”‘’([{\-–—….,!?;:]+|[\s"'“”‘’)\]}\-–—….,!?;:]+$/g, '')
            .trim();
    }

    /**
     * Closes the word lookup popover and resumes video playback if lookup paused it.
     */
    function close(resumeIfPaused = true) {
        lookupSeq++;
        if (popoverEl && popoverEl.parentNode) {
            popoverEl.parentNode.removeChild(popoverEl);
        }
        popoverEl = null;
        if (resumeIfPaused && autoPausedByLookup && activeVideo && activeVideo.paused) {
            try {
                activeVideo.play();
            } catch (_e) {
                // Ignore autoplay policy rejections
            }
        }
        autoPausedByLookup = false;
        activeVideo = null;
    }

    function isOpen() {
        return Boolean(popoverEl && popoverEl.isConnected);
    }

    /**
     * Positions the popover above (or below) the clicked word span, clamped inside the player.
     */
    function positionPopover(pop, anchorEl, container) {
        const hostRect = container.getBoundingClientRect();
        const anchorRect = anchorEl.getBoundingClientRect();
        if (anchorRect.width === 0 && anchorRect.height === 0) return;
        const popRect = pop.getBoundingClientRect();

        let left = (anchorRect.left - hostRect.left) + (anchorRect.width / 2) - (popRect.width / 2);
        left = Math.max(10, Math.min(hostRect.width - popRect.width - 10, left));

        let top = (anchorRect.top - hostRect.top) - popRect.height - 10;
        if (top < 10) {
            top = (anchorRect.bottom - hostRect.top) + 10;
        }
        top = Math.max(10, Math.min(hostRect.height - popRect.height - 10, top));

        pop.style.left = `${Math.round(left)}px`;
        pop.style.top = `${Math.round(top)}px`;
    }

    /**
     * Opens the contextual dictionary popover for a clicked subtitle word.
     *
     * @param {Object} opts
     * @param {string} opts.rawWord
     * @param {string} opts.sentence
     * @param {HTMLElement} opts.anchorEl
     * @param {HTMLElement} opts.playerEl
     * @param {HTMLVideoElement|null} opts.videoEl
     * @param {string} opts.sourceLang
     * @param {string} opts.targetLang
     * @param {Function} opts.fetchLookup - async ({ word, sentence, sourceLang, targetLang }) => { ok, translation, definition, partOfSpeech, source, error }
     * @param {Object} [opts.labels]
     */
    async function open(opts) {
        const word = cleanLookupWord(opts && opts.rawWord);
        if (!word || !opts.anchorEl || !opts.playerEl) return;

        close(false);
        const mySeq = ++lookupSeq;

        activeVideo = opts.videoEl || null;
        if (activeVideo && !activeVideo.paused) {
            try {
                activeVideo.pause();
                autoPausedByLookup = true;
            } catch (_e) {
                autoPausedByLookup = false;
            }
        }

        const labels = opts.labels || {};
        const pop = createEl('div', 'fys-word-popover');
        pop.id = POPOVER_ID;
        pop.setAttribute('role', 'dialog');
        pop.setAttribute('aria-label', word);
        pop.addEventListener('click', (e) => e.stopPropagation());
        pop.addEventListener('pointerdown', (e) => e.stopPropagation());

        const header = createEl('div', 'fys-word-popover-head');
        const titleWrap = createEl('div', 'fys-word-popover-title-wrap');
        const wordEl = createEl('span', 'fys-word-popover-word', word);
        const posEl = createEl('span', 'fys-word-popover-pos', '');
        posEl.hidden = true;
        titleWrap.append(wordEl, posEl);

        const closeBtn = createEl('button', 'fys-word-popover-close', '×');
        closeBtn.type = 'button';
        closeBtn.setAttribute('aria-label', labels.close || 'Close');
        closeBtn.addEventListener('click', () => close(true));
        header.append(titleWrap, closeBtn);

        const body = createEl('div', 'fys-word-popover-body');
        const statusEl = createEl('div', 'fys-word-popover-loading', labels.loading || 'Looking up…');
        body.appendChild(statusEl);

        pop.append(header, body);
        opts.playerEl.appendChild(pop);
        popoverEl = pop;
        positionPopover(pop, opts.anchorEl, opts.playerEl);

        try {
            const res = await opts.fetchLookup({
                word,
                sentence: String(opts.sentence || '').trim().slice(0, 260),
                sourceLang: String(opts.sourceLang || 'en'),
                targetLang: String(opts.targetLang || 'tr')
            });

            if (mySeq !== lookupSeq || !pop.isConnected) return;

            body.textContent = '';
            if (!res || !res.ok) {
                body.appendChild(createEl('div', 'fys-word-popover-err', (res && res.error) || labels.notFound || 'No definition found.'));
                positionPopover(pop, opts.anchorEl, opts.playerEl);
                return;
            }

            if (res.partOfSpeech) {
                posEl.textContent = res.phonetic ? `${res.partOfSpeech} · ${res.phonetic}` : res.partOfSpeech;
                posEl.hidden = false;
            } else if (res.phonetic) {
                posEl.textContent = res.phonetic;
                posEl.hidden = false;
            }

            if (res.translation) {
                body.appendChild(createEl('div', 'fys-word-popover-trans', res.translation));
            }
            if (Array.isArray(res.equivalents) && res.equivalents.length > 0) {
                body.appendChild(createEl('div', 'fys-word-popover-eq', res.equivalents.join(' · ')));
            }
            if (res.definition && res.definition !== res.translation) {
                body.appendChild(createEl('div', 'fys-word-popover-def', res.definition));
            }
            if (res.source) {
                body.appendChild(createEl('div', 'fys-word-popover-src', res.source));
            }
            positionPopover(pop, opts.anchorEl, opts.playerEl);
        } catch (err) {
            if (mySeq !== lookupSeq || !pop.isConnected) return;
            body.textContent = '';
            body.appendChild(createEl('div', 'fys-word-popover-err', (err && err.message) || labels.notFound || 'Lookup failed.'));
            positionPopover(pop, opts.anchorEl, opts.playerEl);
        }
    }

    /**
     * Populates an element with clickable word spans while preserving line breaks.
     * Uses strictly textContent + createElement DOM APIs.
     */
    function renderClickableText(targetEl, text, fullSentence, langCode) {
        targetEl.textContent = '';
        const lines = String(text || '').split('\n');
        const frag = document.createDocumentFragment();
        lines.forEach((line, lineIdx) => {
            if (lineIdx > 0) {
                frag.appendChild(document.createElement('br'));
            }
            const tokens = line.split(/(\s+)/);
            for (const tok of tokens) {
                if (!tok) continue;
                if (/^\s+$/.test(tok)) {
                    frag.appendChild(document.createTextNode(tok));
                } else {
                    const span = document.createElement('span');
                    span.className = 'fys-word-hit';
                    span.textContent = tok;
                    span.dataset.fysWord = tok;
                    if (fullSentence) span.dataset.fysSentence = fullSentence;
                    if (langCode) span.dataset.fysLang = langCode;
                    frag.appendChild(span);
                }
            }
        });
        targetEl.appendChild(frag);
    }

    const api = {
        POPOVER_ID,
        cleanLookupWord,
        open,
        close,
        isOpen,
        renderClickableText
    };

    root.FixYtSubWordLookup = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : self);
