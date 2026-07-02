// Build the MkDocs-facing artifacts from the RDF skeleton:
//   1. content/ontology.ttl           (regenerated, forced)
//   2. docs/ontology.ttl              (published copy, downloadable on the site)
//   3. docs/ontology.md               (ontology explanation + mermaid knowledge graph)
//   4. mkdocs.yml `nav:`              (regenerated from chapters/stages)
// Run after editing content/skeleton.json: `npm run build:docs`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildOntologyFile } from '../lib/rdf.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const skeleton = JSON.parse(fs.readFileSync(path.join(ROOT, 'content', 'skeleton.json'), 'utf8'));

// 1 + 2: ontology
await buildOntologyFile(ROOT, { force: true });
fs.copyFileSync(path.join(ROOT, 'content', 'ontology.ttl'), path.join(ROOT, 'docs', 'ontology.ttl'));

const stages = skeleton.lifecycleStages;
const chaptersOf = (stageId) =>
  skeleton.chapters.filter((c) => c.lifecycleStage === stageId).sort((a, b) => a.order - b.order);
const shortTitle = (t) => String(t).replace(/[:：].*$/, '').trim();

// topic id -> owning chapter slug (for chapter-level relatesTo edges)
const topicToChapter = {};
for (const c of skeleton.chapters) for (const t of c.topics) topicToChapter[t.id] = c.slug;

// ---- mermaid knowledge graph (chapter level) ----
function mermaid() {
  const lines = ['graph LR'];
  for (const s of stages) {
    const chs = chaptersOf(s.id);
    if (!chs.length) continue;
    lines.push(`  subgraph s_${s.id}["${s.label}"]`);
    for (const c of chs) lines.push(`    ${c.slug}["${shortTitle(c.title).replace(/"/g, '')}"]`);
    lines.push('  end');
  }
  const seen = new Set();
  for (const c of skeleton.chapters) {
    for (const tid of c.relatedTopicIds || []) {
      const target = topicToChapter[tid];
      if (!target || target === c.slug) continue;
      const key = c.slug + '->' + target;
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(`  ${c.slug} -.-> ${target}`);
    }
  }
  return lines.join('\n');
}

// ---- ontology.md ----
function ontologyMd() {
  const stageRows = stages
    .map((s) => {
      const chs = chaptersOf(s.id).map((c) => c.title).join('、');
      return `| ${s.label} | ${chs || '—'} |`;
    })
    .join('\n');

  const chapterSections = [...skeleton.chapters]
    .sort((a, b) => a.order - b.order)
    .map((c) => {
      const topics = c.topics.map((t) => `- **${t.label}** — ${t.description}`).join('\n');
      return `### ${String(c.order).padStart(2, '0')}. ${c.title}\n\n${topics}\n`;
    })
    .join('\n');

  const totalTopics = skeleton.chapters.reduce((n, c) => n + c.topics.length, 0);

  return `# オントロジーと知識グラフ

本書の構造そのものを **RDFオントロジー** として定義しています。章・トピック・概念・ツール・課題、
そして会場から寄せられる「生の声」(Contribution) を、すべて1つの知識グラフとして表現しています。
目次やこのページの図は、この **RDFグラフから導出** されています(RDFファースト)。

- 章: ${skeleton.chapters.length}　トピック: ${totalTopics}　ライフサイクル段階: ${stages.length}
- 完全なオントロジー(Turtle): [ontology.ttl](ontology.ttl)
- 対話的な知識グラフ・生の声の投稿: **ライブ・コンソール**(Node アプリ。会場のLAN内 \`http://<ホスト>:4173\`)

## 章の関係(tb:covers / tb:relatesTo)

実線のまとまり(subgraph)がライフサイクル段階、矢印(破線)が章どうしの関連(\`tb:relatesTo\`)です。

\`\`\`mermaid
${mermaid()}
\`\`\`

## ライフサイクル段階と章

| 段階 | 章 |
| --- | --- |
${stageRows}

## 章とトピックの一覧

${chapterSections}
## オントロジー語彙(抜粋)

接頭辞: \`tb:\` = \`https://rdf-textbook.example/ns#\`(語彙)、\`tbr:\` = \`https://rdf-textbook.example/id/\`(リソース)

| 種別 | 用語 | 意味 |
| --- | --- | --- |
| クラス | \`tb:Chapter\` | 章 |
| クラス | \`tb:Topic\` | トピック(節) |
| クラス | \`tb:Concept\` | 重要概念・用語 |
| クラス | \`tb:Tool\` | 実在するツール・規格 |
| クラス | \`tb:Challenge\` | 運用上の課題・落とし穴 |
| クラス | \`tb:Contribution\` | 参加者の生の声 |
| クラス | \`tb:LifecycleStage\` | 作る/使う/最適化…の段階 |
| プロパティ | \`tb:covers\` | 章 → トピック |
| プロパティ | \`tb:relatesTo\` | リソース間の関連 |
| プロパティ | \`tb:mentionsTool\` | 章 → ツール |
| プロパティ | \`tb:targetsChapter\` | 生の声 → 対象章 |

## 生の声を本に反映する流れ

\`\`\`mermaid
graph LR
    A[参加者がWeb UIで投稿] --> B[生の声として即時表示]
    B --> C[運営が内容を確認]
    C -->|統合ボタン| D[claude / codex が該当章に統合]
    D --> E[docs/textbook/*.md を更新]
    E --> F[MkDocs と LAN に即時反映]
\`\`\`

> このページは \`content/skeleton.json\` から \`npm run build:docs\` で自動生成されます。
`;
}

// ---- mkdocs.yml nav ----
function yamlKey(s) {
  return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}
function navBlock() {
  const lines = [
    'nav:',
    '  - ホーム: index.md',
    '  - 本書の使い方: getting-started.md',
    '  - RDFデータベース教科書:',
  ];
  for (const s of stages) {
    const chs = chaptersOf(s.id);
    if (!chs.length) continue;
    lines.push('    - ' + yamlKey(s.label) + ':');
    for (const c of chs) lines.push('      - ' + yamlKey(c.title) + ': textbook/' + c.slug + '.md');
  }
  lines.push('  - オントロジーと知識グラフ: ontology.md');
  lines.push('  - BioHackathon 資料:');
  lines.push('    - BioHackathon とは: chapters/01-introduction.md');
  return lines.join('\n') + '\n';
}
function rewriteMkdocsNav() {
  const file = path.join(ROOT, 'mkdocs.yml');
  const text = fs.readFileSync(file, 'utf8');
  const idx = text.search(/\nnav:\s*\n/);
  const preamble = idx >= 0 ? text.slice(0, idx).replace(/\s*$/, '') : text.replace(/\s*$/, '');
  fs.writeFileSync(file, preamble + '\n\n' + navBlock(), 'utf8');
}

fs.writeFileSync(path.join(ROOT, 'docs', 'ontology.md'), ontologyMd(), 'utf8');
rewriteMkdocsNav();

console.log('build:docs 完了');
console.log('  - content/ontology.ttl (再生成)');
console.log('  - docs/ontology.ttl (公開用コピー)');
console.log('  - docs/ontology.md (知識グラフ)');
console.log('  - mkdocs.yml の nav を再生成');
