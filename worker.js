

const BOT_NAME = "mofmofbot";
const MAX_LENGTH = 3000;
const ANON_NAME = "anonymous";
const ANON_ICON = ":bust_in_silhouette:";
const REPLY_ACTION = "anonymous_reply";
const REPLY_CALLBACK = "anonymous_reply_submit";

const plain = (text) => ({ type: "plain_text", text });
const ok = () => new Response(null, { status: 200 });
const ephemeral = (text) =>
  Response.json({ response_type: "ephemeral", text });

const isConversationId = (id) =>
  typeof id === "string" && /^[CGD][A-Z0-9]+$/.test(id);

const isThreadTs = (ts) =>
  typeof ts === "string" && /^\d+\.\d+$/.test(ts);

const normalizeText = (value) =>
  typeof value === "string" ? value.trim() : "";

const validText = (text) =>
  text.length > 0 && text.length <= MAX_LENGTH;

const escapeSlackText = (text) =>
  text.replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");

// ========================================================
// 共通処理：Slack署名認証
// ========================================================

async function verifySlack(request, rawBody, signingSecret) {
  const timestamp = request.headers.get("X-Slack-Request-Timestamp");
  const signature = request.headers.get("X-Slack-Signature");

  if (
    !timestamp ||
    !/^\d+$/.test(timestamp) ||
    Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 ||
    !signature ||
    !/^v0=[0-9a-f]{64}$/.test(signature)
  ) {
    return false;
  }

  const encoder = new TextEncoder();

  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(signingSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"]
  );

  const signatureBytes = Uint8Array.from(
    signature.slice(3).match(/../g),
    (hex) => parseInt(hex, 16)
  );

  return crypto.subtle.verify(
    "HMAC",
    key,
    signatureBytes,
    encoder.encode(`v0:${timestamp}:${rawBody}`)
  );
}

// ========================================================
// 共通処理：Slack API
// ========================================================

