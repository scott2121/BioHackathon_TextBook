# モデリング：語彙とオントロジーの設計

RDFデータの価値は「どうモデリングするか」でほぼ決まる。スキーマレスに見えても、IRIの付け方・語彙の選び方・グラフの切り方は後から変えにくく、相互運用性とクエリ性能に直結する。本章では、既存語彙の再利用から始め、RDFS/OWLによるオントロジー設計、永続的なIRI設計、名前付きグラフによる出所管理、そして実戦的なモデリングパターンとアンチパターンを順に扱う。RDFデータモデルそのものの基礎は[what-is-rdf]を前提とする。

## vocab-reuse — 既存語彙の再利用

モデリングの第一原則は「作る前に探す」である。クラスやプロパティを独自に定義する前に、既存の標準語彙で表現できないかを確認する。再利用は相互運用性（他データセットとの結合、汎用ツールでの可視化、SPARQLの横断クエリ）を生み、語彙の乱立という最大のアンチパターンを避ける。

汎用語彙の定番は次のとおり。

- **Dublin Core Terms** (`http://purl.org/dc/terms/`, 接頭辞 `dcterms:`)：`title` `creator` `description` `created` `license` など書誌メタデータ。
- **schema.org** (`https://schema.org/`, `schema:`)：`Person` `Organization` `Dataset` など。検索エンジンに広く理解される。
- **SKOS** (`http://www.w3.org/2004/02/skos/core#`, `skos:`)：シソーラス・分類体系・統制語彙を「概念（`skos:Concept`）」として表す。`broader`/`narrower`/`prefLabel`/`altLabel`。オントロジーほど厳密でない用語体系に最適。
- **FOAF** (`http://xmlns.com/foaf/0.1/`, `foaf:`)：人・組織・関係。`foaf:Person` `foaf:knows`。
- **PROV-O** (`http://www.w3.org/ns/prov#`, `prov:`)：出所（誰が・何から・いつ生成したか）。詳細は[provenance]。

生命科学系では専用語彙が豊富で、探し方が鍵になる。レジストリを使う：

- **BioPortal**（NCBO）：数百のバイオ系オントロジーを横断検索。
- **OBO Foundry**：相互運用を意図して調整された生物医学オントロジー群（GO, ChEBI, UBERON, PRO など）。
- **Linked Open Vocabularies (LOV)**：汎用RDF語彙の検索・利用統計。
- **Bioregistry / identifiers.org**：生命科学識別子の名前空間レジストリ。`CHEBI:15377` のようなコンパクト識別子を解決可能IRIに対応づける。

```turtle
@prefix dcterms: <http://purl.org/dc/terms/> .
@prefix skos:    <http://www.w3.org/2004/02/skos/core#> .
@prefix ex:      <https://example.org/dataset/> .

ex:protein-P12345 a ex:Protein ;
    dcterms:title "Hemoglobin subunit alpha" ;
    dcterms:source <https://www.uniprot.org/uniprotkb/P69905> ;
    skos:exactMatch <http://purl.uniprot.org/uniprot/P69905> .
```

**よくある落とし穴**：同義の独自プロパティ（`ex:hasTitle`）を作ってしまい、`dcterms:title` を期待する既存ツールから不可視になる。新規定義は「既存にどうしても無い」場合に限り、必ず既存語彙へのリンク（`rdfs:subPropertyOf`, `skos:exactMatch`, `owl:equivalentClass`）を張る。

## ontology-design — オントロジー設計（RDFS/OWL）

独自概念が必要になったら、まず軽量なRDFSで始める。RDFSはクラス（`rdfs:Class`）とプロパティの階層（`rdfs:subClassOf` / `rdfs:subPropertyOf`）、および `rdfs:domain` / `rdfs:range` を宣言できる。

```turtle
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix ex:   <https://example.org/onto/> .

ex:Enzyme rdfs:subClassOf ex:Protein .
ex:catalyzes a rdf:Property ;
    rdfs:domain ex:Enzyme ;
    rdfs:range  ex:Reaction ;
    rdfs:label  "catalyzes"@en .
```

**重要な誤解**：RDFSの `domain`/`range` は「制約」ではなく「含意（推論ルール）」である。`ex:catalyzes` を使うと、主語は自動的に `ex:Enzyme` と推論される。検証（違反検出）が目的なら OWL ではなく **SHACL** を使う（[shacl-validation]）。この区別は実務で最も混乱しやすい点である。

OWLはRDFSに論理的表現力を加える。使いどころの例：

- `owl:inverseOf`：`ex:catalyzes` と `ex:catalyzedBy` を相互に推論。
- `owl:TransitiveProperty`：`ex:partOf` の推移閉包（解剖学オントロジーで頻出）。
- `owl:FunctionalProperty`：値が高々1つ。
- `owl:disjointWith`：`ex:Protein` と `ex:Reaction` は重複しない（矛盾検出に有用）。
- 基数制約（`owl:minCardinality` 等）、`owl:equivalentClass`。

