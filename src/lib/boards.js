// [calendar]
// Live boards - one self-updating message per channel.
//
// Both the trainings channel and the timetable channel show a single
// message that is edited in place every few seconds, so the schedule is
// always current without spamming the channel.
//   - trainings board: a header embed ("Upcoming Training Sessions", nothing
//     else), one embed per session (host, time, game, Co-Hosts, Helpers),
//     each with its own **Manage** button row, and a Refresh button on its
//     own line under the last session (also the marker used to find the
//     message)
//   - timetable board: one embed + Refresh and optional "View on Portal"
//     link buttons
//
// Boards only edit their message when the content actually changed
// (fingerprint comparison), so the 20s scheduler does not spam the API.

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  ThumbnailBuilder,
} = require("discord.js");
const { getSupabase } = require("./supabase");
const { getRobloxAvatarForProfile } = require("./roblox-avatars");
const { buildEmbed } = require("./embeds");
const E = require("./emojis");
const { buildSessionManageRow, MANAGE_PREFIX } = require("./session-join");
const { isShift } = require("./session-types");
const config = require("../config");
const fs = require("node:fs");
const path = require("node:path");

const TIMETABLE_REFRESH_ID = "timetable_refresh";
const TRAININGS_REFRESH_ID = "trainings_board_refresh";

// Discord renders every action row below ALL embeds in a message, so each
// session gets its own message: the Manage button sits directly under its
// own embed. The board is a header message (title + Refresh button) plus
// one message per session.
const HEADER_TITLE = "Upcoming Training Sessions";
const timetableSignatures = new Map(); // message id -> last rendered signature
const NO_SESSIONS_DESC = "> **No sessions scheduled.**";

// Saved shift-board message ids so a restart edits the same messages in place.
const SHIFT_DATA_DIR = path.resolve(__dirname, "../../data");
const SHIFT_DATA_FILE = path.join(SHIFT_DATA_DIR, "shift-board.json");

function defaultShiftState() {
  return { headerId: null, noSessionsId: null, sessions: {} };
}

function loadShiftState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(SHIFT_DATA_FILE, "utf8"));
    return {
      headerId: typeof parsed.headerId === "string" ? parsed.headerId : null,
      noSessionsId: typeof parsed.noSessionsId === "string" ? parsed.noSessionsId : null,
      sessions:
        parsed.sessions && typeof parsed.sessions === "object" ? parsed.sessions : {},
    };
  } catch {
    return defaultShiftState();
  }
}

function saveShiftState(state) {
  try {
    fs.mkdirSync(SHIFT_DATA_DIR, { recursive: true });
    fs.writeFileSync(SHIFT_DATA_FILE, JSON.stringify(state, null, 2));
  } catch (e) {
    console.error("[Boards] Failed to save shift board state:", e?.message ?? e);
  }
}

// Saved timetable board message id so a restart edits the same message in
// place and a deleted board message is reposted with its new id saved.
const TIMETABLE_DATA_FILE = path.join(SHIFT_DATA_DIR, "timetable-board.json");

function loadTimetableState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(TIMETABLE_DATA_FILE, "utf8"));
    return { messageId: typeof parsed.messageId === "string" ? parsed.messageId : null };
  } catch {
    return { messageId: null };
  }
}

function saveTimetableState(state) {
  try {
    fs.mkdirSync(SHIFT_DATA_DIR, { recursive: true });
    fs.writeFileSync(TIMETABLE_DATA_FILE, JSON.stringify(state, null, 2));
  } catch (e) {
    console.error("[Boards] Failed to save timetable board state:", e?.message ?? e);
  }
}

function portalBase() {
  return config.site.url();
}

