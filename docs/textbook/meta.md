# メタ：この教科書自身のRDFオントロジー

本書は「RDFでデータを記述する」だけでなく、**本書そのものをRDFで記述している**。章・トピック・概念・ツール・課題、そして会場で集めた参加者の生の声（Contribution）はすべてトリプルとして表現され、同じトリプルストアに載っている。この自己記述により、本書は静的なドキュメントではなく、SPARQLで問い合わせ・拡張・検証できる「ライブな知識グラフ」になる。本章ではそのオントロジー、貢献の知識モデル、そしてハッカソンでの拡張手順を示す。

名前空間は本書の `skeleton.json` に合わせて次を使う。スキーマ（語彙）と個別リソース（インスタンス）を分けるのは IRI 設計の定石である（→ `iri-design`）。

```turtle
@prefix book: <https://rdf-textbook.example/ns#> .       # スキーマ（クラス・プロパティ）
@prefix id:   <https://rdf-textbook.example/id/> .       # インスタンス（章・トピック等）
@prefix rdf:  <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix owl:  <http://www.w3.org/2002/07/owl#> .
@prefix skos: <http://www.w3.org/2004/02/skos/core#> .
@prefix prov: <http://www.w3.org/ns/prov#> .
@prefix dcterms: <http://purl.org/dc/terms/> .
@prefix xsd:  <http://www.w3.org/2001/XMLSchema#> .
```

## self-ontology

本書のオントロジーは6つのコアクラスを持つ。語彙は新規に作りすぎず、既存標準を再利用する方針（→ `vocab-reuse`）でRDFS/OWL/SKOS/PROV-Oに接続する。とくに `book:Concept` は `skos:Concept` のサブクラスとし、概念間の関連を SKOS の意味関係でそのまま表現する。

```turtle
book:Chapter a owl:Class ;
    rdfs:label "章"@ja ;
    rdfs:comment "本書のひとつの章。ライフサイクル段階に属する。"@ja .

book:Topic a owl:Class ;
    rdfs:label "トピック"@ja ;
    rdfs:comment "章の中の見出し単位。skeleton.json の topics に対応。"@ja .

book:Concept a owl:Class ;
    rdfs:subClassOf skos:Concept ;          # 概念は SKOS Concept として扱う
    rdfs:label "概念"@ja .

book:Tool a owl:Class ; rdfs:label "ツール/規格"@ja .
book:Challenge a owl:Class ; rdfs:label "課題"@ja .
book:Contribution a owl:Class ;
    rdfs:subClassOf prov:Entity ;           # 貢献は来歴を持つ実体
    rdfs:label "貢献（生の声）"@ja .

# --- 関係（オブジェクトプロパティ） ---
book:inStage a owl:ObjectProperty ;
    rdfs:domain book:Chapter ; rdfs:label "段階に属する"@ja .

book:hasTopic a owl:ObjectProperty ;
    rdfs:domain book:Chapter ; rdfs:range book:Topic .

book:coversConcept a owl:ObjectProperty ;
    rdfs:domain book:Topic ; rdfs:range book:Concept .

book:mentionsTool a owl:ObjectProperty ;
    rdfs:range book:Tool .

book:addressesChallenge a owl:ObjectProperty ;
    rdfs:range book:Challenge .

# --- 概念間の関連は SKOS を流用 ---
book:relatedTopic a owl:ObjectProperty ;
    rdfs:subPropertyOf skos:related ;       # 章をまたぐ relatedTopicIds に対応
    rdf:type owl:SymmetricProperty .

# --- 順序や数量はデータプロパティ ---
book:order a owl:DatatypeProperty ; rdfs:range xsd:integer .
```

インスタンス側はこう書く。章とトピックの label/summary は `rdfs:label` と `dcterms:description` を使い回す。

```turtle
id:chapter-meta a book:Chapter ;
    rdfs:label "メタ：この教科書自身のRDFオントロジー"@ja ;
    book:inStage id:stage-meta ;
    book:order 8 ;
    book:hasTopic id:topic-self-ontology , id:topic-contribution-model , id:topic-how-to-extend ;
    book:mentionsTool id:tool-prov-o , id:tool-shacl ;
    book:addressesChallenge id:challenge-staleness .

id:topic-self-ontology a book:Topic ;
    rdfs:label "本書のオントロジー"@ja ;
    book:coversConcept id:concept-self-describing-ontology ;
    book:relatedTopic id:topic-ontology-design .   # 他章 ontology-design への参照
```

