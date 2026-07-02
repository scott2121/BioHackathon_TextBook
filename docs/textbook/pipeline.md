# パイプライン：自動化と統合

RDFデータは一度作って終わりではなく、元データの更新に追従して継続的に再生成・検証・公開される「生きた成果物」です。本章では、RDB/CSVからのRDF化、抽出から検証・ロードまでのオーケストレーション、SHACL/ShExによる品質ゲート、PROV-Oでの来歴記録、CI/バージョニング、そしてFAIRな公開までを、すぐ試せる最小例とともに通して扱います。

## RDF化マッピング（etl-mapping）

非RDFデータ（RDB・CSV・JSON・XML）をRDFへ変換する標準が **R2RML** と **RML** です。R2RML（W3C勧告）はRDBの行をトリプルへ写すマッピング言語で、RML はその拡張で CSV/JSON/XML など任意のソースを扱えます。マッピング自体もRDF（Turtle）で記述するのが特徴です。

代表的な実行エンジンが **morph-kgc**（Python製、RML/R2RML対応）です。CSV `people.csv`（列 `id,name,birth`）を例にRMLを書きます。

```turtle
@prefix rml:  <http://semweb.mmlab.be/ns/rml#> .
@prefix rr:   <http://www.w3.org/ns/r2rml#> .
@prefix ql:   <http://semweb.mmlab.be/ns/ql#> .
@prefix ex:   <https://rdf-textbook.example/ns#> .

<#PersonMap>
  rml:logicalSource [
    rml:source "people.csv" ;
    rml:referenceFormulation ql:CSV
  ] ;
  rr:subjectMap [
    rr:template "https://rdf-textbook.example/id/person/{id}" ;
    rr:class ex:Person
  ] ;
  rr:predicateObjectMap [
    rr:predicate ex:name ;
    rr:objectMap [ rml:reference "name" ]
  ] ;
  rr:predicateObjectMap [
    rr:predicate ex:birthYear ;
    rr:objectMap [ rml:reference "birth" ; rr:datatype xsd:integer ]
  ] .
```

morph-kgc は設定ファイル（INI）でマッピングと出力先を指定して実行します。

```ini
[CONFIGURATION]
output_file=people.nt

[DataSource1]
mappings=mapping.ttl
```

```bash
python -m morph_kgc config.ini
```

**マッピングの保守コスト**が本トピック最大の課題です。ソース側のスキーマ変更（列名変更・型変更）はマッピングを壊しますが、マッピングはコードと別管理になりがちで気づきにくい。対策として、(1) マッピングをGit管理し変更をレビュー対象にする、(2) IRIテンプレート（`rr:template`）の語彙を [IRI設計と永続性](model.md) の方針に揃えて散逸を防ぐ、(3) 語彙は [既存語彙の再利用](model.md) に従い既存語彙を優先する、ことが効きます。

**よくある落とし穴**: `rr:template` に使う列にカンマや空白・非ASCIIが含まれるとIRIが壊れる。RMLは値をパーセントエンコードしますが、ID列は事前にクレンジングしておくのが安全です。

## 取り込みパイプライン（ingestion-pipeline）

実運用では「抽出（Extract）→変換（Transform=RDF化）→検証（Validate）→ロード（Load）」を自動化します。各段を疎結合なタスクにし、**Apache Airflow** のようなオーケストレータでDAGとして組むのが定石です。

```python
from airflow import DAG
from airflow.operators.bash import BashOperator
from datetime import datetime

with DAG("rdf_ingest", start_date=datetime(2026, 1, 1),
         schedule="@daily", catchup=False) as dag:
    extract  = BashOperator(task_id="extract",
                 bash_command="psql -c '\\copy ... to people.csv csv header'")
    transform = BashOperator(task_id="transform",
                 bash_command="python -m morph_kgc config.ini")
    validate = BashOperator(task_id="validate",
                 bash_command="pyshacl -s shapes.ttl -df turtle people.nt")
    load     = BashOperator(task_id="load",
                 bash_command="curl -X POST --data-binary @people.nt "
                              "-H 'Content-Type: application/n-triples' "
                              "$ENDPOINT/data?graph=https://rdf-textbook.example/id/g/people")

    extract >> transform >> validate >> load
```

設計上の要点は3つ。第一に **冪等性**：同じ入力で再実行しても結果が二重化しないこと。グラフ単位で `DROP GRAPH` → 再ロード、もしくは名前付きグラフをバージョン付きIRIにして差し替える（[名前付きグラフと出所](model.md)）。第二に **失敗時の停止**：検証段が失敗したらロードへ進ませない（次節の品質ゲート）。第三に **観測可能性**：各段の入出力件数とハッシュをログに残す。

