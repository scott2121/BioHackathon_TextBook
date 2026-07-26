// いきもの生態系 — live console (LAN-served).
//
// Pivoted from the RDF textbook console: participants choose a pair of questions
// about using/building databases and answer them under a nickname,
// then pick a species from Wikispecies. The chosen creature's image is brought
// to life by the AI CLI (movement personality) and released onto a shared home
// screen where it wanders around; clicking it reveals who submitted it.
//
// Wikimedia access is PROXIED through this server so the browser stays
// same-origin (no CORS, no <canvas> taint) and we send a compliant User-Agent.
// The MkDocs/RDF publishing side of the repo is untouched.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { EntryStore } from './lib/entries-store.js';
import { engineName, generateCreatureSpec, heuristicSpec } from './lib/creature.js';
import { gifEnabled, generateCreatureGif } from './lib/gif.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(ROOT, 'data');
const ENTRIES = path.join(DATA, 'entries.json');
const CREATURES_DIR = path.join(ROOT, 'public', 'creatures'); // newly generated runtime GIFs
const PUBLISHED_CREATURES_DIR = path.join(ROOT, 'docs', 'ecosystem', 'creatures'); // Git-tracked seed GIFs
const PORT = process.env.PORT || 4173;

fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(CREATURES_DIR, { recursive: true });

const store = new EntryStore(ENTRIES);

const UA =
  'BioHackathon-Textbook-Live/0.1 (https://github.com/scott2121/BioHackathon_TextBook; hikaru.nagazumi@spqtr.com)';
const WS_API = 'https://species.wikimedia.org/w/api.php';
const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';
const WIKIDATA_API = 'https://www.wikidata.org/w/api.php';
const IMAGE_HOST = 'upload.wikimedia.org'; // only host /api/img will proxy (SSRF guard)

const QUESTION_SETS = {
  challenge: {
    q1: 'データベースを使う・作るときに、どんな困難がありましたか？',
    q2: 'その困難をどうやって解決しましたか？',
  },
  useful: {
    q1: 'データベースを使う・作るときに、役立った経験や知見はありますか？',
    q2: 'それはどんな場面で、どのように役立ちましたか？',
  },
  advice: {
    q1: 'データベースを使う・作る人に、おすすめしたいことはありますか？',
    q2: 'なぜおすすめしたいですか？',
  },
};
const normalizeQuestionType = (value) => Object.hasOwn(QUESTION_SETS, value) ? value : 'challenge';

