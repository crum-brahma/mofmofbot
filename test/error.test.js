import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import {
  BotError,
  formatErrorNotice,
  logError,
  toBotError,
} from "../utils/error.js";
import { runTask } from "../utils/slack.js";

const originalFetch = globalThis.fetch;
const originalWarn = console.warn;

afterEach(() => {
  globalThis.fetch = originalFetch;
  console.warn = originalWarn;
});

function captureWarnings() {
  const warnings = [];
  console.warn = (...values) => warnings.push(values.join(" "));
  return warnings;
}

test("known error codes map to their messages", () => {
  const error = new BotError("not_in_channel", {
    method: "chat.postMessage",
  });

  assert.equal(error.code, "not_in_channel");
  assert.equal(error.method, "chat.postMessage");
  assert.equal(
    error.message,
    "mofmofbot がチャンネルに参加していません。チャンネルに mofmofbot を招待してください。",
  );
  assert.equal(
    formatErrorNotice(error),
    "処理に失敗しました。mofmofbot がチャンネルに参加していません。チャンネルに mofmofbot を招待してください。（エラーコード: not_in_channel）",
  );
});

test("unregistered Slack codes are kept with the generic Slack API message", () => {
  for (const code of ["some_new_error", "constructor"]) {
    const error = new BotError(code, { method: "views.open" });
    assert.equal(error.code, code);
    assert.equal(error.message, new BotError("api_error").message);
  }
});

test("unsafe codes, methods, statuses and error types are not output", () => {
  const warnings = captureWarnings();
  const error = new BotError("<!here> xoxb-secret", {
    method: "chat.postMessage?token=xoxb-secret",
    status: "500",
    errorType: "Error: xoxb-secret",
  });

  assert.equal(error.code, "unknown_error");
  assert.equal(error.method, undefined);
  assert.equal(error.status, undefined);
  assert.equal(error.errorType, undefined);
  assert.equal(new BotError(null, { method: "chat.postMessage" }).code, "api_error");

  logError("Bot operation failed", error);
  assert.doesNotMatch(warnings.join("\n"), /xoxb|<!here>/);
});

test("unexpected exceptions keep only their type, never their message", () => {
  const warnings = captureWarnings();
  const error = toBotError(new TypeError("leaked U_PRIVATE_AUTHOR text"));

  assert.equal(error.code, "unknown_error");
  assert.equal(error.errorType, "TypeError");
  assert.equal(toBotError(error), error);
  assert.equal(toBotError("plain string").errorType, undefined);

  logError("Bot operation failed", error);
  assert.deepEqual(warnings, [
    "Bot operation failed [unknown_error] 予期しないエラーが発生しました。時間をおいて再度お試しください。 (error=TypeError)",
  ]);
  assert.doesNotMatch(formatErrorNotice(error), /U_PRIVATE_AUTHOR/);
});

test("runTask logs unexpected exceptions and notifies the requester", async () => {
  const warnings = captureWarnings();
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    return Response.json({ ok: true });
  };
  const tasks = [];
  const ctx = { waitUntil: (task) => tasks.push(task) };

  runTask(
    ctx,
    () => {
      throw new RangeError("secret detail");
    },
    { responseUrl: "https://hooks.slack.com/actions/test-response" },
  );
  // response_url がない場合は通知せず、ログだけを出力する
  runTask(ctx, () => {
    throw new RangeError("secret detail");
  });
  await Promise.all(tasks);

  const unknownLog =
    "Bot operation failed [unknown_error] 予期しないエラーが発生しました。時間をおいて再度お試しください。 (error=RangeError)";
  assert.deepEqual(warnings, [unknownLog, unknownLog]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://hooks.slack.com/actions/test-response");
  assert.equal(
    calls[0].body.text,
    "処理に失敗しました。予期しないエラーが発生しました。時間をおいて再度お試しください。（エラーコード: unknown_error）",
  );
  assert.doesNotMatch(warnings.join("\n"), /secret detail/);
});