**よくある落とし穴**: 検証をロード後に回すと、不正データが本番ストアに入ってから気づくことになる。検証は必ずロードの**前段**に置く（投入時検証は [投入時の検証](build.md) も参照）。

## SHACL/ShEx検証（shacl-validation） {#shacl-validation}

**SHACL**（W3C勧告）は形状（Shape）でRDFグラフの構造制約を宣言的に記述し、合否レポート（`sh:ValidationReport`）を返す品質ゲートです。**ShEx** は同種の目的の別言語で、簡潔な独自構文を持ちます。生命科学では Wikidata や FAIR データ検証で両者とも使われます。

`ex:Person` は名前を1つ持ち、生年は整数であることを要求する形状の例です。

```turtle
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix ex: <https://rdf-textbook.example/ns#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

ex:PersonShape a sh:NodeShape ;
  sh:targetClass ex:Person ;
  sh:property [
    sh:path ex:name ;
    sh:minCount 1 ; sh:maxCount 1 ;
    sh:datatype xsd:string
  ] ;
  sh:property [
    sh:path ex:birthYear ;
    sh:datatype xsd:integer ;
    sh:maxInclusive 2026
  ] .
```

Python製の **pySHACL** で検証し、終了コードで合否を判定できます。

```bash
pyshacl -s shapes.ttl -df turtle -f human data.ttl
echo "exit: $?"   # 0=conforms, 1=violations
```

CIに組み込む際は、この終了コードでジョブを失敗させるのが品質ゲートの核心です。**品質ゲートの設計**では、重大度の使い分けが鍵になります。SHACLの `sh:severity` で `sh:Violation`（ブロック）・`sh:Warning`・`sh:Info` を区別し、致命的でない逸脱はパイプラインを止めずに警告ログへ流す、といった段階化で運用が現実的になります。

**よくある落とし穴**: `sh:targetClass` 指定の形状は、対象ノードに `rdf:type` が付いていないと**何も検証しない**（暗黙に「適合」と判定される）。RML側で `rr:class` を必ず付与し、空振りを避けます。

## 出所追跡（PROV）（provenance）

データがいつ・どの入力から・どのプロセスで生成されたかを記録する標準が **PROV-O**（W3C勧告のオントロジー）です。中核は3クラス：`prov:Entity`（成果物）、`prov:Activity`（処理）、`prov:Agent`（実行主体）。これらを `prov:wasGeneratedBy` / `prov:used` / `prov:wasAssociatedWith` で結びます。

```turtle
@prefix prov: <http://www.w3.org/ns/prov#> .
@prefix ex:   <https://rdf-textbook.example/ns#> .
@prefix xsd:  <http://www.w3.org/2001/XMLSchema#> .
@prefix id:   <https://rdf-textbook.example/id/> .

id:dataset/people-2026-06-30 a prov:Entity ;
  prov:wasGeneratedBy id:activity/ingest-run-42 ;
  prov:wasDerivedFrom id:source/people-csv-2026-06-30 .

id:activity/ingest-run-42 a prov:Activity ;
  prov:used id:source/people-csv-2026-06-30 ;
  prov:startedAtTime "2026-06-30T01:00:00Z"^^xsd:dateTime ;
  prov:wasAssociatedWith id:agent/airflow ;
  ex:mappingVersion "v1.3.0" ;
  ex:sourceSha256 "9f86d08..." .
```

この来歴を **メタデータ用の名前付きグラフ**（[名前付きグラフと出所](model.md)）へデータ本体と分けて格納すると、データを汚さずに辿れます。**再現性の担保**には、Activityに「マッピングのバージョン」「入力ファイルのハッシュ」「エンジンのバージョン」を残すのが要です。これらが揃えば、後から同じ成果物を再生成できます。**データセットのバージョン表現**は、Entity IRIに日付/版を含める（上例の `people-2026-06-30`）か、DCATの `dcat:Dataset` と組み合わせて版を明示します。

**よくある落とし穴**: 来歴を「最新版だけ上書き保存」すると履歴が消える。Activity/Entityは追記専用（append-only）で扱い、過去版のIRIを残します。

## CIとバージョニング（ci-versioning）

マッピング・形状・語彙・サンプルデータはすべてテキストなので **Git** で管理できます。プルリクエストごとに「構文チェック → SHACL検証 → 差分確認」を回すのがRDF版CIです。GitHub Actions の最小例を示します。