// --- Server-Sent Events (live updates) -----------------------------------
const clients = new Set();
function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data || {})}\n\n`;
  for (const res of clients) {
    try {
      res.write(payload);
    } catch {
      /* client gone */
    }
  }
}

// --- Wikimedia helpers -----------------------------------------------------
async function wmFetchJson(api, params) {
  const url = new URL(api);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  if (!r.ok) throw new Error('Wikimedia API ' + r.status);
  return r.json();
}

const stripUtm = (u) => (u ? String(u).replace(/[?&]utm_[^=]+=[^&]*/g, '').replace(/[?&]$/, '') : u);

// Accept a URL only if it is https and (optionally) on an allowed host. Returns
// the normalized href or null. Guards against javascript: / data: hrefs and
// off-host values arriving in a client-supplied species object.
function safeHttpUrl(u, host) {
  try {
    const x = new URL(String(u));
    if (x.protocol === 'https:' && (!host || x.hostname === host)) return x.href;
  } catch {
    /* not a URL */
  }
  return null;
}

// A page URL is accepted from the client if it is https on Wikispecies or any
// language Wikipedia (this is what we render as the "↗" source link).
const isWikipediaHost = (host) => /(^|\.)wikipedia\.org$/.test(host);
function safeWikiPageUrl(u) {
  try {
    const x = new URL(String(u));
    if (x.protocol === 'https:' && (x.hostname === 'species.wikimedia.org' || isWikipediaHost(x.hostname)))
      return x.href;
  } catch {
    /* not a URL */
  }
  return null;
}

// --- AI spec jobs: small concurrency-limited queue ------------------------
// Every submission can ask the AI CLI for a movement personality, but each call
// spawns a heavyweight child process. Cap concurrency (the instant heuristic
// spec already let the creature spawn) and bound the backlog so a burst of
// submissions can't exhaust the host running the live display.
const MAX_SPEC_JOBS = 3;
const MAX_SPEC_QUEUE = 80;
const specQueue = [];
let activeSpecJobs = 0;
function enqueueSpec(id, species, difficulty, solution, questions) {
  if (specQueue.length >= MAX_SPEC_QUEUE) return; // shed load; keep heuristic
  specQueue.push({ id, species, difficulty, solution, questions });
  pumpSpecQueue();
}
function pumpSpecQueue() {
  while (activeSpecJobs < MAX_SPEC_JOBS && specQueue.length) {
    const job = specQueue.shift();
    if (!store.get(job.id)) continue; // entry deleted before we got to it
    activeSpecJobs++;
    generateCreatureSpec(job)
      .then((spec) => {
        if (store.get(job.id)) {
          store.update(job.id, { creature: spec });
          broadcast('entries', { id: job.id, reason: 'spec' });
        }
      })
      .catch((err) => console.warn('creature spec (AI) failed for ' + job.id + ':', err.message || err))
      .finally(() => {
        activeSpecJobs--;
        pumpSpecQueue();
      });
  }
}

// --- "Real GIF" jobs (codex image generation) ------------------------------
// Enabled by default (CREATURE_GIF=0 disables it). Each job is ~minutes + many
// tokens. Jobs run concurrently up to MAX_GIF_JOBS — each has its own temp dir
// and detached codex process, so they don't collide. Keep this modest: every
// job hits the same codex account's image_gen rate limit, so too much
// parallelism slows each job down (or trips rate limits) rather than helping.
// Override at runtime with CREATURE_GIF_JOBS. The creature already looks alive
// via the procedural animation while it waits.
const MAX_GIF_JOBS = Math.max(1, Number(process.env.CREATURE_GIF_JOBS || 3));
const gifQueue = [];
let activeGifJobs = 0;
function enqueueGif(id, species, creature) {
  if (!gifEnabled() || !species || !species.imageUrl) return;
  gifQueue.push({ id, species, creature });
  pumpGifQueue();
}
function pumpGifQueue() {
  while (activeGifJobs < MAX_GIF_JOBS && gifQueue.length) {
    const job = gifQueue.shift();
    if (!store.get(job.id)) continue;
    activeGifJobs++;
    store.update(job.id, {
      gifStatus: 'generating',
      gifStartedAt: new Date().toISOString(),
      gifError: null,
    });
    broadcast('entries', { id: job.id, reason: 'gif-generating' });
    const outFile = path.join(CREATURES_DIR, job.id + '.gif');
    generateCreatureGif({
      name: job.species.title,
      imageUrl: job.species.imageUrl,
      outFile,
      archetype: job.creature && job.creature.archetype,
    })
      .then(() => {
        if (store.get(job.id)) {
          store.update(job.id, {
            gifUrl: '/creatures/' + job.id + '.gif',
            gifStatus: 'ready',
            gifCompletedAt: new Date().toISOString(),
            gifError: null,
          });
          broadcast('entries', { id: job.id, reason: 'gif' });
        }
      })
      .catch((e) => {
        const message = String(e && e.message ? e.message : e).slice(0, 300);
        if (store.get(job.id)) {
          store.update(job.id, { gifStatus: 'failed', gifError: message });
          broadcast('entries', { id: job.id, reason: 'gif-failed' });
        }
        console.warn('creature GIF failed for ' + job.id + ':', message);
      })
      .finally(() => {
        activeGifJobs--;
        pumpGifQueue();
      });
  }
}

function normalizedSpeciesText(value) {
  return String(value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en');
}

function speciesMatch(term, title) {
  const query = normalizedSpeciesText(term);
  const candidate = normalizedSpeciesText(title);
  if (candidate === query) return { kind: 'exact', label: '完全一致', rank: 0 };
  if (candidate.startsWith(query)) return { kind: 'prefix', label: '前方一致', rank: 1 };
  if (candidate.includes(query)) return { kind: 'partial', label: '部分一致', rank: 2 };
  return { kind: 'related', label: '関連候補', rank: 3 };
}

const entityIdFromClaim = (claim) => {
  const value = claim && claim.mainsnak && claim.mainsnak.datavalue && claim.mainsnak.datavalue.value;
  return value && typeof value.id === 'string' ? value.id : null;
};

const localizedEntityLabel = (entity) =>
  (entity && entity.labels && entity.labels.ja && entity.labels.ja.value) ||
  (entity && entity.labels && entity.labels.en && entity.labels.en.value) ||
  null;

async function taxonomyMetadata(itemIds) {
  const ids = [...new Set(itemIds.filter((id) => /^Q\d+$/.test(String(id))))];
  if (!ids.length) return new Map();
  try {
    const data = await wmFetchJson(WIKIDATA_API, {
      action: 'wbgetentities',
      format: 'json',
      ids: ids.join('|'),
      props: 'claims',
    });
    const entities = (data && data.entities) || {};
    const links = new Map();
    const labelIds = new Set();
    for (const id of ids) {
      const claims = (entities[id] && entities[id].claims) || {};
      const rankId = entityIdFromClaim(claims.P105 && claims.P105[0]);
      const parentId = entityIdFromClaim(claims.P171 && claims.P171[0]);
      links.set(id, { rankId, parentId });
      if (rankId) labelIds.add(rankId);
      if (parentId) labelIds.add(parentId);
    }
    if (!labelIds.size) return new Map();
    const labelData = await wmFetchJson(WIKIDATA_API, {
      action: 'wbgetentities',
      format: 'json',
      ids: [...labelIds].join('|'),
      props: 'labels',
      languages: 'ja|en',
      languagefallback: '1',
    });
    const labelEntities = (labelData && labelData.entities) || {};
    const metadata = new Map();
    for (const [id, link] of links) {
      const rank = localizedEntityLabel(labelEntities[link.rankId]);
      const parent = localizedEntityLabel(labelEntities[link.parentId]);
      if (rank || parent) metadata.set(id, { rank, parent });
    }
    return metadata;
  } catch {
    return new Map();
  }
}

// Fetch preview images and Wikidata IDs for all autocomplete titles in one
// Wikispecies request, then resolve taxonomic rank + parent labels in batches.
async function previewSpeciesData(titles) {
  if (!titles.length) return new Map();
  try {
    const data = await wmFetchJson(WS_API, {
      action: 'query',
      format: 'json',
      formatversion: '2',
      prop: 'pageimages|pageprops',
      piprop: 'thumbnail|original',
      ppprop: 'wikibase_item',
      pithumbsize: '180',
      redirects: '1',
      titles: titles.join('|'),
    });
    const previews = new Map();
    const pages = (data && data.query && data.query.pages) || [];
    for (const page of pages) {
      const src = page && ((page.thumbnail && page.thumbnail.source) || (page.original && page.original.source));
      if (page && page.title) {
        previews.set(normalizedSpeciesText(page.title), {
          imageUrl: src ? stripUtm(src) : null,
          wikibaseItem: (page.pageprops && page.pageprops.wikibase_item) || null,
        });
      }
    }
    const redirects = (data && data.query && data.query.redirects) || [];
    for (const redirect of redirects) {
      const target = previews.get(normalizedSpeciesText(redirect.to));
      if (target) previews.set(normalizedSpeciesText(redirect.from), target);
    }
    const taxonomy = await taxonomyMetadata([...previews.values()].map((preview) => preview.wikibaseItem));
    for (const preview of previews.values()) preview.taxonomy = taxonomy.get(preview.wikibaseItem) || null;
    return previews;
  } catch {
    return new Map();
  }
}

// Combine OpenSearch's strong prefix matches with full-text title/content
// matches, so a middle token such as "leo" can still find "Panthera leo".
// Results are enriched with toggle-card previews and explicit match metadata.
async function searchSpecies(term) {
  const [openData, searchData] = await Promise.all([
    wmFetchJson(WS_API, {
      action: 'opensearch',
      format: 'json',
      search: term,
      limit: '10',
      namespace: '0',
    }),
    wmFetchJson(WS_API, {
      action: 'query',
      format: 'json',
      formatversion: '2',
      list: 'search',
      srsearch: term,
      srnamespace: '0',
      srlimit: '10',
    }),
  ]);
  const openTitles = Array.isArray(openData && openData[1]) ? openData[1] : [];
  const openUrls = Array.isArray(openData && openData[3]) ? openData[3] : [];
  const fullTextResults = (searchData && searchData.query && searchData.query.search) || [];
  const candidates = [];
  const seen = new Set();
  const addCandidate = (title, pageUrl) => {
    const key = normalizedSpeciesText(title);
    if (!key || seen.has(key)) return;
    seen.add(key);
    candidates.push({ title, pageUrl: pageUrl || wikispeciesUrl(title) });
  };
  openTitles.forEach((title, i) => addCandidate(title, openUrls[i]));
  fullTextResults.forEach((result) => addCandidate(result.title));
  const limited = candidates.slice(0, 12);
  const titles = limited.map((candidate) => candidate.title);
  const previews = await previewSpeciesData(titles);
  return limited
    .map((candidate, i) => {
      const match = speciesMatch(term, candidate.title);
      const preview = previews.get(normalizedSpeciesText(candidate.title)) || {};
      const taxonomy = preview.taxonomy || {};
      return {
        title: candidate.title,
        label: candidate.title,
        pageUrl: candidate.pageUrl,
        imageUrl: preview.imageUrl || null,
        taxonomyLabel: [taxonomy.rank, taxonomy.parent].filter(Boolean).join(' · '),
        matchKind: match.kind,
        matchRank: match.rank,
        searchRank: i,
      };
    })
    .filter((result) => result.imageUrl)
    .sort((a, b) => a.matchRank - b.matchRank || a.searchRank - b.searchRank)
    .map(({ matchRank, searchRank, ...result }) => result);
}

async function randomSpecies() {
  for (let attempt = 0; attempt < 3; attempt++) {
    const data = await wmFetchJson(WS_API, {
      action: 'query',
      format: 'json',
      formatversion: '2',
      list: 'random',
      rnnamespace: '0',
      rnlimit: '24',
    });
    const randomPages = (data && data.query && data.query.random) || [];
    const titles = randomPages.map((page) => page.title).filter(Boolean);
    const previews = await previewSpeciesData(titles);
    const candidates = titles
      .map((title) => {
        const preview = previews.get(normalizedSpeciesText(title)) || {};
        const taxonomy = preview.taxonomy || {};
        return {
          title,
          label: title,
          pageUrl: wikispeciesUrl(title),
          imageUrl: preview.imageUrl || null,
          taxonomyLabel: [taxonomy.rank, taxonomy.parent].filter(Boolean).join(' · '),
          hasTaxonRank: !!taxonomy.rank,
        };
      })
      .filter((result) => result.imageUrl && result.hasTaxonRank);
    if (candidates.length) {
      const chosen = candidates[Math.floor(Math.random() * candidates.length)];
      const { hasTaxonRank, ...species } = chosen;
      return species;
    }
  }
  throw new Error('画像と分類情報のある生きものが見つかりませんでした');
}

const wikispeciesUrl = (title) =>
  'https://species.wikimedia.org/wiki/' + encodeURIComponent(String(title).replace(/ /g, '_'));

// Resolve a taxon title to one representative image. PageImages first (it picks
// the genuine lead photo and skips logos), Commons free-text search as fallback.
async function resolveSpeciesImage(title) {
  try {
    const data = await wmFetchJson(WS_API, {
      action: 'query',
      format: 'json',
      formatversion: '2',
      prop: 'pageimages',
      piprop: 'thumbnail|original',
      pithumbsize: '500',
      titles: title,
    });
    const page = data && data.query && data.query.pages && data.query.pages[0];
    const src = page && ((page.original && page.original.source) || (page.thumbnail && page.thumbnail.source));
    if (src) return stripUtm(src);
  } catch {
    /* fall through to Commons */
  }
  try {
    const data = await wmFetchJson(COMMONS_API, {
      action: 'query',
      format: 'json',
      generator: 'search',
      gsrsearch: title,
      gsrnamespace: '6',
      gsrlimit: '8',
      prop: 'imageinfo',
      iiprop: 'url|mime',
      iiurlwidth: '500',
    });
    const pages = (data && data.query && data.query.pages) || {};
    const cands = Object.values(pages)
      .map((p) => ({ index: p.index || 999, info: (p.imageinfo && p.imageinfo[0]) || null, title: p.title || '' }))
      .filter((c) => c.info && /^image\/(jpeg|png)$/.test(c.info.mime || ''))
      .sort((a, b) => a.index - b.index);
    // Prefer a hit whose filename contains the binomial; else lowest search rank.
    const binomial = String(title).toLowerCase();
    const best =
      cands.find((c) => c.title.toLowerCase().includes(binomial)) || cands[0];
    if (best) return stripUtm(best.info.url || best.info.thumburl);
  } catch {
    /* give up */
  }
  return null;
}

// Parse a Wikimedia article URL into { source, api, title, pageUrl }. Supports
// any-language Wikipedia (incl. mobile `xx.m.wikipedia.org`) and Wikispecies.
// Returns null for anything else (guards the resolve-url endpoint).
function parseWikiUrl(raw) {
  let u;
  try {
    u = new URL(String(raw).trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase();

  // Title comes from /wiki/<Title> or the ?title=<Title> query form.
  let title = null;
  const m = u.pathname.match(/^\/wiki\/(.+)$/);
  if (m) {
    try {
      title = decodeURIComponent(m[1]);
    } catch {
      title = m[1];
    }
  } else if (u.searchParams.get('title')) {
    title = u.searchParams.get('title');
  }
  title = String(title || '').replace(/_/g, ' ').trim();
  if (!title) return null;

  const wp = host.match(/^([a-z-]+)\.(?:m\.)?wikipedia\.org$/);
  if (wp) {
    const lang = wp[1];
    return {
      source: 'wikipedia',
      api: `https://${lang}.wikipedia.org/w/api.php`,
      title,
      makeUrl: (t) => `https://${lang}.wikipedia.org/wiki/` + encodeURIComponent(String(t).replace(/ /g, '_')),
    };
  }
  if (host === 'species.wikimedia.org') {
    return { source: 'wikispecies', api: WS_API, title, makeUrl: wikispeciesUrl };
  }
  return null;
}

