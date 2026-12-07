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
        getBrowserUiStrings,
        getPreviewData
    } = globalThis.FixYtSubLanguages;

    const MAX_BACKUP_KEYS = 5;
    const YOUTUBE_ORIGIN_PERM = { origins: ['https://www.youtube.com/*'] };
    const GEMINI_ORIGIN_PERM = { origins: ['https://generativelanguage.googleapis.com/*'] };
    const TEXT_COLOR_PRESETS = ['#FFFFFF', '#FFE066', '#7CE8FF', '#A3F7B5', '#FF9BB3', '#FFB36B', '#CBD5E1'];
    const BG_COLOR_PRESETS = ['transparent', '#0A0A0A', '#1E2433', '#261C15', '#132A1E', '#2E1422', '#F6F3EB'];
    const BORDER_COLOR_PRESETS = ['transparent', '#FFFFFF', '#FF3B4E', '#FFE066', '#38BDF8', '#4ADE80', '#A855F7'];
    const DUAL_SCALE_OPTIONS = [75, 85, 100];

    const DEFAULT_PRIMARY_LANG = detectBrowserLanguageCode();
    const DEFAULTS = {
        targetLang: DEFAULT_PRIMARY_LANG,
        lastManualLang: DEFAULT_PRIMARY_LANG,
        subtitleMode: 'plain',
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
        dubLiveTranslate: false,
        dubLiveTranslateUserSet: false,
        dubLiveVoiceMode: 'auto_studio',
        dubLiveModel: 'gemini-4-live',
        dubLiveScriptMode: 'guided',
        dubLiveSpeakerCount: 'multi',
        dubMaleOrder: DEFAULT_MALE_VOICE_ORDER.slice(),
        dubFemaleOrder: DEFAULT_FEMALE_VOICE_ORDER.slice(),
        dubVolume: 100,
        dubDuckLevel: 15,
        aiTranslateEnabled: false,
        geminiApiKey: '',
        geminiBackupKeys: [],
        geminiModel: 'gemini-3.5-flash-lite',
        subtitlesVisible: true
    };

    const HYDROGEN_GEMINI_MODEL = 'gemini-4-hydrogen';

    function normalizeGeminiModelId(raw) {
        const val = String(raw || '').trim();
        return val === HYDROGEN_GEMINI_MODEL ? HYDROGEN_GEMINI_MODEL : 'gemini-3.5-flash-lite';
    }

    function normalizeDubLiveModelVal(_raw) {
        return 'gemini-4-live';
    }

    function normalizeDubLiveScriptModeVal(raw) {
        if (raw === 'text_only') return 'text_only';
        return 'guided';
    }

    function normalizeDubLiveSpeakerCountVal(raw) {
        return raw === 'single' ? 'single' : 'multi';
    }

    const state = { ...DEFAULTS };
    let activeTabId = null;
    let tabStatus = null;
    let hasYoutubePermission = true;
    let activeTab = 'general'; // 'general' | 'dual' | 'appearance' | 'ai'
    let dubLiveStatus = '';
    let dubReadyEp = '';
    let langDrawerOpen = false;
    let aiDrawerOpen = false;
    let popFavRankMode = false;
    let popVoicesDrawerOpen = false;
    let popDubAccAiOpen = false;
    let popDubAccLocalOpen = false;
    let popDubAccGeneralOpen = false;
    let popFavFirstGender = null; // 'male' | 'female' | null
    let popFavDraftMale = [];
    let popFavDraftFemale = [];
    let colorDrawerTarget = null; // null | 'text' | 'bg' | 'dual-primary' | 'dual-secondary'
    let cpHsv = { h: 0, s: 0, v: 1 };
    let lastLiveSaveAt = 0;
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
        return normalizeHexColor(raw, DEFAULTS.subtitleBgColor);
    }

    function normalizeBorderColor(raw) {
        const s = String(raw || '').trim().toLowerCase();
        if (!s || s === 'transparent' || s === 'none') return 'transparent';
        return normalizeHexColor(raw, DEFAULTS.subtitleBorderColor);
    }

    function normalizeOpacity(raw) {
        const n = Number(raw);
        if (!Number.isFinite(n)) return DEFAULTS.subtitleBgOpacity;
        return Math.min(100, Math.max(0, Math.round(n)));
    }

    function getEffectivePrimaryCode() {
        if (!isAutoLanguageCode(state.targetLang)) {
            return resolveLanguageCode(state.targetLang, DEFAULT_PRIMARY_LANG);
        }
        if (tabStatus && tabStatus.hasSubs && tabStatus.resolvedLang) {
            return resolveLanguageCode(tabStatus.resolvedLang, DEFAULT_PRIMARY_LANG);
        }
        return DEFAULT_PRIMARY_LANG;
    }

    function normalizeDualLang(raw, primaryCode) {
        const effectivePrimary = isAutoLanguageCode(primaryCode)
            ? getEffectivePrimaryCode()
            : resolveLanguageCode(primaryCode || DEFAULT_PRIMARY_LANG, DEFAULT_PRIMARY_LANG);
        const valid = POPULAR_LANGUAGES.some((l) => l.code === raw);
        if (!valid || raw === effectivePrimary) return getDefaultSecondaryLang(effectivePrimary);
        return raw;
    }

    function normalizeDualOrder(raw) {
        return raw === 'secondary-top' ? 'secondary-top' : 'primary-top';
    }

    function normalizeDualScale(raw) {
        const n = Number(raw);
        return DUAL_SCALE_OPTIONS.includes(n) ? n : DEFAULTS.dualSecondaryScale;
    }

    function hexToRgb(hex) {
        const clean = normalizeHexColor(hex, '#FFFFFF');
        return {
            r: parseInt(clean.slice(1, 3), 16),
            g: parseInt(clean.slice(3, 5), 16),
            b: parseInt(clean.slice(5, 7), 16)
        };
    }

    function hexToRgba(hex, opacityPct) {
        if (hex === 'transparent' || opacityPct <= 0) return 'transparent';
        const { r, g, b } = hexToRgb(hex);
        const a = Math.round(Math.min(100, Math.max(0, opacityPct))) / 100;
        return `rgba(${r}, ${g}, ${b}, ${a})`;
    }

    function isLightHex(hex) {
        if (!hex || hex === 'transparent') return false;
        const { r, g, b } = hexToRgb(hex);
        return (0.299 * r + 0.587 * g + 0.114 * b) > 168;
    }

    function rgbToHsv(r, g, b) {
        const rn = r / 255;
        const gn = g / 255;
        const bn = b / 255;
        const max = Math.max(rn, gn, bn);
        const min = Math.min(rn, gn, bn);
        const d = max - min;
        let h = 0;
        if (d > 0) {
            if (max === rn) h = ((gn - bn) / d) % 6;
            else if (max === gn) h = (bn - rn) / d + 2;
            else h = (rn - gn) / d + 4;
            h = Math.round(h * 60);
            if (h < 0) h += 360;
        }
        const s = max === 0 ? 0 : d / max;
        return { h, s, v: max };
    }

    function hsvToHex(h, s, v) {
        const c = v * s;
        const hh = ((h % 360) + 360) % 360 / 60;
        const x = c * (1 - Math.abs((hh % 2) - 1));
        let r = 0, g = 0, b = 0;
        if (hh < 1) { r = c; g = x; }
        else if (hh < 2) { r = x; g = c; }
        else if (hh < 3) { g = c; b = x; }
        else if (hh < 4) { g = x; b = c; }
        else if (hh < 5) { r = x; b = c; }
        else { r = c; b = x; }
        const m = v - c;
        const toHex = (n) => Math.round((n + m) * 255).toString(16).padStart(2, '0');
        return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
    }

    function syncHsvFromTarget(target) {
        let rawHex = state.subtitleColor;
        if (target === 'bg') {
            rawHex = state.subtitleBgColor === 'transparent' ? '#0A0A0A' : state.subtitleBgColor;
        } else if (target === 'border') {
            rawHex = state.subtitleBorderColor === 'transparent' ? '#FF3B4E' : state.subtitleBorderColor;
        } else if (target === 'dual-secondary') {
            rawHex = state.dualSecondaryColor;
        }
        const { r, g, b } = hexToRgb(rawHex);
        const next = rgbToHsv(r, g, b);
        if (next.s === 0) next.h = cpHsv.h;
        cpHsv = next;
    }

    function applyCustomColorLive(forcePersist) {
        const hex = hsvToHex(cpHsv.h, cpHsv.s, cpHsv.v);
        let patch;
        if (colorDrawerTarget === 'bg') {
            patch = { subtitleBgColor: hex, subtitleBgOpacity: state.subtitleBgOpacity };
        } else if (colorDrawerTarget === 'border') {
            patch = { subtitleBorderColor: hex };
        } else if (colorDrawerTarget === 'dual-secondary') {
            patch = { dualSecondaryColor: hex };
        } else {
            patch = { subtitleColor: hex };
        }
        Object.assign(state, patch);
        const now = Date.now();
        if (forcePersist || now - lastLiveSaveAt >= 65) {
            lastLiveSaveAt = now;
            compat.storageSet(patch);
        }
        render();
    }

    function renderTextSwatchRow(container, activeHex, labelText, drawerKey, onSelect) {
        if (!container) return;
        if (container.dataset.fysInit !== '1') {
            container.textContent = '';
            for (const hex of TEXT_COLOR_PRESETS) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'color-swatch';
                btn.dataset.swatchVal = hex;
                btn.style.background = hex;
                btn.title = hex;
                btn.addEventListener('click', () => {
                    onSelect(hex);
                    if (colorDrawerTarget === drawerKey) syncHsvFromTarget(drawerKey);
                    render();
                });
                container.appendChild(btn);
            }
            container.dataset.fysInit = '1';
        }
        const btns = container.children || [];
        for (let i = 0; i < btns.length; i += 1) {
            const btn = btns[i];
            const hex = btn.dataset ? btn.dataset.swatchVal : '';
            const isActive = activeHex === hex;
            btn.classList.toggle('active', isActive);
            btn.setAttribute('aria-pressed', String(isActive));
            btn.setAttribute('aria-label', `${labelText}: ${hex}`);
        }
    }

    function renderColorSection(ui, meta, secMeta) {
        document.getElementById('popTextColorLabel').textContent = ui.textColorTitle;
        document.getElementById('popBgColorLabel').textContent = ui.bgColorTitle;

        const curText = normalizeHexColor(state.subtitleColor, DEFAULTS.subtitleColor);
        const textIsPreset = TEXT_COLOR_PRESETS.includes(curText);
        renderTextSwatchRow(
            document.getElementById('popTextSwatches'),
            curText,
            ui.textColorTitle,
            'text',
            (hex) => savePatch({ subtitleColor: hex })
        );

        const textCustomBtn = document.getElementById('popTextCustomBtn');
        const textCustomDot = document.getElementById('popTextCustomDot');
        textCustomBtn.title = ui.colorCustomTitle;
        textCustomBtn.setAttribute('aria-label', `${ui.textColorTitle} — ${ui.colorCustomTitle}`);
        textCustomBtn.setAttribute('aria-expanded', String(colorDrawerTarget === 'text'));
        textCustomBtn.classList.toggle('open', colorDrawerTarget === 'text');
        textCustomBtn.classList.toggle('active', !textIsPreset);
        textCustomDot.style.background = !textIsPreset ? curText : '#FAF8F3';

        const bgWrap = document.getElementById('popBgSwatches');
        const curBg = normalizeBgColor(state.subtitleBgColor);
        const curOp = normalizeOpacity(state.subtitleBgOpacity);
        const effectiveTransparent = curBg === 'transparent' || curOp === 0;
        const bgIsPreset = effectiveTransparent || BG_COLOR_PRESETS.includes(curBg);

        if (bgWrap && bgWrap.dataset.fysInit !== '1') {
            bgWrap.textContent = '';
            for (const val of BG_COLOR_PRESETS) {
                const btn = document.createElement('button');
                btn.type = 'button';
                const isTrans = val === 'transparent';
                btn.className = `color-swatch${isTrans ? ' is-transparent' : ''}`;
                btn.dataset.swatchVal = val;
                if (!isTrans) btn.style.background = val;
                btn.addEventListener('click', () => {
                    if (isTrans) {
                        savePatch({ subtitleBgColor: 'transparent' });
                    } else {
                        const nextOp = state.subtitleBgOpacity === 0 ? DEFAULTS.subtitleBgOpacity : state.subtitleBgOpacity;
                        savePatch({ subtitleBgColor: val, subtitleBgOpacity: nextOp });
                    }
                    if (colorDrawerTarget === 'bg') syncHsvFromTarget('bg');
                    render();
                });
                bgWrap.appendChild(btn);
            }
            bgWrap.dataset.fysInit = '1';
        }
        if (bgWrap) {
            const bgBtns = bgWrap.children || [];
            for (let i = 0; i < bgBtns.length; i += 1) {
                const btn = bgBtns[i];
                const val = btn.dataset ? btn.dataset.swatchVal : '';
                const isTrans = val === 'transparent';
                const isActive = isTrans ? effectiveTransparent : (!effectiveTransparent && curBg === val);
                btn.classList.toggle('active', isActive);
                btn.setAttribute('aria-pressed', String(isActive));
                btn.title = isTrans ? ui.colorTransparentTitle : val;
                btn.setAttribute('aria-label', `${ui.bgColorTitle}: ${isTrans ? ui.colorTransparentTitle : val}`);
            }
        }

        const bgCustomBtn = document.getElementById('popBgCustomBtn');
        const bgCustomDot = document.getElementById('popBgCustomDot');
        bgCustomBtn.title = ui.colorCustomTitle;
        bgCustomBtn.setAttribute('aria-label', `${ui.bgColorTitle} — ${ui.colorCustomTitle}`);
        bgCustomBtn.setAttribute('aria-expanded', String(colorDrawerTarget === 'bg'));
        bgCustomBtn.classList.toggle('open', colorDrawerTarget === 'bg');
        bgCustomBtn.classList.toggle('active', !bgIsPreset);
        bgCustomDot.style.background = !bgIsPreset ? curBg : '#FAF8F3';

        // Always keep inline Opacity bar & Appearance Reset updated on Appearance tab
        const shownOp = curBg === 'transparent' ? 0 : curOp;
        const opacityPreviewHex = curBg === 'transparent' ? '#0A0A0A' : curBg;
        document.getElementById('popCpOpacityLabel').textContent = ui.colorOpacityLabel;
        document.getElementById('popCpOpacityVal').textContent = `${shownOp}%`;
        document.getElementById('popCpAlphaFill').style.background = `linear-gradient(to right, rgba(0, 0, 0, 0) 0%, ${opacityPreviewHex} 100%)`;
        document.getElementById('popCpAlphaThumb').style.left = `${shownOp}%`;
        const appResetBtn = document.getElementById('popAppearanceResetBtn');
        appResetBtn.title = ui.colorResetTitle;
        appResetBtn.setAttribute('aria-label', ui.colorResetTitle);

        // Subtitle Border & Inward Glow row
        document.getElementById('popBorderColorLabel').textContent = ui.borderColorTitle;
        const borderWrap = document.getElementById('popBorderSwatches');
        const curBorder = normalizeBorderColor(state.subtitleBorderColor);
        const borderIsPreset = BORDER_COLOR_PRESETS.includes(curBorder);

        if (borderWrap && borderWrap.dataset.fysInit !== '1') {
            borderWrap.textContent = '';
            for (const val of BORDER_COLOR_PRESETS) {
                const btn = document.createElement('button');
                btn.type = 'button';
                const isOff = val === 'transparent';
                btn.className = `color-swatch${isOff ? ' is-transparent' : ''}`;
                btn.dataset.swatchVal = val;
                if (!isOff) btn.style.background = val;
                btn.addEventListener('click', () => {
                    savePatch({ subtitleBorderColor: val });
                    if (colorDrawerTarget === 'border') syncHsvFromTarget('border');
                    render();
                });
                borderWrap.appendChild(btn);
            }
            borderWrap.dataset.fysInit = '1';
        }
        if (borderWrap) {
            const bBtns = borderWrap.children || [];
            for (let i = 0; i < bBtns.length; i += 1) {
                const btn = bBtns[i];
                const val = btn.dataset ? btn.dataset.swatchVal : '';
                const isOff = val === 'transparent';
                const isActive = curBorder === val;
                btn.classList.toggle('active', isActive);
                btn.setAttribute('aria-pressed', String(isActive));
                btn.title = isOff ? ui.colorNoBorderTitle : val;
                btn.setAttribute('aria-label', `${ui.borderColorTitle}: ${isOff ? ui.colorNoBorderTitle : val}`);
            }
        }

        const borderCustomBtn = document.getElementById('popBorderCustomBtn');
        const borderCustomDot = document.getElementById('popBorderCustomDot');
        borderCustomBtn.title = ui.colorCustomTitle;
        borderCustomBtn.setAttribute('aria-label', `${ui.borderColorTitle} — ${ui.colorCustomTitle}`);
        borderCustomBtn.setAttribute('aria-expanded', String(colorDrawerTarget === 'border'));
        borderCustomBtn.classList.toggle('open', colorDrawerTarget === 'border');
        borderCustomBtn.classList.toggle('active', !borderIsPreset);
        borderCustomDot.style.background = !borderIsPreset ? curBorder : '#FAF8F3';

        const colorCard = document.getElementById('popColorCard');
        const drawer = document.getElementById('popColorDrawer');
        const isOpen = Boolean(colorDrawerTarget) && (activeTab === 'appearance' || activeTab === 'dual');
        colorCard.classList.toggle('drawer-open', isOpen && activeTab === 'appearance');
        drawer.hidden = !isOpen;
        if (!isOpen) return;

        const isBg = colorDrawerTarget === 'bg';
        let drawerTitle = ui.textColorTitle;
        if (isBg) drawerTitle = ui.bgColorTitle;
        else if (colorDrawerTarget === 'border') drawerTitle = ui.borderColorTitle;
        else if (colorDrawerTarget === 'dual-primary') drawerTitle = `${meta.short} · ${ui.dualPrimaryColorLabel}`;
        else if (colorDrawerTarget === 'dual-secondary') drawerTitle = `${secMeta.short} · ${ui.dualSecondaryColorLabel}`;
        document.getElementById('popColorDrawerTitle').textContent = drawerTitle;
        document.getElementById('popColorResetBtn').title = ui.colorResetTitle;

        const svPad = document.getElementById('popCpSvPad');
        const svCursor = document.getElementById('popCpSvCursor');
        const hueThumb = document.getElementById('popCpHueThumb');
        svPad.style.background = `hsl(${cpHsv.h}, 100%, 50%)`;
        svCursor.style.left = `${(cpHsv.s * 100).toFixed(1)}%`;
        svCursor.style.top = `${((1 - cpHsv.v) * 100).toFixed(1)}%`;
        hueThumb.style.left = `${((cpHsv.h / 360) * 100).toFixed(1)}%`;

        const currentHex = hsvToHex(cpHsv.h, cpHsv.s, cpHsv.v);
        const chipBg = isBg ? hexToRgba(curBg === 'transparent' ? currentHex : curBg, curBg === 'transparent' ? 0 : curOp) : currentHex;
        document.getElementById('popCpPreviewChip').style.setProperty('--cp-chip-bg', chipBg);

        const hexInput = document.getElementById('popCpHexInput');
        if (document.activeElement !== hexInput) {
            hexInput.value = currentHex;
        }
    }

    function renderDualSection(ui, meta, secMeta) {
        const isDualOn = Boolean(state.dualEnabled);
        const dualToggle = document.getElementById('popDualToggle');
        dualToggle.classList.toggle('active', isDualOn);
        dualToggle.setAttribute('aria-checked', String(isDualOn));
        document.getElementById('popDualTitle').textContent = ui.dualTitle;
        document.getElementById('popDualPairBadge').textContent = `${meta.short} + ${secMeta.short}`;
        document.getElementById('popDualOptionsWrap').classList.toggle('is-off', !isDualOn);

        document.getElementById('popDualLangLabel').textContent = ui.dualLangLabel;
        const langSelect = document.getElementById('popDualLangSelect');
        const effectivePrimary = getEffectivePrimaryCode();
        const isAuto = isAutoLanguageCode(state.targetLang);
        const desiredSig = `${state.targetLang}:${effectivePrimary}:${secMeta.code}`;
        if (langSelect.dataset.sig !== desiredSig) {
            langSelect.textContent = '';
            for (const lang of POPULAR_LANGUAGES) {
                if (!isAuto && lang.code === state.targetLang) continue;
                const opt = document.createElement('option');
                opt.value = lang.code;
                opt.textContent = `${lang.short} · ${lang.name}`;
                langSelect.appendChild(opt);
            }
            langSelect.dataset.sig = desiredSig;
        }
        langSelect.value = secMeta.code;

        document.getElementById('popDualOrderLabel').textContent = ui.dualOrderLabel;
        const curOrder = normalizeDualOrder(state.dualOrder);
        const btnPrimaryTop = document.getElementById('popDualOrderPrimaryTop');
        const btnSecondaryTop = document.getElementById('popDualOrderSecondaryTop');
        btnPrimaryTop.textContent = `${meta.short} ↑ · ${secMeta.short} ↓`;
        btnSecondaryTop.textContent = `${secMeta.short} ↑ · ${meta.short} ↓`;
        btnPrimaryTop.title = `${meta.name} ↑ · ${secMeta.name} ↓`;
        btnSecondaryTop.title = `${secMeta.name} ↑ · ${meta.name} ↓`;
        btnPrimaryTop.classList.toggle('active', curOrder === 'primary-top');
        btnSecondaryTop.classList.toggle('active', curOrder === 'secondary-top');
        btnPrimaryTop.setAttribute('aria-pressed', String(curOrder === 'primary-top'));
        btnSecondaryTop.setAttribute('aria-pressed', String(curOrder === 'secondary-top'));

        const curPrimaryColor = normalizeHexColor(state.subtitleColor, DEFAULTS.subtitleColor);
        const primaryIsPreset = TEXT_COLOR_PRESETS.includes(curPrimaryColor);
        document.getElementById('popDualPrimaryTag').textContent = meta.short;
        document.getElementById('popDualPrimaryColorLabel').textContent = ui.dualPrimaryColorLabel;
        renderTextSwatchRow(
            document.getElementById('popDualPrimarySwatches'),
            curPrimaryColor,
            `${meta.short} ${ui.dualPrimaryColorLabel}`,
            'dual-primary',
            (hex) => savePatch({ subtitleColor: hex })
        );
        const primaryCustomBtn = document.getElementById('popDualPrimaryCustomBtn');
        const primaryCustomDot = document.getElementById('popDualPrimaryCustomDot');
        primaryCustomBtn.title = ui.colorCustomTitle;
        primaryCustomBtn.setAttribute('aria-label', `${meta.short} ${ui.dualPrimaryColorLabel} — ${ui.colorCustomTitle}`);
        primaryCustomBtn.setAttribute('aria-expanded', String(colorDrawerTarget === 'dual-primary'));
        primaryCustomBtn.classList.toggle('open', colorDrawerTarget === 'dual-primary');
        primaryCustomBtn.classList.toggle('active', !primaryIsPreset);
        primaryCustomDot.style.background = !primaryIsPreset ? curPrimaryColor : '#FAF8F3';

        const curSecColor = normalizeHexColor(state.dualSecondaryColor, DEFAULTS.dualSecondaryColor);
        const secIsPreset = TEXT_COLOR_PRESETS.includes(curSecColor);
        document.getElementById('popDualSecondaryTag').textContent = secMeta.short;
        document.getElementById('popDualSecondaryColorLabel').textContent = ui.dualSecondaryColorLabel;
        renderTextSwatchRow(
            document.getElementById('popDualSecondarySwatches'),
            curSecColor,
            `${secMeta.short} ${ui.dualSecondaryColorLabel}`,
            'dual-secondary',
            (hex) => savePatch({ dualSecondaryColor: hex })
        );
        const secCustomBtn = document.getElementById('popDualSecondaryCustomBtn');
        const secCustomDot = document.getElementById('popDualSecondaryCustomDot');
        secCustomBtn.title = ui.colorCustomTitle;
        secCustomBtn.setAttribute('aria-label', `${secMeta.short} ${ui.dualSecondaryColorLabel} — ${ui.colorCustomTitle}`);
        secCustomBtn.setAttribute('aria-expanded', String(colorDrawerTarget === 'dual-secondary'));
        secCustomBtn.classList.toggle('open', colorDrawerTarget === 'dual-secondary');
        secCustomBtn.classList.toggle('active', !secIsPreset);
        secCustomDot.style.background = !secIsPreset ? curSecColor : '#FAF8F3';

        const curScale = normalizeDualScale(state.dualSecondaryScale);
        document.getElementById('popDualSecondarySizeLabel').textContent = ui.dualSecondarySizeLabel;
        for (const btn of document.querySelectorAll('.dual-scale-btn')) {
            btn.classList.toggle('active', Number(btn.dataset.dualScale) === curScale);
        }
        const dualResetBtn = document.getElementById('popDualResetBtn');
        const dualResetTip = ui.dualResetTitle || ui.colorResetTitle;
        dualResetBtn.title = dualResetTip;
        dualResetBtn.setAttribute('aria-label', dualResetTip);
    }

    /**
     * Maps overlay subtitle font size (14px..56px) proportionally into
     * the compact preview monitor (11.5px..19.5px) so size steps stay readable.
     */
    function computePreviewFontPx(fontSize) {
        const clamped = Math.min(56, Math.max(14, Number(fontSize) || 24));
        return Number((11 + ((clamped - 14) / 42) * 9.5).toFixed(1));
    }

    function appendPrimaryPreviewWords(targetEl, preview, isKaraoke) {
        preview.words.forEach((word, index) => {
            const span = document.createElement('span');
            span.className = 'preview-word';
            if (isKaraoke) {
                if (index < preview.highlight) span.classList.add('spoken');
                else if (index === preview.highlight) span.classList.add('active');
            }
            span.textContent = word;
            targetEl.appendChild(span);
            if (preview.join && index < preview.words.length - 1) {
                targetEl.appendChild(document.createTextNode(preview.join));
            }
        });
    }

    function renderPreview(ui, meta, secMeta) {
        const preview = getPreviewData(getEffectivePrimaryCode());
        const styleName = state.subtitleMode === 'karaoke' ? ui.modeKaraoke : ui.modePlain;
        const aiReady = Boolean(state.aiTranslateEnabled && state.geminiApiKey && state.geminiApiKey.trim());
        const isDualOn = Boolean(state.dualEnabled);

        document.getElementById('previewLabel').textContent = preview.label;
        const langPairTag = isDualOn ? `${meta.short}+${secMeta.short}` : meta.short;
        document.getElementById('previewMeta').textContent = `${langPairTag} · ${styleName} · ${state.fontSize}px${aiReady ? ' · AI' : ''}`;

        const subLine = document.getElementById('previewSubLine');
        const curTextColor = normalizeHexColor(state.subtitleColor, DEFAULTS.subtitleColor);
        const curSecColor = normalizeHexColor(state.dualSecondaryColor, DEFAULTS.dualSecondaryColor);
        const curBgColor = normalizeBgColor(state.subtitleBgColor);
        const curBgOp = normalizeOpacity(state.subtitleBgOpacity);
        const curBorderColor = normalizeBorderColor(state.subtitleBorderColor);
        const resolvedBg = hexToRgba(curBgColor, curBgOp);
        const basePreviewPx = computePreviewFontPx(state.fontSize);

        subLine.style.fontSize = `${basePreviewPx}px`;
        subLine.style.setProperty('--fys-sub-color', curTextColor);
        subLine.style.setProperty('--fys-sub-secondary-color', curSecColor);
        subLine.style.color = curTextColor;
        subLine.style.background = resolvedBg;
        if (curBorderColor !== 'transparent') {
            const { r, g, b } = hexToRgb(curBorderColor);
            subLine.style.border = `1px solid rgba(${r}, ${g}, ${b}, 0.28)`;
            subLine.style.boxShadow = `inset 0 0 8px rgba(${r}, ${g}, ${b}, 0.11)`;
        } else {
            subLine.style.border = 'none';
            subLine.style.boxShadow = 'none';
        }
        subLine.classList.toggle('fys-light-bg', curBgColor !== 'transparent' && curBgOp >= 55 && isLightHex(curBgColor));
        subLine.classList.toggle('is-dual', isDualOn);
        subLine.textContent = '';

        const isKaraoke = state.subtitleMode === 'karaoke';
        if (!isDualOn) {
            subLine.dir = preview.dir || 'ltr';
            appendPrimaryPreviewWords(subLine, preview, isKaraoke);
            return;
        }

        subLine.dir = 'ltr';
        const secPreview = getPreviewData(secMeta.code);
        const secScale = normalizeDualScale(state.dualSecondaryScale);
        const secPx = Math.max(9.5, Number((basePreviewPx * (secScale / 100)).toFixed(1)));

        const primaryRow = document.createElement('div');
        primaryRow.className = 'preview-dual-line preview-dual-primary';
        primaryRow.dir = preview.dir || 'ltr';
        primaryRow.style.color = curTextColor;
        appendPrimaryPreviewWords(primaryRow, preview, isKaraoke);

        const secondaryRow = document.createElement('div');
        secondaryRow.className = 'preview-dual-line preview-dual-secondary';
        secondaryRow.dir = secPreview.dir || 'ltr';
        secondaryRow.style.color = curSecColor;
        secondaryRow.style.fontSize = `${secPx}px`;
        secondaryRow.textContent = secPreview.words.join(secPreview.join);

        if (normalizeDualOrder(state.dualOrder) === 'secondary-top') {
            subLine.appendChild(secondaryRow);
            subLine.appendChild(primaryRow);
        } else {
            subLine.appendChild(primaryRow);
            subLine.appendChild(secondaryRow);
        }
    }

    function render() {
        const ui = getBrowserUiStrings();
        const browserMeta = getLanguageMeta(detectBrowserLanguageCode());
        const isAuto = isAutoLanguageCode(state.targetLang);
        const hasResolvedTabLang = Boolean(isAuto && tabStatus && tabStatus.hasSubs && tabStatus.resolvedLang);
        const effectivePrimary = getEffectivePrimaryCode();
        const meta = getLanguageMeta(state.targetLang);
        const displayMeta = hasResolvedTabLang ? getLanguageMeta(effectivePrimary) : meta;
        const secMeta = getLanguageMeta(normalizeDualLang(state.dualLang, effectivePrimary));

        document.documentElement.lang = browserMeta.code;
        document.documentElement.dir = browserMeta.dir || 'ltr';
        document.getElementById('popTabGeneralLabel').textContent = ui.tabGeneral;
        document.getElementById('popTabDualLabel').textContent = ui.tabDual;
        document.getElementById('popTabAppearanceLabel').textContent = ui.tabAppearance;
        document.getElementById('popTabAiLabel').textContent = ui.tabAi;
        const aiActiveNow = Boolean(!isAuto && state.aiTranslateEnabled && state.geminiApiKey && state.geminiApiKey.trim());
        document.getElementById('popTabDualDot').hidden = !state.dualEnabled;
        document.getElementById('popTabAiDot').hidden = !aiActiveNow;
        for (const tabBtn of document.querySelectorAll('.studio-tab')) {
            const isSel = tabBtn.dataset.tab === activeTab;
            tabBtn.classList.toggle('active', isSel);
            tabBtn.setAttribute('aria-selected', String(isSel));
        }
        document.getElementById('tabPanelGeneral').hidden = activeTab !== 'general';
        document.getElementById('tabPanelDual').hidden = activeTab !== 'dual';
        document.getElementById('tabPanelAppearance').hidden = activeTab !== 'appearance';
        document.getElementById('tabPanelAi').hidden = activeTab !== 'ai';
        document.getElementById('topLangChip').textContent = state.dualEnabled ? `${displayMeta.short}+${secMeta.short}` : displayMeta.short;
        document.getElementById('popLangCodeBadge').textContent = meta.short;
        document.getElementById('topLangActiveName').textContent = hasResolvedTabLang
            ? `${meta.name} · ${displayMeta.name}`
            : meta.name;
        document.getElementById('langSectionTitle').textContent = ui.nativeLangTitle;
        document.getElementById('langSectionDesc').textContent = (isAuto && ui.langAutoHint) ? ui.langAutoHint : ui.nativeLangHint;
        document.getElementById('popLangChangeLabel').textContent = langDrawerOpen ? ui.langCloseBtn : ui.langChangeBtn;
        const langTrigger = document.getElementById('popLangTrigger');
        const langDrawer = document.getElementById('popLangDrawer');
        langTrigger.classList.toggle('open', langDrawerOpen);
        langTrigger.setAttribute('aria-expanded', String(langDrawerOpen));
        langDrawer.hidden = !langDrawerOpen;
        document.getElementById('styleSectionTitle').textContent = ui.styleTitle;
        document.getElementById('sizeSectionTitle').textContent = ui.sizeTitle;
        const modeKaraokeBtn = document.getElementById('popModeKaraoke');
        const modePlainBtn = document.getElementById('popModePlain');
        modeKaraokeBtn.textContent = ui.modeKaraoke;
        modePlainBtn.textContent = ui.modePlain;
        modeKaraokeBtn.title = ui.tipModeKaraoke || ui.modeKaraoke;
        modePlainBtn.title = ui.tipModePlain || ui.modePlain;
        document.getElementById('popFontVal').textContent = `${state.fontSize}px`;
        const fontMinusBtn = document.getElementById('popFontMinus');
        const fontPlusBtn = document.getElementById('popFontPlus');
        const fontResetBtn = document.getElementById('popFontReset');
        if (fontMinusBtn) {
            fontMinusBtn.title = ui.fontMinusTip || 'Decrease font size';
            fontMinusBtn.setAttribute('aria-label', ui.fontMinusTip || 'Decrease font size');
        }
        if (fontPlusBtn) {
            fontPlusBtn.title = ui.fontPlusTip || 'Increase font size';
            fontPlusBtn.setAttribute('aria-label', ui.fontPlusTip || 'Increase font size');
        }
        fontResetBtn.title = ui.resetTitle;
        fontResetBtn.setAttribute('aria-label', ui.resetTitle);

        renderColorSection(ui, displayMeta, secMeta);
        renderDualSection(ui, displayMeta, secMeta);

        const soundToggle = document.getElementById('popSoundTagsToggle');
        const isStripOn = state.stripSoundTags !== false;
        soundToggle.classList.toggle('active', isStripOn);
        soundToggle.setAttribute('aria-checked', String(isStripOn));
        soundToggle.title = `${ui.soundTagsTitle}: ${ui.soundTagsExample}`;
        document.getElementById('popSoundTagsLabel').textContent = ui.soundTagsTitle;
        document.getElementById('popSoundTagsExample').textContent = ui.soundTagsExample;

        const ellipsisToggle = document.getElementById('popEllipsisToggle');
        if (ellipsisToggle) {
            const isEllipsisOn = Boolean(state.continuationEllipsis);
            ellipsisToggle.classList.toggle('active', isEllipsisOn);
            ellipsisToggle.setAttribute('aria-checked', String(isEllipsisOn));
            ellipsisToggle.title = `${ui.continuationEllipsisTitle}: ${ui.continuationEllipsisExample}`;
            document.getElementById('popEllipsisLabel').textContent = ui.continuationEllipsisTitle;
            document.getElementById('popEllipsisExample').textContent = ui.continuationEllipsisExample;
        }

        const wordLookupToggle = document.getElementById('popWordLookupToggle');
        if (wordLookupToggle) {
            const isLookupOn = Boolean(state.wordLookupEnabled);
            wordLookupToggle.classList.toggle('active', isLookupOn);
            wordLookupToggle.setAttribute('aria-checked', String(isLookupOn));
            wordLookupToggle.title = `${ui.wordLookupTitle}: ${ui.wordLookupHint}`;
            document.getElementById('popWordLookupLabel').textContent = ui.wordLookupTitle;
            document.getElementById('popWordLookupHint').textContent = ui.wordLookupHint;
        }

        const perfModeToggle = document.getElementById('popPerfModeToggle');
        if (perfModeToggle) {
            const isPerfOn = Boolean(state.dubPerformanceMode);
            perfModeToggle.classList.toggle('active', isPerfOn);
            perfModeToggle.setAttribute('aria-checked', String(isPerfOn));
            perfModeToggle.title = `${ui.performanceModeTitle}: ${ui.performanceModeHint}`;
            document.getElementById('popPerfModeLabel').textContent = ui.performanceModeTitle;
            document.getElementById('popPerfModeHint').textContent = ui.performanceModeHint;
        }

        function normalizeDubVolume(val) {
            const n = Number(val);
            if (!Number.isFinite(n)) return 100;
            return Math.min(200, Math.max(50, Math.round(n)));
        }

        function detectPopupDubSupport() {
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
        const supportsDubbing = detectPopupDubSupport();
        const dubSection = document.getElementById('popVoiceDubSection');
        const dubDivider = document.getElementById('popVoiceDubDivider');
        if (dubSection && dubDivider) {
            dubSection.hidden = !supportsDubbing;
            dubDivider.hidden = !supportsDubbing;
            if (supportsDubbing) {
                const dubToggle = document.getElementById('popVoiceDubToggle');
                const isDubOn = (tabStatus && tabStatus.onWatchPage && typeof tabStatus.voiceDubEnabled === 'boolean')
                    ? Boolean(tabStatus.voiceDubEnabled)
                    : Boolean(state.voiceDubEnabled);
                const voiceMeta = getDubVoiceMeta(state.dubVoice);
                state.dubVoice = voiceMeta.id;
                const curDubVol = normalizeDubVolume(state.dubVolume);
                dubToggle.classList.toggle('active', isDubOn);
                dubToggle.setAttribute('aria-checked', String(isDubOn));
                dubToggle.title = ui.dubMasterTitle || 'Sesli Dublaj';
                document.getElementById('popVoiceDubLabel').textContent = ui.dubMasterTitle || 'Sesli Dublaj';
                document.getElementById('popVoiceDubHint').textContent = isDubOn
                    ? (dubLiveStatus || ui.dubStatusReady || 'Hazır')
                    : (ui.dubStatusOff || 'Kapalı');

                const volRow = document.getElementById('popDubVolumeRow');
                const speakerCard = document.getElementById('popDubSpeakerCard');
                const autoToggle = document.getElementById('popDubAutoToggle');
                const autoLabel = document.getElementById('popDubAutoLabel');
                const voicesCard = document.getElementById('popDubVoicesCard');
                const voicesToggle = document.getElementById('popDubVoicesToggle');
                const voicesTitle = document.getElementById('popDubVoicesTitle');
                const voicesActive = document.getElementById('popDubVoicesActive');
                const voicesDrawer = document.getElementById('popDubVoicesDrawer');
                const maleLabel = document.getElementById('popDubMaleLabel');
                const femaleLabel = document.getElementById('popDubFemaleLabel');
                const volSlider = document.getElementById('popDubVolumeSlider');
                const volLabel = document.getElementById('popDubVolumeLabel');
                const volVal = document.getElementById('popDubVolumeVal');
                const isAutoVoice = Boolean(state.dubAutoVoice);
                const genderMode = normalizeDubGenderMode(state.dubGenderMode);
                state.dubGenderMode = genderMode;
                state.dubMaleOrder = normalizeDubVoiceOrder(state.dubMaleOrder, 'male');
                state.dubFemaleOrder = normalizeDubVoiceOrder(state.dubFemaleOrder, 'female');
                const fallbackAutoId = genderMode === 'female'
                    ? state.dubFemaleOrder[0]
                    : (genderMode === 'male' ? state.dubMaleOrder[0] : voiceMeta.id);
                const liveAutoId = (isAutoVoice && tabStatus && tabStatus.dubAutoLiveVoice)
                    ? normalizeDubVoiceId(tabStatus.dubAutoLiveVoice)
                    : fallbackAutoId;
                const shownVoiceMeta = isAutoVoice ? getDubVoiceMeta(liveAutoId) : voiceMeta;
                if (volRow) volRow.hidden = !isDubOn;
                if (speakerCard) speakerCard.classList.toggle('active', isAutoVoice);
                if (autoToggle) {
                    autoToggle.classList.toggle('active', isAutoVoice);
                    autoToggle.setAttribute('aria-checked', String(isAutoVoice));
                }
                if (autoLabel) autoLabel.textContent = ui.dubAutoShortTitle || 'Çoklu seslendirmen';

                const hideSubsToggle = document.getElementById('popDubHideSubsToggle');
                const duckSlider = document.getElementById('popDubDuckSlider');
                const duckLabel = document.getElementById('popDubDuckLabel');
                const duckVal = document.getElementById('popDubDuckVal');
                const normDuck = (globalThis.FixYtSubHelpers && typeof globalThis.FixYtSubHelpers.normalizeDuckLevel === 'function')
                    ? globalThis.FixYtSubHelpers.normalizeDuckLevel(state.dubDuckLevel)
                    : Math.max(0, Math.min(50, Math.round(Number(state.dubDuckLevel) || 15)));
                if (duckLabel) duckLabel.textContent = ui.dubDuckLevelLabel || 'Background audio';
                if (duckVal) duckVal.textContent = `${normDuck}%`;
                if (duckSlider && Number(duckSlider.value) !== normDuck) duckSlider.value = String(normDuck);

                const autoSkipBtn = document.getElementById('popAutoSkipSameLangToggle');
                const autoSkipLabel = document.getElementById('popAutoSkipSameLangLabel');
                const autoSkipOn = state.autoSkipSameLang !== false;
                if (autoSkipLabel) autoSkipLabel.textContent = ui.autoSkipSameLangLabel || 'Auto-skip same language';
                if (autoSkipBtn) {
                    autoSkipBtn.classList.toggle('active', autoSkipOn);
                    autoSkipBtn.setAttribute('aria-checked', String(autoSkipOn));
                    autoSkipBtn.title = ui.autoSkipSameLangHint || '';
                }
                const clearCacheBtn = document.getElementById('popClearModelCacheBtn');
                if (clearCacheBtn) {
                    clearCacheBtn.textContent = ui.clearModelCacheBtn || 'Clear Dubbing Cache';
                    clearCacheBtn.hidden = !supportsDubbing;
                }
                const hideSubsLabel = document.getElementById('popDubHideSubsLabel');
                const isHideSubsOn = Boolean(state.dubHideSubtitles);
                if (hideSubsToggle) {
                    hideSubsToggle.classList.toggle('active', isHideSubsOn);
                    hideSubsToggle.setAttribute('aria-checked', String(isHideSubsOn));
                }
                if (hideSubsLabel) hideSubsLabel.textContent = ui.dubHideSubsTitle || 'Dublaj aktifken altyazı gizlensin';

                const vocalRemovalToggle = document.getElementById('popDubVocalRemovalToggle');
                const vocalRemovalLabel = document.getElementById('popDubVocalRemovalLabel');
                const vocalRemovalTag = document.getElementById('popDubVocalRemovalTag');
                const vocalRemovalHint = document.getElementById('popDubVocalRemovalHint');
                const isVocalRemovalOn = Boolean(state.dubVocalRemoval);
                if (vocalRemovalToggle) {
                    vocalRemovalToggle.classList.toggle('active', isVocalRemovalOn);
                    vocalRemovalToggle.setAttribute('aria-checked', String(isVocalRemovalOn));
                }
                if (vocalRemovalLabel) vocalRemovalLabel.textContent = ui.dubVocalRemovalTitle || 'AI Vokal Silme';
                if (vocalRemovalTag) vocalRemovalTag.textContent = ui.dubVocalRemovalExpTag || 'DENEYSEL';
                if (vocalRemovalHint) vocalRemovalHint.textContent = ui.dubVocalRemovalHint || 'MDX-Net · WebGPU (~50 MB)';

                const liveTransToggle = document.getElementById('popDubLiveTranslateToggle');
                const liveTransLabel = document.getElementById('popDubLiveTranslateLabel');
                const liveTransTag = document.getElementById('popDubLiveTranslateTag');
                const liveTransHint = document.getElementById('popDubLiveTranslateHint');
                const isLiveTransOn = Boolean(state.dubLiveTranslate);
                const keyPoolLen = (state.geminiApiKey ? 1 : 0) + (Array.isArray(state.geminiBackupKeys) ? state.geminiBackupKeys.length : 0);
                if (liveTransToggle) {
                    liveTransToggle.classList.toggle('active', isLiveTransOn);
                    liveTransToggle.setAttribute('aria-checked', String(isLiveTransOn));
                }
                if (liveTransLabel) liveTransLabel.textContent = ui.dubLiveTranslateTitle || 'Gemini 4 Live Çeviri';
                if (liveTransTag) liveTransTag.textContent = ui.dubLiveTranslateExpTag || 'DENEYSEL';
                if (liveTransHint) {
                    if (isLiveTransOn && keyPoolLen === 0) {
                        liveTransHint.textContent = ui.dubLiveTranslateNoKeys || 'Önce AI sekmesinden Gemini API anahtarı ekleyin';
                    } else if (isLiveTransOn && tabStatus && tabStatus.dubLiveStatusText) {
                        liveTransHint.textContent = tabStatus.dubLiveStatusText;
                    } else {
                        const baseHint = ui.dubLiveTranslateHint || 'Ses→Ses Canlı Dublaj · Çoklu Anahtar';
                        liveTransHint.textContent = keyPoolLen > 0 ? `${baseHint} (${keyPoolLen} anahtar)` : baseHint;
                    }
                }
                const liveScriptBar = document.getElementById('popDubLiveScriptBar');
                const liveScriptModeVal = normalizeDubLiveScriptModeVal(state.dubLiveScriptMode);
                if (liveScriptBar) {
                    liveScriptBar.style.display = isLiveTransOn ? 'grid' : 'none';
                }
                const liveScriptPairs = [
                    [document.getElementById('popDubLiveScriptGuided'), 'guided', ui.dubLiveScriptGuided || 'Altyazı + Duygu'],
                    [document.getElementById('popDubLiveScriptTextOnly'), 'text_only', ui.dubLiveScriptTextOnly || 'Yalnızca Metin']
                ];
                for (const [lsBtn, lsKey, lsText] of liveScriptPairs) {
                    if (!lsBtn) continue;
                    const lsActive = liveScriptModeVal === lsKey;
                    lsBtn.textContent = lsText;
                    lsBtn.classList.toggle('active', lsActive);
                    lsBtn.setAttribute('aria-pressed', String(lsActive));
                }
                const liveSpeakerBar = document.getElementById('popDubLiveSpeakerBar');
                const liveSpeakerCountVal = normalizeDubLiveSpeakerCountVal(state.dubLiveSpeakerCount);
                if (liveSpeakerBar) {
                    liveSpeakerBar.style.display = isLiveTransOn ? 'grid' : 'none';
                }
                const liveSpeakerPairs = [
                    [document.getElementById('popDubLiveSpeakerSingle'), 'single', ui.dubLiveSpeakerSingle || 'Tek Konuşmacı'],
                    [document.getElementById('popDubLiveSpeakerMulti'), 'multi', ui.dubLiveSpeakerMulti || 'Çoklu Konuşmacı']
                ];
                for (const [lspBtn, lspKey, lspText] of liveSpeakerPairs) {
                    if (!lspBtn) continue;
                    const lspActive = liveSpeakerCountVal === lspKey;
                    lspBtn.textContent = lspText;
                    lspBtn.classList.toggle('active', lspActive);
                    lspBtn.setAttribute('aria-pressed', String(lspActive));
                }
                const liveOptsWrapPop = document.getElementById('popDubLiveOptionsWrap');
                if (liveOptsWrapPop) {
                    liveOptsWrapPop.style.display = isLiveTransOn ? 'flex' : 'none';
                }
                const liveVoiceBar = document.getElementById('popDubLiveVoiceBar');
                const liveVoiceMode = (state.dubLiveVoiceMode === 'charon' || state.dubLiveVoiceMode === 'aoede')
                    ? state.dubLiveVoiceMode
                    : 'auto_studio';
                if (liveVoiceBar) {
                    liveVoiceBar.style.display = isLiveTransOn ? 'grid' : 'none';
                }
                const liveModelVal = normalizeDubLiveModelVal(state.dubLiveModel);
                const liveVoicePairs = [
                    [document.getElementById('popDubLiveVoiceAutoStudio'), 'auto_studio', ui.dubLiveVoiceAutoStudio || 'Akıllı Stüdyo'],
                    [document.getElementById('popDubLiveVoiceCharon'), 'charon', ui.dubLiveVoiceMale || 'Sabit Erkek'],
                    [document.getElementById('popDubLiveVoiceAoede'), 'aoede', ui.dubLiveVoiceFemale || 'Sabit Kadın']
                ];
                for (const [lvBtn, lvKey, lvText] of liveVoicePairs) {
                    if (!lvBtn) continue;
                    const lvActive = liveVoiceMode === lvKey;
                    lvBtn.textContent = lvText;
                    lvBtn.classList.toggle('active', lvActive);
                    lvBtn.setAttribute('aria-pressed', String(lvActive));
                }

                // Update 3 main category accordions + standalone volume header in popup
                const popAccAiCard = document.getElementById('popDubAccAiCard');
                const popAccAiBtn = document.getElementById('popDubAccAiBtn');
                const popAccAiBody = document.getElementById('popDubAccAiBody');
                const popAccAiTitle = document.getElementById('popDubAccAiTitle');
                const popAccAiDesc = document.getElementById('popDubAccAiDesc');
                const popAccAiBadge = document.getElementById('popDubAccAiBadge');
                if (popAccAiTitle) popAccAiTitle.textContent = ui.dubAccAiTitle || 'YAPAY ZEKA DUBLAJ';
                if (popAccAiDesc) popAccAiDesc.textContent = ui.dubAccAiDesc || 'Gemini ile ilgili ayarlar';
                if (popAccAiBadge) {
                    popAccAiBadge.textContent = isLiveTransOn
                        ? (liveModelVal === 'gemini-4-live' ? 'Gemini 4 Live' : 'Gemini 4 Çeviri')
                        : (ui.dubStatusOff || 'Kapalı');
                    popAccAiBadge.classList.toggle('is-active', isLiveTransOn);
                }
                if (popAccAiCard) {
                    popAccAiCard.classList.toggle('open', popDubAccAiOpen);
                    popAccAiCard.classList.toggle('has-active', isLiveTransOn);
                }
                if (popAccAiBtn) popAccAiBtn.setAttribute('aria-expanded', String(popDubAccAiOpen));
                if (popAccAiBody) popAccAiBody.hidden = !popDubAccAiOpen;

                const popAccLocalCard = document.getElementById('popDubAccLocalCard');
                const popAccLocalBtn = document.getElementById('popDubAccLocalBtn');
                const popAccLocalBody = document.getElementById('popDubAccLocalBody');
                const popAccLocalTitle = document.getElementById('popDubAccLocalTitle');
                const popAccLocalDesc = document.getElementById('popDubAccLocalDesc');
                const popAccLocalBadge = document.getElementById('popDubAccLocalBadge');
                const popLocalStandby = document.getElementById('popDubLocalStandbyHint');
                if (popAccLocalTitle) popAccLocalTitle.textContent = ui.dubAccLocalTitle || 'LOCAL DUBLAJ';
                if (popAccLocalDesc) popAccLocalDesc.textContent = ui.dubAccLocalDesc || 'Local TTS ile ilgili çalışan ayarlar';
                if (popAccLocalBadge) {
                    const gTag = genderMode === 'male' ? (ui.dubModeMaleShort || 'Erkek') : (genderMode === 'female' ? (ui.dubModeFemaleShort || 'Kadın') : (ui.dubModeAutoShort || 'Oto'));
                    popAccLocalBadge.textContent = isLiveTransOn
                        ? 'Beklemede'
                        : (isAutoVoice ? `Çoklu · ${gTag}` : shownVoiceMeta.name);
                    popAccLocalBadge.classList.toggle('is-active', !isLiveTransOn);
                }
                if (popLocalStandby) popLocalStandby.hidden = !isLiveTransOn;
                if (popAccLocalCard) {
                    popAccLocalCard.classList.toggle('open', popDubAccLocalOpen);
                    popAccLocalCard.classList.toggle('has-active', !isLiveTransOn);
                }
                if (popAccLocalBtn) popAccLocalBtn.setAttribute('aria-expanded', String(popDubAccLocalOpen));
                if (popAccLocalBody) popAccLocalBody.hidden = !popDubAccLocalOpen;

                const popAccGenCard = document.getElementById('popDubAccGenCard');
                const popAccGenBtn = document.getElementById('popDubAccGenBtn');
                const popAccGenBody = document.getElementById('popDubAccGenBody');
                const popAccGenTitle = document.getElementById('popDubAccGenTitle');
                const popAccGenDesc = document.getElementById('popDubAccGenDesc');
                const popAccGenBadge = document.getElementById('popDubAccGenBadge');
                const activePopGenCount = (isHideSubsOn ? 1 : 0) + (isVocalRemovalOn ? 1 : 0);
                if (popAccGenTitle) popAccGenTitle.textContent = ui.dubAccGenTitle || 'GENEL SEÇENEKLER';
                if (popAccGenDesc) popAccGenDesc.textContent = ui.dubAccGenDesc || 'Altyazı gizleme ve AI vokal silme';
                if (popAccGenBadge) {
                    popAccGenBadge.textContent = isVocalRemovalOn
                        ? (isHideSubsOn ? 'Vokal + Gizle' : 'AI Vokal')
                        : (isHideSubsOn ? 'Altyazı Gizli' : 'Standart');
                    popAccGenBadge.classList.toggle('is-active', activePopGenCount > 0);
                }
                if (popAccGenCard) {
                    popAccGenCard.classList.toggle('open', popDubAccGeneralOpen);
                    popAccGenCard.classList.toggle('has-active', activePopGenCount > 0);
                }
                if (popAccGenBtn) popAccGenBtn.setAttribute('aria-expanded', String(popDubAccGeneralOpen));
                if (popAccGenBody) popAccGenBody.hidden = !popDubAccGeneralOpen;

                const popSlidersTitle = document.getElementById('popDubSlidersTitle');
                if (popSlidersTitle) popSlidersTitle.textContent = ui.dubSlidersTitle || 'SES SEVİYELERİ';

                const popModePairs = [
                    [document.getElementById('popDubModeMale'), 'male', ui.dubModeMale || 'Sadece Erkek'],
                    [document.getElementById('popDubModeFemale'), 'female', ui.dubModeFemale || 'Sadece Kadın'],
                    [document.getElementById('popDubModeAuto'), 'auto', ui.dubModeAuto || 'Oto Cinsiyet']
                ];
                for (const [mBtn, mKey, mText] of popModePairs) {
                    if (!mBtn) continue;
                    const mActive = (isAutoVoice || isLiveTransOn) && genderMode === mKey;
                    mBtn.textContent = mText;
                    mBtn.classList.toggle('active', mActive);
                    mBtn.setAttribute('aria-pressed', String(mActive));
                }

                const voicesExpanded = Boolean(popVoicesDrawerOpen || popFavRankMode);
                if (voicesCard) voicesCard.classList.toggle('open', voicesExpanded);
                if (voicesToggle) voicesToggle.setAttribute('aria-expanded', String(voicesExpanded));
                if (voicesTitle) voicesTitle.textContent = ui.dubVoicesToggle || 'Seslendirmenler';
                if (voicesActive) voicesActive.textContent = shownVoiceMeta.name;
                if (voicesDrawer) voicesDrawer.hidden = !voicesExpanded;

                if (maleLabel) maleLabel.textContent = ui.dubVoiceMale || 'ERKEK';
                if (femaleLabel) femaleLabel.textContent = ui.dubVoiceFemale || 'KADIN';

                const favBtn = document.getElementById('popDubFavBtn');
                const favBtnLabel = document.getElementById('popDubFavBtnLabel');
                const favBanner = document.getElementById('popDubFavBanner');
                const favActions = document.getElementById('popDubFavActions');
                const favSaveBtn = document.getElementById('popDubFavSaveBtn');
                const favCancelBtn = document.getElementById('popDubFavCancelBtn');
                const maleRow = document.getElementById('popDubMaleRow');
                const femaleRow = document.getElementById('popDubFemaleRow');
                const maleStepTag = document.getElementById('popDubMaleStepTag');
                const femaleStepTag = document.getElementById('popDubFemaleStepTag');

                if (favBtnLabel) favBtnLabel.textContent = ui.dubFavBtn || 'Favori seslendirmenler';
                if (favBtn) {
                    favBtn.classList.toggle('active', popFavRankMode);
                    favBtn.setAttribute('aria-pressed', String(popFavRankMode));
                }
                if (favSaveBtn) favSaveBtn.textContent = ui.dubFavSaveBtn || 'Sıralamayı kaydet';
                if (favCancelBtn) favCancelBtn.textContent = ui.dubFavCancelBtn || 'İptal';
                if (favActions) favActions.hidden = !popFavRankMode;

                if (popFavRankMode) {
                    const mLen = popFavDraftMale.length;
                    const fLen = popFavDraftFemale.length;
                    const mDone = mLen >= 5;
                    const fDone = fLen >= 5;
                    const allDone = mDone && fDone;
                    let promptGender = null;
                    let bannerText = '';
                    let bannerClass = 'dub-fav-banner';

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
                    } else if (popFavFirstGender === 'female') {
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
                    if (favSaveBtn) favSaveBtn.classList.toggle('is-ready', allDone);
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
                        maleStepTag.className = 'dub-step-tag';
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
                        femaleStepTag.className = 'dub-step-tag';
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
                    if (maleRow) maleRow.classList.remove('is-fav-prompt', 'is-fav-done');
                    if (femaleRow) femaleRow.classList.remove('is-fav-prompt', 'is-fav-done');
                    if (maleStepTag) maleStepTag.hidden = true;
                    if (femaleStepTag) femaleStepTag.hidden = true;
                }

                for (const voiceMetaEntry of Object.values(DUB_VOICES)) {
                    const btn = document.getElementById(`popDubVoice${voiceMetaEntry.id.toUpperCase()}`);
                    if (!btn) continue;
                    const gWord = voiceMetaEntry.gender === 'female' ? (ui.dubVoiceFemaleShort || 'Kadın') : (ui.dubVoiceMaleShort || 'Erkek');
                    const orderList = voiceMetaEntry.gender === 'female' ? state.dubFemaleOrder : state.dubMaleOrder;
                    const rankNum = orderList.indexOf(voiceMetaEntry.id) + 1;

                    if (popFavRankMode) {
                        const draftList = voiceMetaEntry.gender === 'female' ? popFavDraftFemale : popFavDraftMale;
                        const pickIdx = draftList.indexOf(voiceMetaEntry.id);
                        const isPicked = pickIdx >= 0;
                        btn.classList.remove('active');
                        btn.classList.toggle('is-flash-picked', isPicked);
                        btn.setAttribute('aria-pressed', String(isPicked));
                        btn.textContent = voiceMetaEntry.name;
                        if (isPicked) {
                            const badge = document.createElement('span');
                            badge.className = 'flash-rank';
                            badge.textContent = String(pickIdx + 1);
                            btn.appendChild(badge);
                            btn.title = `${voiceMetaEntry.name} (${gWord} · #${pickIdx + 1})`;
                        } else {
                            btn.title = `${voiceMetaEntry.name} (${gWord})`;
                        }
                    } else {
                        const isVoiceActive = shownVoiceMeta.id === voiceMetaEntry.id;
                        btn.classList.remove('is-flash-picked');
                        btn.textContent = voiceMetaEntry.name;
                        btn.title = `${voiceMetaEntry.name} (${gWord} · #${rankNum})`;
                        btn.classList.toggle('active', isVoiceActive);
                        btn.setAttribute('aria-pressed', String(isVoiceActive));
                    }
                }

                if (volLabel) volLabel.textContent = ui.dubVolumeShort || ui.dubVolumeLabel;
                if (volVal) volVal.textContent = `${curDubVol}%`;
                if (volSlider && Number(volSlider.value) !== curDubVol) {
                    volSlider.value = String(curDubVol);
                }
            }
        }

        // Render Gemini AI translation card & key drawer
        const hasKey = Boolean(state.geminiApiKey && state.geminiApiKey.trim());
        const lockedByOrig = isAutoLanguageCode(state.targetLang);
        const isAiOn = Boolean(!lockedByOrig && state.aiTranslateEnabled);
        const aiCard = document.getElementById('popAiCard');
        const aiToggle = document.getElementById('popAiToggle');
        const aiBadge = document.getElementById('popAiBadge');
        const aiOrigLockNote = document.getElementById('popAiOrigLockNote');
        const aiEditBtn = document.getElementById('popAiEditKeyBtn');
        const aiOnboardBtn = document.getElementById('popAiOnboardBtn');
        const aiGuide = document.getElementById('popAiGuide');
        const aiDrawer = document.getElementById('popAiDrawer');
        const aiInput = document.getElementById('popAiKeyInput');
        const aiSaveBtn = document.getElementById('popAiSaveBtn');
        const aiFeedbackEl = document.getElementById('popAiFeedback');
        const aiClearBtn = document.getElementById('popAiClearBtn');
        const aiGetKeyLink = document.getElementById('popAiGetKeyLink');

        aiCard.classList.toggle('is-disabled', lockedByOrig);
        aiCard.classList.toggle('active', isAiOn && hasKey);
        aiToggle.disabled = lockedByOrig;
        if (lockedByOrig) aiToggle.setAttribute('aria-disabled', 'true');
        else aiToggle.removeAttribute('aria-disabled');
        aiToggle.classList.toggle('active', isAiOn && hasKey);
        aiToggle.setAttribute('aria-checked', String(isAiOn && hasKey));
        document.getElementById('popAiTitle').textContent = ui.aiTitle;
        document.getElementById('popAiOptional').textContent = ui.aiOptionalTag;

        aiBadge.className = 'ai-badge';
        if (lockedByOrig) {
            aiBadge.hidden = false;
            aiBadge.textContent = ui.aiBadgeOff || 'Off';
        } else if (isAiOn && hasKey) {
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

        if (aiOrigLockNote) {
            aiOrigLockNote.hidden = !lockedByOrig;
            if (lockedByOrig) aiOrigLockNote.textContent = ui.aiOrigLockBanner;
        }

        const shouldShowDrawer = !lockedByOrig && (aiDrawerOpen || (isAiOn && !hasKey));
        aiCard.classList.toggle('drawer-open', shouldShowDrawer);
        aiOnboardBtn.hidden = lockedByOrig || hasKey;
        aiOnboardBtn.classList.toggle('open', shouldShowDrawer);
        document.getElementById('popAiOnboardLabel').textContent = ui.aiGetFreeCta;
        document.getElementById('popAiNoCardPill').textContent = ui.aiNoCardTag;

        aiGuide.hidden = hasKey;
        aiDrawer.classList.toggle('ai-drawer--studio', !hasKey);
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
        aiEditBtn.setAttribute('aria-label', ui.aiEditKeyTitle);
        aiEditBtn.setAttribute('aria-expanded', String(shouldShowDrawer));
        aiEditBtn.classList.toggle('open', shouldShowDrawer);
        const aiEyeBtn = document.getElementById('popAiEyeBtn');
        const aiBackupEyeBtn = document.getElementById('popAiBackupEyeBtn');
        const colorCloseBtn = document.getElementById('popColorCloseBtn');
        if (aiEyeBtn && ui.keyToggleTip) {
            aiEyeBtn.title = ui.keyToggleTip;
            aiEyeBtn.setAttribute('aria-label', ui.keyToggleTip);
        }
        if (aiBackupEyeBtn && ui.keyToggleTip) {
            aiBackupEyeBtn.title = ui.keyToggleTip;
            aiBackupEyeBtn.setAttribute('aria-label', ui.keyToggleTip);
        }
        if (colorCloseBtn && ui.langCloseBtn) {
            colorCloseBtn.title = ui.langCloseBtn;
            colorCloseBtn.setAttribute('aria-label', ui.langCloseBtn);
        }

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
        const activeModel = normalizeGeminiModelId(state.geminiModel);
        const totalKeys = hasKey ? (1 + backups.length) : 0;
        const modelSection = document.getElementById('popAiModelSection');
        if (modelSection) {
            modelSection.hidden = true;
        }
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
        const autoMeta = getLanguageMeta('auto');
        if (grid && grid.dataset.fysInit !== '1') {
            grid.textContent = '';
            const autoBtn = document.createElement('button');
            autoBtn.type = 'button';
            autoBtn.className = 'lang-btn lang-auto-btn';
            autoBtn.dataset.langCode = 'auto';

            const autoCodeSpan = document.createElement('span');
            autoCodeSpan.className = 'lang-code';
            autoCodeSpan.textContent = autoMeta.short;

            const autoNameSpan = document.createElement('span');
            autoNameSpan.className = 'lang-label';
            autoNameSpan.textContent = autoMeta.name;

            autoBtn.appendChild(autoCodeSpan);
            autoBtn.appendChild(autoNameSpan);
            autoBtn.addEventListener('click', () => {
                langDrawerOpen = false;
                aiDrawerOpen = false;
                const patch = { targetLang: 'auto', aiTranslateEnabled: false };
                if (!isAutoLanguageCode(state.targetLang) && state.targetLang) {
                    patch.lastManualLang = state.targetLang;
                }
                savePatch(patch);
            });
            grid.appendChild(autoBtn);

            for (const lang of POPULAR_LANGUAGES) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'lang-btn';
                btn.title = `${lang.name} (${lang.englishName})`;
                btn.dataset.langCode = lang.code;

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
                    const patch = { targetLang: lang.code, lastManualLang: lang.code };
                    if (lang.code === state.dualLang) {
                        const swapCandidate = !isAutoLanguageCode(state.targetLang)
                            ? state.targetLang
                            : getEffectivePrimaryLang();
                        patch.dualLang = swapCandidate && swapCandidate !== lang.code
                            ? swapCandidate
                            : getDefaultSecondaryLang(lang.code);
                    }
                    savePatch(patch);
                });
                grid.appendChild(btn);
            }
            grid.dataset.fysInit = '1';
        }
        if (grid) {
            const gBtns = grid.children || [];
            for (let i = 0; i < gBtns.length; i += 1) {
                const btn = gBtns[i];
                const code = btn.dataset ? btn.dataset.langCode : '';
                const isSelected = code === 'auto' ? isAuto : (code === state.targetLang);
                btn.classList.toggle('active', isSelected);
                btn.setAttribute('aria-pressed', String(isSelected));
                if (code === 'auto') {
                    btn.title = `${autoMeta.name} (${autoMeta.englishName})`;
                    if (btn.children && btn.children[1]) btn.children[1].textContent = autoMeta.name;
                }
            }
        }

        for (const btn of document.querySelectorAll('.seg-btn[data-mode]')) {
            const isModeOn = btn.dataset.mode === state.subtitleMode;
            btn.classList.toggle('active', isModeOn);
            btn.setAttribute('aria-pressed', String(isModeOn));
        }

        renderPreview(ui, displayMeta, secMeta);

        const statusChip = document.getElementById('topStatusChip');
        const bottomBar = document.getElementById('popBottomBar');
        const applyBtn = document.getElementById('popApplyBtn');
        const shortcutsHint = document.getElementById('popShortcutsHint');
        const diagBtn = document.getElementById('popDiagCopyBtn');
        const exportLogBtn = document.getElementById('popExportLogBtn');
        if (shortcutsHint) {
            const scText = ui.shortcutsHint || 'Alt+S · Alt+D · Alt+L · Alt+T';
            shortcutsHint.textContent = scText;
            shortcutsHint.title = scText;
        }
        if (diagBtn) {
            if (!diagBtn.dataset.copiedTemp) diagBtn.textContent = ui.diagCopyBtn || 'Copy Diagnostics';
            diagBtn.title = ui.diagCopyTip || ui.diagCopyBtn || 'Copy Diagnostics';
        }
        if (exportLogBtn) {
            const baseLogLbl = ui.exportLogBtn || 'Log .txt';
            const logCnt = Number(tabStatus && tabStatus.chronoLogCount) || 0;
            exportLogBtn.textContent = logCnt > 0 ? `${baseLogLbl} (${logCnt})` : baseLogLbl;
            exportLogBtn.title = ui.exportLogTip || baseLogLbl;
            exportLogBtn.hidden = !(tabStatus && tabStatus.onWatchPage && (tabStatus.hasSubs || logCnt > 0));
        }

        if (!hasYoutubePermission) {
            statusChip.textContent = ui.readyChip;
            statusChip.classList.remove('loaded');
            applyBtn.hidden = false;
            applyBtn.disabled = false;
            applyBtn.textContent = `🔐 ${ui.btnGrantYoutube}`;
        } else if (tabStatus && tabStatus.onWatchPage) {
            statusChip.textContent = tabStatus.hasSubs
                ? (tabStatus.activeUsingAi ? ui.aiActiveChip : ui.activeChip)
                : ui.readyChip;
            statusChip.classList.toggle('loaded', Boolean(tabStatus.hasSubs));
            if (tabStatus.hasSubs) {
                applyBtn.hidden = true;
            } else {
                applyBtn.hidden = false;
                applyBtn.disabled = false;
                applyBtn.textContent = `⚡ ${ui.btnApplyTab}`;
            }
        } else {
            statusChip.textContent = ui.readyChip;
            statusChip.classList.remove('loaded');
            applyBtn.hidden = true;
            applyBtn.disabled = true;
        }
        const hasVisibleFooter = !applyBtn.hidden || Boolean(exportLogBtn && !exportLogBtn.hidden);
        bottomBar.style.display = hasVisibleFooter ? 'flex' : 'none';
    }

    function fetchGeminiUsage() {
        const activeModel = normalizeGeminiModelId(state.geminiModel);
        compat.runtimeSendMessage({
            type: 'GEMINI_GET_USAGE',
            apiKeys: getOrderedApiKeys(),
            model: activeModel
        }).then((resp) => {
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

    function applyPopupDubVoiceOrders(nextMale, nextFemale) {
        const dubMaleOrder = normalizeDubVoiceOrder(nextMale, 'male');
        const dubFemaleOrder = normalizeDubVoiceOrder(nextFemale, 'female');
        state.dubMaleOrder = dubMaleOrder;
        state.dubFemaleOrder = dubFemaleOrder;
        savePatch({ dubMaleOrder, dubFemaleOrder });
        if (activeTabId) {
            compat.tabsSendMessage(activeTabId, {
                type: 'SYNC_DUB_VOICE_ORDER',
                dubMaleOrder,
                dubFemaleOrder
            });
        }
    }

    function togglePopupFavRankMode() {
        if (popFavRankMode) {
            cancelPopupFavRankMode();
            return;
        }
        popVoicesDrawerOpen = true;
        popFavRankMode = true;
        popFavFirstGender = null;
        popFavDraftMale = [];
        popFavDraftFemale = [];
        render();
    }

    function cancelPopupFavRankMode() {
        popFavRankMode = false;
        popFavFirstGender = null;
        popFavDraftMale = [];
        popFavDraftFemale = [];
        render();
    }

    function handlePopupFavVoicePick(voiceIdRaw) {
        const voiceId = normalizeDubVoiceId(voiceIdRaw);
        const meta = getDubVoiceMeta(voiceId);
        const gender = meta.gender === 'female' ? 'female' : 'male';
        const draft = gender === 'female' ? popFavDraftFemale : popFavDraftMale;
        const existingIdx = draft.indexOf(voiceId);
        if (existingIdx >= 0) {
            draft.splice(existingIdx, 1);
            if (popFavDraftMale.length === 0 && popFavDraftFemale.length === 0) {
                popFavFirstGender = null;
            }
        } else if (draft.length < 5) {
            if (!popFavFirstGender) popFavFirstGender = gender;
            draft.push(voiceId);
        }
        render();
    }

    function commitPopupFavRankMode() {
        const curMale = normalizeDubVoiceOrder(state.dubMaleOrder, 'male');
        const curFemale = normalizeDubVoiceOrder(state.dubFemaleOrder, 'female');
        const nextMale = popFavDraftMale.length > 0
            ? normalizeDubVoiceOrder(popFavDraftMale.concat(curMale.filter((id) => !popFavDraftMale.includes(id))), 'male')
            : curMale;
        const nextFemale = popFavDraftFemale.length > 0
            ? normalizeDubVoiceOrder(popFavDraftFemale.concat(curFemale.filter((id) => !popFavDraftFemale.includes(id))), 'female')
            : curFemale;
        popFavRankMode = false;
        popFavFirstGender = null;
        popFavDraftMale = [];
        popFavDraftFemale = [];
        applyPopupDubVoiceOrders(nextMale, nextFemale);
    }

    document.addEventListener('DOMContentLoaded', () => {
        for (const tabBtn of document.querySelectorAll('.studio-tab')) {
            tabBtn.addEventListener('click', () => {
                const nextTab = tabBtn.dataset.tab || 'general';
                if (nextTab !== activeTab) {
                    colorDrawerTarget = null;
                }
                activeTab = nextTab;
                if (activeTab !== 'general') {
                    langDrawerOpen = false;
                    popFavRankMode = false;
                    popFavFirstGender = null;
                    popFavDraftMale = [];
                    popFavDraftFemale = [];
                }
                render();
            });
        }

        document.getElementById('popAppearanceResetBtn').addEventListener('click', () => {
            savePatch({
                subtitleColor: DEFAULTS.subtitleColor,
                subtitleBgColor: DEFAULTS.subtitleBgColor,
                subtitleBgOpacity: DEFAULTS.subtitleBgOpacity,
                subtitleBorderColor: DEFAULTS.subtitleBorderColor
            });
            if (colorDrawerTarget) syncHsvFromTarget(colorDrawerTarget);
            render();
        });

        document.getElementById('popDualToggle').addEventListener('click', () => {
            savePatch({ dualEnabled: !state.dualEnabled });
        });

        document.getElementById('popDualLangSelect').addEventListener('change', (e) => {
            const nextCode = normalizeDualLang(e.target.value, state.targetLang);
            savePatch({ dualLang: nextCode });
        });

        for (const btn of document.querySelectorAll('.dual-order-btn')) {
            btn.addEventListener('click', () => {
                savePatch({ dualOrder: normalizeDualOrder(btn.dataset.dualOrder) });
            });
        }

        for (const btn of document.querySelectorAll('.dual-scale-btn')) {
            btn.addEventListener('click', () => {
                savePatch({ dualSecondaryScale: normalizeDualScale(btn.dataset.dualScale) });
            });
        }

        document.getElementById('popDualResetBtn').addEventListener('click', () => {
            savePatch({
                dualLang: getDefaultSecondaryLang(state.targetLang),
                dualOrder: DEFAULTS.dualOrder,
                subtitleColor: DEFAULTS.subtitleColor,
                dualSecondaryColor: DEFAULTS.dualSecondaryColor,
                dualSecondaryScale: DEFAULTS.dualSecondaryScale
            });
            if (colorDrawerTarget) syncHsvFromTarget(colorDrawerTarget);
            render();
        });

        document.getElementById('popLangTrigger').addEventListener('click', () => {
            langDrawerOpen = !langDrawerOpen;
            if (langDrawerOpen) {
                aiDrawerOpen = false;
                colorDrawerTarget = null;
            }
            render();
        });

        function toggleColorDrawer(target) {
            if (colorDrawerTarget === target) {
                colorDrawerTarget = null;
            } else {
                colorDrawerTarget = target;
                langDrawerOpen = false;
                aiDrawerOpen = false;
                syncHsvFromTarget(target);
            }
            render();
        }

        document.getElementById('popTextCustomBtn').addEventListener('click', () => toggleColorDrawer('text'));
        document.getElementById('popBgCustomBtn').addEventListener('click', () => toggleColorDrawer('bg'));
        document.getElementById('popBorderCustomBtn').addEventListener('click', () => toggleColorDrawer('border'));
        document.getElementById('popDualPrimaryCustomBtn').addEventListener('click', () => toggleColorDrawer('dual-primary'));
        document.getElementById('popDualSecondaryCustomBtn').addEventListener('click', () => toggleColorDrawer('dual-secondary'));
        document.getElementById('popColorCloseBtn').addEventListener('click', () => {
            colorDrawerTarget = null;
            render();
        });
        document.getElementById('popColorResetBtn').addEventListener('click', () => {
            if (colorDrawerTarget === 'bg') {
                savePatch({ subtitleBgColor: DEFAULTS.subtitleBgColor, subtitleBgOpacity: DEFAULTS.subtitleBgOpacity });
                syncHsvFromTarget('bg');
            } else if (colorDrawerTarget === 'border') {
                savePatch({ subtitleBorderColor: DEFAULTS.subtitleBorderColor });
                syncHsvFromTarget('border');
            } else if (colorDrawerTarget === 'dual-secondary') {
                savePatch({ dualSecondaryColor: DEFAULTS.dualSecondaryColor });
                syncHsvFromTarget('dual-secondary');
            } else {
                savePatch({ subtitleColor: DEFAULTS.subtitleColor });
                syncHsvFromTarget(colorDrawerTarget || 'text');
            }
            render();
        });

        function attachPointerDrag(elNode, onPoint) {
            const handle = (e, persist) => {
                const rect = elNode.getBoundingClientRect();
                if (!rect.width || !rect.height) return;
                const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
                const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
                onPoint(x, y, persist);
            };
            elNode.addEventListener('pointerdown', (e) => {
                e.preventDefault();
                if (typeof elNode.setPointerCapture === 'function') {
                    try { elNode.setPointerCapture(e.pointerId); } catch (_) { }
                }
                handle(e, false);
            });
            elNode.addEventListener('pointermove', (e) => {
                if (e.buttons === 0 && e.pointerType === 'mouse') return;
                handle(e, false);
            });
            elNode.addEventListener('pointerup', (e) => handle(e, true));
        }

        attachPointerDrag(document.getElementById('popCpSvPad'), (x, y, persist) => {
            cpHsv.s = x;
            cpHsv.v = 1 - y;
            if (colorDrawerTarget === 'bg' && state.subtitleBgOpacity === 0) {
                state.subtitleBgOpacity = DEFAULTS.subtitleBgOpacity;
            }
            applyCustomColorLive(persist);
        });

        attachPointerDrag(document.getElementById('popCpHueBar'), (x, _y, persist) => {
            cpHsv.h = Math.round(x * 359);
            if (colorDrawerTarget === 'bg' && state.subtitleBgOpacity === 0) {
                state.subtitleBgOpacity = DEFAULTS.subtitleBgOpacity;
            }
            applyCustomColorLive(persist);
        });

        attachPointerDrag(document.getElementById('popCpAlphaBar'), (x, _y, persist) => {
            const nextOp = Math.round(x * 100);
            const hex = state.subtitleBgColor === 'transparent'
                ? (colorDrawerTarget === 'bg' ? hsvToHex(cpHsv.h, cpHsv.s, cpHsv.v) : DEFAULTS.subtitleBgColor)
                : state.subtitleBgColor;
            const patch = nextOp === 0
                ? { subtitleBgColor: 'transparent', subtitleBgOpacity: 0 }
                : { subtitleBgColor: hex, subtitleBgOpacity: nextOp };
            Object.assign(state, patch);
            const now = Date.now();
            if (persist || now - lastLiveSaveAt >= 65) {
                lastLiveSaveAt = now;
                compat.storageSet(patch);
            }
            render();
        });

        document.getElementById('popCpHexInput').addEventListener('input', (e) => {
            let val = e.target.value.trim();
            if (val && !val.startsWith('#')) val = '#' + val;
            if (!/^#[0-9a-fA-F]{6}$/.test(val)) return;
            const norm = val.toUpperCase();
            if (colorDrawerTarget === 'bg') {
                const nextOp = state.subtitleBgOpacity === 0 ? DEFAULTS.subtitleBgOpacity : state.subtitleBgOpacity;
                savePatch({ subtitleBgColor: norm, subtitleBgOpacity: nextOp });
                syncHsvFromTarget('bg');
            } else if (colorDrawerTarget === 'border') {
                savePatch({ subtitleBorderColor: norm });
                syncHsvFromTarget('border');
            } else if (colorDrawerTarget === 'dual-secondary') {
                savePatch({ dualSecondaryColor: norm });
                syncHsvFromTarget('dual-secondary');
            } else {
                savePatch({ subtitleColor: norm });
                syncHsvFromTarget(colorDrawerTarget || 'text');
            }
            render();
        });

        for (const btn of document.querySelectorAll('.seg-btn[data-mode]')) {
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
        document.getElementById('popEllipsisToggle').addEventListener('click', () => {
            savePatch({ continuationEllipsis: !Boolean(state.continuationEllipsis) });
        });
        const popWordLookupToggleEl = document.getElementById('popWordLookupToggle');
        if (popWordLookupToggleEl) {
            popWordLookupToggleEl.addEventListener('click', () => {
                savePatch({ wordLookupEnabled: !Boolean(state.wordLookupEnabled) });
            });
        }
        const popPerfModeToggleEl = document.getElementById('popPerfModeToggle');
        if (popPerfModeToggleEl) {
            popPerfModeToggleEl.addEventListener('click', () => {
                savePatch({ dubPerformanceMode: !Boolean(state.dubPerformanceMode) });
            });
        }
        let popDubVolSaveTimer = null;
        function applyPopupDubVolume(rawVal, flushSave) {
            const num = Number(rawVal);
            const vol = Number.isFinite(num) ? Math.min(200, Math.max(50, Math.round(num))) : 100;
            state.dubVolume = vol;
            const volValEl = document.getElementById('popDubVolumeVal');
            if (volValEl) volValEl.textContent = `${vol}%`;
            if (activeTabId) {
                compat.tabsSendMessage(activeTabId, { type: 'SYNC_DUB_VOLUME', dubVolume: vol });
            } else {
                compat.runtimeSendMessage({ type: 'DUB_SET_VOLUME', dubGain: Number((vol / 100).toFixed(4)) });
            }
            if (popDubVolSaveTimer) {
                clearTimeout(popDubVolSaveTimer);
                popDubVolSaveTimer = null;
            }
            if (flushSave) {
                savePatch({ dubVolume: vol });
            } else {
                popDubVolSaveTimer = setTimeout(() => {
                    popDubVolSaveTimer = null;
                    savePatch({ dubVolume: vol });
                }, 120);
            }
        }

        function applyPopupDubVoiceId(nextVoiceRaw) {
            const nextVoice = normalizeDubVoiceId(nextVoiceRaw);
            if (!state.dubAutoVoice && normalizeDubVoiceId(state.dubVoice) === nextVoice) return;
            state.dubVoice = nextVoice;
            state.dubAutoVoice = false;
            savePatch({ dubVoice: nextVoice, dubAutoVoice: false });
            if (dubReadyEp) {
                dubLiveStatus = formatDubReadyLabel(dubReadyEp, nextVoice, getBrowserUiStrings());
            }
            if (activeTabId) {
                compat.tabsSendMessage(activeTabId, { type: 'SYNC_DUB_VOICE', dubVoice: nextVoice, dubAutoVoice: false });
            } else {
                compat.runtimeSendMessage({ type: 'DUB_SET_VOICE', voice: nextVoice });
            }
            render();
        }

        function applyPopupDubGenderMode(modeRaw) {
            const nextMode = normalizeDubGenderMode(modeRaw);
            state.dubGenderMode = nextMode;
            state.dubAutoVoice = true;
            savePatch({ dubAutoVoice: true, dubGenderMode: nextMode });
            if (activeTabId) {
                compat.tabsSendMessage(activeTabId, { type: 'SYNC_DUB_GENDER_MODE', dubGenderMode: nextMode });
            }
            render();
        }

        const popDubAutoToggle = document.getElementById('popDubAutoToggle');
        if (popDubAutoToggle) {
            popDubAutoToggle.addEventListener('click', () => {
                const nextAuto = !state.dubAutoVoice;
                state.dubAutoVoice = nextAuto;
                savePatch({ dubAutoVoice: nextAuto });
                if (activeTabId) {
                    compat.tabsSendMessage(activeTabId, { type: 'SYNC_DUB_AUTO', dubAutoVoice: nextAuto });
                }
                render();
            });
        }

        for (const modeId of [['popDubModeMale', 'male'], ['popDubModeFemale', 'female'], ['popDubModeAuto', 'auto']]) {
            const mBtn = document.getElementById(modeId[0]);
            if (mBtn) {
                mBtn.addEventListener('click', () => applyPopupDubGenderMode(modeId[1]));
            }
        }

        const popDubHideSubsToggle = document.getElementById('popDubHideSubsToggle');
        if (popDubHideSubsToggle) {
            popDubHideSubsToggle.addEventListener('click', () => {
                savePatch({ dubHideSubtitles: !state.dubHideSubtitles });
            });
        }

        const popDubVocalRemovalToggle = document.getElementById('popDubVocalRemovalToggle');
        if (popDubVocalRemovalToggle) {
            popDubVocalRemovalToggle.addEventListener('click', () => {
                savePatch({ dubVocalRemoval: !state.dubVocalRemoval });
            });
        }

        const popDubLiveTranslateToggle = document.getElementById('popDubLiveTranslateToggle');
        if (popDubLiveTranslateToggle) {
            popDubLiveTranslateToggle.addEventListener('click', () => {
                savePatch({ dubLiveTranslate: !state.dubLiveTranslate, dubLiveTranslateUserSet: true });
            });
        }

        const popDubLiveScriptBtns = [
            ['popDubLiveScriptGuided', 'guided'],
            ['popDubLiveScriptTextOnly', 'text_only']
        ];
        for (const [btnId, sModeVal] of popDubLiveScriptBtns) {
            const btn = document.getElementById(btnId);
            if (btn) {
                btn.addEventListener('click', () => {
                    if (normalizeDubLiveScriptModeVal(state.dubLiveScriptMode) !== sModeVal) {
                        savePatch({ dubLiveScriptMode: sModeVal, dubLiveModel: 'gemini-4-live' });
                    }
                });
            }
        }
        const popDubLiveSpeakerBtns = [
            ['popDubLiveSpeakerSingle', 'single'],
            ['popDubLiveSpeakerMulti', 'multi']
        ];
        for (const [btnId, countVal] of popDubLiveSpeakerBtns) {
            const btn = document.getElementById(btnId);
            if (btn) {
                btn.addEventListener('click', () => {
                    if (normalizeDubLiveSpeakerCountVal(state.dubLiveSpeakerCount) !== countVal) {
                        savePatch({ dubLiveSpeakerCount: countVal });
                    }
                });
            }
        }
        const popDubLiveVoiceBtns = [
            ['popDubLiveVoiceAutoStudio', 'auto_studio'],
            ['popDubLiveVoiceCharon', 'charon'],
            ['popDubLiveVoiceAoede', 'aoede']
        ];
        for (const [btnId, modeVal] of popDubLiveVoiceBtns) {
            const btn = document.getElementById(btnId);
            if (btn) {
                btn.addEventListener('click', () => {
                    if (state.dubLiveVoiceMode !== modeVal) {
                        savePatch({ dubLiveVoiceMode: modeVal, dubLiveModel: 'gemini-4-live' });
                    }
                });
            }
        }

        const popDubAccAiBtn = document.getElementById('popDubAccAiBtn');
        if (popDubAccAiBtn) {
            popDubAccAiBtn.addEventListener('click', () => {
                popDubAccAiOpen = !popDubAccAiOpen;
                render();
            });
        }
        const popDubAccLocalBtn = document.getElementById('popDubAccLocalBtn');
        if (popDubAccLocalBtn) {
            popDubAccLocalBtn.addEventListener('click', () => {
                popDubAccLocalOpen = !popDubAccLocalOpen;
                render();
            });
        }
        const popDubAccGenBtn = document.getElementById('popDubAccGenBtn');
        if (popDubAccGenBtn) {
            popDubAccGenBtn.addEventListener('click', () => {
                popDubAccGeneralOpen = !popDubAccGeneralOpen;
                render();
            });
        }

        const popDubVoicesToggle = document.getElementById('popDubVoicesToggle');
        if (popDubVoicesToggle) {
            popDubVoicesToggle.addEventListener('click', () => {
                popVoicesDrawerOpen = !popVoicesDrawerOpen;
                if (!popVoicesDrawerOpen && popFavRankMode) {
                    popFavRankMode = false;
                    popFavFirstGender = null;
                    popFavDraftMale = [];
                    popFavDraftFemale = [];
                }
                render();
            });
        }

        const popDubFavBtn = document.getElementById('popDubFavBtn');
        if (popDubFavBtn) {
            popDubFavBtn.addEventListener('click', () => togglePopupFavRankMode());
        }
        const popDubFavSaveBtn = document.getElementById('popDubFavSaveBtn');
        if (popDubFavSaveBtn) {
            popDubFavSaveBtn.addEventListener('click', () => commitPopupFavRankMode());
        }
        const popDubFavResetBtn = document.getElementById('popDubFavResetBtn');
        if (popDubFavResetBtn) {
            popDubFavResetBtn.addEventListener('click', () => {
                popFavDraftMale = [];
                popFavDraftFemale = [];
                popFavFirstGender = null;
                render();
            });
        }
        const popDubFavCancelBtn = document.getElementById('popDubFavCancelBtn');
        if (popDubFavCancelBtn) {
            popDubFavCancelBtn.addEventListener('click', () => cancelPopupFavRankMode());
        }

        for (const voiceId of Object.keys(DUB_VOICES)) {
            const vBtn = document.getElementById(`popDubVoice${voiceId.toUpperCase()}`);
            if (vBtn) {
                vBtn.addEventListener('click', () => {
                    if (popFavRankMode) {
                        handlePopupFavVoicePick(voiceId);
                    } else {
                        applyPopupDubVoiceId(voiceId);
                    }
                });
            }
        }

        const popDubVolSlider = document.getElementById('popDubVolumeSlider');
        if (popDubVolSlider) {
            popDubVolSlider.addEventListener('input', (e) => applyPopupDubVolume(e.target.value, false));
            popDubVolSlider.addEventListener('change', (e) => applyPopupDubVolume(e.target.value, true));
        }

        const popDubDuckSlider = document.getElementById('popDubDuckSlider');
        if (popDubDuckSlider) {
            const applyDuck = (raw, persist) => {
                const val = (globalThis.FixYtSubHelpers && typeof globalThis.FixYtSubHelpers.normalizeDuckLevel === 'function')
                    ? globalThis.FixYtSubHelpers.normalizeDuckLevel(raw)
                    : Math.max(0, Math.min(50, Math.round(Number(raw) || 15)));
                state.dubDuckLevel = val;
                const valEl = document.getElementById('popDubDuckVal');
                if (valEl) valEl.textContent = `${val}%`;
                if (activeTabId !== null && typeof compat.tabsSendMessage === 'function') {
                    compat.tabsSendMessage(activeTabId, { type: 'SYNC_DUB_DUCK_LEVEL', dubDuckLevel: val }).catch(() => { });
                }
                if (persist) savePatch({ dubDuckLevel: val });
            };
            popDubDuckSlider.addEventListener('input', (e) => applyDuck(e.target.value, false));
            popDubDuckSlider.addEventListener('change', (e) => applyDuck(e.target.value, true));
        }

        const popAutoSkipBtn = document.getElementById('popAutoSkipSameLangToggle');
        if (popAutoSkipBtn) {
            popAutoSkipBtn.addEventListener('click', () => {
                savePatch({ autoSkipSameLang: !(state.autoSkipSameLang !== false) });
                render();
            });
        }

        const popClearCacheBtn = document.getElementById('popClearModelCacheBtn');
        if (popClearCacheBtn) {
            popClearCacheBtn.addEventListener('click', async () => {
                const ui = getBrowserUiStrings();
                await compat.runtimeSendMessage({ type: 'CLEAR_MODEL_CACHE' }).catch(() => null);
                popClearCacheBtn.textContent = `✓ ${ui.clearModelCacheDone || 'Cleared'}`;
                setTimeout(() => {
                    popClearCacheBtn.textContent = ui.clearModelCacheBtn || 'Clear Dubbing Cache';
                }, 1800);
            });
        }

        const popExportLogBtn = document.getElementById('popExportLogBtn');
        if (popExportLogBtn) {
            popExportLogBtn.addEventListener('click', async () => {
                if (activeTabId !== null && typeof compat.tabsSendMessage === 'function') {
                    await compat.tabsSendMessage(activeTabId, { type: 'DOWNLOAD_ANALYSIS_LOG' }).catch(() => { });
                }
            });
        }

        const popDiagBtn = document.getElementById('popDiagCopyBtn');
        if (popDiagBtn) {
            popDiagBtn.addEventListener('click', async () => {
                const ui = getBrowserUiStrings();
                let report = '';
                if (activeTabId !== null && typeof compat.tabsSendMessage === 'function') {
                    try {
                        const res = await compat.tabsSendMessage(activeTabId, { type: 'GET_DIAGNOSTICS' });
                        if (res && res.ok && res.report) report = res.report;
                    } catch (_e) {
                        // Fall back to popup-level report when active tab is not YouTube
                    }
                }
                if (!report && globalThis.FixYtSubDiagnostics) {
                    const manifest = (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getManifest === 'function')
                        ? chrome.runtime.getManifest()
                        : null;
                    report = globalThis.FixYtSubDiagnostics.formatReport({
                        version: manifest ? manifest.version : 'unknown',
                        targetLang: state.targetLang,
                        subtitleMode: state.subtitleMode,
                        dualEnabled: Boolean(state.dualEnabled),
                        voiceDubEnabled: Boolean(state.voiceDubEnabled),
                        ttsBackend: dubReadyEp || (state.voiceDubEnabled ? 'standby' : 'disabled')
                    });
                }
                if (report && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                    await navigator.clipboard.writeText(report).catch(() => { });
                }
                popDiagBtn.dataset.copiedTemp = '1';
                popDiagBtn.textContent = `✓ ${ui.diagCopied || 'Copied'}`;
                setTimeout(() => {
                    delete popDiagBtn.dataset.copiedTemp;
                    popDiagBtn.textContent = ui.diagCopyBtn || 'Copy Diagnostics';
                }, 1800);
            });
        }

        const popVoiceDubToggleEl = document.getElementById('popVoiceDubToggle');
        if (popVoiceDubToggleEl) {
            popVoiceDubToggleEl.addEventListener('click', () => {
                const curDub = (tabStatus && tabStatus.onWatchPage && typeof tabStatus.voiceDubEnabled === 'boolean')
                    ? Boolean(tabStatus.voiceDubEnabled)
                    : Boolean(state.voiceDubEnabled);
                const nextVal = !curDub;
                state.voiceDubEnabled = nextVal;
                if (tabStatus && tabStatus.onWatchPage) tabStatus.voiceDubEnabled = nextVal;
                // Strictly per-tab toggle: message ONLY the active YouTube tab instead of writing
                // voiceDubEnabled to chrome.storage.local (which would activate dubbing in every open tab).
                if (activeTabId) {
                    compat.tabsSendMessage(activeTabId, { type: 'SET_VOICE_DUB_ENABLED', voiceDubEnabled: nextVal }).catch(() => { });
                }
                if (nextVal) {
                    const ui = getBrowserUiStrings();
                    if (state.dubLiveTranslate) {
                        dubReadyEp = 'live';
                        dubLiveStatus = ui.dubLiveTranslateTitle || 'Gemini 4 Live Çeviri';
                        render();
                        return;
                    }
                    dubReadyEp = '';
                    dubLiveStatus = ui.voiceDubPreparing;
                    render();
                    const voice = normalizeDubVoiceId(state.dubVoice);
                    compat.runtimeSendMessage({
                        type: 'DUB_PREPARE',
                        voice,
                        warmSpeakers: Boolean(state.dubAutoVoice),
                        warmGender: Boolean(state.dubAutoVoice && normalizeDubGenderMode(state.dubGenderMode) === 'auto')
                    }).then((res) => {
                        if (!state.voiceDubEnabled) {
                            dubReadyEp = '';
                            dubLiveStatus = '';
                            render();
                            return;
                        }
                        if (res && res.ok) {
                            dubReadyEp = res.ep || '';
                            dubLiveStatus = dubReadyEp ? formatDubReadyLabel(dubReadyEp, state.dubVoice, ui) : ui.voiceDubHint;
                        } else if (res && (res.message || res.error)) {
                            dubReadyEp = '';
                            dubLiveStatus = String(res.message || res.error);
                        } else {
                            dubReadyEp = '';
                            dubLiveStatus = '';
                        }
                        render();
                    });
                } else {
                    dubReadyEp = '';
                    dubLiveStatus = '';
                    if (!activeTabId) {
                        compat.runtimeSendMessage({ type: 'DUB_STOP' });
                    }
                    render();
                }
            });
        }

        document.getElementById('popAiToggle').addEventListener('click', () => {
            if (isAutoLanguageCode(state.targetLang)) return;
            const hasKey = Boolean(state.geminiApiKey && state.geminiApiKey.trim());
            if (!hasKey) {
                aiDrawerOpen = !aiDrawerOpen;
                if (aiDrawerOpen) {
                    langDrawerOpen = false;
                    colorDrawerTarget = null;
                }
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
            if (aiDrawerOpen) {
                langDrawerOpen = false;
                colorDrawerTarget = null;
            }
            aiFeedback = { text: '', kind: '' };
            render();
            if (aiDrawerOpen) {
                setTimeout(() => document.getElementById('popAiKeyInput').focus(), 20);
            }
        });

        document.getElementById('popAiEditKeyBtn').addEventListener('click', () => {
            aiDrawerOpen = !aiDrawerOpen;
            if (aiDrawerOpen) {
                langDrawerOpen = false;
                colorDrawerTarget = null;
            }
            aiFeedback = { text: '', kind: '' };
            aiBackupFeedback = { text: '', kind: '' };
            render();
            if (aiDrawerOpen) {
                setTimeout(() => document.getElementById('popAiKeyInput').focus(), 20);
            }
        });

        document.getElementById('popAiBackupBar').addEventListener('click', (e) => {
            if (e.target.closest('.ai-help-wrap')) return;
            aiDrawerOpen = !aiDrawerOpen;
            if (aiDrawerOpen) {
                langDrawerOpen = false;
                colorDrawerTarget = null;
            }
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

        function handleSelectAiModel(rawModel) {
            const nextModel = normalizeGeminiModelId(rawModel);
            if (normalizeGeminiModelId(state.geminiModel) === nextModel) return;
            savePatch({ geminiModel: nextModel });
            fetchGeminiUsage();
        }
        const modelBar = document.getElementById('popAiModelBar');
        if (modelBar) {
            modelBar.querySelectorAll('.ai-model-btn').forEach((btn) => {
                btn.addEventListener('click', () => handleSelectAiModel(btn.dataset.aiModel));
            });
        }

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
                // Keep key verification on Flash-Lite so checking keys never burns 20 RPD Hydrogen quota
                model: 'gemini-3.5-flash-lite'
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
                const keySavePatch = {
                    geminiApiKey: rawKey,
                    geminiBackupKeys: cleanedBackups,
                    aiTranslateEnabled: true
                };
                if (!state.dubLiveTranslateUserSet && !state.dubLiveTranslate) {
                    keySavePatch.dubLiveTranslate = true;
                }
                savePatch(keySavePatch);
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
                // Keep key verification on Flash-Lite so checking keys never burns 20 RPD Hydrogen quota
                model: 'gemini-3.5-flash-lite'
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

        compat.storageGet({ ...DEFAULTS, dualLang: '' }).then((stored) => {
            if (stored) Object.assign(state, stored);
            state.targetLang = String(state.targetLang || DEFAULT_PRIMARY_LANG).trim() || DEFAULT_PRIMARY_LANG;
            state.lastManualLang = (!isAutoLanguageCode(state.targetLang))
                ? state.targetLang
                : ((!isAutoLanguageCode(state.lastManualLang) && state.lastManualLang) ? String(state.lastManualLang).trim() : DEFAULT_PRIMARY_LANG);
            if (!['karaoke', 'plain'].includes(state.subtitleMode)) state.subtitleMode = 'plain';
            state.subtitleColor = normalizeHexColor(state.subtitleColor, DEFAULTS.subtitleColor);
            state.subtitleBgColor = normalizeBgColor(state.subtitleBgColor);
            state.subtitleBgOpacity = normalizeOpacity(state.subtitleBgOpacity);
            state.subtitleBorderColor = normalizeBorderColor(state.subtitleBorderColor);
            state.dualEnabled = Boolean(state.dualEnabled);
            state.dualLang = normalizeDualLang(state.dualLang, state.targetLang);
            state.dualOrder = normalizeDualOrder(state.dualOrder);
            state.dualSecondaryColor = normalizeHexColor(state.dualSecondaryColor, DEFAULTS.dualSecondaryColor);
            state.dualSecondaryScale = normalizeDualScale(state.dualSecondaryScale);
            state.stripSoundTags = state.stripSoundTags !== false;
            state.continuationEllipsis = Boolean(state.continuationEllipsis);
            state.voiceDubEnabled = Boolean(state.voiceDubEnabled);
            state.dubVoice = normalizeDubVoiceId(state.dubVoice);
            state.dubAutoVoice = Boolean(state.dubAutoVoice);
            state.dubGenderMode = normalizeDubGenderMode(state.dubGenderMode);
            state.dubHideSubtitles = Boolean(state.dubHideSubtitles);
            state.dubVocalRemoval = Boolean(state.dubVocalRemoval);
            state.dubLiveTranslate = Boolean(state.dubLiveTranslate);
            state.dubLiveTranslateUserSet = Boolean(state.dubLiveTranslateUserSet);
            state.dubLiveVoiceMode = (state.dubLiveVoiceMode === 'charon' || state.dubLiveVoiceMode === 'aoede')
                ? state.dubLiveVoiceMode
                : 'auto_studio';
            state.dubLiveModel = normalizeDubLiveModelVal(state.dubLiveModel);
            state.dubLiveScriptMode = normalizeDubLiveScriptModeVal(state.dubLiveScriptMode);
            state.dubLiveSpeakerCount = normalizeDubLiveSpeakerCountVal(state.dubLiveSpeakerCount);
            state.dubMaleOrder = normalizeDubVoiceOrder(state.dubMaleOrder, 'male');
            state.dubFemaleOrder = normalizeDubVoiceOrder(state.dubFemaleOrder, 'female');
            state.dubVolume = Math.min(200, Math.max(50, Math.round(Number(state.dubVolume) || 100)));
            state.dubDuckLevel = (globalThis.FixYtSubHelpers && typeof globalThis.FixYtSubHelpers.normalizeDuckLevel === 'function')
                ? globalThis.FixYtSubHelpers.normalizeDuckLevel(state.dubDuckLevel)
                : Math.max(0, Math.min(50, Math.round(Number(state.dubDuckLevel) || 15)));
            state.autoSkipSameLang = state.autoSkipSameLang !== false;
            state.wordLookupEnabled = Boolean(state.wordLookupEnabled);
            state.dubPerformanceMode = Boolean(state.dubPerformanceMode);
            state.aiTranslateEnabled = Boolean(state.aiTranslateEnabled);
            state.geminiApiKey = String(state.geminiApiKey || '');
            state.geminiBackupKeys = sanitizeBackupKeys(state.geminiBackupKeys, state.geminiApiKey);
            state.geminiModel = normalizeGeminiModelId(state.geminiModel);
            const hasAnyGeminiKey = Boolean(
                String(state.geminiApiKey || '').trim()
                || (Array.isArray(state.geminiBackupKeys) && state.geminiBackupKeys.length > 0)
            );
            if (hasAnyGeminiKey && !state.dubLiveTranslateUserSet && !state.dubLiveTranslate) {
                state.dubLiveTranslate = true;
                savePatch({ dubLiveTranslate: true });
            }
            render();
            checkYoutubePermission();
            queryActiveYouTubeTab();
            fetchGeminiUsage();
        });

        compat.onStorageChanged((changes, area) => {
            if (area !== 'local' || !changes) return;
            let shouldRender = false;
            if (changes.fysGeminiUsage) {
                fetchGeminiUsage();
            }
            if (changes.targetLang && changes.targetLang.newValue !== undefined) {
                state.targetLang = String(changes.targetLang.newValue || DEFAULT_PRIMARY_LANG).trim() || DEFAULT_PRIMARY_LANG;
                shouldRender = true;
            }
            if (changes.lastManualLang && changes.lastManualLang.newValue !== undefined) {
                state.lastManualLang = String(changes.lastManualLang.newValue || DEFAULT_PRIMARY_LANG).trim() || DEFAULT_PRIMARY_LANG;
                shouldRender = true;
            }
            if (changes.aiTranslateEnabled && changes.aiTranslateEnabled.newValue !== undefined) {
                state.aiTranslateEnabled = Boolean(changes.aiTranslateEnabled.newValue);
                shouldRender = true;
            }
            if (changes.geminiModel && changes.geminiModel.newValue !== undefined) {
                state.geminiModel = normalizeGeminiModelId(changes.geminiModel.newValue);
                fetchGeminiUsage();
                shouldRender = true;
            }
            if (changes.voiceDubEnabled && changes.voiceDubEnabled.newValue !== undefined) {
                state.voiceDubEnabled = Boolean(changes.voiceDubEnabled.newValue);
                if (!state.voiceDubEnabled) {
                    dubReadyEp = '';
                    dubLiveStatus = '';
                }
                shouldRender = true;
            }
            if (changes.dubVoice && changes.dubVoice.newValue !== undefined) {
                state.dubVoice = normalizeDubVoiceId(changes.dubVoice.newValue);
                if (dubReadyEp) {
                    dubLiveStatus = formatDubReadyLabel(dubReadyEp, state.dubVoice, getBrowserUiStrings());
                }
                shouldRender = true;
            }
            if (changes.dubAutoVoice && changes.dubAutoVoice.newValue !== undefined) {
                state.dubAutoVoice = Boolean(changes.dubAutoVoice.newValue);
                shouldRender = true;
            }
            if (changes.dubGenderMode && changes.dubGenderMode.newValue !== undefined) {
                state.dubGenderMode = normalizeDubGenderMode(changes.dubGenderMode.newValue);
                shouldRender = true;
            }
            if (changes.dubHideSubtitles && changes.dubHideSubtitles.newValue !== undefined) {
                state.dubHideSubtitles = Boolean(changes.dubHideSubtitles.newValue);
                shouldRender = true;
            }
            if (changes.dubVocalRemoval && changes.dubVocalRemoval.newValue !== undefined) {
                state.dubVocalRemoval = Boolean(changes.dubVocalRemoval.newValue);
                shouldRender = true;
            }
            if (changes.dubLiveTranslateUserSet && changes.dubLiveTranslateUserSet.newValue !== undefined) {
                state.dubLiveTranslateUserSet = Boolean(changes.dubLiveTranslateUserSet.newValue);
                shouldRender = true;
            }
            if (changes.dubLiveTranslate && changes.dubLiveTranslate.newValue !== undefined) {
                state.dubLiveTranslate = Boolean(changes.dubLiveTranslate.newValue);
                shouldRender = true;
            }
            if (changes.dubLiveVoiceMode && changes.dubLiveVoiceMode.newValue !== undefined) {
                const nv = changes.dubLiveVoiceMode.newValue;
                state.dubLiveVoiceMode = (nv === 'charon' || nv === 'aoede') ? nv : 'auto_studio';
                shouldRender = true;
            }
            if (changes.dubLiveModel && changes.dubLiveModel.newValue !== undefined) {
                state.dubLiveModel = normalizeDubLiveModelVal(changes.dubLiveModel.newValue);
                shouldRender = true;
            }
            if (changes.dubLiveScriptMode && changes.dubLiveScriptMode.newValue !== undefined) {
                state.dubLiveScriptMode = normalizeDubLiveScriptModeVal(changes.dubLiveScriptMode.newValue);
                shouldRender = true;
            }
            if (changes.dubLiveSpeakerCount && changes.dubLiveSpeakerCount.newValue !== undefined) {
                state.dubLiveSpeakerCount = normalizeDubLiveSpeakerCountVal(changes.dubLiveSpeakerCount.newValue);
                shouldRender = true;
            }
            if (changes.dualEnabled && changes.dualEnabled.newValue !== undefined) {
                state.dualEnabled = Boolean(changes.dualEnabled.newValue);
                shouldRender = true;
            }
            if (changes.dualLang && changes.dualLang.newValue !== undefined) {
                state.dualLang = normalizeDualLang(changes.dualLang.newValue, state.targetLang);
                shouldRender = true;
            }
            if (changes.dualOrder && changes.dualOrder.newValue !== undefined) {
                state.dualOrder = normalizeDualOrder(changes.dualOrder.newValue);
                shouldRender = true;
            }
            if (changes.subtitleMode && changes.subtitleMode.newValue !== undefined && ['karaoke', 'plain'].includes(changes.subtitleMode.newValue)) {
                state.subtitleMode = changes.subtitleMode.newValue;
                shouldRender = true;
            }
            if (changes.fontSize && changes.fontSize.newValue !== undefined) {
                state.fontSize = Math.min(56, Math.max(14, Number(changes.fontSize.newValue) || 24));
                shouldRender = true;
            }
            if (changes.stripSoundTags && changes.stripSoundTags.newValue !== undefined) {
                state.stripSoundTags = changes.stripSoundTags.newValue !== false;
                shouldRender = true;
            }
            if (changes.continuationEllipsis && changes.continuationEllipsis.newValue !== undefined) {
                state.continuationEllipsis = Boolean(changes.continuationEllipsis.newValue);
                shouldRender = true;
            }
            if (changes.wordLookupEnabled && changes.wordLookupEnabled.newValue !== undefined) {
                state.wordLookupEnabled = Boolean(changes.wordLookupEnabled.newValue);
                shouldRender = true;
            }
            if (changes.dubPerformanceMode && changes.dubPerformanceMode.newValue !== undefined) {
                state.dubPerformanceMode = Boolean(changes.dubPerformanceMode.newValue);
                shouldRender = true;
            }
            if (changes.autoSkipSameLang && changes.autoSkipSameLang.newValue !== undefined) {
                state.autoSkipSameLang = changes.autoSkipSameLang.newValue !== false;
                shouldRender = true;
            }
            if (changes.dubDuckLevel && changes.dubDuckLevel.newValue !== undefined) {
                state.dubDuckLevel = (globalThis.FixYtSubHelpers && typeof globalThis.FixYtSubHelpers.normalizeDuckLevel === 'function')
                    ? globalThis.FixYtSubHelpers.normalizeDuckLevel(changes.dubDuckLevel.newValue)
                    : Math.max(0, Math.min(50, Math.round(Number(changes.dubDuckLevel.newValue) || 15)));
                shouldRender = true;
            }
            if (changes.dubMaleOrder && changes.dubMaleOrder.newValue !== undefined) {
                state.dubMaleOrder = normalizeDubVoiceOrder(changes.dubMaleOrder.newValue, 'male');
                shouldRender = true;
            }
            if (changes.dubFemaleOrder && changes.dubFemaleOrder.newValue !== undefined) {
                state.dubFemaleOrder = normalizeDubVoiceOrder(changes.dubFemaleOrder.newValue, 'female');
                shouldRender = true;
            }
            if (changes.dubVolume && changes.dubVolume.newValue !== undefined) {
                state.dubVolume = Math.min(200, Math.max(50, Math.round(Number(changes.dubVolume.newValue) || 100)));
                shouldRender = true;
            }
            if (shouldRender) render();
        });
    });
})();
