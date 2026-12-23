import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { afterEach, test } from "node:test";

import worker from "../worker.js";

const SIGNING_SECRET = "test-signing-secret";
const BOT_TOKEN = "test-bot-token";
const ENV = {
  SLACK_BOT_TOKEN: BOT_TOKEN,
  SLACK_SIGNING_SECRET: SIGNING_SECRET,
};
const NOTIFY_ENV = { ...ENV, CHANNEL_CREATED_NOTIFY_ID: "CNOTIFY" };

const originalFetch = globalThis.fetch;
const originalWarn = console.warn;
const originalTimeout = AbortSignal.timeout;

afterEach(() => {
  globalThis.fetch = originalFetch;
  console.warn = originalWarn;
  AbortSignal.timeout = originalTimeout;
});

function createContext() {
  const tasks = [];

  return {
    tasks,
    waitUntil(task) {
      tasks.push(Promise.resolve(task));
    },
    async drain() {
      await Promise.all(tasks);
    },
  };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function installFetch(responder = () => jsonResponse({ ok: true })) {
  const calls = [];

  globalThis.fetch = async (url, init = {}) => {
    const call = { url: String(url), init };
    calls.push(call);
    return responder(call, calls.length - 1);
  };

  return calls;
}

function signatureFor(body, timestamp, secret = SIGNING_SECRET) {
  return `v0=${createHmac("sha256", secret)
    .update(`v0:${timestamp}:${body}`)
    .digest("hex")}`;
}

function slackRequest(body, options = {}) {
  const timestamp = Object.hasOwn(options, "timestamp")
    ? options.timestamp
    : Math.floor(Date.now() / 1000);
  const signature = Object.hasOwn(options, "signature")
    ? options.signature
    : signatureFor(
        body,
        timestamp,
        options.secret ?? SIGNING_SECRET,
      );
  const headers = {
    "Content-Type": options.contentType ?? "application/x-www-form-urlencoded",
  };

  if (timestamp !== null) {
    headers["X-Slack-Request-Timestamp"] = String(timestamp);
  }

  if (signature !== null) {
    headers["X-Slack-Signature"] = signature;
  }

  return new Request("https://mofmofbot.example/slack", {
    method: "POST",
    headers,
    body,
  });
}

function commandBody(overrides = {}) {
  return new URLSearchParams({
    command: "/anon",
    channel_id: "C123ABC",
    user_id: "U_PRIVATE_AUTHOR",
    user_name: "private-author",
    text: "hello",
    ...overrides,
  }).toString();
}

function interactionBody(payload) {
  return new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
}

function requestBody(call) {
  return JSON.parse(call.init.body);
}

test("/anon posts anonymously to the invoking channel even with notifications enabled", async () => {
  for (const [channel, env] of [["C123ABC", ENV], ["G456DEF", NOTIFY_ENV]]) {
    const calls = installFetch();
    const ctx = createContext();
    const text = "hello <team> & everyone";
    const body = commandBody({ channel_id: channel, text });

    const response = await worker.fetch(slackRequest(body), env, ctx);
    assert.equal(response.status, 200);
    assert.equal(ctx.tasks.length, 1);
    await ctx.drain();

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://slack.com/api/chat.postMessage");
    assert.equal(calls[0].init.headers.Authorization, `Bearer ${BOT_TOKEN}`);

    const post = requestBody(calls[0]);
    assert.equal(post.channel, channel);
    assert.equal(post.username, "anonymous");
    assert.equal(post.icon_emoji, ":bust_in_silhouette:");
    assert.equal(post.text, "hello &lt;team&gt; &amp; everyone");
    assert.deepEqual(post.blocks[0], {
      type: "section",
      text: { type: "plain_text", text },
    });
    assert.equal(post.blocks[1].type, "actions");
    assert.equal(post.blocks[1].elements[0].action_id, "anonymous_reply");
    assert.equal(post.blocks[1].elements[0].text.text, "匿名で返信する");
    assert.equal(JSON.stringify(post).includes("U_PRIVATE_AUTHOR"), false);
    assert.equal(JSON.stringify(post).includes("private-author"), false);
  }
});

test("/anon rejects invalid channels and invalid message lengths without posting", async () => {
  const cases = [
    { channel_id: "invalid", text: "hello" },
    { channel_id: "C123ABC", text: "   " },
    { channel_id: "C123ABC", text: "a".repeat(3001) },
  ];

  for (const values of cases) {
    const calls = installFetch();
    const ctx = createContext();
    const body = commandBody(values);
    const response = await worker.fetch(slackRequest(body), ENV, ctx);

    assert.equal(response.status, 200);
    assert.equal((await response.json()).response_type, "ephemeral");
    assert.equal(ctx.tasks.length, 0);
    assert.equal(calls.length, 0);
  }
});

test("reply button opens the anonymous reply modal", async () => {
  const calls = installFetch();
  const ctx = createContext();
  const payload = {
    type: "block_actions",
    trigger_id: "trigger.123",
    channel: { id: "C123ABC" },
    message: { ts: "1734865200.123456" },
    user: { id: "U_PRIVATE_AUTHOR", username: "private-author" },
    response_url: "https://hooks.slack.com/actions/button-response",
    actions: [{ action_id: "anonymous_reply" }],
  };
  const body = interactionBody(payload);

  const response = await worker.fetch(slackRequest(body), ENV, ctx);
  assert.equal(response.status, 200);
  await ctx.drain();

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://slack.com/api/views.open");

  const args = requestBody(calls[0]);
  assert.equal(args.trigger_id, payload.trigger_id);
  assert.equal(args.view.callback_id, "anonymous_reply_submit");
  assert.equal(args.view.title.text, "匿名で返信する");
  assert.deepEqual(JSON.parse(args.view.private_metadata), {
    channel: "C123ABC",
    threadTs: "1734865200.123456",
    responseUrl: payload.response_url,
  });
  assert.equal(args.view.blocks[0].element.max_length, 3000);
  assert.doesNotMatch(calls[0].init.body, /U_PRIVATE_AUTHOR|private-author/);
});

test("modal submission posts an anonymous thread reply without another reply button", async () => {
  const calls = installFetch();
  const ctx = createContext();
  const payload = {
    type: "view_submission",
    user: { id: "U_PRIVATE_AUTHOR" },
    view: {
      callback_id: "anonymous_reply_submit",
      private_metadata: JSON.stringify({
        channel: "G456DEF",
        threadTs: "1734865200.123456",
      }),
      state: {
        values: {
          reply_block: {
            reply_text: { value: "thread reply" },
          },
        },
      },
    },
  };
  const body = interactionBody(payload);

  const response = await worker.fetch(slackRequest(body), ENV, ctx);
  assert.equal(response.status, 200);
  await ctx.drain();

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://slack.com/api/chat.postMessage");

  const post = requestBody(calls[0]);
  assert.equal(post.channel, "G456DEF");
  assert.equal(post.username, "anonymous");
  assert.equal(post.icon_emoji, ":bust_in_silhouette:");
  assert.equal(post.thread_ts, "1734865200.123456");
  assert.equal(post.reply_broadcast, false);
  assert.equal(post.blocks.length, 1);
  assert.equal(JSON.stringify(post).includes("anonymous_reply"), false);
  assert.equal(JSON.stringify(post).includes("U_PRIVATE_AUTHOR"), false);
});

test("failed modal replies are reported through the button's response_url, not the user ID", async () => {
  console.warn = () => {};
  const calls = installFetch((_call, index) =>
    index === 0
      ? jsonResponse({ ok: false, error: "not_in_channel" })
      : new Response(null, { status: 200 }),
  );
  const ctx = createContext();
  const payload = {
    type: "view_submission",
    user: { id: "U_PRIVATE_AUTHOR", username: "private-author" },
    view: {
      callback_id: "anonymous_reply_submit",
      private_metadata: JSON.stringify({
        channel: "C123ABC",
        threadTs: "1734865200.123456",
        responseUrl: "https://hooks.slack.com/actions/button-response",
      }),
      state: {
        values: { reply_block: { reply_text: { value: "thread reply" } } },
      },
    },
  };

  const response = await worker.fetch(
    slackRequest(interactionBody(payload)),
    ENV,
    ctx,
  );
  assert.equal(response.status, 200);
  await ctx.drain();

  assert.deepEqual(
    calls.map((call) => call.url),
    [
      "https://slack.com/api/chat.postMessage",
      "https://hooks.slack.com/actions/button-response",
    ],
  );
  assert.match(requestBody(calls[1]).text, /エラーコード: not_in_channel/);
  for (const call of calls) {
    assert.doesNotMatch(call.init.body, /U_PRIVATE_AUTHOR|private-author/);
  }
});

test("modal submission rejects invalid metadata and message text", async () => {
  const cases = [
    {
      private_metadata: "not-json",
      value: "thread reply",
    },
    {
      private_metadata: JSON.stringify({
        channel: "C123ABC",
        threadTs: "1734865200.123456",
      }),
      value: "   ",
    },
    {
      private_metadata: JSON.stringify({
        channel: "C123ABC",
        threadTs: "1734865200.123456",
      }),
      value: "a".repeat(3001),
    },
  ];

  for (const values of cases) {
    const calls = installFetch();
    const ctx = createContext();
    const payload = {
      type: "view_submission",
      view: {
        callback_id: "anonymous_reply_submit",
        private_metadata: values.private_metadata,
        state: {
          values: {
            reply_block: {
              reply_text: { value: values.value },
            },
          },
        },
      },
    };
    const body = interactionBody(payload);

    const response = await worker.fetch(slackRequest(body), ENV, ctx);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.response_action, "errors");
    assert.ok(result.errors.reply_block);
    assert.equal(ctx.tasks.length, 0);
    assert.equal(calls.length, 0);
  }
});

