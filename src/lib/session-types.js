// Classification helpers for session types.
//
// Booking types live in config.booking.types. Current labels are Training,
// Security, Store Colleague, Shift and Promotion Shift. Older bookings used
// names like "Store Colleague Training", "Security Guard Training",
// "Store Shift" and "Promotional Shift".
//
//   - Training board: trainings only (types that contain "training")
//   - Shift board: shifts only (types that contain "shift", plus the
//     Security and Store Colleague shift labels)

const SHIFT_ALIASES = new Set(["security", "store colleague"]);

function typeText(session) {
  return String(session?.session_type ?? "").trim().toLowerCase();
}

function isTraining(session) {
  return typeText(session).includes("training");
}

function isShift(session) {
  const type = typeText(session);
  return type.includes("shift") || SHIFT_ALIASES.has(type);
}

module.exports = { isTraining, isShift };