async function slackApi(env, method, args) {
  const response = await fetch(
    `https://slack.com/api/${method}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.SLACK_BOT_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(args),
    }
  );

  let result;

  try {
    result = await response.json();
  } catch {
    console.warn("Slack API error:", method, "invalid_response");
    throw new Error("Slack API error");
  }

  if (!response.ok || !result?.ok) {
    const code =
      typeof result?.error === "string" &&
      /^[a-z_]{1,80}$/.test(result.error)
        ? result.error
        : "api_error";

    console.warn("Slack API error:", method, code);
    throw new Error("Slack API error");
  }

  return result;
}

// ========================================================
// 共通処理：エラー通知
// ========================================================

async function notifyFailure(env, channel, userId, responseUrl) {
  const message =
    "処理に失敗しました。Botの権限やチャンネルへの招待を確認してください。";

  if (responseUrl) {
    try {
      const url = new URL(responseUrl);

      if (
        url.protocol === "https:" &&
        (
          url.hostname === "hooks.slack.com" ||
          url.hostname === "hooks.slack-gov.com"
        )
      ) {
        const response = await fetch(url.toString(), {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            response_type: "ephemeral",
            replace_original: false,
            text: message,
          }),
        });

        if (response.ok) return;
      }
    } catch {
      // response_urlが利用できない場合は
      // 非公開メッセージで通知する
    }
  }

  if (isConversationId(channel) && userId) {
    try {
      await slackApi(env, "chat.postEphemeral", {
        channel,
        user: userId,
        text: message,
      });
    } catch {
      // エラー通知を送信できなかった場合
    }
  }
}

// ========================================================
// 共通処理：バックグラウンド実行
// ========================================================

function runTask(ctx, env, context, task) {
  ctx.waitUntil(
    (async () => {
      try {
        await task();
      } catch {
        console.warn("Bot operation failed");

        await notifyFailure(
          env,
          context.channel,
          context.userId,
          context.responseUrl
        );
      }
    })()
  );
}

// ========================================================
// 匿名投稿機能：メッセージ送信
// ========================================================

async function postAnonymous(
  env,
  channel,
  text,
  threadTs = null
) {
  const blocks = [
    {
      type: "section",
      text: plain(text)
    }
  ];

  // 親メッセージにのみ匿名返信ボタンを追加
  if (!threadTs) {
    blocks.push({
      type: "actions",
      elements: [
        {
          type: "button",
          text: plain("匿名で返信する"),
          action_id: REPLY_ACTION,
        },
      ],
    });
  }

  return slackApi(env, "chat.postMessage", {
    channel,
    username: ANON_NAME,
    icon_emoji: ANON_ICON,
    text: escapeSlackText(text),
    blocks,
    mrkdwn: false,
    unfurl_links: false,
    unfurl_media: false,

    ...(threadTs
      ? {
          thread_ts: threadTs,
          reply_broadcast: false
        }
      : {}),
  });
}

// ========================================================
// 匿名投稿機能：/anon コマンド
// ========================================================

function handleAnonCommand(form, env, ctx) {
  const channel = form.get("channel_id");
  const text = normalizeText(form.get("text"));

  if (!isConversationId(channel)) {
    return ephemeral("投稿先を取得できませんでした。");
  }

  if (!validText(text)) {
    return ephemeral(
      `使い方：/anon メッセージ（1〜${MAX_LENGTH}文字）`
    );
  }

  runTask(
    ctx,
    env,
    {
      channel,
      userId: form.get("user_id"),
      responseUrl: form.get("response_url"),
    },
    () => postAnonymous(env, channel, text)
  );

  return ok();
}

// ========================================================
// 匿名返信機能：入力フォームを開く
// ========================================================

function handleAnonReplyAction(payload, env, ctx) {
  const channel =
    payload.channel?.id ||
    payload.container?.channel_id;

  const threadTs =
    payload.message?.thread_ts ||
    payload.message?.ts ||
    payload.container?.message_ts;

  if (
    !isConversationId(channel) ||
    !isThreadTs(threadTs) ||
    !payload.trigger_id
  ) {
    return ok();
  }

  runTask(
    ctx,
    env,
    {
      channel,
      userId: payload.user?.id,
      responseUrl: payload.response_url,
    },
    () =>
      slackApi(env, "views.open", {
        trigger_id: payload.trigger_id,

        view: {
          type: "modal",
          callback_id: REPLY_CALLBACK,

          private_metadata: JSON.stringify({
            channel,
            threadTs
          }),

          title: plain("匿名で返信する"),
          submit: plain("送信"),
          close: plain("キャンセル"),

          blocks: [
            {
              type: "input",
              block_id: "reply_block",
              label: plain("返信内容"),

              element: {
                type: "plain_text_input",
                action_id: "reply_text",
                multiline: true,
                max_length: MAX_LENGTH,
              },
            },
          ],
        },
      })
  );

  return ok();
}

// ========================================================
// 匿名返信機能：フォームからスレッド返信
// ========================================================

function handleAnonReplySubmission(payload, env, ctx) {
  let metadata;

  try {
    metadata = JSON.parse(
      payload.view?.private_metadata || "null"
    );
  } catch {
    metadata = null;
  }

  const text = normalizeText(
    payload.view?.state?.values?.reply_block
      ?.reply_text?.value
  );

  if (
    !metadata ||
    !isConversationId(metadata.channel) ||
    !isThreadTs(metadata.threadTs)
  ) {
    return Response.json({
      response_action: "errors",
      errors: {
        reply_block:
          "返信先が無効です。フォームを開き直してください。"
      },
    });
  }

  if (!validText(text)) {
    return Response.json({
      response_action: "errors",
      errors: {
        reply_block:
          `1〜${MAX_LENGTH}文字で入力してください。`
      },
    });
  }

  runTask(
    ctx,
    env,
    {
      channel: metadata.channel,
      userId: payload.user?.id
    },
    () =>
      postAnonymous(
        env,
        metadata.channel,
        text,
        metadata.threadTs
      )
  );

  return ok();
}

// ========================================================
// 機能登録
// 今後コマンドや機能を追加する場合はここに登録する
// ========================================================

const commandHandlers = new Map([
  ["/anon", handleAnonCommand],
]);

const actionHandlers = new Map([
  [REPLY_ACTION, handleAnonReplyAction],
]);

const viewHandlers = new Map([
  [REPLY_CALLBACK, handleAnonReplySubmission],
]);

// ========================================================
// mofmofbot 本体
// ========================================================

export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;

    // ブラウザからの動作確認
    if (
      request.method === "GET" &&
      (path === "/" || path === "/slack")
    ) {
      return new Response(`${BOT_NAME} is ready`);
    }

    // Slack用エンドポイント
    if (path !== "/slack") {
      return new Response("Not found", {
        status: 404
      });
    }

    if (request.method !== "POST") {
      return new Response("Method not allowed", {
        status: 405
      });
    }

 
const missing = [
  "SLACK_BOT_TOKEN",
  "SLACK_SIGNING_SECRET"
].filter(name => !env[name]);

if (missing.length > 0) {
  console.warn("Missing variables:", missing.join(", "));

  return new Response("Configuration missing", {
    status: 503
  });
}


    const rawBody = await request.text();

    // Slackからの署名を検証
    if (
      !await verifySlack(
        request,
        rawBody,
        env.SLACK_SIGNING_SECRET
      )
    ) {
      return new Response("Unauthorized", {
        status: 401
      });
    }

    const form = new URLSearchParams(rawBody);

    // スラッシュコマンドの振り分け
    const command = form.get("command");

    if (command) {
      const handler = commandHandlers.get(command);

      return handler
        ? handler(form, env, ctx)
        : ephemeral("未対応のコマンドです。");
    }

    // ボタン操作・フォーム送信の解析
    let payload;

    try {
      payload = JSON.parse(
        form.get("payload") || "null"
      );
    } catch {
      return new Response("Bad request", {
        status: 400
      });
    }

    if (!payload || typeof payload !== "object") {
      return new Response("Bad request", {
        status: 400
      });
    }

    // ボタン操作の振り分け
    if (payload.type === "block_actions") {
      const handler = actionHandlers.get(
        payload.actions?.[0]?.action_id
      );

      return handler
        ? handler(payload, env, ctx)
        : ok();
    }

    // フォーム送信の振り分け
    if (payload.type === "view_submission") {
      const handler = viewHandlers.get(
        payload.view?.callback_id
      );

      return handler
        ? handler(payload, env, ctx)
        : ok();
    }

    return ok();
  },
};