test("valid signatures are accepted and invalid or expired signatures are rejected", async () => {
  const calls = installFetch();
  const validBody = commandBody({ text: "signed message" });
  const validCtx = createContext();

  const accepted = await worker.fetch(slackRequest(validBody), ENV, validCtx);
  assert.equal(accepted.status, 200);
  await validCtx.drain();
  assert.equal(calls.length, 1);

  const timestamp = Math.floor(Date.now() / 1000);
  const wrongSignature = `v0=${"0".repeat(64)}`;
  const expiredTimestamp = Math.floor(Date.now() / 1000) - 301;
  const invalidRequests = [
    slackRequest(validBody, { signature: wrongSignature }),
    slackRequest(validBody, { signature: null }),
    slackRequest(validBody, { timestamp: null }),
    slackRequest(validBody, { signature: "v0=invalid" }),
    slackRequest(`${validBody}&tampered=true`, {
      timestamp,
      signature: signatureFor(validBody, timestamp),
    }),
    slackRequest(validBody, { timestamp: expiredTimestamp }),
  ];

  for (const request of invalidRequests) {
    const ctx = createContext();
    const rejected = await worker.fetch(request, ENV, ctx);
    assert.equal(rejected.status, 401);
    assert.equal(ctx.tasks.length, 0);
  }

  assert.equal(calls.length, 1);
});

