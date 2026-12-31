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

  it("colours the initials fallback deterministically from the user id", () => {
    const { container: first } = render(<UserAvatar name="Alice Smith" userId="user-alice" />);
    const { container: second } = render(<UserAvatar name="Alice Smith" userId="user-alice" />);
    const background = (node: HTMLElement) => {
      const fallback = node.querySelector('[data-slot="avatar-fallback"]');
      return fallback?.getAttribute("class") ?? "";
    };
    expect(background(first)).toMatch(/bg-\[#[0-9a-f]{6}\]/);
    expect(background(first)).toContain("text-white");
    expect(background(second)).toBe(background(first));
  });

  it("keeps the muted fallback when no user id is available", () => {
    const { container } = render(<UserAvatar name="Legacy Commenter" />);
    const fallback = container.querySelector('[data-slot="avatar-fallback"]');
    const classes = fallback?.getAttribute("class") ?? "";
    expect(classes).toContain("bg-muted");
    expect(classes).toContain("text-muted-foreground");
    expect(classes).not.toMatch(/bg-\[#/);
  });

  it("never applies a palette colour to deleted users", () => {
    const { container } = render(<UserAvatar name="Gone" userId="user-gone" deleted />);
    const fallback = container.querySelector('[data-slot="avatar-fallback"]');
    const classes = fallback?.getAttribute("class") ?? "";
    expect(classes).not.toMatch(/bg-\[#/);
    expect(classes).toContain("bg-muted");
  });

  it("can distinguish users with identical initials", () => {
    const { container: first } = render(<UserAvatar name="Alice Smith" userId="user-alice" />);
    const { container: second } = render(<UserAvatar name="Alice Stone" userId="user-aston" />);
    const background = (node: HTMLElement) =>
      node.querySelector('[data-slot="avatar-fallback"]')?.getAttribute("class");
    expect(background(first)).not.toBe(background(second));
  });
});
