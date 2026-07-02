# 本書の使い方

この本には2つの層があります。

1. **MkDocs サイト（この公開ページ）** — 読む・検索する・GitHubで編集提案する。
2. **ライブ・コンソール（Node アプリ）** — 会場のLAN内で、生の声を投稿し、AIで本文に統合し、その場で編集する。

両者は **同じ Markdown**（`docs/textbook/*.md`）を共有します。コンソールで本文が更新されると、
MkDocs（`mkdocs serve` / GitHub Pages）にもそのまま反映されます。

## 1. 読む（MkDocs をローカルでプレビュー）

Python 環境があれば、手元のブラウザで確認できます。

```bash
pip install -r requirements.txt
mkdocs serve -a 0.0.0.0:8000   # 同じWi-Fiの全員が http://<ホスト>:8000 で閲覧可
```

`-a 0.0.0.0:8000` を付けると、同じWi-Fiの参加者がLAN経由で閲覧できます。
ファイルを保存すると自動でリロードされます。

## 2. 参加する（ライブ・コンソール）

会場で生の声を集めて本に反映するための Node アプリです。`claude` CLI（または `codex`）が必要です。

```bash
npm install        # 初回のみ
npm run console    # http://localhost:4173 で起動。LAN共有URLも表示されます
```

- **生の声を投稿**：右パネルから、対象の章・トピックを選んでコメント。即座に表示されます。
- **本文に統合**：投稿の「統合」ボタンを押すと、AI が該当章の Markdown に自然に統合します
  （レビュー後ボタン方式。勝手には書き換わりません）。
- **その場で編集**：各章の「編集」から Markdown を直接修正 → 保存で全員に即時反映。
- **知識グラフ**：章とトピックのRDF関係を俯瞰できます。

`codex` を使う場合は `TEXTBOOK_AI=codex npm run console`。

## 3. まとめて起動（会場向け）

読む用（MkDocs）と参加用（コンソール）を同時に立ち上げます。

```bash
./start.sh         # mkdocs serve(:8000) と ライブ・コンソール(:4173) を同時起動
```

## 4. 公開の仕組み

`main` ブランチに push すると、GitHub Actions が自動でビルドし GitHub Pages へ公開します。

```mermaid
graph LR
    A[docs/*.md を編集] --> B[main に push]
    B --> C[GitHub Actions でビルド]
    C --> D[GitHub Pages へ公開]
```

## 5. 章・構成を変える（RDFファースト）

本書の構造（章・トピック・段階）は `content/skeleton.json` が正本です。これを編集してから
再生成すると、MkDocs の `nav`・知識グラフ・オントロジーがまとめて更新されます。

```bash
# content/skeleton.json を編集したあと:
npm run build:docs   # ontology.ttl / docs/ontology.md / mkdocs.yml の nav を再生成
```

章の本文は `docs/textbook/<slug>.md` です。新しい章を足すときは `skeleton.json` に章を追加し、
`docs/textbook/<slug>.md` を作成してから `npm run build:docs` を実行します。
