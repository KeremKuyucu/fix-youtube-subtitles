#!/usr/bin/env node
'use strict';

/**
 * Zero-dependency release packager for Chrome Web Store and Firefox Add-ons (AMO).
 * Produces clean unpacked folders (`dist/chrome`, `dist/firefox`) and POSIX-slash
 * ZIP archives (`dist/Fix-YouTube-Subtitles-v<ver>-chrome.zip` and `-firefox.zip`)
 * so Windows builds pass AMO's Linux validator without backslash path errors.
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

const RUNTIME_FILES = [
    'LICENSE',
    'icons/icon16.png',
    'icons/icon48.png',
    'icons/icon128.png',
    'popup/popup.html',
    'popup/popup.css',
    'popup/popup.js',
    'src/browser-compat.js',
    'src/diagnostics.js',
    'src/languages.js',
    'src/subtitle-helpers.js',
    'src/segmenter.js',
    'src/word-lookup.js',
    'src/transcript-panel.js',
    'src/background.js',
    'src/content.js',
    'src/overlay.css'
];

const AI_DUBBING_FILES = [
    'src/mse-audio-tap.js',
    'src/ai-speaker-hints.js',
    'src/speaker-detector.js',
    'src/supertonic-frontend.js',
    'src/live-translate.js',
    'src/tts-offscreen.js',
    'assets/voice-previews/Charon.ogg',
    'assets/voice-previews/Fenrir.ogg',
    'assets/voice-previews/Puck.ogg',
    'assets/voice-previews/Orus.ogg',
    'assets/voice-previews/Algenib.ogg',
    'assets/voice-previews/Alnilam.ogg',
    'assets/voice-previews/Enceladus.ogg',
    'assets/voice-previews/Iapetus.ogg',
    'assets/voice-previews/Algieba.ogg',
    'assets/voice-previews/Umbriel.ogg',
    'assets/voice-previews/Schedar.ogg',
    'assets/voice-previews/Achird.ogg',
    'assets/voice-previews/Rasalgethi.ogg',
    'assets/voice-previews/Zubenelgenubi.ogg',
    'assets/voice-previews/Aoede.ogg',
    'assets/voice-previews/Kore.ogg',
    'assets/voice-previews/Leda.ogg',
    'assets/voice-previews/Zephyr.ogg',
    'assets/voice-previews/Achernar.ogg',
    'assets/voice-previews/Despina.ogg',
    'assets/voice-previews/Laomedeia.ogg',
    'assets/voice-previews/Autonoe.ogg',
    'assets/voice-previews/Callirrhoe.ogg',
    'assets/voice-previews/Erinome.ogg',
    'assets/voice-previews/Gacrux.ogg',
    'assets/voice-previews/Pulcherrima.ogg',
    'assets/voice-previews/Sulafat.ogg',
    'assets/voice-previews/Vindemiatrix.ogg'
];

const LOCAL_TTS_FILES = [
    'src/model-downloader.js',
    'src/speaker-worker.js',
    'tts-offscreen.html',
    'src/ort.webgpu.min.js',
    'src/tr-tts-lexicon.js',
    'src/tr-tts-phonetics.js',
    'src/mdx-vocal-remover.js',
    'tts/ort-wasm-simd-threaded.asyncify.mjs',
    'tts/ort-wasm-simd-threaded.asyncify.wasm',
    'tts/speaker/wespeaker_resnet34_lm_int8.onnx',
    'tts/speaker/pyannote_seg_fp32.onnx',
    'tts/speaker/gender_ecapa_q8.onnx',
    'tts/supertonic3/tts.json',
    'tts/supertonic3/unicode_indexer.json',
    'tts/supertonic3/M1.json',
    'tts/supertonic3/M2.json',
    'tts/supertonic3/M3.json',
    'tts/supertonic3/M4.json',
    'tts/supertonic3/M5.json',
    'tts/supertonic3/F1.json',
    'tts/supertonic3/F2.json',
    'tts/supertonic3/F3.json',
    'tts/supertonic3/F4.json',
    'tts/supertonic3/F5.json',
    'tts/supertonic3/duration_predictor.onnx',
    'tts/supertonic3/text_encoder.onnx',
    'tts/supertonic3/vector_estimator.onnx',
    'tts/supertonic3/vocoder.onnx'
];

// Precomputed IEEE 802.3 CRC-32 lookup table
const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        table[i] = c >>> 0;
    }
    return table;
})();

function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(date) {
    const d = date instanceof Date ? date : new Date();
    const dosTime = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() >> 1) & 0x1f);
    const dosDate = (((Math.max(1980, d.getFullYear()) - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
    return { dosTime, dosDate };
}

/**
 * Builds a standard deflate ZIP buffer using strictly POSIX forward-slash entry paths.
 */
