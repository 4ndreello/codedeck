/**
 * Session ids CodeDeck prints back as resume hints: Claude UUIDs and
 * opencode `ses_` ids (probe-session-id-2026-09-07). One check so the
 * farewell and the sidecar cleanup agree on what counts as an id.
 *
 * Its own module so `usage`, which the statusline runs every two seconds,
 * can check ids without loading the open runtime.
 */
export const SESSION_ID_PATTERN = /^(?:[0-9a-fA-F-]{8,}|ses_[A-Za-z0-9]{16,})$/;