// Resolve a pasted Wikipedia/Wikispecies URL to a species object using the
// page's lead image — the main photo in the top-right infobox — which is
// exactly what the PageImages API returns. Lead images live on
// upload.wikimedia.org, so the existing /api/img proxy serves them unchanged.
async function resolveWikiUrl(raw) {
  const parsed = parseWikiUrl(raw);
  if (!parsed) return null;
  let imageUrl = null;
  let title = parsed.title;
  try {
    const data = await wmFetchJson(parsed.api, {
      action: 'query',
      format: 'json',
      formatversion: '2',
      prop: 'pageimages',
      piprop: 'original|thumbnail',
      pithumbsize: '500',
      redirects: '1',
      titles: parsed.title,
    });
    const page = data && data.query && data.query.pages && data.query.pages[0];
    if (page && !page.missing) {
      if (page.title) title = page.title; // follow redirects / normalization
      const src = page && ((page.original && page.original.source) || (page.thumbnail && page.thumbnail.source));
      if (src) imageUrl = safeHttpUrl(stripUtm(src), IMAGE_HOST);
    }
  } catch {
    /* leave imageUrl null — client shows a placeholder */
  }
  return { source: parsed.source, title, label: title, pageUrl: parsed.makeUrl(title), imageUrl };
}

// --- API -------------------------------------------------------------------
const app = express();
app.use(express.json({ limit: '1mb' }));
// Keep /creatures/... identical in the live console and the published exhibit.
// New GIFs generated on this machine win; after a fresh git pull, committed GIFs
// under docs/ecosystem/creatures provide the portable fallback.
app.use(
  '/creatures',
  express.static(CREATURES_DIR),
  express.static(PUBLISHED_CREATURES_DIR),
);
app.use(express.static(path.join(ROOT, 'public')));

