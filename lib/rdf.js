// RDF core: ontology generation (skeleton.json -> ontology.ttl) and graph-derived
// table of contents. The RDF graph is the single source of truth for the book
// structure at runtime — the server parses ontology.ttl and derives the TOC,
// chapter metadata and knowledge graph from triples.
import fs from 'node:fs';
import path from 'node:path';
import N3 from 'n3';

const { DataFactory, Store, Parser, Writer } = N3;
const { namedNode, literal } = DataFactory;

// --- Namespaces -----------------------------------------------------------
export const NS = {
  tb: 'https://rdf-textbook.example/ns#', // vocabulary (classes/properties)
  tbr: 'https://rdf-textbook.example/id/', // resources (instances)
  rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  rdfs: 'http://www.w3.org/2000/01/rdf-schema#',
  owl: 'http://www.w3.org/2002/07/owl#',
  xsd: 'http://www.w3.org/2001/XMLSchema#',
  dcterms: 'http://purl.org/dc/terms/',
  skos: 'http://www.w3.org/2004/02/skos/core#',
  prov: 'http://www.w3.org/ns/prov#',
};

const TB = NS.tb;
const TBR = NS.tbr;
const RDF_TYPE = namedNode(NS.rdf + 'type');
const XSD_INT = namedNode(NS.xsd + 'integer');
const XSD_DT = namedNode(NS.xsd + 'dateTime');

// --- IRI builders ---------------------------------------------------------
export function slugifyAscii(s) {
  const out = String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return out;
}
export const chapterIri = (slug) => TBR + 'ch-' + slug;
export const topicIri = (id) => TBR + 'tp-' + id;
export const stageIri = (id) => TBR + 'stage-' + id;
export const toolIri = (name) => TBR + 'tool-' + (slugifyAscii(name) || 'x');
export const challengeIri = (slug, i) => TBR + 'chal-' + slug + '-' + i;
export const conceptIri = (slug, i) => TBR + 'concept-' + slug + '-' + i;
export const contribIri = (id) => TBR + 'contrib-' + id;

// --- helpers --------------------------------------------------------------
const tb = (local) => namedNode(TB + local);
const rdfs = (local) => namedNode(NS.rdfs + local);
const owl = (local) => namedNode(NS.owl + local);
const dcterms = (local) => namedNode(NS.dcterms + local);

function q(quads, s, p, o) {
  quads.push(DataFactory.quad(
    typeof s === 'string' ? namedNode(s) : s,
    typeof p === 'string' ? namedNode(p) : p,
    o,
  ));
}
const ja = (text) => literal(String(text), 'ja');
const plain = (text) => literal(String(text));
const int = (n) => literal(String(n), XSD_INT);

const PREFIXES = {
  tb: TB,
  tbr: TBR,
  rdf: NS.rdf,
  rdfs: NS.rdfs,
  owl: NS.owl,
  xsd: NS.xsd,
  dcterms: NS.dcterms,
  skos: NS.skos,
  prov: NS.prov,
};

