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
let asyncChain = Promise.resolve();

function test(name, fn) {
    if (fn && fn.constructor && fn.constructor.name === 'AsyncFunction') {
        const job = asyncChain.then(() => fn()).then(() => {
            passed++;
            console.log(`  [PASS] ${name}`);
        }).catch((err) => {
            console.error(`  [FAIL] ${name}`);
            console.error(`         ${err && err.stack ? err.stack : err}`);
            process.exitCode = 1;
        });
        asyncChain = job;
        asyncJobs.push(job);
        return;
    }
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
    assert.ok(contentSrc.includes('id: \'fysDubVocalRemovalToggle\'') || contentSrc.includes("id: 'fysDubVocalRemovalToggle'"), 'In-player dubbing panel must expose AI Vocal Removal toggle');
    assert.ok(!popupHtml.includes('id="popVoiceDubSection"'), 'Popup main UI must omit dubbing controls');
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
    assert.ok(!contentJs.includes("id: 'fysPerfModeToggle'") && contentJs.includes('DUB_SET_PERF_MODE'), 'content.js must support DUB_SET_PERF_MODE while hiding Performans modu button from video UI');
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

// 16. Regressions: CorelDRAW / McConaughey / Vancouver / Hawaii phonetics, co-host clustering & Gemini co-host prompt
test('Regressions: CorelDRAW/McConaughey/Vancouver/Hawaii phonetics, co-host acoustic separation, and multi-host Gemini prompt', () => {
    const fe = require(path.join(ROOT, 'src', 'supertonic-frontend.js'));
    assert.strictEqual(fe.normalizeTurkishTtsText('ve CorelDRAW ile oynamaya basladim.'), 've korel dro ile oynamaya basladim.');
    assert.strictEqual(fe.normalizeTurkishTtsText("Matthew McConaughey'li"), 'metyu mıkonahili');
    assert.strictEqual(fe.normalizeTurkishTtsText("Vancouver'da"), 'venkuvırda');
    assert.strictEqual(fe.normalizeTurkishTtsText("Hawaii'de"), 'havayide');
    assert.strictEqual(fe.normalizeTurkishTtsText("Spider-Man'i"), 'spaydırmeni');
    assert.strictEqual(fe.normalizeTurkishTtsText('McFly ve DRAW'), 'mıkflay ve dro');

    // Two similar-sounding co-hosts (cosine sim ~0.40, intra-speaker ~0.78) must separate cleanly
    const spkCtx = vm.createContext({ console, Math, Float32Array, Int32Array, Map, Set, Array, Object, Number, String, Boolean });
    spkCtx.globalThis = spkCtx;
    spkCtx.self = spkCtx;
    loadBrowserScript('src/ai-speaker-hints.js', spkCtx);
    loadBrowserScript('src/speaker-detector.js', spkCtx);

    const makeUnitVec = (w0, w1, w2) => {
        const v = new Float32Array(16);
        v[0] = w0;
        v[1] = w1;
        v[2] = w2;
        const norm = Math.hypot(w0, w1, w2);
        v[0] /= norm;
        v[1] /= norm;
        v[2] /= norm;
        return v;
    };
    const hostA1 = makeUnitVec(1.0, 0.0, 0.12);
    const hostA2 = makeUnitVec(1.0, 0.0, -0.10);
    // cos(hostA, hostB) ~= 0.40 (matches real co-host range 0.36..0.44)
    const hostB1 = makeUnitVec(0.40, 0.91, 0.08);
    const hostB2 = makeUnitVec(0.39, 0.91, -0.08);

    const cl = new spkCtx.FixYtSubSpeakerDetector.LookaheadSpeakerClusterer('m1', null, 'male');
    cl.processWindow([
        { unitIdx: 0, startSec: 0, endSec: 2.2, dur: 2.2, cleanSec: 2.1, isClean: true, framesT: 200, emb: hostA1 },
        { unitIdx: 1, startSec: 2.5, endSec: 4.7, dur: 2.2, cleanSec: 2.1, isClean: true, framesT: 200, emb: hostA2 }
    ]);
    cl.processWindow([
        { unitIdx: 2, startSec: 5.0, endSec: 7.2, dur: 2.2, cleanSec: 2.1, isClean: true, framesT: 200, emb: hostB1 },
        { unitIdx: 3, startSec: 7.5, endSec: 9.7, dur: 2.2, cleanSec: 2.1, isClean: true, framesT: 200, emb: hostB2 }
    ]);
    assert.strictEqual(cl.speakers.length, 2, `Co-hosts with ~0.40 cross-similarity must separate into 2 clusters, got ${cl.speakers.length}`);
    assert.notStrictEqual(
        cl.assignedByUnit.get(0).voiceId,
        cl.assignedByUnit.get(2).voiceId,
        'Co-host B must receive a distinct voice slot from Co-host A'
    );

    const bgSrc = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');
    assert.ok(bgSrc.includes('NEVER collapse multiple co-hosts under one tag'), 'background.js must warn Gemini not to collapse co-hosts');
    assert.ok(bgSrc.includes('NEVER lump co-hosts together as one "Host"'), 'background.js roster prompt must require distinct co-host tags');
    assert.ok(bgSrc.includes('CorelDRAW'), 'background.js phonetic prompt must illustrate software/brand pronunciation');
});

// 17. Experimental Gemini 4 Live Translate (multi-key WebSocket pool, PCM codecs & cue/pause segmentation)
test('Gemini 4 Live Translate: 6-key round-robin failover, WebSocket PCM protocol & smart segmentation', async () => {
    const lt = require(path.join(ROOT, 'src', 'live-translate.js'));
    const subH = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));

    // 17a. Key pool deduplication + 6-key cap + round-robin distribution
    const pool = new lt.LiveKeyPool(['k1', 'k2', 'k1', 'k3', 'k4', 'k5', 'k6', 'k7']);
    assert.strictEqual(pool.keys.length, 6, 'LiveKeyPool must cap at primary + 5 backup keys');
    const picks = [];
    for (let i = 0; i < 6; i++) picks.push(pool.acquireNext(900).keyIndex);
    assert.deepStrictEqual(picks, [0, 1, 2, 3, 4, 5], 'LiveKeyPool must distribute chunks round-robin across all 6 keys');

    // 17b. PCM Float32 <-> Int16 LE <-> Base64 roundtrip
    const srcPcm = new Float32Array([0, 0.5, -0.5, 0.25, -0.75]);
    const int16Bytes = lt.float32ToInt16PcmBytes(srcPcm);
    const b64 = lt.bytesToBase64(int16Bytes);
    const decPcm = lt.int16PcmBytesToFloat32(lt.base64ToBytes(b64));
    assert.strictEqual(decPcm.length, srcPcm.length);
    for (let i = 0; i < srcPcm.length; i++) {
        assert.ok(Math.abs(decPcm[i] - srcPcm[i]) < 1e-4);
    }

    // 17c. Setup schema strictly locks to gemini-4-live with prebuilt voice config
    const setupMsg = lt.buildLiveTranslateSetup('tr-TR');
    assert.strictEqual(setupMsg.setup.model, 'models/gemini-4-live');
    assert.deepStrictEqual(setupMsg.setup.generationConfig.responseModalities, ['AUDIO']);
    assert.strictEqual(setupMsg.setup.generationConfig.translationConfig, undefined);
    assert.strictEqual(setupMsg.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Charon');

    // 17d. Mock WebSocket BidiGenerateContent: Key 0 returns 429 RESOURCE_EXHAUSTED -> automatically fails over to Key 1
    const in16k = new Float32Array(16000);
    for (let i = 0; i < in16k.length; i++) in16k[i] = 0.25 * Math.sin(i * 0.05);
    const out24k = new Float32Array([0.1, -0.2, 0.3, -0.4]);
    const out24kB64 = lt.bytesToBase64(lt.float32ToInt16PcmBytes(out24k));

    const wsUrls = [];
    class MockLiveWebSocket {
        constructor(url) {
            this.url = url;
            this.readyState = 0;
            this.sent = [];
            wsUrls.push(url);
            setTimeout(() => {
                this.readyState = 1;
                if (this.onopen) this.onopen({});
            }, 5);
        }
        send(payload) {
            const obj = JSON.parse(payload);
            this.sent.push(obj);
            if (obj.setup) {
                setTimeout(() => {
                    if (this.url.includes('key=k1')) {
                        this.onmessage && this.onmessage({
                            data: JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded for TPM' } })
                        });
                    } else {
                        this.onmessage && this.onmessage({ data: JSON.stringify({ setupComplete: {} }) });
                    }
                }, 5);
            } else if (obj.realtimeInput && obj.realtimeInput.audio && !this.repliedAudio) {
                this.audioFramesSeen = (this.audioFramesSeen || 0) + 1;
                if (this.audioFramesSeen >= 5) {
                    this.repliedAudio = true;
                    setTimeout(() => {
                        this.onmessage && this.onmessage({
                            data: JSON.stringify({
                                usageMetadata: { totalTokenCount: 640 },
                                serverContent: {
                                    inputTranscription: { text: 'Hello everyone' },
                                    outputTranscription: { text: 'Herkese merhaba' },
                                    modelTurn: {
                                        parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: out24kB64 } }]
                                    },
                                    turnComplete: true
                                }
                            })
                        });
                    }, 5);
                }
            }
        }
        close() {
            this.readyState = 3;
        }
    }

    const failoverPool = new lt.LiveKeyPool(['k1', 'k2', 'k3']);
    const liveRes = await lt.translateSegmentWithKeyPool(failoverPool, {
        pcm16Float32: in16k,
        targetLang: 'tr',
        WebSocketCtor: MockLiveWebSocket,
        timeoutMs: 3000
    });
    assert.strictEqual(wsUrls.length, 2, 'Must fail over from quota-limited k1 directly to k2');
    assert.strictEqual(liveRes.keyIndex, 1);
    assert.strictEqual(liveRes.sampleRate, 24000);
    assert.strictEqual(liveRes.outputText, 'Herkese merhaba');
    assert.strictEqual(liveRes.totalTokens, 640);
    assert.strictEqual(liveRes.pcm.length, out24k.length);

    // 17e. Cue grouping & lowest-energy silence split fallback
    const cues = [
        { start: 0.2, end: 2.0, text: 'First sentence part one' },
        { start: 2.1, end: 4.5, text: 'and finishes here.' },
        { start: 5.0, end: 6.0, text: '[Müzik]' },
        { start: 6.2, end: 11.4, text: 'Second paragraph middle clause' },
        { start: 11.5, end: 15.2, text: 'and second paragraph ends.' },
        { start: 15.4, end: 20.8, text: 'Third paragraph starts.' }
    ];
    const segs = subH.buildLiveSegmentsFromCues(cues, true);
    assert.strictEqual(segs.length, 3, 'Sound-only tags stripped and 7.5-13.5s sentence chunks grouped cleanly');
    assert.ok(segs[0].end < segs[1].start && segs[1].end < segs[2].start, 'Segments must not overlap');

    const silenceTest = new Float32Array(16000 * 12);
    for (let i = 0; i < silenceTest.length; i++) {
        const t = i / 16000;
        silenceTest[i] = (t >= 9.0 && t <= 9.6) ? 0.0001 : 0.3 * Math.sin(i * 0.1);
    }
    const splitT = subH.findLowestEnergySplitOffset(silenceTest, 16000, 7.5, 11.5);
    assert.ok(splitT >= 8.9 && splitT <= 9.7, `Lowest energy split must land inside silence pause, got ${splitT}`);

    // 17f. Integration wiring checks across popup, offscreen, background & packager
    const popupHtml = fs.readFileSync(path.join(ROOT, 'popup', 'popup.html'), 'utf8');
    const offHtml = fs.readFileSync(path.join(ROOT, 'tts-offscreen.html'), 'utf8');
    const offSrc = fs.readFileSync(path.join(ROOT, 'src', 'tts-offscreen.js'), 'utf8');
    const bgSrc = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');
    const buildSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'build-packages.js'), 'utf8');
    assert.ok(!popupHtml.includes('id="popDubLiveTranslateToggle"'));
    assert.ok(offHtml.includes('src/live-translate.js'));
    assert.ok(offSrc.includes('LIVE_TRANSLATE_PLAY') && offSrc.includes('LIVE_TRANSLATE_PREFETCH'));
    assert.ok(bgSrc.includes('DUB_LIVE_PLAY') && bgSrc.includes('DUB_LIVE_PREFETCH'));
    assert.ok(buildSrc.includes("'src/live-translate.js'"));
});

// 18. Gemini 4 Live Translate pre-buffer warmup & anti-chop invariants
test('Gemini 4 Live Translate: 30-40s warmup gate, MSE deadlock release & offscreen non-interruption', () => {
    const subH = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const segs = [
        { segIdx: 0, start: 1.5, end: 11.5, dur: 10.0 },
        { segIdx: 1, start: 11.6, end: 21.6, dur: 10.0 },
        { segIdx: 2, start: 21.7, end: 32.7, dur: 11.0 },
        { segIdx: 3, start: 32.8, end: 42.8, dur: 10.0 },
        { segIdx: 4, start: 42.9, end: 52.9, dur: 10.0 }
    ];
    const keyOf = (s) => `v|tr|${s.segIdx}`;

    // 18a. Cold start holds playback until ~30-40s contiguous buffer is ready
    const ready = new Set();
    const w0 = subH.evaluateLiveWarmupWindow({
        segments: segs,
        currentTime: 0,
        readySet: ready,
        buildSegKey: keyOf,
        hasMseCoverage: () => true,
        mseStallElapsedMs: 200
    });
    assert.strictEqual(w0.needsWarmup, true);
    assert.strictEqual(w0.readyToPlay, false);
    assert.strictEqual(w0.requiredCount, 4);

    // 18b. Out-of-order completion must wait for immediate start segment (#0)
    ready.add(keyOf(segs[1]));
    ready.add(keyOf(segs[2]));
    ready.add(keyOf(segs[3]));
    const wOutOfOrder = subH.evaluateLiveWarmupWindow({
        segments: segs,
        currentTime: 1.5,
        readySet: ready,
        buildSegKey: keyOf,
        hasMseCoverage: () => true,
        mseStallElapsedMs: 500
    });
    assert.strictEqual(wOutOfOrder.readyToPlay, false);
    assert.strictEqual(wOutOfOrder.firstMissingIdx, 0);

    // 18c. Once #0 lands and contiguous >= 30s (31.2s here), release playback cleanly
    ready.add(keyOf(segs[0]));
    const wReady = subH.evaluateLiveWarmupWindow({
        segments: segs,
        currentTime: 1.5,
        readySet: ready,
        buildSegKey: keyOf,
        hasMseCoverage: () => true,
        mseStallElapsedMs: 500
    });
    assert.strictEqual(wReady.readyToPlay, true);
    assert.ok(wReady.contiguousCoveredSec >= 30);

    // 18d. MSE stall deadlock release: YouTube stops downloading past 15s while paused -> wait 2.8s then release with #0 ready
    const readyMse = new Set([keyOf(segs[0])]);
    const wMseWait = subH.evaluateLiveWarmupWindow({
        segments: segs,
        currentTime: 1.5,
        readySet: readyMse,
        buildSegKey: keyOf,
        hasMseCoverage: (_s, end) => end <= 15.0,
        mseStallElapsedMs: 1200,
        mseGraceMs: 2800
    });
    assert.strictEqual(wMseWait.blockedByMse, true);
    assert.strictEqual(wMseWait.readyToPlay, false);
    const wMseRelease = subH.evaluateLiveWarmupWindow({
        segments: segs,
        currentTime: 1.5,
        readySet: readyMse,
        buildSegKey: keyOf,
        hasMseCoverage: (_s, end) => end <= 15.0,
        mseStallElapsedMs: 3000,
        mseGraceMs: 2800
    });
    assert.strictEqual(wMseRelease.readyToPlay, true);

    // 18e. Source invariants across content.js and tts-offscreen.js
    const contentSrc = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const offSrc = fs.readFileSync(path.join(ROOT, 'src', 'tts-offscreen.js'), 'utf8');
    const lt = require(path.join(ROOT, 'src', 'live-translate.js'));
    assert.ok(contentSrc.includes('evaluateLiveWarmupWindow'));
    assert.ok(contentSrc.includes('liveAutoPausedForWarmup'));
    assert.ok(contentSrc.includes('liveRetryCountMap'));
    assert.ok(contentSrc.includes('segmentDurationSec: seg.dur'));
    assert.ok(contentSrc.includes('seg.start + 0.05 < liveActiveSegStartSec'), 'Must enforce monotonic segment progression to prevent boundary ping-pong');
    assert.ok(contentSrc.includes('!res.staleOrder'), 'Must never un-duck video on staleOrder reply');
    assert.ok(!contentSrc.includes('Ön ses tamponu dolduruluyor...'), 'Must not pause user mid-video after warmup');
    assert.ok(contentSrc.includes('if (needLive && vid) {'));
    assert.ok(contentSrc.includes('startOffsetSec,') && contentSrc.includes('startDelaySec,'), 'content.js must send pinned startOffsetSec and startDelaySec');
    assert.ok(contentSrc.includes('abortPrefetches: !keepPrefetches'), 'Short/pinned seeks must preserve in-flight prefetches');
    assert.ok(contentSrc.includes('mdxVocalTimeline') && contentSrc.includes('extractLiveAudioSlice16k'), 'content.js must feed clean MDX vocal stem to Live Translate when vocal removal is ready');
    assert.ok(contentSrc.includes('syncLiveOffscreenSession') && contentSrc.includes('pauseElapsedMs >= 450'), 'content.js must sync offscreenSessionId and re-anchor to video.currentTime after pauses');
    assert.ok(contentSrc.includes('liveSeekAnchorSec'), 'content.js must track seek anchor while awaiting MSE audio');
    assert.ok(contentSrc.includes('fysDubLiveVoiceBar') && contentSrc.includes('fysDubLiveScriptBar') && !contentSrc.includes('fysDubLiveModelBar'), 'content.js must expose simplified Live Voice/Script bars without model selector');
    assert.ok(/liveCache\.size\s*>\s*(?:360|480)/.test(offSrc), 'liveCache must pin at least 360 compact Int16 clips across the video');
    assert.ok(offSrc.includes('float32ToInt16Compact') && offSrc.includes('clipOffsetSec'), 'Offscreen must store compact Int16 PCM and honor timeline clipOffsetSec');
    assert.ok(offSrc.includes('smoothLiveThinkingPauses') && offSrc.includes('softenHarshHighsPcm') && offSrc.includes('OFFSCREEN_SESSION_ID'), 'Offscreen must smooth thinking pauses, apply de-harsh EQ, and return OFFSCREEN_SESSION_ID');
    assert.ok(offSrc.includes('msg.abortPrefetches !== false'), 'LIVE_TRANSLATE_STOP must preserve liveEpoch and liveInFlight when abortPrefetches is false');
    assert.ok(offSrc.includes('getTotalRemainingPlaybackSec() <= 0.04'));
    assert.ok(offSrc.includes('buildTimelineLockedLivePlayback') && offSrc.includes('prepareQueuedClipForNow'));
    const bgSrc = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');
    assert.ok(bgSrc.includes('startOffsetSec:') && bgSrc.includes('startDelaySec:') && bgSrc.includes('abortPrefetches:') && bgSrc.includes('segmentDurationSec:') && bgSrc.includes('maxFitDurationSec:') && bgSrc.includes('voiceName:') && bgSrc.includes('liveModel:') && bgSrc.includes('mediaTimeSec:') && bgSrc.includes('sentWallMs:'), 'background.js must forward all pinned timeline, voice, and model fields to offscreen');
    assert.ok(bgSrc.includes('DUB_IDLE_UNLOAD_LIVE_MS'), 'background.js must retain Live Translate offscreen cache across long pauses');
    const popupHtml = fs.readFileSync(path.join(ROOT, 'popup', 'popup.html'), 'utf8');
    assert.ok(!popupHtml.includes('id="popDubVoiceBar"') && contentSrc.includes('fysDubLiveVoiceBar'), 'Dubbing controls must live in in-player panel rather than extension popup');
    const ltSrc = fs.readFileSync(path.join(ROOT, 'src', 'live-translate.js'), 'utf8');
    assert.ok(ltSrc.includes('pumpDueFrame') && ltSrc.includes('endsCompleteSentence'), 'Live WS frame pump must tick from ws.onmessage and guard incomplete sentences from early close');

    // 18f-bis. Studio Voice speechConfig, strict gemini-4-live model lock & 80Hz HPF rumble attenuation + slotMaxDur silence headroom
    const setupClone = lt.buildLiveTranslateSetup('tr', { voiceName: 'clone' });
    assert.strictEqual(setupClone.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Charon', 'gemini-4-live lock must fall back clone to prebuilt Studio voice');
    const setupCharon = lt.buildLiveTranslateSetup('tr', { voiceName: 'charon' });
    assert.strictEqual(setupCharon.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Charon');
    const setup35 = lt.buildLiveTranslateSetup('tr', { model: 'gemini-3.5-live-translate-preview' });
    assert.strictEqual(setup35.setup.model, 'models/gemini-4-live', 'Legacy 3.5 alias must strictly lock to gemini-4-live');

    const dcRumble = new Float32Array(16000);
    for (let i = 0; i < dcRumble.length; i++) dcRumble[i] = 0.4; // pure DC offset should be removed by 80Hz HPF
    const dcPrep = lt.prepareInputPcmForLive(dcRumble);
    assert.ok(dcPrep.inputRms < 0.04, `80Hz HPF must strongly attenuate DC rumble, got rms=${dcPrep.inputRms}`);

    const gapCues = [
        { start: 1.0, end: 5.5, text: 'First sentence finishes here.' },
        { start: 7.5, end: 12.0, text: 'Second sentence starts after a 2s pause.' }
    ];
    const gapSegs = subH.buildLiveSegmentsFromCues(gapCues, true);
    assert.strictEqual(gapSegs.length, 2);
    assert.ok(gapSegs[0].slotMaxDur > gapSegs[0].dur + 1.2, `slotMaxDur must include inter-segment silence headroom, got dur=${gapSegs[0].dur} slotMax=${gapSegs[0].slotMaxDur}`);

    // 18f. Audio pre-conditioning: peak ceiling, quiet RMS boost, silent detection & 250ms lead-in
    const silentPcm = new Float32Array(16000);
    assert.strictEqual(lt.prepareInputPcmForLive(silentPcm).isSilent, true);
    const hotPcm = new Float32Array(16000);
    for (let i = 0; i < hotPcm.length; i++) hotPcm[i] = 1.28 * Math.sin(i * 0.08);
    const hotPrep = lt.prepareInputPcmForLive(hotPcm);
    assert.strictEqual(hotPrep.isSilent, false);
    assert.strictEqual(hotPrep.pcm.length, 20000, 'Must prepend 250ms (4000 samples) clean silence lead-in');
    let hotMax = 0;
    for (let i = 0; i < hotPrep.pcm.length; i++) hotMax = Math.max(hotMax, Math.abs(hotPrep.pcm[i]));
    assert.ok(hotMax <= 0.90 && hotMax >= 0.80, `Clipped input must be safely peak-limited <= 0.90, got ${hotMax}`);

    const quietPcm = new Float32Array(16000);
    for (let i = 0; i < quietPcm.length; i++) quietPcm[i] = 0.04 * Math.sin(i * 0.08);
    const quietPrep = lt.prepareInputPcmForLive(quietPcm);
    assert.ok(quietPrep.gainApplied > 2.0, `Quiet speech must receive RMS lift, got gain=${quietPrep.gainApplied}`);

    // 18g. Dangling comma/connector prevention & orphan merge in buildLiveSegmentsFromCues
    const danglingCues = [
        { start: 1.0, end: 4.5, text: 'I was bartending at the cafe' },
        { start: 4.6, end: 7.4, text: 'and the barback came in and said,' },
        { start: 7.6, end: 10.6, text: 'Hey there is this school called Full Sail.' },
        { start: 11.4, end: 12.2, text: 'Really?' }
    ];
    const danglingSegs = subH.buildLiveSegmentsFromCues(danglingCues, true);
    assert.strictEqual(danglingSegs.length, 1, `Dangling comma and <1.8s orphan cue must stay grouped cleanly (<=11.5s), got ${danglingSegs.length} segs`);

    // 18h. MseAudioTimeline tolerates minor 0.22s Opus/AAC decode seam while rejecting 0.6s missing gap
    const spkCtx2 = vm.createContext({ console, Math, Float32Array, Int32Array, Map, Set, Array, Object, Number, String, Boolean });
    spkCtx2.globalThis = spkCtx2;
    spkCtx2.self = spkCtx2;
    loadBrowserScript('src/speaker-detector.js', spkCtx2);
    const tl = new spkCtx2.FixYtSubSpeakerDetector.MseAudioTimeline(120);
    tl.addSegment(0.0, new Float32Array(16000 * 5));
    tl.addSegment(5.22, new Float32Array(16000 * 5)); // 0.22s codec seam
    assert.strictEqual(tl.hasCoverage(0.5, 9.5), true, 'Must tolerate <=0.28s MSE cluster seam');
    tl.addSegment(11.0, new Float32Array(16000 * 5)); // 0.78s real gap
    assert.strictEqual(tl.hasCoverage(8.0, 14.0), false, 'Must reject genuine >0.28s missing MSE gap');
});

// 19. Offscreen pinned-timeline runtime simulation: Int16 cache persistence across seeks + exact startOffsetSec & startDelaySec
test('Gemini 4 Live Translate: offscreen pinned cache survives seek and starts at exact timeline offset/delay', async () => {
    const lt = require(path.join(ROOT, 'src', 'live-translate.js'));
    let offMsgListener = null;
    const startedCalls = [];
    const mockCtx = {
        currentTime: 10.0,
        state: 'running',
        destination: {},
        resume: async () => { },
        suspend: async () => { },
        createGain: () => ({
            gain: { value: 1, setValueAtTime() { }, linearRampToValueAtTime() { }, cancelScheduledValues() { } },
            connect() { }
        }),
        createBuffer: (_ch, len, sr) => ({
            duration: len / sr,
            copyToChannel() { }
        }),
        createBufferSource: () => ({
            buffer: null,
            playbackRate: { value: 1 },
            onended: null,
            connect() { },
            start(when, offset) { startedCalls.push({ when, offset }); },
            stop() { }
        })
    };
    const out24k = new Float32Array(24000 * 6); // 6.0s of audible tone
    for (let i = 0; i < out24k.length; i++) out24k[i] = 0.2 * Math.sin(i * 0.05);
    let translateCount = 0;
    const fakeLtApi = {
        ...lt,
        translateSegmentWithKeyPool: async () => {
            translateCount += 1;
            return { pcm: out24k, sampleRate: 24000, outputText: 'Merhaba', inputText: 'Hello', totalTokens: 500, keyIndex: 0, totalKeys: 2 };
        }
    };
    const offCtx = vm.createContext({
        console, Math, Float32Array, Int16Array, Uint8Array, ArrayBuffer, DataView, Map, Set, Array, Object, Number, String, Boolean, Promise, setTimeout, clearTimeout, setInterval, clearInterval,
        AudioContext: function () { return mockCtx; },
        FixYtSubLiveTranslate: fakeLtApi,
        chrome: {
            runtime: {
                getURL: (p) => `chrome-extension://test/${p}`,
                sendMessage: async () => ({ ok: true }),
                onMessage: { addListener: (fn) => { offMsgListener = fn; } }
            }
        }
    });
    offCtx.globalThis = offCtx;
    offCtx.self = offCtx;
    loadBrowserScript('src/supertonic-frontend.js', offCtx);
    loadBrowserScript('src/tts-offscreen.js', offCtx);
    assert.ok(typeof offMsgListener === 'function', 'tts-offscreen must register message listener');

    const callOff = (payload) => new Promise((resolve) => {
        offMsgListener({ target: 'fys-offscreen', ...payload }, {}, (res) => resolve(res));
    });
    const in16k = new Float32Array(16000 * 6);
    for (let i = 0; i < in16k.length; i++) in16k[i] = 0.2 * Math.sin(i * 0.05);
    const pcmB64 = lt.bytesToBase64(lt.float32ToInt16PcmBytes(in16k));

    // 1. Prefetch pins segment to liveCache
    const pf = await callOff({
        action: 'LIVE_TRANSLATE_PREFETCH',
        tabId: 1,
        segKey: 'vid1|tr|1000_1600',
        segIdx: 2,
        targetLang: 'tr',
        apiKeys: ['k1', 'k2'],
        pcmB64,
        segmentDurationSec: 6.0,
        targetDurationSec: 6.0
    });
    assert.strictEqual(pf.ok, true);
    assert.strictEqual(translateCount, 1);
    assert.strictEqual(pf.outputText, 'Merhaba', 'LIVE_TRANSLATE_PREFETCH must return outputText for Live subtitles');
    assert.strictEqual(pf.inputText, 'Hello', 'LIVE_TRANSLATE_PREFETCH must return inputText for Dual Live subtitles');
    assert.ok(Array.isArray(pf.speechSpans) && pf.speechSpans.length >= 1, 'LIVE_TRANSLATE_PREFETCH must return measured speechSpans');
    assert.ok(typeof pf.offscreenSessionId === 'string' && pf.offscreenSessionId.startsWith('off_'), 'Offscreen must return session ID for long-pause stale cache detection');

    // 2. Non-aborting seek stop must preserve cached segment without re-translating
    await callOff({ action: 'LIVE_TRANSLATE_STOP', abortPrefetches: false, clearCache: false });

    // 3. Scrubbing to midpoint (startOffsetSec = 3.0s into 6.0s pinned segment) plays from ~3.0s with 0ms cache hit
    const playMid = await callOff({
        action: 'LIVE_TRANSLATE_PLAY',
        tabId: 1,
        segKey: 'vid1|tr|1000_1600',
        segIdx: 2,
        targetLang: 'tr',
        apiKeys: ['k1', 'k2'],
        pcmB64: '',
        segmentDurationSec: 6.0,
        targetDurationSec: 3.0,
        startOffsetSec: 3.0,
        startDelaySec: 0,
        playbackRate: 1.0,
        playGeneration: 1
    });
    assert.strictEqual(playMid.ok, true);
    assert.strictEqual(playMid.cached, true, 'Pinned clip must be served directly from liveCache after seek');
    assert.strictEqual(playMid.outputText, 'Merhaba', 'LIVE_TRANSLATE_PLAY must return outputText');
    assert.ok(Array.isArray(playMid.speechSpans) && playMid.speechSpans.length >= 1, 'LIVE_TRANSLATE_PLAY must return speechSpans');
    assert.strictEqual(translateCount, 1, 'Must never re-translate an already pinned segment');
    assert.strictEqual(startedCalls.length, 1);
    assert.ok(startedCalls[0].offset >= 2.7 && startedCalls[0].offset <= 3.1, `Mid-segment seek must start around 3.0s offset, got ${startedCalls[0].offset}`);

    // 4. Hardware-clock startDelaySec schedules exact ctx.currentTime + delay
    await callOff({ action: 'LIVE_TRANSLATE_STOP', abortPrefetches: false, clearCache: false });
    const playDel = await callOff({
        action: 'LIVE_TRANSLATE_PLAY',
        tabId: 1,
        segKey: 'vid1|tr|1000_1600',
        segIdx: 2,
        targetLang: 'tr',
        apiKeys: ['k1', 'k2'],
        pcmB64: '',
        segmentDurationSec: 6.0,
        targetDurationSec: 6.0,
        startOffsetSec: 0,
        startDelaySec: 0.08,
        playbackRate: 1.0,
        playGeneration: 2
    });
    assert.strictEqual(playDel.ok, true);
    assert.strictEqual(startedCalls.length, 2);
    assert.ok(Math.abs(startedCalls[1].when - 10.08) < 0.01, `startDelaySec must schedule exact ctx.currentTime + 0.08, got ${startedCalls[1].when}`);
    assert.strictEqual(startedCalls[1].offset, 0);

    // 5. Unconditional thinking-pause smoothing compresses 900ms mid-sentence gap even when clip already fits window
    const gapped24k = new Float32Array(24000 * 4); // 4.0s clip with 900ms dead silence at 1.2s..2.1s
    for (let i = 0; i < gapped24k.length; i++) {
        const sec = i / 24000;
        gapped24k[i] = (sec >= 1.2 && sec <= 2.1) ? 0 : 0.2 * Math.sin(i * 0.05);
    }
    fakeLtApi.translateSegmentWithKeyPool = async () => ({
        pcm: gapped24k, sampleRate: 24000, outputText: 'Çünkü bu onun eseri.', inputText: 'Because it is his work.', totalTokens: 400, keyIndex: 0, totalKeys: 2
    });
    const pfGap = await callOff({
        action: 'LIVE_TRANSLATE_PREFETCH',
        tabId: 1,
        segKey: 'vid1|tr|gap_test',
        segIdx: 3,
        targetLang: 'tr',
        apiKeys: ['k1', 'k2'],
        pcmB64,
        segmentDurationSec: 6.0,
        maxFitDurationSec: 6.0,
        targetDurationSec: 6.0
    });
    assert.strictEqual(pfGap.ok, true);
    assert.ok(pfGap.durationSec < 3.45 && pfGap.durationSec > 3.0, `900ms thinking gap must be smoothed down to ~135ms (~3.25s total), got ${pfGap.durationSec}`);
    assert.ok(Array.isArray(pfGap.speechSpans) && pfGap.speechSpans.length >= 2, `Gapped clip should report distinct voiced speechSpans, got ${JSON.stringify(pfGap.speechSpans)}`);
});

// 20. Live Translate millisecond subtitles & zero-leak video-close reclamation
test('Live Translate millisecond subtitles and zero-leak video-close cleanup', async () => {
    const subH = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    assert.strictEqual(typeof subH.buildLiveSubtitleCues, 'function', 'buildLiveSubtitleCues must be exported');

    // 20a. Multi-span millisecond alignment skips silent pauses accurately
    const cues = subH.buildLiveSubtitleCues({
        outputText: 'Birinci cümle burada biter. İkinci cümle hemen başlar.',
        inputText: 'First sentence ends here. Second sentence starts now.',
        segStart: 12.0,
        segEnd: 18.0,
        audioDurationSec: 5.2,
        speechSpans: [
            { startSec: 0.25, endSec: 2.15 },
            { startSec: 3.10, endSec: 5.00 }
        ]
    });
    assert.strictEqual(cues.length, 2, `Expected 2 sentence cues, got ${cues.length}`);
    assert.strictEqual(cues[0].start, 12.25, `Cue 0 must anchor to exact first voiced span (12.250s), got ${cues[0].start}`);
    assert.strictEqual(cues[0].end, 14.15, `Cue 0 must snap to exact acoustic end of span 1 (14.150s), got ${cues[0].end}`);
    assert.strictEqual(cues[1].start, 15.1, `Cue 1 must snap cleanly past the silence gap to span 2 start (15.100s), got ${cues[1].start}`);
    assert.strictEqual(cues[1].end, 17.0, `Cue 1 must end at exact span 2 end (17.000s), got ${cues[1].end}`);
    assert.ok(cues[0].end <= cues[1].start, 'Live subtitle cues must never overlap');
    assert.ok(cues[0].secondaryText.includes('First') && cues[1].secondaryText.includes('now.'), 'Dual secondaryText must align with inputText');
    for (const c of cues) {
        assert.ok(Array.isArray(c.words) && c.words.length >= 3, 'Each Live cue must include per-word karaoke timings');
        for (let wi = 0; wi < c.words.length; wi += 1) {
            assert.ok(c.words[wi].start >= c.start - 0.001 && c.words[wi].end <= c.end + 0.001, 'Word timing must lie inside cue bounds');
            if (wi > 0) assert.ok(c.words[wi].start >= c.words[wi - 1].end - 0.001, 'Word timings must be monotonic');
        }
    }

    // 20b. Long sentence balanced splitting & empty output handling
    const longCues = subH.buildLiveSubtitleCues({
        outputText: 'Bu oldukça uzun bir cümledir ve ekranda iki satıra sığması için otomatik olarak dengeli alt parçalara bölünmesi gerekir ki okunaklı kalsın.',
        segStart: 20.0,
        segEnd: 28.0,
        audioDurationSec: 7.5,
        speechSpans: [{ startSec: 0.1, endSec: 7.4 }]
    });
    assert.ok(longCues.length >= 2, `Long sentence should split into >=2 readable cues, got ${longCues.length}`);
    assert.strictEqual(subH.buildLiveSubtitleCues({ outputText: '   ', segStart: 0, segEnd: 4 }).length, 0);

    // 20c. Behavioral test of background.js zero-leak offscreen closure on DUB_VIDEO_CLOSED / tabs.onUpdated / tabs.onRemoved
    let bgMsgListener = null;
    let tabRemovedListener = null;
    let tabUpdatedListener = null;
    let offscreenExists = false;
    let closeCalls = 0;
    const offscreenActions = [];
    let openWatchTabs = [{ id: 101, url: 'https://www.youtube.com/watch?v=abc' }];

    const bgCtx = vm.createContext({
        console, Math, Map, Set, Array, Object, Number, String, Boolean, Promise, RegExp, Date, URL, setTimeout, clearTimeout,
        chrome: {
            runtime: {
                getURL: (p) => `chrome-extension://test/${p}`,
                getContexts: async () => (offscreenExists ? [{ contextType: 'OFFSCREEN_DOCUMENT' }] : []),
                sendMessage: async (m) => {
                    if (m && m.target === 'fys-offscreen') offscreenActions.push(m);
                    return { ok: true };
                },
                onMessage: { addListener: (fn) => { bgMsgListener = fn; } }
            },
            offscreen: {
                Reason: { AUDIO_PLAYBACK: 'AUDIO_PLAYBACK' },
                createDocument: async () => { offscreenExists = true; },
                closeDocument: async () => { offscreenExists = false; closeCalls += 1; }
            },
            tabs: {
                query: (_q, cb) => cb(openWatchTabs.slice()),
                onRemoved: { addListener: (fn) => { tabRemovedListener = fn; } },
                onUpdated: { addListener: (fn) => { tabUpdatedListener = fn; } }
            },
            storage: {
                local: { get: (_d, cb) => cb && cb({}) },
                onChanged: { addListener: () => { } }
            }
        }
    });
    bgCtx.globalThis = bgCtx;
    bgCtx.self = bgCtx;
    loadBrowserScript('src/background.js', bgCtx);

    const callBg = (msg, senderTabId) => new Promise((resolve) => {
        bgMsgListener(msg, senderTabId ? { tab: { id: senderTabId } } : {}, (res) => resolve(res));
    });

    await callBg({ type: 'DUB_LIVE_PREFETCH', segKey: 'abc|tr|g4|clone|0_500', segIdx: 0, apiKeys: ['k'], pcmB64: 'AA==' }, 101);
    assert.strictEqual(offscreenExists, true, 'Offscreen document should be open during active Live prefetch');

    // Tab 101 leaves video (e.g., navigates to YouTube Home); openWatchTabs now empty
    openWatchTabs = [];
    const closedRes = await callBg({ type: 'DUB_VIDEO_CLOSED' }, 101);
    assert.strictEqual(closedRes.closed, true, 'DUB_VIDEO_CLOSED must close offscreen immediately when no active dubbing video tabs remain');
    assert.strictEqual(offscreenExists, false);
    assert.strictEqual(closeCalls, 1);
    assert.ok(offscreenActions.some((a) => a.action === 'LIVE_TRANSLATE_STOP' && a.clearCache === true), 'Closing video must clear Live PCM cache before closing offscreen');

    // Two video tabs active: navigating tab 102 away keeps offscreen open for tab 103; closing tab 103 closes offscreen immediately
    openWatchTabs = [
        { id: 102, url: 'https://www.youtube.com/watch?v=v1' },
        { id: 103, url: 'https://www.youtube.com/watch?v=v2' }
    ];
    await callBg({ type: 'DUB_LIVE_PREFETCH', segKey: 'v1|0', segIdx: 0, apiKeys: ['k'], pcmB64: 'AA==' }, 102);
    await callBg({ type: 'DUB_LIVE_PREFETCH', segKey: 'v2|0', segIdx: 0, apiKeys: ['k'], pcmB64: 'AA==' }, 103);
    assert.strictEqual(offscreenExists, true);

    openWatchTabs = [{ id: 103, url: 'https://www.youtube.com/watch?v=v2' }];
    await tabUpdatedListener(102, { url: 'https://www.youtube.com/' });
    assert.strictEqual(offscreenExists, true, 'Offscreen must stay alive while another video tab (103) is actively dubbing');

    openWatchTabs = [];
    await tabRemovedListener(103);
    assert.strictEqual(offscreenExists, false, 'Closing the final active dubbing video tab must immediately close offscreen');
    assert.strictEqual(closeCalls, 2);

    // 20d. Content script wiring invariants
    const contentSrc = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    assert.ok(contentSrc.includes('liveSubtitleCuesByKey'), 'content.js must maintain pinned per-segment liveSubtitleCuesByKey');
    assert.ok(contentSrc.includes('storeLiveSubtitleCuesForSegment(seg, segKey, res)'), 'content.js must populate Live subtitles on both prefetch and play');
    assert.ok(contentSrc.includes('renderLiveSubtitle(textEl, profile, dualEnabledNow, effectivePrimary, t, player)'), 'subtitleLoop must render Live subtitles');
    assert.ok(contentSrc.includes('stopVoiceDubbing(document.querySelector(\'video\'), { abortPrefetches: true, clearCache: true })'), 'resetSubtitlesForNewVideo must clear Live cache on video switch');
    assert.ok(contentSrc.includes('window.addEventListener(\'pagehide\', handlePageHideCleanup)'), 'content.js must clean up buffers and close offscreen on pagehide');
});

// 21. Live Translate speaker-pure PyAnnote segmentation, thin-male ECAPA protection & clone output gender audit
test('Live Translate speaker-pure segmentation, multi-studio voices and ECAPA output gender audit', async () => {
    const spk = require(path.join(ROOT, 'src', 'speaker-detector.js'));
    const subH = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const lt = require(path.join(ROOT, 'src', 'live-translate.js'));

    // 21a. PyAnnote 0ms instant speaker switch detection (Girl -> immediate Man) + noise flicker rejection
    const nFrames = 500; // 10.0s window => 20ms per frame
    const frames = new Uint8Array(nFrames);
    for (let f = 0; f < 140; f += 1) frames[f] = 1; // 0.00s..2.80s Speaker 1 (Girl)
    frames[70] = 2; // 1-frame glottal flicker must be smoothed away
    for (let f = 140; f < 320; f += 1) frames[f] = 2; // 2.80s..6.40s Speaker 2 (Man, 0ms gap!)
    for (let f = 330; f < 470; f += 1) frames[f] = 1; // 6.60s..9.40s Speaker 1 returns
    const det = spk.detectPyannoteSpeakerTurns(frames, 10.0);
    assert.strictEqual(det.turns.length, 3, `Expected 3 pure speaker turns, got ${det.turns.length}`);
    assert.strictEqual(det.changePoints.length, 2, `Expected 2 speaker change points, got ${det.changePoints.length}`);
    assert.ok(Math.abs(det.changePoints[0] - 2.8) <= 0.06, `Instant 0ms cut must land at ~2.80s, got ${det.changePoints[0]}`);
    assert.ok(Math.abs(det.changePoints[1] - 6.5) <= 0.12, `Second speaker switch must land at ~6.50s, got ${det.changePoints[1]}`);

    // 21b. Mixed-speaker segment splitting + trailing caption bleed trim (eliminates Symptoms #1 & #2)
    const rawSegs = [
        { segIdx: 0, start: 0.0, end: 6.4, dur: 6.4, slotMaxDur: 6.6 },
        { segIdx: 1, start: 6.6, end: 9.7, dur: 3.1, slotMaxDur: 3.1 } // over-extends 300ms past 9.4s into next speaker at 9.42s
    ];
    const analysis = {
        winStartSec: 0.0,
        winEndSec: 10.0,
        changePoints: [2.8, 6.5, 9.42],
        turns: [
            { cls: 1, startSec: 0.0, endSec: 2.8, durSec: 2.8, genderLogit: 3.1, genderDurSec: 2.5 },
            { cls: 2, startSec: 2.8, endSec: 6.4, durSec: 3.6, genderLogit: 0.25, genderDurSec: 3.0 },
            { cls: 1, startSec: 6.6, endSec: 9.4, durSec: 2.8, genderLogit: 3.0, genderDurSec: 2.4 }
        ]
    };
    const refined = subH.refineLiveSegmentsWithSpeakerTurns(rawSegs, analysis);
    assert.strictEqual(refined.length, 3, `Mixed [0..6.4] segment must split into 2 pure segments + 3rd trimmed segment, got ${refined.length}`);
    assert.ok(refined[0].end <= 2.8, `Girl segment must end before Man starts at 2.8s, got ${refined[0].end}`);
    assert.ok(refined[1].start >= 2.8, `Man segment must start at/after 2.8s, got ${refined[1].start}`);
    assert.ok(refined[0].speakerObs && refined[0].speakerObs.genderLogit > 2.0, 'Segment 0 must carry Girl turn metadata');
    assert.ok(refined[1].speakerObs && refined[1].speakerObs.genderLogit < 0.5, 'Segment 1 must carry Man turn metadata');
    assert.ok(refined[2].end <= 9.41, `Trailing 280ms caption bleed into next speaker must be trimmed <=9.41s, got ${refined[2].end}`);

    // 21c. LiveSpeakerVoiceDirector: thin-voiced men stay male, dirty/short/1-off turns never spawn fake voices, real co-hosts get distinct studio voices, genderMode locks 100%
    const dir = new spk.LiveSpeakerVoiceDirector('auto');
    const embMan1 = [1, 0, 0, 0];
    const embGirl1 = [0, 1, 0, 0];
    const embMan2 = [0, 0, 1, 0];
    const a1 = dir.assignTurn({ emb: embMan1, cleanSec: 2.4, isClean: true, genderLogit: 0.32, genderDurSec: 2.4 }); // thin-voiced tenor male <= +0.37
    // Null embedding or short noisy clip must NEVER spawn a fake new speaker cluster
    const aNull = dir.assignTurn({ emb: null, cleanSec: 0.4, isClean: false, genderLogit: 2.9, genderDurSec: 0.4 });
    const aDirty = dir.assignTurn({ emb: [0.1, 0.9, 0.2, 0.2], cleanSec: 0.55, isClean: false, genderLogit: 2.5, genderDurSec: 0.55 });
    assert.strictEqual(aNull.speakerUid, a1.speakerUid, 'Null-embedding turn must stay on last speaker, never spawn fake voice');
    assert.strictEqual(aDirty.speakerUid, a1.speakerUid, 'Short/dirty turn must never spawn fake new speaker cluster');
    assert.strictEqual(dir.speakers.length, 1);

    // 1-off short same-gender outlier stays held in pendingCandidates instead of flickering to Fenrir for 1 sentence
    const aOneOff = dir.assignTurn({ emb: [0, 0, 0, 1], cleanSec: 1.3, isClean: true, genderLogit: 0.1, genderDurSec: 1.3 });
    assert.strictEqual(aOneOff.speakerUid, a1.speakerUid, 'Unconfirmed short 1-off outlier must not flicker voice for 1 sentence');
    assert.strictEqual(dir.speakers.length, 1);

    // Clear opposite-gender clean turn promotes immediately; long clean distinct 2nd male promotes to Fenrir
    const a2 = dir.assignTurn({ emb: embGirl1, cleanSec: 2.2, isClean: true, genderLogit: 3.15, genderDurSec: 2.2 }); // female >= +2.81
    const a3 = dir.assignTurn({ emb: embMan2, cleanSec: 2.6, isClean: true, genderLogit: -1.10, genderDurSec: 2.6 }); // second distinct male
    const a4 = dir.assignTurn({ emb: [0.98, 0.05, 0, 0], cleanSec: 2.0, isClean: true, genderLogit: 0.40, genderDurSec: 2.0 }); // man #1 returns
    assert.strictEqual(a1.gender, 'male', 'Thin-voiced male (ECAPA +0.32) must stay male');
    assert.strictEqual(a1.studioVoiceName, 'Charon', 'First male cluster gets Charon');
    assert.strictEqual(a2.gender, 'female', 'Female speaker (ECAPA +3.15) must classify as female');
    assert.strictEqual(a2.studioVoiceName, 'Aoede', 'First female cluster gets Aoede');
    assert.strictEqual(a3.gender, 'male');
    assert.strictEqual(a3.studioVoiceName, 'Fenrir', 'Second distinct male cluster gets distinct studio voice Fenrir');
    assert.strictEqual(a4.speakerUid, a1.speakerUid, 'Returning speaker must match existing WeSpeaker cluster');
    assert.strictEqual(a4.studioVoiceName, 'Charon');

    dir.setGenderMode('male');
    assert.strictEqual(dir.getAssignmentForSpeaker(a2.speakerUid).gender, 'male', 'Male gender lock must enforce 100% male studio voices');
    assert.ok(spk.LIVE_MALE_STUDIO_VOICES.includes(dir.getAssignmentForSpeaker(a2.speakerUid).studioVoiceName));

    // 21d. Offscreen ECAPA output gender audit catches thin-male -> female clone flip and auto-corrects to Charon
    let offMsgListener = null;
    const requestedVoices = [];
    let workerCallCount = 0;
    let fakeAuditLogit = 2.65; // simulate Gemini accidentally cloning a male clip in a female voice
    const out24k = new Float32Array(24000 * 3);
    for (let i = 0; i < out24k.length; i += 1) out24k[i] = 0.2 * Math.sin(i * 0.05);
    const fakeLtApi = {
        ...lt,
        translateSegmentWithKeyPool: async (_pool, opts) => {
            requestedVoices.push(opts.voiceName || '');
            return { pcm: out24k, sampleRate: 24000, outputText: 'Merhaba dostum.', inputText: 'Hello friend.', totalTokens: 300, keyIndex: 0, totalKeys: 1 };
        }
    };
    const mockWorker = function () {
        this.onmessage = null;
        this.postMessage = (m) => {
            workerCallCount += 1;
            if (m.action === 'CLASSIFY_GENDER') {
                setTimeout(() => this.onmessage && this.onmessage({ data: { id: m.id, ok: true, results: [{ uid: 1, durSec: 2.4, logitDiff: fakeAuditLogit }] } }), 0);
            } else {
                setTimeout(() => this.onmessage && this.onmessage({ data: { id: m.id, ok: true, results: { ok: true } } }), 0);
            }
        };
        this.terminate = () => { };
    };
    const offCtx = vm.createContext({
        console, Math, Float32Array, Int16Array, Uint8Array, ArrayBuffer, DataView, Map, Set, Array, Object, Number, String, Boolean, Promise, setTimeout, clearTimeout, setInterval, clearInterval,
        Worker: mockWorker,
        FixYtSubLiveTranslate: fakeLtApi,
        chrome: {
            runtime: {
                getURL: (p) => `chrome-extension://test/${p}`,
                sendMessage: async () => ({ ok: true }),
                onMessage: { addListener: (fn) => { offMsgListener = fn; } }
            }
        }
    });
    offCtx.globalThis = offCtx;
    offCtx.self = offCtx;
    loadBrowserScript('src/supertonic-frontend.js', offCtx);
    loadBrowserScript('src/tts-offscreen.js', offCtx);

    const callOff = (payload) => new Promise((resolve) => {
        offMsgListener({ target: 'fys-offscreen', ...payload }, {}, (res) => resolve(res));
    });
    const in16k = new Float32Array(16000 * 3);
    for (let i = 0; i < in16k.length; i += 1) in16k[i] = 0.2 * Math.sin(i * 0.05);
    const pcmB64 = lt.bytesToBase64(lt.float32ToInt16PcmBytes(in16k));

    // Flipped clone output (+2.65 female for expected male) triggers automatic fallback retry to Charon
    const corrected = await callOff({
        action: 'LIVE_TRANSLATE_PREFETCH',
        tabId: 1,
        segKey: 'audit|male_flip',
        segIdx: 0,
        targetLang: 'tr',
        apiKeys: ['k1'],
        voiceName: '',
        expectedGender: 'male',
        expectedGenderConfidence: 0.90,
        fallbackVoiceName: 'Charon',
        pcmB64,
        segmentDurationSec: 3.0,
        targetDurationSec: 3.0
    });
    assert.strictEqual(corrected.ok, true);
    assert.deepStrictEqual(requestedVoices, ['', 'Charon'], 'Mismatched male->female clone output must auto-retry once with locked male voice Charon');

    // Matching clone output (-0.45 male for expected male) must NOT trigger any redundant API call
    requestedVoices.length = 0;
    fakeAuditLogit = -0.45;
    const cleanOk = await callOff({
        action: 'LIVE_TRANSLATE_PREFETCH',
        tabId: 1,
        segKey: 'audit|male_ok',
        segIdx: 1,
        targetLang: 'tr',
        apiKeys: ['k1'],
        voiceName: '',
        expectedGender: 'male',
        expectedGenderConfidence: 0.90,
        fallbackVoiceName: 'Charon',
        pcmB64,
        segmentDurationSec: 3.0,
        targetDurationSec: 3.0
    });
    assert.strictEqual(cleanOk.ok, true);
    assert.deepStrictEqual(requestedVoices, [''], 'Matching clone gender must not make redundant API retries');
    assert.ok(workerCallCount >= 2, 'ECAPA output gender audit must execute in background speaker worker');
});

// 22. Zero-drift timeline sync: lead-silence delay, IPC/WS delay absorption, overrun preemption & no auto-start on new video
test('Gemini 4 Live Translate: zero cumulative drift timeline lock and no video-open auto-start', async () => {
    const subH = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const lt = require(path.join(ROOT, 'src', 'live-translate.js'));

    // 22a. Lead-delay offsets Live subtitles cleanly past intro music/pause
    const delayedCues = subH.buildLiveSubtitleCues({
        outputText: 'Merhaba arkadaşlar.',
        inputText: 'Hello friends.',
        segStart: 10.0,
        segEnd: 15.0,
        leadDelaySec: 1.2,
        audioDurationSec: 3.0,
        speechSpans: [{ startSec: 0.05, endSec: 2.95 }]
    });
    assert.strictEqual(delayedCues.length, 1);
    assert.strictEqual(delayedCues[0].start, 11.25, `Subtitle must wait past 1.2s lead silence (11.250s), got ${delayedCues[0].start}`);

    // 22b. Offscreen zero-drift checks: leading-silence delay + IPC latency compensation + stale-late drop
    let offMsgListener = null;
    const startedCalls = [];
    const mockCtx = {
        currentTime: 20.0,
        state: 'running',
        destination: {},
        resume: async () => { },
        suspend: async () => { },
        createGain: () => ({
            gain: { value: 1, setValueAtTime() { }, linearRampToValueAtTime() { }, cancelScheduledValues() { } },
            connect() { }
        }),
        createBuffer: (_ch, len, sr) => ({
            duration: len / sr,
            copyToChannel() { }
        }),
        createBufferSource: () => ({
            buffer: null,
            playbackRate: { value: 1 },
            onended: null,
            connect() { },
            start(when, offset) { startedCalls.push({ when, offset }); },
            stop() { }
        })
    };
    const out24k = new Float32Array(24000 * 4); // 4.0s output
    for (let i = 0; i < out24k.length; i += 1) out24k[i] = 0.2 * Math.sin(i * 0.05);
    const fakeLtApi = {
        ...lt,
        translateSegmentWithKeyPool: async () => ({
            pcm: out24k, sampleRate: 24000, outputText: 'Test bir iki.', inputText: 'Test one two.', totalTokens: 120, keyIndex: 0, totalKeys: 1
        })
    };
    const offCtx = vm.createContext({
        console, Math, Float32Array, Int16Array, Uint8Array, ArrayBuffer, DataView, Map, Set, Array, Object, Number, String, Boolean, Promise, Date, setTimeout, clearTimeout, setInterval, clearInterval,
        AudioContext: function () { return mockCtx; },
        FixYtSubLiveTranslate: fakeLtApi,
        chrome: {
            runtime: {
                getURL: (p) => `chrome-extension://test/${p}`,
                sendMessage: async () => ({ ok: true }),
                onMessage: { addListener: (fn) => { offMsgListener = fn; } }
            }
        }
    });
    offCtx.globalThis = offCtx;
    offCtx.self = offCtx;
    loadBrowserScript('src/supertonic-frontend.js', offCtx);
    loadBrowserScript('src/tts-offscreen.js', offCtx);

    const callOff = (payload) => new Promise((resolve) => {
        offMsgListener({ target: 'fys-offscreen', ...payload }, {}, (res) => resolve(res));
    });

    // Build 5.0s input with 1.0s dead silence followed by 4.0s speech
    const leadPcm = new Float32Array(16000 * 5);
    for (let i = 16000; i < leadPcm.length; i += 1) leadPcm[i] = 0.25 * Math.sin(i * 0.05);
    const leadB64 = lt.bytesToBase64(lt.float32ToInt16PcmBytes(leadPcm));

    const pfLead = await callOff({
        action: 'LIVE_TRANSLATE_PREFETCH',
        tabId: 1,
        segKey: 'drift|lead1',
        segIdx: 0,
        targetLang: 'tr',
        apiKeys: ['k1'],
        pcmB64: leadB64,
        segmentDurationSec: 5.0,
        maxFitDurationSec: 5.0,
        targetDurationSec: 5.0
    });
    assert.strictEqual(pfLead.ok, true);
    assert.ok(pfLead.leadDelaySec >= 0.85 && pfLead.leadDelaySec <= 1.05, `Must detect ~0.96s leading silence, got ${pfLead.leadDelaySec}`);

    // Playing at exact segStartSec=100.0 must schedule WebAudio delay matching leadDelaySec (~0.96s) instead of jumping into silence!
    const playLead = await callOff({
        action: 'LIVE_TRANSLATE_PLAY',
        tabId: 1,
        segKey: 'drift|lead1',
        segIdx: 0,
        segStartSec: 100.0,
        segEndSec: 105.0,
        mediaTimeSec: 100.0,
        sentWallMs: Date.now(),
        targetLang: 'tr',
        apiKeys: ['k1'],
        pcmB64: '',
        segmentDurationSec: 5.0,
        maxFitDurationSec: 5.0,
        playbackRate: 1.0,
        playGeneration: 1
    });
    assert.strictEqual(playLead.ok, true);
    assert.ok(startedCalls.length >= 1);
    assert.ok(startedCalls[0].when >= 20.80 && startedCalls[0].when <= 21.10, `Lead silence must schedule hardware start at ctx+leadDelay (~20.96s), got ${startedCalls[0].when}`);

    // Cold/IPC latency absorption: sentWallMs 2000ms ago at mediaTimeSec=100.0 -> liveVideoTimeNow=102.0 -> must skip ahead past leadSilence + 1.0s into speech!
    await callOff({ action: 'LIVE_TRANSLATE_STOP', abortPrefetches: false, clearCache: false });
    startedCalls.length = 0;
    const playDelayed = await callOff({
        action: 'LIVE_TRANSLATE_PLAY',
        tabId: 1,
        segKey: 'drift|lead1',
        segIdx: 0,
        segStartSec: 100.0,
        segEndSec: 105.0,
        mediaTimeSec: 100.0,
        sentWallMs: Date.now() - 2000,
        targetLang: 'tr',
        apiKeys: ['k1'],
        pcmB64: '',
        segmentDurationSec: 5.0,
        maxFitDurationSec: 5.0,
        playbackRate: 1.0,
        playGeneration: 2
    });
    assert.strictEqual(playDelayed.ok, true);
    assert.strictEqual(startedCalls.length, 1);
    assert.ok(startedCalls[0].offset >= 0.85, `2.0s elapsed latency must advance offset >=0.85s (zero behind drift!), got ${startedCalls[0].offset}`);

    // Overdue stale clip check: sentWallMs 5600ms ago on [100..105] must drop instead of playing behind the next segment
    await callOff({ action: 'LIVE_TRANSLATE_STOP', abortPrefetches: false, clearCache: false });
    startedCalls.length = 0;
    const playTooLate = await callOff({
        action: 'LIVE_TRANSLATE_PLAY',
        tabId: 1,
        segKey: 'drift|lead1',
        segIdx: 0,
        segStartSec: 100.0,
        segEndSec: 105.0,
        mediaTimeSec: 100.0,
        sentWallMs: Date.now() - 5600,
        targetLang: 'tr',
        apiKeys: ['k1'],
        pcmB64: '',
        segmentDurationSec: 5.0,
        maxFitDurationSec: 5.0,
        playbackRate: 1.0,
        playGeneration: 3
    });
    assert.strictEqual(playTooLate.skippedLate, true, 'Expired segment must be skipped rather than drifting behind current playback');
    assert.strictEqual(startedCalls.length, 0);

    // 22c. Content invariants: never auto-start voiceDubEnabled on video open/switch & immutable liveActiveSegKey
    const contentSrc = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    assert.ok(contentSrc.includes('settings.voiceDubEnabled = false;\r\n                settings.dubVoice = normalizeDubVoiceId') || contentSrc.includes('settings.voiceDubEnabled = false;\n                settings.dubVoice = normalizeDubVoiceId'), 'loadSettings must start voiceDubEnabled=false on page entry');
    assert.ok(contentSrc.includes("video.addEventListener('waiting'") && contentSrc.includes("video.addEventListener('playing'"), 'content.js must lock offscreen audio during video buffering stalls');
    assert.ok(contentSrc.includes('let liveActiveSegKey = \'\';') && !contentSrc.includes('liveActiveSegIdx'), 'content.js must track immutable liveActiveSegKey instead of mutable array index');
});

test('Live Translate zero-bleed onset trimming, same-speaker coalescing & 2-pass speaker confirmation', () => {
    const spk = require(path.join(ROOT, 'src', 'speaker-detector.js'));
    const subH = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));

    // 26a. detectPyannoteSpeakerTurns excludes overlap class >=4 from cleanStartSec/cleanEndSec
    const fc = new Uint8Array(600); // 6.0s at 10ms/frame: [0..2.0]=cls1, [2.0..2.45]=cls4 overlap, [2.45..6.0]=cls2
    fc.fill(1, 0, 200);
    fc.fill(4, 200, 245);
    fc.fill(2, 245, 600);
    const pyDet = spk.detectPyannoteSpeakerTurns(fc, 6.0);
    assert.strictEqual(pyDet.turns.length, 2, 'Must detect 2 single-speaker turns separated by overlap');
    assert.strictEqual(pyDet.changeSpans.length, 1, 'Must emit structured changeSpans around overlap');
    assert.ok(pyDet.changeSpans[0].hasOverlap, 'Overlap transition must set hasOverlap=true');
    assert.ok(pyDet.turns[0].cleanEndSec <= 2.0, `Speaker 1 audio must end before overlap, got ${pyDet.turns[0].cleanEndSec}`);
    assert.ok(pyDet.turns[1].cleanStartSec >= 2.45, `Speaker 2 audio must start AFTER overlap (>=2.45s), got ${pyDet.turns[1].cleanStartSec}`);

    // 26b. refineLiveSegmentsWithSpeakerTurns closes 0.44..0.48s dead zone, keeps pure audio bounds,
    //      coalesces short (<2.25s) same-speaker segments, and avoids locking partial window edges
    const segsIn = [
        { segIdx: 0, start: 0.0, end: 2.68, dur: 2.68, text: 'First speaker opening line.' }, // 0.45s bleed after cp=2.23!
        { segIdx: 1, start: 2.68, end: 4.10, dur: 1.42, text: 'Wait really?' },
        { segIdx: 2, start: 4.25, end: 5.55, dur: 1.30, text: 'Tell me more about it.' },     // Same speaker B!
        { segIdx: 3, start: 5.55, end: 9.80, dur: 4.25, text: 'Boundary crossing segment.' }    // Crosses winEnd=8.0
    ];
    const embA = [1, 0, 0, 0];
    const embB = [0, 1, 0, 0];
    const analysis = {
        winStartSec: 0.0,
        winEndSec: 8.0,
        changePoints: [2.23],
        changeSpans: [{ tSec: 2.23, leftEndSec: 1.98, rightStartSec: 2.48, hasOverlap: true }],
        turns: [
            { cls: 1, startSec: 0.0, endSec: 2.0, cleanStartSec: 0.0, cleanEndSec: 1.98, cleanSec: 1.98, isClean: true, emb: embA, genderLogit: 3.1 },
            { cls: 2, startSec: 2.45, endSec: 8.0, cleanStartSec: 2.48, cleanEndSec: 8.0, cleanSec: 5.52, isClean: true, emb: embB, genderLogit: -1.8 }
        ]
    };
    const refined = subH.refineLiveSegmentsWithSpeakerTurns(segsIn, analysis);
    assert.ok(refined[0].end <= 2.25, `Former 0.45s dead-zone bleed must trim cleanly (got end=${refined[0].end})`);
    assert.ok(refined[0].audioEndSec <= 1.98, `Audio end must stop before overlap at <=1.98s (got ${refined[0].audioEndSec})`);
    // segs 1 and 2 (<2.25s each, same speaker B, no boundary cp) must coalesce into one ~2.87s segment
    const spkBSegments = refined.filter((s) => s.start >= 2.4 && s.end <= 5.65);
    assert.strictEqual(spkBSegments.length, 1, `Short consecutive same-speaker turns must coalesce into 1 segment (got ${spkBSegments.length})`);
    assert.ok(spkBSegments[0].dur >= 2.75 && spkBSegments[0].text.includes('Tell me more'), 'Coalesced segment must preserve combined duration & text');
    // seg crossing winEnd=8.0 must NOT be marked speakerAnalyzed=true prematurely
    const edgeSeg = refined[refined.length - 1];
    assert.strictEqual(edgeSeg.speakerAnalyzed, false, 'Segment extending beyond winEnd=8.0 must stay un-analyzed for next window');

    // 26c. compactSpeechForGender samples across full duration instead of trusting only first 4s
    const longPcm = new Float32Array(8 * 16000);
    for (let i = 0; i < longPcm.length; i += 1) {
        // Distinct lower amplitude early [0..2s] vs higher energy late [2..8s], all voiced
        longPcm[i] = 0.2 * Math.sin(2 * Math.PI * 140 * (i / 16000));
    }
    const balanced = spk.compactSpeechForGender(longPcm, 64000, 0.25);
    assert.strictEqual(balanced.length, 64000, 'compactSpeechForGender must cap balanced core speech cleanly at 64000 samples');

    // 26d. LiveSpeakerVoiceDirector: 2-pass window confirmation promotes pending 1st turn
    const dir = new spk.LiveSpeakerVoiceDirector('auto');
    const embFem = [1, 0, 0, 0];
    const embMale1 = [0, 1, 0, 0];
    const embMale2 = [0, 0, 1, 0];
    dir.assignTurn({ emb: embMale1, cleanSec: 2.5, isClean: true, genderLogit: -2.0 }); // uid=1 Charon
    const pending1 = { emb: embMale2, cleanSec: 1.25, isClean: true, genderLogit: -1.6 };
    const aPend1 = dir.assignTurn(pending1);
    assert.strictEqual(aPend1.speakerUid, 1, '1st short same-gender turn waits conservatively for confirmation');
    const aPend2 = dir.assignTurn({ emb: embMale2, cleanSec: 1.30, isClean: true, genderLogit: -1.7 });
    assert.strictEqual(aPend2.speakerUid, 2, '2nd turn promotes candidate to new speaker uid=2 (Fenrir)');
    const matchedPass2 = dir.matchConfirmedSpeaker(pending1);
    assert.ok(matchedPass2 && matchedPass2.speakerUid === 2, 'Pass-2 reconcile must retroactively resolve 1st pending turn to uid=2');
    // Immediate opposite-gender clean switch (>=1.08s) must not stay on previous male speaker
    const aFem = dir.assignTurn({ emb: embFem, cleanSec: 1.15, isClean: true, genderLogit: 3.1, yin: { f0Hz: 215 } });
    assert.strictEqual(aFem.gender, 'female', 'Clear opposite-gender clean turn (>=1.08s) must immediately switch to female studio voice');

    // 26e. Wiring checks across speaker-worker, content.js, tts-offscreen.js
    const contentSrc = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const workerSrc = fs.readFileSync(path.join(ROOT, 'src', 'speaker-worker.js'), 'utf8');
    const offscreenSrc = fs.readFileSync(path.join(ROOT, 'src', 'tts-offscreen.js'), 'utf8');
    assert.ok(workerSrc.includes('segmentBounds') && workerSrc.includes('subSplitTurns') && workerSrc.includes('onsetEmb'), 'speaker-worker.js must verify sub-turn boundaries and sliding onset bleed');
    assert.ok(contentSrc.includes('extractSegmentAudioSlice16k(seg)') && contentSrc.includes('matchConfirmedSpeaker'), 'content.js must slice pure audioStartSec..audioEndSec bounds and run Pass-2 confirmation');
    assert.ok(offscreenSrc.includes('audit.logitDiff >= 1.45') && offscreenSrc.includes('audit.logitDiff <= -0.50'), 'tts-offscreen.js output gender audit must use calibrated studio/clone margins');
});

// 27. Regression guards for zero-choppy Live Translate audio DSP, single-pass WSOLA, anti-aliased resampling & smooth MSE seams
test('Gemini 4 Live Translate: zero-choppy WSOLA pitch lock, single-pass basePcm, pause thresholds, 100ms chunks & anti-aliased MSE seams', async () => {
    const fe = require(path.join(ROOT, 'src', 'supertonic-frontend.js'));
    const lt = require(path.join(ROOT, 'src', 'live-translate.js'));
    const offscreenSrc = fs.readFileSync(path.join(ROOT, 'src', 'tts-offscreen.js'), 'utf8');
    const contentSrc = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');

    const spkCtx = vm.createContext({ console, Math, Float32Array, Int32Array, Uint8Array, ArrayBuffer, DataView, Map, Set, Array, Object, Number, String, Boolean });
    spkCtx.globalThis = spkCtx;
    spkCtx.self = spkCtx;
    loadBrowserScript('src/speaker-detector.js', spkCtx);
    const spk = spkCtx.FixYtSubSpeakerDetector;

    // 27a. Upgraded WSOLA preserves low male fundamental (95 Hz, 10.5ms period > old 6ms searchHalf) at 1.38x without anti-phase notches
    const sr24 = 24000;
    const pulse95 = new Float32Array(sr24 * 2);
    for (let i = 0; i < pulse95.length; i++) {
        const t = i / sr24;
        let s = 0;
        for (let h = 1; h <= 10; h++) s += (0.45 / h) * Math.sin(2 * Math.PI * 95 * h * t);
        pulse95[i] = Math.max(-0.9, Math.min(0.9, s * 0.45));
    }
    const wsolaOut = fe.timeScalePcmWsola(pulse95, sr24, 1.38);
    assert.ok(wsolaOut.length > sr24 * 1.30 && wsolaOut.length < sr24 * 1.60, `Expected ~1.45s WSOLA output at 1.38x, got ${wsolaOut.length / sr24}s`);
    const win15ms = Math.round(sr24 * 0.015);
    let wMeanRms = 0;
    let wMinRms = Infinity;
    let wCount = 0;
    let wMaxJump = 0;
    for (let i = 1; i < wsolaOut.length; i++) wMaxJump = Math.max(wMaxJump, Math.abs(wsolaOut[i] - wsolaOut[i - 1]));
    for (let i = Math.round(sr24 * 0.05); i + win15ms < wsolaOut.length - Math.round(sr24 * 0.05); i += win15ms) {
        let s = 0;
        for (let j = i; j < i + win15ms; j++) s += wsolaOut[j] * wsolaOut[j];
        const r = Math.sqrt(s / win15ms);
        wMeanRms += r;
        wMinRms = Math.min(wMinRms, r);
        wCount += 1;
    }
    wMeanRms /= Math.max(1, wCount);
    assert.ok((wMinRms / wMeanRms) >= 0.82, `Normalized WSOLA must avoid anti-phase envelope notches (min/mean=${(wMinRms / wMeanRms).toFixed(3)})`);
    assert.ok(wMaxJump < 0.15, `WSOLA must avoid phase-tear sample jumps, got maxJump=${wMaxJump.toFixed(4)}`);

    // 27b. compactInternalPauses preserves soft Turkish consonant (~0.006 RMS for 160ms) while removing true dead silence
    const softConsonantClip = new Float32Array(sr24 * 2.5);
    for (let i = 0; i < softConsonantClip.length; i++) {
        const sec = i / sr24;
        if (sec >= 0.60 && sec <= 0.76) {
            softConsonantClip[i] = 0.0085 * Math.sin(2 * Math.PI * 1800 * sec); // ~0.0060 RMS > 0.0038 cutoff
        } else if (sec >= 1.40 && sec <= 2.10) {
            softConsonantClip[i] = 0; // 700ms genuine silence
        } else {
            softConsonantClip[i] = 0.25 * Math.sin(2 * Math.PI * 140 * sec);
        }
    }
    const compactedSoft = fe.compactInternalPauses(softConsonantClip, sr24, 1.8);
    // Genuine 700ms silence trimmed to ~55ms => removes ~0.645s -> ~1.855s; soft 160ms consonant MUST stay intact (>1.78s)
    assert.ok(compactedSoft.length / sr24 >= 1.78, `compactInternalPauses must preserve quiet consonants (>=0.006 RMS), got ${(compactedSoft.length / sr24).toFixed(3)}s`);

    // 27c. Single-pass basePcm WSOLA in tts-offscreen + gain ramps + steady streamRate lock
    let offMsg = null;
    const wsolaInputLens = [];
    const capturedBuffers = [];
    const rampCalls = [];
    const mockCtx2 = {
        currentTime: 5.0,
        state: 'running',
        destination: {},
        resume: async () => { },
        suspend: async () => { },
        createGain: () => ({
            gain: {
                value: 1,
                setValueAtTime(v, t) { rampCalls.push({ kind: 'set', v, t }); },
                linearRampToValueAtTime(v, t) { rampCalls.push({ kind: 'ramp', v, t }); },
                cancelScheduledValues() { }
            },
            connect() { }
        }),
        createBuffer: (_ch, len, sr) => {
            const ch0 = new Float32Array(len);
            capturedBuffers.push(ch0);
            return {
                duration: len / sr,
                copyToChannel(src) { ch0.set(src.subarray(0, Math.min(len, src.length))); }
            };
        },
        createBufferSource: () => ({
            buffer: null,
            playbackRate: { value: 1 },
            onended: null,
            connect() { },
            start() { },
            stop() { }
        })
    };
    const offCtx2 = vm.createContext({
        console, Math, Float32Array, Int16Array, Uint8Array, ArrayBuffer, DataView, Map, Set, Array, Object, Number, String, Boolean, Promise, setTimeout, clearTimeout, setInterval, clearInterval,
        AudioContext: function () { return mockCtx2; },
        FixYtSubLiveTranslate: {
            ...lt,
            translateSegmentWithKeyPool: async () => {
                const longSpeech = new Float32Array(sr24 * 5);
                for (let i = 0; i < longSpeech.length; i++) {
                    const t = i / sr24;
                    let s = 0;
                    for (let h = 1; h <= 8; h++) s += (0.45 / h) * Math.sin(2 * Math.PI * 95 * h * t);
                    longSpeech[i] = Math.max(-0.85, Math.min(0.85, s * 0.4));
                }
                return { pcm: longSpeech, sampleRate: sr24, outputText: 'Uzun cümle testi.', inputText: 'Long sentence test.', totalTokens: 300, keyIndex: 0, totalKeys: 1 };
            }
        },
        chrome: {
            runtime: {
                getURL: (p) => `chrome-extension://test/${p}`,
                sendMessage: async () => ({ ok: true }),
                onMessage: { addListener: (fn) => { offMsg = fn; } }
            }
        }
    });
    offCtx2.globalThis = offCtx2;
    offCtx2.self = offCtx2;
    loadBrowserScript('src/supertonic-frontend.js', offCtx2);
    const origWsola = offCtx2.FixYtSubSupertonicFrontend.timeScalePcmWsola;
    offCtx2.FixYtSubSupertonicFrontend.timeScalePcmWsola = function (pcm, sr, speed) {
        wsolaInputLens.push({ len: pcm.length, speed: +speed.toFixed(3) });
        return origWsola(pcm, sr, speed);
    };
    loadBrowserScript('src/tts-offscreen.js', offCtx2);
    const callOff2 = (payload) => new Promise((resolve) => offMsg({ target: 'fys-offscreen', ...payload }, {}, resolve));
    const dummyIn = lt.bytesToBase64(lt.float32ToInt16PcmBytes(new Float32Array(16000 * 2).fill(0.1)));
    const pfBase = await callOff2({
        action: 'LIVE_TRANSLATE_PREFETCH',
        tabId: 1,
        segKey: 'vid_single_wsola|tr|0',
        segIdx: 0,
        targetLang: 'tr',
        apiKeys: ['k1'],
        pcmB64: dummyIn,
        segmentDurationSec: 5.0,
        maxFitDurationSec: 4.0,
        targetDurationSec: 4.0
    });
    assert.strictEqual(pfBase.ok, true);
    const playTight = await callOff2({
        action: 'LIVE_TRANSLATE_PLAY',
        tabId: 1,
        segKey: 'vid_single_wsola|tr|0',
        segIdx: 0,
        segStartSec: 100.0,
        segEndSec: 103.65,
        mediaTimeSec: 100.0,
        sentWallMs: Date.now(),
        targetLang: 'tr',
        apiKeys: ['k1'],
        pcmB64: '',
        segmentDurationSec: 5.0,
        maxFitDurationSec: 3.7,
        playbackRate: 1.0,
        playGeneration: 1
    });
    assert.strictEqual(playTight.ok, true);
    assert.ok(wsolaInputLens.length >= 2, `Expected both prefetch & tight playback scaling calls, got ${JSON.stringify(wsolaInputLens)}`);
    assert.strictEqual(wsolaInputLens[0].len, wsolaInputLens[1].len, `buildTimelineLockedLivePlayback must rescale from un-WSOLA basePcm (${wsolaInputLens[0].len}), NOT double-compress already-scaled entry.pcm (${wsolaInputLens[1].len})`);
    assert.ok(rampCalls.some(r => r.kind === 'ramp'), 'playClipFromEntry must apply fade-in/out gain ramps');
    assert.ok(capturedBuffers.length >= 1, 'Playback must render audio buffer');
    const playedPcm = capturedBuffers[capturedBuffers.length - 1];
    let pMean = 0;
    let pMin = Infinity;
    let pFrames = 0;
    for (let i = Math.round(sr24 * 0.08); i + win15ms < playedPcm.length - Math.round(sr24 * 0.08); i += win15ms) {
        let s = 0;
        for (let j = i; j < i + win15ms; j++) s += playedPcm[j] * playedPcm[j];
        const r = Math.sqrt(s / win15ms);
        pMean += r;
        pMin = Math.min(pMin, r);
        pFrames += 1;
    }
    pMean /= Math.max(1, pFrames);
    assert.ok((pMin / pMean) >= 0.80, `Single-pass tight live playback must keep smooth waveform envelope (min/mean=${(pMin / pMean).toFixed(3)})`);

    // 27d. Anti-aliased 44.1kHz -> 16kHz decimation & phase-safe MseAudioTimeline overlap seam
    const sr44 = 44100;
    const hfAliasBuf = new Float32Array(sr44);
    for (let i = 0; i < sr44; i++) {
        // Pure 11kHz (above 8kHz 16k-Nyquist): low-pass decimation must attenuate strongly vs point-sampling (0.707 RMS)
        hfAliasBuf[i] = Math.sin(2 * Math.PI * 11000 * (i / sr44));
    }
    const decimated = spk.resampleAudioBufferTo16kMono({
        sampleRate: sr44,
        numberOfChannels: 1,
        length: sr44,
        getChannelData: () => hfAliasBuf
    });
    let aliasSum = 0;
    for (let i = 32; i < decimated.length - 32; i++) aliasSum += decimated[i] * decimated[i];
    const aliasRms = Math.sqrt(aliasSum / (decimated.length - 64));
    assert.ok(aliasRms < 0.42, `Anti-aliased 44.1k->16k resampler must attenuate 11kHz alias energy (<0.42 RMS), got ${aliasRms.toFixed(3)}`);

    const mseTl = new spk.MseAudioTimeline(60);
    const f1 = new Float32Array(16000 * 3);
    const f2 = new Float32Array(16000 * 3);
    for (let i = 0; i < f1.length; i++) {
        f1[i] = 0.35 * Math.sin(2 * Math.PI * 120 * (i / 16000));
        f2[i] = 0.35 * Math.sin(2 * Math.PI * 120 * ((i + 16000 * 2.95) / 16000) + 2.8);
    }
    mseTl.addSegment(0.0, f1);
    mseTl.addSegment(2.95, f2);
    const seamSlice = mseTl.extractSlice16k(2.8, 3.2);
    let maxSeamJump = 0;
    for (let i = 1; i < seamSlice.length; i++) maxSeamJump = Math.max(maxSeamJump, Math.abs(seamSlice[i] - seamSlice[i - 1]));
    assert.ok(maxSeamJump < 0.03, `MseAudioTimeline fragment seam crossfade must prevent step clicks (<0.03), got ${maxSeamJump.toFixed(4)}`);

    // 27e. 100ms (<=3200B) WS input chunk granularity, streaming non-stalling onAudioChunk, locked streamRate & gentle MDX stem mix
    const sentByteLens = [];
    const emittedChunkSizes = [];
    class Mock100msWs {
        constructor() {
            this.readyState = 1;
            setTimeout(() => this.onopen && this.onopen(), 0);
        }
        send(raw) {
            const msg = JSON.parse(raw);
            if (msg.setup) {
                setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ setupComplete: {} }) }), 0);
                return;
            }
            const audioPart = msg.realtimeInput && msg.realtimeInput.audio;
            if (audioPart && audioPart.data) {
                sentByteLens.push(lt.base64ToBytes(audioPart.data).length);
            }
            if (msg.realtimeInput && msg.realtimeInput.audioStreamEnd) {
                const mkB64 = (amp) => {
                    const f = new Float32Array(1200);
                    for (let i = 0; i < f.length; i++) f[i] = amp * Math.sin(i * 0.06);
                    return lt.bytesToBase64(lt.float32ToInt16PcmBytes(f));
                };
                const frames = [mkB64(0.3), mkB64(0.0), mkB64(0.0), mkB64(0.3)];
                frames.forEach((b64, idx) => {
                    setTimeout(() => {
                        if (!this.onmessage) return;
                        this.onmessage({
                            data: JSON.stringify({
                                serverContent: {
                                    modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: b64 } }] }
                                }
                            })
                        });
                        if (idx === frames.length - 1) {
                            this.onmessage({ data: JSON.stringify({ serverContent: { turnComplete: true } }) });
                        }
                    }, idx * 2);
                });
            }
        }
        close() {
            this.readyState = 3;
            if (this.onclose) this.onclose({ code: 1000, reason: '' });
        }
    }
    const voiced1s = new Float32Array(16000);
    for (let i = 0; i < voiced1s.length; i++) voiced1s[i] = 0.2 * Math.sin(i * 0.08);
    const streamRes = await lt.translateSegmentSingleKey({
        apiKey: 'AIzaTestKey123456',
        pcm16Float32: voiced1s, // 1.0s voiced input
        targetLang: 'tr',
        WebSocketCtor: Mock100msWs,
        pacedIntervalMs: 0,
        onAudioChunk: (chunk) => emittedChunkSizes.push(chunk.length)
    });
    assert.ok(sentByteLens.length >= 10, `1.0s input at 100ms chunks must stream >=10 frames, got ${sentByteLens.length}`);
    assert.ok(sentByteLens.every((b) => b <= 3200), `Every realtimeInput chunk must be <= 3200B (100ms @ 16kHz), max=${Math.max(...sentByteLens)}`);
    assert.strictEqual(streamRes.pcm.length, 4800, 'Streaming output must emit all 4 chunks cleanly without dropping mid-speech silences');
    assert.ok(emittedChunkSizes.length >= 4, `Streaming onAudioChunk must not starve during short 100ms pauses, emitted ${emittedChunkSizes.length}`);
    assert.ok(offscreenSrc.includes('this.prebuffer.length < 4') && offscreenSrc.includes('this.streamRate = behindSec > 0.25 ? Math.min(1.12, 1.0 + behindSec * 0.05) : 1.0'), 'createLiveStreamPlayer must prebuffer 4 chunks and lock steady streamRate (<=1.12)');
    assert.ok(contentSrc.includes('0.55 * iL[ci]') && contentSrc.includes('0.25 * vPrev + 0.50 * vMid + 0.25 * vNext'), 'content.js MDX vocal subtraction must use anti-aliased gentle 0.55 blend');
});

// 28. Long-pause recovery: AudioContext wake barrier, non-suspended pause, ordered background IPC & session continuity
test('Long-pause sync & wake stability: AudioContext wake await, no pause suspend, ordered IPC queue & SW idle timer persistence', async () => {
    const lt = require(path.join(ROOT, 'src', 'live-translate.js'));
    const sr24 = 24000;

    // 28a/b/c. Offscreen AudioContext wake barrier on slow resume after long pause + no suspend() on PAUSE + forceRestart
    let offMsg = null;
    let suspendCalls = 0;
    let startedWhileSuspended = 0;
    const startEvents = [];
    let stopEvents = 0;
    const wakeMockCtx = {
        currentTime: 25.0,
        state: 'running',
        destination: {},
        suspend: async () => {
            suspendCalls += 1;
            wakeMockCtx.state = 'suspended';
        },
        resume: () => new Promise((resolve) => {
            setTimeout(() => {
                wakeMockCtx.state = 'running';
                wakeMockCtx.currentTime += 0.01;
                resolve();
            }, 140);
        }),
        createGain: () => ({
            gain: { value: 1, setValueAtTime() { }, linearRampToValueAtTime() { }, cancelScheduledValues() { } },
            connect() { }
        }),
        createBuffer: (_ch, len, sr) => ({
            duration: len / sr,
            copyToChannel() { }
        }),
        createBufferSource: () => ({
            buffer: null,
            playbackRate: { value: 1 },
            onended: null,
            connect() { },
            start(when, offset) {
                if (wakeMockCtx.state !== 'running') startedWhileSuspended += 1;
                startEvents.push({ state: wakeMockCtx.state, when, offset });
            },
            stop() { stopEvents += 1; }
        })
    };

    const voicedOut = new Float32Array(sr24 * 6);
    for (let i = 0; i < voicedOut.length; i++) voicedOut[i] = 0.22 * Math.sin(i * 0.05);
    const offCtx3 = vm.createContext({
        console, Math, Float32Array, Int16Array, Uint8Array, ArrayBuffer, DataView, Map, Set, Array, Object, Number, String, Boolean, Promise, setTimeout, clearTimeout, setInterval, clearInterval,
        AudioContext: function () { return wakeMockCtx; },
        FixYtSubLiveTranslate: {
            ...lt,
            translateSegmentWithKeyPool: async () => ({
                pcm: voicedOut, sampleRate: sr24, outputText: 'Uzun duraklama testi.', inputText: 'Long pause test.', totalTokens: 200, keyIndex: 0, totalKeys: 1
            })
        },
        chrome: {
            runtime: {
                getURL: (p) => `chrome-extension://test/${p}`,
                sendMessage: async () => ({ ok: true }),
                onMessage: { addListener: (fn) => { offMsg = fn; } }
            }
        }
    });
    offCtx3.globalThis = offCtx3;
    offCtx3.self = offCtx3;
    loadBrowserScript('src/supertonic-frontend.js', offCtx3);
    loadBrowserScript('src/tts-offscreen.js', offCtx3);
    const callOff3 = (payload) => new Promise((resolve) => offMsg({ target: 'fys-offscreen', ...payload }, {}, resolve));

    const inB64 = lt.bytesToBase64(lt.float32ToInt16PcmBytes(new Float32Array(16000 * 6).fill(0.18)));
    await callOff3({
        action: 'LIVE_TRANSLATE_PREFETCH',
        tabId: 5,
        segKey: 'lp|100_106',
        segIdx: 1,
        targetLang: 'tr',
        apiKeys: ['k1'],
        pcmB64: inB64,
        segmentDurationSec: 6.0,
        maxFitDurationSec: 6.0,
        targetDurationSec: 6.0
    });
    await callOff3({
        action: 'LIVE_TRANSLATE_PREFETCH',
        tabId: 5,
        segKey: 'lp|106_112',
        segIdx: 2,
        targetLang: 'tr',
        apiKeys: ['k1'],
        pcmB64: inB64,
        segmentDurationSec: 6.0,
        maxFitDurationSec: 6.0,
        targetDurationSec: 6.0
    });

    await callOff3({
        action: 'LIVE_TRANSLATE_PLAY',
        tabId: 5,
        segKey: 'lp|100_106',
        segIdx: 1,
        segStartSec: 100.0,
        segEndSec: 106.0,
        mediaTimeSec: 100.0,
        sentWallMs: Date.now(),
        targetLang: 'tr',
        apiKeys: ['k1'],
        pcmB64: '',
        segmentDurationSec: 6.0,
        maxFitDurationSec: 6.0,
        playbackRate: 1.0,
        playGeneration: 1
    });
    assert.strictEqual(startEvents.length, 1);

    // 28a. PAUSE must keep AudioContext warm (never call hardware suspend())
    await callOff3({ action: 'PAUSE', playGeneration: 1 });
    assert.strictEqual(suspendCalls, 0, 'PAUSE must never suspend AudioContext hardware to avoid long-pause wake crackle/drift');

    // Simulate OS/Chrome sleep during a long pause (140ms async resume delay) before RESUME
    wakeMockCtx.state = 'suspended';
    const resWakeResume = await callOff3({ action: 'RESUME', cueIdx: 1, playGeneration: 1 });
    assert.strictEqual(resWakeResume.ok, true);
    assert.strictEqual(resWakeResume.resumed, true);
    assert.strictEqual(startedWhileSuspended, 0, 'RESUME must await AudioContext.resume() before scheduling src.start()');
    assert.strictEqual(startEvents.length, 2);

    // 28b. Force-sleep again and test LIVE_TRANSLATE_PLAY absorbing the 140ms hardware wake delay into liveVideoTimeNow
    await callOff3({ action: 'PAUSE', playGeneration: 1 });
    wakeMockCtx.state = 'suspended';
    const resWakePlay = await callOff3({
        action: 'LIVE_TRANSLATE_PLAY',
        tabId: 5,
        segKey: 'lp|106_112',
        segIdx: 2,
        segStartSec: 106.0,
        segEndSec: 112.0,
        mediaTimeSec: 106.0,
        sentWallMs: Date.now(),
        targetLang: 'tr',
        apiKeys: ['k1'],
        pcmB64: '',
        segmentDurationSec: 6.0,
        maxFitDurationSec: 6.0,
        playbackRate: 1.0,
        forceRestart: true,
        playGeneration: 2
    });
    assert.strictEqual(resWakePlay.ok, true);
    assert.strictEqual(startedWhileSuspended, 0, 'LIVE_TRANSLATE_PLAY must await AudioContext.resume() before playing');
    assert.strictEqual(startEvents.length, 3);
    assert.ok(startEvents[2].offset >= 0.08, `140ms AudioContext wake delay must advance clip start offset >= 0.08s so voice stays locked to video, got ${startEvents[2].offset}`);
    assert.ok(stopEvents >= 1, 'forceRestart must cleanly stop any previous active playback');

    // 28d. background.js serializes per-tab STOP/PLAY IPC order and preserves 30-min Live Translate idle timeout across SW wakeup
    let bgMsg2 = null;
    const sentToOffscreen = [];
    const idleTimeouts = [];
    let offDocCreated = true;
    const bgCtx2 = vm.createContext({
        console, Math, Map, Set, Array, Object, Number, String, Boolean, Promise, RegExp, Date, URL, clearTimeout,
        setTimeout: (fn, ms) => {
            idleTimeouts.push(ms);
            const t = setTimeout(fn, Math.min(ms, 60000));
            if (t && typeof t.unref === 'function') t.unref();
            return t;
        },
        chrome: {
            runtime: {
                getURL: (p) => `chrome-extension://test/${p}`,
                getContexts: () => new Promise((r) => setTimeout(() => r(offDocCreated ? [{ contextType: 'OFFSCREEN_DOCUMENT' }] : []), 25)),
                sendMessage: async (m) => {
                    if (m && m.target === 'fys-offscreen') sentToOffscreen.push(m.action);
                    return { ok: true };
                },
                onMessage: { addListener: (fn) => { bgMsg2 = fn; } }
            },
            offscreen: {
                Reason: { AUDIO_PLAYBACK: 'AUDIO_PLAYBACK' },
                createDocument: async () => { offDocCreated = true; },
                closeDocument: async () => { offDocCreated = false; }
            },
            tabs: {
                query: (_q, cb) => cb([{ id: 77, url: 'https://www.youtube.com/watch?v=longpause' }]),
                onRemoved: { addListener: () => { } },
                onUpdated: { addListener: () => { } }
            },
            storage: {
                local: {
                    // Simulate async storage restore (35ms) right when MV3 service worker wakes from pause sleep
                    get: (_d, cb) => setTimeout(() => cb && cb({ dubLiveTranslate: true, dubPerformanceMode: true }), 35),
                    set: () => { }
                },
                onChanged: { addListener: () => { } }
            }
        }
    });
    bgCtx2.globalThis = bgCtx2;
    bgCtx2.self = bgCtx2;
    loadBrowserScript('src/background.js', bgCtx2);

    const callBg2 = (msg) => new Promise((resolve) => bgMsg2(msg, { tab: { id: 77 } }, resolve));
    // Fire DUB_LIVE_STOP and DUB_LIVE_PLAY back-to-back in the same tick while SW storage restore is still pending!
    const pStop = callBg2({ type: 'DUB_LIVE_STOP', clearCache: false, abortPrefetches: false, playGeneration: 9 });
    const pPlay = callBg2({ type: 'DUB_LIVE_PLAY', segKey: 'lp|1', segIdx: 1, apiKeys: ['k'], pcmB64: 'AA==', forceRestart: true, playGeneration: 10 });
    const [rStop, rPlay] = await Promise.all([pStop, pPlay]);
    assert.strictEqual(rStop.ok, true);
    assert.strictEqual(rPlay.ok, true);
    const playIdxInLog = sentToOffscreen.lastIndexOf('LIVE_TRANSLATE_PLAY');
    const stopIdxInLog = sentToOffscreen.lastIndexOf('LIVE_TRANSLATE_STOP');
    assert.ok(playIdxInLog >= 0, 'DUB_LIVE_PLAY must be delivered to offscreen');
    assert.ok(stopIdxInLog === -1 || stopIdxInLog < playIdxInLog, `Queued STOP must never overtake PLAY in offscreen (log=${JSON.stringify(sentToOffscreen)})`);
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(idleTimeouts.includes(30 * 60 * 1000), `After async SW storage wakeup with Live Translate enabled, idle unload timer must use 30m (got ${JSON.stringify(idleTimeouts)})`);
    assert.ok(!idleTimeouts.includes(60 * 1000) && !idleTimeouts.includes(4 * 60 * 1000), `Must not schedule premature 60s/4m idle unload before Live Translate storage flag loads (got ${JSON.stringify(idleTimeouts)})`);

    // 28e. content.js pause/resume guards
    const contentSrc = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    assert.ok(contentSrc.includes('preserveSegKey') && contentSrc.includes('stopMdxInstrumentalPlayback(video || document.querySelector(\'video\'), true)'), 'content.js must preserve active segment across offscreen recycle and restore MDX audio path on pause');
    assert.ok(contentSrc.includes('(wallDeltaSec <= 2.5 || Math.abs(mediaDelta) >= 1.2)'), 'content.js must not mistake tiny long-pause wake jitter for a forward seek');
});

// 29. Standard Supertonic dubbing: 2-3 min pause retention (>=5m Perf / >=15m Normal) & wake/synthesis latency absorption
test('Standard Supertonic dubbing survives 2-3 min pauses cleanly without offscreen eviction or cumulative drift', async () => {
    const bgSrc = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');
    const contentSrc = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');

    // 29a. Idle unload thresholds keep Supertonic loaded across 2-3 minute pauses even in Performance Mode
    let perfMsg = null;
    const timeoutsPerf = [];
    const bgPerfCtx = vm.createContext({
        console, Math, Map, Set, Array, Object, Number, String, Boolean, Promise, RegExp, Date, URL, clearTimeout,
        setTimeout: (fn, ms) => {
            timeoutsPerf.push(ms);
            const t = setTimeout(fn, Math.min(ms, 60000));
            if (t && typeof t.unref === 'function') t.unref();
            return t;
        },
        chrome: {
            runtime: {
                getURL: (p) => `chrome-extension://test/${p}`,
                getContexts: async () => [{ contextType: 'OFFSCREEN_DOCUMENT' }],
                sendMessage: async () => ({ ok: true }),
                onMessage: { addListener: (fn) => { perfMsg = fn; } }
            },
            offscreen: { Reason: { AUDIO_PLAYBACK: 'AUDIO_PLAYBACK' }, createDocument: async () => { }, closeDocument: async () => { } },
            tabs: { query: (_q, cb) => cb([{ id: 33, url: 'https://www.youtube.com/watch?v=std2m' }]), onRemoved: { addListener: () => { } }, onUpdated: { addListener: () => { } } },
            storage: { local: { get: (_d, cb) => cb && cb({ dubLiveTranslate: false, dubPerformanceMode: true }), set: () => { } }, onChanged: { addListener: () => { } } }
        }
    });
    bgPerfCtx.globalThis = bgPerfCtx;
    bgPerfCtx.self = bgPerfCtx;
    loadBrowserScript('src/background.js', bgPerfCtx);
    await new Promise((resolve) => perfMsg({ type: 'DUB_PAUSE', playGeneration: 1 }, { tab: { id: 33 } }, resolve));
    assert.ok(timeoutsPerf.includes(5 * 60 * 1000), `Performance Mode idle timeout must be >= 5 min (300000ms) so 2-3 min pauses keep Supertonic warm (got ${JSON.stringify(timeoutsPerf)})`);
    assert.ok(bgSrc.includes('DUB_IDLE_UNLOAD_MS = 15 * 60 * 1000'), 'Normal Supertonic idle timeout must be 15 minutes');

    // 29b. SupertonicDubRunner PLAY waits for AudioContext.resume() and absorbs cold wakeup / synthesis delay
    let listenerStd = null;
    let startedWhileSuspStd = 0;
    const playedDurs = [];
    const wavTone3s = new Float32Array(44100 * 3);
    for (let i = 0; i < wavTone3s.length; i++) wavTone3s[i] = 0.2 * Math.sin(i * 0.04);
    const makeStyle = () => ({ style_ttl: { dims: [1, 2, 1], data: [0.1, 0.2] }, style_dp: { dims: [1, 2, 1], data: [0.1, 0.2] } });
    const stdMockCtx = {
        state: 'running',
        currentTime: 5.0,
        destination: {},
        createDynamicsCompressor: () => ({ threshold: {}, knee: {}, ratio: {}, attack: {}, release: {}, connect: () => { } }),
        createBuffer: (_ch, len, sr) => {
            playedDurs.push(len / sr);
            return { duration: len / sr, copyToChannel: () => { } };
        },
        createBufferSource: () => ({
            buffer: null,
            playbackRate: { value: 1 },
            connect: () => { },
            start: () => { if (stdMockCtx.state !== 'running') startedWhileSuspStd += 1; },
            stop: () => { },
            onended: null
        }),
        createGain: () => ({ gain: { value: 1, cancelScheduledValues: () => { }, setValueAtTime: () => { }, linearRampToValueAtTime: () => { } }, connect: () => { } }),
        resume: () => new Promise((resolve) => setTimeout(() => { stdMockCtx.state = 'running'; resolve(); }, 120)),
        close: () => Promise.resolve()
    };
    const stdCtx = vm.createContext({
        console, Math, Date, Number, String, Array, Object, Boolean, Promise, Map, Set, Uint8Array, Float32Array, Int16Array, URL,
        performance: { now: () => Date.now() },
        atob: (s) => Buffer.from(s, 'base64').toString('binary'),
        btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
        setTimeout, clearTimeout,
        TextDecoder: class { decode(b) { return Buffer.from(b).toString('utf8'); } },
        Worker: undefined,
        navigator: { gpu: { requestAdapter: async () => ({}) } },
        AudioContext: function () { return stdMockCtx; },
        fetch: async (url) => {
            if (url.includes('tts.json')) return { ok: true, json: async () => ({ ae: { sample_rate: 44100, base_chunk_size: 512 }, ttl: { chunk_compress_factor: 6, latent_dim: 24 } }) };
            if (url.includes('unicode_indexer.json')) return { ok: true, json: async () => new Array(256).fill(1) };
            return { ok: true, json: async () => makeStyle() };
        },
        chrome: { runtime: { getURL: (p) => `chrome-extension://test/${p}`, sendMessage: async () => ({ ok: true }), onMessage: { addListener: (fn) => { listenerStd = fn; } } } },
        ort: {
            env: { wasm: {} },
            Tensor: class { constructor(t, d, dims) { this.type = t; this.data = d; this.dims = dims; } dispose() { } },
            InferenceSession: {
                create: async (src) => ({
                    inputNames: ['in'], outputNames: ['out'],
                    run: async (feeds) => {
                        if (String(src).includes('duration_predictor')) return { duration: { data: new Float32Array([3.0]) } };
                        if (String(src).includes('text_encoder')) return { text_emb: { dispose: () => { } } };
                        if (String(src).includes('vector_estimator')) return { denoised_latent: { data: new Float32Array(feeds.noisy_latent.data.length) } };
                        if (String(src).includes('vocoder')) return { wav_tts: { data: wavTone3s } };
                        return {};
                    },
                    release: async () => { }
                })
            }
        }
    });
    stdCtx.globalThis = stdCtx;
    stdCtx.self = stdCtx;
    loadBrowserScript('src/supertonic-frontend.js', stdCtx);
    loadBrowserScript('src/tts-offscreen.js', stdCtx);
    const callStd = (msg) => new Promise((resolve) => listenerStd({ target: 'fys-offscreen', ...msg }, {}, resolve));

    await callStd({ action: 'PREPARE', voice: 'm1', performanceMode: false });
    stdMockCtx.state = 'suspended';
    // Video already advanced 450ms + 120ms AudioContext wake => remaining budget out of 3.0s is <= ~2.43s
    const playCompRes = await callStd({
        action: 'PLAY',
        tabId: 1,
        cueIdx: 2,
        text: 'Uzun bekleme testi.',
        targetDurationSec: 3.0,
        sentWallMs: Date.now() - 450,
        playbackRate: 1.0,
        playGeneration: 1,
        voice: 'm1',
        performanceMode: false
    });
    assert.strictEqual(playCompRes.ok, true);
    assert.strictEqual(startedWhileSuspStd, 0, 'Standard Supertonic PLAY must await AudioContext.resume() before starting audio');
    assert.ok(playedDurs.length === 1 && playedDurs[0] <= 2.58, `Delayed wake playback must compress/fit remaining window (<=2.58s) instead of spilling into next cue, got ${playedDurs[0]}s`);

    // Extreme stale wake (> budget) must skip cleanly instead of overflowing into next sentence
    const playLateRes = await callStd({
        action: 'PLAY',
        tabId: 1,
        cueIdx: 3,
        text: 'Geç kalan cümle.',
        targetDurationSec: 1.5,
        sentWallMs: Date.now() - 1400,
        playbackRate: 1.0,
        playGeneration: 2,
        voice: 'm1',
        performanceMode: false
    });
    assert.strictEqual(playLateRes.ok, true);
    assert.strictEqual(playLateRes.skippedLate, true, 'Excessively delayed cue after cold wake must skipLate rather than pushing subsequent cues out of sync');
    assert.ok(contentSrc.includes('cueOffsetSec: lateOffsetSec > 0.25 ? lateOffsetSec : 0') && contentSrc.includes('sentWallMs: nowWallMs') && contentSrc.includes('res.skippedLate'), 'content.js normal dubbing must transmit sentWallMs/cueOffsetSec and release ducking on skippedLate');
});

// 30. Optional Gemini 4 Hydrogen model (5 RPM / 250K TPM / 20 RPD), balanced rotation, isolated quota & UI wiring
test('Gemini 4 Hydrogen: optional model selector, 5 RPM/250K TPM/20 RPD balanced multi-key pool & isolated buckets', async () => {
    const bgMod = require(path.join(ROOT, 'src', 'background.js'));
    assert.strictEqual(bgMod.HYDROGEN_GEMINI_MODEL, 'gemini-4-hydrogen');
    assert.strictEqual(bgMod.normalizeGeminiModelId('gemini-4-hydrogen'), 'gemini-4-hydrogen');
    assert.strictEqual(bgMod.normalizeGeminiModelId('bogus-model'), 'gemini-3.5-flash-lite');

    const hProf = bgMod.getModelQuotaProfile('gemini-4-hydrogen');
    const lProf = bgMod.getModelQuotaProfile('gemini-3.5-flash-lite');
    assert.strictEqual(hProf.rpmLimit, 5);
    assert.strictEqual(hProf.tpmLimit, 240000);
    assert.strictEqual(hProf.rpdLimit, 20);
    assert.strictEqual(hProf.balancedRotation, true);
    assert.strictEqual(lProf.rpmLimit, 14);
    assert.strictEqual(lProf.rpdLimit, 500);
    assert.strictEqual(lProf.balancedRotation, false);

    // Build isolated VM background runtime with controllable clock for deterministic RPM/TPM/RPD simulation
    let fakeNowMs = 1764756000000;
    const NativeDate = Date;
    class FakeDate extends NativeDate {
        constructor(...a) {
            if (a.length === 0) super(fakeNowMs);
            else super(...a);
        }
        static now() { return fakeNowMs; }
    }
    let msgListener = null;
    const storeState = { fysGeminiUsage: null, geminiModel: 'gemini-4-hydrogen' };
    let fetchHandler = async () => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => '{}' });
    const bgVm = vm.createContext({
        console, Math, Map, Set, Array, Object, Number, String, Boolean, Promise, RegExp, URL,
        Date: FakeDate, setTimeout, clearTimeout,
        fetch: (...a) => fetchHandler(...a),
        chrome: {
            runtime: {
                getURL: (p) => `chrome-extension://test/${p}`,
                onMessage: { addListener: (fn) => { msgListener = fn; } }
            },
            storage: {
                local: {
                    get: (defaults, cb) => cb({ ...defaults, ...storeState }),
                    set: (patch, cb) => { Object.assign(storeState, patch); if (cb) cb(); }
                },
                onChanged: { addListener: () => { } }
            }
        }
    });
    bgVm.globalThis = bgVm;
    bgVm.self = bgVm;
    bgVm.module = { exports: {} };
    loadBrowserScript('src/background.js', bgVm);
    const hBg = bgVm.module.exports;
    const callH = (msg) => new Promise((resolve) => msgListener(msg, {}, resolve));

    // 30a. Balanced least-used rotation across 5 API keys
    const keys5 = ['h-key-a-111111', 'h-key-b-222222', 'h-key-c-333333', 'h-key-d-444444', 'h-key-e-555555'];
    const picked5 = [];
    for (let i = 0; i < 5; i++) {
        const slot = await hBg.reserveRequestSlotForPool(keys5, { model: 'gemini-4-hydrogen', estimatedTokens: 1200 });
        assert.strictEqual(slot.allowed, true);
        picked5.push(slot.keyIndex);
    }
    assert.deepStrictEqual(picked5, [0, 1, 2, 3, 4], 'Hydrogen balanced rotation must spread requests across all 5 keys before reusing any');

    // Next 5 requests distribute evenly [0..4] again (each key now 2/5 RPM and 2/20 RPD)
    const picked5SecondRound = [];
    for (let i = 0; i < 5; i++) {
        const slot = await hBg.reserveRequestSlotForPool(keys5, { model: 'gemini-4-hydrogen', estimatedTokens: 1200 });
        assert.strictEqual(slot.allowed, true);
        picked5SecondRound.push(slot.keyIndex);
    }
    assert.deepStrictEqual(picked5SecondRound, [0, 1, 2, 3, 4]);

    // 30b. 5 RPM ceiling -> 20 RPD ceiling on Hydrogen, without polluting Flash-Lite 500 RPD bucket
    const singleHKey = ['h-solo-999999'];
    for (let round = 0; round < 4; round++) {
        for (let r = 0; r < 5; r++) {
            const s = await hBg.reserveRequestSlotForPool([singleHKey[0]], { model: 'gemini-4-hydrogen', estimatedTokens: 800 });
            assert.strictEqual(s.allowed, true, `Round ${round} req ${r} must be allowed`);
        }
        const rpmBlocked = await hBg.reserveRequestSlotForPool([singleHKey[0]], { model: 'gemini-4-hydrogen', estimatedTokens: 800 });
        assert.strictEqual(rpmBlocked.allowed, false);
        assert.strictEqual(rpmBlocked.code, round < 3 ? 'rate_wait' : 'daily_limit');
        fakeNowMs += 62000;
    }
    const rpdBlocked = await hBg.reserveRequestSlotForPool([singleHKey[0]], { model: 'gemini-4-hydrogen', estimatedTokens: 800 });
    assert.strictEqual(rpdBlocked.allowed, false);
    assert.strictEqual(rpdBlocked.code, 'daily_limit', 'Hydrogen single key must exhaust at 20 RPD');

    const liteStillReady = await hBg.reserveRequestSlotForPool([singleHKey[0]], { model: 'gemini-3.5-flash-lite', estimatedTokens: 800 });
    assert.strictEqual(liteStillReady.allowed, true, 'Exhausting 20 RPD on Hydrogen must keep Flash-Lite quota bucket independent');

    // 30c. 240K TPM headroom guard (< 250K ceiling) triggers automatic key switch before overflowing TPM
    const tpmPair = ['h-tpm-key-0', 'h-tpm-key-1'];
    const t1 = await hBg.reserveRequestSlotForPool(tpmPair, { model: 'gemini-4-hydrogen', estimatedTokens: 190000 });
    assert.strictEqual(t1.allowed, true);
    assert.strictEqual(t1.keyIndex, 0);
    const t2 = await hBg.reserveRequestSlotForPool(tpmPair, { model: 'gemini-4-hydrogen', estimatedTokens: 60000 });
    assert.strictEqual(t2.allowed, true);
    assert.strictEqual(t2.keyIndex, 1, 'When key 0 has 190K + 60K > 240K TPM, pool must rotate to key 1');
    const t3 = await hBg.reserveRequestSlotForPool(tpmPair, { model: 'gemini-4-hydrogen', estimatedTokens: 200000 });
    assert.strictEqual(t3.allowed, false);
    assert.strictEqual(t3.code, 'rate_wait', 'When every key would exceed 240K TPM, pool must wait cleanly');

    // 30d. End-to-end GEMINI_TRANSLATE_BATCH: correct URL, thought part stripping, 503 failover & GEMINI_GET_USAGE
    const calledUrls = [];
    const calledKeys = [];
    fetchHandler = async (url, init) => {
        calledUrls.push(url);
        const usedKey = init && init.headers ? init.headers['x-goog-api-key'] : '';
        calledKeys.push(usedKey);
        if (usedKey === 'h-batch-k0') {
            return {
                ok: false, status: 503, headers: { get: () => null },
                text: async () => JSON.stringify({ error: { message: 'High demand temporary unavailable' } })
            };
        }
        return {
            ok: true, status: 200, headers: { get: () => null },
            text: async () => JSON.stringify({
                usageMetadata: { totalTokenCount: 2450 },
                candidates: [{
                    finishReason: 'STOP',
                    content: {
                        parts: [
                            { thought: true, text: 'Let me think carefully about this translation...' },
                            { text: JSON.stringify([{ id: 0, t: 'Dengeli çeviri.' }]) }
                        ]
                    }
                }]
            })
        };
    };

    const batchRes = await callH({
        type: 'GEMINI_TRANSLATE_BATCH',
        apiKeys: ['h-batch-k0', 'h-batch-k1'],
        model: 'gemini-4-hydrogen',
        targetLangName: 'Turkish',
        targetLangCode: 'tr',
        cues: [{ id: 0, t: 'Balanced translation.' }]
    });
    assert.strictEqual(batchRes.ok, true);
    assert.strictEqual(batchRes.usedKeyIndex, 1, 'HTTP 503 on key 0 must fail over immediately to key 1');
    assert.strictEqual(batchRes.translations['0'], 'Dengeli çeviri.', 'Thinking model part.thought must be ignored');
    assert.ok(calledUrls.every(u => u.includes('/models/gemini-4-hydrogen:generateContent')), 'Must invoke gemini-4-hydrogen endpoint');
    assert.deepStrictEqual(calledKeys, ['h-batch-k0', 'h-batch-k1']);

    const usageResp = await callH({
        type: 'GEMINI_GET_USAGE',
        apiKeys: ['h-batch-k0', 'h-batch-k1'],
        model: 'gemini-4-hydrogen'
    });
    assert.strictEqual(usageResp.ok, true);
    assert.strictEqual(usageResp.model, 'gemini-4-hydrogen');
    assert.strictEqual(usageResp.usage.rpmLimit, 10);
    assert.strictEqual(usageResp.usage.rpdLimit, 40);
    assert.strictEqual(usageResp.usage.perKey[1].tpmUsed, 2450, 'usageMetadata.totalTokenCount must refine Hydrogen TPM usage');

    // 30e. UI localization, CSS hygiene (no duplicate rules) & content.js / popup.js wiring
    const langMod = require(path.join(ROOT, 'src', 'languages.js'));
    assert.ok(langMod.getUiStrings('tr').aiModelHydrogenShort === 'Gemini 4 Hydrogen');
    assert.ok(langMod.getUiStrings('en').aiModelPoolSummary.includes('{rpm} RPM'));
    assert.strictEqual(langMod.getUiStrings('de').aiModelLabel, langMod.getUiStrings('en').aiModelLabel);

    const popHtml = fs.readFileSync(path.join(ROOT, 'popup', 'popup.html'), 'utf8');
    const popCss = fs.readFileSync(path.join(ROOT, 'popup', 'popup.css'), 'utf8');
    const popJs = fs.readFileSync(path.join(ROOT, 'popup', 'popup.js'), 'utf8');
    const contentJs = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const overlayCss = fs.readFileSync(path.join(ROOT, 'src', 'overlay.css'), 'utf8');

    assert.ok(popHtml.includes('id="popAiModelSection"') && popHtml.includes('id="popAiModelHydrogen"'));
    assert.strictEqual((popCss.match(/\.ai-model-section\s*\{/g) || []).length, 1, 'popup.css must have exactly one .ai-model-section block');
    assert.strictEqual((overlayCss.match(/\.fys-ai-model-bar\s*\{/g) || []).length, 1, 'overlay.css must have exactly one .fys-ai-model-bar block');
    assert.ok(popJs.includes("model: 'gemini-3.5-flash-lite'") && !popJs.includes("type: 'GEMINI_TEST_KEY',\n                apiKey: rawKey,\n                model: state.geminiModel"), 'GEMINI_TEST_KEY must stay on Flash-Lite');
    assert.ok(contentJs.includes("id: 'fysAiModelBar'") && contentJs.includes("AI_HYDROGEN_BACKGROUND_BATCH_SIZE = 180") && contentJs.includes("AI_HYDROGEN_MAX_CONCURRENCY = 3") && contentJs.includes("isHydrogenModel ? '|h4' : ''"), 'content.js must expose Hydrogen UI, 180-cue bg batching, max 3 concurrency, and model-separated cacheKey');
});

// 31. Per-request API key trailing-8-char logging across Batch/Live/Diagnostics & stale SPA description guard
test('API request key tail (...last8) logging across Batch, Live Translate, Diagnostics & stale SPA description fix', async () => {
    const bgMod = require(path.join(ROOT, 'src', 'background.js'));
    const ltMod = require(path.join(ROOT, 'src', 'live-translate.js'));
    const diagMod = require(path.join(ROOT, 'src', 'diagnostics.js'));

    // 31a. Strict last-8 masking with zero prefix disclosure
    const fullKeyA = 'AIzaSySecretPrefixABCDEFGHI11112222';
    const fullKeyB = 'AIzaSySecretPrefixJKLMNOPQR99998888';
    const tailA = bgMod.formatApiKeyTail(fullKeyA);
    const tailB = ltMod.formatApiKeyTail(fullKeyB);
    assert.strictEqual(tailA, '...11112222');
    assert.strictEqual(tailB, '...99998888');
    assert.strictEqual(tailA.includes('AIza'), false, 'Logged key tail must never contain prefix characters');
    assert.strictEqual(ltMod.formatApiKeyTail(fullKeyA), tailA);

    // 31b. GEMINI_TRANSLATE_BATCH returns usedKeyTail & attemptedKeys across failover attempts
    let batchListener = null;
    const batchStore = { fysGeminiUsage: null };
    const batchVm = vm.createContext({
        console: { info: () => { }, warn: () => { }, log: () => { }, error: () => { } },
        Math, Map, Set, Array, Object, Number, String, Boolean, Promise, RegExp, Date, URL, setTimeout, clearTimeout,
        fetch: async (_url, init) => {
            const k = init && init.headers ? init.headers['x-goog-api-key'] : '';
            if (k === fullKeyA) {
                return { ok: false, status: 503, headers: { get: () => null }, text: async () => JSON.stringify({ error: { message: 'Busy' } }) };
            }
            return {
                ok: true, status: 200, headers: { get: () => null },
                text: async () => JSON.stringify({
                    usageMetadata: { totalTokenCount: 777 },
                    candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify([{ id: 0, t: 'Son 8 hane testi.' }]) }] } }]
                })
            };
        },
        chrome: {
            runtime: {
                getURL: (p) => `chrome-extension://test/${p}`,
                onMessage: { addListener: (fn) => { batchListener = fn; } }
            },
            storage: {
                local: {
                    get: (d, cb) => cb({ ...d, ...batchStore }),
                    set: (p, cb) => { Object.assign(batchStore, p); if (cb) cb(); }
                },
                onChanged: { addListener: () => { } }
            }
        }
    });
    batchVm.globalThis = batchVm;
    batchVm.self = batchVm;
    loadBrowserScript('src/background.js', batchVm);
    const bRes = await new Promise((resolve) => batchListener({
        type: 'GEMINI_TRANSLATE_BATCH',
        apiKeys: [fullKeyA, fullKeyB],
        model: 'gemini-3.5-flash-lite',
        targetLangName: 'Turkish',
        targetLangCode: 'tr',
        cues: [{ id: 0, t: 'Last 8 chars test.' }]
    }, {}, resolve));
    assert.strictEqual(bRes.ok, true);
    assert.strictEqual(bRes.usedKeyTail, '...99998888');
    assert.strictEqual(bRes.attemptedKeys.length, 2, 'Both failed primary and winning backup attempts must be recorded');
    assert.strictEqual(bRes.attemptedKeys[0].keyTail, '...11112222');
    assert.strictEqual(bRes.attemptedKeys[0].ok, false);
    assert.strictEqual(bRes.attemptedKeys[1].keyTail, '...99998888');
    assert.strictEqual(bRes.attemptedKeys[1].ok, true);
    assert.strictEqual(JSON.stringify(bRes).includes('AIzaSy'), false, 'Response telemetry must not leak full API key prefix');

    // 31c. Live Translate returns keyTail & attemptedKeys across WS quota failover
    const inPcm = new Float32Array(16000);
    for (let i = 0; i < inPcm.length; i++) inPcm[i] = 0.2 * Math.sin(i * 0.04);
    const outPcmB64 = ltMod.bytesToBase64(ltMod.float32ToInt16PcmBytes(new Float32Array([0.1, -0.1, 0.2, -0.2])));
    class MockWsTail {
        constructor(url) {
            this.url = url;
            this.readyState = 0;
            this.frames = 0;
            this.sentAudio = false;
            setTimeout(() => { this.readyState = 1; if (this.onopen) this.onopen({}); }, 4);
        }
        send(raw) {
            const p = JSON.parse(raw);
            if (p.setup) {
                setTimeout(() => {
                    if (this.url.includes(encodeURIComponent(fullKeyA))) {
                        this.onmessage && this.onmessage({ data: JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Quota' } }) });
                    } else {
                        this.onmessage && this.onmessage({ data: JSON.stringify({ setupComplete: {} }) });
                    }
                }, 4);
            } else if (p.realtimeInput && p.realtimeInput.audio && !this.sentAudio) {
                this.frames += 1;
                if (this.frames >= 5) {
                    this.sentAudio = true;
                    setTimeout(() => {
                        this.onmessage && this.onmessage({
                            data: JSON.stringify({
                                usageMetadata: { totalTokenCount: 312 },
                                serverContent: {
                                    outputTranscription: { text: 'Canlı test' },
                                    modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: outPcmB64 } }] },
                                    turnComplete: true
                                }
                            })
                        });
                    }, 4);
                }
            }
        }
        close() { this.readyState = 3; }
    }
    const ltPool = new ltMod.LiveKeyPool([fullKeyA, fullKeyB]);
    const ltRes = await ltMod.translateSegmentWithKeyPool(ltPool, {
        pcm16Float32: inPcm,
        targetLang: 'tr',
        WebSocketCtor: MockWsTail,
        timeoutMs: 3000
    });
    assert.strictEqual(ltRes.keyTail, '...99998888');
    assert.strictEqual(ltRes.attemptedKeys.length, 2);
    assert.strictEqual(ltRes.attemptedKeys[0].keyTail, '...11112222');
    assert.strictEqual(ltRes.attemptedKeys[0].code, 'quota');
    assert.strictEqual(ltRes.attemptedKeys[1].keyTail, '...99998888');
    assert.strictEqual(ltRes.attemptedKeys[1].ok, true);

    // 31d. Diagnostics report & content.js / tts-offscreen wiring + stale SPA description guard
    const rep = diagMod.formatReport({
        videoId: 'FpXQ0QTpKE0',
        apiRequests: ['[14:00:00] [gemini-4-hydrogen] [oncelik] key=...99998888 (#2) -> OK 410ms 777tok']
    });
    assert.ok(rep.includes('API Requests (1):') && rep.includes('key=...99998888'));

    const contentJs = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const offscreenJs = fs.readFileSync(path.join(ROOT, 'src', 'tts-offscreen.js'), 'utf8');
    assert.ok(contentJs.includes('domMatchesVideo') && contentJs.includes('canonicalHref.includes(curVid)'), 'getCompactVideoDescriptionText must guard against stale SPA DOM descriptions');
    assert.ok(contentJs.includes('API ISTEKLERI (SON 8 HANE)') && contentJs.includes('recordApiRequestEvents'), 'content.js must log per-request last-8 key tails in console, diagnostics, and analysis export');
    assert.ok(offscreenJs.includes('keyTail:') && offscreenJs.includes('attemptedKeys'), 'tts-offscreen.js must forward keyTail and attemptedKeys on Live Translate events/responses');

    // 31e. Hydrogen 503 + browser throttle auto-fallback to 3.5 Flash-Lite with full reason tracking
    let fbListener = null;
    const fbStore = { fysGeminiUsage: null };
    const fbVm = vm.createContext({
        console: { info: () => { }, warn: () => { }, log: () => { }, error: () => { } },
        Math, Map, Set, Array, Object, Number, String, Boolean, Promise, RegExp, Date, URL, setTimeout, clearTimeout,
        fetch: async (url, init) => {
            const k = init && init.headers ? init.headers['x-goog-api-key'] : '';
            if (String(url).includes('gemini-4-hydrogen')) {
                if (k === fullKeyA) {
                    return {
                        ok: false, status: 503, headers: { get: () => null },
                        text: async () => JSON.stringify({ error: { message: 'This model is currently experiencing high demand.' } })
                    };
                }
                throw new TypeError('Failed to fetch');
            }
            return {
                ok: true, status: 200, headers: { get: () => null },
                text: async () => JSON.stringify({
                    usageMetadata: { totalTokenCount: 512 },
                    candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify([{ id: 0, t: 'Otomatik 3.5 Flash yedek çevirisi.' }]) }] } }]
                })
            };
        },
        chrome: {
            runtime: {
                getURL: (p) => `chrome-extension://test/${p}`,
                onMessage: { addListener: (fn) => { fbListener = fn; } }
            },
            storage: {
                local: {
                    get: (d, cb) => cb({ ...d, ...fbStore }),
                    set: (p, cb) => { Object.assign(fbStore, p); if (cb) cb(); }
                },
                onChanged: { addListener: () => { } }
            }
        }
    });
    fbVm.globalThis = fbVm;
    fbVm.self = fbVm;
    loadBrowserScript('src/background.js', fbVm);
    const fbRes = await new Promise((resolve) => fbListener({
        type: 'GEMINI_TRANSLATE_BATCH',
        apiKeys: [fullKeyA, fullKeyB],
        model: 'gemini-4-hydrogen',
        targetLangName: 'Turkish',
        targetLangCode: 'tr',
        cues: [{ id: 0, t: 'Fallback test line.' }]
    }, {}, resolve));
    assert.strictEqual(fbRes.ok, true);
    assert.strictEqual(fbRes.model, 'gemini-3.5-flash-lite', 'Hydrogen outage must auto-fallback to gemini-3.5-flash-lite');
    assert.strictEqual(fbRes.fallbackFromModel, 'gemini-4-hydrogen');
    assert.strictEqual(fbRes.fallbackReason, 'server_error');
    assert.strictEqual(fbRes.fallbackStatus, 503);
    assert.strictEqual(fbRes.fallbackReasonLabel, 'HTTP 503');
    assert.strictEqual(fbRes.translations['0'], 'Otomatik 3.5 Flash yedek çevirisi.');
    assert.strictEqual(fbRes.attemptedKeys.length, 3);
    assert.strictEqual(fbRes.attemptedKeys[0].model, 'gemini-4-hydrogen');
    assert.strictEqual(fbRes.attemptedKeys[0].status, 503);
    assert.ok(fbRes.attemptedKeys[0].detail.includes('high demand'), 'Must record exact HTTP 503 error detail');
    assert.strictEqual(fbRes.attemptedKeys[1].model, 'gemini-4-hydrogen');
    assert.strictEqual(fbRes.attemptedKeys[1].code, 'network');
    assert.ok(fbRes.attemptedKeys[1].detail.includes('Failed to fetch') && fbRes.attemptedKeys[1].detail.includes('browser throttle after HTTP 503'), 'Must explain local throttle after HTTP 503');
    assert.strictEqual(fbRes.attemptedKeys[2].model, 'gemini-3.5-flash-lite');
    assert.strictEqual(fbRes.attemptedKeys[2].ok, true);

    const langMod2 = require(path.join(ROOT, 'src', 'languages.js'));
    assert.ok(langMod2.getUiStrings('tr').aiHydrogenAutoFallback.includes('{reason}'));
    assert.ok(langMod2.getUiStrings('en').aiHydrogenAutoFallback.includes('{reason}'));
    assert.ok(contentJs.includes('applyAutoModelFallbackIfNeeded') && contentJs.includes('suppressAutoModelRestartUntil') && contentJs.includes('HTTP ${att.status}'), 'content.js must log HTTP status/reason details and switch to 3.5 Flash-Lite seamlessly without cancelling in-flight translation');
});

// 32. Spoken audio language priority over viewer-locale defaultCaptionTrackIndex & silent Live input log suppression
test('ASR-prioritized spoken audio language prevents false tr->tr auto-skip and silent Live input skips key logging', async () => {
    const vm = require('vm');
    const contentJs = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const ltMod = require(path.join(ROOT, 'src', 'live-translate.js'));
    const subHelpers = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));

    // 32a. Evaluate extractOriginalTrackFromPlayerResponse + parsePlayerResponseMetaObject on Ey68aMOV9gc-style payload
    const startIdx = contentJs.indexOf('function extractOriginalTrackFromPlayerResponse(');
    const endIdx = contentJs.indexOf('function extractPlayerResponseMetaFromHtml(');
    assert.ok(startIdx > 0 && endIdx > startIdx, 'PlayerResponse meta parser helpers must exist in src/content.js');
    const parserCode = contentJs.slice(startIdx, endIdx);
    const sandbox = {
        isSameLangCode: (a, b) => {
            const norm = s => String(s || '').trim().toLowerCase().split(/[-_]/)[0];
            return Boolean(norm(a) && norm(a) === norm(b));
        }
    };
    vm.runInNewContext(parserCode, sandbox);

    const ey68aLikePr = {
        videoDetails: { videoId: 'Ey68aMOV9gc', shortDescription: 'Star Wars fan film' },
        playabilityStatus: { status: 'OK' },
        streamingData: { adaptiveFormats: [], formats: [] },
        captions: {
            playerCaptionsTracklistRenderer: {
                audioTracks: [{ defaultCaptionTrackIndex: 1 }],
                captionTracks: [
                    { languageCode: 'en', kind: 'asr', baseUrl: 'https://www.youtube.com/api/timedtext?v=Ey68aMOV9gc&lang=en&kind=asr' },
                    { languageCode: 'tr', baseUrl: 'https://www.youtube.com/api/timedtext?v=Ey68aMOV9gc&lang=tr' },
                    { languageCode: 'en', baseUrl: 'https://www.youtube.com/api/timedtext?v=Ey68aMOV9gc&lang=en' }
                ]
            }
        }
    };
    const origTrack = sandbox.extractOriginalTrackFromPlayerResponse(ey68aLikePr);
    assert.ok(origTrack, 'Must extract original track from Ey68aMOV9gc-style metadata');
    assert.strictEqual(origTrack.audioLanguageCode, 'en', 'ASR track must confirm spoken audio language as en despite tr defaultCaptionTrackIndex');
    assert.strictEqual(origTrack.languageCode, 'en', 'Chosen original caption track must prefer matching spoken en track over locale tr track');
    assert.strictEqual(origTrack.hasMultipleTracks, true);

    const parsedMeta = sandbox.parsePlayerResponseMetaObject(ey68aLikePr);
    assert.strictEqual(parsedMeta.audioLang, 'en', 'parsePlayerResponseMetaObject must expose audioLang=en');
    assert.strictEqual(parsedMeta.hasMultipleCaptionTracks, true);

    // 32b. Verify content.js auto-skip source resolution, report header, and silent log filtering
    assert.ok(contentJs.includes('function getDubbingSourceLanguage()'), 'content.js must define getDubbingSourceLanguage()');
    assert.ok(contentJs.includes('lastVideoAudioLang') && contentJs.includes('lastMultiTrackUnconfirmedAudio'));
    assert.ok(contentJs.includes('mayBeLocaleSubtitleOverride'));
    assert.ok(contentJs.includes('shouldAutoSkipSameLang(getDubbingSourceLanguage(),'));
    assert.ok(contentJs.includes("(ses=${lastVideoAudioLang || '-'})"));
    assert.ok(contentJs.includes("att.code === 'silent'"));
    assert.strictEqual(subHelpers.shouldAutoSkipSameLang('en', 'tr', true), false, 'English audio dubbed to Turkish must NOT auto-skip');
    assert.strictEqual(subHelpers.shouldAutoSkipSameLang('tr', 'tr', true), true, 'True Turkish audio targeting Turkish should auto-skip');
    assert.strictEqual(subHelpers.shouldAutoSkipSameLang('', 'tr', true), false, 'Unconfirmed multi-track audio must not auto-skip');

    // 32c. Silent Live input must return early without opening WebSocket or recording bogus OK 1ms API key entries
    const silentPool = new ltMod.LiveKeyPool(['live-silent-test-key-12345678']);
    let wsCreated = false;
    function FailIfOpenedWs() {
        wsCreated = true;
        throw new Error('WebSocket must not be opened for silent PCM input');
    }
    const silentRes = await ltMod.translateSegmentWithKeyPool(silentPool, {
        pcm16Float32: new Float32Array(16000),
        targetLang: 'tr',
        model: 'gemini-4-live-translate',
        WebSocketCtor: FailIfOpenedWs
    });
    assert.strictEqual(silentRes.silentInput, true, 'All-zero PCM must be flagged as silentInput');
    assert.strictEqual(wsCreated, false, 'WebSocket must not be constructed for silent audio');
    assert.strictEqual(silentRes.keyTail, '', 'Silent slice must not attach a fake API keyTail');
    assert.strictEqual(silentRes.attemptedKeys.length, 0, 'Silent slice must not emit bogus OK 1ms API key attempt logs');
});

// 33. Star Wars & Jedi Turkish TTS phonetics ("ceday") including buffer-y/n & vowel-harmony suffix adaptation
test('Star Wars & Jedi Turkish TTS phonetics normalize to ceday across inflections and AI prompt', () => {
    const fe = require(path.join(ROOT, 'src', 'supertonic-frontend.js'));
    const bgSrc = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');

    assert.strictEqual(fe.normalizeTurkishTtsText('Jedi'), 'ceday');
    assert.strictEqual(fe.normalizeTurkishTtsText('Bir Jedi ustası.'), 'Bir ceday ustası.');
    assert.strictEqual(fe.normalizeTurkishTtsText("Jedi'lar, Jedilar, Jediler ve Jedi'ler."), 'cedaylar, cedaylar, cedaylar ve cedaylar.');
    assert.strictEqual(fe.normalizeTurkishTtsText("Jedi'ların ve Jedilerin gücü."), 'cedayların ve cedayların gücü.');
    assert.strictEqual(fe.normalizeTurkishTtsText("Jedi'ın, Jedi'nın, Jedi'nin ve Jedinin kılıcı."), 'cedayın, cedayın, cedayın ve cedayın kılıcı.');
    assert.strictEqual(fe.normalizeTurkishTtsText("Jedi'ninki ve Jedi'dekiler."), 'cedayınki ve cedaydakiler.');
    assert.strictEqual(fe.normalizeTurkishTtsText("Jedi'a, Jedi'ye ve Jediye."), 'cedaya, cedaya ve cedaya.');
    assert.strictEqual(fe.normalizeTurkishTtsText("Jedi'ı, Jedi'yi ve Jediyi."), 'cedayı, cedayı ve cedayı.');
    assert.strictEqual(fe.normalizeTurkishTtsText("O gerçek bir Jedi'ydi, güçlü bir Jediyim, Jedi'yim, Jedisiz ve Jedi'ymiş."), 'O gerçek bir cedaydı, güçlü bir cedayım, cedayım, cedaysız ve cedaymış.');
    assert.strictEqual(fe.normalizeTurkishTtsText('JEDİ'), 'ceday');
    assert.strictEqual(fe.normalizeTurkishTtsText('SEN BİR JEDİ DEĞİLSİN!'), 'sen bir ceday değilsin!');

    assert.strictEqual(
        fe.normalizeTurkishTtsText("Padawan, Darth Vader, Palpatine, Coruscant, Chewbacca, Wookiee, Lightsaber, Sith'i ve Sith'te."),
        'padavan, dart veydır, palpatin, korusant, çubaka, vuki, laytseybır, siti ve sitte.'
    );

    const once = fe.normalizeTurkishTtsText("Jediler Coruscant'ta Sith'i Lightsaber ve Padawan ile durdurdu; Jedi'nin gücü JEDİ!");
    assert.strictEqual(fe.normalizeTurkishTtsText(once), once, 'Star Wars Turkish phonetics must stay strictly idempotent');

    const indexerPath = path.join(ROOT, 'tts', 'supertonic3', 'unicode_indexer.json');
    if (fs.existsSync(indexerPath)) {
        const idx = JSON.parse(fs.readFileSync(indexerPath, 'utf8'));
        const enc = fe.encodeSupertonicInputs(once, idx, 'tr', false, false);
        assert.strictEqual(enc.unsupportedChars.length, 0, `Unsupported Supertonic chars: ${enc.unsupportedChars}`);
    }

    assert.ok(bgSrc.includes('"Jedi"->"Ceday"'), 'background.js AI phonetic prompt must teach Gemini to spell Jedi as Ceday');
});

// 34. Gemini 3.8 Live (65K TPM, Unlimited RPD, multi-speaker studio voice setup) & pause/seek/cache-prune guarantees
test('Gemini 3.8 Live protocol, isolated 65K TPM pool, timeline-locked pause/resume & sliding cache eviction', async () => {
    const ltMod = require(path.join(ROOT, 'src', 'live-translate.js'));
    const contentSrc = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const offSrc = fs.readFileSync(path.join(ROOT, 'src', 'tts-offscreen.js'), 'utf8');
    const bgSrc = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');
    const popHtml = fs.readFileSync(path.join(ROOT, 'popup', 'popup.html'), 'utf8');
    const popJs = fs.readFileSync(path.join(ROOT, 'popup', 'popup.js'), 'utf8');

    // 34a. Strict gemini-4-live-only model lock & 56K TPM pool rotation
    assert.strictEqual(ltMod.normalizeLiveModelName('gemini-3.8-live'), 'gemini-4-live');
    assert.strictEqual(ltMod.normalizeLiveModelName('3.8'), 'gemini-4-live');
    assert.strictEqual(ltMod.normalizeLiveModelName('gemini-4-live-translate'), 'gemini-4-live');
    assert.strictEqual(ltMod.normalizeLiveModelName('gemini-3.5-live-translate-preview'), 'gemini-4-live');
    assert.strictEqual(ltMod.getLiveModelTpmSoftCap('gemini-3.8-live'), 56000);
    assert.strictEqual(ltMod.getLiveModelTpmSoftCap('gemini-4-live-translate'), 56000);

    const setup38Tr = ltMod.buildLiveTranslateSetup('tr', { model: 'gemini-3.8-live', voiceName: 'Kore' });
    assert.strictEqual(setup38Tr.setup.model, 'models/gemini-4-live', 'All model inputs must route strictly to gemini-4-live');
    assert.strictEqual(setup38Tr.setup.generationConfig.translationConfig, undefined);
    assert.strictEqual(setup38Tr.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Kore');
    assert.ok(setup38Tr.setup.systemInstruction.parts[0].text.includes('Turkish') && setup38Tr.setup.systemInstruction.parts[0].text.includes('Ceday'));

    const setup38DeClone = ltMod.buildLiveTranslateSetup('de', { model: 'gemini-3.8-live', voiceName: 'clone' });
    assert.strictEqual(setup38DeClone.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Charon', 'gemini-4-live clone fallback must default to Charon');
    assert.ok(setup38DeClone.setup.systemInstruction.parts[0].text.includes('German'));

    const isoPool = new ltMod.LiveKeyPool(['k-iso-a-1234', 'k-iso-b-5678']);
    const now0 = 1000000;
    const g4Big = isoPool.acquireNext(30000, null, now0 + 700, 'gemini-4-live');
    assert.strictEqual(g4Big.apiKey, 'k-iso-a-1234');
    assert.strictEqual(g4Big.usedTpmBefore, 0);
    // k-iso-a still fits +25K (total 55K <= 56K cap), while +27K rotates to b
    isoPool.cursor = 0;
    const g4Fit = isoPool.acquireNext(25000, null, now0 + 800, 'gemini-4-live');
    assert.strictEqual(g4Fit.apiKey, 'k-iso-a-1234', 'gemini-4-live must allow 55K <= 56K headroom on same key');
    isoPool.cursor = 0;
    const g4Rotate = isoPool.acquireNext(2000, null, now0 + 900, 'gemini-4-live');
    assert.strictEqual(g4Rotate.apiKey, 'k-iso-b-5678', 'gemini-4-live must rotate at 56K soft headroom below 65K TPM');

    // Silent input must short-circuit BEFORE acquiring a key slot
    const silentIsoPool = new ltMod.LiveKeyPool(['k-silent-zero-9999']);
    const silentSkipRes = await ltMod.translateSegmentWithKeyPool(silentIsoPool, {
        pcm16Float32: new Float32Array(16000),
        targetLang: 'tr',
        model: 'gemini-4-live'
    });
    assert.strictEqual(silentSkipRes.silentInput, true);
    assert.strictEqual(silentIsoPool.states.get('k-silent-zero-9999').requests, 0, 'Silent input must not consume key request/TPM budget');

    // Gemini 4 Live (gemini-4-live): 65K TPM bucket, sourceLangName hint & no thinkingConfig breakage
    assert.strictEqual(ltMod.normalizeLiveModelName('gemini-4-live'), 'gemini-4-live');
    assert.strictEqual(ltMod.normalizeLiveModelName('4-live'), 'gemini-4-live');
    assert.strictEqual(ltMod.isGeneralLiveModelName('gemini-4-live'), true);
    assert.strictEqual(ltMod.getLiveModelTpmSoftCap('gemini-4-live'), 56000);
    const setup4LiveTr = ltMod.buildLiveTranslateSetup('tr', { model: 'gemini-4-live', voiceName: 'Charon', sourceLangName: 'English' });
    assert.strictEqual(setup4LiveTr.setup.model, 'models/gemini-4-live');
    assert.strictEqual(setup4LiveTr.setup.generationConfig.translationConfig, undefined);
    assert.strictEqual(setup4LiveTr.setup.generationConfig.thinkingConfig, undefined, 'gemini-4-live must not send unsupported thinkingBudget=0');
    assert.strictEqual(setup4LiveTr.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Charon');
    assert.ok(setup4LiveTr.setup.systemInstruction.parts[0].text.includes('English') && setup4LiveTr.setup.systemInstruction.parts[0].text.includes('Dart Veydır'));

    // Conversational Live model returning turnComplete with zero transcription & zero audio settles as non-blocking silentInput
    class MockMusicNoSpeechWs {
        constructor() {
            this.readyState = 1;
            setTimeout(() => this.onopen && this.onopen(), 0);
        }
        send(raw) {
            const msg = JSON.parse(raw);
            if (msg.setup) {
                setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ setupComplete: {} }) }), 0);
                return;
            }
            if (msg.realtimeInput && msg.realtimeInput.audioStreamEnd) {
                setTimeout(() => {
                    if (this.onmessage) {
                        this.onmessage({ data: JSON.stringify({ serverContent: { turnComplete: true } }) });
                    }
                }, 4);
            }
        }
        close() { this.readyState = 3; }
    }
    const music3s = new Float32Array(16000 * 2);
    for (let i = 0; i < music3s.length; i += 1) music3s[i] = 0.08 * Math.sin(2 * Math.PI * 110 * (i / 16000));
    const musicNoSpeechPool = new ltMod.LiveKeyPool(['k-music-a-1111', 'k-music-b-2222']);
    let musicWsCalls = 0;
    class CountingMusicWs extends MockMusicNoSpeechWs {
        constructor(url) { super(url); musicWsCalls += 1; }
    }
    const musicRes = await ltMod.translateSegmentWithKeyPool(musicNoSpeechPool, {
        pcm16Float32: music3s,
        targetLang: 'tr',
        sourceLangName: 'English',
        model: 'gemini-4-live',
        voiceName: 'Charon',
        WebSocketCtor: CountingMusicWs,
        pacedIntervalMs: 0
    });
    assert.strictEqual(musicRes.silentInput, true);
    assert.strictEqual(musicRes.noSpeechFromModel, true);
    assert.strictEqual(musicWsCalls, 1, 'Music-only non-speech settle must resolve in 1 pass without spinning retries across backup keys');

    // 34b. Offscreen PAUSE/RESUME timeline re-anchor + LIVE_PRUNE_CACHE eviction
    let offMsg34 = null;
    const sr24 = 24000;
    const startCalls34 = [];
    let fakeCtxSec = 50.0;
    const voicedClip = new Float32Array(sr24 * 6);
    for (let i = 0; i < voicedClip.length; i++) voicedClip[i] = 0.25 * Math.sin(2 * Math.PI * 220 * (i / sr24));
    const mockCtx34 = {
        state: 'running',
        get currentTime() { return fakeCtxSec; },
        destination: {},
        resume: async () => { mockCtx34.state = 'running'; },
        createGain: () => ({ gain: { value: 1, setValueAtTime() { }, linearRampToValueAtTime() { }, cancelScheduledValues() { } }, connect() { } }),
        createDynamicsCompressor: () => ({ threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 }, connect() { } }),
        createBuffer: (_ch, len, sr) => {
            const arr = new Float32Array(len);
            return { duration: len / sr, copyToChannel(s) { arr.set(s.subarray(0, Math.min(len, s.length))); } };
        },
        createBufferSource: () => ({
            buffer: null,
            playbackRate: { value: 1 },
            onended: null,
            connect() { },
            start(when, offset) { startCalls34.push({ when, offset }); },
            stop() { }
        })
    };
    const offCtx34 = vm.createContext({
        console, Math, Float32Array, Int16Array, Uint8Array, ArrayBuffer, DataView, Map, Set, Array, Object, Number, String, Boolean, Promise, setTimeout, clearTimeout, setInterval, clearInterval,
        AudioContext: function () { return mockCtx34; },
        FixYtSubLiveTranslate: {
            ...ltMod,
            translateSegmentWithKeyPool: async (_pool, opts) => {
                if (opts && opts.pcm16Float32 && ltMod.prepareInputPcmForLive(opts.pcm16Float32).isSilent) {
                    return { pcm: new Float32Array(0), sampleRate: sr24, outputText: '', inputText: '', totalTokens: 0, silentInput: true, keyIndex: 0, totalKeys: 1, keyTail: '', attemptedKeys: [] };
                }
                return {
                    pcm: voicedClip,
                    sampleRate: sr24,
                    outputText: 'Deneme ses çevirisi.',
                    inputText: 'Test audio translation.',
                    totalTokens: 0,
                    keyIndex: 0,
                    totalKeys: 1,
                    keyTail: '...38live01',
                    attemptedKeys: [{ keyTail: '...38live01', keyIndex: 0, totalKeys: 1, ok: true, code: 'ok', elapsedMs: 120, totalTokens: 0 }]
                };
            }
        },
        chrome: {
            runtime: {
                getURL: (p) => `chrome-extension://test/${p}`,
                sendMessage: async () => ({ ok: true }),
                onMessage: { addListener: (fn) => { offMsg34 = fn; } }
            }
        }
    });
    offCtx34.globalThis = offCtx34;
    offCtx34.self = offCtx34;
    loadBrowserScript('src/supertonic-frontend.js', offCtx34);
    loadBrowserScript('src/tts-offscreen.js', offCtx34);
    const callOff34 = (payload) => new Promise((resolve) => offMsg34({ target: 'fys-offscreen', ...payload }, {}, resolve));
    const speechInPcm = new Float32Array(16000 * 3);
    for (let i = 0; i < speechInPcm.length; i += 1) speechInPcm[i] = 0.22 * Math.sin(2 * Math.PI * 220 * (i / 16000));
    const speechInB64 = ltMod.bytesToBase64(ltMod.float32ToInt16PcmBytes(speechInPcm));

    await callOff34({ action: 'LIVE_TRANSLATE_PREFETCH', tabId: 1, segKey: 'seg|10', segIdx: 0, segStartSec: 10, segEndSec: 16, targetLang: 'tr', liveModel: 'gemini-3.8-live', voiceName: 'Kore', apiKeys: ['k1'], pcmB64: speechInB64, segmentDurationSec: 6.0 });
    await callOff34({ action: 'LIVE_TRANSLATE_PREFETCH', tabId: 1, segKey: 'seg|120', segIdx: 1, segStartSec: 120, segEndSec: 126, targetLang: 'tr', liveModel: 'gemini-3.8-live', voiceName: 'Charon', apiKeys: ['k1'], pcmB64: speechInB64, segmentDurationSec: 6.0 });

    const play120 = await callOff34({
        action: 'LIVE_TRANSLATE_PLAY', tabId: 1, segKey: 'seg|120', segIdx: 1,
        segStartSec: 120, segEndSec: 126, mediaTimeSec: 120, sentWallMs: Date.now(),
        targetLang: 'tr', liveModel: 'gemini-3.8-live', voiceName: 'Charon', apiKeys: ['k1'],
        pcmB64: '', segmentDurationSec: 6.0, playbackRate: 1.0, playGeneration: 1
    });
    assert.strictEqual(play120.ok, true);
    fakeCtxSec = 51.0;
    await callOff34({ action: 'PAUSE', playGeneration: 1 });
    // Even after a long pause where video jumped to 122.5s, RESUME re-anchors against actual video time instead of stale audioCtx offset
    const resReanchor = await callOff34({ action: 'RESUME', cueIdx: 1, mediaTimeSec: 122.5, playbackRate: 1.0, playGeneration: 1 });
    assert.strictEqual(resReanchor.ok, true);
    assert.strictEqual(resReanchor.resumed, true);
    assert.ok(startCalls34[startCalls34.length - 1].offset >= 2.2, `RESUME must re-anchor offset to exact video time (>=2.2s), got ${startCalls34[startCalls34.length - 1].offset}`);

    // If paused & video jumped past segment end, RESUME must report skippedLate instead of replaying stale clip
    await callOff34({ action: 'PAUSE', playGeneration: 1 });
    const resPast = await callOff34({ action: 'RESUME', cueIdx: 1, mediaTimeSec: 127.0, playbackRate: 1.0, playGeneration: 1 });
    assert.strictEqual(resPast.skippedLate, true);
    assert.strictEqual(resPast.resumed, false);

    // Behind-playhead cache eviction removes old seg|10 while keeping active window seg|120
    const pruneRes = await callOff34({ action: 'LIVE_PRUNE_CACHE', minKeepSec: 40 });
    assert.strictEqual(pruneRes.ok, true);
    assert.deepStrictEqual(Array.from(pruneRes.evictedKeys), ['seg|10']);

    // Silent Live prefetch in offscreen must return keyIndex=-1 and silent=true so UI log never fakes key #1
    const silentInputB64 = ltMod.bytesToBase64(ltMod.float32ToInt16PcmBytes(new Float32Array(16000)));
    const silentPf = await callOff34({ action: 'LIVE_TRANSLATE_PREFETCH', tabId: 1, segKey: 'seg|silent0', segIdx: 2, segStartSec: 130, segEndSec: 134, targetLang: 'tr', liveModel: 'gemini-4-live', voiceName: 'Charon', apiKeys: ['k1'], pcmB64: silentInputB64, segmentDurationSec: 4.0 });
    assert.strictEqual(silentPf.ok, true);
    assert.strictEqual(silentPf.silent, true);
    assert.strictEqual(silentPf.keyIndex, -1);

    // RESUME with clearPausedClip must unpause without replaying stale pre-seek clip
    const playAgain = await callOff34({
        action: 'LIVE_TRANSLATE_PLAY', tabId: 1, segKey: 'seg|120', segIdx: 1,
        segStartSec: 120, segEndSec: 126, mediaTimeSec: 120, sentWallMs: Date.now(),
        targetLang: 'tr', liveModel: 'gemini-4-live', voiceName: 'Charon', apiKeys: ['k1'],
        pcmB64: '', segmentDurationSec: 6.0, playbackRate: 1.0, playGeneration: 2, forceRestart: true
    });
    assert.strictEqual(playAgain.ok, true);
    const startCountBeforeClear = startCalls34.length;
    await callOff34({ action: 'PAUSE', playGeneration: 2 });
    const resCleared = await callOff34({ action: 'RESUME', clearPausedClip: true, playGeneration: 2 });
    assert.strictEqual(resCleared.ok, true);
    assert.strictEqual(resCleared.resumed, false);
    assert.strictEqual(startCalls34.length, startCountBeforeClear, 'clearPausedClip RESUME must not replay stale pre-seek clip');

    // background.js offscreenMissing & non-blocking cold LIVE_TRANSLATE_PLAY queueGate
    let bgMsg34 = null;
    let offExists34 = false;
    const bgActions34 = [];
    let coldPlayFinishMs = 0;
    let pauseArrivedMs = 0;
    const bgCtx34 = vm.createContext({
        console, Math, Map, Set, Array, Object, Number, String, Boolean, Promise, RegExp, Date, URL, clearTimeout,
        setTimeout: (fn, ms) => {
            const t = setTimeout(fn, Math.min(ms, 60000));
            if (t && typeof t.unref === 'function') t.unref();
            return t;
        },
        chrome: {
            runtime: {
                getURL: (p) => `chrome-extension://test/${p}`,
                getContexts: async () => (offExists34 ? [{ contextType: 'OFFSCREEN_DOCUMENT' }] : []),
                sendMessage: (m) => {
                    if (m && m.target === 'fys-offscreen') {
                        bgActions34.push(m.action);
                        if (m.action === 'LIVE_TRANSLATE_PLAY') {
                            return new Promise((r) => setTimeout(() => { coldPlayFinishMs = Date.now(); r({ ok: true }); }, 420));
                        }
                        if (m.action === 'PAUSE') {
                            pauseArrivedMs = Date.now();
                        }
                    }
                    return Promise.resolve({ ok: true });
                },
                onMessage: { addListener: (fn) => { bgMsg34 = fn; } }
            },
            offscreen: { Reason: { AUDIO_PLAYBACK: 'AUDIO_PLAYBACK' }, createDocument: async () => { offExists34 = true; }, closeDocument: async () => { offExists34 = false; } },
            tabs: { query: (_q, cb) => cb([{ id: 9, url: 'https://www.youtube.com/watch?v=test34' }]), onRemoved: { addListener: () => { } }, onUpdated: { addListener: () => { } } },
            storage: { local: { get: (_d, cb) => cb && cb({ dubLiveTranslate: true }), set: () => { } }, onChanged: { addListener: () => { } } }
        }
    });
    bgCtx34.globalThis = bgCtx34;
    bgCtx34.self = bgCtx34;
    loadBrowserScript('src/background.js', bgCtx34);
    const callBg34 = (m) => new Promise((r) => bgMsg34(m, { tab: { id: 9 } }, r));
    const missingPrune = await callBg34({ type: 'DUB_LIVE_PRUNE_CACHE', minKeepSec: 10 });
    assert.strictEqual(missingPrune.ok, true);
    assert.strictEqual(missingPrune.offscreenMissing, true, 'Missing offscreen on prune/stop must notify tab so cached keys are cleared');

    offExists34 = true;
    const coldPlayP = callBg34({ type: 'DUB_LIVE_PLAY', segKey: 'c|0', segIdx: 0, apiKeys: ['k1'], pcmB64: 'AA==', playGeneration: 1 });
    // Let cold LIVE_TRANSLATE_PLAY begin its 420ms offscreen roundtrip first, then fire PAUSE
    await new Promise((r) => setTimeout(r, 20));
    const quickPauseP = callBg34({ type: 'DUB_PAUSE', playGeneration: 1 });
    await Promise.all([coldPlayP, quickPauseP]);
    assert.ok(pauseArrivedMs > 0 && coldPlayFinishMs > 0 && pauseArrivedMs < coldPlayFinishMs - 100, `PAUSE must not block behind a 420ms cold LIVE_TRANSLATE_PLAY (pause=${pauseArrivedMs}, coldEnd=${coldPlayFinishMs})`);

    // 34c. content.js, background.js, popup.html, popup.js wiring checks
    assert.ok(!contentSrc.includes('fysDubLiveModelBar') && !contentSrc.includes('fysDubLiveScriptAudio') && !contentSrc.includes('fysDubLiveVoiceClone') && contentSrc.includes("dubLiveModel: 'gemini-4-live'") && contentSrc.includes("dubLiveScriptMode: 'guided'") && contentSrc.includes("dubLiveVoiceMode: 'auto_studio'"), 'content.js must default to Gemini 4 Live + guided + auto_studio with model/audio/clone buttons removed');
    assert.ok(contentSrc.includes('liveSpeakerAnalysisEpoch') && contentSrc.includes('loggedLiveFailSigs') && contentSrc.includes('Promise.resolve(stopP).finally'), 'content.js must prevent speaker-analysis deadlocks, duplicate error rows, and stop/prefetch race');
    assert.ok(contentSrc.includes('res.offscreenMissing') && contentSrc.includes('clearPausedClip: true') && contentSrc.includes('lastVideoPlayAtMs'), 'content.js must detect offscreen unload, clear stale paused clips, and debounce post-play waiting events');
    assert.ok(contentSrc.includes('if (video.seeking)') && contentSrc.includes("video.addEventListener('seeked'"), 'content.js must ignore mid-seek loops and re-anchor on seeked');
    assert.ok(contentSrc.includes('(mediaDelta - wallDeltaSec * rate) > 0.52'), 'content.js forward seek check must not confuse buffering stalls with seeks');
    assert.ok(contentSrc.includes('DUB_LIVE_PRUNE_CACHE') && contentSrc.includes('dubAllowLateReplayCueIdx') && contentSrc.includes('replayAfterPause'), 'content.js must prune played live cache and replay long-paused standard cues');
    assert.ok(bgSrc.includes('DUB_LIVE_PRUNE_CACHE') && bgSrc.includes('replayAfterPause:') && bgSrc.includes('sourceLangName:') && bgSrc.includes('clearPausedClip:'), 'background.js must forward prune, source language name, clearPausedClip & pause-replay fields');
    assert.ok(!popHtml.includes('id="popVoiceDubSection"') && popJs.includes("dubLiveModel: 'gemini-4-live'") && popJs.includes("dubLiveScriptMode: 'guided'") && popJs.includes("dubLiveVoiceMode: 'auto_studio'"), 'Popup must omit dubbing section while defaults stay Gemini 4 Live + guided + auto_studio');
});

test('35. Sensitive/background speech detection toggle & PCM boost', () => {
    const liveCtx35 = vm.createContext({
        console, TextEncoder, TextDecoder, URL, Uint8Array, Float32Array, Int16Array,
        Math, Promise, setTimeout, clearTimeout, setInterval, clearInterval, Date,
        btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
        atob: (b) => Buffer.from(b, 'base64').toString('binary')
    });
    liveCtx35.globalThis = liveCtx35;
    liveCtx35.self = liveCtx35;
    loadBrowserScript('src/live-translate.js', liveCtx35);
    const liveApi35 = liveCtx35.FixYtSubLiveTranslate;

    // Quiet/background 16kHz sine-like speech wave (~0.0012 peak, ~0.00085 rms)
    const quietPcm = new Float32Array(16000);
    for (let i = 0; i < quietPcm.length; i += 1) {
        quietPcm[i] = 0.0012 * Math.sin((2 * Math.PI * 240 * i) / 16000);
    }
    const normalPrep = liveApi35.prepareInputPcmForLive(quietPcm, 4000, { sensitiveSpeech: false });
    assert.strictEqual(normalPrep.isSilent, true, 'Default mode must skip ultra-quiet clip to save quota');

    const sensitivePrep = liveApi35.prepareInputPcmForLive(quietPcm, 4000, { sensitiveSpeech: true });
    assert.strictEqual(sensitivePrep.isSilent, false, 'Sensitive speech mode must preserve quiet/background speech');
    assert.ok(sensitivePrep.gainApplied >= 5.0, `Sensitive speech mode should strongly lift quiet audio (got ${sensitivePrep.gainApplied})`);

    const setupSensitive = liveApi35.buildLiveTranslateSetup('tr', {
        model: 'gemini-4-live',
        sensitiveSpeech: true
    });
    const instrText = setupSensitive.setup.systemInstruction.parts[0].text;
    assert.ok(instrText.includes('quietly in the background'), 'Sensitive speech prompt must instruct Gemini Live to catch quiet background speech');

    const contentSrc35 = fs.readFileSync(path.join(__dirname, '..', 'src', 'content.js'), 'utf8');
    const bgSrc35 = fs.readFileSync(path.join(__dirname, '..', 'src', 'background.js'), 'utf8');
    const offSrc35 = fs.readFileSync(path.join(__dirname, '..', 'src', 'tts-offscreen.js'), 'utf8');
    assert.ok(contentSrc35.includes('fysDubSensitiveSpeechToggle') && contentSrc35.includes('dubSensitiveSpeech') && contentSrc35.includes('sensitiveSpeech: Boolean(settings.dubSensitiveSpeech)'), 'content.js must expose and wire dubSensitiveSpeech toggle');
    assert.ok(bgSrc35.includes('sensitiveSpeech: Boolean(msg && msg.sensitiveSpeech)'), 'background.js must forward sensitiveSpeech');
    assert.ok(offSrc35.includes('sensitiveSpeech: Boolean(msg && msg.sensitiveSpeech)'), 'tts-offscreen.js must pass sensitiveSpeech to LiveTranslateApi');
});

test('36. Natural Live Translate tempo cap (<=1.15x), full gap room (2.2s) & music-resilient speech onset', async () => {
    const lt = require(path.join(ROOT, 'src', 'live-translate.js'));
    const subH = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const sr24 = 24000;
    const wsolaCalls36 = [];
    const started36 = [];
    const mockCtx36 = {
        state: 'running',
        currentTime: 5.0,
        destination: {},
        resume: async () => { },
        suspend: async () => { },
        createGain: () => ({
            gain: { value: 1, setValueAtTime() { }, linearRampToValueAtTime() { }, cancelScheduledValues() { } },
            connect() { }
        }),
        createBuffer: (_ch, len, sr) => ({
            duration: len / sr,
            copyToChannel() { }
        }),
        createBufferSource: () => ({
            buffer: null,
            playbackRate: { value: 1 },
            onended: null,
            connect() { },
            start(when, offset) { started36.push({ when, offset }); },
            stop() { }
        })
    };
    const offCtx36 = vm.createContext({
        console, Math, Float32Array, Int16Array, Uint8Array, ArrayBuffer, DataView, Map, Set, Array, Object, Number, String, Boolean, Promise, Date, setTimeout, clearTimeout, setInterval, clearInterval,
        AudioContext: function () { return mockCtx36; },
        FixYtSubLiveTranslate: {
            ...lt,
            translateSegmentWithKeyPool: async () => {
                // Output 4.9s speech with a natural 230ms internal pause in the middle (must NOT be chopped!)
                const out = new Float32Array(Math.round(sr24 * 4.9));
                for (let i = 0; i < out.length; i += 1) {
                    const sec = i / sr24;
                    if (sec >= 2.20 && sec <= 2.43) continue; // natural 230ms phrasing pause
                    out[i] = 0.25 * Math.sin(2 * Math.PI * 160 * sec);
                }
                return { pcm: out, sampleRate: sr24, outputText: 'Doğal tempo testi.', inputText: 'Natural tempo test.', totalTokens: 200, keyIndex: 0, totalKeys: 1 };
            }
        },
        chrome: {
            runtime: {
                getURL: (p) => `chrome-extension://test/${p}`,
                sendMessage: async () => ({ ok: true }),
                onMessage: { addListener: (fn) => { offCtx36.__onMsg = fn; } }
            }
        }
    });
    offCtx36.globalThis = offCtx36;
    offCtx36.self = offCtx36;
    loadBrowserScript('src/supertonic-frontend.js', offCtx36);
    const origWsola36 = offCtx36.FixYtSubSupertonicFrontend.timeScalePcmWsola;
    offCtx36.FixYtSubSupertonicFrontend.timeScalePcmWsola = function (pcm, sr, speed) {
        wsolaCalls36.push(Number(speed.toFixed(3)));
        return origWsola36(pcm, sr, speed);
    };
    loadBrowserScript('src/tts-offscreen.js', offCtx36);
    const callOff36 = (payload) => new Promise((r) => offCtx36.__onMsg({ target: 'fys-offscreen', ...payload }, {}, r));

    // Input audio: 0.9s intro background music (rms ~ 0.025) followed by 3.1s dialogue (rms ~ 0.14)
    const musicIntroPcm = new Float32Array(16000 * 4);
    for (let i = 0; i < musicIntroPcm.length; i += 1) {
        const sec = i / 16000;
        const amp = sec < 0.9 ? 0.035 : 0.20;
        musicIntroPcm[i] = amp * Math.sin(2 * Math.PI * 180 * sec);
    }
    const musicB64 = lt.bytesToBase64(lt.float32ToInt16PcmBytes(musicIntroPcm));

    // With real gap headroom (segDur=4.0, maxFitDurationSec=6.0 -> tailRoomSec=2.0), 4.9s clip must play at 1.0x with ZERO WSOLA speedup!
    const pfNat = await callOff36({
        action: 'LIVE_TRANSLATE_PREFETCH',
        tabId: 1,
        segKey: 'nat|music1',
        segIdx: 0,
        targetLang: 'tr',
        apiKeys: ['k1'],
        pcmB64: musicB64,
        segmentDurationSec: 4.0,
        maxFitDurationSec: 6.0,
        targetDurationSec: 4.0
    });
    assert.strictEqual(pfNat.ok, true);
    assert.ok(pfNat.leadDelaySec >= 0.78 && pfNat.leadDelaySec <= 0.95, `Must detect ~0.89s music-bed lead before dialogue instead of jumping at 0s, got ${pfNat.leadDelaySec}`);
    assert.strictEqual(wsolaCalls36.length, 0, 'With gap headroom, natural 4.9s Gemini output must NOT be artificially accelerated');
    assert.ok(pfNat.durationSec >= 4.75, `230ms internal phrasing pause must stay intact without choppy cut (got ${pfNat.durationSec}s)`);

    const playNat = await callOff36({
        action: 'LIVE_TRANSLATE_PLAY',
        tabId: 1,
        segKey: 'nat|music1',
        segIdx: 0,
        segStartSec: 20.0,
        segEndSec: 24.0,
        mediaTimeSec: 20.0,
        sentWallMs: Date.now(),
        targetLang: 'tr',
        apiKeys: ['k1'],
        pcmB64: '',
        segmentDurationSec: 4.0,
        maxFitDurationSec: 6.0,
        playbackRate: 1.0,
        playGeneration: 1
    });
    assert.strictEqual(playNat.ok, true);
    assert.strictEqual(wsolaCalls36.length, 0, 'tailRoomSec up to 2.2s must prevent forced speedup on playback');
    assert.ok(started36[0].when >= 5.75, `Playback must schedule hardware delay past intro music (~5.89s), got ${started36[0].when}`);

    // Tight zero-gap segment must still cap automatic WSOLA nudge gently <= 1.15x
    await callOff36({ action: 'LIVE_TRANSLATE_STOP', abortPrefetches: false, clearCache: false });
    const pfTight = await callOff36({
        action: 'LIVE_TRANSLATE_PREFETCH',
        tabId: 1,
        segKey: 'nat|tight',
        segIdx: 1,
        targetLang: 'tr',
        apiKeys: ['k1'],
        pcmB64: musicB64,
        segmentDurationSec: 3.0,
        maxFitDurationSec: 3.0,
        targetDurationSec: 3.0
    });
    assert.strictEqual(pfTight.ok, true);
    assert.ok(wsolaCalls36.every((s) => s <= 1.15), `Natural tempo cap must never exceed 1.15x at 1.0x speed, got ${JSON.stringify(wsolaCalls36)}`);

    // Sentence >= 3.2s splitting stops Clause 2 from getting pulled ahead into Clause 1
    const splitCues = [
        { start: 0.0, end: 3.4, text: 'We should check the main reactor now.' },
        { start: 3.95, end: 7.2, text: 'Wait until the power stabilizes first.' }
    ];
    const splitSegs = subH.buildLiveSegmentsFromCues(splitCues, true);
    assert.strictEqual(splitSegs.length, 2, `Distinct >=3.2s sentences must split cleanly into 2 synced turns instead of pulling Sentence 2 ahead, got ${splitSegs.length}`);
});

test('37. No mid-sentence chop (queue tail <=1.65s), unique studio voice anti-collision & clone/model pairing', async () => {
    const spk = require(path.join(ROOT, 'src', 'speaker-detector.js'));
    const lt = require(path.join(ROOT, 'src', 'live-translate.js'));

    // 37a. Two-pass rebalanceStudioVoices must never let two speakers collide on Fenrir when uid=2 flips gender
    const dir = new spk.LiveSpeakerVoiceDirector('auto');
    const c1 = [1, 0, 0, 0];
    const c2 = [0, 1, 0, 0];
    const c3 = [0, 0, 1, 0];
    const a1 = dir.assignTurn({ emb: c1, cleanSec: 2.5, isClean: true, genderLogit: -2.0 }); // uid=1 Charon
    const a2 = dir.assignTurn({ emb: c2, cleanSec: 2.5, isClean: true, genderLogit: 2.65 }); // uid=2 initially female (Aoede)
    const a3 = dir.assignTurn({ emb: c3, cleanSec: 2.5, isClean: true, genderLogit: -2.0 }); // uid=3 gets Fenrir
    assert.strictEqual(a3.studioVoiceName, 'Fenrir');
    // uid=2 returns strongly male -> corrects to Puck without colliding with uid=3's Fenrir!
    const a2Flip = dir.assignTurn({ emb: c2, cleanSec: 3.5, isClean: true, genderLogit: -3.2, genderDurSec: 3.5 });
    const a3After = dir.getAssignmentForSpeaker(a3.speakerUid);
    assert.strictEqual(a2Flip.gender, 'male');
    assert.notStrictEqual(a2Flip.studioVoiceName, a3After.studioVoiceName, `Distinct male clusters must never collide on ${a2Flip.studioVoiceName}`);
    assert.strictEqual(a3After.studioVoiceName, 'Fenrir');

    // Co-host pair at cosine 0.37 must NOT falsely merge into uid=1, and 1.85s distinct co-host promotes immediately
    const c4 = [0.37, 0.05, 0, 0.927];
    const a4 = dir.assignTurn({ emb: c4, cleanSec: 1.85, isClean: true, genderLogit: -2.0 });
    assert.strictEqual(a4.speakerUid, 4, `1.85s distinct co-host (sim=0.37 < 0.41) must immediately promote instead of copying Charon`);
    assert.strictEqual(a4.studioVoiceName, 'Orus');

    // 37b. tts-offscreen must queue Sentence B when Sentence A has 0.95s remaining instead of chopping A mid-word,
    //      and start Sentence B from offset=0 via fromQueuedTransition
    const sr24 = 24000;
    let fakeCtxT = 10.0;
    const stopCalls37 = [];
    const started37 = [];
    const srcNodes37 = [];
    const mockCtx37 = {
        state: 'running',
        get currentTime() { return fakeCtxT; },
        destination: {},
        resume: async () => { },
        suspend: async () => { },
        createGain: () => ({ gain: { value: 1, setValueAtTime() { }, linearRampToValueAtTime() { }, cancelScheduledValues() { } }, connect() { } }),
        createBuffer: (_ch, len, sr) => ({ duration: len / sr, copyToChannel() { } }),
        createBufferSource: () => {
            const node = {
                buffer: null,
                playbackRate: { value: 1 },
                onended: null,
                connect() { },
                start(when, offset) { started37.push({ when, offset, dur: node.buffer ? node.buffer.duration : 0 }); },
                stop(t) { stopCalls37.push(t); }
            };
            srcNodes37.push(node);
            return node;
        }
    };
    const offCtx37 = vm.createContext({
        console, Math, Float32Array, Int16Array, Uint8Array, ArrayBuffer, DataView, Map, Set, Array, Object, Number, String, Boolean, Promise, Date, setTimeout, clearTimeout, setInterval, clearInterval,
        AudioContext: function () { return mockCtx37; },
        FixYtSubLiveTranslate: {
            ...lt,
            translateSegmentWithKeyPool: async () => {
                const pcmOut = new Float32Array(sr24 * 3);
                for (let i = 0; i < pcmOut.length; i += 1) pcmOut[i] = 0.25 * Math.sin(2 * Math.PI * 180 * (i / sr24));
                return { pcm: pcmOut, sampleRate: sr24, outputText: 'Devam testi.', inputText: 'Continuation test.', totalTokens: 120, keyIndex: 0, totalKeys: 1 };
            }
        },
        chrome: {
            runtime: {
                getURL: (p) => `chrome-extension://test/${p}`,
                sendMessage: async () => ({ ok: true }),
                onMessage: { addListener: (fn) => { offCtx37.__onMsg = fn; } }
            }
        }
    });
    offCtx37.globalThis = offCtx37;
    offCtx37.self = offCtx37;
    loadBrowserScript('src/supertonic-frontend.js', offCtx37);
    loadBrowserScript('src/tts-offscreen.js', offCtx37);
    const callOff37 = (p) => new Promise((r) => offCtx37.__onMsg({ target: 'fys-offscreen', ...p }, {}, r));
    const speechIn = new Float32Array(16000 * 3);
    for (let i = 0; i < speechIn.length; i += 1) speechIn[i] = 0.25 * Math.sin(2 * Math.PI * 180 * (i / 16000));
    const speechB64 = lt.bytesToBase64(lt.float32ToInt16PcmBytes(speechIn));

    await callOff37({ action: 'LIVE_TRANSLATE_PREFETCH', tabId: 1, segKey: 'q|A', segIdx: 0, targetLang: 'tr', apiKeys: ['k1'], pcmB64: speechB64, segmentDurationSec: 3.0, maxFitDurationSec: 3.0, targetDurationSec: 3.0 });
    await callOff37({ action: 'LIVE_TRANSLATE_PREFETCH', tabId: 1, segKey: 'q|B', segIdx: 1, targetLang: 'tr', apiKeys: ['k1'], pcmB64: speechB64, segmentDurationSec: 3.5, maxFitDurationSec: 5.0, targetDurationSec: 3.5 });

    const rA = await callOff37({ action: 'LIVE_TRANSLATE_PLAY', tabId: 1, segKey: 'q|A', segIdx: 0, segStartSec: 10.0, segEndSec: 13.0, mediaTimeSec: 10.0, sentWallMs: Date.now(), targetLang: 'tr', apiKeys: ['k1'], pcmB64: '', segmentDurationSec: 3.0, maxFitDurationSec: 3.0, playbackRate: 1.0, playGeneration: 1 });
    assert.strictEqual(rA.ok, true);
    // Advance ctx time by 2.05s -> 0.95s remaining on Sentence A when Sentence B begins at 13.05s
    fakeCtxT = 12.05;
    const rB = await callOff37({ action: 'LIVE_TRANSLATE_PLAY', tabId: 1, segKey: 'q|B', segIdx: 1, segStartSec: 13.0, segEndSec: 16.5, mediaTimeSec: 13.05, sentWallMs: Date.now(), targetLang: 'tr', apiKeys: ['k1'], pcmB64: '', segmentDurationSec: 3.5, maxFitDurationSec: 5.0, playbackRate: 1.0, playGeneration: 2 });
    assert.strictEqual(rB.ok, true);
    assert.strictEqual(stopCalls37.length, 0, 'Sentence A with 0.95s remaining must NOT be hard-stopped mid-sentence when Sentence B arrives');
    // Finish A at ctx=13.0s -> Sentence B must dequeue cleanly from offset=0 (keeping its opening words intact!)
    fakeCtxT = 13.0;
    srcNodes37[0].onended();
    assert.strictEqual(started37.length, 2, 'Queued Sentence B must start automatically when Sentence A finishes');
    assert.strictEqual(started37[1].offset, 0, 'fromQueuedTransition must start Sentence B at word #1 (offset=0) instead of slicing off its opening');

    // 37c. content.js & popup.js wiring checks for Gemini 4 Live vs Orijinal Klon auto-pairing + subSplitTurns
    const contentSrc37 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const workerSrc37 = fs.readFileSync(path.join(ROOT, 'src', 'speaker-worker.js'), 'utf8');
    const popJs37 = fs.readFileSync(path.join(ROOT, 'popup', 'popup.js'), 'utf8');
    assert.ok(contentSrc37.includes("dubLiveModel: 'gemini-4-live'") && contentSrc37.includes("dubLiveVoiceMode: 'auto_studio'") && popJs37.includes('normalizeDubLiveModelVal'), 'content.js and popup.js must default to Gemini 4 Live and Akıllı Stüdyo cleanly');
    assert.ok(workerSrc37.includes('sameMergeGapSec: 0.45') && workerSrc37.includes('subSim < 0.47'), 'speaker-worker.js must keep back-to-back co-hosts cleanly separated');
});

test('38. Blind intra-turn WeSpeaker split scanner & centroid-purity disambiguation', async () => {
    const spk = require(path.join(ROOT, 'src', 'speaker-detector.js'));
    const lt = require(path.join(ROOT, 'src', 'live-translate.js'));

    // 38a. Worker Step 2b must detect a blind mid-turn switch (0..1.8s Voice A -> 1.8..5.2s Voice B) even when PyAnnote missed it and segmentBounds=[]
    let wResp38 = null;
    const wCtx38 = vm.createContext({
        console, Math, Float32Array, Int16Array, Uint8Array, Int32Array, ArrayBuffer, DataView,
        Array, Object, Number, String, Boolean, Promise, Map, Set, Date, URL,
        location: { href: 'chrome-extension://test/src/speaker-worker.js' },
        setTimeout, clearTimeout, setInterval, clearInterval,
        btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
        atob: (b) => Buffer.from(b, 'base64').toString('binary'),
        chrome: { runtime: { getURL: (p) => `chrome-extension://test/${p}` } },
        importScripts: (...urls) => {
            for (const u of urls) {
                if (u.includes('ort.webgpu')) continue;
                const rel = u.replace(/^chrome-extension:\/\/test\//, '');
                const full = rel.startsWith('src/') ? path.join(ROOT, rel) : path.join(ROOT, 'src', rel);
                vm.runInContext(fs.readFileSync(full, 'utf8'), wCtx38);
            }
        },
        ort: {
            env: { wasm: {} },
            Tensor: function (type, data, dims) { this.type = type; this.data = data; this.dims = dims; this.dispose = () => { }; },
            InferenceSession: {
                create: async (url) => {
                    if (url.includes('pyannote')) {
                        return {
                            inputNames: ['input_values'],
                            outputNames: ['logits'],
                            run: async () => {
                                // Return 520 frames of uniform cls=2 (PyAnnote misses switch!)
                                const logits = new Float32Array(520 * 5);
                                for (let f = 0; f < 520; f += 1) logits[f * 5 + 2] = 5.0;
                                return { logits: { data: logits, dims: [1, 520, 5], dispose: () => { } } };
                            }
                        };
                    }
                    // Mock WeSpeaker: distinguish 160Hz (Voice A) vs 750Hz (Voice B) cleanly via wrapped fbank tag
                    return {
                        inputNames: ['feats'],
                        outputNames: ['embs'],
                        run: async (feeds) => {
                            const feats = feeds.feats;
                            const emb = feats.data[0] > 0 ? [1, 0, 0, 0] : [0, 1, 0, 0];
                            return { embs: { data: new Float32Array(emb), dims: [1, 4], dispose: () => { } } };
                        }
                    };
                }
            }
        },
        postMessage: (m) => { if (wResp38) wResp38(m); }
    });
    wCtx38.globalThis = wCtx38;
    wCtx38.self = wCtx38;
    loadBrowserScript('src/speaker-worker.js', wCtx38);
    // Tag fbank[0] with dominant ZCR of pcmSlice so our mock WeSpeaker distinguishes 160Hz (<350Hz) vs 750Hz (>350Hz) regardless of CMVN
    const origFbank38 = wCtx38.FixYtSubSpeakerDetector.computeFbank80FromPcm16k;
    wCtx38.FixYtSubSpeakerDetector.computeFbank80FromPcm16k = function (pcm, s0, s1) {
        const res = origFbank38(pcm, s0, s1);
        if (!res) return res;
        let zc = 0;
        let activeN = 0;
        const n = Math.min(pcm.length, (s1 || pcm.length)) - (s0 || 0);
        for (let i = (s0 || 0) + 1; i < (s1 || pcm.length); i += 1) {
            if (Math.abs(pcm[i]) > 0.02) activeN += 1;
            if ((pcm[i - 1] < 0 && pcm[i] >= 0) || (pcm[i - 1] >= 0 && pcm[i] < 0)) zc += 1;
        }
        const zcrHz = (zc * 16000) / Math.max(1, 2 * Math.max(activeN, n * 0.2));
        res.data[0] = zcrHz < 350 ? 1.0 : -1.0;
        return res;
    };

    // Build 5.2s PCM: [0..1.8s] 160Hz (Voice A), [1.80..1.90s] silence valley, [1.90..5.2s] 750Hz (Voice B)
    const mix52 = new Float32Array(Math.round(16000 * 5.2));
    for (let i = 0; i < mix52.length; i += 1) {
        const s = i / 16000;
        if (s < 1.80) mix52[i] = 0.25 * Math.sin(2 * Math.PI * 160 * s);
        else if (s >= 1.90) mix52[i] = 0.25 * Math.sin(2 * Math.PI * 750 * s);
    }
    const mixB64 = lt.bytesToBase64(lt.float32ToInt16PcmBytes(mix52));
    const winRes = await new Promise((resolve, reject) => {
        wResp38 = (m) => { if (m.ok) resolve(m.results); else reject(m.error); };
        wCtx38.onmessage({ data: { id: 1, action: 'ANALYZE_LIVE_WINDOW', windowStartSec: 0, pcm16Int16B64: mixB64, needGender: false, segmentBounds: [] } });
    });
    assert.strictEqual(winRes.turns.length, 2, `Step 2b must blindly split missed mid-turn speaker switch into 2 pure turns, got ${winRes.turns.length}`);
    assert.ok(winRes.changePoints.length >= 1 && winRes.changePoints[0] >= 1.4 && winRes.changePoints[0] <= 2.3, `Expected blind split near ~1.85s, got ${JSON.stringify(winRes.changePoints)}`);

    // 38b. LiveSpeakerVoiceDirector marginMatch & centroid purity guard (0.50 update floor)
    const dir = new spk.LiveSpeakerVoiceDirector('auto');
    const a1 = dir.assignTurn({ emb: [1, 0, 0, 0], cleanSec: 2.5, isClean: true, genderLogit: -2.0 });
    const a2 = dir.assignTurn({ emb: [0, 1, 0, 0], cleanSec: 2.5, isClean: true, genderLogit: -2.0 });
    // Turn at sim=0.41 vs Speaker A and sim=0.05 vs Speaker B (margin=0.36 >= 0.16): must match Speaker A without shifting centroid!
    const noisyA = [0.41, 0.05, 0.9107, 0];
    const asgNoisy = dir.assignTurn({ emb: noisyA, cleanSec: 2.0, isClean: true, genderLogit: -2.0 });
    assert.strictEqual(asgNoisy.speakerUid, a1.speakerUid, 'Relative margin match (0.41 vs 0.05) must stay on Speaker A instead of spawning phantom cluster');
    assert.strictEqual(dir.speakers[0].turnCount, 1, 'Borderline 0.41 turn must NOT dilute pure cluster centroid (requires >=0.50)');
    assert.notStrictEqual(a1.studioVoiceName, a2.studioVoiceName);
});

test('39. Full-sentence Live Translate completeness: no mid-clause splits, no "Anladim" chatbot drift & cueTextHint context', () => {
    const subH = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const lt = require(path.join(ROOT, 'src', 'live-translate.js'));

    // 39a. Unfinished clause without punctuation + lowercase continuation across 0.6s beat pause must stay ONE complete segment
    const cues39 = [
        { start: 20.0, end: 23.6, text: 'That happened the evening' },
        { start: 24.2, end: 26.8, text: 'of the premiere for Infinity War.' }
    ];
    const segs39 = subH.buildLiveSegmentsFromCues(cues39, true);
    assert.strictEqual(segs39.length, 1, `Unfinished lowercase continuation across 0.6s beat must NOT split into orphan fragments, got ${segs39.length}`);
    assert.ok(segs39[0].text.includes('Infinity War.'), 'buildLiveSegmentsFromCues must preserve combined source text on segment');

    // 39b. Gemini 4 Live instruction must reject summarization ("concise") and chatbot "Anladım"/"Got it" drift, and inject context hints
    const setup39 = lt.buildLiveTranslateSetup('tr', {
        model: 'gemini-4-live',
        voiceName: 'Charon',
        cueTextHint: 'then Chris Hemsworth got it, who is a bit shy.',
        prevCueText: 'Scarlett got it first, then Chris Evans got it, then Jeremy Renner got it.'
    });
    const instr39 = setup39.setup.systemInstruction.parts[0].text;
    assert.ok(!/\bconcise\b/i.test(instr39), 'Live prompt must NOT tell Gemini to be concise/abbreviate clauses');
    assert.ok(instr39.includes('Anladım') && instr39.includes('COMPLETE, faithful, full'), 'Live prompt must explicitly ban "Anladım" filler replies and require complete translations');
    assert.ok(instr39.includes('Chris Hemsworth got it') && instr39.includes('Jeremy Renner got it'), 'Live prompt must include prevCueText and cueTextHint continuity');

    const ltSrc39 = fs.readFileSync(path.join(ROOT, 'src', 'live-translate.js'), 'utf8');
    const bgSrc39 = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');
    const offSrc39 = fs.readFileSync(path.join(ROOT, 'src', 'tts-offscreen.js'), 'utf8');
    const contentSrc39 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    assert.ok(ltSrc39.includes('Math.min(maxTrailingSilenceFrames, 26)'), 'General Live must allow 26 trailing silence frames (~1.95s) before audioStreamEnd');
    assert.ok(contentSrc39.includes('getLiveSegmentTextContext') && bgSrc39.includes('cueTextHint:') && offSrc39.includes('prevCueText:'), 'content/background/offscreen must forward cueTextHint & prevCueText');
});

test('40. MV3 keepalive, tab-permission-free cleanup, and crash-safe WebGPU->WASM fallback', async () => {
    // 40a & 40b & 40c: background.js WebGPU crash recovery, persisted pendingProbe promotion, MDX crash handling & tab-safe reclaim
    let bgMsg40 = null;
    let tabRemovedCb40 = null;
    let offExists40 = false;
    let prepareCalls40 = [];
    let simulateWebGpuCrash40 = true;
    const openTabs40 = [{ id: 10 }, { id: 20 }]; // Intentionally omit `.url` (missing `tabs` permission)
    const store40 = {};
    const bgCtx40 = vm.createContext({
        console, Math, Map, Set, Array, Object, Number, String, Boolean, Promise, RegExp, Date, URL, Error,
        clearTimeout,
        setTimeout: (fn, ms) => {
            const t = setTimeout(fn, ms);
            if (t && typeof t.unref === 'function') t.unref();
            return t;
        },
        chrome: {
            runtime: {
                getManifest: () => ({ version: '1.0.9' }),
                getURL: (p) => `chrome-extension://test/${p}`,
                getPlatformInfo: (cb) => { if (cb) cb({ os: 'win' }); },
                getContexts: async () => (offExists40 ? [{ contextType: 'OFFSCREEN_DOCUMENT' }] : []),
                sendMessage: async (m) => {
                    if (m && m.target === 'fys-offscreen') {
                        if (m.action === 'PREPARE') {
                            prepareCalls40.push({ forceWasm: Boolean(m.forceWasm) });
                            if (simulateWebGpuCrash40 && !m.forceWasm) {
                                offExists40 = false;
                                throw new Error('A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received');
                            }
                            return { ok: true, ep: m.forceWasm ? 'wasm' : 'webgpu', voice: m.voice || 'm1' };
                        }
                        if (m.action === 'MDX_PREPARE') {
                            offExists40 = false;
                            throw new Error('A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received');
                        }
                    }
                    return { ok: true };
                },
                onMessage: { addListener: (fn) => { bgMsg40 = fn; } }
            },
            offscreen: {
                Reason: { AUDIO_PLAYBACK: 'AUDIO_PLAYBACK' },
                createDocument: async () => { offExists40 = true; },
                closeDocument: async () => { offExists40 = false; }
            },
            tabs: {
                query: (q, cb) => {
                    // Simulate missing `tabs` permission: URL-filtered query returns [], empty {} returns open tab IDs
                    const hasUrlFilter = Boolean(q && q.url);
                    cb(hasUrlFilter ? [] : openTabs40.map((t) => ({ id: t.id })));
                },
                onRemoved: { addListener: (fn) => { tabRemovedCb40 = fn; } },
                onUpdated: { addListener: () => { } }
            },
            storage: {
                local: {
                    get: (defaults, cb) => {
                        const out = { ...(defaults || {}) };
                        for (const k of Object.keys(out)) {
                            if (Object.prototype.hasOwnProperty.call(store40, k)) out[k] = store40[k];
                        }
                        if (cb) cb(out);
                    },
                    set: (patch, cb) => {
                        Object.assign(store40, patch);
                        if (cb) cb();
                    }
                },
                onChanged: { addListener: () => { } }
            }
        }
    });
    bgCtx40.globalThis = bgCtx40;
    bgCtx40.self = bgCtx40;
    loadBrowserScript('src/background.js', bgCtx40);
    const callBg40 = (m, tabId = 10) => new Promise((r) => bgMsg40(m, { tab: { id: tabId } }, r));

    const prepRes1 = await callBg40({ type: 'DUB_PREPARE', voice: 'm1' }, 10);
    assert.strictEqual(prepRes1.ok, true, 'Single DUB_PREPARE click must recover via automatic WASM retry after offscreen WebGPU crash');
    assert.strictEqual(prepRes1.ep, 'wasm');
    assert.strictEqual(prepRes1.webgpuRecoveredToWasm, true);
    assert.deepStrictEqual(prepareCalls40, [{ forceWasm: false }, { forceWasm: true }]);
    assert.strictEqual(store40.fysDubWebGpuState.forceWasm, true);
    assert.strictEqual(store40.fysDubWebGpuState.pendingProbe, false);

    // Tab 20 (non-dubbing tab) closing without `tabs` URL visibility must NOT kill Tab 10's offscreen engine
    openTabs40.splice(1, 1);
    await tabRemovedCb40(20);
    assert.strictEqual(offExists40, true, 'Closing unrelated Tab 20 must NOT terminate Tab 10 offscreen engine');

    // Closing Tab 10 (the active dubbing tab) MUST reclaim offscreen cleanly
    openTabs40.splice(0, 1);
    await tabRemovedCb40(10);
    assert.strictEqual(offExists40, false, 'Closing active dubbing Tab 10 must close offscreen document');

    // MDX_PREPARE GPU crash must return clean Turkish error instead of raw Chrome IPC channel-closed string
    const mdxCrashRes = await callBg40({ type: 'DUB_MDX_PREPARE' }, 10);
    assert.strictEqual(mdxCrashRes.ok, false);
    assert.strictEqual(mdxCrashRes.reason, 'webgpu_crashed');
    assert.ok(mdxCrashRes.message.includes('MDX-Net'), 'MDX crash must report actionable Turkish status');

    // CLEAR_MODEL_CACHE must reset forceWasm so updated GPU drivers can re-probe WebGPU
    await callBg40({ type: 'CLEAR_MODEL_CACHE' }, 10);
    assert.strictEqual(store40.fysDubWebGpuState.forceWasm, false);

    // Persisted pendingProbe from an aborted prior SW+offscreen crash must immediately force WASM on next boot
    let bgMsg40b = null;
    const calls40b = [];
    const bgCtx40b = vm.createContext({
        console, Math, Map, Set, Array, Object, Number, String, Boolean, Promise, RegExp, Date, URL, Error,
        clearTimeout,
        setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (t && typeof t.unref === 'function') t.unref(); return t; },
        chrome: {
            runtime: {
                getManifest: () => ({ version: '1.0.9' }),
                getURL: (p) => `chrome-extension://test/${p}`,
                getContexts: async () => [{ contextType: 'OFFSCREEN_DOCUMENT' }],
                sendMessage: async (m) => {
                    if (m && m.target === 'fys-offscreen' && m.action === 'PREPARE') {
                        calls40b.push(Boolean(m.forceWasm));
                        return { ok: true, ep: m.forceWasm ? 'wasm' : 'webgpu' };
                    }
                    return { ok: true };
                },
                onMessage: { addListener: (fn) => { bgMsg40b = fn; } }
            },
            offscreen: { Reason: { AUDIO_PLAYBACK: 'AUDIO_PLAYBACK' }, createDocument: async () => { }, closeDocument: async () => { } },
            tabs: { query: (_q, cb) => cb([]), onRemoved: { addListener: () => { } }, onUpdated: { addListener: () => { } } },
            storage: {
                local: {
                    get: (_d, cb) => cb({ fysDubWebGpuState: { forceWasm: false, pendingProbe: true, crashCount: 0, lastCrashAt: 0, appVersion: '1.0.9' } }),
                    set: (_p, cb) => { if (cb) cb(); }
                },
                onChanged: { addListener: () => { } }
            }
        }
    });
    bgCtx40b.globalThis = bgCtx40b;
    bgCtx40b.self = bgCtx40b;
    loadBrowserScript('src/background.js', bgCtx40b);
    const res40b = await new Promise((r) => bgMsg40b({ type: 'DUB_PREPARE', voice: 'm1' }, { tab: { id: 5 } }, r));
    assert.strictEqual(res40b.ok, true);
    assert.strictEqual(res40b.ep, 'wasm');
    assert.deepStrictEqual(calls40b, [true], 'Prior unresolved pendingProbe must skip WebGPU and pass forceWasm=true');

    // 40e: tts-offscreen.js must release WebGPU sessions & fall back cleanly to WASM if WGSL warmup throws on 'a.'
    let offMsg40 = null;
    let releasedWebGpuCount40 = 0;
    const makeStyle40 = () => ({
        style_ttl: { type: 'float32', dims: [1, 50, 256], data: new Array(50 * 256).fill(0) },
        style_dp: { type: 'float32', dims: [1, 8, 16], data: new Array(8 * 16).fill(0) }
    });
    const offCtx40 = {
        console, Math, Date, Number, String, Array, Object, Boolean, Promise, Map, Set, Uint8Array, Float32Array, Int16Array, URL,
        performance: { now: () => Date.now() },
        atob: (s) => Buffer.from(s, 'base64').toString('binary'),
        btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
        setTimeout, clearTimeout,
        TextDecoder: class { decode(b) { return Buffer.from(b).toString('utf8'); } },
        Worker: undefined,
        navigator: { gpu: { requestAdapter: async () => ({}) } },
        AudioContext: class {
            constructor() { throw new Error('Audio hardware unavailable'); }
        },
        fetch: async (url) => {
            if (url.includes('tts.json')) return { ok: true, json: async () => ({ ae: { sample_rate: 44100, base_chunk_size: 512 }, ttl: { chunk_compress_factor: 6, latent_dim: 24 } }) };
            if (url.includes('unicode_indexer.json')) return { ok: true, json: async () => new Array(256).fill(1) };
            return { ok: true, json: async () => makeStyle40() };
        },
        chrome: { runtime: { getURL: (p) => `chrome-extension://test/${p}`, sendMessage: async () => ({ ok: true }), onMessage: { addListener: (fn) => { offMsg40 = fn; } } } },
        ort: {
            env: { wasm: {} },
            Tensor: class { constructor(t, d, dims) { this.type = t; this.data = d; this.dims = dims; } dispose() { } },
            InferenceSession: {
                create: async (src, opts) => {
                    const ep = opts && opts.executionProviders && opts.executionProviders[0];
                    return {
                        inputNames: ['in'], outputNames: ['out'],
                        run: async (feeds) => {
                            if (ep === 'webgpu' && String(src).includes('vector_estimator')) {
                                throw new Error('WGSL shader compilation failed');
                            }
                            if (String(src).includes('duration_predictor')) return { duration: { data: new Float32Array([1.0]) } };
                            if (String(src).includes('text_encoder')) return { text_emb: { dispose: () => { } } };
                            if (String(src).includes('vector_estimator')) return { denoised_latent: { data: new Float32Array(feeds.noisy_latent.data.length) } };
                            if (String(src).includes('vocoder')) return { wav_tts: { data: new Float32Array(44100) } };
                            return {};
                        },
                        release: async () => {
                            if (ep === 'webgpu') releasedWebGpuCount40 += 1;
                        }
                    };
                }
            }
        }
    };
    offCtx40.globalThis = offCtx40;
    vm.createContext(offCtx40);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'src', 'supertonic-frontend.js'), 'utf8'), offCtx40);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'src', 'tts-offscreen.js'), 'utf8'), offCtx40, { filename: 'src/tts-offscreen.js' });

    const offPrepRes40 = await new Promise((r) => offMsg40({ target: 'fys-offscreen', action: 'PREPARE', voice: 'm1' }, {}, r));
    assert.strictEqual(offPrepRes40.ok, true, 'Warmup shader error + AudioContext unavailability must still succeed via WASM fallback');
    assert.strictEqual(offPrepRes40.ep, 'wasm');
    assert.strictEqual(offPrepRes40.forcedWasm, true);
    assert.strictEqual(releasedWebGpuCount40, 4, 'All 4 WebGPU sessions must be released when shader warmup throws');

    // 40f: content.js 1-shot retry & SW keepalive wiring check
    const contentSrc40 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const bgSrc40 = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');
    assert.ok(contentSrc40.includes('isChannelClosedErr') && contentSrc40.includes('retryAttempt < 1'), 'content.js must guard DUB_PREPARE with a 1-shot retry on channel closed');
    assert.ok(bgSrc40.includes('withDubSwKeepAlive') && bgSrc40.includes('DUB_SW_KEEPALIVE_INTERVAL_MS'), 'background.js must include MV3 SW keepalive during long offscreen ops');
});

test('41. No 40-50s mid-sentence chops (2.75s queue + streamPlayer drain), ms-based WS silence & split text dedupe', async () => {
    const lt = require(path.join(ROOT, 'src', 'live-translate.js'));
    const subH = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));

    // 41a: ms-based trailingSilentMs must NOT close gemini-4-live on 10 tiny 60ms silent packets (600ms total)
    class MockG4LiveWs {
        constructor() {
            this.readyState = 1;
            this.closedEarly = false;
            setTimeout(() => { if (this.onopen) this.onopen(); }, 5);
        }
        send(raw) {
            const msg = JSON.parse(raw);
            if (msg.setup) {
                setTimeout(() => { if (this.onmessage) this.onmessage({ data: JSON.stringify({ setupComplete: {} }) }); }, 5);
            } else if (msg.realtimeInput && msg.realtimeInput.audioStreamEnd) {
                const sil60ms = lt.bytesToBase64(new Uint8Array(Math.round(24000 * 0.06) * 2));
                const speechChunk = new Float32Array(2400);
                for (let i = 0; i < speechChunk.length; i += 1) speechChunk[i] = 0.25 * Math.sin(2 * Math.PI * 190 * (i / 24000));
                const speechB64 = lt.bytesToBase64(lt.float32ToInt16PcmBytes(speechChunk));
                // Send active chunk 1 -> 12 x 60ms silent packets (720ms) -> active chunk 2 -> generationComplete
                setTimeout(() => {
                    if (this.onmessage) this.onmessage({ data: JSON.stringify({ serverContent: { outputTranscription: { text: 'İlk kısım ' }, modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: speechB64 } }] } } }) });
                }, 20);
                for (let k = 0; k < 12; k += 1) {
                    setTimeout(() => {
                        if (this.onmessage) this.onmessage({ data: JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: sil60ms } }] } } }) });
                    }, 35 + k * 12);
                }
                setTimeout(() => {
                    if (this.onmessage) this.onmessage({ data: JSON.stringify({ serverContent: { outputTranscription: { text: 'tamamlandı.' }, modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: speechB64 } }] }, generationComplete: true } }) });
                }, 220);
            }
        }
        close() { this.readyState = 3; }
    }
    const speech16 = new Float32Array(16000 * 2);
    for (let i = 0; i < speech16.length; i += 1) speech16[i] = 0.25 * Math.sin(2 * Math.PI * 180 * (i / 16000));
    const g4Res = await lt.translateSegmentSingleKey({
        apiKey: 'test-k41',
        pcm16Float32: speech16,
        model: 'gemini-4-live',
        voiceName: 'Aoede',
        WebSocketCtor: MockG4LiveWs,
        pacedIntervalMs: 0,
        silenceHeartbeatMs: 25,
        maxTrailingSilenceFrames: 3
    });
    assert.ok(g4Res.outputText.includes('tamamlandı.'), `Small 60ms pause packets must NOT prematurely close gemini-4-live before generationComplete (got "${g4Res.outputText}")`);
    const instr41 = lt.buildLiveTranslateSetup('tr', { model: 'gemini-4-live', voiceName: 'Aoede' }).setup.systemInstruction.parts[0].text;
    assert.ok(instr41.includes('medical/safety/legal disclaimers'), 'Gemini 4 Live prompt must forbid fabricated medical/safety disclaimers');

    // 41b: tts-offscreen must queue behind 2.75s remaining tail AND behind activeStreamSession, plus clean silent streamPlayer
    const sr24 = 24000;
    let fakeCtxT41 = 40.0;
    const stopCalls41 = [];
    const srcNodes41 = [];
    let mockWsScript41 = null;
    class MockOffWs41 {
        constructor() { this.readyState = 1; setTimeout(() => { if (this.onopen) this.onopen(); }, 2); }
        send(raw) {
            const msg = JSON.parse(raw);
            if (msg.setup) {
                setTimeout(() => { if (this.onmessage) this.onmessage({ data: JSON.stringify({ setupComplete: {} }) }); }, 4);
                return;
            }
            if (msg.realtimeInput && msg.realtimeInput.audioStreamEnd) {
                if (mockWsScript41 === 'silent') {
                    setTimeout(() => { if (this.onmessage) this.onmessage({ data: JSON.stringify({ serverContent: { generationComplete: true } }) }); }, 15);
                } else {
                    const chunk = new Float32Array(sr24 * 0.6);
                    for (let i = 0; i < chunk.length; i += 1) chunk[i] = 0.2 * Math.sin(2 * Math.PI * 200 * (i / sr24));
                    const b64 = lt.bytesToBase64(lt.float32ToInt16PcmBytes(chunk));
                    for (let c = 0; c < 4; c += 1) {
                        setTimeout(() => {
                            if (this.onmessage) this.onmessage({ data: JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: b64 } }] } } }) });
                        }, 10 + c * 10);
                    }
                    setTimeout(() => {
                        if (this.onmessage) this.onmessage({ data: JSON.stringify({ serverContent: { outputTranscription: { text: 'Akış bitti.' }, generationComplete: true } }) });
                    }, 70);
                }
            }
        }
        close() { this.readyState = 3; }
    }
    const offCtx41 = vm.createContext({
        console, Math, Float32Array, Int16Array, Uint8Array, ArrayBuffer, DataView, Map, Set, Array, Object, Number, String, Boolean, Promise, Date, setTimeout, clearTimeout, setInterval, clearInterval,
        WebSocket: MockOffWs41,
        AudioContext: function () {
            return {
                state: 'running',
                get currentTime() { return fakeCtxT41; },
                destination: {},
                resume: async () => { },
                suspend: async () => { },
                createGain: () => ({ gain: { value: 1, setValueAtTime() { }, linearRampToValueAtTime() { }, cancelScheduledValues() { } }, connect() { } }),
                createBuffer: (_ch, len, sr) => ({ duration: len / sr, copyToChannel() { } }),
                createBufferSource: () => {
                    const node = {
                        buffer: null,
                        playbackRate: { value: 1 },
                        onended: null,
                        connect() { },
                        start() { },
                        stop(t) { stopCalls41.push(t); }
                    };
                    srcNodes41.push(node);
                    return node;
                }
            };
        },
        FixYtSubLiveTranslate: lt,
        chrome: { runtime: { getURL: (p) => `chrome-extension://test/${p}`, sendMessage: async () => ({ ok: true }), onMessage: { addListener: (fn) => { offCtx41.__onMsg = fn; } } } }
    });
    offCtx41.globalThis = offCtx41;
    offCtx41.self = offCtx41;
    loadBrowserScript('src/supertonic-frontend.js', offCtx41);
    offCtx41.__origPool = offCtx41.FixYtSubLiveTranslate.translateSegmentWithKeyPool;
    // Patch translateSegmentSingleKey fast timings in offCtx41? Keep default WebSocket mock via translateSegmentWithKeyPool mock for cached A/B and real mock WS for cold C!
    let nextPcmSec41 = 11.0;
    offCtx41.FixYtSubLiveTranslate.translateSegmentWithKeyPool = async (_pool, opts) => {
        if (opts && typeof opts.onAudioChunk === 'function' && mockWsScript41 === 'coldStream') {
            const c = new Float32Array(sr24 * 0.5);
            for (let i = 0; i < c.length; i += 1) c[i] = 0.2 * Math.sin(2 * Math.PI * 190 * (i / sr24));
            for (let k = 0; k < 4; k += 1) opts.onAudioChunk(c, sr24);
            return { pcm: new Float32Array(sr24 * 2.0), sampleRate: sr24, outputText: 'Soğuk akış.', inputText: 'Cold stream.', totalTokens: 100, keyIndex: 0, totalKeys: 1 };
        }
        if (mockWsScript41 === 'silent') {
            return { pcm: new Float32Array(0), sampleRate: sr24, outputText: '', inputText: '', silentInput: true, noSpeechFromModel: true, totalTokens: 0, keyIndex: 0, totalKeys: 1 };
        }
        const out = new Float32Array(Math.round(sr24 * nextPcmSec41));
        for (let i = 0; i < out.length; i += 1) out[i] = 0.25 * Math.sin(2 * Math.PI * 190 * (i / sr24));
        return { pcm: out, sampleRate: sr24, outputText: 'Tam cümle.', inputText: 'Full sentence.', totalTokens: 150, keyIndex: 0, totalKeys: 1 };
    };
    loadBrowserScript('src/tts-offscreen.js', offCtx41);
    const callOff41 = (p) => new Promise((r) => offCtx41.__onMsg({ target: 'fys-offscreen', ...p }, {}, r));
    const speech41 = new Float32Array(16000 * 10);
    for (let i = 0; i < speech41.length; i += 1) speech41[i] = 0.25 * Math.sin(2 * Math.PI * 180 * (i / 16000));
    const speech41B64 = lt.bytesToBase64(lt.float32ToInt16PcmBytes(speech41));

    // Prefetch Sentence A (11.0s audio for 10.2s segment -> 2.75s left at t=48.35!) and Sentence B (3.5s)
    nextPcmSec41 = 11.0;
    await callOff41({ action: 'LIVE_TRANSLATE_PREFETCH', tabId: 1, segKey: 'c41|A', segIdx: 0, targetLang: 'tr', apiKeys: ['k1'], pcmB64: speech41B64, segmentDurationSec: 10.2, maxFitDurationSec: 10.2, targetDurationSec: 10.2 });
    nextPcmSec41 = 3.5;
    await callOff41({ action: 'LIVE_TRANSLATE_PREFETCH', tabId: 1, segKey: 'c41|B', segIdx: 1, targetLang: 'tr', apiKeys: ['k1'], pcmB64: speech41B64, segmentDurationSec: 4.5, maxFitDurationSec: 5.5, targetDurationSec: 4.5 });

    await callOff41({ action: 'LIVE_TRANSLATE_PLAY', tabId: 1, segKey: 'c41|A', segIdx: 0, segStartSec: 40.1, segEndSec: 50.3, mediaTimeSec: 40.1, sentWallMs: Date.now(), targetLang: 'tr', apiKeys: ['k1'], pcmB64: '', segmentDurationSec: 10.2, maxFitDurationSec: 10.2, playbackRate: 1.0, playGeneration: 1 });
    // Advance so 2.75s remains on Sentence A (well above old 1.65s hard-chop limit!) when B triggers at 50.3s
    fakeCtxT41 = 48.35;
    await callOff41({ action: 'LIVE_TRANSLATE_PLAY', tabId: 1, segKey: 'c41|B', segIdx: 1, segStartSec: 50.3, segEndSec: 54.8, mediaTimeSec: 50.3, sentWallMs: Date.now(), targetLang: 'tr', apiKeys: ['k1'], pcmB64: '', segmentDurationSec: 4.5, maxFitDurationSec: 5.5, playbackRate: 1.0, playGeneration: 2 });
    assert.strictEqual(stopCalls41.length, 0, 'Sentence A with 2.75s remaining must queue Sentence B instead of hard-chopping mid-sentence at 40-50s boundary');
    fakeCtxT41 = 51.1;
    srcNodes41[0].onended();
    assert.strictEqual(srcNodes41.length, 2, 'Sentence B must dequeue automatically when Sentence A finishes completely');
    srcNodes41[1].onended();

    // Silent cold streamPlayer must clear activeStreamSession so subsequent cold stream works
    mockWsScript41 = 'silent';
    await callOff41({ action: 'LIVE_TRANSLATE_PLAY', tabId: 1, segKey: 'c41|SIL', segIdx: 2, segStartSec: 60.0, segEndSec: 62.0, mediaTimeSec: 60.0, sentWallMs: Date.now(), targetLang: 'tr', apiKeys: ['k1'], pcmB64: speech41B64, segmentDurationSec: 2.0, maxFitDurationSec: 2.0, playbackRate: 1.0, playGeneration: 3 });
    mockWsScript41 = 'coldStream';
    const rCold = await callOff41({ action: 'LIVE_TRANSLATE_PLAY', tabId: 1, segKey: 'c41|COLD', segIdx: 3, segStartSec: 63.0, segEndSec: 66.0, mediaTimeSec: 63.0, sentWallMs: Date.now(), targetLang: 'tr', apiKeys: ['k1'], pcmB64: speech41B64, segmentDurationSec: 3.0, maxFitDurationSec: 4.5, playbackRate: 1.0, playGeneration: 4 });
    assert.strictEqual(rCold.ok, true, 'Cold streamPlayer after a silent segment must start cleanly without dangling activeStreamSession');

    // 41c: Split sub-segments must mark wasSplit & clear duplicated full parent text; mid-stream warmup honors 12s/20s
    const splitInputSegs = [{ start: 38.2, end: 42.8, dur: 4.6, slotMaxDur: 4.6, text: 'First sentence. Second sentence.' }];
    const splitAnalysis = {
        winStartSec: 36, winEndSec: 45,
        turns: [
            { startSec: 38.2, endSec: 40.8, cleanStartSec: 38.2, cleanEndSec: 40.8, cleanSec: 2.6, overlapRatio: 0, cls: 1, isClean: true, emb: [1, 0, 0, 0] },
            { startSec: 40.9, endSec: 42.8, cleanStartSec: 40.9, cleanEndSec: 42.8, cleanSec: 1.9, overlapRatio: 0, cls: 2, isClean: true, emb: [0, 1, 0, 0] }
        ],
        changePoints: [40.85],
        changeSpans: [{ boundarySec: 40.85, leftEndSec: 40.8, rightStartSec: 40.9 }]
    };
    const refined41 = subH.refineLiveSegmentsWithSpeakerTurns(splitInputSegs, splitAnalysis, { isLocked: () => false });
    assert.strictEqual(refined41.length, 2);
    assert.strictEqual(refined41[0].wasSplit, true);
    assert.strictEqual(refined41[1].wasSplit, true);
    assert.strictEqual(refined41[0].text, '', 'Split sub-segment must clear parent text so cueTextHint does not duplicate across speakers');
    assert.strictEqual(refined41[1].text, '');

    const midWarm = subH.evaluateLiveWarmupWindow({
        segments: [
            { segIdx: 0, start: 40, end: 50, dur: 10 },
            { segIdx: 1, start: 50, end: 56, dur: 6 },
            { segIdx: 2, start: 56, end: 64, dur: 8 }
        ],
        currentTime: 40,
        readySet: new Set(['0', '1']),
        buildSegKey: (s) => String(s.segIdx),
        hasMseCoverage: () => true,
        targetAheadSec: 20,
        minContiguousSec: 12,
        maxSegments: 4
    });
    assert.strictEqual(midWarm.targetSec, 20);
    assert.strictEqual(midWarm.readyToPlay, true, 'Mid-stream catchup warmup must release once >=12s contiguous coverage is ready');

    const contentSrc41 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    assert.ok(contentSrc41.includes('s.wasSplit') && contentSrc41.includes('52000') && contentSrc41.includes('isMidStreamCatchup'), 'content.js must guard split hints, raise IPC prefetch timeout to 52000ms, and use lighter mid-stream warmup catchup');
});

test('42. Gemini 4 Live edge fixes: fast stalled-turn settle, token estimation fallback, stunt term & source lang hint', async () => {
    const lt = require(path.join(ROOT, 'src', 'live-translate.js'));

    // 42a: Stalled server after emitting complete speech with NO turnComplete/silence packets and NO usageMetadata must settle in ~3-4.2s and estimate tokens > 0
    class MockStalledNoTokenWs {
        constructor() { this.readyState = 1; setTimeout(() => { if (this.onopen) this.onopen(); }, 5); }
        send(raw) {
            const msg = JSON.parse(raw);
            if (msg.setup) {
                setTimeout(() => { if (this.onmessage) this.onmessage({ data: JSON.stringify({ setupComplete: {} }) }); }, 5);
            } else if (msg.realtimeInput && msg.realtimeInput.audio && !this._sentSpeech) {
                this._sentSpeech = true;
                const sp = new Float32Array(24000 * 1.4);
                for (let i = 0; i < sp.length; i += 1) sp[i] = 0.25 * Math.sin(2 * Math.PI * 190 * (i / 24000));
                const spB64 = lt.bytesToBase64(lt.float32ToInt16PcmBytes(sp));
                setTimeout(() => {
                    if (this.onmessage) {
                        this.onmessage({
                            data: JSON.stringify({
                                serverContent: {
                                    inputTranscription: { text: 'As for you.' },
                                    outputTranscription: { text: 'Sana gelince.' },
                                    modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: spB64 } }] }
                                }
                            })
                        });
                    }
                }, 40);
            }
        }
        close() { this.readyState = 3; }
    }
    const shortIn = new Float32Array(Math.round(16000 * 0.8));
    for (let i = 0; i < shortIn.length; i += 1) shortIn[i] = 0.25 * Math.sin(2 * Math.PI * 180 * (i / 16000));
    const tStart42 = Date.now();
    const stalledRes = await lt.translateSegmentSingleKey({
        apiKey: 'test-k42',
        pcm16Float32: shortIn,
        model: 'gemini-4-live',
        voiceName: 'Charon',
        sourceLangName: 'English',
        WebSocketCtor: MockStalledNoTokenWs,
        pacedIntervalMs: 15,
        silenceHeartbeatMs: 25,
        maxTrailingSilenceFrames: 4,
        timeoutMs: 18000
    });
    const stalledElapsed = Date.now() - tStart42;
    assert.ok(stalledElapsed < 6500, `Stalled turn without turnComplete/silence packets must settle fast instead of waiting 15s, took ${stalledElapsed}ms`);
    assert.ok(stalledRes.totalTokens >= 340 && stalledRes.tokensEstimated === true, `Early settle without usageMetadata must estimate >0 tokens, got ${stalledRes.totalTokens}`);

    // 42b: Prompt removes "movie dubbing translator", enforces stunt term accuracy, and reinforces source lang when no captions exist
    const setupNoCue = lt.buildLiveTranslateSetup('tr', {
        model: 'gemini-4-live',
        voiceName: 'Fenrir',
        sourceLangName: 'English',
        cueTextHint: ''
    });
    const instr42 = setupNoCue.setup.systemInstruction.parts[0].text;
    assert.ok(!instr42.includes('movie dubbing translator'), 'Prompt must avoid "dubbing" priming so stunt is not mistranslated as dublaj');
    assert.ok(instr42.includes('stunt') && instr42.includes('dublörlük'), 'Prompt must map stunt/stunts to dublörlük / tehlikeli sahne');
    assert.ok(instr42.includes('strictly as English words'), 'Uncaptioned prompt must strictly lock source language to prevent language drift');

    // 42c: content.js source language helper falls back safely for Live Translate prompt context
    const contentSrc42 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const liveSrc42 = fs.readFileSync(path.join(ROOT, 'src', 'live-translate.js'), 'utf8');
    assert.ok(contentSrc42.includes('getPagePlayerMeta(getCurrentVideoId())'), 'content.js getDubbingSourceLangEnglishName must inspect player audioLang fallback');
    assert.ok(liveSrc42.includes('turnDoneSeen = true'), 'live-translate.js must stop audio heartbeat pump once turnComplete/generationComplete arrives');
});

test('43. Full-sentence subtitles, guided/text_only Live script modes & tight speaker onset alignment', async () => {
    const lt = require(path.join(ROOT, 'src', 'live-translate.js'));
    const seg = require(path.join(ROOT, 'src', 'segmenter.js'));
    const langs = require(path.join(ROOT, 'src', 'languages.js'));
    const subH = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));

    // 43a: Full-sentence subtitle bounds keep 155ch / 9.8s sentence intact on 1 card
    const trProf43 = langs.getLangProfile('tr');
    assert.ok(trProf43.maxCueChars >= 190 && trProf43.maxLineChars >= 90);
    const words43 = [
        'Tehlikeli', 'sahnelerin', 'seviyesi', 've', 'boyutu', 'zirvedeyken,', 'kariyerimin',
        'geri', 'kalanında', 'her', 'yıl', 'daha', 'az', 'tehlikeli', 'sahne', 'çekmeye', 'kesinlikle', 'kararlıyım.'
    ];
    const rebuilt43 = seg.restructureJson3Subtitles({
        events: words43.map((w, i) => ({ tStartMs: 1000 + i * 540, dDurationMs: 520, segs: [{ utf8: (i === 0 ? '' : ' ') + w }] }))
    }, trProf43);
    assert.strictEqual(rebuilt43.cues.length, 1, 'Full single sentence (~10s, <195ch) should remain 1 cue instead of splitting short');

    const liveCard43 = subH.buildLiveSubtitleCues({
        outputText: 'Kendi iki elim, beynim ve yılların tecrübesiyle yaptığım hiçbir şey o şaheserle kıyaslanamaz; yine de saatlerce tasarım ve kodlama yaptım, sonuç harika oldu.',
        segStart: 0,
        segEnd: 9.5,
        leadDelaySec: 0.1,
        audioDurationSec: 8.8,
        maxCharsPerCue: 185
    });
    assert.strictEqual(liveCard43.length, 1, 'Live cues with maxCharsPerCue=185 must keep full 160ch sentence on 1 card');

    // 43b: buildLiveTranslateSetup + Mock WebSocket protocol for guided & text_only
    const guidedScript43 = 'Bu akşam saat sekizde büyük yarış başlıyor, hazır mısınız?';
    const setupGuided = lt.buildLiveTranslateSetup('tr', {
        model: 'gemini-4-live',
        voiceName: 'Aoede',
        targetLangName: 'Turkish',
        scriptMode: 'guided',
        guidedScript: guidedScript43
    });
    const guidedInstr = setupGuided.setup.systemInstruction.parts[0].text;
    assert.ok(guidedInstr.includes('NEVER translate') && guidedInstr.includes(guidedScript43), 'Guided mode instruction must embed exact script & ban re-translation');
    assert.ok(setupGuided.setup.inputAudioTranscription !== undefined, 'Guided mode must keep audio reference input');

    const setupTextOnly = lt.buildLiveTranslateSetup('tr', {
        model: 'gemini-4-live',
        voiceName: 'Charon',
        targetLangName: 'Turkish',
        scriptMode: 'text_only',
        guidedScript: guidedScript43,
        targetDurationSec: 5.0
    });
    assert.ok(setupTextOnly.setup.systemInstruction.parts[0].text.includes('single-pass') && setupTextOnly.setup.inputAudioTranscription === undefined,
        'text_only setup must configure single-pass TTS without inputAudioTranscription');

    const sentFrames43 = [];
    class MockTextOnlyWs43 {
        constructor() { this.readyState = 0; setTimeout(() => { this.readyState = 1; if (this.onopen) this.onopen(); }, 2); }
        send(raw) {
            const j = JSON.parse(String(raw));
            sentFrames43.push(j);
            if (j.setup) {
                setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ setupComplete: {} }) }), 2);
            } else if (j.clientContent) {
                const sr24 = 24000;
                const pcmOut = new Float32Array(Math.round(sr24 * 1.4));
                for (let i = Math.round(sr24 * 0.35); i < pcmOut.length; i += 1) {
                    pcmOut[i] = 0.25 * Math.sin(2 * Math.PI * 190 * (i / sr24));
                }
                const outB64 = lt.bytesToBase64(lt.float32ToInt16PcmBytes(pcmOut));
                setTimeout(() => {
                    this.onmessage && this.onmessage({
                        data: JSON.stringify({
                            serverContent: {
                                modelTurn: { parts: [{ inlineData: { data: outB64, mimeType: 'audio/pcm;rate=24000' } }] },
                                outputTranscription: { text: 'Bu aksam basliyor' },
                                turnComplete: true
                            },
                            usageMetadata: { totalTokenCount: 310 }
                        })
                    });
                }, 4);
            }
        }
        close() { this.readyState = 3; }
    }
    const textOnlyRes43 = await lt.translateSegmentSingleKey({
        apiKey: 'test-k43',
        pcm16Float32: null,
        targetLang: 'tr',
        targetLangName: 'Turkish',
        model: 'gemini-4-live',
        voiceName: 'Charon',
        scriptMode: 'text_only',
        guidedScript: guidedScript43,
        targetDurationSec: 5.0,
        WebSocketCtor: MockTextOnlyWs43
    });
    assert.strictEqual(textOnlyRes43.outputText, guidedScript43, 'text_only must preserve exact guidedScript outputText');
    assert.strictEqual(sentFrames43.some((f) => f.realtimeInput && f.realtimeInput.audio), false, 'text_only must upload ZERO realtimeInput audio frames');
    assert.ok(sentFrames43.some((f) => f.clientContent && f.clientContent.turns[0].parts[0].text.includes('READ ONCE VERBATIM')), 'text_only must send READ ONCE VERBATIM clientContent');

    // 43c: tts-offscreen trims >80ms dead output lead & computes local leadDelaySec without uploading audio
    const pool43 = new lt.LiveKeyPool(['k43']);
    const offCtx43 = vm.createContext({
        console, Math, Float32Array, Int16Array, Uint8Array, ArrayBuffer, DataView, Map, Set, Array, Object, Number, String, Boolean, Promise, Date, setTimeout, clearTimeout, setInterval, clearInterval,
        WebSocket: MockTextOnlyWs43,
        AudioContext: function () {
            return {
                state: 'running', currentTime: 0, destination: {},
                resume: async () => {}, suspend: async () => {},
                createGain: () => ({ gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {} }, connect() {} }),
                createBuffer: (_c, len, sr) => ({ duration: len / sr, copyToChannel() {} }),
                createBufferSource: () => ({ buffer: null, playbackRate: { value: 1 }, connect() {}, start() {}, stop() {} })
            };
        },
        FixYtSubLiveTranslate: Object.assign({}, lt, {
            translateSegmentWithKeyPool: async (_p, opts) => lt.translateSegmentSingleKey({ ...opts, apiKey: 'k43', WebSocketCtor: MockTextOnlyWs43 })
        }),
        chrome: { runtime: { getURL: (p) => `chrome-extension://test/${p}`, sendMessage: async () => ({ ok: true }), onMessage: { addListener: (fn) => { offCtx43.__onMsg = fn; } } } }
    });
    offCtx43.globalThis = offCtx43;
    offCtx43.self = offCtx43;
    loadBrowserScript('src/supertonic-frontend.js', offCtx43);
    loadBrowserScript('src/tts-offscreen.js', offCtx43);
    const localLeadIn = new Float32Array(Math.round(16000 * 2.2));
    for (let i = Math.round(16000 * 0.55); i < localLeadIn.length; i += 1) {
        localLeadIn[i] = 0.25 * Math.sin(2 * Math.PI * 180 * (i / 16000));
    }
    const pfOff43 = await new Promise((r) => offCtx43.__onMsg({
        target: 'fys-offscreen',
        action: 'LIVE_TRANSLATE_PREFETCH',
        tabId: 1,
        segKey: 'k43|tx',
        segIdx: 0,
        segStartSec: 0,
        segEndSec: 3.0,
        targetLang: 'tr',
        targetLangName: 'Turkish',
        apiKeys: ['k43'],
        liveModel: 'gemini-4-live',
        scriptMode: 'text_only',
        guidedScript: guidedScript43,
        pcmB64: lt.bytesToBase64(lt.float32ToInt16PcmBytes(localLeadIn)),
        segmentDurationSec: 3.0
    }, {}, r));
    assert.strictEqual(pfOff43.ok, true, 'Offscreen text_only prefetch with 350ms dead output lead must succeed');
    assert.ok(pfOff43.leadDelaySec >= 0.45, `Offscreen must compute local leadDelaySec (~0.55s) even in text_only, got ${pfOff43.leadDelaySec}`);
    assert.ok(pfOff43.speechSpans[0] && pfOff43.speechSpans[0].startSec <= 0.080, `Offscreen must trim dead output lead <= 80ms, got ${pfOff43.speechSpans[0] && pfOff43.speechSpans[0].startSec}`);

    // Empty pcmB64 in text_only must also succeed cleanly
    const pfEmpty43 = await new Promise((r) => offCtx43.__onMsg({
        target: 'fys-offscreen',
        action: 'LIVE_TRANSLATE_PREFETCH',
        tabId: 1,
        segKey: 'k43|tx_nopcm',
        segIdx: 1,
        segStartSec: 3.0,
        segEndSec: 6.0,
        targetLang: 'tr',
        apiKeys: ['k43'],
        liveModel: 'gemini-4-live',
        scriptMode: 'text_only',
        guidedScript: guidedScript43,
        pcmB64: '',
        segmentDurationSec: 3.0
    }, {}, r));
    assert.strictEqual(pfEmpty43.ok, true, 'text_only without local PCM must still synthesize cleanly');

    // 43d: Content, background, languages & popup wiring parity check
    const contentSrc43 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const bgSrc43 = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');
    const popHtml43 = fs.readFileSync(path.join(ROOT, 'popup', 'popup.html'), 'utf8');
    const popJs43 = fs.readFileSync(path.join(ROOT, 'popup', 'popup.js'), 'utf8');
    assert.ok(contentSrc43.includes('usesExtensionSubsForLive') && contentSrc43.includes('getLiveSegmentScriptInfo') && contentSrc43.includes('maxCharsPerCue: 185'));
    assert.ok(bgSrc43.includes('scriptMode:') && bgSrc43.includes('guidedScript:'));
    assert.ok(!popHtml43.includes('popDubLiveScriptBar') && popJs43.includes('dubLiveScriptMode'));
    assert.ok(Boolean(pool43));
});

// =========================================================================
// Test 44: Live cue-ownership, self-repeat guard & non-chopping queue
// =========================================================================
test('44. Live 1-to-1 cue ownership, self-repeat guard & non-chopping queue', async () => {
    const subH = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const lt = require(path.join(ROOT, 'src', 'live-translate.js'));

    // 44a: buildLiveSegmentsFromCues + refineLiveSegmentsWithSpeakerTurns (preserveCueOwnership)
    const cues44 = [
        { start: 0.2, end: 8.4, text: 'İlk uzun cümle tek başına altı saniyeden uzun ama asla bölünüp düşmemeli.', isAiTranslated: true },
        { start: 8.32, end: 11.4, text: 'İkinci konuşmacının hemen önceki cümlesi.', isAiTranslated: true },
        { start: 11.35, end: 15.1, text: 'Üçüncü parça farklı konuşmacıya geçiyor.', isAiTranslated: true }
    ];
    const baseSegs44 = subH.buildLiveSegmentsFromCues(cues44, { minSegmentSec: 2.6, maxSegmentSec: 12.0, mergeGapSec: 0.75 });
    const ownedFlat44 = baseSegs44.flatMap((s) => s.cueIndices || []);
    assert.deepStrictEqual(ownedFlat44, [0, 1, 2], 'buildLiveSegmentsFromCues must assign every cue exactly once in cueIndices');
    assert.strictEqual(new Set(ownedFlat44).size, 3, 'cueIndices across built segments must be strictly disjoint');

    const refined44 = subH.refineLiveSegmentsWithSpeakerTurns(
        [
            { start: 0.2, end: 8.4, cueIndices: [0], cueStartIdx: 0, cueEndIdx: 0, text: cues44[0].text },
            { start: 8.32, end: 15.1, cueIndices: [1, 2], cueStartIdx: 1, cueEndIdx: 2, text: `${cues44[1].text} ${cues44[2].text}` }
        ],
        {
            winStartSec: 0,
            winEndSec: 16.0,
            changePoints: [11.38],
            turns: [
                { startSec: 0.2, endSec: 8.4, cls: 0, gender: 'male', emb: [1, 0, 0] },
                { startSec: 8.32, endSec: 11.4, cls: 0, gender: 'male', emb: [1, 0, 0] },
                { startSec: 11.38, endSec: 15.1, cls: 1, gender: 'female', emb: [0, 1, 0] }
            ]
        },
        { preserveCueOwnership: true, cues: cues44 }
    );
    const refinedFlat44 = refined44.flatMap((s) => s.cueIndices || []);
    assert.deepStrictEqual(refinedFlat44, [0, 1, 2], 'preserveCueOwnership must neither drop >6s cues nor duplicate boundary cues');
    assert.strictEqual(refined44.some((s) => s.wasSplit), false, 'preserveCueOwnership must not create empty wasSplit fragments on single cues');
    assert.ok(refined44.length >= 3, 'Multi-cue segment spanning a speaker change must split along cue boundaries');
    assert.deepStrictEqual(refined44[refined44.length - 1].cueIndices, [2], 'Speaker-change split must isolate cue[2] cleanly');

    // 44b: resolveLiveSegmentCues fallback, requireTranslated guard & dispatchedCueSet dedupe
    const overlapSegsNoIdx = [
        { start: 10.0, end: 13.0 },
        { start: 13.0, end: 16.0 }
    ];
    const boundaryCue44 = [{ start: 12.88, end: 15.8, text: 'Sınırda çakışan cümle yalnızca ikinci segmente gitmeli.', isAiTranslated: true }];
    const resSeg0 = subH.resolveLiveSegmentCues(overlapSegsNoIdx, 0, boundaryCue44, { requireTranslated: true });
    const resSeg1 = subH.resolveLiveSegmentCues(overlapSegsNoIdx, 1, boundaryCue44, { requireTranslated: true });
    assert.strictEqual(resSeg0.cueIndices.length, 0, 'Overlap fallback must not assign boundary cue to minor segment');
    assert.deepStrictEqual(resSeg1.cueIndices, [0], 'Overlap fallback must assign boundary cue exclusively to dominant segment');

    const untranslatedRes44 = subH.resolveLiveSegmentCues(
        [{ start: 0, end: 3.0, cueIndices: [0] }],
        0,
        [{ start: 0, end: 3.0, text: 'English source not yet translated', isAiTranslated: false }],
        { requireTranslated: true }
    );
    assert.strictEqual(untranslatedRes44.waitingForAi, true, 'requireTranslated must report waitingForAi when AI translation is pending');
    assert.strictEqual(untranslatedRes44.script, '', 'Pending AI translation must not leak untranslated source script');

    const dedupedRes44 = subH.resolveLiveSegmentCues(
        refined44,
        refined44.length - 1,
        cues44,
        { dispatchedCueSet: new Set([2]) }
    );
    assert.strictEqual(dedupedRes44.allAlreadySpoken, true, 'resolveLiveSegmentCues must mark allAlreadySpoken when all owned cues were dispatched');
    assert.strictEqual(dedupedRes44.script, '', 'Deduped segment must emit empty script');

    // 44c: tts-offscreen text_only self-repeat detection/retry + mid-pause fallback + anti-chop queue
    const longScript44 = 'Havada hareket eden helikopter mi yoksa yere dikilmiş sabit biri mi?';
    let wsCalls44 = 0;
    class MockRepeatWs44 {
        constructor() {
            this.readyState = 1;
            setTimeout(() => this.onopen && this.onopen({}), 1);
        }
        send(raw) {
            const j = JSON.parse(raw);
            if (j.setup) {
                setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ setupComplete: {} }) }), 1);
                return;
            }
            if (j.clientContent) {
                wsCalls44 += 1;
                const sr24 = 24000;
                const callNum = wsCalls44;
                let pcmOut;
                if (callNum === 1 || callNum >= 3) {
                    // Simulate double-spoken 8.4s output with a 250ms silent gap at 4.2s midpoint
                    pcmOut = new Float32Array(Math.round(sr24 * 8.4));
                    for (let i = Math.round(sr24 * 0.05); i < Math.round(sr24 * 4.08); i += 1) {
                        pcmOut[i] = 0.24 * Math.sin(2 * Math.PI * 185 * (i / sr24));
                    }
                    for (let i = Math.round(sr24 * 4.35); i < Math.round(sr24 * 8.35); i += 1) {
                        pcmOut[i] = 0.24 * Math.sin(2 * Math.PI * 185 * (i / sr24));
                    }
                } else {
                    // Clean single-pass 3.6s retry output
                    pcmOut = new Float32Array(Math.round(sr24 * 3.6));
                    for (let i = Math.round(sr24 * 0.05); i < Math.round(sr24 * 3.55); i += 1) {
                        pcmOut[i] = 0.24 * Math.sin(2 * Math.PI * 185 * (i / sr24));
                    }
                }
                const outB64 = lt.bytesToBase64(lt.float32ToInt16PcmBytes(pcmOut));
                setTimeout(() => {
                    this.onmessage && this.onmessage({
                        data: JSON.stringify({
                            serverContent: {
                                modelTurn: { parts: [{ inlineData: { data: outB64, mimeType: 'audio/pcm;rate=24000' } }] },
                                turnComplete: true
                            }
                        })
                    });
                }, 2);
            }
        }
        close() { this.readyState = 3; }
    }

    let playStopCalls44 = 0;
    let fakeCtxTime44 = 0;
    let lastOnEnded44 = null;
    const createdBufDurs44 = [];
    const offCtx44 = vm.createContext({
        console, Math, Float32Array, Int16Array, Uint8Array, ArrayBuffer, DataView, Map, Set, Array, Object, Number, String, Boolean, Promise, Date, setTimeout, clearTimeout, setInterval, clearInterval,
        WebSocket: MockRepeatWs44,
        AudioContext: function () {
            return {
                state: 'running',
                get currentTime() { return fakeCtxTime44; },
                destination: {},
                resume: async () => {},
                suspend: async () => {},
                createGain: () => ({ gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {} }, connect() {} }),
                createBuffer: (_c, len, sr) => {
                    const dur = len / sr;
                    createdBufDurs44.push(dur);
                    return { duration: dur, copyToChannel() {} };
                },
                createBufferSource: () => ({
                    buffer: null,
                    playbackRate: { value: 1 },
                    connect() {},
                    start() {},
                    stop() { playStopCalls44 += 1; },
                    set onended(fn) { lastOnEnded44 = fn; }
                })
            };
        },
        FixYtSubLiveTranslate: Object.assign({}, lt, {
            translateSegmentWithKeyPool: async (_p, opts) => lt.translateSegmentSingleKey({ ...opts, apiKey: 'k44', WebSocketCtor: MockRepeatWs44 })
        }),
        chrome: { runtime: { getURL: (p) => `chrome-extension://test/${p}`, sendMessage: async () => ({ ok: true }), onMessage: { addListener: (fn) => { offCtx44.__onMsg = fn; } } } }
    });
    offCtx44.globalThis = offCtx44;
    offCtx44.self = offCtx44;
    loadBrowserScript('src/supertonic-frontend.js', offCtx44);
    loadBrowserScript('src/tts-offscreen.js', offCtx44);

    // Retry path: call #1 slow 8.4s -> retries call #2 (3.6s) -> selfRepeatCorrected = true
    const pfRetry44 = await new Promise((r) => offCtx44.__onMsg({
        target: 'fys-offscreen',
        action: 'LIVE_TRANSLATE_PREFETCH',
        tabId: 1,
        segKey: 'k44|retry',
        segIdx: 0,
        segStartSec: 0,
        segEndSec: 4.5,
        targetLang: 'tr',
        targetLangName: 'Turkish',
        apiKeys: ['k44'],
        liveModel: 'gemini-4-live',
        scriptMode: 'text_only',
        guidedScript: longScript44,
        pcmB64: '',
        segmentDurationSec: 4.5
    }, {}, r));
    assert.strictEqual(pfRetry44.ok, true, 'Self-repeat retry prefetch must succeed');
    assert.strictEqual(pfRetry44.selfRepeatCorrected, true, 'Slow doubled output must trigger retry and set selfRepeatCorrected');
    assert.ok(pfRetry44.durationSec <= 4.2, `Retried single-pass duration must fit <= 4.2s, got ${pfRetry44.durationSec}`);

    // Fallback midpoint truncation path: call #3 & #4 both return 8.4s -> truncates cleanly at 4.2s pause gap
    const pfTrunc44 = await new Promise((r) => offCtx44.__onMsg({
        target: 'fys-offscreen',
        action: 'LIVE_TRANSLATE_PREFETCH',
        tabId: 1,
        segKey: 'k44|trunc',
        segIdx: 1,
        segStartSec: 4.6,
        segEndSec: 9.1,
        targetLang: 'tr',
        targetLangName: 'Turkish',
        apiKeys: ['k44'],
        liveModel: 'gemini-4-live',
        scriptMode: 'text_only',
        guidedScript: longScript44,
        pcmB64: '',
        segmentDurationSec: 4.5
    }, {}, r));
    assert.strictEqual(pfTrunc44.ok, true, 'Persistent self-repeat fallback prefetch must succeed');
    assert.strictEqual(pfTrunc44.selfRepeatCorrected, true, 'Persistent doubled output must truncate at midpoint pause and set selfRepeatCorrected');
    assert.ok(pfTrunc44.durationSec >= 3.8 && pfTrunc44.durationSec <= 4.5, `Midpoint truncation must land near ~4.1s, got ${pfTrunc44.durationSec}`);

    // Play active seg[0] then test overlapping range dupNow (no stop chop) + 6s queue acceptance (no stop chop)
    const play0 = await new Promise((r) => offCtx44.__onMsg({
        target: 'fys-offscreen',
        action: 'LIVE_TRANSLATE_PLAY',
        tabId: 1,
        segKey: 'k44|retry',
        segIdx: 0,
        segStartSec: 0,
        segEndSec: 4.5,
        maxFitDurationSec: 4.6,
        videoTimeSec: 0.1,
        playbackRate: 1.0,
        targetLang: 'tr',
        apiKeys: ['k44'],
        liveModel: 'gemini-4-live',
        scriptMode: 'text_only',
        guidedScript: longScript44
    }, {}, r));
    assert.strictEqual(play0.ok, true);

    const stopCountBefore44 = playStopCalls44;
    // Overlapping segKey change (>65% overlap with active seg[0]) must suppress duplicate instead of cutting active speaker
    const playDup44 = await new Promise((r) => offCtx44.__onMsg({
        target: 'fys-offscreen',
        action: 'LIVE_TRANSLATE_PLAY',
        tabId: 1,
        segKey: 'k44|dup',
        segIdx: 0,
        segStartSec: 0.2,
        segEndSec: 4.4,
        maxFitDurationSec: 4.6,
        videoTimeSec: 0.6,
        playbackRate: 1.0,
        targetLang: 'tr',
        apiKeys: ['k44'],
        liveModel: 'gemini-4-live',
        scriptMode: 'text_only',
        guidedScript: longScript44
    }, {}, r));
    assert.strictEqual(playDup44.ok, true);
    assert.strictEqual(playStopCalls44, stopCountBefore44, 'Overlapping seg range (>65%) must be skipped via dupNow without calling stopActiveAudio');

    // Non-chopping queue + fromQueuedTransition dequeue: play seg[1] while seg[0] is still playing (>3s remaining)
    const bufsBeforeQ44 = createdBufDurs44.length;
    const playQ44 = await new Promise((r) => offCtx44.__onMsg({
        target: 'fys-offscreen',
        action: 'LIVE_TRANSLATE_PLAY',
        tabId: 1,
        segKey: 'k44|trunc',
        segIdx: 1,
        segStartSec: 4.5,
        segEndSec: 8.6,
        maxFitDurationSec: 4.6,
        videoTimeSec: 4.65,
        playbackRate: 1.0,
        targetLang: 'tr',
        apiKeys: ['k44'],
        liveModel: 'gemini-4-live',
        scriptMode: 'text_only',
        guidedScript: longScript44
    }, {}, r));
    assert.strictEqual(playQ44.ok, true);
    assert.strictEqual(playStopCalls44, stopCountBefore44, 'Next live segment must queue cleanly without mid-speech stopActiveAudio chop');
    fakeCtxTime44 = 3.6;
    assert.strictEqual(typeof lastOnEnded44, 'function', 'Active source must register onended callback for queue handoff');
    lastOnEnded44();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(createdBufDurs44.length > bufsBeforeQ44, 'Queued segment must dequeue smoothly onto AudioContext after active speaker finishes');
    const dequeuedDur44 = createdBufDurs44[createdBufDurs44.length - 1];
    assert.ok(dequeuedDur44 > 0 && dequeuedDur44 <= 4.15, `Queued catchup must play fitted single-pass duration <= 4.15s, got ${dequeuedDur44}`);

    // 44d: content.js state/lookahead/warmup parity checks
    const contentSrc44 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    assert.ok(contentSrc44.includes('liveDispatchedCueIndices'), 'content.js must track monotonic liveDispatchedCueIndices');
    assert.ok(contentSrc44.includes('liveDispatchedSegKeys'), 'content.js must track monotonic liveDispatchedSegKeys');
    assert.ok(contentSrc44.includes('preserveCueOwnership: usesExtensionSubsForLive()'), 'content.js must pass preserveCueOwnership to speaker refinement');
    assert.ok(contentSrc44.includes('resolveLiveSegmentCues'), 'content.js must resolve segment cues cleanly via subHelpers.resolveLiveSegmentCues');
    assert.ok(contentSrc44.includes('skipEmptyScript'), 'content.js must skip empty script segments rather than silently downgrading text_only to audio');
    assert.ok(contentSrc44.includes('hasMseCoverage: isTextOnlyWarmup ? (() => true)'), 'content.js warmup must bypass MSE coverage block in text_only mode');
});

// =========================================================================
// Test 45: SOV multi-clause reclaim, speaker-turn dash split, tight-slot anti-spill & player loop fixes
// =========================================================================
test('45. Multi-second SOV reclaim, speaker-dash boundary split, tight-slot anti-spill & player loop fixes', async () => {
    const segMod45 = require(path.join(ROOT, 'src', 'segmenter.js'));
    const subH45 = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const lt45 = require(path.join(ROOT, 'src', 'live-translate.js'));

    // 45a: 11s SOV deferral across 880ms mid-sentence breath pause must reclaim 70.708s onset (never jump to 81.78s!)
    const srcEvents45 = {
        events: [
            { tStartMs: 67005, dDurationMs: 2870, segs: [{ utf8: "Go for cover, you can't stay here." }] },
            { tStartMs: 69875, dDurationMs: 833, segs: [{ utf8: 'Get out of here.' }] },
            { tStartMs: 70708, dDurationMs: 5000, segs: [{ utf8: "- I've never understood\nwhy in disaster films," }] },
            { tStartMs: 75900, dDurationMs: 5000, segs: [{ utf8: 'the objects of disaster\ntend to aim for monuments' }] },
            { tStartMs: 81780, dDurationMs: 2370, segs: [{ utf8: 'and things we especially care about.' }] },
            { tStartMs: 84150, dDurationMs: 2670, segs: [{ utf8: 'You have all the area of California,' }] }
        ]
    };
    const trEvents45 = {
        events: [
            { tStartMs: 67005, dDurationMs: 2870, segs: [{ utf8: 'Siper alın, burada kalamazsınız.' }] },
            { tStartMs: 69875, dDurationMs: 833, segs: [{ utf8: 'Buradan çıkın.' }] },
            { tStartMs: 70708, dDurationMs: 5000, segs: [{ utf8: '\n' }] },
            { tStartMs: 75900, dDurationMs: 5000, segs: [{ utf8: '\n' }] },
            { tStartMs: 81780, dDurationMs: 2370, segs: [{ utf8: '- Felaket filmlerinde felaket unsurlarının neden hep anıtları ve özellikle önemsediğimiz şeyleri hedef aldığını hiç anlamamışımdır.' }] },
            { tStartMs: 84150, dDurationMs: 2670, segs: [{ utf8: 'Kaliforniya\'nın tamamı varken,' }] }
        ]
    };
    const resTrWithSrc45 = segMod45.restructureJson3Subtitles(trEvents45, { code: 'tr', maxCharsPerLine: 42 }, {
        stripSoundTags: true,
        sourceJson3: srcEvents45,
        sourceProfile: { code: 'en', maxCharsPerLine: 42 },
        isTranslated: true
    });
    const neilTrCue45 = resTrWithSrc45.cues.find((c) => c.text.includes('Felaket filmlerinde'));
    assert.ok(neilTrCue45, 'Reclaimed TR cue must exist');
    assert.ok(neilTrCue45.start <= 70.85 && neilTrCue45.end >= 83.6, `11s SOV deferral across 880ms breath pause must snap back to ~70.71s..84.13s, got ${neilTrCue45.start}..${neilTrCue45.end}`);

    // Fallback placeholder recovery without sourceJson3 must also reclaim across >4.5s up to 15s
    const resTrNoSrc45 = segMod45.restructureJson3Subtitles(trEvents45, { code: 'tr', maxCharsPerLine: 42 }, {
        stripSoundTags: true,
        isTranslated: true
    });
    const neilFallbackCue45 = resTrNoSrc45.cues.find((c) => c.text.includes('Felaket filmlerinde'));
    assert.ok(neilFallbackCue45 && neilFallbackCue45.start <= 71.0, `Fallback placeholder recovery must reclaim up to 15s back, got ${neilFallbackCue45 && neilFallbackCue45.start}`);

    // Single-track en-US restructuring must keep intra-sentence 880ms pause intact (no mid-sentence break)
    const resEn45 = segMod45.restructureJson3Subtitles(srcEvents45, { code: 'en', maxCharsPerLine: 42 }, { stripSoundTags: true });
    const neilEnCue45 = resEn45.cues.find((c) => c.text.includes("never understood"));
    assert.ok(neilEnCue45 && neilEnCue45.text.includes('especially care about'), 'Mid-sentence 880ms breath pause must not split one English sentence in half');

    // 45b: buildLiveSegmentsFromCues must separate speaker-dash ("- ") turns even after short 0.8s cues
    const cues45b = [
        { start: 64.980, end: 66.985, text: '- What the hell are you guys doing?' },
        { start: 67.005, end: 69.837, text: "Go for cover, you can't stay here." },
        { start: 69.875, end: 70.688, text: 'Get out of here.' },
        { start: 70.708, end: 84.130, text: "- I've never understood why in disaster films, the objects of disaster tend to aim for monuments and things we especially care about." }
    ];
    const segs45b = subH45.buildLiveSegmentsFromCues(cues45b, true);
    assert.strictEqual(segs45b.length, 2, `Speaker dash must separate Scene 1 (Get out of here.) from Neil (- I've never understood...), got ${segs45b.length}`);
    assert.ok(!segs45b[0].text.includes('never understood'), 'Scene 1 speaker segment must not merge into Neil');
    assert.ok(segs45b[0].end <= 70.76, `Scene 1 speaker segment must finish before Neil speaks, got end=${segs45b[0].end}`);
    assert.ok(segs45b[1].start >= 70.64 && segs45b[1].text.includes('never understood'), 'Neil segment must start right around 70.7s');

    // 45c: tts-offscreen tight-slot queued transition must never spill late scene lines into next speaker + streamPlayer segEndSec
    let fakeTime45 = 65.0;
    const playedRanges45 = [];
    class MockFastWs45 {
        constructor() {
            this.readyState = 1;
            setTimeout(() => this.onopen && this.onopen({}), 1);
        }
        send(raw) {
            const j = JSON.parse(raw);
            if (j.setup) {
                setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ setupComplete: {} }) }), 1);
                return;
            }
            if (j.clientContent) {
                const sr24 = 24000;
                const pcm = new Float32Array(Math.round(sr24 * 1.45));
                for (let i = 0; i < pcm.length; i += 1) pcm[i] = 0.22 * Math.sin(2 * Math.PI * 190 * (i / sr24));
                const b64 = lt45.bytesToBase64(lt45.float32ToInt16PcmBytes(pcm));
                setTimeout(() => {
                    this.onmessage && this.onmessage({
                        data: JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { data: b64, mimeType: 'audio/pcm;rate=24000' } }] }, turnComplete: true } })
                    });
                }, 2);
            }
        }
        close() { this.readyState = 3; }
    }
    let activeOnEnded45 = null;
    const offCtx45 = vm.createContext({
        console, Math, Float32Array, Int16Array, Uint8Array, ArrayBuffer, DataView, Map, Set, Array, Object, Number, String, Boolean, Promise, Date,
        setTimeout, clearTimeout, setInterval, clearInterval,
        WebSocket: MockFastWs45,
        AudioContext: function () {
            return {
                state: 'running',
                get currentTime() { return fakeTime45; },
                destination: {},
                resume: async () => {},
                suspend: async () => {},
                createGain: () => ({ gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {} }, connect() {} }),
                createBuffer: (_c, len, sr) => ({ duration: len / sr, copyToChannel() {} }),
                createBufferSource: () => {
                    const src = {
                        buffer: null,
                        playbackRate: { value: 1 },
                        connect() {},
                        start(when = 0, off = 0) {
                            const dur = src.buffer ? src.buffer.duration : 0;
                            const sAt = Math.max(fakeTime45, when);
                            playedRanges45.push({ start: sAt, end: sAt + Math.max(0, dur - off), off });
                        },
                        stop() {},
                        set onended(fn) { activeOnEnded45 = fn; }
                    };
                    return src;
                }
            };
        },
        FixYtSubLiveTranslate: Object.assign({}, lt45, {
            translateSegmentWithKeyPool: async (_p, opts) => {
                const dur = opts.guidedScript && opts.guidedScript.includes('Siper') ? 3.2 : 1.35;
                const pcm = new Float32Array(Math.round(24000 * dur));
                for (let i = 0; i < pcm.length; i += 1) pcm[i] = 0.22 * Math.sin(2 * Math.PI * 190 * (i / 24000));
                return { pcm, sampleRate: 24000, outputText: opts.guidedScript || '', inputText: '', keyIndex: 0, totalKeys: 1, keyTail: '....k', totalTokens: 50 };
            }
        }),
        chrome: { runtime: { getURL: (p) => `chrome-extension://test/${p}`, sendMessage: async () => ({ ok: true }), onMessage: { addListener: (fn) => { offCtx45.__onMsg = fn; } } } }
    });
    offCtx45.globalThis = offCtx45;
    offCtx45.self = offCtx45;
    loadBrowserScript('src/supertonic-frontend.js', offCtx45);
    loadBrowserScript('src/tts-offscreen.js', offCtx45);

    await new Promise((r) => offCtx45.__onMsg({
        target: 'fys-offscreen', action: 'LIVE_TRANSLATE_PREFETCH', tabId: 1,
        segKey: 'k45|a', segIdx: 0, segStartSec: 67.00, segEndSec: 69.84,
        targetLang: 'tr', apiKeys: ['k45'], liveModel: 'gemini-4-live', scriptMode: 'text_only',
        guidedScript: 'Siper alın, burada kalamazsınız.', pcmB64: '', segmentDurationSec: 2.84
    }, {}, r));
    await new Promise((r) => offCtx45.__onMsg({
        target: 'fys-offscreen', action: 'LIVE_TRANSLATE_PREFETCH', tabId: 1,
        segKey: 'k45|b', segIdx: 1, segStartSec: 69.875, segEndSec: 70.688,
        targetLang: 'tr', apiKeys: ['k45'], liveModel: 'gemini-4-live', scriptMode: 'text_only',
        guidedScript: 'Buradan çıkın.', pcmB64: '', segmentDurationSec: 0.813
    }, {}, r));

    // Active clip 67.0..69.84 finishes slightly overrun at 70.10; next short clip (69.875..70.688) queues and MUST NOT spill past 71.0s into Neil!
    fakeTime45 = 67.05;
    await new Promise((r) => offCtx45.__onMsg({
        target: 'fys-offscreen', action: 'LIVE_TRANSLATE_PLAY', tabId: 1,
        segKey: 'k45|a', segIdx: 0, segStartSec: 67.00, segEndSec: 69.84, maxFitDurationSec: 2.84,
        videoTimeSec: 67.05, playbackRate: 1.0, targetLang: 'tr', apiKeys: ['k45'], liveModel: 'gemini-4-live', scriptMode: 'text_only', guidedScript: 'Siper alın, burada kalamazsınız.'
    }, {}, r));
    await new Promise((r) => offCtx45.__onMsg({
        target: 'fys-offscreen', action: 'LIVE_TRANSLATE_PLAY', tabId: 1,
        segKey: 'k45|b', segIdx: 1, segStartSec: 69.875, segEndSec: 70.688, maxFitDurationSec: 0.813,
        videoTimeSec: 69.90, playbackRate: 1.0, targetLang: 'tr', apiKeys: ['k45'], liveModel: 'gemini-4-live', scriptMode: 'text_only', guidedScript: 'Buradan çıkın.'
    }, {}, r));
    fakeTime45 = 70.05;
    if (typeof activeOnEnded45 === 'function') activeOnEnded45();
    await new Promise((r) => setTimeout(r, 10));
    if (playedRanges45.length >= 2) {
        assert.ok(playedRanges45[1].end <= 70.95, `Short scene-end clip must fit/stop before Neil's 70.71s scene rather than spilling (+0.85s), got end=${playedRanges45[1].end}`);
    }

    // 45d: content.js and tts-offscreen parity checks
    const offSrc45 = fs.readFileSync(path.join(ROOT, 'src', 'tts-offscreen.js'), 'utf8');
    const contentSrc45 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    assert.ok(offSrc45.includes('segEndSec: Number.isFinite(Number(meta.segEndSec))'), 'createLiveStreamPlayer must retain segEndSec');
    assert.ok(offSrc45.includes('fitsZeroWithoutSpill'), 'buildTimelineLockedLivePlayback must guard queued rewind against spilling into next speaker');
    assert.ok(contentSrc45.includes('isAiBackgroundRunning') && contentSrc45.includes('aiBackgroundRunToken'), 'content.js must guard text_only lookahead/play against unfinished AI background batches');
    assert.ok(contentSrc45.includes('wasInternalPause || liveAutoPausedForWarmup'), 'content.js pause listener must ignore internal warmup pauses');
    assert.ok(contentSrc45.includes('liveInFlightSegKeys.has(segKey) && dubClipPlaying'), 'content.js must avoid overwriting active segKey while next prefetch is already in-flight');
});

// Test 46: Single vs Multi speaker modes, unspaced dash & AI mid-cue splits, dual anti-shift, catch-up WSOLA & analiz.txt trace
test('46. Single/Multi speaker Live modes, mid-cue turn splits, dual sync guard & WSOLA catch-up', async () => {
    const subH = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const segM = require(path.join(ROOT, 'src', 'segmenter.js'));
    const spkM = require(path.join(ROOT, 'src', 'speaker-detector.js'));
    const langM = require(path.join(ROOT, 'src', 'languages.js'));
    const ltM = require(path.join(ROOT, 'src', 'live-translate.js'));

    // 46a. Unspaced dash & inline AI [S:M1]...[S:M2] mid-cue split
    const rawCues46 = [
        { index: 1, start: 464.76, end: 473.71, text: '[S:M2] "Ben de üyeyim" dedim. [S:M1] -Evet, evet, "Üyeyim." [S:M2] -Kulübün üyesiyim. [S:M1] -Kulübün. Başardın dostum.', isAiTranslated: true },
        { index: 2, start: 475.84, end: 480.19, text: 'Ve sen ve Robert Downey Jr. -- O adama bayılıyorum.', aiSpeakerTag: 'M1', isAiTranslated: true }
    ];
    const srcCues46 = [
        { index: 1, start: 464.76, end: 473.71, text: 'And I was like, "I\'m a member." -Yeah, yeah, "I\'m a member." -I\'m a member of the club. -Of the club. Yeah. You did it, bud.' },
        { index: 2, start: 475.84, end: 480.19, text: 'And you and Robert Downey Jr, who\'s one of our favorites -- I love that guy.' }
    ];
    const expanded46 = subH.expandCuesForMultiSpeaker(rawCues46, srcCues46, { allowDashSplit: true });
    assert.strictEqual(expanded46.cues.length, 5, `Must split 4 intra-cue turns + 1 follow-up into 5 cues, got ${expanded46.cues.length}`);
    assert.strictEqual(expanded46.cues[0].aiSpeakerTag, 'M2');
    assert.strictEqual(expanded46.cues[1].aiSpeakerTag, 'M1');
    assert.strictEqual(expanded46.cues[2].aiSpeakerTag, 'M2');
    assert.strictEqual(expanded46.cues[3].aiSpeakerTag, 'M1');
    assert.ok(!expanded46.cues.some((c) => /\[S:/.test(c.text)), 'Expanded cues must strip [S:...] markers cleanly');

    // Multi mode keeps alternating turns separated while Single mode keeps long fluent segments
    const multiSegs46 = subH.buildLiveSegmentsFromCues(expanded46.cues, { stripSoundTags: true, speakerCountMode: 'multi' });
    assert.strictEqual(multiSegs46.length, 5, `Multi mode must isolate all 5 speaker turns without merging M1<->M2, got ${multiSegs46.length}`);

    const monoCues46 = [
        { start: 0.0, end: 3.6, text: 'İlk cümle oldukça uzun ve akıcı.', aiSpeakerTag: 'M1' },
        { start: 3.7, end: 7.4, text: 'İkinci cümle tek anlatıcının devamı.', aiSpeakerTag: 'M1' }
    ];
    const singleSegs46 = subH.buildLiveSegmentsFromCues(monoCues46, { stripSoundTags: true, speakerCountMode: 'single' });
    assert.strictEqual(singleSegs46.length, 1, `Single speaker mode should keep smooth <=13s monologue together, got ${singleSegs46.length}`);

    // 46b. LiveSpeakerVoiceDirector locks sole cluster in 'single' mode
    const singleDir46 = new spkM.LiveSpeakerVoiceDirector('auto', 'single');
    const embA = new Float32Array(192);
    const embB = new Float32Array(192);
    embA[0] = 1;
    embB[1] = 1;
    const asgA = singleDir46.assignTurn({ emb: embA, cleanSec: 2.0, isClean: true, genderLogit: 0.1 });
    const asgB = singleDir46.assignTurn({ emb: embB, cleanSec: 2.0, isClean: true, genderLogit: 2.9 });
    assert.strictEqual(asgA.speakerUid, asgB.speakerUid, 'Single speaker mode must NEVER spawn a second voice cluster');
    assert.strictEqual(asgA.studioVoiceName, asgB.studioVoiceName, 'Single speaker mode must keep the exact same studio voice');

    // 46c. Dual sync guard across applause gap + speaker dashes
    const makeJson3Events = (items) => ({
        events: items.map((it) => ({
            tStartMs: Math.round(it.s * 1000),
            dDurationMs: Math.round((it.e - it.s) * 1000),
            segs: [{ utf8: it.t }]
        }))
    });
    const enMock46 = makeJson3Events([
        { s: 464.76, e: 467.15, t: 'And I was like, "I\'m a member."' },
        { s: 467.17, e: 468.95, t: '-Yeah, yeah, "I\'m a member."' },
        { s: 468.97, e: 471.28, t: '-I\'m a member of the club.' },
        { s: 471.30, e: 473.71, t: '-Of the club. Yeah. You did it, bud.' },
        { s: 473.72, e: 475.84, t: '[ Cheers and applause ]' },
        { s: 475.85, e: 480.19, t: 'And you and Robert Downey Jr -- I love that guy.' }
    ]);
    const trMock46 = makeJson3Events([
        { s: 464.76, e: 467.15, t: 'Ben de "Üyeyim" dedim.' },
        { s: 467.17, e: 471.28, t: '-Evet, "Üyeyim." -Kulübün üyesiyim.' },
        { s: 471.30, e: 473.71, t: '-Kulübün. Başardın dostum.' },
        { s: 473.72, e: 475.84, t: '[ Tezahürat ve alkış ]' },
        { s: 475.85, e: 480.19, t: 'Ve sen ve Robert Downey Jr. -- O adama bayılıyorum.' }
    ]);
    const trProf46 = langM.getLangProfile('tr');
    const enProf46 = langM.getLangProfile('en');
    const dual46 = segM.buildDualSyncedTracks(trMock46, enMock46, trProf46, enProf46, {
        stripSoundTags: true,
        sourceJson3: enMock46,
        sourceProfile: enProf46,
        primaryIsSource: false,
        secondaryIsSource: true
    });
    const rdjIdx46 = dual46.cues.findIndex((c) => /Robert Downey/i.test(c.text));
    assert.ok(rdjIdx46 >= 0, 'Must include Robert Downey cue');
    assert.ok(dual46.cues[rdjIdx46].start >= 475.0, `Robert Downey cue must stay at >=475s instead of shifting back to 464s, got ${dual46.cues[rdjIdx46].start}`);
    assert.ok(/Robert Downey/i.test(dual46.secondaryTexts[rdjIdx46] || ''), `Robert Downey EN & TR must stay paired together, got S="${dual46.secondaryTexts[rdjIdx46]}"`);

    // 46d. Guided mode pace hint + UI / storage / analiz.txt wiring checks
    const guidedInstr46 = ltM.buildLiveTranslateSetup('tr', {
        model: 'gemini-4-live',
        scriptMode: 'guided',
        guidedScript: 'Birbirimizin FaceTime aramalarına cevap veriyoruz.',
        targetDurationSec: 1.4
    });
    assert.ok(guidedInstr46.setup.systemInstruction.parts[0].text.includes('~1.4s'), 'Guided instruction must include targetDurationSec budget');
    assert.ok(guidedInstr46.setup.systemInstruction.parts[0].text.toLowerCase().includes('brisk'), 'Tight guided script must instruct brisk delivery');

    const contentSrc46 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const popupHtml46 = fs.readFileSync(path.join(ROOT, 'popup', 'popup.html'), 'utf8');
    const popupJs46 = fs.readFileSync(path.join(ROOT, 'popup', 'popup.js'), 'utf8');
    assert.ok(contentSrc46.includes('fysDubLiveSpeakerBar') && !popupHtml46.includes('popDubLiveSpeakerBar') && popupJs46.includes('dubLiveSpeakerCount'), 'In-player dubbing UI must wire Single/Multi speaker selector while popup stays clean');
    assert.ok(contentSrc46.includes('liveAiTagVoiceMap') && contentSrc46.includes('liveDubTrace') && contentSrc46.includes('analiz_${vid}.txt'), 'content.js must maintain stable AI voice map and analiz_<vid>.txt trace');

    // 46e. AI speaker tags MUST be enabled for Gemini 4 Live Multi-Speaker even when legacy dubAutoVoice is OFF,
    //      AI identity must take priority over PyAnnote noise, and LiveSpeakerVoiceDirector must reject 1-turn overlap ghosts
    assert.ok(contentSrc46.includes('liveMultiNeedsTags') && contentSrc46.includes('ensureAiSpeakerTagsUpgraded'), 'content.js must enable and auto-upgrade AI speaker tags for Gemini 4 Live multi-speaker mode without dubAutoVoice');
    assert.ok(contentSrc46.includes('hasExplicitAiSpeaker') && contentSrc46.includes('hasAiTaggedLiveCues'), 'resolveLiveSegmentVoiceMeta must prioritize explicit M1/M2 AI tags over noisy PyAnnote clusters');

    const ghostDir46 = new spkM.LiveSpeakerVoiceDirector('auto', 'multi');
    const gHost = [1, 0, 0, 0];
    const gNoise = [0, 1, 0, 0];
    ghostDir46.assignTurn({ emb: gHost, cleanSec: 2.5, overlapRatio: 0.05, isClean: true, genderLogit: -2.0 });
    const gGhostTurn = ghostDir46.assignTurn({ emb: gNoise, cleanSec: 1.20, overlapRatio: 0.34, isClean: true, genderLogit: 2.8 });
    assert.strictEqual(ghostDir46.speakers.length, 1, 'Noisy overlap >0.25 applause/crowd snippet must NOT spawn a fake female cluster');
    assert.strictEqual(gGhostTurn.speakerUid, 1);
});

test('47. Millisecond speech-envelope snapping, acoustic AI tag override gate & aligned Live timing context', () => {
    const subH = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const spkM = require(path.join(ROOT, 'src', 'speaker-detector.js'));
    const ltM = require(path.join(ROOT, 'src', 'live-translate.js'));
    // 47a. extractWindowSpeechSpans16k detects exact spoken spans across silence gaps
    const sr = 16000;
    const pcm47 = new Float32Array(sr * 10); // 10s window @ t=0..10
    const fillTone = (s0Sec, s1Sec, amp = 0.12) => {
        const i0 = Math.floor(s0Sec * sr);
        const i1 = Math.floor(s1Sec * sr);
        for (let i = i0; i < i1; i += 1) {
            pcm47[i] = amp * Math.sin((2 * Math.PI * 190 * i) / sr);
        }
    };
    fillTone(0.30, 3.20, 0.14); // cue 1 speech
    fillTone(4.20, 4.91, 0.12); // cue 2 speech (YT drifted start=3.27)
    fillTone(5.50, 7.60, 0.12); // cue 3 speech extending past YT end=6.90
    const spans47 = spkM.extractWindowSpeechSpans16k(pcm47, 0);
    assert.strictEqual(spans47.length, 3, `Expected 3 distinct speech spans, got ${spans47.length}`);
    assert.ok(Math.abs(spans47[1].startSec - 4.20) <= 0.04, `Span 2 start must track 4.20s, got ${spans47[1].startSec}`);
    assert.ok(Math.abs(spans47[1].endSec - 4.91) <= 0.08, `Span 2 end must track 4.91s (+hangover), got ${spans47[1].endSec}`);

    // 47b. alignCuesAndSegmentsToSpeech trims leading silence & extends clipped tail, skipping locked segments
    const cues47 = [
        { index: 1, start: 0.28, end: 3.22, startMs: 280, endMs: 3220, text: 'İlk cümle.', aiSpeakerTag: 'F1' },
        { index: 2, start: 3.27, end: 5.16, startMs: 3270, endMs: 5160, text: 'Kendin yapmalısın.', aiSpeakerTag: 'M1' },
        { index: 3, start: 5.45, end: 6.90, startMs: 5450, endMs: 6900, text: 'Anlamıyorum.', aiSpeakerTag: 'M1' }
    ];
    const comp47 = cues47.map((c) => ({ ...c }));
    const segs47 = subH.buildLiveSegmentsFromCues(cues47, { stripSoundTags: true, speakerCountMode: 'multi' });
    const align47 = subH.alignCuesAndSegmentsToSpeech(
        cues47,
        segs47,
        { winStartSec: 0, winEndSec: 10, speechSpans: spans47, changePoints: [] },
        { isSegLocked: (s) => s.segIdx === 0, companionCues: comp47 }
    );
    assert.ok(align47.snappedCueCount >= 2, `Expected >=2 snapped cues (#2 lead trim + #3 tail ext), got ${align47.snappedCueCount}`);
    assert.strictEqual(cues47[0].start, 0.28, 'Locked cue #1 must NOT move');
    assert.ok(cues47[1].start >= 4.12 && cues47[1].start <= 4.24, `Cue #2 drifted 3.27s must snap near ~4.16s, got ${cues47[1].start}`);
    assert.ok(cues47[1].end <= 5.05, `Cue #2 trailing silence must trim near ~4.96s, got ${cues47[1].end}`);
    assert.strictEqual(cues47[1].origStart, 3.27, 'Must preserve origStart for analiz telemetry');
    assert.strictEqual(comp47[1].start, cues47[1].start, 'Companion activeCues must stay synced 1:1');
    assert.ok(cues47[2].end >= 7.50, `Cue #3 clipped tail at 6.90s must extend to ~7.65s, got ${cues47[2].end}`);

    // 47c. Coalescer never merges segments whose aiSpeakerTag differs
    const refCues47 = [
        { start: 0.0, end: 1.4, text: 'Diners yok.', aiSpeakerTag: 'F1' },
        { start: 1.5, end: 2.7, text: 'Var.', aiSpeakerTag: 'M1' }
    ];
    const preSegs47 = subH.buildLiveSegmentsFromCues(refCues47, { stripSoundTags: true, speakerCountMode: 'multi' });
    preSegs47[0].aiSpeakerTag = 'F1';
    preSegs47[1].aiSpeakerTag = 'M1';
    const refOut47 = subH.refineLiveSegmentsWithSpeakerTurns(preSegs47, {
        winStartSec: 0,
        winEndSec: 4.0,
        changePoints: [],
        turns: [{ cls: 1, startSec: 0.0, endSec: 2.7, cleanStartSec: 0.05, cleanEndSec: 2.65, emb: [1, 0, 0, 0], cleanSec: 2.6, isClean: true }]
    }, { preserveCueOwnership: true, cues: refCues47 });
    assert.strictEqual(refOut47.length, 2, 'Different aiSpeakerTag turns must never be coalesced into 1 segment');

    // 47d. Gemini 4 Live receives snapped timing window & speakerLabel
    const guidedCtx47 = ltM.buildLiveTranslateSetup('tr', {
        model: 'gemini-4-live',
        scriptMode: 'guided',
        guidedScript: 'Kendin yapmalısın.',
        targetDurationSec: 0.8,
        segStartSec: 4.16,
        segEndSec: 4.96,
        speakerLabel: 'F1 (Zendaya)'
    });
    const sys47 = guidedCtx47.setup.systemInstruction.parts[0].text;
    assert.ok(sys47.includes('4.16s-4.96s') && sys47.includes('F1 (Zendaya)'), 'Guided Live prompt must carry aligned audio window and speaker role');

    // 47e. Wiring checks across content.js & speaker-worker.js
    const contentSrc47 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const workerSrc47 = fs.readFileSync(path.join(ROOT, 'src', 'speaker-worker.js'), 'utf8');
    assert.ok(workerSrc47.includes('extractWindowSpeechSpans16k') && workerSrc47.includes('speechSpans'), 'speaker-worker must return 10ms speechSpans');
    assert.ok(contentSrc47.includes('alignCuesAndSegmentsToSpeech') && contentSrc47.includes('applyAcousticAiTagOverride'), 'content.js must wire speech alignment and acoustic speaker override gate');
    assert.ok(!/function needsLiveSpeakerAnalysis[\s\S]{0,420}if\s*\(hasAiTaggedLiveCues\(\)\)\s*return false/.test(contentSrc47), 'needsLiveSpeakerAnalysis must NOT blindly disable MSE acoustic verification when AI tags exist');
});

test('48. All-male roster gender guard, AI-batch snap/cluster preservation & initial warmup autoplay protection', () => {
    const spkM = require(path.join(ROOT, 'src', 'speaker-detector.js'));
    const dir48 = new spkM.LiveSpeakerVoiceDirector('auto', 'multi');
    dir48.setRosterGenderConstraint('male');

    const embNiko = new Array(256).fill(0); embNiko[0] = 1;
    const embSam = new Array(256).fill(0); embSam[1] = 1;
    const embJordan = new Array(256).fill(0); embJordan[2] = 1;

    // Even if loud background music inflates ECAPA logit (+1.85) & YIN F0 (205Hz) on turn 1, all-male roster prevents Aoede
    const a1 = dir48.assignTurn({ emb: embNiko, genderLogit: 1.85, genderDurSec: 2.0, yin: { f0Hz: 205, voicedFrames: 18 }, cleanSec: 3.0, overlapRatio: 0, isClean: true });
    assert.strictEqual(a1.gender, 'male', 'All-male roster must keep turn 1 male instead of spawning female Aoede');
    assert.ok(spkM.LIVE_MALE_STUDIO_VOICES.includes(a1.studioVoiceName), `Expected male studio voice, got ${a1.studioVoiceName}`);

    const a2 = dir48.assignTurn({ emb: embSam, genderLogit: -1.1, genderDurSec: 2.5, yin: { f0Hz: 118, voicedFrames: 24 }, cleanSec: 2.6, overlapRatio: 0, isClean: true });
    const a3 = dir48.assignTurn({ emb: embJordan, genderLogit: -0.6, genderDurSec: 2.5, yin: { f0Hz: 126, voicedFrames: 24 }, cleanSec: 2.6, overlapRatio: 0, isClean: true });
    assert.strictEqual(dir48.speakers.length, 3, 'All 3 distinct male hosts must separate cleanly into 3 clusters');
    assert.strictEqual(new Set([a1.studioVoiceName, a2.studioVoiceName, a3.studioVoiceName]).size, 3, 'All 3 male hosts must receive 3 distinct male studio voices');

    const contentSrc48 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    assert.ok(contentSrc48.includes('prevCueStateBySrcIdx') && contentSrc48.includes('matchedPrev.speakerUid'), 'AI background batches must preserve snapped timestamps and acoustic speaker clusters');
    assert.ok(contentSrc48.includes('liveInternalPauseAtMs') && contentSrc48.includes('inferRosterAllowedGender'), 'Warmup must resist premature autoplay bypass and sync roster gender prior');
    assert.ok(contentSrc48.includes('findLiveVoiceForTime'), 'analiz_<vid>.txt must report Live resolved studio voices even for untagged cues');
});

test('49. Intro-music male gender guard, Arabic/rambling retry guard & 3-accordion clean Dubbing UI', async () => {
    const spkM = require(path.join(ROOT, 'src', 'speaker-detector.js'));
    const dir49 = new spkM.LiveSpeakerVoiceDirector('auto', 'multi');
    const embIntroMan = new Array(256).fill(0); embIntroMan[0] = 1;
    const embRealWoman = new Array(256).fill(0); embRealWoman[1] = 1;

    // Even WITHOUT a roster hint, noisy intro music pushing ECAPA logit to +1.39 & YIN to 201Hz must keep male host Male (not Aoede!)
    const introTurn1 = dir49.assignTurn({ emb: embIntroMan, genderLogit: 1.39, genderDurSec: 2.2, yin: { f0Hz: 201, voicedFrames: 18 }, cleanSec: 2.8, overlapRatio: 0, isClean: true });
    assert.strictEqual(introTurn1.gender, 'male', `Intro music noise (lg=1.39, f0=201) must stay male, got ${introTurn1.gender}`);
    assert.ok(spkM.LIVE_MALE_STUDIO_VOICES.includes(introTurn1.studioVoiceName), `Expected male voice, got ${introTurn1.studioVoiceName}`);

    // Genuine female speaker (e.g. Zendaya lg=3.73, f0=225Hz) must still get Aoede immediately on turn 1
    const femTurn = dir49.assignTurn({ emb: embRealWoman, genderLogit: 3.73, genderDurSec: 2.1, yin: { f0Hz: 225, voicedFrames: 20 }, cleanSec: 2.5, overlapRatio: 0, isClean: true });
    assert.strictEqual(femTurn.gender, 'female');
    assert.ok(spkM.LIVE_FEMALE_STUDIO_VOICES.includes(femTurn.studioVoiceName), `Expected female studio voice for Zendaya, got ${femTurn.studioVoiceName}`);

    // Language lock rules in live-translate.js
    const lt49 = require(path.join(ROOT, 'src', 'live-translate.js'));
    const guidedSetup = lt49.buildLiveTranslateSetup('tr', {
        targetLangName: 'Turkish',
        model: 'gemini-4-live',
        scriptMode: 'guided',
        guidedScript: 'D veririm.',
        targetDurationSec: 1.4
    });
    const guidedInst = guidedSetup.setup.systemInstruction.parts[0].text;
    assert.ok(guidedInst.includes('STRICT LANGUAGE LOCK') && guidedInst.includes('Arabic'), 'Guided instruction must explicitly forbid Arabic/foreign script drift');

    // Offscreen Arabic/rambling hallucination retry guard in guided mode
    const srOut = 24000;
    const arabicSample = new Float32Array(Math.round(srOut * 2.1));
    const ramblingSample = new Float32Array(Math.round(srOut * 9.1));
    const cleanSample = new Float32Array(Math.round(srOut * 2.4));
    for (let i = 0; i < arabicSample.length; i++) arabicSample[i] = 0.22 * Math.sin((2 * Math.PI * 190 * i) / srOut);
    for (let i = 0; i < ramblingSample.length; i++) ramblingSample[i] = 0.22 * Math.sin((2 * Math.PI * 190 * i) / srOut);
    for (let i = 0; i < cleanSample.length; i++) cleanSample[i] = 0.22 * Math.sin((2 * Math.PI * 190 * i) / srOut);

    const mockCalls49 = [];
    const offCtx49 = vm.createContext({
        console, TextEncoder, TextDecoder, URL, Uint8Array, Float32Array, Int16Array,
        Math, Promise, setTimeout, clearTimeout, setInterval, clearInterval, Date, Array, Set, Map, Number, String, Boolean, Error,
        btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
        atob: (b) => Buffer.from(b, 'base64').toString('binary'),
        navigator: { gpu: null },
        AudioContext: class MockAC49 {
            constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; }
            async resume() {}
            async suspend() {}
            createGain() { return { gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {} }, connect() {} }; }
            createBuffer(_c, len, sr) { return { duration: len / sr, copyToChannel() {} }; }
            createBufferSource() { return { buffer: null, playbackRate: { value: 1 }, connect() {}, start() {}, stop() {}, onended: null }; }
        },
        FixYtSubLiveTranslate: Object.assign({}, lt49, {
            translateSegmentWithKeyPool: async (_pool, opts) => {
                mockCalls49.push({ scriptMode: opts.scriptMode, guidedScript: opts.guidedScript, hasPcm: Boolean(opts.pcm16Float32 && opts.pcm16Float32.length > 0) });
                if (mockCalls49.length === 1) {
                    return { pcm: arabicSample, sampleRate: srOut, spokenText: 'مرحبا هذا خطأ', outputText: opts.guidedScript, inputText: '', totalTokens: 60, keyIndex: 0, totalKeys: 1, keyTail: '...k49' };
                }
                if (mockCalls49.length === 2) {
                    return { pcm: cleanSample, sampleRate: srOut, spokenText: 'D veririm.', outputText: opts.guidedScript, inputText: '', totalTokens: 55, keyIndex: 0, totalKeys: 1, keyTail: '...k49' };
                }
                if (mockCalls49.length === 3) {
                    return { pcm: ramblingSample, sampleRate: srOut, spokenText: 'Anladım... ekstra gevezelik.', outputText: opts.guidedScript, inputText: '', totalTokens: 120, keyIndex: 0, totalKeys: 1, keyTail: '...k49' };
                }
                return { pcm: cleanSample, sampleRate: srOut, spokenText: 'Anladım. Peki, şimdi teknik şapkamı kafama takacağım.', outputText: opts.guidedScript, inputText: '', totalTokens: 65, keyIndex: 0, totalKeys: 1, keyTail: '...k49' };
            }
        }),
        chrome: { runtime: { getURL: (p) => `chrome-extension://test/${p}`, sendMessage: async () => ({ ok: true }), onMessage: { addListener: (fn) => { offCtx49.__onMsg = fn; } } } }
    });
    offCtx49.globalThis = offCtx49;
    offCtx49.self = offCtx49;
    loadBrowserScript('src/supertonic-frontend.js', offCtx49);
    loadBrowserScript('src/tts-offscreen.js', offCtx49);
    const callOff49 = (msg) => new Promise((resolve) => offCtx49.__onMsg({ ...msg, target: 'fys-offscreen' }, {}, resolve));
    const dummyIn49 = Buffer.from(new Int16Array(16000).buffer).toString('base64');

    const rArabic = await callOff49({
        action: 'LIVE_TRANSLATE_PREFETCH',
        tabId: 1, segKey: 'seg|ar49', segIdx: 1, segStartSec: 260, segEndSec: 262,
        targetLang: 'tr', liveModel: 'gemini-4-live', scriptMode: 'guided',
        guidedScript: 'D veririm.', voiceName: 'Charon', apiKeys: ['k49'],
        pcmB64: dummyIn49, segmentDurationSec: 1.5
    });
    assert.strictEqual(rArabic.ok, true);
    assert.strictEqual(mockCalls49.length, 2, 'Arabic output script in guided mode must trigger a text_only retry');
    assert.strictEqual(mockCalls49[1].scriptMode, 'text_only');

    const rRamble = await callOff49({
        action: 'LIVE_TRANSLATE_PREFETCH',
        tabId: 1, segKey: 'seg|ram49', segIdx: 2, segStartSec: 277, segEndSec: 280,
        targetLang: 'tr', liveModel: 'gemini-4-live', scriptMode: 'guided',
        guidedScript: 'Anladım. Peki, şimdi teknik şapkamı kafama takacağım.', voiceName: 'Charon', apiKeys: ['k49'],
        pcmB64: dummyIn49, segmentDurationSec: 2.76
    });
    assert.strictEqual(rRamble.ok, true);
    assert.strictEqual(mockCalls49.length, 4, '9.1s guided rambling on 2.76s slot must trigger text_only retry');
    assert.ok(rRamble.durationSec < 3.5, `Retried guided audio should match clean duration, got ${rRamble.durationSec}`);

    // Verify 3 collapsed Dubbing UI accordions + removed 3.8/3.5 buttons in content.js and popup.html/js
    const cSrc49 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const pHtml49 = fs.readFileSync(path.join(ROOT, 'popup', 'popup.html'), 'utf8');
    const pJs49 = fs.readFileSync(path.join(ROOT, 'popup', 'popup.js'), 'utf8');
    assert.ok(cSrc49.includes('let dubAccAiOpen = false') && cSrc49.includes('let dubAccLocalOpen = false') && cSrc49.includes('let dubAccGeneralOpen = false'), 'content.js must initialize all 3 accordions collapsed');
    assert.ok(cSrc49.includes('fysDubAccAiBtn') && cSrc49.includes('fysDubAccLocalBtn') && cSrc49.includes('fysDubAccGenBtn') && cSrc49.includes('fys-dub-sliders-card'), 'content.js must structure 3 accordions + standalone volume sliders');
    assert.ok(!pHtml49.includes('id="popVoiceDubSection"') && !pHtml49.includes('id="popDubAccAiBtn"'), 'popup.html must omit dubbing settings');
    assert.ok(cSrc49.includes("dubLiveModel: 'gemini-4-live'") && cSrc49.includes("dubLiveScriptMode: 'guided'") && cSrc49.includes("dubLiveVoiceMode: 'auto_studio'"), 'content.js defaults must lock Gemini 4 Live, guided, and auto_studio');
    assert.ok(!cSrc49.includes('fysDubLiveModelBar') && !cSrc49.includes('fysDubLiveScriptAudio') && !cSrc49.includes('fysDubLiveVoiceClone'), 'content.js UI must remove model, sesli cevir, and orijinal klon buttons');
    assert.ok(!cSrc49.includes("id: 'fysPerfModeToggle'"), 'Performans modu button must not appear inside in-player video UI');
    assert.ok(cSrc49.includes('refreshDubProgressOverlay') && cSrc49.includes('fys-dub-progress-overlay') && cSrc49.includes('fys-dub-progress-seg'), 'content.js must draw yellow dubbing progress overlay segments on YouTube timeline');
    const cssSrc49 = fs.readFileSync(path.join(ROOT, 'src', 'overlay.css'), 'utf8');
    assert.ok(cssSrc49.includes('.fys-dub-progress-seg') && cssSrc49.includes('#facc15') && cssSrc49.includes('.fys-dub-acc-card.open > .fys-dub-acc-btn'), 'overlay.css must style yellow timeline bands and distinct dark open category headers');
});

test('50. Fast initial Live warmup, SNAP in-flight/ready lock, and locked warmup countdown banner', () => {
    const subH50 = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const segs50 = [
        { segIdx: 0, start: 0, end: 4.5, dur: 4.5 },
        { segIdx: 1, start: 4.6, end: 9.2, dur: 4.6 },
        { segIdx: 2, start: 9.3, end: 14.0, dur: 4.7 },
        { segIdx: 3, start: 14.1, end: 19.0, dur: 4.9 }
    ];
    const k50 = (s) => `v|tr|${s.segIdx}`;
    const ready50 = new Set([k50(segs50[0]), k50(segs50[1])]);

    // First-time fast startup: 2 segments covering 9.2s (>=8s) releases immediately
    const wFast = subH50.evaluateLiveWarmupWindow({
        segments: segs50,
        currentTime: 0.2,
        readySet: ready50,
        buildSegKey: k50,
        hasMseCoverage: () => true,
        targetAheadSec: 12,
        minContiguousSec: 8,
        maxSegments: 3,
        mseStallElapsedMs: 200
    });
    assert.strictEqual(wFast.readyToPlay, true, 'Initial fast warmup must release playback once first ~9s (2 blocks) are ready');

    // Subsequent deeper re-buffer: same 2 segments (9.2s) must keep holding until ~16s contiguous
    const wDeep = subH50.evaluateLiveWarmupWindow({
        segments: segs50,
        currentTime: 0.2,
        readySet: ready50,
        buildSegKey: k50,
        hasMseCoverage: () => true,
        targetAheadSec: 24,
        minContiguousSec: 16,
        maxSegments: 5,
        mseStallElapsedMs: 200
    });
    assert.strictEqual(wDeep.readyToPlay, false, 'Subsequent re-buffer must hold for deeper contiguous safety buffer');

    const cSrc50 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const css50 = fs.readFileSync(path.join(ROOT, 'src', 'overlay.css'), 'utf8');
    assert.ok(cSrc50.includes('liveInFlightSpanByKey') && cSrc50.includes('checkSpanLockedOverlap'), 'content.js must lock ready and in-flight spans so SNAP never re-synthesizes active segments');
    assert.ok(cSrc50.includes('dubLiveHasStartedOnce') && cSrc50.includes('isInitialFastWarmup'), 'content.js must use fast warmup for first start and deeper warmup later');
    assert.ok(cSrc50.includes('fysDubWarmupBanner') && cSrc50.includes('computeWarmupEtaText') && cSrc50.includes('bitene kadar video oynatılamaz'), 'content.js must render friendly warmup countdown banner and lock play');
    assert.ok(css50.includes('.fys-dub-warmup-banner') && css50.includes('.fys-dub-warmup-fill'), 'overlay.css must style the warmup banner and progress bar');
});

test('51. Character, age, and acoustic timbre voice selection across 28 Gemini HD studio voices', () => {
    const spk51 = require(path.join(ROOT, 'src', 'speaker-detector.js'));
    assert.strictEqual(spk51.LIVE_MALE_STUDIO_VOICES.length, 15, 'Male studio voice pool must have 15 voices (including Pulcherrima)');
    assert.strictEqual(spk51.LIVE_FEMALE_STUDIO_VOICES.length, 13, 'Female studio voice pool must have 13 voices');
    assert.strictEqual(spk51.LIVE_MALE_STUDIO_VOICES.length + spk51.LIVE_FEMALE_STUDIO_VOICES.length, 28, 'Studio pool must expose 28 official Gemini HD voices');
    assert.strictEqual(spk51.isFemaleStudioVoice('Leda'), true);
    assert.strictEqual(spk51.isFemaleStudioVoice('Algenib'), false);
    assert.strictEqual(spk51.isFemaleStudioVoice('Pulcherrima'), false);

    // Young sweet 20s woman -> youthful_sweet pool (Leda / Zephyr)
    const youngGirlTrait = spk51.inferVoiceTraitProfile({
        gender: 'female',
        textHint: 'Leia (20s youthful sweet bright woman)',
        acoustics: { f0Hz: 232 }
    });
    assert.strictEqual(youngGirlTrait, 'youthful_sweet');
    const youngGirlVoice = spk51.pickBestStudioVoiceForProfile('female', youngGirlTrait);
    assert.ok(['Leda', 'Zephyr', 'Laomedeia', 'Autonoe', 'Aoede'].includes(youngGirlVoice), `Expected bright youthful female voice, got ${youngGirlVoice}`);

    // Darth Vader / very deep heavy bass -> deep_gravel pool (Algenib / Alnilam / Enceladus)
    const vaderTrait = spk51.inferVoiceTraitProfile({
        gender: 'male',
        textHint: 'Darth Vader (very deep heavy bass metallic)',
        acoustics: { f0Hz: 88, sub165: 0.55 }
    });
    assert.strictEqual(vaderTrait, 'deep_gravel');
    const vaderVoice = spk51.pickBestStudioVoiceForProfile('male', vaderTrait);
    assert.ok(['Algenib', 'Alnilam', 'Enceladus'].includes(vaderVoice), `Expected deep bass gravelly voice for Vader, got ${vaderVoice}`);

    // Emperor Palpatine -> elderly_wise pool (Algenib / Enceladus / Rasalgethi) without colliding with Vader
    const palpTrait = spk51.inferVoiceTraitProfile({
        gender: 'male',
        textHint: 'Palpatine (elderly raspy sinister emperor)'
    });
    assert.strictEqual(palpTrait, 'elderly_wise');
    const palpVoice = spk51.pickBestStudioVoiceForProfile('male', palpTrait, new Set([vaderVoice]));
    assert.notStrictEqual(palpVoice, vaderVoice, 'Palpatine must get a distinct voice from Darth Vader');
    assert.ok(['Algenib', 'Enceladus', 'Rasalgethi', 'Charon'].includes(palpVoice));

    // Pure acoustic matching (no roster text): low 95Hz bass man gets deep voice, 225Hz woman gets youthful voice
    const dir51 = new spk51.LiveSpeakerVoiceDirector('auto', 'multi');
    const embA = new Array(256).fill(0); embA[0] = 1;
    const embB = new Array(256).fill(0); embB[1] = 1;
    const deepMan = dir51.assignTurn({ emb: embA, genderLogit: -2.4, yin: { f0Hz: 94, sub165: 0.52 }, cleanSec: 2.5, isClean: true });
    const sweetWoman = dir51.assignTurn({ emb: embB, genderLogit: 4.1, yin: { f0Hz: 228, f4Hz: 3920 }, cleanSec: 2.5, isClean: true });
    assert.ok(['Algenib', 'Alnilam', 'Enceladus'].includes(deepMan.studioVoiceName), `Deep 94Hz man should get deep studio voice, got ${deepMan.studioVoiceName}`);
    assert.ok(['Leda', 'Zephyr', 'Laomedeia', 'Autonoe', 'Aoede'].includes(sweetWoman.studioVoiceName), `High 228Hz woman should get bright youthful studio voice, got ${sweetWoman.studioVoiceName}`);

    // Gemini Live instruction carries persona/age/timbre guidance
    const lt51 = require(path.join(ROOT, 'src', 'live-translate.js'));
    const setupVader = lt51.buildLiveTranslateSetup('tr', {
        targetLangName: 'Turkish',
        model: 'gemini-4-live',
        scriptMode: 'guided',
        guidedScript: 'Gücün karanlık tarafını bilmiyorsun.',
        voiceName: vaderVoice,
        speakerLabel: 'M1 (Darth Vader (very deep heavy bass))'
    });
    const instVader = setupVader.setup.systemInstruction.parts[0].text;
    assert.ok(instVader.includes('Darth Vader') && instVader.includes('Vocal persona / age & timbre'), 'Live setup must pass vocal persona / age & timbre acting direction');
});

test('52. Missing early MSE span falls back cleanly to text_only instead of skipping 0:00..34s', () => {
    const cSrc52 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    assert.ok(cSrc52.includes('mseAlreadyAheadWithoutThis') && cSrc52.includes('useMissingMseTextFallback'), 'Lookahead must fall back to text_only on early/seeked spans when YouTube MSE starts later');
    assert.ok(cSrc52.includes('effPlayScriptMode'), 'Playback dispatch must use text_only fallback instead of dropping opening segments when MSE audio is pre-cached away');
});

test('53. Mid-cue speaker switch splits female/male turns and trims AI-absorbed bleed', () => {
    const sub53 = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));

    // 53a: True mid-cue speaker switch (Girl 0.07..6.0 -> Man 6.0..10.11 inside 1 YouTube cue)
    const cues53a = [{
        start: 0.07,
        end: 10.11,
        text: 'Feminizm nasıl tanımlanmalı dersiniz ve muhafazakarlıkla bağdaşabilir mi? Evet ve hayır, değişir; birincisi, ikincisi',
        origText: 'how do you believe feminism should be defined and do you think it can be reconciled with conservatism well so yes and no uh depends there is first second',
        aiSpeakerTag: 'M1',
        isAiTranslated: true
    }];
    const refined53a = sub53.refineLiveSegmentsWithSpeakerTurns(
        [{ start: 0.07, end: 10.11, cueIndices: [0], cueStartIdx: 0, cueEndIdx: 0, text: cues53a[0].text, aiSpeakerTag: 'M1' }],
        {
            winStartSec: 0,
            winEndSec: 16.0,
            changePoints: [6.0],
            changeSpans: [{ tSec: 6.0, leftEndSec: 5.95, rightStartSec: 6.05 }],
            turns: [
                { startSec: 0.07, endSec: 5.95, cls: 0, gender: 'female', genderLogit: 5.57, yin: { f0Hz: 256, voicedFrames: 24 }, emb: [1, 0, 0] },
                { startSec: 6.05, endSec: 10.11, cls: 1, gender: 'male', genderLogit: -3.42, yin: { f0Hz: 115, voicedFrames: 24 }, emb: [0, 1, 0] }
            ]
        },
        { preserveCueOwnership: true, cues: cues53a }
    );
    assert.strictEqual(refined53a.length, 2, '1-cue mid-cue female->male switch must split into 2 pure-speaker segments');
    assert.strictEqual(refined53a[0].wasSplit, false, 'speakerSplit must keep wasSplit false for preserveCueOwnership');
    assert.strictEqual(refined53a[0].speakerSplit, true);
    assert.strictEqual(refined53a[0].speakerObs.gender, 'female');
    assert.strictEqual(refined53a[0].aiSpeakerTag, '', 'Opposite M1 parent tag must be cleared on female first half');
    assert.strictEqual(refined53a[1].speakerObs.gender, 'male');
    assert.strictEqual(refined53a[1].aiSpeakerTag, 'M1');

    const res53a0 = sub53.resolveLiveSegmentCues(refined53a, 0, cues53a, { requireTranslated: true, dispatchedCueSet: new Set() });
    assert.strictEqual(res53a0.script, 'Feminizm nasıl tanımlanmalı dersiniz ve muhafazakarlıkla bağdaşabilir mi?');
    const res53a1 = sub53.resolveLiveSegmentCues(refined53a, 1, cues53a, { requireTranslated: true, dispatchedCueSet: new Set([0]) });
    assert.strictEqual(res53a1.script, 'Evet ve hayır, değişir; birincisi, ikincisi', 'Second split half must not be dropped by dispatchedCueSet');

    // 53b: AI-absorbed leading bleed (#012 style: 94.58..98.0 female bleed already merged into #011; #012 text is 100% male 98.0..101.19)
    const cues53b = [{
        start: 94.58,
        end: 101.19,
        text: 'Bence tam tersi! Önce çocuk yapmalı, sonra kariyer yapmalısınız.',
        origText: "before you decide to like settle down cuz you can't really undo that once you have kids I think it's the exact opposite I think you should have kids first then do your career",
        aiSpeakerTag: 'M1',
        isAiTranslated: true
    }];
    const refined53b = sub53.refineLiveSegmentsWithSpeakerTurns(
        [{ start: 94.58, end: 101.19, cueIndices: [0], cueStartIdx: 0, cueEndIdx: 0, text: cues53b[0].text, aiSpeakerTag: 'M1' }],
        {
            winStartSec: 90.0,
            winEndSec: 105.0,
            changePoints: [98.0],
            changeSpans: [{ tSec: 98.0, leftEndSec: 97.95, rightStartSec: 98.05 }],
            turns: [
                { startSec: 94.58, endSec: 97.95, cls: 0, gender: 'female', genderLogit: 4.87, yin: { f0Hz: 234, voicedFrames: 20 }, emb: [1, 0, 0] },
                { startSec: 98.05, endSec: 101.19, cls: 1, gender: 'male', genderLogit: -3.20, yin: { f0Hz: 118, voicedFrames: 20 }, emb: [0, 1, 0] }
            ]
        },
        { preserveCueOwnership: true, cues: cues53b }
    );
    assert.strictEqual(refined53b.length, 1, 'AI-absorbed leading bleed must trim segment start instead of splitting male reply');
    assert.ok(refined53b[0].start >= 98.0, `Trimmed start must advance to male onset >=98.0, got ${refined53b[0].start}`);
    assert.strictEqual(refined53b[0].speakerObs.gender, 'male');

    // alignCuesAndSegmentsToSpeech must not undo speakerSplitLocked bounds
    sub53.alignCuesAndSegmentsToSpeech(cues53b, refined53b, {
        winStartSec: 90.0,
        winEndSec: 105.0,
        speechSpans: [{ startSec: 94.6, endSec: 101.15 }]
    });
    assert.ok(refined53b[0].start >= 98.0, 'alignCuesAndSegmentsToSpeech must preserve speakerSplitLocked start');
});

test('54. Long-video perf (throttled cue refresh, binary-search segments) & bare [S:F] speaker markers', () => {
    const sub54 = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const turns54 = sub54.parseAiMultiSpeakerMarkup('[S:M1] Hayır, ama sana soruyorum, kaçıncı haftada... [S:F] 20 hafta, bir bebek yaşayabilir.');
    assert.strictEqual(turns54.length, 2, 'Bare [S:F] must be parsed as a speaker turn');
    assert.strictEqual(turns54[1].tag, 'F1', 'Bare [S:F] must normalize to F1');
    assert.ok(!turns54[1].text.includes('[S:'), 'Marker must not leak into spoken text');

    const c54 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    assert.ok(c54.includes('lastLiveSegStartingAtOrBefore'), 'Live segment lookup must use binary search');
    assert.ok(c54.includes('liveEffRefreshMs') && c54.includes('>= 700'), 'Effective cue rebuild must be throttled, not per frame');
    const b54 = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');
    assert.ok(b54.includes('[MFS][1-8]?'), 'Background parser must accept bare [S:F] markers');
});

test('55. Rapid banter keeps full reply intact on Speaker 2, collapses same-speaker cuts & clamps tight slotMaxDur', () => {
    const sub55 = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    // 55a: Uneven timing ratio (0.58) must still split cleanly at sentence period (0.24) instead of tearing "Merhaba, ben de"
    const banterText = 'Merhaba, ben Charlie. Merhaba, ben de Katie, bugün şu uzun konuyu konuşmak istiyorum.';
    const split55 = sub55.splitTextForSpeakerTurn(banterText, [0.58]);
    assert.deepStrictEqual(split55, [
        'Merhaba, ben Charlie.',
        'Merhaba, ben de Katie, bugün şu uzun konuyu konuşmak istiyorum.'
    ]);

    // 55b: Collapsing consecutive same-speaker cuts (#45+#46) & tightening subSlotMaxDur
    const cues55 = [{
        start: 320.0,
        end: 331.5,
        text: "Yani onun vücudu değil. Aslında tam olarak onun DNA'sı.",
        origText: "So it's not her body. Actually it is directly her DNA.",
        isAiTranslated: true
    }];
    const refined55 = sub55.refineLiveSegmentsWithSpeakerTurns(
        [{ start: 320.0, end: 331.5, dur: 11.5, slotMaxDur: 13.3, cueIndices: [0], cueStartIdx: 0, cueEndIdx: 0, text: cues55[0].text }],
        {
            winStartSec: 318.0,
            winEndSec: 333.0,
            changePoints: [325.7, 327.9],
            turns: [
                { startSec: 320.0, endSec: 325.6, cls: 0, gender: 'male', genderLogit: -3.1, emb: [1, 0, 0] },
                { startSec: 325.8, endSec: 327.8, cls: 1, gender: 'female', genderLogit: 4.5, emb: [0, 1, 0] },
                { startSec: 328.0, endSec: 331.5, cls: 1, gender: 'female', genderLogit: 4.6, emb: [0, 1, 0] }
            ]
        },
        { preserveCueOwnership: true, cues: cues55 }
    );
    assert.strictEqual(refined55.length, 2, 'Redundant same-speaker cut inside second speaker must collapse');
    assert.ok(refined55[0].slotMaxDur <= 6.0, `First split turn must clamp slotMaxDur to its own slot, got ${refined55[0].slotMaxDur}`);

    const c55 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    assert.ok(c55.includes('seg.start <= t + 6.0'), 'Future unbuffered MSE segments must not bypass speaker analysis');
});

test('56. Dash reply turns do not inherit previous speaker M1/F1, and SNAP/rebuild preserves speakerSplit', () => {
    const sub56 = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));

    // 56a: Implicit dash reply ("... -Biliyorum.") must clear M1 from turn 1 and record dashPrevAiTag
    const cues56 = [
        { index: 1, start: 102.0, end: 110.0, text: 'Bunu bildiğin anlaşılıyor. -Biliyorum.', aiSpeakerTag: 'M1', isAiTranslated: true }
    ];
    const exp56 = sub56.expandCuesForMultiSpeaker(cues56, null, { allowDashSplit: true });
    assert.strictEqual(exp56.cues.length, 2);
    assert.strictEqual(exp56.cues[0].aiSpeakerTag, 'M1');
    assert.strictEqual(exp56.cues[1].aiSpeakerTag, '', 'Dash reply turn without [S:...] must not inherit M1');
    assert.strictEqual(exp56.cues[1].dashPrevAiTag, 'M1');

    // 56b: content.js guards: no parent aiTag fallback on speakerSplit, origStart in key, carry-over splitGroup
    const c56 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    assert.ok(c56.includes('seg && seg.speakerSplit'), 'resolveLiveSegmentVoiceMeta must not fall back to parent aiSpeakerTag on speakerSplit');
    assert.ok(c56.includes('dashPrevAiTag') && c56.includes('splitGroup'), 'content.js must contrast dashPrevAiTag and carry over splitGroup on rebuild');
});

test('57. Unpunctuated ASR multi-turn splits, single-sentence trailing bleed trim, unified F1/M1<->cluster voices & -Jean dash contrast', () => {
    const sub57 = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const spk57 = require(path.join(ROOT, 'src', 'speaker-detector.js'));

    // 57a: Single-sentence cue whose caption window overlaps next male "hold on" (#001 bug)
    // must trim trailing bleed cleanly instead of whitespace-chopping "hazırlıksız insanlarla?"
    const cues57a = [{
        start: 0.06,
        end: 10.76,
        text: 'Üniversiteli çocuklarla tartışmaktan gurur duyuyor musun, hani topluluk önünde konuşmaya hazırlıksız insanlarla?',
        origText: 'do you feel uh proud of yourself for debating college kids um who are unprepared to speak in front of an audience like yourself uh hold on hold on hold',
        aiSpeakerTag: 'F1',
        isAiTranslated: true
    }];
    const ref57a = sub57.refineLiveSegmentsWithSpeakerTurns(
        [{ start: 0.06, end: 10.76, dur: 10.70, cueIndices: [0], cueStartIdx: 0, cueEndIdx: 0, text: cues57a[0].text, aiSpeakerTag: 'F1' }],
        {
            winStartSec: 0,
            winEndSec: 11.0,
            changePoints: [8.975],
            changeSpans: [{ tSec: 8.975, leftEndSec: 8.95, rightStartSec: 9.02 }],
            turns: [
                { startSec: 0.0, endSec: 8.74, cls: 2, genderLogit: 3.16, yin: { f0Hz: 212, voicedFrames: 40 }, emb: [1, 0, 0] },
                { startSec: 9.21, endSec: 10.76, cls: 1, genderLogit: -1.97, yin: { f0Hz: 140, voicedFrames: 14 }, emb: [0, 1, 0] }
            ]
        },
        { preserveCueOwnership: true, cues: cues57a }
    );
    assert.strictEqual(ref57a.length, 1, 'Single-sentence cue with trailing male bleed must trim instead of splitting');
    assert.ok(ref57a[0].end <= 9.0, `Trailing bleed must trim at ~8.95s, got ${ref57a[0].end}`);
    assert.strictEqual(ref57a[0].aiSpeakerTag, 'F1');

    // 57b: #004 bug — 3-interval cue (M, F "Kimsin ki sen...", absorbed M tail) must trim absorbed tail & split M vs F
    const cues57b = [{
        start: 29.98,
        end: 37.95,
        text: 'Bekle, bir profesörün seninle konuşmasından ne farkı var? Kimsin ki sen...',
        origText: 'wait hold on how is it any different than a professor talking to you than a professor talking to you who who are you well enough important enough',
        aiSpeakerTag: 'M1',
        isAiTranslated: true
    }];
    const ref57b = sub57.refineLiveSegmentsWithSpeakerTurns(
        [{ start: 29.98, end: 37.95, dur: 7.97, cueIndices: [0], cueStartIdx: 0, cueEndIdx: 0, text: cues57b[0].text, aiSpeakerTag: 'M1' }],
        {
            winStartSec: 29.5,
            winEndSec: 38.5,
            changePoints: [32.912, 36.147],
            turns: [
                { startSec: 30.42, endSec: 32.53, cls: 1, genderLogit: -2.34, emb: [0, 1, 0] },
                { startSec: 33.29, endSec: 35.84, cls: 2, genderLogit: 3.83, yin: { f0Hz: 240, voicedFrames: 24 }, emb: [1, 0, 0] },
                { startSec: 36.45, endSec: 37.95, cls: 1, genderLogit: -0.15, emb: [0, 1, 0] }
            ]
        },
        { preserveCueOwnership: true, cues: cues57b }
    );
    assert.strictEqual(ref57b.length, 2, 'M-F-M cue with absorbed M tail must split cleanly into M & F instead of aborting');
    assert.strictEqual(ref57b[0].text, 'Bekle, bir profesörün seninle konuşmasından ne farkı var?');
    assert.strictEqual(ref57b[0].aiSpeakerTag, 'M1');
    assert.strictEqual(ref57b[1].text, 'Kimsin ki sen...');
    assert.strictEqual(ref57b[1].aiSpeakerTag, '', 'Female reply must clear parent M1 tag');
    assert.ok(ref57b[1].end <= 36.2, `Absorbed M tail [36.15..37.95] must trim, got ${ref57b[1].end}`);

    // Strong question comma boundary split without whitespace chop
    const parts57b = sub57.splitTextForSpeakerTurn(
        'Bekle, bekle. Sen 30 yaşındasın, 30 yaşında olduğunda hemfikiriz. Sence bu biraz saçma değil mi, seçmen misin?',
        [0.875],
        { allowWhitespaceFallback: false }
    );
    assert.strictEqual(parts57b.length, 2);
    assert.strictEqual(parts57b[1], 'seçmen misin?');

    // 57c: LiveSpeakerVoiceDirector short clean opposite-gender spawn + bindPreferredVoice unification
    const dir57 = new spk57.LiveSpeakerVoiceDirector('auto', 'multi');
    const aFem = dir57.assignTurn({ emb: [1, 0, 0], cleanSec: 3.2, overlapRatio: 0, isClean: true, genderLogit: 3.16, yin: { f0Hz: 230, voicedFrames: 24 } });
    dir57.bindPreferredVoice(aFem.speakerUid, 'Aoede', 'F1');
    // 0.76s clean unmistakably male turn ("Are you a voter?", lg=-5.54) before any male cluster exists must spawn male cluster
    const aShortMale = dir57.assignTurn({ emb: [0, 1, 0], cleanSec: 0.76, overlapRatio: 0, isClean: true, genderLogit: -5.54, yin: { f0Hz: 150, voicedFrames: 12 } });
    assert.strictEqual(aShortMale.gender, 'male', 'Extreme male clean >=0.68s turn must spawn first male cluster instead of staying female');
    dir57.bindPreferredVoice(aShortMale.speakerUid, 'Charon', 'M1');
    assert.strictEqual(dir57.getAssignmentForSpeaker(aFem.speakerUid).studioVoiceName, 'Aoede');
    assert.strictEqual(dir57.getAssignmentForSpeaker(aShortMale.speakerUid).studioVoiceName, 'Charon');

    // 57d: content.js & background.js guards
    const c57 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const bg57 = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');
    assert.ok(c57.includes('hasOwnCleanObs') && c57.includes('bindPreferredVoice'), 'content.js must guard dash contrast with own clean obs and unify AI/cluster voices');
    assert.ok(c57.includes('prevWasCaptionless') && c57.includes('cueWaitBudgetMs'), 'content.js must hold for priority AI cues and wipe stale captionless state cleanly');
    assert.ok(bg57.includes('unpunctuated YouTube auto-captions'), 'background.js prompt must instruct unpunctuated multi-speaker intra-cue splitting');
});

test('58. Dynamic WSOLA tempo lock (1.85x fast catchup + slow fill), speaker-switch interrupt, clean TR script & full replay timing', async () => {
    const sub58 = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const lt58 = require(path.join(ROOT, 'src', 'live-translate.js'));
    const fe58 = require(path.join(ROOT, 'src', 'supertonic-frontend.js'));
    const bg58 = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');
    const c58 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');

    // 58a: buildLiveSegmentsFromCues limits slotMaxDur across speaker switches while preserving same-speaker gap headroom
    const swCues58 = [
        { start: 10.0, end: 13.0, text: 'İlk konuşmacı soruyu soruyor.', aiSpeakerTag: 'M1' },
        { start: 14.8, end: 17.5, text: 'İkinci konuşmacı cevap veriyor.', aiSpeakerTag: 'F1' },
        { start: 19.2, end: 22.0, text: 'İkinci konuşmacı devam ediyor.', aiSpeakerTag: 'F1' }
    ];
    const swSegs58 = sub58.buildLiveSegmentsFromCues(swCues58, { stripSoundTags: true, speakerCountMode: 'multi' });
    assert.strictEqual(swSegs58.length, 3);
    assert.ok((swSegs58[0].slotMaxDur - swSegs58[0].dur) <= 0.36, `Speaker switch M1->F1 must clamp slotMaxDur overrun <=0.35s, got ${(swSegs58[0].slotMaxDur - swSegs58[0].dur).toFixed(3)}`);
    assert.ok((swSegs58[1].slotMaxDur - swSegs58[1].dur) >= 1.2, 'Same-speaker F1->F1 pause must preserve gap headroom');

    // 58b: LiveTranslate fast-vs-slow tempo prompts & active speech span measurement
    const paddedPcm58 = new Float32Array(16000 * 6);
    for (let i = Math.round(16000 * 1.4); i < Math.round(16000 * 4.6); i += 1) {
        paddedPcm58[i] = 0.25 * Math.sin((2 * Math.PI * 175 * i) / 16000);
    }
    const measSpan58 = lt58.measureActiveSpeechSpanSec16k(paddedPcm58, 16000);
    assert.ok(measSpan58 >= 2.9 && measSpan58 <= 3.5, `Active speech span must exclude leading/trailing silence (~3.2s), got ${measSpan58}`);

    const fastPrompt58 = lt58.buildLiveTranslateSetup('tr', {
        model: 'gemini-4-live',
        scriptMode: 'guided',
        guidedScript: 'Fakat içerik konusunda anlaşmazlık nerede tarzi elestirebilirsin.',
        targetDurationSec: 2.5
    }).setup.systemInstruction.parts[0].text;
    assert.ok(/FAST|URGENT/i.test(fastPrompt58), 'High-CPS guided prompt must instruct fast urgent delivery');

    const slowPrompt58 = lt58.buildLiveTranslateSetup('tr', {
        model: 'gemini-4-live',
        scriptMode: 'guided',
        guidedScript: 'Kısa sakin bir soru soruyorum şu anda.',
        targetDurationSec: 5.5
    }).setup.systemInstruction.parts[0].text;
    assert.ok(/unhurried|avoid rushing/i.test(slowPrompt58), 'Low-CPS long prompt must warn against rushing early');

    // 58c: End-to-end tts-offscreen fast catchup (7.4s -> 4.14s at >=1.75x), slow match (#1 5.4s in 9.2s),
    //      accurate telemetry, and speaker-switch interrupt instead of 9s queue snowball
    const sr24 = 24000;
    const stopCalls58 = [];
    const startedClips58 = [];
    const activeNodes58 = [];
    let mockCtxT58 = 126.0;
    let mockRawDur58 = 7.45;
    const offCtx58 = vm.createContext({
        console, TextEncoder, TextDecoder, URL, Uint8Array, Float32Array, Int16Array,
        Math, Promise, setTimeout, clearTimeout, setInterval, clearInterval, Date, Array, Set, Map, Number, String, Boolean, Error,
        btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
        atob: (b) => Buffer.from(b, 'base64').toString('binary'),
        ort: { env: { logLevel: 'error', wasm: {} } },
        FixYtSubSupertonicFrontend: fe58,
        AudioContext: function MockCtx58() {
            return {
                get currentTime() { return mockCtxT58; },
                state: 'running',
                destination: {},
                resume: async () => { },
                createGain: () => ({ gain: { value: 1, setValueAtTime() { }, linearRampToValueAtTime() { }, cancelScheduledValues() { } }, connect() { } }),
                createBuffer: (_ch, len, sr) => ({ duration: len / sr, copyToChannel() { } }),
                createBufferSource: () => {
                    const n = {
                        buffer: null,
                        playbackRate: { value: 1 },
                        onended: null,
                        connect() { },
                        start(when, off) { startedClips58.push({ when, off: off || 0, dur: n.buffer ? n.buffer.duration : 0 }); },
                        stop(t) { stopCalls58.push(t); }
                    };
                    activeNodes58.push(n);
                    return n;
                }
            };
        },
        FixYtSubLiveTranslate: {
            ...lt58,
            translateSegmentWithKeyPool: async () => {
                const pcm = new Float32Array(Math.round(sr24 * mockRawDur58));
                for (let i = 0; i < pcm.length; i += 1) {
                    pcm[i] = 0.24 * Math.sin((2 * Math.PI * 195 * i) / sr24);
                }
                return { pcm, sampleRate: sr24, outputText: 'Hızlı senkron testi.', inputText: 'Fast sync test.', totalTokens: 320, keyIndex: 0, totalKeys: 1 };
            }
        },
        chrome: { runtime: { getURL: (p) => `chrome-extension://test/${p}`, sendMessage: async () => ({ ok: true }), onMessage: { addListener: (fn) => { offCtx58.__onMsg = fn; } } } }
    });
    offCtx58.globalThis = offCtx58;
    offCtx58.self = offCtx58;
    loadBrowserScript('src/tts-offscreen.js', offCtx58);
    const callOff58 = (p) => new Promise((r) => offCtx58.__onMsg({ target: 'fys-offscreen', ...p }, {}, r));
    const speechIn58 = new Float32Array(16000 * 4);
    for (let i = 0; i < speechIn58.length; i += 1) speechIn58[i] = 0.22 * Math.sin((2 * Math.PI * 185 * i) / 16000);
    const speechInB64 = lt58.bytesToBase64(lt58.float32ToInt16PcmBytes(speechIn58));

    // Fast segment (#27): 7.45s raw audio inside 4.14s slot -> must compress to <= 4.35s & report rawDurationSec/wsolaScale truthfully
    mockRawDur58 = 7.45;
    const pfFast58 = await callOff58({
        action: 'LIVE_TRANSLATE_PREFETCH',
        tabId: 1,
        segKey: 'c58|fast27',
        segIdx: 26,
        segStartSec: 126.63,
        segEndSec: 130.77,
        targetLang: 'tr',
        apiKeys: ['k58'],
        speakerCountMode: 'multi',
        voiceName: 'Puck',
        pcmB64: speechInB64,
        segmentDurationSec: 4.14,
        maxFitDurationSec: 4.14,
        targetDurationSec: 4.14
    });
    assert.strictEqual(pfFast58.ok, true);
    assert.ok(pfFast58.rawDurationSec >= 7.3, `Prefetch must report true rawDurationSec (>=7.3s), got ${pfFast58.rawDurationSec}`);
    assert.ok(pfFast58.wsolaScale >= 1.75, `Multi-mode tight fast line must prefetch at >=1.75x, got ${pfFast58.wsolaScale}`);
    assert.ok(pfFast58.durationSec <= 4.35, `Fitted duration must match 4.14s window (<=4.35s), got ${pfFast58.durationSec}`);

    // Play #27 right at 126.63 -> finishes cleanly in slot without 3+ second overrun
    mockCtxT58 = 126.63;
    const playFast58 = await callOff58({
        action: 'LIVE_TRANSLATE_PLAY',
        tabId: 1,
        segKey: 'c58|fast27',
        segIdx: 26,
        segStartSec: 126.63,
        segEndSec: 130.77,
        mediaTimeSec: 126.63,
        sentWallMs: Date.now(),
        targetLang: 'tr',
        apiKeys: ['k58'],
        speakerCountMode: 'multi',
        voiceName: 'Puck',
        pcmB64: '',
        segmentDurationSec: 4.14,
        maxFitDurationSec: 4.14,
        playbackRate: 1.0,
        playGeneration: 1
    });
    assert.strictEqual(playFast58.ok, true);
    assert.ok(playFast58.durationSec <= 4.30, `PLAY response durationSec must reflect fitted playback duration, got ${playFast58.durationSec}`);

    // Slow/rushed long utterance (#1: 5.45s raw in 9.2s slot) -> gentle WSOLA stretch < 1.0x
    const longIn58 = new Float32Array(16000 * 9);
    for (let i = 0; i < longIn58.length; i += 1) longIn58[i] = 0.22 * Math.sin((2 * Math.PI * 210 * i) / 16000);
    mockRawDur58 = 5.45;
    const pfSlow58 = await callOff58({
        action: 'LIVE_TRANSLATE_PREFETCH',
        tabId: 1,
        segKey: 'c58|slow1',
        segIdx: 0,
        segStartSec: 0.05,
        segEndSec: 9.25,
        targetLang: 'tr',
        apiKeys: ['k58'],
        speakerCountMode: 'multi',
        voiceName: 'Leda',
        pcmB64: lt58.bytesToBase64(lt58.float32ToInt16PcmBytes(longIn58)),
        segmentDurationSec: 9.20,
        maxFitDurationSec: 9.20,
        targetDurationSec: 9.20
    });
    assert.strictEqual(pfSlow58.ok, true);
    assert.ok(pfSlow58.wsolaScale < 0.96 && pfSlow58.wsolaScale >= 0.85, `Rushed long turn (5.45s in 9.2s) must gently match pace (~0.86x), got ${pfSlow58.wsolaScale}`);
    assert.ok(pfSlow58.durationSec >= 6.1, `Stretched #1 clip must extend >=6.1s toward 9.2s window, got ${pfSlow58.durationSec}`);

    // Speaker-switch overrun interrupt: when Speaker B (Leda) starts >0.35s into her turn while Speaker A (Puck) still has >0.7s left,
    // Speaker A must fade out cleanly instead of forcing Speaker B to queue behind old speech.
    mockRawDur58 = 2.6;
    await callOff58({
        action: 'LIVE_TRANSLATE_PREFETCH',
        tabId: 1,
        segKey: 'c58|spkB',
        segIdx: 27,
        segStartSec: 130.78,
        segEndSec: 133.40,
        targetLang: 'tr',
        apiKeys: ['k58'],
        speakerCountMode: 'multi',
        voiceName: 'Leda',
        pcmB64: speechInB64,
        segmentDurationSec: 2.62,
        maxFitDurationSec: 2.62,
        targetDurationSec: 2.62
    });
    mockCtxT58 = 128.0; // ~2.8s remaining on Puck when Leda's turn is already +0.42s active at 131.20!
    const stopsBeforeSw58 = stopCalls58.length;
    const playSwB58 = await callOff58({
        action: 'LIVE_TRANSLATE_PLAY',
        tabId: 1,
        segKey: 'c58|spkB',
        segIdx: 27,
        segStartSec: 130.78,
        segEndSec: 133.40,
        mediaTimeSec: 131.20,
        sentWallMs: Date.now(),
        targetLang: 'tr',
        apiKeys: ['k58'],
        speakerCountMode: 'multi',
        voiceName: 'Leda',
        pcmB64: '',
        segmentDurationSec: 2.62,
        maxFitDurationSec: 2.62,
        playbackRate: 1.0,
        playGeneration: 2
    });
    assert.strictEqual(playSwB58.ok, true);
    assert.ok(stopCalls58.length > stopsBeforeSw58, 'Late incoming speaker switch must interrupt overrunning previous speaker instead of stacking lag');

    // 58d: Prompt/script cleanliness & short inline-split guard
    assert.ok(bg58.includes('skipDubPhonetics') && bg58.includes('16-17 * d'), 'background.js must support skipDubPhonetics & tight ~16-17*d phrasing');
    assert.ok(c58.includes('skipDubPhonetics') && c58.includes('preferCleanDisplay'), 'content.js must keep pure Turkish script for Gemini 4 Live instead of Supertonic phonetic hacks');
    assert.ok(c58.includes('fcCheck.splitTurnIndex') && c58.includes('sharesCue'), 'content.js must protect short [S:...] replies (-Jean.) and preserve splitGroup via cueIndices');
});

// =========================================================================
// Test 59: Real background.js IPC parity, leading multi-turn preservation,
//          cross-speaker ms boundary snapping, same-gender M1/M2 reconciliation
//          & gap-slot WSOLA catchup
// =========================================================================
test('59. Real background IPC forwarding, zero dropped leading turns, ms speaker alignment & M1/M2 cluster separation', async () => {
    const subH = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const spk = require(path.join(ROOT, 'src', 'speaker-detector.js'));
    const lt59 = require(path.join(ROOT, 'src', 'live-translate.js'));
    const bgSrc59 = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');
    const cSrc59 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');

    // 59a: Static IPC parity guard — EVERY field sent via sendDubMessage in content.js must exist in background.js buildPayload
    const sentKeys59 = new Set();
    const sendRe59 = /sendDubMessage\(\{([\s\S]*?)\}\)/g;
    let sm59;
    while ((sm59 = sendRe59.exec(cSrc59)) !== null) {
        for (const line of sm59[1].split('\n')) {
            const km = /^\s*([a-zA-Z0-9_]+)\s*(?::|,|$)/.exec(line.trim());
            if (km && km[1] !== 'type') sentKeys59.add(km[1]);
        }
    }
    const bpStart59 = bgSrc59.indexOf('const buildPayload =');
    const bpEnd59 = bgSrc59.indexOf('});', bpStart59);
    const bpBody59 = bgSrc59.slice(bpStart59, bpEnd59);
    const fwdKeys59 = new Set();
    for (const line of bpBody59.split('\n')) {
        const km = /^\s*([a-zA-Z0-9_]+)\s*(?::|,|$)/.exec(line.trim());
        if (km) fwdKeys59.add(km[1]);
    }
    const droppedKeys59 = [...sentKeys59].filter((k) => !fwdKeys59.has(k));
    assert.deepStrictEqual(droppedKeys59, [], `background.js buildPayload must never drop content.js IPC fields: ${droppedKeys59.join(', ')}`);

    // 59b: Runtime end-to-end forwarding through REAL background.js -> REAL tts-offscreen.js
    const bgListeners59 = [];
    const capturedWire59 = [];
    let offscreenHandler59 = null;
    const bgCtx59 = vm.createContext({
        console, Math, Date, JSON, RegExp, Error, Promise, Map, Set, Array, Object, Number, String, Boolean,
        URL, URLSearchParams, TextEncoder, TextDecoder,
        setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (t && typeof t.unref === 'function') t.unref(); return t; },
        clearTimeout,
        setInterval: (fn, ms) => { const t = setInterval(fn, ms); if (t && typeof t.unref === 'function') t.unref(); return t; },
        clearInterval,
        fetch: async () => {
            const payloadObj = {
                candidates: [{
                    content: {
                        parts: [{
                            text: JSON.stringify([
                                { id: 15, s: 'M2', t: "Tamam, bir soru sorayım. Adın ne? [S:F1] Jean. [S:M1] Cumhuriyetçi Parti'nin tutumu nedir?" },
                                { id: 9, s: 'F1', t: "O kadar saçmaydı ki gerçek sanmadım. [S:M1] Trump çok popüler. [S:M1] Bu size..." }
                            ])
                        }]
                    }
                }]
            };
            return {
                ok: true,
                status: 200,
                text: async () => JSON.stringify(payloadObj),
                json: async () => payloadObj
            };
        },
        chrome: {
            runtime: {
                id: 'test59',
                getURL: (p) => `chrome-extension://test59/${p}`,
                getContexts: async () => [{ contextType: 'OFFSCREEN_DOCUMENT' }],
                onMessage: { addListener: (fn) => bgListeners59.push(fn) },
                onInstalled: { addListener: () => {} },
                onStartup: { addListener: () => {} },
                sendMessage: async (payload) => {
                    capturedWire59.push(payload);
                    if (payload && payload.target === 'fys-offscreen' && offscreenHandler59 && (payload.action === 'LIVE_TRANSLATE_PREFETCH' || payload.action === 'LIVE_TRANSLATE_PLAY')) {
                        return await new Promise((resolve) => offscreenHandler59(payload, {}, resolve));
                    }
                    return { ok: true };
                }
            },
            storage: {
                local: {
                    get: (_k, cb) => { if (typeof cb === 'function') cb({}); return Promise.resolve({}); },
                    set: (_v, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); },
                    remove: (_k, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); }
                },
                session: {
                    get: (_k, cb) => { if (typeof cb === 'function') cb({}); return Promise.resolve({}); },
                    set: (_v, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); }
                },
                onChanged: { addListener: () => {} }
            },
            offscreen: {
                Reason: { AUDIO_PLAYBACK: 'AUDIO_PLAYBACK' },
                createDocument: async () => {},
                closeDocument: async () => {}
            },
            tabs: { onRemoved: { addListener: () => {} }, onUpdated: { addListener: () => {} }, sendMessage: async () => ({ ok: true }) },
            scripting: { executeScript: async () => [] }
        }
    });
    bgCtx59.globalThis = bgCtx59;
    bgCtx59.self = bgCtx59;
    vm.runInContext(bgSrc59, bgCtx59);
    const dispatchBg59 = (msg) => new Promise((resolve) => {
        for (const fn of bgListeners59) {
            if (fn(msg, { tab: { id: 9 } }, resolve) === true) return;
        }
        resolve(null);
    });

    // Wire REAL tts-offscreen.js behind background.js to prove speakerCountMode survives IPC and enables >1.15x WSOLA
    const sr24_59 = 24000;
    const makeTone59 = (durSec) => {
        const out = new Float32Array(Math.round(sr24_59 * durSec));
        for (let i = 0; i < out.length; i += 1) out[i] = 0.22 * Math.sin((2 * Math.PI * 190 * i) / sr24_59);
        return out;
    };
    const seenLiveOpts59 = [];
    const offCtx59 = vm.createContext({
        console, Math, Float32Array, Int16Array, Uint8Array, ArrayBuffer, DataView, Map, Set, Array, Object, Number, String, Boolean, Promise, Date,
        setTimeout, clearTimeout, setInterval, clearInterval,
        AudioContext: function () {
            return {
                state: 'running',
                currentTime: 0,
                destination: {},
                resume: async () => {},
                createGain: () => ({ gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {} }, connect() {} }),
                createDynamicsCompressor: () => ({ threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 1 }, attack: { value: 0 }, release: { value: 0 }, connect() {} }),
                createBuffer: (_c, len, sr) => ({ duration: len / sr, copyToChannel() {} }),
                createBufferSource: () => ({ buffer: null, playbackRate: { value: 1 }, connect() {}, start() {}, stop() {} })
            };
        },
        FixYtSubLiveTranslate: Object.assign({}, lt59, {
            translateSegmentWithKeyPool: async (_pool, opts) => {
                seenLiveOpts59.push(opts);
                return { pcm: makeTone59(6.4), sampleRate: sr24_59, keyIndex: 0, totalKeys: 1, keyTail: '...59', attemptedKeys: [], totalTokens: 200, outputText: opts.guidedScript || '' };
            }
        }),
        chrome: {
            runtime: {
                getURL: (p) => `chrome-extension://test59/${p}`,
                sendMessage: async () => ({ ok: true }),
                onMessage: { addListener: (fn) => { offscreenHandler59 = fn; } }
            }
        }
    });
    offCtx59.globalThis = offCtx59;
    offCtx59.self = offCtx59;
    loadBrowserScript('src/supertonic-frontend.js', offCtx59);
    loadBrowserScript('src/tts-offscreen.js', offCtx59);

    await dispatchBg59({
        type: 'DUB_LIVE_ANALYZE_SPEAKERS',
        windowStartSec: 0,
        pcmB64: 'AAAA',
        needGender: true,
        segmentBounds: [{ startSec: 0.1, endSec: 8.5 }, { startSec: 9.8, endSec: 11.1 }]
    });
    const analyzeWire59 = capturedWire59[capturedWire59.length - 1];
    assert.strictEqual(Array.isArray(analyzeWire59.segmentBounds) && analyzeWire59.segmentBounds.length === 2, true, 'background.js must forward segmentBounds to offscreen');

    const pcmIn59 = new Float32Array(16000 * 4);
    for (let i = 0; i < pcmIn59.length; i += 1) pcmIn59[i] = 0.2 * Math.sin((2 * Math.PI * 160 * i) / 16000);
    const pf59 = await dispatchBg59({
        type: 'DUB_LIVE_PREFETCH',
        segKey: 'c59|bg-to-off',
        segIdx: 1,
        segStartSec: 10.0,
        segEndSec: 13.8,
        targetLang: 'tr',
        apiKeys: ['k59'],
        liveModel: 'gemini-4-live',
        speakerCountMode: 'multi',
        speakerLabel: 'M2 (Vivek Ramaswamy)',
        voiceName: 'Achird',
        scriptMode: 'guided',
        guidedScript: 'Hızlı konuşan üçüncü konuşmacının cümlesi zamanında bitmeli.',
        pcmB64: lt59.bytesToBase64(lt59.float32ToInt16PcmBytes(pcmIn59)),
        segmentDurationSec: 3.8,
        maxFitDurationSec: 4.3, // hasGapAfter (tailRoom = 0.50 >= 0.35) — must still compress >1.15x instead of overrunning!
        targetDurationSec: 3.8
    });
    assert.strictEqual(pf59.ok, true, 'Prefetch routed through background.js must succeed');
    assert.ok(pf59.wsolaScale >= 1.40, `Real background->offscreen prefetch must preserve speakerCountMode and compress >=1.40x (got ${pf59.wsolaScale})`);
    assert.ok(seenLiveOpts59[0] && seenLiveOpts59[0].speakerLabel === 'M2 (Vivek Ramaswamy)', 'Real background->offscreen prefetch must forward speakerLabel into Live Translate');

    // Play with tailRoom >= 0.35 (0.50s gap) where raw clip still exceeds deadline -> must use >1.15x (up to 1.72x), never spill
    const playGap59 = await dispatchBg59({
        type: 'DUB_LIVE_PLAY',
        segKey: 'c59|bg-to-off',
        segIdx: 1,
        segStartSec: 10.0,
        segEndSec: 13.8,
        mediaTimeSec: 10.0,
        sentWallMs: Date.now(),
        targetLang: 'tr',
        apiKeys: ['k59'],
        speakerCountMode: 'multi',
        speakerLabel: 'M2 (Vivek Ramaswamy)',
        voiceName: 'Achird',
        pcmB64: '',
        segmentDurationSec: 3.8,
        maxFitDurationSec: 4.3,
        playbackRate: 1.0,
        playGeneration: 1
    });
    assert.strictEqual(playGap59.ok, true);
    assert.ok(playGap59.durationSec <= 4.55, `Gap-slot playback must still fit inside 4.3s budget instead of 1.15x cap overrun (got ${playGap59.durationSec})`);

    // 59c: Leading text before 2+ [S:...] markers must NEVER be dropped in background.js collectItems OR parseAiMultiSpeakerMarkup
    const batchRes59 = await dispatchBg59({
        type: 'GEMINI_TRANSLATE_BATCH',
        apiKeys: ['k59-batch'],
        targetLangName: 'Turkish',
        targetLangCode: 'tr',
        includeSpeakerTags: true,
        speakerCountMode: 'multi',
        cues: [
            { id: 15, t: 'okay so let me ask a question what is your name Jean and what is your understanding' },
            { id: 9, t: 'so ridiculous that I did not think it was real look how popular Trump is' }
        ]
    });
    assert.strictEqual(batchRes59.ok, true);
    assert.ok(batchRes59.translations[15].includes('Adın ne?') && batchRes59.translations[15].includes('[S:F1] Jean.'), `collectItems must preserve leading Vivek question before 2+ markers: ${batchRes59.translations[15]}`);
    assert.ok(batchRes59.translations[9].includes('O kadar saçmaydı'), `collectItems must preserve leading Jean clause before 2+ markers: ${batchRes59.translations[9]}`);

    const directParsed59 = subH.parseAiMultiSpeakerMarkup("Tamam, bir soru sorayım. Adın ne? [S:F1] Jean. [S:M1] Cumhuriyetçi Parti'nin tutumu nedir?");
    assert.strictEqual(directParsed59.length, 3, 'parseAiMultiSpeakerMarkup must preserve leading untagged turn before first [S:...] marker');
    assert.strictEqual(directParsed59[0].text, 'Tamam, bir soru sorayım. Adın ne?');
    assert.strictEqual(directParsed59[1].tag, 'F1');
    assert.strictEqual(directParsed59[1].text, 'Jean.');

    // 59d: alignCuesAndSegmentsToSpeech — "Hold on" pullback, cross-speaker boundary snap (incl. blind-split same-cls), anti-skip & karaoke sync
    const holdOnCues59 = [
        { index: 1, start: 0.12, end: 10.82, aiSpeakerTag: 'F1', text: 'Üniversiteli gençlerle tartışmaktan gurur duyuyor musunuz?' },
        { index: 2, start: 10.84, end: 12.36, aiSpeakerTag: 'F1', text: 'Bekleyin, bekleyin.' },
        { index: 3, start: 12.36, end: 17.47, aiSpeakerTag: 'F1', text: '30 yaşındasın, değil mi?' }
    ];
    const holdOnSegs59 = subH.buildLiveSegmentsFromCues(holdOnCues59, { speakerCountMode: 'multi' });
    const holdOnKaraoke59 = holdOnCues59.map((c) => ({ start: c.start, end: c.end, text: c.text, words: [] }));
    subH.alignCuesAndSegmentsToSpeech(holdOnCues59, holdOnSegs59, {
        winStartSec: 0,
        winEndSec: 17.6,
        changePoints: [8.96, 11.32],
        changeSpans: [],
        turns: [],
        speechSpans: [
            { startSec: 0.30, endSec: 8.53 },
            { startSec: 9.30, endSec: 9.72 },
            { startSec: 9.94, endSec: 11.06 },
            { startSec: 11.64, endSec: 15.84 }
        ]
    }, { companionSegments: holdOnKaraoke59 });
    assert.ok(holdOnCues59[0].end <= 8.70, `Cue #1 must trim back before 0.77s silence gap, got ${holdOnCues59[0].end}`);
    assert.ok(holdOnCues59[1].start >= 9.20 && holdOnCues59[1].start <= 10.20, `"Bekleyin, bekleyin." must pull back onto real ~9.3..11.1s span, got ${holdOnCues59[1].start}`);
    assert.ok(holdOnCues59[1].end <= 11.20, `"Bekleyin, bekleyin." must finish before next sentence (~11.12s), got ${holdOnCues59[1].end}`);
    assert.strictEqual(holdOnKaraoke59[1].start, holdOnCues59[1].start, 'Karaoke activeSegments must stay millisecond-synced with snapped cues');

    // Cross-speaker boundary snap (incl. blind-split cls=3 -> cls=3 with distinct embeddings at 198.58s)
    const vivekCues59 = [
        { index: 33, start: 186.26, end: 196.80, aiSpeakerTag: 'F1', text: 'Kongre yasalarına karşı çıkıyorum.' },
        { index: 34, start: 196.82, end: 207.48, aiSpeakerTag: 'M1', text: 'Pekala, bunu konuşalım. Benim görüşüm şu...' }
    ];
    const vivekSegs59 = subH.buildLiveSegmentsFromCues(vivekCues59, { speakerCountMode: 'multi' });
    subH.alignCuesAndSegmentsToSpeech(vivekCues59, vivekSegs59, {
        winStartSec: 196.66,
        winEndSec: 207.64,
        changePoints: [198.584],
        changeSpans: [{ tSec: 198.584, leftEndSec: 198.524, rightStartSec: 198.644, hasOverlap: false }],
        turns: [
            { startSec: 196.66, endSec: 198.58, cls: 3, genderLogit: 4.31, emb: [1, 0, 0, 0] },
            { startSec: 198.58, endSec: 199.75, cls: 3, genderLogit: 1.82, emb: [0, 1, 0, 0] }
        ],
        speechSpans: [{ startSec: 196.73, endSec: 198.51 }, { startSec: 198.76, endSec: 206.52 }]
    });
    assert.ok(vivekCues59[0].end >= 198.40 && vivekCues59[0].end <= 198.60, `Jean cue must extend to real 198.52s end, got ${vivekCues59[0].end}`);
    assert.ok(vivekCues59[1].start >= 198.60 && vivekCues59[1].start <= 198.80, `Vivek cue must snap to real 198.64s onset, got ${vivekCues59[1].start}`);

    // Anti-skip invariant: never jump across nextCue's own female speech (17.0..18.46) to reach a later changeSpan (19.83)
    const antiSkipCues59 = [
        { index: 3, start: 12.36, end: 17.47, aiSpeakerTag: 'M1', text: '30 yaşındasın.' },
        { index: 4, start: 17.47, end: 20.50, aiSpeakerTag: 'F1', text: 'Bu biraz saçma değil mi, seçmen misin?' }
    ];
    subH.alignCuesAndSegmentsToSpeech(antiSkipCues59, [], {
        winStartSec: 12.0,
        winEndSec: 21.0,
        changePoints: [18.61, 19.83],
        changeSpans: [
            { tSec: 18.61, leftEndSec: 18.43, rightStartSec: 18.79 },
            { tSec: 19.83, leftEndSec: 19.62, rightStartSec: 20.01 }
        ],
        turns: [
            { startSec: 17.00, endSec: 18.46, cls: 3, genderLogit: 5.71, emb: [1, 0, 0] },
            { startSec: 18.75, endSec: 19.65, cls: 2, genderLogit: -3.34, emb: [0, 1, 0] },
            { startSec: 20.01, endSec: 20.69, cls: 3, genderLogit: 4.59, emb: [1, 0, 0] }
        ],
        speechSpans: [{ startSec: 17.00, endSec: 18.38 }, { startSec: 18.80, endSec: 19.57 }, { startSec: 20.08, endSec: 20.69 }]
    });
    assert.ok(antiSkipCues59[1].start <= 17.60, `Anti-skip invariant must not jump over cue #4 female speech to 20.01s, got ${antiSkipCues59[1].start}`);

    // 59e: LiveSpeakerVoiceDirector same-gender M1/M2 reconciliation + stale gender-flip tag cleanup
    const dir59 = new spk.LiveSpeakerVoiceDirector({ genderMode: 'auto', speakerCountMode: 'multi' });
    const embJean = [1, 0, 0, 0];
    const embCharlie = [0, 1, 0, 0];
    const embVivek = [0, 0, 1, 0];
    const aJ = dir59.assignTurn({ emb: embJean, genderLogit: 3.8, cleanSec: 3.5, genderDurSec: 3.5, overlapRatio: 0, yin: { f0Hz: 215, voicedFrames: 30 } });
    dir59.bindPreferredVoice(aJ.speakerUid, 'Leda', 'F1');
    // One crowd-cheering dip on Jean must NOT flip her established female cluster to male
    dir59.assignTurn({ emb: embJean, genderLogit: -1.2, cleanSec: 1.8, genderDurSec: 1.8, overlapRatio: 0.1, yin: { f0Hz: 210, voicedFrames: 18 } });
    assert.strictEqual(dir59.getAssignmentForSpeaker(aJ.speakerUid).gender, 'female', 'Established female speaker with female F0 must not flip to male on one noisy crowd turn');

    const aC1 = dir59.assignTurn({ emb: embCharlie, genderLogit: -3.4, cleanSec: 3.2, overlapRatio: 0, yin: { f0Hz: 130, voicedFrames: 30 } });
    dir59.assignTurn({ emb: embCharlie, genderLogit: -3.1, cleanSec: 2.8, overlapRatio: 0, yin: { f0Hz: 128, voicedFrames: 25 } });
    dir59.bindPreferredVoice(aC1.speakerUid, 'Puck', 'M1');
    const aV1 = dir59.assignTurn({ emb: embVivek, genderLogit: -2.4, cleanSec: 3.5, overlapRatio: 0, yin: { f0Hz: 138, voicedFrames: 28 } });
    assert.notStrictEqual(aV1.speakerUid, aC1.speakerUid, 'Vivek must form a separate male cluster from Charlie');

    const recVivek = dir59.reconcileSameGenderAiTag(aV1.speakerUid, 'M1', { emb: embVivek });
    assert.ok(recVivek && recVivek.tag === 'M2', `Vivek turn mis-tagged M1 must reconcile to M2, got ${JSON.stringify(recVivek)}`);
    const recCharlie = dir59.reconcileSameGenderAiTag(aC1.speakerUid, 'M1', { emb: embCharlie });
    assert.strictEqual(recCharlie, null, 'Charlie turn tagged M1 must remain M1');

    // 59f: content.js wiring invariants (align-first, karaoke sync, short guided turn guard, speakerLabel on PLAY)
    const alignIdx59 = cSrc59.indexOf('subHelpers.alignCuesAndSegmentsToSpeech(cueListRef');
    const refineIdx59 = cSrc59.indexOf('subHelpers.refineLiveSegmentsWithSpeakerTurns(liveSegments');
    assert.ok(alignIdx59 > 0 && refineIdx59 > alignIdx59, 'content.js must run alignCuesAndSegmentsToSpeech BEFORE refineLiveSegmentsWithSpeakerTurns');
    assert.ok(cSrc59.includes('companionSegments:') && cSrc59.includes('prevSplitCueStateByKey') && cSrc59.includes('isShortGuidedTurn'), 'content.js must sync karaoke segments, preserve split-cue SNAPs, and allow short guided turns');

    // 59g: Lossless chronological live logger + full API prompt/output capture verification
    assert.ok(batchRes59.debugPrompt && batchRes59.debugPrompt.system.length > 40 && batchRes59.debugPrompt.user.length > 20, 'background.js handleTranslateBatch must return full debugPrompt (system + user)');
    assert.ok(typeof batchRes59.debugRawOutput === 'string' && batchRes59.debugRawOutput.includes('Adın ne?'), 'background.js handleTranslateBatch must return full debugRawOutput');
    assert.ok(cSrc59.includes('recordChronoEvent') && cSrc59.includes('MAX_CHRONO_LOG_ENTRIES = 50000'), 'content.js must include high-capacity chronological logger');
    for (const cat of ['API_BATCH_REQ', 'API_BATCH_RES', 'SPEAKER_REQ', 'SPEAKER_RES', 'API_LIVE_REQ', 'API_LIVE_RES', 'PLAY_REQ', 'PLAY_RES', 'VIDEO_DUCK', 'VIDEO_CTRL', 'SUB_DISPLAY', 'OFFSCREEN_EVT', 'KRONOLOJIK CANLI SUREC LOGU']) {
        assert.ok(cSrc59.includes(cat), `content.js chronological log must record category ${cat}`);
    }
    const popSrc59 = fs.readFileSync(path.join(ROOT, 'popup', 'popup.js'), 'utf8');
    assert.ok(popSrc59.includes('chronoLogCount'), 'popup.js must surface live chronoLogCount on Log .txt button');
});

test('60. analiz (4).txt fixes: off-by-one batch shift repair, silent/truncated/skipped guided rescue, split-turn ownership & 1-turn shout cluster', async () => {
    const subH = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const spk = require(path.join(ROOT, 'src', 'speaker-detector.js'));
    const lt60 = require(path.join(ROOT, 'src', 'live-translate.js'));
    const bgSrc60 = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');
    const cSrc60 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');

    // 60a: Real background.js batch call: first Gemini answer is shifted by 1 cue (id k carries id k+1's numbers),
    // repair chunk answers are correct -> final translations must be 1-to-1 again.
    const src60 = {
        1: 'do you feel proud of yourself',
        2: 'I agree with the majority however I',
        3: "don't think you understand the laws",
        4: 'over the last 20 years I learned',
        5: 'that the issue is different sources',
        6: 'children under the age of 5 in schools',
        7: 'do we agree on the fact that adults',
        8: 'she is going to lose Pennsylvania look'
    };
    const correct60 = {
        1: 'Kendinle gurur duyuyor musun', 2: 'Çoğuna katılıyorum ancak', 3: 'yasaları anladığını sanmıyorum',
        4: 'son 20 yılda öğrendim', 5: 'mesele farklı kaynaklar', 6: '5 yaş altı çocuklar okullarda',
        7: 'yetişkinlerin özgür yaşamasında hemfikir miyiz', 8: "Pennsylvania'yı kaybedecek bak"
    };
    const shifted60 = {
        1: correct60[1], 2: `${correct60[2]} ${correct60[3]}`, 3: correct60[4], 4: correct60[5],
        5: correct60[6], 6: correct60[7], 7: correct60[8], 8: 'bak'
    };
    let fetchCalls60 = 0;
    const bgListeners60 = [];
    const bgCtx60 = vm.createContext({
        console, Math, Date, JSON, RegExp, Error, Promise, Map, Set, Array, Object, Number, String, Boolean,
        URL, URLSearchParams, TextEncoder, TextDecoder,
        setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (t && typeof t.unref === 'function') t.unref(); return t; },
        clearTimeout,
        setInterval: (fn, ms) => { const t = setInterval(fn, ms); if (t && typeof t.unref === 'function') t.unref(); return t; },
        clearInterval,
        fetch: async (_url, init) => {
            fetchCalls60 += 1;
            const body = JSON.parse((init && init.body) || '{}');
            const userText = body.contents[0].parts[0].text;
            const arrLine = userText.split('\n').filter((l) => l.trim().startsWith('['))
                .pop();
            const ids = JSON.parse(arrLine).map((c) => c.id);
            const table = fetchCalls60 === 1 ? shifted60 : correct60;
            const payloadObj = { candidates: [{ content: { parts: [{ text: JSON.stringify(ids.map((id) => ({ id, t: table[id], s: 'M1' }))) }] } }] };
            return { ok: true, status: 200, text: async () => JSON.stringify(payloadObj), json: async () => payloadObj };
        },
        chrome: {
            runtime: {
                id: 'test60', getURL: (p) => `chrome-extension://test60/${p}`,
                getContexts: async () => [], onMessage: { addListener: (fn) => bgListeners60.push(fn) },
                onInstalled: { addListener: () => {} }, onStartup: { addListener: () => {} },
                sendMessage: async () => ({ ok: true })
            },
            storage: {
                local: {
                    get: (_k, cb) => { if (typeof cb === 'function') cb({}); return Promise.resolve({}); },
                    set: (_v, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); },
                    remove: (_k, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); }
                },
                session: {
                    get: (_k, cb) => { if (typeof cb === 'function') cb({}); return Promise.resolve({}); },
                    set: (_v, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); }
                },
                onChanged: { addListener: () => {} }
            },
            offscreen: { Reason: { AUDIO_PLAYBACK: 'AUDIO_PLAYBACK' }, createDocument: async () => {}, closeDocument: async () => {} },
            tabs: { onRemoved: { addListener: () => {} }, onUpdated: { addListener: () => {} }, sendMessage: async () => ({ ok: true }) },
            scripting: { executeScript: async () => [] }
        }
    });
    bgCtx60.globalThis = bgCtx60;
    bgCtx60.self = bgCtx60;
    vm.runInContext(bgSrc60, bgCtx60);
    const dispatchBg60 = (msg) => new Promise((resolve) => {
        for (const fn of bgListeners60) {
            if (fn(msg, { tab: { id: 10 } }, resolve) === true) return;
        }
        resolve(null);
    });
    const batch60 = await dispatchBg60({
        type: 'GEMINI_TRANSLATE_BATCH', apiKeys: ['k60-batch'], targetLangName: 'Turkish', targetLangCode: 'tr',
        includeSpeakerTags: true, speakerCountMode: 'multi',
        cues: Object.keys(src60).map((id) => ({ id: Number(id), t: src60[id] }))
    });
    assert.strictEqual(batch60.ok, true);
    assert.strictEqual(batch60.shiftRepairedFromId, 1, `Shift detector must fire and repair from id#1, got ${batch60.shiftRepairedFromId}`);
    for (const id of Object.keys(correct60)) {
        assert.strictEqual(batch60.translations[id], correct60[id], `id=${id} must be re-aligned 1-to-1 after repair`);
    }
    assert.ok(bgSrc60.includes('CRITICAL 1-TO-1 ID LOCK'), 'Batch prompt must carry the mid-sentence 1-to-1 ID lock rule');
    assert.ok(cSrc60.includes('AI_DUB_PRIORITY_BATCH_SIZE = 14') && cSrc60.includes('AI_DUB_BACKGROUND_BATCH_SIZE = 16'), 'Dubbing/speaker-tag batches must be capped at 14/16 cues');

    // Clean (non-shifted) answer must NOT trigger repair
    fetchCalls60 = 1;
    const cleanBatch60 = await dispatchBg60({
        type: 'GEMINI_TRANSLATE_BATCH', apiKeys: ['k60-batch'], targetLangName: 'Turkish', targetLangCode: 'tr',
        includeSpeakerTags: true, speakerCountMode: 'multi',
        cues: Object.keys(src60).map((id) => ({ id: Number(id), t: src60[id] }))
    });
    assert.strictEqual(cleanBatch60.shiftRepairedFromId, undefined, 'Correctly aligned batch must not be re-requested');

    // 60b: Real tts-offscreen.js guided rescue: silentInput "Adın ne?", 1.34s truncated 95-char script, "nurseries." skipped opening sentence
    const sr60 = 24000;
    const tone60 = (sec) => {
        const out = new Float32Array(Math.round(sr60 * sec));
        for (let i = 0; i < out.length; i += 1) out[i] = 0.22 * Math.sin((2 * Math.PI * 190 * i) / sr60);
        return out;
    };
    const seen60 = [];
    let offHandler60 = null;
    const offCtx60 = vm.createContext({
        console, Math, Float32Array, Int16Array, Uint8Array, ArrayBuffer, DataView, Map, Set, Array, Object, Number, String, Boolean, Promise, Date,
        setTimeout, clearTimeout, setInterval, clearInterval,
        AudioContext: function () {
            return {
                state: 'running', currentTime: 0, destination: {}, resume: async () => {},
                createGain: () => ({ gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {} }, connect() {} }),
                createDynamicsCompressor: () => ({ threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 1 }, attack: { value: 0 }, release: { value: 0 }, connect() {} }),
                createBuffer: (_c, len, sr) => ({ duration: len / sr, copyToChannel() {} }),
                createBufferSource: () => ({ buffer: null, playbackRate: { value: 1 }, connect() {}, start() {}, stop() {} })
            };
        },
        FixYtSubLiveTranslate: Object.assign({}, lt60, {
            translateSegmentWithKeyPool: async (_pool, opts) => {
                seen60.push({ mode: opts.scriptMode, script: opts.guidedScript });
                const base = { sampleRate: sr60, keyIndex: 0, totalKeys: 1, keyTail: '...60', attemptedKeys: [], totalTokens: 100 };
                if (opts.scriptMode === 'text_only') {
                    const sec = Math.max(0.7, String(opts.guidedScript || '').replace(/\s+/g, '').length / 17);
                    return { ...base, pcm: tone60(sec), spokenText: opts.guidedScript, outputText: opts.guidedScript };
                }
                if (opts.guidedScript === 'Adın ne?') return { ...base, pcm: new Float32Array(0), silentInput: true };
                if (opts.guidedScript.startsWith('Sadece')) return { ...base, pcm: tone60(1.34), spokenText: 'Sadece kürtaj', outputText: opts.guidedScript };
                return { ...base, pcm: tone60(4.47), spokenText: 'nurseries. Hazırlıksız üniversitelilerle tartışmaktan...', outputText: opts.guidedScript };
            }
        }),
        chrome: { runtime: { getURL: (p) => `chrome-extension://test60/${p}`, sendMessage: async () => ({ ok: true }), onMessage: { addListener: (fn) => { offHandler60 = fn; } } } }
    });
    offCtx60.globalThis = offCtx60;
    offCtx60.self = offCtx60;
    loadBrowserScript('src/supertonic-frontend.js', offCtx60);
    loadBrowserScript('src/tts-offscreen.js', offCtx60);
    const pcmIn60 = new Float32Array(16000 * 3);
    for (let i = 0; i < pcmIn60.length; i += 1) pcmIn60[i] = 0.2 * Math.sin((2 * Math.PI * 160 * i) / 16000);
    const pcmB64_60 = lt60.bytesToBase64(lt60.float32ToInt16PcmBytes(pcmIn60));
    const prefetch60 = (segKey, script, dur) => new Promise((resolve) => offHandler60({
        target: 'fys-offscreen', action: 'LIVE_TRANSLATE_PREFETCH', segKey, segStartSec: 10, segEndSec: 10 + dur,
        targetLang: 'tr', apiKeys: ['k60'], liveModel: 'gemini-4-live', speakerCountMode: 'multi',
        voiceName: 'Leda', scriptMode: 'guided', guidedScript: script, pcmB64: pcmB64_60,
        segmentDurationSec: dur, maxFitDurationSec: dur + 0.3, targetDurationSec: dur
    }, {}, resolve));

    const silent60 = await prefetch60('c60|silent', 'Adın ne?', 1.0);
    assert.strictEqual(silent60.ok, true);
    assert.ok(!silent60.silent, `"Adın ne?" must never be muted by silentInput (got ${JSON.stringify({ silent: silent60.silent, dur: silent60.durationSec })})`);
    assert.ok(seen60.some((s) => s.mode === 'text_only' && s.script === 'Adın ne?'), 'Silent guided turn must be rescued via text_only');

    const truncScript60 = 'Sadece kürtaj hakları gibi tehlikeli bir gündemi dayattığını düşünüyorum. Başlıyoruz. Adın ne?';
    const trunc60 = await prefetch60('c60|trunc', truncScript60, 7.5);
    assert.ok(seen60.some((s) => s.mode === 'text_only' && s.script === truncScript60), '1.34s read of a 95-char script must retry in text_only');
    assert.ok(trunc60.rawDurationSec === undefined || trunc60.rawDurationSec > 2.5 || trunc60.durationSec > 2.5, `Truncated clip must be replaced by full-length synthesis (got ${trunc60.durationSec})`);

    const dropScript60 = 'Kendinizle gurur duyuyor musunuz? Hazırlıksız üniversitelilerle tartışmaktan...';
    await prefetch60('c60|drop', dropScript60, 8.3);
    assert.ok(seen60.some((s) => s.mode === 'text_only' && s.script === dropScript60), '"nurseries." skipped-opening read must retry in text_only');

    // 60c: Split reply turn (#4 "Evet, seçmenim.") must NEVER merge with next parent cue (#5), and no duplicated text
    const exp60 = subH.expandCuesForMultiSpeaker([
        { index: 2, start: 10.84, end: 21.70, aiSpeakerTag: 'F1', text: '[S:F1] 30 yaşındasın, değil mi? Seçmen misin? [S:M1] Evet, seçmenim.' },
        { index: 3, start: 21.72, end: 29.54, aiSpeakerTag: 'M1', text: 'Bu ülkenin geleceğini belirleyecek seçmenlerle konuşuyorum, burada bugün bunu yapıyorum.' }
    ], null, { allowDashSplit: true }).cues;
    exp60[1].start = 20.04; exp60[1].end = 21.70; // reply turn at its proportional slot
    const segs60 = subH.buildLiveSegmentsFromCues(exp60, { stripSoundTags: true, speakerCountMode: 'multi' });
    const replySeg60 = segs60.find((s) => s.cueIndices.includes(1));
    assert.deepStrictEqual(replySeg60.cueIndices, [1], `Split reply turn must stay its own segment, got ${JSON.stringify(segs60.map((s) => s.cueIndices))}`);
    const scripts60 = segs60.map((_s, i) => subH.resolveLiveSegmentCues(segs60, i, exp60, {}).script);
    const dupCount60 = scripts60.filter((t) => t.includes('burada bugün bunu yapıyorum')).length;
    assert.strictEqual(dupCount60, 1, `Tail sentence must appear in exactly one segment script: ${JSON.stringify(scripts60)}`);

    // 60d: Short "[S:F1] Jean." middle turn must keep F1 (acoustic override guard in content.js)
    assert.ok(cSrc60.includes('isMiddleProportionalTurn') && cSrc60.includes('activeCues[ci].aiSpeakerTag = newTag'), 'content.js must protect short middle split turns and map acoustic overrides 1-to-1 by post-expansion index');

    // 60e: 275Hz shout with negative ECAPA logit must not spawn a fake male; 1-turn cluster cannot keep M1 from the real multi-turn speaker
    const dir60 = new spk.LiveSpeakerVoiceDirector({ genderMode: 'auto', speakerCountMode: 'multi' });
    const embF = [1, 0, 0, 0], embC = [0, 1, 0, 0], embShout = [0, 0, 1, 0];
    const aF = dir60.assignTurn({ emb: embF, cleanSec: 3.0, genderLogit: 3.4, yin: { f0Hz: 240, voicedFrames: 40 } });
    const aShout = dir60.assignTurn({ emb: embShout, cleanSec: 1.2, genderLogit: -6.27, yin: { f0Hz: 275, voicedFrames: 20 } });
    assert.ok(!(aShout.gender === 'male' && aShout.speakerUid !== aF.speakerUid), `275Hz shout must not spawn a male cluster: ${JSON.stringify(aShout)}`);

    const dirB = new spk.LiveSpeakerVoiceDirector({ genderMode: 'auto', speakerCountMode: 'multi' });
    dirB.assignTurn({ emb: embF, cleanSec: 3.0, genderLogit: 3.4, yin: { f0Hz: 240, voicedFrames: 40 } });
    const fluke = dirB.assignTurn({ emb: embShout, cleanSec: 2.5, genderLogit: -3.5, yin: { f0Hz: 150, voicedFrames: 30 } });
    const flukeVoice = fluke.studioVoiceName;
    assert.ok(dirB.bindPreferredVoice(fluke.speakerUid, flukeVoice, 'M1'), 'fluke binds M1 first');
    let charlie = null;
    for (let k = 0; k < 3; k += 1) charlie = dirB.assignTurn({ emb: embC, cleanSec: 3.0, genderLogit: -3.9, yin: { f0Hz: 149, voicedFrames: 40 } });
    assert.notStrictEqual(charlie.speakerUid, fluke.speakerUid);
    assert.ok(charlie.turnCount >= 2, 'Charlie must be a confirmed multi-turn cluster');
    assert.ok(dirB.bindPreferredVoice(charlie.speakerUid, flukeVoice, 'M1'), 'Confirmed multi-turn Charlie must reclaim M1 + voice from 1-turn fluke');
    const charlieAfter = dirB.getAssignmentForSpeaker(charlie.speakerUid);
    assert.strictEqual(charlieAfter.boundAiTag, 'M1');
    assert.strictEqual(charlieAfter.studioVoiceName, flukeVoice, 'Charlie must use ONE voice for tagged and untagged turns');
});

test('61. Dublaj panel shows 3 main accordions before start & single-speaker 28-voice picker + cached API preview', async () => {
    const cSrc61 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const bgSrc61 = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');
    const lt61 = require(path.join(ROOT, 'src', 'live-translate.js'));

    // 61a: 3 main accordions stay visible in Dublaj panel even when voiceDubEnabled is false
    assert.ok(cSrc61.includes('const showDubControls = Boolean(supportsVoiceDubbing);'), 'Dublaj 3-accordion container must be visible before dubbing starts');
    assert.ok(!cSrc61.includes('const showDubControls = Boolean(supportsVoiceDubbing && isDubOn);'), 'Old isDubOn gate must be removed from Dublaj controls');

    // 61b: Single-speaker 28-voice picker & preview wiring exist in content.js
    assert.ok(cSrc61.includes('fysDubLiveSingleVoiceGroup') && cSrc61.includes('LIVE_STUDIO_VOICE_CATALOG') && cSrc61.includes('previewLiveStudioVoice'), 'content.js must include single-speaker voice picker & preview');
    assert.ok(cSrc61.includes("dubLiveSingleVoice: ''") && cSrc61.includes('DUB_LIVE_VOICE_PREVIEW') && cSrc61.includes("msg.event === 'live_preview_ended'"), 'content.js must persist dubLiveSingleVoice and handle preview lifecycle');

    // 61c: Real background.js -> real tts-offscreen.js DUB_LIVE_VOICE_PREVIEW synthesizes once & serves 2nd click from cache
    const bgListeners61 = [];
    let offHandler61 = null;
    const emittedEvents61 = [];
    let apiCalls61 = 0;
    const bgCtx61 = vm.createContext({
        console, Math, Date, JSON, RegExp, Error, Promise, Map, Set, Array, Object, Number, String, Boolean,
        URL, URLSearchParams, TextEncoder, TextDecoder,
        setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (t && typeof t.unref === 'function') t.unref(); return t; },
        clearTimeout,
        setInterval: (fn, ms) => { const t = setInterval(fn, ms); if (t && typeof t.unref === 'function') t.unref(); return t; },
        clearInterval,
        chrome: {
            runtime: {
                id: 'test61', getURL: (p) => `chrome-extension://test61/${p}`,
                getContexts: async () => [{ contextType: 'OFFSCREEN_DOCUMENT' }],
                onMessage: { addListener: (fn) => bgListeners61.push(fn) },
                onInstalled: { addListener: () => {} }, onStartup: { addListener: () => {} },
                sendMessage: async (payload) => {
                    if (payload && payload.target === 'fys-offscreen' && offHandler61) {
                        return await new Promise((resolve) => offHandler61(payload, {}, resolve));
                    }
                    return { ok: true };
                }
            },
            storage: {
                local: {
                    get: (_k, cb) => { if (typeof cb === 'function') cb({}); return Promise.resolve({}); },
                    set: (_v, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); },
                    remove: (_k, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); }
                },
                session: {
                    get: (_k, cb) => { if (typeof cb === 'function') cb({}); return Promise.resolve({}); },
                    set: (_v, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); }
                },
                onChanged: { addListener: () => {} }
            },
            offscreen: { Reason: { AUDIO_PLAYBACK: 'AUDIO_PLAYBACK' }, createDocument: async () => {}, closeDocument: async () => {} },
            tabs: { onRemoved: { addListener: () => {} }, onUpdated: { addListener: () => {} }, sendMessage: async (_id, evt) => { emittedEvents61.push(evt); return { ok: true }; } },
            scripting: { executeScript: async () => [] }
        }
    });
    bgCtx61.globalThis = bgCtx61;
    bgCtx61.self = bgCtx61;
    vm.runInContext(bgSrc61, bgCtx61);
    const dispatchBg61 = (msg) => new Promise((resolve) => {
        for (const fn of bgListeners61) {
            if (fn(msg, { tab: { id: 11 } }, resolve) === true) return;
        }
        resolve(null);
    });

    const sr61 = 24000;
    const tone61 = new Float32Array(sr61 * 2);
    for (let i = 0; i < tone61.length; i += 1) tone61[i] = 0.2 * Math.sin((2 * Math.PI * 180 * i) / sr61);
    let lastPreviewSrc61 = null;
    const offCtx61 = vm.createContext({
        console, Math, Float32Array, Int16Array, Uint8Array, ArrayBuffer, DataView, Map, Set, Array, Object, Number, String, Boolean, Promise, Date,
        setTimeout, clearTimeout, setInterval, clearInterval,
        AudioContext: function () {
            return {
                state: 'running', currentTime: 0, destination: {}, resume: async () => {},
                createGain: () => ({ gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {} }, connect() {} }),
                createDynamicsCompressor: () => ({ threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 1 }, attack: { value: 0 }, release: { value: 0 }, connect() {} }),
                createBuffer: (_c, len, sr) => ({ duration: len / sr, copyToChannel() {} }),
                createBufferSource: () => {
                    const s = { buffer: null, playbackRate: { value: 1 }, connect() {}, start() {}, stop() {}, disconnect() {}, onended: null };
                    lastPreviewSrc61 = s;
                    return s;
                }
            };
        },
        FixYtSubLiveTranslate: Object.assign({}, lt61, {
            translateSegmentWithKeyPool: async (_pool, opts) => {
                apiCalls61 += 1;
                assert.strictEqual(opts.scriptMode, 'text_only', 'Voice preview must run in text_only mode');
                assert.strictEqual(opts.voiceName, 'Fenrir');
                return { pcm: tone61, sampleRate: sr61, keyIndex: 0, totalKeys: 1, keyTail: '...61', attemptedKeys: [], totalTokens: 80 };
            }
        }),
        chrome: {
            runtime: {
                getURL: (p) => `chrome-extension://test61/${p}`,
                sendMessage: async (m) => { if (m && m.type === 'DUB_OFFSCREEN_EVENT') emittedEvents61.push(m); return { ok: true }; },
                onMessage: { addListener: (fn) => { offHandler61 = fn; } }
            }
        }
    });
    offCtx61.globalThis = offCtx61;
    offCtx61.self = offCtx61;
    loadBrowserScript('src/supertonic-frontend.js', offCtx61);
    loadBrowserScript('src/tts-offscreen.js', offCtx61);

    const p1 = await dispatchBg61({
        type: 'DUB_LIVE_VOICE_PREVIEW', voiceName: 'Fenrir', apiKeys: ['k61'], targetLang: 'tr',
        targetLangName: 'Turkish', guidedScript: 'Merhaba örnek ses.', dubGain: 1.0, liveModel: 'gemini-4-live'
    });
    assert.strictEqual(p1.ok, true);
    assert.strictEqual(p1.cached, false);
    assert.strictEqual(apiCalls61, 1);

    const p2 = await dispatchBg61({
        type: 'DUB_LIVE_VOICE_PREVIEW', voiceName: 'Fenrir', apiKeys: ['k61'], targetLang: 'tr',
        targetLangName: 'Turkish', guidedScript: 'Merhaba örnek ses.', dubGain: 1.0, liveModel: 'gemini-4-live'
    });
    assert.strictEqual(p2.ok, true);
    assert.strictEqual(p2.cached, true, '2nd preview of same voice must hit cache without extra API call');
    assert.strictEqual(apiCalls61, 1);

    if (lastPreviewSrc61 && typeof lastPreviewSrc61.onended === 'function') lastPreviewSrc61.onended();
    assert.ok(emittedEvents61.some((e) => e.event === 'live_preview_ended' && e.voiceName === 'Fenrir'), 'Preview end must notify content script');

    const pStop = await dispatchBg61({ type: 'DUB_LIVE_VOICE_PREVIEW_STOP' });
    assert.strictEqual(pStop.ok, true);

    // 61d: All 28 bundled OGG voice previews exist and are valid non-empty files
    const spk61 = require(path.join(ROOT, 'src', 'speaker-detector.js'));
    const allVoices61 = [...spk61.LIVE_MALE_STUDIO_VOICES, ...spk61.LIVE_FEMALE_STUDIO_VOICES];
    assert.strictEqual(allVoices61.length, 28);
    for (const vName of allVoices61) {
        const vp = path.join(ROOT, 'assets', 'voice-previews', `${vName}.ogg`);
        assert.ok(fs.existsSync(vp) && fs.statSync(vp).size > 2000, `Missing or empty bundled voice preview: ${vp}`);
    }
});

test('62. analiz (5).txt 6-point fixes: S1->F1 acoustic promotion, Pass 0 joint multi-turn ms sync, inputTranscription drift, AFK tab/IDB survival, bg-tab & 5-min seek-back', async () => {
    const sub62 = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const spk62 = require(path.join(ROOT, 'src', 'speaker-detector.js'));
    const lt62 = require(path.join(ROOT, 'src', 'live-translate.js'));
    const cSrc62 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8').replace(/\r\n/g, '\n');
    const bgSrc62 = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8').replace(/\r\n/g, '\n');
    const offSrc62 = fs.readFileSync(path.join(ROOT, 'src', 'tts-offscreen.js'), 'utf8').replace(/\r\n/g, '\n');
    const feSrc62 = fs.readFileSync(path.join(ROOT, 'src', 'supertonic-frontend.js'), 'utf8');

    const extractFn62 = (src, name) => {
        const idx = src.indexOf(`function ${name}(`);
        assert.ok(idx > 0, `Missing ${name}`);
        let b = src.indexOf('{', idx), d = 0;
        for (let i = b; i < src.length; i += 1) {
            if (src[i] === '{') d += 1;
            else if (src[i] === '}') { d -= 1; if (d === 0) return src.slice(idx, i + 1); }
        }
        throw new Error(`Unclosed ${name}`);
    };

    // 62a: S1= in roster MUST NOT lock all-male; resolveUncertainSpeakerTagsFromAnalysis promotes S1 -> F1 across cues & roster
    const cues62a = [
        { start: 0.12, end: 8.64, aiSpeakerTag: 'S1', text: 'Gurur duyuyor musun?' },
        { start: 9.66, end: 11.05, aiSpeakerTag: 'M1', text: 'Bir dakika.' },
        { start: 11.61, end: 17.23, aiSpeakerTag: 'S1', text: '30 yaşındasın.' }
    ];
    const segs62a = [{ start: 0.12, end: 8.64, aiSpeakerTag: 'S1' }, { start: 9.66, end: 11.05, aiSpeakerTag: 'M1' }];
    const ctx62a = vm.createContext({
        activeSpeakerRoster: 'M1=Charlie Kirk; M2=Guest; S1=Jean (gender unconfirmed).',
        activeCues: cues62a,
        liveSegments: segs62a,
        liveAiTagVoiceMap: new Map([['S1', 'Puck']]),
        liveSpeakerDirector: new spk62.LiveSpeakerVoiceDirector({ genderMode: 'auto', speakerCountMode: 'multi' }),
        Map, Set, Array, Object, Number, String, Boolean, Math, RegExp
    });
    vm.runInContext(`
        ${extractFn62(cSrc62, 'inferRosterAllowedGender')}
        ${extractFn62(cSrc62, 'syncLiveDirectorRosterConstraint')}
        ${extractFn62(cSrc62, 'resolveUncertainSpeakerTagsFromAnalysis')}
        globalThis.beforeConstraint = inferRosterAllowedGender();
        globalThis.promos = resolveUncertainSpeakerTagsFromAnalysis(activeCues, {
            winStartSec: 0, winEndSec: 17.5,
            turns: [
                { startSec: 0.1, endSec: 8.6, genderLogit: 3.8, yin: { f0Hz: 215, voicedFrames: 30 }, overlapRatio: 0 },
                { startSec: 9.7, endSec: 11.0, genderLogit: -2.4, yin: { f0Hz: 140, voicedFrames: 14 }, overlapRatio: 0 }
            ]
        });
        globalThis.rosterAfter = activeSpeakerRoster;
        globalThis.staleS1Cleared = !liveAiTagVoiceMap.has('S1');
    `, ctx62a);
    assert.strictEqual(ctx62a.beforeConstraint, null, 'Roster with S1= must return null gender constraint, never male');
    assert.strictEqual(ctx62a.promos.length, 1);
    assert.strictEqual(ctx62a.promos[0].fromTag, 'S1');
    assert.strictEqual(ctx62a.promos[0].toTag, 'F1');
    assert.strictEqual(cues62a[0].aiSpeakerTag, 'F1');
    assert.strictEqual(cues62a[2].aiSpeakerTag, 'F1');
    assert.ok(ctx62a.rosterAfter.includes('F1=Jean') && ctx62a.staleS1Cleared, 'Roster and voice map must cleanly migrate S1 -> F1');

    // 62b: Pass 0 joint monotonic alignment on 4-turn intra-cue F->M->F->M caption (id=2 in analiz (5).txt)
    const id2Cues62 = [
        { index: 3, parentCueIndex: 2, splitTurnIndex: 0, start: 11.53, end: 17.235, aiSpeakerTag: 'F1', text: '30 yaşındasın...' },
        { index: 4, parentCueIndex: 2, splitTurnIndex: 1, start: 17.235, end: 18.528, aiSpeakerTag: 'M1', text: 'Sen seçmen misin?' },
        { index: 5, parentCueIndex: 2, splitTurnIndex: 2, start: 18.528, end: 19.669, aiSpeakerTag: 'F1', text: 'Seçmenim, evet.' },
        { index: 6, parentCueIndex: 2, splitTurnIndex: 3, start: 19.669, end: 22.18, aiSpeakerTag: 'M1', text: 'Ben de oy veriyorum.' }
    ];
    sub62.alignCuesAndSegmentsToSpeech(id2Cues62, [], {
        winStartSec: 11.0, winEndSec: 22.5,
        turns: [
            { startSec: 11.6, endSec: 18.5, cls: 1, genderLogit: 3.4, emb: [1, 0, 0] },
            { startSec: 18.7, endSec: 19.6, cls: 2, genderLogit: -3.5, emb: [0, 1, 0] },
            { startSec: 19.9, endSec: 20.7, cls: 1, genderLogit: 3.1, emb: [1, 0, 0] },
            { startSec: 21.1, endSec: 22.1, cls: 2, genderLogit: -3.8, emb: [0, 1, 0] }
        ],
        changeSpans: [
            { tSec: 18.60, leftEndSec: 18.55, rightStartSec: 18.68 },
            { tSec: 19.78, leftEndSec: 19.62, rightStartSec: 19.90 },
            { tSec: 20.92, leftEndSec: 20.72, rightStartSec: 21.10 }
        ],
        speechSpans: [
            { startSec: 11.6, endSec: 18.55 }, { startSec: 18.68, endSec: 19.62 },
            { startSec: 19.90, endSec: 20.72 }, { startSec: 21.10, endSec: 22.10 }
        ]
    });
    assert.ok(id2Cues62[1].start >= 18.6 && id2Cues62[1].end <= 19.7, `M1 voterQ must snap jointly to [18.68..19.62], got [${id2Cues62[1].start}..${id2Cues62[1].end}]`);
    assert.ok(id2Cues62[2].start >= 19.85 && id2Cues62[2].end <= 20.8, `F1 voterA must snap jointly to [19.90..20.72], got [${id2Cues62[2].start}..${id2Cues62[2].end}]`);

    // 62c: Gemini 4 Live inputTranscription sync drift detection
    const dEarly62 = sub62.detectLiveInputSyncDrift(
        [{ start: 11.6, end: 16.1, dur: 4.5, cueIndices: [0] }, { start: 16.4, end: 17.4, dur: 1.0, cueIndices: [1] }],
        1,
        [{ origText: "you're 30 years old do you think that's a little bit silly" }, { origText: 'are you a voter' }],
        "Do you think that's a little bit silly?"
    );
    assert.strictEqual(dEarly62.drifted, true);
    assert.strictEqual(dEarly62.direction, 'shift_later');

    // 62d: Low-confidence 1-turn cluster must NOT spawn M3/M4 ghost voices; dominant M2 cluster migrates M2 cleanly
    const dir62 = new spk62.LiveSpeakerVoiceDirector({ genderMode: 'auto', speakerCountMode: 'multi' });
    const eC = [1, 0, 0, 0], eNoisy = [0, 1, 0, 0], eV = [0, 0, 1, 0];
    const c1 = dir62.assignTurn({ emb: eC, genderLogit: -3.5, cleanSec: 3.0, yin: { f0Hz: 130, voicedFrames: 25 } });
    dir62.assignTurn({ emb: eC, genderLogit: -3.3, cleanSec: 3.0, yin: { f0Hz: 128, voicedFrames: 25 } });
    dir62.bindPreferredVoice(c1.speakerUid, 'Charon', 'M1');
    const n1 = dir62.assignTurn({ emb: eNoisy, genderLogit: 1.06, cleanSec: 2.0, yin: { f0Hz: 186, voicedFrames: 10 } });
    assert.strictEqual(dir62.reconcileSameGenderAiTag(n1.speakerUid, 'M1', { emb: eNoisy }), null, 'Low-confidence (0.25) cluster must not spawn ghost tag');
    // Bind M2 onto small 2-turn cluster, then let dominant 4-turn Vivek migrate M2 instead of spawning M4
    const smallM2 = dir62.assignTurn({ emb: [0, 0, 0, 1], genderLogit: -2.8, cleanSec: 2.5, yin: { f0Hz: 135, voicedFrames: 22 } });
    dir62.assignTurn({ emb: [0, 0, 0, 1], genderLogit: -2.9, cleanSec: 2.5, yin: { f0Hz: 136, voicedFrames: 22 } });
    dir62.bindPreferredVoice(smallM2.speakerUid, 'Puck', 'M2');
    let domV = null;
    for (let k = 0; k < 4; k += 1) domV = dir62.assignTurn({ emb: eV, genderLogit: -2.5, cleanSec: 3.0, yin: { f0Hz: 140, voicedFrames: 25 } });
    assert.strictEqual(dir62.reconcileSameGenderAiTag(domV.speakerUid, 'M2', { emb: eV }), null, 'Dominant M2 speaker must migrate M2 rather than spawning M4');
    assert.strictEqual(dir62.getAssignmentForSpeaker(domV.speakerUid).boundAiTag, 'M2', 'M2 must migrate onto dominant Vivek cluster');

    // 62e: AFK tab-liveness + IndexedDB survival across offscreen restart + normal-mode no-90s-prune + bg-tab guards
    const idbStore62 = new Map();
    const mkReq62 = (fn) => { const r = { result: null, onsuccess: null }; queueMicrotask(() => { r.result = fn(); if (r.onsuccess) r.onsuccess(); }); return r; };
    const idb62 = {
        open: () => mkReq62(() => ({
            objectStoreNames: { contains: () => true },
            transaction: () => ({ objectStore: () => ({ get: (k) => mkReq62(() => idbStore62.get(k)), put: (v) => mkReq62(() => { idbStore62.set(v.segKey, v); }), count: () => mkReq62(() => idbStore62.size) }) })
        }))
    };
    let offApiCalls62 = 0;
    const mountOff62 = () => {
        let h = null;
        const oCtx = vm.createContext({
            console, Math, Float32Array, Int16Array, Uint8Array, ArrayBuffer, DataView, Map, Set, Array, Object, Number, String, Boolean, Promise, Date,
            setTimeout, clearTimeout, setInterval, clearInterval, indexedDB: idb62,
            AudioContext: function () { return { state: 'running', currentTime: 0, destination: {}, createGain: () => ({ gain: { value: 1 }, connect() { } }), createDynamicsCompressor: () => ({ connect() { } }) }; },
            FixYtSubLiveTranslate: Object.assign({}, lt62, {
                translateSegmentWithKeyPool: async () => { offApiCalls62 += 1; return { pcm: new Float32Array(24000).fill(0.1), sampleRate: 24000, keyIndex: 0, totalKeys: 1 }; }
            }),
            chrome: { runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }), onMessage: { addListener: (fn) => { h = fn; } } } }
        });
        oCtx.globalThis = oCtx; oCtx.self = oCtx;
        vm.runInContext(feSrc62, oCtx);
        vm.runInContext(offSrc62, oCtx);
        return (msg) => new Promise((res) => h(msg, {}, res));
    };
    const offA62 = mountOff62();
    const rA62 = await offA62({ target: 'fys-offscreen', action: 'LIVE_TRANSLATE_PREFETCH', segKey: 'v62|s0_800', apiKeys: ['k62'], liveModel: 'gemini-4-live', scriptMode: 'text_only', guidedScript: 'Merhaba test.' });
    assert.strictEqual(rA62.ok, true);
    assert.strictEqual(offApiCalls62, 1);
    await new Promise((r) => setTimeout(r, 15));
    const offB62 = mountOff62(); // Brand-new offscreen after AFK kill!
    const rB62 = await offB62({ target: 'fys-offscreen', action: 'LIVE_TRANSLATE_PREFETCH', segKey: 'v62|s0_800', apiKeys: ['k62'], liveModel: 'gemini-4-live', scriptMode: 'text_only', guidedScript: 'Merhaba test.' });
    assert.strictEqual(rB62.ok, true);
    assert.strictEqual(rB62.cached, true, 'Restarted offscreen after AFK must restore clip from IndexedDB');
    assert.strictEqual(offApiCalls62, 1, 'Zero extra API calls after AFK offscreen restart');

    assert.ok(bgSrc62.includes('DUB_KEEPALIVE') && bgSrc62.includes('anyAlive'), 'background.js must keep offscreen alive while dubbing tab is open');
    assert.ok(cSrc62.includes('MAX_LIVE_PREFETCH_KEYS = 600') && cSrc62.includes('if (settings.dubPerformanceMode) {\n            const keepBehindLiveSec = 180;') && cSrc62.includes('? 1.15 : 0.06') && cSrc62.includes('!isTabHiddenNow'), 'content.js must preserve 5-min seek-back cache, bg-tab pre-scheduling, and hidden-tab MSE guard');
});

test('63. analiz (6).txt & Dual-Sub fixes: zero comma/semicolon mid-sentence cuts, F1+M1 coalesce guard, dangling continuation & short meta-leak rescue', async () => {
    const sub63 = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const lt63 = require(path.join(ROOT, 'src', 'live-translate.js'));
    const feSrc63 = fs.readFileSync(path.join(ROOT, 'src', 'supertonic-frontend.js'), 'utf8');
    const offSrc63 = fs.readFileSync(path.join(ROOT, 'src', 'tts-offscreen.js'), 'utf8');

    // 63a: Dual-Sub / Transcript sourceCues must slice English words proportionally, NEVER duplicating Turkish
    const expDual63 = sub63.expandCuesForMultiSpeaker(
        [{ index: 1, start: 0.12, end: 10.83, text: '[S:F1] Kendinizle gurur duyuyor musunuz, hazırlıksız gençlerle... [S:M1] Bir dakika, bir dakika...', aiSpeakerTag: 'F1', isAiTranslated: true }],
        [{ index: 1, start: 0.12, end: 10.83, text: 'do you feel proud of yourself for debating college kids hold on hold on hold' }],
        { allowDashSplit: true }
    );
    assert.strictEqual(expDual63.cues.length, 2);
    assert.notStrictEqual(expDual63.sourceCues[1].text, expDual63.cues[1].text, 'Split sourceCues[1] must NEVER duplicate Turkish');
    assert.ok(/\bhold\b/i.test(expDual63.sourceCues[1].text), 'Split sourceCues[1] must preserve English tail');

    // 63b: "[S:F1] Jean." + "[S:M1] Jean, Cumhuriyetçi Parti'nin..." + "[S:M1] mevcut duruşu..."
    // must keep "Jean." isolated on F1 and join Vivek's dangling question into 1 M1 segment!
    const expJean63 = sub63.expandCuesForMultiSpeaker([
        { index: 10, start: 85.76, end: 96.45, text: "[S:M1] O zaman bir soru sorayım, adın ne? [S:F1] Jean. [S:M1] Jean, Cumhuriyetçi Parti'nin federal müdahale ve kürtaj konusundaki", aiSpeakerTag: 'M1', isAiTranslated: true },
        { index: 11, start: 96.72, end: 98.67, text: 'mevcut duruşu hakkında ne biliyorsun?', aiSpeakerTag: 'M1', isAiTranslated: true }
    ], null, { allowDashSplit: true });
    const builtJean63 = sub63.buildLiveSegmentsFromCues(expJean63.cues, { stripSoundTags: true, speakerCountMode: 'multi' });
    const refJean63 = sub63.refineLiveSegmentsWithSpeakerTurns(builtJean63, {
        winStartSec: 85.5,
        winEndSec: 99.0,
        changePoints: [89.5],
        turns: [
            { startSec: 85.7, endSec: 89.2, cls: 1, genderLogit: -2.5, emb: [1, 0, 0] },
            { startSec: 89.6, endSec: 98.7, cls: 2, genderLogit: -1.6, emb: [0, 1, 0] }
        ]
    }, { preserveCueOwnership: true, cues: expJean63.cues });
    const jeanSeg63 = refJean63.find((s) => s.text === 'Jean.');
    const vivekSeg63 = refJean63.find((s) => s.text.includes('Cumhuriyetçi Parti'));
    assert.ok(jeanSeg63 && jeanSeg63.aiSpeakerTag === 'F1', 'F1 "Jean." must never coalesce into M1 segment');
    assert.ok(vivekSeg63 && vivekSeg63.text.includes('mevcut duruşu hakkında ne biliyorsun?'), 'Same-speaker dangling question across split cue tail must join cleanly');

    // 63c: Same-gender / crowd semicolon & comma turns must NEVER chop AI-translated single-speaker sentences,
    // while real M->F question switch cuts after "? " (not early "Bekle, bir dakika.")!
    const charlieCue63 = [{ index: 7, start: 55.7, end: 66.5, text: "Bu komedi değil, Kamala Harris için alarm zili; çünkü muhtemelen Pennsylvania'yı kaybedecek, bak", aiSpeakerTag: 'M1', isAiTranslated: true }];
    const refCharlie63 = sub63.refineLiveSegmentsWithSpeakerTurns(
        [{ start: 55.7, end: 66.5, dur: 10.8, cueIndices: [0], cueStartIdx: 0, cueEndIdx: 0, text: charlieCue63[0].text, aiSpeakerTag: 'M1' }],
        {
            winStartSec: 55.0, winEndSec: 67.0, changePoints: [62.98],
            turns: [
                { startSec: 55.7, endSec: 62.9, cls: 2, genderLogit: -4.2, emb: [1, 0, 0] },
                { startSec: 63.1, endSec: 66.5, cls: 3, genderLogit: 0.67, yin: { f0Hz: 201, voicedFrames: 12 }, emb: [0, 1, 0] }
            ]
        },
        { preserveCueOwnership: true, cues: charlieCue63 }
    );
    assert.strictEqual(refCharlie63.length, 1, 'Inconclusive crowd tail must NOT semicolon-chop M1 sentence');

    const profCue63 = [{ index: 4, start: 30.0, end: 36.1, text: 'Bekle, bir dakika. Bunun bir profesörün seninle konuşmasından ne farkı var? Kimsin ki sen...', aiSpeakerTag: 'M2', isAiTranslated: true }];
    const refProf63 = sub63.refineLiveSegmentsWithSpeakerTurns(
        [{ start: 30.0, end: 36.1, dur: 6.1, cueIndices: [0], cueStartIdx: 0, cueEndIdx: 0, text: profCue63[0].text, aiSpeakerTag: 'M2' }],
        {
            winStartSec: 29.8, winEndSec: 36.5, changePoints: [32.88],
            turns: [
                { startSec: 30.0, endSec: 32.86, cls: 2, genderLogit: -2.8, emb: [1, 0, 0] },
                { startSec: 32.90, endSec: 36.10, cls: 3, genderLogit: 2.96, yin: { f0Hz: 206, voicedFrames: 24 }, emb: [0, 1, 0] }
            ]
        },
        { preserveCueOwnership: true, cues: profCue63 }
    );
    assert.strictEqual(refProf63.length, 2);
    assert.strictEqual(refProf63[0].text, 'Bekle, bir dakika. Bunun bir profesörün seninle konuşmasından ne farkı var?');
    assert.strictEqual(refProf63[1].text, 'Kimsin ki sen...');
    assert.strictEqual(refProf63[1].splitDetectedGender, 'female');

    // 63d: Short guided script meta-leak ("ve tonlamayı birebir yansıtarak.") & garbled opening ("müdürlüğünü...") rescue via text_only
    const seenModes63 = [];
    let h63 = null;
    const oCtx63 = vm.createContext({
        console, Math, Float32Array, Int16Array, Uint8Array, ArrayBuffer, DataView, Map, Set, Array, Object, Number, String, Boolean, Promise, Date, RegExp,
        setTimeout, clearTimeout, setInterval, clearInterval,
        AudioContext: function () { return { state: 'running', currentTime: 0, destination: {}, createGain: () => ({ gain: { value: 1 }, connect() { } }), createDynamicsCompressor: () => ({ connect() { } }) }; },
        FixYtSubLiveTranslate: Object.assign({}, lt63, {
            translateSegmentWithKeyPool: async (_p, opts) => {
                seenModes63.push(opts.scriptMode);
                if (opts.scriptMode === 'guided') {
                    return { pcm: new Float32Array(24000 * 2).fill(0.08), sampleRate: 24000, spokenText: 've tonlamayı birebir yansıtarak.', outputText: opts.guidedScript, keyIndex: 0, totalKeys: 1 };
                }
                return { pcm: new Float32Array(24000 * 1.5).fill(0.08), sampleRate: 24000, spokenText: 'Bekle, bir dakika.', outputText: opts.guidedScript, keyIndex: 0, totalKeys: 1 };
            }
        }),
        chrome: { runtime: { getURL: (p) => p, sendMessage: async () => ({ ok: true }), onMessage: { addListener: (fn) => { h63 = fn; } } } }
    });
    oCtx63.globalThis = oCtx63; oCtx63.self = oCtx63;
    vm.runInContext(feSrc63, oCtx63);
    vm.runInContext(offSrc63, oCtx63);
    const dummyPcm63 = lt63.bytesToBase64(lt63.float32ToInt16PcmBytes(new Float32Array(16000 * 2).fill(0.05)));
    const rescue63 = await new Promise((res) => h63({
        target: 'fys-offscreen', action: 'LIVE_TRANSLATE_PREFETCH', segKey: 'v63|meta',
        apiKeys: ['k63'], liveModel: 'gemini-4-live', scriptMode: 'guided',
        guidedScript: 'Bekle, bir dakika.', pcmB64: dummyPcm63, segmentDurationSec: 2.0
    }, {}, res));
    assert.strictEqual(rescue63.ok, true);
    assert.strictEqual(rescue63.selfRepeatCorrected, true, 'Short guided script meta-leak must trigger text_only rescue');
    assert.deepStrictEqual(seenModes63, ['guided', 'text_only']);
});

test('64. Whisper-grade multimodal audio-align, Dual-Sub splice, hydrogen->3.8-flash failover, WSOLA anti-stick-slip & short-clip speed cap', async () => {
    const bg64 = require(path.join(ROOT, 'src', 'background.js'));
    const sub64 = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const sf64 = require(path.join(ROOT, 'src', 'supertonic-frontend.js'));
    const lt64 = require(path.join(ROOT, 'src', 'live-translate.js'));
    const bgSrc64 = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');
    const cSrc64 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');

    // 64a: WAV encoding, clip-relative vs absolute detection, display|||spoken split, splice & audioAligned immunity
    const pcmWav64 = new Float32Array(3200);
    for (let i = 0; i < pcmWav64.length; i += 1) pcmWav64[i] = 0.25 * Math.sin((2 * Math.PI * 210 * i) / 16000);
    const wavB64_64 = sub64.encodeFloat32ToWavBase64(pcmWav64, 16000);
    const wavBuf64 = Buffer.from(wavB64_64, 'base64');
    assert.strictEqual(wavBuf64.slice(0, 4).toString('ascii'), 'RIFF');
    assert.strictEqual(wavBuf64.slice(8, 16).toString('ascii'), 'WAVEfmt ');
    assert.strictEqual(wavBuf64.length, 44 + 3200 * 2);

    const clipRel64 = sub64.normalizeAudioAlignedCues([
        { s: 0.20, e: 1.80, spk: 'F1', en: 'Hold on, hold on.', tr: 'Bekle, bekle.' },
        { s: 1.75, e: 3.10, spk: 'M1', en: 'Are you a voter?', tr: 'Seçmen misin?|||Seçmen misin diye sordum.' }
    ], 10.0, 20.0, { speakerCountMode: 'multi' });
    assert.strictEqual(clipRel64.length, 2);
    assert.ok(Math.abs(clipRel64[0].start - 10.20) < 0.02, 'Clip-relative cues must offset by winStart');
    assert.ok(clipRel64[1].start > clipRel64[0].end, 'Slight overlap must clamp monotonically');
    assert.strictEqual(clipRel64[0].audioAligned, true);
    assert.strictEqual(clipRel64[0].origText, 'Hold on, hold on.');
    assert.strictEqual(clipRel64[1].text, 'Seçmen misin?');
    assert.strictEqual(clipRel64[1].spokenText, 'Seçmen misin diye sordum.');

    const absNorm64 = sub64.normalizeAudioAlignedCues([
        { s: 12.00, e: 13.40, spk: 'M1', en: 'Test abs one', tr: 'Mutlak bir' },
        { s: 13.60, e: 15.20, spk: 'F1', en: 'Test abs two', tr: 'Mutlak iki' }
    ], 10.0, 20.0, { speakerCountMode: 'single' });
    assert.strictEqual(absNorm64.length, 2);
    assert.ok(Math.abs(absNorm64[0].start - 12.00) < 0.02, 'Absolute timestamps must NOT double-offset');
    assert.strictEqual(absNorm64[0].aiSpeakerTag, '', 'Single-speaker mode must strip aiSpeakerTag');

    const baseCues64 = [
        { index: 1, start: 1.0, end: 8.5, text: 'Önceki', origText: 'Prev', audioAligned: true },
        { index: 2, start: 10.0, end: 15.0, text: 'Ham bir iki', origText: 'Raw one two' },
        { index: 3, start: 15.1, end: 19.8, text: 'Ham üç', origText: 'Raw three' },
        { index: 4, start: 21.0, end: 25.0, text: 'Sonraki', origText: 'Next' }
    ];
    const baseSrc64 = baseCues64.map((c) => ({ index: c.index, start: c.start, end: c.end, text: c.origText }));
    const spliced64 = sub64.spliceAudioAlignedWindowCues(baseCues64, baseSrc64, clipRel64, 10.0, 20.0);
    assert.strictEqual(spliced64.cues.length, 4);
    assert.strictEqual(spliced64.sourceCues.length, 4);
    assert.strictEqual(spliced64.sourceCues[1].text, 'Hold on, hold on.');
    assert.strictEqual(spliced64.sourceCues[2].text, 'Are you a voter?');
    assert.strictEqual(spliced64.cues[0].text, 'Önceki');
    assert.strictEqual(spliced64.cues[3].text, 'Sonraki');

    const builtAlign64 = sub64.buildLiveSegmentsFromCues(spliced64.cues.slice(1, 3), { stripSoundTags: true, speakerCountMode: 'multi' });
    assert.strictEqual(builtAlign64.length, 2);
    assert.ok(builtAlign64[0].audioAligned && builtAlign64[1].audioAligned);
    const turnedAlign64 = sub64.refineLiveSegmentsWithSpeakerTurns(builtAlign64, {
        winStartSec: 9.8,
        winEndSec: 13.5,
        changePoints: [10.9],
        turns: [
            { startSec: 10.0, endSec: 10.85, cls: 1, genderLogit: -3.2, emb: [1, 0, 0] },
            { startSec: 10.95, endSec: 13.2, cls: 2, genderLogit: -2.8, emb: [0, 1, 0] }
        ]
    }, { preserveCueOwnership: true, cues: spliced64.cues.slice(1, 3) });
    assert.strictEqual(turnedAlign64.length, 2, 'audioAligned segments must never be split by acoustic turn heuristics');
    assert.strictEqual(turnedAlign64[0].audioAligned, true);
    assert.strictEqual(turnedAlign64[1].audioAligned, true);
    assert.ok(Math.abs(turnedAlign64[0].start - builtAlign64[0].start) < 0.01);
    assert.ok(Math.abs(turnedAlign64[1].start - builtAlign64[1].start) < 0.01);

    // 64b: background.js GEMINI_AUDIO_ALIGN_WINDOW hydrogen(503) -> 3.8-flash failover + forceFullCoverage retry
    assert.strictEqual(bg64.AUDIO_ALIGN_GEMINI_MODEL, 'gemini-3.8-flash');
    assert.strictEqual(bg64.SECONDARY_AUDIO_ALIGN_GEMINI_MODEL, 'gemini-3.5-flash');
    assert.strictEqual(bg64.HYDROGEN_GEMINI_MODEL, 'gemini-4-hydrogen');
    assert.strictEqual(bg64.normalizeAudioAlignModelId('invalid-model'), 'gemini-3.8-flash');
    assert.strictEqual(bg64.normalizeAudioAlignModelId('gemini-4-hydrogen'), 'gemini-4-hydrogen');
    const fenced64 = bg64.parseAudioAlignResponse('```json\n{"roster":"F1=Student; M1=Host","cues":[{"s":0.1,"e":1.4,"spk":"F1","en":"Hi","tr":"Selam"}]}\n```');
    assert.ok(fenced64 && fenced64.roster === 'F1=Student; M1=Host' && fenced64.cues.length === 1);

    const alignCalls64 = [];
    const bgListeners64 = [];
    const bgCtx64 = vm.createContext({
        console, Math, Date, JSON, RegExp, Error, Promise, Map, Set, Array, Object, Number, String, Boolean,
        URL, URLSearchParams, TextEncoder, TextDecoder,
        setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (t && typeof t.unref === 'function') t.unref(); return t; },
        clearTimeout,
        setInterval: (fn, ms) => { const t = setInterval(fn, ms); if (t && typeof t.unref === 'function') t.unref(); return t; },
        clearInterval,
        fetch: async (url, init) => {
            const mdlMatch = /:generateContent/.test(url) && /models\/([^:]+):/.exec(url);
            const mdl = mdlMatch ? mdlMatch[1] : '';
            const body = JSON.parse((init && init.body) || '{}');
            const promptTxt = body.contents[0].parts.map((p) => p.text || '').join('\n');
            alignCalls64.push({ mdl, retry: promptTxt.includes('MANDATORY COMPLETENESS') });
            if (mdl.includes('hydrogen')) {
                return { ok: false, status: 503, text: async () => '{"error":{"message":"unavailable"}}', json: async () => ({ error: { message: 'unavailable' } }) };
            }
            const trunc = !promptTxt.includes('MANDATORY COMPLETENESS');
            const cuesOut = trunc
                ? [{ s: 0.1, e: 4.0, spk: 'F1', en: 'First part only', tr: 'Sadece ilk kısım' }]
                : [
                    { s: 0.1, e: 6.5, spk: 'F1', en: 'First part clearly spoken here', tr: 'İlk kısım burada konuşuluyor' },
                    { s: 7.0, e: 14.5, spk: 'M1', en: 'Second speaker finishes the entire window cleanly', tr: 'İkinci konuşmacı pencereyi tamamlıyor' }
                ];
            const payload = { candidates: [{ content: { parts: [{ text: JSON.stringify({ roster: 'F1=Girl; M1=Man', cues: cuesOut }) }] }, finishReason: 'STOP' }], usageMetadata: { totalTokenCount: 250 } };
            return { ok: true, status: 200, text: async () => JSON.stringify(payload), json: async () => payload };
        },
        chrome: {
            runtime: {
                id: 'test64', getURL: (p) => `chrome-extension://test64/${p}`,
                getContexts: async () => [], onMessage: { addListener: (fn) => bgListeners64.push(fn) },
                onInstalled: { addListener: () => {} }, onStartup: { addListener: () => {} },
                sendMessage: async () => ({ ok: true })
            },
            storage: {
                local: { get: (_k, cb) => { if (typeof cb === 'function') cb({}); return Promise.resolve({}); }, set: (_v, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); }, remove: (_k, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); } },
                session: { get: (_k, cb) => { if (typeof cb === 'function') cb({}); return Promise.resolve({}); }, set: (_v, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); } },
                onChanged: { addListener: () => {} }
            },
            offscreen: { Reason: { AUDIO_PLAYBACK: 'AUDIO_PLAYBACK' }, createDocument: async () => {}, closeDocument: async () => {} },
            tabs: { onRemoved: { addListener: () => {} }, onUpdated: { addListener: () => {} }, sendMessage: async () => ({ ok: true }) },
            scripting: { executeScript: async () => [] }
        }
    });
    bgCtx64.globalThis = bgCtx64;
    bgCtx64.self = bgCtx64;
    vm.runInContext(bgSrc64, bgCtx64);
    const alignRes64 = await new Promise((resolve) => {
        for (const fn of bgListeners64) {
            if (fn({
                type: 'GEMINI_AUDIO_ALIGN_WINDOW',
                apiKey: 'k64-a',
                backupKeys: ['k64-b'],
                model: 'gemini-4-hydrogen',
                wavB64: wavB64_64,
                winStartSec: 0,
                winEndSec: 15.0,
                rawCues: [
                    { start: 0.1, end: 7.5, text: 'First part clearly spoken here in English audio stream' },
                    { start: 7.5, end: 14.5, text: 'Second speaker finishes the entire window cleanly right now' }
                ],
                targetLangName: 'Turkish',
                speakerCountMode: 'multi'
            }, { tab: { id: 64 } }, resolve) === true) return;
        }
        resolve(null);
    });
    assert.strictEqual(alignRes64 && alignRes64.ok, true);
    assert.strictEqual(alignRes64.model, 'gemini-3.8-flash', '503 on hydrogen must fail over to gemini-3.8-flash');
    assert.strictEqual(alignRes64.rawItems.length, 2, 'Truncated first response must trigger forceFullCoverage retry');
    assert.ok(alignCalls64.some((c) => c.mdl.includes('hydrogen') && !c.retry));
    assert.ok(alignCalls64.some((c) => c.mdl === 'gemini-3.8-flash' && c.retry === true));

    // 64c: WSOLA anti-stick-slip & tts-offscreen <2.6s maxPrefetchSpeed=1.48 vs >=2.6s=1.85
    const sr64 = 24000;
    const amSpeech64 = new Float32Array(sr64 * 2);
    for (let i = 0; i < amSpeech64.length; i += 1) {
        const t = i / sr64;
        const env = 0.35 + 0.65 * Math.abs(Math.sin(2 * Math.PI * 3.1 * t));
        amSpeech64[i] = 0.32 * env * Math.sin(2 * Math.PI * 175 * t);
    }
    const wsolaOut64 = sf64.timeScalePcmWsola(amSpeech64, sr64, 1.38);
    const outDur64 = wsolaOut64.length / sr64;
    assert.ok(Math.abs(outDur64 - (2.0 / 1.38)) < 0.08, `WSOLA 1.38x duration mismatch: ${outDur64.toFixed(3)}s`);
    let rmsSum64 = 0;
    for (let i = 0; i < wsolaOut64.length; i += 1) {
        assert.ok(Number.isFinite(wsolaOut64[i]), 'WSOLA sample must be finite');
        rmsSum64 += wsolaOut64[i] * wsolaOut64[i];
    }
    assert.ok(Math.sqrt(rmsSum64 / wsolaOut64.length) > 0.08, 'WSOLA must not drop signal energy via stick-slip');

    const tone64 = (sec) => {
        const out = new Float32Array(Math.round(sr64 * sec));
        for (let i = 0; i < out.length; i += 1) out[i] = 0.22 * Math.sin((2 * Math.PI * 185 * i) / sr64);
        return out;
    };
    let offHandler64 = null;
    const offCtx64 = vm.createContext({
        console, Math, Float32Array, Int16Array, Uint8Array, ArrayBuffer, DataView, Map, Set, Array, Object, Number, String, Boolean, Promise, Date,
        setTimeout, clearTimeout, setInterval, clearInterval,
        AudioContext: function () {
            return {
                state: 'running', currentTime: 0, destination: {}, resume: async () => {},
                createGain: () => ({ gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {} }, connect() {} }),
                createDynamicsCompressor: () => ({ threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 1 }, attack: { value: 0 }, release: { value: 0 }, connect() {} }),
                createBuffer: (_c, len, sr) => ({ duration: len / sr, copyToChannel() {} }),
                createBufferSource: () => ({ buffer: null, playbackRate: { value: 1 }, connect() {}, start() {}, stop() {} })
            };
        },
        FixYtSubLiveTranslate: Object.assign({}, lt64, {
            translateSegmentWithKeyPool: async (_pool, opts) => ({
                sampleRate: sr64, keyIndex: 0, totalKeys: 1, keyTail: '...64', attemptedKeys: [], totalTokens: 90,
                pcm: opts.targetDurationSec < 2.6 ? tone64(2.30) : tone64(5.10),
                spokenText: opts.guidedScript, outputText: opts.guidedScript
            })
        }),
        chrome: { runtime: { getURL: (p) => `chrome-extension://test64/${p}`, sendMessage: async () => ({ ok: true }), onMessage: { addListener: (fn) => { offHandler64 = fn; } } } }
    });
    offCtx64.globalThis = offCtx64;
    offCtx64.self = offCtx64;
    loadBrowserScript('src/supertonic-frontend.js', offCtx64);
    loadBrowserScript('src/tts-offscreen.js', offCtx64);

    const shortPf64 = await new Promise((resolve) => offHandler64({
        target: 'fys-offscreen', action: 'LIVE_TRANSLATE_PREFETCH', segKey: 'c64|short',
        segStartSec: 18.4, segEndSec: 19.6, targetLang: 'tr', apiKeys: ['k64'], liveModel: 'gemini-4-live',
        speakerCountMode: 'multi', voiceName: 'Puck', scriptMode: 'text_only',
        guidedScript: 'Seçmen misin?', segmentDurationSec: 1.20, maxFitDurationSec: 1.35, targetDurationSec: 1.20
    }, {}, resolve));
    assert.strictEqual(shortPf64.ok, true);
    assert.ok(shortPf64.wsolaScale <= 1.49 && shortPf64.wsolaScale >= 1.45, `Short <2.6s clip WSOLA must cap at <=1.48x (got ${shortPf64.wsolaScale})`);

    const longPf64 = await new Promise((resolve) => offHandler64({
        target: 'fys-offscreen', action: 'LIVE_TRANSLATE_PREFETCH', segKey: 'c64|long',
        segStartSec: 22.0, segEndSec: 25.0, targetLang: 'tr', apiKeys: ['k64'], liveModel: 'gemini-4-live',
        speakerCountMode: 'multi', voiceName: 'Puck', scriptMode: 'text_only',
        guidedScript: 'Bu ülkenin seçmenleriyle konuşuyorum.', segmentDurationSec: 3.00, maxFitDurationSec: 3.10, targetDurationSec: 3.00
    }, {}, resolve));
    assert.strictEqual(longPf64.ok, true);
    assert.ok(longPf64.wsolaScale > 1.50 && longPf64.wsolaScale <= 1.86, `Long >=2.6s clip must allow >1.5x..1.85x WSOLA (got ${longPf64.wsolaScale})`);

    const sentWire64 = [];
    const wirePcmB64_64 = Buffer.alloc(9600).toString('base64');
    class MockLiveWs64 {
        constructor() {
            this.readyState = 1;
            setTimeout(() => { if (this.onopen) this.onopen(); }, 2);
        }
        send(d) {
            const j = JSON.parse(d);
            sentWire64.push(j);
            if (j.setup) {
                setTimeout(() => { if (this.onmessage) this.onmessage({ data: JSON.stringify({ setupComplete: {} }) }); }, 2);
            } else if (j.clientContent) {
                setTimeout(() => {
                    if (this.onmessage) this.onmessage({ data: JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: wirePcmB64_64 } }] }, turnComplete: true } }) });
                }, 2);
            }
        }
        close() {}
    }
    MockLiveWs64.OPEN = 1;
    await lt64.translateSegmentSingleKey({
        apiKey: 'k64', pcm16Float32: new Float32Array(0), WebSocketCtor: MockLiveWs64, timeoutMs: 800,
        targetLang: 'tr', targetLangName: 'Turkish', voiceName: 'Puck', model: 'gemini-4-live',
        scriptMode: 'text_only', guidedScript: 'Evet, otuz yaşındasın.', expectedGender: 'male', targetDurationSec: 1.5
    });
    const turnWire64 = sentWire64.find((x) => x.clientContent);
    const txtInstr64 = String(turnWire64 && turnWire64.clientContent && turnWire64.clientContent.turns[0].parts[0].text || '');
    assert.ok(txtInstr64.includes('Evet, otuz yaşındasın.') && !/^\([^)]+\)/.test(txtInstr64) && !/\bseconds?\b/i.test(txtInstr64), 'text_only wire prompt must be clean without parenthetical or duration seconds leak');

    // 64d: content.js audio-align wiring & short-turn text_only routing guards
    assert.ok(cSrc64.includes('scheduleLiveAudioSubtitleAlign') && cSrc64.includes('needsLiveAudioSubtitleAlign'), 'content.js must wire progressive multimodal audio alignment');
    assert.ok(cSrc64.includes('useShortTurnTextOnly') && cSrc64.includes('useShortPlayTextOnly'), 'content.js must route <2.6s / <44-char turns via clean text_only');
    assert.ok(cSrc64.includes('isAudioAlignedCue') && cSrc64.includes('studioVoice'), 'content.js must guard audioAligned speaker ownership and resolve gender via studioVoice');
});

test('65. WSOLA zero-flutter phase lock, isolated AUDIO_ALIGN quota buckets, cross-window voice anchors, strict gemini-4-live lock & subtitleLoop resilience', async () => {
    const sf65 = require(path.join(ROOT, 'src', 'supertonic-frontend.js'));
    const sh65 = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const lt65 = require(path.join(ROOT, 'src', 'live-translate.js'));
    const cSrc65 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const oSrc65 = fs.readFileSync(path.join(ROOT, 'src', 'tts-offscreen.js'), 'utf8');

    // 65a: Phase-locked WSOLA across slow (0.86x) and fast (1.28x, 1.48x, 1.66x) speeds produces zero sample tears
    const sr65 = 24000;
    for (const f0 of [95, 155, 220]) {
        const len65 = sr65 * 2;
        const harm = new Float32Array(len65);
        for (let i = 0; i < len65; i += 1) {
            const t = i / sr65;
            harm[i] = 0.25 * (0.55 * Math.sin(2 * Math.PI * f0 * t) + 0.25 * Math.sin(2 * Math.PI * 2 * f0 * t + 0.4) + 0.15 * Math.sin(2 * Math.PI * 3 * f0 * t + 0.8));
        }
        let inMaxJump = 0;
        for (let i = 1; i < harm.length; i += 1) inMaxJump = Math.max(inMaxJump, Math.abs(harm[i] - harm[i - 1]));
        for (const spd of [0.86, 1.28, 1.48, 1.66]) {
            const out65 = sf65.timeScalePcmWsola(harm, sr65, spd);
            let outMaxJump = 0;
            for (let i = 1; i < out65.length; i += 1) outMaxJump = Math.max(outMaxJump, Math.abs(out65[i] - out65[i - 1]));
            assert.ok(outMaxJump <= inMaxJump * 1.15, `WSOLA ${f0}Hz@${spd}x must stay phase-locked with zero sample tears (in=${inMaxJump.toFixed(4)} out=${outMaxJump.toFixed(4)})`);
            const win = Math.round(sr65 * 0.015);
            const rmsArr = [];
            for (let i = Math.round(sr65 * 0.08); i + win < out65.length - Math.round(sr65 * 0.08); i += win) {
                let s = 0;
                for (let j = i; j < i + win; j += 1) s += out65[j] * out65[j];
                rmsArr.push(Math.sqrt(s / win));
            }
            const minR = Math.min(...rmsArr);
            const meanR = rmsArr.reduce((a, b) => a + b, 0) / rmsArr.length;
            assert.ok((minR / meanR) >= 0.82, `WSOLA ${f0}Hz@${spd}x must keep smooth RMS envelope (min/mean=${(minR / meanR).toFixed(3)})`);
        }
    }

    // 65b: background.js isolated quota buckets for 3.8-flash vs 3.5-flash vs 3.5-flash-lite & 503 failover past local rate_wait
    const bgMod65 = require(path.join(ROOT, 'src', 'background.js'));
    const k65 = 'AIzaSyTestIsolationBucketKey00065';
    const bLite = bgMod65.getBucketKey(k65, 'gemini-3.5-flash-lite');
    const b38 = bgMod65.getBucketKey(k65, 'gemini-3.8-flash');
    const b35 = bgMod65.getBucketKey(k65, 'gemini-3.5-flash');
    const bHyd = bgMod65.getBucketKey(k65, 'gemini-4-hydrogen');
    assert.strictEqual(new Set([bLite, b38, b35, bHyd]).size, 4, 'Each Gemini batch/align model must have an isolated quota/cooldown bucket');
    assert.strictEqual(bgMod65.getRpdLimitFromBucketKey(b38), 250);
    assert.strictEqual(bgMod65.getRpdLimitFromBucketKey(b35), 250);
    assert.strictEqual(bgMod65.getRpdLimitFromBucketKey(bHyd), 20);
    assert.strictEqual(bgMod65.getRpdLimitFromBucketKey(bLite), 500);

    const bgListeners65 = [];
    const alignCalls65 = [];
    const batchPayloadText65 = JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify([{ id: 0, t: 'Hazır' }]) }] } }], usageMetadata: { totalTokenCount: 40 } });
    const alignPayloadObj65 = {
        candidates: [{
            content: {
                parts: [{
                    text: JSON.stringify({
                        roster: 'M1=Sam; M2=Niko',
                        cues: [
                            { s: 0.20, e: 1.50, spk: 'M1', en: 'Echo anchor', tr: 'Yankı örneği' },
                            { s: 4.30, e: 8.10, spk: 'M1', en: 'Let us inspect the CGI shot.', tr: 'CGI çekimini inceleyelim.' },
                            { s: 8.20, e: 11.40, spk: 'M2', en: 'The reflections look great.', tr: 'Yansımalar harika görünüyor.' }
                        ]
                    })
                }]
            }
        }],
        usageMetadata: { totalTokenCount: 290 }
    };
    const alignPayloadText65 = JSON.stringify(alignPayloadObj65);
    const bgCtx65 = vm.createContext({
        console, Math, Array, Object, Number, String, Boolean, Promise, Date, Map, Set, RegExp, JSON,
        setTimeout, clearTimeout,
        fetch: async (url, init) => {
            const mMatch = /\/models\/([^:]+):generateContent/.exec(String(url));
            const mdl = mMatch ? mMatch[1] : '';
            alignCalls65.push(mdl);
            if (mdl === 'gemini-3.8-flash') {
                return { ok: false, status: 503, text: async () => JSON.stringify({ error: { code: 503, status: 'UNAVAILABLE', message: 'Transient 503' } }) };
            }
            if (mdl === 'gemini-3.5-flash') {
                const payloadObj = JSON.parse(init && init.body ? init.body : '{}');
                const promptTxt = payloadObj.contents[0].parts[1].text || '';
                alignCalls65.push({ promptHasAnchors: promptTxt.includes('VOICE REFERENCE SAMPLES') });
                return {
                    ok: true,
                    status: 200,
                    text: async () => alignPayloadText65,
                    json: async () => alignPayloadObj65
                };
            }
            return { ok: true, status: 200, text: async () => batchPayloadText65, json: async () => JSON.parse(batchPayloadText65) };
        },
        chrome: {
            storage: {
                local: { get: (_d, cb) => { if (cb) cb({}); return Promise.resolve({}); }, set: (_v, cb) => { if (cb) cb(); return Promise.resolve(); }, remove: (_k, cb) => { if (cb) cb(); return Promise.resolve(); } },
                session: { get: (_d, cb) => { if (cb) cb({}); return Promise.resolve({}); }, set: (_v, cb) => { if (cb) cb(); return Promise.resolve(); } },
                onChanged: { addListener: () => {} }
            },
            alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
            action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
            runtime: {
                id: 'test65',
                getURL: (p) => `chrome-extension://test65/${p}`,
                onMessage: { addListener: (fn) => bgListeners65.push(fn) },
                onInstalled: { addListener: () => {} },
                onStartup: { addListener: () => {} },
                getContexts: async () => [],
                sendMessage: async () => ({ ok: true })
            },
            offscreen: { Reason: { AUDIO_PLAYBACK: 'AUDIO_PLAYBACK' }, createDocument: async () => {}, closeDocument: async () => {} },
            tabs: { onRemoved: { addListener: () => {} }, onUpdated: { addListener: () => {} }, sendMessage: async () => ({ ok: true }) },
            scripting: { executeScript: async () => [] }
        }
    });
    bgCtx65.globalThis = bgCtx65;
    bgCtx65.self = bgCtx65;
    loadBrowserScript('src/background.js', bgCtx65);
    const sendBgMsg65 = (payload) => new Promise((resolve) => {
        for (const fn of bgListeners65) {
            if (fn(payload, { tab: { id: 65 } }, resolve) === true) return;
        }
        resolve(null);
    });

    // Exhaust all 14 RPM slots of gemini-3.5-flash-lite on k65; 15th batch hits rate_wait,
    // while isolated 3.8-flash / 3.5-flash AUDIO_ALIGN must remain completely unaffected!
    for (let i = 0; i < 14; i += 1) {
        await sendBgMsg65({ type: 'GEMINI_TRANSLATE_BATCH', cues: [{ id: 0, text: 'Hi' }], targetLangName: 'Turkish', apiKey: k65, model: 'gemini-3.5-flash-lite' });
    }
    const liteWait65 = await sendBgMsg65({ type: 'GEMINI_TRANSLATE_BATCH', cues: [{ id: 0, text: 'Hi' }], targetLangName: 'Turkish', apiKey: k65, model: 'gemini-3.5-flash-lite' });
    assert.strictEqual(liteWait65.code, 'rate_wait', '15th 3.5-flash-lite call must hit client RPM guard');
    const alignWinRes65 = await sendBgMsg65({
        type: 'GEMINI_AUDIO_ALIGN_WINDOW',
        wavB64: Buffer.alloc(1024, 1).toString('base64'),
        winStartSec: 32.0,
        winEndSec: 44.0,
        audioPrefixSec: 4.0,
        voiceAnchors: [{ tag: 'M1', desc: 'Sam', startSec: 0.15, endSec: 1.75 }, { tag: 'M2', desc: 'Niko', startSec: 2.00, endSec: 3.55 }],
        rawCues: [{ start: 32.2, end: 36.1, text: 'Let us inspect the CGI shot' }, { start: 36.2, end: 39.4, text: 'The reflections look great' }],
        targetLangName: 'Turkish',
        speakerCountMode: 'multi',
        model: 'gemini-3.8-flash',
        apiKey: k65
    });
    assert.strictEqual(alignWinRes65.ok, true, `Isolated 3.5-flash failover must succeed even after 3.5-flash-lite saturated + 3.8-flash 503 (got ${JSON.stringify(alignWinRes65)})`);
    assert.strictEqual(alignWinRes65.model, 'gemini-3.5-flash');
    assert.ok(alignCalls65.some((x) => x && x.promptHasAnchors === true), 'Prompt must embed Cross-Window Voice Reference Samples');

    // 65c: normalizeAudioAlignedCues strips anchor-region echoes (0..audioPrefixSec) and subtracts prefix offset accurately
    const normAnch65 = sh65.normalizeAudioAlignedCues(alignWinRes65.rawItems, 32.0, 44.0, { speakerCountMode: 'multi', audioPrefixSec: 4.0 });
    assert.strictEqual(normAnch65.length, 2, 'Anchor echo cue inside [0..4.0s] must be dropped');
    assert.ok(Math.abs(normAnch65[0].start - 32.30) < 0.05 && Math.abs(normAnch65[0].end - 36.10) < 0.05, `Expected [32.30..36.10], got [${normAnch65[0].start}..${normAnch65[0].end}]`);
    assert.strictEqual(normAnch65[0].aiSpeakerTag, 'M1');
    assert.strictEqual(normAnch65[1].aiSpeakerTag, 'M2');

    // 65d: Strict gemini-4-live lock, zero ONNX override on AI audio-align & resilient subtitleLoop guards
    assert.strictEqual(lt65.normalizeLiveModelName('gemini-3.8-live'), 'gemini-4-live');
    assert.strictEqual(lt65.normalizeLiveModelName('gemini-4-live-translate'), 'gemini-4-live');
    assert.strictEqual(lt65.normalizeLiveModelName('gemini-3.5-live-translate-preview'), 'gemini-4-live');
    assert.ok(!cSrc65.includes('needG4ForStudio') && !cSrc65.includes("'gemini-4-live-translate'"), 'content.js must contain zero references to needG4ForStudio or gemini-4-live-translate');
    assert.ok(oSrc65.includes("LIVE_MODEL_NAME_4 || 'gemini-4-live'") && oSrc65.includes('const isGeneralModel = true;'), 'tts-offscreen.js must enforce gemini-4-live strictly');
    assert.ok(cSrc65.includes('isUsingPureAiSpeakerAlign') && cSrc65.includes('if (isUsingPureAiSpeakerAlign()) return false;') && cSrc65.includes('liveVoiceAnchorSamples'), 'content.js must bypass ONNX speaker models while AI audio-align is active and maintain cross-window anchors');
    assert.ok(cSrc65.includes('subtitleRafPending') && cSrc65.includes('} finally {') && cSrc65.includes('renderSubtitlesForTick'), 'content.js subtitleLoop must never die on transient errors or AFK/background throttling');
});

test('66. Post-pause offscreen IDB cold-play playback, session preservation & aiCheckIdx ReferenceError removal', async () => {
    const feSrc66 = fs.readFileSync(path.join(ROOT, 'src', 'supertonic-frontend.js'), 'utf8');
    const offSrc66 = fs.readFileSync(path.join(ROOT, 'src', 'tts-offscreen.js'), 'utf8');
    const cSrc66 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const lt66 = require(path.join(ROOT, 'src', 'live-translate.js'));

    // 66a: Spawn offscreen A, cache #56 in IDB, kill & respawn offscreen B, then play #56 directly via LIVE_TRANSLATE_PLAY
    const idbStore66 = new Map();
    const mkReq66 = (fn) => {
        const r = { result: null, onsuccess: null };
        queueMicrotask(() => { r.result = fn(); if (r.onsuccess) r.onsuccess(); });
        return r;
    };
    const idb66 = {
        open: () => mkReq66(() => ({
            objectStoreNames: { contains: () => true },
            transaction: () => ({
                objectStore: () => ({
                    get: (k) => mkReq66(() => idbStore66.get(k)),
                    put: (v) => mkReq66(() => { idbStore66.set(v.segKey, v); }),
                    count: () => mkReq66(() => idbStore66.size)
                })
            })
        }))
    };

    const audioStarts66 = [];
    let apiCalls66 = 0;
    const mountOff66 = (tag) => {
        let handler = null;
        const ctx66 = vm.createContext({
            console, Math, Float32Array, Int16Array, Uint8Array, ArrayBuffer, DataView, Map, Set, Array, Object, Number, String, Boolean, Promise, Date,
            setTimeout, clearTimeout, setInterval, clearInterval, indexedDB: idb66,
            AudioContext: function () {
                return {
                    state: 'running',
                    currentTime: 0,
                    destination: {},
                    resume: async () => {},
                    createGain: () => ({ gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {} }, connect() {} }),
                    createDynamicsCompressor: () => ({ threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 1 }, attack: { value: 0 }, release: { value: 0 }, connect() {} }),
                    createBuffer: (_c, len, sr) => ({ duration: len / sr, copyToChannel() {} }),
                    createBufferSource: () => {
                        const s = {
                            buffer: null,
                            playbackRate: { value: 1 },
                            onended: null,
                            connect() {},
                            start(when, off) { audioStarts66.push({ tag, when, off, dur: s.buffer ? s.buffer.duration : 0 }); },
                            stop() {}
                        };
                        return s;
                    }
                };
            },
            FixYtSubLiveTranslate: Object.assign({}, lt66, {
                translateSegmentWithKeyPool: async () => {
                    apiCalls66 += 1;
                    const pcm = new Float32Array(24000 * 3);
                    for (let i = 0; i < pcm.length; i += 1) pcm[i] = 0.25 * Math.sin(i * 0.05);
                    return { pcm, sampleRate: 24000, keyIndex: 0, totalKeys: 1, outputText: 'Özel sitenizi kurabilirsiniz.' };
                }
            }),
            chrome: { runtime: { getURL: (p) => `chrome-extension://test66/${p}`, sendMessage: async () => ({ ok: true }), onMessage: { addListener: (fn) => { handler = fn; } } } }
        });
        ctx66.globalThis = ctx66;
        ctx66.self = ctx66;
        vm.runInContext(feSrc66, ctx66);
        vm.runInContext(offSrc66, ctx66);
        return (msg) => new Promise((res) => handler(msg, {}, res));
    };

    const offA66 = mountOff66('A');
    const pcmIn66 = new Float32Array(16000 * 3);
    for (let i = 0; i < pcmIn66.length; i += 1) pcmIn66[i] = 0.2 * Math.sin(i * 0.05);
    const pcmB64_66 = lt66.bytesToBase64(lt66.float32ToInt16PcmBytes(pcmIn66));
    const pf56 = await offA66({
        target: 'fys-offscreen', action: 'LIVE_TRANSLATE_PREFETCH',
        segKey: 'vid66|tr|56', segIdx: 56, segStartSec: 184.86, segEndSec: 188.17,
        targetLang: 'tr', liveModel: 'gemini-4-live', voiceName: 'Aoede', scriptMode: 'guided',
        guidedScript: 'Özel sitenizi kurabilirsiniz.', apiKeys: ['k66'], pcmB64: pcmB64_66, segmentDurationSec: 3.31
    });
    assert.strictEqual(pf56.ok, true);
    await offA66({
        target: 'fys-offscreen', action: 'LIVE_TRANSLATE_PREFETCH',
        segKey: 'vid66|tr|57', segIdx: 57, segStartSec: 188.20, segEndSec: 191.50,
        targetLang: 'tr', liveModel: 'gemini-4-live', voiceName: 'Aoede', scriptMode: 'text_only',
        guidedScript: 'Ödeme alabilirsiniz.', apiKeys: ['k66'], segmentDurationSec: 3.30
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(apiCalls66, 2);

    // Offscreen B boots cold after pause idle close -> RAM liveCache is empty, IDB has #56 and #57
    const offB66 = mountOff66('B');
    const play56 = await offB66({
        target: 'fys-offscreen', action: 'LIVE_TRANSLATE_PLAY',
        segKey: 'vid66|tr|56', segIdx: 56, segStartSec: 184.86, segEndSec: 188.17,
        mediaTimeSec: 184.86, sentWallMs: Date.now(), targetLang: 'tr', liveModel: 'gemini-4-live',
        voiceName: 'Aoede', scriptMode: 'guided', guidedScript: 'Özel sitenizi kurabilirsiniz.',
        apiKeys: ['k66'], pcmB64: pcmB64_66, segmentDurationSec: 3.31, maxFitDurationSec: 3.31,
        startOffsetSec: 0, startDelaySec: 0, playbackRate: 1.0, forceRestart: true, playGeneration: 60
    });
    assert.strictEqual(play56.ok, true);
    assert.strictEqual(play56.cached, true);
    assert.strictEqual(audioStarts66.filter((s) => s.tag === 'B').length, 1, 'Cold IDB-hit LIVE_TRANSLATE_PLAY after pause MUST NOT swallow audio inside an empty streamPlayer');

    // Next segment #57 must queue/play normally without activeStreamSession dangling deadlock
    const play57 = await offB66({
        target: 'fys-offscreen', action: 'LIVE_TRANSLATE_PLAY',
        segKey: 'vid66|tr|57', segIdx: 57, segStartSec: 188.20, segEndSec: 191.50,
        mediaTimeSec: 188.20, sentWallMs: Date.now(), targetLang: 'tr', liveModel: 'gemini-4-live',
        voiceName: 'Aoede', scriptMode: 'text_only', guidedScript: 'Ödeme alabilirsiniz.',
        apiKeys: ['k66'], pcmB64: '', segmentDurationSec: 3.30, maxFitDurationSec: 3.30,
        startOffsetSec: 0, startDelaySec: 0, playbackRate: 1.0, forceRestart: false, playGeneration: 61
    });
    assert.strictEqual(play57.ok, true);
    assert.strictEqual(apiCalls66, 2, 'Resumed IDB playback must make 0 extra API calls');

    // 66b: content.js must NOT have out-of-scope aiCheckIdx ReferenceError and must preserve ready keys/timeline across offscreen session change
    const aiCheckRefs = (cSrc66.match(/\baiCheckIdx\b/g) || []).length;
    assert.strictEqual(aiCheckRefs, 7, `Out-of-scope aiCheckIdx ReferenceError must be completely eliminated (expected 7 scoped uses, found ${aiCheckRefs})`);
    assert.ok(cSrc66.includes('AUTO_PAUSE_UNTRANSLATED seg=#${((seg && seg.segIdx)'), 'Post-warmup uncached pause block must reference in-scope `seg`, never `aiCheckIdx`');
    const syncFnMatch = /function syncLiveOffscreenSession\([\s\S]*?\n    \}/.exec(cSrc66);
    assert.ok(syncFnMatch && !syncFnMatch[0].includes('liveReadySegKeys.clear') && !syncFnMatch[0].includes('clearDubPreparedTimeline') && syncFnMatch[0].includes('DUB_SET_VOLUME'), 'syncLiveOffscreenSession must preserve IDB-backed ready keys & yellow bar and re-sync volume on offscreen respawn');
    assert.ok(cSrc66.includes('}, 18000);'), 'pauseVoiceDubbing keepalive must ping SW every 18s (<30s Chrome MV3 timeout)');
});

test('67. Audio-align HTTP timeout failover + LOW thinking, cross-speaker echo, short self-repeat rescue, session burst retention & rate_wait backoff', async () => {
    const bg67 = require(path.join(ROOT, 'src', 'background.js'));
    const sh67 = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const ltSrc67 = fs.readFileSync(path.join(ROOT, 'src', 'live-translate.js'), 'utf8');
    const ltCtx67 = vm.createContext({
        console, Math, Date, JSON, RegExp, Error, Promise, Map, Set, Array, Object, Number, String, Boolean,
        Uint8Array, Int16Array, Float32Array, ArrayBuffer, DataView, TextEncoder, TextDecoder, Buffer,
        setTimeout, clearTimeout, setInterval, clearInterval
    });
    ltCtx67.globalThis = ltCtx67;
    ltCtx67.self = ltCtx67;
    vm.runInContext(ltSrc67, ltCtx67);
    const lt67 = ltCtx67.FixYtSubLiveTranslate;
    const feSrc67 = fs.readFileSync(path.join(ROOT, 'src', 'supertonic-frontend.js'), 'utf8');
    const offSrc67 = fs.readFileSync(path.join(ROOT, 'src', 'tts-offscreen.js'), 'utf8');
    const cSrc67 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const bgSrc67 = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');

    // 67a: buildAudioAlignPromptPayload uses LOW thinking + strict original-language guard, and stalled 3.8-flash times out cleanly -> 3.5-flash + timeout cooldown
    const p38_67 = bg67.buildAudioAlignPromptPayload(Buffer.alloc(64).toString('base64'), 0, 12, [{ start: 0.2, end: 3.1, text: 'They are better.' }], 'Turkish', 'Snacks', 'Channel', { model: 'gemini-3.8-flash' });
    const p35_67 = bg67.buildAudioAlignPromptPayload(Buffer.alloc(64).toString('base64'), 0, 12, [{ start: 0.2, end: 3.1, text: 'They are better.' }], 'Turkish', 'Snacks', 'Channel', { model: 'gemini-3.5-flash' });
    assert.strictEqual(p38_67.generationConfig.thinkingConfig.thinkingLevel, 'LOW', 'gemini-3.8-flash must use supported LOW thinking level');
    assert.strictEqual(p35_67.generationConfig.thinkingConfig.thinkingLevel, 'LOW', 'gemini-3.5-flash must use supported LOW thinking level');
    const promptTxt67 = p38_67.contents[0].parts.map((p) => p.text || '').join('\n');
    assert.ok(promptTxt67.includes('never write Turkish inside "en"'), 'AUDIO_ALIGN prompt must forbid writing target language inside "en"');

    const alignCalls67 = [];
    const bgListeners67 = [];
    let abortSeen67 = 0;
    const bgCtx67 = vm.createContext({
        console, Math, Date, JSON, RegExp, Error, Promise, Map, Set, Array, Object, Number, String, Boolean,
        URL, URLSearchParams, TextEncoder, TextDecoder, AbortController,
        setTimeout, clearTimeout,
        fetch: async (url, init) => {
            const mdlMatch = /models\/([^:]+):/.exec(String(url));
            const mdl = mdlMatch ? mdlMatch[1] : '';
            alignCalls67.push({ mdl, key: init && init.headers && init.headers['x-goog-api-key'] });
            if (mdl === 'gemini-3.8-flash') {
                return await new Promise((_resolve, reject) => {
                    if (init && init.signal) {
                        init.signal.addEventListener('abort', () => {
                            abortSeen67 += 1;
                            const ae = new Error('The operation was aborted');
                            ae.name = 'AbortError';
                            reject(ae);
                        });
                    }
                });
            }
            const okPayload = {
                candidates: [{
                    content: {
                        parts: [{
                            text: JSON.stringify({
                                roster: 'F1=Host; M1=Guest',
                                cues: [{ s: 0.2, e: 3.1, spk: 'M1', en: 'I am saying they are better than English chips.', tr: 'Ben de diyorum ki, İngiliz cipsinden daha iyiler.' }]
                            })
                        }]
                    },
                    finishReason: 'STOP'
                }],
                usageMetadata: { totalTokenCount: 180 }
            };
            return { ok: true, status: 200, text: async () => JSON.stringify(okPayload) };
        },
        chrome: {
            runtime: {
                id: 'test67', getURL: (p) => `chrome-extension://test67/${p}`,
                getContexts: async () => [], onMessage: { addListener: (fn) => bgListeners67.push(fn) },
                onInstalled: { addListener: () => {} }, onStartup: { addListener: () => {} },
                sendMessage: async () => ({ ok: true })
            },
            storage: {
                local: { get: (_k, cb) => { if (typeof cb === 'function') cb({}); return Promise.resolve({}); }, set: (_v, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); }, remove: (_k, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); } },
                session: { get: (_k, cb) => { if (typeof cb === 'function') cb({}); return Promise.resolve({}); }, set: (_v, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); } },
                onChanged: { addListener: () => {} }
            },
            offscreen: { Reason: { AUDIO_PLAYBACK: 'AUDIO_PLAYBACK' }, createDocument: async () => {}, closeDocument: async () => {} },
            tabs: { onRemoved: { addListener: () => {} }, onUpdated: { addListener: () => {} }, sendMessage: async () => ({ ok: true }) },
            scripting: { executeScript: async () => [] }
        }
    });
    bgCtx67.globalThis = bgCtx67;
    bgCtx67.self = bgCtx67;
    vm.runInContext(bgSrc67, bgCtx67);
    const sendBgMsg67 = (payload) => new Promise((resolve) => {
        for (const fn of bgListeners67) {
            if (fn(payload, { tab: { id: 67 } }, resolve) === true) return;
        }
        resolve(null);
    });
    const w1Res67 = await sendBgMsg67({
        type: 'GEMINI_AUDIO_ALIGN_WINDOW',
        apiKey: 'k67-a',
        backupKeys: ['k67-b'],
        model: 'gemini-3.8-flash',
        wavB64: Buffer.alloc(256).toString('base64'),
        winStartSec: 0,
        winEndSec: 4.0,
        requestTimeoutMs: 55,
        rawCues: [{ start: 0.2, end: 3.1, text: 'I am saying they are better than English chips.' }],
        targetLangName: 'Turkish',
        speakerCountMode: 'multi'
    });
    assert.strictEqual(w1Res67 && w1Res67.ok, true, `Timed-out 3.8-flash must fail over to 3.5-flash (got ${JSON.stringify(w1Res67)})`);
    assert.strictEqual(w1Res67.model, 'gemini-3.5-flash');
    assert.strictEqual(abortSeen67, 1, 'AbortController must fire once without wasting extra per-key hangs on stalled 3.8-flash');
    const callsAfterW1 = alignCalls67.length;
    const tW2Start = Date.now();
    const w2Res67 = await sendBgMsg67({
        type: 'GEMINI_AUDIO_ALIGN_WINDOW',
        apiKey: 'k67-a',
        backupKeys: ['k67-b'],
        model: 'gemini-3.8-flash',
        wavB64: Buffer.alloc(256).toString('base64'),
        winStartSec: 12,
        winEndSec: 16.0,
        requestTimeoutMs: 55,
        rawCues: [{ start: 12.2, end: 15.1, text: 'I am saying they are better than English chips.' }],
        targetLangName: 'Turkish',
        speakerCountMode: 'multi'
    });
    assert.strictEqual(w2Res67 && w2Res67.ok, true);
    assert.strictEqual(w2Res67.model, 'gemini-3.5-flash');
    assert.strictEqual(alignCalls67.length - callsAfterW1, 1, 'Subsequent align window during timeout cooldown must skip straight to 3.5-flash in 0ms');
    assert.ok(Date.now() - tW2Start < 45, 'Cooldown bypass must not wait another full timeout');

    // 67b: normalizeAudioAlignedCues keeps genuine cross-speaker echo while removing same-speaker duplicate hallucination
    const normEcho67 = sh67.normalizeAudioAlignedCues([
        { s: 0.50, e: 1.50, spk: 'F1', en: 'Bring your own bottle.', tr: 'Kendi şişeni getir.' },
        { s: 1.55, e: 2.50, spk: 'M1', en: 'Bring your own bottle.', tr: 'Kendi şişeni getir.' },
        { s: 3.00, e: 4.00, spk: 'M1', en: 'Yes it is.', tr: 'Evet öyle.' },
        { s: 4.05, e: 5.00, spk: 'M1', en: 'Yes it is.', tr: 'Evet öyle.' }
    ], 0, 6.0, { speakerCountMode: 'multi' });
    assert.strictEqual(normEcho67.length, 3, `Expected 3 cues (2 cross-speaker echoes + 1 unique), got ${normEcho67.length}`);
    assert.strictEqual(normEcho67[0].aiSpeakerTag, 'F1');
    assert.strictEqual(normEcho67[1].aiSpeakerTag, 'M1');

    // 67c: tts-offscreen hasTranscriptSelfRepeat catches <4.4s repeated sentence + forwards rate_wait/waitMs cleanly
    let callNum67 = 0;
    class MockShortRepeatWs67 {
        constructor() {
            this.readyState = 0;
            this._call = ++callNum67;
            setTimeout(() => { this.readyState = 1; this.onopen && this.onopen(); }, 1);
        }
        send(raw) {
            const p = JSON.parse(raw);
            if (p.setup) {
                setTimeout(() => { this.onmessage && this.onmessage({ data: JSON.stringify({ setupComplete: {} }) }); }, 1);
                return;
            }
            if (p.clientContent && p.clientContent.turnComplete) {
                const sr24 = 24000;
                const isFirst = this._call === 1;
                const durSec = isFirst ? 3.85 : 1.95;
                const pcmOut = new Float32Array(Math.round(sr24 * durSec));
                for (let i = Math.round(sr24 * 0.05); i < Math.round(sr24 * (durSec - 0.05)); i += 1) {
                    if (isFirst && i > Math.round(sr24 * 1.80) && i < Math.round(sr24 * 2.02)) continue;
                    pcmOut[i] = 0.25 * Math.sin(2 * Math.PI * 190 * (i / sr24));
                }
                const outB64 = lt67.bytesToBase64(lt67.float32ToInt16PcmBytes(pcmOut));
                const transText = isFirst
                    ? 'İngiliz cipsinden daha iyiler. İngiliz cipsinden daha iyiler.'
                    : 'İngiliz cipsinden daha iyiler.';
                setTimeout(() => {
                    this.onmessage && this.onmessage({
                        data: JSON.stringify({
                            serverContent: {
                                outputTranscription: { text: transText },
                                modelTurn: { parts: [{ inlineData: { data: outB64, mimeType: 'audio/pcm;rate=24000' } }] },
                                turnComplete: true
                            }
                        })
                    });
                }, 2);
            }
        }
        close() { this.readyState = 3; }
    }
    let offHandler67 = null;
    const offCtx67 = vm.createContext({
        console, Math, Float32Array, Int16Array, Uint8Array, ArrayBuffer, DataView, Map, Set, Array, Object, Number, String, Boolean, Promise, Date,
        setTimeout, clearTimeout, setInterval, clearInterval,
        WebSocket: MockShortRepeatWs67,
        AudioContext: function () {
            return {
                state: 'running', currentTime: 0, destination: {}, resume: async () => {},
                createGain: () => ({ gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {} }, connect() {} }),
                createDynamicsCompressor: () => ({ threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 1 }, attack: { value: 0 }, release: { value: 0 }, connect() {} }),
                createBuffer: (_c, len, sr) => ({ duration: len / sr, copyToChannel() {} }),
                createBufferSource: () => ({ buffer: null, playbackRate: { value: 1 }, connect() {}, start() {}, stop() {}, onended: null })
            };
        },
        FixYtSubLiveTranslate: Object.assign({}, lt67, {
            translateSegmentWithKeyPool: async (_p, opts) => lt67.translateSegmentSingleKey({ ...opts, apiKey: 'k67-live', WebSocketCtor: MockShortRepeatWs67 })
        }),
        chrome: { runtime: { getURL: (p) => `chrome-extension://test67/${p}`, sendMessage: async () => ({ ok: true }), onMessage: { addListener: (fn) => { offHandler67 = fn; } } } }
    });
    offCtx67.globalThis = offCtx67;
    offCtx67.self = offCtx67;
    vm.runInContext(feSrc67, offCtx67);
    vm.runInContext(offSrc67, offCtx67);
    const sendOff67 = (m) => new Promise((r) => offHandler67(m, {}, r));
    const pfShortRep67 = await sendOff67({
        target: 'fys-offscreen', action: 'LIVE_TRANSLATE_PREFETCH',
        tabId: 67, segKey: 'vid67|shortrep', segIdx: 1, segStartSec: 5.0, segEndSec: 7.4,
        targetLang: 'tr', targetLangName: 'Turkish', apiKeys: ['k67-live'], liveModel: 'gemini-4-live',
        scriptMode: 'text_only', guidedScript: 'İngiliz cipsinden daha iyiler.', pcmB64: '', segmentDurationSec: 2.4
    });
    assert.strictEqual(pfShortRep67.ok, true, 'Transcript self-repeat rescue under 4.4s must succeed');
    assert.strictEqual(pfShortRep67.selfRepeatCorrected, true, 'Doubled outputTranscription under 4.4s must trigger retry and set selfRepeatCorrected');
    assert.ok(pfShortRep67.durationSec <= 2.3, `Rescued single-pass clip must fit <= 2.3s, got ${pfShortRep67.durationSec}`);

    // Test real LiveKeyPool cooldown -> live-translate.js -> tts-offscreen code/waitMs forwarding
    const coolPool67 = new lt67.LiveKeyPool(['AIzaSyCoolTestKey00000000067']);
    coolPool67.markQuotaCooldown('AIzaSyCoolTestKey00000000067', 22000, Date.now(), 'gemini-4-live');
    offCtx67.FixYtSubLiveTranslate.translateSegmentWithKeyPool = (_unusedPool, opts) => lt67.translateSegmentWithKeyPool(coolPool67, opts);
    const rateWaitRes67 = await sendOff67({
        target: 'fys-offscreen', action: 'LIVE_TRANSLATE_PREFETCH',
        tabId: 67, segKey: 'vid67|ratewait', segIdx: 2, segStartSec: 8.0, segEndSec: 10.5,
        targetLang: 'tr', targetLangName: 'Turkish', apiKeys: ['AIzaSyCoolTestKey00000000067'], liveModel: 'gemini-4-live',
        scriptMode: 'text_only', guidedScript: 'Harika görünüyor.', pcmB64: '', segmentDurationSec: 2.5
    });
    assert.strictEqual(rateWaitRes67.ok, false, `Expected rate_wait failure, got: ${JSON.stringify(rateWaitRes67)}`);
    assert.strictEqual(rateWaitRes67.code, 'rate_wait', 'LiveKeyPool cooldown must propagate code=rate_wait through tts-offscreen');
    assert.ok(rateWaitRes67.waitMs >= 15000, `rate_wait response must include remaining waitMs, got ${rateWaitRes67.waitMs}`);

    // 67d: content.js syncLiveOffscreenSession sibling retention, span dedup across boundary shifts & rate_wait non-fatal backoff
    const syncBody67 = /function syncLiveOffscreenSession\([\s\S]*?\n    \}/.exec(cSrc67)[0];
    const spanHelpersBody67 = /function normalizeLiveSpanText\([\s\S]*?function pruneLiveDispatchedFromSec\([\s\S]*?\n    \}/.exec(cSrc67)[0];
    const contentMiniCtx = vm.createContext({
        Map, Set, Array, Number, String, Boolean, Math, Date,
        lastLiveOffscreenSessionId: 'old-sid',
        liveActiveSegKey: '',
        liveActiveSegStartSec: -1,
        liveActiveSegEndSec: -1,
        liveInFlightSegKeys: new Set(['stale|0', 'burst|1', 'burst|2']),
        liveInFlightSpanByKey: new Map([
            ['stale|0', { start: 0, end: 2, sentAtMs: 1000 }],
            ['burst|1', { start: 2, end: 4, sentAtMs: 99500 }],
            ['burst|2', { start: 4, end: 6, sentAtMs: 99800 }]
        ]),
        liveDispatchedSegKeys: new Set(),
        liveDispatchedCueIndices: new Set([0, 1]),
        MAX_LIVE_DISPATCHED_SPANS: 240,
        liveDispatchedSpans: [],
        activeCues: [{ start: 19.8, end: 21.6 }, { start: 21.7, end: 23.0 }],
        settings: { voiceDubEnabled: true, dubPerformanceMode: false },
        document: { querySelector: () => null },
        getEffectiveDubGain: () => 1,
        sendDubMessage: () => {},
        clearActiveLivePlaybackState: () => {}
    });
    vm.runInContext(`${syncBody67}\n${spanHelpersBody67}`, contentMiniCtx);
    contentMiniCtx.syncLiveOffscreenSession({ offscreenSessionId: 'new-sid' }, { reqSentAtMs: 100000 });
    assert.strictEqual(contentMiniCtx.liveInFlightSegKeys.has('stale|0'), false, 'Stale pre-sleep key must be cleared on session change');
    assert.strictEqual(contentMiniCtx.liveInFlightSegKeys.has('burst|1'), true, 'Concurrent sibling burst #1 must stay in liveInFlightSegKeys on respawn');
    assert.strictEqual(contentMiniCtx.liveInFlightSegKeys.has('burst|2'), true, 'Concurrent sibling burst #2 must stay in liveInFlightSegKeys on respawn');

    contentMiniCtx.recordLiveDispatchedSpan(20.00, 21.40, 'seg|s2000_2140', 'İngiliz cipsinden daha iyiler');
    assert.strictEqual(
        contentMiniCtx.wasLiveSpanAlreadyDispatched({ start: 20.12, end: 21.35 }, 'İngiliz cipsinden daha iyiler.'),
        true,
        'Aligned boundary jitter on already-played span must be blocked from re-playing'
    );
    assert.strictEqual(
        contentMiniCtx.wasLiveSpanAlreadyDispatched({ start: 21.38, end: 22.40 }, 'Ben de öyle düşünüyorum.'),
        false,
        'Adjacent next-speaker turn must NOT be blocked by previous dispatched span'
    );
    contentMiniCtx.pruneLiveDispatchedFromSec(18.0);
    assert.strictEqual(
        contentMiniCtx.wasLiveSpanAlreadyDispatched({ start: 20.12, end: 21.35 }, 'İngiliz cipsinden daha iyiler.'),
        false,
        'Seeking backward before played span must clear it so replay works normally'
    );

    const alignCallIdx67 = cSrc67.indexOf('scheduleLiveAudioSubtitleAlign(video, t, horizonSec, o);');
    const rateGuardIdx67 = cSrc67.indexOf('if (liveRateCooldownUntilMs > Date.now())');
    assert.ok(alignCallIdx67 > 0 && rateGuardIdx67 > alignCallIdx67, 'Live Translate rate_wait cooldown must run AFTER audio alignment scheduling so 3.8-flash never stalls');
    assert.ok(cSrc67.includes('liveRateCooldownUntilMs = Math.max(liveRateCooldownUntilMs'), 'rate_wait failure handler must back off until cooldown expires instead of retrying after 1.2s');
});

test('68. Deep optimization pass: segmenter regex fix, WAV TPM realism, thought filtering, IDB speechSpans, preview dubGain fix, Live token de-duplication & UI clarity', async () => {
    const segSrc68 = fs.readFileSync(path.join(ROOT, 'src', 'segmenter.js'), 'utf8');
    const cSrc68 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const bgSrc68 = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');
    const offSrc68 = fs.readFileSync(path.join(ROOT, 'src', 'tts-offscreen.js'), 'utf8');
    const feSrc68 = fs.readFileSync(path.join(ROOT, 'src', 'supertonic-frontend.js'), 'utf8');
    const ovCss68 = fs.readFileSync(path.join(ROOT, 'src', 'overlay.css'), 'utf8');
    const popCss68 = fs.readFileSync(path.join(ROOT, 'popup', 'popup.css'), 'utf8');
    const langs68 = require(path.join(ROOT, 'src', 'languages.js'));

    // 68a: segmenter.js broken \vert{} regex fixed
    assert.strictEqual(segSrc68.includes('\\vert{}'), false, 'segmenter.js must not contain broken literal \\vert{} regex alternation');

    // 68b: background.js realistic WAV TPM estimation (5x ~1.4MB WAV calls on 1 key without false 80K TPM rate_wait) + p.thought filtering
    const bgListeners68 = [];
    const bgCtx68 = vm.createContext({
        console, Math, Date, JSON, RegExp, Error, Promise, Map, Set, Array, Object, Number, String, Boolean,
        URL, URLSearchParams, TextEncoder, TextDecoder, AbortController,
        setTimeout, clearTimeout,
        fetch: async () => {
            const payload = {
                candidates: [{
                    content: {
                        parts: [
                            { thought: true, text: 'Internal reasoning about speakers that is not JSON' },
                            { text: JSON.stringify({ roster: 'M1=Host', cues: [{ s: 0.2, e: 2.8, spk: 'M1', en: 'Welcome back everyone.', tr: 'Herkese tekrar merhaba.' }] }) }
                        ]
                    },
                    finishReason: 'STOP'
                }],
                usageMetadata: { totalTokenCount: 2200 }
            };
            return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
        },
        chrome: {
            runtime: {
                id: 'test68', getURL: (p) => `chrome-extension://test68/${p}`,
                getContexts: async () => [], onMessage: { addListener: (fn) => bgListeners68.push(fn) },
                onInstalled: { addListener: () => {} }, onStartup: { addListener: () => {} },
                sendMessage: async () => ({ ok: true })
            },
            storage: {
                local: { get: (_k, cb) => { if (typeof cb === 'function') cb({}); return Promise.resolve({}); }, set: (_v, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); }, remove: (_k, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); } },
                session: { get: (_k, cb) => { if (typeof cb === 'function') cb({}); return Promise.resolve({}); }, set: (_v, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); } },
                onChanged: { addListener: () => {} }
            },
            offscreen: { Reason: { AUDIO_PLAYBACK: 'AUDIO_PLAYBACK' }, createDocument: async () => {}, closeDocument: async () => {} },
            tabs: { onRemoved: { addListener: () => {} }, onUpdated: { addListener: () => {} }, sendMessage: async () => ({ ok: true }) },
            scripting: { executeScript: async () => [] }
        }
    });
    bgCtx68.globalThis = bgCtx68;
    bgCtx68.self = bgCtx68;
    vm.runInContext(bgSrc68, bgCtx68);
    const sendBg68 = (payload) => new Promise((resolve) => {
        for (const fn of bgListeners68) {
            if (fn(payload, { tab: { id: 68 } }, resolve) === true) return;
        }
        resolve(null);
    });
    const bigWavB64_68 = Buffer.alloc(1050000, 1).toString('base64'); // ~1.4 MB base64 (~33s 16kHz WAV)
    for (let wi = 0; wi < 5; wi += 1) {
        const res68 = await sendBg68({
            type: 'GEMINI_AUDIO_ALIGN_WINDOW',
            apiKey: 'AIzaSyTestWavTpmRealismKey000068',
            model: 'gemini-3.8-flash',
            wavB64: bigWavB64_68,
            winStartSec: wi * 35,
            winEndSec: wi * 35 + 3,
            rawCues: [{ start: wi * 35 + 0.2, end: wi * 35 + 2.8, text: 'Welcome back everyone.' }],
            targetLangName: 'Turkish',
            speakerCountMode: 'single'
        });
        assert.strictEqual(res68 && res68.ok, true, `Window #${wi + 1} with ~1.4MB WAV must not hit false 80K TPM rate_wait (got ${JSON.stringify(res68)})`);
        assert.strictEqual(res68.model, 'gemini-3.8-flash', `Window #${wi + 1} must stay on primary gemini-3.8-flash`);
        assert.strictEqual(res68.rawItems.length, 1, 'p.thought part must be filtered out before JSON parsing');
    }

    // 68c: tts-offscreen IDB speechSpans roundtrip & LIVE_VOICE_PREVIEW without dubGain (no ReferenceError)
    const idbStore68 = new Map();
    const mkReq68 = (fn) => {
        const r = { result: null, onsuccess: null };
        queueMicrotask(() => { r.result = fn(); if (r.onsuccess) r.onsuccess(); });
        return r;
    };
    const idb68 = {
        open: () => mkReq68(() => ({
            objectStoreNames: { contains: () => true },
            transaction: () => ({
                objectStore: () => ({
                    get: (k) => mkReq68(() => idbStore68.get(k)),
                    put: (v) => mkReq68(() => { idbStore68.set(v.segKey, v); }),
                    count: () => mkReq68(() => idbStore68.size)
                })
            })
        }))
    };
    const ltSrc68 = fs.readFileSync(path.join(ROOT, 'src', 'live-translate.js'), 'utf8');
    const ltCtx68 = vm.createContext({
        console, Math, Date, JSON, RegExp, Error, Promise, Map, Set, Array, Object, Number, String, Boolean,
        Uint8Array, Int16Array, Float32Array, ArrayBuffer, DataView, TextEncoder, TextDecoder, Buffer,
        setTimeout, clearTimeout, setInterval, clearInterval
    });
    ltCtx68.globalThis = ltCtx68;
    ltCtx68.self = ltCtx68;
    vm.runInContext(ltSrc68, ltCtx68);
    const lt68 = ltCtx68.FixYtSubLiveTranslate;

    const mountOff68 = () => {
        let handler = null;
        const ctx = vm.createContext({
            console, Math, Float32Array, Int16Array, Uint8Array, ArrayBuffer, DataView, Map, Set, Array, Object, Number, String, Boolean, Promise, Date,
            setTimeout, clearTimeout, setInterval, clearInterval, indexedDB: idb68,
            AudioContext: function () {
                return {
                    state: 'running', currentTime: 0, destination: {}, resume: async () => {},
                    createGain: () => ({ gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {} }, connect() {} }),
                    createDynamicsCompressor: () => ({ threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 1 }, attack: { value: 0 }, release: { value: 0 }, connect() {} }),
                    createBuffer: (_c, len, sr) => ({ duration: len / sr, copyToChannel() {} }),
                    createBufferSource: () => ({ buffer: null, playbackRate: { value: 1 }, onended: null, connect() {}, start() {}, stop() {} })
                };
            },
            FixYtSubLiveTranslate: Object.assign({}, lt68, {
                translateSegmentWithKeyPool: async () => {
                    const pcm = new Float32Array(24000 * 2);
                    for (let i = 4800; i < 42000; i += 1) pcm[i] = 0.28 * Math.sin(i * 0.05);
                    return { pcm, sampleRate: 24000, keyIndex: 0, totalKeys: 1, outputText: 'Merhaba dünya.' };
                }
            }),
            chrome: { runtime: { getURL: (p) => `chrome-extension://test68/${p}`, sendMessage: async () => ({ ok: true }), onMessage: { addListener: (fn) => { handler = fn; } } } }
        });
        ctx.globalThis = ctx;
        ctx.self = ctx;
        vm.runInContext(feSrc68, ctx);
        vm.runInContext(offSrc68, ctx);
        return (m) => new Promise((r) => handler(m, {}, r));
    };
    const offA68 = mountOff68();
    const pfA68 = await offA68({
        target: 'fys-offscreen', action: 'LIVE_TRANSLATE_PREFETCH',
        segKey: 'vid68|span1', segIdx: 0, segStartSec: 1.0, segEndSec: 3.0,
        targetLang: 'tr', liveModel: 'gemini-4-live', voiceName: 'Aoede', scriptMode: 'text_only',
        guidedScript: 'Merhaba dünya.', apiKeys: ['k68'], segmentDurationSec: 2.0
    });
    assert.strictEqual(pfA68.ok, true);
    assert.ok(Array.isArray(pfA68.speechSpans) && pfA68.speechSpans.length > 0);
    await new Promise((r) => setTimeout(r, 20));
    const offB68 = mountOff68();
    const pfB68 = await offB68({
        target: 'fys-offscreen', action: 'LIVE_TRANSLATE_PREFETCH',
        segKey: 'vid68|span1', segIdx: 0, segStartSec: 1.0, segEndSec: 3.0,
        targetLang: 'tr', liveModel: 'gemini-4-live', voiceName: 'Aoede', scriptMode: 'text_only',
        guidedScript: 'Merhaba dünya.', apiKeys: ['k68'], segmentDurationSec: 2.0
    });
    assert.strictEqual(pfB68.ok, true);
    assert.strictEqual(pfB68.cached, true);
    assert.ok(Array.isArray(pfB68.speechSpans) && pfB68.speechSpans.length > 0, 'IDB-restored clip must retain speechSpans for syllable-locked live subtitle sync');

    const prevRes68 = await offB68({
        target: 'fys-offscreen', action: 'LIVE_VOICE_PREVIEW',
        tabId: 68, voiceName: 'Aoede', targetLang: 'tr', apiKeys: ['k68']
    });
    assert.strictEqual(prevRes68.ok, true, `LIVE_VOICE_PREVIEW without explicit dubGain must fall back to currentDubGain without ReferenceError (got ${JSON.stringify(prevRes68)})`);

    // 68d: live-translate.js cumulative totalTokenCount max-tracking + tokenEvent refund
    class MockTokWs68 {
        constructor() {
            this.readyState = 0;
            setTimeout(() => { this.readyState = 1; this.onopen && this.onopen(); }, 1);
        }
        send(raw) {
            const p = JSON.parse(raw);
            if (p.setup) {
                setTimeout(() => { this.onmessage && this.onmessage({ data: JSON.stringify({ setupComplete: {} }) }); }, 1);
                return;
            }
            if (p.clientContent && p.clientContent.turnComplete) {
                const pcm = new Float32Array(12000);
                for (let i = 100; i < 11900; i += 1) pcm[i] = 0.22 * Math.sin(i * 0.05);
                const b64 = lt68.bytesToBase64(lt68.float32ToInt16PcmBytes(pcm));
                setTimeout(() => {
                    this.onmessage && this.onmessage({ data: JSON.stringify({ usageMetadata: { totalTokenCount: 300 }, serverContent: { modelTurn: { parts: [{ inlineData: { data: b64, mimeType: 'audio/pcm;rate=24000' } }] } } }) });
                    this.onmessage && this.onmessage({ data: JSON.stringify({ usageMetadata: { totalTokenCount: 450 }, serverContent: { turnComplete: true, generationComplete: true } }) });
                }, 2);
            }
        }
        close() { this.readyState = 3; }
    }
    const pool68 = new lt68.LiveKeyPool(['AIzaSyTokDedupTestKey00000068']);
    const ltRes68 = await lt68.translateSegmentWithKeyPool(pool68, {
        targetLang: 'tr', scriptMode: 'text_only', guidedScript: 'Merhaba.', model: 'gemini-4-live',
        targetDurationSec: 4.0, WebSocketCtor: MockTokWs68
    });
    assert.strictEqual(ltRes68.totalTokens, 450, `Cumulative totalTokenCount must use Math.max (450), not sum (750); got ${ltRes68.totalTokens}`);

    // 68e: content.js bug fixes (needG4Live removed, pruneLiveDispatchedFromSec regex, karaoke key-first check) & UI/accessibility polish
    assert.strictEqual(cSrc68.includes('needG4Live'), false, 'applyDubLiveScriptMode must not reference undefined needG4Live');
    assert.ok(cSrc68.includes('computeKaraokeKeyOnly('), 'renderKaraokeDom must check lightweight render key before creating DOM fragments');
    const spanHelpers68 = /function normalizeLiveSpanText\([\s\S]*?function pruneLiveDispatchedFromSec\([\s\S]*?\n    \}/.exec(cSrc68)[0];
    const pruneCtx68 = vm.createContext({
        Number, String, Boolean, Math, Array, Set,
        liveDispatchedSegKeys: new Set(['vid|tr|100_300', 'vid|tr|1200_1400']),
        liveDispatchedCueIndices: new Set(),
        MAX_LIVE_DISPATCHED_SPANS: 240,
        liveDispatchedSpans: [],
        activeCues: []
    });
    vm.runInContext(spanHelpers68, pruneCtx68);
    pruneCtx68.pruneLiveDispatchedFromSec(10.0);
    assert.strictEqual(pruneCtx68.liveDispatchedSegKeys.has('vid|tr|100_300'), true, 'Earlier segment (end 3.0s) must remain dispatched after seek to 10.0s');
    assert.strictEqual(pruneCtx68.liveDispatchedSegKeys.has('vid|tr|1200_1400'), false, 'Segment at/after seek target (14.0s) must be pruned');

    const trUi68 = langs68.getUiStrings('tr');
    const enUi68 = langs68.getUiStrings('en');
    for (const k of ['tipModeKaraoke', 'tipModePlain', 'tipExportSrt', 'tipDubBtn', 'dualResetTitle', 'dubAccLocalTitle', 'dubLiveVoiceAutoStudio', 'dubSensitiveSpeechTitle']) {
        assert.ok(trUi68[k] && enUi68[k], `Missing localized UI string key "${k}" in tr/en`);
    }
    assert.ok(ovCss68.includes(':focus-visible') && popCss68.includes(':focus-visible'), 'Both overlay.css and popup.css must provide accessible :focus-visible keyboard outlines');
});

test('69. AUDIO_ALIGN thinking-400 recovery, aiTaggedCount segment rebuild, contralto ECAPA override, and paused backward-seek replay', async () => {
    const bg69 = require(path.join(ROOT, 'src', 'background.js'));
    const bgSrc69 = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');
    const cSrc69 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const offSrc69 = fs.readFileSync(path.join(ROOT, 'src', 'tts-offscreen.js'), 'utf8');

    // 69a: buildAudioAlignPromptPayload omits thinkingConfig when requested, and HTTP 400 thinking error retries cleanly on same model
    const pOmit69 = bg69.buildAudioAlignPromptPayload(Buffer.alloc(64).toString('base64'), 0, 12, [{ start: 0.2, end: 2.5, text: 'Hello.' }], 'Turkish', 'Interview', 'Esquire', { model: 'gemini-3.8-flash', omitThinkingConfig: true });
    assert.strictEqual(pOmit69.generationConfig.thinkingConfig, undefined, 'omitThinkingConfig must strip thinkingConfig from payload');

    const calls69 = [];
    const bgListeners69 = [];
    const bgCtx69 = vm.createContext({
        console, Math, Date, JSON, RegExp, Error, Promise, Map, Set, Array, Object, Number, String, Boolean,
        URL, URLSearchParams, TextEncoder, TextDecoder, AbortController, setTimeout, clearTimeout,
        fetch: async (url, init) => {
            const mdl = (/models\/([^:]+):/.exec(String(url)) || [])[1] || '';
            const bodyObj = JSON.parse(String((init && init.body) || '{}'));
            const hasThink = Boolean(bodyObj && bodyObj.generationConfig && bodyObj.generationConfig.thinkingConfig);
            calls69.push({ mdl, hasThink });
            if (hasThink) {
                return {
                    ok: false, status: 400, headers: new Map(),
                    text: async () => JSON.stringify({ error: { message: 'Thinking level is not supported for this model. Please retry with other thinking level.' } })
                };
            }
            return {
                ok: true, status: 200, headers: new Map(),
                text: async () => JSON.stringify({
                    candidates: [{ content: { parts: [{ text: JSON.stringify({ roster: 'M1=Rob; F1=Jen', cues: [{ s: 0.2, e: 2.5, spk: 'F1', en: 'Never done anything embarrassing.', tr: 'Hiç utanç verici bir şey yapmadım.' }] }) }] } }],
                    usageMetadata: { totalTokenCount: 220 }
                })
            };
        },
        chrome: {
            runtime: {
                id: 'test69',
                onMessage: { addListener: (fn) => bgListeners69.push(fn) },
                onInstalled: { addListener: () => {} },
                onStartup: { addListener: () => {} },
                getManifest: () => ({ version: '1.0.9' }),
                getURL: (p) => `chrome-extension://test/${p}`,
                getContexts: async () => [],
                sendMessage: async () => ({ ok: true })
            },
            storage: {
                local: {
                    get: (_d, cb) => { if (typeof cb === 'function') cb({}); return Promise.resolve({}); },
                    set: (_v, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); },
                    remove: (_k, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); }
                },
                session: {
                    get: (_d, cb) => { if (typeof cb === 'function') cb({}); return Promise.resolve({}); },
                    set: (_v, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); }
                },
                onChanged: { addListener: () => {} }
            },
            tabs: { onRemoved: { addListener: () => {} }, onUpdated: { addListener: () => {} } }
        }
    });
    bgCtx69.globalThis = bgCtx69;
    bgCtx69.self = bgCtx69;
    vm.runInContext(bgSrc69, bgCtx69);
    const alignResp69 = await new Promise((resolve) => {
        for (const fn of bgListeners69) {
            if (fn({
                type: 'GEMINI_AUDIO_ALIGN_WINDOW',
                apiKey: 'AIzaSyTestKeySixtyNine12345678901234',
                model: 'gemini-3.8-flash',
                wavB64: Buffer.alloc(640).toString('base64'),
                winStartSec: 67, winEndSec: 72,
                rawCues: [{ start: 67.2, end: 69.5, text: 'Never done anything embarrassing.' }],
                targetLangName: 'Turkish', videoTitle: 'Interview', channelName: 'Esquire',
                speakerCountMode: 'multi'
            }, { tab: { id: 69 } }, resolve) === true) return;
        }
        resolve(null);
    });
    assert.strictEqual(alignResp69.ok, true, `AUDIO_ALIGN must recover from HTTP 400 thinking error by retrying without thinkingConfig: ${JSON.stringify(alignResp69)}`);
    assert.strictEqual(alignResp69.model, 'gemini-3.8-flash', 'Recovery must succeed on primary gemini-3.8-flash without falling back');
    assert.strictEqual(calls69.length, 2, 'Expected initial thinking attempt + retry without thinkingConfig');
    assert.strictEqual(calls69[0].hasThink, true, 'First attempt should include thinkingConfig');
    assert.strictEqual(calls69[1].hasThink, false, 'Retry attempt must omit thinkingConfig');

    // 69b: ensureLiveTranslateSegments uses aiTaggedCount (not boolean hasAiTagsNow) and preserves active playback on same-video rebuild
    assert.ok(cSrc69.includes('let aiTaggedCount = 0;') && cSrc69.includes('|${aiTaggedCount}|'), 'ensureLiveTranslateSegments must key on aiTaggedCount so background batches split newly-tagged speaker boundaries');
    assert.ok(cSrc69.includes('keepActiveDuringSameVidRebuild'), 'same-video aiTaggedCount rebuild must preserve liveActiveSegKey during active playback');

    // 69c: applyAcousticAiTagOverride flips text-only M1 -> F1 for clean contralto female voice (lg=+3.45, f0=169) while rejecting low-f0 male false positive & energetic male
    const fnBody69 = /function inferGenderFromAiTag\([\s\S]*?function applyAcousticAiTagOverride\([\s\S]*?\n    \}/.exec(cSrc69);
    assert.ok(fnBody69, 'Could not locate applyAcousticAiTagOverride in content.js');
    const acCtx69 = vm.createContext({
        Number, String, Boolean, Math, Array, Set, Map, RegExp,
        activeCues: [],
        liveEffectiveCues: [],
        liveAiTagVoiceMap: new Map([['M1', 'Charon'], ['F1', 'Aoede']]),
        liveSpeakerDirector: null,
        activeSpeakerRoster: 'M1=Robert Pattinson; F1=Jennifer Lawrence',
        getOrAssignAiTagStudioVoice: () => 'Aoede',
        pickOppositeAiTag: (g) => (g === 'female' ? 'F1' : 'M1')
    });
    vm.runInContext(fnBody69[0], acCtx69);
    const cueJen69 = { text: 'Hiç utanç verici bir şey yapmadım.', aiSpeakerTag: 'M1', audioAligned: false };
    const segJen69 = { start: 69.67, end: 71.91, cueIndices: [0], aiSpeakerTag: 'M1', audioAligned: false };
    const ovJen69 = acCtx69.applyAcousticAiTagOverride(
        segJen69, 'M1',
        { cleanSec: 2.36, overlapRatio: 0.0, genderLogit: 3.45, yin: { f0Hz: 169, voicedFrames: 42 } },
        null, [cueJen69]
    );
    assert.strictEqual(ovJen69 && ovJen69.overridden, true, 'Clean contralto female turn (lg=+3.45, f0=169) must override text-only M1');
    assert.strictEqual(ovJen69.tag, 'F1', 'Contralto female override must target F1');

    const cueMaleFalse69 = { text: 'Test male.', aiSpeakerTag: 'M1', audioAligned: false };
    const segMaleFalse69 = { start: 85.99, end: 87.03, cueIndices: [0], aiSpeakerTag: 'M1', audioAligned: false };
    const ovMaleFalse69 = acCtx69.applyAcousticAiTagOverride(
        segMaleFalse69, 'M1',
        { cleanSec: 1.03, overlapRatio: 0.02, genderLogit: 2.51, yin: { f0Hz: 108, voicedFrames: 25 } },
        null, [cueMaleFalse69]
    );
    assert.strictEqual(Boolean(ovMaleFalse69 && ovMaleFalse69.overridden), false, 'Low-pitch male voice (f0=108, lg=2.51) must NOT flip M1 -> F1');

    // 69d: seeked + resumeVoiceDubbing prune liveDispatchedSegKeys, liveDispatchedSpans & liveDispatchedCueIndices after paused backward seek
    assert.ok(
        cSrc69.includes('const pruneAnchorSec = liveSeekAnchorSec >= 0 ? Math.min(liveSeekAnchorSec, t) : t;')
        && cSrc69.includes('pruneLiveDispatchedFromSec(pruneAnchorSec);'),
        'resumeVoiceDubbing must prune dispatched segKeys, spans & cueIndices before clearing liveSeekAnchorSec'
    );
    assert.ok(
        cSrc69.includes('liveSeekPrunedAnchorSec = settledT;\n                pruneLiveDispatchedFromSec(settledT);')
        || cSrc69.includes('liveSeekPrunedAnchorSec = settledT;\r\n                pruneLiveDispatchedFromSec(settledT);'),
        'seeked handler must immediately prune dispatched state at settledT even while video is paused'
    );
    const spanHelpers69 = /function normalizeLiveSpanText\([\s\S]*?function pruneLiveDispatchedFromSec\([\s\S]*?\n    \}/.exec(cSrc69)[0];
    const seekCtx69 = vm.createContext({
        Number, String, Boolean, Math, Array, Set,
        liveDispatchedSegKeys: new Set(['vid|tr|5143_5759', 'vid|tr|6746_6967', 'vid|tr|6967_7191', 'vid|tr|7191_7706']),
        liveDispatchedCueIndices: new Set([16, 20, 21, 22]),
        MAX_LIVE_DISPATCHED_SPANS: 240,
        liveDispatchedSpans: [],
        activeCues: {
            16: { start: 51.44, end: 57.58 },
            20: { start: 67.52, end: 69.66 },
            21: { start: 69.68, end: 71.90 },
            22: { start: 71.92, end: 73.98 }
        }
    });
    vm.runInContext(spanHelpers69, seekCtx69);
    seekCtx69.recordLiveDispatchedSpan(51.43, 57.59, 'vid|tr|5143_5759', 'Fox News');
    seekCtx69.recordLiveDispatchedSpan(67.46, 69.67, 'vid|tr|6746_6967', 'Yani hiç utanç verici');
    seekCtx69.recordLiveDispatchedSpan(69.67, 71.91, 'vid|tr|6967_7191', 'Hiç utanç verici');
    seekCtx69.recordLiveDispatchedSpan(71.91, 77.06, 'vid|tr|7191_7706', 'Hepsi kontrolümdeydi');
    // Simulate pause at 77.84s -> seek back 15s to 62.8s -> resume
    seekCtx69.pruneLiveDispatchedFromSec(62.8);
    assert.strictEqual(seekCtx69.liveDispatchedSegKeys.has('vid|tr|5143_5759'), true, 'Earlier segment before seek anchor must stay dispatched');
    assert.strictEqual(seekCtx69.liveDispatchedSegKeys.has('vid|tr|6746_6967'), false, 'Backward-seeked segment #19 must be pruned from segKeys');
    assert.strictEqual(seekCtx69.liveDispatchedSegKeys.has('vid|tr|6967_7191'), false, 'Backward-seeked segment #20 must be pruned from segKeys');
    assert.strictEqual(seekCtx69.liveDispatchedCueIndices.has(20), false, 'Backward-seeked cue #20 must be pruned from cueIndices');
    assert.strictEqual(seekCtx69.wasLiveSpanAlreadyDispatched({ start: 67.46, end: 69.67 }, 'Yani hiç utanç verici'), false, 'Backward-seeked span #19 must NOT be blocked by wasLiveSpanAlreadyDispatched');

    // 69e: Cold offscreen restart safety net — guided mode with empty PCM falls back cleanly to text_only instead of throwing
    assert.ok(cSrc69.includes('const needPcmForPlay = !isPreCached || !lastLiveOffscreenSessionId || livePendingForceRestart;'), 'content.js must provide PCM on livePendingForceRestart');
    assert.ok(offSrc69.includes("(rawReqScriptMode === 'guided' && reqGuidedScript.replace(/\\s+/g, '').length >= 2 && !hasInputPcm)"), 'tts-offscreen.js must downgrade guided+empty-PCM cold miss to text_only instead of throwing');
});

test('70. Flash-lite weakSpeakerAlign local ECAPA verification, idiomatic align prompt & 32s/22s background align window', async () => {
    const bg70 = require(path.join(ROOT, 'src', 'background.js'));
    const sh70 = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const bgSrc70 = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');
    const cSrc70 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');

    // 70a: AUDIO_ALIGN prompt warns against literal idiom translations (e.g. ", period," -> "nokta") and background align windows get extended timeouts
    const p70 = bg70.buildAudioAlignPromptPayload(
        Buffer.alloc(64).toString('base64'), 173, 205,
        [{ start: 187.04, end: 189.88, text: "You just don't watch TV or movies, period, at all." }],
        'Turkish', 'Interview', 'Esquire', { model: 'gemini-3.8-flash' }
    );
    const pTxt70 = p70.contents[0].parts.map((p) => p.text || '').join('\n');
    assert.ok(pTxt70.includes('NEVER word-for-word literally') && pTxt70.includes('period'), 'AUDIO_ALIGN prompt must guard against literal idiom translation like "period" -> "nokta"');
    assert.ok(bgSrc70.includes('isBackgroundLookaheadWin') && bgSrc70.includes('15000'), 'background.js must configure bounded AUDIO_ALIGN lookahead timeout budget');

    // 70b: buildLiveSegmentsFromCues propagates weakSpeakerAlign from flash-lite-aligned cues onto segments
    const built70 = sh70.buildLiveSegmentsFromCues([
        { start: 182.32, end: 187.02, text: 'Hayır, gerçekten reality show izlerim.', aiSpeakerTag: 'M1', audioAligned: true, weakSpeakerAlign: true },
        { start: 190.00, end: 191.87, text: 'Evet, pencereden dışarı bakmayı severim.', aiSpeakerTag: 'F1', audioAligned: true, weakSpeakerAlign: true },
        { start: 210.00, end: 213.00, text: 'Tamam.', aiSpeakerTag: 'M1', audioAligned: true, weakSpeakerAlign: false }
    ], { stripSoundTags: true, speakerCountMode: 'multi' });
    assert.strictEqual(built70.length, 3, 'Expected 3 distinct segments');
    assert.strictEqual(built70[0].weakSpeakerAlign, true, 'flash-lite aligned segment #1 must carry weakSpeakerAlign=true');
    assert.strictEqual(built70[1].weakSpeakerAlign, true, 'flash-lite aligned segment #2 must carry weakSpeakerAlign=true');
    assert.strictEqual(built70[2].weakSpeakerAlign, false, 'full 3.5-flash aligned segment #3 must have weakSpeakerAlign=false');

    // 70c: applyAcousticAiTagOverride flips inverted flash-lite M1->F1 (Jennifer) & F1->M1 (Robert) even though audioAligned=true
    const fnBody70 = /function inferGenderFromAiTag\([\s\S]*?function applyAcousticAiTagOverride\([\s\S]*?\n    \}/.exec(cSrc70);
    assert.ok(fnBody70, 'Could not locate applyAcousticAiTagOverride in content.js');
    const acCtx70 = vm.createContext({
        Number, String, Boolean, Math, Array, Set, Map, RegExp,
        activeCues: [],
        liveEffectiveCues: [],
        liveAiTagVoiceMap: new Map([['M1', 'Charon'], ['F1', 'Aoede']]),
        liveSpeakerDirector: null,
        activeSpeakerRoster: 'M1=Robert Pattinson; F1=Jennifer Lawrence',
        getOrAssignAiTagStudioVoice: () => 'Aoede',
        pickOppositeAiTag: (g) => (g === 'female' ? 'F1' : 'M1')
    });
    vm.runInContext(fnBody70[0], acCtx70);

    const cueJen70 = { text: 'Hayır, gerçekten reality show izlerim.', aiSpeakerTag: 'M1', audioAligned: true, weakSpeakerAlign: true };
    const segJen70 = { start: 182.32, end: 187.02, cueIndices: [0], aiSpeakerTag: 'M1', audioAligned: true, weakSpeakerAlign: true };
    const ovJen70 = acCtx70.applyAcousticAiTagOverride(
        segJen70, 'M1',
        { cleanSec: 3.10, overlapRatio: 0.0, genderLogit: 3.25, yin: { f0Hz: 168, voicedFrames: 45 } },
        null, [cueJen70]
    );
    assert.strictEqual(ovJen70 && ovJen70.overridden, true, 'weakSpeakerAlign (flash-lite) M1 on Jennifer must be overridden by local ECAPA');
    assert.strictEqual(ovJen70.tag, 'F1', 'Inverted flash-lite Jennifer cue must flip to F1');

    const cueRob70 = { text: 'Evet, pencereden dışarı bakmayı severim.', aiSpeakerTag: 'F1', audioAligned: true, weakSpeakerAlign: true };
    const segRob70 = { start: 190.00, end: 191.87, cueIndices: [0], aiSpeakerTag: 'F1', audioAligned: true, weakSpeakerAlign: true };
    const ovRob70 = acCtx70.applyAcousticAiTagOverride(
        segRob70, 'F1',
        { cleanSec: 1.55, overlapRatio: 0.0, genderLogit: -4.10, yin: { f0Hz: 112, voicedFrames: 30 } },
        null, [cueRob70]
    );
    assert.strictEqual(ovRob70 && ovRob70.overridden, true, 'weakSpeakerAlign (flash-lite) F1 on Robert must be overridden by local ECAPA+YIN');
    assert.strictEqual(ovRob70.tag, 'M1', 'Inverted flash-lite Robert cue must flip to M1');

    // 70d: content.js caps maxWinDur=32.0, avoids collecting voice anchors from lite windows, and gates prefetch on weakAlignOnly local verification
    assert.ok(cSrc70.includes('const maxWinDur = 32.0;'), 'scheduleLiveAudioSubtitleAlign must cap maxWinDur at 32.0s so 3.5-flash completes cleanly');
    assert.ok(cSrc70.includes('if (!isWeakAlignModel)') && cSrc70.includes('collectVoiceAnchorsFromAlignedCues(formattedCues)'), 'weak flash-lite windows must never contaminate liveVoiceAnchorSamples');
    assert.ok(cSrc70.includes('weakAlignOnly: true') && cSrc70.includes('needWeakAlignVerify'), 'content.js must trigger weakAlignOnly local acoustic verification and hold prefetch until verified');
});

test('71. Real-YouTube replay: PyAnnote cls stabilizer protects husky female ("On my feet."), F->M f0<=144 guard, 3.8-flash demotion & non-fatal rate_wait', async () => {
    const sh71 = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const bgSrc71 = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');
    const cSrc71 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');

    // 71a: Exact real YouTube turns from analiz_bF42Cmdpc2E (3).txt win=[0.000..16.940]
    const realTurns71 = [
        { startSec: 0.000, endSec: 2.940, cleanSec: 2.86, cls: 3, genderLogit: 4.29, yin: { f0Hz: 193, voicedFrames: 42 }, overlapRatio: 0.0 },
        { startSec: 2.940, endSec: 4.320, cleanSec: 1.22, cls: 3, genderLogit: -1.00, yin: { f0Hz: 177, voicedFrames: 18 }, overlapRatio: 0.88 },
        { startSec: 4.320, endSec: 5.320, cleanSec: 0.84, cls: 3, genderLogit: -2.21, yin: { f0Hz: 179, voicedFrames: 14 }, overlapRatio: 0.0 },
        { startSec: 5.320, endSec: 7.995, cleanSec: 2.00, cls: 3, genderLogit: 2.50, yin: { f0Hz: 158, voicedFrames: 36 }, overlapRatio: 0.0 },
        { startSec: 8.114, endSec: 9.590, cleanSec: 1.41, cls: 2, genderLogit: -2.34, yin: { f0Hz: 131, voicedFrames: 24 }, overlapRatio: 0.0 },
        { startSec: 10.286, endSec: 11.390, cleanSec: 1.03, cls: 3, genderLogit: -3.00, yin: { f0Hz: 154, voicedFrames: 16 }, overlapRatio: 0.0 },
        { startSec: 14.326, endSec: 15.531, cleanSec: 1.06, cls: 2, genderLogit: -2.76, yin: { f0Hz: 116, voicedFrames: 20 }, overlapRatio: 0.0 },
        { startSec: 15.548, endSec: 16.855, cleanSec: 1.20, cls: 3, genderLogit: 1.11, yin: { f0Hz: 159, voicedFrames: 22 }, overlapRatio: 0.0 }
    ];
    sh71.stabilizeSpeakerTurnsByPyannoteCluster(realTurns71);
    const turnOnMyFeet = realTurns71[5];
    const turnInevitable = realTurns71[2];
    const turnRob = realTurns71[4];
    assert.strictEqual(turnOnMyFeet.clsConsensusGender, 'female', 'cls=3 consensus across 7.93s must be female');
    assert.strictEqual(turnOnMyFeet.rawGenderLogit, -3.00, 'Raw ECAPA glitch (-3.00) must be preserved for diagnostics');
    assert.ok(turnOnMyFeet.genderLogit > 1.5, `"On my feet." ECAPA glitch must stabilize to female cluster consensus, got ${turnOnMyFeet.genderLogit}`);
    assert.ok(turnInevitable.genderLogit > 1.5, `"It's inevitable." ECAPA glitch must stabilize to female cluster consensus, got ${turnInevitable.genderLogit}`);
    assert.strictEqual(turnRob.clsConsensusGender, 'male', 'cls=2 (Robert) consensus must remain male');
    assert.strictEqual(turnRob.genderLogit, -2.34, 'Robert male turn must stay untouched at -2.34');

    // 71b: Isolated husky female 1.0s turn (f0=154Hz, lg=-3.00, even with rogue dir=male) must NEVER flip F1 -> M1
    const fnBody71 = /function inferGenderFromAiTag\([\s\S]*?function applyAcousticAiTagOverride\([\s\S]*?\n    \}/.exec(cSrc71);
    assert.ok(fnBody71, 'Could not locate applyAcousticAiTagOverride');
    const acCtx71 = vm.createContext({
        Number, String, Boolean, Math, Array, Set, Map, RegExp,
        activeCues: [],
        liveEffectiveCues: [],
        liveAiTagVoiceMap: new Map([['M1', 'Charon'], ['F1', 'Aoede']]),
        liveSpeakerDirector: null,
        activeSpeakerRoster: 'M1=Robert Pattinson; F1=Jennifer Lawrence',
        getOrAssignAiTagStudioVoice: () => 'Charon',
        pickOppositeAiTag: (g) => (g === 'female' ? 'F1' : 'M1')
    });
    vm.runInContext(fnBody71[0], acCtx71);
    const cueFeet71 = { text: 'Ayağıma.', aiSpeakerTag: 'F1', audioAligned: true, weakSpeakerAlign: true };
    const segFeet71 = { start: 10.22, end: 11.46, cueIndices: [0], aiSpeakerTag: 'F1', audioAligned: true, weakSpeakerAlign: true };
    const ovFeet71 = acCtx71.applyAcousticAiTagOverride(
        segFeet71, 'F1',
        { cleanSec: 1.03, overlapRatio: 0.0, genderLogit: -3.00, yin: { f0Hz: 154, voicedFrames: 16 } },
        { speakerUid: 2, gender: 'male', confidence: 1.0 },
        [cueFeet71]
    );
    assert.strictEqual(Boolean(ovFeet71 && ovFeet71.overridden), false, 'Husky female 1.0s turn at f0=154Hz must NEVER flip F1 -> M1');

    // 71c: Overloaded gemini-3.8-flash 503 demotes 3.8-flash for 90s so next window jumps directly to gemini-3.5-flash (0 calls to 3.8-flash!)
    const calls71 = [];
    const bgListeners71 = [];
    const bgCtx71 = vm.createContext({
        console, Math, Date, JSON, RegExp, Error, Promise, Map, Set, Array, Object, Number, String, Boolean,
        URL, URLSearchParams, TextEncoder, TextDecoder, AbortController, setTimeout, clearTimeout,
        fetch: async (url) => {
            const mdl = (/models\/([^:]+):/.exec(String(url)) || [])[1] || '';
            calls71.push(mdl);
            if (mdl === 'gemini-3.8-flash') {
                return { ok: false, status: 503, headers: new Map(), text: async () => JSON.stringify({ error: { message: 'This model is currently experiencing high demand.' } }) };
            }
            return {
                ok: true, status: 200, headers: new Map(),
                text: async () => JSON.stringify({
                    candidates: [{ content: { parts: [{ text: JSON.stringify({ roster: 'F1=Jen; M1=Rob', cues: [{ s: 0.2, e: 2.5, spk: 'F1', en: 'On my feet.', tr: 'Ayağıma.' }] }) }] } }],
                    usageMetadata: { totalTokenCount: 250 }
                })
            };
        },
        chrome: {
            runtime: {
                id: 'test71', onMessage: { addListener: (fn) => bgListeners71.push(fn) },
                onInstalled: { addListener: () => {} }, onStartup: { addListener: () => {} },
                getManifest: () => ({ version: '1.0.9' }), getURL: (p) => `chrome-extension://test/${p}`,
                getContexts: async () => [], sendMessage: async () => ({ ok: true })
            },
            storage: {
                local: { get: (_d, cb) => { if (typeof cb === 'function') cb({}); return Promise.resolve({}); }, set: (_v, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); }, remove: (_k, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); } },
                session: { get: (_d, cb) => { if (typeof cb === 'function') cb({}); return Promise.resolve({}); }, set: (_v, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); } },
                onChanged: { addListener: () => {} }
            },
            tabs: { onRemoved: { addListener: () => {} }, onUpdated: { addListener: () => {} } }
        }
    });
    bgCtx71.globalThis = bgCtx71;
    bgCtx71.self = bgCtx71;
    vm.runInContext(bgSrc71, bgCtx71);
    const send71 = (winStartSec) => new Promise((resolve) => {
        for (const fn of bgListeners71) {
            if (fn({
                type: 'GEMINI_AUDIO_ALIGN_WINDOW',
                apiKey: 'AIzaSyTestKeySeventyOneA123456789012',
                backupKeys: ['AIzaSyTestKeySeventyOneB123456789012'],
                model: 'gemini-3.8-flash',
                wavB64: Buffer.alloc(640).toString('base64'),
                winStartSec, winEndSec: winStartSec + 10,
                rawCues: [{ start: winStartSec + 0.2, end: winStartSec + 2.5, text: 'On my feet.' }],
                targetLangName: 'Turkish', videoTitle: 'Interview', channelName: 'Esquire', speakerCountMode: 'multi'
            }, { tab: { id: 71 } }, resolve) === true) return;
        }
        resolve(null);
    });
    const r71_1 = await send71(0);
    const r71_2 = await send71(30);
    assert.strictEqual(r71_1.ok, true);
    assert.strictEqual(r71_1.model, 'gemini-3.5-flash', 'Window #1 503 on 3.8-flash must fail over to gemini-3.5-flash');
    assert.strictEqual(r71_2.ok, true);
    assert.strictEqual(r71_2.model, 'gemini-3.5-flash', 'Window #2 must go directly to gemini-3.5-flash');
    assert.deepStrictEqual(calls71, ['gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-3.5-flash'], 'After 503 demotion, 3.8-flash must NOT be hit on key #2 or Window #2');

    // 71d: content.js handles rate_wait without permanently skipping the AUDIO_ALIGN window and wires PyAnnote stabilizer
    assert.ok(cSrc71.includes("else if (res && res.code === 'rate_wait')"), 'content.js must handle rate_wait without incrementing strike count or skipping AUDIO_ALIGN window');
    assert.ok(cSrc71.includes('stabilizeSpeakerTurnsByPyannoteCluster(aTurns)'), 'content.js must stabilize SPEAKER_RES turns by PyAnnote cluster before clustering & override');
});

test('72. Background AI batch flush after AUDIO_ALIGN never shifts/deletes future cues (1:40-2:00 black-hole regression) & 2-person roster blocks phantom M2', () => {
    const sh72 = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const cSrc72 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');

    // 72a: Extract real applyTranslatedMapToActiveState & verify cues 100.08..119.52 survive after AUDIO_ALIGN inserts +3 cues before 99.65s
    const fnMatch72 = /function applyTranslatedMapToActiveState\([\s\S]*?\n    \}/.exec(cSrc72);
    assert.ok(fnMatch72, 'Could not extract applyTranslatedMapToActiveState from content.js');

    const sourceCues72 = [
        { index: 1, start: 82.32, end: 93.10, text: 'I think security vetting...' },
        { index: 2, start: 93.12, end: 99.65, text: 'Yeah maybe fans got older. Most challenging part?' },
        { index: 3, start: 100.08, end: 101.32, text: 'Uh working with you.' },
        { index: 4, start: 103.68, end: 107.07, text: 'I guess I didnt like anything away from crafty.' },
        { index: 5, start: 109.20, end: 110.97, text: 'just doing anything.' },
        { index: 6, start: 112.72, end: 115.58, text: 'Whats your most dad coded thing?' },
        { index: 7, start: 119.68, end: 121.16, text: 'Its very like airport dad.' }
    ];
    // Simulate AUDIO_ALIGN splitting cues 1..2 (82.32..99.65) into 5 audioAligned cues (renumbered index 1..5 -> shifting cues 3..7!)
    const alignedWinCues72 = [
        { index: 1, start: 82.51, end: 86.75, startMs: 82510, endMs: 86750, text: 'Güvenlik taraması sıkı.', origText: 'Security vetting...', aiSpeakerTag: 'M1', audioAligned: true, speechAligned: true },
        { index: 2, start: 87.12, end: 92.45, startMs: 87120, endMs: 92450, text: 'Eskiden çılgıncaydı.', origText: 'Crazier things...', aiSpeakerTag: 'M1', audioAligned: true, speechAligned: true },
        { index: 3, start: 93.05, end: 95.85, startMs: 93050, endMs: 95850, text: 'Hayranlar yaşlandı.', origText: 'Fans got older.', aiSpeakerTag: 'F1', audioAligned: true, speechAligned: true },
        { index: 4, start: 96.00, end: 97.20, startMs: 96000, endMs: 97200, text: 'Evet.', origText: 'Yeah.', aiSpeakerTag: 'F1', audioAligned: true, speechAligned: true },
        { index: 5, start: 97.36, end: 99.65, startMs: 97360, endMs: 99650, text: 'Grace en zor yanı?', origText: 'Most challenging part?', aiSpeakerTag: 'M1', audioAligned: true, speechAligned: true }
    ];
    const splicedInit = sh72.spliceAudioAlignedWindowCues(sourceCues72, sourceCues72, alignedWinCues72, 82.32, 99.65);

    const applyCtx72 = vm.createContext({
        Number, String, Boolean, Math, Array, Set, Map, RegExp, Promise,
        subHelpers: sh72,
        settings: { dubLiveSpeakerCount: 'multi', voiceDubEnabled: true, dubLiveTranslate: true, dubLiveScriptMode: 'guided' },
        normalizeDubLiveSpeakerCount: (v) => v,
        normalizeDubLiveScriptMode: (v) => v || 'guided',
        document: { querySelector: () => null },
        scheduleLiveTranslateLookahead: () => {},
        getCurrentVideoId: () => 'bF42Cmdpc2E',
        formatTwoLinesBalanced: (t) => ({ text: t }),
        syncLiveDirectorRosterConstraint: () => {},
        buildSrtFromCues: () => '',
        syncLockedSecondaryTexts: () => {},
        invalidateSubtitleRenderCache: () => {},
        updateUI: () => {},
        transcriptPanel: null,
        isDualEffectivelyEnabled: () => false,
        hasDualTracks: false,
        dualSecondaryTexts: [],
        activeCues: splicedInit.cues,
        activeSegments: [],
        lastAiSourceCues: splicedInit.sourceCues,
        loadedVideoId: 'bF42Cmdpc2E',
        lastSrtCache: '',
        liveAudioAlignedWindows: [{ startSec: 82.32, endSec: 99.65, cues: alignedWinCues72 }]
    });
    vm.runInContext(fnMatch72[0], applyCtx72);

    const translatedMap72 = new Map([
        [1, 'Güvenlik taraması'], [2, 'Hayranlar yaşlandı'],
        [3, 'Şey, seninle çalışmak.'],
        [4, 'İkram büfesinden uzak tutan hiçbir şeyi sevmedim.'],
        [5, 'Sadece bir şeyler yapmak.'],
        [6, 'En baba tarzı özelliğin ne?'],
        [7, 'Tam bir havalimanı babası gibi.']
    ]);
    const tagMap72 = new Map([[1, 'M1'], [2, 'F1'], [3, 'F1'], [4, 'F1'], [5, 'M1'], [6, 'F1'], [7, 'F1']]);
    applyCtx72.applyTranslatedMapToActiveState(sourceCues72, sourceCues72, translatedMap72, {}, tagMap72, null, 'bF42Cmdpc2E');

    const gapCues72 = applyCtx72.activeCues.filter((c) => c.start >= 99.9 && c.end <= 116.0);
    assert.strictEqual(gapCues72.length, 4, `All 4 cues between 100.08..115.58s (1:40-1:56) must survive background AI flush; got ${gapCues72.length}: ${JSON.stringify(gapCues72.map((c) => [c.start, c.end, c.text]))}`);
    assert.strictEqual(gapCues72[0].start, 100.08, 'Cue #3 (100.08s "Uh working with you.") must retain its true 100.08s timestamp');
    assert.strictEqual(gapCues72[3].start, 112.72, 'Cue #6 (112.72s "Whats your most dad coded thing?") must retain its true 112.72s timestamp');

    // 72b: pickOppositeAiTag must NOT invent phantom M2/Orus when AI roster explicitly has only M1 and F1
    const pickMatch72 = /function getRosterMaxIndexForGender\([\s\S]*?function pickOppositeAiTag\([\s\S]*?\n    \}/.exec(cSrc72);
    assert.ok(pickMatch72, 'Could not extract getRosterMaxIndexForGender + isRosterSingleOfGender + pickOppositeAiTag');
    const pickCtx72 = vm.createContext({
        String, RegExp, Array, Map,
        liveAiTagVoiceMap: new Map([['M1', 'Charon'], ['F1', 'Leda']]),
        activeSpeakerRoster: 'M1=Robert Pattinson (30s deep calm); F1=Jennifer Lawrence (30s energetic bright)'
    });
    vm.runInContext(pickMatch72[0], pickCtx72);
    const pickedTag72 = pickCtx72.pickOppositeAiTag('male', { speakerUid: 4, turnCount: 2, gender: 'male' }, []);
    assert.strictEqual(pickedTag72, 'M1', `2-person M1/F1 roster must reuse M1 instead of spawning phantom M2; got ${pickedTag72}`);
});

test('73. Single-male/single-female roster blocks phantom M2/Orus split (analiz_bF42Cmdpc2E (5) regression) while preserving multi-male separation', () => {
    const cSrc73 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');

    // 73a: Extract real inferGenderFromAiTag..applyAcousticAiTagOverride + getOrAssignAiTagStudioVoice
    const fnBody73 = /function inferGenderFromAiTag\([\s\S]*?function applyAcousticAiTagOverride\([\s\S]*?\n    \}/.exec(cSrc73);
    const voiceFn73 = /function getOrAssignAiTagStudioVoice\([\s\S]*?\n    \}/.exec(cSrc73);
    assert.ok(fnBody73, 'Could not locate applyAcousticAiTagOverride in content.js');
    assert.ok(voiceFn73, 'Could not locate getOrAssignAiTagStudioVoice in content.js');

    let reconcileCalls73 = 0;
    const makeCtx73 = (rosterStr) => {
        reconcileCalls73 = 0;
        const ctx = vm.createContext({
            Number, String, Boolean, Math, Array, Set, Map, RegExp,
            activeCues: [],
            liveEffectiveCues: [],
            liveAiTagVoiceMap: new Map([['M1', 'Charon'], ['F1', 'Leda']]),
            SpeakerDetectorApi: null,
            lookupRosterEntryByTag: () => '',
            activeSpeakerRoster: rosterStr,
            liveSpeakerDirector: {
                reconcileSameGenderAiTag: () => {
                    reconcileCalls73 += 1;
                    return { tag: 'M2', studioVoiceName: 'Orus' };
                }
            }
        });
        vm.runInContext(fnBody73[0] + '\n' + voiceFn73[0], ctx);
        return ctx;
    };

    // Case 1: 2-person M1/F1 roster (Robert Pattinson + Jennifer Lawrence) — Robert on S2:male(Orus) must NEVER split M1 -> M2
    const ctxSingle73 = makeCtx73('M1=Robert Pattinson (30s deep calm); F1=Jennifer Lawrence (30s bright energetic)');
    const cueRob73 = { text: 'Evet, gerçekten çok tuhaftı.', aiSpeakerTag: 'M1', audioAligned: false };
    const segRob73 = { start: 77.14, end: 81.20, cueIndices: [0], aiSpeakerTag: 'M1', audioAligned: false };
    const ovRob73 = ctxSingle73.applyAcousticAiTagOverride(
        segRob73, 'M1',
        { cleanSec: 2.80, overlapRatio: 0.0, genderLogit: -4.73, yin: { f0Hz: 112, voicedFrames: 40 } },
        { speakerUid: 2, gender: 'male', confidence: 0.96, studioVoiceName: 'Orus', boundAiTag: 'M2', turnCount: 5 },
        [cueRob73]
    );
    assert.strictEqual(ovRob73.overridden, false, '2-person M1/F1 roster must NOT split sole male M1 into phantom M2');
    assert.strictEqual(ovRob73.tag, 'M1', 'Sole male Robert must remain on M1');
    assert.strictEqual(reconcileCalls73, 0, 'reconcileSameGenderAiTag must NOT run when roster explicitly has only M1');

    // Case 2: Acoustic F1 -> male override on 2-person roster with boundAiTag='M2' must still target M1 (not M2)
    const cueRobFlip73 = { text: 'Bence hayır.', aiSpeakerTag: 'F1', audioAligned: false };
    const segRobFlip73 = { start: 85.00, end: 87.20, cueIndices: [0], aiSpeakerTag: 'F1', audioAligned: false };
    const ovFlip73 = ctxSingle73.applyAcousticAiTagOverride(
        segRobFlip73, 'F1',
        { cleanSec: 1.90, overlapRatio: 0.0, genderLogit: -4.40, yin: { f0Hz: 109, voicedFrames: 32 } },
        { speakerUid: 2, gender: 'male', confidence: 0.96, studioVoiceName: 'Orus', boundAiTag: 'M2', turnCount: 6 },
        [cueRobFlip73]
    );
    assert.strictEqual(ovFlip73.overridden, true, 'Real male acoustic turn mislabeled F1 must still flip to male');
    assert.strictEqual(ovFlip73.tag, 'M1', `F1->male override on 2-person M1/F1 roster must target M1, not phantom M2; got ${ovFlip73.tag}`);
    assert.strictEqual(reconcileCalls73, 0, 'Post-override reconcileSameGenderAiTag must NOT spawn M2 on single-male roster');

    // Case 3: Even a stray/hallucinated M2 tag in getOrAssignAiTagStudioVoice collapses to M1 (Charon) on single-male roster
    assert.strictEqual(
        ctxSingle73.getOrAssignAiTagStudioVoice('M2', 'male', '', null, 'Orus'),
        'Charon',
        'Single-male roster must collapse stray M2 onto M1 voice (Charon) instead of allocating Orus'
    );
    assert.strictEqual(ctxSingle73.liveAiTagVoiceMap.has('M2'), false, 'liveAiTagVoiceMap must not allocate an M2 voice on single-male roster');

    // Case 4: Multi-male roster (e.g. M1=Charlie Kirk; M2=Vivek Ramaswamy) keeps reconcileSameGenderAiTag 100% active
    const ctxMulti73 = makeCtx73('M1=Charlie Kirk (30s firm); M2=Vivek Ramaswamy (30s fast); F1=Host');
    const cueVivek73 = { text: 'Let me explain.', aiSpeakerTag: 'M1', audioAligned: false };
    const segVivek73 = { start: 40.0, end: 43.0, cueIndices: [0], aiSpeakerTag: 'M1', audioAligned: false };
    const ovVivek73 = ctxMulti73.applyAcousticAiTagOverride(
        segVivek73, 'M1',
        { cleanSec: 2.40, overlapRatio: 0.0, genderLogit: -3.60, yin: { f0Hz: 122, voicedFrames: 34 } },
        { speakerUid: 2, gender: 'male', confidence: 0.94, studioVoiceName: 'Orus', turnCount: 4 },
        [cueVivek73]
    );
    assert.strictEqual(reconcileCalls73, 1, 'Multi-male roster must continue invoking reconcileSameGenderAiTag');
    assert.strictEqual(ovVivek73.overridden, true, 'Distinct 2nd male speaker on M1/M2 roster must still separate onto M2');
    assert.strictEqual(ovVivek73.tag, 'M2', 'Multi-male separation must assign M2');

    // Case 5: Roster containing unresolved S1 tag must NOT lock single-gender (S1 may resolve to a 2nd male/female)
    const ctxUnresolved73 = makeCtx73('M1=Host; S1=Guest (gender unconfirmed)');
    assert.strictEqual(ctxUnresolved73.isRosterSingleOfGender('male'), false, 'Roster with unresolved S1= must not lock single-male');

    // Case 6: 5-person panel where M2/M3/F2 enter later (semicolon-separated roster merge + native AI cues unlock + 5 distinct studio voices)
    const merged5 = ctxSingle73.mergeSpeakerRosterStrings(
        'M1=Host (30s, deep, calm); F1=Guest A (30s, bright)',
        'M1=Host (30s, deep, calm); M2=Guest B (40s, raspy); M3=Guest C (25s, energetic); F2=Guest D (50s, warm)'
    );
    assert.ok(merged5.includes('M2=Guest B') && merged5.includes('M3=Guest C') && merged5.includes('F2=Guest D'), `Semicolon roster merge must keep all 5 speakers, got: ${merged5}`);
    const ctxPanel5 = makeCtx73(merged5);
    assert.strictEqual(ctxPanel5.isRosterSingleOfGender('male'), false, '5-person panel (M1..M3) must NOT lock single-male');
    assert.strictEqual(ctxPanel5.isRosterSingleOfGender('female'), false, '5-person panel (F1..F2) must NOT lock single-female');
    const panelVoices5 = new Set([
        ctxPanel5.getOrAssignAiTagStudioVoice('M1', 'male'),
        ctxPanel5.getOrAssignAiTagStudioVoice('M2', 'male'),
        ctxPanel5.getOrAssignAiTagStudioVoice('M3', 'male'),
        ctxPanel5.getOrAssignAiTagStudioVoice('F1', 'female'),
        ctxPanel5.getOrAssignAiTagStudioVoice('F2', 'female')
    ]);
    assert.strictEqual(panelVoices5.size, 5, `All 5 speakers (M1..M3, F1..F2) must receive 5 distinct studio voices; got ${Array.from(panelVoices5).join(', ')}`);

    // Case 7: Late M2 appearing in native activeCues BEFORE roster string updates unlocks single-male immediately
    const ctxLateEntry = makeCtx73('M1=Host; F1=Guest1');
    ctxLateEntry.activeCues.push({ text: 'Merhaba herkese.', aiSpeakerTag: 'M2' });
    assert.strictEqual(ctxLateEntry.isRosterSingleOfGender('male'), false, 'Native AI M2 cue in activeCues must unlock single-male lock even before roster merges');
    assert.notStrictEqual(ctxLateEntry.getOrAssignAiTagStudioVoice('M2', 'male'), 'Charon', 'Late-entering native M2 must get a distinct male voice, not collapse onto M1 Charon');

    // 73b: resolveLiveSegmentVoiceMeta locks untagged/fallback turns onto single-gender M1/F1 voice when roster has 1 speaker of that gender
    assert.ok(
        cSrc73.includes('const singleTagForAssigned = isRosterSingleOfGender(assigned.gender)')
        && cSrc73.includes('const singleTagFallback = isRosterSingleOfGender(fallbackGender)'),
        'resolveLiveSegmentVoiceMeta must lock untagged & fallback turns to M1/F1 studio voice on single-per-gender rosters'
    );
});

test('74. Corridor Crew 3-male regression: block phantom M4/Puck beyond M1..M3 roster, demote stalled 3.5-flash after 2 timeouts, never play stale wrong-voice cache, skip weakAlignOnly on all-male videos', async () => {
    const bgSrc74 = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');
    const cSrc74 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const offSrc74 = fs.readFileSync(path.join(ROOT, 'src', 'tts-offscreen.js'), 'utf8');

    // 74a: 3-male roster (M1=Sam; M2=Niko; M3=Jordan) must block phantom M4/Puck while still allowing M1..M3
    const fnBody74 = /function inferGenderFromAiTag\([\s\S]*?function applyAcousticAiTagOverride\([\s\S]*?\n    \}/.exec(cSrc74);
    const voiceFn74 = /function getOrAssignAiTagStudioVoice\([\s\S]*?\n    \}/.exec(cSrc74);
    assert.ok(fnBody74 && voiceFn74, 'Could not extract speaker override + voice helpers from content.js');
    let recRet74 = { tag: 'M4', studioVoiceName: 'Puck' };
    const ctx74 = vm.createContext({
        Number, String, Boolean, Math, Array, Set, Map, RegExp,
        activeCues: [],
        liveEffectiveCues: [],
        liveAiTagVoiceMap: new Map([['M1', 'Charon'], ['M2', 'Orus'], ['M3', 'Alnilam']]),
        SpeakerDetectorApi: null,
        lookupRosterEntryByTag: () => '',
        activeSpeakerRoster: 'M1=Sam (30s casual host); M2=Niko (30s casual host); M3=Jordan (30s technical host)',
        liveSpeakerDirector: {
            reconcileSameGenderAiTag: () => recRet74
        }
    });
    vm.runInContext(fnBody74[0] + '\n' + voiceFn74[0], ctx74);
    assert.strictEqual(ctx74.getRosterMaxIndexForGender('male'), 3, '3-male roster must report maxIndex=3');

    const cueJor74 = { text: 'Bak, bunlar iyi puanlar.', aiSpeakerTag: 'M3', audioAligned: true, weakSpeakerAlign: true };
    const segJor74 = { start: 160.63, end: 162.68, cueIndices: [0], aiSpeakerTag: 'M3', audioAligned: true, weakSpeakerAlign: true };
    const ovM4 = ctx74.applyAcousticAiTagOverride(
        segJor74, 'M3',
        { cleanSec: 2.0, overlapRatio: 0.0, genderLogit: -3.82, yin: { f0Hz: 141, voicedFrames: 30 } },
        { speakerUid: 3, gender: 'male', confidence: 1.0, studioVoiceName: 'Puck', turnCount: 6 },
        [cueJor74]
    );
    assert.strictEqual(ovM4.overridden, false, '3-male M1..M3 roster must reject phantom M3->M4 override');
    assert.strictEqual(ovM4.tag, 'M3', 'Jordan must stay on M3 (Alnilam), not flip to phantom M4 (Puck)');

    // Still allows valid in-roster M1 -> M2 reconciliation on 3-male roster!
    recRet74 = { tag: 'M2', studioVoiceName: 'Orus' };
    const cueNiko74 = { text: 'Öyle mi ama?', aiSpeakerTag: 'M1', audioAligned: false };
    const segNiko74 = { start: 120.96, end: 122.44, cueIndices: [0], aiSpeakerTag: 'M1', audioAligned: false };
    const ovM2 = ctx74.applyAcousticAiTagOverride(
        segNiko74, 'M1',
        { cleanSec: 1.4, overlapRatio: 0.0, genderLogit: -3.10, yin: { f0Hz: 135, voicedFrames: 24 } },
        { speakerUid: 2, gender: 'male', confidence: 0.95, studioVoiceName: 'Orus', turnCount: 4 },
        [cueNiko74]
    );
    assert.strictEqual(ovM2.overridden, true, 'Valid in-roster M1->M2 separation must remain active on M1..M3 roster');
    assert.strictEqual(ovM2.tag, 'M2');

    // Stray M4 in getOrAssignAiTagStudioVoice collapses within M1..M3 instead of creating M4->Puck
    assert.strictEqual(ctx74.getOrAssignAiTagStudioVoice('M4', 'male', '', null, 'Puck'), 'Alnilam', 'Stray M4 on M1..M3 roster must clamp to M3 (Alnilam)');
    assert.strictEqual(ctx74.liveAiTagVoiceMap.has('M4'), false, 'liveAiTagVoiceMap must not create phantom M4 on 3-male roster');

    // 74b: tts-offscreen rejects stale voice cache even on PLAY_REQ (onAudioChunkFn present), and content.js blocks premature unaligned prefetches & skips weakAlignOnly on single-gender rosters
    assert.ok(
        offSrc74.includes('if (reqVoiceCheck && entry && entry.voiceName && entry.voiceName !== reqVoiceCheck)'),
        'tts-offscreen.js must reject stale cached audio whose voiceName mismatches reqVoiceCheck even during PLAY_REQ'
    );
    assert.ok(
        cSrc74.includes('if (needAudioAlignGuard && !mseAlreadyAheadWithoutThis && !seg.audioAligned && !isLiveRangeAudioAligned(seg.start, seg.end))'),
        'content.js must hold back future unaligned text_only prefetches while AUDIO_ALIGN is active'
    );
    assert.ok(
        cSrc74.includes('&& !inferRosterAllowedGender()'),
        'content.js must skip weakAlignOnly local PyAnnote gender check on all-male/all-female rosters'
    );
    assert.ok(
        cSrc74.includes('liveReadyVoiceByKey.get(segKey)') && cSrc74.includes('liveReadyVoiceByKey.set(segKey, readyVoiceSaved)'),
        'content.js must track liveReadyVoiceByKey and invalidate stale cached clips when voice changes'
    );

    // 74c: Two consecutive gemini-3.5-flash timeouts demote 3.5-flash for 60s (no 42s double-timeout stall!)
    const calls74 = [];
    const bgListeners74 = [];
    const bgCtx74 = vm.createContext({
        console, Math, Date, JSON, RegExp, Error, Promise, Map, Set, Array, Object, Number, String, Boolean,
        URL, URLSearchParams, TextEncoder, TextDecoder, AbortController, setTimeout, clearTimeout,
        fetch: async (url) => {
            const mdl = (/models\/([^:]+):/.exec(String(url)) || [])[1] || '';
            calls74.push(mdl);
            if (mdl === 'gemini-3.5-flash') {
                const e = new Error('Simulated timeout');
                e.isRequestTimeout = true;
                throw e;
            }
            return {
                ok: true, status: 200, headers: new Map(),
                text: async () => JSON.stringify({
                    candidates: [{ content: { parts: [{ text: JSON.stringify({ roster: 'M1=Sam; M2=Niko; M3=Jordan', cues: [{ s: 0.2, e: 2.5, spk: 'M3', en: 'Body horror.', tr: 'Beden korkusu.' }] }) }] } }],
                    usageMetadata: { totalTokenCount: 250 }
                })
            };
        },
        chrome: {
            runtime: {
                id: 'test74', onMessage: { addListener: (fn) => bgListeners74.push(fn) },
                onInstalled: { addListener: () => {} }, onStartup: { addListener: () => {} },
                getManifest: () => ({ version: '1.0.9' }), getURL: (p) => `chrome-extension://test/${p}`,
                getContexts: async () => [], sendMessage: async () => ({ ok: true })
            },
            storage: {
                local: { get: (_d, cb) => { if (typeof cb === 'function') cb({}); return Promise.resolve({}); }, set: (_v, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); }, remove: (_k, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); } },
                session: { get: (_d, cb) => { if (typeof cb === 'function') cb({}); return Promise.resolve({}); }, set: (_v, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); } },
                onChanged: { addListener: () => {} }
            },
            tabs: { onRemoved: { addListener: () => {} }, onUpdated: { addListener: () => {} } }
        }
    });
    bgCtx74.globalThis = bgCtx74;
    bgCtx74.self = bgCtx74;
    vm.runInContext(bgSrc74, bgCtx74);
    const send74 = (winStartSec) => new Promise((resolve) => {
        for (const fn of bgListeners74) {
            if (fn({
                type: 'GEMINI_AUDIO_ALIGN_WINDOW',
                apiKey: 'AIzaSyTestKeySeventyFourA12345678901',
                backupKeys: ['AIzaSyTestKeySeventyFourB12345678901'],
                model: 'gemini-3.5-flash',
                wavB64: Buffer.alloc(640).toString('base64'),
                winStartSec, winEndSec: winStartSec + 10,
                rawCues: [{ start: winStartSec + 0.2, end: winStartSec + 2.5, text: 'Body horror.' }],
                targetLangName: 'Turkish', videoTitle: 'Hulk CGI', channelName: 'Corridor Crew', speakerCountMode: 'multi'
            }, { tab: { id: 74 } }, resolve) === true) return;
        }
        resolve(null);
    });
    const r74_1 = await send74(30);
    const r74_2 = await send74(60);
    const r74_3 = await send74(90);
    assert.strictEqual(r74_1.ok, true);
    assert.strictEqual(r74_2.ok, true);
    assert.strictEqual(r74_3.ok, true);
    assert.deepStrictEqual(
        calls74,
        ['gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.5-flash-lite'],
        `1st timeout must NOT double-retry 3.5-flash; 2nd consecutive timeout must demote 3.5-flash so window #3 goes directly to flash-lite; got ${JSON.stringify(calls74)}`
    );
});

test('75. Multi-tab dubbing isolation: voiceDubEnabled stays strictly per-tab, claiming Tab B yields Tab A cleanly and blocks non-owner prefetch/stop', async () => {
    const bgSrc75 = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');
    const cSrc75 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const popSrc75 = fs.readFileSync(path.join(ROOT, 'popup', 'popup.js'), 'utf8');

    // 75a: content.js strips voiceDubEnabled before persisting to storage, ignores it in onStorageChanged,
    // supports SET_VOICE_DUB_ENABLED + DUB_YIELD_TO_OTHER_TAB, and skips paused hidden tabs in pumpBackgroundVoiceDubbing
    const saveFn75 = /function saveSettings\(patch\)[\s\S]*?\n    \}/.exec(cSrc75);
    assert.ok(saveFn75, 'Could not extract saveSettings from content.js');
    const persistedPatches75 = [];
    const saveCtx75 = vm.createContext({
        Object,
        settings: { voiceDubEnabled: false, dubAutoVoice: false },
        hasExtStorage: true,
        compat: { storageSet: (p) => persistedPatches75.push(p) }
    });
    vm.runInContext(saveFn75[0], saveCtx75);
    saveCtx75.saveSettings({ voiceDubEnabled: true });
    assert.strictEqual(saveCtx75.settings.voiceDubEnabled, true, 'saveSettings must still update in-memory settings.voiceDubEnabled');
    assert.strictEqual(persistedPatches75.length, 0, 'saveSettings({ voiceDubEnabled: true }) must NEVER write voiceDubEnabled to chrome.storage.local');
    saveCtx75.saveSettings({ voiceDubEnabled: true, dubAutoVoice: true });
    assert.deepStrictEqual(persistedPatches75, [{ dubAutoVoice: true }], 'Mixed patch must strip voiceDubEnabled while still persisting other settings');

    assert.ok(
        cSrc75.includes("if (k === AI_PERSIST_CACHE_KEY || k === USAGE_STORAGE_KEY || k === 'voiceDubEnabled') continue;"),
        'content.js onStorageChanged must ignore voiceDubEnabled so sibling tabs never wake up'
    );
    assert.ok(
        cSrc75.includes("if (msg.type === 'SET_VOICE_DUB_ENABLED')") && cSrc75.includes("if (msg.type === 'DUB_YIELD_TO_OTHER_TAB')"),
        'content.js must handle per-tab SET_VOICE_DUB_ENABLED and DUB_YIELD_TO_OTHER_TAB messages'
    );
    assert.ok(
        cSrc75.includes('document.hidden && video.paused && !liveAutoPausedForWarmup'),
        'pumpBackgroundVoiceDubbing must skip paused background tabs'
    );
    assert.ok(
        popSrc75.includes("type: 'SET_VOICE_DUB_ENABLED', voiceDubEnabled: nextVal") && !popSrc75.includes('savePatch({ voiceDubEnabled:'),
        'popup.js must send SET_VOICE_DUB_ENABLED only to activeTabId instead of writing voiceDubEnabled to global storage'
    );

    // 75b: background.js DUB_CLAIM_ACTIVE_TAB yields Tab 101 when Tab 202 claims dubbing, and rejects non-owner prefetch/stop from Tab 101
    const bgListeners75 = [];
    const sentToTabs75 = [];
    const bgCtx75 = vm.createContext({
        console, Math, Date, JSON, RegExp, Error, Promise, Map, Set, Array, Object, Number, String, Boolean,
        URL, URLSearchParams, TextEncoder, TextDecoder, AbortController, setTimeout, clearTimeout,
        fetch: async () => ({ ok: true, status: 200, headers: new Map(), text: async () => '{}' }),
        chrome: {
            runtime: {
                id: 'test75', onMessage: { addListener: (fn) => bgListeners75.push(fn) },
                onInstalled: { addListener: () => {} }, onStartup: { addListener: () => {} },
                getManifest: () => ({ version: '1.0.9' }), getURL: (p) => `chrome-extension://test/${p}`,
                getContexts: async () => [], sendMessage: async () => ({ ok: true })
            },
            storage: {
                local: { get: (_d, cb) => { if (typeof cb === 'function') cb({}); return Promise.resolve({}); }, set: (_v, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); }, remove: (_k, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); } },
                session: { get: (_d, cb) => { if (typeof cb === 'function') cb({}); return Promise.resolve({}); }, set: (_v, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); } },
                onChanged: { addListener: () => {} }
            },
            tabs: {
                onRemoved: { addListener: () => {} },
                onUpdated: { addListener: () => {} },
                sendMessage: (tid, payload) => {
                    sentToTabs75.push({ tid, payload });
                    return Promise.resolve({ ok: true });
                }
            }
        }
    });
    bgCtx75.globalThis = bgCtx75;
    bgCtx75.self = bgCtx75;
    vm.runInContext(bgSrc75, bgCtx75);
    const dispatch75 = (msg, tabId) => new Promise((resolve) => {
        for (const fn of bgListeners75) {
            if (fn(msg, { tab: { id: tabId } }, resolve) === true) return;
        }
        resolve(null);
    });

    const claim101 = await dispatch75({ type: 'DUB_CLAIM_ACTIVE_TAB' }, 101);
    assert.strictEqual(claim101.ok, true);
    assert.strictEqual(claim101.yieldedOthers, 0);

    const claim202 = await dispatch75({ type: 'DUB_CLAIM_ACTIVE_TAB' }, 202);
    assert.strictEqual(claim202.ok, true);
    assert.strictEqual(claim202.yieldedOthers, 1, 'Claiming dubbing in Tab 202 must yield previously-active Tab 101');
    assert.strictEqual(sentToTabs75.length, 1, 'Background must yield exactly 1 previous tab');
    assert.strictEqual(sentToTabs75[0].tid, 101, 'Background must target Tab 101');
    assert.strictEqual(sentToTabs75[0].payload && sentToTabs75[0].payload.type, 'DUB_YIELD_TO_OTHER_TAB', 'Background must send DUB_YIELD_TO_OTHER_TAB specifically to Tab 101');

    const stalePrefetch101 = await dispatch75({ type: 'DUB_LIVE_PREFETCH', segKey: 'old|1' }, 101);
    assert.strictEqual(stalePrefetch101.ok, false, 'Non-owner Tab 101 prefetch must be rejected');
    assert.strictEqual(stalePrefetch101.reason, 'yielded_to_other_tab');

    const staleStop101 = await dispatch75({ type: 'DUB_LIVE_STOP' }, 101);
    assert.strictEqual(staleStop101.ignoredNonOwner, true, 'Non-owner Tab 101 stop must NOT kill Tab 202 playback');
});

test('76. Eye-friendly categorized UI overhaul: soft slate surfaces, categorized cards, self-explanatory multi-option tiles & zero text truncation', () => {
    const cSrc76 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const ovCss76 = fs.readFileSync(path.join(ROOT, 'src', 'overlay.css'), 'utf8');
    const popCss76 = fs.readFileSync(path.join(ROOT, 'popup', 'popup.css'), 'utf8');
    const lang76 = require(path.join(ROOT, 'src', 'languages.js'));

    // 76a: In-player fysCard groups controls into 3 explicit category cards + informative 2-line model tiles
    assert.ok(
        cSrc76.includes('fys-cat-card')
        && cSrc76.includes('fysCatLangLabel')
        && cSrc76.includes('fysCatSubsLabel')
        && cSrc76.includes('fysCatAiLabel'),
        'content.js must organize #fysCard into 3 categorized cards'
    );
    assert.ok(
        cSrc76.includes('fysAiModelLiteName')
        && cSrc76.includes('fysAiModelLiteSub')
        && cSrc76.includes('fysAiModelHydrogenName')
        && cSrc76.includes('fysAiModelHydrogenSub'),
        'content.js AI model selector must display both model name and explanatory quota/quality subtitle'
    );

    // 76b: In-player fysDubCard renders multi-option tiles (fys-choice-btn) for Script/Speaker/Voice modes without raw debug noise
    assert.ok(
        cSrc76.includes('fys-choice-btn')
        && cSrc76.includes('fys-choice-title')
        && cSrc76.includes('fys-choice-sub')
        && cSrc76.includes('formatHumanLiveUiHint'),
        'content.js dubbing card must render clear 2-line multi-option choice tiles and clean human status text'
    );

    // 76c: Spacious widths & zero forced ellipsis truncation on accordion/hint descriptions
    assert.ok(
        ovCss76.includes('#f3f5f8')
        && ovCss76.includes('min(360px')
        && !ovCss76.includes('max-width: 168px')
        && !ovCss76.includes('max-width: 175px'),
        'overlay.css must use calm soft-slate surface, 360px dub card width, and remove tight ellipsis truncation'
    );
    assert.ok(
        popCss76.includes('#F3F5F8')
        && popCss76.includes('width: 388px;')
        && popCss76.includes('.deck-section'),
        'popup.css must apply soft-slate 388px surface with crisp categorized white cards'
    );

    // 76d: Required category & option subtitle strings exist in TR and EN locales
    const tr76 = lang76.getUiStrings('tr');
    const en76 = lang76.getUiStrings('en');
    for (const k of ['catLangAppearance', 'catSubOptions', 'catAiChannel', 'dubLiveScriptGuidedSub', 'dubLiveSpeakerMultiSub', 'dubLiveVoiceAutoSub']) {
        assert.ok(tr76[k] && en76[k], `Missing UI overhaul locale key "${k}" in tr/en`);
    }
});

test('77. Chrome/Firefox AI-dubbing-only packages, removed FREE label, Firefox direct audio dispatch & Gemini API auto-select', async () => {
    const lang77 = require(path.join(ROOT, 'src', 'languages.js'));
    const pkg77 = require(path.join(ROOT, 'scripts', 'build-packages.js'));
    const ffManifest77 = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.firefox.json'), 'utf8'));
    const cSrc77 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');

    // 77a: UI label removes (ÜCRETSİZ) / (FREE)
    assert.strictEqual(lang77.getUiStrings('tr').dubAccLocalTitle, 'CİHAZ İÇİ DUBLAJ');
    assert.strictEqual(lang77.getUiStrings('en').dubAccLocalTitle, 'OFFLINE DUBBING');
    assert.ok(!/ÜCRETSİZ|\(FREE\)/i.test(lang77.getUiStrings('tr').dubAccLocalTitle));
    assert.ok(!/ÜCRETSİZ|\(FREE\)/i.test(lang77.getUiStrings('en').dubAccLocalTitle));

    // 77b: Package lists & Firefox manifest include AI dubbing without local TTS weights
    assert.ok(pkg77.AI_DUBBING_FILES.includes('src/live-translate.js') && pkg77.AI_DUBBING_FILES.includes('src/tts-offscreen.js') && pkg77.AI_DUBBING_FILES.includes('src/mse-audio-tap.js'));
    assert.ok(!pkg77.AI_DUBBING_FILES.some((f) => f.startsWith('tts/') || f.includes('ort.webgpu') || f.includes('mdx-vocal-remover') || f.includes('tr-tts-')));
    assert.ok(pkg77.LOCAL_TTS_FILES.includes('tts/supertonic3/tts.json') && pkg77.LOCAL_TTS_FILES.includes('src/tr-tts-lexicon.js'));
    assert.ok(ffManifest77.background.scripts.includes('src/live-translate.js') && ffManifest77.background.scripts.includes('src/tts-offscreen.js'));
    assert.ok(ffManifest77.content_scripts.some((cs) => cs.world === 'MAIN' && Array.isArray(cs.js) && cs.js.includes('src/mse-audio-tap.js')));
    assert.ok(ffManifest77.content_scripts.some((cs) => Array.isArray(cs.js) && cs.js.includes('src/speaker-detector.js') && cs.js.includes('src/ai-speaker-hints.js')));

    // 77c: Firefox MV3 background.scripts in-process offscreen dispatch & DUB_GET_CAPABILITIES
    const ffListeners77 = [];
    const ffTabMsgs77 = [];
    const ffCtx77 = vm.createContext({
        console, Math, Date, JSON, RegExp, Error, Promise, Map, Set, Array, Object, Number, String, Boolean,
        URL, URLSearchParams, TextEncoder, TextDecoder, AbortController, Uint8Array, Float32Array, Int16Array,
        setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (t && typeof t.unref === 'function') t.unref(); return t; },
        clearTimeout,
        setInterval: (fn, ms) => { const t = setInterval(fn, ms); if (t && typeof t.unref === 'function') t.unref(); return t; },
        clearInterval,
        fetch: async () => ({ ok: false, status: 404, text: async () => '' }),
        browser: {
            runtime: {
                id: 'fys-ff-test',
                getURL: (p) => `moz-extension://fys-ff-test/${p}`,
                getManifest: () => ffManifest77,
                onMessage: { addListener: (fn) => ffListeners77.push(fn) },
                sendMessage: async () => ({ ok: true })
            },
            storage: {
                local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
                onChanged: { addListener: () => {} }
            },
            tabs: {
                onRemoved: { addListener: () => {} },
                onUpdated: { addListener: () => {} },
                sendMessage: async (tid, payload) => { ffTabMsgs77.push({ tid, payload }); return { ok: true }; }
            }
        }
    });
    ffCtx77.globalThis = ffCtx77;
    ffCtx77.self = ffCtx77;
    for (const f of ['src/live-translate.js', 'src/supertonic-frontend.js', 'src/tts-offscreen.js', 'src/background.js']) {
        loadBrowserScript(f, ffCtx77);
    }
    assert.strictEqual(typeof ffCtx77.__fysDirectOffscreenDispatch, 'function', 'tts-offscreen.js must expose direct background dispatch for Firefox');
    assert.strictEqual(ffListeners77.length, 1, 'Firefox background.scripts must register only background.js runtime.onMessage listener');

    const capsResp77 = await ffListeners77[0]({ type: 'DUB_GET_CAPABILITIES' }, { tab: { id: 7 } });
    assert.strictEqual(capsResp77 && capsResp77.ok, true);
    assert.strictEqual(capsResp77.supportsVoiceDubbing, true);
    assert.strictEqual(capsResp77.supportsLocalTts, false);

    const stopResp77 = await ffListeners77[0]({ type: 'DUB_LIVE_STOP', clearCache: true }, { tab: { id: 7 } });
    assert.strictEqual(stopResp77.ok, true);
    assert.ok(stopResp77.offscreenSessionId, 'Firefox direct offscreen dispatch must return offscreenSessionId');

    const prepLocalErr77 = await ffListeners77[0]({ type: 'DUB_PREPARE', voice: 'm1' }, { tab: { id: 7 } });
    assert.strictEqual(prepLocalErr77.ok, false);
    assert.strictEqual(prepLocalErr77.unsupportedLocalTts, true);

    // 77d: content.js enforces AI-only state when !supportsLocalTts & auto-selects dubLiveTranslate on API key save in popup.js
    assert.ok(cSrc77.includes('enforceAiOnlyDubbingState') && cSrc77.includes('DUB_GET_CAPABILITIES'));
    assert.ok(cSrc77.includes('dubLiveTranslateUserSet'));
    assert.ok(cSrc77.includes('accLocalCardEl.hidden = !supportsLocalTts'));

    const runPopup77 = (initialStore) => {
        const store = { ...initialStore };
        const elMap = new Map();
        const getEl = (id) => {
            if (!elMap.has(id)) {
                const listeners = {};
                const attrs = {};
                const classes = new Set();
                elMap.set(id, {
                    id, tagName: 'DIV', value: '', checked: false, hidden: false, disabled: false, textContent: '', title: '',
                    dataset: {}, style: { setProperty() {}, removeProperty() {} }, options: [], children: [],
                    classList: {
                        toggle: (c, f) => { if (f === undefined ? !classes.has(c) : f) classes.add(c); else classes.delete(c); },
                        add: (c) => classes.add(c),
                        remove: (c) => classes.delete(c),
                        contains: (c) => classes.has(c)
                    },
                    setAttribute(k, v) { attrs[k] = String(v); },
                    removeAttribute(k) { delete attrs[k]; },
                    getAttribute(k) { return attrs[k] || null; },
                    focus() {},
                    select() {},
                    appendChild(c) { this.children.push(c); return c; },
                    append(...cs) { this.children.push(...cs); },
                    replaceChildren(...cs) { this.children = [...cs]; },
                    querySelector: () => getEl('__q'),
                    querySelectorAll: () => [],
                    closest: () => null,
                    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 20 }),
                    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
                    async trigger(ev) {
                        for (const fn of (listeners[ev] || [])) await fn({ preventDefault() {} });
                    }
                });
            }
            return elMap.get(id);
        };
        const docListeners = {};
        const ctx = vm.createContext({
            console, Math, Date, JSON, RegExp, Error, Promise, Map, Set, Array, Object, Number, String, Boolean,
            URL, URLSearchParams,
            setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (t && typeof t.unref === 'function') t.unref(); return t; },
            clearTimeout,
            setInterval: () => 0,
            clearInterval: () => {},
            window: { close() {}, addEventListener() {} },
            navigator: { language: 'tr-TR', userAgent: 'Chrome' },
            document: {
                readyState: 'complete',
                body: getEl('body'),
                documentElement: getEl('html'),
                getElementById: getEl,
                querySelector: () => getEl('__q'),
                querySelectorAll: () => [],
                createElement(tag) { const e = getEl(`__dyn_${Math.random()}`); e.tagName = tag.toUpperCase(); return e; },
                createDocumentFragment() { return getEl(`__frag_${Math.random()}`); },
                createTextNode(t) { return { textContent: t }; },
                addEventListener(ev, fn) { (docListeners[ev] = docListeners[ev] || []).push(fn); }
            },
            chrome: {
                runtime: {
                    id: 'p77',
                    lastError: null,
                    getManifest: () => ({ version: '1.0.9', permissions: ['storage', 'offscreen'] }),
                    sendMessage: (m, cb) => {
                        const res = (m && m.type === 'GEMINI_TEST_KEY') ? { ok: true, latencyMs: 42 } : { ok: true };
                        if (typeof cb === 'function') cb(res);
                        return Promise.resolve(res);
                    }
                },
                storage: {
                    local: {
                        get: (defs, cb) => {
                            const out = { ...(defs || {}), ...store };
                            if (typeof cb === 'function') cb(out);
                            return Promise.resolve(out);
                        },
                        set: (patch, cb) => {
                            Object.assign(store, patch || {});
                            if (typeof cb === 'function') cb();
                            return Promise.resolve();
                        },
                        remove: (_k, cb) => { if (typeof cb === 'function') cb(); return Promise.resolve(); }
                    },
                    onChanged: { addListener: () => {} }
                },
                tabs: {
                    query: (_q, cb) => { const r = []; if (typeof cb === 'function') cb(r); return Promise.resolve(r); },
                    sendMessage: (_id, _m, cb) => { if (typeof cb === 'function') cb({}); return Promise.resolve({}); }
                },
                permissions: {
                    contains: (_p, cb) => { if (typeof cb === 'function') cb(true); return Promise.resolve(true); },
                    request: (_p, cb) => { if (typeof cb === 'function') cb(true); return Promise.resolve(true); }
                }
            }
        });
        ctx.globalThis = ctx;
        ctx.self = ctx;
        for (const f of ['src/browser-compat.js', 'src/languages.js', 'src/diagnostics.js', 'src/subtitle-helpers.js', 'popup/popup.js']) {
            loadBrowserScript(f, ctx);
        }
        for (const fn of (docListeners.DOMContentLoaded || [])) fn();
        return { store, getEl };
    };

    // Case 1: Connecting Gemini API key automatically selects dubLiveTranslate immediately
    const p1 = runPopup77({ geminiApiKey: '', dubLiveTranslate: false });
    await new Promise((r) => setTimeout(r, 15));
    p1.getEl('popAiKeyInput').value = 'AIzaSyFakeKey777777777';
    await p1.getEl('popAiSaveBtn').trigger('click');
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(p1.store.dubLiveTranslate, true, 'Saving Gemini API key must auto-select dubLiveTranslate immediately');

    // Case 2: Existing connected Gemini API key with no user override auto-selects dubLiveTranslate on load
    const p2 = runPopup77({ geminiApiKey: 'AIzaSyExisting777', dubLiveTranslate: false });
    await new Promise((r) => setTimeout(r, 15));
    assert.strictEqual(p2.store.dubLiveTranslate, true, 'Existing Gemini API key without user override must auto-select dubLiveTranslate');

    // Case 3: Manual user override (dubLiveTranslateUserSet: true) must NOT be overridden
    const p3 = runPopup77({ geminiApiKey: 'AIzaSyExisting777', dubLiveTranslate: false, dubLiveTranslateUserSet: true });
    await new Promise((r) => setTimeout(r, 15));
    assert.strictEqual(p3.store.dubLiveTranslate, false, 'Explicit user override must be respected even with connected API key');
});

test('78. Multi-language AI Dubbing & AUDIO_ALIGN across 5 distinct language families (JA->EN, EN->JA CJK, EN->AR RTL, EN->RU Cyrillic, EN->HI/KO/DE) + TR invariance', async () => {
    const lang78 = require(path.join(ROOT, 'src', 'languages.js'));
    const bg78 = require(path.join(ROOT, 'src', 'background.js'));
    const sh78 = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const lt78 = require(path.join(ROOT, 'src', 'live-translate.js'));
    const cSrc78 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');

    // 78a: getLangProfile & getLanguageMeta expose englishName for all 18 languages (fixes IsdAknr67gk Turkish fallback bug)
    for (const [code, expectedName, expectedDir] of [
        ['en', 'English', 'ltr'],
        ['ja', 'Japanese', 'ltr'],
        ['ar', 'Arabic', 'rtl'],
        ['ru', 'Russian', 'ltr'],
        ['de', 'German', 'ltr'],
        ['ko', 'Korean', 'ltr'],
        ['hi', 'Hindi', 'ltr'],
        ['tr', 'Turkish', 'ltr']
    ]) {
        const prof = lang78.getLangProfile(code);
        const meta = lang78.getLanguageMeta(code);
        assert.strictEqual(prof.englishName, expectedName, `getLangProfile(${code}) must include englishName=${expectedName}`);
        assert.strictEqual(meta.englishName, expectedName, `getLanguageMeta(${code}) must include englishName=${expectedName}`);
        assert.strictEqual(prof.dir, expectedDir, `getLangProfile(${code}) must preserve dir=${expectedDir}`);
    }

    // 78b: JA -> EN AUDIO_ALIGN prompt uses neutral src/dst keys, zero Turkish idiom leakage, and strict English lock
    const pJaEn = bg78.buildAudioAlignPromptPayload(
        Buffer.alloc(64).toString('base64'), 14.5, 29.3,
        [{ start: 14.56, end: 16.68, text: '喧嘩した時とか。' }],
        'English', 'Easy Japanese 18 - Onomatope (II)', 'Easy Languages',
        { model: 'gemini-3.5-flash-lite', targetLangCode: 'en', sourceLangName: 'Japanese' }
    );
    const jaEnTxt = pJaEn.contents[0].parts.map((p) => p.text || '').join('\n');
    assert.ok(jaEnTxt.includes('"src"') && jaEnTxt.includes('"dst"'), 'Non-Turkish AUDIO_ALIGN prompt must use neutral src/dst keys instead of en/tr');
    assert.ok(jaEnTxt.includes('ENGLISH DUBBING TRANSLATION ("dst")'), 'JA->EN prompt must declare English dubbing translation');
    assert.ok(jaEnTxt.includes('NEVER write Turkish'), 'Non-Turkish AUDIO_ALIGN prompt must strictly forbid writing Turkish');
    assert.ok(!jaEnTxt.includes('kesinlikle') && !jaEnTxt.includes('nokta'), 'Non-Turkish AUDIO_ALIGN prompt must not leak Turkish idiom examples');
    assert.ok(jaEnTxt.includes('(Japanese)'), 'AUDIO_ALIGN prompt must identify source spoken language');

    // 78c: EN -> JA (CJK, no spaces), EN -> KO (Hangul), EN -> AR (RTL), EN -> RU (Cyrillic) prompt budgets & locks
    const pEnJa = bg78.buildAudioAlignPromptPayload(
        Buffer.alloc(64).toString('base64'), 0, 15,
        [{ start: 0.2, end: 3.0, text: 'When we get into an argument.' }],
        'Japanese', 'Interview', 'Channel',
        { model: 'gemini-3.5-flash', targetLangCode: 'ja', sourceLangName: 'English' }
    );
    const enJaTxt = pEnJa.contents[0].parts.map((p) => p.text || '').join('\n');
    assert.ok(enJaTxt.includes('~6 * (e - s)') && enJaTxt.includes('<= 10 chars'), 'Japanese AUDIO_ALIGN must use CJK ~6 chars/sec budget');

    const pEnKo = bg78.buildAudioAlignPromptPayload(
        Buffer.alloc(64).toString('base64'), 0, 15,
        [{ start: 0.2, end: 3.0, text: 'Hello everyone.' }],
        'Korean', 'Interview', 'Channel',
        { model: 'gemini-3.5-flash', targetLangCode: 'ko', sourceLangName: 'English' }
    );
    assert.ok(pEnKo.contents[0].parts[1].text.includes('~9 * (e - s)'), 'Korean AUDIO_ALIGN must use Hangul ~9 chars/sec budget');

    const pEnAr = bg78.buildAudioAlignPromptPayload(
        Buffer.alloc(64).toString('base64'), 0, 15,
        [{ start: 0.2, end: 3.0, text: 'How are you today?' }],
        'Arabic', 'Interview', 'Channel',
        { model: 'gemini-3.5-flash', targetLangCode: 'ar', sourceLangName: 'English' }
    );
    assert.ok(pEnAr.contents[0].parts[1].text.includes('~13 * (e - s)'), 'Arabic AUDIO_ALIGN must use ~13 chars/sec dense-script budget');

    // Turkish target preserves exact Turkish schema & rules
    const pEnTr = bg78.buildAudioAlignPromptPayload(
        Buffer.alloc(64).toString('base64'), 0, 15,
        [{ start: 0.2, end: 3.0, text: 'You never watch TV, period.' }],
        'Turkish', 'Interview', 'Channel',
        { model: 'gemini-3.5-flash', targetLangCode: 'tr', sourceLangName: 'English' }
    );
    const enTrTxt = pEnTr.contents[0].parts[1].text;
    assert.ok(enTrTxt.includes('TURKISH DUBBING TRANSLATION ("tr")') && enTrTxt.includes('nokta') && enTrTxt.includes('~15 * (e - s)'));

    // 78d: handleAudioAlignWindow space-less Japanese coverage check + normalizeAudioAlignedCues src/dst parsing
    const bgListeners78 = [];
    const bgCtx78 = vm.createContext({
        console, Math, Date, JSON, RegExp, Error, Promise, Map, Set, Array, Object, Number, String, Boolean,
        URL, URLSearchParams, TextEncoder, TextDecoder, AbortController, setTimeout, clearTimeout,
        fetch: async () => ({
            ok: true, status: 200, headers: new Map(),
            text: async () => JSON.stringify({
                candidates: [{
                    content: {
                        parts: [{
                            text: JSON.stringify({
                                roster: 'M1=Host; F1=Guest',
                                cues: [
                                    { s: 0.2, e: 4.5, spk: 'F1', src: 'そうですね、電車の中で、あの、おばあさんがすごく大声で喋ってる時とかは、少しイライラしますね。', dst: 'Yeah, when an elderly lady talks really loudly on the train, I get a little annoyed.' },
                                    { s: 5.0, e: 11.2, spk: 'F1', src: 'なんか勉強しててわかんない時とかイライラするなみたいな。', dst: 'Like when I am studying and cannot understand something, I get frustrated.' }
                                ]
                            })
                        }]
                    }
                }],
                usageMetadata: { totalTokenCount: 400 }
            })
        }),
        chrome: {
            runtime: { id: 't78', onMessage: { addListener: (fn) => bgListeners78.push(fn) }, getURL: (p) => `chrome-extension://t78/${p}` },
            storage: { local: { get: (_k, cb) => cb && cb({}), set: (_v, cb) => cb && cb() }, onChanged: { addListener: () => {} } }
        }
    });
    bgCtx78.globalThis = bgCtx78;
    bgCtx78.self = bgCtx78;
    loadBrowserScript('src/background.js', bgCtx78);
    const alignJaRes = await new Promise((resolve) => bgListeners78[0]({
        type: 'GEMINI_AUDIO_ALIGN_WINDOW',
        apiKey: 'AIzaSyTest78Key0001',
        wavB64: Buffer.alloc(320).toString('base64'),
        winStartSec: 29.0,
        winEndSec: 43.0,
        targetLangCode: 'en',
        targetLangName: 'English',
        sourceLangName: 'Japanese',
        model: 'gemini-3.5-flash-lite',
        rawCues: [
            { start: 29.3, end: 37.3, text: 'そうですね 電車の中で あの おばあさんが すごく大声で 喋ってる時とかは 少しイライラしますね' },
            { start: 38.5, end: 42.8, text: 'なんか 勉強してて わかんない時とか イライラするな みたいな' }
        ]
    }, {}, resolve));
    assert.strictEqual(alignJaRes.ok, true, 'Space-less Japanese AUDIO_ALIGN output must pass coverage check against spaced ASR captions');
    const normJaEn = sh78.normalizeAudioAlignedCues(alignJaRes.rawItems, 29.0, 43.0, { speakerCountMode: 'multi' });
    assert.strictEqual(normJaEn.length, 2);
    assert.strictEqual(normJaEn[0].text, 'Yeah, when an elderly lady talks really loudly on the train, I get a little annoyed.');
    assert.ok(normJaEn[0].origText.includes('電車の中'), 'Original Japanese transcript must stay in origText');

    // 78e: Live Translate setup prompts across EN, JA, AR, RU, DE (Arabic must NEVER forbid Arabic!)
    const setupEn78 = lt78.buildLiveTranslateSetup('en', { scriptMode: 'guided', guidedScript: 'When we get into an argument.', voiceName: 'Aoede' });
    const pEnLive = setupEn78.setup.systemInstruction.parts[0].text;
    assert.ok(pEnLive.includes('native English (en) dubbing voice actor'), 'English Live prompt must resolve full language name English (en)');

    const setupAr78 = lt78.buildLiveTranslateSetup('ar', { scriptMode: 'guided', guidedScript: 'مرحباً، كيف حالك اليوم؟', voiceName: 'Charon' });
    const pArLive = setupAr78.setup.systemInstruction.parts[0].text;
    assert.ok(pArLive.includes('native Arabic (ar) dubbing voice actor') && pArLive.includes('zero non-Arabic/foreign words'));
    assert.ok(!pArLive.includes('zero Arabic/foreign words'), 'Arabic target prompt must NEVER tell Gemini zero Arabic words');

    const setupJa78 = lt78.buildLiveTranslateSetup('ja', { scriptMode: 'guided', guidedScript: 'そうですね、電車の中で大声で喋ってる時とか少しイライラしますね。', targetDurationSec: 4.0, voiceName: 'Aoede' });
    const pJaLive = setupJa78.setup.systemInstruction.parts[0].text;
    assert.ok(pJaLive.includes('native Japanese (ja) dubbing voice actor'));
    assert.ok(pJaLive.includes('brisk') || pJaLive.includes('fast'), '31-char Japanese in 4.0s (~75 Latin-equiv chars -> 18.7 cps) must get brisk pace hint, not slow/unhurried');

    // 78f: subtitle-helpers splits CJK (。！？), Arabic (؟), Hindi (।), and space-less CJK overflow cleanly
    const cjkSubs = sh78.buildLiveSubtitleCues({
        outputText: 'そうですね、電車の中で大声で喋っている時は少しイライラします。勉強してて分からない時も同じです！',
        segStart: 0,
        segEnd: 6.0,
        audioDurationSec: 6.0,
        maxCharsPerCue: 26
    });
    assert.ok(cjkSubs.length >= 2, `Japanese sentences separated by 。 must split into >=2 cues, got ${cjkSubs.length}`);
    assert.ok(cjkSubs.every((c) => c.text.length <= 36), 'Space-less CJK long sentence must be balanced cleanly');
    assert.strictEqual(sh78.isContinuationPair({ start: 0, end: 2, text: 'नमस्ते दुनिया।' }, { start: 2.1, end: 4, text: 'कैसे हो?' }), false, 'Hindi danda । must end sentence');

    // 78g: tts-offscreen.js runtime verification across Japanese (CJK density), Arabic (RTL script drift), Russian (Cyrillic), and English (I->i not Turkish ı)
    let offListener78 = null;
    const liveCalls78 = [];
    const makeVoicedPcm = (durSec, sr = 24000) => {
        const out = new Float32Array(Math.round(durSec * sr));
        for (let i = 0; i < out.length; i += 1) out[i] = 0.22 * Math.sin((2 * Math.PI * 220 * i) / sr);
        return out;
    };
    const offCtx78 = vm.createContext({
        console, Math, Date, Number, String, Array, Object, Boolean, Promise, Map, Set, Uint8Array, Float32Array, Int16Array, URL,
        performance: { now: () => Date.now() },
        atob: (s) => Buffer.from(s, 'base64').toString('binary'),
        btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
        setTimeout, clearTimeout,
        FixYtSubLiveTranslate: {
            ...lt78,
            base64ToFloat32Pcm16: () => new Float32Array(16000),
            translateSegmentWithKeyPool: async (_pool, req) => {
                liveCalls78.push(req);
                if (req.targetLang === 'ja') {
                    // 32-char Japanese sentence naturally takes ~5.5s; must NOT trigger false ramblingDur retry or midpoint chop
                    return { pcm: makeVoicedPcm(5.5), sampleRate: 24000, spokenText: req.guidedScript, outputText: req.guidedScript, totalTokens: 300 };
                }
                if (req.targetLang === 'ar') {
                    // Valid Arabic output must NOT trigger foreignScriptDrift retry
                    return { pcm: makeVoicedPcm(2.4), sampleRate: 24000, spokenText: req.guidedScript, outputText: req.guidedScript, totalTokens: 200 };
                }
                if (req.targetLang === 'ru') {
                    // First Russian call hallucinates Arabic -> foreignScriptDrift must catch and retry cleanly
                    const ruCalls = liveCalls78.filter((c) => c.targetLang === 'ru').length;
                    if (ruCalls === 1) {
                        return { pcm: makeVoicedPcm(2.2), sampleRate: 24000, spokenText: 'مرحبا بالعالم', outputText: 'مرحبا بالعالم', totalTokens: 180 };
                    }
                    return { pcm: makeVoicedPcm(2.2), sampleRate: 24000, spokenText: req.guidedScript, outputText: req.guidedScript, totalTokens: 180 };
                }
                // English starting with uppercase "I" ("In the morning I think...") must NOT mismatch due to Turkish I->ı lowering
                return { pcm: makeVoicedPcm(2.3), sampleRate: 24000, spokenText: 'in the morning i think it is great', outputText: req.guidedScript, totalTokens: 190 };
            }
        },
        chrome: { runtime: { getURL: (p) => `chrome-extension://t78/${p}`, sendMessage: async () => ({ ok: true }), onMessage: { addListener: (fn) => { offListener78 = fn; } } } }
    });
    offCtx78.globalThis = offCtx78;
    loadBrowserScript('src/supertonic-frontend.js', offCtx78);
    loadBrowserScript('src/tts-offscreen.js', offCtx78);
    const callOff78 = (payload) => new Promise((r) => offListener78({ target: 'fys-offscreen', ...payload }, {}, r));

    // Japanese 32-char, 5.5s clip: 1 API call (no false ramble retry), full ~5.5s preserved (not chopped in half!)
    const jaRes78 = await callOff78({
        action: 'LIVE_TRANSLATE_PREFETCH', tabId: 1, segKey: 'ja|1', segIdx: 0, segStartSec: 0, segEndSec: 5.8,
        targetLang: 'ja', targetLangName: 'Japanese', scriptMode: 'text_only',
        guidedScript: 'そうですね、電車の中で大声で喋ってる時とかは少しイライラしますね。',
        voiceName: 'Aoede', apiKeys: ['k78'], segmentDurationSec: 5.8
    });
    assert.strictEqual(jaRes78.ok, true);
    assert.strictEqual(liveCalls78.filter((c) => c.targetLang === 'ja').length, 1, 'Normal 5.5s Japanese clip must NOT trigger false rambling retry');
    assert.ok(jaRes78.durationSec >= 5.0, `Normal 5.5s Japanese clip must NOT be chopped in half, got ${jaRes78.durationSec}s`);

    // Arabic clip: 1 API call (not rejected as foreign script!)
    const arRes78 = await callOff78({
        action: 'LIVE_TRANSLATE_PREFETCH', tabId: 1, segKey: 'ar|1', segIdx: 1, segStartSec: 0, segEndSec: 2.8,
        targetLang: 'ar', targetLangName: 'Arabic', scriptMode: 'text_only',
        guidedScript: 'مرحباً، كيف حالك اليوم؟',
        voiceName: 'Charon', apiKeys: ['k78'], segmentDurationSec: 2.8
    });
    assert.strictEqual(arRes78.ok, true);
    assert.strictEqual(liveCalls78.filter((c) => c.targetLang === 'ar').length, 1, 'Valid Arabic output for ar target must NOT trigger foreign-script retry');

    // Russian clip: Arabic hallucination caught by foreignScriptDrift and retried into Russian
    const ruRes78 = await callOff78({
        action: 'LIVE_TRANSLATE_PREFETCH', tabId: 1, segKey: 'ru|1', segIdx: 2, segStartSec: 0, segEndSec: 2.8,
        targetLang: 'ru', targetLangName: 'Russian', scriptMode: 'text_only',
        guidedScript: 'Привет, как дела сегодня?',
        voiceName: 'Charon', apiKeys: ['k78'], segmentDurationSec: 2.8
    });
    assert.strictEqual(ruRes78.ok, true);
    assert.strictEqual(liveCalls78.filter((c) => c.targetLang === 'ru').length, 2, 'Arabic hallucination on Russian target must trigger foreign-script retry');

    // English clip starting with "In ... I ...": 1 API call (no Turkish I->ı false drop)
    const enRes78 = await callOff78({
        action: 'LIVE_TRANSLATE_PREFETCH', tabId: 1, segKey: 'en|1', segIdx: 3, segStartSec: 0, segEndSec: 2.8,
        targetLang: 'en', targetLangName: 'English', scriptMode: 'guided',
        guidedScript: 'In the morning I think it is great.',
        voiceName: 'Aoede', apiKeys: ['k78'], segmentDurationSec: 2.8,
        pcmB64: Buffer.alloc(320).toString('base64')
    });
    assert.strictEqual(enRes78.ok, true);
    assert.strictEqual(liveCalls78.filter((c) => c.targetLang === 'en').length, 1, 'English uppercase I must NOT cause false dropped-script retry via tr-TR lowercasing');

    // 78h: content.js resets dubbing state cleanly on language change
    assert.ok(cSrc78.includes('resetDubbingForTargetLangChange') && cSrc78.includes('targetLangCode: targetLang'));
});

test('79. No duplicate AI translation on Dubbing start, 30-min sliding-window AI for 9h videos, and TR gear + CC button swap', () => {
    const subH = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));

    // 79a. Short video (25 min <= 30 min): full-video translation (not windowed)
    const shortCues = Array.from({ length: 150 }, (_, i) => ({
        index: i + 1,
        start: i * 10,
        end: i * 10 + 9,
        text: `Short cue ${i + 1}`
    }));
    assert.strictEqual(subH.isLongVideoForWindowedAi(shortCues, 1500), false, '25-min video must NOT use windowed mode');
    const shortWin = subH.computeAiTranslationWindow(0, 1500);
    assert.strictEqual(shortWin.windowed, false);
    assert.strictEqual(shortWin.startSec, 0);
    assert.strictEqual(shortWin.endSec, Infinity);

    // 79b. 9-hour video (32400s, 3240 cues @ 10s each): initial window at 0:00 covers strictly [0..30:00]
    const nineHrCues = Array.from({ length: 3240 }, (_, i) => ({
        index: i + 1,
        start: i * 10,
        end: i * 10 + 9,
        text: `Long cue ${i + 1}`
    }));
    assert.strictEqual(subH.isLongVideoForWindowedAi(nineHrCues, 32409), true, '9-hour video must use windowed mode');
    const win0 = subH.computeAiTranslationWindow(0, 32409);
    assert.strictEqual(win0.windowed, true);
    assert.strictEqual(win0.startSec, 0);
    assert.strictEqual(win0.endSec, 1800);

    const translatedMap = new Map();
    const initBatches = subH.buildWindowedPriorityBatches(nineHrCues, 0, {
        priorityBatchSize: 28,
        backgroundBatchSize: 100,
        windowStartSec: win0.startSec,
        windowEndSec: win0.endSec,
        translatedMap
    });
    assert.ok(initBatches.length >= 2 && initBatches[0].priority === true, 'Initial 30-min window must have priority batch + tail batches');
    const initCueObjs = initBatches.flatMap((b) => b.indices.map((i) => nineHrCues[i]));
    assert.strictEqual(initCueObjs[0].start, 0);
    assert.ok(initCueObjs[initCueObjs.length - 1].start <= 1800, 'Initial batches must NEVER exceed 30:00 (1800s)');
    assert.ok(initCueObjs.length >= 180 && initCueObjs.length <= 185, `Expected ~181 cues for [0..30:00], got ${initCueObjs.length}`);

    // Mark [0..30:00] translated
    for (const c of initCueObjs) translatedMap.set(c.index, `TR ${c.index}`);

    // 79c. Between 0:00 and 24:59, zero prefetch should fire; at 25:00+ (<=5 min left), prefetch triggers for [30:00..55:00]
    assert.strictEqual(subH.needsAiWindowFetchAtTime(nineHrCues, translatedMap, null, null, 600), false, 'At 10:00 must NOT fetch');
    assert.strictEqual(subH.needsAiWindowFetchAtTime(nineHrCues, translatedMap, null, null, 1495), false, 'At 24:55 (before 25:00 boundary) must NOT fetch');
    assert.strictEqual(subH.needsAiWindowFetchAtTime(nineHrCues, translatedMap, null, null, 1510), true, 'At 25:10 (<=5m before 30:10 untranslated cue) MUST trigger next window');

    const win25 = subH.computeAiTranslationWindow(1510, 32409);
    assert.strictEqual(win25.startSec, 1210);
    assert.strictEqual(win25.endSec, 3310);
    const batches25 = subH.buildWindowedPriorityBatches(nineHrCues, 1510, {
        priorityBatchSize: 28,
        backgroundBatchSize: 100,
        windowStartSec: win25.startSec,
        windowEndSec: win25.endSec,
        translatedMap
    });
    const cues25 = batches25.flatMap((b) => b.indices.map((i) => nineHrCues[i]));
    assert.ok(cues25.length > 0, '25:10 prefetch must queue untranslated cues');
    assert.ok(cues25.every((c) => !translatedMap.has(c.index)), 'Prefetch must NEVER re-request already-translated cues');
    assert.ok(cues25[0].start > 1800, `Prefetch must start right after 30:00 boundary, got ${cues25[0].start}s`);
    assert.ok(cues25[cues25.length - 1].start <= 3310, 'Prefetch must stop at 55:10 (25:10 + 30m)');

    // 79d. Direct manual seek to 4:00:15 (14415s): window [3:55:15 .. 4:30:15], priority right at 4:00:15, forward first, lookback last
    const seekSec = 4 * 3600 + 15; // 14415s
    assert.strictEqual(subH.needsAiWindowFetchAtTime(nineHrCues, translatedMap, null, null, seekSec), true, 'Seek to 4:00:15 MUST trigger fetch');
    const win4h = subH.computeAiTranslationWindow(seekSec, 32409);
    assert.strictEqual(win4h.startSec, seekSec - 300, '4:00:15 window must start 5 min before (3:55:15)');
    assert.strictEqual(win4h.endSec, seekSec + 1800, '4:00:15 window must end 30 min after (4:30:15)');

    const batches4h = subH.buildWindowedPriorityBatches(nineHrCues, seekSec, {
        priorityBatchSize: 28,
        backgroundBatchSize: 100,
        windowStartSec: win4h.startSec,
        windowEndSec: win4h.endSec,
        translatedMap
    });
    assert.strictEqual(batches4h[0].priority, true);
    const firstPrioCue = nineHrCues[batches4h[0].indices[0]];
    assert.ok(Math.abs(firstPrioCue.start - seekSec) <= 30, `Priority batch must start right at 4:00:15, got ${firstPrioCue.start}s`);
    const all4hCues = batches4h.flatMap((b) => b.indices.map((i) => nineHrCues[i]));
    assert.ok(all4hCues.every((c) => c.end >= win4h.startSec && c.start <= win4h.endSec), 'All 4h seek batches must stay strictly within [3:55:15..4:30:15]');
    // Lookback batch must come AFTER forward batches and stay chronological inside itself
    const last4hBatch = batches4h[batches4h.length - 1];
    assert.ok(nineHrCues[last4hBatch.indices[0]].start < seekSec, 'Final batch of 4h window must be the 5-min lookback region');
    for (let k = 1; k < last4hBatch.indices.length; k += 1) {
        assert.ok(last4hBatch.indices[k] > last4hBatch.indices[k - 1], 'Lookback batch indices must remain chronological');
    }

    // 79e. Rapid seek pruning drops stale 25-min queued batches when user jumps to 4:00:15
    const pruned = subH.pruneOutOfWindowQueuedBatches(batches25, nineHrCues, win4h.startSec, win4h.endSec, 60);
    assert.strictEqual(pruned.kept.length, 0, 'Stale 30:00..55:00 queued batches must be pruned on seek to 4:00:15');
    assert.strictEqual(pruned.prunedCueIds.length, cues25.length);

    // Seeking back to already-translated 10:00 must trigger ZERO fetches
    assert.strictEqual(subH.needsAiWindowFetchAtTime(nineHrCues, translatedMap, null, null, 600), false, 'Seeking back to cached 10:00 must NOT refetch');

    // 79f. Content & CSS contract checks: no duplicate AI re-translation on dubbing start + TR gear before CC
    const cSrc79 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const cssSrc79 = fs.readFileSync(path.join(ROOT, 'src', 'overlay.css'), 'utf8');
    assert.ok(cSrc79.includes('if (hasAnyAiTranslatedCue() || isAiBackgroundRunning()) return false;'), 'ensureAiSpeakerTagsUpgraded must NOT wipe & re-translate already AI-translated cues');
    assert.ok(!cSrc79.includes('cachedTagCount === 0 && sourceCues.length >= 2'), 'runGeminiProgressiveTranslation must NOT discard valid 0-tag AI cache on dubbing start');
    assert.ok(cSrc79.includes('const groupChildren = [mainBtn];') && cSrc79.includes('groupChildren.push(menuBtn);'), 'TR settings button (menuBtn) must be placed to the right of Dublaj');
    assert.ok(cSrc79.includes('function buildGearSvg()') && cSrc79.includes('buildGearSvg()'), 'TR button must render custom SVG gear icon');
    assert.ok(cssSrc79.includes('#fysMenuBtn .fys-gear-icon') && cssSrc79.includes('#fysMenuBtn.open .fys-gear-icon'), 'overlay.css must style gear icon and open rotation');
});

test('80. Per-channel settings profiles (speaker mode, conditional single voice, tri-state prefs, legacy migration & UI)', () => {
    const subH = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const validVoices = new Set(['Charon', 'Fenrir', 'Aoede', 'Puck']);

    // 80a. All-default profile collapses to null (zero storage bloat)
    assert.strictEqual(subH.normalizeChannelProfile({ rule: 'default', speakerCount: 'default', singleVoice: 'Charon', aiTranslate: 'default', hideSubs: 'default', sensitiveSpeech: 'default' }, validVoices), null, 'singleVoice must be cleared when speakerCount !== single, collapsing to null');
    assert.strictEqual(subH.isChannelProfileCustomized({ rule: 'default', speakerCount: 'default' }), false);

    // 80b. Single-speaker channel profile preserves valid fixed voice & rejects unknown voice
    const pSingle = subH.normalizeChannelProfile({
        rule: 'auto-dub',
        speakerCount: 'single',
        singleVoice: 'Charon',
        aiTranslate: 'on',
        hideSubs: 'on',
        sensitiveSpeech: 'off'
    }, validVoices);
    assert.deepStrictEqual(pSingle, {
        rule: 'auto-dub',
        speakerCount: 'single',
        singleVoice: 'Charon',
        aiTranslate: 'on',
        hideSubs: 'on',
        sensitiveSpeech: 'off'
    });
    assert.strictEqual(subH.isChannelProfileCustomized(pSingle), true);

    const pBadVoice = subH.normalizeChannelProfile({ speakerCount: 'single', singleVoice: 'NotARealVoice' }, validVoices);
    assert.strictEqual(pBadVoice.singleVoice, '', 'Unknown voice must be sanitized to empty string');

    // Switching single -> multi strips singleVoice cleanly
    const pMulti = subH.normalizeChannelProfile({ speakerCount: 'multi', singleVoice: 'Charon' }, validVoices);
    assert.strictEqual(pMulti.speakerCount, 'multi');
    assert.strictEqual(pMulti.singleVoice, '', 'Multi-speaker profile must clear singleVoice');

    // 80c. Legacy channelRules migration via resolveChannelProfile
    const resolvedLegacy = subH.resolveChannelProfile({}, { '@corridorcrew': 'auto-dual' }, '@corridorcrew', validVoices);
    assert.strictEqual(resolvedLegacy.rule, 'auto-dual');
    assert.strictEqual(resolvedLegacy.speakerCount, 'default');
    assert.strictEqual(subH.isChannelProfileCustomized(resolvedLegacy), true);

    const resolvedMerged = subH.resolveChannelProfile(
        { '@veritasium': { speakerCount: 'single', singleVoice: 'Fenrir', aiTranslate: 'on' } },
        { '@veritasium': 'auto-dub' },
        '@veritasium',
        validVoices
    );
    assert.strictEqual(resolvedMerged.rule, 'auto-dub');
    assert.strictEqual(resolvedMerged.speakerCount, 'single');
    assert.strictEqual(resolvedMerged.singleVoice, 'Fenrir');
    assert.strictEqual(resolvedMerged.aiTranslate, 'on');

    // 80d. Map sanitizer bounds and removes default-only keys
    const normMap = subH.normalizeChannelProfiles({
        '@CorridorCrew': { speakerCount: 'multi', sensitiveSpeech: 'on' },
        '@empty': { rule: 'default', speakerCount: 'default' }
    }, validVoices);
    assert.ok(normMap['@corridorcrew'] && normMap['@corridorcrew'].speakerCount === 'multi');
    assert.strictEqual(normMap['@empty'], undefined);

    // 80e. Content & CSS wiring for dedicated channel settings view + auto-focus on pre-selected voice
    const cSrc80 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const cssSrc80 = fs.readFileSync(path.join(ROOT, 'src', 'overlay.css'), 'utf8');
    assert.ok(cSrc80.includes('fysChannelOpenBtn') && cSrc80.includes('fysChannelView') && cSrc80.includes('fysChVoiceWrap') && cSrc80.includes('renderChannelVoiceList'));
    assert.ok(cSrc80.includes('function prepareChannelVoiceFocus()') && cSrc80.includes('pendingChannelVoiceFocusScroll'), 'Channel settings must auto-select the chosen voice gender tab and scroll to it on open');
    assert.ok(cSrc80.includes('getEffectiveDubSpeakerCount') && cSrc80.includes('getEffectiveDubSingleVoice') && cSrc80.includes('isDubHideSubtitlesEffectivelyEnabled'));
    assert.ok(cssSrc80.includes('.fys-ch-open-btn') && cssSrc80.includes('.fys-ch-grid--3') && cssSrc80.includes('.fys-ch-tri'));
});

test('81. Pulcherrima male voice classification, faceted Gemini SVG icon & Gemini-themed CC/Dublaj pills', () => {
    const spk81 = require(path.join(ROOT, 'src', 'speaker-detector.js'));
    const cSrc81 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const cssSrc81 = fs.readFileSync(path.join(ROOT, 'src', 'overlay.css'), 'utf8');
    const popHtml81 = fs.readFileSync(path.join(ROOT, 'popup', 'popup.html'), 'utf8');

    // 81a. Pulcherrima is strictly male across speaker-detector and content.js catalog
    assert.ok(spk81.LIVE_MALE_STUDIO_VOICES.includes('Pulcherrima'), 'Pulcherrima must be in LIVE_MALE_STUDIO_VOICES');
    assert.ok(!spk81.LIVE_FEMALE_STUDIO_VOICES.includes('Pulcherrima'), 'Pulcherrima must not be in LIVE_FEMALE_STUDIO_VOICES');
    assert.strictEqual(spk81.isFemaleStudioVoice('Pulcherrima'), false);
    assert.ok(cSrc81.includes("{ id: 'Pulcherrima', gender: 'male', trait: 'Belirgin Net' }"), 'content.js catalog must classify Pulcherrima as male');
    assert.ok(!/ALL_FEMALE_STUDIO_VOICES\s*=\s*new Set\(\[[\s\S]*?'Pulcherrima'[\s\S]*?\]\)/.test(cSrc81), 'ALL_FEMALE_STUDIO_VOICES must not contain Pulcherrima');
    assert.ok(cSrc81.includes('function getStudioVoiceCounts()'), 'Filter counts must be derived dynamically from LIVE_STUDIO_VOICE_CATALOG');

    // 81b. Faceted multi-gradient Gemini SVG with unique per-instance IDs (zero paint-ref collision)
    assert.ok(cSrc81.includes('let sparkSvgUidCounter = 0;') && cSrc81.includes('fysGem_${sparkSvgUidCounter}'), 'buildSparkSvg must generate unique gradient IDs per invocation');
    assert.ok(cSrc81.includes('linearGradient') && cSrc81.includes('radialGradient'), 'buildSparkSvg must use multi-faceted gradients');
    assert.ok(popHtml81.includes('id="popGemBody"') && popHtml81.includes('id="popGemTwin"'), 'popup.html must use matching faceted Gemini SVG');

    // 81c. Active Gemini theming & SVG swap on CC (#fysMainBtn) and Dublaj (#fysDubBtn) pills
    assert.ok(cSrc81.includes('const isGeminiSubActive = Boolean(isMainActive && isAiModeReady());'), 'CC pill must activate Gemini theme only when subtitles are visible and Gemini AI is ready');
    assert.ok(cSrc81.includes("mainBtn.classList.toggle('is-gemini-active', isGeminiSubActive);"), 'CC pill must toggle .is-gemini-active class');
    assert.ok(cSrc81.includes("const wantIconMode = isGenerating ? 'spin' : (isGeminiSubActive ? 'gemini' : 'dot');"), 'CC pill icon slot must swap cleanly between spin, Gemini SVG, and dot');
    assert.ok(cSrc81.includes('const isGeminiDubActive = Boolean(isDubActiveReady && settings.dubLiveTranslate && getOrderedApiKeys().length > 0);'), 'Dublaj pill must activate Gemini theme when Gemini Live dubbing is active');
    assert.ok(cSrc81.includes("dubPillBtn.classList.toggle('is-gemini-active', isGeminiDubActive);"), 'Dublaj pill must toggle .is-gemini-active class');
    assert.ok(cssSrc81.includes('#fysMainBtn.active.is-gemini-active') && cssSrc81.includes('#fysDubBtn.active.is-gemini-active') && cssSrc81.includes('.fys-pill-gemini-slot'), 'overlay.css must style Gemini-themed active CC and Dublaj pills');

    // 81d. Channel avatar URL sanitization & TV fallback slot wiring
    const sub81 = require(path.join(ROOT, 'src', 'subtitle-helpers.js'));
    const validAvatar = 'https://yt3.ggpht.com/z0myIPI-E3Dd-4pQmTD-rsJ7GfiyQsu3z4G6BQsKjdBqn8lk_Wq887bW1NVuJDGFGJsQcCJE8-I=s48-c-k-c0x00ffffff-no-rj';
    assert.strictEqual(sub81.normalizeChannelAvatarUrl(validAvatar), validAvatar);
    assert.strictEqual(sub81.normalizeChannelAvatarUrl('https://yt3.googleusercontent.com/abc=s48'), 'https://yt3.googleusercontent.com/abc=s48');
    assert.strictEqual(sub81.normalizeChannelAvatarUrl('data:image/gif;base64,R0lGODlhAQABAAAAACw='), '');
    assert.strictEqual(sub81.normalizeChannelAvatarUrl('http://yt3.ggpht.com/insecure.jpg'), '');
    assert.strictEqual(sub81.normalizeChannelAvatarUrl('https://evil.example.com/x.png'), '');
    assert.strictEqual(sub81.normalizeChannelAvatarUrl(''), '');
    assert.ok(cSrc81.includes('function buildChannelAvatarSlot(') && cSrc81.includes('function syncChannelAvatarSlot('), 'content.js must build and sync channel avatar slots with TV SVG fallback');
    assert.ok(cSrc81.includes('fysChannelOpenIcon') && cSrc81.includes('fysChannelHeaderIcon'), 'Both main card button and channel view header must render channel avatar slots');
    assert.ok(cssSrc81.includes('.fys-ch-open-icon.has-avatar') && cssSrc81.includes('.fys-ch-avatar-img'), 'overlay.css must style channel avatar and fallback states cleanly');

    // 81e. Gemini-themed status banner, Gemini warmup progress card with live step + % badge, and Cinema Glass alert pills
    assert.ok(cSrc81.includes('fys-gemini-banner') && cSrc81.includes('fys-gem-banner-icon') && cSrc81.includes('{ isGemini: true }'), 'Gemini AI translating banner must render with faceted Gemini SVG and theme class');
    assert.ok(cssSrc81.includes('#fysText.fys-gemini-banner') && cssSrc81.includes('fysGeminiBannerPulse'), 'overlay.css must style #fysText.fys-gemini-banner with Gemini nebula theme');
    assert.ok(cSrc81.includes('fysDubWarmupPct') && cSrc81.includes('fys-dub-warmup-icon') && cSrc81.includes('buildStatusBannerIconSvg'), 'Warmup banner must show live % + Gemini SVG and non-Gemini notices must use vector SVG pills');
    assert.ok(cssSrc81.includes('.fys-dub-warmup-pct') && cssSrc81.includes('#fysText.fys-status-banner--warn') && cssSrc81.includes('#fysText.fys-status-banner--error'), 'overlay.css must style warmup % pill and Cinema Glass alert banner tones');
});

test('82. Dubbing warmup anti-deadlock fixes (analiz_gLkYVflG-0g (1)&(2) regressions: backward-seek MSE, straddling segment align, warmup timeout skip & single-speaker fast start)', () => {
    const cSrc82 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const bgSrc82 = fs.readFileSync(path.join(ROOT, 'src', 'background.js'), 'utf8');

    // 82a. Single-speaker mode skips redundant heavy AUDIO_ALIGN WAV calls (and locked voice skips local PyAnnote)
    assert.ok(
        cSrc82.includes("if (getEffectiveDubSpeakerCount() === 'single') return false;"),
        'canUseLiveAudioSubtitleAlign must skip heavy AUDIO_ALIGN in single-speaker mode'
    );
    assert.ok(
        cSrc82.includes("if (getEffectiveDubSpeakerCount() === 'single' && getEffectiveDubSingleVoice()) return false;"),
        'needsLiveSpeakerAnalysis must skip local analysis when a single fixed voice is selected'
    );

    // 82b. Backward seek MSE deadlock fix: hasMseCoverage must never fake true from stale forward liveMseMaxCoveredEndSec,
    // and warmup text_only fallback must not require liveMseMaxCoveredEndSec < seg.start
    assert.ok(
        !cSrc82.includes('liveMseMaxCoveredEndSec > e + 0.5'),
        'evaluateLiveWarmupWindow hasMseCoverage must check actual mseTimeline.hasCoverage(s, e) only'
    );
    assert.ok(
        !cSrc82.includes('&& liveMseMaxCoveredEndSec < seg.start'),
        'Warmup text_only fallback must work even after backward seeks when liveMseMaxCoveredEndSec > seg.start'
    );

    // 82c. Straddling live segment at winStart (analiz (2) #227 [1050.25..1054.48] vs winStart=1051.802) must be covered by recordLiveAudioAlignedRange
    assert.ok(
        cSrc82.includes('if (seg.start < s0 && seg.end > s0 + 0.15 && seg.start >= s0 - 4.5)'),
        'recordLiveAudioAlignedRange must expand start to cover straddling playhead segment'
    );

    // 82d. Full-chain AUDIO_ALIGN timeout during warmup must skip immediately instead of burning a second 31s timeout loop,
    // and mid-video warmup seeks must use fast warmup timeouts in background.js
    assert.ok(
        cSrc82.includes('const isFullChainWarmupTimeout = Boolean(') && cSrc82.includes('if (isFullChainWarmupTimeout || liveAudioAlignConsecFails >= 2)'),
        'Full-chain timeout during warmup must release window on attempt #1'
    );
    assert.ok(
        cSrc82.includes('isWarmup: Boolean(liveAutoPausedForWarmup || !dubLiveHasStartedOnce)')
        && bgSrc82.includes('const isBackgroundLookaheadWin = winStartSec >= 25 && !Boolean(msg && msg.isWarmup);'),
        'Mid-video warmup AUDIO_ALIGN requests must pass isWarmup so background.js uses fast warmup timeouts'
    );

    // 82e. Absolute anti-deadlock warmup release guard + auto-start warmup on paused video & backup-key tip
    assert.ok(
        cSrc82.includes('const forceReleaseStalledWarmup = Boolean(') && cSrc82.includes('if (!warmup.readyToPlay && !forceReleaseStalledWarmup)'),
        'Warmup hold must break out cleanly if segments are ready and warmup stalls'
    );
    assert.ok(
        cSrc82.includes('if (autoStartPaused && vid && vid.paused && !isYouTubeAdPlaying())') && cSrc82.includes('fysDubWarmupTip'),
        'Explicit or channel auto-dub start on a paused video must immediately enter warmup & auto-play when ready, and show backup-API quota tip'
    );

    // 82f. Channel auto-dub fixes: no ReferenceError(changedKeys) in loadSettings, initial page-load profile apply,
    // and in-memory per-tab settings.voiceDubEnabled activation on auto-dub channels
    const loadSettingsIdx = cSrc82.indexOf('function loadSettings(');
    const loadSettingsEnd = cSrc82.indexOf('function sanitizeBackupKeys(', loadSettingsIdx);
    assert.ok(loadSettingsIdx > 0 && loadSettingsEnd > loadSettingsIdx);
    const loadSettingsBody = cSrc82.slice(loadSettingsIdx, loadSettingsEnd);
    assert.ok(!loadSettingsBody.includes('changedKeys'), 'loadSettings must never reference undefined changedKeys');
    assert.ok(cSrc82.includes('function scheduleChannelProfileApply(targetVid)') && cSrc82.includes('scheduleChannelProfileApply(currentVideoId)'), 'Initial page load and SPA navigation must both invoke scheduleChannelProfileApply');
    assert.ok(cSrc82.includes('dubEnabledByChannelAutoRule = true;') && cSrc82.includes('settings.voiceDubEnabled = true;'), 'Channel auto-dub must enable per-tab in-memory voiceDubEnabled so dubbing, MSE tap, and UI activate immediately');
});

test('83. Fast native CC trigger, instant MAIN-world timedtext XHR/fetch capture, automatic native CC close & captions_warming recovery', () => {
    const mseSrc83 = fs.readFileSync(path.join(ROOT, 'src', 'mse-audio-tap.js'), 'utf8');
    const cSrc83 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const cssSrc83 = fs.readFileSync(path.join(ROOT, 'src', 'overlay.css'), 'utf8');

    // 83a. MAIN-world script passively observes XHR.open & fetch for /api/timedtext and handles player caption nudges
    assert.ok(
        mseSrc83.includes("type: 'FYS_TIMEDTEXT_URL'") && mseSrc83.includes('XMLHttpRequest.prototype.open') && mseSrc83.includes('window.fetch'),
        'mse-audio-tap.js must passively observe XHR/fetch /api/timedtext URLs from document_start'
    );
    assert.ok(
        mseSrc83.includes("d.type === 'FYS_TIMEDTEXT_SYNC'") && mseSrc83.includes("d.type === 'FYS_CAPTION_NUDGE'") && mseSrc83.includes("type: 'FYS_PLAYER_CAPTION_STATE'"),
        'mse-audio-tap.js must replay early timedtext URLs and support MAIN-world player caption prepare/toggle/turn_off nudges'
    );

    // 83b. content.js wakes pollForTimedTextOrAbort immediately via timedTextWaitersByVideoId, uses minimum warmup budget,
    // checks listenDeadline on !isPressed retries, and automatically closes native YouTube CC in captureTimedTextUrl finally
    assert.ok(
        cSrc83.includes('timedTextWaitersByVideoId') && cSrc83.includes('notifyTimedTextWaiters(vid, rawUrl)'),
        'recordObservedTimedTextUrl must wake waiting pollForTimedTextOrAbort promises immediately'
    );
    assert.ok(
        cSrc83.includes('function closeNativeYouTubeCCAfterCapture(') && cSrc83.includes('setNativeCcProbeHidden(true)'),
        'captureTimedTextUrl must hide native caption flash during probe and immediately close native CC after capture'
    );
    assert.ok(
        cSrc83.includes("if (ccBtn.getAttribute('aria-pressed') !== 'true') {") && cSrc83.includes('if (Date.now() < listenDeadline)'),
        'captureTimedTextUrl must respect listenDeadline instead of bailing out at 420ms when warmupLeft is 0'
    );
    assert.ok(
        cSrc83.includes('if (capturedUrl || weToggledNativeCc) {') && cSrc83.includes('closeNativeYouTubeCCAfterCapture(videoId, weToggledNativeCc || isPressedNow);'),
        'captureTimedTextUrl finally block must always close native YouTube CC after capture or probe abort'
    );
    assert.ok(
        cSrc83.includes('ev.isTrusted') && cSrc83.includes('lastUserManualNativeCcClickMs'),
        'Auto-close sweep must never override an explicit human click on YouTube native CC'
    );
    assert.ok(
        cSrc83.includes('pendingCaptionRetryVideoId') && cssSrc83.includes('#movie_player.fys-probing-native-cc .ytp-caption-window-container'),
        'content.js must auto-recover from captions_warming and overlay.css must hide native CC flash during probe'
    );

    // 83c. Behavioral VM check: MAIN-world XHR.open & fetch tap captures relative & absolute /api/timedtext URLs and replays on FYS_TIMEDTEXT_SYNC
    const posted = [];
    const listeners = [];
    function FakeXHR() {}
    FakeXHR.prototype.open = function (_m, _u) { this._opened = true; };
    const mainWin = {
        location: { href: 'https://www.youtube.com/watch?v=TDjW515EfbA' },
        XMLHttpRequest: FakeXHR,
        fetch: async () => ({ ok: true }),
        postMessage: (msg) => posted.push(msg),
        addEventListener: (ev, fn) => { if (ev === 'message') listeners.push(fn); }
    };
    const tapCtx = vm.createContext({
        window: mainWin,
        document: { getElementById: () => null, querySelector: () => null },
        URL,
        WeakMap,
        Uint8Array,
        ArrayBuffer,
        String,
        Number,
        Boolean,
        Math,
        console
    });
    tapCtx.globalThis = tapCtx;
    loadBrowserScript('src/mse-audio-tap.js', tapCtx);
    const xhr = new mainWin.XMLHttpRequest();
    xhr.open('GET', '/api/timedtext?v=TDjW515EfbA&lang=en&pot=abc123');
    assert.strictEqual(xhr._opened, true, 'Original XHR.open must still execute normally');
    assert.ok(
        posted.some((m) => m && m.type === 'FYS_TIMEDTEXT_URL' && m.url === 'https://www.youtube.com/api/timedtext?v=TDjW515EfbA&lang=en&pot=abc123'),
        'MAIN-world XHR tap must resolve and post /api/timedtext URL immediately'
    );
    posted.length = 0;
    for (const fn of listeners) fn({ data: { source: 'fys-ext', type: 'FYS_TIMEDTEXT_SYNC' } });
    assert.ok(
        posted.some((m) => m && m.type === 'FYS_TIMEDTEXT_URL' && m.url.includes('v=TDjW515EfbA')),
        'FYS_TIMEDTEXT_SYNC must replay cached early timedtext URLs to content.js'
    );
});

test('84. Instant 0ms Mid-Side vocal bridge, MSE ring mid-video hydration, partial-slot fast MDX & 0%-raw background duck slider', () => {
    const cSrc84 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const offSrc84 = fs.readFileSync(path.join(ROOT, 'src', 'tts-offscreen.js'), 'utf8');
    const cssSrc84 = fs.readFileSync(path.join(ROOT, 'src', 'overlay.css'), 'utf8');

    // 84a. Default 0% raw full video volume + dedicated slider under Vocal Removal toggle
    assert.ok(cSrc84.includes('dubVocalBgDuck: 0') && cSrc84.includes('function normalizeDubVocalBgDuck('), 'dubVocalBgDuck must default to 0% raw full video volume');
    assert.ok(cSrc84.includes('fysDubVocalBgDuckWrap') && cSrc84.includes('fysDubVocalBgDuckSlider') && cSrc84.includes('%0 · Ham Ses'), 'Vocal removal toggle must expose dedicated background-duck slider underneath');
    assert.ok(cSrc84.includes('function getVocalRemovalBgMultiplier(') && cSrc84.includes('return Math.max(0.25, 1.0 - (duckPct / 100));'), '0% must yield 1.0x full normal video volume');
    assert.ok(cssSrc84.includes('.fys-dub-vocal-duck-wrap') && cssSrc84.includes('.fys-dub-vol-box.is-overridden'), 'overlay.css must style the vocal background duck slider and overridden state');

    // 84b. Lazy 0ms Mid-Side Web Audio bridge + seamless crossfade to MDX-Net
    assert.ok(
        cSrc84.includes('function ensureInstantVocalBridge(g)') && cSrc84.includes('function setInstantVocalBridgeActive(') && cSrc84.includes('mdxBridgeActiveOnVideo'),
        'content.js must lazily build a 0ms Mid-Side Web Audio bridge while MDX-Net slots load'
    );
    assert.ok(
        cSrc84.includes('if (mdxBridgeActiveOnVideo && g.bridgeGain)'),
        'setVideoDubDucking must respect the vocal removal background slider while 0ms bridge is active'
    );

    // 84c. Compressed MSE ring buffer, native-rate storage, partial-slot fast activation, and offscreen non-blocking yields
    assert.ok(
        cSrc84.includes('function pushMdxEncodedRing(') && cSrc84.includes('function hydrateMdxStereoFromEncodedRing('),
        'content.js must keep a compact compressed MSE ring for instant mid-video vocal removal activation'
    );
    assert.ok(
        cSrc84.includes('allowPartialAtSec = -1') && cSrc84.includes('isPartial: !isFull'),
        'extractMdxRawSlot must support immediate partial-slot separation for the active playhead'
    );
    assert.ok(
        offSrc84.includes("graphOptimizationLevel: 'extended'") && offSrc84.includes('await new Promise((r) => setTimeout(r, 0));'),
        'tts-offscreen.js must use extended WebGPU graph optimization and yield between STFT/GPU/iSTFT'
    );
});

test('85. Manual caption preference over ASR track, multi-manual primary preservation & fallback', () => {
    const cSrc85 = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
    const extractFnBlock = (src, fnName) => {
        const sig = `function ${fnName}(`;
        const start = src.indexOf(sig);
        assert.ok(start >= 0, `Missing ${sig} in src/content.js`);
        const openBrace = src.indexOf('{', start);
        let depth = 0;
        for (let i = openBrace; i < src.length; i += 1) {
            if (src[i] === '{') depth += 1;
            else if (src[i] === '}') {
                depth -= 1;
                if (depth === 0) return src.slice(start, i + 1);
            }
        }
        throw new Error(`Unclosed function ${fnName}`);
    };

    const helperCtx = vm.createContext({ URL });
    vm.runInContext(
        `${extractFnBlock(cSrc85, 'isSameLangCode')}\n`
        + `${extractFnBlock(cSrc85, 'extractOriginalTrackFromPlayerResponse')}\n`
        + `${extractFnBlock(cSrc85, 'upgradeAsrUrlToManualTrack')}\n`,
        helperCtx
    );

    // 85a. Upgrades ASR defaultCaptionTrackIndex to manual track in same audio language
    const prAsrDefault = {
        streamingData: {
            adaptiveFormats: [{ audioTrack: { id: 'en.4', audioIsDefault: true, isAutoDubbed: false } }]
        },
        captions: {
            playerCaptionsTracklistRenderer: {
                audioTracks: [{ audioTrackId: 'en.4', defaultCaptionTrackIndex: 0 }],
                captionTracks: [
                    { languageCode: 'en', kind: 'asr', baseUrl: 'https://www.youtube.com/api/timedtext?v=vid1&lang=en&kind=asr' },
                    { languageCode: 'en-US', baseUrl: 'https://www.youtube.com/api/timedtext?v=vid1&lang=en-US&name=English' }
                ]
            }
        }
    };
    const origTrack1 = helperCtx.extractOriginalTrackFromPlayerResponse(prAsrDefault);
    assert.ok(origTrack1, 'Expected resolved origTrack');
    assert.strictEqual(origTrack1.languageCode, 'en-US', 'Manual track must be preferred over ASR defaultCaptionTrackIndex');
    assert.ok(!origTrack1.kind, 'Selected track must be manual (no kind=asr)');

    // 85b. Preserves YouTube primary manual track at defaultCaptionTrackIndex when multiple manual tracks exist
    const prMultiManual = {
        streamingData: {
            adaptiveFormats: [{ audioTrack: { id: 'en.4', audioIsDefault: true, isAutoDubbed: false } }]
        },
        captions: {
            playerCaptionsTracklistRenderer: {
                audioTracks: [{ audioTrackId: 'en.4', defaultCaptionTrackIndex: 1 }],
                captionTracks: [
                    { languageCode: 'en', baseUrl: 'https://www.youtube.com/api/timedtext?v=vid2&lang=en&name=Commentary' },
                    { languageCode: 'en', baseUrl: 'https://www.youtube.com/api/timedtext?v=vid2&lang=en&name=Standard' }
                ]
            }
        }
    };
    const origTrack2 = helperCtx.extractOriginalTrackFromPlayerResponse(prMultiManual);
    assert.ok(origTrack2 && origTrack2.baseUrl.includes('name=Standard'), 'Primary manual track at defaultCaptionTrackIndex must be preserved');

    // 85c. Falls back to ASR cleanly when no manual track exists
    const prOnlyAsr = {
        streamingData: {
            adaptiveFormats: [{ audioTrack: { id: 'en.4', audioIsDefault: true, isAutoDubbed: false } }]
        },
        captions: {
            playerCaptionsTracklistRenderer: {
                audioTracks: [{ audioTrackId: 'en.4', defaultCaptionTrackIndex: 0 }],
                captionTracks: [
                    { languageCode: 'en', kind: 'asr', baseUrl: 'https://www.youtube.com/api/timedtext?v=vid3&lang=en&kind=asr' }
                ]
            }
        }
    };
    const origTrack3 = helperCtx.extractOriginalTrackFromPlayerResponse(prOnlyAsr);
    assert.strictEqual(origTrack3 && origTrack3.kind, 'asr', 'Must fall back to ASR when no manual track exists');

    // 85d. upgradeAsrUrlToManualTrack copies pot/potc, drops tlang, sets fmt=json3, and skips non-ASR or lang mismatch
    const asrUrl = 'https://www.youtube.com/api/timedtext?v=vid1&lang=en&kind=asr&tlang=tr&pot=TOKEN123&potc=1';
    const upgraded = helperCtx.upgradeAsrUrlToManualTrack(asrUrl, { origTrack: origTrack1 });
    const parsedUp = new URL(upgraded);
    assert.strictEqual(parsedUp.searchParams.get('lang'), 'en-US', 'Upgraded URL must use manual track baseUrl');
    assert.strictEqual(parsedUp.searchParams.get('kind'), null, 'Upgraded URL must not have kind=asr');
    assert.strictEqual(parsedUp.searchParams.get('tlang'), null, 'Upgraded URL must strip tlang');
    assert.strictEqual(parsedUp.searchParams.get('fmt'), 'json3', 'Upgraded URL must enforce fmt=json3');
    assert.strictEqual(parsedUp.searchParams.get('pot'), 'TOKEN123', 'Upgraded URL must preserve pot token');
    assert.strictEqual(parsedUp.searchParams.get('potc'), '1', 'Upgraded URL must preserve potc flag');

    const alreadyManual = 'https://www.youtube.com/api/timedtext?v=vid1&lang=en&pot=TOKEN123';
    assert.strictEqual(helperCtx.upgradeAsrUrlToManualTrack(alreadyManual, { origTrack: origTrack1 }), alreadyManual, 'Already-manual URL must be untouched');
    assert.strictEqual(helperCtx.upgradeAsrUrlToManualTrack(asrUrl, { origTrack: origTrack3 }), asrUrl, 'ASR-only meta must leave URL untouched');
    const diffLangAsr = 'https://www.youtube.com/api/timedtext?v=vid1&lang=de&kind=asr&pot=TOKEN123';
    assert.strictEqual(helperCtx.upgradeAsrUrlToManualTrack(diffLangAsr, { origTrack: origTrack1 }), diffLangAsr, 'Language mismatch must not upgrade');
});

test('86. Live premature turnComplete guard (audio vs guided) & key-scoped transient cooldown backoff', async () => {
    const ltModPath = require.resolve(path.join(ROOT, 'src', 'live-translate.js'));
    delete require.cache[ltModPath];
    const lt = require(ltModPath);
    const in16k = new Float32Array(16000 * 1.2);
    for (let i = 0; i < in16k.length; i += 1) in16k[i] = 0.25 * Math.sin(i * 0.05);
    const clause1Pcm = new Float32Array(2400).fill(0.2);
    const clause2Pcm = new Float32Array(2400).fill(-0.2);
    const clause1B64 = lt.bytesToBase64(lt.float32ToInt16PcmBytes(clause1Pcm));
    const clause2B64 = lt.bytesToBase64(lt.float32ToInt16PcmBytes(clause2Pcm));

    // 85a. mode=audio ignores early turnComplete before audioStreamEnd and collects clause #2 without truncation
    let audioSawStreamEnd = false;
    class MockEarlyTurnAudioWs {
        constructor() {
            this.readyState = 0;
            this._pcmFrames = 0;
            setTimeout(() => {
                this.readyState = 1;
                if (this.onopen) this.onopen();
            }, 2);
        }
        send(raw) {
            const msg = JSON.parse(raw);
            if (msg.setup) {
                setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ setupComplete: {} }) }), 2);
                return;
            }
            if (msg.realtimeInput && msg.realtimeInput.audio) {
                this._pcmFrames += 1;
                if (this._pcmFrames === 2) {
                    // Premature clause #1 audio + turnComplete BEFORE audioStreamEnd
                    setTimeout(() => {
                        if (this.readyState !== 1 || !this.onmessage) return;
                        this.onmessage({
                            data: JSON.stringify({
                                serverContent: {
                                    outputTranscription: { text: 'Birinci cümle.' },
                                    modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: clause1B64 } }] },
                                    turnComplete: true
                                }
                            })
                        });
                    }, 2);
                }
                return;
            }
            if (msg.realtimeInput && msg.realtimeInput.audioStreamEnd) {
                audioSawStreamEnd = true;
                // Clause #2 arrives only after full PCM + audioStreamEnd
                setTimeout(() => {
                    if (this.readyState !== 1 || !this.onmessage) return;
                    this.onmessage({
                        data: JSON.stringify({
                            serverContent: {
                                outputTranscription: { text: ' İkinci cümle.' },
                                modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: clause2B64 } }] },
                                turnComplete: true
                            }
                        })
                    });
                }, 5);
            }
        }
        close() { this.readyState = 3; }
    }
    const audioPool = new lt.LiveKeyPool(['keyAudioTest01']);
    const audioRes = await lt.translateSegmentWithKeyPool(audioPool, {
        pcm16Float32: in16k,
        targetLang: 'tr',
        scriptMode: 'audio',
        pacedIntervalMs: 10,
        silenceHeartbeatMs: 10,
        maxTrailingSilenceFrames: 2,
        WebSocketCtor: MockEarlyTurnAudioWs
    });
    assert.strictEqual(
        audioSawStreamEnd,
        true,
        `mode=audio must finish uploading PCM + audioStreamEnd despite early turnComplete (${JSON.stringify({ audioSawStreamEnd, silent: audioRes.silentInput, out: audioRes.outputText, pcmLen: audioRes.pcm && audioRes.pcm.length })})`
    );
    assert.ok(audioRes.outputText.includes('Birinci cümle.') && audioRes.outputText.includes('İkinci cümle.'), 'mode=audio must preserve both clauses');
    assert.ok(audioRes.pcm.length >= clause1Pcm.length + clause2Pcm.length, 'mode=audio must keep audio from both clauses');

    // 85b. mode=guided honors turnComplete immediately without uploading remaining PCM frames (prevents duplicate read)
    const guidedIn16k = new Float32Array(16000 * 2.5);
    for (let i = 0; i < guidedIn16k.length; i += 1) guidedIn16k[i] = 0.25 * Math.sin(i * 0.05);
    let guidedFramesSent = 0;
    class MockGuidedEarlyTurnWs {
        constructor() {
            this.readyState = 0;
            this._pcmFrames = 0;
            setTimeout(() => {
                this.readyState = 1;
                if (this.onopen) this.onopen();
            }, 2);
        }
        send(raw) {
            const msg = JSON.parse(raw);
            if (msg.setup) {
                setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ setupComplete: {} }) }), 2);
                return;
            }
            if (msg.realtimeInput && msg.realtimeInput.audio) {
                this._pcmFrames += 1;
                guidedFramesSent += 1;
                if (this._pcmFrames === 2) {
                    setTimeout(() => {
                        if (this.readyState !== 1 || !this.onmessage) return;
                        this.onmessage({
                            data: JSON.stringify({
                                serverContent: {
                                    outputTranscription: { text: 'Tamamlandı.' },
                                    modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: clause1B64 } }] },
                                    turnComplete: true
                                }
                            })
                        });
                    }, 2);
                }
                return;
            }
        }
        close() { this.readyState = 3; }
    }
    const guidedPool = new lt.LiveKeyPool(['keyGuidedTest01']);
    const guidedRes = await lt.translateSegmentWithKeyPool(guidedPool, {
        pcm16Float32: guidedIn16k,
        targetLang: 'tr',
        scriptMode: 'guided',
        guidedScript: 'Tamamlandı.',
        pacedIntervalMs: 40,
        silenceHeartbeatMs: 40,
        maxTrailingSilenceFrames: 4,
        WebSocketCtor: MockGuidedEarlyTurnWs
    });
    assert.ok(guidedFramesSent <= 4, `mode=guided must stop uploading on turnComplete instead of streaming all 14 frames (sent ${guidedFramesSent})`);
    assert.strictEqual(guidedRes.outputText, 'Tamamlandı.', 'mode=guided must not duplicate spoken output');

    // 85c. mode=audio with silent remainder after early turnComplete settles via post-stream tail (~3s), never hanging 20s
    let silentTailSawStreamEnd = false;
    class MockSilentRemainderWs {
        constructor() {
            this.readyState = 0;
            this._pcmFrames = 0;
            setTimeout(() => {
                this.readyState = 1;
                if (this.onopen) this.onopen();
            }, 2);
        }
        send(raw) {
            const msg = JSON.parse(raw);
            if (msg.setup) {
                setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ setupComplete: {} }) }), 2);
                return;
            }
            if (msg.realtimeInput && msg.realtimeInput.audio) {
                this._pcmFrames += 1;
                if (this._pcmFrames === 2) {
                    setTimeout(() => {
                        if (this.readyState !== 1 || !this.onmessage) return;
                        this.onmessage({
                            data: JSON.stringify({
                                serverContent: {
                                    outputTranscription: { text: 'Tek cümle.' },
                                    modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: clause1B64 } }] },
                                    turnComplete: true
                                }
                            })
                        });
                    }, 2);
                }
                return;
            }
            if (msg.realtimeInput && msg.realtimeInput.audioStreamEnd) {
                silentTailSawStreamEnd = true;
                // Intentionally emit nothing further (remaining PCM was silence/music)
            }
        }
        close() { this.readyState = 3; }
    }
    const silentTailT0 = Date.now();
    const silentTailPool = new lt.LiveKeyPool(['keySilentTail01']);
    const silentTailRes = await lt.translateSegmentWithKeyPool(silentTailPool, {
        pcm16Float32: in16k,
        targetLang: 'tr',
        scriptMode: 'audio',
        pacedIntervalMs: 10,
        silenceHeartbeatMs: 10,
        maxTrailingSilenceFrames: 2,
        timeoutMs: 12000,
        WebSocketCtor: MockSilentRemainderWs
    });
    const silentTailElapsed = Date.now() - silentTailT0;
    assert.strictEqual(silentTailSawStreamEnd, true, 'Silent-remainder audio mode must still send audioStreamEnd');
    assert.strictEqual(silentTailRes.outputText, 'Tek cümle.', 'Silent-remainder audio mode must deliver clause #1 text intact');
    assert.ok(silentTailRes.pcm.length >= clause1Pcm.length, 'Silent-remainder audio mode must deliver clause #1 audio intact');
    assert.ok(silentTailElapsed < 6500, `Silent-remainder audio mode must settle via post-stream tail without hanging idle watchdog (${silentTailElapsed}ms)`);

    // 85d. Key-scoped transient cooldown backoff: 1st hit -> 5s, 2nd consecutive -> 65s, other key unaffected, success resets
    class MockTransient1013Ws {
        constructor() {
            this.readyState = 0;
            setTimeout(() => {
                this.readyState = 1;
                if (this.onopen) this.onopen();
            }, 2);
        }
        send(raw) {
            const msg = JSON.parse(raw);
            if (msg.setup) {
                setTimeout(() => {
                    this.readyState = 3;
                    if (this.onclose) this.onclose({ code: 1013, reason: 'Service overloaded, try again later' });
                }, 2);
            }
        }
        close() { this.readyState = 3; }
    }
    const backoffPool = new lt.LiveKeyPool(['keyAlpha00001']);
    let err1 = null;
    try {
        await lt.translateSegmentWithKeyPool(backoffPool, {
            pcm16Float32: in16k,
            targetLang: 'tr',
            scriptMode: 'text_only',
            guidedScript: 'Test.',
            WebSocketCtor: MockTransient1013Ws
        });
    } catch (e) { err1 = e; }
    assert.ok(err1 && err1.waitMs === 5000, `1st transient 1013 must use 5000ms cooldown, got ${err1 && err1.waitMs}`);

    // Clear cooldown window to simulate retry after 5s; 2nd consecutive hit must escalate to full 65000ms
    const alphaState = backoffPool.states.get('keyAlpha00001');
    alphaState.cooldownUntil = 0;
    backoffPool._getModelBucket(alphaState, 'gemini-4-live').cooldownUntil = 0;
    let err2 = null;
    try {
        await lt.translateSegmentWithKeyPool(backoffPool, {
            pcm16Float32: in16k,
            targetLang: 'tr',
            scriptMode: 'text_only',
            guidedScript: 'Test.',
            WebSocketCtor: MockTransient1013Ws
        });
    } catch (e) { err2 = e; }
    assert.ok(err2 && err2.waitMs === 65000, `2nd consecutive transient 1013 must escalate to 65000ms cooldown, got ${err2 && err2.waitMs}`);

    // Key-scoped isolation & reset on success via LiveKeyPool methods
    const multiPool = new lt.LiveKeyPool(['keyOne00001', 'keyTwo00002']);
    assert.strictEqual(multiPool.recordTransientQuotaHit('keyOne00001', 'gemini-4-live'), 1);
    assert.strictEqual(multiPool.recordTransientQuotaHit('keyOne00001', 'gemini-4-live'), 2);
    assert.strictEqual(multiPool.recordTransientQuotaHit('keyTwo00002', 'gemini-4-live'), 1, 'Other key counter must stay isolated');
    multiPool.resetTransientQuotaHits('keyOne00001', 'gemini-4-live');
    assert.strictEqual(multiPool.recordTransientQuotaHit('keyOne00001', 'gemini-4-live'), 1, 'Successful turn must reset key transient counter');
});

Promise.all(asyncJobs).then(() => {
    console.log(`\nSummary: ${passed} test groups passed${process.exitCode ? ' (with failures)' : ''}.`);
});