app.get('/api/state', (req, res) => {
  res.json({ engine: engineName(), gif: gifEnabled(), entries: store.list() });
});

app.get('/api/entries', (req, res) => {
  res.json({ entries: store.list() });
});

app.get('/api/species/search', async (req, res) => {
  const q = String((req.query.q || '')).trim();
  if (q.length < 1) return res.json({ results: [] });
  try {
    res.json({ results: await searchSpecies(q) });
  } catch (e) {
    res.status(502).json({ error: 'Wikispecies検索に失敗しました: ' + (e.message || e) });
  }
});

app.get('/api/species/random', async (req, res) => {
  try {
    res.json({ species: await randomSpecies() });
  } catch (e) {
    res.status(502).json({ error: 'ランダム選択に失敗しました: ' + (e.message || e) });
  }
});

app.get('/api/species/resolve', async (req, res) => {
  const title = String((req.query.title || '')).trim();
  if (!title) return res.status(400).json({ error: 'title が必要です' });
  try {
    const imageUrl = await resolveSpeciesImage(title);
    res.json({ species: { title, label: title, pageUrl: wikispeciesUrl(title), imageUrl } });
  } catch (e) {
    res.status(502).json({ error: '画像の解決に失敗しました: ' + (e.message || e) });
  }
});

// Resolve a pasted Wikipedia (any language) or Wikispecies page URL to a
// species, using that page's top-right lead image.
app.get('/api/species/resolve-url', async (req, res) => {
  const url = String((req.query.url || '')).trim();
  if (!url) return res.status(400).json({ error: 'URL が必要です' });
  let species;
  try {
    species = await resolveWikiUrl(url);
  } catch (e) {
    return res.status(502).json({ error: 'ページの読み込みに失敗しました: ' + (e.message || e) });
  }
  if (!species) return res.status(400).json({ error: 'Wikipedia または Wikispecies のページURLを入力してください' });
  res.json({ species });
});