test("HTTP routes reject unsupported paths and methods", async () => {
  const ready = await worker.fetch(
    new Request("https://mofmofbot.example/"),
    {},
    createContext(),
  );
  assert.equal(ready.status, 200);
  assert.equal(await ready.text(), "mofmofbot is ready");

  const notFound = await worker.fetch(
    new Request("https://mofmofbot.example/unknown", {
      method: "POST",
    }),
    ENV,
    createContext(),
  );
  assert.equal(notFound.status, 404);

  const methodNotAllowed = await worker.fetch(
    new Request("https://mofmofbot.example/slack", {
      method: "PUT",
    }),
    ENV,
    createContext(),
  );
  assert.equal(methodNotAllowed.status, 405);
});

test("unregistered commands and interactions return safe responses", async () => {
  const calls = installFetch();
  const unknownCommand = new URLSearchParams({
    command: "/unknown",
  }).toString();
  const commandResponse = await worker.fetch(
    slackRequest(unknownCommand),
    ENV,
    createContext(),
  );
  assert.equal(commandResponse.status, 200);
  assert.equal(
    (await commandResponse.json()).response_type,
    "ephemeral",
  );

  for (const payload of [
    {
      type: "block_actions",
      actions: [{ action_id: "unknown_action" }],
    },
    {
      type: "view_submission",
      view: { callback_id: "unknown_view" },
    },
  ]) {
    const response = await worker.fetch(
      slackRequest(interactionBody(payload)),
      ENV,
      createContext(),
    );
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "");
  }

  assert.equal(calls.length, 0);
});

test("malformed interactive requests are rejected", async () => {
  const calls = installFetch();
  const ctx = createContext();
  const body = new URLSearchParams({ payload: "{not-json" }).toString();

  const response = await worker.fetch(slackRequest(body), ENV, ctx);
  assert.equal(response.status, 400);
  assert.equal(ctx.tasks.length, 0);
  assert.equal(calls.length, 0);
});

