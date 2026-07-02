// Export a read-only snapshot of the いきもの生態系 into docs/ecosystem/ so the
// existing MkDocs → GitHub Pages workflow publishes it as a static page.
//
// The live server keeps running as-is at the venue; this bakes the entries at
// the moment of export (data/entries.json + generated GIFs) into files the
// browser can load with no server: entries become ./data.json, creature GIFs
// are copied next to it, and index.html gets window.STATIC_SNAPSHOT = true,
// which app.js uses to hide all write UI and skip /api + SSE.
//
// Usage: node bin/export-static.js   (then commit docs/ecosystem/ and push)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const ENTRIES = path.join(ROOT, 'data', 'entries.json');
const OUT = path.join(ROOT, 'docs', 'ecosystem');

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

// --- static assets, verbatim ------------------------------------------------
for (const name of ['app.js', 'style.css', 'biohackathon-2026-logo.png']) {
  fs.copyFileSync(path.join(PUBLIC, name), path.join(OUT, name));
}
for (const dir of ['assets', 'creatures']) {
  const src = path.join(PUBLIC, dir);
  if (fs.existsSync(src)) fs.cpSync(src, path.join(OUT, dir), { recursive: true });
}

// --- index.html: same page, with the static flag injected -------------------
const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
const tag = '<script src="./app.js"></script>';
if (!html.includes(tag)) throw new Error('public/index.html: app.js script tag not found');
fs.writeFileSync(
  path.join(OUT, 'index.html'),
  html.replace(tag, '<script>window.STATIC_SNAPSHOT = true;</script>\n    ' + tag),
);

// --- data.json: the /api/state response, frozen ------------------------------
// gifUrl is stored server-rooted (/creatures/x.gif); the exported page lives
// under a subpath on GitHub Pages, so make it relative. Entries whose GIF was
// still queued/generating at export time fall back to the photo animation.
const { entries } = JSON.parse(fs.readFileSync(ENTRIES, 'utf8'));
const snapshot = entries.map((e) => {
  const out = { ...e };
  if (out.gifUrl) {
    out.gifUrl = out.gifUrl.replace(/^\//, './');
    out.gifStatus = 'ready';
  } else {
    delete out.gifStatus; // no spinner/badge for GIFs that will never arrive
    delete out.gifError;
  }
  return out;
});
fs.writeFileSync(
  path.join(OUT, 'data.json'),
  JSON.stringify({ engine: 'static', gif: false, entries: snapshot }, null, 2),
);

const gifs = snapshot.filter((e) => e.gifUrl).length;
console.log(`docs/ecosystem/ に書き出しました: ${snapshot.length} 匹（GIF ${gifs} 匹）`);
