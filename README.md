# BioHackathon_TextBook — RDFデータベース 実践教科書（ライブ版）

RDFデータベースを **作る・使う・最適化する・パイプラインに流す**、そして **課題** までを扱う、
会場の知見を集めて育てる教科書です。紙ではなく、**すぐ更新できる** 形で公開します。

このリポジトリは2つの層からなります。

| 層 | 役割 | 技術 | 公開 |
| --- | --- | --- | --- |
| **MkDocs サイト** | 読む・検索する・GitHubで編集提案 | MkDocs Material | GitHub Pages 自動デプロイ ／ LAN は `mkdocs serve` |
| **ライブ・コンソール** | 生の声を投稿 → AIで本文へ統合 → その場編集 | Node.js + Express + SSE | 会場LAN直配信（`:4173`） |

両者は **同じ Markdown**（`docs/textbook/*.md`）を共有し、本の構造は **RDFオントロジー**
（`content/ontology.ttl`）として定義されます。目次・知識グラフはRDFから導出されます（RDFファースト）。

## クイックスタート

```bash
# 読む（MkDocs。Python環境）
pip install -r requirements.txt
mkdocs serve -a 0.0.0.0:8000          # http://<ホスト>:8000

# 参加する（ライブ・コンソール。claude もしくは codex CLI が必要）
npm install
npm run console                        # http://localhost:4173（LAN共有URLも表示）

# 会場向け：両方まとめて起動
./start.sh
```

`http://localhost:4173` の初期収録済み生きものは、Git管理された
`docs/ecosystem/creatures/` のGIFを自動的に読み込みます。別のPCで
`git pull` して起動した場合も追加コピーは不要で、写真のウェーブ表示ではなく
同じGIFアニメーションが表示されます。新しく投稿された生きもののGIFは
`public/creatures/` に生成され、生成完了後に自動で切り替わります。

## 生の声 → 本への反映（レビュー後ボタン方式）

1. 参加者がコンソールから体験・知見・課題を投稿 → 即座に「生の声」として表示。
2. 運営（誰でも可）が良い投稿の **「統合」** を押す → `claude` CLI が該当章の Markdown に自然に統合。
3. `docs/textbook/*.md` が更新 → MkDocs と LAN に即時反映。

`codex` を使う場合は `TEXTBOOK_AI=codex npm run console`。

「いきものを放つ」と、Codex の `$imagegen` が生きものの透過アニメーションGIFをバックグラウンドで生成します
（数分かかるため、その間は通常のアニメーションで先に表示されます）。GIF生成を止めたい場合だけ
`CREATURE_GIF=0 npm run console` で起動してください。

## 構成

```
content/
  skeleton.json     # 章・トピック・ツール・課題の正本（構成の起点）
  ontology.ttl      # skeleton.json から自動生成されるRDFグラフ（実行時の正本）
docs/               # MkDocs コンテンツ（GitHub Pages 公開対象）
  index.md, getting-started.md, ontology.md
  textbook/*.md     # 各章の本文。コンソールで編集・AI統合される
  ontology.ttl      # 公開用オントロジー（ダウンロード可）
data/
  comments.json     # 生の声（Contribution）の保存先
lib/                # rdf.js / store.js / integrate.js
server.js           # ライブ・コンソール（Express + SSE）
public/             # コンソールのフロントエンド（バニラJS・オフライン動作）
bin/build-docs.js   # skeleton → ontology.ttl / ontology.md / mkdocs nav を再生成
start.sh            # MkDocs と コンソールの同時起動
```

## 章・構成を変える（RDFファースト）

`content/skeleton.json` を編集し、再生成します。

```bash
npm run build:docs   # ontology.ttl / docs/ontology.md / mkdocs.yml の nav を更新
```

新しい章は `skeleton.json` に追加し、`docs/textbook/<slug>.md` を作成してから `npm run build:docs`。

## 必要なもの

- Node.js 18+（確認済み: v25）
- Python 3.x + `mkdocs-material`（`requirements.txt`）
- `claude` CLI（動きの生成・統合。ログイン済みであること）／ または `codex` CLI
- `codex` CLI（生きもののGIF生成。ログイン済みであること）
