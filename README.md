# mofmofbot

Cloudflare Workers で動作する多機能 Slack Bot です。現在は、チャンネルへの匿名投稿と、投稿に付けたボタンからスレッドへ匿名返信する機能を提供しています。

本番 Worker のエンドポイントは次の URL です。

```text
https://mofmofbot.chikuwasan271.workers.dev/slack
```

## 機能

- `/anon メッセージ` を実行したチャンネルへ匿名投稿
- 表示名 `anonymous`、アイコン `:bust_in_silhouette:` での投稿
- 親メッセージへの「匿名で返信する」ボタン追加
- モーダルから同じスレッドへの匿名返信
- 投稿者情報を公開メッセージへ含めず、永続保存もしない
- Slack 署名とタイムスタンプによるリクエスト検証
- Slack API の処理を `ctx.waitUntil()` でバックグラウンド実行し、Slack へ速やかに応答

匿名投稿を利用できるチャンネルの制限はありません。`ANON_CHANNEL_ID` は使用しません。

## 構成

```text
mofmofbot/
├── worker.js          # HTTP受付、署名検証の呼び出し、処理の振り分け
├── features/
│   └── anon.js        # 匿名投稿・匿名返信機能
├── utils/
│   ├── slack.js       # Slack API、エラー通知、バックグラウンド処理
│   └── verify.js      # Slack署名とタイムスタンプの検証
├── test/              # モックを使った自動テスト
├── wrangler.jsonc     # Cloudflare Workers設定
├── package.json
├── AGENTS.md          # 今後の開発ルール
└── README.md
```

`worker.js` はエントリーポイントとルーティングに限定し、機能固有の処理は `features/`、複数機能で共有する処理は `utils/` に配置します。

## 必要な環境

- Node.js 20 以上
- npm
- Cloudflare アカウントと Wrangler の認証
- Slack アプリ `mofmofbot`

依存関係をインストールします。

```sh
npm install
```

## Cloudflare Workers の設定

Worker 名と実行ファイルは `wrangler.jsonc` で次のように設定されています。

- Worker 名: `mofmofbot`
- 実行ファイル: `worker.js`
- Workers.dev: 有効

次の値をランタイム Secret として設定します。

- `SLACK_BOT_TOKEN`
- `SLACK_SIGNING_SECRET`

例:

```sh
npx wrangler secret put SLACK_BOT_TOKEN
npx wrangler secret put SLACK_SIGNING_SECRET
```

ローカル開発で `.dev.vars` や `.env` を使う場合、それらを Git に追加しないでください。Secret の値をコード、README、ログ、テストデータへ記録することも禁止です。

## Slack アプリの設定

- Socket Mode: 無効
- Slash Commands の Request URL: 上記の `/slack` エンドポイント
- Interactivity の Request URL: 上記の `/slack` エンドポイント

Bot Token Scopes:

- `chat:write`
- `chat:write.public`
- `chat:write.customize`
- `commands`

スラッシュコマンドとして `/anon` を登録してください。

## ローカル開発とテスト

開発サーバーを直接起動する場合は、Wrangler を使用します。

```sh
npx wrangler dev
```

自動テストは Node.js 標準のテストランナーを使用し、外部 Slack API へ実際のリクエストを送りません。

```sh
npm test
```

テストでは、少なくとも次の動作を確認します。

- `/anon` による投稿と複数チャンネルの指定
- 匿名表示名、アイコン、返信ボタン
- モーダルの表示とスレッドへの匿名返信
- 正しい Slack 署名の受理と、不正署名・古いタイムスタンプの拒否
- 必須環境変数不足時の `503` 応答
- Slack API エラー時の安全な通知処理

## デプロイ

`main` ブランチは GitHub と Cloudflare Workers に連携されており、プッシュすると本番環境へ自動デプロイされます。

**`main` へのプッシュや `wrangler deploy` は、本番反映の明示的な確認を得てから実行してください。**

手動デプロイが必要な場合のコマンドは次のとおりです。

```sh
npm run deploy
```

既存の Worker URL、GitHub 連携、ランタイム Secrets は維持してください。
