// [pin]
// Trello sync - creates, updates and deletes a training-session card on the
// FreshWay Trello board so sessions booked via /training-booking appear
// there exactly like sessions created on the portal. Mirrors the portal's
// src/lib/training/trello.ts (card shape + desc format, including the
// "Site Session ID" line used to find cards).
//
// Configure TRELLO_API_KEY and TRELLO_TOKEN in the environment
// (TRELLO_BOARD_ID is optional - the sessions list id is fixed).

const SESSIONS_LIST_ID = "6a4139fc5d8dbacc8488dd22";

function trelloCreds() {
  const key = process.env.TRELLO_API_KEY?.trim();
  const token = process.env.TRELLO_TOKEN?.trim();
  if (!key || !token) return null;
  return { key, token };
}

function loggableUrl(path, params) {
  const safe = new URLSearchParams(params);
  if (safe.has("key")) safe.set("key", "***");
  if (safe.has("token")) safe.set("token", "***");
  return `https://api.trello.com/1${path}?${safe.toString()}`;
}

/** Call the Trello REST API. Returns parsed JSON; throws on HTTP errors. */
async function trelloRequest(method, path, params = {}) {
  const creds = trelloCreds();
  if (!creds) throw new Error("Trello not configured");

  const query = new URLSearchParams({ key: creds.key, token: creds.token });
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") query.set(k, String(v));
  }
  const url = `https://api.trello.com/1${path}?${query.toString()}`;
  if (method !== "GET") {
    console.log(`[Trello] ${method} ${path}`, loggableUrl(path, Object.fromEntries(query)));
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
  const cards = await trelloRequest("GET", `/lists/${SESSIONS_LIST_ID}/cards`, {
    fields: "id,name,desc,due",
  });
  if (!Array.isArray(cards)) return null;
  return (
    cards.find(
      (c) => typeof c?.desc === "string" && c.desc.includes(`Site Session ID: ${sessionId}`),
    ) ?? null
  );
}

/**
 * Create a Trello card for a training session. Best-effort: never throws,
 * returns { ok } so callers can ignore failures.
 */
async function createSessionCard(payload) {
  if (!trelloCreds()) {
    console.warn("[Trello] TRELLO_API_KEY / TRELLO_TOKEN not set - skipping card creation");
    return { ok: false, error: "Trello not configured" };
  }
  try {
    const fields = buildCardFields(payload);
    const params = { idList: SESSIONS_LIST_ID, ...fields };
    const boardId = process.env.TRELLO_BOARD_ID?.trim();
    if (boardId) params.idBoard = boardId;
    const card = await trelloRequest("POST", "/cards", params);
    console.log(`[Trello] Card created for session ${payload.sessionId}: ${card?.id ?? "?"}`);
    return { ok: true, card };
  } catch (e) {
    console.error("[Trello] Failed to create card:", e?.message ?? e);
    return { ok: false, error: e?.message ?? "Failed" };
  }
}

/**
 * Update the Trello card for a session (or create it when missing).
 * Best-effort: never throws.
 */
async function updateSessionCard(payload) {
  if (!trelloCreds()) {
    return { ok: false, error: "Trello not configured" };
  }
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

/** Delete the Trello card for a session (if one exists). Best-effort. */
async function deleteSessionCard(sessionId) {
  if (!trelloCreds()) return { ok: false, error: "Trello not configured" };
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
  SESSIONS_LIST_ID,
  buildCardFields,
  findSessionCard,
  createSessionCard,
  updateSessionCard,
  deleteSessionCard,
};