**よくある落とし穴：** `rdfs:domain`/`rdfs:range` をRDFS推論器が有効な環境で強く付けると、想定外の型推論が連鎖する。たとえば `book:mentionsTool` に `rdfs:range book:Tool` を付けた状態で目的語にうっかり文字列リテラルを入れると、推論器はそれを `book:Tool` のインスタンスと推論してしまう（検証エラーではなく沈黙の誤りになる）。型の強制は推論ではなくSHACL（→ `shacl-validation`）に任せるのが安全である。

## contribution-model

ハッカソンの核心は「会場の生の声をその場で本文に統合する」ことだ。声は揮発しやすく、文脈（誰が・どの章に対して・どんな状態か）を失うと使えない。そこで各発言を `book:Contribution` リソースとして構造化する。`book:Contribution` は `prov:Entity` のサブクラスなので、来歴（→ `provenance`）をそのまま PROV-O で記述できる。

```turtle
id:contrib-0427 a book:Contribution ;
    rdfs:label "Virtuoso の bulk load は isql の ld_dir が実運用では速い"@ja ;
    book:targetsTopic id:topic-bulk-load ;          # 対象トピック（どの章の話か）
    book:status book:proposed ;                     # 状態（後述の状態モデル）
    prov:wasAttributedTo id:agent-sato ;            # 出所：発言者
    prov:generatedAtTime "2026-06-30T14:12:00+09:00"^^xsd:dateTime ;
    dcterms:source "ハッカソン Day1 / 最適化セッション"@ja .

id:agent-sato a prov:Agent , prov:Person ; rdfs:label "佐藤"@ja .
```

状態は SKOS の小さな統制語彙（ConceptScheme）として定義する。文字列で `"承認"` などと書くと表記ゆれで集計が壊れるため、必ずIRIで参照させる。

```turtle
book:ContributionStatus a owl:Class ; rdfs:subClassOf skos:Concept .
book:contributionStatusScheme a skos:ConceptScheme ;
    skos:prefLabel "貢献の状態"@ja .

book:proposed   a book:ContributionStatus ; skos:prefLabel "提案"@ja ;
    skos:inScheme book:contributionStatusScheme .
book:triaged    a book:ContributionStatus ; skos:prefLabel "選別済"@ja ;
    skos:inScheme book:contributionStatusScheme .
book:integrated a book:ContributionStatus ; skos:prefLabel "統合済"@ja ;
    skos:inScheme book:contributionStatusScheme .
book:rejected   a book:ContributionStatus ; skos:prefLabel "不採用"@ja ;
    skos:inScheme book:contributionStatusScheme .
```

**統合フロー（来歴つき）：** 声が本文に反映されると、その編集を `prov:Activity` として記録し、生成された本文（`book:Topic` の改訂）が貢献から派生したことを残す。これで「この段落はなぜここにあるのか」を後から逆引きできる。

```turtle
id:edit-0427 a prov:Activity ;
    rdfs:label "bulk-load トピックに Virtuoso 知見を追記"@ja ;
    prov:used id:contrib-0427 ;
    prov:wasAssociatedWith id:agent-editor .

id:topic-bulk-load-rev3 a book:Topic ;
    prov:wasRevisionOf id:topic-bulk-load-rev2 ;
    prov:wasGeneratedBy id:edit-0427 ;
    prov:wasDerivedFrom id:contrib-0427 .
```

未統合の声を一覧するSPARQL（編集者のトリアージ用）。

```sparql
PREFIX book: <https://rdf-textbook.example/ns#>
PREFIX skos: <http://www.w3.org/2004/02/skos/core#>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT ?contrib ?text ?topic WHERE {
  ?contrib a book:Contribution ;
           book:status book:proposed ;
           rdfs:label ?text ;
           book:targetsTopic ?topic .
}
```

**よくある落とし穴（貢献の品質管理）：** すべての声を `integrated` にしようとすると本文が矛盾だらけになる。`status` を必須にし、`rejected` にも理由（`dcterms:description`）を残す運用を徹底する。SHACLで「`book:Contribution` は `book:targetsTopic` と `prov:wasAttributedTo` を1個以上持つこと」を必須制約にすると、出所不明・宛先不明の声が混入しない（→ `data-quality`）。

