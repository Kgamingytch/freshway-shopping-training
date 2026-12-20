// [calendar]
// Training timetable - the timetable channel shows a single self-updating
// board message (see ./boards). This module keeps the /timetable command
// and HTTP API surface: post (or refresh) the board, and the in-place
// refresh triggered by the message's Refresh button.
//
// Usage:
//   /timetable                     → post (or refresh) the schedule
//   POST /api/timetable/post       → trigger from the website
//   "Refresh" button on the message → re-fetches and edits in place
//   scheduler                       → auto-updates every 20 seconds

const boards = require("./boards");

const TIMETABLE_REFRESH_ID = boards.TIMETABLE_REFRESH_ID;
const fetchUpcomingSessions = boards.fetchBoardSessions;
const buildTimetableEmbed = boards.buildTimetableBoardEmbed;
const buildTimetableRow = boards.buildTimetableRow;

/** Post (or refresh in place) the timetable board in the configured channel. */
async function postTimetable(client, { channelId } = {}) {
  if (channelId) {
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel || !channel.isTextBased()) {
      console.warn(`[Timetable] Channel ${channelId} not found or not a text channel`);
      return { ok: false, count: 0, error: "Timetable channel not found" };
    }
    const sessions = await fetchUpcomingSessions();
    const sent = await channel.send(boards.buildTimetableV2Payload(sessions, client)).catch((e) => {
      console.error("[Timetable] Failed to send:", e);
      return null;
    });
    if (!sent) return { ok: false, count: 0, error: "Failed to send" };
    return { ok: true, count: sessions.length };
  }

  const result = await boards.updateTimetableBoard(client);
  return { ok: result.ok, count: result.count, ...(result.error ? { error: result.error } : {}) };
}

/** Re-fetch and edit an existing timetable message in place (Refresh button). */
async function updateTimetableMessage(client, message) {
  try {
    const sessions = await fetchUpcomingSessions();
    await message.edit(boards.buildTimetableV2Payload(sessions, client));
    console.log(`[Timetable] Refreshed message in ${message.channelId}`);
    return true;
  } catch (e) {
    console.error("[Timetable] Refresh failed:", e);
    return false;
  }
}

/** Auto-update the timetable board (used by the scheduler / boards engine). */
async function autoUpdateTimetable(client) {
  return boards.updateTimetableBoard(client);
}

module.exports = {
  TIMETABLE_REFRESH_ID,
  fetchUpcomingSessions,
  buildTimetableEmbed,
  buildTimetableRow,
  postTimetable,
  updateTimetableMessage,
  autoUpdateTimetable,
};
