// [document]
// Booking flow (the /book command).
//
// The command opens an ephemeral message with a booking-type select menu
// and a Cancel button. The type labels live in one list (config.booking.types)
// so they are easy to rename. Choosing a type opens the booking modal (title,
// when, game link, description, max participants). On submit the session is
// created in Supabase, synced to Trello, and the live boards are refreshed -
// the same system the portal uses.

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require("discord.js");
const { getSupabase } = require("./supabase");
const { notifySessionCreated } = require("./notifications");
const { createSessionCard } = require("./trello");
const config = require("../config");

// The one list of booking type labels. Edit config.booking.types to rename.
const SESSION_TYPES = config.booking.types;

const BOOKING_SELECT_ID = "booking_type_select";
const BOOKING_CANCEL_ID = "booking_cancel";
const BOOKING_MODAL_ID = "booking_modal"; // actual id is `booking_modal:<type>`

/** Action rows for the booking prompt: select menu + cancel button (separate rows, because a select menu fills its row). */
function buildBookingRows() {
  const select = new StringSelectMenuBuilder()
    .setCustomId(BOOKING_SELECT_ID)
    .setPlaceholder("Choose a booking type")
    .addOptions(SESSION_TYPES.map((t) => ({ label: t, value: t })));
  const cancel = new ButtonBuilder()
    .setCustomId(BOOKING_CANCEL_ID)
    .setLabel("Cancel")
    .setStyle(ButtonStyle.Secondary);
  return [
    new ActionRowBuilder().addComponents(select),
    new ActionRowBuilder().addComponents(cancel),
  ];
}

/** Build the booking modal; the session type rides in the custom id. */
function buildBookingModal(sessionType) {
  const modal = new ModalBuilder()
    .setCustomId(`${BOOKING_MODAL_ID}:${sessionType}`)
    .setTitle(`Book a ${sessionType}`);

  const title = new TextInputBuilder()
    .setCustomId("b_title")
    .setLabel("Session title")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(100);
  const when = new TextInputBuilder()
    .setCustomId("b_when")
    .setLabel("Date and time (e.g. 2026-08-25 18:00 UTC)")
    .setStyle(TextInputStyle.Short)
    .setRequired(false);
  const gameLink = new TextInputBuilder()
    .setCustomId("b_game_link")
    .setLabel("Roblox game link")
    .setStyle(TextInputStyle.Short)
    .setRequired(false);
  const description = new TextInputBuilder()
    .setCustomId("b_description")
    .setLabel("Short description")
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(false)
    .setMaxLength(500);
  const max = new TextInputBuilder()
    .setCustomId("b_max")
    .setLabel("Max participants (a number)")
    .setStyle(TextInputStyle.Short)
    .setRequired(false);

  modal.addComponents(
    new ActionRowBuilder().addComponents(title),
    new ActionRowBuilder().addComponents(when),
    new ActionRowBuilder().addComponents(gameLink),
    new ActionRowBuilder().addComponents(description),
    new ActionRowBuilder().addComponents(max),
  );
  return modal;
}

/** Recover the session type from the modal custom id. */
function typeFromModalCustomId(customId) {
  const t = customId.slice(BOOKING_MODAL_ID.length + 1);
  return SESSION_TYPES.includes(t) ? t : SESSION_TYPES[0];
}

/** Select handler: validate the type and open the booking modal. */
async function handleBookingSelect(interaction) {
  const sessionType = interaction.values?.[0];
  if (!sessionType || !SESSION_TYPES.includes(sessionType)) {
    return interaction.reply({
      content: "Invalid booking type selected.",
      flags: MessageFlags.Ephemeral,
    });
  }
  await interaction.showModal(buildBookingModal(sessionType));
}

/** Cancel button: close the ephemeral booking prompt. */
async function handleBookingCancel(interaction) {
  await interaction.update({
    content: "Booking cancelled.",
    embeds: [],
    components: [],
  });
}

/** Modal submit: create the session and refresh the boards. */
async function handleBookingModal(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const title = interaction.fields.getTextInputValue("b_title").trim();
  if (!title) {
    return interaction.editReply({ content: "A session title is required." });
  }

  const sb = getSupabase();
  if (!sb) {
    return interaction.editReply({ content: "Supabase is not configured on this bot - cannot create sessions." });
  }

  const whenRaw = interaction.fields.getTextInputValue("b_when").trim();
  const gameLink = interaction.fields.getTextInputValue("b_game_link").trim();
  const description = interaction.fields.getTextInputValue("b_description").trim();
  const maxRaw = interaction.fields.getTextInputValue("b_max").trim();

  let scheduledAt = null;
  if (whenRaw) {
    const parsed = new Date(whenRaw);
    if (!Number.isNaN(parsed.getTime())) scheduledAt = parsed.toISOString();
  }

  let maxParticipants = null;
  if (maxRaw) {
    const n = parseInt(maxRaw, 10);
    if (Number.isFinite(n) && n >= 1) maxParticipants = n;
  }

  // Host defaults to the user who booked it.
  let hostUserId = null;
  let hostName = "";
  try {
    const { data: profile } = await sb
      .from("profiles")
      .select("id, discord_username")
      .eq("discord_id", interaction.user.id)
      .maybeSingle();
    hostUserId = profile?.id ?? null;
    if (hostUserId) {
      const { data: roblox } = await sb
        .from("roblox_accounts")
        .select("roblox_username")
        .eq("user_id", hostUserId)
        .maybeSingle();
      hostName = roblox?.roblox_username ?? profile?.discord_username ?? "";
    }
  } catch (e) {
    console.error("[Booking] Failed to resolve host profile:", e?.message ?? e);
  }

  if (!hostUserId) {
    return interaction.editReply({
      content:
        "Your Discord account is not linked to a FreshWay profile - link it on the FreshWay site first so you can host and manage the session.",
    });
  }

  const sessionType = typeFromModalCustomId(interaction.customId);

  let session = null;
  let error = null;
  try {
    const result = await sb
      .from("training_sessions")
      .insert({
        title,
        session_type: sessionType,
        host_user_id: hostUserId,
        description: description || null,
        roblox_game_link: gameLink || null,
        scheduled_at: scheduledAt,
        max_participants: maxParticipants,
        status: "scheduled",
      })
      .select("id, title, scheduled_at")
      .single();
    session = result.data;
    error = result.error;
  } catch (e) {
    error = e;
  }

  if (error || !session) {
    return interaction.editReply({
      content: `Failed to create the session: ${error?.message ?? "unknown error"}`,
    });
  }

  // Sync the new session to the Trello board (best effort, same card shape
  // as the portal so cards can be found by "Site Session ID").
  const trelloResult = await createSessionCard({
    sessionId: session.id,
    title,
    hostName,
    gameLink: gameLink || null,
    description: description || null,
    scheduledAt,
    sessionType,
  });
  if (!trelloResult.ok && trelloResult.error !== "Trello not configured") {
    console.warn(`[Booking] Trello card was not created: ${trelloResult.error}`);
  }

  await notifySessionCreated(interaction.client, session.id);

  await interaction.editReply({
    content: `Session booked - **${session.title}** (${sessionType})${scheduledAt ? ` at ${new Date(scheduledAt).toLocaleString()}` : " (unscheduled)"}. It's now on the trainings board.`,
  });
}

module.exports = {
  SESSION_TYPES,
  BOOKING_SELECT_ID,
  BOOKING_CANCEL_ID,
  BOOKING_MODAL_ID,
  buildBookingRows,
  buildBookingModal,
  handleBookingSelect,
  handleBookingCancel,
  handleBookingModal,
};
