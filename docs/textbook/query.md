# 使う：SPARQLとデータ活用

RDFを蓄えただけでは価値は生まれない。問い合わせ言語 **SPARQL 1.1** でデータを引き出し、結合し、更新し、外部公開してはじめて活きる。本章では基礎パターンから応用（プロパティパス・集約）、更新、フェデレーション、推論、エンドポイント公開までを、生命科学データを題材にした最小例で一気通貫に扱う。題材には次のサンプルグラフを使う。

```turtle
@prefix : <https://ex.org/id/> .
@prefix sc: <http://schema.org/> .
@prefix up: <http://purl.uniprot.org/core/> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .

:P53     a up:Protein ; rdfs:label "Cellular tumor antigen p53" ;
         up:organism :Human ; up:mass 43653 ; :encodedBy :TP53 .
:TP53    a :Gene ; rdfs:label "TP53" .
:Human   a up:Taxon ; rdfs:label "Homo sapiens" ; :subClassOf :Mammal .
:Mammal  a up:Taxon ; rdfs:label "Mammalia" .
```

## SPARQL基礎 {#sparql-basics}

SPARQLには4つの問い合わせ形式がある。**SELECT**（表形式の変数束縛）、**CONSTRUCT**（新しいRDFグラフ生成）、**ASK**（真偽）、**DESCRIBE**（指定リソース周辺のトリプル群）。検索の核は **基本グラフパターン (BGP)** ＝ WHERE句に並べたトリプルパターン群で、全部に同時にマッチする束縛を返す。

```sparql
PREFIX up:   <http://purl.uniprot.org/core/>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT ?protein ?label ?mass WHERE {
  ?protein a up:Protein ;
           rdfs:label ?label ;
           up:mass ?mass .
  FILTER (?mass > 40000)
}
ORDER BY DESC(?mass) LIMIT 10
```

`FILTER` は束縛を絞り込む述語（数値比較、`regex()`、`STRSTARTS()`、`isIRI()` など）。値が無いかもしれない情報は **OPTIONAL** で左外部結合する。

```sparql
SELECT ?protein ?gene WHERE {
  ?protein a <http://purl.uniprot.org/core/Protein> .
  OPTIONAL { ?protein <https://ex.org/id/encodedBy> ?gene }
}
```

CONSTRUCT は語彙変換に便利だ。下は内部述語を `schema.org` に写像して再公開用グラフを作る例。

```sparql
PREFIX up: <http://purl.uniprot.org/core/>
PREFIX sc: <http://schema.org/>
CONSTRUCT { ?p sc:name ?l }
WHERE     { ?p a up:Protein ; <http://www.w3.org/2000/01/rdf-schema#label> ?l }
```

**よくある落とし穴**: `OPTIONAL` の外で `FILTER` を書くと、`OPTIONAL` の中で未束縛になった変数の扱いで直感に反する結果になる。フィルタは原則それが参照する変数を束縛するブロックの**内側**に置く。また `a` は `rdf:type` の省略表記である点も忘れずに。

