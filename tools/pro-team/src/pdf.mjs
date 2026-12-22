// pdf.mjs - turn the team conversation into HTML and (if Edge/Chrome exists) a PDF.
// Simple reading of the spec: HTML is always written; the PDF is a bonus.
// If no browser is found or it fails, we return engine 'html-only' and never throw.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// Escape text so it can never become HTML (stops injected tags/scripts).
export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Missing fields render as empty text; everything else is escaped.
function field(value) {
  return value === undefined || value === null ? '' : escapeHtml(value);
}

// Build one self-contained HTML page (no scripts, no external files).
export function transcriptToHtml(
  messages,
  { title = 'Paperclip Pro Team transcript', generatedAt = new Date() } = {},
) {
  if (!Array.isArray(messages)) throw new TypeError('pdf: messages must be an array');
  const when = generatedAt instanceof Date ? generatedAt.toISOString() : String(generatedAt);
  const blocks = messages.map((m) => {
    const msg = m && typeof m === 'object' ? m : { text: m };
    // Kind is also used in a CSS class, so keep only safe characters there.
    const kindClass = String(msg.kind ?? '').replace(/[^a-z0-9-]/gi, '');
    return (
      '<div class="msg">' +
      `<div class="head"><span class="id">#${field(msg.id)}</span> ` +
      `<span class="ts">${field(msg.ts)}</span> ` +
      `<span class="who">${field(msg.from)} -&gt; ${field(msg.to)}</span> ` +
      `<span class="badge k-${kindClass}">${field(msg.kind)}</span></div>` +
      `<pre style="white-space:pre-wrap">${field(msg.text)}</pre></div>`
    );
  });
  return [
    '<!DOCTYPE html>',
    '<html><head><meta charset="utf-8">',
    `<title>${escapeHtml(title)}</title>`,
    '<style>',
    'body{font-family:Segoe UI,Arial,sans-serif;font-size:12px;margin:24px;color:#111}',
    'h1{font-size:20px;margin:0 0 4px}',
    '.meta{color:#555;margin-bottom:16px}',
    '.msg{border:1px solid #ccc;border-radius:6px;padding:8px;margin:8px 0;page-break-inside:avoid}',
    '.head{margin-bottom:4px}.id{font-weight:bold}.ts,.who{color:#555;margin-left:6px}',
    '.badge{background:#eef;border-radius:4px;padding:1px 6px;margin-left:6px;font-size:11px}',
    '.k-reject,.k-error{background:#fdd}.k-approve,.k-final{background:#dfd}',
    'pre{margin:0;font-family:Consolas,monospace}',
    '</style></head><body>',
    `<h1>${escapeHtml(title)}</h1>`,
    `<div class="meta">Generated ${escapeHtml(when)} - ${messages.length} messages</div>`,
    ...blocks,
    '</body></html>',
  ].join('\n');
}

// Guess the browser engine from a file name.
function guessEngine(file) {
  const n = path.basename(String(file)).toLowerCase();
  if (n.includes('edge')) return 'msedge';
  if (n.includes('chromium')) return 'chromium';
  return 'chrome';
}

// Find Edge or Chrome. Returns { path, engine } or null. Inputs are injectable for tests.
export function findBrowser({
  env = process.env,
  platform = process.platform,
  exists = fs.existsSync,
} = {}) {
  if (env.PRO_TEAM_BROWSER && exists(env.PRO_TEAM_BROWSER)) {
    return { path: env.PRO_TEAM_BROWSER, engine: guessEngine(env.PRO_TEAM_BROWSER) };
  }
  const candidates = []; // [path, engine]
  if (platform === 'win32') {
    const pf = env.ProgramFiles;
    const pf86 = env['ProgramFiles(x86)'];
    const local = env.LOCALAPPDATA;
    const edge = ['Microsoft', 'Edge', 'Application', 'msedge.exe'];
    const chrome = ['Google', 'Chrome', 'Application', 'chrome.exe'];
    if (pf86) candidates.push([path.join(pf86, ...edge), 'msedge']);
    if (pf) candidates.push([path.join(pf, ...edge), 'msedge']);
    for (const base of [pf, pf86, local]) {
      if (base) candidates.push([path.join(base, ...chrome), 'chrome']);
    }
  } else if (platform === 'darwin') {
    candidates.push(
      ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', 'msedge'],
      ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'chrome'],
      ['/Applications/Chromium.app/Contents/MacOS/Chromium', 'chromium'],
    );
  } else {
    candidates.push(
      ['/usr/bin/microsoft-edge', 'msedge'],
      ['/usr/bin/google-chrome', 'chrome'],
      ['/usr/bin/google-chrome-stable', 'chrome'],
      ['/usr/bin/chromium', 'chromium'],
      ['/usr/bin/chromium-browser', 'chromium'],
    );
  }
  for (const [p, engine] of candidates) {
    if (exists(p)) return { path: p, engine };
  }
  return null;
}

