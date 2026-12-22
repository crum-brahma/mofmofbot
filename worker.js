import { anonFeature } from "./features/anon.js";
import { ephemeral, ok } from "./utils/slack.js";
import { verifySlack } from "./utils/verify.js";

const BOT_NAME = "mofmofbot";
const REQUIRED_ENV = ["SLACK_BOT_TOKEN", "SLACK_SIGNING_SECRET"];
const features = [anonFeature];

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

    const form = new URLSearchParams(rawBody);
    const command = form.get("command");

    if (command) {
      const handler = commandHandlers.get(command);
      return handler
        ? handler(form, env, ctx)
        : ephemeral("未対応のコマンドです。");
    }

    let payload;

    try {
      payload = JSON.parse(form.get("payload") || "null");
    } catch {
      return new Response("Bad request", { status: 400 });
    }

    if (!payload || typeof payload !== "object") {
      return new Response("Bad request", { status: 400 });
    }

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
