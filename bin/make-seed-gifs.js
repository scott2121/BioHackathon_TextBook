// One-off: pre-generate codex image_gen GIFs for the seed creatures so the demo
// home shows real transparent, moving-limb creatures immediately (instead of the
// procedural fallback). Reuses the exact pipeline in lib/gif.js. Safe to re-run:
// it skips any creature whose GIF already exists. Run with the server stopped:
//   node bin/make-seed-gifs.js
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateCreatureGif } from '../lib/gif.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRIES = path.join(ROOT, 'data', 'entries.json');
const OUTDIR = path.join(ROOT, 'public', 'creatures');
fs.mkdirSync(OUTDIR, { recursive: true });

const db = JSON.parse(fs.readFileSync(ENTRIES, 'utf8'));
for (const e of db.entries) {
  const out = path.join(OUTDIR, e.id + '.gif');
  if (!fs.existsSync(out)) {
    if (!e.species || !e.species.imageUrl) {
      console.log('skip (no image):', e.id);
      continue;
    }
    console.log('generating', e.id, '(' + e.species.title + ') …');
    try {
      await generateCreatureGif({
        name: e.species.title,
        imageUrl: e.species.imageUrl,
        outFile: out,
        archetype: e.creature && e.creature.archetype,
      });
      console.log('  ✓ done', e.id);
    } catch (err) {
      console.log('  ✗ FAILED', e.id, '-', err.message);
      continue;
    }
  } else {
    console.log('exists, reusing:', e.id);
  }
  e.gifUrl = '/creatures/' + e.id + '.gif';
}
fs.writeFileSync(ENTRIES, JSON.stringify(db, null, 2));
console.log('updated data/entries.json with gifUrl for available GIFs');
