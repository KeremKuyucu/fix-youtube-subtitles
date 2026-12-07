**🇬🇧 English** · [🇹🇷 Türkçe](docs/i18n/README.tr.md) · [🇪🇸 Español](docs/i18n/README.es.md) · [🇩🇪 Deutsch](docs/i18n/README.de.md) · [🇫🇷 Français](docs/i18n/README.fr.md) · [🇧🇷 Português](docs/i18n/README.pt.md) · [🇮🇹 Italiano](docs/i18n/README.it.md) · [🇳🇱 Nederlands](docs/i18n/README.nl.md) · [🇷🇺 Русский](docs/i18n/README.ru.md) · [🇸🇦 العربية](docs/i18n/README.ar.md) · [🇯🇵 日本語](docs/i18n/README.ja.md) · [🇰🇷 한국어](docs/i18n/README.ko.md) · [🇨🇳 简体中文](docs/i18n/README.zh.md) · [🇮🇳 हिन्दी](docs/i18n/README.hi.md) · [🇵🇱 Polski](docs/i18n/README.pl.md) · [🇺🇦 Українська](docs/i18n/README.uk.md) · [🇸🇪 Svenska](docs/i18n/README.sv.md) · [🇮🇩 Indonesia](docs/i18n/README.id.md)

# Fix YouTube Subtitles (AI Dubbing)

Fixes YouTube's broken auto-translated captions and adds **free multi-speaker AI dubbing** in 18 languages — for **Chrome, Edge, Brave, and Firefox**.

<p align="left">
  <a href="https://chromewebstore.google.com/detail/mofinhcilgbdlokjhjjkabineafjoich"><img src="https://img.shields.io/chrome-web-store/v/mofinhcilgbdlokjhjjkabineafjoich?style=for-the-badge&logo=googlechrome&logoColor=white&label=Chrome&color=0ea5e9" alt="Chrome Web Store" /></a>
  <a href="https://addons.mozilla.org/firefox/addon/fix-youtube-subtitles/"><img src="https://img.shields.io/amo/v/fix-youtube-subtitles?style=for-the-badge&logo=firefoxbrowser&logoColor=white&label=Firefox&color=ff7139" alt="Firefox Add-ons" /></a>
  <a href="https://github.com/gitcodeci19/fix-youtube-subtitles/releases/latest"><img src="https://img.shields.io/github/v/release/gitcodeci19/fix-youtube-subtitles?style=for-the-badge&logo=github&logoColor=white&label=Release&color=10b981" alt="Release" /></a>
  <a href="https://github.com/gitcodeci19/fix-youtube-subtitles/releases"><img src="https://img.shields.io/github/downloads/gitcodeci19/fix-youtube-subtitles/total?style=for-the-badge&logo=github&logoColor=white&label=Downloads&color=7c3aed" alt="Downloads" /></a>
  <a href="https://github.com/gitcodeci19/fix-youtube-subtitles/stargazers"><img src="https://img.shields.io/github/stars/gitcodeci19/fix-youtube-subtitles?style=for-the-badge&logo=github&logoColor=white&label=Stars&color=f59e0b" alt="Stars" /></a>
</p>

- **Free AI Dubbing:** Multi-speaker & gender-aware voices synced to the video using your own free Gemini API key (starts in ~20–30s).
- **Clean Subtitles:** Turns fragmented YouTube captions into full sentences, with dual subtitles, click-to-translate, transcript, and `.srt` export.

<table>
  <tr>
    <th width="50%">YouTube Original (<code>• CC</code> off)</th>
    <th width="50%">Fix YouTube Subtitles (<code>• CC</code> green)</th>
  </tr>
  <tr>
    <td><img src="docs/screenshots/en/02-youtube-original.png" alt="YouTube Original Subtitles" /></td>
    <td><img src="docs/screenshots/en/01-fixed-subtitles.png" alt="Fix YouTube Subtitles Active" /></td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/en/03-ai-dubbing.png" alt="AI Dubbing with Karaoke Subtitles and Studio Voice Picker" />
</p>

## Install

| Browser | Official Store |
| :--- | :--- |
| **Chrome / Edge / Brave** | **[Install from Chrome Web Store →](https://chromewebstore.google.com/detail/mofinhcilgbdlokjhjjkabineafjoich)** |
| **Firefox** | **[Install from Firefox Add-ons →](https://addons.mozilla.org/firefox/addon/fix-youtube-subtitles/)** |

<details>
<summary><strong>Manual Installation (ZIP)</strong></summary>

- **Chrome (Subtitle Fix / AI Dubbing):** `Fix-YouTube-Subtitles-v1.1.0-Chrome (Subtitle Fix - AI Dubbing).zip`
- **Chrome (Subtitle Fix + TTS Dubbing):** `Fix-YouTube-Subtitles-v1.1.0-Chrome (Subtitle Fix + TTS Dubbing).zip` *(includes offline local TTS)*
- **Mozilla (Subtitle Fix / AI Dubbing):** `Fix-YouTube-Subtitles-v1.1.0-Mozilla (Subtitle Fix - AI Dubbing).zip`

1. Download & extract from **[Releases](https://github.com/gitcodeci19/fix-youtube-subtitles/releases/latest)**.
2. **Chrome / Edge / Brave:** `chrome://extensions` → **Developer mode** → **Load unpacked**.
3. **Firefox:** `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on...** → select `manifest.json`.

</details>
