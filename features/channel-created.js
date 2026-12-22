import { isConversationId, ok, postMessage, runTask } from "../utils/slack.js";

// 同じ Worker インスタンスで受け取った直近の再送だけを抑制する。
const recentEventIds = new Set();
const MAX_RECENT_EVENTS = 128;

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
        text: `【新規作成チャンネル】\n<#${channel.id}>`,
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
