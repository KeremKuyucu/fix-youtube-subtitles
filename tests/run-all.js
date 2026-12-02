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
const asyncJobs = [];

function test(name, fn) {
    try {
        const ret = fn();
        if (ret && typeof ret.then === 'function') {
            asyncJobs.push(
                ret.then(() => {
                    passed++;
                    console.log(`  [PASS] ${name}`);
                }).catch((err) => {
                    console.error(`  [FAIL] ${name}`);
                    console.error(`         ${err && err.stack ? err.stack : err}`);
                    process.exitCode = 1;
                })
            );
            return;
        }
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

// 12. Hybrid AI Speaker Hints & Contamination-Guarded Anchor Memory tests
test('Hybrid AI speaker hints: description compaction, contamination guard, tie-break & [belirsiz] memory', () => {
    const hints = require(path.join(ROOT, 'src/ai-speaker-hints.js'));
    const rawDesc = [
        'Today we are joined by Weta Digital VFX supervisor Matt Aitken to react to Avengers: Endgame!',
        '00:00 Intro',
        '01:29 Final Battle',
        'Subscribe for more: https://youtube.com/corridorcrew',
        'Follow us on Instagram @corridorcrew #vfx #marvel',
        'Sponsored by Squarespace - use code CORRIDOR for 10% off.'
    ].join('\n');
    const compact = hints.extractCompactVideoDescription(rawDesc, 360);
    assert.ok(compact.includes('Matt Aitken'), 'Guest name should be preserved');
    assert.strictEqual(compact.includes('https://'), false, 'URLs must be stripped');
    assert.strictEqual(compact.includes('Squarespace'), false, 'Sponsor boilerplate must be stripped');
    assert.strictEqual(compact.includes('01:29'), false, 'Timestamps must be stripped');
    assert.ok(compact.length <= 360);

    assert.strictEqual(hints.normalizeAiSpeakerTag('m2'), 'M2');
    assert.strictEqual(hints.normalizeAiSpeakerTag('[F1]'), 'F1');
    assert.strictEqual(hints.normalizeAiSpeakerTag('skip'), 'SKIP');
    assert.strictEqual(hints.normalizeAiSpeakerTag('belirsiz'), '');
    assert.strictEqual(hints.normalizeAiSpeakerTag('?'), '');
    assert.strictEqual(hints.parseTagGender('M2'), 'male');
    assert.strictEqual(hints.parseTagGender('F1'), 'female');
    assert.strictEqual(hints.parseTagGender('S1'), null);
    assert.strictEqual(hints.parseTagGender('SKIP'), null);
    assert.strictEqual(hints.isSportsMatchVideo('Reacting to NBA Playoffs Game 7 Highlights', 'HoopsGuy', ''), true);
    assert.strictEqual(hints.isSportsMatchVideo('Fenerbahçe Galatasaray Derbi Maç Özeti Tepki', 'Futbol', ''), true);
    assert.strictEqual(hints.isSportsMatchVideo('Crazy Red Card & Penalty Shootout Reaction!', 'ReactionGuy', ''), true);
    assert.strictEqual(hints.isSportsMatchVideo('VFX Artists React to AVENGERS ENDGAME', 'Corridor Crew', 'Matt Aitken'), false);
    assert.strictEqual(hints.isSportsMatchVideo('VFX Artists React to Red Card Scene ft. Phil Tippett', 'Corridor Crew', 'Working overtime on CGI'), false);
    assert.strictEqual(hints.isSportsMatchVideo('Gift Basket Unboxing Highlights vs Budget', 'TechReviewer', 'No foul play here'), false);

    // Helper: create deterministic orthogonal 16-dim unit vectors for 3 distinct speakers
    const makeVec = (seedIdx, noise = 0) => {
        const v = new Float32Array(16);
        v[seedIdx * 4] = 1.0;
        v[seedIdx * 4 + 1] = 0.25 + noise;
        let n = 0;
        for (let i = 0; i < 16; i++) n += v[i] * v[i];
        n = Math.sqrt(n);
        for (let i = 0; i < 16; i++) v[i] /= n;
        return v;
    };
    const mixVec = (a, wa, b, wb) => {
        const v = new Float32Array(16);
        let n = 0;
        for (let i = 0; i < 16; i++) {
            v[i] = a[i] * wa + b[i] * wb;
            n += v[i] * v[i];
        }
        n = Math.sqrt(n);
        for (let i = 0; i < 16; i++) v[i] /= n;
        return v;
    };

    const nikoVec = makeVec(0, 0.0);
    const wrenVec = makeVec(1, 0.0);
    const mattVec = makeVec(2, 0.0);

    const speakers = [
        { uid: 1, id: 'm1', gender: 'male', centroid: nikoVec, exemplars: [nikoVec] },
        { uid: 2, id: 'm2', gender: 'male', centroid: wrenVec, exemplars: [wrenVec] },
        { uid: 3, id: 'm3', gender: 'male', centroid: mattVec, exemplars: [mattVec] }
    ];

    const mem = new hints.AiSpeakerAnchorMemory();

    // Pure anchor: M2 consistently belongs to Matt (uid 3)
    mem.observeAcoustic('M2', makeVec(2, 0.02), 120, 3, 0.85, 10);
    mem.observeAcoustic('M2', makeVec(2, -0.02), 110, 3, 0.88, 11);
    mem.bindConfirmedClusters(speakers);
    const mattAnchor = mem.anchors.get('M2');
    assert.strictEqual(mattAnchor.verified, true);
    assert.strictEqual(mattAnchor.contaminated, false);
    assert.strictEqual(mattAnchor.lockedClusterUid, 3);

    // Contaminated anchor: AI wrongly puts both Niko & Wren under "M1"
    mem.observeAcoustic('M1', makeVec(0, 0.01), 100, 1, 0.82, 20);
    mem.observeAcoustic('M1', makeVec(1, 0.01), 100, 2, 0.82, 21);
    mem.observeAcoustic('M1', makeVec(1, -0.01), 100, 2, 0.84, 22);
    const hostAnchor = mem.anchors.get('M1');
    assert.strictEqual(hostAnchor.contaminated, true, 'Merged hosts under M1 must trigger contamination guard');
    assert.strictEqual(hostAnchor.lockedClusterUid, 0, 'Contaminated tag must never lock to a cluster');

    // Test 1: Noisy gray-zone short clip slightly leaning Niko (0.50) vs Matt (0.44), tagged M2 -> AI anchor resolves Matt!
    const noisyMatt = mixVec(nikoVec, 0.50, mattVec, 0.44);
    const resTie = mem.resolveClusterAssignment('M2', speakers, noisyMatt, { dur: 0.75, isClean: false });
    assert.strictEqual(resTie.cluster.uid, 3, 'Verified AI anchor should win noisy gray-zone tie-break');
    assert.strictEqual(resTie.usedAiHint, true);

    // Test 2: Clear acoustic monologue by Niko wrongly tagged M2 -> acoustic wins (never overruled!)
    const resClear = mem.resolveClusterAssignment('M2', speakers, nikoVec, { dur: 2.5, isClean: true });
    assert.strictEqual(resClear.cluster.uid, 1, 'Clear acoustic voice must never be overruled by AI tag');
    assert.strictEqual(resClear.usedAiHint, false);

    // Test 3: Micro-clip with NO acoustic embedding (normEmb=null) tagged M2 -> locked anchor recovers Matt!
    const resNoEmb = mem.resolveClusterAssignment('M2', speakers, null, { dur: 0.3, isClean: false });
    assert.strictEqual(resNoEmb.cluster.uid, 3, 'Locked anchor should recover speaker on zero-embedding micro-clip');

    // Test 4: Contaminated tag M1 on Wren's clear voice -> keeps Wren (uid 2), never pulls to Niko!
    const resWren = mem.resolveClusterAssignment('M1', speakers, wrenVec, { dur: 1.5, isClean: true });
    assert.strictEqual(resWren.cluster.uid, 2, 'Contaminated tag must preserve acoustic host separation');
    // Even though M1 is contaminated across Niko+Wren, Wren's cluster (uid 2) STILL preserves its male gender vote!
    const wrenGenderPrior = mem.getSoftGenderPriorForCluster(2);
    assert.ok(wrenGenderPrior && wrenGenderPrior.gender === 'male', 'Contaminated male tag must still preserve per-cluster male gender vote');
    assert.ok(mem.getDebugSummary().includes('M1(') && mem.getDebugSummary().includes('M2('));

    // Test 4b: Thin-voiced male (borderline ECAPA score +0.18) stays MALE when AI votes male via LookaheadSpeakerClusterer
    const sdCtx = vm.createContext({ console, Math, Float32Array, Int32Array, Map, Set, Array, Object, Number, String, Boolean });
    sdCtx.globalThis = sdCtx;
    sdCtx.self = sdCtx;
    loadBrowserScript('src/ai-speaker-hints.js', sdCtx);
    loadBrowserScript('src/speaker-detector.js', sdCtx);
    const clAuto = new sdCtx.FixYtSubSpeakerDetector.LookaheadSpeakerClusterer('m1', null, 'auto');
    const thinMaleWin = [
        { unitIdx: 0, startSec: 0, endSec: 3, dur: 3, cleanSec: 2.8, isClean: true, framesT: 240, emb: wrenVec, aiSpeakerTag: 'M1', f0Hz: 158 },
        { unitIdx: 1, startSec: 3.1, endSec: 6.1, dur: 3, cleanSec: 2.8, isClean: true, framesT: 240, emb: wrenVec, aiSpeakerTag: 'M1', f0Hz: 160 },
        { unitIdx: 2, startSec: 6.2, endSec: 9.2, dur: 3, cleanSec: 2.8, isClean: true, framesT: 240, emb: wrenVec, aiSpeakerTag: 'M1', f0Hz: 162 }
    ];
    clAuto.processWindow(thinMaleWin);
    assert.strictEqual(clAuto.speakers.length, 1);
    // Feed borderline female ECAPA logit (+2.25 -> raw neural score ~+0.50, reproducing real u3 log)
    clAuto.applyNeuralGender(clAuto.speakers[0].uid, 2.25, 3.0);
    assert.strictEqual(clAuto.speakers[0].gender, 'male', 'Thin-voiced male (sc=0.50) tagged M1 must stay male');
    assert.ok(clAuto.getDebugSummary().includes('clusters=['), 'LookaheadSpeakerClusterer must expose debug summary');

    // Genuine female voice (strong ECAPA logit +3.3 -> score ~+0.98) stays female even if tagged M1
    const clFem = new sdCtx.FixYtSubSpeakerDetector.LookaheadSpeakerClusterer('m1', null, 'auto');
    clFem.processWindow([
        { unitIdx: 0, startSec: 0, endSec: 3, dur: 3, cleanSec: 2.8, isClean: true, framesT: 240, emb: mattVec, aiSpeakerTag: 'M1', f0Hz: 225 },
        { unitIdx: 1, startSec: 3.1, endSec: 6.1, dur: 3, cleanSec: 2.8, isClean: true, framesT: 240, emb: mattVec, aiSpeakerTag: 'M1', f0Hz: 230 },
        { unitIdx: 2, startSec: 6.2, endSec: 9.2, dur: 3, cleanSec: 2.8, isClean: true, framesT: 240, emb: mattVec, aiSpeakerTag: 'M1', f0Hz: 228 }
    ]);
    clFem.applyNeuralGender(clFem.speakers[0].uid, 3.3, 3.0);
    assert.strictEqual(clFem.speakers[0].gender, 'female', 'Strong female neural voice (sc~0.98) must remain female');

    // Test 5: Uncertain ("[belirsiz]", '') tag uses accumulated verified anchor memory
    const mattSlightlyNoisy = mixVec(mattVec, 0.52, makeVec(3, 0), 0.85);
    const resUnknown = mem.resolveClusterAssignment('', speakers, mattSlightlyNoisy, { dur: 1.0, isClean: false });
    assert.strictEqual(resUnknown.cluster.uid, 3, 'Uncertain cue should match verified Matt anchor');

    // Roster-only cast gender fallback: even with 0 per-cue tags, all-male roster guards thin-voiced male u3 (sc=0.46)
    const clRoster = new sdCtx.FixYtSubSpeakerDetector.LookaheadSpeakerClusterer('m1', null, 'auto');
    clRoster.aiAnchorMemory.setRosterHint('M1=Host; M2=Matt Aitken');
    clRoster.processWindow([
        { unitIdx: 0, startSec: 0, endSec: 3, dur: 3, cleanSec: 2.8, isClean: true, framesT: 240, emb: wrenVec, aiSpeakerTag: '', f0Hz: 158 },
        { unitIdx: 1, startSec: 3.1, endSec: 6.1, dur: 3, cleanSec: 2.8, isClean: true, framesT: 240, emb: wrenVec, aiSpeakerTag: '', f0Hz: 160 }
    ]);
    clRoster.applyNeuralGender(clRoster.speakers[0].uid, 2.16, 3.0); // raw score ~+0.46
    assert.strictEqual(clRoster.speakers[0].gender, 'male', 'All-male roster must protect thin-voiced male even when cue tags are empty');

    // Test 6: Strict gate, structured responseSchema & shared roster propagation check
    const bgSrc = fs.readFileSync(path.join(ROOT, 'src/background.js'), 'utf8');
    assert.ok(bgSrc.includes('includeSpeakerTags'), 'background.js must gate speaker tags strictly behind includeSpeakerTags');
    assert.ok(bgSrc.includes('responseSchema'), 'background.js must enforce responseSchema when includeSpeakerTags is active');
    assert.ok(bgSrc.includes('Known speaker roster'), 'background.js must propagate shared speakerRoster across batches');
    assert.ok(bgSrc.includes('numId === -1'), 'background.js must parse optional id=-1 roster metadata item');
    const contentSrc = fs.readFileSync(path.join(ROOT, 'src/content.js'), 'utf8');
    assert.ok(contentSrc.includes('function shouldRequestAiSpeakerTags()'), 'content.js must gate speaker tag requests on dubAutoVoice');
    assert.ok(contentSrc.includes('sharedSpeakerRoster'), 'content.js must pass sharedSpeakerRoster to parallel background batches');
    assert.ok(contentSrc.includes('downloadAiAnalysisReport'), 'content.js must expose full .txt analysis log export');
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

// 9. Supertonic Turkish frontend normalization & TTS-only English phonetics
test('Supertonic Turkish frontend normalizes numbers, English words, and all acronyms cleanly', () => {
    const fe = require(path.join(ROOT, 'src', 'supertonic-frontend.js'));
    assert.ok(fe && typeof fe.preprocessSupertonicText === 'function');
    assert.ok(typeof fe.expandTurkishNumbers === 'function');
    assert.ok(typeof fe.normalizeTurkishTtsText === 'function');
    const out = fe.preprocessSupertonicText('AI ile %50 hızlandı.', 'tr');
    assert.ok(typeof out === 'string' && out.normalize('NFC').includes('ey ay ile yüzde elli'), out);
    assert.ok(fe.expandTurkishNumbers('2026 yılında').includes('iki bin yirmi altı'));

    // Acronyms, units, alphanumeric codes, apostrophe suffixes & general English G2P
    const rtx = fe.normalizeTurkishTtsText("RTX 4090 ile 4K 120fps CGI render ve 16GB'lık RAM.");
    assert.ok(rtx.includes('ar ti eks dört bin doksan'), rtx);
    assert.ok(rtx.includes('dört ka yüz yirmi ef pi es si ci ay rendır'), rtx);
    assert.ok(rtx.includes('on altı cigabaytlık rem'), rtx);

    const yt = fe.normalizeTurkishTtsText("YouTube'da VFX'in NBA'deki workflow'u, XLR mikrofon ve HDRI.");
    assert.ok(yt.includes('yutubda vi ef eksin en bi eydeki vörkflovu'), yt);
    assert.ok(yt.includes('eks el ar') && yt.includes('eyç di ar ay'), yt);

    const tech = fe.normalizeTurkishTtsText('Next.js, C++, C#, U.S.A., Ph.D., screenshot ve walkthrough.');
    assert.ok(tech.includes('nekst cey es') && tech.includes('si plas plas') && tech.includes('si şarp'), tech);
    assert.ok(tech.includes('yu es ey') && tech.includes('pi eyç di'), tech);
    assert.ok(tech.includes('skrinşot') && tech.includes('voktru'), tech);

    // Zero false positives on native Turkish words; Turkish acronyms & ALL-CAPS shouting normalize cleanly for TTS
    const nativeTr = 'Koordinat, kooperatif, ithalat, cephe, tahta, şüphe, müthiş, teorem, reaksiyon.';
    assert.strictEqual(fe.normalizeTurkishTtsText(nativeTr), nativeTr);
    const trAcr = fe.normalizeTurkishTtsText('TBMM, THY, TFF, KDV, ÖSYM ve TÜBİTAK.');
    assert.strictEqual(trAcr, 'te be me me, te he ye, te fe fe, ka de ve, ö se ye me ve tübitak.');
    const shoutTr = fe.normalizeTurkishTtsText('BUNU NASIL YAPABİLİRSİNİZ Kİ?');
    assert.strictEqual(shoutTr, 'bunu nasıl yapabilirsiniz ki?');
    const mixedShout = fe.normalizeTurkishTtsText('Bu GERÇEKTEN İNANILMAZ bir SAHNE!');
    assert.strictEqual(mixedShout, 'Bu gerçekten inanılmaz bir sahne!');
    const gow = fe.normalizeTurkishTtsText('Hiçbir şey God of War oynamaya benzemez.');
    assert.strictEqual(gow, 'Hiçbir şey gad of vor oynamaya benzemez.');
    assert.strictEqual(fe.normalizeTurkishTtsText("Tom ve Simon'a Brad Bird anlattı."), 'Tom ve saymına bred börd anlattı.');
    assert.strictEqual(fe.normalizeTurkishTtsText("İnkrédıblsın dönemindeki Cgi insana bakarsanız."), 'İnkredıblsın dönemindeki si ci ay insana bakarsanız.');

    // 15,000-entry zero-collision lexicon + pop-culture phrases + Turkish protection
    const lex = require(path.join(ROOT, 'src', 'tr-tts-lexicon.js'));
    assert.ok(lex && Object.keys(lex).length >= 10000, 'Extended TTS lexicon must have >= 10,000 entries');
    assert.strictEqual(
        fe.normalizeTurkishTtsText('Brad, Cylon ve Simon dün Red Dead Redemption ile Star Wars oynadı.'),
        'bred, saylon ve saymın dün red ded ridempşın ile star vors oynadı.'
    );
    assert.strictEqual(
        fe.normalizeTurkishTtsText('Real Madrid ile Manchester United maçında Leicester stadyumu doldu.'),
        'real madrid ile mençestır yunaytıd maçında lestır stadyumu doldu.'
    );
    const trSafe = 'Salon, metal, normal, alan, kamyon, film, spor, plan ve bar kelimeleri Türkçe kalmalı.';
    assert.strictEqual(fe.normalizeTurkishTtsText(trSafe), trSafe);

    // Apostrophe smoothing, Turkish ABD/AB/BM acronyms, letter+number codes, and phonetic overrides
    assert.strictEqual(
        fe.normalizeTurkishTtsText("ABD yayınında Saylon'ları, U-87 ve U87ye ile Blood Moore War."),
        'a be de yayınında Saylonları, u seksen yedi ve U seksen yediye ile blad mur vor.'
    );
    assert.strictEqual(fe.normalizeTurkishTtsText('Orman ve Aman kelimeleri korunmalı.'), 'Orman ve Aman kelimeleri korunmalı.');

    // Algorithmic number expansion: US comma thousands, TR dot thousands, mixed decimals, suffixes, zero trailing-zero bug
    assert.strictEqual(fe.normalizeTurkishTtsText('Tam 24,600 adet ve 24,000 kişi.'), 'Tam yirmi dört bin altı yüz adet ve yirmi dört bin kişi.');
    assert.strictEqual(fe.normalizeTurkishTtsText("Toplam 1,250,000 ve $24,600.50 ile 24,600'ü."), 'Toplam bir milyon iki yüz elli bin ve yirmi dört bin altı yüz virgül elli dolar ile yirmi dört bin altı yüzü.');
    assert.strictEqual(fe.normalizeTurkishTtsText('Fiyat 24.600,50 TL, oran %24,5 ve 0,05 ile 0,500.'), 'Fiyat yirmi dört bin altı yüz virgül elli türk lirası, oran yüzde yirmi dört virgül beş ve sıfır virgül sıfır beş ile sıfır virgül beş.');

    // Strict idempotency
    const once = fe.normalizeTurkishTtsText("FrameRate'i 240fps'e çıkarıp PlayStation'da 3D'de lighting yaptık ve 24,600 kişi izledi.");
    assert.strictEqual(fe.normalizeTurkishTtsText(once), once);

    // Agglutinative attached Turkish suffixes WITHOUT apostrophe (names, brands, tech, verbs, acronyms, alphanum, units, phrases)
    assert.strictEqual(
        fe.normalizeTurkishTtsText('Daniel Greystone, Cylonları şirketini ele geçirmek'),
        'denyıl greyston, saylonları şirketini ele geçirmek'
    );
    assert.strictEqual(
        fe.normalizeTurkishTtsText('Cylonlar, Cylonların, Cylonlarındaki, Cylonu, Cylonca, Cyloncu ve cylonları.'),
        'saylonlar, saylonların, saylonlarındaki, saylonu, saylonca, sayloncu ve saylonları.'
    );
    assert.strictEqual(
        fe.normalizeTurkishTtsText('CYLONLARI DURDURUN!'),
        'saylonları durdurun!'
    );
    assert.strictEqual(
        fe.normalizeTurkishTtsText('YouTubeda PlayStationı ve Netflixte iPhoneu ile İncrediblesı izledik.'),
        'yutubda pleysteyşını ve netflikste ayfonu ile inkredıbılsı izledik.'
    );
    assert.strictEqual(
        fe.normalizeTurkishTtsText('shaderları shadersız renderlıyor ve spoilersız wireframeleri DeepLearningde test ediyor.'),
        'şeydırları şeydırsız rendırlıyor ve spoylırsız vayırfreymleri dip lörningde test ediyor.'
    );
    assert.strictEqual(
        fe.normalizeTurkishTtsText('NPCleri GPUsu VFXçiler Cgiları ABDde ABDnin TBMMde XLRlar PS5te 4Kda 3Dyi 16GBlık 60fpste.'),
        'en pi sileri ci pi yusu vi ef eksçiler si ci ayları a be dede a be denin te be me mede eks el arlar pi es beşte dört kada üç deyi on altı cigabaytlık altmış ef pi este.'
    );
    assert.strictEqual(
        fe.normalizeTurkishTtsText("Star Warsları, God of Wara, Battlestar Galacticayı, After Effectste, Game of Thronesu ve vessi.com'a."),
        'star vorsları, gad of vora, betılstar galaktikayı, aftır efektste, geym of tronsu ve vessi nokta koma.'
    );

    // Zero false positives on native Turkish inflected/compound words
    const trHardGuard = 'Hapishane, Hapishanede, Cephane, Ameliyathane, Dershane, Memeliler, Vitesi, Vadinin, Birde, Kullandım, Heyecanlandım, Almanlar, Elemanları, Maceraları, Sitesinde, Videosunu, Momentumu, Eee ve Eveet.';
    assert.strictEqual(fe.normalizeTurkishTtsText(trHardGuard), trHardGuard);

    // Idempotency on complex attached-suffix sentence
    const suffixedOnce = fe.normalizeTurkishTtsText("Daniel Greystone, Cylonları YouTubeda NPCleri PS5te ChatGPTde Star Warsları vessi.com'a");
    assert.strictEqual(fe.normalizeTurkishTtsText(suffixedOnce), suffixedOnce);
});

// 10. Isochronous dubbing prompt, AI hidden phonetic field ("p") & Per-Speaker Tempo tracking / scaling
test('Isochronous dubbing prompt, AI hidden phonetics, and per-speaker tempo work cleanly', () => {
    const fe = require(path.join(ROOT, 'src', 'supertonic-frontend.js'));
    const spkMod = require(path.join(ROOT, 'src', 'speaker-detector.js'));
    const bgSrc = fs.readFileSync(path.join(ROOT, 'src/background.js'), 'utf8');
    const contentSrc = fs.readFileSync(path.join(ROOT, 'src/content.js'), 'utf8');
    const offscreenSrc = fs.readFileSync(path.join(ROOT, 'src/tts-offscreen.js'), 'utf8');

    assert.ok(bgSrc.includes('Voice dubbing timing (isochronous)'), 'background.js must include isochronous rule when dubbingMode is active');
    assert.ok(bgSrc.includes('Spoken TTS phonetic field "p"'), 'background.js must include hidden Turkish phonetic field "p" for Turkish dubbing');
    assert.ok(bgSrc.includes('spokenTexts[numId] = cleanedP'), 'background.js must extract and validate spokenTexts');
    assert.ok(bgSrc.includes('NON_LATIN_TTS_RE'), 'background.js must reject hallucinated CJK/non-Latin scripts in "p"');
    assert.ok(contentSrc.includes('dubMode') || contentSrc.includes('dubbingMode: dubbingModeNow'), 'content.js must pass dubbingMode to Gemini translation batch');
    assert.ok(contentSrc.includes('c.spokenText'), 'content.js must feed hidden c.spokenText into dubbing units while keeping c.text on screen');
    assert.ok(contentSrc.includes('speakerTempo: activeTempo'), 'content.js must pass speakerTempo to DUB_PLAY');
    assert.ok(offscreenSrc.includes('normalizeSpeakerTempo'), 'tts-offscreen.js must normalize and apply speakerTempo');

    // Per-speaker tempo separation: fast speaker (>1.03) vs calm/slow speaker (<0.97)
    const makeVec = (idx) => {
        const v = new Float32Array(16);
        v[idx * 4] = 1.0;
        return v;
    };
    const fastVec = makeVec(0);
    const slowVec = makeVec(1);
    const cl = new spkMod.LookaheadSpeakerClusterer('m1', 'male');
    cl.processWindow([
        { unitIdx: 0, startSec: 0, endSec: 2.5, dur: 2.5, cleanSec: 2.4, isClean: true, framesT: 220, emb: fastVec, speechRateCps: 22.5 },
        { unitIdx: 1, startSec: 3, endSec: 5.5, dur: 2.5, cleanSec: 2.4, isClean: true, framesT: 220, emb: fastVec, speechRateCps: 21.8 },
        { unitIdx: 2, startSec: 6, endSec: 8.5, dur: 2.5, cleanSec: 2.4, isClean: true, framesT: 220, emb: slowVec, speechRateCps: 10.5 },
        { unitIdx: 3, startSec: 9, endSec: 11.5, dur: 2.5, cleanSec: 2.4, isClean: true, framesT: 220, emb: slowVec, speechRateCps: 11.0 }
    ]);
    assert.strictEqual(cl.speakers.length, 2);
    const fastSpk = cl.speakers[0];
    const slowSpk = cl.speakers[1];
    assert.ok(fastSpk.tempoScale > 1.03 && fastSpk.tempoScale <= 1.10, `Expected fast speaker tempoScale > 1.03, got ${fastSpk.tempoScale}`);
    assert.ok(slowSpk.tempoScale < 0.97 && slowSpk.tempoScale >= 0.92, `Expected slow speaker tempoScale < 0.97, got ${slowSpk.tempoScale}`);

    // Duration factor respects tempoScale when window has headroom, and still compresses safely when tight
    const factorSlow = fe.computeSupertonicDurationFactor(2.4, 4.0, 0, slowSpk.tempoScale);
    const factorFast = fe.computeSupertonicDurationFactor(2.4, 4.0, 0, fastSpk.tempoScale);
    assert.ok(factorSlow > fe.BASE_DURATION_FACTOR, `Slow speaker should get relaxed duration factor: ${factorSlow}`);
    assert.ok(factorFast < fe.BASE_DURATION_FACTOR, `Fast speaker should get tighter duration factor: ${factorFast}`);
    const factorTight = fe.computeSupertonicDurationFactor(3.8, 2.0, 0, slowSpk.tempoScale);
    assert.ok(factorTight <= fe.BASE_DURATION_FACTOR, `Tight window must still compress even for slow speaker: ${factorTight}`);
});

// 11. Experimental MDX-Net Vocal Removal STFT/iSTFT (5x1024 mixed-radix) & IPC wiring
test('MDX-Net vocal remover STFT/iSTFT roundtrip and wiring work cleanly', () => {
    const mdx = require(path.join(ROOT, 'src', 'mdx-vocal-remover.js'));
    assert.strictEqual(mdx.MDX_N_FFT, 5120);
    assert.strictEqual(mdx.MDX_HOP, 1024);
    assert.strictEqual(mdx.MDX_DIM_F, 2048);
    assert.strictEqual(mdx.MDX_DIM_T, 256);
    assert.strictEqual(mdx.MDX_CHUNK_SAMPLES, 261120);

    // Full 5.92s stereo STFT -> iSTFT roundtrip accuracy check (< 1e-4)
    const N = mdx.MDX_CHUNK_SAMPLES;
    const L = new Float32Array(N);
    const R = new Float32Array(N);
    for (let i = 0; i < N; i += 1) {
        const t = i / mdx.MDX_SR;
        L[i] = 0.35 * Math.sin(2 * Math.PI * 440 * t) + 0.18 * Math.sin(2 * Math.PI * 1320 * t);
        R[i] = 0.25 * Math.sin(2 * Math.PI * 523.25 * t) + 0.28 * Math.sin(2 * Math.PI * 880 * t);
    }
    const spec = mdx.stftStereoToMdxTensor(L, R);
    assert.strictEqual(spec.length, 4 * mdx.MDX_DIM_F * mdx.MDX_DIM_T);
    const rec = mdx.istftMdxTensorToStereo(spec, N, 1.0);
    let maxErr = 0;
    for (let i = 2048; i < N - 2048; i += 7) {
        maxErr = Math.max(maxErr, Math.abs(rec.left[i] - L[i]), Math.abs(rec.right[i] - R[i]));
    }
    assert.ok(maxErr < 1e-4, `Expected STFT/iSTFT roundtrip error < 1e-4, got ${maxErr}`);

    // Stereo Int16 base64 roundtrip & resampler check
    const res = mdx.resampleStereo(L.subarray(0, 4800), R.subarray(0, 4800), 48000, 44100);
    assert.strictEqual(res.left.length, 4410);
    const b64 = mdx.encodeStereoFloat32ToInt16Base64(res.left.subarray(0, 512), res.right.subarray(0, 512));
    const dec = mdx.decodeStereoInt16Base64ToFloat32(b64);
    assert.strictEqual(dec.left.length, 512);
    assert.ok(Math.abs(dec.left[100] - res.left[100]) < 1e-3);

    // Verify offscreen, background, and content wiring
    const bgSrc = fs.readFileSync(path.join(ROOT, 'src/background.js'), 'utf8');
    const offSrc = fs.readFileSync(path.join(ROOT, 'src/tts-offscreen.js'), 'utf8');
    const contentSrc = fs.readFileSync(path.join(ROOT, 'src/content.js'), 'utf8');
    assert.ok(bgSrc.includes('DUB_MDX_PREPARE') && bgSrc.includes('DUB_MDX_SEPARATE') && bgSrc.includes('DUB_MDX_DISPOSE'));
    assert.ok(offSrc.includes('ensureMdxModel') && offSrc.includes('separateMdxChunk'));
    assert.ok(contentSrc.includes('fysDubVocalRemovalToggle') && contentSrc.includes('syncMdxInstrumentalPlayback'));

    // Verify SPA video-switch guards prevent stale subtitles from bleeding onto new videos
    assert.ok(contentSrc.includes('activeGenerateRunToken') && contentSrc.includes('loadedVideoId'), 'content.js must stamp loadedVideoId and activeGenerateRunToken');
    assert.ok(contentSrc.includes("if (!entryVid || entryVid !== videoId) continue;"), 'getMatchingTimedTextUrl must require exact v= match');
    assert.ok(contentSrc.includes("document.addEventListener('yt-navigate-start', handleYouTubeNavigateStart)"), 'content.js must clear old subtitles on yt-navigate-start');
});

// 12. Perfection audit regressions: phonetics/ordinals, MDX toggle race guards, speaker mode priors, transcript reset & schema efficiency
test('Perfection audit fixes: Ray Gun phonetics, ordinal boundary, speaker prior on mode reset, MDX epoch & resource guards', () => {
    const fe = require(path.join(ROOT, 'src', 'supertonic-frontend.js'));
    assert.strictEqual(fe.normalizeTurkishTtsText("Netflix'te yayınlanacak olan Ray Gun adlı bir filminiz var."), 'netflikste yayınlanacak olan rey gan adlı bir filminiz var.');
    assert.strictEqual(fe.normalizeTurkishTtsText('Ray Gunn, Top Gun ve James Gunn.'), 'rey gan, tap gan ve ceyms gan.');
    assert.strictEqual(fe.normalizeTurkishTtsText("Ray Gun'dan bahsettik."), 'rey gandan bahsettik.');
    assert.strictEqual(fe.normalizeTurkishTtsText('Sayısı 3. Herkes şaşırdı.'), 'Sayısı üç. Herkes şaşırdı.');
    assert.strictEqual(fe.normalizeTurkishTtsText('3. Bölüm başlıyor ve 1990\'lardaki gibi 15:30 buluşması.'), 'üçüncü Bölüm başlıyor ve bin dokuz yüz doksanlardaki gibi on beş otuz buluşması.');
    assert.strictEqual(fe.normalizeTurkishTtsText('Süre 1:15:30 oldu.'), 'Süre bir:on beş:otuz oldu.');
    assert.strictEqual(fe.normalizeTurkishTtsText('En sevdiğim Theory bölümlerinin hangileri olduğu ve Theory Verse.'), 'En sevdiğim tiyori bölümlerinin hangileri olduğu ve tiyori vörs.');
    assert.strictEqual(fe.normalizeTurkishTtsText('Scarface? Scarface Mad Pad mi?'), 'skarfeys? skarfeys med ped mi?');
    assert.strictEqual(fe.normalizeTurkishTtsText('MatPat, Ollie ve Audio ile madde, maden, padişah.'), 'metpet, oli ve odiyo ile madde, maden, padişah.');

    // Speaker gender mode 'auto' roundtrip preserves AI male prior
    const sdCtx = vm.createContext({ console, Math, Float32Array, Int32Array, Map, Set, Array, Object, Number, String, Boolean });
    sdCtx.globalThis = sdCtx;
    sdCtx.self = sdCtx;
    loadBrowserScript('src/ai-speaker-hints.js', sdCtx);
    loadBrowserScript('src/speaker-detector.js', sdCtx);
    const vec = new Float32Array(16);
    vec[0] = 1.0;
    const cl = new sdCtx.FixYtSubSpeakerDetector.LookaheadSpeakerClusterer('m1', null, 'auto');
    cl.processWindow([
        { unitIdx: 0, startSec: 0, endSec: 3, dur: 3, cleanSec: 2.8, isClean: true, framesT: 240, emb: vec, aiSpeakerTag: 'M1', f0Hz: 158 },
        { unitIdx: 1, startSec: 3.1, endSec: 6.1, dur: 3, cleanSec: 2.8, isClean: true, framesT: 240, emb: vec, aiSpeakerTag: 'M1', f0Hz: 160 }
    ]);
    cl.applyNeuralGender(cl.speakers[0].uid, 2.25, 3.0);
    assert.strictEqual(cl.speakers[0].gender, 'male');
    cl.setGenderMode('female');
    assert.strictEqual(cl.speakers[0].gender, 'female');
    cl.setGenderMode('auto');
    assert.strictEqual(cl.speakers[0].gender, 'male', 'Switching back to auto gender must preserve AI male prior');

    // Transcript panel clears stale filter when new empty video cues load
    const trCtx = vm.createContext({
        console,
        document: {
            createElement: (tag) => ({
                tagName: tag.toUpperCase(),
                className: '',
                textContent: '',
                value: '',
                style: {},
                classList: { toggle() {}, add() {}, remove() {} },
                setAttribute() {},
                addEventListener() {},
                append() {},
                appendChild() {}
            }),
            createDocumentFragment: () => ({ appendChild() {} }),
            querySelector: () => null
        }
    });
    trCtx.globalThis = trCtx;
    loadBrowserScript('src/transcript-panel.js', trCtx);
    trCtx.FixYtSubTranscriptPanel.setCues([{ start: 1, text: 'hello' }], []);
    trCtx.FixYtSubTranscriptPanel.setCues([], []);

    // Structural & security assertions for MDX, AI schema, idle cleanup & popup parity
    const bgSrc = fs.readFileSync(path.join(ROOT, 'src/background.js'), 'utf8');
    const offSrc = fs.readFileSync(path.join(ROOT, 'src/tts-offscreen.js'), 'utf8');
    const contentSrc = fs.readFileSync(path.join(ROOT, 'src/content.js'), 'utf8');
    const popupHtml = fs.readFileSync(path.join(ROOT, 'popup/popup.html'), 'utf8');
    assert.ok(bgSrc.includes('DUB_SPEAKER_DISPOSE') && offSrc.includes('SPEAKER_DISPOSE'), 'Disabling auto speaker mode must free speaker worker');
    assert.ok(bgSrc.includes("action === 'MDX_PREPARE' || action === 'MDX_SEPARATE'"), 'MDX requests must refresh offscreen idle unload timer');
    assert.ok(bgSrc.includes('content_blocked'), 'Gemini safety filter responses must fail fast without parse_error retry loops');
    assert.ok(contentSrc.includes('lastTargetInstGain') && contentSrc.includes('appliedDubVocalRemoval'), 'MDX toggle and gain ramps must avoid async races');
    assert.ok(contentSrc.includes("window.location.pathname.match(/\\/(?:shorts|live|embed)\\/([^/?]+)/)"), 'Live & embed YouTube paths must resolve videoId');
    assert.ok(popupHtml.includes('id="popDubVocalRemovalToggle"'), 'Popup must expose AI Vocal Removal toggle for dubbing builds');
});

// 13. Gender precision & toggle startup fixes: sub-octave YIN anti-doubling, neutral auto start, VAD compaction, inline ECAPA & standby warmup
test('Gender detection accuracy & toggle OFF->ON startup recovery', () => {
    const sdCtx = vm.createContext({ console, Math, Float32Array, Int32Array, Map, Set, Array, Object, Number, String, Boolean });
    sdCtx.globalThis = sdCtx;
    sdCtx.self = sdCtx;
    loadBrowserScript('src/ai-speaker-hints.js', sdCtx);
    loadBrowserScript('src/speaker-detector.js', sdCtx);
    const {
        AcousticVoiceAnalyzer,
        SpeakerVoiceTracker,
        computeCueYINPitch16k,
        compactSpeechForGender
    } = sdCtx.FixYtSubSpeakerDetector;

    // 13a. Deep 88 Hz male voice with dominant 2nd harmonic (176 Hz) must NOT octave-double to female (~176 Hz)
    const makeHarmonicSignal = (f0Hz, sr, durSec, h1Amp, h2Amp, h3Amp) => {
        const len = Math.round(sr * durSec);
        const buf = new Float32Array(len);
        for (let i = 0; i < len; i++) {
            const t = i / sr;
            buf[i] = h1Amp * Math.sin(2 * Math.PI * f0Hz * t)
                + h2Amp * Math.sin(2 * Math.PI * (2 * f0Hz) * t + 0.3)
                + h3Amp * Math.sin(2 * Math.PI * (3 * f0Hz) * t + 0.7);
        }
        return buf;
    };
    const analyzer = new AcousticVoiceAnalyzer();
    const male48k = makeHarmonicSignal(88, 48000, 0.08, 0.22, 0.34, 0.14).subarray(0, 2048);
    const maleFrame = analyzer.analyzeFrame(male48k, null, 48000, 0.005);
    assert.ok(maleFrame && maleFrame.f0Hz >= 75 && maleFrame.f0Hz <= 102, `88 Hz male must not octave-double (got f0Hz=${maleFrame && maleFrame.f0Hz})`);
    assert.ok(maleFrame.femaleScore < 0.35, `88 Hz male must score strongly male (got ${maleFrame.femaleScore})`);

    const male16k = makeHarmonicSignal(88, 16000, 0.65, 0.22, 0.34, 0.14);
    const maleCueYin = computeCueYINPitch16k(male16k, 0, male16k.length);
    assert.ok(maleCueYin && maleCueYin.f0Hz >= 75 && maleCueYin.f0Hz <= 102, `computeCueYINPitch16k must resolve 88 Hz male cleanly (got ${maleCueYin && maleCueYin.f0Hz})`);

    // 13b. True 212 Hz female voice must remain female without octave-halving to 106 Hz
    const fem48k = makeHarmonicSignal(212, 48000, 0.08, 0.38, 0.24, 0.12).subarray(0, 2048);
    const femFrame = analyzer.analyzeFrame(fem48k, null, 48000, 0.005);
    assert.ok(femFrame && femFrame.f0Hz >= 195 && femFrame.f0Hz <= 230, `212 Hz female must not octave-halve (got f0Hz=${femFrame && femFrame.f0Hz})`);
    assert.ok(femFrame.femaleScore >= 0.70, `212 Hz female must score female (got ${femFrame.femaleScore})`);

    // 13c. SpeakerVoiceTracker in auto mode must ignore manual 'f1' preset threshold bias on turn 0 & 1-frame spikes
    const tr = new SpeakerVoiceTracker('f1', null, 'auto');
    tr.beginCueProbe({ gapBefore: 1.0, baseWindowSec: 2.5 });
    tr.pushSample({ f0Hz: 148, centroidHz: 600, femaleScore: 0.48, confidence: 0.85, weight: 1.2 }, true, 120);
    tr.pushSample({ f0Hz: 146, centroidHz: 590, femaleScore: 0.45, confidence: 0.86, weight: 1.2 }, true, 145);
    const pick = tr.selectVoiceForCue({ hasSpeakerArrow: false, gapBefore: 1.0 });
    assert.strictEqual(pick.gender, 'male', 'Neutral auto start must classify 147 Hz speaker as male even when manual dubVoice was f1');

    // 13d. compactSpeechForGender strips long silence while keeping active speech >= 0.4s
    const padded = new Float32Array(16000 * 3); // 3s buffer: 1.5s silence + 1.5s voiced
    const active16k = makeHarmonicSignal(125, 16000, 1.5, 0.35, 0.20, 0.10);
    padded.set(active16k, 16000 * 1.5);
    const compacted = compactSpeechForGender(padded);
    assert.ok(compacted.length >= 16000 * 1.3 && compacted.length <= 16000 * 1.7, `compactSpeechForGender must strip 1.5s silence (len=${compacted.length})`);

    // 13e. Parallel speaker warmup, inline ECAPA, standby unload & duplicate storage guard checks
    const workerSrc = fs.readFileSync(path.join(ROOT, 'src/speaker-worker.js'), 'utf8');
    const offSrc = fs.readFileSync(path.join(ROOT, 'src/tts-offscreen.js'), 'utf8');
    const bgSrc = fs.readFileSync(path.join(ROOT, 'src/background.js'), 'utf8');
    const contentSrc = fs.readFileSync(path.join(ROOT, 'src/content.js'), 'utf8');
    assert.ok(workerSrc.includes("msg.action === 'WARM'") && workerSrc.includes('inlineGenderCount'), 'speaker-worker must support WARM and inline ECAPA gender');
    assert.ok(offSrc.includes('warmSpeakerWorker') && offSrc.includes('compactSpeechForGender'), 'tts-offscreen must warm worker and compact speech for gender');
    assert.ok(bgSrc.includes('scheduleDubIdleUnload(10000)'), 'background must use 10s standby grace instead of cold-killing offscreen on quick toggle');
    assert.ok(contentSrc.includes('resolveInstantMseVoice') && contentSrc.includes('changedKeys.has(') && contentSrc.includes('hardDispose'), 'content.js must use instant MSE fallback, debounce duplicate storage events, and keep clusters across same-video toggle');
    assert.ok(contentSrc.includes('const pIdxs = getBatchIndices(prioBatch);'), 'content.js must split priority batch on persistent block/parse errors');
});

// 14. End-to-end G2P silent-e, uppercase Turkish safety & full Gemini batch engine resilience tests
test('End-to-end G2P silent-e, uppercase TR words, unicode_indexer parity & Gemini failure recovery', async () => {
    const fe = require(path.join(ROOT, 'src', 'supertonic-frontend.js'));
    const ph = require(path.join(ROOT, 'src', 'tr-tts-phonetics.js'));
    assert.strictEqual(fe.normalizeTurkishTtsText("Chance'i ve Beast'i gördüm."), 'çensi ve bisti gördüm.');
    assert.strictEqual(fe.normalizeTurkishTtsText("Dr. Mike'ın OnlyFans ve Snapchat Spotlight videosu."), 'Dr. maykın onlifens ve snepçet spotlayt videosu.');
    assert.strictEqual(fe.normalizeTurkishTtsText('ANA API durumu: CANLI YAYIN.'), 'ana ey pi ay durumu: canlı yayın.');
    assert.strictEqual(fe.normalizeTurkishTtsText('Mr. Beast'), 'mistır bist');
    assert.strictEqual(fe.normalizeTurkishTtsText('Mr.'), 'mistır');
    assert.strictEqual(ph.englishWordToTurkishPhonetic('chance'), 'çens');
    assert.strictEqual(ph.englishWordToTurkishPhonetic('force'), 'fors');
    assert.strictEqual(ph.englishWordToTurkishPhonetic('prince'), 'prins');

    // Verify all curated phonetics only emit symbols supported by Supertonic unicode_indexer.json
    const indexerPath = path.join(ROOT, 'tts', 'supertonic3', 'unicode_indexer.json');
    if (fs.existsSync(indexerPath)) {
        const indexer = JSON.parse(fs.readFileSync(indexerPath, 'utf8'));
        for (const [k, v] of Object.entries(ph.ENGLISH_WORD_LEXICON)) {
            const enc = fe.encodeSupertonicInputs(v, indexer, 'tr', false, false);
            assert.strictEqual(enc.unsupportedChars.length, 0, `Unsupported char in ENGLISH_WORD_LEXICON[${k}]=${v}: ${enc.unsupportedChars}`);
        }
    }

    // Load background.js in isolated mock runtime to test handleTranslateBatch async behaviors
    const mockStore = { fysGeminiUsage: null };
    const bgCtx = vm.createContext({
        console, Math, Date, Promise, JSON, URL, Set, Map, Array, Object, Number, String, Boolean, Error,
        AbortController, setTimeout, clearTimeout,
        fetch: async () => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => '{}' }),
        chrome: {
            runtime: { onMessage: { addListener(fn) { bgCtx._onMsg = fn; } }, lastError: null, getURL: (p) => p },
            storage: {
                local: {
                    get: (_d, cb) => cb({ ...mockStore }),
                    set: (p, cb) => { Object.assign(mockStore, p); if (cb) cb(); }
                },
                onChanged: { addListener() {} }
            }
        }
    });
    bgCtx.globalThis = bgCtx;
    loadBrowserScript('src/background.js', bgCtx);
    const callBg = (msg) => new Promise((resolve) => bgCtx._onMsg(msg, {}, (res) => resolve(res)));

    // 14a. promptFeedback.blockReason (empty candidates) must classify as content_blocked
    bgCtx.fetch = async () => ({
        ok: true, status: 200, headers: { get: () => null },
        text: async () => JSON.stringify({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } })
    });
    const pfBlock = await callBg({
        type: 'GEMINI_TRANSLATE_BATCH',
        apiKey: 'mock-key-abcdef1234',
        targetLangName: 'Turkish',
        targetLangCode: 'tr',
        cues: [{ id: 0, t: 'Test cue' }]
    });
    assert.strictEqual(pfBlock.ok, false);
    assert.strictEqual(pfBlock.code, 'content_blocked', 'Empty-candidates promptFeedback block must return content_blocked');

    // 14b. Truncated MAX_TOKENS JSON salvages complete items and retries missing cue automatically
    let callN = 0;
    bgCtx.fetch = async () => {
        callN++;
        if (callN === 1) {
            return {
                ok: true, status: 200, headers: { get: () => null },
                text: async () => JSON.stringify({
                    candidates: [{
                        finishReason: 'MAX_TOKENS',
                        content: { parts: [{ text: '[{"id":0,"t":"Birinci satır","s":"M1"},{"id":1,"t":"GPU hızı","p":"Ci pi yu hızı"},{"id":2,"t":"Yarım kesil' }] }
                    }]
                })
            };
        }
        return {
            ok: true, status: 200, headers: { get: () => null },
            text: async () => JSON.stringify({
                candidates: [{
                    finishReason: 'STOP',
                    content: { parts: [{ text: JSON.stringify([{ id: 2, t: 'Tamamlandı.', s: 'F1', p: 'Tamamlandı.' }]) }] }
                }]
            })
        };
    };
    const maxTokRes = await callBg({
        type: 'GEMINI_TRANSLATE_BATCH',
        apiKey: 'mock-key-abcdef1234',
        targetLangName: 'Turkish',
        targetLangCode: 'tr',
        dubbingMode: true,
        includeSpeakerTags: true,
        cues: [
            { id: 0, t: 'First line', d: 1.8 },
            { id: 1, t: 'GPU speed', d: 1.5 },
            { id: 2, t: 'Completed.', d: 1.4 }
        ]
    });
    assert.strictEqual(maxTokRes.ok, true, 'Truncated MAX_TOKENS batch must recover complete items and retry missing cue');
    assert.strictEqual(maxTokRes.matchedCount, 3);
    assert.strictEqual(maxTokRes.translations['2'], 'Tamamlandı.');
    assert.strictEqual(maxTokRes.spokenTexts['1'], 'Ci pi yu hızı');

    // 14c. Non-Latin script rejection inside "p" & valid long acronym "p" acceptance
    bgCtx.fetch = async () => ({
        ok: true, status: 200, headers: { get: () => null },
        text: async () => JSON.stringify({
            candidates: [{
                finishReason: 'STOP',
                content: { parts: [{ text: JSON.stringify([
                    { id: 0, t: 'Simon konuştu.', s: 'M1', p: 'Саймон konuştu.' },
                    { id: 1, t: 'CGI, VFX, FPS.', s: 'M1', p: 'Si ci ay, Vi ef eks, Ef pi es.' }
                ]) }] }
            }]
        })
    });
    const filterRes = await callBg({
        type: 'GEMINI_TRANSLATE_BATCH',
        apiKey: 'mock-key-abcdef1234',
        targetLangName: 'Turkish',
        targetLangCode: 'tr',
        dubbingMode: true,
        includeSpeakerTags: true,
        cues: [
            { id: 0, t: 'Simon spoke.', d: 1.6 },
            { id: 1, t: 'CGI, VFX, FPS.', d: 2.2 }
        ]
    });
    assert.strictEqual(filterRes.ok, true);
    assert.strictEqual(filterRes.spokenTexts['0'], undefined, 'Cyrillic inside "p" must be rejected');
    assert.strictEqual(filterRes.spokenTexts['1'], 'Si ci ay, Vi ef eks, Ef pi es.', 'Acronym-heavy "p" must be preserved');

    // 14d. Backup key failover on HTTP 429 rate limit
    bgCtx.fetch = async (_url, init) => {
        if (init.headers['x-goog-api-key'] === 'mock-key-abcdef1234') {
            return { ok: false, status: 429, headers: { get: () => '1' }, text: async () => JSON.stringify({ error: { message: 'Quota exceeded' } }) };
        }
        return {
            ok: true, status: 200, headers: { get: () => null },
            text: async () => JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify([{ id: 0, t: 'Yedekten çevrildi.' }]) }] } }] })
        };
    };
    const failoverRes = await callBg({
        type: 'GEMINI_TRANSLATE_BATCH',
        apiKeys: ['mock-key-abcdef1234', 'mock-backup-567890'],
        targetLangName: 'Turkish',
        targetLangCode: 'tr',
        cues: [{ id: 0, t: 'Translated from backup.' }]
    });
    assert.strictEqual(failoverRes.ok, true);
    assert.strictEqual(failoverRes.usedKeyIndex, 1);
});

