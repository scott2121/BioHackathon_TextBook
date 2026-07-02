// "Real GIF" appearance upgrade: ask codex (via its built-in image generation
// tool) to turn the chosen species photo into a short, looping, TRANSPARENT GIF
// whose limbs/wings/body actually move — the same individual across frames.
//
// This is heavy (~3 min and tens of thousands of tokens per creature), so it
// runs one at a time behind a queue. It is enabled by default because creating
// the GIF is part of releasing a creature; set CREATURE_GIF=0 to opt out. The
// creature already spawns with instant procedural animation, and the GIF swaps
// in when it is ready.
//
// Verified working interface (2026-06-30): codex exec --sandbox workspace-write
// -i <input> writes out.gif in the working dir using image_gen + Pillow.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Enabled by default. Accept an explicit false-like value for lightweight or
// offline sessions where Codex image generation should not be started.
export const gifEnabled = () => {
  const v = String(process.env.CREATURE_GIF ?? '1').trim().toLowerCase();
  return !['0', 'false', 'off', 'no'].includes(v);
};

const UA = 'BioHackathon-Textbook-Live/0.1 (https://github.com/scott2121/BioHackathon_TextBook)';
const GIF_TIMEOUT_MS = Number(process.env.CREATURE_GIF_TIMEOUT_MS || 15 * 60 * 1000);
const MAX_GIF_BYTES = 8 * 1024 * 1024;
const GIF_GUIDE = fs.readFileSync(
  fileURLToPath(new URL('../docs/creature-gif-guidelines.md', import.meta.url)),
  'utf8',
);

function buildPrompt(name, inputName, archetype) {
  return [
    '$imagegen スキルを使ってください。',
    '以下の「動物GIF生成ガイド」を最初に読み、該当する移動分類のルールに従ってください。',
    `今回の移動分類: ${archetype || '不明（生物種から判断する）'}`,
    '',
    GIF_GUIDE,
    '',
    '今回の生成タスク:',
    `添付画像（${inputName}）の生き物「${name}」を、`,
    '背景をきれいに除去し、付属肢だけが自然に動く短いループのアニメーションGIFにしてください。',
    '',
    '要件:',
    '- image_gen は1回だけ使い、同じ個体・同じ構図の8コマを2列×4行に並べた、透明背景のアニメーション用スプライトシートを1枚生成する。翼幅の広い生き物が収まるよう、各セルは横長にする。',
    '- 固定する部位と動かす部位は、上記ガイドの移動分類に従う。flyerは胴体と頭を安定させる。hopperは踏み切りから着地までの自然な全身ジャンプを許可する。',
    '- 各コマでは生き物全体をセルの幅・高さの70%以内に縮小して中央へ配置し、翼端・脚・尾を含む全身の外側に最低15%の透明な余白を残す。どの部位もセル境界を越えたり、隣のコマへはみ出したり、端で切れたりしてはいけない。',
    'その生き物の実際の動き方（飛ぶ/泳ぐ/歩く/這う/羽ばたく）に合わせる。',
    '- 生成するスプライトシートの背景は、背景除去専用の完全に均一な #00FF00 にする。影、グラデーション、床、反射、模様を入れず、生き物本体には #00FF00 を使わない。各コマへ分割後、Pillowで緑背景を透明化してからGIFにする。',
    '- 生き物の輪郭に白い縁取り、白いハロー、ステッカー風の境界、黒い枠線、光彩、影を絶対につけない。元写真の羽毛の自然な輪郭を保つ。',
    '- 画像の外周や背景領域に、枠線・ボーダー・ガイド・トリミングマークを絶対に描かない。',
    '- スプライトシートを2列×4行の8領域に等分し、各コマを左上から右下の順に透過PNG(RGBA)として取り出してPython(Pillow)で out.gif に結合する。',
    '- GIF保存時に透過を必ず保持する: RGBAを「P」モードに量子化し、背景を専用の透明色インデックスに割り当て、',
    '  save(..., save_all=True, append_images=..., transparency=<その index>, disposal=2, loop=0, duration=100) とする。',
    '  背景が緑・黒・白で残ったGIFは不可。保存後に Pillow で全コマを開き、四隅のアルファが0で、白い縁取りがないことを確認する。',
    '- 約480px四方・各コマ約100ms・なめらかに無限ループ。',
    `- 出力は、この作業ディレクトリに out.gif というファイル名で必ず保存する。`,
    '完了したら DONE とだけ出力。生成ツールが使えない場合は理由を述べて CANNOT。',
  ].join('\n');
}

async function downloadTo(url, destNoExt) {
  const r = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!r.ok) throw new Error('画像取得に失敗 ' + r.status);
  const ct = r.headers.get('content-type') || '';
  const ext = /png/.test(ct) ? '.png' : /webp/.test(ct) ? '.webp' : '.jpg';
  const dest = destNoExt + ext;
  const buf = Buffer.from(await r.arrayBuffer());
  fs.writeFileSync(dest, buf);
  return path.basename(dest);
}

