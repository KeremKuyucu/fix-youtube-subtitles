(function (root) {
    'use strict';

    /**
     * TTS-only Turkish phonetic normalizer for English words, brands, technical terms,
     * alphanumeric tech codes, units, and ALL English acronyms/initialisms.
     *
     * Runs strictly inside the Supertonic TTS preprocessing pipeline (never alters
     * on-screen subtitles, SRT exports, or transcript text) while preserving native
     * Turkish vocabulary and Turkish apostrophe suffixes (e.g. "VFX'in" -> "vi ef eksin").
     */

    const TR_DIACRITIC_RE = /[çğıİöşüÇĞÖŞÜ]/;

    // English letter pronunciations tailored for natural Turkish TTS articulation.
    const EN_LETTER_TR = {
        A: 'ey',
        B: 'bi',
        C: 'si',
        D: 'di',
        E: 'i',
        F: 'ef',
        G: 'ci',
        H: 'eyç',
        I: 'ay',
        J: 'cey',
        K: 'key',
        L: 'el',
        M: 'em',
        N: 'en',
        O: 'o',
        P: 'pi',
        Q: 'kyu',
        R: 'ar',
        S: 'es',
        T: 'ti',
        U: 'yu',
        V: 'vi',
        W: 'dabılyu',
        X: 'eks',
        Y: 'vay',
        Z: 'zi'
    };

    // Native Turkish acronyms/abbreviations with explicit natural Turkish TTS readings
    // (kept lowercase so Supertonic never stumbles on ALL-CAPS tokens).
    const TR_ACRONYM_SPOKEN = {
        ABD: 'a be de',
        AB: 'a be',
        BM: 'be me',
        TBMM: 'te be me me',
        TC: 'te ce',
        TRT: 'te re te',
        TSK: 'te se ka',
        THY: 'te he ye',
        TFF: 'te fe fe',
        TÜİK: 'tüik',
        TUIK: 'tüik',
        TÜBİTAK: 'tübitak',
        TUBITAK: 'tübitak',
        YKS: 'ye ka se',
        KPSS: 'ka pe se se',
        ÖSYM: 'ö se ye me',
        OSYM: 'ö se ye me',
        KYK: 'ka ye ka',
        SGK: 'se ge ka',
        KDV: 'ka de ve',
        ÖTV: 'ö te ve',
        PTT: 'pe te te',
        MEB: 'meb',
        RTÜK: 'rtük',
        RTUK: 'rtük',
        AFAD: 'afad',
        AKP: 'a ka pe',
        CHP: 'ce he pe',
        MHP: 'me he pe',
        TCMB: 'te ce me be',
        BDDK: 'be de de ka',
        SPK: 'se pe ka',
        TSE: 'te se e',
        TDK: 'te de ka',
        İBB: 'i be be',
        IBB: 'i be be',
        ABB: 'a be be',
        GS: 'ge se',
        FB: 'fe be',
        BJK: 'be ce ka',
        TS: 'te se',
        STK: 'se te ka',
        KOSGEB: 'kosgeb',
        TOBB: 'tob',
        TCDD: 'te ce de de',
        BTK: 'be te ka',
        KVKK: 'ka ve ka ka',
        MİT: 'mit',
        MIT: 'mit',
        TOGG: 'tog',
        BIST: 'bist',
        TOKİ: 'toki',
        TOKI: 'toki',
        ASELSAN: 'aselsan',
        ROKETSAN: 'roketsan',
        HAVELSAN: 'havelsan',
        BAYKAR: 'baykar',
        YÖK: 'yök',
        MGK: 'me ge ka',
        AYM: 'a ye me',
        YSK: 'ye se ka',
        MSB: 'me se be',
        EGM: 'e ge me',
        İETT: 'i e te te',
        IETT: 'i e te te',
        BOTAŞ: 'botaş',
        BOTAS: 'botaş',
        TÜPRAŞ: 'tüpraş',
        TUPRAS: 'tüpraş',
        TEMA: 'tema',
        KIZILAY: 'kızılay',
        MÖ: 'milattan önce',
        MS: 'milattan sonra'
    };

    const TR_PROTECTED_ACRONYMS = new Set([
        ...Object.keys(TR_ACRONYM_SPOKEN),
        'DEM', 'TL', 'VB', 'VS', 'BKZ', 'DR', 'PROF', 'YRD', 'AV', 'UZM',
        'ALB', 'ORG', 'MAH', 'CAD', 'SOK', 'APT', 'NO', 'YTL', 'KR', 'LTD',
        'DISK', 'KESK', 'TEB', 'TBB', 'TTB', 'TMMOB', 'TP', 'TPAO', 'TAI',
        'TEI', 'JGK', 'HSK', 'DIB', 'DHMI', 'SHGM', 'EPDK', 'KGM', 'DSI',
        'OGM', 'MGM', 'EGO', 'ASKI', 'ISKI', 'IGDAS', 'TEIAS', 'TEDAS', 'EUAS',
        'PETKIM', 'ERDEMIR', 'KARDEMIR', 'SASA', 'BIM', 'MIGROS', 'MNG'
    ]);

    // Short uppercase tokens that are common Turkish words (so ALL-CAPS emphasis never spells them out).
    const TR_UPPER_WORDS = new Set([
        'VE', 'YA', 'DA', 'DE', 'BU', 'SU', 'NE', 'EN', 'AZ', 'BI', 'MI', 'MU',
        'KI', 'AL', 'OL', 'EL', 'EV', 'IS', 'AY', 'AT', 'ET', 'OT', 'UN', 'ON',
        'IN', 'AN', 'IL', 'AD', 'AR', 'EK', 'AH', 'OH', 'OF', 'EY', 'OY', 'HA',
        'HE', 'HI', 'HO', 'HU', 'BIR', 'IKI', 'SON', 'ILK', 'HER', 'YOK', 'VAR',
        'COK', 'BEN', 'SEN', 'BIZ', 'SIZ', 'AMA', 'ILE', 'HIC', 'HEP', 'TAM',
        'TEK', 'BAK', 'GEL', 'GIT', 'YAP', 'VER', 'GOR', 'BIL', 'KAL', 'DUR',
        'GOL', 'PAS', 'MAC', 'LIG', 'TUR', 'SET', 'KOD', 'MOD', 'NOT', 'SES',
        'TON', 'RENK', 'PLAN', 'FILM', 'SPOR', 'GRUP', 'EKIP', 'KLIP', 'KART',
        'PARK', 'FARK', 'EVET', 'HAYIR', 'DAHA', 'YINE', 'BUNA', 'SUNA', 'YANI',
        'GIBI', 'KADAR', 'OYLE', 'BOYLE', 'SOYLE', 'SIMDI', 'ORADA', 'BURADA',
        'NEDEN', 'NASIL', 'KIMSE', 'HERKES', 'AMAN', 'TANRIM', 'ALLAH', 'VAY',
        'HAD', 'HADI', 'YAW', 'LAN', 'ABI', 'ABLA', 'KANKA', 'DOST', 'ADAM',
        'KADIN', 'COCUK', 'INSAN', 'DUNYA', 'ZAMAN', 'SAAT', 'GUN', 'YIL', 'AY',
        'ANA', 'ARA', 'YAZ', 'BAS', 'YOL', 'YER', 'SOL', 'SAG', 'ALT', 'UST',
        'DIS', 'HIZ', 'YON', 'GUC', 'KIZ', 'BAY', 'KIS', 'ARKA', 'ORTA', 'KISA',
        'UZUN', 'YENI', 'ESKI', 'ACIK', 'OZEL', 'GENEL', 'YAYIN', 'CANLI', 'HABER',
        'BILGI', 'DOSYA', 'AYAR', 'GIRIS', 'CIKIS'
    ]);

    // Native Turkish words that happen to contain sequences like th, ph, oo, ee, ea, ing.
    const TR_PROTECTED_WORDS = new Set([
        'ithal', 'ithalat', 'itham', 'ithaf', 'feth', 'fetih', 'fethi', 'fethiye',
        'meth', 'methet', 'taht', 'tahta', 'tahtalar', 'tahtadan', 'baht', 'bahtiyar',
        'ethem', 'mithat', 'cephe', 'cephesi', 'cephede', 'cepheler', 'sipahi',
        'kooperatif', 'koordinat', 'koordinasyon', 'koordine', 'zooloji', 'zoolog',
        'teoloji', 'teolojik', 'teori', 'teorik', 'teorem', 'reaksiyon', 'realite',
        'realist', 'realizm', 'kreatif', 'ideal', 'idealist', 'idealizm', 'seans',
        'meal', 'meali', 'mealen', 'tiyatro', 'diyalog', 'biyoloji', 'doping',
        'holding', 'miting', 'reyting', 'brifing', 'smoking', 'bowling', 'ring',
        'ping', 'karting', 'rafting', 'trekking', 'camping', 'catering', 'leasing',
        'factoring', 'pazarlama', 'normal', 'anormal', 'formal', 'informal', 'kanal',
        'final', 'total', 'portal', 'metal', 'dijital', 'orijinal', 'sinyal', 'panel',
        'model', 'motor', 'doktor', 'aktör', 'radar', 'lazer', 'solo', 'duo', 'trio',
        'turbo', 'kombo', 'stüdyo', 'radyo', 'video', 'kamera', 'sinema', 'futbol',
        'basketbol', 'voleybol', 'hentbol', 'tenis', 'golf', 'boks', 'skor', 'faul',
        'ofsayt', 'korner', 'penalti', 'frikik', 'derbi', 'kupa', 'transfer', 'sezon',
        'kamp', 'taktik', 'teknik', 'strateji', 'analiz', 'grafik', 'tablo', 'liste',
        'rapor', 'site', 'blog', 'forum', 'buton', 'ekran', 'efekt', 'filtre', 'lens',
        'fokus', 'sahne', 'kadro', 'dublaj', 'montaj', 'kurgu', 'senaryo', 'versiyon',
        'misyon', 'vizyon', 'aksiyon', 'performans', 'referans', 'konferans', 'frekans',
        'finans', 'lisans', 'dans', 'trend', 'marka', 'stil', 'form', 'norm', 'platform',
        'format', 'standart', 'program', 'reklam', 'hologram', 'gram', 'dram', 'metro',
        'tren', 'roket', 'galaksi', 'plastik', 'enerji', 'voltaj', 'batarya', 'kablo',
        'metre', 'litre', 'volt', 'amper', 'hertz', 'bayt', 'dolar', 'euro', 'sterlin',
        'lira', 'adam', 'alan', 'zaman', 'roman', 'tamam', 'devam', 'selam', 'kalem',
        'alem', 'sistem', 'test', 'rest', 'risk', 'disk', 'bank', 'tank', 'star',
        'saha', 'sahan', 'sahip', 'sahil', 'sahne', 'shakespeare',
        'vites', 'vitesi', 'viteste', 'vitesler', 'favori', 'favorim', 'favorisi',
        'aroma', 'aromalı', 'abide', 'abidesi', 'penaltı', 'tablet', 'tableti',
        'servet', 'serveti', 'servete', 'meme', 'memeli', 'memeler', 'memeleri',
        'pasta', 'maske', 'beste', 'deste', 'banka', 'hasta', 'posta', 'usta', 'barem',
        'birde', 'vadi', 'vadisi', 'vadide', 'vadinin', 'vadiler',
        'momentum', 'momentumu', 'momentumunu', 'momentumun', 'momentuma'
    ]);

    // Multi-word phrases applied first (longest / most specific first).
    const PHRASE_LEXICON = [
        ['grand theft auto', 'grend teft oto'],
        ['counter-strike', 'kauntır strayk'],
        ['counter strike', 'kauntır strayk'],
        ['champions league', 'şampiyonlar ligi'],
        ['premier league', 'prömiyer lig'],
        ['europa league', 'avrupa ligi'],
        ['super bowl', 'süpır bovl'],
        ['world cup', 'dünya kupası'],
        ['after effects', 'aftır efekts'],
        ['unreal engine', 'anriıl encin'],
        ['machine learning', 'meşin lörning'],
        ['deep learning', 'dip lörning'],
        ['ray tracing', 'rey treysing'],
        ['path tracing', 'pet treysing'],
        ['motion capture', 'moşın kepçır'],
        ['green screen', 'grin skrin'],
        ['blue screen', 'blu skrin'],
        ['stop motion', 'stop moşın'],
        ['stop-motion', 'stop moşın'],
        ['slow motion', 'slov moşın'],
        ['slow-motion', 'slov moşın'],
        ['time-lapse', 'taym leps'],
        ['time lapse', 'taym leps'],
        ['real-time', 'riıl taym'],
        ['real time', 'riıl taym'],
        ['open-source', 'opın sors'],
        ['open source', 'opın sors'],
        ['voice-over', 'voys ovır'],
        ['voice over', 'voys ovır'],
        ['star wars', 'star vors'],
        ['star trek', 'star trek'],
        ['battlestar galactica', 'betılstar galaktika'],
        ['spider-man', 'spaydırmen'],
        ['spider man', 'spaydırmen'],
        ['iron man', 'ayrın men'],
        ['iron giant', 'ayrın caynt'],
        ['ray gunn', 'rey gan'],
        ['ray gun', 'rey gan'],
        ['top gun', 'tap gan'],
        ['james gunn', 'ceyms gan'],
        ['machine gun', 'meşin gan'],
        ['stun gun', 'stan gan'],
        ['water gun', 'votır gan'],
        ['portal gun', 'portıl gan'],
        ['nerf gun', 'nörf gan'],
        ['rail gun', 'reyl gan'],
        ['gravity gun', 'greviti gan'],
        ['ray charles', 'rey çarls'],
        ['ray bradbury', 'rey bredberi'],
        ['x-ray', 'eks rey'],
        ['blu-ray', 'blu rey'],
        ['game theory', 'geym tiyori'],
        ['film theory', 'film tiyori'],
        ['food theory', 'fud tiyori'],
        ['style theory', 'stayl tiyori'],
        ['theory verse', 'tiyori vörs'],
        ['mad pad', 'med ped'],
        ['mat pat', 'met pet'],
        ['pat chat', 'pet çet'],
        ['mad max', 'med meks'],
        ['ant-man', 'ent men'],
        ['ant man', 'ent men'],
        ['black lives matter', 'blek layvs metır'],
        ['me too', 'mi tu'],
        ['elden ring', 'eldın ring'],
        ['red dead redemption', 'red ded ridempşın'],
        ['red dead', 'red ded'],
        ['the last of us', 'dı lest of as'],
        ['last of us', 'lest of as'],
        ['god of war', 'gad of vor'],
        ['call of duty', 'kol of dyuti'],
        ['league of legends', 'lig of lecınds'],
        ['world of warcraft', 'vörld of vorkraft'],
        ['lord of the rings', 'lord of dı rings'],
        ['game of thrones', 'geym of trons'],
        ['harry potter', 'heri patır'],
        ['stranger things', 'streyncır tings'],
        ['breaking bad', 'breyking bed'],
        ['jurassic park', 'curasik park'],
        ['back to the future', 'bek tu dı fyuçır'],
        ['toy story', 'toy stori'],
        ['finding nemo', 'faynding nimo'],
        ['real madrid', 'real madrid'],
        ['atletico madrid', 'atletiko madrid'],
        ['fc barcelona', 'ef si barselona'],
        ['manchester united', 'mençestır yunaytıd'],
        ['manchester city', 'mençestır siti'],
        ['bayern munich', 'bayern münih'],
        ['paris saint-germain', 'pari sen jermen'],
        ['los angeles', 'los encılıs'],
        ['new york', 'nyu york'],
        ['san francisco', 'san fransisko'],
        ['las vegas', 'las vegas'],
        ['three-pointer', 'tri poyntır'],
        ['three pointer', 'tri poyntır'],
        ['slam dunk', 'slem dank'],
        ['buzzer beater', 'bazır bitır'],
        ['penalty shootout', 'penaltı şutaut'],
        ['free kick', 'fri kik'],
        ['red card', 'red kard'],
        ['yellow card', 'yelov kard'],
        ['hat-trick', 'het trik'],
        ['hat trick', 'het trik'],
        ['play-by-play', 'pley bay pley'],
        ['react native', 'riyekt neytiv'],
        ['next.js', 'nekst cey es'],
        ['node.js', 'nod cey es'],
        ['vue.js', 'vyu cey es'],
        ['three.js', 'tri cey es'],
        ['wi-fi', 'vayfay'],
        ['sci-fi', 'sayfay'],
        ['hi-fi', 'hayfay'],
        ['lo-fi', 'lofay'],
        ['x-men', 'eks men'],
        ['x-files', 'eks fayls'],
        ['t-rex', 'ti reks'],
        ['k-pop', 'key pop'],
        ['e-mail', 'i meyl'],
        ['co-op', 'ko op'],
        ['r&d', 'ar end di'],
        ['q&a', 'kyu end ey'],
        ['d&d', 'di end di'],
        ['at&t', 'ey ti end ti'],
        ['c++', 'si plas plas'],
        ['c#', 'si şarp'],
        ['f#', 'ef şarp'],
        ['.net', 'dat net']
    ];

    // Comprehensive English acronym/initialism lexicon (both word-like and letter-by-letter).
    const ACRONYM_LEXICON = {
        // Pronounceable acronyms
        NASA: 'nasa',
        NATO: 'nato',
        UNESCO: 'yunesko',
        UNICEF: 'yunisef',
        FIFA: 'fifa',
        UEFA: 'uyefa',
        FIBA: 'fiba',
        WADA: 'vada',
        ASAP: 'eysep',
        PIN: 'pin',
        SIM: 'sim',
        RAM: 'rem',
        ROM: 'rom',
        BIOS: 'bayos',
        UEFI: 'yuyefi',
        LAN: 'lan',
        WAN: 'van',
        WIFI: 'vayfay',
        MIDI: 'midi',
        ASCII: 'aski',
        JSON: 'ceysın',
        YAML: 'yamıl',
        TOML: 'tomıl',
        REGEX: 'receks',
        AJAX: 'eyceks',
        SAAS: 'sas',
        PAAS: 'pas',
        IAAS: 'ayas',
        CUDA: 'kuda',
        WASM: 'vazım',
        ONNX: 'oniks',
        YOLO: 'yolo',
        GOAT: 'got',
        FOMO: 'fomo',
        SWAT: 'svat',
        IMAX: 'aymeks',
        OLED: 'oled',
        QLED: 'kyuled',
        AMOLED: 'amoled',
        LASER: 'lazer',
        RADAR: 'radar',
        SONAR: 'sonar',
        SCUBA: 'skuba',
        MODEM: 'modem',
        CODEC: 'kodek',
        FLAC: 'flek',
        JPEG: 'ceypeg',
        JPG: 'ceypeg',
        WEBP: 'vebpi',
        AVIF: 'avif',
        GIF: 'gif',
        TIFF: 'tif',
        ZIP: 'zip',
        RAR: 'rar',
        EXE: 'ekze',
        WAV: 'vav',
        MOV: 'mov',
        RAW: 'rov',
        LED: 'led',
        MAC: 'mek',
        LOL: 'lol',
        HUD: 'had',
        PUBG: 'pabci',
        DOTA: 'dota',
        WOW: 'vov',
        VOD: 'vod',
        ISO: 'ayzo',
        DOM: 'dom',
        BOM: 'bom',
        SHA: 'şa',
        CRUD: 'krad',
        REST: 'rest',
        VAR: 'var',
        WETA: 'veta',
        NASCAR: 'naskar',
        LORA: 'lora',
        QLORA: 'kyulora',
        CLIP: 'klip',
        SOTA: 'sota',
        RAG: 'reg',
        ROPE: 'rop',
        LUFS: 'lufs',
        ASIO: 'azyo',
        ALSA: 'alsa',
        CUDA: 'kuda',
        ROCM: 'rok em',
        VULKAN: 'vulkan',
        ACES: 'eysis',
        // Spelled-out / hybrid acronyms
        AI: 'ey ay',
        AGI: 'ey ci ay',
        ASI: 'ey es ay',
        ML: 'em el',
        DL: 'di el',
        NLP: 'en el pi',
        NLU: 'en el yu',
        LLM: 'el el em',
        VLM: 'vi el em',
        GPT: 'ci pi ti',
        TTS: 'ti ti es',
        STT: 'es ti ti',
        ASR: 'ey es ar',
        VAD: 'vi ey di',
        DSP: 'di es pi',
        API: 'ey pi ay',
        SDK: 'es di key',
        CLI: 'si el ay',
        GUI: 'ci yu ay',
        IDE: 'ay di i',
        UI: 'yu ay',
        UX: 'yu eks',
        SQL: 'es kyu el',
        NOSQL: 'no es kyu el',
        MYSQL: 'may es kyu el',
        HTML: 'eyç ti em el',
        CSS: 'si es es',
        HTTP: 'eyç ti ti pi',
        HTTPS: 'eyç ti ti pi es',
        URL: 'yu ar el',
        URI: 'yu ar ay',
        DNS: 'di en es',
        VPN: 'vi pi en',
        SSH: 'es es eyç',
        SSL: 'es es el',
        TLS: 'ti el es',
        TCP: 'ti si pi',
        UDP: 'yu di pi',
        FTP: 'ef ti pi',
        IP: 'ay pi',
        OS: 'o es',
        IOS: 'ay o es',
        MACOS: 'mek o es',
        CPU: 'si pi yu',
        GPU: 'ci pi yu',
        TPU: 'ti pi yu',
        NPU: 'en pi yu',
        APU: 'ey pi yu',
        PSU: 'pi es yu',
        VRM: 'vi ar em',
        PCB: 'pi si bi',
        SSD: 'es es di',
        HDD: 'eyç di di',
        NVME: 'en vi em i',
        USB: 'yu es bi',
        HDMI: 'eyç di em ay',
        LCD: 'el si di',
        CRT: 'si ar ti',
        HDR: 'eyç di ar',
        SDR: 'es di ar',
        HDRI: 'eyç di ar ay',
        VFX: 'vi ef eks',
        SFX: 'es ef eks',
        CG: 'si ci',
        CGI: 'si ci ay',
        FPS: 'ef pi es',
        TPS: 'ti pi es',
        RTS: 'ar ti es',
        RPG: 'ar pi ci',
        MMO: 'em em o',
        MMORPG: 'em em o ar pi ci',
        DLC: 'di el si',
        NPC: 'en pi si',
        PVP: 'pi vi pi',
        PVE: 'pi vi i',
        HP: 'eyç pi',
        XP: 'eks pi',
        DPS: 'di pi es',
        RNG: 'ar en ci',
        FOV: 'ef o vi',
        LOD: 'el o di',
        PBR: 'pi bi ar',
        DLSS: 'di el es es',
        FSR: 'ef es ar',
        RTX: 'ar ti eks',
        GTX: 'ci ti eks',
        AMD: 'ey em di',
        IBM: 'ay bi em',
        ARM: 'arm',
        PDF: 'pi di ef',
        PNG: 'pi en ci',
        SVG: 'es vi ci',
        AVI: 'ey vi ay',
        MKV: 'em key vi',
        APK: 'ey pi key',
        DMG: 'di em ci',
        EXR: 'i eks ar',
        FBX: 'ef bi eks',
        OBJ: 'o bi cey',
        GLTF: 'ci el ti ef',
        USDZ: 'yu es di zi',
        VDB: 'vi di bi',
        LUT: 'lat',
        ILM: 'ay el em',
        NBA: 'en bi ey',
        WNBA: 'dabılyu en bi ey',
        NCAA: 'en si ey ey',
        NFL: 'en ef el',
        NHL: 'en eyç el',
        MLB: 'em el bi',
        MLS: 'em el es',
        UFC: 'yu ef si',
        WWE: 'dabılyu dabılyu i',
        UCL: 'yu si el',
        EPL: 'i pi el',
        MVP: 'em vi pi',
        VIP: 'vi ay pi',
        CEO: 'si i o',
        CTO: 'si ti o',
        CFO: 'si ef o',
        COO: 'si o o',
        CMO: 'si em o',
        HR: 'eyç ar',
        PR: 'pi ar',
        QA: 'kyu ey',
        DIY: 'di ay vay',
        FAQ: 'ef ey kyu',
        TBA: 'ti bi ey',
        TBD: 'ti bi di',
        FYI: 'ef vay ay',
        IMO: 'ay em o',
        IMHO: 'ay em eyç o',
        BTW: 'bi ti dabılyu',
        OMG: 'o em ci',
        WTF: 'dabılyu ti ef',
        AFK: 'ey ef key',
        POV: 'pi o vi',
        IRL: 'ay ar el',
        ASMR: 'ey es em ar',
        DM: 'di em',
        PM: 'pi em',
        AM: 'ey em',
        PC: 'pi si',
        TV: 'ti vi',
        DVD: 'di vi di',
        CD: 'si di',
        DJ: 'di cey',
        MC: 'em si',
        VHS: 'vi eyç es',
        VCR: 'vi si ar',
        VR: 'vi ar',
        AR: 'ey ar',
        XR: 'eks ar',
        MR: 'em ar',
        BPM: 'bi pi em',
        EDM: 'i di em',
        OST: 'o es ti',
        MV: 'em vi',
        FBI: 'ef bi ay',
        CIA: 'si ay ey',
        NSA: 'en es ey',
        FDA: 'ef di ey',
        CDC: 'si di si',
        WHO: 'dabılyu eyç o',
        EU: 'i yu',
        UK: 'yu key',
        US: 'yu es',
        USA: 'yu es ey',
        NYC: 'en vay si',
        LA: 'el ey',
        DC: 'di si',
        SF: 'es ef',
        DNA: 'di en ey',
        RNA: 'ar en ey',
        MRI: 'em ar ay',
        IQ: 'ay kyu',
        EQ: 'i kyu',
        ADHD: 'ey di eyç di',
        PTSD: 'pi ti es di',
        OCD: 'o si di',
        IPO: 'ay pi o',
        GDP: 'ci di pi',
        ETF: 'i ti ef',
        NFT: 'en ef ti',
        BTC: 'bi ti si',
        ETH: 'i ti eyç',
        USD: 'yu es di',
        EUR: 'yuro',
        GBP: 'ci bi pi',
        ESPN: 'i es pi en',
        CNN: 'si en en',
        BBC: 'bi bi si',
        HBO: 'eyç bi o',
        AMC: 'ey em si',
        FX: 'ef eks',
        MTV: 'em ti vi',
        SNL: 'es en el',
        MCU: 'em si yu',
        DCU: 'di si yu',
        LOTR: 'el o ti ar',
        GTA: 'ci ti ey',
        COD: 'si o di',
        CSGO: 'si es go',
        EA: 'i ey',
        LG: 'el ci',
        BMW: 'bi em dabılyu',
        VW: 'vi dabılyu',
        AMG: 'ey em ci',
        SUV: 'es yu vi',
        EV: 'i vi',
        ABS: 'ey bi es',
        GPS: 'ci pi es',
        RGB: 'ar ci bi',
        CMYK: 'si em vay key',
        OCR: 'o si ar',
        QR: 'kyu ar',
        NFC: 'en ef si',
        LTE: 'el ti i',
        OTP: 'o ti pi',
        XSS: 'eks es es',
        DDOS: 'di dos',
        ORM: 'o ar em',
        CDN: 'si di en',
        AWS: 'ey dabılyu es',
        GCP: 'ci si pi',
        VPS: 'vi pi es',
        VM: 'vi em',
        WSL: 'dabılyu es el',
        NPM: 'en pi em',
        JSX: 'cey es eks',
        TSX: 'ti es eks',
        EOF: 'i o ef',
        UTF: 'yu ti ef',
        AES: 'ey i es',
        RSA: 'ar es ey',
        JWT: 'cey dabılyu ti',
        OAUTH: 'o ot',
        MCP: 'em si pi',
        SIMD: 'es ay em di',
        AVX: 'ey vi eks',
        GLSL: 'ci el es el',
        HLSL: 'eyç el es el',
        WGSL: 'dabılyu ci es el',
        LLVM: 'el el vi em',
        XLR: 'eks el ar',
        NDI: 'en di ay',
        SDI: 'es di ay',
        DAW: 'di ey dabılyu',
        VST: 'vi es ti',
        NLE: 'en el i',
        VAE: 'vi ey i',
        GAN: 'gen',
        DDPM: 'di di pi em',
        CFG: 'si ef ci',
        MMLU: 'em em el yu',
        RLHF: 'ar el eyç ef',
        DPO: 'di pi o',
        PPO: 'pi pi o',
        SFT: 'es ef ti',
        MOE: 'em o i',
        KV: 'key vi',
        PHD: 'pi eyç di',
        MSI: 'em es ay',
        DJI: 'di cey ay',
        JBL: 'cey bi el',
        XBOX: 'eksboks',
        CS: 'si es',
        JS: 'cey es',
        TS: 'ti es',
        PY: 'pi vay',
        C4D: 'si dört di',
        UE: 'yu i',
        AIX: 'ey ay eks'
    };

    // High-frequency English brands, tech, gaming, VFX, cinema, sports, and YouTube terms
    // that have no conflicting native Turkish homograph.
    const ENGLISH_WORD_LEXICON = {
        // Platforms, AI & Big Tech
        youtube: 'yutub',
        youtuber: 'yutubır',
        youtubers: 'yutubırs',
        google: 'gugıl',
        chrome: 'krom',
        chromium: 'kromyum',
        apple: 'epıl',
        iphone: 'ayfon',
        ipad: 'ayped',
        ipod: 'aypod',
        imac: 'aymek',
        macbook: 'mekbuk',
        airpods: 'eyırpodz',
        airdrop: 'eyırdrop',
        icloud: 'ayklaud',
        microsoft: 'maykrosoft',
        windows: 'vindovs',
        linux: 'linuks',
        ubuntu: 'ubuntu',
        android: 'endroyd',
        nvidia: 'envidya',
        geforce: 'cifors',
        intel: 'intel',
        ryzen: 'rayzın',
        radeon: 'reydiyon',
        qualcomm: 'kualkom',
        snapdragon: 'snepdregın',
        playstation: 'pleysteyşın',
        xbox: 'eksboks',
        nintendo: 'nintendo',
        switch: 'sviç',
        steam: 'stiim',
        twitch: 'tviç',
        discord: 'diskord',
        tiktok: 'tiktok',
        whatsapp: 'vatsap',
        facebook: 'feysbuk',
        twitter: 'tivitır',
        reddit: 'redit',
        netflix: 'netfliks',
        disney: 'dizni',
        marvel: 'marvıl',
        avengers: 'evencırs',
        minecraft: 'maynkraft',
        fortnite: 'fortnayt',
        cyberpunk: 'saybırpank',
        skyrim: 'skayrim',
        witcher: 'viçır',
        hogwarts: 'hogvarts',
        spotify: 'spotifay',
        soundcloud: 'saundklaud',
        amazon: 'amazon',
        tesla: 'tesla',
        spacex: 'speyseks',
        starlink: 'starlink',
        chatgpt: 'çet ci pi ti',
        openai: 'opın ey ay',
        claude: 'klod',
        gemini: 'cemini',
        deepseek: 'dipsik',
        anthropic: 'antropik',
        midjourney: 'midcörni',
        perplexity: 'pörpleksiti',
        copilot: 'kopaylıt',
        hugging: 'haging',
        huggingface: 'haging feys',
        github: 'git hab',
        gitlab: 'gitleb',
        bitbucket: 'bitbakıt',
        vercel: 'vörsıl',
        netlify: 'netlifay',
        cloudflare: 'klaudfleyr',
        firebase: 'fayırbeys',
        supabase: 'supabeys',
        stripe: 'strayp',
        paypal: 'peypal',
        shopify: 'şopifay',
        wordpress: 'vördpres',
        figma: 'figma',
        canva: 'kanva',
        notion: 'noşın',
        slack: 'slek',
        teams: 'tiims',
        skype: 'skayp',
        // Programming & CS
        python: 'paytın',
        javascript: 'cavaskript',
        typescript: 'taypskript',
        java: 'cava',
        rust: 'rast',
        swift: 'svift',
        kotlin: 'kotlin',
        react: 'riyekt',
        angular: 'engyulır',
        svelte: 'svelt',
        docker: 'dakır',
        kubernetes: 'kubernetis',
        webpack: 'vebpek',
        vite: 'vit',
        electron: 'elektron',
        webgpu: 'veb ci pi yu',
        webgl: 'veb ci el',
        webrtc: 'veb ar ti si',
        websocket: 'vebsoket',
        localhost: 'lokalhost',
        backend: 'bekend',
        frontend: 'frontend',
        fullstack: 'fulstek',
        database: 'deytabeys',
        dataset: 'deytaset',
        datasets: 'deytasets',
        server: 'sörvır',
        servers: 'sörvırs',
        client: 'klaynt',
        cloud: 'klaud',
        framework: 'freymvörk',
        library: 'laybrıri',
        software: 'softveyr',
        hardware: 'hardveyr',
        firmware: 'förmveyr',
        pipeline: 'payplayn',
        workflow: 'vörkflov',
        benchmark: 'bençmark',
        overclock: 'ovırklok',
        bluetooth: 'blutut',
        ethernet: 'eternet',
        browser: 'brauzır',
        plugin: 'plagin',
        plugins: 'plagins',
        widget: 'vicıt',
        toggle: 'togıl',
        slider: 'slaydır',
        popup: 'papap',
        overlay: 'ovırley',
        layout: 'leyaut',
        canvas: 'kenvıs',
        viewport: 'vyuport',
        checkpoint: 'çekpoynt',
        finetune: 'fayntyun',
        inference: 'infırıns',
        latency: 'leytınsi',
        throughput: 'truput',
        quantization: 'kuantizeyşın',
        embedding: 'embeding',
        embeddings: 'embedings',
        transformer: 'transformır',
        attention: 'etenşın',
        diffusion: 'difyujın',
        vocoder: 'vokodır',
        whisper: 'vispır',
        pyannote: 'payenot',
        wespeaker: 'vispikır',
        supertonic: 'süpırtonik',
        ecapa: 'ekapa',
        token: 'tokın',
        tokens: 'tokıns',
        agent: 'eycınt',
        agents: 'eycıntlar',
        update: 'apdeyt',
        upgrade: 'apgreyd',
        downgrade: 'davngreyd',
        feedback: 'fidbek',
        download: 'daunlod',
        upload: 'aplod',
        backup: 'bekap',
        debug: 'dibag',
        deploy: 'diploy',
        commit: 'komit',
        branch: 'brenç',
        merge: 'mörc',
        cache: 'keş',
        thread: 'tred',
        threads: 'treds',
        kernel: 'körnıl',
        shader: 'şeydır',
        shaders: 'şeydırs',
        // VFX, Cinema, 3D & Creative
        disney: 'dizni',
        pixar: 'piksar',
        marvel: 'marvıl',
        avengers: 'evencırs',
        endgame: 'end geym',
        thanos: 'tanos',
        spiderman: 'spaydırmen',
        batman: 'betmen',
        superman: 'süpermen',
        deadpool: 'dedpul',
        wolverine: 'vulvırin',
        ironman: 'ayrınmen',
        gotham: 'gotım',
        hogwarts: 'hogvorts',
        hollywood: 'halivud',
        unreal: 'anriıl',
        unity: 'yuniti',
        blender: 'blendır',
        houdini: 'hudini',
        maya: 'maya',
        nuke: 'nyuk',
        cinema: 'sinema',
        premiere: 'prömiyer',
        photoshop: 'fotoşop',
        illustrator: 'ilüstreytır',
        lightroom: 'laytrum',
        davinci: 'davinçi',
        corel: 'korel',
        coreldraw: 'korel dro',
        draw: 'dro',
        show: 'şov',
        flow: 'flov',
        glow: 'glov',
        view: 'vyu',
        adobe: 'adobi',
        render: 'rendır',
        rendering: 'rendıring',
        keyframe: 'kifreym',
        keyframes: 'kifreyms',
        compositing: 'kompoziting',
        composite: 'kompozit',
        tracking: 'treking',
        lighting: 'layting',
        texture: 'teksçır',
        textures: 'teksçırs',
        modeling: 'madeling',
        rigging: 'riging',
        mocap: 'mokep',
        rotobrush: 'rotobraş',
        wireframe: 'vayırfreym',
        subsurface: 'sabsörfıs',
        scattering: 'sketıring',
        frame: 'freym',
        frames: 'freyms',
        framerate: 'freymreyt',
        scene: 'sin',
        scenes: 'sins',
        scale: 'skeyl',
        layer: 'leyır',
        layers: 'leyırs',
        brush: 'braş',
        mesh: 'meş',
        zoom: 'zum',
        loop: 'lup',
        spoiler: 'spoylır',
        spoilers: 'spoylırs',
        trailer: 'treylır',
        teaser: 'tizır',
        sequel: 'sikvıl',
        prequel: 'prikvıl',
        remake: 'rimeyk',
        reboot: 'ribut',
        soundtrack: 'saundtrek',
        voiceover: 'voysovır',
        storyboard: 'storibord',
        showrunner: 'şovranır',
        blockbuster: 'blakbastır',
        cameo: 'kameo',
        franchise: 'frençayz',
        footage: 'futıc',
        cutscene: 'katsin',
        cutscenes: 'katsins',
        cgi: 'si ci ay',
        vfx: 'vi ef eks',
        sfx: 'es ef eks',
        weta: 'veta',
        lucasfilm: 'lukasfilm',
        paramount: 'paramount',
        warner: 'vornır',
        dreamworks: 'drimvörks',
        lionsgate: 'layınsgeyt',
        // Gaming & Esports
        minecraft: 'maynkraft',
        fortnite: 'fortnayt',
        valorant: 'valorant',
        overwatch: 'ovırvaç',
        cyberpunk: 'saybırpank',
        skyrim: 'skayrim',
        witcher: 'viçır',
        zelda: 'zelda',
        pokemon: 'pokemon',
        roblox: 'robloks',
        blizzard: 'blizırd',
        ubisoft: 'yubisoft',
        rockstar: 'rakstar',
        bethesda: 'betezda',
        valve: 'velv',
        capcom: 'kepkom',
        gameplay: 'geympley',
        playthrough: 'pleytru',
        walkthrough: 'voktru',
        speedrun: 'spidran',
        hitbox: 'hitboks',
        hitboxes: 'hitbokses',
        bossfight: 'bosfayt',
        esports: 'i sports',
        ragequit: 'reyc kuit',
        respawn: 'rispon',
        spawn: 'spon',
        loot: 'lut',
        quest: 'kuest',
        raid: 'reyd',
        guild: 'gild',
        patch: 'peç',
        glitch: 'gliç',
        nerf: 'nörf',
        buff: 'baf',
        clutch: 'klaç',
        noob: 'nub',
        controller: 'kontrolır',
        joystick: 'coystik',
        headset: 'hedset',
        webcam: 'vebkem',
        // YouTube & Creator vocabulary
        podcast: 'podkest',
        livestream: 'layvstrim',
        stream: 'strim',
        streamer: 'strimır',
        streamers: 'strimırs',
        channel: 'çenıl',
        subscribe: 'sabskrayb',
        patreon: 'petriyon',
        merch: 'mörç',
        thumbnail: 'tamneyl',
        thumbnails: 'tamneyls',
        clickbait: 'klikbeyt',
        highlight: 'haylayt',
        highlights: 'haylayts',
        intro: 'intro',
        outro: 'autro',
        vlog: 'vlog',
        vlogger: 'vlogır',
        corridor: 'koridor',
        mrbeast: 'mistır bist',
        pewdiepie: 'pyudipay',
        veritasium: 'veritezyum',
        vsauce: 'visos',
        fireship: 'fayırşip',
        // Sports (Basketball & Football / Global leagues & players)
        playoff: 'pleyof',
        playoffs: 'pleyofs',
        dunk: 'dank',
        touchdown: 'taçdavn',
        quarterback: 'kuartırbek',
        halftime: 'halftaym',
        overtime: 'ovırtaym',
        rebound: 'ribaund',
        dribbling: 'dribling',
        goalkeeper: 'golkipır',
        lakers: 'leykırs',
        celtics: 'seltiks',
        warriors: 'voriyırs',
        bulls: 'buls',
        knicks: 'niks',
        bucks: 'baks',
        nuggets: 'nagıts',
        heat: 'hit',
        suns: 'sans',
        mavericks: 'mevriks',
        clippers: 'klipırs',
        rockets: 'rakıts',
        spurs: 'spörs',
        thunder: 'tandır',
        timberwolves: 'timbırvulvs',
        sixers: 'siksırs',
        raptors: 'reptırs',
        pacers: 'peysırs',
        hawks: 'hoks',
        hornets: 'hornıts',
        pistons: 'pistıns',
        grizzlies: 'grizlis',
        pelicans: 'pelikıns',
        blazers: 'bleyzırs',
        chelsea: 'çelsi',
        arsenal: 'arsenal',
        liverpool: 'livırpul',
        manchester: 'mençestır',
        tottenham: 'totnım',
        newcastle: 'nyukasıl',
        everton: 'evırtın',
        aston: 'astın',
        barcelona: 'barselona',
        madrid: 'madrid',
        bayern: 'bayern',
        juventus: 'yuventus',
        lebron: 'lebron',
        curry: 'köri',
        jordan: 'cordın',
        kobe: 'kobi',
        jokic: 'yokiç',
        doncic: 'donçiç',
        wembanyama: 'vembanyama',
        giannis: 'yanis',
        durant: 'dürent',
        tatum: 'teytım',
        mbappe: 'embape',
        haaland: 'haland',
        bellingham: 'belingım',
        vinicius: 'vinisyus',
        // Hardware / Camera / Audio brands
        logitech: 'locitek',
        razer: 'reyzır',
        corsair: 'korseyr',
        steelseries: 'stil siris',
        hyperx: 'haypıreks',
        elgato: 'elgato',
        shure: 'şur',
        sennheiser: 'senhayzır',
        bose: 'boz',
        gopro: 'gopro',
        fujifilm: 'fucifilm',
        hasselblad: 'hasılblad',
        dolby: 'dolbi',
        atmos: 'atmos',
        xiaomi: 'şaomi',
        huawei: 'huavey',
        // Common people/names in film/tech videos
        spielberg: 'spilbörg',
        nolan: 'nolın',
        cameron: 'kemırın',
        tarantino: 'tarantino',
        scorsese: 'skorsezi',
        fincher: 'finçır',
        villeneuve: 'vilnöv',
        kubrick: 'kyubrik',
        hitchcock: 'hiçkok',
        miyazaki: 'miyazaki',
        tippett: 'tipıt',
        aitken: 'eytkın',
        wren: 'ren',
        zuckerberg: 'zakırbörg',
        bezos: 'bezos',
        gates: 'geyts',
        jobs: 'cabs',
        altman: 'altmın',
        musk: 'mask',
        matthew: 'metyu',
        mcconaughey: 'mıkonahi',
        conaughey: 'konahi',
        vancouver: 'venkuvır',
        hawaii: 'havayi',
        hawaiian: 'havayin',
        // High-frequency English words frequently left untranslated in Turkish YouTube subtitles
        united: 'yunaytıd',
        shadow: 'şedov',
        shadows: 'şedovs',
        machine: 'meşin',
        character: 'kerıktır',
        characters: 'kerıktırs',
        motion: 'moşın',
        action: 'ekşın',
        reaction: 'riyekşın',
        animation: 'enimeyşın',
        simulation: 'simyuleyşın',
        resolution: 'rezoluşın',
        production: 'prodakşın',
        generation: 'cenıreyşın',
        direction: 'dayrekşın',
        edition: 'edişın',
        version: 'vörjın',
        vision: 'vijın',
        mission: 'mişın',
        session: 'seşın',
        fusion: 'fyujın',
        collision: 'kolijın',
        explosion: 'eksplojın',
        illusion: 'ilujın',
        feature: 'fiçır',
        features: 'fiçırs',
        creature: 'kriçır',
        creatures: 'kriçırs',
        visual: 'vijual',
        virtual: 'vörçual',
        digital: 'dicitıl',
        original: 'oricinıl',
        special: 'speşıl',
        official: 'ofişıl',
        awesome: 'osım',
        amazing: 'emeyzing',
        incredible: 'inkredıbıl',
        insane: 'inseyn',
        crazy: 'kreyzi',
        copyright: 'kopirayt',
        subscriber: 'sabskraybır',
        subscribers: 'sabskraybırs',
        budget: 'bacıt',
        gadget: 'gecıt',
        gadgets: 'gecıts',
        backstage: 'beksteyc',
        breakdown: 'breykdavn',
        throwback: 'trovbek',
        flashback: 'fleşbek',
        comeback: 'kambek',
        knockout: 'nakaut',
        kickoff: 'kikof',
        lockdown: 'lakdavn',
        showdown: 'şovdavn',
        crossover: 'krosovır',
        spinoff: 'spinof',
        cliffhanger: 'klifhengır',
        twist: 'tvist',
        hype: 'hayp',
        vibe: 'vayb',
        vibes: 'vaybs',
        cringe: 'krinc',
        memes: 'miims',
        challenge: 'çelınc',
        prank: 'prenk',
        review: 'rivyu',
        unboxing: 'anboksing',
        setup: 'setap',
        gear: 'giyır',
        tech: 'tek',
        specs: 'speks',
        display: 'displey',
        screen: 'skrin',
        wireless: 'vayırles',
        charger: 'çarcır',
        keyboard: 'kibord',
        mouse: 'maus',
        trackpad: 'trekped',
        touchscreen: 'taçskrin',
        laptop: 'leptop',
        desktop: 'desktop',
        smartphone: 'smartfon',
        headphone: 'hedfon',
        headphones: 'hedfons',
        earbuds: 'iyırbads',
        speaker: 'spikır',
        speakers: 'spikırs',
        microphone: 'maykrofon',
        subwoofer: 'sabvufır',
        soundbar: 'saundbar',
        station: 'steyşın',
        engine: 'encin',
        studio: 'stüdyo',
        studios: 'stüdyos',
        monica: 'monika',
        ragnarok: 'ragnarök',
        incredibles: 'inkredıbıls',
        // High-frequency English person names (fallback when AI phonetics is off or omitted)
        simon: 'saymın',
        brad: 'bred',
        bird: 'börd',
        michael: 'maykıl',
        david: 'deyvid',
        james: 'ceyms',
        george: 'corc',
        charles: 'çarls',
        chris: 'kris',
        christopher: 'kristofır',
        jason: 'ceysın',
        ryan: 'rayın',
        brian: 'brayın',
        bryan: 'brayın',
        justin: 'castın',
        joshua: 'coşua',
        josh: 'coş',
        joseph: 'cozıf',
        jonathan: 'conatın',
        john: 'con',
        johnny: 'coni',
        jack: 'cek',
        jake: 'ceyk',
        jacob: 'ceykıb',
        andrew: 'endru',
        anthony: 'entoni',
        matthew: 'metyu',
        daniel: 'denyıl',
        stephen: 'stivın',
        steven: 'stivın',
        steve: 'stiv',
        richard: 'riçırd',
        edward: 'edvırd',
        william: 'vilyım',
        robert: 'rabırt',
        thomas: 'tamıs',
        patrick: 'petrik',
        scott: 'skat',
        bruce: 'brus',
        wayne: 'veyn',
        peter: 'pitır',
        paul: 'pol',
        luke: 'luk',
        henry: 'henri',
        harry: 'heri',
        charlie: 'çarli',
        eddie: 'edi',
        jimmy: 'cimi',
        jerry: 'ceri',
        jeff: 'cef',
        joe: 'co',
        joey: 'coi',
        rachel: 'reyçıl',
        sarah: 'sera',
        jessica: 'cesika',
        jennifer: 'cenifır',
        emily: 'emili',
        ashley: 'eşli',
        taylor: 'teylır',
        tyler: 'taylır',
        kyle: 'kayl',
        dylan: 'dilın',
        ethan: 'itın',
        logan: 'logın',
        owen: 'ovın',
        aaron: 'erın',
        nathan: 'neytın',
        caleb: 'keylıb',
        isaac: 'ayzık',
        elijah: 'ilayca',
        gabriel: 'geybriyıl',
        samuel: 'semyuel',
        benjamin: 'bencımin',
        nicholas: 'nikolıs',
        charlotte: 'şarlot',
        chloe: 'kloi',
        claire: 'kleyr',
        grace: 'greys',
        hannah: 'hena',
        katherine: 'ketrin',
        kate: 'keyt',
        katie: 'keyti',
        lauren: 'lorın',
        megan: 'megın',
        nicole: 'nikol',
        olivia: 'olivya',
        sophie: 'sofi',
        scarlett: 'skarlıt',
        michelle: 'mişel',
        // High-precision overrides for words mispronounced by raw CMU/G2P
        blood: 'blad',
        black: 'blek',
        chuck: 'çak',
        moore: 'mur',
        moor: 'mur',
        war: 'vor',
        wars: 'vors',
        peacock: 'pikok',
        murphy: 'mörfi',
        nicholson: 'nikılsın',
        gerwig: 'görvig',
        hirschfeld: 'hörşfeld',
        kurosawa: 'kurosava',
        ewok: 'ivok',
        ewoks: 'ivoks',
        jedi: 'ceday',
        jedis: 'cedays',
        sith: 'sit',
        siths: 'sits',
        padawan: 'padavan',
        padawans: 'padavans',
        lightsaber: 'laytseybır',
        lightsabers: 'laytseybırs',
        palpatine: 'palpatin',
        coruscant: 'korusant',
        chewbacca: 'çubaka',
        wookiee: 'vuki',
        wookiees: 'vukis',
        christmas: 'krismıs',
        jaws: 'coz',
        cylon: 'saylon',
        cylons: 'saylons',
        caprica: 'kaprika',
        graystone: 'greyston',
        greystone: 'greyston',
        battlestar: 'betılstar',
        betlstar: 'betılstar',
        galactica: 'galaktika',
        stargate: 'stargeyt',
        beethoven: 'betoven',
        danielle: 'denyel',
        gabrielle: 'gebriyel',
        gabriella: 'gabriela',
        daniela: 'daniela',
        pauline: 'polin',
        justine: 'castin',
        roberta: 'roberta',
        laurence: 'lorıns',
        clementine: 'klementayn',
        aubuchon: 'obuşon',
        eick: 'ayk',
        zoe: 'zoi',
        lacy: 'leysi',
        will: 'vil',
        gunn: 'gan',
        railgun: 'reylgan',
        shotgun: 'şatgan',
        handgun: 'hendgan',
        minigun: 'minigan',
        theory: 'tiyori',
        theories: 'tiyoris',
        theoretical: 'tiyoretikıl',
        theoretically: 'tiyoretikıli',
        theorist: 'tiyorist',
        theorists: 'tiyorists',
        theology: 'tiyolıci',
        audio: 'odiyo',
        theater: 'tiyıtır',
        theatre: 'tiyıtır',
        geography: 'ciyogrıfi',
        geographic: 'ciyogrıfik',
        geology: 'ciyolıci',
        geologist: 'ciyolıcıst',
        geologists: 'ciyolıcısts',
        idea: 'aydiya',
        matpat: 'metpet',
        patchat: 'petçet',
        mad: 'med',
        pad: 'ped',
        stephanie: 'stefani',
        ollie: 'oli',
        chance: 'çens',
        beast: 'bist',
        mike: 'mayk',
        guy: 'gay',
        onlyfans: 'onlifens',
        snapchat: 'snepçet',
        spotlight: 'spotlayt'
    };

    // Numeric+unit patterns (applied BEFORE Turkish number expansion so "16GB'lık" -> "16 cigabaytlık").
    const TECH_UNIT_SPECS = [
        ['GHz', 'gigahertz', 'gi'],
        ['MHz', 'megahertz', 'gi'],
        ['kHz', 'kilohertz', 'gi'],
        ['Hz', 'hertz', 'gi'],
        ['TB', 'terabayt', 'g'],
        ['GB', 'cigabayt', 'g'],
        ['MB', 'megabayt', 'g'],
        ['KB', 'kilobayt', 'g'],
        ['PB', 'petabayt', 'g'],
        ['Gbps', 'cigabit', 'gi'],
        ['Mbps', 'megabit', 'gi'],
        ['Kbps', 'kilobit', 'gi'],
        ['fps', 'ef pi es', 'gi'],
        ['ms', 'milisaniye', 'g'],
        ['px', 'piksel', 'gi'],
        ['dB', 'desibel', 'g'],
        ['mph', 'mil saat', 'gi'],
        ['kph', 'kilometre saat', 'gi'],
        ['km\\/h', 'kilometre saat', 'gi'],
        ['km', 'kilometre', 'g'],
        ['cm', 'santimetre', 'g'],
        ['mm', 'milimetre', 'g'],
        ['kg', 'kilogram', 'g'],
        ['mg', 'miligram', 'g'],
        ['ml', 'mililitre', 'g'],
        ['kW', 'kilovat', 'g'],
        ['MW', 'megavat', 'g']
    ];
    // Exact phonologically valid Turkish agglutinative suffix grammar (harmonic back/front chains).
    // Enforces real Turkish slot order, buffer consonants (y/s/n), Fistikci Sahap consonant
    // assimilation (t/c after voiceless stops), and vowel harmony so native Turkish words never split.
    const TR_KI_END = 'ki(?:ler(?:i(?:n(?:i|e|de|den|in)|yle)?|e|de|den|le|in)?)?';
    const TR_BACK_PLURAL = `lar(?:` +
        `[ıu](?:n(?:[ıu]|a|da|dan|[ıu]n|da${TR_KI_END})|yla|d[ıu]r|yd[ıu]|ym[ıu]ş|ysa|yken)?|` +
        `[ıu]m(?:[ıu]z)?(?:[ıu]|a|da|dan|[ıu]n|la|da${TR_KI_END})?|` +
        `[ıu]n(?:[ıu]z)?(?:[ıu]|a|da|dan|[ıu]n|la|da${TR_KI_END})?|` +
        `a|da(?:${TR_KI_END})?|dan|la|ca|d[ıu]r|d[ıu]|m[ıu]ş|sa|ken` +
        `)?`;
    const TR_BACK_DERIV = `(?:(?:c|ç)[ıu]|l[ıu]|s[ıu]z)(?:l[ıu]k(?:ta|tan|taki|lar|ları|lara|larda|lardan)?|${TR_BACK_PLURAL}|n[ıu]n|n[ıu]|na|nda|ndan|y[ıu]|ya|yla|da(?:${TR_KI_END})?|dan|la|d[ıu]r|yd[ıu]|ym[ıu]ş|ysa)?|l[ıu]k(?:ta|tan|taki|lar|ları|lara|larda|lardan|t[ıu]r)?`;
    const TR_BACK_POSS3_VOWEL = `s[ıu](?:n(?:[ıu]|a|da|dan|[ıu]n|da${TR_KI_END})|yla|d[ıu]r|yd[ıu]|ym[ıu]ş|ysa|yken)?`;
    const TR_BACK_POSS_CONS = `[ıu](?:n(?:[ıu]|a|da|dan|[ıu]n|da${TR_KI_END})|yla|m(?:[ıu]z)?(?:[ıu]|a|da|dan|[ıu]n|la)?|n[ıu]z(?:[ıu]|a|da|dan|[ıu]n|la)?)`;
    const TR_BACK_CASE_STRONG = `da(?:${TR_KI_END})?|dan|ta(?:${TR_KI_END})?|tan|n[ıu]n|y[ıu](?:m|z)?|ya|yla|la|ca|ça|d[ıu]r|t[ıu]r|yd[ıu]|d[ıu]|t[ıu]|ym[ıu]ş|m[ıu]ş|ysa|sa|yken|ken`;
    const TR_BACK_CASE_WEAK = `[ıu]|a|[ıu]m|[ıu]n`;
    const TR_BACK_VERB = `la(?:mak|ma(?:y[ıa]|dan)?|y[ıa]p|yarak|d[ıu](?:m|n|k|n[ıu]z|lar)?|m[ıu]ş(?:t[ıu])?|yaca(?:k|ğ[ıu]m|ğ[ıu]n)|s[ıu]n|y[ıu]n|n(?:mak|d[ıu]|m[ıu]ş|[ıu]yor|acak|[ıu]r|an)?|t(?:mak|t[ıu]|[ıu]yor)?)|l[ıu]yor(?:um|sun|uz|lar|du)?`;

    const TR_FRONT_PLURAL = `ler(?:` +
        `[iü](?:n(?:[iü]|e|de|den|[iü]n|de${TR_KI_END})|yle|d[iü]r|yd[iü]|ym[iü]ş|yse|yken)?|` +
        `[iü]m(?:[iü]z)?(?:[iü]|e|de|den|[iü]n|le|de${TR_KI_END})?|` +
        `[iü]n(?:[iü]z)?(?:[iü]|e|de|den|[iü]n|le|de${TR_KI_END})?|` +
        `e|de(?:${TR_KI_END})?|den|le|ce|d[iü]r|d[iü]|m[iü]ş|se|ken` +
        `)?`;
    const TR_FRONT_DERIV = `(?:(?:c|ç)[iü]|l[iü]|s[iü]z)(?:l[iü]k(?:te|ten|teki|ler|leri|lere|lerde|lerden)?|${TR_FRONT_PLURAL}|n[iü]n|n[iü]|ne|nde|nden|y[iü]|ye|yle|de(?:${TR_KI_END})?|den|le|d[iü]r|yd[iü]|ym[iü]ş|yse)?|l[iü]k(?:te|ten|teki|ler|leri|lere|lerde|lerden|t[iü]r)?`;
    const TR_FRONT_POSS3_VOWEL = `s[iü](?:n(?:[iü]|e|de|den|[iü]n|de${TR_KI_END})|yle|d[iü]r|yd[iü]|ym[iü]ş|yse|yken)?`;
    const TR_FRONT_POSS_CONS = `[iü](?:n(?:[iü]|e|de|den|[iü]n|de${TR_KI_END})|yle|m(?:[iü]z)?(?:[iü]|e|de|den|[iü]n|le)?|n[iü]z(?:[iü]|e|de|den|[iü]n|le)?)`;
    const TR_FRONT_CASE_STRONG = `de(?:${TR_KI_END})?|den|te(?:${TR_KI_END})?|ten|n[iü]n|y[iü](?:m|z)?|ye|yle|le|ce|çe|d[iü]r|t[iü]r|yd[iü]|d[iü]|t[iü]|ym[iü]ş|m[iü]ş|yse|se|yken|ken`;
    const TR_FRONT_CASE_WEAK = `[iü]|e|[iü]m|[iü]n`;
    const TR_FRONT_VERB = `le(?:mek|me(?:y[ie]|den)?|yip|yerek|di(?:m|n|k|niz|ler)?|miş(?:ti)?|yece(?:k|ğim|ğin)|sin|yin|n(?:mek|di|miş|iyor|ecek|ir|en)?|t(?:mek|ti|iyor)?)|liyor(?:um|sun|uz|lar|du)?`;

    const TR_BACK_STRONG_RE = new RegExp(`^(?:${TR_BACK_PLURAL}|${TR_BACK_DERIV}|${TR_BACK_POSS3_VOWEL}|${TR_BACK_POSS_CONS}|${TR_BACK_CASE_STRONG}|${TR_BACK_VERB})$`);
    const TR_FRONT_STRONG_RE = new RegExp(`^(?:${TR_FRONT_PLURAL}|${TR_FRONT_DERIV}|${TR_FRONT_POSS3_VOWEL}|${TR_FRONT_POSS_CONS}|${TR_FRONT_CASE_STRONG}|${TR_FRONT_VERB})$`);
    const TR_BACK_WEAK_RE = new RegExp(`^(?:${TR_BACK_CASE_WEAK})$`);
    const TR_FRONT_WEAK_RE = new RegExp(`^(?:${TR_FRONT_CASE_WEAK})$`);

    const TR_VOWEL_END_RE = /[aeıioöuü]$/;
    const ENGLISH_STRONG_SIG_RE = /[wxq]|ch|sh|th|ph|ck|ee|oo|^cy[bcdfghjklmnpqrstvwxz]/;

    // Technical acronyms safe to match in mixed-case or lowercase without colliding with Turkish words
    const SAFE_MIXED_CASE_ACRONYMS = new Set([
        'VFX', 'SFX', 'CG', 'CGI', 'FPS', 'GPU', 'CPU', 'TPU', 'NPU', 'SSD', 'HDD', 'NVME',
        'HDMI', 'USB', 'HTML', 'CSS', 'HTTP', 'HTTPS', 'URL', 'DNS', 'VPN', 'SSH',
        'PDF', 'PNG', 'SVG', 'JPG', 'JPEG', 'WEBP', 'AVIF', 'MP3', 'MP4', 'MKV', 'AVI',
        'HDR', 'SDR', 'HDRI', 'EXR', 'FBX', 'GLTF', 'GLSL', 'HLSL', 'WGSL', 'WASM',
        'ONNX', 'CUDA', 'JSON', 'YAML', 'TOML', 'SQL', 'NOSQL', 'MYSQL', 'API', 'SDK',
        'CLI', 'GUI', 'IDE', 'LLM', 'GPT', 'TTS', 'STT', 'ASR', 'DSP', 'NLP',
        'DLSS', 'RTX', 'GTX', 'NBA', 'WNBA', 'NFL', 'NHL', 'MLB', 'UFC', 'WWE', 'UEFA',
        'FIFA', 'FIBA', 'NASA', 'NATO', 'OLED', 'QLED', 'AMOLED', 'WIFI', 'XBOX', 'PUBG',
        'NPC', 'RPG', 'MMO', 'MMORPG', 'DLC', 'PVP', 'PVE', 'FOV', 'PBR', 'CEO', 'CTO',
        'CFO', 'FBI', 'CIA', 'NSA', 'USA', 'NYC', 'DNA', 'RNA', 'MRI', 'ADHD', 'PTSD',
        'NFT', 'BTC', 'ETH', 'ESPN', 'CNN', 'BBC', 'HBO', 'MCU', 'DCU', 'GTA', 'BMW',
        'SUV', 'GPS', 'RGB', 'CMYK', 'OCR', 'NFC', 'LTE', 'CDN', 'AWS', 'GCP', 'VPS',
        'WSL', 'NPM', 'JSX', 'TSX', 'JWT', 'OAUTH', 'MCP', 'ASMR', 'POV', 'IRL', 'XLR'
    ]);

    // Unambiguous multi-char Turkish agglutinative suffixes safe for Pass 3 fuzzy G2P stems
    // (never matches English word endings like -e, -ie, -le, -se, -ine, -ken, -er, -a)
    const TR_G2P_UNAMBIGUOUS_SUFFIX_RE = new RegExp(
        `^(?:${TR_BACK_PLURAL}|${TR_FRONT_PLURAL}|${TR_BACK_VERB}|${TR_FRONT_VERB}|` +
        `(?:c|ç)[ıiuü](?:l[ıiuü]k|lar|ler|ları|leri)?|l[ıiuü]k(?:ta|te|tan|ten|lar|ler)?|` +
        `s[ıiuü]z(?:l[ıiuü]k)?|d[ae](?:${TR_KI_END})?|d[ae]n|t[ae](?:${TR_KI_END})?|t[ae]n|` +
        `n[ıiuü]n|yl[ae]|d[ıiuü]r|t[ıiuü]r)$`
    );

    function getLastTurkishVowelClass(str) {
        const s = String(str || '').toLowerCase();
        for (let i = s.length - 1; i >= 0; i -= 1) {
            const ch = s[i];
            if (ch === 'a' || ch === 'ı' || ch === 'o' || ch === 'u') return 'back';
            if (ch === 'e' || ch === 'i' || ch === 'ö' || ch === 'ü') return 'front';
        }
        return 'any';
    }

    /**
     * When a written foreign word ends in a vowel (e.g. "Jedi", "OpenAI", "Kawhi")
     * while its spoken Turkish form ends in glide consonant "-y" (e.g. "ceday", "kavay"),
     * Turkish writers often attach vowel-stem buffers ("Jedi'yi", "Jedi'nin") and
     * written-vowel harmony ("Jedi'ler", "Jedi'ye"). Strip duplicate buffer y/n and
     * harmonize the suffix to the spoken stem's actual Turkish vowel class.
     */
    function adaptWrittenVowelToSpokenYSuffix(writtenBase, spokenBase, trSuf) {
        if (!writtenBase || !spokenBase || !trSuf) return trSuf;
        const wLower = String(writtenBase).toLocaleLowerCase('tr-TR');
        if (!/[aeıioöuü]$/i.test(wLower)) return trSuf;
        if (!/[aeıioöuü]y$/.test(spokenBase)) return trSuf;

        let adjusted = trSuf.replace(/^y(?=[aeıioöuü]|d[ıiuü]|m[ıiuü]ş|s[ae]|ken)/, '');
        if (/^n[ıiuü]n(?:$|ki)/.test(adjusted)) {
            adjusted = adjusted.slice(1);
        }

        const wCls = getLastTurkishVowelClass(wLower);
        const pCls = getLastTurkishVowelClass(spokenBase);
        if (wCls !== 'any' && pCls !== 'any' && wCls !== pCls) {
            // Preserve invariable Turkish "-ki" relativizer ("cedayınki", "cedaydakiler")
            const kiIdx = adjusted.search(/ki(?:ler[a-zçğıöşü]*)?$/);
            let head = kiIdx >= 0 ? adjusted.slice(0, kiIdx) : adjusted;
            const tailKi = kiIdx >= 0 ? adjusted.slice(kiIdx) : '';
            if (pCls === 'back') {
                head = head.replace(/[eiöü]/g, (ch) => ({ e: 'a', i: 'ı', ö: 'o', ü: 'u' }[ch] || ch));
            } else if (pCls === 'front') {
                head = head.replace(/[aıou]/g, (ch) => ({ a: 'e', ı: 'i', o: 'ö', u: 'ü' }[ch] || ch));
            }
            adjusted = `${head}${tailKi}`;
        }
        return adjusted;
    }

    /**
     * Attaches a Turkish suffix cleanly to a phonetically converted stem.
     * Uses Turkish locale lowercasing ("LARI" -> "ları"), preserves an apostrophe
     * after trailing digits ("pi es 5" + "te" -> "pi es 5'te" -> "pi es beşte"),
     * adapts buffer/harmony suffixes when a vowel-final spelling ("Jedi") reads
     * with trailing glide "-y" ("ceday"), and keeps a space if fusing onto a short
     * acronym syllable would create an English homograph.
     */
    function attachTurkishSuffix(converted, rawSuffix, writtenStem = '') {
        if (!rawSuffix) return converted;
        let trSuf = String(rawSuffix).toLocaleLowerCase('tr-TR');
        if (writtenStem) {
            trSuf = adaptWrittenVowelToSpokenYSuffix(writtenStem, converted, trSuf);
        }
        if (/\d$/.test(converted)) {
            return `${converted}'${trSuf}`;
        }
        if (converted.includes(' ')) {
            const lastSpoken = converted.split(' ').pop() || '';
            const fused = `${lastSpoken}${trSuf}`;
            if (
                lastSpoken.length <= 2 &&
                !TR_DIACRITIC_RE.test(fused) &&
                (Object.prototype.hasOwnProperty.call(ENGLISH_WORD_LEXICON, fused) ||
                    (EXTENDED_LEXICON && Object.prototype.hasOwnProperty.call(EXTENDED_LEXICON, fused)))
            ) {
                return `${converted} ${trSuf}`;
            }
        }
        return `${converted}${trSuf}`;
    }

    /**
     * Validates that `tail` is a phonologically legal Turkish suffix chain for a stem
     * whose written form is `baseLower` and spoken Turkish phonetic form is `phonOut`.
     */
    function checkTurkishSuffixPhonology(baseLower, phonOut, tail, allowWeak, opts = null) {
        if (!tail || tail.length > 16) return false;
        const isBack = TR_BACK_STRONG_RE.test(tail) || (allowWeak && TR_BACK_WEAK_RE.test(tail));
        const isFront = TR_FRONT_STRONG_RE.test(tail) || (allowWeak && TR_FRONT_WEAK_RE.test(tail));
        if (!isBack && !isFront) return false;
        const skipConsonantGuards = Boolean(opts && opts.skipConsonantGuards);
        const skipPluralSGuard = Boolean(opts && opts.skipPluralSGuard);
        if (skipConsonantGuards) return true;

        // 0. Turkish never attaches bare single-vowel suffixes directly after a vowel-final spoken word
        //    (requires buffer y: "Mbappe'ye", "Caprica'ya") or doubles the stem's final vowel ("Sveltee")
        if (tail.length === 1 && /^[aeıiuü]$/.test(tail)) {
            if (TR_VOWEL_END_RE.test(phonOut) || baseLower.endsWith(tail)) return false;
        }

        // 1. Fistikci Sahap consonant assimilation: t/c-initial suffixes require voiceless stem end
        if (/^[tç]/.test(tail)) {
            const lastP = phonOut.slice(-1);
            const lastW = baseLower.slice(-1);
            if (!/[fstkçşhpb]/.test(lastP) && !/[fstkçşhpx]/.test(lastW)) return false;
        }

        // 2. Buffer consonants (sI- possessive, nIn-, yI-/yA-) require a vowel-final phonetic or written stem
        //    (excludes privative -sIz/-siz/-suz/-süz which attaches freely to consonants: "shadersız", "spoilersız")
        if (/^(?:s[ıiuü](?!z)|n[ıiuü]n|y[ıiuüae])/.test(tail)) {
            if (!TR_VOWEL_END_RE.test(phonOut) && !/[aeiouy]$/.test(baseLower)) return false;
        }

        // 3. Protect Turkish vowel-final nouns + 3sg possessive "-sI-" from English "-s" plural split
        //    (e.g. "sitesinde" = "site+sinde", NOT "sites+inde"; "videosunu" = "video+sunu")
        if (!skipPluralSGuard && baseLower.endsWith('s') && /^[ıiuü]/.test(tail)) {
            if (!Object.prototype.hasOwnProperty.call(ENGLISH_WORD_LEXICON, baseLower)) return false;
        }

        // 4. Stem-to-suffix vowel harmony: suffix must harmonize with phonetic OR written last vowel
        const pCls = getLastTurkishVowelClass(phonOut);
        const wCls = getLastTurkishVowelClass(baseLower);
        const palatalL = phonOut.endsWith('l') && isFront && tail.length >= 2;
        if (isBack && !isFront) {
            if (pCls === 'front' && wCls === 'front') return false;
        } else if (isFront && !isBack) {
            if (pCls === 'back' && wCls === 'back' && !palatalL) return false;
        }

        return true;
    }

    const TECH_UNIT_RULES = TECH_UNIT_SPECS.map(([unitPat, spoken, flags]) => [
        new RegExp(`\\b(\\d+(?:[.,]\\d+)?)\\s*${unitPat}(?:['’]([a-zçğıöşüA-ZÇĞİÖŞÜ]{1,14})|([a-zçğıöşü]{1,14}))?(?![A-Za-z0-9ÇĞIİÖŞÜçğıöşü])`, flags),
        (full, num, aposSuf, attSuf) => {
            if (aposSuf) {
                return `${num} ${attachTurkishSuffix(spoken, aposSuf)}`;
            }
            if (attSuf) {
                const trSuf = attSuf.toLocaleLowerCase('tr-TR');
                const lastWord = spoken.split(/\s+/).pop() || spoken;
                if (!checkTurkishSuffixPhonology(lastWord, lastWord, trSuf, true)) return full;
                return `${num} ${attachTurkishSuffix(spoken, trSuf)}`;
            }
            return `${num} ${spoken}`;
        }
    ]);

    // Alphanumeric codes where letters and digits must be spoken naturally together.
    const ALPHANUM_CODE_MAP = {
        '2D': '2 de',
        '3D': '3 de',
        '4D': '4 de',
        '2K': '2 ka',
        '4K': '4 ka',
        '6K': '6 ka',
        '8K': '8 ka',
        '16K': '16 ka',
        '3G': '3 ge',
        '4G': '4 ge',
        '5G': '5 ge',
        '6G': '6 ge',
        '2FA': '2 ef ey',
        'MP3': 'em pi 3',
        'MP4': 'em pi 4',
        'PS2': 'pi es 2',
        'PS3': 'pi es 3',
        'PS4': 'pi es 4',
        'PS5': 'pi es 5',
        'F1': 'ef 1',
        'UE4': 'yu i 4',
        'UE5': 'yu i 5',
        'CS2': 'si es 2',
        'H264': 'eyç 264',
        'H265': 'eyç 265',
        'AV1': 'ey vi 1',
        'VP9': 'vi pi 9',
        'FP16': 'ef pi 16',
        'FP32': 'ef pi 32',
        'BF16': 'bi ef 16',
        'INT8': 'int 8',
        'INT4': 'int 4',
        'MD5': 'em di 5',
        'B2B': 'bi tu bi',
        'B2C': 'bi tu si',
        'P2P': 'pi tu pi',
        'IPV4': 'ay pi vi 4',
        'IPV6': 'ay pi vi 6',
        'W3C': 'dabılyu 3 si',
        'C4D': 'si 4 di',
        '480P': '480 pi',
        '720P': '720 pi',
        '1080P': '1080 pi',
        '1440P': '1440 pi',
        '2160P': '2160 pi'
    };

    const PHRASE_PATTERNS = PHRASE_LEXICON.map(([phrase, spoken]) => {
        const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const lastBaseWord = phrase.split(/[\s-]+/).pop() || phrase;
        const lastSpokenWord = spoken.split(/\s+/).pop() || spoken;
        const re = new RegExp(`(?<![A-Za-z0-9ÇĞIİÖŞÜçğıöşü])${escaped}(?:['’]([a-zçğıöşüA-ZÇĞİÖŞÜ]{1,14})|([a-zçğıöşüA-ZÇĞİÖŞÜ]{1,14}))?(?![A-Za-z0-9ÇĞIİÖŞÜçğıöşü])`, 'gi');
        return { re, spoken, lastBaseWord, lastSpokenWord };
    });

    function getExtendedLexicon() {
        if (root && root.FixYtSubTrTtsLexicon && typeof root.FixYtSubTrTtsLexicon === 'object') {
            return root.FixYtSubTrTtsLexicon;
        }
        if (typeof require === 'function') {
            try {
                const mod = require('./tr-tts-lexicon.js');
                if (mod && typeof mod === 'object') return mod;
            } catch (_e) { }
        }
        return null;
    }

    const EXTENDED_LEXICON = getExtendedLexicon();

    // Guarantee idempotency: any spoken phonetic token produced by our lexicons must never be re-converted.
    (function registerPhoneticOutputsAsProtected() {
        const addTokens = (val) => {
            const parts = String(val || '').toLowerCase().split(/\s+/);
            for (let i = 0; i < parts.length; i += 1) {
                const tok = parts[i];
                if (
                    tok &&
                    !Object.prototype.hasOwnProperty.call(ENGLISH_WORD_LEXICON, tok) &&
                    !(EXTENDED_LEXICON && Object.prototype.hasOwnProperty.call(EXTENDED_LEXICON, tok))
                ) {
                    TR_PROTECTED_WORDS.add(tok);
                }
            }
        };
        for (const v of Object.values(TR_ACRONYM_SPOKEN)) addTokens(v);
        for (const v of Object.values(ACRONYM_LEXICON)) addTokens(v);
        for (const v of Object.values(ENGLISH_WORD_LEXICON)) addTokens(v);
        for (const [, spoken] of PHRASE_LEXICON) addTokens(spoken);
        if (EXTENDED_LEXICON) {
            for (const v of Object.values(EXTENDED_LEXICON)) addTokens(v);
        }
    })();

    /**
     * Spells an ASCII uppercase acronym letter-by-letter using English letter names
     * adapted for Turkish TTS ("VFX" -> "vi ef eks", "XLR" -> "eks el ar").
     */
    function spellEnglishAcronym(upper) {
        const parts = [];
        for (let i = 0; i < upper.length; i += 1) {
            const ch = upper[i];
            if (Object.prototype.hasOwnProperty.call(EN_LETTER_TR, ch)) {
                parts.push(EN_LETTER_TR[ch]);
            } else {
                parts.push(ch);
            }
        }
        return parts.join(' ');
    }

    /**
     * Determines whether an unknown ALL-CAPS ASCII token (2-5 chars) should be spelled
     * out as an English initialism. Protects Turkish acronyms, Turkish words, and
     * ALL-CAPS shouting sentences.
     */
    function shouldSpellUnknownAcronym(token, isShoutingSentence) {
        if (isShoutingSentence) return false;
        if (!/^[A-Z]{2,5}$/.test(token)) return false;
        if (TR_PROTECTED_ACRONYMS.has(token) || TR_UPPER_WORDS.has(token)) return false;
        if (TR_PROTECTED_WORDS.has(token.toLowerCase())) return false;

        // Protect real >=4-letter ALL-CAPS English words (e.g. DRAW, WAIT, WHAT, WITH, SHOW, NEXT) from letter-spelling
        const lowerToken = token.toLowerCase();
        if (token.length >= 4 && !Object.prototype.hasOwnProperty.call(ACRONYM_LEXICON, token)) {
            if (Object.prototype.hasOwnProperty.call(ENGLISH_WORD_LEXICON, lowerToken)) return false;
            if (EXTENDED_LEXICON && Object.prototype.hasOwnProperty.call(EXTENDED_LEXICON, lowerToken)) return false;
        }

        // No vowels at all (e.g. XLR, VDB, FBX, GLSL, NDI, SFX, VFX, HDR, PBR, DSP, PWM, RGB)
        if (!/[AEIOU]/.test(token)) return true;

        // Contains letters absent from the Turkish alphabet (W, X, Q) -> unmistakably English
        if (/[WXQ]/.test(token)) return true;

        // 2-3 letter uppercase ASCII tokens with non-Turkish letter patterns (e.g. ILM, EXR, AOV, ABI, IPC, IAM, NLE, VST, API)
        if (token.length <= 3) {
            // Avoid spelling pronounceable 3-letter CVC words like "BOT", "PRO", "MAX", "RED", "TOP", "HOT"
            if (token.length === 3 && /^[^AEIOU][AEIOU][^AEIOU]$/.test(token)) return false;
            return true;
        }

        // 4-letter tokens starting or ending with rare consonant clusters (e.g. HDRI, HDMI, SIMD, LLVM, OIDC, SAML, CUDA handled in lexicon)
        if (token.length === 4 && (/[BCDFGHJKLMNPQRSTVWXZ]{3}/.test(token) || /^[AEIOU][BCDFGHJKLMNPQRSTVWXZ]{2,}/.test(token))) {
            return true;
        }

        return false;
    }

    // Strict English orthographic signatures that do NOT appear in native Turkish words.
    const ENGLISH_ORTHO_RE = /[wxq]|^cy[bcdfghjklmnpqrstvwxz]|ch|sh|th|ph|ck|tch|dge|igh|ough|augh|ould|ee|oo|(?:tion|sion|ture|cious|tious|ious|eous|ness|less|ship|ware|craft|able|ible|ful|ous|ing)$/;
    const PROPER_SIG_RE = /^(?:Cy[bcdfghjklmnpqrstvwxz]|Mc[A-Z]?|Mac[A-Z]?)|(?:wood|berg|stein|field|ford|ville|ton|son|man|worth|burgh|shire|land)$|[wxq]|(?:ch|sh|th|ph|ck|ee|oo)/i;
    const SUFFIX_PROPER_SIG_RE = /^(?:Cy[bcdfghjklmnpqrstvwxz]|Mc[A-Z])|(?:wood|berg|stein|field|ville|worth|burgh|shire)$|[wxq]|(?:ch|sh|th|ph|ck|ee|oo)/i;
    const TR_PROPER_GUARD_RE = /^(?:istanbul|ankara|izmir|turkiye|trabzon|samsun|mersin|adana|bursa|antalya|konya|kayseri|eskisehir|gaziantep|fenerbahce|galatasaray|besiktas|trabzonspor|orman|aman|zaman|duman|liman|roman|keman|uzman|osman|kahraman|karaman|suleyman|salman|erman|ferman|harman|derman|macera|macar|macun|alman|eleman|ekipman|departman|havaliman|kumandan|garson|haftason|saman|apartman)/i;

    /**
     * Returns true when a lowercase ASCII word matches known native Turkish orthographic
     * patterns that accidentally contain English digraphs (e.g. "-hane" compounds like
     * "hapishane", "cephane", "ameliyathane", "dershane", or stretched Turkish interjections).
     */
    function isProtectedTurkishOrtho(lower) {
        if (!lower) return false;
        if (TR_PROTECTED_WORDS.has(lower)) return true;
        // Guard stretched Turkish interjections/hesitations ("eee", "ooo", "yoo", "hee", "eveet")
        if (/([aeiou])\1{2,}/.test(lower) || /^(?:yoo+|hee+|soo+|ooh+|eve+et+)$/.test(lower)) return true;
        // Guard Turkish "-hane" compound nouns containing sh/ph/th ("hapishane*", "cephane*", "ameliyathane*", "dershane*")
        if (/[a-z]{3,}hane/.test(lower)) return true;
        // Guard "th" inside Turkish roots with suffixes (e.g. "ithalatı", "tahtanın", "fethinden")
        if (/(?:^ithal|^itham|^ithaf|^feth|^meth|^taht|^baht|^ethem|^mithat)/.test(lower)) return true;
        // Guard "ph" inside Turkish "cephe*" / "cephane*"
        if (/^ceph/.test(lower)) return true;
        // Guard "oo" inside Turkish "kooperatif*", "koordinat*", "zooloji*"
        if (/^(?:kooperat|koordinat|zooloj)/.test(lower)) return true;
        // Guard "ee" inside rare Turkish "teessüf", "teehhür", "mees"
        if (/^(?:teess|teehh)/.test(lower)) return true;
        return false;
    }

    /**
     * Returns true ONLY when a lowercase ASCII word carries unambiguous English spelling
     * signatures and is not a protected native Turkish word.
     */
    function looksLikeEnglishWord(lower) {
        if (!lower || lower.length < 2) return false;
        if (TR_DIACRITIC_RE.test(lower)) return false;
        if (!/^[a-z]+$/.test(lower)) return false;
        if (isProtectedTurkishOrtho(lower)) return false;
        if (Object.prototype.hasOwnProperty.call(ENGLISH_WORD_LEXICON, lower)) return true;
        if (lower.length < 3) return false;
        if (!ENGLISH_ORTHO_RE.test(lower)) return false;
        return true;
    }

    /**
     * Rule-based English Grapheme-to-Phoneme (G2P) converter producing natural Turkish
     * phonetic approximations for arbitrary out-of-lexicon English words.
     */
    function englishWordToTurkishPhonetic(word) {
        let s = String(word || '').toLowerCase();
        if (!s) return '';
        if (Object.prototype.hasOwnProperty.call(ENGLISH_WORD_LEXICON, s)) {
            return ENGLISH_WORD_LEXICON[s];
        }

        // Silent initial consonant clusters
        s = s
            .replace(/^kn/, 'n')
            .replace(/^wr/, 'r')
            .replace(/^ps/, 's')
            .replace(/^wh(?=o)/, 'h')
            .replace(/^wh/, 'v');

        // Common multi-letter English rimes and suffixes
        s = s
            .replace(/ation(s?)$/, 'eyşın$1')
            .replace(/tion(s?)$/, 'şın$1')
            .replace(/sion(s?)$/, 'jın$1')
            .replace(/ture(s?)$/, 'çır$1')
            .replace(/sure(s?)$/, 'jır$1')
            .replace(/[ct]ious$/, 'şıs')
            .replace(/[ct]ial$/, 'şıl')
            .replace(/ious$/, 'iyıs')
            .replace(/eous$/, 'iyıs')
            .replace(/ous$/, 'ıs')
            .replace(/ough$/, 'ov')
            .replace(/ough/, 'o')
            .replace(/augh/, 'o')
            .replace(/ould$/, 'ud')
            .replace(/ight/, 'ayt')
            .replace(/igh/, 'ay')
            .replace(/dge(s?)$/, 'c$1')
            .replace(/dge/, 'c')
            .replace(/tch/, 'ç')
            .replace(/ck/, 'k')
            .replace(/ph/, 'f')
            .replace(/sh/, 'ş')
            // "ch" as /k/ in Greek-origin tech/academic roots, otherwise /ç/
            .replace(/ch(?=r|em|ron|aract|ord|oir|aos|o\b)/g, 'k')
            .replace(/(?<=te|me|ar|e|s)ch/g, 'k')
            .replace(/ch/g, 'ç')
            .replace(/^th(?=e\b|is\b|at\b|ey\b|em\b|eir\b|ere\b|ose\b|ese\b)/, 'd')
            .replace(/th/g, 't')
            .replace(/qu/g, 'ku')
            .replace(/^x/, 'z')
            .replace(/x/g, 'ks')
            .replace(/q/g, 'k');

        // Vowel digraphs & English long-vowel patterns
        s = s
            .replace(/ee/g, 'i')
            .replace(/oo/g, 'u')
            .replace(/ea/g, 'i')
            .replace(/oa/g, 'o')
            .replace(/ai/g, 'ey')
            .replace(/ay/g, 'ey')
            .replace(/ey$/g, 'i')
            .replace(/ey/g, 'ey')
            .replace(/oi/g, 'oy')
            .replace(/oy/g, 'oy')
            .replace(/aw/g, 'o')
            .replace(/au/g, 'o')
            .replace(/oo/g, 'u')
            .replace(/ew/g, 'yu')
            .replace(/ow$/g, 'ov')
            .replace(/ow/g, 'av')
            .replace(/ou/g, 'au')
            .replace(/ie$/g, 'i')
            .replace(/ie/g, 'i')
            .replace(/ei/g, 'ey')
            .replace(/w/g, 'v');

        // Soft C/G and J
        s = s
            .replace(/^cy(?=[bcdfghjklmnpqrstvwxz])/g, 'say')
            .replace(/c(?=[eiy])/g, 's')
            .replace(/c/g, 'k')
            .replace(/j/g, 'c')
            .replace(/g(?=[ei])/g, (m, off, str) => {
                // Keep hard g in common Germanic roots like get, give, girl, gear, gift, gig
                if (off === 0 && /^g(?:et|iv|irl|ear|ift|ig)/.test(str)) return 'g';
                return 'c';
            });

        // Syllabic -le / -able / -ible / -er / magic-e endings
        s = s
            .replace(/able$/, 'ıbıl')
            .replace(/ible$/, 'ıbıl')
            .replace(/([bptgkdf])le$/, '$1ıl')
            .replace(/([aeiou])([bcdfgklmnprstvz])e$/, (_, v, c) => {
                const longMap = { a: 'ey', e: 'i', i: 'ay', o: 'o', u: 'yu' };
                return `${longMap[v] || v}${c}`;
            })
            // Strip silent trailing -e after coda clusters when an earlier vowel exists (chance -> çans, voice -> voys)
            .replace(/([aeiou][bcdfgklmnprsştvz]*?)([nlr]s|[nlr]c|rv|lv|st)e$/, '$1$2')
            .replace(/tion$/, 'şın')
            .replace(/sion$/, 'jın')
            .replace(/([bcdfghklmnprstvzy])er(s?)$/, '$1ır$2')
            .replace(/([bcdfghklmnprstvzy])ness$/, '$1nıs')
            .replace(/([bcdfghklmnprstvzy])less$/, '$1lıs')
            .replace(/([bcdfghklmnprstvzy])ment$/, '$1mınt')
            .replace(/ful$/, 'ful')
            .replace(/^([^aeiou]+)y$/, '$1ay')
            .replace(/([bcdfghjklmnpqrstvwxz])y$/, '$1i');

        // Collapse doubled consonants (except natural Turkish pauses)
        s = s.replace(/([bcçdfgğhjklmnprsştvz])\1+/g, '$1');
        return s;
    }

    /**
     * Decomposes an English word, proper noun, alphanumeric code, or uppercase acronym
     * with an attached Turkish agglutinative suffix written WITHOUT an apostrophe
     * (e.g. "Cylonları" -> "saylonları", "YouTubeda" -> "yutubda", "NPCleri" -> "en pi sileri",
     * "PS5te" -> "pi es 5'te", "ABDde" -> "a be dede", "renderlıyor" -> "rendırlıyor").
     * Strictly guarded by Turkish phonology so native Turkish words are never altered.
     */
    function tryConvertWithAttachedTurkishSuffix(stem, isShoutingSentence, includeG2pFallback = true) {
        if (!stem || stem.length < 3) return null;
        const trWholeLower = stem.toLocaleLowerCase('tr-TR');
        if (isProtectedTurkishOrtho(trWholeLower)) return null;

        // Case A: Alphanumeric code + attached Turkish suffix (e.g. "PS5te", "4Kda", "3Dyi", "MP4ler", "1080pde")
        if (/[A-Za-z]/.test(stem) && /\d/.test(stem)) {
            const isAllCapsAlnum = /^[A-Z0-9ÇĞİÖŞÜ]+$/.test(stem);
            for (let splitIdx = Math.min(stem.length - 1, 5); splitIdx >= 2; splitIdx -= 1) {
                const rawPrefix = stem.slice(0, splitIdx);
                if (!(/[A-Za-z]/.test(rawPrefix) && /\d/.test(rawPrefix))) continue;
                const upperPrefix = rawPrefix.toUpperCase();
                if (!Object.prototype.hasOwnProperty.call(ALPHANUM_CODE_MAP, upperPrefix)) continue;
                const rawTail = stem.slice(splitIdx);
                const tailLower = isAllCapsAlnum ? rawTail.toLocaleLowerCase('tr-TR') : rawTail;
                if (!/^[a-zçğıöşü]{1,14}$/.test(tailLower)) continue;
                const spoken = ALPHANUM_CODE_MAP[upperPrefix];
                if (checkTurkishSuffixPhonology(upperPrefix.toLowerCase(), spoken, tailLower, true, { skipConsonantGuards: /\d$/.test(spoken) })) {
                    return attachTurkishSuffix(spoken, tailLower);
                }
            }
        }

        // Case B: Uppercase acronym + attached lowercase Turkish suffix (e.g. "NPCleri", "GPUsu", "VFXçiler", "ABDde", "XLRlar")
        const acroMatch = stem.match(/^([A-ZÇĞİÖŞÜ]{2,6})([a-zçğıöşü]{1,16})$/);
        if (acroMatch) {
            const [, acroPrefix, acroTail] = acroMatch;
            let spokenAcro = null;
            if (Object.prototype.hasOwnProperty.call(TR_ACRONYM_SPOKEN, acroPrefix)) {
                spokenAcro = TR_ACRONYM_SPOKEN[acroPrefix];
            } else if (/^[A-Z]{2,6}$/.test(acroPrefix) && !TR_PROTECTED_ACRONYMS.has(acroPrefix) && !TR_UPPER_WORDS.has(acroPrefix)) {
                if (Object.prototype.hasOwnProperty.call(ACRONYM_LEXICON, acroPrefix)) {
                    spokenAcro = ACRONYM_LEXICON[acroPrefix];
                } else if (shouldSpellUnknownAcronym(acroPrefix, false)) {
                    spokenAcro = spellEnglishAcronym(acroPrefix);
                }
            }
            if (spokenAcro && checkTurkishSuffixPhonology(acroPrefix.toLowerCase(), spokenAcro, acroTail, true)) {
                return attachTurkishSuffix(spokenAcro, acroTail);
            }
        }

        // Case C: Mixed-case technical acronym + attached Turkish suffix (e.g. "Cgiları", "Vfxlere", "Npcleri")
        if (/^[A-Z][a-zçğıöşü]{3,}$/.test(stem)) {
            for (let splitIdx = Math.min(stem.length - 2, 5); splitIdx >= 2; splitIdx -= 1) {
                const mixedPrefix = stem.slice(0, splitIdx);
                if (!/^[A-Z][a-z]{1,4}$/.test(mixedPrefix)) continue;
                const upperPrefix = mixedPrefix.toUpperCase();
                if (!SAFE_MIXED_CASE_ACRONYMS.has(upperPrefix) || !Object.prototype.hasOwnProperty.call(ACRONYM_LEXICON, upperPrefix)) continue;
                const mixedTail = stem.slice(splitIdx);
                if (!/^[a-zçğıöşü]{2,16}$/.test(mixedTail)) continue;
                const spoken = ACRONYM_LEXICON[upperPrefix];
                if (checkTurkishSuffixPhonology(mixedPrefix.toLowerCase(), spoken, mixedTail, false)) {
                    return attachTurkishSuffix(spoken, mixedTail, mixedPrefix);
                }
            }
        }

        // Case D: English word / proper noun + attached Turkish agglutinative suffix chain
        // Runs in strict priority passes so curated/CMU lexicon stems ALWAYS beat fuzzy G2P splits
        // (prevents "shaderlar+ı" or "Cylonc+a" from shadowing curated "shader+ları" / "cylon+ca").
        if (stem.length < 5) return null;
        const isAllCapsToken = /^[A-ZÇĞİÖŞÜ]{5,}$/.test(stem);
        const isCapitalized = /^[A-Zİ][a-zçğıöşü]+$/.test(stem);

        const candidates = [];
        for (let splitIdx = stem.length - 1; splitIdx >= 4; splitIdx -= 1) {
            const rawBase = stem.slice(0, splitIdx);
            const rawTail = stem.slice(splitIdx);
            const isAsciiBase = /^[A-Za-z]+$/.test(rawBase);
            const isDottedIBase = !isAsciiBase && /^İ[A-Za-z]{3,}$/.test(rawBase);
            if (!isAsciiBase && !isDottedIBase) continue;

            const tailLower = isAllCapsToken ? rawTail.toLocaleLowerCase('tr-TR') : rawTail;
            if (!/^[a-zçğıöşü]{1,16}$/.test(tailLower)) continue;

            const baseLower = (isDottedIBase ? `i${rawBase.slice(1)}` : rawBase).toLowerCase();
            if (isProtectedTurkishOrtho(baseLower) || baseLower === 'vite') continue;
            candidates.push({ rawBase, baseLower, tailLower, isDottedIBase });
        }
        if (candidates.length === 0) return null;

        // Pass 1: Curated high-priority ENGLISH_WORD_LEXICON (longest exact stem wins)
        for (let i = 0; i < candidates.length; i += 1) {
            const { baseLower, tailLower } = candidates[i];
            if (Object.prototype.hasOwnProperty.call(ENGLISH_WORD_LEXICON, baseLower)) {
                const pOut = ENGLISH_WORD_LEXICON[baseLower];
                const allowWeak = baseLower.length >= 5 || isCapitalized || ENGLISH_STRONG_SIG_RE.test(baseLower);
                if (checkTurkishSuffixPhonology(baseLower, pOut, tailLower, allowWeak)) {
                    return attachTurkishSuffix(pOut, tailLower, baseLower);
                }
            }
        }

        // Pass 2: 15,000-entry zero-collision CMU EXTENDED_LEXICON (longest exact stem wins)
        if (EXTENDED_LEXICON) {
            for (let i = 0; i < candidates.length; i += 1) {
                const { baseLower, tailLower, isDottedIBase } = candidates[i];
                if (isDottedIBase) continue;
                if (Object.prototype.hasOwnProperty.call(EXTENDED_LEXICON, baseLower)) {
                    const pOut = EXTENDED_LEXICON[baseLower];
                    const hasStrongSig = ENGLISH_STRONG_SIG_RE.test(baseLower);
                    if (baseLower.length >= 5 || hasStrongSig) {
                        const allowWeak = (isCapitalized && hasStrongSig) || (hasStrongSig && baseLower.length >= 5);
                        if (checkTurkishSuffixPhonology(baseLower, pOut, tailLower, allowWeak)) {
                            return attachTurkishSuffix(pOut, tailLower, baseLower);
                        }
                    }
                }
            }
        }

        if (!includeG2pFallback) return null;

        // Pass 3: General rule-based G2P fallback ONLY with unambiguous Turkish agglutinative suffixes
        // (prevents chopping whole out-of-lexicon English words like "cheese", "waffle", "sunshine", "catherine"
        // and prevents corrupting Turkish verbs/nouns like "Kullandım", "Almanlar", "Maceraları")
        for (let i = candidates.length - 1; i >= 0; i -= 1) {
            const { rawBase, baseLower, tailLower, isDottedIBase } = candidates[i];
            if (isDottedIBase) continue;
            if (!TR_G2P_UNAMBIGUOUS_SUFFIX_RE.test(tailLower)) continue;
            if (looksLikeEnglishWord(baseLower)) {
                const pOut = englishWordToTurkishPhonetic(baseLower);
                if (checkTurkishSuffixPhonology(baseLower, pOut, tailLower, false)) {
                    return attachTurkishSuffix(pOut, tailLower, baseLower);
                }
            } else if (isCapitalized && !isShoutingSentence && /^[A-Z][a-z]{4,18}$/.test(rawBase) && SUFFIX_PROPER_SIG_RE.test(rawBase) && !TR_PROPER_GUARD_RE.test(baseLower)) {
                const pOut = englishWordToTurkishPhonetic(baseLower);
                if (checkTurkishSuffixPhonology(baseLower, pOut, tailLower, false)) {
                    return attachTurkishSuffix(pOut, tailLower, baseLower);
                }
            }
        }

        return null;
    }

    /**
     * Converts a single bare stem (no Turkish apostrophe suffix) to Turkish TTS phonetics
     * if it is an alphanumeric code, English acronym, lexicon word, attached-suffix stem,
     * CamelCase English compound, or general English word. Returns original stem for native Turkish.
     */
    function convertStemToTurkishPhonetics(stem, isShoutingSentence) {
        if (!stem) return stem;

        const upper = stem.toUpperCase();
        // 1. Alphanumeric tech codes (e.g. MP4, PS5, 3D, 4K, 1080p, 5G, FP16, INT8, F1)
        if (Object.prototype.hasOwnProperty.call(ALPHANUM_CODE_MAP, upper)) {
            return ALPHANUM_CODE_MAP[upper];
        }

        // 2. Plain uppercase acronyms (Turkish acronyms first, then English lexicon, then general English initialism)
        const isAllCapsWord = /^[A-ZÇĞİÖŞÜ]{2,10}$/.test(stem);
        if (isAllCapsWord && Object.prototype.hasOwnProperty.call(TR_ACRONYM_SPOKEN, stem)) {
            return TR_ACRONYM_SPOKEN[stem];
        }
        const isAllCapsAscii = /^[A-Z]{2,8}$/.test(stem);
        if (isAllCapsAscii) {
            if (TR_PROTECTED_ACRONYMS.has(stem)) return stem;
            if (Object.prototype.hasOwnProperty.call(ACRONYM_LEXICON, stem)) {
                return ACRONYM_LEXICON[stem];
            }
            if (shouldSpellUnknownAcronym(stem, isShoutingSentence)) {
                return spellEnglishAcronym(stem);
            }
        }

        // 3. Direct English lexicon hit (curated high-priority table + 15,000-entry zero-collision CMU lexicon)
        const lower = stem.toLowerCase();
        if (!TR_DIACRITIC_RE.test(stem)) {
            if (Object.prototype.hasOwnProperty.call(ENGLISH_WORD_LEXICON, lower)) {
                return ENGLISH_WORD_LEXICON[lower];
            }
            if (EXTENDED_LEXICON && Object.prototype.hasOwnProperty.call(EXTENDED_LEXICON, lower)) {
                return EXTENDED_LEXICON[lower];
            }
            // Case-insensitive match for unmistakable acronym keys (e.g. "vfx", "cgi", "fps", "nba", "gpu", "cpu", "api")
            if (stem.length >= 2 && stem.length <= 5 && Object.prototype.hasOwnProperty.call(ACRONYM_LEXICON, upper) && !TR_UPPER_WORDS.has(upper) && !TR_PROTECTED_WORDS.has(lower)) {
                if (SAFE_MIXED_CASE_ACRONYMS.has(upper)) {
                    return ACRONYM_LEXICON[upper];
                }
            }
        } else if (/^[A-Zİ][A-Za-zİ]{2,}$/.test(stem) && stem.includes('İ')) {
            // Handle Turkish-capitalized "İ" on English brands/names ("İncredibles", "İPhone", "JEDİ")
            const normI = stem.replace(/İ/g, 'i').toLowerCase();
            if (!TR_PROTECTED_WORDS.has(normI) && Object.prototype.hasOwnProperty.call(ENGLISH_WORD_LEXICON, normI)) {
                return ENGLISH_WORD_LEXICON[normI];
            }
        }

        // 4. Exact-lexicon / acronym / code attached Turkish suffix (runs BEFORE CamelCase so
        //    "YouTubeda", "PlayStationı", "iPhoneu", "NPCleri", "PS5te", "Cylonları" resolve as whole stems,
        //    while CamelCase compounds like "DeepLearningde" fall through to Step 5 before fuzzy G2P)
        const suffixedExact = tryConvertWithAttachedTurkishSuffix(stem, isShoutingSentence, false);
        if (suffixedExact && suffixedExact !== stem) {
            return suffixedExact;
        }

        // 4b. Scottish/Irish "Mc..." surname prefix before CamelCase splitting (e.g. "McConaughey", "McGregor", "McFly")
        const mcMatch = /^Mc([A-Z][a-z]{2,})$/.exec(stem);
        if (mcMatch && !isShoutingSentence) {
            const tailRaw = mcMatch[1];
            let tailSpoken = convertStemToTurkishPhonetics(tailRaw, false);
            if (tailSpoken === tailRaw) {
                tailSpoken = englishWordToTurkishPhonetic(tailRaw.toLowerCase());
            }
            const joinedTail = tailSpoken.startsWith('k') ? tailSpoken.slice(1) : tailSpoken;
            return `mık${joinedTail}`;
        }

        // 5. Mixed CamelCase compound (e.g. "FrameRate", "CorelDRAW", "UnrealEngine", "VoiceOver", "DeepLearningde")
        if (/^[A-Za-zÇĞIİÖŞÜçğıöşü]+$/.test(stem) && /[a-z][A-Z]/.test(stem)) {
            const parts = stem.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(' ');
            if (parts.length >= 2) {
                let anyConverted = false;
                const converted = parts.map((p) => {
                    // Convert ALL-CAPS trailing/embedded English words (e.g. Corel+DRAW, Live+SHOW) as words, not initialisms
                    if (/^[A-Z]{2,8}$/.test(p) && !Object.prototype.hasOwnProperty.call(ACRONYM_LEXICON, p)) {
                        const pLow = p.toLowerCase();
                        if (Object.prototype.hasOwnProperty.call(ENGLISH_WORD_LEXICON, pLow)) {
                            anyConverted = true;
                            return ENGLISH_WORD_LEXICON[pLow];
                        }
                        if (EXTENDED_LEXICON && p.length >= 4 && Object.prototype.hasOwnProperty.call(EXTENDED_LEXICON, pLow)) {
                            anyConverted = true;
                            return EXTENDED_LEXICON[pLow];
                        }
                    }
                    const c = convertStemToTurkishPhonetics(p, false);
                    if (c !== p) anyConverted = true;
                    return c;
                });
                if (anyConverted) return converted.join(' ');
            }
        }

        // 6. Fuzzy G2P attached Turkish suffix fallback for out-of-lexicon English words ("rotobrushları")
        const suffixedG2p = tryConvertWithAttachedTurkishSuffix(stem, isShoutingSentence, true);
        if (suffixedG2p && suffixedG2p !== stem) {
            return suffixedG2p;
        }

        // 7. General rule-based English G2P for any out-of-lexicon English word or English proper noun
        if (looksLikeEnglishWord(lower)) {
            return englishWordToTurkishPhonetic(lower);
        }
        if (/^[A-Z][a-z]{3,18}$/.test(stem) && !isProtectedTurkishOrtho(lower)) {
            if (PROPER_SIG_RE.test(stem) && !TR_PROPER_GUARD_RE.test(lower)) {
                return englishWordToTurkishPhonetic(lower);
            }
        }

        return stem;
    }

    /**
     * Converts English acronyms, dotted initialisms, alphanumeric codes, units, brands,
     * and English words inside a Turkish sentence into smooth Turkish TTS phonetics,
     * keeping native Turkish words and Turkish apostrophe/attached suffixes intact.
     */
    function applyTurkishTtsPhonetics(rawText) {
        let text = String(rawText || '');
        if (!text) return '';

        // Detect ALL-CAPS shouting sentences so normal Turkish uppercase emphasis is not spelled letter-by-letter
        const lettersOnly = text.replace(/[^A-Za-zÇĞIİÖŞÜçğıöşü]/g, '');
        const upperOnly = lettersOnly.replace(/[^A-ZÇĞİÖŞÜ]/g, '');
        const isShoutingSentence = lettersOnly.length >= 10 && (upperOnly.length / lettersOnly.length) >= 0.72;

        // Step 1: Dotted English initialisms, titles, and common web domains ("vessi.com'a" -> "vessi nokta koma")
        text = text
            .replace(/\bPh\.?\s*D\.?(?=$|[\s.,!?;:)'"’])/g, 'pi eyç di')
            .replace(/\bMr\.(?=$|[\s,.)'"\]])/g, 'mistır')
            .replace(/\bMrs\.(?=\s+[A-ZÇĞIİÖŞÜ])/g, 'misıs')
            .replace(/\bMs\.(?=\s+[A-ZÇĞIİÖŞÜ])/g, 'miz')
            .replace(/([A-Za-z0-9ÇĞIİÖŞÜçğıöşü]{2,})\.(com|org|gov|edu)(?:['’]([a-zçğıöşüA-ZÇĞİÖŞÜ]{1,10}))?(?![A-Za-z0-9ÇĞIİÖŞÜçğıöşü])/gi, (_, host, tld, suf) => {
                const tldMap = { com: 'kom', org: 'org', gov: 'gov', edu: 'edu' };
                const spokenTld = tldMap[tld.toLowerCase()] || tld.toLowerCase();
                return `${host} nokta ${attachTurkishSuffix(spokenTld, suf || '')}`;
            })
            .replace(/\b([A-Z])\.([A-Z])(?:\.([A-Z]))?(?:\.([A-Z]))?\.?(?=$|[\s,;:!?'’")\]])/g, (full, a, b, c, d) => {
                const joined = `${a}${b}${c || ''}${d || ''}`;
                if (TR_PROTECTED_ACRONYMS.has(joined)) return full;
                if (Object.prototype.hasOwnProperty.call(ACRONYM_LEXICON, joined)) {
                    return ACRONYM_LEXICON[joined];
                }
                return spellEnglishAcronym(joined);
            });

        // Step 2: Multi-word English phrases including optional apostrophe or attached Turkish suffixes
        // (e.g. "Star Warsları" -> "star vorsları", "God of Wara" -> "gad of vora", "After Effectste" -> "aftır efektste")
        for (let i = 0; i < PHRASE_PATTERNS.length; i += 1) {
            const p = PHRASE_PATTERNS[i];
            text = text.replace(p.re, (full, aposSuf, attSuf) => {
                if (aposSuf) {
                    return attachTurkishSuffix(p.spoken, aposSuf, p.lastBaseWord);
                }
                if (attSuf) {
                    const trSuf = attSuf.toLocaleLowerCase('tr-TR');
                    if (!checkTurkishSuffixPhonology(p.lastBaseWord, p.lastSpokenWord, trSuf, true, { skipPluralSGuard: true })) {
                        return full;
                    }
                    return attachTurkishSuffix(p.spoken, trSuf, p.lastBaseWord);
                }
                return p.spoken;
            });
        }

        // Step 3: Number + unit expressions (e.g. "16GB'lık" / "16GBlık" -> "16 cigabaytlık", "60fpste" -> "60 ef pi este")
        for (let i = 0; i < TECH_UNIT_RULES.length; i += 1) {
            text = text.replace(TECH_UNIT_RULES[i][0], TECH_UNIT_RULES[i][1]);
        }

        // Step 4: Token-by-token conversion preserving Turkish apostrophe and attached suffixes
        // Handles "VFX'in" -> "vi ef eksin", "Cylonları" -> "saylonları", "PS5'te" -> "pi es 5'te", "YouTube'a" -> "yutuba"
        text = text.replace(/([A-Za-z0-9ÇĞIİÖŞÜçğıöşü]+)(?:['’]([a-zçğıöşüA-ZÇĞİÖŞÜ]{1,14}))?/g, (full, stem, suffix) => {
            // Skip pure numbers (handled later by expandTurkishNumbers)
            if (/^\d+$/.test(stem)) return full;

            const converted = convertStemToTurkishPhonetics(stem, isShoutingSentence);
            if (converted === stem) return full;

            if (suffix) {
                return attachTurkishSuffix(converted, suffix, stem);
            }
            return converted;
        });

        return text;
    }

    const api = {
        EN_LETTER_TR,
        ACRONYM_LEXICON,
        ENGLISH_WORD_LEXICON,
        spellEnglishAcronym,
        looksLikeEnglishWord,
        englishWordToTurkishPhonetic,
        tryConvertWithAttachedTurkishSuffix,
        applyTurkishTtsPhonetics
    };

    root.FixYtSubTrTtsPhonetics = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : this);
