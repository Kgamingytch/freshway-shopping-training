// [pin]
// Trello sync - creates, updates and deletes a booking card on the FreshWay
// Trello board so sessions booked via /book appear there exactly like
// sessions created on the portal / in the FreshWay Shopping Roblox game.
// Mirrors the game's Trello setup (card shape + desc format, including the
// "Site Session ID" line used to find cards).
//
// Settings are read at runtime, never hard-coded:
//   1. Environment variables first: TRELLO_API_KEY, TRELLO_TOKEN,
//      TRELLO_LIST_ID, TRELLO_BOARD_ID (one shared key/token pair for the
//      "FreshWay Shopping" board).
//   2. Otherwise from Supabase table `bot_settings`, row `key = 'trello'`:
//        api_key, token, list_id, board_id
//      (edit the row in the Supabase dashboard - no bot restart needed,
//      the bot re-reads it every minute).
//
// The list and board ids default to the "Shifts & Trainings" list on the
// "FreshWay Shopping" board when neither env nor the settings row has them.
// Both trainer-panel bookings and shift bookings use this same list.

const { getSupabase } = require("./supabase");

const SETTINGS_TABLE = "bot_settings";
const SETTINGS_KEY = "trello";
const DEFAULT_LIST_ID = "6a6b1821a44ae5ae814ea9df"; // Shifts & Trainings
const DEFAULT_BOARD_ID = "6a6b17f2100a6415446f3ad4"; // FreshWay Shopping

const CONFIG_TTL_MS = 60 * 1000;
const CONFIG_RETRY_MS = 15 * 1000;

let configCache = null; // { value, expiresAt }
let settingsWarned = false;

function clean(value) {
  return typeof value === "string" ? value.trim() : "";
}

function pick(row, names) {
  for (const name of names) {
    const v = clean(row?.[name]);
    if (v) return v;
  }
  return "";
}

/** Read the `trello` row from Supabase bot_settings (null when unavailable). */
async function loadSettingsRow() {
  const sb = getSupabase();
  if (!sb) return null;
  try {
    const { data, error } = await sb
      .from(SETTINGS_TABLE)
      .select("*")
      .eq("key", SETTINGS_KEY)
      .maybeSingle();
    if (error) {
      if (!settingsWarned) {
        settingsWarned = true;
        console.warn(
          `[Trello] Could not read Supabase ${SETTINGS_TABLE} row "${SETTINGS_KEY}": ${error.message}`,
        );
      }
      return null;
    }
    settingsWarned = false;
    return data ?? null;
  } catch (e) {
    if (!settingsWarned) {
      settingsWarned = true;
      console.warn(`[Trello] Could not read Supabase ${SETTINGS_TABLE}:`, e?.message ?? e);
    }
    return null;
  }
}

/**
 * Resolve the effective Trello config: env first, Supabase settings row as
 * fallback. Cached for a minute (or a few seconds when still unconfigured
 * so a newly filled row is picked up quickly). Never logs secrets.
 */
async function getTrelloConfig({ force = false } = {}) {
  const now = Date.now();
  if (!force && configCache && now < configCache.expiresAt) return configCache.value;

  const row = await loadSettingsRow();
  const apiKey = clean(process.env.TRELLO_API_KEY) || pick(row, ["api_key", "trello_api_key"]);
  const token = clean(process.env.TRELLO_TOKEN) || pick(row, ["token", "trello_token"]);
  const listId =
    clean(process.env.TRELLO_LIST_ID) ||
    pick(row, ["list_id", "trello_list_id"]) ||
    DEFAULT_LIST_ID;
  const boardId =
    clean(process.env.TRELLO_BOARD_ID) ||
    pick(row, ["board_id", "trello_board_id"]) ||
    DEFAULT_BOARD_ID;
  const configured = Boolean(apiKey && token);

  const value = { apiKey, token, listId, boardId, configured };
  configCache = { value, expiresAt: now + (configured ? CONFIG_TTL_MS : CONFIG_RETRY_MS) };
  return value;
}

function loggableUrl(path) {
  return `https://api.trello.com/1${path}?key=***&token=***`;
}

/** Call the Trello REST API. Returns parsed JSON; throws on HTTP errors. */
async function trelloRequest(method, path, params = {}) {
  const config = await getTrelloConfig();
  if (!config.configured) throw new Error("Trello not configured");

  const query = new URLSearchParams({ key: config.apiKey, token: config.token });
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") query.set(k, String(v));
  }
  const url = `https://api.trello.com/1${path}?${query.toString()}`;
  if (method !== "GET") {
    console.log(`[Trello] ${method} ${path}`, loggableUrl(path));
  }
  const res = await fetch(url, { method, signal: AbortSignal.timeout(10000) });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`Trello ${method} ${path} ${res.status}: ${txt.slice(0, 200)}`);
  }
  if (res.status === 204) return null;
  return res.json().catch(() => null);
}

