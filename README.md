<div align="center">
  <img src="icons/icon128.png" alt="IG Orbit Logo" width="88" height="88" />
  <h1>IG Orbit — Instagram Follower &amp; Unfollow Manager</h1>
  <p>
    <strong>A privacy-first, local-only Manifest V3 Chrome extension to analyze your Instagram audience, spot non-followers, protect whitelisted accounts, and batch-unfollow safely with anti-ban pacing.</strong>
  </p>
  <p>
    Built by <a href="https://github.com/mdey0108"><strong>Mahesh Kumar Dey</strong></a> (@mdey0108)
  </p>
  <p>
    <img src="https://img.shields.io/badge/Manifest-V3-ec4899?style=flat-square" alt="Manifest V3" />
    <img src="https://img.shields.io/badge/Privacy-100%25%20Local-10b981?style=flat-square" alt="100% Local Privacy" />
    <img src="https://img.shields.io/badge/Tests-Unit%20%2B%20Playwright%20E2E-8b5cf6?style=flat-square" alt="Tests Passing" />
    <img src="https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square" alt="MIT License" />
  </p>
</div>

---

## Screenshots

| Follower Studio Dashboard | Compact Extension Popup |
| :---: | :---: |
| <img src="docs/screenshots/dashboard.png" alt="IG Orbit Follower Dashboard" width="640" /> | <img src="docs/screenshots/popup.png" alt="IG Orbit Extension Popup" width="320" /> |

---

## Key Features

- **Smart Audience Breakdown**: Scans your active `instagram.com` session and organizes accounts into:
  - **Not Following Back** — accounts you follow that do not follow you back
  - **Mutuals** — accounts where you follow each other
  - **Fans** — people who follow you that you don't follow back (with 1-click **Follow Back**)
  - **All Following** & **All Followers**
- **One-Click Safe Bulk Unfollow**:
  - Select **Top 25**, **Top 50**, or **All** filtered non-followers and run a paced unfollow queue with live countdowns, **Pause / Resume / Stop** controls, and automatic periodic cooldown breaks.
- **Anti-Ban Guardrails & Auto-Stop**:
  - Randomized human-like delays between requests, configurable daily safety caps, and instant auto-stop on HTTP `429`, `feedback_required`, session expiry, or verification checkpoints.
- **Whitelist & Verified Protection**:
  - Protect close friends, family, or favorite creators in one click so bulk unfollows never remove them. Includes an optional toggle to automatically skip verified accounts on bulk selection.
- **Resilient Instagram Web Engine**:
  - Runs inside `instagram.com`'s `MAIN` world context with automatic `PolarisViewer` + cookie session detection, GraphQL mutation execution (`usePolarisUnfollowMutation` with dynamic live `doc_id`, `DTSGInitData`, `LSD`, `jazoest`), Meta `for (;;);` / NDJSON parsing, and REST fallbacks.
- **Search, Filter, Activity Log & CSV Export**:
  - Filter by `@username`, display name, verified/private/protected status, inspect every action in the local **Activity Log**, and export any filtered view to a formula-injection-safe CSV.
- **Zero External Servers**:
  - No third-party backend, no tracking, and no passwords stored. Everything remains strictly inside your browser's `chrome.storage.local`.

---

## Installation (Load Unpacked in Chrome)

1. Download or clone this repository:
   ```bash
   git clone https://github.com/mdey0108/ig-orbit.git
   ```
2. Open Chrome (or Edge / Brave) and go to `chrome://extensions/`.
3. Enable **Developer mode** in the top-right corner.
4. Click **Load unpacked** and select the cloned `ig-orbit` (`insta-follower-manager`) folder.
5. Pin **IG Orbit** to your browser toolbar for quick access.

---

## Quick Start

1. Open [instagram.com](https://www.instagram.com/) and sign in to your account.
2. Click the **IG Orbit** icon in your toolbar (or the floating **IG Orbit** pill in the bottom-right corner of Instagram) and open the **Follower Dashboard**.
3. Click **Scan Followers** to inspect your `Following` and `Followers` lists.
4. Review the **Not Following Back** tab, mark any friends as **Protected**, select accounts, and click **Unfollow Selected**.

---

## Safety & Pacing Presets

| Preset | Delay Between Unfollows | Cooldown Break | Default Daily Cap |
| :--- | :--- | :--- | :--- |
| **Ultra Safe** | 8 – 14 seconds | 60s every 10 actions | 50 / day |
| **Balanced (Default)** | 5 – 9 seconds | 45s every 15 actions | 75 / day |
| **Brisk** | 3 – 6 seconds | 35s every 20 actions | 100 / day |

> **Tip:** Stick to **Balanced** or **Ultra Safe** on newer accounts. If Instagram ever triggers a temporary rate limit, IG Orbit pauses automatically—wait 15–30 minutes before resuming.

---

## Architecture

```mermaid
flowchart LR
    UI["Popup & Dashboard UI<br/>(src/popup, src/dashboard)"] <-->|chrome.runtime + storage| SW["Background Worker<br/>(src/background/background.js)"]
    SW <-->|chrome.tabs + cookies| CS["Content Engine (ISOLATED)<br/>(src/content/content.js)"]
    CS <-->|window.postMessage| PB["Page Bridge (MAIN World)<br/>(src/content/instagram-page-bridge.js)"]
    PB <-->|Same-Origin Fetch| IG["instagram.com<br/>(GraphQL & REST APIs)"]
```

---

## Project Structure

```text
ig-orbit/
├── .github/workflows/ci.yml        # GitHub Actions CI (unit tests, syntax & MV3 checks)
├── docs/screenshots/               # Dashboard & Popup preview images
├── icons/                          # Extension icons (16, 48, 128 px)
├── src/
│   ├── background/background.js    # Tab discovery, auto-injection, cookie auth & badge updates
│   ├── content/
│   │   ├── instagram-page-bridge.js# MAIN-world Instagram GraphQL/REST bridge
│   │   └── content.js              # Scan & unfollow queue state machine + Shadow DOM launcher
│   ├── dashboard/                  # Full-screen Follower Studio UI, About/Creator & Settings modals
│   ├── popup/                      # Compact toolbar popup UI
│   └── shared/
│       ├── constants.js            # Storage keys, pacing presets, message types
│       └── logic.js                # Pure diffing, filtering, Meta JSON parser, CSV & error utils
├── tests/
│   ├── logic.test.js               # Node built-in test runner unit suite
│   └── e2e_extension_test.py       # Playwright Chromium live MV3 extension test suite
├── CONTRIBUTING.md
├── LICENSE                         # MIT License
├── SECURITY.md
├── manifest.json
└── package.json
```

---

## Development & Testing

```bash
# Run pure logic unit tests
npm test

# Verify JS syntax across all extension files
npm run check

# Run Playwright Chromium end-to-end extension tests (requires Python + playwright)
python tests/e2e_extension_test.py
```

---

## Author

**Mahesh Kumar Dey**
- GitHub: [@mdey0108](https://github.com/mdey0108)
- Portfolio: [mdey0108.github.io](https://mdey0108.github.io)

---

## Disclaimer & License

This extension is built for personal account management and educational purposes. It interacts with Instagram strictly through your own logged-in browser session and is not affiliated with or endorsed by Instagram or Meta. Use responsibly with conservative pacing limits.

Licensed under the [MIT License](LICENSE).
