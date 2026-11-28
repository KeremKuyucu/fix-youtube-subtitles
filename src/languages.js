(function (root) {
    'use strict';

    /**
     * Popular global languages supported for YouTube timedtext auto-translation
     * paired with linguistic rules tuned for readable sentence segmentation.
     */
    const POPULAR_LANGUAGES = [
        { code: 'tr', short: 'TR', name: 'Türkçe', englishName: 'Turkish', dir: 'ltr' },
        { code: 'en', short: 'EN', name: 'English', englishName: 'English', dir: 'ltr' },
        { code: 'es', short: 'ES', name: 'Español', englishName: 'Spanish', dir: 'ltr' },
        { code: 'de', short: 'DE', name: 'Deutsch', englishName: 'German', dir: 'ltr' },
        { code: 'fr', short: 'FR', name: 'Français', englishName: 'French', dir: 'ltr' },
        { code: 'pt', short: 'PT', name: 'Português', englishName: 'Portuguese', dir: 'ltr' },
        { code: 'it', short: 'IT', name: 'Italiano', englishName: 'Italian', dir: 'ltr' },
        { code: 'nl', short: 'NL', name: 'Nederlands', englishName: 'Dutch', dir: 'ltr' },
        { code: 'ru', short: 'RU', name: 'Русский', englishName: 'Russian', dir: 'ltr' },
        { code: 'ar', short: 'AR', name: 'العربية', englishName: 'Arabic', dir: 'rtl' },
        { code: 'ja', short: 'JA', name: '日本語', englishName: 'Japanese', dir: 'ltr' },
        { code: 'ko', short: 'KO', name: '한국어', englishName: 'Korean', dir: 'ltr' },
        { code: 'zh-Hans', short: 'ZH', name: '简体中文', englishName: 'Chinese', dir: 'ltr' },
        { code: 'hi', short: 'HI', name: 'हिन्दी', englishName: 'Hindi', dir: 'ltr' },
        { code: 'pl', short: 'PL', name: 'Polski', englishName: 'Polish', dir: 'ltr' },
        { code: 'uk', short: 'UK', name: 'Українська', englishName: 'Ukrainian', dir: 'ltr' },
        { code: 'sv', short: 'SV', name: 'Svenska', englishName: 'Swedish', dir: 'ltr' },
        { code: 'id', short: 'ID', name: 'Indonesia', englishName: 'Indonesian', dir: 'ltr' }
    ];

    const DEFAULT_LATIN_PROFILE = {
        wordMode: 'space',
        maxLineChars: 54,
        maxCueChars: 108,
        targetCueChars: 72,
        cjkCharsPerToken: 1,
        breakBefore: [],
        noBreakBefore: [],
        noBreakAfter: [],
        abbreviations: ['Dr', 'Prof', 'Mr', 'Mrs', 'Ms', 'Jr', 'Sr', 'St', 'vs', 'etc'],
        dir: 'ltr'
    };

    const LANGUAGE_RULES = {
        tr: {
            wordMode: 'space',
            maxLineChars: 58,
            maxCueChars: 112,
            targetCueChars: 76,
            breakBefore: [
                'ama', 'fakat', 'ancak', 'lakin', 'oysa', 'çünkü', 'yoksa', 'yalnız',
                'veya', 'yahut', 've', 'hem', 'hatta', 'üstelik', 'ayrıca', 'yani'
            ],
            noBreakBefore: [
                'da', 'de', 'ki', 'mi', 'mı', 'mu', 'mü',
                'ise', 'gibi', 'kadar', 'için', 'göre', 'rağmen', 'dolayı', 'üzere'
            ],
            noBreakAfter: [
                'bir', 'bu', 'şu', 'o', 'her', 'bazı', 'hiç', 'çok', 'en', 'daha', 'pek', 'tüm', 'bütün'
            ],
            abbreviations: ['Dr', 'Prof', 'Doç', 'Yrd', 'Av', 'Alb', 'Gn', 'Org', 'vs', 'vb', 'örn', 'bkz', 'sf', 'yy', 'M.Ö', 'M.S']
        },
        en: {
            wordMode: 'space',
            maxLineChars: 54,
            maxCueChars: 104,
            targetCueChars: 70,
            breakBefore: [
                'and', 'but', 'or', 'so', 'because', 'although', 'though', 'while', 'since',
                'unless', 'however', 'yet', 'then', 'when', 'where', 'if', 'until'
            ],
            noBreakBefore: [
                'to', 'of', 'in', 'on', 'at', 'for', 'with', 'by', 'from', 'as', 'into', 'than'
            ],
            noBreakAfter: [
                'a', 'an', 'the', 'my', 'your', 'his', 'her', 'their', 'our', 'its',
                'this', 'that', 'these', 'those', 'some', 'any', 'no', 'every', 'very', 'quite'
            ],
            abbreviations: ['Dr', 'Prof', 'Mr', 'Mrs', 'Ms', 'Jr', 'Sr', 'St', 'vs', 'etc', 'e.g', 'i.e']
        },
        es: {
            wordMode: 'space',
            maxLineChars: 54,
            maxCueChars: 106,
            targetCueChars: 72,
            breakBefore: ['pero', 'y', 'o', 'porque', 'aunque', 'sino', 'además', 'entonces', 'cuando', 'mientras'],
            noBreakBefore: ['de', 'del', 'en', 'a', 'al', 'por', 'para', 'con', 'sin', 'sobre', 'entre'],
            noBreakAfter: ['el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'mi', 'tu', 'su', 'este', 'esta', 'muy'],
            abbreviations: ['Sr', 'Sra', 'Srta', 'Dr', 'Dra', 'Prof', 'Ud', 'Uds', 'etc', 'p.ej']
        },
        de: {
            wordMode: 'space',
            maxLineChars: 56,
            maxCueChars: 110,
            targetCueChars: 74,
            breakBefore: ['aber', 'und', 'oder', 'denn', 'weil', 'dass', 'obwohl', 'während', 'sondern', 'jedoch', 'deshalb', 'wenn'],
            noBreakBefore: ['zu', 'zum', 'zur', 'in', 'im', 'an', 'am', 'auf', 'für', 'mit', 'von', 'vom', 'aus', 'bei', 'nach', 'über', 'unter'],
            noBreakAfter: ['der', 'die', 'das', 'den', 'dem', 'des', 'ein', 'eine', 'einen', 'einem', 'einer', 'kein', 'keine', 'mein', 'dein', 'sein', 'ihr', 'sehr'],
            abbreviations: ['Dr', 'Prof', 'Hr', 'Fr', 'Nr', 'usw', 'bzw', 'ca', 'z.B', 'u.a', 'd.h']
        },
        fr: {
            wordMode: 'space',
            maxLineChars: 54,
            maxCueChars: 106,
            targetCueChars: 72,
            breakBefore: ['mais', 'et', 'ou', 'donc', 'car', 'parce', 'puisque', 'quand', 'cependant', 'alors', 'lorsque'],
            noBreakBefore: ['de', 'du', 'des', 'à', 'au', 'aux', 'en', 'dans', 'pour', 'par', 'avec', 'sans', 'sur'],
            noBreakAfter: ['le', 'la', 'les', 'un', 'une', 'des', 'ce', 'cet', 'cette', 'ces', 'mon', 'ton', 'son', 'très'],
            abbreviations: ['M', 'Mme', 'Mlle', 'Dr', 'Prof', 'etc', 'av', 'ex']
        },
        pt: {
            wordMode: 'space',
            maxLineChars: 54,
            maxCueChars: 106,
            targetCueChars: 72,
            breakBefore: ['mas', 'e', 'ou', 'porque', 'embora', 'porém', 'contudo', 'então', 'quando', 'enquanto'],
            noBreakBefore: ['de', 'do', 'da', 'dos', 'das', 'em', 'no', 'na', 'por', 'para', 'com', 'sem', 'entre'],
            noBreakAfter: ['o', 'a', 'os', 'as', 'um', 'uma', 'uns', 'umas', 'meu', 'seu', 'este', 'esta', 'muito'],
            abbreviations: ['Sr', 'Sra', 'Dr', 'Dra', 'Prof', 'etc', 'ex', 'pág']
        },
        it: {
            wordMode: 'space',
            maxLineChars: 54,
            maxCueChars: 106,
            targetCueChars: 72,
            breakBefore: ['ma', 'e', 'o', 'perché', 'però', 'quindi', 'mentre', 'quando', 'anche', 'sebbene'],
            noBreakBefore: ['di', 'a', 'da', 'in', 'con', 'su', 'per', 'tra', 'fra', 'del', 'della'],
            noBreakAfter: ['il', 'lo', 'la', 'i', 'gli', 'le', 'un', 'uno', 'una', 'questo', 'questa', 'molto'],
            abbreviations: ['Sig', 'Sig.ra', 'Dott', 'Prof', 'ecc', 'es', 'pag']
        },
        nl: {
            wordMode: 'space',
            maxLineChars: 54,
            maxCueChars: 106,
            targetCueChars: 72,
            breakBefore: ['maar', 'en', 'of', 'omdat', 'want', 'hoewel', 'terwijl', 'dus', 'toen', 'echter', 'als'],
            noBreakBefore: ['te', 'in', 'op', 'aan', 'voor', 'met', 'van', 'uit', 'bij', 'naar', 'over'],
            noBreakAfter: ['de', 'het', 'een', 'dit', 'dat', 'deze', 'die', 'mijn', 'jouw', 'zijn', 'heel', 'erg'],
            abbreviations: ['Dhr', 'Mevr', 'Dr', 'Prof', 'enz', 'bijv', 'o.a']
        },
        ru: {
            wordMode: 'space',
            maxLineChars: 52,
            maxCueChars: 102,
            targetCueChars: 68,
            breakBefore: ['но', 'и', 'или', 'потому', 'однако', 'хотя', 'поэтому', 'когда', 'если', 'чтобы', 'зато'],
            noBreakBefore: ['в', 'во', 'на', 'к', 'ко', 'по', 'с', 'со', 'от', 'до', 'за', 'для', 'без', 'же', 'ли', 'бы'],
            noBreakAfter: ['мой', 'твой', 'его', 'её', 'наш', 'ваш', 'этот', 'эта', 'это', 'очень', 'все', 'каждый'],
            abbreviations: ['г', 'др', 'пр', 'т.е', 'т.к', 'т.д', 'т.п', 'см', 'стр']
        },
        ar: {
            wordMode: 'space',
            maxLineChars: 50,
            maxCueChars: 98,
            targetCueChars: 66,
            dir: 'rtl',
            breakBefore: ['لكن', 'و', 'أو', 'لأن', 'بينما', 'عندما', 'إذن', 'بل', 'ثم', 'حتى'],
            noBreakBefore: ['في', 'من', 'إلى', 'على', 'عن', 'مع', 'بين', 'منذ'],
            noBreakAfter: ['هذا', 'هذه', 'ذلك', 'تلك', 'كل', 'بعض', 'جدا', 'أكثر'],
            abbreviations: ['د', 'أ', 'م', 'ص', 'إلخ']
        },
        ja: {
            wordMode: 'cjk',
            maxLineChars: 20,
            maxCueChars: 40,
            targetCueChars: 26,
            breakBefore: ['しかし', 'でも', 'だから', 'そして', 'それに', 'なぜなら', 'けれど', 'ただ'],
            noBreakBefore: ['は', 'が', 'を', 'に', 'へ', 'で', 'と', 'から', 'まで', 'より', 'も', 'の', 'ね', 'よ', 'か', 'だ', 'です', 'ます', 'た', 'て'],
            noBreakAfter: ['この', 'その', 'あの', 'どの', 'とても', 'すごく', 'お', 'ご'],
            abbreviations: []
        },
        ko: {
            wordMode: 'space',
            maxLineChars: 28,
            maxCueChars: 54,
            targetCueChars: 36,
            breakBefore: ['하지만', '그러나', '그래서', '그리고', '왜냐하면', '또는', '게다가', '그런데'],
            noBreakBefore: ['은', '는', '이', '가', '을', '를', '에', '에서', '으로', '와', '과', '도', '만', '부터', '까지'],
            noBreakAfter: ['이', '그', '저', '한', '어떤', '모든', '매우', '아주', '정말'],
            abbreviations: []
        },
        'zh-Hans': {
            wordMode: 'cjk',
            maxLineChars: 20,
            maxCueChars: 40,
            targetCueChars: 26,
            breakBefore: ['但是', '可是', '因为', '所以', '而且', '然后', '或者', '虽然', '如果'],
            noBreakBefore: ['的', '了', '吗', '呢', '吧', '啊', '着', '过', '得', '地', '和', '与', '跟'],
            noBreakAfter: ['这', '那', '这个', '那个', '很', '非常', '最', '更', '每', '所有'],
            abbreviations: []
        },
        hi: {
            wordMode: 'space',
            maxLineChars: 52,
            maxCueChars: 102,
            targetCueChars: 68,
            breakBefore: ['लेकिन', 'मगर', 'और', 'या', 'क्योंकि', 'इसलिए', 'जबकि', 'हालांकि', 'फिर'],
            noBreakBefore: ['का', 'के', 'की', 'में', 'से', 'को', 'पर', 'ने', 'ही', 'भी', 'तक'],
            noBreakAfter: ['यह', 'वह', 'ये', 'वे', 'इस', 'उस', 'एक', 'बहुत', 'हर', 'सभी'],
            abbreviations: ['डॉ', 'प्रो', 'श्री', 'इत्यादि']
        },
        pl: {
            wordMode: 'space',
            maxLineChars: 54,
            maxCueChars: 106,
            targetCueChars: 72,
            breakBefore: ['ale', 'i', 'lub', 'bo', 'ponieważ', 'jednak', 'chociaż', 'więc', 'kiedy', 'gdy'],
            noBreakBefore: ['w', 'we', 'na', 'do', 'z', 'ze', 'od', 'po', 'za', 'dla', 'bez', 'się', 'czy'],
            noBreakAfter: ['ten', 'ta', 'to', 'mój', 'twój', 'jego', 'jej', 'nasz', 'bardzo', 'każdy'],
            abbreviations: ['np', 'itd', 'itp', 'tzn', 'dr', 'prof', 'ul']
        },
        uk: {
            wordMode: 'space',
            maxLineChars: 52,
            maxCueChars: 102,
            targetCueChars: 68,
            breakBefore: ['але', 'і', 'та', 'або', 'тому', 'однак', 'хоча', 'коли', 'якщо', 'бо'],
            noBreakBefore: ['в', 'у', 'на', 'до', 'з', 'із', 'від', 'по', 'за', 'для', 'без', 'чи', 'ж', 'би'],
            noBreakAfter: ['мій', 'твій', 'його', 'її', 'наш', 'цей', 'ця', 'це', 'дуже', 'кожен'],
            abbreviations: ['м', 'р', 'ст', 'та ін', 'тобто', 'напр', 'див']
        },
        sv: {
            wordMode: 'space',
            maxLineChars: 54,
            maxCueChars: 106,
            targetCueChars: 72,
            breakBefore: ['men', 'och', 'eller', 'för', 'eftersom', 'dock', 'fastän', 'när', 'medan', 'så'],
            noBreakBefore: ['i', 'på', 'av', 'för', 'med', 'till', 'från', 'om', 'hos', 'vid'],
            noBreakAfter: ['en', 'ett', 'den', 'det', 'de', 'min', 'din', 'sin', 'mycket', 'varje'],
            abbreviations: ['t.ex', 'osv', 'bl.a', 'dvs', 'ca', 'dr', 'prof']
        },
        id: {
            wordMode: 'space',
            maxLineChars: 54,
            maxCueChars: 106,
            targetCueChars: 72,
            breakBefore: ['tetapi', 'tapi', 'dan', 'atau', 'karena', 'namun', 'meskipun', 'ketika', 'sedangkan', 'jadi'],
            noBreakBefore: ['di', 'ke', 'dari', 'untuk', 'dengan', 'pada', 'oleh', 'dalam', 'yang'],
            noBreakAfter: ['ini', 'itu', 'sebuah', 'para', 'sangat', 'lebih', 'paling', 'setiap'],
            abbreviations: ['dll', 'dsb', 'dkk', 'yth', 'dr', 'prof']
        }
    };

    const UI_STRINGS = {
        tr: {
            brandTitle: 'Fix YouTube Subtitles',
            readyChip: 'Hazır',
            activeChip: 'Aktif',
            nativeLangTitle: 'ALTYAZI DİLİ',
            nativeLangHint: 'Seçtiğiniz dildeki YouTube altyazısı cümle yapısına göre düzenlenir.',
            styleTitle: 'ALTYAZI STİLİ',
            modeKaraoke: 'KARAOKE',
            modePlain: 'NORMAL',
            sizeTitle: 'YAZI BOYUTU',
            resetTitle: '24px varsayılana sıfırla',
            btnGenerate: 'Altyazıyı Getir',
            btnExportSrt: 'SRT',
            btnApplyTab: 'Aktif Videoya Uygula',
            statusFetching: 'YouTube altyazısı düzenleniyor...',
            statusLoaded: '{lang} altyazı hazır',
            statusNoButton: 'Oynatıcıda YouTube altyazı butonu bulunamadı.',
            statusNoCaptions: 'Bu videoda YouTube altyazısı kullanılamıyor.',
            statusNoNetwork: 'Altyazı isteği yakalanamadı. CC açıp tekrar deneyin.',
            statusEmpty: 'Bu dil için boş yanıt döndü.',
            statusOpenYt: 'Kullanmak için bir YouTube videosu açın',
            tipMain: 'Fix YouTube Subtitles — Başlat / Gizle',
            tipMenu: 'Altyazı Ayarları'
        },
        en: {
            brandTitle: 'Fix YouTube Subtitles',
            readyChip: 'Ready',
            activeChip: 'Active',
            nativeLangTitle: 'SUBTITLE LANGUAGE',
            nativeLangHint: 'Rebuilds YouTube captions using phrasing rules tailored to your language.',
            styleTitle: 'CAPTION STYLE',
            modeKaraoke: 'KARAOKE',
            modePlain: 'NORMAL',
            sizeTitle: 'FONT SIZE',
            resetTitle: 'Reset to 24px default',
            btnGenerate: 'Fix Subtitles',
            btnExportSrt: 'SRT',
            btnApplyTab: 'Apply to Active Video',
            statusFetching: 'Restructuring YouTube captions...',
            statusLoaded: '{lang} captions ready',
            statusNoButton: 'YouTube captions button was not found on player.',
            statusNoCaptions: 'YouTube subtitles are unavailable for this video.',
            statusNoNetwork: 'Timedtext request not captured. Toggle CC once and try again.',
            statusEmpty: 'Empty response from YouTube for this language.',
            statusOpenYt: 'Open any YouTube video to activate',
            tipMain: 'Fix YouTube Subtitles — Start / Toggle',
            tipMenu: 'Subtitle Settings'
        },
        es: {
            brandTitle: 'Fix YouTube Subtitles',
            readyChip: 'Listo',
            activeChip: 'Activo',
            nativeLangTitle: 'IDIOMA DE SUBTÍTULOS',
            nativeLangHint: 'Reorganiza los subtítulos de YouTube según la estructura de tu idioma.',
            styleTitle: 'ESTILO',
            modeKaraoke: 'KARAOKE',
            modePlain: 'NORMAL',
            sizeTitle: 'TAMAÑO',
            resetTitle: 'Restablecer a 24px',
            btnGenerate: 'Corregir Subtítulos',
            btnExportSrt: 'SRT',
            btnApplyTab: 'Aplicar al video',
            statusFetching: 'Ajustando subtítulos de YouTube...',
            statusLoaded: 'Subtítulos {lang} listos',
            statusNoButton: 'No se encontró el botón de subtítulos.',
            statusNoCaptions: 'Subtítulos no disponibles en este video.',
            statusNoNetwork: 'No se capturó la solicitud. Activa CC e inténtalo de nuevo.',
            statusEmpty: 'Respuesta vacía de YouTube.',
            statusOpenYt: 'Abre un video de YouTube para activar',
            tipMain: 'Fix YouTube Subtitles — Iniciar / Ocultar',
            tipMenu: 'Ajustes de subtítulos'
        },
        de: {
            brandTitle: 'Fix YouTube Subtitles',
            readyChip: 'Bereit',
            activeChip: 'Aktiv',
            nativeLangTitle: 'UNTERTITELSPRACHE',
            nativeLangHint: 'Strukturiert YouTube-Untertitel passend zu Ihrer Sprache neu.',
            styleTitle: 'STIL',
            modeKaraoke: 'KARAOKE',
            modePlain: 'NORMAL',
            sizeTitle: 'SCHRIFTGRÖSSE',
            resetTitle: 'Auf 24px zurücksetzen',
            btnGenerate: 'Untertitel laden',
            btnExportSrt: 'SRT',
            btnApplyTab: 'Auf Video anwenden',
            statusFetching: 'YouTube-Untertitel werden angepasst...',
            statusLoaded: '{lang}-Untertitel bereit',
            statusNoButton: 'YouTube-Untertitel-Button nicht gefunden.',
            statusNoCaptions: 'Für dieses Video sind keine Untertitel verfügbar.',
            statusNoNetwork: 'Anfrage nicht erfasst. CC kurz ein-/ausschalten.',
            statusEmpty: 'Leere Antwort von YouTube.',
            statusOpenYt: 'YouTube-Video öffnen zum Aktivieren',
            tipMain: 'Fix YouTube Subtitles — Start / Ausblenden',
            tipMenu: 'Untertitel-Einstellungen'
        },
        fr: {
            brandTitle: 'Fix YouTube Subtitles',
            readyChip: 'Prêt',
            activeChip: 'Actif',
            nativeLangTitle: 'LANGUE DES SOUS-TITRES',
            nativeLangHint: 'Restructure les sous-titres YouTube selon les règles de votre langue.',
            styleTitle: 'STYLE',
            modeKaraoke: 'KARAOKE',
            modePlain: 'NORMAL',
            sizeTitle: 'TAILLE',
            resetTitle: 'Réinitialiser à 24px',
            btnGenerate: 'Corriger les sous-titres',
            btnExportSrt: 'SRT',
            btnApplyTab: 'Appliquer à la vidéo',
            statusFetching: 'Traitement des sous-titres YouTube...',
            statusLoaded: 'Sous-titres {lang} prêts',
            statusNoButton: 'Bouton de sous-titres YouTube introuvable.',
            statusNoCaptions: 'Aucun sous-titre disponible pour cette vidéo.',
            statusNoNetwork: 'Requête non capturée. Activez CC puis réessayez.',
            statusEmpty: 'Réponse vide de YouTube.',
            statusOpenYt: 'Ouvrez une vidéo YouTube pour activer',
            tipMain: 'Fix YouTube Subtitles — Démarrer / Masquer',
            tipMenu: 'Paramètres des sous-titres'
        },
        pt: {
            brandTitle: 'Fix YouTube Subtitles',
            readyChip: 'Pronto',
            activeChip: 'Ativo',
            nativeLangTitle: 'IDIOMA DA LEGENDA',
            nativeLangHint: 'Reorganiza as legendas do YouTube conforme a estrutura do seu idioma.',
            styleTitle: 'ESTILO',
            modeKaraoke: 'KARAOKE',
            modePlain: 'NORMAL',
            sizeTitle: 'TAMANHO',
            resetTitle: 'Redefinir para 24px',
            btnGenerate: 'Corrigir Legendas',
            btnExportSrt: 'SRT',
            btnApplyTab: 'Aplicar ao Vídeo',
            statusFetching: 'Ajustando legendas do YouTube...',
            statusLoaded: 'Legendas {lang} prontas',
            statusNoButton: 'Botão de legendas do YouTube não encontrado.',
            statusNoCaptions: 'Legendas indisponíveis neste vídeo.',
            statusNoNetwork: 'Requisição não capturada. Ative CC e tente novamente.',
            statusEmpty: 'Resposta vazia do YouTube.',
            statusOpenYt: 'Abra um vídeo do YouTube para ativar',
            tipMain: 'Fix YouTube Subtitles — Iniciar / Ocultar',
            tipMenu: 'Configurações de Legenda'
        },
        it: {
            brandTitle: 'Fix YouTube Subtitles',
            readyChip: 'Pronto',
            activeChip: 'Attivo',
            nativeLangTitle: 'LINGUA SOTTOTITOLI',
            nativeLangHint: 'Ristruttura i sottotitoli YouTube secondo le regole della tua lingua.',
            styleTitle: 'STILE',
            modeKaraoke: 'KARAOKE',
            modePlain: 'NORMAL',
            sizeTitle: 'DIMENSIONE',
            resetTitle: 'Ripristina a 24px',
            btnGenerate: 'Sistema Sottotitoli',
            btnExportSrt: 'SRT',
            btnApplyTab: 'Applica al video',
            statusFetching: 'Elaborazione sottotitoli YouTube...',
            statusLoaded: 'Sottotitoli {lang} pronti',
            statusNoButton: 'Pulsante sottotitoli YouTube non trovato.',
            statusNoCaptions: 'Sottotitoli non disponibili per questo video.',
            statusNoNetwork: 'Richiesta non acquisita. Attiva CC e riprova.',
            statusEmpty: 'Risposta vuota da YouTube.',
            statusOpenYt: 'Apri un video YouTube per attivare',
            tipMain: 'Fix YouTube Subtitles — Avvia / Nascondi',
            tipMenu: 'Impostazioni sottotitoli'
        },
        nl: {
            brandTitle: 'Fix YouTube Subtitles',
            readyChip: 'Gereed',
            activeChip: 'Actief',
            nativeLangTitle: 'ONDERTITELTAAL',
            nativeLangHint: 'Herstructureert YouTube-ondertitels op basis van jouw taalregels.',
            styleTitle: 'STIJL',
            modeKaraoke: 'KARAOKE',
            modePlain: 'NORMAL',
            sizeTitle: 'GROOTTE',
            resetTitle: 'Herstel naar 24px',
            btnGenerate: 'Ondertitels laden',
            btnExportSrt: 'SRT',
            btnApplyTab: 'Toepassen op video',
            statusFetching: 'YouTube-ondertitels aanpassen...',
            statusLoaded: '{lang}-ondertitels gereed',
            statusNoButton: 'YouTube CC-knop niet gevonden.',
            statusNoCaptions: 'Geen ondertitels beschikbaar voor deze video.',
            statusNoNetwork: 'Verzoek niet opgevangen. Schakel CC in en probeer opnieuw.',
            statusEmpty: 'Lege reactie van YouTube.',
            statusOpenYt: 'Open een YouTube-video om te activeren',
            tipMain: 'Fix YouTube Subtitles — Start / Verbergen',
            tipMenu: 'Ondertitelinstellingen'
        },
        ru: {
            brandTitle: 'Fix YouTube Subtitles',
            readyChip: 'Готово',
            activeChip: 'Активно',
            nativeLangTitle: 'ЯЗЫК СУБТИТРОВ',
            nativeLangHint: 'Перестраивает субтитры YouTube под правила выбранного языка.',
            styleTitle: 'СТИЛЬ',
            modeKaraoke: 'KARAOKE',
            modePlain: 'NORMAL',
            sizeTitle: 'РАЗМЕР',
            resetTitle: 'Сбросить на 24px',
            btnGenerate: 'Загрузить субтитры',
            btnExportSrt: 'SRT',
            btnApplyTab: 'Применить к видео',
            statusFetching: 'Обработка субтитров YouTube...',
            statusLoaded: 'Субтитры {lang} готовы',
            statusNoButton: 'Кнопка субтитров YouTube не найдена.',
            statusNoCaptions: 'Субтитры для этого видео недоступны.',
            statusNoNetwork: 'Запрос не перехвачен. Включите CC и повторите.',
            statusEmpty: 'Пустой ответ от YouTube.',
            statusOpenYt: 'Откройте видео YouTube для запуска',
            tipMain: 'Fix YouTube Subtitles — Старт / Скрыть',
            tipMenu: 'Настройки субтитров'
        },
        ar: {
            brandTitle: 'Fix YouTube Subtitles',
            readyChip: 'جاهز',
            activeChip: 'نشط',
            nativeLangTitle: 'لغة الترجمة',
            nativeLangHint: 'يعيد تنسيق ترجمة يوتيوب وفق قواعد لغتك.',
            styleTitle: 'النمط',
            modeKaraoke: 'KARAOKE',
            modePlain: 'NORMAL',
            sizeTitle: 'الحجم',
            resetTitle: 'إعادة ضبط 24px',
            btnGenerate: 'تشغيل الترجمة',
            btnExportSrt: 'SRT',
            btnApplyTab: 'تطبيق على الفيديو',
            statusFetching: 'جاري تنسيق ترجمة يوتيوب...',
            statusLoaded: 'ترجمة {lang} جاهزة',
            statusNoButton: 'لم يتم العثور على زر الترجمة.',
            statusNoCaptions: 'الترجمة غير متوفرة لهذا الفيديو.',
            statusNoNetwork: 'تعذر التقاط الطلب. فعّل CC ثم أعد المحاولة.',
            statusEmpty: 'استجابة فارغة من يوتيوب.',
            statusOpenYt: 'افتح فيديو يوتيوب للتفعيل',
            tipMain: 'Fix YouTube Subtitles — تشغيل / إخفاء',
            tipMenu: 'إعدادات الترجمة'
        },
        ja: {
            brandTitle: 'Fix YouTube Subtitles',
            readyChip: '準備完了',
            activeChip: '有効',
            nativeLangTitle: '字幕の言語',
            nativeLangHint: '選択した言語の構造に合わせてYouTube字幕を整えます。',
            styleTitle: 'スタイル',
            modeKaraoke: 'KARAOKE',
            modePlain: 'NORMAL',
            sizeTitle: '文字サイズ',
            resetTitle: '24pxに戻す',
            btnGenerate: '字幕を取得',
            btnExportSrt: 'SRT',
            btnApplyTab: '動画に適用',
            statusFetching: 'YouTube字幕を調整中...',
            statusLoaded: '{lang} 字幕の準備完了',
            statusNoButton: '字幕ボタンが見つかりません。',
            statusNoCaptions: 'この動画では字幕を利用できません。',
            statusNoNetwork: 'リクエストを取得できませんでした。CCを切り替えて再試行してください。',
            statusEmpty: 'YouTubeから空の応答が返されました。',
            statusOpenYt: 'YouTube動画を開いて有効化',
            tipMain: 'Fix YouTube Subtitles — 開始 / 非表示',
            tipMenu: '字幕設定'
        },
        ko: {
            brandTitle: 'Fix YouTube Subtitles',
            readyChip: '준비',
            activeChip: '활성',
            nativeLangTitle: '자막 언어',
            nativeLangHint: '선택한 언어의 문장 구조에 맞게 유튜브 자막을 정리합니다.',
            styleTitle: '스타일',
            modeKaraoke: 'KARAOKE',
            modePlain: 'NORMAL',
            sizeTitle: '글자 크기',
            resetTitle: '24px로 초기화',
            btnGenerate: '자막 불러오기',
            btnExportSrt: 'SRT',
            btnApplyTab: '영상에 적용',
            statusFetching: '유튜브 자막 정리 중...',
            statusLoaded: '{lang} 자막 준비 완료',
            statusNoButton: '유튜브 자막 버튼을 찾을 수 없습니다.',
            statusNoCaptions: '이 영상에서는 자막을 사용할 수 없습니다.',
            statusNoNetwork: '요청을 감지하지 못했습니다. CC를 켰다 다시 시도하세요.',
            statusEmpty: '유튜브에서 빈 응답을 반환했습니다.',
            statusOpenYt: '유튜브 영상을 열어 활성화하세요',
            tipMain: 'Fix YouTube Subtitles — 시작 / 숨기기',
            tipMenu: '자막 설정'
        },
        'zh-Hans': {
            brandTitle: 'Fix YouTube Subtitles',
            readyChip: '就绪',
            activeChip: '已启用',
            nativeLangTitle: '字幕语言',
            nativeLangHint: '根据所选语言的句式规律重新断句整理 YouTube 字幕。',
            styleTitle: '字幕样式',
            modeKaraoke: 'KARAOKE',
            modePlain: 'NORMAL',
            sizeTitle: '字体大小',
            resetTitle: '重置为 24px',
            btnGenerate: '生成字幕',
            btnExportSrt: 'SRT',
            btnApplyTab: '应用到当前视频',
            statusFetching: '正在整理 YouTube 字幕...',
            statusLoaded: '{lang} 字幕已就绪',
            statusNoButton: '未找到 YouTube 字幕按钮。',
            statusNoCaptions: '此视频没有可用的 YouTube 字幕。',
            statusNoNetwork: '未捕获字幕请求，请开启 CC 后重试。',
            statusEmpty: 'YouTube 返回空响应。',
            statusOpenYt: '打开 YouTube 视频以启用',
            tipMain: 'Fix YouTube Subtitles — 开启 / 隐藏',
            tipMenu: '字幕设置'
        },
        hi: {
            brandTitle: 'Fix YouTube Subtitles',
            readyChip: 'तैयार',
            activeChip: 'सक्रिय',
            nativeLangTitle: 'सबटाइटल भाषा',
            nativeLangHint: 'आपकी भाषा के नियमों के अनुसार YouTube सबटाइटल व्यवस्थित करता है।',
            styleTitle: 'शैली',
            modeKaraoke: 'KARAOKE',
            modePlain: 'NORMAL',
            sizeTitle: 'आकार',
            resetTitle: '24px पर रीसेट करें',
            btnGenerate: 'सबटाइटल लाएं',
            btnExportSrt: 'SRT',
            btnApplyTab: 'वीडियो पर लागू करें',
            statusFetching: 'YouTube सबटाइटल व्यवस्थित हो रहे हैं...',
            statusLoaded: '{lang} सबटाइटल तैयार हैं',
            statusNoButton: 'YouTube सबटाइटल बटन नहीं मिला।',
            statusNoCaptions: 'इस वीडियो के लिए सबटाइटल उपलब्ध नहीं हैं।',
            statusNoNetwork: 'अनुरोध नहीं मिला। CC चालू करके पुनः प्रयास करें।',
            statusEmpty: 'YouTube से खाली उत्तर प्राप्त हुआ।',
            statusOpenYt: 'सक्रिय करने के लिए YouTube वीडियो खोलें',
            tipMain: 'Fix YouTube Subtitles — शुरू / छिपाएं',
            tipMenu: 'सबटाइटल सेटिंग्स'
        },
        pl: {
            brandTitle: 'Fix YouTube Subtitles',
            readyChip: 'Gotowe',
            activeChip: 'Aktywne',
            nativeLangTitle: 'JĘZYK NAPISÓW',
            nativeLangHint: 'Porządkuje napisy YouTube według zasad Twojego języka.',
            styleTitle: 'STYL',
            modeKaraoke: 'KARAOKE',
            modePlain: 'NORMAL',
            sizeTitle: 'ROZMIAR',
            resetTitle: 'Przywróć 24px',
            btnGenerate: 'Pobierz napisy',
            btnExportSrt: 'SRT',
            btnApplyTab: 'Zastosuj do wideo',
            statusFetching: 'Przetwarzanie napisów YouTube...',
            statusLoaded: 'Napisy {lang} gotowe',
            statusNoButton: 'Nie znaleziono przycisku napisów YouTube.',
            statusNoCaptions: 'Napisy są niedostępne dla tego filmu.',
            statusNoNetwork: 'Nie przechwycono żądania. Włącz CC i spróbuj ponownie.',
            statusEmpty: 'Pusta odpowiedź z YouTube.',
            statusOpenYt: 'Otwórz film na YouTube, aby aktywować',
            tipMain: 'Fix YouTube Subtitles — Start / Ukryj',
            tipMenu: 'Ustawienia napisów'
        },
        uk: {
            brandTitle: 'Fix YouTube Subtitles',
            readyChip: 'Готово',
            activeChip: 'Активно',
            nativeLangTitle: 'МОВА СУБТИТРІВ',
            nativeLangHint: 'Упорядковує субтитри YouTube за правилами вашої мови.',
            styleTitle: 'СТИЛЬ',
            modeKaraoke: 'KARAOKE',
            modePlain: 'NORMAL',
            sizeTitle: 'РОЗМІР',
            resetTitle: 'Скинути до 24px',
            btnGenerate: 'Отримати субтитри',
            btnExportSrt: 'SRT',
            btnApplyTab: 'Застосувати до відео',
            statusFetching: 'Упорядкування субтитрів YouTube...',
            statusLoaded: 'Субтитри {lang} готові',
            statusNoButton: 'Кнопку субтитрів YouTube не знайдено.',
            statusNoCaptions: 'Субтитри недоступні для цього відео.',
            statusNoNetwork: 'Запит не перехоплено. Увімкніть CC і повторіть.',
            statusEmpty: 'Порожня відповідь від YouTube.',
            statusOpenYt: 'Відкрийте відео YouTube для активації',
            tipMain: 'Fix YouTube Subtitles — Старт / Сховати',
            tipMenu: 'Налаштування субтитрів'
        },
        sv: {
            brandTitle: 'Fix YouTube Subtitles',
            readyChip: 'Klar',
            activeChip: 'Aktiv',
            nativeLangTitle: 'UNDERTEXTSPRÅK',
            nativeLangHint: 'Strukturerar YouTube-undertexter efter ditt språks regler.',
            styleTitle: 'STIL',
            modeKaraoke: 'KARAOKE',
            modePlain: 'NORMAL',
            sizeTitle: 'STORLEK',
            resetTitle: 'Återställ till 24px',
            btnGenerate: 'Hämta undertexter',
            btnExportSrt: 'SRT',
            btnApplyTab: 'Tillämpa på video',
            statusFetching: 'Anpassar YouTube-undertexter...',
            statusLoaded: '{lang}-undertexter klara',
            statusNoButton: 'Hittade inte YouTube CC-knappen.',
            statusNoCaptions: 'Undertexter saknas för denna video.',
            statusNoNetwork: 'Begäran fångades inte. Slå på CC och försök igen.',
            statusEmpty: 'Tomt svar från YouTube.',
            statusOpenYt: 'Öppna en YouTube-video för att aktivera',
            tipMain: 'Fix YouTube Subtitles — Starta / Dölj',
            tipMenu: 'Undertextinställningar'
        },
        id: {
            brandTitle: 'Fix YouTube Subtitles',
            readyChip: 'Siap',
            activeChip: 'Aktif',
            nativeLangTitle: 'BAHASA SUBTITLE',
            nativeLangHint: 'Menata ulang subtitle YouTube sesuai struktur bahasa Anda.',
            styleTitle: 'GAYA',
            modeKaraoke: 'KARAOKE',
            modePlain: 'NORMAL',
            sizeTitle: 'UKURAN',
            resetTitle: 'Reset ke 24px',
            btnGenerate: 'Perbaiki Subtitle',
            btnExportSrt: 'SRT',
            btnApplyTab: 'Terapkan ke Video',
            statusFetching: 'Menata subtitle YouTube...',
            statusLoaded: 'Subtitle {lang} siap',
            statusNoButton: 'Tombol subtitle YouTube tidak ditemukan.',
            statusNoCaptions: 'Subtitle tidak tersedia untuk video ini.',
            statusNoNetwork: 'Permintaan tidak tertangkap. Nyalakan CC lalu coba lagi.',
            statusEmpty: 'Respons kosong dari YouTube.',
            statusOpenYt: 'Buka video YouTube untuk mengaktifkan',
            tipMain: 'Fix YouTube Subtitles — Mulai / Sembunyikan',
            tipMenu: 'Pengaturan Subtitle'
        }
    };

    const PREVIEW_DATA = {
        tr: { label: 'ÖNİZLEME', words: ['Dağınık', 'altyazılar', 'tek', 'cümlede', 'birleşir.'], join: ' ', highlight: 2 },
        en: { label: 'PREVIEW', words: ['Clean,', 'readable', 'subtitles', 'as', 'you', 'watch.'], join: ' ', highlight: 2 },
        es: { label: 'VISTA PREVIA', words: ['Subtítulos', 'claros', 'en', 'cada', 'escena.'], join: ' ', highlight: 1 },
        de: { label: 'VORSCHAU', words: ['Klare', 'Untertitel', 'beim', 'Ansehen.'], join: ' ', highlight: 1 },
        fr: { label: 'APERÇU', words: ['Sous-titres', 'nets', 'pour', 'chaque', 'vidéo.'], join: ' ', highlight: 1 },
        pt: { label: 'PRÉVIA', words: ['Legendas', 'limpas', 'em', 'cada', 'cena.'], join: ' ', highlight: 1 },
        it: { label: 'ANTEPRIMA', words: ['Sottotitoli', 'chiari', 'mentre', 'guardi.'], join: ' ', highlight: 1 },
        nl: { label: 'VOORBEELD', words: ['Heldere', 'ondertitels', 'tijdens', 'het', 'kijken.'], join: ' ', highlight: 1 },
        ru: { label: 'ПРЕВЬЮ', words: ['Чёткие', 'субтитры', 'для', 'каждой', 'сцены.'], join: ' ', highlight: 1 },
        ar: { label: 'معاينة', words: ['ترجمة', 'واضحة', 'ومنظمة', 'للفيديو.'], join: ' ', highlight: 1 },
        ja: { label: 'プレビュー', words: ['読みやすい', '字幕を', 'ひとつに。'], join: '', highlight: 1 },
        ko: { label: '미리보기', words: ['영상에', '맞춘', '깔끔한', '자막', '정리.'], join: ' ', highlight: 2 },
        'zh-Hans': { label: '预览', words: ['清晰', '流畅的', '单句', '字幕', '排版。'], join: '', highlight: 1 },
        hi: { label: 'पूर्वावलोकन', words: ['साफ़', 'और', 'सुंदर', 'सबटाइटल', 'पढ़ें।'], join: ' ', highlight: 2 },
        pl: { label: 'PODGLĄD', words: ['Czytelne', 'napisy', 'podczas', 'oglądania.'], join: ' ', highlight: 1 },
        uk: { label: 'ПЕРЕГЛЯД', words: ['Чіткі', 'субтитри', 'під', 'час', 'перегляду.'], join: ' ', highlight: 1 },
        sv: { label: 'EXEMPEL', words: ['Tydliga', 'undertexter', 'medan', 'du', 'tittar.'], join: ' ', highlight: 1 },
        id: { label: 'PRATINJAU', words: ['Subtitle', 'rapi', 'saat', 'menonton', 'video.'], join: ' ', highlight: 1 }
    };

    function detectBrowserLanguageCode(rawLocale) {
        let locale = rawLocale;
        if (!locale) {
            try {
                if (typeof chrome !== 'undefined' && chrome.i18n && typeof chrome.i18n.getUILanguage === 'function') {
                    locale = chrome.i18n.getUILanguage();
                }
            } catch (e) { }
        }
        if (!locale && typeof navigator !== 'undefined') {
            locale = navigator.language || (navigator.languages && navigator.languages[0]) || 'en';
        }
        const normalized = String(locale || 'en').replace('_', '-').toLowerCase();
        if (normalized.startsWith('zh')) return 'zh-Hans';
        const exact = POPULAR_LANGUAGES.find(l => l.code.toLowerCase() === normalized);
        if (exact) return exact.code;
        const base = normalized.split('-')[0];
        const byBase = POPULAR_LANGUAGES.find(l => l.code.toLowerCase() === base);
        return byBase ? byBase.code : 'en';
    }

    function getLanguageMeta(langCode) {
        return POPULAR_LANGUAGES.find(l => l.code === langCode) || POPULAR_LANGUAGES[0];
    }

    function getLangProfile(langCode) {
        const meta = getLanguageMeta(langCode);
        const specific = LANGUAGE_RULES[meta.code] || LANGUAGE_RULES.en;
        return {
            code: meta.code,
            short: meta.short,
            name: meta.name,
            wordMode: specific.wordMode || DEFAULT_LATIN_PROFILE.wordMode,
            maxLineChars: specific.maxLineChars || DEFAULT_LATIN_PROFILE.maxLineChars,
            maxCueChars: specific.maxCueChars || DEFAULT_LATIN_PROFILE.maxCueChars,
            targetCueChars: specific.targetCueChars || DEFAULT_LATIN_PROFILE.targetCueChars,
            dir: specific.dir || meta.dir || 'ltr',
            breakBefore: new Set(specific.breakBefore || []),
            noBreakBefore: new Set(specific.noBreakBefore || []),
            noBreakAfter: new Set(specific.noBreakAfter || []),
            abbreviations: specific.abbreviations || DEFAULT_LATIN_PROFILE.abbreviations
        };
    }

    function getUiStrings(langCode) {
        const code = langCode || detectBrowserLanguageCode();
        return UI_STRINGS[code] || UI_STRINGS[detectBrowserLanguageCode(code)] || UI_STRINGS.en;
    }

    function getBrowserUiStrings() {
        return getUiStrings(detectBrowserLanguageCode());
    }

    function getPreviewData(targetLangCode) {
        const browserCode = detectBrowserLanguageCode();
        const targetMeta = getLanguageMeta(targetLangCode);
        const uiPreview = PREVIEW_DATA[browserCode] || PREVIEW_DATA.en;
        const sample = PREVIEW_DATA[targetMeta.code] || PREVIEW_DATA.en;
        return {
            label: uiPreview.label,
            words: sample.words,
            join: sample.join,
            highlight: sample.highlight,
            dir: targetMeta.dir || 'ltr'
        };
    }

    const api = {
        POPULAR_LANGUAGES,
        detectBrowserLanguageCode,
        getLanguageMeta,
        getLangProfile,
        getUiStrings,
        getBrowserUiStrings,
        getPreviewData
    };

    root.FixYtSubLanguages = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
