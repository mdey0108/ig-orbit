# Contributing to IG Orbit

Contributions, bug reports, and UI/API compatibility improvements are warmly welcome!

## Development Setup
1. Clone the repository:
   ```bash
   git clone https://github.com/mdey0108/ig-orbit.git
   cd ig-orbit
   ```
2. Run unit tests & syntax checks:
   ```bash
   npm test
   npm run check
   ```
3. (Optional) Run the Playwright Chromium end-to-end extension suite:
   ```bash
   python tests/e2e_extension_test.py
   ```
4. Load the folder in Chrome (`chrome://extensions/` → **Developer mode** → **Load unpacked**).

## Coding Guidelines
- Keep `src/shared/logic.js` pure and framework-free so every core algorithm remains unit-testable in Node.
- Never use `innerHTML` with untrusted Instagram data (`username`, `fullName`, error snippets) — always use `textContent` and `document.createElement`.
- Preserve Manifest V3 CSP rules (no inline `<script>`, no inline `on*=` attributes, no remote script URLs).
- Keep unfollow pacing conservative and never disable rate-limit/checkpoint safety stops.

## Submitting Pull Requests
- Ensure `npm test` and `npm run check` pass before opening a PR.
- Keep commits focused and describe how you verified your changes.