OWLにはプロファイル（OWL 2 EL/QL/RL）があり、表現力と推論計算量のトレードオフを選べる。大規模生命科学オントロジー（GO等）は分類推論が高速な **EL** を採用する。推論の実行については[reasoning]。

ツール：**Protégé**（デファクトのオントロジーエディタ。HermiT/Pelletなどのリーズナでの整合性チェックが可能）、**WebVOWL**（オントロジーをグラフ図で可視化しレビューに有効）。

**よくある落とし穴 / 過剰設計**：要件もデータも無いうちから深いクラス階層や多数のOWL公理を作り込むと、保守不能・推論が重い・新規参入者が使えない、の三重苦になる。「データが要求する最小の公理だけ」を漸進的に追加する。多くのプロジェクトはRDFS＋SKOS＋少数のOWLプロパティ特性で十分。

## iri-design — IRI設計と永続性 {#iri-design}

IRIは長期に渡って同じ意味を保つべき「契約」である。一度公開したIRIは、できる限り変えない（Cool URIs don't change）。

設計の指針：

- **意味のある安定したIRI**を選ぶが、変動しやすい属性（バージョン、組織名、ファイル形式拡張子）を埋め込まない。`ex:gene/BRCA1` は良いが、`ex:v2/genes_2024/BRCA1.rdf` は陳腐化する。
- 不透明（opaque）な識別子（連番やUUID）も有力。意味を語ろうとして誤った分類を固定するより安全な場合がある。
- **永続化リダイレクト層**を使う。`https://w3id.org/<namespace>`（W3C Permanent Identifier Community Groupが運用、GitHubでリダイレクト規則を管理）や **PURL**（`purl.org`）を挟めば、実際のホスティングが移っても利用者のIRIは不変に保てる。

