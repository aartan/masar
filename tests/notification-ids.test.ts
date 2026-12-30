import { describe, expect, it } from "vitest";

import {
  inviteIdFromNotificationId,
  inviteNotificationId,
  isInviteNotificationId,
} from "@/lib/notification-ids";

describe("notification id space", () => {
  it("round-trips invitation-scoped ids", () => {
    expect(inviteNotificationId("inv-1")).toBe("invite:inv-1");
    expect(inviteIdFromNotificationId("invite:inv-1")).toBe("inv-1");
    expect(isInviteNotificationId("invite:inv-1")).toBe(true);
  });

  it("distinguishes remote notification ids from invitation-scoped ids", () => {
    expect(isInviteNotificationId("n-1")).toBe(false);
    expect(isInviteNotificationId("invite:")).toBe(true);
    expect(inviteIdFromNotificationId("n-1")).toBe(null);
    expect(inviteIdFromNotificationId("")).toBe(null);
  });

  it("is stable for the same invitation identity", () => {
    expect(inviteNotificationId("inv-7")).toBe(inviteNotificationId("inv-7"));
  });
});
