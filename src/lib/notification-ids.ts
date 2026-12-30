/**
 * The invitation-scoped notification id space. Synthesized invitation rows
 * and the device-local dismissal of an invitation's identity share one id
 * shape (`invite:<inviteId>`), keyed by the invitation's own identity so the
 * suppression survives remote-window churn, restarts and sync cycles.
 *
 * Strictly desktop-internal: these ids are never serialized to the premium
 * API. The remote contract (`RemoteNotification`) never carries them, and
 * dismissal bodies over the loopback API carry the plain invite id.
 */

const INVITE_PREFIX = "invite:";

/** The notification id of a synthesized invitation row — also the id stored
 *  when an invitation's identity is dismissed. */
export function inviteNotificationId(inviteId: string): string {
  return `${INVITE_PREFIX}${inviteId}`;
}

/** Whether an id is invitation-scoped (a synthesized row or an invitation
 *  dismissal), as opposed to a remote notification id. */
export function isInviteNotificationId(id: string): boolean {
  return id.startsWith(INVITE_PREFIX);
}

/** The invite id inside an invitation-scoped id, or null when the id is not
 *  invitation-scoped. */
export function inviteIdFromNotificationId(id: string): string | null {
  if (!isInviteNotificationId(id)) return null;
  return id.slice(INVITE_PREFIX.length);
}
