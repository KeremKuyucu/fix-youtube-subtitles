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
        maxLineChars: 60,
        maxCueChars: 112,
        targetCueChars: 80,
        cjkCharsPerToken: 1,
        breakBefore: [],
        softBreakBefore: [],
        noBreakBefore: [],
        noBreakAfter: [],
        abbreviations: ['Dr', 'Prof', 'Mr', 'Mrs', 'Ms', 'Jr', 'Sr', 'St', 'vs', 'etc'],
        dir: 'ltr'
    };

    const LANGUAGE_RULES = {
        tr: {
            wordMode: 'space',
            maxLineChars: 62,
            maxCueChars: 112,
            targetCueChars: 80,
            breakBefore: [
                'ama', 'fakat', 'ancak', 'lakin', 'oysa', 'çünkü', 'yoksa', 'yalnız',
                'veya', 'yahut', 've', 'hem', 'hatta', 'üstelik', 'ayrıca', 'yani', 'eğer', 'gerçi'
            ],
            softBreakBefore: ['çünkü', 'mesela', 'örneğin', 'aslında', 'sonuçta', 'özellikle'],
            noBreakBefore: [
                'da', 'de', 'ki', 'mi', 'mı', 'mu', 'mü',
                'ise', 'gibi', 'kadar', 'için', 'göre', 'rağmen', 'dolayı', 'üzere', 'karşı', 'doğru', 'beri', 'önce', 'sonra'
            ],
            noBreakAfter: [
                'bir', 'bu', 'şu', 'o', 'her', 'bazı', 'hiç', 'çok', 'en', 'daha', 'pek', 'tüm', 'bütün',
                'sadece', 'yalnızca', 'neredeyse', 'gerçekten', 'tam',
                'ama', 'fakat', 'ancak', 'çünkü', 've', 'veya', 'hem', 'ya', 'ne', 'kendi', 'aynı', 'başka', 'yeni'
            ],
            abbreviations: ['Dr', 'Prof', 'Doç', 'Yrd', 'Av', 'Alb', 'Gn', 'Org', 'vs', 'vb', 'örn', 'bkz', 'sf', 'yy', 'M.Ö', 'M.S']
        },
        en: {
            wordMode: 'space',
            maxLineChars: 60,
            maxCueChars: 112,
            targetCueChars: 80,
            breakBefore: [
                'and', 'but', 'or', 'so', 'because', 'cuz', "'cause", 'although', 'though',
                'while', 'since', 'unless', 'however', 'whereas', 'when', 'where', 'if',
                'until', 'before', 'after', 'that', 'which', 'who', 'whom', 'whose'
            ],
            softBreakBefore: [
                'with', 'without', 'for', 'from', 'into', 'onto', 'about', 'through',
                'between', 'during', 'against', 'under', 'over', 'around', 'inside', 'outside', 'towards', 'toward'
            ],
            noBreakBefore: [],
            noBreakAfter: [
                // Articles, determiners, quantifiers & possessives
                'a', 'an', 'the', 'my', 'your', 'his', 'her', 'their', 'our', 'its',
                'this', 'that', 'these', 'those', 'some', 'any', 'no', 'every', 'each', 'either', 'neither',
                'all', 'both', 'such', 'what', 'how', 'why',
                // Tight pre-modifiers & adverbs (punctuation overrides noBreakAfter)
                'very', 'quite', 'pretty', 'just', 'really', 'too', 'also', 'only', 'even', 'still', 'almost', 'rather',
                // Prepositions (attach to following noun phrase — never strand at line/cue end)
                'to', 'of', 'in', 'on', 'at', 'for', 'with', 'without', 'by', 'from', 'as', 'into', 'onto',
                'about', 'through', 'between', 'during', 'against', 'under', 'over', 'than', 'per', 'via',
                'along', 'around', 'across', 'toward', 'towards', 'within', 'upon', 'before', 'after',
                // Conjunctions & subordinators (break BEFORE them, never AFTER them)
                'and', 'but', 'or', 'nor', 'so', 'if', 'when', 'while', 'where', 'because', 'cuz', "'cause",
                'although', 'though', 'unless', 'until', 'since', 'which', 'who', 'whom', 'whose',
                // Auxiliary, modal & linking verbs
                'is', 'are', 'was', 'were', 'be', 'been', 'being', 'am',
                'have', 'has', 'had', 'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might', 'must',
                'do', 'does', 'did', "don't", "doesn't", "didn't", "won't", "can't", "couldn't", "wouldn't", "shouldn't",
                "isn't", "aren't", "wasn't", "weren't", 'not',
                // Common verb-object starters that read badly stranded
                'going', 'trying', 'getting', 'making', 'taking', 'putting', 'using', 'having', 'get', 'let'
            ],
            abbreviations: ['Dr', 'Prof', 'Mr', 'Mrs', 'Ms', 'Jr', 'Sr', 'St', 'vs', 'etc', 'e.g', 'i.e', 'a.m', 'p.m']
        },
        es: {
            wordMode: 'space',
            maxLineChars: 60,
            maxCueChars: 112,
            targetCueChars: 80,
            breakBefore: ['pero', 'y', 'o', 'porque', 'aunque', 'sino', 'además', 'entonces', 'cuando', 'mientras', 'que', 'donde', 'si'],
            softBreakBefore: ['con', 'sin', 'para', 'por', 'sobre', 'entre', 'desde', 'hasta', 'hacia', 'durante'],
            noBreakBefore: [],
            noBreakAfter: [
                'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'mi', 'tu', 'su', 'este', 'esta', 'estos', 'estas', 'ese', 'esa', 'muy',
                'de', 'del', 'en', 'a', 'al', 'por', 'para', 'con', 'sin', 'sobre', 'entre', 'desde', 'hasta', 'hacia',
                'y', 'o', 'pero', 'porque', 'aunque', 'que', 'si', 'cuando', 'es', 'son', 'fue', 'era', 'está', 'están', 'no'
            ],
            abbreviations: ['Sr', 'Sra', 'Srta', 'Dr', 'Dra', 'Prof', 'Ud', 'Uds', 'etc', 'p.ej']
        },
        de: {
            wordMode: 'space',
            maxLineChars: 60,
            maxCueChars: 112,
            targetCueChars: 80,
            breakBefore: ['aber', 'und', 'oder', 'denn', 'weil', 'dass', 'obwohl', 'während', 'sondern', 'jedoch', 'deshalb', 'wenn', 'als', 'bevor', 'nachdem'],
            softBreakBefore: ['mit', 'für', 'von', 'vom', 'aus', 'bei', 'nach', 'über', 'unter', 'durch', 'gegen', 'ohne', 'zwischen'],
            noBreakBefore: [],
            noBreakAfter: [
                'der', 'die', 'das', 'den', 'dem', 'des', 'ein', 'eine', 'einen', 'einem', 'einer', 'eines',
                'kein', 'keine', 'keinen', 'mein', 'meine', 'dein', 'sein', 'ihr', 'unser', 'dieser', 'diese', 'dieses', 'sehr',
                'zu', 'zum', 'zur', 'in', 'im', 'an', 'am', 'auf', 'für', 'mit', 'von', 'vom', 'aus', 'bei', 'nach', 'über', 'unter', 'durch', 'ohne',
                'und', 'oder', 'aber', 'weil', 'dass', 'wenn', 'ist', 'sind', 'war', 'hat', 'haben', 'wird', 'nicht'
            ],
            abbreviations: ['Dr', 'Prof', 'Hr', 'Fr', 'Nr', 'usw', 'bzw', 'ca', 'z.B', 'u.a', 'd.h']
        },
        fr: {
            wordMode: 'space',
            maxLineChars: 60,
            maxCueChars: 112,
            targetCueChars: 80,
            breakBefore: ['mais', 'et', 'ou', 'donc', 'car', 'parce', 'puisque', 'quand', 'cependant', 'alors', 'lorsque', 'que', 'qui', 'où', 'si'],
            softBreakBefore: ['avec', 'sans', 'pour', 'par', 'dans', 'sur', 'sous', 'vers', 'chez', 'entre', 'pendant', 'depuis'],
            noBreakBefore: [],
            noBreakAfter: [
                'le', 'la', 'les', 'un', 'une', 'des', 'ce', 'cet', 'cette', 'ces', 'mon', 'ma', 'mes', 'ton', 'ta', 'son', 'sa', 'notre', 'votre', 'leur', 'très',
                'de', 'du', 'à', 'au', 'aux', 'en', 'dans', 'pour', 'par', 'avec', 'sans', 'sur', 'sous', 'vers', 'chez',
                'et', 'ou', 'mais', 'donc', 'car', 'que', 'qui', 'si', 'est', 'sont', 'était', 'ont', 'ne', 'pas'
            ],
            abbreviations: ['M', 'Mme', 'Mlle', 'Dr', 'Prof', 'etc', 'av', 'ex']
        },
        pt: {
            wordMode: 'space',
            maxLineChars: 60,
            maxCueChars: 112,
            targetCueChars: 80,
            breakBefore: ['mas', 'e', 'ou', 'porque', 'embora', 'porém', 'contudo', 'então', 'quando', 'enquanto', 'que', 'onde', 'se'],
            softBreakBefore: ['com', 'sem', 'para', 'por', 'sobre', 'entre', 'desde', 'até', 'durante'],
            noBreakBefore: [],
            noBreakAfter: [
                'o', 'a', 'os', 'as', 'um', 'uma', 'uns', 'umas', 'meu', 'minha', 'seu', 'sua', 'este', 'esta', 'esse', 'essa', 'muito',
                'de', 'do', 'da', 'dos', 'das', 'em', 'no', 'na', 'nos', 'nas', 'por', 'pelo', 'pela', 'para', 'com', 'sem', 'sobre', 'entre',
                'e', 'ou', 'mas', 'porque', 'que', 'se', 'é', 'são', 'foi', 'era', 'está', 'não'
            ],
            abbreviations: ['Sr', 'Sra', 'Dr', 'Dra', 'Prof', 'etc', 'ex', 'pág']
        },
        it: {
            wordMode: 'space',
            maxLineChars: 60,
            maxCueChars: 112,
            targetCueChars: 80,
            breakBefore: ['ma', 'e', 'o', 'perché', 'però', 'quindi', 'mentre', 'quando', 'anche', 'sebbene', 'che', 'dove', 'se'],
            softBreakBefore: ['con', 'senza', 'per', 'tra', 'fra', 'su', 'da', 'verso', 'durante'],
            noBreakBefore: [],
            noBreakAfter: [
                'il', 'lo', 'la', 'i', 'gli', 'le', 'un', 'uno', 'una', 'questo', 'questa', 'quello', 'quella', 'mio', 'tuo', 'suo', 'molto',
                'di', 'a', 'da', 'in', 'con', 'su', 'per', 'tra', 'fra', 'del', 'della', 'dei', 'degli', 'delle', 'al', 'alla', 'nel', 'nella',
                'e', 'o', 'ma', 'perché', 'che', 'se', 'è', 'sono', 'era', 'non'
            ],
            abbreviations: ['Sig', 'Sig.ra', 'Dott', 'Prof', 'ecc', 'es', 'pag']
        },
        nl: {
            wordMode: 'space',
            maxLineChars: 60,
            maxCueChars: 112,
            targetCueChars: 80,
            breakBefore: ['maar', 'en', 'of', 'omdat', 'want', 'hoewel', 'terwijl', 'dus', 'toen', 'echter', 'als', 'dat', 'die', 'waar', 'wanneer'],
            softBreakBefore: ['met', 'zonder', 'voor', 'van', 'uit', 'bij', 'naar', 'over', 'door', 'tussen', 'tijdens'],
            noBreakBefore: [],
            noBreakAfter: [
                'de', 'het', 'een', 'dit', 'dat', 'deze', 'die', 'mijn', 'jouw', 'zijn', 'haar', 'ons', 'heel', 'erg',
                'te', 'in', 'op', 'aan', 'voor', 'met', 'zonder', 'van', 'uit', 'bij', 'naar', 'over', 'door',
                'en', 'of', 'maar', 'omdat', 'want', 'als', 'is', 'zijn', 'was', 'waren', 'heeft', 'hebben', 'niet'
            ],
            abbreviations: ['Dhr', 'Mevr', 'Dr', 'Prof', 'enz', 'bijv', 'o.a']
        },
        ru: {
            wordMode: 'space',
            maxLineChars: 58,
            maxCueChars: 108,
            targetCueChars: 76,
            breakBefore: ['но', 'и', 'или', 'потому', 'однако', 'хотя', 'поэтому', 'когда', 'если', 'чтобы', 'зато', 'что', 'который', 'где'],
            softBreakBefore: ['для', 'без', 'через', 'между', 'после', 'перед', 'против', 'вместо', 'около'],
            noBreakBefore: ['же', 'ли', 'бы'],
            noBreakAfter: [
                'в', 'во', 'на', 'к', 'ко', 'по', 'с', 'со', 'от', 'до', 'за', 'для', 'без', 'из', 'о', 'об', 'у', 'при', 'про', 'под', 'над',
                'мой', 'твой', 'его', 'её', 'наш', 'ваш', 'этот', 'эта', 'это', 'очень', 'все', 'каждый', 'не', 'ни', 'и', 'но', 'или', 'что'
            ],
            abbreviations: ['г', 'др', 'пр', 'т.е', 'т.к', 'т.д', 'т.п', 'см', 'стр']
        },
        ar: {
            wordMode: 'space',
            maxLineChars: 56,
            maxCueChars: 104,
            targetCueChars: 74,
            dir: 'rtl',
            breakBefore: ['لكن', 'و', 'أو', 'لأن', 'بينما', 'عندما', 'إذن', 'بل', 'ثم', 'حتى', 'حيث', 'إذا'],
            softBreakBefore: ['مع', 'بدون', 'خلال', 'حول', 'بين', 'منذ', 'قبل', 'بعد'],
            noBreakBefore: [],
            noBreakAfter: [
                'في', 'من', 'إلى', 'على', 'عن', 'مع', 'بين', 'منذ', 'عند', 'لـ',
                'هذا', 'هذه', 'ذلك', 'تلك', 'كل', 'بعض', 'جدا', 'أكثر', 'و', 'أو', 'لكن', 'أن', 'إن', 'لا', 'لم', 'لن'
            ],
            abbreviations: ['د', 'أ', 'م', 'ص', 'إلخ']
        },
        ja: {
            wordMode: 'cjk',
            maxLineChars: 22,
            maxCueChars: 40,
            targetCueChars: 28,
            breakBefore: ['しかし', 'でも', 'だから', 'そして', 'それに', 'なぜなら', 'けれど', 'ただ', 'または'],
            softBreakBefore: [],
            noBreakBefore: ['は', 'が', 'を', 'に', 'へ', 'で', 'と', 'から', 'まで', 'より', 'も', 'の', 'ね', 'よ', 'か', 'だ', 'です', 'ます', 'た', 'て'],
            noBreakAfter: ['この', 'その', 'あの', 'どの', 'とても', 'すごく', 'お', 'ご'],
            abbreviations: []
        },
        ko: {
            wordMode: 'space',
            maxLineChars: 31,
            maxCueChars: 58,
            targetCueChars: 40,
            breakBefore: ['하지만', '그러나', '그래서', '그리고', '왜냐하면', '또는', '게다가', '그런데'],
            softBreakBefore: [],
            noBreakBefore: ['은', '는', '이', '가', '을', '를', '에', '에서', '으로', '와', '과', '도', '만', '부터', '까지'],
            noBreakAfter: ['이', '그', '저', '한', '어떤', '모든', '매우', '아주', '정말', '하지만', '그리고', '그래서'],
            abbreviations: []
        },
        'zh-Hans': {
            wordMode: 'cjk',
            maxLineChars: 22,
            maxCueChars: 40,
            targetCueChars: 28,
            breakBefore: ['但是', '可是', '因为', '所以', '而且', '然后', '或者', '虽然', '如果'],
            softBreakBefore: [],
            noBreakBefore: ['的', '了', '吗', '呢', '吧', '啊', '着', '过', '得', '地', '和', '与', '跟'],
            noBreakAfter: ['这', '那', '这个', '那个', '很', '非常', '最', '更', '每', '所有', '在', '把', '被', '从', '向'],
            abbreviations: []
        },
        hi: {
            wordMode: 'space',
            maxLineChars: 58,
            maxCueChars: 108,
            targetCueChars: 76,
            breakBefore: ['लेकिन', 'मगर', 'और', 'या', 'क्योंकि', 'इसलिए', 'जबकि', 'हालांकि', 'फिर', 'कि'],
            softBreakBefore: [],
            noBreakBefore: ['का', 'के', 'की', 'में', 'से', 'को', 'पर', 'ने', 'ही', 'भी', 'तक'],
            noBreakAfter: ['यह', 'वह', 'ये', 'वे', 'इस', 'उस', 'एक', 'बहुत', 'हर', 'सभी', 'और', 'लेकिन', 'कि'],
            abbreviations: ['डॉ', 'प्रो', 'श्री', 'इत्यादि']
        },
        pl: {
            wordMode: 'space',
            maxLineChars: 60,
            maxCueChars: 112,
            targetCueChars: 80,
            breakBefore: ['ale', 'i', 'lub', 'bo', 'ponieważ', 'jednak', 'chociaż', 'więc', 'kiedy', 'gdy', 'że', 'który', 'gdzie'],
            softBreakBefore: ['dla', 'bez', 'przez', 'między', 'przed', 'według', 'podczas'],
            noBreakBefore: ['się'],
            noBreakAfter: [
                'w', 'we', 'na', 'do', 'z', 'ze', 'od', 'po', 'za', 'dla', 'bez', 'o', 'u', 'przez', 'przy', 'pod', 'nad',
                'ten', 'ta', 'to', 'mój', 'twój', 'jego', 'jej', 'nasz', 'bardzo', 'każdy', 'nie', 'i', 'ale', 'czy', 'że'
            ],
            abbreviations: ['np', 'itd', 'itp', 'tzn', 'dr', 'prof', 'ul']
        },
        uk: {
            wordMode: 'space',
            maxLineChars: 58,
            maxCueChars: 108,
            targetCueChars: 76,
            breakBefore: ['але', 'і', 'та', 'або', 'тому', 'однак', 'хоча', 'коли', 'якщо', 'бо', 'що', 'який', 'де'],
            softBreakBefore: ['для', 'без', 'через', 'між', 'після', 'перед', 'проти'],
            noBreakBefore: ['ж', 'би', 'чи'],
            noBreakAfter: [
                'в', 'у', 'на', 'до', 'з', 'із', 'від', 'по', 'за', 'для', 'без', 'про', 'під', 'над', 'при', 'через',
                'мій', 'твій', 'його', 'її', 'наш', 'цей', 'ця', 'це', 'дуже', 'кожен', 'не', 'і', 'але', 'що'
            ],
            abbreviations: ['м', 'р', 'ст', 'та ін', 'тобто', 'напр', 'див']
        },
        sv: {
            wordMode: 'space',
            maxLineChars: 60,
            maxCueChars: 112,
            targetCueChars: 80,
            breakBefore: ['men', 'och', 'eller', 'för', 'eftersom', 'dock', 'fastän', 'när', 'medan', 'så', 'att', 'som', 'där', 'om'],
            softBreakBefore: ['med', 'utan', 'för', 'från', 'till', 'genom', 'mellan', 'under', 'över'],
            noBreakBefore: [],
            noBreakAfter: [
                'en', 'ett', 'den', 'det', 'de', 'min', 'din', 'sin', 'vår', 'mycket', 'varje',
                'i', 'på', 'av', 'för', 'med', 'utan', 'till', 'från', 'om', 'hos', 'vid', 'genom',
                'och', 'eller', 'men', 'att', 'som', 'är', 'var', 'har', 'inte'
            ],
            abbreviations: ['t.ex', 'osv', 'bl.a', 'dvs', 'ca', 'dr', 'prof']
        },
        id: {
            wordMode: 'space',
            maxLineChars: 60,
            maxCueChars: 112,
            targetCueChars: 80,
            breakBefore: ['tetapi', 'tapi', 'dan', 'atau', 'karena', 'namun', 'meskipun', 'ketika', 'sedangkan', 'jadi', 'bahwa', 'jika', 'kalau'],
            softBreakBefore: ['untuk', 'dengan', 'dari', 'dalam', 'tentang', 'tanpa', 'antara', 'selama'],
            noBreakBefore: [],
            noBreakAfter: [
                'di', 'ke', 'dari', 'untuk', 'dengan', 'pada', 'oleh', 'dalam', 'yang', 'tentang', 'tanpa',
                'ini', 'itu', 'sebuah', 'para', 'sangat', 'lebih', 'paling', 'setiap', 'dan', 'atau', 'tapi', 'tidak', 'adalah'
            ],
            abbreviations: ['dll', 'dsb', 'dkk', 'yth', 'dr', 'prof']
        }
    };

    const UI_STRINGS = {
        tr: {
            brandTitle: 'Fix YouTube Subtitles',
            readyChip: 'Hazır',
            activeChip: 'Aktif',
            aiActiveChip: 'AI Aktif',
            nativeLangTitle: 'ALTYAZI DİLİ',
            nativeLangHint: 'Seçtiğiniz dildeki YouTube altyazısı cümle yapısına göre düzenlenir.',
            langChangeBtn: 'Değiştir',
            langCloseBtn: 'Kapat',
            styleTitle: 'ALTYAZI STİLİ',
            modeKaraoke: 'KARAOKE',
            modePlain: 'NORMAL',
            sizeTitle: 'YAZI BOYUTU',
            resetTitle: '24px varsayılana sıfırla',
            soundTagsTitle: 'Ses etiketlerini gizle',
            soundTagsExample: '[Müzik] [Gülme] [Alkış]',
            aiTitle: 'Gemini AI Çeviri',
            aiOptionalTag: '(İsteğe Bağlı)',
            aiHintActive: 'AI çevirisi aktif',
            aiHintYoutube: 'YouTube çevirisi',
            aiHintNeedKey: 'Eklenti ikonundan ücretsiz API ekleyin',
            aiBadgeConnected: 'Bağlı',
            aiBadgeNeedKey: 'Anahtar yok',
            aiGetFreeCta: 'Ücretsiz Gemini API al',
            aiNoCardTag: 'Kartsız',
            aiStep1Title: 'Giriş yap',
            aiStep1Sub: 'Gmail ile',
            aiStep2Title: 'Oluştur',
            aiStep2Sub: 'Create API key',
            aiStep3Title: 'Yapıştır',
            aiStep3Sub: 'Aşağıya kaydet',
            aiOpenStudioBtn: 'Google AI Studio Aç ↗',
            aiKeyPlaceholder: 'API anahtarını yapıştır...',
            aiBtnSave: 'Kaydet',
            aiBtnTesting: 'Test...',
            aiBtnClear: 'Sil',
            aiBtnGetKey: 'AI Studio ↗',
            aiEditKeyTitle: 'API anahtarını düzenle',
            aiPrimaryLabel: 'ANA API',
            aiBackupTitle: 'Yedek API',
            aiBackupTooltip: 'Ana anahtar dakikalık veya günlük limite ulaştığında çeviri kesilmeden otomatik olarak sıradaki yedek anahtara geçer (en fazla 5 yedek).',
            aiBackupAddBtn: 'Ekle',
            aiBackupManageBtn: 'Yönet',
            aiBackupPlaceholder: 'Yedek #{n} API anahtarı...',
            aiBackupAdded: 'Yedek #{n} eklendi',
            aiBackupDuplicate: 'Bu anahtar zaten ekli',
            aiBackupMaxReached: 'Maksimum 5 yedek anahtar eklendi',
            aiBackupRemoveTitle: 'Yedek anahtarı kaldır',
            aiKeyInvalid: 'Geçersiz API anahtarı',
            aiKeyRateLimit: 'Kota sınırı aşıldı',
            aiKeyNetwork: 'Bağlantı hatası',
            aiPermDenied: 'Gemini API izni gerekli',
            aiStatusTranslating: 'Gemini AI çeviriyor...',
            aiStatusLoaded: '{lang} · AI hazır',
            aiStatusFallback: 'Gemini kullanılamadı — YouTube çevirisine geçildi',
            aiStatusQuotaWait: 'Yeni çeviri {sec} saniye sonra hazır — otomatik devam edecek',
            aiStatusDailyLimit: 'Günlük AI limiti doldu — YouTube çevirisine geçildi',
            aiUsageWait: '⏳ Yeni bir çeviri {sec} saniye sonra yapılabilir',
            aiUsageDailyFull: 'Günlük AI limiti doldu · YouTube çevirisi aktif',
            btnGenerate: 'Altyazıyı Getir',
            btnExportSrt: 'SRT',
            btnApplyTab: 'Aktif Videoya Uygula',
            btnGrantYoutube: 'YouTube İzni Ver',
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
            aiActiveChip: 'AI Active',
            nativeLangTitle: 'SUBTITLE LANGUAGE',
            nativeLangHint: 'Rebuilds YouTube captions using phrasing rules tailored to your language.',
            langChangeBtn: 'Change',
            langCloseBtn: 'Close',
            styleTitle: 'CAPTION STYLE',
            modeKaraoke: 'KARAOKE',
            modePlain: 'NORMAL',
            sizeTitle: 'FONT SIZE',
            resetTitle: 'Reset to 24px default',
            soundTagsTitle: 'Hide sound tags',
            soundTagsExample: '[Music] [Laughing]',
            aiTitle: 'Gemini AI Translate',
            aiOptionalTag: '(Optional)',
            aiHintActive: 'AI translate active',
            aiHintYoutube: 'YouTube translate',
            aiHintNeedKey: 'Add free API key in extension popup',
            aiBadgeConnected: 'Connected',
            aiBadgeNeedKey: 'No key',
            aiGetFreeCta: 'Get free Gemini API',
            aiNoCardTag: 'No card',
            aiStep1Title: 'Sign in',
            aiStep1Sub: 'With Google',
            aiStep2Title: 'Create',
            aiStep2Sub: 'Create API key',
            aiStep3Title: 'Paste',
            aiStep3Sub: 'Save below',
            aiOpenStudioBtn: 'Open Google AI Studio ↗',
            aiKeyPlaceholder: 'Paste API key...',
            aiBtnSave: 'Save',
            aiBtnTesting: 'Testing...',
            aiBtnClear: 'Clear',
            aiBtnGetKey: 'AI Studio ↗',
            aiEditKeyTitle: 'Edit API key',
            aiPrimaryLabel: 'PRIMARY API',
            aiBackupTitle: 'Backup API',
            aiBackupTooltip: 'Automatically switches to the next backup key without interruption when the per-minute or daily limit is reached (up to 5 backups).',
            aiBackupAddBtn: 'Add',
            aiBackupManageBtn: 'Manage',
            aiBackupPlaceholder: 'Backup #{n} API key...',
            aiBackupAdded: 'Backup #{n} added',
            aiBackupDuplicate: 'Key already added',
            aiBackupMaxReached: 'Maximum 5 backup keys added',
            aiBackupRemoveTitle: 'Remove backup key',
            aiKeyInvalid: 'Invalid API key',
            aiKeyRateLimit: 'Rate limit reached',
            aiKeyNetwork: 'Network error',
            aiPermDenied: 'Gemini API permission required',
            aiStatusTranslating: 'Translating with Gemini AI...',
            aiStatusLoaded: '{lang} · AI ready',
            aiStatusFallback: 'Gemini unavailable — switched to YouTube translate',
            aiStatusQuotaWait: 'Next translation ready in {sec}s — resuming automatically',
            aiStatusDailyLimit: 'Daily AI limit reached — switched to YouTube translate',
            aiUsageWait: '⏳ Next translation available in {sec}s',
            aiUsageDailyFull: 'Daily AI limit reached · Using YouTube translate',
            btnGenerate: 'Fix Subtitles',
            btnExportSrt: 'SRT',
            btnApplyTab: 'Apply to Active Video',
            btnGrantYoutube: 'Grant YouTube Access',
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
            soundTagsTitle: 'Ocultar etiquetas de sonido',
            soundTagsExample: '[Música] [Risas]',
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
            soundTagsTitle: 'Geräusch-Tags ausblenden',
            soundTagsExample: '[Musik] [Lachen]',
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
            soundTagsTitle: 'Masquer les sons',
            soundTagsExample: '[Musique] [Rires]',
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
            soundTagsTitle: 'Ocultar tags de som',
            soundTagsExample: '[Música] [Risos]',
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
            soundTagsTitle: 'Nascondi tag audio',
            soundTagsExample: '[Musica] [Risate]',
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
            soundTagsTitle: 'Geluidstags verbergen',
            soundTagsExample: '[Muziek] [Gelach]',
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
            soundTagsTitle: 'Скрыть теги звуков',
            soundTagsExample: '[Музыка] [Смех]',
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
            soundTagsTitle: 'إخفاء وسوم الصوت',
            soundTagsExample: '[موسيقى] [ضحك]',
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
            soundTagsTitle: '効果音タグを非表示',
            soundTagsExample: '[音楽] [笑い]',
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
            soundTagsTitle: '효과음 태그 숨기기',
            soundTagsExample: '[음악] [웃음]',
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
            soundTagsTitle: '隐藏音效标签',
            soundTagsExample: '[音乐] [笑声]',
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
            soundTagsTitle: 'ध्वनि टैग छिपाएं',
            soundTagsExample: '[संगीत] [हँसी]',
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
            soundTagsTitle: 'Ukryj tagi dźwięków',
            soundTagsExample: '[Muzyka] [Śmiech]',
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
            soundTagsTitle: 'Сховати теги звуків',
            soundTagsExample: '[Музика] [Сміх]',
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
            soundTagsTitle: 'Dölj ljudtaggar',
            soundTagsExample: '[Musik] [Skratt]',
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
            soundTagsTitle: 'Sembunyikan tag suara',
            soundTagsExample: '[Musik] [Tawa]',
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
            softBreakBefore: new Set(specific.softBreakBefore || []),
            noBreakBefore: new Set(specific.noBreakBefore || []),
            noBreakAfter: new Set(specific.noBreakAfter || []),
            abbreviations: specific.abbreviations || DEFAULT_LATIN_PROFILE.abbreviations
        };
    }

    function getUiStrings(langCode) {
        const code = langCode || detectBrowserLanguageCode();
        const specific = UI_STRINGS[code] || UI_STRINGS[detectBrowserLanguageCode(code)] || UI_STRINGS.en;
        return specific === UI_STRINGS.en ? UI_STRINGS.en : { ...UI_STRINGS.en, ...specific };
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