test("missing runtime secrets return 503 without contacting Slack", async () => {
  console.warn = () => {};

  for (const env of [
    { SLACK_BOT_TOKEN: BOT_TOKEN },
    { SLACK_SIGNING_SECRET: SIGNING_SECRET },
  ]) {
    const calls = installFetch();
    const ctx = createContext();
    const body = commandBody();

    const response = await worker.fetch(slackRequest(body), env, ctx);
    assert.equal(response.status, 503);
    assert.equal(ctx.tasks.length, 0);
    assert.equal(calls.length, 0);
  }
});

test("Slack API failures are handled in the background and notify the requester", async () => {
  const warnings = [];
  console.warn = (...values) => warnings.push(values.join(" "));
  const calls = installFetch((_call, index) => {
    if (index === 0) {
      return jsonResponse({ ok: false, error: "channel_not_found" });
    }

    return new Response(null, { status: 200 });
  });
  const ctx = createContext();
  const sensitiveText = "do not log this message";
  const body = commandBody({
    text: sensitiveText,
    response_url: "https://hooks.slack.com/actions/test-response",
  });

  const response = await worker.fetch(slackRequest(body), ENV, ctx);
  assert.equal(response.status, 200);
  await ctx.drain();

  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "https://slack.com/api/chat.postMessage");
  assert.equal(calls[1].url, "https://hooks.slack.com/actions/test-response");
  const notification = requestBody(calls[1]);
  assert.equal(notification.response_type, "ephemeral");
  assert.equal(notification.replace_original, false);
  assert.equal(
    notification.text,
    "処理に失敗しました。投稿先のチャンネルが見つかりません。非公開チャンネルの場合はチャンネルに mofmofbot を招待してください。（エラーコード: channel_not_found）",
  );

  assert.deepEqual(warnings, [
    "Bot operation failed [channel_not_found] 投稿先のチャンネルが見つかりません。非公開チャンネルの場合はチャンネルに mofmofbot を招待してください。 (method=chat.postMessage)",
  ]);
  const logOutput = warnings.join("\n");
  assert.equal(logOutput.includes(BOT_TOKEN), false);
  assert.equal(logOutput.includes("U_PRIVATE_AUTHOR"), false);
  assert.equal(logOutput.includes(sensitiveText), false);
  assert.equal(notification.text.includes(sensitiveText), false);
});

test("network failures and failed failure notices are logged with their error codes", async () => {
  const warnings = [];
  console.warn = (...values) => warnings.push(values.join(" "));
  const calls = installFetch((_call, index) => {
    if (index === 0) throw new TypeError("network down for U_PRIVATE_AUTHOR");
    return new Response(null, { status: 404 });
  });
  const ctx = createContext();
  const body = commandBody({
    text: "do not log this message",
    response_url: "https://hooks.slack.com/actions/test-response",
  });

  const response = await worker.fetch(slackRequest(body), ENV, ctx);
  assert.equal(response.status, 200);
  await ctx.drain();

  assert.deepEqual(
    calls.map((call) => call.url),
    [
      "https://slack.com/api/chat.postMessage",
      "https://hooks.slack.com/actions/test-response",
    ],
  );
  assert.match(requestBody(calls[1]).text, /エラーコード: network_error/);
  assert.deepEqual(warnings, [
    "Bot operation failed [network_error] Slack に接続できませんでした。時間をおいて再度お試しください。 (method=chat.postMessage)",
    "Failure notice failed [response_url_failed] response_url へのエラー通知の送信に失敗しました。 (status=404)",
  ]);
  assert.doesNotMatch(
    warnings.join("\n"),
    /U_PRIVATE_AUTHOR|do not log this message|test-response/,
  );
});

// 要求されたタイムアウト時間を記録し、実際には1ミリ秒で時間切れにする
function shortenTimeouts() {
  const requested = [];
  AbortSignal.timeout = (ms) => {
    requested.push(ms);
    return originalTimeout.call(AbortSignal, 1);
  };
  return requested;
}

// signal が中断されるまで応答しない Slack を再現する
const hangUntilAborted = (signal) =>
  new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason));
  });

