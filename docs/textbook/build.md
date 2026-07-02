# 作る：データ投入とストアの構築

モデリングが済んだら、次は実データをトリプルストアに載せる工程です。ここでの判断ミスは「投入に丸一日かかる」「文字化けしたリテラルが混入する」「途中で落ちて最初からやり直し」といった現場の痛みに直結します。本章ではシリアライゼーション形式の選択から、バルクロード、ストアの初期設定、投入時の検証、グラフ設計までを、すぐ手を動かせる粒度で扱います。

## シリアライゼーション

RDFは抽象データモデルであり、ファイルに書き出すには具体的な構文（シリアライゼーション）を選ぶ必要があります。同じトリプルでも形式によって可読性・サイズ・投入速度が大きく変わります。

- **Turtle (`.ttl`)**: 人間が読み書きする標準形式。プレフィックス・`a`・`;`・`,` による省略記法があり、語彙設計やサンプル提示に最適。ただしパーサは1ファイルを文脈依存で読むため、ストリーミング分割には向かない。
- **N-Triples (`.nt`)**: 1行1トリプルの最小形式。省略記法なしで冗長だが、行単位で独立しているため `split`・`sort`・並列処理・ストリーミングと相性が良く、**バルクロードの事実上の標準**。
- **N-Quads (`.nq`)**: N-Triplesに第4要素（グラフ名）を加えた形式。名前付きグラフを含むデータセット全体を1ファイルで表現できる。
- **JSON-LD (`.jsonld`)**: JSONにマッピングした形式。Web APIや既存のJSON資産との統合、フロントエンド連携に強い。`@context` で短縮名とIRIを対応づける。
- **RDFa**: HTML属性にRDFを埋め込む方式。ページのマークアップに構造化データを載せる用途（検索エンジン向けなど）で使い、バルク投入には用いない。

同一トリプルのTurtleとN-Triplesを比べてみます。

```turtle
@prefix ex:   <https://example.org/id/> .
@prefix foaf: <http://xmlns.com/foaf/0.1/> .

ex:alice a foaf:Person ;
    foaf:name "Alice"@en ;
    foaf:knows ex:bob .
```

```ntriples
<https://example.org/id/alice> <http://www.w3.org/1999/02/22-rdf-syntax-ns#type> <http://xmlns.com/foaf/0.1/Person> .
<https://example.org/id/alice> <http://xmlns.com/foaf/0.1/name> "Alice"@en .
<https://example.org/id/alice> <http://xmlns.com/foaf/0.1/knows> <https://example.org/id/bob> .
```

形式変換はJenaの `riot` が定番です。形式は出力ファイルの拡張子から推測されます。

```bash
# Turtle -> N-Triples（バルクロード用に正規化）
riot --output=N-Triples data.ttl > data.nt
```

**よくある落とし穴**: JSON-LDは `@context` の解釈に依存するため、コンテキストを取り違えると意味が変わる。リモートコンテキストURLは取得失敗・改変リスクがあるので、投入パイプラインではコンテキストをローカルに固定するのが安全です。

## バルクロード

数千万〜数十億トリプルを SPARQL `INSERT DATA` でHTTPエンドポイントに1件ずつ送ると、ネットワークラウンドトリップとトランザクションオーバーヘッドが積み重なり、現実的な時間では終わりません。各ストアは専用のバルクローダを備えており、トランザクションログを省いてインデックスを一括構築することで桁違いに速くなります。
<!-- via: 会場の参加者A -->

**Apache Jena (TDB2)** はオフラインローダを2系統持ちます。

```bash
# 標準ローダ（中規模まで）
tdb2.tdbloader --loc /data/tdb2 dataset.nt.gz

# 超大規模向け（ソート前提でメモリ効率が高い）
tdb2.xloader --loc /data/tdb2 dataset.nt.gz
```

**Oxigraph** はCLIで直接ロードできます。

```bash
oxigraph load --location /data/oxi --file dataset.nt.gz
```

**GraphDB** は起動前のオフライン一括投入用に `importrdf` を提供します。

```bash
importrdf preload -c repo-config.ttl dataset.nt.gz
```

分割・並列・再開の実務戦略は次の通りです。

