(function (root) {
    'use strict';

    /**
     * Pure-JS Turkish text preprocessor, safe Supertonic 3 duration fitting,
     * pitch-preserving WSOLA time-scale compression, seeded Gaussian noise sampler,
     * and silence-trimming PCM helpers for Supertonic 3 (Alex / M1).
     */
    const ONES_TR = ['', 'bir', 'iki', 'üç', 'dört', 'beş', 'altı', 'yedi', 'sekiz', 'dokuz'];
    const TENS_TR = ['', 'on', 'yirmi', 'otuz', 'kırk', 'elli', 'altmış', 'yetmiş', 'seksen', 'doksan'];
    const ORDINAL_SUFFIX_TR = {
        sıfır: 'sıfırıncı',
        bir: 'birinci',
        iki: 'ikinci',
        üç: 'üçüncü',
        dört: 'dördüncü',
        beş: 'beşinci',
        altı: 'altıncı',
        yedi: 'yedinci',
        sekiz: 'sekizinci',
        dokuz: 'dokuzuncu',
        on: 'onuncu',
        yirmi: 'yirminci',
        otuz: 'otuzuncu',
        kırk: 'kırkıncı',
        elli: 'ellinci',
        altmış: 'altmışıncı',
        yetmiş: 'yetmişinci',
        seksen: 'sekseninci',
        doksan: 'doksanıncı',
        yüz: 'yüzüncü',
        bin: 'bininci',
        milyon: 'milyonuncu',
        milyar: 'milyarıncı'
    };

    const AVAILABLE_LANGS = new Set([
        'en', 'ko', 'ja', 'ar', 'bg', 'cs', 'da', 'de', 'el', 'es',
        'et', 'fi', 'fr', 'hi', 'hr', 'hu', 'id', 'it', 'lt', 'lv',
        'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sv', 'tr', 'uk', 'vi'
    ]);

    // Supertonic 3 demo default speed 1.05 -> durationFactor = 1 / 1.10 ~= 0.909.
    // Never compress flow-matching factor below 0.78 (0.86 for short utterances) because
    // Supertonic reserves ~650-900ms of internal lead/trail padding and drops words if over-squeezed.
    const BASE_DURATION_FACTOR = 1 / 1.1;
    const MIN_DURATION_FACTOR = 0.78;
    const MIN_SHORT_DURATION_FACTOR = 0.86;
    const MAX_WSOLA_SPEED = 1.95;
    const SINGLE_PASS_WSOLA_MAX = 1.38;
    const MAX_CHUNK_CHARS = 220;
    const MAX_SLOW_DURATION_FACTOR = 1.04;

    function getTurkishPhoneticsApi() {
        if (root && root.FixYtSubTrTtsPhonetics && typeof root.FixYtSubTrTtsPhonetics.applyTurkishTtsPhonetics === 'function') {
            return root.FixYtSubTrTtsPhonetics;
        }
        if (typeof require === 'function') {
            try {
                const mod = require('./tr-tts-phonetics.js');
                if (mod && typeof mod.applyTurkishTtsPhonetics === 'function') return mod;
            } catch (_e) { }
        }
        return null;
    }

    /**
     * Converts ALL-CAPS words (>= 2 letters, including Turkish diacritics I/İ/Ş/Ğ/Ö/Ü/Ç)
     * to natural Turkish lowercase solely for TTS synthesis so Supertonic never reads
     * shouting captions ("BUNU NASIL YAPABİLİRSİNİZ Kİ?") as robotic/garbled acronyms.
     */
    function lowercaseTurkishAllCapsForTts(text) {
        return String(text || '').replace(/(?<![A-Za-zÇĞIİÖŞÜçğıöşü])([A-ZÇĞİÖŞÜ]{2,})(?![A-Za-zÇĞIİÖŞÜçğıöşü])/g, (w) => {
            return w.toLocaleLowerCase('tr-TR');
        });
    }

    const NON_TR_ACCENT_MAP = {
        á: 'a', à: 'a', â: 'a', ä: 'a', ã: 'a', å: 'a',
        Á: 'A', À: 'A', Â: 'A', Ä: 'A', Ã: 'A', Å: 'A',
        é: 'e', è: 'e', ê: 'e', ë: 'e',
        É: 'E', È: 'E', Ê: 'E', Ë: 'E',
        í: 'i', ì: 'i', î: 'i', ï: 'i',
        Í: 'İ', Ì: 'İ', Î: 'İ', Ï: 'İ',
        ó: 'o', ò: 'o', ô: 'o', õ: 'o',
        Ó: 'O', Ò: 'O', Ô: 'O', Õ: 'O',
        ú: 'u', ù: 'u', û: 'u',
        Ú: 'U', Ù: 'U', Û: 'U',
        ñ: 'n', Ñ: 'N', ý: 'y', Ý: 'Y'
    };
    const NON_TR_ACCENT_RE = /[áàâäãåÁÀÂÄÃÅéèêëÉÈÊËíìîïÍÌÎÏóòôõÓÒÔÕúùûÚÙÛñÑýÝ]/g;

    /**
     * Strips foreign Latin diacritics (e.g. é, á, í, ó, ú, â, î, û, ñ) that Supertonic's
     * Turkish frontend can mispronounce or skip, while preserving all native Turkish letters
     * (ç, ğ, ı, İ, ö, ş, ü).
     */
    function stripNonTurkishAccents(text) {
        return String(text || '').replace(NON_TR_ACCENT_RE, (ch) => NON_TR_ACCENT_MAP[ch] || ch);
    }

    /**
     * Smooths Turkish apostrophe inflections solely for TTS synthesis
     * ("Saylon'ları" -> "Saylonları", "Kaprika'nın" -> "Kaprikanın") so Supertonic
     * does not insert artificial glottal breaks or English-style stress shifts.
     */
    function smoothTurkishApostrophesForTts(text) {
        return String(text || '').replace(/([A-Za-zÇĞIİÖŞÜçğıöşü])['’]([a-zçğıöşü]{1,14})(?![A-Za-zÇĞIİÖŞÜçğıöşü])/g, '$1$2');
    }

    /**
     * Applies TTS-only Turkish phonetic normalization (English words, brands, units, and
     * all acronyms), expands all Turkish/English numbers algorithmically, strips foreign
     * Latin accents, smooths apostrophe suffixes, and normalizes ALL-CAPS shouting words.
     */
    function normalizeTurkishTtsText(rawText) {
        let text = stripNonTurkishAccents(String(rawText || ''));
        const phonetics = getTurkishPhoneticsApi();
        if (phonetics) {
            text = phonetics.applyTurkishTtsPhonetics(text);
        }
        text = expandTurkishNumbers(text);
        text = smoothTurkishApostrophesForTts(text);
        text = lowercaseTurkishAllCapsForTts(text);
        return text;
    }

    function turkishIntBelowThousand(rem) {
        const parts = [];
        const hundreds = Math.floor(rem / 100);
        const tensUnit = rem % 100;
        if (hundreds > 0) {
            parts.push(hundreds === 1 ? 'yüz' : `${ONES_TR[hundreds]} yüz`);
        }
        const tens = Math.floor(tensUnit / 10);
        const ones = tensUnit % 10;
        if (tens > 0) parts.push(TENS_TR[tens]);
        if (ones > 0) parts.push(ONES_TR[ones]);
        return parts;
    }

    function turkishIntToWords(n) {
        if (!Number.isFinite(n) || n < 0) return '';
        let intVal = Math.floor(n);
        if (intVal === 0) return 'sıfır';
        if (intVal >= 1e12) return String(intVal);

        const parts = [];
        const billions = Math.floor(intVal / 1e9);
        intVal %= 1e9;
        if (billions > 0) {
            parts.push(turkishIntToWords(billions), 'milyar');
        }

        const millions = Math.floor(intVal / 1e6);
        intVal %= 1e6;
        if (millions > 0) {
            parts.push(turkishIntToWords(millions), 'milyon');
        }

        const thousands = Math.floor(intVal / 1000);
        const rem = intVal % 1000;
        if (thousands > 0) {
            if (thousands === 1) parts.push('bin');
            else parts.push(turkishIntToWords(thousands), 'bin');
        }

        if (rem > 0) {
            parts.push(...turkishIntBelowThousand(rem));
        }

        return parts.join(' ').trim();
    }

    function turkishOrdinalToWords(n) {
        const base = turkishIntToWords(n);
        if (!base) return '';
        const words = base.split(/\s+/);
        const last = words[words.length - 1];
        if (Object.prototype.hasOwnProperty.call(ORDINAL_SUFFIX_TR, last)) {
            words[words.length - 1] = ORDINAL_SUFFIX_TR[last];
        }
        return words.join(' ');
    }

    function parseTurkishNumberString(raw) {
        const s = String(raw || '').trim();
        if (!s) return null;
        // Mixed US/EN thousands + dot decimal: 24,600.50 or 1,250,000.75
        const enMixed = s.match(/^(\d{1,3}(?:,\d{3})+)\.(\d{1,4})$/);
        if (enMixed) {
            return { intStr: enMixed[1].replace(/,/g, ''), fracStr: enMixed[2], sepWord: 'virgül' };
        }
        // Mixed TR/EU thousands + comma decimal: 24.600,50 or 1.250.000,75
        const trMixed = s.match(/^(\d{1,3}(?:\.\d{3})+),(\d{1,4})$/);
        if (trMixed) {
            return { intStr: trMixed[1].replace(/\./g, ''), fracStr: trMixed[2], sepWord: 'virgül' };
        }
        // Multi-group thousands with dots or commas: 1.250.000 or 1,250,000
        if (/^\d{1,3}(?:\.\d{3}){2,}$/.test(s)) {
            return { intStr: s.replace(/\./g, ''), fracStr: '', sepWord: '' };
        }
        if (/^\d{1,3}(?:,\d{3}){2,}$/.test(s)) {
            return { intStr: s.replace(/,/g, ''), fracStr: '', sepWord: '' };
        }
        // Single thousands group with 3 trailing digits and non-zero integer part (e.g. 24,600 | 24.600 | 1,000)
        // Preserves 0,500 / 0.125 as decimals.
        const singleGroup = s.match(/^([1-9]\d{0,2})([.,])(\d{3})$/);
        if (singleGroup) {
            return { intStr: `${singleGroup[1]}${singleGroup[3]}`, fracStr: '', sepWord: '' };
        }
        const m = s.match(/^(\d+)([.,])(\d+)$/);
        if (m) {
            return { intStr: m[1], fracStr: m[3], sepWord: m[2] === ',' ? 'virgül' : 'nokta' };
        }
        if (/^\d+$/.test(s)) {
            return { intStr: s, fracStr: '', sepWord: '' };
        }
        return null;
    }

    function formatTurkishFracWords(fracStr) {
        const s = String(fracStr || '');
        if (!s || /^0+$/.test(s)) return '';
        // Trim redundant trailing zeros on 3+ digit decimals (0,500 -> "beş", keep 0,50 -> "elli", 0,05 -> "sıfır beş")
        const cleaned = s.length >= 3 ? s.replace(/0+$/, '') : s;
        if (!cleaned) return '';
        let zeros = '';
        let i = 0;
        while (i < cleaned.length && cleaned[i] === '0') {
            zeros += (zeros ? ' ' : '') + 'sıfır';
            i += 1;
        }
        const rem = cleaned.slice(i);
        if (!rem) return '';
        const remWords = turkishIntToWords(Number(rem));
        return zeros ? `${zeros} ${remWords}` : remWords;
    }

    function turkishQuantityToWords(raw) {
        const parsed = parseTurkishNumberString(raw);
        if (!parsed) return String(raw || '');
        const intWords = turkishIntToWords(Number(parsed.intStr));
        if (!parsed.fracStr) return intWords;
        const fracWords = formatTurkishFracWords(parsed.fracStr);
        if (!fracWords) return intWords;
        return `${intWords} ${parsed.sepWord} ${fracWords}`;
    }

    const TR_NUM_EXPR = '\\d{1,3}(?:,\\d{3})+(?:\\.\\d{1,4})?|\\d{1,3}(?:\\.\\d{3})+(?:,\\d{1,4})?|\\d+(?:[.,]\\d{1,4})?';
    const TR_CURRENCY_PATTERNS = [
        { symRe: '(?:₺)', unitWord: 'türk lirası' },
        { symRe: '(?:TL\\b)', unitWord: 'türk lirası' },
        { symRe: '(?:\\$)', unitWord: 'dolar' },
        { symRe: '(?:€)', unitWord: 'euro' },
        { symRe: '(?:£)', unitWord: 'sterlin' }
    ].map(({ symRe, unitWord }) => ({
        preRe: new RegExp(`(?:^|(?<=[\\s(["'„«-]))${symRe}\\s*(${TR_NUM_EXPR})(?!\\d|[.,]\\d)`, 'g'),
        postRe: new RegExp(`(${TR_NUM_EXPR})\\s*${symRe}(?=$|[\\s.,!?;:)"'»’])`, 'g'),
        unitWord
    }));
    const TR_PCT_PRE_RE = new RegExp(`%\\s*(${TR_NUM_EXPR})`, 'g');
    const TR_PCT_POST_RE = new RegExp(`(${TR_NUM_EXPR})\\s*%`, 'g');

    function expandTurkishNumbers(text) {
        let out = String(text || '');
        // Separate letter+digit(+Turkish suffix) codes like "v2.5" -> "v 2.5", "U-87" -> "u 87", "U87ye" -> "u 87'ye"
        out = out
            .replace(/(?<![A-Za-zÇĞIİÖŞÜçğıöşü])([A-Za-z])[-–](\d{1,4})(?:['’]?([a-zçğıöşü]{1,6}))?(?![A-Za-zÇĞIİÖŞÜçğıöşü\d])/g, (_, ch, num, suf) => `${ch.toLowerCase()} ${num}${suf ? `'${suf}` : ''}`)
            .replace(/([a-zA-ZçğıöşüÇĞIİÖŞÜ])(\d+(?:[.,]\d+)?)([a-zçğıöşü]{1,6})?(?![A-Za-zÇĞIİÖŞÜçğıöşü\d])/g, (_, ch, num, suf) => `${ch} ${num}${suf ? `'${suf}` : ''}`);

        // Expand temperatures first only when sign is unary (after start/space/paren), preserving ranges like "20-30°C"
        out = out
            .replace(/(^|[\s(])(-?)\s*(\d{1,4}(?:[.,]\d{1,2})?)\s*°\s*([CFcf])\b/g, (_, pre, neg, n, scale) => {
                const sign = neg ? 'eksi ' : '';
                const unit = scale.toLowerCase() === 'f' ? 'derece fahrenayt' : 'derece';
                return `${pre}${sign}${turkishQuantityToWords(n)} ${unit}`;
            })
            .replace(/(^|[\s(])(-?)\s*(\d{1,4}(?:[.,]\d{1,2})?)\s*°(?![A-Za-z0-9])/g, (_, pre, neg, n) => {
                const sign = neg ? 'eksi ' : '';
                return `${pre}${sign}${turkishQuantityToWords(n)} derece`;
            })
            .replace(/\b(\d{1,4})\s*[-–—]\s*(\d{1,4}(?:[.,]\d{1,2})?)\s*°\s*([CFcf]?)\b/g, (_, a, b, scale) => {
                const unit = scale && scale.toLowerCase() === 'f' ? 'derece fahrenayt' : 'derece';
                return `${turkishIntToWords(Number(a))} ${turkishQuantityToWords(b)} ${unit}`;
            });

        // Expand currencies (eliminates unsupported '₺' and naturalizes $, €, £, TL)
        for (let ci = 0; ci < TR_CURRENCY_PATTERNS.length; ci += 1) {
            const pat = TR_CURRENCY_PATTERNS[ci];
            out = out
                .replace(pat.preRe, (_, n) => `${turkishQuantityToWords(n)} ${pat.unitWord}`)
                .replace(pat.postRe, (_, n) => `${turkishQuantityToWords(n)} ${pat.unitWord}`);
        }
        out = out.replace(/\b(bin|milyon|milyar)\s+TL\b/gi, '$1 türk lirası');

        // Expand percentages (%18, %4.5, 18%, 12,5%)
        out = out
            .replace(TR_PCT_PRE_RE, (_, n) => `yüzde ${turkishQuantityToWords(n)}`)
            .replace(TR_PCT_POST_RE, (_, n) => `yüzde ${turkishQuantityToWords(n)}`);

        // Expand valid clock times (15:30, 09:05, 12:00) while leaving hh:mm:ss or ratios intact
        out = out.replace(/(?<![:\d])(\d{1,2}):(\d{2})(?![:\d])/g, (full, h, m) => {
            const hNum = Number(h);
            const mNum = Number(m);
            if (hNum > 23 || mNum > 59) return full;
            if (mNum === 0) return turkishIntToWords(hNum);
            if (mNum < 10) return `${turkishIntToWords(hNum)} sıfır ${turkishIntToWords(mNum)}`;
            return `${turkishIntToWords(hNum)} ${turkishIntToWords(mNum)}`;
        });

        // Expand mixed thousands + decimal first (e.g. 24,600.50 or 24.600,50)
        // Use (?![.,]\d|\d) so trailing sentence punctuation ("24,600." or "0,500,") never blocks matching.
        out = out
            .replace(/(?<![.,\d])(\d{1,3}(?:,\d{3})+\.\d{1,4})(?![.,]\d|\d)/g, (_, n) => turkishQuantityToWords(n))
            .replace(/(?<![.,\d])(\d{1,3}(?:\.\d{3})+,\d{1,4})(?![.,]\d|\d)/g, (_, n) => turkishQuantityToWords(n));

        // Expand grouped thousands with either dot OR comma separators (e.g. 1.250.000, 1,250,000, 24,600, 24.600)
        out = out
            .replace(/(?<![.,\d])(\d{1,3}(?:\.\d{3}){2,})(?![.,]\d|\d)/g, (_, grp) => turkishQuantityToWords(grp))
            .replace(/(?<![.,\d])(\d{1,3}(?:,\d{3}){2,})(?![.,]\d|\d)/g, (_, grp) => turkishQuantityToWords(grp))
            .replace(/(?<![.,\d])([1-9]\d{0,2}[.,]\d{3})(?![.,]\d|\d)/g, (_, grp) => turkishQuantityToWords(grp));

        // Expand Turkish ordinals (1., 11., 21., 100.) before lowercase nouns, coordinated ordinals, or known title/month nouns
        // (avoids corrupting sentence-final numbers like "Sayısı 3. Herkes şaşırdı")
        out = out
            .replace(/(?<![.,\d])(\d{1,4})\.(?=\s*(?:ve|ile|veya|,)\s+\d{1,4}\.|\s+[a-zçğıöşü])/g, (_, d) => turkishOrdinalToWords(Number(d)))
            .replace(/(?<![.,\d])([1-9]\d{0,2})\.(?=\s+(?:Ocak|Şubat|Mart|Nisan|Mayıs|Haziran|Temmuz|Ağustos|Eylül|Ekim|Kasım|Aralık|Yüzyıl|Bölüm|Sezon|Sınıf|Kat|Kısım|Sayfa|Madde|Cilt|Sıra|Dünya|Avrupa|Türkiye|Cumhuriyet|Sultan|Mehmet|Murat|Selim|Ahmet|Mahmut|Süleyman|Mustafa|Henry|Charles|George|Edward|Richard|Louis|Elizabeth|John)\b)/g, (_, d) => turkishOrdinalToWords(Number(d)));

        // Expand genuine comma and dot decimals (e.g. 24,5 | 3.14 | 0,500 | 0,05)
        out = out
            .replace(/\b(\d{1,6}[.,]\d{1,4})(?![.,]\d|\d)/g, (_, n) => turkishQuantityToWords(n));

        // Expand numeric ranges ("30-40" -> "otuz kırk") and "18+" / "№1" / "-5"
        out = out
            .replace(/\b(\d{1,6})\s*[-–—]\s*(\d{1,6})\b/g, (_, a, b) => `${turkishIntToWords(Number(a))} ${turkishIntToWords(Number(b))}`)
            .replace(/(^|[\s(])-(\d{1,6})\b/g, (_, pre, d) => `${pre}eksi ${turkishIntToWords(Number(d))}`)
            .replace(/\b(\d{1,6})\+/g, (_, d) => `${turkishIntToWords(Number(d))} artı`)
            .replace(/№\s*(\d{1,6})/g, (_, d) => `numara ${turkishIntToWords(Number(d))}`)
            .replace(/\b\d{1,12}\b/g, (d) => turkishIntToWords(Number(d)))
            .replace(/\s+&\s+/g, ' ve ');

        // Smooth Turkish apostrophe suffixes attached to expanded numbers ("24,600'ü" -> "yirmi dört bin altı yüzü", "1990'lardaki" -> "bin dokuz yüz doksanlardaki")
        out = out.replace(/(?<![A-Za-zÇĞIİÖŞÜçğıöşü])(sıfır|bir|iki|üç|dört|beş|altı|yedi|sekiz|dokuz|on|yirmi|otuz|kırk|elli|altmış|yetmiş|seksen|doksan|yüz|bin|milyon|milyar)['’]([a-zçğıöşü]{1,12})(?![A-Za-zÇĞIİÖŞÜçğıöşü])/gi, (_, numW, suf) => {
            return `${numW}${suf.toLowerCase()}`;
        });

        return out;
    }

    function preprocessSupertonicText(rawText, lang = 'tr', keepContinuation = false, alreadyNormalized = false) {
        let text = String(rawText || '')
            .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u00a0\u1680\u2000-\u200f\u2028-\u202f\u205f\u2066-\u2069\u3000♪♫♬]+/g, ' ');

        if (lang === 'tr' && !alreadyNormalized) {
            text = normalizeTurkishTtsText(text);
        }

        text = text.normalize('NFKD');
        text = text.replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F77F}\u{1F780}-\u{1F7FF}\u{1F800}-\u{1F8FF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}\u{1F1E6}-\u{1F1FF}]+/gu, '');

        text = text.replace(PREPROCESS_CHAR_RE, (ch) => PREPROCESS_CHAR_MAP[ch] || ch);

        text = text.replace(/[♥☆♡©®™\\₺]/g, '');
        text = text
            .replace(/@/g, ' ')
            .replace(/\s*[-]{2,}\s*/g, ' - ')
            .replace(/(?:\s+-\s+){2,}/g, ' - ')
            .replace(/ ,/g, ',')
            .replace(/ \./g, '.')
            .replace(/ !/g, '!')
            .replace(/ \?/g, '?')
            .replace(/ ;/g, ';')
            .replace(/ :/g, ':')
            .replace(/ '/g, "'");
        text = text.replace(/\s+/g, ' ').trim();

        if (!text) return '';
        if (!/[.!?;:,'"')\]}…。」』】〉》›»]$/.test(text)) {
            text += keepContinuation ? ',' : '.';
        }

        const safeLang = AVAILABLE_LANGS.has(lang) ? lang : 'tr';
        return `<${safeLang}>${text}</${safeLang}>`;
    }

    function encodeSupertonicInputs(rawText, indexer, lang = 'tr', keepContinuation = false, alreadyNormalized = false) {
        const processedText = preprocessSupertonicText(rawText, lang, keepContinuation, alreadyNormalized);
        if (!processedText) {
            return { ids: new BigInt64Array(0), mask: new Float32Array(0), length: 0, processedText: '', unsupportedChars: [] };
        }
        const len = processedText.length;
        const ids = new BigInt64Array(len);
        const mask = new Float32Array(len);
        const unsupportedChars = [];
        const spaceIdx = indexer && indexer[32] >= 0 ? BigInt(indexer[32]) : 0n;
        for (let i = 0; i < len; i += 1) {
            mask[i] = 1.0;
            const cp = processedText.charCodeAt(i);
            const idx = indexer[cp];
            if (idx === undefined || idx === null || idx === -1) {
                unsupportedChars.push(processedText[i]);
                ids[i] = spaceIdx;
            } else {
                ids[i] = BigInt(idx);
            }
        }
        return { ids, mask, length: len, processedText, unsupportedChars };
    }

    function pushLongClauseSplit(clause, maxLen, chunks) {
        let rest = clause;
        while (rest.length > maxLen) {
            let cut = rest.lastIndexOf(' ', maxLen);
            if (cut < Math.floor(maxLen * 0.4)) cut = maxLen;
            chunks.push(rest.slice(0, cut).trim());
            rest = rest.slice(cut).trim();
        }
        return rest;
    }

    function chunkSupertonicText(text, maxLen = MAX_CHUNK_CHARS) {
        const clean = String(text || '').replace(/\s+/g, ' ').trim();
        if (!clean) return [];
        if (clean.length <= maxLen) return [clean];

        const sentences = clean.split(/(?<=[.!?…])\s+/);
        const chunks = [];
        let current = '';

        for (const sent of sentences) {
            if (!sent) continue;
            if (sent.length > maxLen) {
                if (current) {
                    chunks.push(current.trim());
                    current = '';
                }
                const clauses = sent.split(/(?<=[,;:])\s+/);
                for (const cl of clauses) {
                    if (!cl) continue;
                    if (cl.length > maxLen) {
                        if (current) {
                            chunks.push(current.trim());
                            current = '';
                        }
                        current = pushLongClauseSplit(cl, maxLen, chunks);
                    } else if ((current ? current.length + 1 : 0) + cl.length <= maxLen) {
                        current += (current ? ' ' : '') + cl;
                    } else {
                        if (current) chunks.push(current.trim());
                        current = cl;
                    }
                }
            } else if ((current ? current.length + 1 : 0) + sent.length <= maxLen) {
                current += (current ? ' ' : '') + sent;
            } else {
                if (current) chunks.push(current.trim());
                current = sent;
            }
        }
        if (current) chunks.push(current.trim());
        return chunks;
    }

    function prepareSupertonicChunks(rawText, lang = 'tr', maxLen = MAX_CHUNK_CHARS) {
        let text = String(rawText || '');
        if (lang === 'tr') {
            text = normalizeTurkishTtsText(text);
        }
        return chunkSupertonicText(text, maxLen);
    }

    /**
     * Computes a safe Supertonic duration factor, optionally modulated by the speaker's
     * measured original tempoScale (~0.92 slower/calm to ~1.10 fast/energetic). Accounts
     * for ~0.65s of fixed internal lead/trail padding so short utterances stay intelligible
     * while strictly respecting targetWindowSec via compression + post-trim WSOLA.
     */
    function computeSupertonicDurationFactor(rawDurSec, targetWindowSec, pauseSec = 0, tempoScale = 1.0) {
        const safeTempo = Number.isFinite(tempoScale) && tempoScale > 0
            ? Math.min(1.12, Math.max(0.90, tempoScale))
            : 1.0;
        const preferredBase = Math.max(
            MIN_DURATION_FACTOR,
            Math.min(MAX_SLOW_DURATION_FACTOR, BASE_DURATION_FACTOR / safeTempo)
        );
        if (!Number.isFinite(rawDurSec) || rawDurSec <= 0) return preferredBase;
        if (!Number.isFinite(targetWindowSec) || targetWindowSec <= 0) return preferredBase;

        const minSafe = rawDurSec < 1.85 ? MIN_SHORT_DURATION_FACTOR : MIN_DURATION_FACTOR;
        const clampedPreferred = Math.max(minSafe, preferredBase);
        const estPaddingSec = Math.min(rawDurSec * 0.48, 0.65);
        const estSpeechAtPreferred = Math.max(0.25, rawDurSec * clampedPreferred - estPaddingSec);
        const usableTarget = Math.max(0.35, targetWindowSec - pauseSec - 0.04);

        if (estSpeechAtPreferred <= usableTarget) {
            return clampedPreferred;
        }
        // Only gently tighten flow factor, leaving excess trim-fit to pitch-preserving WSOLA
        const desiredWithPad = usableTarget + estPaddingSec;
        return Math.max(minSafe, Math.min(clampedPreferred, desiredWithPad / rawDurSec));
    }

    function sampleSupertonicLatent(durationSec, cfgs, seed = 1) {
        const sr = cfgs.ae.sample_rate;
        const chunkSize = cfgs.ae.base_chunk_size * cfgs.ttl.chunk_compress_factor;
        const wavLen = Math.max(chunkSize, Math.floor(durationSec * sr));
        const latentLen = Math.max(1, Math.floor((wavLen + chunkSize - 1) / chunkSize));
        const latentDim = cfgs.ttl.latent_dim * cfgs.ttl.chunk_compress_factor;
        const total = latentDim * latentLen;
        const latentBuffer = new Float32Array(total);
        const latentMask = new Float32Array(latentLen).fill(1.0);

        let s = (seed >>> 0) || 1;
        const rand = () => {
            s = (s + 0x6d2b79f5) | 0;
            let t = Math.imul(s ^ (s >>> 15), 1 | s);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };

        for (let i = 0; i < total; i += 2) {
            const u1 = Math.max(1e-7, rand());
            const u2 = rand();
            const mag = Math.sqrt(-2.0 * Math.log(u1));
            latentBuffer[i] = mag * Math.cos(2.0 * Math.PI * u2);
            if (i + 1 < total) {
                latentBuffer[i + 1] = mag * Math.sin(2.0 * Math.PI * u2);
            }
        }

        return { latentBuffer, latentMask, latentDim, latentLen };
    }

    function trimAndFadePcm(pcm, sampleRate) {
        if (!pcm || pcm.length === 0) return pcm;
        const threshold = 0.0026;
        let first = 0;
        while (first < pcm.length && Math.abs(pcm[first]) < threshold) first += 1;
        if (first >= pcm.length) return pcm;
        let last = pcm.length - 1;
        while (last > first && Math.abs(pcm[last]) < threshold) last -= 1;

        const leadPad = Math.round(sampleRate * 0.008);
        const trailPad = Math.round(sampleRate * 0.014);
        const start = Math.max(0, first - leadPad);
        const end = Math.min(pcm.length, last + 1 + trailPad);
        const out = pcm.slice(start, end);

        const fadeIn = Math.min(Math.round(sampleRate * 0.007), Math.floor(out.length / 4));
        for (let i = 0; i < fadeIn; i += 1) {
            out[i] *= 0.5 * (1 - Math.cos((Math.PI * i) / fadeIn));
        }
        const fadeOut = Math.min(Math.round(sampleRate * 0.012), Math.floor(out.length / 4));
        for (let i = 0; i < fadeOut; i += 1) {
            out[out.length - 1 - i] *= 0.5 * (1 - Math.cos((Math.PI * i) / fadeOut));
        }
        return out;
    }

    /**
     * Trims excessive mid-utterance pauses/silences from already-trimmed PCM down to ~55ms
     * using 12ms raised-cosine crossfades inside true low-energy silence gaps (>=110ms)
     * so natural Turkish unvoiced stop closures and soft consonants stay intact.
     */
    function compactInternalPauses(pcm, sampleRate, targetDurationSec) {
        if (!pcm || pcm.length === 0 || !Number.isFinite(sampleRate) || sampleRate <= 0) return pcm;
        if (!Number.isFinite(targetDurationSec) || targetDurationSec <= 0) return pcm;

        const excessSec = (pcm.length / sampleRate) - targetDurationSec;
        if (excessSec <= 0.015) return pcm;

        const frameSamples = Math.max(1, Math.round(sampleRate * 0.005));
        const marginSamples = Math.round(sampleRate * 0.035);
        const minRunFrames = 22; // >= 110ms true silence to avoid cutting stop-consonant closures
        const minKeepSamples = Math.round(sampleRate * 0.055);
        const xfadeSamples = Math.round(sampleRate * 0.012);

        if (pcm.length <= marginSamples * 2 + frameSamples * minRunFrames) return pcm;

        const regions = [];
        let runStartFrame = -1;
        let runFrames = 0;

        const silenceSumSqThr = 0.0038 * 0.0038 * frameSamples;
        for (let pos = marginSamples; pos + frameSamples <= pcm.length - marginSamples; pos += frameSamples) {
            let sumSq = 0;
            let peak = 0;
            for (let k = 0; k < frameSamples; k += 1) {
                const v = pcm[pos + k];
                const a = v < 0 ? -v : v;
                if (a > peak) peak = a;
                sumSq += v * v;
            }
            if (sumSq < silenceSumSqThr && peak < 0.011) {
                if (runStartFrame < 0) runStartFrame = pos;
                runFrames += 1;
            } else {
                if (runFrames >= minRunFrames) {
                    const runEnd = pos;
                    const runLen = runEnd - runStartFrame;
                    const maxCut = runLen - minKeepSamples;
                    if (maxCut >= xfadeSamples * 2 && minKeepSamples >= xfadeSamples) {
                        regions.push({ start: runStartFrame, end: runEnd, len: runLen, maxCut });
                    }
                }
                runStartFrame = -1;
                runFrames = 0;
            }
        }
        if (runFrames >= minRunFrames && runStartFrame >= 0) {
            const runEnd = runStartFrame + runFrames * frameSamples;
            const runLen = runEnd - runStartFrame;
            const maxCut = runLen - minKeepSamples;
            if (maxCut >= xfadeSamples * 2 && minKeepSamples >= xfadeSamples) {
                regions.push({ start: runStartFrame, end: runEnd, len: runLen, maxCut });
            }
        }

        if (regions.length === 0) return pcm;

        const totalCuttable = regions.reduce((s, r) => s + r.maxCut, 0);
        if (totalCuttable < xfadeSamples * 2) return pcm;

        const excessSamples = Math.round(excessSec * sampleRate);
        const ratio = Math.min(1, excessSamples / totalCuttable);

        let actualRemoved = 0;
        const plan = [];
        for (const r of regions) {
            const cut = Math.round(r.maxCut * ratio);
            if (cut < xfadeSamples * 2) continue;
            const keepTotal = Math.max(minKeepSamples, r.len - cut);
            if (keepTotal + xfadeSamples > r.len) continue;
            const cutActual = r.len - keepTotal;
            plan.push({ start: r.start, end: r.end, keepTotal });
            actualRemoved += cutActual;
        }

        if (plan.length === 0 || actualRemoved <= 0) return pcm;

        const out = new Float32Array(pcm.length - actualRemoved);
        let srcCursor = 0;
        let dstCursor = 0;

        for (const seg of plan) {
            const halfLeft = Math.floor((seg.keepTotal + xfadeSamples) / 2);
            const halfRight = seg.keepTotal + xfadeSamples - halfLeft;
            const preEnd = seg.start + halfLeft - xfadeSamples;

            if (preEnd > srcCursor) {
                const copyLen = preEnd - srcCursor;
                out.set(pcm.subarray(srcCursor, preEnd), dstCursor);
                dstCursor += copyLen;
            }

            const fadeLeftStart = seg.start + halfLeft - xfadeSamples;
            const fadeRightStart = seg.end - halfRight;
            for (let k = 0; k < xfadeSamples; k += 1) {
                const w = 0.5 * (1 - Math.cos((Math.PI * k) / xfadeSamples));
                out[dstCursor + k] = pcm[fadeLeftStart + k] * (1 - w) + pcm[fadeRightStart + k] * w;
            }
            dstCursor += xfadeSamples;
            srcCursor = fadeRightStart + xfadeSamples;
        }

        if (srcCursor < pcm.length) {
            out.set(pcm.subarray(srcCursor), dstCursor);
            dstCursor += pcm.length - srcCursor;
        }

        return dstCursor === out.length ? out : out.slice(0, dstCursor);
    }

    const PREPROCESS_CHAR_MAP = {
        '–': '-',
        '‑': '-',
        '—': '-',
        '_': ' ',
        '\u201C': '"',
        '\u201D': '"',
        '\u2018': "'",
        '\u2019': "'",
        '«': '"',
        '»': '"',
        '„': '"',
        '′': "'",
        '″': '"',
        '´': "'",
        '`': "'",
        '[': ' ',
        ']': ' ',
        '|': ' ',
        '/': ' ',
        '#': ' ',
        '•': ', ',
        '·': ' ',
        '→': ' ',
        '←': ' '
    };
    const PREPROCESS_CHAR_RE = /[–‑—_\u201C\u201D\u2018\u2019«»„′″´`[\]|/#•·→←]/g;
    const WSOLA_FADE_CACHE = new Map();

    function getWsolaFadeTables(ovLen) {
        let tables = WSOLA_FADE_CACHE.get(ovLen);
        if (!tables) {
            const fadeIn = new Float32Array(ovLen);
            const fadeOut = new Float32Array(ovLen);
            const denom = Math.max(1, ovLen - 1);
            for (let i = 0; i < ovLen; i += 1) {
                const w = 0.5 * (1 - Math.cos((Math.PI * i) / denom));
                fadeIn[i] = w;
                fadeOut[i] = 1 - w;
            }
            tables = { fadeIn, fadeOut };
            WSOLA_FADE_CACHE.set(ovLen, tables);
        }
        return tables;
    }

    function runWsolaPass(pcm, sampleRate, passSpeed, allowSubarray = false) {
        if (!pcm || pcm.length === 0 || !Number.isFinite(passSpeed) || (passSpeed >= 0.985 && passSpeed <= 1.015)) {
            return pcm;
        }
        const winLen = Math.round(sampleRate * 0.044);     // 44ms window spans multiple pitch periods cleanly
        const ovLen = Math.round(sampleRate * 0.016);      // 16ms raised-cosine overlap prevents splice roughness
        const synHop = winLen - ovLen;                     // 28ms synthesis hop
        const searchHalf = Math.round(sampleRate * 0.014); // +/- 14ms search covers pitch down to ~71 Hz

        if (pcm.length <= winLen * 2) return pcm;

        const outLen = Math.max(winLen, Math.round(pcm.length / passSpeed));
        const out = new Float32Array(outLen + winLen);
        const { fadeIn, fadeOut } = getWsolaFadeTables(ovLen);

        out.set(pcm.subarray(0, winLen), 0);
        let outPos = synHop;
        let inPosFloat = synHop * passSpeed;
        const invSearchHalf = searchHalf > 0 ? (1 / searchHalf) : 0;

        while (outPos + winLen < out.length && Math.round(inPosFloat) + winLen < pcm.length) {
            const nominal = Math.round(inPosFloat);
            const lo = Math.max(0, nominal - searchHalf);
            const hi = Math.min(pcm.length - winLen, nominal + searchHalf);

            // Precompute normA once per synthesis hop (constant across all ~41 candidates)
            let normA = 1e-9;
            for (let k = 0; k < ovLen; k += 2) {
                const a = out[outPos + k];
                normA += a * a;
            }
            const invSqrtNormA = 1 / Math.sqrt(normA);

            let bestOffset = Math.max(lo, Math.min(hi, nominal));
            let bestWeightedScore = -2;
            // Soft quadratic preference toward `nominal` breaks trivial-identity stick-slip
            // smoothly across pitch periods without ever banning phase-locked `naturalNext`.
            for (let cand = lo; cand <= hi; cand += 4) {
                let dot = 0;
                let normB = 1e-9;
                for (let k = 0; k < ovLen; k += 2) {
                    const b = pcm[cand + k];
                    dot += out[outPos + k] * b;
                    normB += b * b;
                }
                const dNorm = (cand - nominal) * invSearchHalf;
                const weighted = (dot * invSqrtNormA) / Math.sqrt(normB) - 0.06 * dNorm * dNorm;
                if (weighted > bestWeightedScore) {
                    bestWeightedScore = weighted;
                    bestOffset = cand;
                }
            }
            // 1-sample fine phase refinement around bestOffset avoids 4-sample harmonic smear
            const fineLo = Math.max(lo, bestOffset - 3);
            const fineHi = Math.min(hi, bestOffset + 3);
            for (let cand = fineLo; cand <= fineHi; cand += 1) {
                if (cand === bestOffset) continue;
                let dot = 0;
                let normB = 1e-9;
                for (let k = 0; k < ovLen; k += 2) {
                    const b = pcm[cand + k];
                    dot += out[outPos + k] * b;
                    normB += b * b;
                }
                const dNorm = (cand - nominal) * invSearchHalf;
                const weighted = (dot * invSqrtNormA) / Math.sqrt(normB) - 0.06 * dNorm * dNorm;
                if (weighted > bestWeightedScore) {
                    bestWeightedScore = weighted;
                    bestOffset = cand;
                }
            }

            for (let k = 0; k < ovLen; k += 1) {
                out[outPos + k] = out[outPos + k] * fadeOut[k] + pcm[bestOffset + k] * fadeIn[k];
            }
            out.set(pcm.subarray(bestOffset + ovLen, bestOffset + winLen), outPos + ovLen);

            outPos += synHop;
            inPosFloat += synHop * passSpeed;
        }

        const actualLen = Math.min(out.length, outPos + ovLen);
        const result = allowSubarray ? out.subarray(0, actualLen) : out.slice(0, actualLen);
        const tailFade = Math.min(ovLen, Math.floor(result.length / 4));
        for (let i = 0; i < tailFade; i += 1) {
            result[result.length - 1 - i] *= 0.5 * (1 - Math.cos((Math.PI * i) / tailFade));
        }
        return result;
    }

    /**
     * Pure-JS Waveform Similarity Overlap-Add (WSOLA) time-scale modifier (0.75x..1.95x).
     * Gently stretches (<0.985x) or compresses (>1.015x) speech while keeping pitch natural.
     */
    function timeScalePcmWsola(pcm, sampleRate, speed) {
        if (!pcm || pcm.length === 0 || !Number.isFinite(speed) || (speed >= 0.985 && speed <= 1.015)) {
            return pcm;
        }
        const safeSpeed = Math.max(0.75, Math.min(MAX_WSOLA_SPEED, speed));
        if (safeSpeed <= SINGLE_PASS_WSOLA_MAX) {
            return runWsolaPass(pcm, sampleRate, safeSpeed, false);
        }
        const passSpeed = Math.sqrt(safeSpeed);
        const mid = runWsolaPass(pcm, sampleRate, passSpeed, true);
        return runWsolaPass(mid, sampleRate, passSpeed, false);
    }

    const api = {
        BASE_DURATION_FACTOR,
        MIN_DURATION_FACTOR,
        MIN_SHORT_DURATION_FACTOR,
        MAX_WSOLA_SPEED,
        SINGLE_PASS_WSOLA_MAX,
        turkishIntToWords,
        turkishOrdinalToWords,
        expandTurkishNumbers,
        lowercaseTurkishAllCapsForTts,
        smoothTurkishApostrophesForTts,
        normalizeTurkishTtsText,
        preprocessSupertonicText,
        encodeSupertonicInputs,
        chunkSupertonicText,
        prepareSupertonicChunks,
        computeSupertonicDurationFactor,
        sampleSupertonicLatent,
        trimAndFadePcm,
        compactInternalPauses,
        timeScalePcmWsola
    };

    root.FixYtSubSupertonicFrontend = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
