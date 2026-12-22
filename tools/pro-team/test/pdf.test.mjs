import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { escapeHtml, transcriptToHtml, findBrowser, exportPdf } from '../src/pdf.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pro-team-'));

test('escapeHtml escapes the five characters and stringifies', () => {
  assert.equal(escapeHtml(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  assert.equal(escapeHtml(42), '42');
});

test('transcriptToHtml escapes every field and has no scripts', () => {
  const evil = '<script>alert(1)</script>';
  const html = transcriptToHtml(
    [{ id: 1, ts: evil, from: evil, to: evil, kind: evil, text: evil }, { text: 'only text' }],
    { title: evil, generatedAt: new Date('2026-01-01T00:00:00Z') },
  );
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(html.includes('<meta charset="utf-8">'));
  assert.ok(!html.includes('<script'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('2026-01-01T00:00:00.000Z'));
  assert.ok(html.includes('2 messages'));
  assert.ok(html.includes('white-space:pre-wrap'));
  assert.ok(!html.includes('http://') && !html.includes('https://'));
});

test('transcriptToHtml rejects non-arrays', () => {
  assert.throws(() => transcriptToHtml('nope'), TypeError);
});

test('findBrowser: env override wins, win32 order, none found', () => {
  const env = { PRO_TEAM_BROWSER: 'C:\\x\\my-chromium.exe' };
  assert.deepEqual(findBrowser({ env, platform: 'win32', exists: () => true }), {
    path: 'C:\\x\\my-chromium.exe', engine: 'chromium',
  });
  const winEnv = { ProgramFiles: 'C:\\PF', 'ProgramFiles(x86)': 'C:\\PF86', LOCALAPPDATA: 'C:\\L' };
  const chromeOnly = path.join('C:\\L', 'Google', 'Chrome', 'Application', 'chrome.exe');
  const r = findBrowser({ env: winEnv, platform: 'win32', exists: (p) => p === chromeOnly });
  assert.deepEqual(r, { path: chromeOnly, engine: 'chrome' });
  const first = findBrowser({ env: winEnv, platform: 'win32', exists: () => true });
  assert.equal(first.engine, 'msedge');
  assert.ok(first.path.startsWith('C:\\PF86'));
  assert.equal(findBrowser({ env: {}, platform: 'win32', exists: () => true }), null);
  assert.equal(findBrowser({ env: {}, platform: 'linux', exists: () => false }), null);
  assert.equal(findBrowser({ env: {}, platform: 'darwin', exists: (p) => p.includes('Chromium') }).engine, 'chromium');
});

test('exportPdf with browser:null writes HTML only', async () => {
  const dir = tmp();
  const out = path.join(dir, 'sub', 'run.pdf');
  const r = await exportPdf([{ id: 1, from: 'a', to: 'b', kind: 'task', text: 'hi' }], { outPath: out, browser: null });
  assert.equal(r.pdfPath, null);
  assert.equal(r.engine, 'html-only');
  assert.equal(r.htmlPath, path.join(dir, 'sub', 'run.html'));
  assert.ok(fs.readFileSync(r.htmlPath, 'utf8').includes('hi'));
});

test('exportPdf validates arguments', async () => {
  await assert.rejects(exportPdf([], {}), TypeError);
  await assert.rejects(exportPdf('x', { outPath: 'a.pdf' }), TypeError);
});

test('exportPdf falls back when the browser is missing or fails', async () => {
  const dir = tmp();
  const missing = await exportPdf([], { outPath: path.join(dir, 'a.pdf'), browser: { path: path.join(dir, 'nope.exe'), engine: 'chrome' } });
  assert.equal(missing.pdfPath, null);
  assert.equal(missing.engine, 'html-only');
  assert.ok(missing.error);
  assert.ok(fs.existsSync(missing.htmlPath));
  // A real program that exits 0 but writes no PDF -> still a fallback, not a throw.
  const noPdf = await exportPdf([], { outPath: path.join(dir, 'b.pdf'), browser: { path: process.execPath, engine: 'chrome' } });
  assert.equal(noPdf.pdfPath, null);
  assert.equal(noPdf.engine, 'html-only');
});

test('exportPdf makes a real PDF when Edge/Chrome is installed (skipped otherwise)', { skip: !findBrowser() }, async () => {
  const dir = tmp();
  const r = await exportPdf([{ id: 1, from: 'a', to: 'b', kind: 'task', text: 'hello' }], { outPath: path.join(dir, 'real.pdf') });
  assert.ok(r.pdfPath, 'expected a pdf, got: ' + JSON.stringify(r));
  assert.equal(fs.readFileSync(r.pdfPath).subarray(0, 4).toString(), '%PDF');
});

test('exportPdf refuses an output name that is not .pdf (protects transcripts)', async () => {
  await assert.rejects(exportPdf([], { outPath: 'talk.jsonl', browser: null }), RangeError);
});