```turtle
book:ContributionShape a sh:NodeShape ;
    sh:targetClass book:Contribution ;
    sh:property [ sh:path book:targetsTopic ; sh:minCount 1 ; sh:class book:Topic ] ;
    sh:property [ sh:path prov:wasAttributedTo ; sh:minCount 1 ] ;
    sh:property [ sh:path book:status ; sh:minCount 1 ; sh:in ( book:proposed book:triaged book:integrated book:rejected ) ] .
```

## how-to-extend

本書の構造・貢献・来歴は、本文データとは別の**メタグラフ**（名前付きグラフ、→ `named-graphs`）に置く。これにより本文を壊さずにメタ情報だけ再生成・差し替えできる。

```sparql
# メタグラフだけを対象に構造を照会する
PREFIX book: <https://rdf-textbook.example/ns#>
SELECT ?chapter ?topic WHERE {
  GRAPH <https://rdf-textbook.example/id/graph-meta> {
    ?chapter a book:Chapter ; book:hasTopic ?topic .
  }
}
```

ハッカソンでは2方向の運用が同じグラフ上で回る。

- **ボトムアップ（声→章立て）：** 会場の声を `book:Contribution` として投入 → `proposed`。同じトピックに声が集まったら、それを根拠に新トピック（`book:Topic`）を起こし、章に `book:hasTopic` で接続する。「どの未カバー領域に声が集中しているか」を集計して章立てを育てる。

```sparql
# 既存トピックに紐づかない、対象不明の声＝未カバー候補を数える
PREFIX book: <https://rdf-textbook.example/ns#>
SELECT ?label (COUNT(?c) AS ?votes) WHERE {
  ?c a book:Contribution ; book:status book:proposed ;
     book:freeTopicLabel ?label .
  FILTER NOT EXISTS { ?c book:targetsTopic ?t }
} GROUP BY ?label ORDER BY DESC(?votes)
```

- **トップダウン（本→修正）：** 既存トピックをレビューし、修正・反証・補足を `book:Contribution` として既存トピックに `book:targetsTopic` で紐づける。承認されたら編集アクティビティを記録し、対象トピックを `prov:wasRevisionOf` で改訂する。

**語彙を拡張する手順：** 新クラス/プロパティを足すときは (1) `book:` 名前空間に追加、(2) 既存標準のサブクラス/サブプロパティとして接続（例：新しい関係は可能なら `skos:related` や `dcterms:relation` の下に置く）、(3) SHACLシェイプを更新、(4) 既存データへの影響を差分検証、の順で行う。`owl:deprecated true` を使えば旧用語を消さずに非推奨化でき、後方互換を保てる（→ `schema-evolution`）。

**触れるべき課題：**

- **構造の陳腐化：** 章立て（`skeleton.json`）は固定ではなくグラフから再生成する前提にする。声が集まれば構造が変わるのが正常で、メタグラフを「現在の正」とし、人手のアウトラインはそこから出力する。
- **粒度の決定：** トピックを細かく割りすぎると `relatedTopic` が爆発し、粗すぎると声を紐づけられない。目安は「1トピック＝1つのSPARQL質問で答えが書ける単位」。迷ったら粗く作り、声が集中した部分だけ後から分割する。
- **貢献の品質管理：** 状態モデルとSHACL必須制約、`rejected` の理由記録をセットで運用する。匿名は許容しても出所（`prov:wasAttributedTo`、最低でもセッション名 `dcterms:source`）は必須にする。

## まとめ

- 本書は自己記述オントロジー（`book:Chapter`/`Topic`/`Concept`/`Tool`/`Challenge`/`Contribution`）のインスタンスであり、SPARQLで問い合わせ・拡張できるライブな知識グラフである。
- 語彙は新規発明を避け、概念は `skos:Concept`、貢献は `prov:Entity`、状態は SKOS の ConceptScheme として既存標準に接続する。
- 会場の生の声は `book:Contribution` として構造化し、対象トピック・状態・出所を必須にして、PROV-O で本文への反映来歴を追跡する。
- 型の強制はRDFS推論ではなくSHACLに任せると、沈黙の誤推論を避けつつ品質ゲートになる。
- 拡張はボトムアップ（声→章立て）とトップダウン（本→修正）の両方を同じメタグラフ上で回し、構造はグラフから再生成する。
- 陳腐化・粒度・品質の3課題は、状態モデル・SHACL・`owl:deprecated` による非破壊的進化で運用的に抑える。