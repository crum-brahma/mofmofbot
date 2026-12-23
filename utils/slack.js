import { BotError, formatErrorNotice, logError } from "./error.js";

const RESPONSE_URL_HOSTS = new Set(["hooks.slack.com", "hooks.slack-gov.com"]);

// Cloudflare は応答後のバックグラウンド処理を約30秒で打ち切り、その場合はログも通知も残らない。
// 打ち切られる前に失敗を記録・通知できるよう、1回の通信を10秒で区切る（本処理と通知で最大20秒）。
const FETCH_TIMEOUT_MS = 10_000;

const isTimeout = (error) => error?.name === "TimeoutError";

async function fetchWithTimeout(url, init, method) {
  try {
    return await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (error) {
    throw new BotError(isTimeout(error) ? "timeout" : "network_error", {
      method,
    });
  }
}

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
  const response = await fetchWithTimeout(
    `https://slack.com/api/${method}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.SLACK_BOT_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(args),
    },
    method
  );

  const status = response.ok ? undefined : response.status;
  let result;

  try {
    result = await response.json();
  } catch (error) {
    // 本文の受信中に時間切れになった場合も timeout として扱う
    const code = isTimeout(error)
      ? "timeout"
      : response.ok
        ? "invalid_response"
        : "http_error";
    throw new BotError(code, { method, status });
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

  const response = await fetchWithTimeout(url.toString(), {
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

  if (!response.ok) {
    throw new BotError("response_url_failed", { status: response.status });
  }
}

// 投稿者のユーザー ID を使わないよう、エラー通知は Slack が発行した response_url だけに送る。
export async function notifyFailure(responseUrl, error) {
  if (!responseUrl) return;

  try {
    await sendToResponseUrl(responseUrl, formatErrorNotice(error));
  } catch (notifyError) {
    logError("Failure notice failed", notifyError);
  }
}

export function runTask(ctx, task, { responseUrl } = {}) {
  ctx.waitUntil(
    (async () => {
      try {
        await task();
      } catch (error) {
        const botError = logError("Bot operation failed", error);
        await notifyFailure(responseUrl, botError);
      }
    })()
  );
}
