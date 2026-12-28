'use strict';

/* Static guards on the app shell. The one that matters most:
   the stylesheet MUST carry the `[hidden] { display: none
   !important; }` guard. Without it, a CSS display rule on a
   section (e.g. .auth-wrap's display:flex) silently outranks
   the hidden attribute, and a "hidden" view stays on screen —
   the bug that left the sign-in card up after a successful
   sign-in on Dec 28, 2026. */

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const pub = path.join(__dirname, '..', 'public');
const css = fs.readFileSync(path.join(pub, 'css', 'style.css'), 'utf8');
const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
const sw = fs.readFileSync(path.join(pub, 'sw.js'), 'utf8');

test('css: the [hidden] guard rule is present', () => {
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important/);
});

test('shell: auth and app views both start hidden and are toggled by id', () => {
  assert.match(html, /id="auth-view"[^>]*hidden/);
  assert.match(html, /id="app-view"[^>]*hidden/);
  const appJs = fs.readFileSync(path.join(pub, 'js', 'app.js'), 'utf8');
  assert.match(appJs, /\$\('auth-view'\)\.hidden = true/);
  assert.match(appJs, /\$\('app-view'\)\.hidden = false/);
});

test('sw: a shell version is declared', () => {
  assert.match(sw, /const SHELL_VERSION = 'v\d+';/);
});

test('app js: no native browser dialogs remain (in-app modal only)', () => {
  const appJs = fs.readFileSync(path.join(pub, 'js', 'app.js'), 'utf8');
  // The dialog helpers are dialogAlert/dialogConfirm/dialogPrompt;
  // a bare alert(/confirm(/prompt( call is the browser popup.
  assert.doesNotMatch(appJs, /(?<![\w.])alert\(/);
  assert.doesNotMatch(appJs, /(?<![\w.])confirm\(/);
  assert.doesNotMatch(appJs, /(?<![\w.])prompt\(/);
  assert.match(appJs, /function dialogAlert/);
  assert.match(appJs, /function dialogConfirm/);
  assert.match(appJs, /function dialogPrompt/);
});

test('theme: the deep-purple palette is in place', () => {
  // Daniel, Dec 28, 2026: the app "used to be very purple".
  assert.match(css, /--bg:\s*#1d0228/);
  assert.match(css, /color-scheme:\s*dark/);
});

test('share + install: the day-picture share and the PWA install option exist', () => {
  const appJs = fs.readFileSync(path.join(pub, 'js', 'app.js'), 'utf8');
  assert.match(html, /id="share-day"/);
  assert.match(html, /id="install-app"/);
  assert.match(appJs, /function renderDayCanvas/);
  assert.match(appJs, /navigator\.share/);
  assert.match(appJs, /beforeinstallprompt/);
});

test('splash + icons: the logo is the loading screen and the PWA icon', () => {
  const appJs = fs.readFileSync(path.join(pub, 'js', 'app.js'), 'utf8');
  const manifest = fs.readFileSync(path.join(pub, 'manifest.webmanifest'), 'utf8');
  // Loading screen: the splash overlay carries the logo and the
  // app fades it out once a view is ready.
  assert.match(html, /id="splash"/);
  assert.match(html, /class="splash-logo" src="\/icons\/logo\.svg"/);
  assert.match(appJs, /function hideSplash/);
  assert.match(appJs, /SPLASH_MIN_MS = 2500/);
  // Home icon: the SVG itself is a manifest icon, backed by PNG
  // renders of the same artwork (real files, not placeholders).
  assert.match(manifest, /\/icons\/logo\.svg/);
  for (const f of ['icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png']) {
    const { size } = fs.statSync(path.join(pub, 'icons', f));
    assert.ok(size > 5000, `${f} should be a real render of the logo, got ${size} bytes`);
  }
});