// Image proxy: stream the bytes from upload.wikimedia.org as a same-origin
// response so the browser <canvas> is never tainted. Host-allowlisted (SSRF).
app.get('/api/img', async (req, res) => {
  const raw = String(req.query.u || '');
  let target;
  try {
    target = new URL(raw);
  } catch {
    return res.status(400).send('bad url');
  }
  if (target.protocol !== 'https:' || target.hostname !== IMAGE_HOST) {
    return res.status(403).send('forbidden host');
  }
  // Abort the upstream fetch the moment the client goes away (creatures spawn /
  // despawn constantly, cancelling image loads), and attach stream error
  // handlers so a mid-stream socket reset can't throw an unhandled 'error' that
  // would crash the whole server.
  const controller = new AbortController();
  res.on('close', () => controller.abort());
  try {
    const r = await fetch(target, { headers: { 'User-Agent': UA }, redirect: 'error', signal: controller.signal });
    if (!r.ok || !r.body) return res.status(502).send('upstream ' + r.status);
    const ct = r.headers.get('content-type') || 'image/jpeg';
    if (!/^image\//.test(ct)) return res.status(415).send('not an image');
    res.set('Content-Type', ct);
    res.set('Cache-Control', 'public, max-age=86400, immutable'); // content-addressed
    const node = Readable.fromWeb(r.body);
    node.on('error', () => res.destroy());
    res.on('error', () => node.destroy());
    node.pipe(res);
  } catch (e) {
    if (!res.headersSent) res.status(502).send('proxy error');
  }
});

// Create an entry. Spawns instantly with a heuristic spec, then upgrades the
// movement personality from the AI CLI in the background (broadcast when ready).
app.post('/api/entries', async (req, res) => {
  const b = req.body || {};
  const nickname = String(b.nickname || '').trim().slice(0, 40);
  const questionType = normalizeQuestionType(b.questionType);
  const questions = QUESTION_SETS[questionType];
  const difficulty = String(b.difficulty || '').trim().slice(0, 2000);
  const solution = String(b.solution || '').trim().slice(0, 2000);
  const sp = b.species || {};
  if (!difficulty) return res.status(400).json({ error: `「${questions.q1}」に回答してください` });
  if (!solution) return res.status(400).json({ error: `「${questions.q2}」に回答してください` });
  if (!sp.title) return res.status(400).json({ error: '生物種を選択してください' });

  // The whole species object is client-supplied — cap the free strings and only
  // accept URLs that are https on the expected host (no javascript:/data: hrefs,
  // no off-host values). pageUrl is rendered as a link; imageUrl flows through
  // the /api/img host allowlist but we validate here too.
  const title = String(sp.title).slice(0, 120);
  const species = {
    title,
    label: String(sp.label || title).slice(0, 120),
    pageUrl: safeWikiPageUrl(sp.pageUrl) || wikispeciesUrl(title),
    imageUrl: safeHttpUrl(sp.imageUrl, IMAGE_HOST),
  };
  // Resolve the image now if the client didn't include a valid one. A Wikipedia
  // page URL resolves to its lead image; otherwise fall back to a Wikispecies
  // lookup by name.
  if (!species.imageUrl) {
    try {
      if (isWikipediaHost(new URL(species.pageUrl).hostname)) {
        const resolved = await resolveWikiUrl(species.pageUrl);
        species.imageUrl = (resolved && resolved.imageUrl) || null;
      } else {
        species.imageUrl = await resolveSpeciesImage(species.title);
      }
    } catch {
      /* leave null — client shows a placeholder */
    }
  }

  const entry = store.add({
    nickname,
    questionType,
    difficulty,
    solution,
    species,
    creature: heuristicSpec(species), // instant; upgraded by the AI when a slot frees
  });
  store.update(entry.id, {
    gifStatus: gifEnabled() ? (species.imageUrl ? 'queued' : 'unavailable') : 'disabled',
  });
  res.json({ entry });
  broadcast('entries', { id: entry.id, reason: 'new' });

  // Bring the creature to life with the AI CLI — concurrency-limited, best-effort.
  enqueueSpec(entry.id, species, difficulty, solution, questions);
  // Upgrade its appearance to a real codex-generated GIF (enabled by default).
  enqueueGif(entry.id, species, entry.creature);
});

// Edit the participant-authored fields from the answers table. Creature/species
// metadata is intentionally kept server-owned and cannot be overwritten here.
app.patch('/api/entries/:id', (req, res) => {
  const current = store.get(req.params.id);
  if (!current) return res.status(404).json({ error: '回答が見つかりません' });

  const b = req.body || {};
  const nickname = String(b.nickname || '').trim().slice(0, 40) || '名無し';
  const difficulty = String(b.difficulty || '').trim().slice(0, 2000);
  const solution = String(b.solution || '').trim().slice(0, 2000);
  const questions = QUESTION_SETS[normalizeQuestionType(current.questionType)];
  if (!difficulty) return res.status(400).json({ error: `「${questions.q1}」に回答してください` });
  if (!solution) return res.status(400).json({ error: `「${questions.q2}」に回答してください` });

  const patch = { nickname, difficulty, solution };

  // Optional manual overrides for the creature's look & motion (edit UI).
  // Merge onto the existing spec so AI-derived fields (archetype, persona, …) survive.
  if (b.creature && typeof b.creature === 'object') {
    const c = b.creature;
    const clampNum = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : null; };
    const next = { ...(current.creature || {}) };
    const scale = clampNum(c.scale, 0.5, 2.5); if (scale !== null) next.scale = scale;
    const speed = clampNum(c.speed, 0.2, 2.0); if (speed !== null) next.speed = speed;
    const vBias = clampNum(c.verticalBias, -1, 1); if (vBias !== null) next.verticalBias = vBias;
    if (c.reverseFacing !== undefined) next.reverseFacing = !!c.reverseFacing;
    patch.creature = next;
  }

  const entry = store.update(req.params.id, patch);
  res.json({ entry });
  broadcast('entries', { id: entry.id, reason: 'edit' });
});

