# Deli Choubo

配達員向けの収支・帳簿管理ローカルWebアプリ「Deli Choubo」です。Python 3.10以降で動作し、実行時に追加パッケージは不要です。

## 対応プラットフォーム

配達記録・入金記録と稼働効率の絞り込みで、Uber Eatsと出前館を選択できます。本アプリは各サービスの公式アプリではなく、公式な提携関係もありません。

## 起動方法

```powershell
python delivery_app.py
```

ブラウザーが開き、`http://127.0.0.1:8765` で利用できます。終了するときは起動したターミナルで `Ctrl+C` を押してください。ポートを変える場合は `python delivery_app.py --port 8766`、ブラウザーを自動で開かない場合は `--no-browser` を指定します。

## データについて

既定では `~/delivery_manager.db` を使用します。既存の `deliveries`、`income`、`expenses`、`settings` を引き継いで読み書きし、起動時に既存の記録は削除しません。経費テーブルに `subject` 列がない古いDBでは、その列だけを追加します。初回起動前にDBファイルのバックアップをおすすめします。

サーバーはこのPC内（`127.0.0.1`）だけで待ち受け、アプリのデータを外部サービスへ送信しません。別のDBを試す場合は `DELIVERY_DB_PATH` 環境変数でファイルパスを指定できます。

## 入力・CSV

- 入力フォームは `Enter` で次の項目へ移動し、最後の項目で `Enter`、または任意の項目で `Ctrl+Enter` を押すと登録します。
- 続けて登録するとき、配達・入金の日付と配達の開始時刻を引き継ぎます。
- 日付は `YYYY/MM/DD` 表示で、カレンダーから選択できます。入力時は `YYYY-MM-DD` や「YYYY年M月D日」も受け付けます。
- 配達記録・入金記録・経費記録の各ページからCSVを追加インポートできます。英語のDB列名と「日付」「金額(円)」などの日本語ヘッダーに対応し、既存データは上書きしません。
- CSV書き出しは現在表示中の記録種別、または帳簿ページの仕訳一覧を出力します。

帳簿の売上高には入金記録だけを計上します。配達記録の金額は稼働効率分析にのみ使用します。
このアプリは帳簿整理の補助ツールであり、税務上の正確性や申告結果を保証するものではありません。申告前に記録や按分結果を確認してください。

## リポジトリ構成

```text
delivery_app.py          互換性を保つ起動スクリプト
deli_choubo/
  server.py              HTTPサーバー、SQLite、API
  web/                   ブラウザー画面（HTML/CSS/JavaScript）
tests/                   標準ライブラリの unittest
pyproject.toml           Pythonパッケージ情報
.gitignore               DBやローカル生成物の除外設定
.github/workflows/       GitHub Actionsの自動テスト
```

## テスト

```powershell
python -m unittest discover -s tests -v
```