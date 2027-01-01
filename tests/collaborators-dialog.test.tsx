// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CollaboratorsDialog } from "@/components/project/collaborators-dialog";
import { avatarColorForUserId } from "@/lib/avatar-colors";

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn() }));

vi.mock("@/lib/client-api", () => ({
  api: (...args: unknown[]) => apiMock(...args),
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));

interface TestMember {
  userId: string;
  name: string;
  email: string;
  role: string;
  imageUrl?: string | null;
}

function membersPayload(members: TestMember[], currentUserId: string) {
  return { members, currentUserId };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function isDisabled(button: HTMLElement): boolean {
  return (button as HTMLButtonElement).disabled;
}

const OWNER = { userId: "me", name: "Ada Lovelace", email: "ada@example.test", role: "owner" };
const EDITOR = { userId: "bob", name: "Bob Builder", email: "bob@example.test", role: "editor" };

beforeEach(() => {
  apiMock.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("CollaboratorsDialog", () => {
  it("renders member avatars with coloured initials and normalised image paths", async () => {
    class LoadedImage {
      complete = true;
      naturalWidth = 1;
      src = "";
      addEventListener() {}
      removeEventListener() {}
    }
    vi.stubGlobal("Image", LoadedImage);
    apiMock.mockResolvedValueOnce(
      membersPayload(
        [
          { ...OWNER, imageUrl: null },
          { ...EDITOR, imageUrl: "/v1/images/bob-avatar" },
        ],
        "me",
      ),
    );

    render(
      <CollaboratorsDialog
        projectId="p1"
        projectName="Shared"
        open
        onOpenChange={() => undefined}
        onChanged={vi.fn()}
      />,
    );
    await screen.findByText("Bob Builder");

    const ownerAvatar = screen.getByRole("img", { name: "Ada Lovelace" });
    const fallback = ownerAvatar.querySelector('[data-slot="avatar-fallback"]');
    expect(fallback?.textContent).toBe("AL");
    expect(fallback?.getAttribute("class")).toContain(
      avatarColorForUserId(OWNER.userId).background,
    );
    expect(fallback?.getAttribute("class")).toContain("text-white");
    expect(document.querySelector("img")?.getAttribute("src")).toBe("/api/images/bob-avatar");
  });

  it("gives different members distinct fallback colours", async () => {
    apiMock.mockResolvedValueOnce(membersPayload([OWNER, EDITOR], "me"));
    render(
      <CollaboratorsDialog
        projectId="p1"
        projectName="Shared"
        open
        onOpenChange={() => undefined}
        onChanged={vi.fn()}
      />,
    );
    await screen.findByText("Bob Builder");

    const fallbackClass = (name: string) =>
      screen
        .getByRole("img", { name })
        .querySelector('[data-slot="avatar-fallback"]')
        ?.getAttribute("class") ?? "";
    expect(fallbackClass("Ada Lovelace")).toContain(avatarColorForUserId(OWNER.userId).background);
    expect(fallbackClass("Bob Builder")).toContain(avatarColorForUserId(EDITOR.userId).background);
    expect(fallbackClass("Ada Lovelace")).not.toBe(fallbackClass("Bob Builder"));
  });

  it("shows a per-member pending state while removing and updates the list without refetching", async () => {
    const membersFetch = deferred<ReturnType<typeof membersPayload>>();
    const removal = deferred<{ ok: boolean }>();
    apiMock.mockReturnValueOnce(membersFetch.promise);
    apiMock.mockReturnValueOnce(removal.promise);

    render(
      <CollaboratorsDialog
        projectId="p1"
        projectName="Shared"
        open
        onOpenChange={() => undefined}
        onChanged={vi.fn()}
      />,
    );
    await act(async () => {
      membersFetch.resolve(membersPayload([OWNER, EDITOR], "me"));
    });
    await screen.findByText("Bob Builder");

    // Other controls stay usable while one member is being removed.
    const emailInput = screen.getByRole("textbox", { name: "Invitee email" });
    fireEvent.change(emailInput, { target: { value: "new@example.test" } });
    const inviteButton = screen.getByRole("button", { name: "Invite" });
    expect(isDisabled(inviteButton)).toBe(false);

    // Removal asks for confirmation first: nothing is sent until confirmed.
    fireEvent.click(screen.getByRole("button", { name: "Remove Bob Builder" }));
    const confirmDialog = await screen.findByRole("alertdialog");
    expect(apiMock).toHaveBeenCalledTimes(1);
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "Remove" }));

    const removeButton = screen.getByRole("button", { name: "Remove Bob Builder" });
    expect(isDisabled(removeButton)).toBe(true);
    expect(isDisabled(inviteButton)).toBe(false);

    await act(async () => {
      removal.resolve({ ok: true });
    });
    await waitFor(() => expect(screen.queryByText("Bob Builder")).toBeNull());
    // The initial fetch and the removal — no second member-list round-trip.
    expect(apiMock).toHaveBeenCalledTimes(2);
  });

  it("cancelling the removal confirmation leaves the member untouched", async () => {
    apiMock.mockResolvedValueOnce(membersPayload([OWNER, EDITOR], "me"));

    render(
      <CollaboratorsDialog
        projectId="p1"
        projectName="Shared"
        open
        onOpenChange={() => undefined}
        onChanged={vi.fn()}
      />,
    );
    await screen.findByText("Bob Builder");

    fireEvent.click(screen.getByRole("button", { name: "Remove Bob Builder" }));
    const confirmDialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.getByText("Bob Builder")).toBeTruthy();
    expect(apiMock).toHaveBeenCalledTimes(1);
  });

  it("shows a pending state on leave and closes the dialog after success", async () => {
    const membersFetch = deferred<ReturnType<typeof membersPayload>>();
    const leaveRequest = deferred<{ ok: boolean; left: true }>();
    apiMock.mockReturnValueOnce(membersFetch.promise);
    apiMock.mockReturnValueOnce(leaveRequest.promise);
    const onOpenChange = vi.fn();

    render(
      <CollaboratorsDialog
        projectId="p1"
        projectName="Shared"
        open
        onOpenChange={onOpenChange}
        onChanged={vi.fn()}
      />,
    );
    await act(async () => {
      membersFetch.resolve(
        membersPayload(
          [
            { ...OWNER, userId: "alice" },
            { ...EDITOR, userId: "me", role: "editor" },
          ],
          "me",
        ),
      );
    });
    await screen.findByText("Ada Lovelace");

    const leaveButton = screen.getByRole("button", { name: /leave project/i });
    fireEvent.click(leaveButton);
    expect(isDisabled(leaveButton)).toBe(true);

    await act(async () => {
      leaveRequest.resolve({ ok: true, left: true });
    });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("keeps the member row and re-enables the action when a removal fails", async () => {
    apiMock.mockResolvedValueOnce(membersPayload([OWNER, EDITOR], "me"));
    apiMock.mockRejectedValueOnce(new Error("Could not reach the collaboration service."));

    render(
      <CollaboratorsDialog
        projectId="p1"
        projectName="Shared"
        open
        onOpenChange={() => undefined}
        onChanged={vi.fn()}
      />,
    );
    await screen.findByText("Bob Builder");

    fireEvent.click(screen.getByRole("button", { name: "Remove Bob Builder" }));
    const confirmDialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "Remove" }));

    const removeButton = screen.getByRole("button", { name: "Remove Bob Builder" });
    await waitFor(() => expect(isDisabled(removeButton)).toBe(false));
    expect(screen.getByText("Bob Builder")).toBeTruthy();
  });

  it("hides the leave control for the owner but not for collaborators", async () => {
    apiMock.mockResolvedValueOnce(
      membersPayload(
        [
          { ...OWNER, userId: "alice" },
          { ...EDITOR, userId: "me", role: "editor" },
        ],
        "me",
      ),
    );

    const { unmount } = render(
      <CollaboratorsDialog
        projectId="p1"
        projectName="Shared"
        open
        onOpenChange={() => undefined}
        onChanged={vi.fn()}
      />,
    );
    await screen.findByText("Ada Lovelace");
    expect(screen.getByRole("button", { name: /leave project/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove Ada Lovelace" })).toBeNull();
    unmount();

    // The owner never sees a leave control (they must transfer first).
    apiMock.mockResolvedValueOnce(membersPayload([OWNER], "me"));
    render(
      <CollaboratorsDialog
        projectId="p1"
        projectName="Shared"
        open
        onOpenChange={() => undefined}
        onChanged={vi.fn()}
      />,
    );
    await screen.findByText("Ada Lovelace");
    expect(screen.queryByRole("button", { name: /leave project/i })).toBeNull();
  });
});
