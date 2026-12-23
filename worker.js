import { anonFeature } from "./features/anon.js";
import { channelCreatedFeature } from "./features/channel-created.js";
import { pickCommand, pickInteraction } from "./utils/privacy.js";
import { ephemeral, ok } from "./utils/slack.js";
import { verifySlack } from "./utils/verify.js";

const BOT_NAME = "mofmofbot";
const REQUIRED_ENV = ["SLACK_BOT_TOKEN", "SLACK_SIGNING_SECRET"];
const features = [anonFeature, channelCreatedFeature];

function collectHandlers(type) {
  const handlers = new Map();

  for (const feature of features) {
    for (const [id, handler] of feature[type] ?? []) {
      if (handlers.has(id)) {
        throw new Error(`Duplicate Slack handler: ${id}`);
      }

      handlers.set(id, handler);
    }
  }

  return handlers;
}

const commandHandlers = collectHandlers("commands");
const actionHandlers = collectHandlers("actions");
const viewHandlers = collectHandlers("views");
const eventHandlers = collectHandlers("events");

const badRequest = () => new Response("Bad request", { status: 400 });

function parsePayload(json) {
  try {
    const payload = JSON.parse(json);
    return payload && typeof payload === "object" && !Array.isArray(payload)
      ? payload
      : null;
  } catch {
    return null;
  }
}

function handleEvent(payload, env, ctx) {
  if (typeof payload?.type !== "string") return badRequest();

  if (payload.type === "url_verification") {
    return typeof payload.challenge === "string" && payload.challenge
      ? new Response(payload.challenge)
      : badRequest();
  }

  if (payload.type !== "event_callback") return ok();
  if (typeof payload.event?.type !== "string") return badRequest();

  const handler = eventHandlers.get(payload.event.type);
  return handler ? handler(payload, env, ctx) : ok();
}

export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;

    if (
      request.method === "GET" &&
      (path === "/" || path === "/slack")
    ) {
      return new Response(`${BOT_NAME} is ready`);
    }

    if (path !== "/slack") {
      return new Response("Not found", { status: 404 });
    }

    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405 });
    }

    const missing = REQUIRED_ENV.filter((name) => !env[name]);

    if (missing.length > 0) {
      console.warn("Missing variables:", missing.join(", "));
      return new Response("Configuration missing", { status: 503 });
    }

    const rawBody = await request.text();

    if (
      !(await verifySlack(
        request,
        rawBody,
        env.SLACK_SIGNING_SECRET
      ))
    ) {
      return new Response("Unauthorized", { status: 401 });
    }

    const contentType = request.headers.get("Content-Type") ?? "";
    if (contentType.split(";")[0].trim().toLowerCase() === "application/json") {
      return handleEvent(parsePayload(rawBody), env, ctx);
    }

    const form = new URLSearchParams(rawBody);
    const command = form.get("command");

    // 投稿者情報は各機能へ渡す前に破棄する
    if (command) {
      const handler = commandHandlers.get(command);
      return handler
        ? handler(pickCommand(form), env, ctx)
        : ephemeral("未対応のコマンドです。");
    }

    const received = parsePayload(form.get("payload"));
    if (!received) return badRequest();
    const payload = pickInteraction(received);

    if (payload.type === "block_actions") {
      const handler = actionHandlers.get(
        payload.actions?.[0]?.action_id
      );
      return handler ? handler(payload, env, ctx) : ok();
    }

    if (payload.type === "view_submission") {
      const handler = viewHandlers.get(payload.view?.callback_id);
      return handler ? handler(payload, env, ctx) : ok();
    }

    return ok();
  },
};