app.delete('/api/entries/:id', (req, res) => {
  const ok = store.remove(req.params.id);
  if (ok) broadcast('entries', { id: req.params.id, reason: 'remove' }); // only on real change
  res.json({ ok });
});

app.get('/events', (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  if (res.flushHeaders) res.flushHeaders();
  res.write('event: hello\ndata: {}\n\n');
  clients.add(res);
  const ping = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      /* ignore */
    }
  }, 25000);
  req.on('close', () => {
    clearInterval(ping);
    clients.delete(res);
  });
});

// On boot, fill in any seeded entries that are missing a resolved image.
(async function backfillImages() {
  for (const e of store.list()) {
    if (e.species && e.species.title && !e.species.imageUrl) {
      try {
        let imageUrl = null;
        if (e.species.pageUrl && isWikipediaHost(new URL(e.species.pageUrl).hostname)) {
          const resolved = await resolveWikiUrl(e.species.pageUrl);
          imageUrl = resolved && resolved.imageUrl;
        } else {
          imageUrl = await resolveSpeciesImage(e.species.title);
        }
        if (imageUrl) {
          store.update(e.id, { species: { ...e.species, imageUrl } });
          broadcast('entries', { id: e.id, reason: 'image' });
        }
      } catch {
        /* ignore */
      }
    }
  }
})();

