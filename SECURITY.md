# Security & Privacy Policy

## Local-Only Data Guarantee
**IG Orbit** is designed to run 100% locally inside your Chrome browser:
- **No external servers or analytics**: The extension only communicates with `https://www.instagram.com/*` and `https://instagram.com/*` directly from your browser session.
- **No password collection**: IG Orbit never asks for or stores your Instagram password. It leverages your active logged-in browser session and `chrome.cookies` strictly inside your local extension context.
- **Local storage**: Scan snapshots, whitelists, pacing preferences, and action history stay inside Chrome's `chrome.storage.local` on your own device and can be cleared anytime from **Settings → Clear Scan Cache**.
- **CSP compliance**: Manifest V3 compliant with zero remote scripts, zero `eval`, and strict DOM text escaping (`textContent`) to prevent XSS from untrusted Instagram profile names.

## Reporting a Vulnerability
If you discover a security or privacy issue in IG Orbit, please open a confidential security advisory or issue on the repository at [github.com/mdey0108/ig-orbit/security](https://github.com/mdey0108/ig-orbit/security) rather than posting exploits publicly.