function isGif(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(6);
    fs.readSync(fd, head, 0, 6, 0);
    fs.closeSync(fd);
    const sig = head.toString('latin1');
    return sig === 'GIF87a' || sig === 'GIF89a';
  } catch {
    return false;
  }
}

// Returns { drift }, where drift is the post-stabilization per-frame body
// translation in px, or null when the body landmark could not be measured.
function removeFrameArtifacts(file, { stabilize = false } = {}) {
  const script = fileURLToPath(new URL('../bin/remove-gif-frame-artifact.py', import.meta.url));
  const cleaned = file + '.cleaned.gif';
  try {
    const args = [script, file, cleaned];
    if (stabilize) args.push('--stabilize-bright-anchor');
    const out = execFileSync('python3', args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
    fs.renameSync(cleaned, file);
    const m = out.match(/BODY_DRIFT (\S+)/);
    const drift = m && m[1] !== 'unknown' ? Number(m[1]) : null;
    return { drift };
  } catch (error) {
    try { fs.rmSync(cleaned, { force: true }); } catch { /* ignore */ }
    throw new Error('GIFの枠線検査に失敗しました: ' + (error.message || error));
  }
}

// Body movement (px/frame) above which a supposedly body-stable creature is
// still trembling and should be regenerated or hand-checked.
const BODY_DRIFT_WARN_PX = 8;

function runCodex(workDir, inputName, prompt) {
  return new Promise((resolve, reject) => {
    const args = [
      'exec',
      '-c', 'service_tier=fast',
      '-c', 'model_reasoning_effort=medium',
      '-c', 'notify=[]', // don't trigger the user's desktop notifier per creature
      '--sandbox', 'workspace-write',
      '--skip-git-repo-check',
      '--ephemeral',
      '-C', workDir,
      '-i', path.join(workDir, inputName),
      '-', // prompt from stdin
    ];
    // A detached process group lets the timeout stop both the small `codex`
    // launcher and its native child. Killing only the launcher leaves an orphan
    // that can no longer write its result after the temp directory is removed.
    const canKillGroup = process.platform !== 'win32';
    const child = spawn('codex', args, { stdio: ['pipe', 'pipe', 'pipe'], detached: canKillGroup });
    let err = '';
    let settled = false;
    const succeed = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const killTree = () => {
      try {
        if (canKillGroup && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
      }
    };
    const timer = setTimeout(() => {
      killTree();
      fail(new Error('codex GIF生成がタイムアウトしました'));
    }, GIF_TIMEOUT_MS);
    child.stdout.on('data', () => {});
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      fail(new Error('codex の起動に失敗しました: ' + e.message));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return fail(new Error('codex が異常終了 (code ' + code + '): ' + err.slice(0, 300)));
      succeed();
    });
    child.stdin.write(prompt);
    child.stdin.end();
  });
}

// Generate the GIF and copy it to outFile (an absolute path under public/).
// Returns nothing; throws on any failure so the caller keeps the procedural look.
export async function generateCreatureGif({ name, imageUrl, outFile, archetype }) {
  if (!imageUrl) throw new Error('元画像がありません');
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'creature-'));
  try {
    const inputName = await downloadTo(imageUrl, path.join(workDir, 'input'));
    await runCodex(workDir, inputName, buildPrompt(name || '生き物', inputName, archetype));
    const produced = path.join(workDir, 'out.gif');
    if (!fs.existsSync(produced)) throw new Error('out.gif が生成されませんでした');
    // Re-register every frame onto a common anchor for archetypes whose body
    // center should stay put — otherwise image_gen's slight per-cell drift plays
    // back as a whole-body tremble instead of the intended fin/limb motion (a
    // swimmer like Rhincodon typus jumped ~40px left↔right every frame). Only
    // `hopper` is exempt: its full-body vertical bounce is the point, and the
    // stabilizer is a safe no-op when it can't find a consistent anchor.
    const stabilize = archetype !== 'hopper';
    const { drift } = removeFrameArtifacts(produced, { stabilize });
    // QA gate: never let a body-stable creature ship still trembling in silence.
    if (stabilize) {
      if (drift === null) {
        console.warn(`creature GIF「${name}」: 明るい基準点が無く安定化を検証できません（目視推奨）`);
      } else if (drift > BODY_DRIFT_WARN_PX) {
        console.warn(`creature GIF「${name}」: 安定化後も胴体が${drift}px/コマ揺れています（震えの可能性・要再生成）`);
      }
    }
    const sz = fs.statSync(produced).size;
    if (!sz || sz > MAX_GIF_BYTES) throw new Error('GIFサイズが不正です (' + sz + ' bytes)');
    if (!isGif(produced)) throw new Error('生成物がGIFではありません');
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.copyFileSync(produced, outFile);
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}
