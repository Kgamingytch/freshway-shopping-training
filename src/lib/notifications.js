// [freshway]
// Notification templates - ported from the FreshWay website
// (src/lib/training/discord-notifications.ts, punishments.ts, reports.ts,
// sessions.ts, whitelist.ts, quiz.ts). Every Discord message the FreshWay
// system can send lives here; the website only triggers these via the HTTP
// API.
//
// All fetches happen through Supabase (see ./supabase). When Supabase or a
// channel is not configured, functions degrade gracefully with a warning.

const { getSupabase } = require("./supabase");
const { sendDiscordDm } = require("./dms");
const {
  sendChannelEmbed,
  sendLogEmbed,
  sendAnnouncementEmbed,
  sendTrainingChannelEmbed,
} = require("./channels");
const boards = require("./boards");
const publicBoard = require("./public-board");
const config = require("../config");

// ---------- Helpers ----------

function unixTimestamp(iso) {
  return iso ? `<t:${Math.floor(new Date(iso).getTime() / 1000)}:F>` : "Not scheduled";
}

function relativeTimestamp(iso) {
  return `<t:${Math.floor(new Date(iso).getTime() / 1000)}:R>`;
}

async function fetchUsername(sb, userId) {
  if (!sb || !userId) return "Unknown";
  const { data: profile } = await sb
    .from("profiles")
    .select("discord_username")
    .eq("id", userId)
    .maybeSingle();
  return profile?.discord_username ?? "Unknown";
}

