// [person]
// Roblox avatar lookup - resolves a FreshWay profile id to a Roblox avatar
// headshot URL for shift embeds and boards.
//
// Lookup order:
//   1. roblox_accounts.avatar_url (already synced by the FreshWay website)
//   2. Roblox thumbnails API by roblox_accounts.roblox_id
//   3. Roblox username -> id lookup, then the thumbnails API
//
// Every result is cached. Null results are cached for a short time so a
// temporary Roblox outage does not hide avatars for 30 minutes.

const AVATAR_TTL_MS = 30 * 60 * 1000;
const AVATAR_MISS_TTL_MS = 3 * 60 * 1000;
const avatarCache = new Map(); // profile id -> { v, t }
const robloxIdCache = new Map(); // username -> { v, t }

const ROBLOX_HEADERS = { "User-Agent": "FreshWayShoppingBot/1.0" };

function cacheGet(map, key) {
  const hit = map.get(key);
  if (!hit) return undefined;
  const ttl = hit.ttl ?? AVATAR_TTL_MS;
  if (Date.now() - hit.t < ttl) return hit.v;
  map.delete(key);
  return undefined;
}

function cacheSet(map, key, value, ttl) {
  map.set(key, { v: value, t: Date.now(), ttl });
}

function robloxFetch(url, options = {}) {
  // A fresh timeout signal per request. Reusing one AbortSignal.timeout()
  // from module load makes every request fail after 8 seconds of uptime.
  return fetch(url, {
    ...options,
    headers: { ...ROBLOX_HEADERS, ...(options.headers ?? {}) },
    signal: AbortSignal.timeout(8000),
  });
}

/** Resolve a Roblox username to a Roblox user id (cached). */
async function robloxUserIdForUsername(username) {
  if (!username) return null;
  const cached = cacheGet(robloxIdCache, username);
  if (cached !== undefined) return cached;
  let id = null;
  try {
    const res = await robloxFetch("https://users.roblox.com/v1/usernames/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ usernames: [username], excludeBannedUsers: false }),
    });
    if (res.ok) {
      const json = await res.json();
      id = json?.data?.[0]?.id ?? null;
    }
  } catch (e) {
    console.warn("[RobloxAvatar] Username lookup failed:", e?.message ?? e);
  }
  if (id !== null) cacheSet(robloxIdCache, username, id);
  return id;
}

/** Get the Roblox headshot image URL for a Roblox user id. */
async function headshotForRobloxId(robloxId) {
  if (!robloxId) return null;
  try {
    const res = await robloxFetch(
      `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${encodeURIComponent(robloxId)}&size=150x150&format=Png&isCircular=false`,
    );
    if (!res.ok) return null;
    const json = await res.json();
    const first = json?.data?.[0];
    if (!first?.imageUrl) return null;
    if (first.state && first.state !== "Completed") return null;
    return first.imageUrl;
  } catch (e) {
    console.warn("[RobloxAvatar] Thumbnail lookup failed:", e?.message ?? e);
    return null;
  }
}

/**
 * Resolve the Roblox avatar headshot URL for a FreshWay profile id.
 * `sb` is the Supabase service client. Returns null when unavailable.
 */
async function getRobloxAvatarForProfile(sb, profileId) {
  if (!sb || !profileId) return null;
  const cached = cacheGet(avatarCache, profileId);
  if (cached !== undefined) return cached;

  let url = null;
  let transientError = false;
  try {
    const { data } = await sb
      .from("roblox_accounts")
      .select("roblox_id, roblox_username, avatar_url")
      .eq("user_id", profileId)
      .maybeSingle();

    if (data?.avatar_url) {
      url = data.avatar_url;
    } else if (data) {
      let robloxId = data.roblox_id ?? null;
      if (!robloxId && data.roblox_username) {
        robloxId = await robloxUserIdForUsername(data.roblox_username);
      }
      if (robloxId) url = await headshotForRobloxId(robloxId);
    }
  } catch (e) {
    transientError = true;
    console.warn("[RobloxAvatar] Lookup failed:", e?.message ?? e);
  }

  // Do not cache transient failures for long; only cache successful or
  // genuinely-missing results briefly.
  if (url || !transientError) {
    cacheSet(avatarCache, profileId, url ?? null, url ? AVATAR_TTL_MS : AVATAR_MISS_TTL_MS);
  }
  return url;
}

module.exports = {
  getRobloxAvatarForProfile,
  robloxUserIdForUsername,
  headshotForRobloxId,
};
