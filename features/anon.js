import {
  ephemeral,
  escapeSlackText,
  isConversationId,
  ok,
  postMessage,
  runTask,
  slackApi,
} from "../utils/slack.js";

const MAX_LENGTH = 3000;
const ANON_NAME = "anonymous";
const ANON_ICON = ":bust_in_silhouette:";
const REPLY_ACTION = "anonymous_reply";
const REPLY_CALLBACK = "anonymous_reply_submit";

const plain = (text) => ({ type: "plain_text", text });

const isThreadTs = (ts) =>
  typeof ts === "string" && /^\d+\.\d+$/.test(ts);

const normalizeText = (value) =>
  typeof value === "string" ? value.trim() : "";

const validText = (text) =>
  text.length > 0 && text.length <= MAX_LENGTH;

async function postAnonymous(env, channel, text, threadTs = null) {
  const blocks = [
    {
      type: "section",
      text: plain(text),
    },
  ];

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

  return postMessage(env, {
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
          reply_broadcast: false,
        }
      : {}),
  });
}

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

function handleAnonReplyAction(payload, env, ctx) {
  const channel =
    payload.channel?.id || payload.container?.channel_id;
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
          private_metadata: JSON.stringify({ channel, threadTs }),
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

function handleAnonReplySubmission(payload, env, ctx) {
  let metadata;

  try {
    metadata = JSON.parse(payload.view?.private_metadata || "null");
  } catch {
    metadata = null;
  }

  const text = normalizeText(
    payload.view?.state?.values?.reply_block?.reply_text?.value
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
          "返信先が無効です。フォームを開き直してください。",
      },
    });
  }

  if (!validText(text)) {
    return Response.json({
      response_action: "errors",
      errors: {
        reply_block: `1〜${MAX_LENGTH}文字で入力してください。`,
      },
    });
  }

  runTask(
    ctx,
    env,
    {
      channel: metadata.channel,
      userId: payload.user?.id,
    },
    () => postAnonymous(env, metadata.channel, text, metadata.threadTs)
  );

  return ok();
}

export const anonFeature = {
  commands: new Map([["/anon", handleAnonCommand]]),
  actions: new Map([[REPLY_ACTION, handleAnonReplyAction]]),
  views: new Map([[REPLY_CALLBACK, handleAnonReplySubmission]]),
};
