# CLAUDE.md

## バージョンの更新

拡張の動作を変える PR では、その PR の中で `manifest.json` と `manifest_firefox.json` の `version` を同じ値に上げる。PR を作る前に、`version` を上げたかを確かめる。

- `version` は upstream ([kawa-nobu/Open-Deck](https://github.com/kawa-nobu/Open-Deck)) と別に、セマンティックバージョニング (`MAJOR.MINOR.PATCH`) で付ける
- 不具合修正は PATCH、機能追加は MINOR を上げる。後方互換のない変更 (機能の削除、保存済みの設定が使えなくなる変更など) は MAJOR を上げる
- 1 つの PR に種類の違う変更が含まれる場合は、MAJOR → MINOR → PATCH の順に見て、最初に当てはまる区分だけを 1 回上げる
- README・コメント・CLAUDE.md だけを変える PR のように、拡張の動作を変えない PR では上げない
- upstream の変更を取り込むときも `version` はこのリポジトリの値のままにし、取り込んだ内容に応じて上げる
- 上げた後の `version` を commit メッセージと PR 本文に書く

この節は、README.md の「バージョンの付け方」の規則に、PR を作るときの項目を加えたものである。README の規則を変えるときは、この節も合わせて直す。