// --- vocabulary (T-Box) definitions --------------------------------------
function addVocabulary(quads) {
  const classes = [
    ['Chapter', '章', '本書を構成する一つの章。'],
    ['Topic', 'トピック', '章が扱う個別のトピック（節）。'],
    ['Concept', '概念', '本書で導入される重要な概念・用語。'],
    ['Tool', 'ツール', 'RDF関連の実在するツール・規格。'],
    ['Challenge', '課題', 'RDFデータベース運用上の課題・落とし穴。'],
    ['Contribution', '生の声', '参加者から寄せられた体験・知見・指摘。'],
    ['LifecycleStage', 'ライフサイクル段階', 'データの作成・利用・最適化・運用といった段階。'],
  ];
  for (const [c, label, comment] of classes) {
    q(quads, tb(c), RDF_TYPE, owl('Class'));
    q(quads, tb(c), rdfs('label'), ja(label));
    q(quads, tb(c), rdfs('comment'), ja(comment));
  }
  const objProps = [
    ['covers', '扱う', '章がトピックを扱う関係。'],
    ['partOfChapter', '所属章', 'トピックが属する章。'],
    ['mentionsTool', '言及ツール', '章が言及するツール。'],
    ['addressesChallenge', '扱う課題', '章が扱う課題。'],
    ['introducesConcept', '導入概念', '章が導入する概念。'],
    ['definedIn', '定義章', '概念が定義される章。'],
    ['relatesTo', '関連', 'リソース間の関連。'],
    ['lifecycleStage', '段階', '章のライフサイクル段階。'],
    ['targetsChapter', '対象章', '生の声が対象とする章。'],
    ['aboutTopic', '対象トピック', '生の声が対象とするトピック。'],
  ];
  for (const [p, label, comment] of objProps) {
    q(quads, tb(p), RDF_TYPE, owl('ObjectProperty'));
    q(quads, tb(p), rdfs('label'), ja(label));
    q(quads, tb(p), rdfs('comment'), ja(comment));
  }
  const dataProps = [
    ['slug', 'スラッグ'],
    ['order', '順序'],
    ['markdownFile', 'Markdownファイル'],
    ['rawText', '本文'],
    ['status', '状態'],
    ['submittedBy', '投稿者'],
  ];
  for (const [p, label] of dataProps) {
    q(quads, tb(p), RDF_TYPE, owl('DatatypeProperty'));
    q(quads, tb(p), rdfs('label'), ja(label));
  }
}

// --- A-Box generation from the skeleton -----------------------------------
export function generateOntologyQuads(skeleton) {
  const quads = [];

  // Ontology header
  const onto = namedNode('https://rdf-textbook.example/ns');
  q(quads, onto, RDF_TYPE, owl('Ontology'));
  q(quads, onto, rdfs('label'), ja(skeleton.title || 'RDF Textbook Ontology'));
  if (skeleton.description) q(quads, onto, dcterms('abstract'), ja(skeleton.description));

  addVocabulary(quads);

  // Lifecycle stages
  const stages = skeleton.lifecycleStages || [];
  stages.forEach((s, i) => {
    const iri = stageIri(s.id);
    q(quads, iri, RDF_TYPE, tb('LifecycleStage'));
    q(quads, iri, rdfs('label'), ja(s.label));
    q(quads, iri, tb('order'), int(i + 1));
  });

  // Tools (deduplicated across chapters)
  const toolNames = new Set();
  for (const ch of skeleton.chapters) for (const t of ch.tools || []) toolNames.add(t);
  for (const name of toolNames) {
    const iri = toolIri(name);
    q(quads, iri, RDF_TYPE, tb('Tool'));
    q(quads, iri, rdfs('label'), plain(name));
  }

  let topicOrder = 0;
  for (const ch of skeleton.chapters) {
    const cIri = chapterIri(ch.slug);
    q(quads, cIri, RDF_TYPE, tb('Chapter'));
    q(quads, cIri, rdfs('label'), ja(ch.title));
    q(quads, cIri, tb('slug'), plain(ch.slug));
    q(quads, cIri, tb('order'), int(ch.order));
    if (ch.summary) q(quads, cIri, dcterms('abstract'), ja(ch.summary));
    q(quads, cIri, tb('markdownFile'), plain('docs/textbook/' + ch.slug + '.md'));
    if (ch.lifecycleStage) q(quads, cIri, tb('lifecycleStage'), namedNode(stageIri(ch.lifecycleStage)));

    for (const t of ch.topics || []) {
      const tIri = topicIri(t.id);
      q(quads, tIri, RDF_TYPE, tb('Topic'));
      q(quads, tIri, rdfs('label'), ja(t.label));
      if (t.description) q(quads, tIri, rdfs('comment'), ja(t.description));
      q(quads, tIri, tb('partOfChapter'), namedNode(cIri));
      q(quads, tIri, tb('order'), int(++topicOrder));
      q(quads, cIri, tb('covers'), namedNode(tIri));
    }

    for (const name of ch.tools || []) {
      q(quads, cIri, tb('mentionsTool'), namedNode(toolIri(name)));
    }

    (ch.challenges || []).forEach((text, i) => {
      const chalIri = challengeIri(ch.slug, i);
      q(quads, chalIri, RDF_TYPE, tb('Challenge'));
      q(quads, chalIri, rdfs('label'), ja(text));
      q(quads, cIri, tb('addressesChallenge'), namedNode(chalIri));
    });

    // Enrichment from authored chapters (optional fields)
    (ch.keyConcepts || []).forEach((c, i) => {
      const cnIri = conceptIri(ch.slug, i);
      q(quads, cnIri, RDF_TYPE, tb('Concept'));
      q(quads, cnIri, rdfs('label'), ja(c.label));
      if (c.description) q(quads, cnIri, rdfs('comment'), ja(c.description));
      q(quads, cnIri, tb('definedIn'), namedNode(cIri));
      q(quads, cIri, tb('introducesConcept'), namedNode(cnIri));
    });

    for (const tid of ch.relatedTopicIds || []) {
      q(quads, cIri, tb('relatesTo'), namedNode(topicIri(tid)));
    }
  }

  return quads;
}