/** Fetch upcoming sessions (scheduled + ongoing) with host names. */
async function fetchBoardSessions(limit = 10, { filter } = {}) {
  const sb = getSupabase();
  if (!sb) {
    console.warn("[Boards] SUPABASE not configured - cannot fetch sessions");
    return [];
  }

  const { data } = await sb
    .from("training_sessions")
    .select("id, title, session_type, status, scheduled_at, host_user_id, co_host_user_ids, helper_user_ids, roblox_game_link")
    .in("status", ["pending", "scheduled", "ongoing"])
    .order("scheduled_at", { ascending: true, nullsFirst: false })
    .limit(filter ? Math.max(limit * 4, 50) : limit);
  const allSessions = data ?? [];
  const sessions = filter ? allSessions.filter(filter).slice(0, limit) : allSessions;

  // Resolve host / co-host / helper identities as Discord mentions so the
  // host DM flow (and pings) work; fall back to usernames when unlinked.
  const userIds = new Set();
  for (const s of sessions) {
    if (s.host_user_id) userIds.add(s.host_user_id);
    for (const id of s.co_host_user_ids ?? []) userIds.add(id);
    for (const id of s.helper_user_ids ?? []) userIds.add(id);
  }
  const ids = [...userIds];
  let profileMap = new Map();
  let robloxMap = new Map();
  if (ids.length > 0) {
    const [profiles, roblox] = await Promise.all([
      sb.from("profiles").select("id, discord_username, discord_id").in("id", ids),
      sb.from("roblox_accounts").select("user_id, roblox_username").in("user_id", ids),
    ]);
    profileMap = new Map((profiles.data ?? []).map((p) => [p.id, p]));
    robloxMap = new Map((roblox.data ?? []).map((r) => [r.user_id, r.roblox_username]));
  }
  // Resolve host Roblox avatars (in parallel; cached).
  const avatarMap = new Map();
  await Promise.all(
    sessions.map(async (s) => {
      if (s.host_user_id) {
        avatarMap.set(s.host_user_id, await getRobloxAvatarForProfile(sb, s.host_user_id));
      }
    }),
  );

  const displayFor = (userId) => {
    if (!userId) return null;
    const profile = profileMap.get(userId);
    if (profile?.discord_id) return `<@${profile.discord_id}>`;
    return robloxMap.get(userId) ?? profile?.discord_username ?? "Unknown";
  };

  return sessions.map((s) => ({
    ...s,
    hostName: s.host_user_id ? (displayFor(s.host_user_id) ?? "Unknown") : "Unassigned",
    hostAvatarUrl: s.host_user_id ? (avatarMap.get(s.host_user_id) ?? null) : null,
    coHostNames: (s.co_host_user_ids ?? []).map(displayFor).filter(Boolean),
    helperNames: (s.helper_user_ids ?? []).map(displayFor).filter(Boolean),
  }));
}

// ---------- Timetable board (Components V2) ----------

const TIMETABLE_IMAGE_URL = process.env.FRESHWAY_SHIFT_IMAGE_URL?.trim() || null;

