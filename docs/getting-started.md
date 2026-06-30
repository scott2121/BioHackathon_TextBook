# はじめに

本書のローカルでのプレビュー方法と、原稿の書き方をまとめます。

## ローカルでプレビューする

Python 環境があれば、以下で手元のブラウザで確認できます。

```bash
# 依存関係のインストール
pip install -r requirements.txt

# 開発サーバの起動(ファイル保存で自動リロード)
mkdocs serve
```

起動後、ブラウザで <http://127.0.0.1:8000> を開きます。

## 公開の仕組み

`main` ブランチに push すると、GitHub Actions が自動でサイトをビルドし
GitHub Pages へ公開します。手動の操作は不要です。

```mermaid
graph LR
    A[docs/*.md を編集] --> B[main に push]
    B --> C[GitHub Actions でビルド]
    C --> D[GitHub Pages へ公開]
```

## ページの追加方法

1. `docs/` 以下に Markdown ファイルを作成する
2. `mkdocs.yml` の `nav:` に項目を追加する

```yaml
nav:
  - ホーム: index.md
  - はじめに: getting-started.md
  - 第1章 BioHackathon とは: chapters/01-introduction.md
  - 第2章 ...: chapters/02-xxx.md   # ← このように追記
```