test("Slack requests that never respond time out and are logged instead of being dropped", async () => {
  const warnings = [];
  console.warn = (...values) => warnings.push(values.join(" "));
  const requested = shortenTimeouts();
  const calls = installFetch((call) => hangUntilAborted(call.init.signal));
  const ctx = createContext();
  const body = commandBody({
    response_url: "https://hooks.slack.com/actions/test-response",
  });

  const response = await worker.fetch(slackRequest(body), ENV, ctx);
  assert.equal(response.status, 200);
  await ctx.drain();

  assert.deepEqual(requested, [10_000, 10_000]);
  assert.deepEqual(
    calls.map((call) => call.url),
    [
      "https://slack.com/api/chat.postMessage",
      "https://hooks.slack.com/actions/test-response",
    ],
  );
  const timeoutMessage =
    "Slack から時間内に応答がありませんでした。処理が完了しているか確認してから、必要に応じて再度お試しください。";
  assert.deepEqual(warnings, [
    `Bot operation failed [timeout] ${timeoutMessage} (method=chat.postMessage)`,
    `Failure notice failed [timeout] ${timeoutMessage}`,
  ]);
});

test("a Slack response body that stops arriving times out and notifies the requester", async () => {
  const warnings = [];
  console.warn = (...values) => warnings.push(values.join(" "));
  shortenTimeouts();
  const calls = installFetch((call, index) => {
    if (index > 0) return new Response(null, { status: 200 });

    const { signal } = call.init;
    return new Response(
      new ReadableStream({
        start(controller) {
          signal.addEventListener("abort", () => controller.error(signal.reason));
        },
      }),
      { status: 200 },
    );
  });
  const ctx = createContext();
  const body = commandBody({
    response_url: "https://hooks.slack.com/actions/test-response",
  });

  const response = await worker.fetch(slackRequest(body), ENV, ctx);
  assert.equal(response.status, 200);
  await ctx.drain();

  assert.equal(calls.length, 2);
  assert.match(requestBody(calls[1]).text, /エラーコード: timeout/);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^Bot operation failed \[timeout\] .* \(method=chat\.postMessage\)$/);
});

test("invalid response URLs are never contacted and the user ID is never used instead", async () => {
  const warnings = [];
  console.warn = (...values) => warnings.push(values.join(" "));
  const calls = installFetch((_call, index) => {
    if (index === 0) {
      return new Response("not-json", { status: 502 });
    }

    return jsonResponse({ ok: true });
  });
  const ctx = createContext();
  const body = commandBody({
    response_url: "https://example.com/not-slack",
  });

  const response = await worker.fetch(slackRequest(body), ENV, ctx);
  assert.equal(response.status, 200);
  await ctx.drain();

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://slack.com/api/chat.postMessage");
  assert.doesNotMatch(calls[0].init.body, /U_PRIVATE_AUTHOR/);
  assert.deepEqual(warnings, [
    "Bot operation failed [http_error] Slack API が HTTP エラーを返しました。時間をおいて再度お試しください。 (method=chat.postMessage, status=502)",
    "Failure notice failed [invalid_response_url] response_url が Slack の URL ではないため、通知に使用しませんでした。",
  ]);
});

async function checkImmediateAck(request, env) {
  let resolveSlack;
  const pendingSlack = new Promise((resolve) => {
    resolveSlack = resolve;
  });
  const calls = installFetch(() => pendingSlack);
  const ctx = createContext();
  const workerResponse = worker.fetch(request, env, ctx);

  let timer;
  const winner = await Promise.race([
    workerResponse.then((response) => ({ response })),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve({ timedOut: true }), 2500);
    }),
  ]);
  clearTimeout(timer);
  resolveSlack(jsonResponse({ ok: true }));

  if (winner.timedOut) {
    await workerResponse;
    assert.fail("Worker awaited the Slack API instead of acknowledging promptly");
  }

  assert.equal(winner.response.status, 200);
  assert.equal(ctx.tasks.length, 1);
  await ctx.drain();
  assert.equal(calls.length, 1);
  return calls[0];
}

test("Slack receives an immediate acknowledgement while API work remains pending", async () => {
  await checkImmediateAck(slackRequest(commandBody()), ENV);
});

function eventRequest(payload, options = {}) {
  return slackRequest(JSON.stringify(payload), {
    contentType: "application/json; charset=utf-8",
    ...options,
  });
}