```yaml
name: rdf-ci
on: [pull_request]
jobs:
  validate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: pip install morph-kgc pyshacl rdflib
      - run: python -m morph_kgc config.ini          # RDF化
      - run: pyshacl -s shapes.ttl -df turtle out.nt  # 品質ゲート（失敗で停止）
```

**RDFの差分**には注意が要ります。Turtleはトリプル順序や空白ノードのラベルが揺れるため、テキストdiffは誤検知だらけになります。比較は**正規化**してから行うのが正解で、N-Triplesへ変換しソートする（`riot --output=ntriples file.ttl | sort`）か、`rdflib` の `Graph.isomorphic()` でグラフ同型を判定します。

```bash
riot --output=ntriples old.ttl | sort > old.nt
riot --output=ntriples new.ttl | sort > new.nt
diff old.nt new.nt   # 意味のある差分だけが出る
```

**継続的検証**として、本番エンドポイントに対し定期的にSHACLや「あってはならないパターン」のSPARQL ASKを流し、回帰を検知します。語彙やオントロジーの破壊的変更管理は [スキーマ進化](challenges.md) と連動させます。

**よくある落とし穴**: 巨大ダンプ（数百MB超）をそのままGit追跡するとリポジトリが肥大化する。生成物はCIで作り、Git LFSや成果物ストレージに置き、リポジトリにはマッピングと形状だけを置きます。

## FAIRと公開（fair） {#fair}

**FAIR原則**は Findable（見つけられる）・Accessible（アクセスできる）・Interoperable（相互運用できる）・Reusable（再利用できる）の頭字語で、研究データ公開の事実上の標準です。RDF/Linked Data はこの原則と相性が良く、パイプラインの最終段はFAIRな公開に着地させます。

各原則への具体的対応：

- **Findable**: **永続識別子**（PID）を付ける。データセットには DOI、IRIには **w3id.org** や **PURL** を使い、リダイレクトを保証する（[IRI設計と永続性](model.md)）。リッチなメタデータを **DCAT**（`dcat:Dataset` / `dcat:distribution`）と **Dublin Core**（`dcterms:title` 等）で付与する。
- **Accessible**: SPARQLエンドポイントやダンプを標準プロトコルで提供（[エンドポイントとAPI](query.md)）。データが将来失効してもメタデータは残す。
- **Interoperable**: 既存の標準語彙を再利用（[既存語彙の再利用](model.md)）し、RDFという共通モデルで表現する。
- **Reusable**: **ライセンス**を機械可読に明示し（`dcterms:license` で CC0/CC-BY のIRIを指す）、前節のPROVで来歴を添える。

```turtle
@prefix dcat:    <http://www.w3.org/ns/dcat#> .
@prefix dcterms: <http://purl.org/dc/terms/> .
@prefix id:      <https://rdf-textbook.example/id/> .

id:dataset/people a dcat:Dataset ;
  dcterms:title "People dataset"@en ;
  dcterms:license <http://creativecommons.org/licenses/by/4.0/> ;
  dcterms:identifier "https://doi.org/10.5281/zenodo.0000000" ;
  dcat:distribution [
    a dcat:Distribution ;
    dcat:mediaType "text/turtle" ;
    dcat:downloadURL <https://rdf-textbook.example/dl/people.ttl>
  ] .
```

**よくある落とし穴**: 「公開＝FAIR」ではない。ライセンス未記載のデータは法的に再利用できず、Reusableを満たさない。公開前チェックリストに「PID付与・ライセンス明記・メタデータ・PROV添付」を必ず入れます。

## まとめ

- 非RDFデータのRDF化は **R2RML/RML** + **morph-kgc** が標準。マッピングはコードと同じくGit管理し、保守コストを設計段階で織り込む。
- 取り込みは「抽出→変換→**検証→**ロード」を **Airflow** 等でDAG化し、冪等性・検証の前段配置・観測可能性を担保する。
- **SHACL/ShEx** を品質ゲートにしてCIで終了コード判定。`sh:severity` で逸脱を段階化し、`sh:targetClass` の空振りに注意する。
- **PROV-O** で入力ハッシュ・マッピング版・実行主体を追記専用で記録し、再現性とデータセットのバージョンを表現する。
- RDFの差分は **正規化（ソート済みN-Triples or グラフ同型）** で取り、生成物はCIで作ってリポジトリには置かない。
- 最終段は **FAIR**：PID（DOI/w3id）・DCAT/Dublin Coreメタデータ・機械可読ライセンス・PROVを揃えて初めて再利用可能な公開になる。
