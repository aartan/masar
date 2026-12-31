// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { UserAvatar } from "@/components/shared/user-avatar";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("UserAvatar", () => {
  it("renders a profile image when available", () => {
    class LoadedImage {
      complete = true;
      naturalWidth = 1;
      src = "";
      addEventListener() {}
      removeEventListener() {}
    }
    vi.stubGlobal("Image", LoadedImage);
    const { container } = render(
      <UserAvatar name="Alice Smith" imageUrl="https://profiles.example/alice.png" />,
    );
    expect(screen.getByRole("img", { name: "Alice Smith" })).toBeTruthy();
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      "https://profiles.example/alice.png",
    );
  });

  it("falls back to initials when no image exists", () => {
    render(<UserAvatar name="Alice Smith" imageUrl={null} />);
    expect(screen.getByText("AS")).toBeTruthy();
  });

  it("uses a generic icon without initials for deleted users", () => {
    const { container } = render(
      <UserAvatar
        name="Deleted user"
        imageUrl="https://profiles.example/should-not-render.png"
        deleted
      />,
    );
    const avatar = screen.getByRole("img", { name: "Deleted user" });
    expect(avatar.getAttribute("title")).toBe("Deleted user");
    expect(screen.queryByText("DU")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
  });
});