export function writeTurtle(quads) {
  return new Promise((resolve, reject) => {
    const writer = new Writer({ prefixes: PREFIXES });
    writer.addQuads(quads);
    writer.end((err, result) => (err ? reject(err) : resolve(result)));
  });
}

export async function generateOntologyTurtle(skeleton) {
  return writeTurtle(generateOntologyQuads(skeleton));
}

// Build content/ontology.ttl from content/skeleton.json. Regenerates only if
// the ontology is missing or older than the skeleton, so manual edits to the
// skeleton propagate while the generated file is otherwise stable.
export async function buildOntologyFile(rootDir, { force = false } = {}) {
  const skeletonPath = path.join(rootDir, 'content', 'skeleton.json');
  const ontoPath = path.join(rootDir, 'content', 'ontology.ttl');
  const skeleton = JSON.parse(fs.readFileSync(skeletonPath, 'utf8'));

  if (!force && fs.existsSync(ontoPath)) {
    const sk = fs.statSync(skeletonPath).mtimeMs;
    const on = fs.statSync(ontoPath).mtimeMs;
    if (on >= sk) return { skipped: true, ontoPath };
  }
  const ttl = await generateOntologyTurtle(skeleton);
  const header = '# このファイルは content/skeleton.json から自動生成されます。\n'
    + '# 直接編集せず、skeleton.json を編集してから `npm run build:ontology` を実行してください。\n\n';
  fs.writeFileSync(ontoPath, header + ttl, 'utf8');
  return { skipped: false, ontoPath, skeleton };
}

// --- graph loading & TOC derivation (RDF is the source of truth) ----------
export function parseTurtle(ttl) {
  const parser = new Parser();
  return new Store(parser.parse(ttl));
}

function objVal(store, s, p) {
  const o = store.getObjects(s, p, null);
  return o.length ? o[0].value : null;
}
function objTerm(store, s, p) {
  const o = store.getObjects(s, p, null);
  return o.length ? o[0] : null;
}