function capitalise(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ---------- Session notifications ----------

/**
 * A session was created: the live boards (trainings + timetable) are
 * refreshed immediately so the new session appears on the single
 * self-updating embed - no separate announcement message is posted.
 */
async function notifySessionCreated(client, sessionId) {
  try {
    if (!sessionId) return;
    const sb = getSupabase();
    let created = null;
    if (sb) {
      const { data } = await sb
        .from("training_sessions")
        .select("title, scheduled_at, status, session_type, host_user_id")
        .eq("id", sessionId)
        .maybeSingle();
      created = data;
    }

    await Promise.all([
      boards.updateTrainingsBoard(client).catch(() => {}),
      boards.updateTimetableBoard(client).catch(() => {}),
      publicBoard.updatePublicBoard(client).catch(() => {}),
    ]);

    if (created) {
      // Log the new session to the logs channel.
      let hostName = "Unassigned";
      if (created.host_user_id) {
        try {
          const { data: roblox } = await sb
            .from("roblox_accounts")
            .select("roblox_username")
            .eq("user_id", created.host_user_id)
            .maybeSingle();
          const { data: profile } = await sb
            .from("profiles")
            .select("discord_username, discord_id")
            .eq("id", created.host_user_id)
            .maybeSingle();
          hostName =
            roblox?.roblox_username ??
            (profile?.discord_id ? `<@${profile.discord_id}>` : profile?.discord_username) ??
            "Unknown";
        } catch {
          /* best effort */
        }
      }
      await sendLogEmbed(
        client,
        "Session Created",
        [
          `> **Session:** ${created.title}`,
          created.session_type ? `> **Type:** ${created.session_type}` : "",
          `> **Host:** ${hostName}`,
          `> **Scheduled:** ${unixTimestamp(created.scheduled_at)}`,
          `> **Status:** ${capitalise(created.status ?? "scheduled")}`,
        ]
          .filter(Boolean)
          .join("\n"),
      );

      await publicBoard.notifySubscribers(client, {
        title: `New Training Session: ${created.title}`,
        sessionId,
        description: [
          `> A new training session **${created.title}** has been added.`,
          `> **When:** ${unixTimestamp(created.scheduled_at)}`,
          created.status ? `> **Status:** ${capitalise(created.status)}` : "",
          "",
          "> Check the Training Board channel for the full details.",
        ]
          .filter(Boolean)
          .join("\n"),
      });
    }
  } catch (e) {
    console.error("[Notify] Failed to refresh boards after session created:", e);
  }
}

/** Session status changed: log it to the logs channel and refresh boards. */
async function notifySessionStatusChanged(client, sessionId, oldStatus, newStatus) {
  try {
    const sb = getSupabase();
    if (!sb) return;
    const { data: session } = await sb
      .from("training_sessions")
      .select("title, scheduled_at")
      .eq("id", sessionId)
      .single();
    if (!session) return;

    await sendLogEmbed(
      client,
      `Session ${capitalise(newStatus)}`,
      [
        `> **Session:** ${session.title}`,
        `> **Status:** ${oldStatus} → **${newStatus}**`,
        `> **Scheduled:** ${unixTimestamp(session.scheduled_at)}`,
      ].join("\n"),
    );

    await Promise.all([
      boards.updateTrainingsBoard(client).catch(() => {}),
      boards.updateTimetableBoard(client).catch(() => {}),
      publicBoard.updatePublicBoard(client).catch(() => {}),
    ]);

    await publicBoard.notifySubscribers(client, {
      title: `Training Update: ${session.title}`,
      sessionId,
      description: [
        `> The session **${session.title}** changed status.`,
        `> **${capitalise(oldStatus)}** → **${capitalise(newStatus)}**`,
        `> **Scheduled:** ${unixTimestamp(session.scheduled_at)}`,
      ].join("\n"),
    });
  } catch (e) {
    console.error("[Notify] Failed to notify status change:", e);
  }
}

/** Session deleted: log it to the logs channel and drop it from the boards. */
async function notifySessionDeleted(client, sessionId, title, deletedBy) {
  await sendLogEmbed(client, "Session Deleted", [
    `> **Session:** ${title}`,
    `> **Deleted by:** ${deletedBy}`,
  ].join("\n"));

  await Promise.all([
    boards.updateTrainingsBoard(client).catch(() => {}),
    boards.updateTimetableBoard(client).catch(() => {}),
    publicBoard.updatePublicBoard(client).catch(() => {}),
  ]);

  await publicBoard.notifySubscribers(client, {
    title: `Training Cancelled: ${title}`,
    sessionId,
    description: [
      `> The session **${title}** has been removed from the schedule.`,
      `> **Deleted by:** ${deletedBy}`,
    ].join("\n"),
  });
}

// ---------- Certification notifications ----------

/** Notify the trainings channel when a trainer certification is approved/rejected. */
async function notifyCertificationReviewed(client, userId, status, score, total) {
  try {
    const sb = getSupabase();
    const username = await fetchUsername(sb, userId);

    await sendTrainingChannelEmbed(
      client,
      `Certification ${capitalise(status)}`,
      [
        `> **Trainer:** ${username}`,
        `> **Score:** ${score}/${total} (${Math.round((score / total) * 100)}%)`,
        `> **Result:** **${status}**`,
      ].join("\n"),
    );
  } catch (e) {
    console.error("[Notify] Failed to notify cert review:", e);
  }
}

// ---------- Punishment notifications ----------

/**
 * Punishment issued: DM the target with a notice and post to the
 * punishment-logs channel. Returns { dmSent } so the website can store it.
 */
async function notifyPunishmentIssued(client, { targetDiscord, targetDiscordId, type, reason, issuedBy, expiresAt }) {
  const dmSent = await (async () => {
    if (!targetDiscordId) {
      // Try to resolve the Discord ID from the profile by username
      const sb = getSupabase();
      if (sb) {
        let profile = null;
        try {
          const result = await sb
            .from("profiles")
            .select("discord_id")
            .ilike("discord_username", String(targetDiscord).replace(/^@/, ""))
            .maybeSingle();
          profile = result.data;
        } catch (e) {
          console.error("[Notify] Failed to resolve profile by username:", e?.message ?? e);
        }
        if (profile?.discord_id) {
          return await sendPunishmentDm(client, profile.discord_id, type, reason, expiresAt);
        }
      }
      return false;
    }
    return await sendPunishmentDm(client, targetDiscordId, type, reason, expiresAt);
  })();

  const punishmentChannel = config.channels.punishmentLogs() || config.channels.logs();
  await sendChannelEmbed(client, {
    channelId: punishmentChannel,
    title: `Punishment Issued: ${capitalise(type)}`,
    description: [
      `> **Target:** @${targetDiscord}`,
      `> **Type:** ${type}`,
      `> **Reason:** ${reason}`,
      `> **Issued by:** ${issuedBy}`,
    ].join("\n"),
    color: config.colors.logGray,
  });

  return { dmSent };
}

async function sendPunishmentDm(client, discordId, type, reason, expiresAt) {
  const expiryLine = expiresAt
    ? `> This ${type} expires on **${new Date(expiresAt).toLocaleDateString()}**.`
    : "> If you believe this was issued in error, please contact a Training Manager through the FreshWay Discord server for further review.";
  const description = [
    `> A **${type}** has been issued against your account by the Training Department.`,
    "",
    `> **Reason:** ${reason}`,
    "",
    expiryLine,
  ].join("\n");

  return await sendDiscordDm(client, discordId, {
    title: "Training Department Notice",
    description,
  });
}

// ---------- Monthly reports ----------

/** Post a monthly report summary to the announcements channel. */
async function notifyMonthlyReport(client, month, data = {}) {
  const staffCount = typeof data.staff_count === "number" ? data.staff_count : 0;
  const sessionsLogged = typeof data.sessions_logged === "number" ? data.sessions_logged : 0;
  const tasks = typeof data.tasks === "number" ? data.tasks : 0;

  await sendAnnouncementEmbed(client, `Monthly Report: ${month}`, [
    `> **Staff:** ${staffCount}`,
    `> **Sessions Logged:** ${sessionsLogged}`,
    `> **Tasks:** ${tasks}`,
    `> **Generated:** <t:${Math.floor(Date.now() / 1000)}:F>`,
  ].join("\n"));
}

// ---------- Session reminders ----------

/**
 * DM hosts of sessions starting in the next hour.
 * Returns { sent, errors }. Self-scheduled by the bot, also triggerable
 * through the HTTP API.
 */
async function sendSessionReminders(client) {
  const sb = getSupabase();
  if (!sb) {
    console.warn("[Reminders] SUPABASE not configured - skipping reminder sweep");
    return { sent: 0, errors: 0 };
  }

  const now = new Date();
  const oneHourFromNow = new Date(now.getTime() + 60 * 60 * 1000);

  const { data: sessions } = await sb
    .from("training_sessions")
    .select("id, title, host_user_id, scheduled_at")
    .eq("status", "scheduled")
    .gte("scheduled_at", now.toISOString())
    .lte("scheduled_at", oneHourFromNow.toISOString());

  if (!sessions || sessions.length === 0) return { sent: 0, errors: 0 };

  let sent = 0;
  let errors = 0;

  for (const session of sessions) {
    if (!session.host_user_id) continue;
    try {
      const { data: profile } = await sb
        .from("profiles")
        .select("discord_id")
        .eq("id", session.host_user_id)
        .maybeSingle();
      if (!profile?.discord_id) continue;

      const ok = await sendDiscordDm(client, profile.discord_id, {
        title: "Session Reminder",
        description: [
          `> Your training session **${session.title}** starts ${relativeTimestamp(session.scheduled_at)}.`,
          "> Please ensure you are ready and the Roblox server is set up.",
          "> If you need to reschedule, update the session status from the Training Portal.",
        ].join("\n"),
      });
      if (ok) sent++;
      else errors++;
    } catch {
      errors++;
    }
    // Rate limit between DMs
    await new Promise((r) => setTimeout(r, 350));
  }

  console.log(`[Reminders] Sent ${sent} reminders, ${errors} errors`);
  return { sent, errors };
}

module.exports = {
  notifySessionCreated,
  notifySessionStatusChanged,
  notifySessionDeleted,
  notifyCertificationReviewed,
  notifyPunishmentIssued,
  notifyMonthlyReport,
  sendSessionReminders,
};