function buildPosixZipBuffer(entries) {
    const localChunks = [];
    const centralChunks = [];
    let offset = 0;
    const { dosTime, dosDate } = toDosTimeDate(new Date());

    for (const entry of entries) {
        const posixName = entry.name.replace(/\\/g, '/');
        const nameBuf = Buffer.from(posixName, 'utf8');
        const rawBuf = entry.data;
        const skipDeflate = /\.(onnx|wasm)$/i.test(posixName) && rawBuf.length > 5 * 1024 * 1024;
        const deflated = skipDeflate ? null : zlib.deflateRawSync(rawBuf, { level: 9 });
        const useDeflate = Boolean(deflated && deflated.length < rawBuf.length);
        const compBuf = useDeflate ? deflated : rawBuf;
        const method = useDeflate ? 8 : 0;
        const crc = crc32(rawBuf);

        const localHeader = Buffer.alloc(30);
        localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
        localHeader.writeUInt16LE(20, 4);         // Version needed (2.0)
        localHeader.writeUInt16LE(0x0800, 6);     // UTF-8 filename flag
        localHeader.writeUInt16LE(method, 8);
        localHeader.writeUInt16LE(dosTime, 10);
        localHeader.writeUInt16LE(dosDate, 12);
        localHeader.writeUInt32LE(crc, 14);
        localHeader.writeUInt32LE(compBuf.length, 18);
        localHeader.writeUInt32LE(rawBuf.length, 22);
        localHeader.writeUInt16LE(nameBuf.length, 26);
        localHeader.writeUInt16LE(0, 28);

        localChunks.push(localHeader, nameBuf, compBuf);

        const centralHeader = Buffer.alloc(46);
        centralHeader.writeUInt32LE(0x02014b50, 0); // Central directory signature
        centralHeader.writeUInt16LE(0x0314, 4);     // Version made by (UNIX 2.0)
        centralHeader.writeUInt16LE(20, 6);         // Version needed
        centralHeader.writeUInt16LE(0x0800, 8);     // UTF-8 flag
        centralHeader.writeUInt16LE(method, 10);
        centralHeader.writeUInt16LE(dosTime, 12);
        centralHeader.writeUInt16LE(dosDate, 14);
        centralHeader.writeUInt32LE(crc, 16);
        centralHeader.writeUInt32LE(compBuf.length, 20);
        centralHeader.writeUInt32LE(rawBuf.length, 24);
        centralHeader.writeUInt16LE(nameBuf.length, 28);
        centralHeader.writeUInt16LE(0, 30);
        centralHeader.writeUInt16LE(0, 32);
        centralHeader.writeUInt16LE(0, 34);
        centralHeader.writeUInt16LE(0, 36);
        centralHeader.writeUInt32LE(0x81a40000, 38); // rw-r--r-- POSIX file attrs
        centralHeader.writeUInt32LE(offset, 42);

        centralChunks.push(centralHeader, nameBuf);
        offset += localHeader.length + nameBuf.length + compBuf.length;
    }

    const centralBuf = Buffer.concat(centralChunks);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localChunks, centralBuf, eocd]);
}

function validateManifestParity(chromeManifest, firefoxManifest) {
    if (chromeManifest.version !== firefoxManifest.version) {
        throw new Error(`Manifest version mismatch: chrome=${chromeManifest.version} firefox=${firefoxManifest.version}`);
    }
    if (chromeManifest.name !== firefoxManifest.name) {
        throw new Error('Manifest name mismatch between Chrome and Firefox');
    }
    if (!chromeManifest.background || chromeManifest.background.service_worker !== 'src/background.js') {
        throw new Error('Chrome manifest must declare background.service_worker');
    }
    if (chromeManifest.background.scripts) {
        throw new Error('Chrome manifest must not declare MV2-style background.scripts');
    }
    if (!firefoxManifest.background || !Array.isArray(firefoxManifest.background.scripts) || !firefoxManifest.background.scripts.includes('src/background.js')) {
        throw new Error('Firefox manifest must declare background.scripts');
    }
    const gecko = firefoxManifest.browser_specific_settings && firefoxManifest.browser_specific_settings.gecko;
    if (!gecko || !gecko.id || !gecko.strict_min_version || !gecko.data_collection_permissions) {
        throw new Error('Firefox manifest is missing required browser_specific_settings.gecko fields');
    }
}

