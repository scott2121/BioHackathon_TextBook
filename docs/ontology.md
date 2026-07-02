# オントロジーと知識グラフ

本書の構造そのものを **RDFオントロジー** として定義しています。章・トピック・概念・ツール・課題、
そして会場から寄せられる「生の声」(Contribution) を、すべて1つの知識グラフとして表現しています。
目次やこのページの図は、この **RDFグラフから導出** されています(RDFファースト)。

- 章: 9　トピック: 48　ライフサイクル段階: 8
- 完全なオントロジー(Turtle): [ontology.ttl](ontology.ttl)
- 対話的な知識グラフ・生の声の投稿: **ライブ・コンソール**(Node アプリ。会場のLAN内 `http://<ホスト>:4173`)

## 章の関係(tb:covers / tb:relatesTo)

実線のまとまり(subgraph)がライフサイクル段階、矢印(破線)が章どうしの関連(`tb:relatesTo`)です。

```mermaid
graph LR
  subgraph s_intro["導入"]
    intro["はじめに"]
  end
  subgraph s_create["作る"]
    model["モデリング"]
    build["作る"]
  end
  subgraph s_use["使う"]
    query["使う"]
  end
  subgraph s_optimize["最適化"]
    optimize["最適化"]
  end
  subgraph s_pipeline["パイプライン"]
    pipeline["パイプライン"]
  end
  subgraph s_challenge["課題"]
    challenges["課題"]
  end
  subgraph s_meta["メタ"]
    meta["メタ"]
  end
  subgraph s_voices["現場の声"]
    voices["現場の生の声"]
  end
  intro -.-> build
  intro -.-> query
  intro -.-> model
  intro -.-> pipeline
  intro -.-> challenges
  model -.-> intro
  model -.-> build
  model -.-> pipeline
  model -.-> challenges
  model -.-> query
  build -.-> model
  build -.-> optimize
  build -.-> pipeline
  query -.-> model
  query -.-> optimize
  query -.-> pipeline
  query -.-> intro
  optimize -.-> model
  optimize -.-> query
  optimize -.-> build
  optimize -.-> pipeline
  optimize -.-> challenges
  optimize -.-> intro
  pipeline -.-> model
  pipeline -.-> build
  pipeline -.-> query
  pipeline -.-> challenges
  challenges -.-> optimize
  challenges -.-> query
  challenges -.-> model
  challenges -.-> pipeline
  challenges -.-> intro
  meta -.-> model
  meta -.-> pipeline
  meta -.-> challenges
  voices -.-> model
  voices -.-> query
  voices -.-> optimize
  voices -.-> challenges
  voices -.-> meta
```

## ライフサイクル段階と章

| 段階 | 章 |
| --- | --- |
| 導入 | はじめに：RDFとRDFデータベースとは |
| 作る | モデリング：語彙とオントロジーの設計、作る：データ投入とストアの構築 |
| 使う | 使う：SPARQLとデータ活用 |
| 最適化 | 最適化：性能とスケール |
| パイプライン | パイプライン：自動化と統合 |
| 課題 | 課題：落とし穴と未解決問題 |
| メタ | メタ：この教科書自身のRDFオントロジー |
| 現場の声 | 現場の生の声：会場で集まった経験談 |

## 章とトピックの一覧

### 01. はじめに：RDFとRDFデータベースとは

- **RDFデータモデル** — トリプル（主語・述語・目的語）、IRI、リテラル、空白ノード、グラフという基本構成要素。
- **なぜRDF/グラフか** — スキーマ柔軟性・データ統合・標準語彙の利点と、リレーショナル/プロパティグラフとの比較。
- **主要トリプルストア概観** — 代表的なRDFストアの特徴と選定観点（OSS/商用、規模、推論、SPARQL対応）。
- **向く場面・向かない場面** — RDFが効く問題と、避けるべき/別解が良い問題の見極め。

### 02. モデリング：語彙とオントロジーの設計

- **既存語彙の再利用** — schema.org・Dublin Core・SKOS・FOAF・PROV等の再利用と、生命科学系語彙の探し方。
- **オントロジー設計（RDFS/OWL）** — クラス・プロパティ階層、ドメイン/レンジ、OWLの表現力と使いどころ。
- **IRI設計と永続性** — 意味のあるIRI設計、PURL/w3id、バージョニング、ハッシュ vs スラッシュ。
- **名前付きグラフと出所** — クアッド、データセット分割、グラフ単位の出所・更新管理。
- **モデリングパターン** — n項関係、リイフィケーション、RDF-star、品質の良い設計の型と避けるべきアンチパターン。

### 03. 作る：データ投入とストアの構築

- **シリアライゼーション** — Turtle・N-Triples・N-Quads・JSON-LD・RDFa の特徴と使い分け。
- **バルクロード** — 大量トリプルの高速投入、各ストアのローダ、分割・並列・再開戦略。
- **ストアのセットアップ** — トリプルストアの初期設定、リポジトリ/データセット作成、永続化とバックアップ。
- **投入時の検証** — 構文検証、SHACL/ShExによる形状検証、取り込み前のクレンジング。
- **データセット/グラフ設計** — グラフ分割粒度、デフォルトグラフ、メタデータグラフの置き方。

### 04. 使う：SPARQLとデータ活用

