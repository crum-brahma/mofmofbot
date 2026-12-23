import assert from "node:assert/strict";
import { test } from "node:test";

import { pickCommand, pickInteraction } from "../utils/privacy.js";

// 投稿者を特定できる値。取り出した結果のどこにも残ってはいけない。
const AUTHOR_VALUES =
  /U_PRIVATE_AUTHOR|private-author|Private Author|T_AUTHOR_TEAM|author-team|E_AUTHOR_ORG|legacy-verification-token/;

const author = {
  id: "U_PRIVATE_AUTHOR",
  username: "private-author",
  name: "private-author",
  real_name: "Private Author",
  team_id: "T_AUTHOR_TEAM",
};

test("slash commands keep only the command, text, channel and response_url", () => {
  const form = new URLSearchParams({
    token: "legacy-verification-token",
    team_id: "T_AUTHOR_TEAM",
    team_domain: "author-team",
    enterprise_id: "E_AUTHOR_ORG",
    channel_id: "C123ABC",
    channel_name: "general",
    user_id: "U_PRIVATE_AUTHOR",
    user_name: "private-author",
    command: "/anon",
    text: "hello",
    api_app_id: "A123",
    is_enterprise_install: "false",
    response_url: "https://hooks.slack.com/commands/T1/1/abc",
    trigger_id: "trigger.123",
  });

  assert.deepEqual(Object.fromEntries(pickCommand(form)), {
    command: "/anon",
    text: "hello",
    channel_id: "C123ABC",
    response_url: "https://hooks.slack.com/commands/T1/1/abc",
  });
  assert.doesNotMatch(pickCommand(form).toString(), AUTHOR_VALUES);
});

test("button clicks keep only the fields used to open the reply modal", () => {
  const picked = pickInteraction({
    type: "block_actions",
    token: "legacy-verification-token",
    user: author,
    team: { id: "T_AUTHOR_TEAM", domain: "author-team" },
    enterprise: { id: "E_AUTHOR_ORG" },
    api_app_id: "A123",
    trigger_id: "trigger.123",
    response_url: "https://hooks.slack.com/actions/T1/1/abc",
    container: {
      type: "message",
      channel_id: "C123ABC",
      message_ts: "1734865200.123456",
    },
    channel: { id: "C123ABC", name: "general" },
    message: {
      ts: "1734865200.123456",
      user: "U_BOT",
      username: "anonymous",
      reactions: [{ name: "eyes", users: ["U_PRIVATE_AUTHOR"] }],
    },
    state: { values: {} },
    actions: [
      {
        action_id: "anonymous_reply",
        block_id: "abc",
        action_ts: "1734865201.000000",
      },
    ],
  });

  assert.deepEqual(picked, {
    type: "block_actions",
    trigger_id: "trigger.123",
    response_url: "https://hooks.slack.com/actions/T1/1/abc",
    actions: [{ action_id: "anonymous_reply" }],
    channel: { id: "C123ABC" },
    container: { channel_id: "C123ABC", message_ts: "1734865200.123456" },
    message: { ts: "1734865200.123456" },
    view: undefined,
  });
  assert.doesNotMatch(JSON.stringify(picked), AUTHOR_VALUES);
});

test("modal submissions keep only the callback, metadata and input values", () => {
  const view = {
    id: "V123",
    team_id: "T_AUTHOR_TEAM",
    callback_id: "anonymous_reply_submit",
    private_metadata: '{"channel":"C123ABC"}',
    state: { values: { reply_block: { reply_text: { value: "reply" } } } },
    hash: "123.abc",
  };
  const picked = pickInteraction({
    type: "view_submission",
    token: "legacy-verification-token",
    user: author,
    team: { id: "T_AUTHOR_TEAM" },
    enterprise: null,
    trigger_id: "trigger.456",
    view,
  });

  assert.deepEqual(picked.view, {
    callback_id: view.callback_id,
    private_metadata: view.private_metadata,
    state: view.state,
  });
  assert.equal(picked.user, undefined);
  assert.equal(picked.team, undefined);
  assert.doesNotMatch(JSON.stringify(picked), AUTHOR_VALUES);
});

test("malformed nested values do not break picking", () => {
  const picked = pickInteraction({
    type: "block_actions",
    actions: ["not-an-object", null],
    channel: "C123ABC",
    message: null,
  });

  assert.deepEqual(picked.actions, [undefined, undefined]);
  assert.equal(picked.channel, undefined);
  assert.equal(picked.message, undefined);
});