!!! quote "生の声 — ややまも さん（Bufo bufo）"
    RDFデータの文字列には `"二重引用符だけ"` と `"言語タグ"@ja` があって、検索するときには区別されてしまう。`STR()` 関数を使うと、どちらにもマッチできる。
    <!-- via: ややまも -->

    プレーンリテラルと言語タグ付きリテラルは別物として扱われ、`FILTER(?label = "アルブミン")` は `"アルブミン"@ja` にマッチしない。`FILTER(STR(?label) = "アルブミン")` で言語タグを剥がして比較するのが定石である（→ [現場の生の声](voices.md#voices-query)）。

## SPARQL応用 {#sparql-advanced}

実務で効く道具を押さえる。**プロパティパス**は述語を正規表現的に連結・反復できる。`/`で連鎖、`*`/`+`で反復、`|`で選択、`^`で逆向き。下は分類階層を可変長でたどる。

```sparql
PREFIX ex: <https://ex.org/id/>
SELECT ?ancestor WHERE {
  ex:Human ex:subClassOf+ ?ancestor .   # 1段以上、上位タクソンを全て
}
```

**集約**（`GROUP BY` + `COUNT/SUM/AVG/MIN/MAX/SAMPLE/GROUP_CONCAT`）、**サブクエリ**、**BIND**（計算結果を変数に束縛）、**VALUES**（束縛集合をインラインで与える）を組み合わせる。

```sparql
PREFIX up: <http://purl.uniprot.org/core/>
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT ?taxonLabel (COUNT(?protein) AS ?n) (AVG(?mass) AS ?avgMass)
WHERE {
  ?protein a up:Protein ; up:organism ?taxon ; up:mass ?mass .
  ?taxon rdfs:label ?taxonLabel .
  VALUES ?taxon { <https://ex.org/id/Human> }   # 対象を限定
  BIND(?mass / 1000 AS ?kDa)
}
GROUP BY ?taxonLabel
HAVING (COUNT(?protein) >= 1)
```

**名前付きグラフ問い合わせ**は `FROM` / `FROM NAMED` でデータセットを指定し、`GRAPH ?g { ... }` で出所つきに照合する（→ [名前付きグラフと出所](model.md)）。

```sparql
SELECT ?g ?s WHERE {
  GRAPH ?g { ?s a <http://purl.uniprot.org/core/Protein> }
}
```

**よくある落とし穴**: `?x foaf:knows* ?y` のような無制約の反復パスは、大規模グラフで組合せ爆発を起こし暴走しやすい。可変長パスは始点を具体IRIに固定するか深さを限定する（→ [クエリ最適化](optimize.md)）。`SELECT *` も巨大グラフでは要注意で、必要な変数だけ射影する。

!!! quote "生の声 — ひらり さん（Danaus plexippus）"
    プロパティパスの `*` を多用したら結合が爆発して激遅に。クエリが返ってこなくなりました。中間の候補を `VALUES` で固定してから辿るようにしたら、桁違いに速くなりました。
    <!-- via: ひらり -->

    まさに上の落とし穴の実体験である。無制約パスを走らせる前に、中間ノードを `VALUES` で具体IRIに束縛して探索空間を先に切る——これが「始点を固定する」の具体的なやり方だ（→ [クエリ最適化](optimize.md#query-opt)、[現場の生の声](voices.md#voices-performance)）。

**プロパティパス `+` とサブクエリの組み合わせによるデカルト積爆発**: 反復パス（`+` や `*`）とサブクエリを同じWHERE句に並べると、パスが展開した結果の集合とサブクエリの結果の集合が**デカルト積（直積）**として結合され、メモリを急激に消費して応答不能になるケースがある。対処の基本は「**サブクエリを先に評価させて件数を絞り込んでから、プロパティパスを適用する**」ことだ。具体的には、絞り込み条件をネストしたサブクエリ（`SELECT ... WHERE { ... }` のインライン形式）として内側に記述し、そこで束縛した変数を外側のプロパティパスに渡す構造にする。

```sparql
# NG: パス展開とサブクエリが直積になりやすい
PREFIX ex: <https://ex.org/id/>
PREFIX up: <http://purl.uniprot.org/core/>
SELECT ?protein ?ancestor WHERE {
  ?protein a up:Protein ; up:organism ?org .
  ?org ex:subClassOf+ ?ancestor .          # 反復パス
  { SELECT ?protein WHERE {                # サブクエリ — 結合順が不定
      ?protein up:mass ?mass . FILTER(?mass > 40000) } }
}

# OK: サブクエリを先に評価して ?protein を絞ってからパスを展開
PREFIX ex: <https://ex.org/id/>
PREFIX up: <http://purl.uniprot.org/core/>
SELECT ?protein ?ancestor WHERE {
  { SELECT ?protein ?org WHERE {           # まず件数を絞る
      ?protein a up:Protein ; up:organism ?org ; up:mass ?mass .
      FILTER(?mass > 40000) } }
  ?org ex:subClassOf+ ?ancestor .          # 絞り込み済みの ?org にだけパスを適用
}
```

<!-- via: 会場の参加者D -->

エンジンによってはサブクエリを先に評価するよう最適化してくれる場合もあるが、仕様上の評価順序が保証されるわけではない。安全策として、プロパティパスの始点となる変数は必ずサブクエリかBGPで先に束縛した状態にしておくことを習慣づけるとよい（→ [クエリ最適化](optimize.md)）。

## SPARQL Update

更新は **SPARQL 1.1 Update** 言語で行う（クエリとは別のエンドポイント/メソッドが普通）。代表は `INSERT DATA` / `DELETE DATA`（具体トリプル）、`DELETE/INSERT ... WHERE`（パターンベース）、`LOAD`（外部文書取込）、`CLEAR`（グラフ消去）。

```sparql
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
# ラベルを置換する典型パターン：先に消してから入れる
DELETE { <https://ex.org/id/TP53> rdfs:label ?old }
INSERT { <https://ex.org/id/TP53> rdfs:label "TP53 (tumor protein p53)" }
WHERE  { <https://ex.org/id/TP53> rdfs:label ?old }
```

```sparql
LOAD <https://example.org/dump.ttl> INTO GRAPH <https://ex.org/g/import>
CLEAR GRAPH <https://ex.org/g/staging>
```

**原子性の注意**: 単一の Update リクエスト（複数操作を `;` で連結したものを含む）は仕様上ひとつの操作列として実行され、多くの本番ストア（Jena Fuseki、RDF4J、Virtuoso、GraphDB等）はこれをトランザクション境界として扱い、失敗時はロールバックする。ただし保証レベルは実装依存なので、大量更新は適度なバッチに区切り、`DELETE`→`INSERT` の順序とべき等性を意識する。`DELETE WHERE { ?s ?p ?o }` のような無条件削除は全消去になり得るので、実行前に同じパターンを `SELECT (COUNT(*) ...)` で件数確認する習慣をつける。投入前の形状検証は [SHACL/ShEx検証](pipeline.md) を参照。

## フェデレーション {#federation}

**SPARQL 1.1 Federated Query** の `SERVICE` 句で、クエリの一部を外部エンドポイントへ委譲し結果を結合する。ローカルの遺伝子情報と、UniProtの公開エンドポイント上のタンパク質情報を横断する例。

```sparql
PREFIX up: <http://purl.uniprot.org/core/>
SELECT ?protein ?mnemonic WHERE {
  ?protein a up:Protein .
  SERVICE <https://sparql.uniprot.org/sparql> {
    ?protein up:mnemonic ?mnemonic .
  }
}
```

任意のエンドポイントで止まらず続行したい場合は `SERVICE SILENT`、結合キーを明示して送りたい場合は `SERVICE` 内に `VALUES` を併用すると安定する。

**性能と落とし穴**: フェデレーションは脆い。(1) リモートが落ちる/遅い/タイムアウトする、(2) 結合キーをローカルで束縛せずに丸ごとリモートへ投げると、巨大な中間結果を取り寄せて破綻する、(3) エンドポイントごとに対応する関数や上限（結果件数・実行時間）が異なる。

特に **(1) のリモート障害によるタイムアウト**は実害が大きく、`SERVICE` 句を1つでも含むクエリ全体が応答を返せなくなる。対処法は次の2段階で考えるとよい。

- **即時対策 — `SERVICE SILENT` で障害を握りつぶす**: `SILENT` キーワードを付けると、リモートエンドポイントが応答しなくてもクエリはエラーにならず、そのSERVICEブロックへの束縛が空として処理を続行する。部分的な結果で許容できる場合に有効。

  ```sparql
  PREFIX up: <http://purl.uniprot.org/core/>
  SELECT ?protein ?mnemonic WHERE {
    ?protein a up:Protein .
    SERVICE SILENT <https://sparql.uniprot.org/sparql> {
      ?protein up:mnemonic ?mnemonic .
    }
  }
  ```

- **根本対策 — よく使うリモート結果をローカルに事前マテリアライズする**: 頻繁に参照するリモートデータは定期的にローカルの名前付きグラフへ取り込んでおく。クエリは `SERVICE` を介さずローカルグラフを参照するため、リモートの可用性に左右されず安定する（→ [キャッシュ/マテリアライズ](optimize.md)）。

<!-- via: 会場の参加者B -->

その他の対策は「先にローカルで `?protein` を絞ってから `SERVICE` に渡す（送信される束縛を小さくする）」「重い横断結果は手元にキャッシュ/マテリアライズする」（→ [キャッシュ/マテリアライズ](optimize.md)）。設計段階で、本当にライブ横断が必要か、定期コピーで足りるかを見極めること。

!!! quote "生の声 — ぶんぶん さん（Apis mellifera）"
    複数のDBを横断して検索したいとき、クエリが長くなるので嫌だなと思った。RDF-portal で適切なエンドポイントを選べば、横断検索がすぐできる。
    <!-- via: ぶんぶん -->

    `SERVICE` 句を素手で書き連ねる代わりに、[RDF-portal](https://integbio.jp/rdf/) のようにエンドポイント群を整理したポータルから対象を選ぶと、横断検索の入口が大きく楽になる。日本のライフサイエンス統合DBでは特に有効な現場知である（→ [現場の生の声](voices.md#voices-query)）。

## 推論

推論はRDFの真価のひとつだ。`rdfs:subClassOf` や `owl:` の意味論に基づき、明示されていないトリプルを導出する。例えば `:Human subClassOf :Mammal` と `:P53 organism :Human` から、推論があれば「p53はMammalに属する」を引ける。

導出方式は2つ。**前向き推論（マテリアライズ）**はロード/更新時に導出トリプルを実体化して保存する。クエリは高速だが、データ量が膨らみ更新のたびに再計算が要る。**後向き推論**はクエリ時に動的に導出する。保存量は増えないが各クエリが重くなる。多くのストアは適用する規則集合を選べる（RDFS、OWL 2 RL、OWL 2 QL など。完全なOWL DL推論は計算量が大きく、トリプルストアは表現力を絞ったプロファイルを採るのが通例）。

**推論コストの現実**: 推論ONはロード時間・ストレージ・更新レイテンシを押し上げる。実務では「推論は別グラフにマテリアライズし、元データと分離」「推論オフで高速ロード→後でまとめて推論実体化」「必要な範囲の規則だけ有効化」が定石。プロファイルの違いで同じクエリでも結果が変わるため、どの推論レジームで運用しているかをドキュメント化しておくこと（オントロジー設計は [既存語彙の再利用](model.md) も参照）。

## エンドポイントとAPI {#endpoints-apis}

問い合わせ結果を外部へ届ける層。**SPARQLエンドポイント**は SPARQL Protocol（HTTP）で `query`（GET/POST）と `update`（POST）を受ける。代表的な公開・運用パターンは Apache Jena **Fuseki**、Eclipse **RDF4J** Server、Virtuoso、GraphDB など（→ [主要トリプルストア概観](intro.md)）。ブラウザからの探索・学習には **YASGUI**（補完・整形・結果表示つきのSPARQLエディタ）が定番。

**コンテンツネゴシエーション**: 同一URIに対しHTTPの `Accept` ヘッダで表現を出し分けるのがLinked Dataの作法。SELECT結果なら `application/sparql-results+json` / `+xml` / `text/csv`、CONSTRUCT/DESCRIBE なら `text/turtle` / `application/ld+json`（JSON-LD）等を返す。

```bash
curl -H 'Accept: application/sparql-results+json' \
  --data-urlencode 'query=SELECT * WHERE {?s ?p ?o} LIMIT 5' \
  https://sparql.uniprot.org/sparql
```

**重いクエリの暴走対策**: 公開エンドポイントは「無防備な全文スキャン」で簡単に落ちる。実行時間上限・結果件数上限・匿名ユーザのレート制限・`LIMIT` 強制を必ず設定する。

!!! quote "生の声 — c さん（Vultur）"
    Webサイト上でクリックするインターフェースで使い始めるが、同じ操作を繰り返そうとすると大変になってくる。APIがあればそれを使う。なければハックしてスクリプトを書く。それができればスクリプトを回して収集できる。ただしアクセス頻度には気をつける。
    <!-- via: c -->

    GUIでの探索から、API／SPARQLエンドポイントを叩くスクリプトへ移行する自動化の王道。ただし公開エンドポイントには上のガードレールがあり、叩く側もレート制限への配慮（礼儀としての待機・並列度の抑制）が要る、という両側の視点がそろった声である（→ [現場の生の声](voices.md#voices-access)）。

**Linked Data Fragments (LDF) / Triple Pattern Fragments (TPF)**: フルSPARQLエンドポイントはサーバ負荷が読めず可用性が課題になる。LDFはクエリ実行コストをクライアントへ分担させる軽量インターフェイス群で、その最小形がTPF——サーバはトリプルパターン単位の取得（とページング）だけを安価に提供し、結合などの重い処理はクライアントが行う。クライアントエンジン **Comunica** はTPF・通常のSPARQLエンドポイント・ローカルファイル・**複数ソースのフェデレーション**を横断実行でき、ブラウザでもNode.jsでも動く。可用性重視で公開したいがフルエンドポイントの運用負荷を避けたい場合の現実解になる（公開・FAIR化の観点は [FAIRと公開](pipeline.md) を参照）。

## まとめ

- 4形式（SELECT/CONSTRUCT/ASK/DESCRIBE）とBGP・FILTER・OPTIONALが基礎。`OPTIONAL` とFILTERの位置関係に注意。
- 応用ではプロパティパス・集約・サブクエリ・BIND/VALUES・名前付きグラフが武器。無制約な可変長パスと`SELECT *`は暴走の温床。プロパティパス `+`/`*` とサブクエリを組み合わせる際はデカルト積爆発に注意し、サブクエリを先に評価して件数を絞ってからパスを適用する。
- 更新はSPARQL 1.1 Update。`DELETE/INSERT WHERE`、`LOAD`、`CLEAR`を使い、原子性・べき等性・件数確認を意識する。
- フェデレーションは`SERVICE`で横断できるが脆い。リモート障害によるタイムアウトには`SERVICE SILENT`で部分的失敗を許容し、頻繁に参照するリモートデータはローカルに事前マテリアライズして可用性を確保する。ローカルで束縛を絞ってから`SERVICE`に渡すことも重要。
- 推論は前向き（高速クエリ・重い更新）と後向き（軽い保存・重いクエリ）のトレードオフ。適用プロファイルを明示し、別グラフにマテリアライズすると管理しやすい。
- 公開はSPARQLエンドポイント＋コンテンツネゴシエーション。負荷対策に上限/レート制限を、可用性重視ならTPF/LDF＋Comuncaを検討する。