export const ok = () => new Response(null, { status: 200 });

export const ephemeral = (text) =>
  Response.json({ response_type: "ephemeral", text });

export const isConversationId = (id) =>
  typeof id === "string" && /^[CGD][A-Z0-9]+$/.test(id);

export const escapeSlackText = (text) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

export async function slackApi(env, method, args) {
  const response = await fetch(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.SLACK_BOT_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
  });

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

export const postMessage = (env, args) =>
  slackApi(env, "chat.postMessage", args);

export async function notifyFailure(
  env,
  channel,
  userId,
  responseUrl
) {
  const message =
    "処理に失敗しました。Botの権限やチャンネルへの招待を確認してください。";

  if (responseUrl) {
    try {
      const url = new URL(responseUrl);

      if (
        url.protocol === "https:" &&
        (url.hostname === "hooks.slack.com" ||
          url.hostname === "hooks.slack-gov.com")
      ) {
        const response = await fetch(url.toString(), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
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
      // response_urlが利用できない場合は非公開メッセージで通知する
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
      // エラー通知自体を送信できない場合は処理を終了する
    }
  }
}

export function runTask(ctx, env, context, task) {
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