/** Build the Trello card name/desc/due from a booking payload. */
function buildCardFields({ sessionId, title, hostName, gameLink, description, scheduledAt, sessionType }) {
  const descLines = [];
  if (hostName) descLines.push(`Host: ${hostName}`);
  if (sessionType) descLines.push(`Type: ${sessionType}`);
  if (gameLink) descLines.push(`Game: ${gameLink}`);
  if (description) descLines.push(`\n${description}`);
  descLines.push(`\nSite Session ID: ${sessionId}`);

  const fields = {
    name: "[Training] " + title,
    desc: descLines.join("\n"),
  };
  if (scheduledAt) fields.due = scheduledAt;
  return fields;
}

/** Find the Trello card for a session by its "Site Session ID" line. */
async function findSessionCard(sessionId) {
  if (!sessionId) return null;
  const config = await getTrelloConfig();
  if (!config.configured) throw new Error("Trello not configured");
  const cards = await trelloRequest("GET", `/lists/${config.listId}/cards`, {
    fields: "id,name,desc,due",
  });
  if (!Array.isArray(cards)) return null;
  return (
    cards.find(
      (c) => typeof c?.desc === "string" && c.desc.includes(`Site Session ID: ${sessionId}`),
    ) ?? null
  );
}

/** Shared guard for card operations: return config or a "not configured" result. */
async function configuredOrWarn() {
  const config = await getTrelloConfig();
  if (!config.configured) {
    console.warn(
      `[Trello] Not configured - set TRELLO_API_KEY / TRELLO_TOKEN, or fill the Supabase ${SETTINGS_TABLE} row "${SETTINGS_KEY}" (api_key, token). Skipping card sync.`,
    );
    return null;
  }
  return config;
}

/**
 * Create a Trello card for a booking. Best-effort: never throws,
 * returns { ok } so callers can ignore failures.
 */
async function createSessionCard(payload) {
  const config = await configuredOrWarn();
  if (!config) return { ok: false, error: "Trello not configured" };
  try {
    const fields = buildCardFields(payload);
    const params = { idList: config.listId, idBoard: config.boardId, ...fields };
    const card = await trelloRequest("POST", "/cards", params);
    console.log(`[Trello] Card created for session ${payload.sessionId}: ${card?.id ?? "?"}`);
    return { ok: true, card };
  } catch (e) {
    console.error("[Trello] Failed to create card:", e?.message ?? e);
    return { ok: false, error: e?.message ?? "Failed" };
  }
}

/**
 * Update the Trello card for a booking (or create it when missing).
 * Best-effort: never throws.
 */
async function updateSessionCard(payload) {
  const config = await configuredOrWarn();
  if (!config) return { ok: false, error: "Trello not configured" };
  try {
    const existing = await findSessionCard(payload.sessionId);
    if (!existing) return createSessionCard(payload);
    const fields = buildCardFields(payload);
    const card = await trelloRequest("PUT", `/cards/${existing.id}`, fields);
    console.log(`[Trello] Card updated for session ${payload.sessionId}: ${existing.id}`);
    return { ok: true, card: card ?? existing, updated: true };
  } catch (e) {
    console.error("[Trello] Failed to update card:", e?.message ?? e);
    return { ok: false, error: e?.message ?? "Failed" };
  }
}

/** Delete the Trello card for a booking (if one exists). Best-effort. */
async function deleteSessionCard(sessionId) {
  const config = await configuredOrWarn();
  if (!config) return { ok: false, error: "Trello not configured" };
  try {
    const existing = await findSessionCard(sessionId);
    if (!existing) return { ok: true, deleted: false };
    await trelloRequest("DELETE", `/cards/${existing.id}`);
    console.log(`[Trello] Card deleted for session ${sessionId}: ${existing.id}`);
    return { ok: true, deleted: true };
  } catch (e) {
    console.error("[Trello] Failed to delete card:", e?.message ?? e);
    return { ok: false, error: e?.message ?? "Failed" };
  }
}

module.exports = {
  SETTINGS_TABLE,
  SETTINGS_KEY,
  DEFAULT_LIST_ID,
  DEFAULT_BOARD_ID,
  getTrelloConfig,
  buildCardFields,
  findSessionCard,
  createSessionCard,
  updateSessionCard,
  deleteSessionCard,
};