// 15. Performance Mode UI, speaker-worker & tts-offscreen lossless vs perf isolation tests
test('Performance Mode toggles, speaker-worker skipSegmentation & tts-offscreen step/memory controls', async () => {
    const langMod = require(path.join(ROOT, 'src', 'languages.js'));
    const trUi = langMod.getUiStrings('tr');
    const enUi = langMod.getUiStrings('en');
    const deUi = langMod.getUiStrings('de');
    assert.ok(trUi.performanceModeTitle && trUi.performanceModeHint, 'Turkish locale must include performanceMode strings');
    assert.ok(enUi.performanceModeTitle && enUi.performanceModeHint, 'English locale must include performanceMode strings');
    assert.strictEqual(deUi.performanceModeTitle, enUi.performanceModeTitle, 'Fallback locale must inherit performanceModeTitle');

    const popHtml = fs.readFileSync(path.join(ROOT, 'popup', 'popup.html'), 'utf8');
    const popJs = fs.readFileSync(path.join(ROOT, 'popup', 'popup.js'), 'utf8');
    const contentJs = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const bgJs = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');
    assert.ok(popHtml.includes('id="popPerfModeToggle"'), 'popup.html must expose popPerfModeToggle in main General tab');
    assert.ok(popJs.includes('dubPerformanceMode') && popJs.includes('popPerfModeToggle'), 'popup.js must wire dubPerformanceMode');
    assert.ok(contentJs.includes('fysPerfModeToggle') && contentJs.includes('DUB_SET_PERF_MODE'), 'content.js must wire fysPerfModeToggle and DUB_SET_PERF_MODE');
    assert.ok(contentJs.includes('mdxFailedSlots') && contentJs.includes('Collect overlap spans before allocating'), 'content.js must check MDX slot coverage before allocation and guard failed slots');
    assert.ok(bgJs.includes('SET_PERF_MODE') && bgJs.includes('DUB_IDLE_UNLOAD_PERF_MS'), 'background.js must handle DUB_SET_PERF_MODE and performance idle unload');

    // MseAudioTimeline shrinking under Performance Mode
    const { MseAudioTimeline } = require(path.join(ROOT, 'src', 'speaker-detector.js'));
    const tl = new MseAudioTimeline(220);
    for (let s = 0; s < 12; s += 1) {
        tl.addSegment(s * 10, new Float32Array(16000 * 10));
    }
    assert.strictEqual(Math.round(tl.totalSec), 120);
    tl.maxBufferedSec = 50;
    tl.recomputeTotal();
    assert.ok(tl.totalSec <= 50, `Expected <=50s after shrinking maxBufferedSec, got ${tl.totalSec}`);

    // Mock speaker-worker.js in isolated vm context
    const createdModels = [];
    const releasedModels = [];
    let pyannoteRuns = 0;
    const workerCode = fs.readFileSync(path.join(ROOT, 'src', 'speaker-worker.js'), 'utf8');
    const spkDetCode = fs.readFileSync(path.join(ROOT, 'src', 'speaker-detector.js'), 'utf8');
    const workerSandbox = {
        console, Math, Date, Number, String, Array, Object, Boolean, Promise, Map, Set, Uint8Array, Float32Array, Int16Array, URL,
        atob: (s) => Buffer.from(s, 'base64').toString('binary'),
        setTimeout, clearTimeout,
        location: { href: 'https://example.invalid/src/speaker-worker.js' },
        posted: [],
        importScripts: () => { },
        postMessage: (m) => workerSandbox.posted.push(m)
    };
    workerSandbox.self = workerSandbox;
    vm.createContext(workerSandbox);
    vm.runInContext(spkDetCode, workerSandbox, { filename: 'src/speaker-detector.js' });
    workerSandbox.ort = {
        env: { wasm: {} },
        Tensor: class { constructor(t, d, dims) { this.type = t; this.data = d; this.dims = dims; } dispose() { } },
        InferenceSession: {
            create: async (url) => {
                createdModels.push(url);
                const isSeg = url.includes('pyannote');
                return {
                    inputNames: ['in'], outputNames: ['out'],
                    run: async () => {
                        if (isSeg) {
                            pyannoteRuns += 1;
                            return { out: { dims: [1, 10, 7], data: new Float32Array(70) } };
                        }
                        return { out: { dims: [1, 2], data: new Float32Array([0.1, 0.9]) } };
                    },
                    release: async () => { releasedModels.push(url); }
                };
            }
        }
    };
    vm.runInContext(workerCode, workerSandbox, { filename: 'src/speaker-worker.js' });
    const sendWorker = (msg) => new Promise((resolve) => {
        const beforeLen = workerSandbox.posted.length;
        workerSandbox.onmessage({ data: msg });
        const poll = () => {
            const found = workerSandbox.posted.slice(beforeLen).find((m) => m.id === msg.id);
            if (found) return resolve(found);
            setTimeout(poll, 5);
        };
        setTimeout(poll, 5);
    });

    const wPerf = await sendWorker({ id: 1, action: 'WARM', warmGender: true, performanceMode: true, skipSegmentation: true });
    assert.strictEqual(wPerf.ok, true);
    assert.ok(!createdModels.some((u) => u.includes('pyannote')), 'Performance mode WARM must skip loading pyannote_seg_fp32.onnx');
    const pcmI16 = new Int16Array(16000); // 1s silence -> valid PCM payload
    const pcmB64 = Buffer.from(pcmI16.buffer).toString('base64');
    const embPerf = await sendWorker({
        id: 2, action: 'EMBED_SPEAKERS', performanceMode: true, skipSegmentation: true,
        audioWindow: { startSec: 0, durSec: 1.0, pcm16Int16B64: pcmB64 },
        cues: [{ cueIdx: 0, startSec: 0, endSec: 0.9 }]
    });
    assert.strictEqual(embPerf.ok, true);
    assert.strictEqual(pyannoteRuns, 0, 'Performance mode EMBED_SPEAKERS must skip PyAnnote segmentation inference');
    await sendWorker({ id: 3, action: 'WARM', warmGender: true, performanceMode: false, skipSegmentation: false });
    assert.ok(createdModels.some((u) => u.includes('pyannote')), 'Normal mode WARM must still load PyAnnote for full accuracy');
    await sendWorker({ id: 4, action: 'SET_PERF_MODE', performanceMode: true });
    assert.ok(releasedModels.some((u) => u.includes('pyannote')), 'Switching to Performance mode must release loaded PyAnnote session');

    // Mock tts-offscreen.js WebGPU step counts in Normal vs Performance mode
    let vecStepsObserved = 0;
    let listenerFn = null;
    const offCode = fs.readFileSync(path.join(ROOT, 'src', 'tts-offscreen.js'), 'utf8');
    const styleData = new Array(50).fill(0);
    const makeStyleJson = () => ({
        style_ttl: { type: 'float32', dims: [1, 50, 256], data: new Array(50 * 256).fill(0) },
        style_dp: { type: 'float32', dims: [1, 8, 16], data: new Array(8 * 16).fill(0) }
    });
    const offSandbox = {
        console, Math, Date, Number, String, Array, Object, Boolean, Promise, Map, Set, Uint8Array, Float32Array, Int16Array, URL,
        performance: { now: () => Date.now() },
        atob: (s) => Buffer.from(s, 'base64').toString('binary'),
        btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
        setTimeout, clearTimeout,
        TextDecoder: class { decode(b) { return Buffer.from(b).toString('utf8'); } },
        Worker: undefined,
        navigator: { gpu: { requestAdapter: async () => ({}) } },
        AudioContext: class {
            constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; }
            createDynamicsCompressor() { return { threshold: {}, knee: {}, ratio: {}, attack: {}, release: {}, connect: () => {} }; }
            createBuffer(_ch, len, sr) { return { duration: len / sr, copyToChannel: () => {} }; }
            createBufferSource() { return { buffer: null, connect: () => {}, start: () => {}, stop: () => {}, onended: null }; }
            createGain() { return { gain: { value: 1, cancelScheduledValues: () => {}, setValueAtTime: () => {}, linearRampToValueAtTime: () => {} }, connect: () => {} }; }
            resume() { return Promise.resolve(); }
            close() { return Promise.resolve(); }
        },
        fetch: async (url) => {
            if (url.includes('tts.json')) {
                return { ok: true, json: async () => ({ ae: { sample_rate: 44100, base_chunk_size: 512 }, ttl: { chunk_compress_factor: 6, latent_dim: 24 } }) };
            }
            if (url.includes('unicode_indexer.json')) {
                const idx = new Array(256).fill(1);
                return { ok: true, json: async () => idx };
            }
            return { ok: true, json: async () => makeStyleJson(styleData) };
        },
        chrome: {
            runtime: {
                getURL: (p) => `chrome-extension://test/${p}`,
                sendMessage: async () => ({ ok: true }),
                onMessage: { addListener: (fn) => { listenerFn = fn; } }
            }
        },
        ort: {
            env: { wasm: {} },
            Tensor: class { constructor(t, d, dims) { this.type = t; this.data = d; this.dims = dims; } dispose() { } },
            InferenceSession: {
                create: async (src) => ({
                    inputNames: ['in'], outputNames: ['out'],
                    run: async (feeds) => {
                        if (String(src).includes('duration_predictor')) return { duration: { data: new Float32Array([1.0]) } };
                        if (String(src).includes('text_encoder')) return { text_emb: { dispose: () => {} } };
                        if (String(src).includes('vector_estimator')) {
                            vecStepsObserved += 1;
                            return { denoised_latent: { data: new Float32Array(feeds.noisy_latent.data.length) } };
                        }
                        if (String(src).includes('vocoder')) {
                            return { wav_tts: { data: new Float32Array(44100) } };
                        }
                        return {};
                    },
                    release: async () => { }
                })
            }
        }
    };
    offSandbox.globalThis = offSandbox;
    vm.createContext(offSandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'src', 'supertonic-frontend.js'), 'utf8'), offSandbox);
    vm.runInContext(offCode, offSandbox, { filename: 'src/tts-offscreen.js' });

    const callOff = (msg) => new Promise((resolve) => {
        listenerFn({ target: 'fys-offscreen', ...msg }, {}, resolve);
    });
    await callOff({ action: 'PREPARE', voice: 'm1', performanceMode: false });
    vecStepsObserved = 0;
    await callOff({ action: 'PLAY', tabId: 1, cueIdx: 10, text: 'Merhaba.', targetDurationSec: 1.5, playGeneration: 1, voice: 'm1', performanceMode: false });
    assert.strictEqual(vecStepsObserved, 7, 'Normal mode on WebGPU must preserve full 7 diffusion steps');

    await callOff({ action: 'SET_PERF_MODE', performanceMode: true });
    vecStepsObserved = 0;
    await callOff({ action: 'PLAY', tabId: 1, cueIdx: 11, text: 'Selam.', targetDurationSec: 1.5, playGeneration: 2, voice: 'm1', performanceMode: true });
    assert.strictEqual(vecStepsObserved, 5, 'Performance mode on WebGPU must keep minimum 5 diffusion steps for clean audio');

    const offRawSrc = fs.readFileSync(path.join(ROOT, 'src', 'tts-offscreen.js'), 'utf8');
    const wasmStepsMatch = offRawSrc.match(/const\s+WASM_STEPS\s*=\s*(\d+)/);
    assert.ok(wasmStepsMatch && Number(wasmStepsMatch[1]) >= 5, 'WASM fallback steps must be >= 5 to prevent distorted audio on CPU systems');
});

Promise.all(asyncJobs).then(() => {
    console.log(`\nSummary: ${passed} test groups passed${process.exitCode ? ' (with failures)' : ''}.`);
});
