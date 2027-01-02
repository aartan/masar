// @vitest-environment jsdom
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { ProfilePictureCard } from "@/components/account/profile-picture-card";
import { avatarColorForUserId } from "@/lib/avatar-colors";
import type { PremiumUser } from "@/lib/premium-types";

const { uploadMock, removeMock, validateMock } = vi.hoisted(() => ({
  uploadMock: vi.fn(),
  removeMock: vi.fn(),
  validateMock: vi.fn(),
}));

vi.mock("@/lib/client-profile", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/client-profile")>();
  return {
    ...original,
    uploadProfileAvatar: (...args: unknown[]) => uploadMock(...args),
    removeProfileAvatar: (...args: unknown[]) => removeMock(...args),
    validateProfileAvatarFile: (...args: unknown[]) => validateMock(...args),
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
  validateMock.mockReset();
  validateMock.mockImplementation(async (file: File) => ({ ok: true, file }));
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

function StatefulProfileCard({ initial = USER }: { initial?: PremiumUser }) {
  const [user, setUser] = React.useState(initial);
  return (
    <ProfilePictureCard
      user={user}
      onProfileChanged={(profile) => {
        setUser((current) => ({ ...current, ...profile }));
        onProfileChanged(profile);
      }}
    />
  );
}

async function chooseFile(file: File) {
  const input = screen.getByLabelText("Choose a profile picture");
  fireEvent.change(input, { target: { files: [file] } });
  await waitFor(() => expect(validateMock).toHaveBeenCalled());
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

  it("uses the avatar to trigger upload when no picture is configured", () => {
    renderCard();
    const trigger = screen.getByRole("button", { name: "Upload profile picture" });
    const input = screen.getByLabelText("Choose a profile picture") as HTMLInputElement;
    const click = vi.spyOn(input, "click").mockImplementation(() => undefined);

    fireEvent.click(trigger);

    expect(click).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: /remove/i })).toBeNull();
  });

  it("labels the avatar as change when a picture already exists", () => {
    renderCard({ ...USER, imageUrl: "/v1/images/avatar-1" });

    expect(screen.getByRole("button", { name: "Change profile picture" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /remove/i })).toBeTruthy();
  });

  it("does not show static format guidance or status while idle", () => {
    renderCard();

    expect(screen.queryByText(/JPG, PNG or WebP/)).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("uses the avatar-specific file accept list", () => {
    renderCard();

    expect(screen.getByLabelText("Choose a profile picture").getAttribute("accept")).toBe(
      "image/jpeg,image/png,image/webp",
    );
  });

  it("shows contextual validation errors without entering a pending state", async () => {
    validateMock.mockResolvedValueOnce({
      ok: false,
      message: "Only JPG, PNG and WebP images are accepted.",
      status: 415,
    });
    renderCard();

    await chooseFile(new File(["text"], "notes.txt", { type: "text/plain" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Only JPG, PNG and WebP images are accepted.",
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save picture" })).toBeNull();
  });

  it("clears a validation error after selecting a valid file", async () => {
    validateMock
      .mockResolvedValueOnce({
        ok: false,
        message: "This image can't be processed. Try selecting a different image.",
        status: 422,
      })
      .mockImplementationOnce(async (file: File) => ({ ok: true, file }));
    renderCard();
    await chooseFile(new File(["bad"], "broken.png", { type: "image/png" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This image can't be processed. Try selecting a different image.",
    );

    await chooseFile(new File(["png-bytes"], "photo.png", { type: "image/png" }));

    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByRole("status").textContent).toBe("New picture selected.");
    expect(screen.getByRole("button", { name: "Save picture" })).toBeTruthy();
  });

  it("keeps the avatar clickable while a selection is pending", async () => {
    renderCard();
    await chooseFile(new File(["png-bytes"], "photo.png", { type: "image/png" }));
    await screen.findByRole("button", { name: "Save picture" });

    const trigger = screen.getByRole("button", {
      name: "Choose a different profile picture",
    }) as HTMLButtonElement;
    const input = screen.getByLabelText("Choose a profile picture") as HTMLInputElement;
    const click = vi.spyOn(input, "click").mockImplementation(() => undefined);

    expect(trigger.disabled).toBe(false);
    fireEvent.click(trigger);

    expect(click).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Save picture" })).toBeTruthy();
  });

  it("disables the avatar while a save is in progress", async () => {
    let finishUpload!: (profile: {
      id: string;
      name: string;
      email: string;
      imageUrl: string;
    }) => void;
    uploadMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishUpload = resolve;
        }),
    );
    renderCard();
    await chooseFile(new File(["png-bytes"], "photo.png", { type: "image/png" }));
    await screen.findByRole("button", { name: "Save picture" });
    fireEvent.click(screen.getByRole("button", { name: "Save picture" }));

    const trigger = screen.getByRole("button", {
      name: "Choose a different profile picture",
    }) as HTMLButtonElement;
    await waitFor(() => expect(trigger.disabled).toBe(true));
    expect(trigger.getAttribute("aria-busy")).toBe("true");

    finishUpload({
      id: USER.id,
      name: USER.name,
      email: USER.email,
      imageUrl: "/v1/images/avatar-2",
    });
    await waitFor(() => expect(onProfileChanged).toHaveBeenCalled());
  });

  it("previews a selected file and saves it", async () => {
    uploadMock.mockResolvedValue({
      id: USER.id,
      name: USER.name,
      email: USER.email,
      imageUrl: "/v1/images/avatar-2",
    });
    renderCard();

    await chooseFile(new File(["png-bytes"], "photo.png", { type: "image/png" }));

    expect(await screen.findByRole("button", { name: "Save picture" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("New picture selected.");

    fireEvent.click(screen.getByRole("button", { name: "Save picture" }));

    await waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(onProfileChanged).toHaveBeenCalledWith(
        expect.objectContaining({ imageUrl: "/v1/images/avatar-2" }),
      ),
    );
    expect(screen.queryByRole("button", { name: "Save picture" })).toBeNull();
  });

  it("cancels a pending selection without uploading", async () => {
    renderCard();
    await chooseFile(new File(["png-bytes"], "photo.png", { type: "image/png" }));
    await screen.findByRole("button", { name: "Save picture" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("button", { name: "Save picture" })).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("shows an error and keeps the selection when the upload fails", async () => {
    uploadMock.mockRejectedValue(new Error("Image storage returned 402."));
    renderCard();

    await chooseFile(new File(["png-bytes"], "photo.png", { type: "image/png" }));
    await screen.findByRole("button", { name: "Save picture" });
    fireEvent.click(screen.getByRole("button", { name: "Save picture" }));

    await waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(1));
    expect(onProfileChanged).not.toHaveBeenCalled();
    // The pending selection survives so the user can retry or cancel.
    expect(screen.getByRole("button", { name: "Save picture" })).toBeTruthy();
  });

  it("reuses the upload key when retrying a failed attempt and rotates it for a new selection", async () => {
    uploadMock
      .mockRejectedValueOnce(new Error("Network unavailable"))
      .mockResolvedValueOnce({ ...USER, imageUrl: "/v1/images/avatar-2" })
      .mockResolvedValueOnce({ ...USER, imageUrl: "/v1/images/avatar-3" });
    renderCard();
    const file = new File(["png-bytes"], "photo.png", { type: "image/png" });

    await chooseFile(file);
    await screen.findByRole("button", { name: "Save picture" });
    fireEvent.click(screen.getByRole("button", { name: "Save picture" }));
    await waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(1));
    const firstKey = uploadMock.mock.calls[0]?.[1]?.idempotencyKey;
    expect(typeof firstKey).toBe("string");

    // The failed attempt keeps the pending selection so Retry uses the same key.
    expect(screen.getByRole("button", { name: "Save picture" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save picture" }));
    await waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(2));
    expect(uploadMock.mock.calls[1]?.[1]).toMatchObject({ idempotencyKey: firstKey });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save picture" })).toBeNull());

    await chooseFile(file);
    await screen.findByRole("button", { name: "Save picture" });
    fireEvent.click(screen.getByRole("button", { name: "Save picture" }));
    await waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(3));
    const thirdKey = uploadMock.mock.calls[2]?.[1]?.idempotencyKey;
    expect(typeof thirdKey).toBe("string");
    expect(thirdKey).not.toBe(firstKey);
  });

  it("rotates the upload key after cancellation", async () => {
    uploadMock
      .mockRejectedValueOnce(new Error("Network unavailable"))
      .mockResolvedValueOnce({ ...USER, imageUrl: "/v1/images/avatar-2" });
    renderCard();
    const file = new File(["png-bytes"], "photo.png", { type: "image/png" });

    await chooseFile(file);
    await screen.findByRole("button", { name: "Save picture" });
    fireEvent.click(screen.getByRole("button", { name: "Save picture" }));
    await waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(1));
    const firstKey = uploadMock.mock.calls[0]?.[1]?.idempotencyKey;

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await chooseFile(file);
    await screen.findByRole("button", { name: "Save picture" });
    fireEvent.click(screen.getByRole("button", { name: "Save picture" }));
    await waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(2));
    const secondKey = uploadMock.mock.calls[1]?.[1]?.idempotencyKey;
    expect(typeof secondKey).toBe("string");
    expect(secondKey).not.toBe(firstKey);
  });

  it("removes a picture then uploads a replacement with a fresh key and updates the image", async () => {
    class LoadedImage {
      complete = true;
      naturalWidth = 1;
      src = "";
      addEventListener() {}
      removeEventListener() {}
    }
    vi.stubGlobal("Image", LoadedImage);
    uploadMock
      .mockResolvedValueOnce({ ...USER, imageUrl: "/v1/images/avatar-2" })
      .mockResolvedValueOnce({ ...USER, imageUrl: "/v1/images/avatar-3" });
    removeMock.mockResolvedValueOnce({ ...USER, imageUrl: null });

    const { container } = render(
      <StatefulProfileCard initial={{ ...USER, imageUrl: "/v1/images/avatar-1" }} />,
    );
    await chooseFile(new File(["png-bytes"], "first.png", { type: "image/png" }));
    await screen.findByRole("button", { name: "Save picture" });
    fireEvent.click(screen.getByRole("button", { name: "Save picture" }));
    await waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(container.querySelector("img")?.getAttribute("src")).toBe("/api/images/avatar-2"),
    );
    const firstKey = uploadMock.mock.calls[0]?.[1]?.idempotencyKey;

    fireEvent.click(screen.getByRole("button", { name: /remove/i }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove picture" }));
    await waitFor(() => expect(removeMock).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      expect(container.querySelector("img")).toBeNull();
      expect(screen.getByRole("button", { name: "Upload profile picture" })).toBeTruthy();
    });

    await chooseFile(new File(["png-bytes"], "second.png", { type: "image/png" }));
    await screen.findByRole("button", { name: "Save picture" });
    fireEvent.click(screen.getByRole("button", { name: "Save picture" }));
    await waitFor(() => expect(uploadMock).toHaveBeenCalledTimes(2));
    const secondKey = uploadMock.mock.calls[1]?.[1]?.idempotencyKey;
    expect(typeof secondKey).toBe("string");
    expect(secondKey).not.toBe(firstKey);
    await waitFor(() =>
      expect(container.querySelector("img")?.getAttribute("src")).toBe("/api/images/avatar-3"),
    );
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