export function deriveBook(store) {
  const chapterTerms = store.getSubjects(RDF_TYPE, tb('Chapter'), null);
  const chapters = chapterTerms.map((cTerm) => {
    const slug = objVal(store, cTerm, tb('slug'));
    const order = parseInt(objVal(store, cTerm, tb('order')) || '0', 10);
    const title = objVal(store, cTerm, rdfs('label'));
    const abstract = objVal(store, cTerm, dcterms('abstract'));
    const stageTerm = objTerm(store, cTerm, tb('lifecycleStage'));
    let stage = null;
    if (stageTerm) {
      stage = {
        id: stageTerm.value.replace(TBR + 'stage-', ''),
        label: objVal(store, stageTerm, rdfs('label')),
        order: parseInt(objVal(store, stageTerm, tb('order')) || '0', 10),
      };
    }
    const topics = store
      .getObjects(cTerm, tb('covers'), null)
      .map((tTerm) => ({
        id: tTerm.value.replace(TBR + 'tp-', ''),
        label: objVal(store, tTerm, rdfs('label')),
        description: objVal(store, tTerm, rdfs('comment')),
        order: parseInt(objVal(store, tTerm, tb('order')) || '0', 10),
      }))
      .sort((a, b) => a.order - b.order);
    const tools = store
      .getObjects(cTerm, tb('mentionsTool'), null)
      .map((tl) => objVal(store, tl, rdfs('label')))
      .filter(Boolean);
    const concepts = store
      .getObjects(cTerm, tb('introducesConcept'), null)
      .map((cn) => ({
        label: objVal(store, cn, rdfs('label')),
        description: objVal(store, cn, rdfs('comment')),
      }));
    const challenges = store
      .getObjects(cTerm, tb('addressesChallenge'), null)
      .map((cl) => objVal(store, cl, rdfs('label')))
      .filter(Boolean);
    const related = store
      .getObjects(cTerm, tb('relatesTo'), null)
      .map((tTerm) => ({
        id: tTerm.value.replace(TBR + 'tp-', ''),
        label: objVal(store, tTerm, rdfs('label')),
      }));
    return { iri: cTerm.value, slug, order, title, abstract, stage, topics, tools, concepts, challenges, related };
  });
  chapters.sort((a, b) => a.order - b.order);

  const stageMap = new Map();
  for (const ch of chapters) {
    if (ch.stage && !stageMap.has(ch.stage.id)) stageMap.set(ch.stage.id, ch.stage);
  }
  const stages = [...stageMap.values()].sort((a, b) => a.order - b.order);
  return { chapters, stages };
}

export function deriveGraph(store) {
  const nodes = [];
  const edges = [];
  const seen = new Set();
  const addNode = (id, label, type, extra = {}) => {
    if (seen.has(id)) return;
    seen.add(id);
    nodes.push({ id, label: label || id, type, ...extra });
  };
  const chapterTerms = store.getSubjects(RDF_TYPE, tb('Chapter'), null);
  for (const cTerm of chapterTerms) {
    const label = objVal(store, cTerm, rdfs('label'));
    const stageTerm = objTerm(store, cTerm, tb('lifecycleStage'));
    const stage = stageTerm ? stageTerm.value.replace(TBR + 'stage-', '') : null;
    const order = parseInt(objVal(store, cTerm, tb('order')) || '0', 10);
    const slug = objVal(store, cTerm, tb('slug'));
    addNode(cTerm.value, label, 'chapter', { stage, order, slug });
    for (const tTerm of store.getObjects(cTerm, tb('covers'), null)) {
      addNode(tTerm.value, objVal(store, tTerm, rdfs('label')), 'topic', { stage });
      edges.push({ source: cTerm.value, target: tTerm.value, type: 'covers' });
    }
    for (const tTerm of store.getObjects(cTerm, tb('relatesTo'), null)) {
      addNode(tTerm.value, objVal(store, tTerm, rdfs('label')), 'topic');
      edges.push({ source: cTerm.value, target: tTerm.value, type: 'related' });
    }
  }
  return { nodes, edges };
}

// Serialize the current set of contributions (raw voices) as RDF/Turtle.
export async function contributionsToTurtle(comments) {
  const quads = [];
  for (const c of comments) {
    const iri = contribIri(c.id);
    q(quads, iri, RDF_TYPE, tb('Contribution'));
    if (c.text) q(quads, iri, tb('rawText'), ja(c.text));
    if (c.author) q(quads, iri, tb('submittedBy'), plain(c.author));
    if (c.status) q(quads, iri, tb('status'), plain(c.status));
    if (c.createdAt) q(quads, iri, dcterms('created'), literal(c.createdAt, XSD_DT));
    if (c.chapterSlug) q(quads, iri, tb('targetsChapter'), namedNode(chapterIri(c.chapterSlug)));
    if (c.topicId) q(quads, iri, tb('aboutTopic'), namedNode(topicIri(c.topicId)));
  }
  return writeTurtle(quads);
}