- **分割**: 巨大ダンプは行独立なN-Triples/N-Quadsにして `split -l 10000000` でチャンク化。失敗時の再投入単位が小さくなり、進捗も把握しやすい。
- **並列**: ローダ自体が内部で並列化するものが多い。外側で並列化する場合はI/O帯域とメモリが律速になりやすいので過度な並列は逆効果。
- **再開**: チャンクごとに「投入済み」を記録し、失敗チャンクだけ再投入できるようにする。多くのオフラインローダは**まっさらな状態への一括構築**を前提とするため、途中失敗時はインデックスごと作り直すのが確実。チャンク単位の冪等な再実行設計が効きます。

巨大ダンプの投入時間そのものを縮める観点（トランザクション粒度、推論オフ投入、ハードウェア）は[ロード性能](optimize.md)で深掘りします。

**よくある落とし穴**: 圧縮済み（`.gz`）のまま投入できるローダが多く、展開の中間ファイルを作らない方が速いことが多い。逆に、**投入中に推論やインデックス全種を有効にすると激遅になる**。ロード前にリポジトリの推論ルールセットを `empty`（推論なし）に設定し、素のトリプルを入れてから後処理するだけで速度が大きく改善する。

## ストアのセットアップ {#store-setup}

データを入れる前に、保存先のリポジトリ／データセットを作成し、永続化方針を決めます。インメモリは検証用、ディスク永続化が本番の基本です。

**Jena Fuseki + TDB2**（永続データセットを定義してサーバ起動）:

```bash
# 永続TDB2データセット /ds を持つFusekiをHTTPで公開
fuseki-server --loc=/data/tdb2 /ds
```

**Oxigraph**（ディスクに永続化したHTTPサーバ）:

```bash
oxigraph serve --location /data/oxi --bind 127.0.0.1:7878
```

**GraphDB** はWeb UIの **GraphDB Workbench** からリポジトリを作成できます（Setup → Repositories → Create）。ルールセット（推論なし `empty`／RDFS／OWL系）をここで選びます。後から変えると再構築が必要になるため、初期選択は慎重に。

永続化とバックアップの要点:

- **ディスク**: トリプルストアはランダムI/Oが多い。SSD/NVMe前提で、データ領域とOSを分ける。
- **バックアップ**: 稼働中のファイルを直接コピーするとインデックス不整合を招く。可能なら**サーバ停止後のディレクトリコピー**か、ストアが提供するエクスポート（全グラフをN-Quadsでダンプ）を使う。論理バックアップ（N-Quadsダンプ）はバージョン間移行にも使えて堅実です。
- **再現性**: 「ダンプ＋ロードスクリプト＋設定ファイル」をバージョン管理しておけば、いつでも同じストアを再構築できます（[CIとバージョニング](pipeline.md)）。

**よくある落とし穴**: 起動時のヒープ設定不足で大規模ロード中にOOM。JVM系（Jena/GraphDB）は `JVM_ARGS`/`-Xmx` を実データ規模に合わせて明示的に上げる。

## 投入時の検証 {#validation-on-ingest}

「壊れたデータを入れてから直す」は最悪手です。検証は**構文 → 形状 → クレンジング**の順で、ロード前に行うのが鉄則です。

**1. 構文検証**: パースできるかをロード前に確認。`riot` は検証専用モードを持ちます。

```bash
riot --validate data.ttl
```

**2. 形状検証（SHACL/ShEx）**: 構文が正しくても「必須プロパティ欠落」「型違い」は防げません。SHACLは制約をRDFで記述し、データグラフを検証します。

```turtle
@prefix sh:   <http://www.w3.org/ns/shacl#> .
@prefix ex:   <https://example.org/ns#> .
@prefix foaf: <http://xmlns.com/foaf/0.1/> .
@prefix xsd:  <http://www.w3.org/2001/XMLSchema#> .

ex:PersonShape a sh:NodeShape ;
    sh:targetClass foaf:Person ;
    sh:property [
        sh:path foaf:name ;
        sh:datatype xsd:string ;
        sh:minCount 1 ;
    ] .
```

Jenaの `shacl` コマンドで検証レポート（`sh:ValidationReport`）を得られます。

```bash
shacl validate --shapes shapes.ttl --data data.ttl
```

SHACLとShExの選択や、これをCIの品質ゲートに組み込む話は[SHACL/ShEx検証](pipeline.md)で扱います。

