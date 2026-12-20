# 🛒 FreshWay Shopping Training

A Discord bot for FreshWay's shopping training system. This is the home of
**all** FreshWay Discord functionality - embeds, channel posting, DMs, role
management, notifications, presence, and avatar lookups. The FreshWay website
only triggers the bot through its HTTP API; it contains no Discord code.

## Setup

```bash
# Install dependencies
npm install

# Copy and fill in your bot token + IDs
cp .env.example .env

# Deploy slash commands
npm run deploy-commands

# Start the bot
npm start
```

## Development

```bash
# Auto-reload on file changes
npm run dev
```

## Environment Variables

| Variable | Required | Description |
|---|---|---|
| `DISCORD_TOKEN` | ✅ | Bot token from [Discord Developer Portal](https://discord.com/developers/applications) |
| `CLIENT_ID` | ✅ | Application client ID |
| `GUILD_ID` | ✅ | The Discord server the bot operates in |
| `OWNER_ID` | ❌ | Your Discord user ID for owner-only checks |
| `BOT_API_SECRET` | ❌ | Secret the website sends as `x-bot-secret`. API only starts when set. |
| `BOT_API_PORT` | ❌ | HTTP API port (default `3001`) |
| `SUPABASE_URL` | ✅ | FreshWay Supabase project URL (for notifications/presence data) |
| `SUPABASE_SERVICE_ROLE_KEY` | ✅ | FreshWay Supabase service role key |
| `FRESHWAY_CHANNEL_TRAININGS` | ✅ | Trainings channel ID |
| `FRESHWAY_CHANNEL_LOGS` | ✅ | Logs channel ID |
| `FRESHWAY_CHANNEL_TIMETABLE` | ❌ | Timetable channel ID |
| `FRESHWAY_CHANNEL_PUNISHMENT_LOGS` | ❌ | Punishment logs channel ID (falls back to logs) |
| `FRESHWAY_CHANNEL_ANNOUNCEMENTS` | ❌ | Announcements channel ID (monthly reports) |
| `FRESHWAY_CHANNEL_VERIFICATION` | ❌ | Verification welcome channel (defaults to `1525788502648950855`) |
| `FRESHWAY_CHANNEL_VERIFICATION_REVIEWS` | ❌ | Verification review channel (defaults to `1525794994932154449`) |
| `FRESHWAY_CHANNEL_VOTING` | ❌ | Staff-case voting channel (defaults to `1525791566919110736`) |
| `FRESHWAY_CHANNEL_MESSAGE_LOGS` | ❌ | Edited/deleted message log channel (defaults to `1525794474846982275`) |
| `FRESHWAY_CHANNEL_PUBLIC_BOARD` | ❌ | Training Board channel (trainings only) with Subscribe buttons for DM updates (defaults to `1520453406781734942`) |
| `FRESHWAY_ROLE_TRAINER` | ✅ | Certified Trainer role ID |
| `FRESHWAY_ROLE_STAFF` | ❌ | Staff role ID (command access) |
| `FRESHWAY_ROLE_MANAGEMENT` | ❌ | Management role ID (command access) |
| `FRESHWAY_ROLE_DIRECTORY` | ❌ | Directory role ID (assigned on accepted verification) |
| `FRESHWAY_ROLE_TM` | ❌ | Training Manager role ID (falls back to Management) |
| `FRESHWAY_ROLE_TRAINING_LEADERSHIP` | ❌ | Training Leadership role ID (falls back to Management) |
| `FRESHWAY_VOTE_THRESHOLD` | ❌ | Staff-case auto-resolve threshold (default `5`) |
| `FRESHWAY_PING` | ❌ | Ping used for shift/announcement mentions: `<@userId>`, `<@&roleId>`, `@everyone`, `@here`, `user:<id>` or `role:<id>`. Default is `<@1189124850913116212>` (Kgamingytch) for testing |
| `FRESHWAY_PORTAL_URL` | ❌ | FreshWay site base URL for the **View on Portal** link (default `https://freshwayroblox.com`, links to `/sessions`) |
| `TRELLO_API_KEY` | ❌ | Trello API key for the FreshWay Shopping board. Optional - if unset, read from the Supabase `bot_settings` row `trello` (`api_key`) |
| `TRELLO_TOKEN` | ❌ | Trello API token. Optional - if unset, read from the Supabase `bot_settings` row `trello` (`token`) |
| `TRELLO_LIST_ID` | ❌ | Optional list id; default `6a6b1821a44ae5ae814ea9df` ("Shifts & Trainings") or the `list_id` field in `bot_settings` |
| `TRELLO_BOARD_ID` | ❌ | Optional board id; default `6a6b17f2100a6415446f3ad4` ("FreshWay Shopping") or the `board_id` field in `bot_settings` |

## Trello setup (Supabase `bot_settings`)

Trello credentials are read at runtime: environment variables first, then the
Supabase table `bot_settings`, row `key = 'trello'`:

| Field | Value |
|---|---|
| `key` | `trello` |
| `api_key` | Trello API key |
| `token` | Trello API token |
| `list_id` | `6a6b1821a44ae5ae814ea9df` ("Shifts & Trainings") |
| `board_id` | `6a6b17f2100a6415446f3ad4` ("FreshWay Shopping") |

Run [`sql/bot_settings.sql`](sql/bot_settings.sql) once in the Supabase SQL
editor. It creates the table, turns on RLS (service role only) and makes the
`trello` row with the list and board ids. Then open **Table Editor →
bot_settings → trello** in the Supabase dashboard and fill `api_key` and
`token`. Do not commit real keys. The bot re-reads the row every minute, so a
change needs no restart. Both trainer-panel bookings and shift bookings create
cards in this same "Shifts & Trainings" list; time/type changes update the
card and cancelling the session deletes it.

## HTTP API

The FreshWay website calls these endpoints (all `POST` unless noted). Every
request must send the `x-bot-secret` header matching `BOT_API_SECRET`.

| Endpoint | Body | Purpose |
|---|---|---|
| `GET /health` | - | Liveness check |
| `GET /api/user/{discordId}` | - | Current username/global name/avatar URL |
| `/api/notify/session-created` | `{ sessionId }` | Post new-session embed to trainings |
| `/api/notify/session-status` | `{ sessionId, oldStatus, newStatus }` | Post status change |
| `/api/notify/session-deleted` | `{ sessionId, title, deletedBy }` | Log deletion |
| `/api/notify/cert-reviewed` | `{ userId, status, score, total }` | Post cert review |
| `/api/notify/punishment` | `{ targetDiscord, targetDiscordId?, type, reason, issuedBy, expiresAt? }` | DM target + post to punishment logs (returns `{ ok, dmSent }`) |
| `/api/notify/monthly-report` | `{ month, data }` | Post report to announcements |
| `/api/notify/reminders` | `{}` | Run the session-reminder sweep now (returns `{ sent, errors }`) |
| `/api/dm` | `{ discordId, title, description, color? }` | Send a DM embed |
| `/api/role` | `{ userId, roleId?, action: "add"\|"remove", guildId? }` | Add/remove trainer role (roleId defaults to trainer role) |
| `/api/presence/refresh` | `{}` | Recompute and set bot activity (scheduled-session count) |
| `/api/timetable/post` | `{ channelId? }` | Post the training timetable (embed + buttons) to the timetable channel |

## Live boards (auto-updating)

Both the **trainings** channel and the **timetable** channel show a single
self-updating message (a "board") that lists the upcoming sessions and is
refreshed **every 20 seconds** by the scheduler. Boards only edit their
message when the content actually changed, so nothing is spammed.

- **Trainings board** - a header message ("Upcoming Training Sessions",
  nothing else) with the **Refresh** button on its own row under it, then
  **one message per session** (host, time, game, Co-Hosts, Helpers) so each
  session's **Manage** button sits directly under its own embed. Discord
  renders all buttons below every embed in a message, so each session gets
  its own message. Creating/deleting a session, or someone joining/leaving,
  updates the board immediately (including the Co-Hosts / Helpers lines).
- **Timetable board** - full schedule with a **Refresh** button and a
  **View on Portal** link to `FRESHWAY_PORTAL_URL` (`/sessions`, defaults to
  https://freshwayroblox.com).

Host Roblox avatars show as thumbnails on the trainings, timetable and public
board session cards. The trainings-channel board is the **shift board** and
shows shifts only; trainings do not appear there. New shifts ping
`FRESHWAY_PING` when first posted to the shift board. Trainings never ping.

Session lifecycle notices (status changes, deletions) are logged to the
**logs** channel, not the trainings channel.

- **Training Board** (public board) - the training board in its own channel
  (default `1520453406781734942`). Shows **trainings only**, with the
  "Training Board" header and per-session Subscribe buttons. Subscribers get
  a DM whenever a training is added, changes status (pending / scheduled /
  ongoing / completed / cancelled), or is removed. Subscriptions and the
  board message id persist across restarts (`data/public-board.json`).
  Refreshed every 20 seconds together with the other boards.

The shift board and training board edit their existing messages in place,
including after a restart. Their message ids persist in
`data/shift-board.json` and `data/public-board.json`. The timetable board does
the same with `data/timetable-board.json`. If a board message was deleted, the
bot posts a new one and saves its new id.

## Scheduled tasks

- **Live boards** (trainings + timetable) refresh every 20 seconds.
- **Presence** refreshes every 30 minutes with live metrics from Supabase.
- **Session reminders** (DM to hosts of sessions starting within an hour) run
  every 15 minutes.

## Slash commands

- `/ping` - latency check
- `/announce <title> <description> [channel]` - post a FreshWay embed (Trainer/Staff/Management). Posts to the trainings channel ping `FRESHWAY_PING`
- `/punish <user> <type> <reason>` - issue a punishment (Trainer/Staff/Management)
- `/timetable` - post (or refresh) the training schedule board in the timetable channel (with a **View on Portal** link to `FRESHWAY_PORTAL_URL`). With no sessions it just says no sessions are scheduled.
- `/verify-setup` - post the Training Division verification welcome embed to the verification channel (Trainer/Staff/Management)
- `/book` - book a training session or shift. Opens a **booking-type select menu** (labels from `config.booking.types` in `src/config.js`: Training, Security, Store Colleague, Shift, Promotion Shift) and a **Cancel** button; picking a type opens the booking **modal** (title, when, game link, description, max participants). The session is created straight into Supabase (same system as the portal, host = you), synced to the **Trello board** as a card, and appears on the trainings board with a **Manage** button (Trainer/Staff/Management)
- `/voting` - open a staff case for a Training Leadership vote (TM only)
- `/punishment-issue` - coming soon (formats still being worked on)
- `/trial-referral` - unavailable at the moment

Each session on the trainings board has a **Manage** button that opens a
for-your-eyes-only message with **Join as Co-Host** / **Join as Helper**
buttons - or a **Leave** button when you have already joined. Joining and
leaving register directly in Supabase: the Discord id is resolved to a
profile (Roblox name + staff status), the signup is written to
`training_session_signups`, the session's co-host/helper arrays are updated,
and the session host is notified via DM.

## Training Division features

**Verification** - a welcome embed with a **Verify & Authorization** button
lives in the verification channel (auto-posted on startup if missing).
Clicking it opens the application form (name/Roblox/Discord, invited by,
requested rank, proof). Submissions are posted to the review channel with the
proof and **Accept / Fail** buttons, pinging Training Leadership. Accepted
requests get their requested rank role (Trainer or Directory) and the user is
DM'd. Users with a request under review cannot submit another one.

**Staff cases (/voting)** - TM-only. Opens a form (reported person, reason,
proof), posts a case embed to the voting channel with **✅ Support** /
**❌ Decline** buttons and a live vote tally, creates an automatic discussion
thread pinging Training Leadership, and gives leadership **Accept** /
**Close the thread & deny it** buttons. When either side reaches
`FRESHWAY_VOTE_THRESHOLD` votes the case auto-resolves according to public
opinion and the embed color updates.

**Message logs** - edited and deleted messages (including bulk deletes) are
logged to the message logs channel.

## Scheduled tasks

Slash commands are **synced automatically on every start** (guild-scoped when
`GUILD_ID` is set), so there's no need to run `npm run deploy-commands` after
pulling.

## Project Structure

```
src/
├── index.js              # Entry point
├── config.js             # Bot configuration (channels, roles, colors, API)
├── deploy-commands.js    # Slash command registration
├── commands/             # Slash commands
│   ├── ping.js
│   ├── announce.js
│   ├── punish.js
│   ├── timetable.js
│   ├── verify.js
│   ├── book.js
│   ├── voting.js
│   ├── punishment-issue.js
│   └── trial-referral.js
├── events/               # Discord events
│   ├── ready.js          # Validates config, starts API + schedulers
│   ├── interactionCreate.js
│   ├── messageUpdate.js  # Edited-message logging
│   ├── messageDelete.js  # Deleted-message logging
│   ├── messageDeleteBulk.js

└── lib/                  # FreshWay bot functions
    ├── embeds.js         # FreshWay embed builder (green, > lines, footer)
    ├── channels.js       # Channel posting (trainings/logs/timetable/...)
    ├── dms.js            # DM sending
    ├── roles.js          # Role add/remove
    ├── notifications.js  # All notification templates (session, cert, punishment, reports, reminders)
    ├── presence.js       # Bot activity with live metrics from Supabase
    ├── avatar.js         # Discord user profile/avatar lookups
    ├── verification.js   # Training Division verification flow
    ├── voting.js         # Staff-case voting system
    ├── supabase.js       # Supabase client for live data
    ├── guards.js         # Role checks for commands
    ├── scheduler.js      # Recurring tasks (presence, reminders)
    └── api.js            # HTTP API the website calls
```

## Troubleshooting

- **Node.js 20** works - `ws` is bundled as the WebSocket transport for
  supabase-js (which needs one on runtimes without a native WebSocket).
  supabase-js recommends Node 22+.

## License

MIT
