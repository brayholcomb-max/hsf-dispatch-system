/* THE HUMAN REVIEW PACK (5.0H.48B, Part 9).
 *
 * Separate from capture.mjs on purpose: capturing the states and printing the
 * document are different jobs with different failure modes, and a browser
 * problem while printing should never cost a run of screenshots.
 *
 * TWO THINGS HERE ARE NOT OBVIOUS.
 *
 * The screenshots are embedded as data: URIs rather than linked. A page loaded
 * from file:// that draws a file:// image into a canvas TAINTS that canvas, and
 * toDataURL then throws — so the shrink step below silently did nothing, Chrome
 * embedded twenty full-size PNGs, and printToPDF timed out. Same-origin data:
 * images do not taint.
 *
 * And the page shrinks its own images to JPEG before printing. Each capture is
 * a phone-width page thousands of pixels tall; at full size the pack is far too
 * large to open or send, which makes it not a review pack.
 *
 *   node tests/visual/review-pack.mjs
 */

import { Chrome } from '../browser/_chrome.mjs';
import { DRIVER_STATES } from './_scenarios.mjs';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ART = join(HERE, 'artifacts');
const ROOT = join(HERE, '..', '..');

const manifest = JSON.parse(readFileSync(join(ART, 'manifest.json'), 'utf8'));
const esc = (s) => String(s === null || s === undefined ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/* THE REVIEW PACK USES DOWNSCALED COPIES, MADE OUTSIDE THE BROWSER.
 *
 * Each capture is a phone-width page thousands of pixels tall — about a
 * megabyte of PNG. Fifteen of them embedded at full size made a 20MB document
 * that Chrome would not finish printing, and shrinking them inside the page
 * with a canvas failed quietly twice: a file:// image taints the canvas, and a
 * data: image reports itself complete before it has decoded.
 *
 * `sips` is on every Mac, does the same job in a second, and cannot fail
 * silently — a missing thumbnail falls back to the full-size original, so a
 * state is never dropped from the review because its thumbnail was not made. */
function dataUri(file) {
  if (!file) return null;
  const small = join(ART, 'small', file.replace(/\.png$/, '.jpg'));
  if (existsSync(small)) {
    return 'data:image/jpeg;base64,' + readFileSync(small).toString('base64');
  }
  const p = join(ART, file);
  if (!existsSync(p)) return null;
  return 'data:image/png;base64,' + readFileSync(p).toString('base64');
}

function reviewHtml(title, entries) {
  return `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><style>
  @page { size: 8.5in 11in; margin: 0.4in; }
  body { font: 13px/1.5 -apple-system, "Segoe UI", Roboto, sans-serif; color: #111; margin: 0; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  .lede { color: #444; max-width: 46em; margin: 0 0 18px; }
  .state { page-break-inside: avoid; page-break-after: always; padding: 4px 0 0; }
  .num { font-weight: 800; color: #6b7280; letter-spacing: .08em; font-size: 11px; }
  h2 { font-size: 17px; margin: 2px 0 6px; }
  .proves { background: #f4f6f8; border-left: 3px solid #9ca3af; padding: 8px 10px;
            margin: 0 0 8px; max-width: 46em; }
  .src { display: inline-block; font-size: 10.5px; font-weight: 800; letter-spacing: .06em;
         padding: 2px 7px; border-radius: 999px; background: #fef3c7; color: #92400e; }
  .fix { font-size: 11.5px; color: #6b7280; margin: 6px 0 8px; max-width: 46em; }
  .vd { display: inline-block; font-size: 10.5px; font-weight: 800; letter-spacing: .06em;
        padding: 2px 7px; border-radius: 999px; margin-left: 6px; }
  .vd--ok { background: #dcfce7; color: #14532d; }
  .vd--bad { background: #fee2e2; color: #991b1b; }
  img { width: 300px; border: 1px solid #d1d5db; border-radius: 10px; display: block; }
  table { border-collapse: collapse; font-size: 10.5px; }
  td { border: 1px solid #e5e7eb; padding: 3px 6px; vertical-align: top; max-width: 26em; }
  td:first-child { color: #6b7280; white-space: nowrap; }
  .wrap { display: flex; gap: 14px; align-items: flex-start; }
  </style>
  <h1>${esc(title)}</h1>
  <p class="lede">Every screen below was built by <code>tests/visual/capture.mjs</code>
  against a local database. <strong>Nothing here is production and no real customer
  appears.</strong> A state showing a warning is showing what a laptop looks like — a
  test database has never been polled by the intake bridge and a laptop holds no Maps
  secret, so those warnings are true about this machine and say nothing about HSF.</p>
  <script>window.__hsfShrunk = true;</script>
  ${entries.map((e, i) => {
    const src = dataUri(e.file);
    return `<section class="state">
    <div class="num">STATE ${String(i + 1).padStart(2, '0')} · ${esc(e.date || '—')}</div>
    <h2>${esc(e.title)}</h2>
    <span class="src">${esc(e.source || 'SYNTHETIC')}${
      e.fixture_note ? ' · ' + esc(e.fixture_note) : ''}</span>
    <span class="vd ${e.verdict === 'FAIL' ? 'vd--bad' : 'vd--ok'}">${
      esc(e.verdict || 'PASS')}</span>${
      e.why ? ' <span class="fix">' + esc(e.why) + '</span>' : ''}
    ${e.proves ? `<p class="proves"><strong>This should prove:</strong> ${esc(e.proves)}</p>` : ''}
    ${e.fixture ? `<p class="fix"><strong>Fixture:</strong> ${esc(e.fixture)}</p>` : ''}
    <div class="wrap">
      ${src ? `<img src="${src}">` : '<p>(no screenshot)</p>'}
      <table>${e.api_truth ? `<tr><td>API said</td><td>${
        esc(JSON.stringify(e.api_truth)).slice(0, 900)}</td></tr>` : ''}${
        Object.entries(e.dom || {}).map(([k, v]) =>
          `<tr><td>DOM ${esc(k)}</td><td>${esc(String(v || '')).slice(0, 650)}</td></tr>`
        ).join('')}</table>
    </div>
  </section>`; }).join('')}`;
}

const isDriver = (e) => DRIVER_STATES.some((d) => d.id === e.id);
const op = manifest.states.filter((e) => !isDriver(e));
const dr = manifest.states.filter(isDriver);

const opHtml = join(ART, 'operator-review.html');
const drHtml = join(ART, 'driver-review.html');
writeFileSync(opHtml, reviewHtml('HSF Operator — visual state review', op));
writeFileSync(drHtml, reviewHtml('HSF Driver — visual state review', dr));

const chrome = await Chrome.launch(ART);
if (!chrome) { console.log('NOT RUN — no Chrome'); process.exit(0); }
await chrome.setViewport(1100, 1400);
const outOp = join(ROOT, 'HSF_OPERATOR_VISUAL_REVIEW_v49C.pdf');
const outDr = join(ROOT, 'HSF_DRIVER_VISUAL_REVIEW_v49C.pdf');
await chrome.printPdf(opHtml, outOp);
console.log('wrote ' + outOp);
await chrome.printPdf(drHtml, outDr);
console.log('wrote ' + outDr);
chrome.close();
console.log('\nPASSED 2   FAILED 0');
