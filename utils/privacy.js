// Slack から受け取ったリクエストから、各機能が使う項目だけを取り出す。
// ここにない項目（投稿者のユーザー ID・ユーザー名・所属チームなど）は受信直後に破棄し、
// 機能のハンドラーやバックグラウンド処理へ渡さない。
// 項目を追加するときは、投稿者を特定できる情報でないことを確認する。

const COMMAND_FIELDS = ["command", "text", "channel_id", "response_url"];

function pick(source, fields) {
  if (!source || typeof source !== "object") return undefined;

  const picked = {};

  for (const field of fields) {
    if (Object.hasOwn(source, field)) picked[field] = source[field];
  }

  return picked;
}

export function pickCommand(form) {
  const picked = new URLSearchParams();

  for (const field of COMMAND_FIELDS) {
    const value = form.get(field);
    if (value !== null) picked.set(field, value);
  }

  return picked;
}

export function pickInteraction(payload) {
  return {
    ...pick(payload, ["type", "trigger_id", "response_url"]),
    actions: Array.isArray(payload.actions)
      ? payload.actions.map((action) => pick(action, ["action_id"]))
      : undefined,
    channel: pick(payload.channel, ["id"]),
    container: pick(payload.container, ["channel_id", "message_ts"]),
    message: pick(payload.message, ["ts", "thread_ts"]),
    view: pick(payload.view, ["callback_id", "private_metadata", "state"]),
  };
}
