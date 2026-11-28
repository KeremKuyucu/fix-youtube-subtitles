# Fix YouTube Subtitles — Privacy Policy / Gizlilik Politikası

**Last updated / Son güncelleme:** 2026-11-28

---

## English

### 1. Overview
**Fix YouTube Subtitles** is a browser-side extension for Chrome, Edge, Brave, and Firefox that reformats YouTube's built-in captions for readability. The developer does **not** operate any backend servers, analytics, telemetry, ads, or user tracking systems, and does **not** collect, store, sell, rent, or transfer personal user data.

### 2. Local Browser Storage Only
User preferences are stored strictly inside your own browser using WebExtension local storage (`storage.local`):
- Selected target subtitle language (e.g. `en`, `tr`, `es`)
- Subtitle display mode (`karaoke` or `plain`), sound-tag filter toggle, and visibility toggle
- Font size (`14px`–`56px`) and custom vertical position inside the video player
- Optional user-supplied Gemini API key(s) and local translation cache (only when the user chooses to enable the optional AI translation feature)

No browsing history, search history, YouTube watch history, or personal identifiers are ever recorded or transmitted. Uninstalling the extension removes all stored preferences.

### 3. Network Activity
- **Default mode (no API key):** Fix YouTube Subtitles does **not** communicate with any developer or third-party servers. It only reads the active YouTube video's built-in caption timedtext stream (`https://www.youtube.com/api/timedtext?...&fmt=json3`) inside your browser tab when triggered by you.
- **Optional Gemini AI Translation (BYOK):** If—and only if—you explicitly enter your own Google Gemini API key and toggle **Gemini AI Translate (Optional)** ON, the active video's caption text cues and video title are sent directly from your browser to Google's Gemini API (`https://generativelanguage.googleapis.com/*`) for translation using your own key. No data passes through any developer server.

### 4. Permissions
- `storage`: Persists your subtitle language, display mode, font size, overlay position, and optional API key locally in your browser.
- `https://www.youtube.com/*`: Displays the in-player subtitle overlay, control button, and caption formatter on YouTube watch pages.
- `https://generativelanguage.googleapis.com/*`: Used exclusively when you explicitly configure your own Gemini API key and enable the optional AI translation toggle.

### 5. Contact
For privacy questions or support, please open an issue at:  
https://github.com/gitcodeci19/fix-youtube-subtitles/issues

---

## Türkçe

### 1. Genel Bakış
**Fix YouTube Subtitles**, Chrome, Edge, Brave ve Firefox için geliştirilmiş, YouTube'un kendi altyazılarını daha okunaklı hale getiren tarayıcı içi bir eklentidir. Geliştirici herhangi bir sunucu, analiz/telemetri aracı, reklam ağı veya takip sistemi **işletmez**; kişisel kullanıcı verilerini **toplamaz, saklamaz, satmaz veya üçüncü taraflarla paylaşmaz**.

### 2. Yalnızca Tarayıcıda Yerel Depolama
Kullanıcı tercihleri yalnızca kendi tarayıcınızda yerel eklenti depolamasında (`storage.local`) tutulur:
- Seçili hedef altyazı dili (örn. `tr`, `en`, `es`)
- Görünüm modu (`karaoke` veya `plain`), ses etiketi filtresi ve görünürlük durumu
- Yazı boyutu (`14px`–`56px`) ve oynatıcı içindeki özel dikey konum
- İsteğe bağlı olarak kullanıcının kendi girdiği Gemini API anahtarı/yedekleri ve yerel çeviri önbelleği (yalnızca kullanıcı bu özelliği açtığında)

Tarama geçmişi, YouTube izleme geçmişi veya kişisel kimlik bilgileri kesinlikle kaydedilmez ve dışarı aktarılmaz. Eklenti kaldırıldığında yerel ayarlar tarayıcıdan silinir.

### 3. Ağ İstekleri
- **Varsayılan mod (API anahtarı olmadan):** Fix YouTube Subtitles harici hiçbir geliştirici veya üçüncü taraf sunucuya bağlanmaz. Yalnızca siz etkinleştirdiğinizde açık YouTube sekmesinin kendi `timedtext` altyazı verisini (`https://www.youtube.com/api/timedtext?...&fmt=json3`) tarayıcı içinden okur.
- **İsteğe Bağlı Gemini AI Çeviri:** Yalnızca kullanıcı kendi Google Gemini API anahtarını girip **Gemini AI Çeviri (İsteğe Bağlı)** anahtarını açarsa, aktif videonun altyazı metinleri ve video başlığı doğrudan kullanıcının tarayıcısından kendi API anahtarıyla Google Gemini API'sine (`https://generativelanguage.googleapis.com/*`) gönderilir. Hiçbir veri geliştirici sunucusundan geçmez.

### 4. İzinler
- `storage`: Dil seçimi, görünüm modu, boyut, konum ve isteğe bağlı API anahtarlarını tarayıcınızda yerel olarak saklar.
- `https://www.youtube.com/*`: YouTube oynatıcısı içine altyazı katmanı ve kontrol butonunu yerleştirip aktif videonun altyazısını düzenler.
- `https://generativelanguage.googleapis.com/*`: Yalnızca kullanıcı kendi Gemini API anahtarını ekleyip isteğe bağlı yapay zeka çevirisini açtığında kullanılır.

### 5. İletişim
Gizlilik veya destek soruları için:  
https://github.com/gitcodeci19/fix-youtube-subtitles/issues