!!! quote "生の声 — ややまも さん（Helix pomatia）"
    データベースを作ろうと思ったら、一つ一つのデータを互いに区別するためにつける札（識別子）を、数字やアルファベットの並びで表現することが大事。出席番号や学籍番号のようなイメージ。計算機が効率よくデータを整理できるようにするためで、そうしないと他のデータベースから参照できなかったり、格納するソフトウェアが扱えなかったりしかねない。
    <!-- via: ややまも -->

    「意味を語らせすぎない、安定した機械可読な札」という、不透明識別子の勘所を初学者向けの比喩で言い当てた声である（→ [現場の生の声](voices.md#voices-modeling)）。

**ハッシュ vs スラッシュ**：語彙の項のIRI様式には2通りある。

- ハッシュ（`https://example.org/onto#Enzyme`）：`#` 以降はサーバへ送られないため、1つのオントロジーファイルを取得すれば全項が解決される。小〜中規模の語彙に簡単。
- スラッシュ（`https://example.org/onto/Enzyme`）：項ごとに個別のIRIで、303リダイレクトやコンテンツネゴシエーションで項単位の表現を返せる。大規模・項ごとに別文書を出したい場合に向く。

**バージョニング**：個々の項IRIは不変に保ちつつ、オントロジー全体には `owl:versionIRI`（バージョン固有IRI）と `owl:versionInfo` を付ける。スキーマ進化の運用は[schema-evolution]、識別子の同一性管理は[identifier-mgmt]を参照。

```turtle
@prefix owl: <http://www.w3.org/2002/07/owl#> .
<https://w3id.org/ex/onto> a owl:Ontology ;
    owl:versionIRI <https://w3id.org/ex/onto/2.1.0> ;
    owl:versionInfo "2.1.0" .
```

**よくある落とし穴**：`http://localhost:7200/...` やツール既定の一時IRIをそのまま本番データに残す。公開前に名前空間を確定し、リダイレクトを設定してから配布する。

!!! quote "生の声 — skwsm さん（Regalecus glesne）"
    参照リンクを貼るときは、参照先の付随情報については含めないようにする。冗長だし、参照先のデータベースが更新された場合、自分のデータベースにコピーしてきたものと違いが生じることが起きうるため。
    <!-- via: skwsm -->

    参照は解決可能なIRIで「指す」だけにし、参照先の値を手元にコピーして抱え込まない。コピーした値は必ず腐る、という同一性とデータ品質（→ [data-quality](challenges.md#data-quality)）の要点である。

## named-graphs — 名前付きグラフと出所

トリプル（主語・述語・目的語）に第4要素「グラフIRI」を加えたものを**クアッド**と呼ぶ。多くのトリプルストアはデータセットを複数の名前付きグラフに分割して保持できる。グラフは「出所・更新単位・信頼境界」を表す自然な区切りになる。

```sparql
# 特定の名前付きグラフだけを問い合わせる
SELECT ?s ?p ?o WHERE {
  GRAPH <https://example.org/graph/uniprot-2026-06> {
    ?s ?p ?o .
  }
}
```

用途：

- **出所・更新管理**：「UniProt由来のトリプルは1グラフにまとめる」と、再ロード時にそのグラフだけを `DROP GRAPH` → 再投入でき、他データを汚さない。
- **グラフ単位のメタデータ**：グラフIRI自体を主語にして、誰が・いつ・どのバージョンから取り込んだかを PROV-O で別グラフ（メタデータグラフ）に記録する。

```turtle
@prefix prov:    <http://www.w3.org/ns/prov#> .
@prefix dcterms: <http://purl.org/dc/terms/> .

<https://example.org/graph/uniprot-2026-06>
    a prov:Entity ;
    prov:wasDerivedFrom <https://www.uniprot.org/release/2026_03> ;
    dcterms:created "2026-06-01"^^<http://www.w3.org/2001/XMLSchema#date> .
```

グラフの粒度設計（ソース別 / 時系列別 / テナント別）はデータセット運用に直結するため[datasets-graphs]を参照。出所モデルの詳細は[provenance]。

**よくある落とし穴**：すべてをデフォルトグラフに入れてしまい、後で「どのデータがどこ由来か」を切り分けられなくなる。最初から由来単位でグラフを分けておくと、更新・撤回・監査が桁違いに楽になる。

## modeling-patterns — モデリングパターン {#modeling-patterns}

RDFは二項関係（1トリプル＝主語・述語・目的語）が基本だが、現実は二項に収まらない。代表的パターンと型を押さえる。

**n項関係**：3要素以上を結ぶ関係は中間ノード（イベント／関係オブジェクト）を介する。「タンパク質Pが、温度37℃の条件下で、反応Rを触媒する」のような文脈付き関係に必須。

```turtle
@prefix ex: <https://example.org/> .
ex:P12345 ex:hasCatalysis ex:cat-001 .
ex:cat-001 a ex:CatalyticActivity ;
    ex:reaction    ex:R-789 ;
    ex:temperature "37"^^<http://www.w3.org/2001/XMLSchema#decimal> .
```

**リイフィケーション（トリプルについて語る）**：トリプル自体にメタデータ（出所・確信度・観測日）を付けたい場合。古典的なRDF reification（`rdf:Statement` と `rdf:subject`/`rdf:predicate`/`rdf:object`）は1事実につき4トリプルを要し冗長。

**RDF-star / RDF 1.2**：RDF-starは「トリプルを別のトリプルの要素にできる」拡張で、W3CのRDF 1.2として標準化が進む（2026年時点でCandidate Recommendation段階、`rdf:reifies` と三項項=triple termとして整備）。古典reificationより遥かに簡潔に注釈を表せる。

```turtle
# RDF-star 構文（RDF 1.2 Turtle）：<< >> で囲んだトリプルに注釈する
@prefix ex: <https://example.org/> .
@prefix ex2: <https://example.org/meta/> .
<< ex:P12345 ex:catalyzes ex:R-789 >>
    ex2:confidence "0.92"^^<http://www.w3.org/2001/XMLSchema#decimal> ;
    ex2:assertedBy ex:curator-7 .
```

注意：RDF-starの対応はストアにより差があり、構文（旧 `<<>>` と RDF 1.2 のreifier構文）や意味論も移行期にある。採用前に使用ストアのサポート状況を確認する。シリアライゼーションの選択は[serialization]。

**良い設計の型**：(1) まず既存語彙の語で表せないか、(2) 構造化が必要なら中間ノード、(3) トリプルへの注釈なら名前付きグラフかRDF-star。

**避けるべきアンチパターン**：
- 文字列に意味を詰め込む（`"BRCA1|gene|human"` のような連結値）→ 構造化トリプルに分解する。
- ブランクノードの濫用 → 外部から参照・更新できず、データ統合を妨げる。一意に同定すべきものにはIRIを与える。
- 過剰な reification → 本当に必要な事実だけ注釈する。

## まとめ

- まず探して再利用する：Dublin Core・SKOS・schema.org・PROV-O等の汎用語彙と、BioPortal/OBO/Bioregistryで生命科学語彙を見つけ、独自定義は最小化する。
- RDFSの `domain`/`range` は制約ではなく含意。検証はSHACL、推論はOWLと役割を分け、過剰なオントロジー設計を避けて漸進的に育てる。
- IRIは長期の契約。意味は持たせつつ変動要素を埋め込まず、w3id/PURLのリダイレクト層で永続化し、ハッシュ/スラッシュを規模で選ぶ。
- 由来・更新単位ごとに名前付きグラフを分け、グラフIRIにPROV-Oでメタデータを付けると更新・撤回・監査が容易になる。
- n項関係は中間ノード、トリプルへの注釈はRDF-star（RDF 1.2）か名前付きグラフで。文字列詰め込み・ブランクノード濫用・過剰reificationは避ける。