// Resume GIF work after a server restart. A job can be interrupted while Codex
// is still generating; persisted status lets us safely put it back on the
// single-worker queue. Entries created by older versions have no gifStatus, so
// a missing GIF is treated as pending as well.
function creatureGifExists(gifUrl) {
  const match = /^\/creatures\/([A-Za-z0-9][A-Za-z0-9._-]*\.gif)$/.exec(String(gifUrl || ''));
  if (!match) return false;
  return [CREATURES_DIR, PUBLISHED_CREATURES_DIR]
    .some((dir) => fs.existsSync(path.join(dir, match[1])));
}

function resumePendingGifs() {
  if (!gifEnabled()) return;
  for (const entry of store.list()) {
    if (entry.gifUrl && creatureGifExists(entry.gifUrl)) {
      if (entry.gifStatus !== 'ready') store.update(entry.id, { gifStatus: 'ready' });
      continue;
    }
    if (!entry.species || !entry.species.imageUrl || entry.gifStatus === 'failed') continue;
    store.update(entry.id, { gifUrl: null, gifStatus: 'queued', gifError: null });
    enqueueGif(entry.id, entry.species, entry.creature);
  }
}

app.listen(PORT, '0.0.0.0', () => {
  const ifaces = os.networkInterfaces();
  const lan = [];
  for (const name of Object.keys(ifaces)) {
    for (const ni of ifaces[name] || []) {
      if (ni.family === 'IPv4' && !ni.internal) lan.push(`http://${ni.address}:${PORT}`);
    }
  }
  console.log('────────────────────────────────────────────────');
  console.log('  いきもの生態系（ライブ）が起動しました');
  console.log('  ローカル :  http://localhost:' + PORT);
  for (const u of lan) console.log('  LAN共有  :  ' + u);
  console.log('  AIエンジン:  ' + engineName());
  console.log('  GIF生成   :  ' + (gifEnabled() ? 'codex imagegen（ON）' : 'OFF（CREATURE_GIF=0）'));
  console.log('  停止     :  Ctrl+C');
  console.log('────────────────────────────────────────────────');
  resumePendingGifs();
});
