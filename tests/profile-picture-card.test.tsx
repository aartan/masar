// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { ProfilePictureCard } from "@/components/account/profile-picture-card";
import { avatarColorForUserId } from "@/lib/avatar-colors";
import type { PremiumUser } from "@/lib/premium-types";

const { uploadMock, removeMock } = vi.hoisted(() => ({
  uploadMock: vi.fn(),
  removeMock: vi.fn(),
}));

vi.mock("@/lib/client-profile", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/client-profile")>();
  return {
    ...original,
    uploadProfileAvatar: (...args: unknown[]) => uploadMock(...args),
    removeProfileAvatar: (...args: unknown[]) => removeMock(...args),
  };
});

const USER: PremiumUser = {
  id: "user-1",
  name: "Alice Smith",
  email: "alice@example.test",
  imageUrl: null,
};

let onProfileChanged = vi.fn();

beforeEach(() => {
  onProfileChanged = vi.fn();
  uploadMock.mockReset();
  removeMock.mockReset();
  URL.createObjectURL = vi.fn(() => "blob:preview-1");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderCard(user: PremiumUser = USER) {
  return render(<ProfilePictureCard user={user} onProfileChanged={onProfileChanged} />);
}

function chooseFile(file: File) {
  const input = screen.getByLabelText("Choose a profile picture");
  fireEvent.change(input, { target: { files: [file] } });
}

describe("ProfilePictureCard", () => {
  it("shows the current picture when one is configured", () => {
    class LoadedImage {
      complete = true;
      naturalWidth = 1;
      src = "";
      addEventListener() {}
      removeEventListener() {}
    }
    vi.stubGlobal("Image", LoadedImage);
    const { container } = renderCard({ ...USER, imageUrl: "/v1/images/avatar-1" });
    const image = container.querySelector("img");
    expect(image?.getAttribute("src")).toBe("/api/images/avatar-1");
  });

  it("shows coloured initials after the picture is removed", () => {
    class LoadedImage {
      complete = true;
      naturalWidth = 1;
      src = "";
      addEventListener() {}
      removeEventListener() {}
    }
    vi.stubGlobal("Image", LoadedImage);
    const { container, rerender } = renderCard({ ...USER, imageUrl: "/v1/images/avatar-1" });
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/api/images/avatar-1");

    rerender(
      <ProfilePictureCard user={{ ...USER, imageUrl: null }} onProfileChanged={onProfileChanged} />,
    );

    expect(container.querySelector("img")).toBeNull();
    const fallback = container.querySelector('[data-slot="avatar-fallback"]');
    expect(fallback?.textContent).toBe("AS");
    expect(fallback?.getAttribute("class")).toContain(avatarColorForUserId(USER.id).background);
    expect(fallback?.getAttribute("class")).toContain("text-white");
  });

  it("offers upload when no picture is configured", () => {
    renderCard();
    expect(screen.getByRole("button", { name: /upload/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /remove/i })).toBeNull();
  });

  it("previews a selected file and saves it", async () => {
    uploadMock.mockResolvedValue({
      id: USER.id,
      name: USER.name,
      email: USER.email,
      imageUrl: "/v1/images/avatar-2",
    });
    renderCard();

    chooseFile(new File(["png-bytes"], "photo.png", { type: "image/png" }));

    expect(screen.getByRole("button", { name: "Save picture" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Save picture" }));

    await waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(onProfileChanged).toHaveBeenCalledWith(
        expect.objectContaining({ imageUrl: "/v1/images/avatar-2" }),
      ),
    );
    expect(screen.queryByRole("button", { name: "Save picture" })).toBeNull();
  });

  it("cancels a pending selection without uploading", () => {
    renderCard();
    chooseFile(new File(["png-bytes"], "photo.png", { type: "image/png" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("button", { name: "Save picture" })).toBeNull();
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("shows an error and keeps the selection when the upload fails", async () => {
    uploadMock.mockRejectedValue(new Error("Image storage returned 402."));
    renderCard();

    chooseFile(new File(["png-bytes"], "photo.png", { type: "image/png" }));
    fireEvent.click(screen.getByRole("button", { name: "Save picture" }));

    await waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(1));
    expect(onProfileChanged).not.toHaveBeenCalled();
    // The pending selection survives so the user can retry or cancel.
    expect(screen.getByRole("button", { name: "Save picture" })).toBeTruthy();
  });

  it("removes the picture after confirmation", async () => {
    removeMock.mockResolvedValue({ ...USER, imageUrl: null });
    renderCard({ ...USER, imageUrl: "/v1/images/avatar-1" });

    fireEvent.click(screen.getByRole("button", { name: /remove/i }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove picture" }));

    await waitFor(() => expect(removeMock).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(onProfileChanged).toHaveBeenCalledWith(expect.objectContaining({ imageUrl: null })),
    );
  });

  it("surfaces a removal failure", async () => {
    removeMock.mockRejectedValue(new Error("Profile storage returned 503."));
    renderCard({ ...USER, imageUrl: "/v1/images/avatar-1" });

    fireEvent.click(screen.getByRole("button", { name: /remove/i }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove picture" }));

    await waitFor(() => expect(removeMock).toHaveBeenCalledTimes(1));
    expect(onProfileChanged).not.toHaveBeenCalled();
  });
});
