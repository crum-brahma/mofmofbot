# mofmofbot

Cloudflare Workers で動作する Slack Bot です。匿名投稿・匿名返信と、公開チャンネルの作成通知に対応しています。

本番 Worker のエンドポイントは次の URL です。

```text
https://mofmofbot.chikuwasan271.workers.dev/slack
```

## 機能

- `/anon メッセージ` を実行したチャンネルへ匿名投稿
- 表示名 `anonymous`、アイコン `:bust_in_silhouette:` での投稿
- 親メッセージへの「匿名で返信する」ボタン追加
- モーダルから同じスレッドへの匿名返信
- 投稿者のユーザー ID・ユーザー名などは受信直後に破棄し、投稿にもエラー通知にも使わない（公開メッセージに含めず、保存もしない）
- 新しい公開チャンネルのリンクを、指定したチャンネルへ `mofmofbot` 名義で通知
- Slack 署名とタイムスタンプによるリクエスト検証
- Slack API の処理を `ctx.waitUntil()` でバックグラウンド実行し、Slack へ速やかに応答

匿名投稿を利用できるチャンネルの制限はありません。`ANON_CHANNEL_ID` は使用しません。

## 構成

```text
mofmofbot/
├── worker.js          # HTTP受付、署名検証の呼び出し、処理の振り分け
├── features/
│   ├── anon.js        # 匿名投稿・匿名返信機能
│   └── channel-created.js  # 公開チャンネルの作成通知
├── utils/
│   ├── error.js       # エラーコードとメッセージの対応、ログ出力
│   ├── privacy.js     # 受信したリクエストから必要な項目だけを取り出し、投稿者情報を破棄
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
- `channels:read`（公開チャンネルの作成通知を使う場合）

スラッシュコマンドとして `/anon` を登録してください。

## 公開チャンネルの作成通知を有効にする

通知先はワークスペース内の1チャンネルです。通知は次の2行で、2行目のチャンネル名から新しいチャンネルを開けます。

```text
【新規作成チャンネル】
#チャンネル名
```

1. 通知先のチャンネル詳細からチャンネル ID をコピーします。通知先が非公開の場合は、先に `mofmofbot` を招待してください。
2. Cloudflare の Workers & Pages → mofmofbot → Settings → [Variables and Secrets](https://developers.cloudflare.com/workers/configuration/environment-variables/) で、テキスト変数 `CHANNEL_CREATED_NOTIFY_ID` にその ID（例 `C0123456789`）を設定します。未設定の場合は通知だけが無効になり、`/anon` は引き続き使えます。
3. この変更のデプロイ後、Slack アプリの Event Subscriptions で Enable Events をオンにし、Request URL に冒頭の `/slack` の URL を指定します。Worker は署名を検証し、Slack の [URL 確認](https://docs.slack.dev/reference/events/url_verification/)に応答します。
4. Subscribe to bot events に [`channel_created`](https://docs.slack.dev/reference/events/channel_created/) を追加して保存し、Bot Token Scopes に `channels:read` があることを確認します。権限を追加した場合はアプリをワークスペースに再インストールします。

Slack からイベントを受け取ると、Worker はすぐに応答し、通知をバックグラウンドで送信します。同じ Worker インスタンスでは直近128件のイベント ID を使って再送による重複を抑えます。別のインスタンスに届いた再送では通知が重複することがあります。送信に失敗した場合、Bot 自身は自動再試行しません。

## エラーの確認

バックグラウンド処理で失敗すると、Worker のログ（`npx wrangler tail` や Cloudflare ダッシュボード）に、エラーコードと対応するメッセージが出力されます。

```text
Bot operation failed [not_in_channel] mofmofbot がチャンネルに参加していません。チャンネルに mofmofbot を招待してください。 (method=chat.postMessage)
```

`/anon` などを実行した本人には、同じメッセージとエラーコードが本人だけに見えるメッセージで通知されます。通知には Slack がリクエストごとに発行する `response_url` を使い、ユーザー ID は使いません。モーダルからの返信では、返信ボタンを押したときの `response_url` を使うため、ボタンを押してから30分以上たって送信した場合は通知が届かず、ログだけが残ります。ログと通知には、投稿内容、ユーザー ID、トークンを含めません。エラーコードとメッセージの対応は `utils/error.js` で管理しています。

Slack から10秒以内に応答がない場合は、エラーコード `timeout` として記録・通知します。Slack 側では処理が完了していることもあるため、通知を受けたら投稿されているか確認してから再実行してください。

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
- 投稿者のユーザー ID・ユーザー名が受信直後に破棄され、Slack への送信内容やログに含まれないこと
- 匿名表示名、アイコン、返信ボタン
- モーダルの表示とスレッドへの匿名返信
- Events API の URL 確認、指定先への作成通知、非公開チャンネルの除外、再送時の重複抑制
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
