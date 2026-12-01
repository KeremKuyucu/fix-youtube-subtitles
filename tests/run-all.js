#!/usr/bin/env node
'use strict';

/**
 * Zero-dependency permanent test & verification suite for Fix YouTube Subtitles.
 * Run with: node tests/run-all.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
let passed = 0;

function test(name, fn) {
    try {
        fn();
        passed++;
        console.log(`  [PASS] ${name}`);
    } catch (err) {
        console.error(`  [FAIL] ${name}`);
        console.error(`         ${err && err.stack ? err.stack : err}`);
        process.exitCode = 1;
    }
}

function loadBrowserScript(relPath, sandbox) {
    const code = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    vm.runInContext(code, sandbox, { filename: relPath });
}

console.log('Running Fix YouTube Subtitles test suite...\n');

// 1. JS syntax check across all first-party scripts
test('Syntax check (node --check) on all first-party JS files', () => {
    const dirs = ['src', 'popup', 'scripts', 'tests'];
    let checked = 0;
    for (const dir of dirs) {
        const absDir = path.join(ROOT, dir);
        if (!fs.existsSync(absDir)) continue;
        for (const name of fs.readdirSync(absDir)) {
            if (!name.endsWith('.js') || name === 'ort.webgpu.min.js') continue;
            const filePath = path.join(absDir, name);
            execFileSync(process.execPath, ['--check', filePath], { stdio: 'pipe' });
            checked++;
        }
    }
    assert.ok(checked >= 12, `Expected at least 12 JS files checked, got ${checked}`);
});

// 2. Zero innerHTML security check (CWS / AMO compliance)
test('Zero innerHTML usage across extension source files', () => {
    const dirs = ['src', 'popup'];
    for (const dir of dirs) {
        const absDir = path.join(ROOT, dir);
        for (const name of fs.readdirSync(absDir)) {
            if (!name.endsWith('.js') || name === 'ort.webgpu.min.js') continue;
            const text = fs.readFileSync(path.join(absDir, name), 'utf8');
            assert.strictEqual(
                /\binnerHTML\b/.test(text),
                false,
                `Disallowed innerHTML reference found in ${dir}/${name}`
            );
        }
    }
});

// 3. Manifest parity & script existence check
test('Manifest parity and declared content_scripts existence', () => {
    const { validateManifestParity } = require(path.join(ROOT, 'scripts', 'build-packages.js'));
    const chromeM = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
    const firefoxM = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.firefox.json'), 'utf8'));
    validateManifestParity(chromeM, firefoxM);

    for (const [label, manifest] of [['chrome', chromeM], ['firefox', firefoxM]]) {
        for (const cs of manifest.content_scripts || []) {
            for (const jsFile of cs.js || []) {
                assert.ok(
                    fs.existsSync(path.join(ROOT, jsFile)),
                    `Missing content script in ${label} manifest: ${jsFile}`
                );
            }
            for (const cssFile of cs.css || []) {
                assert.ok(
                    fs.existsSync(path.join(ROOT, cssFile)),
                    `Missing CSS file in ${label} manifest: ${cssFile}`
                );
            }
        }
    }
});

// 4. Diagnostics ring buffer tests
test('Diagnostics ring buffer caps at 30 entries and formats report', () => {
    const diag = require(path.join(ROOT, 'src', 'diagnostics.js'));
    diag.clear();
    for (let i = 0; i < 45; i++) {
        diag.record('test', `event-${i}`, i === 44 ? new Error('boom') : null);
    }
    const entries = diag.getEntries();
    assert.strictEqual(entries.length, 30);
    assert.strictEqual(entries[0].message, 'event-15');
    assert.strictEqual(entries[29].message, 'event-44');
    assert.ok(entries[29].detail.includes('boom'));

    const report = diag.formatReport({ version: '1.0.8', videoId: 'abc123', lineCount: 120 });
    assert.ok(report.includes('Version: 1.0.8'));
    assert.ok(report.includes('Video ID: abc123'));
    assert.ok(report.includes('event-44'));
});

// 5. Subtitle helpers unit tests
test('Subtitle helpers: continuation ellipsis, ducking clamp, same-lang skip, channel rules, timestamps', () => {
    const h = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));

    const cues = [
        { start: 0, end: 2.0, text: 'Onun bizim diyarımıza neden geldiğini öğrenmem gerek' },
        { start: 2.1, end: 4.5, text: 'çünkü sadece kısa bir süre için geldi.' },
        { start: 5.0, end: 6.5, text: '[Müzik]' }
    ];
    assert.strictEqual(h.isContinuationPair(cues[0], cues[1]), true);
    assert.strictEqual(h.isContinuationPair(cues[1], cues[2]), false);
    assert.strictEqual(h.formatDisplayCueText(cues, 0, true), 'Onun bizim diyarımıza neden geldiğini öğrenmem gerek...');
    assert.strictEqual(h.formatDisplayCueText(cues, 1, true), '...çünkü sadece kısa bir süre için geldi.');
    assert.strictEqual(h.formatDisplayCueText(cues, 0, false), cues[0].text);

    const words = [{ word: 'çünkü', start: 2.1, end: 2.5 }, { word: 'geldi.', start: 2.6, end: 3.0 }];
    const formattedWords = h.applyContinuationEllipsisToWords(cues, 1, words, true);
    assert.strictEqual(formattedWords[0].word, '...çünkü');
    assert.strictEqual(formattedWords[1].word, 'geldi.');

    assert.strictEqual(h.normalizeDuckLevel(-10), 0);
    assert.strictEqual(h.normalizeDuckLevel(80), 50);
    assert.strictEqual(h.normalizeDuckLevel(20), 20);
    assert.strictEqual(h.normalizeDuckLevel('bad'), 15);

    assert.strictEqual(h.shouldAutoSkipSameLang('en-US', 'en', true), true);
    assert.strictEqual(h.shouldAutoSkipSameLang('tr', 'tr-TR', true), true);
    assert.strictEqual(h.shouldAutoSkipSameLang('en', 'tr', true), false);
    assert.strictEqual(h.shouldAutoSkipSameLang('en', 'auto', true), false);
    assert.strictEqual(h.shouldAutoSkipSameLang('en', 'en', false), false);

    assert.strictEqual(h.extractChannelKey('/@CorridorCrew', 'Corridor Crew'), '@corridorcrew');
    assert.strictEqual(h.extractChannelKey('/channel/UC1234567890abcdef', 'Test'), 'uc1234567890abcdef');
    assert.deepStrictEqual(
        h.normalizeChannelRules({ '@foo': 'auto-dub', '@bar': 'default', '@baz': 'invalid' }),
        { '@foo': 'auto-dub' }
    );

    assert.strictEqual(h.formatTimestampMMSS(65), '1:05');
    assert.strictEqual(h.formatTimestampMMSS(3661), '1:01:01');
});

// 6. Word lookup punctuation cleaner (including Turkish Unicode)
test('Word lookup cleaner preserves Turkish/Unicode letters and trims punctuation', () => {
    const wl = require(path.join(ROOT, 'src', 'word-lookup.js'));
    assert.strictEqual(wl.cleanLookupWord('...çünkü,'), 'çünkü');
    assert.strictEqual(wl.cleanLookupWord('"öğrenmem!"'), 'öğrenmem');
    assert.strictEqual(wl.cleanLookupWord('(gerek...)'), 'gerek');
});

// 7. Languages module 18-locale parity & required keys
test('Languages module resolves all 18 UI locales with new feature keys', () => {
    const ctx = vm.createContext({ globalThis: {}, navigator: { language: 'tr-TR' } });
    ctx.globalThis = ctx;
    loadBrowserScript('src/languages.js', ctx);
    const L = ctx.FixYtSubLanguages;
    assert.ok(L && typeof L.getBrowserUiStrings === 'function');
    const tr = L.getBrowserUiStrings();
    for (const key of [
        'btnTranscript', 'transcriptTitle', 'autoSkipSameLangLabel',
        'dubDuckLevelLabel', 'channelRuleLabel', 'diagCopyBtn', 'shortcutsHint',
        'wordLookupTitle', 'wordLookupHint'
    ]) {
        assert.ok(tr[key] && String(tr[key]).trim().length > 0, `Missing TR UI key: ${key}`);
    }
});

// 10. Popup render smoke test (both Plain Chrome & Dubbing manifests)
test('Popup renders cleanly for both Plain and Dubbing manifests with 0 runtime errors', () => {
    const html = fs.readFileSync(path.join(ROOT, 'popup/popup.html'), 'utf8');
    const ids = new Set();
    for (const m of html.matchAll(/id="([^"]+)"/g)) ids.add(m[1]);

    function runRender(perms) {
        function makeEl(id = '') {
            const attrs = {};
            return {
                id, tagName: 'DIV', style: { setProperty() {}, removeProperty() {} }, dataset: {},
                hidden: false, disabled: false, value: '', textContent: '', options: [], children: [],
                classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
                setAttribute(k, v) { attrs[k] = v; },
                removeAttribute(k) { delete attrs[k]; },
                getAttribute(k) { return attrs[k] || null; },
                addEventListener() {},
                appendChild(c) { this.children.push(c); return c; },
                append(...cs) { this.children.push(...cs); },
                querySelector() { return makeEl(); },
                querySelectorAll() { return []; },
                closest() { return null; },
                getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 20 }; }
            };
        }
        const elMap = new Map();
        for (const id of ids) elMap.set(id, makeEl(id));
        const docListeners = {};
        const document = {
            readyState: 'complete',
            body: makeEl('body'),
            documentElement: makeEl('html'),
            getElementById(id) { return elMap.has(id) ? elMap.get(id) : null; },
            querySelector() { return makeEl(); },
            querySelectorAll() { return []; },
            createElement(tag) { const e = makeEl(); e.tagName = tag.toUpperCase(); return e; },
            createDocumentFragment() { return makeEl('frag'); },
            createTextNode(t) { return { textContent: t }; },
            addEventListener(ev, fn) { (docListeners[ev] = docListeners[ev] || []).push(fn); }
        };
        const ctx = vm.createContext({
            console, Promise, setTimeout, clearTimeout, setInterval, clearInterval,
            document,
            window: { addEventListener() {} },
            navigator: { language: 'tr-TR', userAgent: 'Chrome' },
            chrome: {
                runtime: {
                    getManifest: () => ({ version: '1.0.8', permissions: perms }),
                    sendMessage: (_m, cb) => cb && cb({ ok: true }),
                    onMessage: { addListener() {} },
                    lastError: null
                },
                storage: {
                    local: {
                        get: (defs, cb) => cb && cb({ ...defs }),
                        set: (_p, cb) => cb && cb()
                    },
                    onChanged: { addListener() {} }
                },
                tabs: {
                    query: (_q, cb) => cb && cb([{ id: 1, url: 'https://www.youtube.com/watch?v=abc' }]),
                    sendMessage: (_id, _m, cb) => cb && cb({ onWatchPage: true, hasSubs: false })
                },
                permissions: { contains: (_p, cb) => cb && cb(true) }
            }
        });
        ctx.globalThis = ctx;
        ctx.self = ctx;
        for (const f of ['src/browser-compat.js', 'src/languages.js', 'src/diagnostics.js', 'src/subtitle-helpers.js', 'popup/popup.js']) {
            loadBrowserScript(f, ctx);
        }
        for (const fn of (docListeners.DOMContentLoaded || [])) fn();
        return elMap;
    }

    const dubEls = runRender(['storage', 'offscreen']);
    const plainEls = runRender(['storage']);
    assert.ok(dubEls.get('popWordLookupToggle'));
    assert.ok(plainEls.get('popWordLookupToggle'));
});

// 11. Regression guard: free-only word lookup & no broken references
test('Regression guards: free-only word lookup and valid helper references', () => {
    const bgSrc = fs.readFileSync(path.join(ROOT, 'src/background.js'), 'utf8');
    const lookupBody = bgSrc.slice(bgSrc.indexOf('async function handleLookupWord'), bgSrc.indexOf('async function handleClearModelCache'));
    assert.strictEqual(lookupBody.includes('callGeminiWithFailover'), false, 'Word lookup must not call Gemini API');
    assert.ok(lookupBody.includes('translate.googleapis.com/translate_a/single'), 'Word lookup should use free translate endpoint');

    const contentSrc = fs.readFileSync(path.join(ROOT, 'src/content.js'), 'utf8');
    assert.strictEqual(contentSrc.includes('loadDualSecondaryTrack'), false, 'Broken loadDualSecondaryTrack reference found');
    assert.ok(contentSrc.includes('activePaceOwner'), 'Gemini queue must serialize via activePaceOwner on RPM wait');
    assert.ok(contentSrc.includes('missingIndices'), 'Gemini queue must retry dropped cue IDs');
    assert.ok(contentSrc.includes('Split batch'), 'Gemini queue must split large batches on parse_error');

    const popupSrc = fs.readFileSync(path.join(ROOT, 'popup/popup.js'), 'utf8');
    assert.strictEqual(popupSrc.includes('supportsVoiceDubbing'), false, 'Undeclared supportsVoiceDubbing reference in popup.js');
});

// 8. Segmenter restructuring & SRT export
test('Segmenter restructures json3 events and builds valid SRT', () => {
    const ctx = vm.createContext({ globalThis: {}, navigator: { language: 'en-US' } });
    ctx.globalThis = ctx;
    loadBrowserScript('src/languages.js', ctx);
    loadBrowserScript('src/segmenter.js', ctx);
    const seg = ctx.FixYtSubSegmenter;
    const profile = ctx.FixYtSubLanguages.getLangProfile('en');
    const json3 = {
        events: [
            { tStartMs: 1000, dDurationMs: 2500, segs: [{ utf8: 'Hello world.' }] },
            { tStartMs: 4000, dDurationMs: 2500, segs: [{ utf8: 'This is a clean test.' }] }
        ]
    };
    const res = seg.restructureJson3Subtitles(json3, profile, { stripSoundTags: true });
    assert.ok(Array.isArray(res.cues) && res.cues.length >= 2);
    const srt = seg.buildSrtFromCues(res.cues);
    assert.ok(srt.includes('00:00:01,000 -->'));
    assert.ok(srt.includes('Hello world.'));
});

// 9. Supertonic Turkish frontend normalization
test('Supertonic Turkish frontend normalizes numbers/acronyms cleanly', () => {
    const fe = require(path.join(ROOT, 'src', 'supertonic-frontend.js'));
    assert.ok(fe && typeof fe.preprocessSupertonicText === 'function');
    assert.ok(typeof fe.expandTurkishNumbers === 'function');
    const out = fe.preprocessSupertonicText('AI ile %50 hızlandı.', 'tr');
    assert.ok(typeof out === 'string' && out.length > 0);
    assert.ok(fe.expandTurkishNumbers('2026 yılında').includes('iki bin yirmi altı'));
});

console.log(`\nSummary: ${passed} test groups passed${process.exitCode ? ' (with failures)' : ''}.`);
