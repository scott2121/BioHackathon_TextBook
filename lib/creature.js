// "Bring the creature to life": ask the already-authenticated AI CLI
// (claude by default, codex optional — same engine wiring as lib/integrate.js)
// to look at the chosen species + the participant's two answers and return a
// movement / animation *personality* for that creature as strict JSON.
//
// The browser does the per-frame work (wandering + procedural limb/wing wobble);
// the AI just decides the *character* of the motion once, at spawn time. A
// heuristic fallback guarantees a creature always appears even if the CLI is
// slow, missing, or returns garbage.
import { spawn } from 'node:child_process';

const ENGINE = process.env.TEXTBOOK_AI || 'claude';

export function engineName() {
  return ENGINE;
}

export const ARCHETYPES = ['flyer', 'swimmer', 'walker', 'crawler', 'hopper', 'floater'];

const SYSTEM_PROMPT =
  'あなたは生き物の動きをデザインするアニメーターです。与えられた生物種と投稿内容を読み、その生き物が' +
  '画面上をどう動き回り、体のどこがどう動くかを表す「動きの性格」を、厳密なJSONオブジェクトひとつだけで' +
  '出力します。前置き・説明・コードフェンス・確認は一切出力しません。ファイル操作やツールは使いません。';

// The exact JSON contract we ask the model for. Keep this in sync with clamp().
const SCHEMA_HINT = `出力するJSONの形式（この形だけを出力。コメントや余分なキー禁止）:
{
  "archetype": "flyer|swimmer|walker|crawler|hopper|floater のいずれか1つ。その生物の主な移動様式",
  "speed": 0.2〜1.5 の数値（移動の速さ。素早い昆虫や鳥は大きめ、ゆっくりした生物は小さめ）,
  "turniness": 0.0〜1.0 の数値（進行方向をどれだけ気まぐれに変えるか。蝶やハエは高い、魚や大型獣は低め）,
  "verticalBias": -1.0〜1.0 の数値（-1=地面付近を這う/歩く, 0=中層, +1=空高くを好む）,
  "flap": 0.0〜1.0 の数値（羽・手足など付属肢の動きの大きさ。羽ばたく鳥や昆虫は高い）,
  "wobble": 0.0〜1.0 の数値（体全体のうねり。魚・蛇・軟体は高い）,
  "bob": 0.0〜1.0 の数値（上下の弾み。歩く・跳ねる生物は高い）,
  "scale": 0.7〜1.4 の数値（見かけの大きさ。小さな虫は小さく、大型獣は大きく）,
  "persona": "その生き物の動きを一言で表す短い日本語（20文字以内）"
}`;

function runCli(prompt, { timeoutMs = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    let cmd, args, input;
    if (ENGINE === 'codex') {
      cmd = 'codex';
      args = ['exec', '-']; // read prompt from stdin
      input = SYSTEM_PROMPT + '\n\n' + prompt; // codex has no system-prompt flag
    } else {
      cmd = 'claude';
      args = [
        '-p',
        '--output-format', 'text',
        '--system-prompt', SYSTEM_PROMPT,
        '--disallowedTools', 'Bash,Edit,Write,Read,Glob,Grep,WebFetch,WebSearch,NotebookEdit,Task,TodoWrite',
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
      if (code !== 0) return reject(new Error(ENGINE + ' が異常終了しました (code ' + code + '): ' + err.slice(0, 300)));
      resolve(out);
    });
    child.stdin.write(input);
    child.stdin.end();
  });
}

function parseJsonObject(text) {
  let t = String(text).trim();
  const fence = t.match(/^```[a-zA-Z]*\n([\s\S]*?)\n```$/);
  if (fence) t = fence[1].trim();
  const m = t.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    return JSON.parse(m[0]);
  } catch {
    return null;
  }
}

const num = (v, lo, hi, dflt) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(hi, Math.max(lo, n));
};

// Coerce any object into a valid, fully-populated spec (clamped to ranges).
export function clampSpec(raw, fallback) {
  const f = fallback || {};
  const archetype = ARCHETYPES.includes(raw && raw.archetype) ? raw.archetype : f.archetype || 'walker';
  return {
    archetype,
    speed: num(raw && raw.speed, 0.2, 1.5, f.speed ?? 0.7),
    turniness: num(raw && raw.turniness, 0, 1, f.turniness ?? 0.4),
    verticalBias: num(raw && raw.verticalBias, -1, 1, f.verticalBias ?? 0),
    flap: num(raw && raw.flap, 0, 1, f.flap ?? 0.4),
    wobble: num(raw && raw.wobble, 0, 1, f.wobble ?? 0.3),
    bob: num(raw && raw.bob, 0, 1, f.bob ?? 0.4),
    scale: num(raw && raw.scale, 0.7, 1.4, f.scale ?? 1),
    persona: ((raw && raw.persona) || f.persona || '').toString().trim().slice(0, 40),
    source: raw && raw.__source ? raw.__source : 'ai',
  };
}

