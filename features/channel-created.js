import { isConversationId, ok, postMessage, runTask } from "../utils/slack.js";

// 同じ Worker インスタンスで受け取った直近の再送だけを抑制する。
const recentEventIds = new Set();
const MAX_RECENT_EVENTS = 128;

function notificationText({ id, created }) {
  // Slack が ID を現在のチャンネル名とリンクに変換する。
  const text = `新しい公開チャンネル <#${id}> が作成されました。`;
  if (!Number.isSafeInteger(created) || created <= 0) return text;

  const date = new Date(created * 1000);
  if (Number.isNaN(date.getTime())) return text;
  return `${text}\n作成日時　<!date^${created}^{date_num} {time}|${date.toUTCString()}>`;
}

function handleChannelCreated({ event, event_id: eventId }, env, ctx) {
  const { channel } = event;
  if (
    !isConversationId(channel?.id) ||
    !channel.id.startsWith("C") ||
    channel.is_private ||
    channel.is_group ||
    channel.is_im ||
    channel.is_mpim
  ) {
    return ok();
  }

  const destination = env.CHANNEL_CREATED_NOTIFY_ID;
  if (!destination) return ok();
  if (!isConversationId(destination) || destination.startsWith("D")) {
    console.warn("Invalid CHANNEL_CREATED_NOTIFY_ID");
    return ok();
  }

  if (typeof eventId === "string" && eventId) {
    if (recentEventIds.has(eventId)) return ok();
    recentEventIds.add(eventId);
    if (recentEventIds.size > MAX_RECENT_EVENTS) {
      recentEventIds.delete(recentEventIds.values().next().value);
    }
  }

  runTask(ctx, env, { channel: destination }, async () => {
    try {
      await postMessage(env, {
        channel: destination,
        text: notificationText(channel),
        unfurl_links: false,
        unfurl_media: false,
      });
    } catch (error) {
      recentEventIds.delete(eventId);
      throw error;
    }
  });

  return ok();
}

export const channelCreatedFeature = {
  events: new Map([["channel_created", handleChannelCreated]]),
};
