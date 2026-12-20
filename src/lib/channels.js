// [comment]
// Channel posting - sends FreshWay embeds to configured Discord channels.
//
// Channel IDs come from environment variables (see config.channels), so the
// bot never creates channels: the guild owner creates them and the hosting
// panel / .env provides the IDs.

const { buildEmbed, FW_LOG_GRAY } = require("./embeds");
const config = require("../config");

/** Resolve a channel ID for a config key (e.g. "trainings", "logs"). */
function channelIdFor(key) {
  const getter = config.channels[key];
  return getter ? getter() : null;
}

/**
 * Normalise a ping value into a Discord mention. Accepts a raw mention
 * (<@id>, <@&roleId>, @everyone, @here), a bare user id, or "user:<id>" /
 * "role:<id>". Returns "" when there is nothing to mention.
 */
function normaliseMention(mention, mentionRoleId) {
  const raw = mention ?? (mentionRoleId ? `role:${mentionRoleId}` : "");
  const value = String(raw ?? "").trim();
  if (!value) return "";
  if (/^<@[!&]?\d+>$/.test(value) || value === "@everyone" || value === "@here") return value;
  if (/^\d+$/.test(value)) return `<@${value}>`;
  const user = /^user:(\d+)$/.exec(value);
  if (user) return `<@${user[1]}>`;
  const role = /^role:(\d+)$/.exec(value);
  if (role) return `<@&${role[1]}>`;
  return value;
}

/**
 * Send an embed to a channel by raw ID or config key.
 * Returns true on success, false on any failure (missing config, missing
 * channel, Discord error) - callers treat this as best-effort.
 */
async function sendChannelEmbed(client, { channelId, channelKey, title, description, color, mention, mentionRoleId, ping, components }) {
  const id = channelId || (channelKey ? channelIdFor(channelKey) : null);
  if (!id) {
    console.warn(`[Channel] No channel ID configured for "${channelKey || "unknown"}"`);
    return false;
  }

  const channel = await client.channels.fetch(id).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    console.warn(`[Channel] Channel ${id} not found or not a text channel`);
    return false;
  }

  const content = normaliseMention(mention ?? ping, mentionRoleId);
  try {
    await channel.send({
      ...(content ? { content } : {}),
      embeds: [buildEmbed({ title, description, color })],
      ...(content ? { allowedMentions: { parse: ["users", "roles", "everyone"] } } : {}),
      ...(components ? { components } : {}),
    });
    console.log(`[Channel] Embed sent to ${id}: ${title}`);
    return true;
  } catch (e) {
    console.error(`[Channel] Failed to send embed to ${id}:`, e);
    return false;
  }
}

/** Send an embed to the logs channel (neutral gray). */
async function sendLogEmbed(client, title, description) {
  return sendChannelEmbed(client, { channelKey: "logs", title, description, color: FW_LOG_GRAY });
}

/** Send an embed to the announcements channel. */
async function sendAnnouncementEmbed(client, title, description) {
  return sendChannelEmbed(client, { channelKey: "announcements", title, description });
}

/** Send an embed to the trainings channel, optionally mentioning a ping/role. */
async function sendTrainingChannelEmbed(client, title, description, { mention, mentionRoleId } = {}) {
  return sendChannelEmbed(client, { channelKey: "trainings", title, description, mention, mentionRoleId });
}

module.exports = {
  channelIdFor,
  normaliseMention,
  sendChannelEmbed,
  sendLogEmbed,
  sendAnnouncementEmbed,
  sendTrainingChannelEmbed,
};