function sanitizeAiOnlyChromeManifest(rawManifestBuffer) {
    const parsed = JSON.parse(rawManifestBuffer.toString('utf8'));
    if (parsed.content_security_policy && typeof parsed.content_security_policy.extension_pages === 'string') {
        parsed.content_security_policy.extension_pages = parsed.content_security_policy.extension_pages
            .replace(/\s*'wasm-unsafe-eval'/g, '')
            .replace(/\s{2,}/g, ' ')
            .trim();
    }
    return Buffer.from(`${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
}

function buildAiOnlyOffscreenHtmlBuffer() {
    return Buffer.from(
        [
            '<!DOCTYPE html>',
            '<html lang="en">',
            '<head>',
            '  <meta charset="UTF-8">',
            '  <title>Fix YouTube Subtitles Voice Engine</title>',
            '</head>',
            '<body>',
            '  <script src="src/supertonic-frontend.js"></script>',
            '  <script src="src/live-translate.js"></script>',
            '  <script src="src/tts-offscreen.js"></script>',
            '</body>',
            '</html>',
            ''
        ].join('\n'),
        'utf8'
    );
}

function buildTarget(targetName, manifestPath, version) {
    const outDir = path.join(DIST_DIR, targetName);
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });

    const zipEntries = [];
    const rawManifestData = fs.readFileSync(manifestPath);
    const manifestData = targetName === 'chrome'
        ? sanitizeAiOnlyChromeManifest(rawManifestData)
        : rawManifestData;
    fs.writeFileSync(path.join(outDir, 'manifest.json'), manifestData);
    zipEntries.push({ name: 'manifest.json', data: manifestData });

    const targetFiles = targetName === 'chrome-dub'
        ? [...RUNTIME_FILES, ...AI_DUBBING_FILES, ...LOCAL_TTS_FILES]
        : [...RUNTIME_FILES, ...AI_DUBBING_FILES];
    for (const relPath of targetFiles) {
        const srcAbs = path.join(ROOT_DIR, relPath);
        if (!fs.existsSync(srcAbs)) {
            throw new Error(`Missing runtime file: ${relPath}`);
        }
        const destAbs = path.join(outDir, relPath);
        fs.mkdirSync(path.dirname(destAbs), { recursive: true });
        const data = fs.readFileSync(srcAbs);
        fs.writeFileSync(destAbs, data);
        zipEntries.push({ name: relPath, data });
    }

    if (targetName === 'chrome') {
        const aiOffHtml = buildAiOnlyOffscreenHtmlBuffer();
        fs.writeFileSync(path.join(outDir, 'tts-offscreen.html'), aiOffHtml);
        zipEntries.push({ name: 'tts-offscreen.html', data: aiOffHtml });
    }

    const FIREFOX_SHORT_EXT_NAMES = {
        ar: 'Fix YouTube Subtitles (الترجمة + دبلجة AI)',
        de: 'Fix YouTube Subtitles (Untertitel + KI-Dub)',
        es: 'Fix YouTube Subtitles (Subtítulos + IA Dub)',
        fr: 'Fix YouTube Subtitles (Sous-titres + IA)',
        hi: 'Fix YouTube Subtitles (सबटाइटल + AI डबिंग)',
        id: 'Fix YouTube Subtitles (Subtitle + AI Dub)',
        it: 'Fix YouTube Subtitles (Sottotitoli + IA)',
        nl: 'Fix YouTube Subtitles (Ondertitels + AI)',
        pl: 'Fix YouTube Subtitles (Napisy + AI Dubbing)',
        pt_BR: 'Fix YouTube Subtitles (Legendas + IA Dub)',
        ru: 'Fix YouTube Subtitles (Субтитры + ИИ-дубляж)',
        sv: 'Fix YouTube Subtitles (Undertexter + AI)',
        tr: 'Fix YouTube Subtitles (Altyazı + AI Dublaj)',
        uk: 'Fix YouTube Subtitles (Субтитри + ШІ-дубляж)'
    };

    const localesDir = path.join(ROOT_DIR, '_locales');
    if (fs.existsSync(localesDir)) {
        for (const loc of fs.readdirSync(localesDir).sort()) {
            const msgAbs = path.join(localesDir, loc, 'messages.json');
            if (!fs.existsSync(msgAbs)) continue;
            const relPath = `_locales/${loc}/messages.json`;
            const destAbs = path.join(outDir, relPath);
            fs.mkdirSync(path.dirname(destAbs), { recursive: true });
            let data = fs.readFileSync(msgAbs);
            if (targetName === 'firefox' && FIREFOX_SHORT_EXT_NAMES[loc]) {
                const parsedMsg = JSON.parse(data.toString('utf8'));
                if (parsedMsg && parsedMsg.extName && typeof parsedMsg.extName.message === 'string' && parsedMsg.extName.message.length > 45) {
                    parsedMsg.extName.message = FIREFOX_SHORT_EXT_NAMES[loc];
                    data = Buffer.from(`${JSON.stringify(parsedMsg, null, 2)}\n`, 'utf8');
                }
            }
            fs.writeFileSync(destAbs, data);
            zipEntries.push({ name: relPath, data });
        }
    }

    const ZIP_SUFFIX_MAP = {
        chrome: 'Chrome (Subtitle Fix - AI Dubbing)',
        'chrome-dub': 'Chrome (Subtitle Fix + TTS Dubbing)',
        firefox: 'Mozilla (Subtitle Fix - AI Dubbing)'
    };
    const zipSuffix = ZIP_SUFFIX_MAP[targetName] || targetName;
    const zipName = `Fix-YouTube-Subtitles-v${version}-${zipSuffix}.zip`;
    const zipPath = path.join(DIST_DIR, zipName);
    const zipBuffer = buildPosixZipBuffer(zipEntries);
    fs.writeFileSync(zipPath, zipBuffer);

    return { outDir, zipPath, bytes: zipBuffer.length, fileCount: zipEntries.length };
}

function main() {
    const chromeManifestPath = path.join(ROOT_DIR, 'manifest.json');
    const firefoxManifestPath = path.join(ROOT_DIR, 'manifest.firefox.json');
    const chromeManifest = JSON.parse(fs.readFileSync(chromeManifestPath, 'utf8'));
    const firefoxManifest = JSON.parse(fs.readFileSync(firefoxManifestPath, 'utf8'));
    validateManifestParity(chromeManifest, firefoxManifest);

    fs.mkdirSync(DIST_DIR, { recursive: true });
    for (const entry of fs.readdirSync(DIST_DIR)) {
        if (entry.toLowerCase().endsWith('.zip')) {
            fs.rmSync(path.join(DIST_DIR, entry), { force: true });
        }
    }
    const chromeAiOut = buildTarget('chrome', chromeManifestPath, chromeManifest.version);
    const hasDubAssets = LOCAL_TTS_FILES.every((relPath) => fs.existsSync(path.join(ROOT_DIR, relPath)));
    const chromeDubOut = hasDubAssets ? buildTarget('chrome-dub', chromeManifestPath, chromeManifest.version) : null;
    const firefoxOut = buildTarget('firefox', firefoxManifestPath, firefoxManifest.version);

    console.log(`Built Chrome (Subtitle Fix / AI Dubbing):  ${chromeAiOut.zipPath} (${chromeAiOut.fileCount} files, ${chromeAiOut.bytes} bytes)`);
    if (chromeDubOut) {
        console.log(`Built Chrome (Subtitle Fix + TTS Dubbing): ${chromeDubOut.zipPath} (${chromeDubOut.fileCount} files, ${chromeDubOut.bytes} bytes)`);
    } else {
        console.log('Skipped Chrome (Subtitle Fix + TTS Dubbing) package (local TTS weights in tts/ not present).');
    }
    console.log(`Built Mozilla (Subtitle Fix / AI Dubbing): ${firefoxOut.zipPath} (${firefoxOut.fileCount} files, ${firefoxOut.bytes} bytes)`);
}

if (require.main === module) {
    main();
}

module.exports = {
    RUNTIME_FILES,
    AI_DUBBING_FILES,
    LOCAL_TTS_FILES,
    buildPosixZipBuffer,
    validateManifestParity,
    buildTarget
};
