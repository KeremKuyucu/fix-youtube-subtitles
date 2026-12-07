[🇬🇧 English](../../README.md) · **🇹🇷 Türkçe** · [🇪🇸 Español](README.es.md) · [🇩🇪 Deutsch](README.de.md) · [🇫🇷 Français](README.fr.md) · [🇧🇷 Português](README.pt.md) · [🇮🇹 Italiano](README.it.md) · [🇳🇱 Nederlands](README.nl.md) · [🇷🇺 Русский](README.ru.md) · [🇸🇦 العربية](README.ar.md) · [🇯🇵 日本語](README.ja.md) · [🇰🇷 한국어](README.ko.md) · [🇨🇳 简体中文](README.zh.md) · [🇮🇳 हिन्दी](README.hi.md) · [🇵🇱 Polski](README.pl.md) · [🇺🇦 Українська](README.uk.md) · [🇸🇪 Svenska](README.sv.md) · [🇮🇩 Indonesia](README.id.md)

# Fix YouTube Subtitles (Altyazı Düzeltme + AI Dublaj)

YouTube'un bozuk otomatik altyazılarını düzeltir ve 18 dilde **ücretsiz çoklu konuşmacı Yapay Zeka Dublaj** ekler — **Chrome, Edge, Brave ve Firefox** desteklidir.

<p align="left">
  <a href="https://chromewebstore.google.com/detail/mofinhcilgbdlokjhjjkabineafjoich"><img src="https://img.shields.io/chrome-web-store/v/mofinhcilgbdlokjhjjkabineafjoich?style=for-the-badge&logo=googlechrome&logoColor=white&label=Chrome&color=0ea5e9" alt="Chrome Web Store" /></a>
  <a href="https://addons.mozilla.org/tr/firefox/addon/fix-youtube-subtitles/"><img src="https://img.shields.io/amo/v/fix-youtube-subtitles?style=for-the-badge&logo=firefoxbrowser&logoColor=white&label=Firefox&color=ff7139" alt="Firefox Add-ons" /></a>
  <a href="https://github.com/gitcodeci19/fix-youtube-subtitles/releases/latest"><img src="https://img.shields.io/github/v/release/gitcodeci19/fix-youtube-subtitles?style=for-the-badge&logo=github&logoColor=white&label=S%C3%BCr%C3%BCm&color=10b981" alt="Sürüm" /></a>
  <a href="https://github.com/gitcodeci19/fix-youtube-subtitles/releases"><img src="https://img.shields.io/github/downloads/gitcodeci19/fix-youtube-subtitles/total?style=for-the-badge&logo=github&logoColor=white&label=%C4%B0ndirme&color=7c3aed" alt="İndirme" /></a>
  <a href="https://github.com/gitcodeci19/fix-youtube-subtitles/stargazers"><img src="https://img.shields.io/github/stars/gitcodeci19/fix-youtube-subtitles?style=for-the-badge&logo=github&logoColor=white&label=Y%C4%B1ld%C4%B1z&color=f59e0b" alt="Yıldız" /></a>
</p>

- **Ücretsiz AI Dublaj:** Kendi ücretsiz Gemini API anahtarınızla her konuşmacıya ayrı doğal ses, videoyla senkron (~20–30 sn'de başlar).
- **Temiz Altyazı:** Dağınık YouTube altyazılarını tam cümleye çevirir; çift dil, tıkla-çevir, transkript ve `.srt` indirme destekler.

<table>
  <tr>
    <th width="50%">YouTube Orijinal (<code>• CC</code> kapalı)</th>
    <th width="50%">Fix YouTube Subtitles (<code>• CC</code> yeşil)</th>
  </tr>
  <tr>
    <td><img src="../screenshots/tr/02-youtube-original.png" alt="YouTube Original Subtitles" /></td>
    <td><img src="../screenshots/tr/01-fixed-subtitles.png" alt="Fix YouTube Subtitles Active" /></td>
  </tr>
</table>

<p align="center">
  <img src="../screenshots/tr/03-ai-dubbing.png" alt="Karaoke Altyazılı AI Dublaj ve Stüdyo Ses Seçimi" />
</p>

## Türkçe Dublaj Demo

https://github.com/user-attachments/assets/646641cc-7738-4e52-9beb-c48b45180acc

## Kurulum

| Tarayıcı | Resmî Mağaza |
| :--- | :--- |
| **Chrome / Edge / Brave** | **[Chrome Web Mağazası'ndan Kur →](https://chromewebstore.google.com/detail/mofinhcilgbdlokjhjjkabineafjoich)** |
| **Firefox** | **[Firefox Add-ons'tan Kur →](https://addons.mozilla.org/tr/firefox/addon/fix-youtube-subtitles/)** |

<details>
<summary><strong>Manuel Kurulum (ZIP)</strong></summary>

- **Chrome (Subtitle Fix / AI Dubbing):** `Fix-YouTube-Subtitles-v1.1.0-Chrome (Subtitle Fix - AI Dubbing).zip`
- **Chrome (Subtitle Fix + TTS Dubbing):** `Fix-YouTube-Subtitles-v1.1.0-Chrome (Subtitle Fix + TTS Dubbing).zip` *(API'siz yerel Türkçe TTS içerir)*
- **Mozilla (Subtitle Fix / AI Dubbing):** `Fix-YouTube-Subtitles-v1.1.0-Mozilla (Subtitle Fix - AI Dubbing).zip`

1. **[Releases](https://github.com/gitcodeci19/fix-youtube-subtitles/releases/latest)** sayfasından indirip klasöre çıkartın.
2. **Chrome / Edge / Brave:** `chrome://extensions` → **Geliştirici modu** → **Paketlenmemiş öğe yükle**.
3. **Firefox:** `about:debugging#/runtime/this-firefox` → **Geçici Eklenti Yükle...** → `manifest.json` dosyasını seçin.

</details>