/** Build the timetable as a V2 container. With no sessions it simply says so. */
function buildTimetableV2(sessions, client) {
  const container = new ContainerBuilder().setAccentColor(0x1a5632);
  container.addTextDisplayComponents((t) => t.setContent(`## ${E.calendar} Training Timetable`));

  if (!sessions.length) {
    container.addTextDisplayComponents((t) => t.setContent("> **No sessions scheduled.**"));
    return container;
  }

  for (const s of sessions) {
    container.addSeparatorComponents((sep) =>
      sep.setSpacing(SeparatorSpacingSize.Small).setDivider(true),
    );
    const time = s.scheduled_at
      ? `<t:${Math.floor(new Date(s.scheduled_at).getTime() / 1000)}:F> (<t:${Math.floor(new Date(s.scheduled_at).getTime() / 1000)}:R>)`
      : "Not scheduled";
    const st = statusStyle(s.status);
    const lines = [
      `${st.emoji} **${s.title}**${s.session_type ? ` \`- ${s.session_type}\`` : ""}`,
      `${E.time} ${time} · ${E.security} ${s.hostName}`,
    ];
    if (s.coHostNames.length || s.helperNames.length) {
      lines.push(`${E.people} ${[s.coHostNames.length ? `Co: ${s.coHostNames.join(", ")}` : null, s.helperNames.length ? `Helpers: ${s.helperNames.join(", ")}` : null].filter(Boolean).join(" · ")}`);
    }
    if (s.roblox_game_link) lines.push(`${E.roblox} [Join Server](${s.roblox_game_link})`);
    const thumbUrl = s.hostAvatarUrl ?? TIMETABLE_IMAGE_URL;
    if (thumbUrl) {
      const section = new SectionBuilder().addTextDisplayComponents((t) =>
        t.setContent(lines.join("\n")),
      );
      section.setThumbnailAccessory(new ThumbnailBuilder().setURL(thumbUrl));
      container.addSectionComponents(section);
    } else {
      container.addTextDisplayComponents((t) => t.setContent(lines.join("\n")));
    }
  }
  return container;
}

/** Emoji + accent colour per session status (shared with public board). */
function statusStyle(status) {
  switch (status) {
    case "scheduled":
      return { emoji: E.schedule };
    case "ongoing":
      return { emoji: E.connected };
    case "cancelled":
      return { emoji: E.cross };
    default:
      return { emoji: E.history };
  }
}

/** Build the timetable embed (legacy shape, still used by /timetable post). */
function buildTimetableBoardEmbed(sessions) {
  if (!sessions.length) {
    return buildEmbed({
      title: "Training Timetable",
      description: "> **No sessions scheduled.**",
    });
  }

  const lines = [];
  for (const s of sessions) {
    const time = s.scheduled_at
      ? `<t:${Math.floor(new Date(s.scheduled_at).getTime() / 1000)}:F>`
      : "Not scheduled";
    lines.push(`> **${s.title}** - ${time}`);
    lines.push(`> Host: ${s.hostName}`);
    if (s.roblox_game_link) {
      lines.push(`> Game: [Join Server](${s.roblox_game_link})`);
    }
    lines.push("");
  }

  return buildEmbed({
    title: "Training Timetable",
    description: lines.join("\n").trim(),
  });
}

/** V2 payload for the timetable board message. */
function buildTimetableV2Payload(sessions, client) {
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [buildTimetableV2(sessions, client)],
  };
}

/** Action row with a Refresh button and (optionally) a portal link. */
function buildTimetableRow() {
  const row = new ActionRowBuilder();
  row.addComponents(
    new ButtonBuilder()
      .setCustomId(TIMETABLE_REFRESH_ID)
      .setLabel("Refresh")
      .setStyle(ButtonStyle.Secondary),
  );
  const portal = portalBase();
  if (portal) {
    row.addComponents(
      new ButtonBuilder()
        .setLabel("View on Portal")
        .setStyle(ButtonStyle.Link)
        .setURL(`${portal}/sessions`),
    );
  }
  return row;
}

// ---------- Trainings board (one message per session) ----------

/** Build an embed, omitting the title key when there is none. */
function boardEmbed({ title, description }) {
  const embed = buildEmbed({ title: title ?? "", description: description ?? "" });
  if (!title) delete embed.title;
  return embed;
}

/** One session's embed: host, time, game, Co-Hosts, Helpers. */
function buildSessionEmbed(session) {
  const time = session.scheduled_at
    ? `<t:${Math.floor(new Date(session.scheduled_at).getTime() / 1000)}:F> (<t:${Math.floor(new Date(session.scheduled_at).getTime() / 1000)}:R>)`
    : "Not scheduled";
  const st = statusStyle(session.status);
  const lines = [
    `> ${E.time} ${time}`,
    `> ${E.security} **Host:** ${session.hostName}`,
    session.roblox_game_link ? `> ${E.roblox} [Join Server](${session.roblox_game_link})` : "",
    `> ${E.people} Co-Hosts: ${session.coHostNames.length ? session.coHostNames.join(", ") : "None"}`,
    `> ${E.member} Helpers: ${session.helperNames.length ? session.helperNames.join(", ") : "None"}`,
  ].filter(Boolean);
  const embed = boardEmbed({ title: `${st.emoji} ${session.title}`, description: lines.join("\n") });
  if (session.hostAvatarUrl) embed.thumbnail = { url: session.hostAvatarUrl };
  return embed;
}

/** Refresh button on its own row (only the last session message has it). */
function buildRefreshRow() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(TRAININGS_REFRESH_ID)
      .setLabel("Refresh")
      .setStyle(ButtonStyle.Secondary),
  );
}

/** Payload for one session message: embed + its own Manage row. */
function buildSessionMessagePayload(session) {
  return {
    embeds: [buildSessionEmbed(session)],
    components: [buildSessionManageRow(session.id)],
  };
}

/**
 * Update the trainings board: a header message ("Upcoming Training
 * Sessions", nothing else) with the Refresh button on its own row under it,
 * then one message per session with its own Manage button under its embed.
 * Messages are edited in place when their content changed, new sessions are
 * posted at the end, removed sessions are deleted.
 */
let trainingsBoardQueue = Promise.resolve();

/** Serialise shift-board updates so two triggers never post duplicates. */
function updateTrainingsBoard(client) {
  const run = trainingsBoardQueue.then(
    () => runTrainingsBoardUpdate(client),
    () => runTrainingsBoardUpdate(client),
  );
  trainingsBoardQueue = run.catch(() => {});
  return run;
}

/**
 * Shift board: only shifts (trainings are filtered out). Header + one message
 * per shift. Message ids persist in data/shift-board.json; the board edits
 * the same messages after a restart and posts a new message only when the
 * old one was deleted.
 */
async function runTrainingsBoardUpdate(client) {
  const id = config.channels.trainings();
  if (!id) {
    return { ok: false, count: 0, changed: false, error: "trainings channel not configured" };
  }
  const channel = await client.channels.fetch(id).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    return { ok: false, count: 0, changed: false, error: "trainings channel not found" };
  }

  let sessions = [];
  try {
    sessions = await fetchBoardSessions(10, { filter: isShift });
  } catch (e) {
    console.error("[Boards] Shift board: failed to fetch sessions:", e);
    return { ok: false, count: 0, changed: false, error: "Failed to fetch sessions" };
  }

  const state = loadShiftState();
  if (!state.sessions || typeof state.sessions !== "object") state.sessions = {};
  const messages = await channel.messages.fetch({ limit: 100 }).catch(() => null);
  const list = messages ? [...messages.values()] : [];
  const isBot = (m) => m.author?.id === client.user.id;

  // The session id a message belongs to, or null when it is not a session
  // message. Messages with more than one Manage button are the old combined
  // board layout and return null so they get cleaned up.
  const manageIdOf = (m) => {
    let found = null;
    for (const row of m.components ?? []) {
      for (const b of row.components ?? []) {
        const bid = buttonId(b);
        if (bid && bid.startsWith(MANAGE_PREFIX)) {
          if (found !== null) return null;
          found = bid.slice(MANAGE_PREFIX.length);
        }
      }
    }
    return found;
  };

  let changed = false;
  const deleted = new Set();
  const removeMessage = async (m) => {
    await m.delete().catch(() => {});
    deleted.add(m.id);
    changed = true;
  };

  const hasManageButton = (m) =>
    (m.components ?? []).some((row) =>
      (row.components ?? []).some((b) => (buttonId(b) ?? "").startsWith(MANAGE_PREFIX)),
    );
  const hasRefreshButton = (m) =>
    (m.components ?? []).some((row) =>
      (row.components ?? []).some((b) => buttonId(b) === TRAININGS_REFRESH_ID),
    );
  const isHeader = (m) => isBot(m) && m.embeds?.[0]?.title === HEADER_TITLE;
  const isNoSessions = (m) =>
    isBot(m) &&
    m.embeds?.[0]?.description === NO_SESSIONS_DESC &&
    (m.components?.length ?? 0) === 0;

  // Remove the old single-message board layout (header embed + session
  // embeds + Manage rows in ONE message) if it still exists.
  for (const m of list) {
    if (isHeader(m) && hasManageButton(m)) await removeMessage(m);
  }
  const alive = (m) => !deleted.has(m.id);

  // ---------- Header message ----------
  const headerEmbed = boardEmbed({ title: HEADER_TITLE, description: "" });
  let header = null;
  if (state.headerId) {
    const saved = await channel.messages.fetch(state.headerId).catch(() => null);
    if (saved && alive(saved) && isHeader(saved)) header = saved;
  }
  const headers = list.filter((m) => alive(m) && isHeader(m));
  if (!header) header = headers.find(hasRefreshButton) ?? null;
  if (!header) {
    // Upgrade a button-less header (previous layout) in place.
    const plain = headers.find((m) => (m.components?.length ?? 0) === 0);
    if (plain) {
      await plain
        .edit({ embeds: [headerEmbed], components: [buildRefreshRow()] })
        .catch(() => {});
      header = plain;
      changed = true;
    } else {
      header = await channel
        .send({ embeds: [headerEmbed], components: [buildRefreshRow()] })
        .catch(() => null);
      if (header) changed = true;
    }
  }
  // Keep one header only; remove duplicates left by an old restart.
  for (const m of headers) {
    if (alive(m) && m.id !== header?.id) await removeMessage(m);
  }
  if (header && state.headerId !== header.id) {
    state.headerId = header.id;
    changed = true;
  }

  // No shifts: a single "No sessions scheduled." message under the header.
  if (!sessions.length) {
    for (const m of list) {
      if (alive(m) && manageIdOf(m) !== null) await removeMessage(m);
    }
    for (const mid of Object.values(state.sessions)) {
      if (deleted.has(mid)) continue;
      const saved = await channel.messages.fetch(mid).catch(() => null);
      if (saved && alive(saved) && manageIdOf(saved) !== null) await removeMessage(saved);
    }

    let noSessions = null;
    if (state.noSessionsId) {
      const saved = await channel.messages.fetch(state.noSessionsId).catch(() => null);
      if (saved && alive(saved) && isNoSessions(saved)) noSessions = saved;
    }
    if (!noSessions) noSessions = list.find((m) => alive(m) && isNoSessions(m)) ?? null;
    for (const m of list) {
      if (alive(m) && m.id !== noSessions?.id && isNoSessions(m)) await removeMessage(m);
    }
    if (!noSessions) {
      noSessions = await channel
        .send({ embeds: [boardEmbed({ description: NO_SESSIONS_DESC })] })
        .catch(() => null);
      if (noSessions) changed = true;
    }
    if (noSessions && state.noSessionsId !== noSessions.id) {
      state.noSessionsId = noSessions.id;
      changed = true;
    }
    if (Object.keys(state.sessions).length) {
      state.sessions = {};
      changed = true;
    }
    saveShiftState(state);
    if (changed) console.log(`[Boards] Shift board updated in ${id} (no shifts)`);
    return { ok: true, count: 0, changed };
  }

  // Shifts exist: remove a stale "No sessions" message.
  let noSessionsMsg = null;
  if (state.noSessionsId) {
    const saved = await channel.messages.fetch(state.noSessionsId).catch(() => null);
    if (saved && alive(saved) && isNoSessions(saved)) noSessionsMsg = saved;
  }
  if (!noSessionsMsg) noSessionsMsg = list.find((m) => alive(m) && isNoSessions(m)) ?? null;
  if (noSessionsMsg) await removeMessage(noSessionsMsg);
  for (const m of list) {
    if (alive(m) && m.id !== noSessionsMsg?.id && isNoSessions(m)) await removeMessage(m);
  }
  if (state.noSessionsId && (!noSessionsMsg || state.noSessionsId === noSessionsMsg.id)) {
    state.noSessionsId = null;
    changed = true;
  }

  // Map existing session messages to shift ids (keep newest, drop duplicates).
  const byId = new Map();
  for (const m of list) {
    if (!alive(m)) continue;
    const sid = manageIdOf(m);
    if (sid === null) continue;
    if (byId.has(sid)) {
      await removeMessage(m);
      continue;
    }
    byId.set(sid, m);
  }
  const desiredIds = new Set(sessions.map((s) => s.id));
  for (const [sid, mid] of Object.entries(state.sessions)) {
    if (byId.has(sid) || deleted.has(mid) || !desiredIds.has(sid)) continue;
    const saved = await channel.messages.fetch(mid).catch(() => null);
    if (saved && alive(saved) && isBot(saved) && manageIdOf(saved) === sid) {
      byId.set(sid, saved);
    }
  }

  // Delete messages for shifts that are no longer on this board (including
  // any old training messages that used to show here).
  for (const [sid, m] of byId) {
    if (!desiredIds.has(sid)) {
      await removeMessage(m);
      byId.delete(sid);
      if (state.sessions[sid]) {
        delete state.sessions[sid];
        changed = true;
      }
    }
  }
  for (const sid of Object.keys(state.sessions)) {
    if (desiredIds.has(sid)) continue;
    const saved = await channel.messages.fetch(state.sessions[sid]).catch(() => null);
    if (saved && alive(saved) && manageIdOf(saved) !== null) await removeMessage(saved);
    delete state.sessions[sid];
    changed = true;
  }

  // Upsert shift messages in order.
  for (const session of sessions) {
    const payload = buildSessionMessagePayload(session);
    const existing = byId.get(session.id);
    if (existing) {
      const newFp = `${payload.embeds.map(embedFingerprint).join("|")}::${componentsFingerprint(payload.components)}`;
      const oldFp = `${(existing.embeds ?? []).map(embedFingerprint).join("|")}::${componentsFingerprint(existing.components)}`;
      if (newFp !== oldFp) {
        await existing.edit(payload).catch((e) => console.error("[Boards] Failed to edit shift message:", e));
        changed = true;
      }
      if (state.sessions[session.id] !== existing.id) {
        state.sessions[session.id] = existing.id;
        changed = true;
      }
    } else {
      // Ping staff when a new shift is posted. Trainings are filtered out of
      // this board, so posting a training never pings.
      const ping = config.ping.mention();
      const sent = await channel
        .send({
          ...payload,
          ...(ping
            ? { content: ping, allowedMentions: { parse: ["users", "roles", "everyone"] } }
            : {}),
        })
        .catch((e) => {
          console.error("[Boards] Failed to post shift message:", e);
          return null;
        });
      if (sent) {
        byId.set(session.id, sent);
        state.sessions[session.id] = sent.id;
        changed = true;
      }
    }
  }

  saveShiftState(state);
  if (changed) console.log(`[Boards] Shift board updated in ${id} (${sessions.length} shifts)`);
  return { ok: true, count: sessions.length, changed };
}

// ---------- Shared auto-update engine ----------

/**
 * Read a button's custom id regardless of shape: builders keep it in
 * `data.custom_id` (the `.customId` getter is undefined on this discord.js
 * version), while API-fetched messages expose `MessageButton.customId`.
 */
function buttonId(button) {
  return button?.data?.custom_id ?? button?.customId ?? null;
}

function embedFingerprint(embed) {
  return JSON.stringify({ t: embed.title, d: embed.description });
}

function componentsFingerprint(components) {
  return JSON.stringify(
    (components ?? []).map((row) => (row.components ?? []).map(buttonId)),
  );
}

/**
 * Find the board message in a channel: the most recent bot message that
 * carries a button with the given marker custom id.
 */
async function findBoardMessage(client, channel, markerId) {
  const messages = await channel.messages.fetch({ limit: 20 }).catch(() => null);
  if (!messages) return null;
  return (
    [...messages.values()].find(
      (m) =>
        m.author?.id === client.user.id &&
        m.components?.some((row) =>
          (row.components ?? []).some((b) => buttonId(b) === markerId),
        ),
    ) ?? null
  );
}

/**
 * Refresh one board: edit the existing board message in place when the
 * content changed, otherwise leave it alone; post a fresh one when missing.
 */
async function autoUpdateBoard(client, { channelKey, markerId, buildEmbedsFn, buildComponentsFn, fetchLimit, label }) {
  const id = config.channels[channelKey] ? config.channels[channelKey]() : null;
  if (!id) {
    return { ok: false, count: 0, changed: false, error: `${channelKey} channel not configured` };
  }

  const channel = await client.channels.fetch(id).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    return { ok: false, count: 0, changed: false, error: `${channelKey} channel not found` };
  }

  let sessions = [];
  try {
    sessions = await fetchBoardSessions(fetchLimit ?? 10);
  } catch (e) {
    console.error(`[Boards] ${label}: failed to fetch sessions:`, e);
    return { ok: false, count: 0, changed: false, error: "Failed to fetch sessions" };
  }

  const embeds = buildEmbedsFn(sessions);
  const components = buildComponentsFn ? buildComponentsFn(sessions) : undefined;

  const existing = await findBoardMessage(client, channel, markerId);

  if (existing) {
    const newEmbedsSig = embeds.map(embedFingerprint).join("|");
    const newCompsSig = componentsFingerprint(components);
    const oldEmbedsSig = (existing.embeds ?? []).map(embedFingerprint).join("|");
    const oldCompsSig = componentsFingerprint(existing.components);

    if (newEmbedsSig === oldEmbedsSig && newCompsSig === oldCompsSig) {
      return { ok: true, count: sessions.length, changed: false };
    }

    await existing.edit({ embeds, ...(components ? { components } : {}) });
    console.log(`[Boards] ${label} updated in ${id} (${sessions.length} sessions)`);
    return { ok: true, count: sessions.length, changed: true };
  }

  await channel.send({ embeds, ...(components ? { components } : {}) });
  console.log(`[Boards] ${label} posted to ${id} (${sessions.length} sessions)`);
  return { ok: true, count: sessions.length, changed: true };
}

let timetableBoardQueue = Promise.resolve();

/** Refresh the timetable channel board (V2 message, edits in place). */
function updateTimetableBoard(client) {
  const run = timetableBoardQueue.then(
    () => runTimetableBoardUpdate(client),
    () => runTimetableBoardUpdate(client),
  );
  timetableBoardQueue = run.catch(() => {});
  return run;
}

async function runTimetableBoardUpdate(client) {
  const id = config.channels.timetable();
  if (!id) {
    return { ok: false, count: 0, changed: false, error: "timetable channel not configured" };
  }
  const channel = await client.channels.fetch(id).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    return { ok: false, count: 0, changed: false, error: "timetable channel not found" };
  }

  let sessions = [];
  try {
    sessions = await fetchBoardSessions(10);
  } catch (e) {
    console.error("[Boards] Timetable: failed to fetch sessions:", e);
    return { ok: false, count: 0, changed: false, error: "Failed to fetch sessions" };
  }

  const payload = buildTimetableV2Payload(sessions, client);
  const isV2 = (m) =>
    m.author?.id === client.user.id && m.flags?.has?.(MessageFlags.IsComponentsV2);

  const state = loadTimetableState();
  const messages = await channel.messages.fetch({ limit: 20 }).catch(() => null);
  const list = messages ? [...messages.values()] : [];
  const listById = new Map(list.map((m) => [m.id, m]));
  const fetchById = async (msgId) => {
    if (!msgId) return null;
    if (listById.has(msgId)) return listById.get(msgId);
    const m = await channel.messages.fetch(msgId).catch(() => null);
    if (m) listById.set(msgId, m);
    return m ?? null;
  };

  // Use the saved message id when it still exists; otherwise adopt an
  // existing V2 timetable message before posting a new one.
  let board = null;
  if (state.messageId) {
    const saved = await fetchById(state.messageId);
    if (saved && isV2(saved)) board = saved;
  }
  if (!board) board = list.find(isV2) ?? null;
  // Keep one timetable board; delete leftover duplicate V2 board messages.
  for (const m of list) {
    if (m.id !== board?.id && isV2(m)) await m.delete().catch(() => {});
  }

  const sig = JSON.stringify(
    sessions.map((x) => [
      x.id,
      x.title,
      x.session_type,
      x.scheduled_at,
      x.status,
      x.hostName,
      x.hostAvatarUrl,
      x.roblox_game_link,
      x.coHostNames,
      x.helperNames,
    ]),
  );
  let changed = false;
  if (!board) {
    board = await channel.send(payload).catch((e) => {
      console.error("[Boards] Timetable: failed to post:", e?.message ?? e);
      return null;
    });
    if (board) {
      timetableSignatures.set(board.id, sig);
      changed = true;
    }
  } else if (timetableSignatures.get(board.id) !== sig) {
    const edited = await board
      .edit(payload)
      .then(() => true)
      .catch((e) => {
        console.error("[Boards] Timetable: failed to edit existing board:", e?.message ?? e);
        return false;
      });
    if (edited) {
      timetableSignatures.set(board.id, sig);
      changed = true;
    } else {
      // The board message may have been deleted between the fetch and edit.
      const stillThere = await channel.messages.fetch(board.id).catch(() => null);
      if (!stillThere) {
        board = await channel.send(payload).catch((e) => {
          console.error("[Boards] Timetable: failed to post:", e?.message ?? e);
          return null;
        });
        if (board) {
          timetableSignatures.set(board.id, sig);
          changed = true;
        }
      }
    }
  } else {
    return { ok: true, count: sessions.length, changed: false };
  }

  if (board) {
    if (state.messageId !== board.id) {
      state.messageId = board.id;
      saveTimetableState(state);
      changed = true;
    }
  } else if (state.messageId) {
    state.messageId = null;
    saveTimetableState(state);
  }

  // Remove legacy embed timetable messages (they carry the Refresh button).
  for (const m of list) {
    if (m.id === board?.id) continue;
    const legacy =
      m.author?.id === client.user.id &&
      ((m.embeds?.[0]?.title === "Training Timetable") ||
        (m.components ?? []).some((row) =>
          (row.components ?? []).some((b) => buttonId(b) === TIMETABLE_REFRESH_ID),
        ));
    if (legacy) await m.delete().catch(() => {});
  }

  console.log(
    `[Boards] Timetable updated in ${id} (${sessions.length} session${sessions.length === 1 ? "" : "s"})`,
  );
  return { ok: true, count: sessions.length, changed };
}

module.exports = {
  TIMETABLE_REFRESH_ID,
  TRAININGS_REFRESH_ID,
  fetchBoardSessions,
  buildTimetableV2,
  buildTimetableV2Payload,
  buildTimetableBoardEmbed,
  buildTimetableRow,
  buildSessionEmbed,
  buildSessionMessagePayload,
  autoUpdateBoard,
  updateTrainingsBoard,
  updateTimetableBoard,
};
