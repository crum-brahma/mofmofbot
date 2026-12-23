import { BotError, formatErrorNotice, logError } from "./error.js";

const RESPONSE_URL_HOSTS = new Set(["hooks.slack.com", "hooks.slack-gov.com"]);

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

// 失敗時は BotError を投げる。ログは例外を受け取った側が logError() で1回だけ出力する。
export async function slackApi(env, method, args) {
  let response;

  try {
    response = await fetch(`https://slack.com/api/${method}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.SLACK_BOT_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(args),
    });
  } catch {
    throw new BotError("network_error", { method });
  }

  const status = response.ok ? undefined : response.status;
  let result;

  try {
    result = await response.json();
  } catch {
    throw new BotError(response.ok ? "invalid_response" : "http_error", {
      method,
      status,
    });
  }

  if (!response.ok || !result?.ok) {
    throw new BotError(
      result?.error ?? (response.ok ? "api_error" : "http_error"),
      { method, status }
    );
  }

  return result;
}

export const postMessage = (env, args) =>
  slackApi(env, "chat.postMessage", args);

function parseResponseUrl(responseUrl) {
  try {
    const url = new URL(responseUrl);
    return url.protocol === "https:" && RESPONSE_URL_HOSTS.has(url.hostname)
      ? url
      : null;
  } catch {
    return null;
  }
}

async function sendToResponseUrl(responseUrl, text) {
  const url = parseResponseUrl(responseUrl);
  if (!url) throw new BotError("invalid_response_url");

  let response;

  try {
    response = await fetch(url.toString(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        response_type: "ephemeral",
        replace_original: false,
        text,
      }),
    });
  } catch {
    throw new BotError("network_error");
  }

  if (!response.ok) {
    throw new BotError("response_url_failed", { status: response.status });
  }
}

export async function notifyFailure(
  env,
  channel,
  userId,
  responseUrl,
  error
) {
  const text = formatErrorNotice(error);

  if (responseUrl) {
    try {
      await sendToResponseUrl(responseUrl, text);
      return;
    } catch (notifyError) {
      // response_url が利用できない場合は非公開メッセージで通知する
      logError("Failure notice via response_url failed", notifyError);
    }
  }

  if (isConversationId(channel) && userId) {
    try {
      await slackApi(env, "chat.postEphemeral", {
        channel,
        user: userId,
        text,
      });
    } catch (notifyError) {
      logError("Failure notice failed", notifyError);
    }
  }
}

export function runTask(ctx, env, context, task) {
  ctx.waitUntil(
    (async () => {
      try {
        await task();
      } catch (error) {
        const botError = logError("Bot operation failed", error);
        await notifyFailure(
          env,
          context.channel,
          context.userId,
          context.responseUrl,
          botError
        );
      }
    })()
  );
}
