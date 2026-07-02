// AI integration: weave a participant's raw voice into a chapter by shelling
// out to an already-authenticated CLI (claude by default, codex optional).
// Triggered explicitly by the "統合案" button — never automatically.
//
// Two-step proposal flow (proposeIntegration):
//   1. routeChapter()    — pick the single best chapter for a free-form voice
//                          (skipped when the chapter is already specified).
//   2. integrateComment() — weave the voice into that chapter's full Markdown.
// The result is a *proposal* (案); nothing is written until a human adopts it.
//
// Two hard safety measures, because `claude -p` is an agentic CLI that will
// otherwise try to *edit files* and return prose ("I need write permission…")
// instead of the Markdown:
//   1. Invoke it non-agentically — prompt via stdin, a transformer system
//      prompt that replaces the default Claude Code prompt, and tools disabled.
//   2. Validate the output and NEVER return something that isn't plausibly the
//      full chapter (must start with a heading, keep the title, not shrink).
import { spawn } from 'node:child_process';

const ENGINE = process.env.TEXTBOOK_AI || 'claude';

export function engineName() {
  return ENGINE;
}

const TRANSFORMER_SYSTEM_PROMPT =
  'あなたは厳密なMarkdownテキスト変換器です。与えられた章の全文と「生の声」を受け取り、生の声の内容を' +
  '章の適切な箇所に統合した「更新後の章の完全なMarkdown本文」だけを出力します。' +
  'ファイル操作・ツール・コマンドは一切使いません。前置き・後置き・確認・質問・説明は出力しません。' +
  '既存の内容を削除・要約・短縮せず、全文を保持したうえで加筆・補強します。出力全体を ``` で囲みません。';

const ROUTER_SYSTEM_PROMPT =
  'あなたはRDFデータベース実践教科書の編集者です。参加者から寄せられた「生の声」を、教科書のどの章に' +
  '統合するのが最も適切かを1つだけ判定します。各章の概要・トピック・ツールを判断材料にします。' +
  '出力は厳密なJSONオブジェクトのみ: {"slug":"章のslug","rationale":"その章を選んだ理由(日本語1〜2文)"} 。' +
  'JSON以外（前置き・説明・コードフェンス・確認）は一切出力しません。ファイル操作・ツール・コマンドは使いません。';

const DISALLOWED_TOOLS = 'Bash,Edit,Write,Read,Glob,Grep,WebFetch,WebSearch,NotebookEdit,Task,TodoWrite';

function runCli(prompt, { timeoutMs = 180000, system = TRANSFORMER_SYSTEM_PROMPT } = {}) {
  return new Promise((resolve, reject) => {
    let cmd, args, input;
    if (ENGINE === 'codex') {
      cmd = 'codex';
      args = ['exec', '-']; // read prompt from stdin
      // codex has no system-prompt flag; fold the instruction into the prompt.
      input = system ? system + '\n\n' + prompt : prompt;
    } else {
      cmd = 'claude';
      // prompt comes via stdin (no positional arg → avoids the variadic
      // --disallowedTools swallowing it). -p reads stdin when no prompt arg.
      args = [
        '-p',
        '--output-format', 'text',
        '--system-prompt', system,
        '--disallowedTools', DISALLOWED_TOOLS,
      ];
      input = prompt;
    }
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(ENGINE + ' がタイムアウトしました'));
    }, timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new Error(ENGINE + ' の起動に失敗しました: ' + e.message));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(ENGINE + ' が異常終了しました (code ' + code + '): ' + err.slice(0, 500)));
      resolve(out);
    });
    child.stdin.write(input);
    child.stdin.end();
  });
}

function stripFences(text) {
  let t = String(text).trim();
  const m = t.match(/^```[a-zA-Z]*\n([\s\S]*?)\n```$/);
  if (m) t = m[1].trim();
  return t;
}

// Pull the first {...} JSON object out of a CLI response (the routing step is
// asked for raw JSON, but be forgiving about stray text around it).
function parseJsonObject(text) {
  const t = stripFences(text);
  const m = t.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    return JSON.parse(m[0]);
  } catch {
    return null;
  }
}

// Reject anything that isn't plausibly the full updated chapter, so a stray
// agentic/prose response can never clobber a chapter.
function validateOutput(current, updated) {
  const u = stripFences(updated);
  if (!u) throw new Error('AIの出力が空です');
  if (!u.startsWith('#')) {
    throw new Error('AIが章本文ではない応答を返しました（見出しで始まっていません）。統合を中止し、本文は変更していません。');
  }
  const firstHeading = (current.split('\n').find((l) => l.startsWith('# ')) || '').trim();
  if (firstHeading && !u.includes(firstHeading)) {
    throw new Error('AIの出力に元の章見出しが含まれていません。統合を中止し、本文は変更していません。');
  }
  const minLen = Math.round(current.trim().length * 0.6);
  if (u.length < minLen) {
    throw new Error(
      'AIの出力が元の章より大幅に短くなりました（' + u.length + ' < ' + minLen + ' 文字）。統合を中止し、本文は変更していません。',
    );
  }
  return u;
}

