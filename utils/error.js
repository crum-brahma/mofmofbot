// Bot 内部と Slack API のエラーコードを、ログとエラー通知のメッセージに対応付ける。
// 出力するのは、ここで定義した固定メッセージと、形式を制限したエラーコードだけにする。
// 投稿内容、ユーザー ID、トークン、Slack の応答本文は含めない。

const ERROR_CODE_PATTERN = /^[a-z0-9_]{1,80}$/;
const SLACK_METHOD_PATTERN = /^[a-zA-Z]+(\.[a-zA-Z]+)+$/;
const ERROR_TYPE_PATTERN = /^[A-Za-z]{1,40}$/;

const RETRY_LATER = "時間をおいて再度お試しください。";
const PRESS_AGAIN = "もう一度ボタンを押してください。";
const INVITE_BOT = "チャンネルに mofmofbot を招待してください。";
const CHECK_TOKEN = "SLACK_BOT_TOKEN を確認してください。";
const REINSTALL_APP = "Slack アプリを再インストールしてください。";

const ERROR_MESSAGES = new Map([
  // Bot 内部のエラー
  ["unknown_error", `予期しないエラーが発生しました。${RETRY_LATER}`],
  [
    "api_error",
    "Slack API がエラーを返しました。Bot の権限やチャンネルへの招待を確認してください。",
  ],
  ["network_error", `Slack に接続できませんでした。${RETRY_LATER}`],
  [
    "timeout",
    "Slack から時間内に応答がありませんでした。処理が完了しているか確認してから、必要に応じて再度お試しください。",
  ],
  ["http_error", `Slack API が HTTP エラーを返しました。${RETRY_LATER}`],
  ["invalid_response", "Slack API から想定外の応答を受け取りました。"],
  [
    "invalid_response_url",
    "response_url が Slack の URL ではないため、通知に使用しませんでした。",
  ],
  ["response_url_failed", "response_url へのエラー通知の送信に失敗しました。"],

  // 認証・権限
  ["not_authed", `Bot トークンが送信されていません。${CHECK_TOKEN}`],
  ["invalid_auth", `Bot トークンが無効です。${CHECK_TOKEN}`],
  ["account_inactive", `Bot トークンが無効化されています。${REINSTALL_APP}`],
  ["token_revoked", `Bot トークンが取り消されています。${REINSTALL_APP}`],
  ["token_expired", `Bot トークンの有効期限が切れています。${CHECK_TOKEN}`],
  [
    "not_allowed_token_type",
    `この操作に使えない種類のトークンです。${CHECK_TOKEN}`,
  ],
  [
    "missing_scope",
    "Bot に必要な権限（スコープ）がありません。Slack アプリの Bot Token Scopes を確認してください。",
  ],
  ["no_permission", "Bot にこの操作を行う権限がありません。"],
  ["access_denied", "Slack へのアクセスが拒否されました。"],
  [
    "team_access_not_granted",
    "Bot がこのワークスペースへのアクセスを許可されていません。",
  ],

  // チャンネル・投稿
  [
    "channel_not_found",
    `投稿先のチャンネルが見つかりません。非公開チャンネルの場合は${INVITE_BOT}`,
  ],
  ["not_in_channel", `mofmofbot がチャンネルに参加していません。${INVITE_BOT}`],
  ["is_archived", "アーカイブされたチャンネルには投稿できません。"],
  [
    "restricted_action",
    "ワークスペースの設定により、Bot はこのチャンネルへ投稿できません。",
  ],
  [
    "restricted_action_read_only_channel",
    "読み取り専用のチャンネルには投稿できません。",
  ],
  [
    "restricted_action_thread_only_channel",
    "このチャンネルではスレッドへの返信しか投稿できません。",
  ],
  [
    "restricted_action_non_threadable_channel",
    "このチャンネルではスレッドに返信できません。",
  ],
  [
    "restricted_action_thread_locked",
    "スレッドがロックされているため返信できません。",
  ],
  ["cannot_reply_to_message", "このメッセージにはスレッドで返信できません。"],
  ["msg_too_long", "メッセージが長すぎます。"],
  ["no_text", "メッセージの本文が空です。"],
  ["invalid_blocks", "メッセージのブロック形式が不正です。"],
  ["invalid_arguments", "Slack API へ送信したパラメーターが不正です。"],
  ["rate_limited", `メッセージの送信回数が上限に達しました。${RETRY_LATER}`],
  ["ratelimited", `Slack API の呼び出し回数が上限に達しました。${RETRY_LATER}`],

  // モーダル
  ["expired_trigger_id", `フォームを開く期限が切れました。${PRESS_AGAIN}`],
  [
    "exchanged_trigger_id",
    `このボタン操作ではすでにフォームが開かれています。${PRESS_AGAIN}`,
  ],
  ["invalid_trigger_id", `フォームを開けませんでした。${PRESS_AGAIN}`],

  // Slack 側の障害
  ["internal_error", `Slack 側でエラーが発生しました。${RETRY_LATER}`],
  ["fatal_error", `Slack 側でエラーが発生しました。${RETRY_LATER}`],
  ["service_unavailable", `Slack が一時的に利用できません。${RETRY_LATER}`],
  ["request_timeout", `Slack API の応答がタイムアウトしました。${RETRY_LATER}`],
]);

const matches = (pattern, value) =>
  typeof value === "string" && pattern.test(value);

// Slack API のメソッドを指定したエラーは、未登録のコードを api_error として扱う。
export class BotError extends Error {
  constructor(code, { method, status, errorType } = {}) {
    const slackMethod = matches(SLACK_METHOD_PATTERN, method)
      ? method
      : undefined;
    const fallback = slackMethod ? "api_error" : "unknown_error";
    const safeCode = matches(ERROR_CODE_PATTERN, code) ? code : fallback;

    super(ERROR_MESSAGES.get(safeCode) ?? ERROR_MESSAGES.get(fallback));
    this.name = "BotError";
    this.code = safeCode;
    this.method = slackMethod;
    this.status = Number.isInteger(status) ? status : undefined;
    this.errorType = matches(ERROR_TYPE_PATTERN, errorType)
      ? errorType
      : undefined;
  }
}

// 想定外の例外はメッセージを捨て、TypeError などの種類だけを残す。
export function toBotError(error) {
  return error instanceof BotError
    ? error
    : new BotError("unknown_error", { errorType: error?.name });
}

export function logError(label, error) {
  const botError = toBotError(error);
  const details = [
    botError.method && `method=${botError.method}`,
    botError.status && `status=${botError.status}`,
    botError.errorType && `error=${botError.errorType}`,
  ].filter(Boolean);

  console.warn(
    `${label} [${botError.code}] ${botError.message}` +
      (details.length > 0 ? ` (${details.join(", ")})` : "")
  );

  return botError;
}

export function formatErrorNotice(error) {
  const botError = toBotError(error);
  return `処理に失敗しました。${botError.message}（エラーコード: ${botError.code}）`;
}
