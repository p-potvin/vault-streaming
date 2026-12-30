// Regression test: every icon inside the video player buttons must be centered
// horizontally and vertically across desktop, subtitle-label, PiP, and mobile states.
const assert = require('assert').strict;
const path = require('path');
const { chromium } = require('playwright');

const TOLERANCE_PX = 0.5;

async function measureButton(page, selector) {
  return page.evaluate((sel) => {
    const b = document.querySelector(sel);
    if (!b) return null;
    const r = b.getBoundingClientRect();
    const cs = getComputedStyle(b);
    const svg = b.querySelector('svg');
    const sr = svg ? svg.getBoundingClientRect() : null;
    return {
      sel,
      width: r.width,
      height: r.height,
      display: cs.display,
      justifyContent: cs.justifyContent,
      alignItems: cs.alignItems,
      dx: sr ? (sr.left + sr.width / 2) - (r.left + r.width / 2) : null,
      dy: sr ? (sr.top + sr.height / 2) - (r.top + r.height / 2) : null,
    };
  }, selector);
}

async function measureCombinedChildren(page, selector) {
  return page.evaluate((sel) => {
    const b = document.querySelector(sel);
    if (!b) return null;
    const r = b.getBoundingClientRect();
    const cs = getComputedStyle(b);
    const children = [...b.children].map((c) => c.getBoundingClientRect());
    const left = Math.min(...children.map((c) => c.left));
    const right = Math.max(...children.map((c) => c.right));
    const top = Math.min(...children.map((c) => c.top));
    const bottom = Math.max(...children.map((c) => c.bottom));
    return {
      sel,
      width: r.width,
      height: r.height,
      display: cs.display,
      justifyContent: cs.justifyContent,
      dx: ((left + right) / 2) - (r.left + r.width / 2),
      dy: ((top + bottom) / 2) - (r.top + r.height / 2),
    };
  }, selector);
}

function checkCentered(failures, label, m, { circular = false } = {}) {
  if (!m) {
    failures.push(`${label}: element missing`);
    return;
  }
  if (m.width === 0 || m.height === 0) {
    failures.push(`${label} ${m.sel}: hidden (${m.width}x${m.height})`);
    return;
  }
  if (m.dx === null || m.dy === null) {
    failures.push(`${label} ${m.sel}: SVG missing`);
    return;
  }
  if (Math.abs(m.dx) > TOLERANCE_PX || Math.abs(m.dy) > TOLERANCE_PX) {
    failures.push(
      `${label} ${m.sel}: off-center dx=${m.dx.toFixed(2)}px dy=${m.dy.toFixed(2)}px (display=${m.display}, justify=${m.justifyContent})`
    );
  }
  if (circular && Math.abs(m.width - m.height) > TOLERANCE_PX) {
    failures.push(
      `${label} ${m.sel}: not circular (${m.width.toFixed(1)}x${m.height.toFixed(1)})`
    );
  }
}

(async () => {
  const failures = [];
  const pageErrors = [];
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const url = 'file:///' + path.resolve(__dirname, '..', 'index.html').replace(/\\/g, '/');
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelectorAll('[data-icon-hydrated]').length > 0, { timeout: 5000 });
    await page.waitForTimeout(200);

    // 1. Desktop default
    await page.evaluate(() => {
      const ov = document.getElementById('boot-overlay');
      if (ov) ov.remove();
      const m = document.getElementById('video-modal');
      m.style.display = 'flex';
      m.classList.remove('minimized');
      ['jump-dropdown-container', 'who-container', 'quality-dropdown-container', 'audio-dropdown-container']
        .forEach((id) => { document.getElementById(id).style.display = 'inline-block'; });
      ['btn-episodes', 'btn-autoplay', 'btn-upscale']
        .forEach((id) => { document.getElementById(id).style.display = ''; });
      document.getElementById('custom-controls').style.opacity = '1';
      document.getElementById('player-topbar').style.opacity = '1';
    });

    const desktopBtns = [
      '#btn-clip', '#btn-jump', '#btn-who', '#close-modal',
      '#btn-prev', '#btn-playpause', '#btn-next', '#btn-volume-icon',
      '#btn-autoplay', '#btn-quality', '#btn-episodes', '#btn-audio',
      '#btn-subtitles', '#btn-upscale', '#minimize-modal', '#btn-fullscreen',
    ];
    for (const sel of desktopBtns) {
      checkCentered(failures, 'desktop', await measureButton(page, sel));
    }

    // 2. Desktop #btn-subtitles with CC label
    await page.evaluate(() => {
      const btn = document.getElementById('btn-subtitles');
      btn.innerHTML = window.icons.subtitles('', 'width:14px; height:14px; display:block; flex-shrink:0;') + '<span>CC</span>';
    });
    const subCombined = await measureCombinedChildren(page, '#btn-subtitles');
    if (subCombined.justifyContent !== 'center') {
      failures.push(`desktop-sub-label #btn-subtitles: justifyContent="${subCombined.justifyContent}" (expected "center")`);
    }
    if (Math.abs(subCombined.dx) > TOLERANCE_PX || Math.abs(subCombined.dy) > TOLERANCE_PX) {
      failures.push(
        `desktop-sub-label #btn-subtitles: off-center dx=${subCombined.dx.toFixed(2)}px dy=${subCombined.dy.toFixed(2)}px`
      );
    }

    // 3. Minimized PiP (desktop)
    await page.evaluate(() => {
      document.getElementById('video-modal').classList.add('minimized');
      document.getElementById('pip-controls-overlay').style.display = 'flex';
    });
    for (const sel of ['#pip-close-btn', '#pip-btn-prev', '#pip-btn-play', '#pip-btn-next']) {
      checkCentered(failures, 'pip-desktop', await measureButton(page, sel), { circular: true });
    }

    // 4. Mobile web client (390x844)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      document.documentElement.classList.add('vw-web-client');
      document.body.classList.add('is-mobile', 'vw-player-open');
      document.getElementById('video-modal').classList.remove('minimized');
      document.getElementById('pip-controls-overlay').style.display = 'none';
      const btn = document.getElementById('btn-subtitles');
      btn.innerHTML = window.icons.subtitles('', 'width:16px; height:16px; display:block;');
    });
    const mobileBtns = [
      '#close-modal', '#btn-prev', '#btn-playpause', '#btn-next',
      '#btn-episodes', '#btn-audio', '#btn-subtitles', '#minimize-modal', '#btn-fullscreen',
    ];
    for (const sel of mobileBtns) {
      checkCentered(failures, 'mobile', await measureButton(page, sel));
    }

    // 4b. Mobile PiP circles
    await page.evaluate(() => {
      document.getElementById('video-modal').classList.add('minimized');
      document.getElementById('pip-controls-overlay').style.display = 'flex';
    });
    for (const sel of ['#pip-close-btn', '#pip-btn-prev', '#pip-btn-play', '#pip-btn-next']) {
      checkCentered(failures, 'pip-mobile', await measureButton(page, sel), { circular: true });
    }

    if (pageErrors.length) {
      failures.push(`page errors: ${pageErrors.join(' | ')}`);
    }

    assert.equal(failures.length, 0, 'Player button centering failures:\n  - ' + failures.join('\n  - '));
    console.log('PASS: all player button icons are centered across desktop, subtitle-label, PiP, and mobile states.');
  } finally {
    await browser.close();
  }
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