// Run the browser once and wait for it to exit. Resolves true on exit code 0, rejects on failure/timeout.
function runBrowser(browserPath, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    let child;
    let done = false;
    const finish = (fn, val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fn(val);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      finish(reject, new Error(`pdf: browser timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    try {
      child = spawn(browserPath, args, { shell: false, windowsHide: true, stdio: 'ignore' });
    } catch (err) {
      return finish(reject, err);
    }
    child.on('error', (err) => finish(reject, err));
    child.on('exit', (code) =>
      code === 0 ? finish(resolve, true) : finish(reject, new Error(`pdf: browser exited with code ${code}`)),
    );
  });
}

// Wait until `file` exists, is non-empty and has the same size on two checks in a row.
async function waitForStableFile(file, maxMs) {
  const end = Date.now() + maxMs;
  let last = -1;
  while (Date.now() < end) {
    const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
    if (size > 0 && size === last) return true;
    last = size;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

// Write the HTML, then try to print it to PDF. Never throws because of the browser.
export async function exportPdf(messages, { outPath, title, browser, timeoutMs = 60000 } = {}) {
  if (typeof outPath !== 'string' || !outPath) throw new TypeError('pdf: outPath must be a non-empty string');
  if (!Array.isArray(messages)) throw new TypeError('pdf: messages must be an array');
  // Only write to a .pdf name, so a mistyped path can never overwrite a transcript.
  if (!/\.pdf$/i.test(outPath)) throw new RangeError('pdf: outPath must end in .pdf');

  const absPdf = path.resolve(outPath);
  const parsed = path.parse(absPdf);
  const htmlPath = path.join(parsed.dir, parsed.name + '.html');
  fs.mkdirSync(parsed.dir, { recursive: true });
  fs.writeFileSync(htmlPath, transcriptToHtml(messages, title === undefined ? {} : { title }), 'utf8');

  // `browser` undefined -> auto-detect; null -> force HTML only.
  const chosen = browser === undefined ? findBrowser() : browser;
  if (!chosen || !chosen.path) return { pdfPath: null, htmlPath, engine: 'html-only' };

  let profileDir = null;
  try {
    profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pro-team-pdf-'));
    fs.rmSync(absPdf, { force: true }); // so an old PDF cannot count as success
    const args = [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--no-pdf-header-footer', '--user-data-dir=' + profileDir,
      '--print-to-pdf=' + absPdf, pathToFileURL(htmlPath).href,
    ];
    const started = Date.now();
    await runBrowser(chosen.path, args, timeoutMs);
    // Measured on Edge: with --headless=new the launched process can exit BEFORE the PDF is
    // written, so wait (polling) until the file exists and its size stops changing.
    await waitForStableFile(absPdf, Math.max(1000, timeoutMs - (Date.now() - started)));
    if (fs.existsSync(absPdf) && fs.statSync(absPdf).size > 0) {
      return { pdfPath: absPdf, htmlPath, engine: chosen.engine };
    }
    return { pdfPath: null, htmlPath, engine: 'html-only', error: 'pdf: browser produced no PDF file' };
  } catch (err) {
    return { pdfPath: null, htmlPath, engine: 'html-only', error: (err && err.message) || String(err) };
  } finally {
    if (profileDir) {
      try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  }
}
