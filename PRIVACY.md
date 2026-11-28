# Fix YouTube Subtitles — Privacy Policy / Gizlilik Politikası

**Last updated / Son güncelleme:** 2026-11-28

---

## English

### 1. Overview
**Fix YouTube Subtitles** is a 100% browser-side Chrome extension that reformats YouTube's built-in captions for readability. The developer does **not** operate any backend servers, analytics, telemetry, ads, or user tracking systems, and does **not** collect, store, sell, rent, or transfer personal user data.

### 2. Local Browser Storage Only
User preferences are stored strictly inside your own browser using Chrome's `chrome.storage.local` API:
- Selected target subtitle language (e.g. `en`, `tr`, `es`)
- Subtitle display mode (`karaoke` or `plain`) and visibility toggle
- Font size (`14px`–`56px`) and custom vertical position inside the video player

No browsing history, search history, YouTube watch history, or personal identifiers are ever recorded or transmitted. Uninstalling the extension removes all stored preferences.

### 3. Network Activity
Fix YouTube Subtitles does **not** communicate with any third-party or developer-owned servers. It only reads the active YouTube video's built-in caption timedtext stream (`https://www.youtube.com/api/timedtext?...&fmt=json3`) inside the browser tab when triggered by the user.

### 4. Permissions
- `storage`: Persists your subtitle language, display mode, font size, and overlay position locally.
- `https://www.youtube.com/*`: Displays the in-player subtitle overlay, control button, and caption formatter on YouTube watch pages.

### 5. Contact
For privacy questions or support, please open an issue at:  
https://github.com/gitcodeci19/fix-youtube-subtitles/issues

---

## Türkçe

### 1. Genel Bakış
**Fix YouTube Subtitles**, YouTube'un kendi altyazılarını daha okunaklı hale getiren, %100 tarayıcı içinde çalışan bir Chrome eklentisidir. Geliştirici herhangi bir sunucu, analiz/telemetri aracı, reklam ağı veya takip sistemi **işletmez**; kişisel kullanıcı verilerini **toplamaz, saklamaz, satmaz veya üçüncü taraflarla paylaşmaz**.

### 2. Yalnızca Tarayıcıda Yerel Depolama
Kullanıcı tercihleri yalnızca kendi tarayıcınızda `chrome.storage.local` API'si ile tutulur:
- Seçili hedef altyazı dili (örn. `tr`, `en`, `es`)
- Görünüm modu (`karaoke` veya `plain`) ve görünürlük durumu
- Yazı boyutu (`14px`–`56px`) ve oynatıcı içindeki özel dikey konum

Tarama geçmişi, YouTube izleme geçmişi veya kişisel kimlik bilgileri kesinlikle kaydedilmez ve dışarı aktarılmaz. Eklenti kaldırıldığında yerel ayarlar tarayıcıdan silinir.

### 3. Ağ İstekleri
Fix YouTube Subtitles harici hiçbir geliştirici veya üçüncü taraf sunucuya bağlanmaz. Yalnızca kullanıcı altyazıyı etkinleştirdiğinde açık YouTube sekmesinin kendi `timedtext` altyazı verisini (`https://www.youtube.com/api/timedtext?...&fmt=json3`) tarayıcı içinden okur.

### 4. İzinler
- `storage`: Dil seçimi, görünüm modu, boyut ve konum tercihlerini tarayıcınızda yerel olarak saklar.
- `https://www.youtube.com/*`: YouTube oynatıcısı içine altyazı katmanı ve kontrol butonunu yerleştirip aktif videonun altyazısını düzenler.

### 5. İletişim
Gizlilik veya destek soruları için:  
https://github.com/gitcodeci19/fix-youtube-subtitles/issues