function channelCreated(eventId, channel = {}) {
  return {
    type: "event_callback",
    event_id: eventId,
    event: {
      type: "channel_created",
      channel: {
        id: "CNEW123",
        name: "new-project",
        creator: "U_PRIVATE_CREATOR",
        created: 1734865200,
        ...channel,
      },
    },
  };
}

test("Events API verifies signatures before answering a challenge or dispatching", async () => {
  const calls = installFetch();
  const ctx = createContext();
  const challenge = { type: "url_verification", challenge: "verify-this" };
  const response = await worker.fetch(eventRequest(challenge), ENV, ctx);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), challenge.challenge);

  for (const payload of [challenge, channelCreated("EvInvalidSignature")]) {
    const request = eventRequest(payload, { signature: null });
    const rejected = await worker.fetch(request, NOTIFY_ENV, ctx);
    assert.equal(rejected.status, 401);
  }
  for (const request of [
    slackRequest("{", { contentType: "application/json" }),
    eventRequest({ type: "url_verification" }),
    eventRequest({ type: "event_callback" }),
  ]) {
    const rejected = await worker.fetch(request, NOTIFY_ENV, ctx);
    assert.equal(rejected.status, 400);
  }
  assert.equal(ctx.tasks.length, 0);
  assert.equal(calls.length, 0);
});

test("channel_created posts only the heading and channel link on separate lines", async () => {
  const request = eventRequest(channelCreated("EvNew"));
  const call = await checkImmediateAck(request, NOTIFY_ENV);
  assert.equal(call.url, "https://slack.com/api/chat.postMessage");
  const post = requestBody(call);
  assert.equal(post.channel, NOTIFY_ENV.CHANNEL_CREATED_NOTIFY_ID);
  assert.equal(post.text, "【新規作成チャンネル】\n<#CNEW123>");
  assert.equal(post.username, undefined);
  assert.equal(post.icon_emoji, undefined);
  assert.doesNotMatch(call.init.body, /U_PRIVATE_CREATOR/);
});

test("channel notifications skip private channels, invalid IDs and unrelated events", async () => {
  const calls = installFetch();
  const ctx = createContext();
  for (const payload of [
    channelCreated("EvPrivate", { is_private: true }),
    channelCreated("EvGroup", { id: "GPRIVATE" }),
    channelCreated("EvDM", { id: "DDIRECT" }),
    channelCreated("EvInvalid", { id: "CNEW><!here" }),
    { type: "event_callback", event: { type: "channel_created" } },
    { type: "event_callback", event: { type: "channel_rename" } },
  ]) {
    const response = await worker.fetch(eventRequest(payload), NOTIFY_ENV, ctx);
    assert.equal(response.status, 200);
  }
  assert.equal(ctx.tasks.length, 0);
  assert.equal(calls.length, 0);
});

test("missing or invalid notification destinations never redirect messages", async () => {
  console.warn = () => {};
  const calls = installFetch();
  const ctx = createContext();
  for (const destination of [undefined, "#general", "DDIRECT"]) {
    const env = { ...ENV, CHANNEL_CREATED_NOTIFY_ID: destination };
    const request = eventRequest(channelCreated("EvNoDestination"));
    const response = await worker.fetch(request, env, ctx);
    assert.equal(response.status, 200);
  }
  assert.equal(ctx.tasks.length, 0);
  assert.equal(calls.length, 0);
});

test("channel_created suppresses repeat deliveries but allows a retry after failure", async () => {
  const warnings = [];
  console.warn = (...args) => warnings.push(args.join(" "));
  const calls = installFetch((_, index) =>
    index === 0
      ? jsonResponse({ ok: false, error: "not_in_channel" })
      : jsonResponse({ ok: true })
  );
  const payload = channelCreated("EvRetry", { created: undefined });
  for (const expectedTasks of [1, 1, 0]) {
    const ctx = createContext();
    const response = await worker.fetch(eventRequest(payload), NOTIFY_ENV, ctx);
    assert.equal(response.status, 200);
    assert.equal(ctx.tasks.length, expectedTasks);
    await ctx.drain();
  }
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, "https://slack.com/api/chat.postMessage");
  assert.equal(requestBody(calls[1]).text, "【新規作成チャンネル】\n<#CNEW123>");
  assert.doesNotMatch(warnings.join(" "), /U_PRIVATE_CREATOR|CNEW123|EvRetry/);
});