function chapterCatalogText(chapters) {
  return chapters
    .map((c) => {
      const topics = (c.topics || []).map((t) => t.label || t.id).filter(Boolean).join('、');
      const tools = (c.tools || []).join('、');
      return [
        `- slug: ${c.slug}`,
        `  章: ${c.title}`,
        c.abstract ? `  概要: ${c.abstract}` : null,
        topics ? `  トピック: ${topics}` : null,
        tools ? `  ツール: ${tools}` : null,
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n');
}

// Step 1 — decide which single chapter a free-form voice belongs to.
export async function routeChapter({ comment, chapters }) {
  const validSlugs = new Set(chapters.map((c) => c.slug));
  const prompt = [
    '次の「生の声」を、下の章一覧の中で最も内容が合致する1章に割り当ててください。',
    '各章の概要・トピック・ツールを根拠に、最適な章のslugを1つだけ選びます。',
    '',
    '--- 章一覧 ---',
    chapterCatalogText(chapters),
    '',
    '--- 生の声 ---',
    `投稿者: ${comment.author || '匿名'}`,
    `内容: ${comment.text}`,
    '',
    '出力（JSONのみ）: {"slug":"...","rationale":"..."}',
  ].join('\n');

  const out = await runCli(prompt, { system: ROUTER_SYSTEM_PROMPT, timeoutMs: 90000 });
  const obj = parseJsonObject(out);
  if (!obj || !validSlugs.has(obj.slug)) {
    throw new Error('AIが章を判定できませんでした（章の自動判定に失敗）。右の章ドロップダウンから手動で章を指定してください。');
  }
  return { slug: obj.slug, rationale: String(obj.rationale || '').trim() };
}

// Step 2 — weave the voice into a specific chapter's full Markdown.
export async function integrateComment({ chapterTitle, chapterMarkdown, comment }) {
  const lines = [
    '次のMarkdownは、RDFデータベースの教科書の一章です。続いて、ある参加者から寄せられた「生の声」（体験・知見・指摘）があります。',
    'この生の声の本質的な内容を、該当章の最も適切な場所に自然に統合してください。',
    '',
    '要件:',
    '- 既存の構成・見出し・正確さを保つ。重複は避け、既出の内容なら補強・具体化する。',
    '- 既存の本文を削除・要約・短縮しない。全文を保持したうえで加筆する。',
    '- 必要なら小見出し・箇条書き・コード例を追加してよい。誤りや古い記述があれば訂正する。',
    '- 統合した箇所の近くに、出所を表すHTMLコメント `<!-- via: 投稿者名 -->` を1つ残す。',
    '- 出力は更新後の章の完全なMarkdown本文のみ。前後に説明文や ``` でのラップを付けない。',
    '',
    '--- 章タイトル ---',
    chapterTitle || '',
    '',
    '--- 章の現在のMarkdown ---',
    chapterMarkdown,
    '',
    '--- 生の声 ---',
    `投稿者: ${comment.author || '匿名'}`,
  ];
  if (comment.topicId) lines.push(`対象トピック: ${comment.topicId}`);
  lines.push(`内容: ${comment.text}`);

  const out = await runCli(lines.join('\n'));
  return validateOutput(chapterMarkdown, out);
}

// Orchestrate route + integrate into a single proposal. Nothing is written here;
// the caller persists the proposal and writes only when a human adopts it.
//   overrideSlug — force a chapter (human picked it in the proposal UI).
// Returns { chapterSlug, chapterTitle, rationale, currentMarkdown, updatedMarkdown }.
export async function proposeIntegration({ comment, chapters, getMarkdown, overrideSlug }) {
  let chapterSlug;
  let rationale;
  const preset = comment.chapterSlug && comment.chapterSlug !== 'auto' ? comment.chapterSlug : null;
  const explicit = overrideSlug || preset;
  if (explicit) {
    if (!chapters.find((c) => c.slug === explicit)) throw new Error('指定の章が存在しません: ' + explicit);
    chapterSlug = explicit;
    rationale = overrideSlug ? '人が章を指定しました。' : '投稿時に章が指定されています。';
  } else {
    const r = await routeChapter({ comment, chapters });
    chapterSlug = r.slug;
    rationale = r.rationale || 'AIが内容から判定しました。';
  }
  const ch = chapters.find((c) => c.slug === chapterSlug);
  const currentMarkdown = getMarkdown(chapterSlug) || '# ' + ch.title + '\n';
  const updatedMarkdown = await integrateComment({
    chapterTitle: ch.title,
    chapterMarkdown: currentMarkdown,
    comment,
  });
  return { chapterSlug, chapterTitle: ch.title, rationale, currentMarkdown, updatedMarkdown };
}