**3. クレンジング**: 文字コードは**UTF-8（BOMなし）に統一**し、N-Triplesでは非ASCIIを `\uXXXX` でエスケープするか正規のUTF-8で書く。`riot` を通すと出力が正規化されるので、変換を兼ねたクレンジングに使えます。Unicode正規化（NFC）を施すと、見た目が同じで内部表現が異なる文字列リテラルの重複を防げます。

**よくある落とし穴**: Shift_JISやBOM付きUTF-8のCSV由来データをそのままTurtle化して文字化け。投入前に `iconv` 等でUTF-8へ寄せ、`riot --validate` を通す習慣をつける。

!!! quote "生の声 — だいすけ さん（Ornithorhynchus anatinus）"
    困難はとにかく「データが汚い」「フォーマットに従わないデータが多い」こと。対策として、バリデーションツールを開発し、正規化ツールを作りました。
    <!-- via: だいすけ -->

    汚いデータは一度きりの手直しでは終わらず、投入のたびに再発します。だからこそ「構文 → 形状 → クレンジング」の各段を、その場の手作業ではなく再利用できるバリデーション／正規化ツールに落とし込む、という現場の実践が効いてきます（→ [SHACL/ShEx検証](pipeline.md)、[現場の生の声](voices.md#voices-modeling)）。

## データセット/グラフ設計

複数のデータソースを1ストアに同居させるなら、**名前付きグラフ**で論理的に区切るのが定石です（[名前付きグラフと出所](model.md)）。グラフの切り方が運用性を左右します。

分割粒度の指針:

- **出所（データソース）単位**で1グラフが基本。再ロード・差し替え・削除がグラフ単位で完結し、`DROP GRAPH` → 再投入が安全に行える。
- 細かすぎる分割（エンティティごとに1グラフ等）はグラフ数が爆発し、クエリも煩雑になる。**「まとめて入れ替えたい単位」**を境界にする。
- **デフォルトグラフ**は「グラフ名を意識せず全体を見たい」用途。ストアによりデフォルトグラフが名前付きグラフの和集合になるかは設定依存なので、挙動を確認してから使う。

メタデータグラフ（各グラフの出所・バージョン・ロード日時）を別グラフに置くと、運用が一気に楽になります。

```turtle
@prefix dcterms: <http://purl.org/dc/terms/> .
@prefix prov:    <http://www.w3.org/ns/prov#> .
@prefix ex:      <https://example.org/id/> .

# メタデータグラフ ex:meta に、各データグラフの素性を記録
ex:graph/uniprot-2026-06
    dcterms:source     <https://www.uniprot.org/> ;
    dcterms:modified   "2026-06-30"^^<http://www.w3.org/2001/XMLSchema#date> ;
    prov:wasGeneratedBy ex:load/job-1421 .
```

投入時にこのメタデータを同時に書き込めば、「どのグラフがいつ・どこから来たか」をSPARQLで引けます。

```sparql
PREFIX dcterms: <http://purl.org/dc/terms/>
SELECT ?graph ?source ?modified WHERE {
  GRAPH <https://example.org/id/meta> {
    ?graph dcterms:source ?source ;
           dcterms:modified ?modified .
  }
}
```

**よくある落とし穴**: 全データを巨大なデフォルトグラフに入れてしまい、一部ソースだけ更新・削除できなくなる。最初から出所単位のグラフに分け、メタデータグラフをセットで設計しておくこと。

## まとめ

- シリアライゼーションは用途で選ぶ。人手はTurtle、バルクロードは行独立なN-Triples/N-Quads、Web連携はJSON-LD。変換は `riot` が定番。
- バルクロードは SPARQL `INSERT DATA` のHTTP逐次投入ではなく専用ローダ（`tdb2.tdbloader`/`tdb2.xloader`、Oxigraph `load`、GraphDB `importrdf`）を使い、分割・冪等な再実行で再開可能にする。投入中は推論をオフにすると大幅に速くなる。
- ストアはディスク永続化を前提にヒープとI/Oを確保し、論理バックアップ（N-Quadsダンプ）＋設定のバージョン管理で再現性を担保する。
- 検証は「構文 → SHACL/ShExの形状 → クレンジング」の順でロード前に実施。文字コードはUTF-8（BOMなし）＋NFC正規化で統一する。
- グラフは出所単位で分割し、メタデータグラフに出所・バージョンを記録すると、差し替え・削除・来歴追跡が一気に楽になる。