// Guess a plausible movement style from the scientific name, so a creature can
// spawn instantly (and survive the AI being unavailable). Latin names only get
// us so far; this is intentionally rough — the AI result replaces it.
const KEYWORDS = [
  // [regex over the lowercased name, partial spec]
  [/\b(aves|bird|columb|passer|corvus|aquila|falco|strix|psittac|anas|larus)\b/, { archetype: 'flyer', speed: 1.0, turniness: 0.4, verticalBias: 0.7, flap: 0.9, bob: 0.5, wobble: 0.2 }],
  [/\b(apis|bombus|vespa|musca|drosophila|odonata|lepidopt|papilio|insect|diptera|hymenoptera)\b/, { archetype: 'flyer', speed: 1.2, turniness: 0.9, verticalBias: 0.4, flap: 1.0, bob: 0.6, wobble: 0.2, scale: 0.8 }],
  [/\b(pisces|fish|salmo|carassius|cyprinus|gadus|thunnus|teleost|actinopt)\b/, { archetype: 'swimmer', speed: 0.9, turniness: 0.3, verticalBias: -0.1, flap: 0.3, wobble: 0.9, bob: 0.2 }],
  [/\b(serpentes|naja|python|elaps|colubr|anguis)\b/, { archetype: 'crawler', speed: 0.6, turniness: 0.2, verticalBias: -0.9, flap: 0.1, wobble: 1.0, bob: 0.1 }],
  [/\b(rana|bufo|anura|hyla|frog|toad)\b/, { archetype: 'hopper', speed: 0.7, turniness: 0.5, verticalBias: -0.6, flap: 0.3, wobble: 0.2, bob: 0.9 }],
  [/\b(panthera|felis|canis|lupus|cervus|equus|ursus|mammal|rodent|mus|rattus|lepus)\b/, { archetype: 'walker', speed: 0.8, turniness: 0.3, verticalBias: -0.8, flap: 0.4, wobble: 0.3, bob: 0.6 }],
  [/\b(mollusca|gastropoda|helix|achatina|snail|limax)\b/, { archetype: 'crawler', speed: 0.3, turniness: 0.2, verticalBias: -0.9, flap: 0.1, wobble: 0.6, bob: 0.05, scale: 0.85 }],
  [/\b(medusa|cnidaria|jelly|aurelia)\b/, { archetype: 'floater', speed: 0.4, turniness: 0.3, verticalBias: 0.3, flap: 0.6, wobble: 0.7, bob: 0.7 }],
];

export function heuristicSpec(species) {
  const name = String((species && (species.title || species.label)) || '').toLowerCase();
  let base = { archetype: 'walker', speed: 0.7, turniness: 0.4, verticalBias: -0.3, flap: 0.4, wobble: 0.3, bob: 0.4, scale: 1 };
  for (const [re, spec] of KEYWORDS) {
    if (re.test(name)) {
      base = { ...base, ...spec };
      break;
    }
  }
  return clampSpec({ ...base, persona: '', __source: 'heuristic' }, base);
}

// Ask the AI for a movement personality. Throws on any failure so the caller
// can keep the heuristic spec it already spawned with.
export async function generateCreatureSpec({ species, difficulty, solution, questions }) {
  const name = (((species && (species.title || species.label)) || '不明な生物') + '').slice(0, 120);
  const prompt = [
    `生物種: ${name}`,
    species && species.label && species.label !== name ? `呼び名: ${species.label}` : null,
    '',
    'この生き物が画面上を自然に動き回り、羽や手足・体の一部が生きているように動く「動きの性格」を決めてください。',
    'その生物の実際の生態（飛ぶ/泳ぐ/歩く/這う/跳ねる/漂う）にできるだけ忠実にしてください。',
    '',
    '参考（投稿者の声。雰囲気の足しに）:',
    `- ${(questions && questions.q1) || '質問1'}: ${(difficulty || '（記載なし）').slice(0, 400)}`,
    `- ${(questions && questions.q2) || '質問2'}: ${(solution || '（記載なし）').slice(0, 400)}`,
    '',
    SCHEMA_HINT,
  ]
    .filter((l) => l !== null)
    .join('\n');

  const out = await runCli(prompt);
  const obj = parseJsonObject(out);
  if (!obj) throw new Error('AIが有効なJSONを返しませんでした');
  return clampSpec(obj, heuristicSpec(species));
}
