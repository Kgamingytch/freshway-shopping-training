-- Bot settings table (FreshWay Discord bot).
-- Run this once in the Supabase SQL editor, then open Table Editor ->
-- bot_settings -> row key = 'trello' and paste your Trello API key and
-- token into the api_key and token fields. Do not commit real values.
--
-- The bot reads env vars first (TRELLO_API_KEY, TRELLO_TOKEN,
-- TRELLO_LIST_ID, TRELLO_BOARD_ID) and falls back to this row.
-- It re-reads the row every minute, so a change here needs no restart.

create table if not exists public.bot_settings (
  key text primary key,
  api_key text,
  token text,
  list_id text,
  board_id text,
  updated_at timestamptz not null default now()
);

-- Only the service role (the bot) needs access. Keep RLS on with no public
-- policies so the Trello secrets are never readable from the website/browser.
alter table public.bot_settings enable row level security;

-- Row used by the bot. list_id = "Shifts & Trainings" on the
-- "FreshWay Shopping" board. Fill api_key and token in the dashboard.
insert into public.bot_settings (key, list_id, board_id)
values ('trello', '6a6b1821a44ae5ae814ea9df', '6a6b17f2100a6415446f3ad4')
on conflict (key) do nothing;
