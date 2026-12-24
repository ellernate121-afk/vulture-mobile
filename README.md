# Vulture Mobile V2

Android app for the Vulture project. It has four tabs:

- **News**: world news from public RSS feeds (mainstream and independent sources), an AI Brief that gets to the point, an AI question box, and an "AI more info" button that reads the full article and summarizes it.
- **AI**: a chat tab. It talks to Pollinations (or your own endpoint). You can set **temperature** (0 to 2, higher = more random), **top K** (0 = off; some models ignore it) and the **system prompt** (the chat style) in AI settings.
- **Weather**: local weather from Open-Meteo using your phone's location. No API key needed.
- **Vulture**: a button that boots the Vulture training loop on GitHub (`ellernate121-afk/vulture`), plus recent run status.

## Install the APK (Moto G 2025)

1. Open the latest release: https://github.com/ellernate121-afk/vulture-mobile/releases/latest
2. Download `vulture-mobile-v2.apk` on your phone.
3. Open the file. If Android asks, allow "Install unknown apps" for your browser or file manager.
4. Open **Vulture Mobile** and allow **Location** when the Weather tab asks.

Minimum: Android 8.0. Built for Android 14+ (works on Android 15/16).

## Notes

- **AI**: the default endpoint is Pollinations (`https://text.pollinations.ai/openai`, model `openai-fast`), which needs no key. It allows about one request every 45 seconds and about 100 replies a day per IP. If it is busy, the app shows a local summary or local headline search. To use another AI, open **AI settings** in the AI tab and enter any OpenAI-compatible endpoint, model and key. Temperature, top K and the system prompt are saved there too.
- **Uncensored / independent news**: the feed list mixes mainstream wires with independent outlets (The Intercept, Drop Site News, The Grayzone, Scheerpost, Consortium News, MintPress News, Antiwar.com). The app does not filter the stories. AI answers are told not to censor or moralize, and to say when a claim is unconfirmed.
- **Vulture training button**: needs a GitHub token saved in the Vulture tab. Make a fine-grained token at https://github.com/settings/personal-access-tokens/new with access to the `vulture` repo and permission **Actions: Read and write**. The token is stored only in the app's private data on the phone. The button dispatches `.github/workflows/vulture_loop.yml` on `main`, which starts the next training chunk when no run is active.
- **Location**: the app requests location only when you open the Weather tab or tap "Use my location". Coordinates go to Open-Meteo (forecast) and BigDataCloud (place name).

## Build

GitHub Actions builds the APK on every push to `main` (`.github/workflows/build-apk.yml`) and attaches it to release `v2`.

Local build needs JDK 17 and the Android SDK (platform 35):

```bash
gradle assembleDebug
```

The APK is `app/build/outputs/apk/debug/app-debug.apk`.

## Project layout

- `app/src/main/java/com/vulture/mobile/MainActivity.java`: WebView host, HTTP bridge, GitHub API calls, geolocation permission.
- `app/src/main/assets/index.html`, `styles.css`, `app.js`: the whole app UI and logic.
- `.github/workflows/build-apk.yml`: builds and publishes the APK.