- **SPARQL基礎** — SELECT/CONSTRUCT/ASK/DESCRIBE、基本グラフパターン、FILTER、OPTIONAL。
- **SPARQL応用** — プロパティパス、サブクエリ、集約、BIND/VALUES、GROUP BY、名前付きグラフ問い合わせ。
- **SPARQL Update** — INSERT/DELETE/LOAD/CLEAR と更新時の注意点・原子性。
- **フェデレーション** — SERVICE句による横断検索、分散エンドポイント、性能と落とし穴。
- **推論** — RDFS/OWL推論、前向き/後向き、マテリアライズの利害得失。
- **エンドポイントとAPI** — SPARQLエンドポイント公開、コンテンツネゴシエーション、Linked Data Fragments。

### 05. 最適化：性能とスケール

- **インデックス戦略** — トリプル/クアッドの多重インデックス（SPO,POS,OSP等）と選択性。
- **クエリ最適化** — 実行計画、結合順序、選択性推定、アンチパターンの書き換え。
- **ロード性能** — 大規模ロードのチューニング、トランザクション粒度、推論オフ投入。
- **キャッシュ/マテリアライズ** — 結果キャッシュ、推論のマテリアライズ、事前計算ビュー。
- **ハードウェアとスケール** — メモリ/ディスク設計、レプリケーション、シャーディング、クラスタ構成。
- **ベンチマーク** — BSBM・LUBM・WatDiv等の使い方と、現実データでの計測の重要性。

### 06. パイプライン：自動化と統合

- **RDF化マッピング** — R2RML/RMLによる非RDFデータのRDF化、マッピング設計と保守。
- **取り込みパイプライン** — 抽出→変換→検証→ロードの自動化とオーケストレーション。
- **SHACL/ShEx検証** — 形状制約による品質ゲート、CIへの組み込み、エラーレポート。
- **出所追跡（PROV）** — PROV-Oでの来歴記録、再現性、データセットのバージョン表現。
- **CIとバージョニング** — RDFの差分・テスト・継続的検証、Gitとの連携。
- **FAIRと公開** — FAIR原則、メタデータ、ライセンス、永続識別子での公開。

### 07. 課題：落とし穴と未解決問題

- **スケール限界** — 数十億トリプル超での現実的な限界と回避策。
- **識別子と同一性** — owl:sameAs の濫用問題、エンティティ解決、共参照管理。
- **スキーマ進化** — 語彙・オントロジーの変更管理、後方互換、移行戦略。
- **ツールの成熟度** — デバッグ・可視化・運用ツールの不足と現場の工夫。
- **性能の落とし穴** — 暴走クエリ、推論爆発、フェデレーション遅延などの典型例。
- **データ品質** — リンク切れ、重複、語彙ミスマッチ、継続的な品質監視。
- **組織導入の壁** — 人材・学習コスト・既存システムとの統合・経営説得。

### 08. メタ：この教科書自身のRDFオントロジー

- **本書のオントロジー** — Chapter/Topic/Concept/Tool/Challenge/Contribution クラスと関係の定義。
- **生の声の知識モデル** — Contributionの属性（出所・対象章・状態・トピック）と統合フロー。
- **拡張方法とハッカソンの流れ** — ボトムアップ（声→章立て）とトップダウン（本→修正）の運用手順。

### 09. 現場の生の声：会場で集まった経験談

- **設計・識別子の声** — テーブル/スキーマ設計、識別子と参照リンクの張り方に関する経験談。
- **探索・クエリの声** — データ構造の把握、SPARQLの書き方、横断検索、テンプレート化の経験談。
- **性能・スケールの声** — プロパティパス爆発、応答の遅さ、ベンチマーク環境に関する経験談。
- **運用・長期保守の声** — オントロジーの陳腐化、要件定義、表記揺れ、可読性など運用課題の経験談。
- **公開・アクセスの声** — API・スクリプトによる収集、手軽な公開ツールに関する経験談。
- **参加を促す工夫の声** — アンケート協力を楽しくする工夫と、このアプリ自体の作り方の声。

## オントロジー語彙(抜粋)

接頭辞: `tb:` = `https://rdf-textbook.example/ns#`(語彙)、`tbr:` = `https://rdf-textbook.example/id/`(リソース)

| 種別 | 用語 | 意味 |
| --- | --- | --- |
| クラス | `tb:Chapter` | 章 |
| クラス | `tb:Topic` | トピック(節) |
| クラス | `tb:Concept` | 重要概念・用語 |
| クラス | `tb:Tool` | 実在するツール・規格 |
| クラス | `tb:Challenge` | 運用上の課題・落とし穴 |
| クラス | `tb:Contribution` | 参加者の生の声 |
| クラス | `tb:LifecycleStage` | 作る/使う/最適化…の段階 |
| プロパティ | `tb:covers` | 章 → トピック |
| プロパティ | `tb:relatesTo` | リソース間の関連 |
| プロパティ | `tb:mentionsTool` | 章 → ツール |
| プロパティ | `tb:targetsChapter` | 生の声 → 対象章 |

## 生の声を本に反映する流れ

```mermaid
graph LR
    A[参加者がWeb UIで投稿] --> B[生の声として即時表示]
    B --> C[運営が内容を確認]
    C -->|統合ボタン| D[claude / codex が該当章に統合]
    D --> E[docs/textbook/*.md を更新]
    E --> F[MkDocs と LAN に即時反映]
```

> このページは `content/skeleton.json` から `npm run build:docs` で自動生成されます。
