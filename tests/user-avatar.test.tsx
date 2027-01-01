// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { UserAvatar } from "@/components/shared/user-avatar";
import { avatarColorForUserId } from "@/lib/avatar-colors";

type Listener = () => void;

class ControllableImage {
  static instances: ControllableImage[] = [];
  complete = false;
  naturalWidth = 0;
  src = "";
  private listeners = new Map<string, Set<Listener>>();

  constructor() {
    ControllableImage.instances.push(this);
  }

  addEventListener(type: string, listener: Listener) {
    const set = this.listeners.get(type) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: Listener) {
    this.listeners.get(type)?.delete(listener);
  }

  emitLoad() {
    this.complete = true;
    this.naturalWidth = 1;
    for (const listener of this.listeners.get("load") ?? []) listener();
  }

  emitError() {
    this.complete = false;
    this.naturalWidth = 0;
    for (const listener of this.listeners.get("error") ?? []) listener();
  }
}

function stubControllableImages() {
  ControllableImage.instances = [];
  vi.stubGlobal("Image", ControllableImage);
  return ControllableImage.instances;
}

function latestImage() {
  const image = ControllableImage.instances.at(-1);
  if (!image) throw new Error("No image was requested");
  return image;
}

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
    const { container } = render(<UserAvatar name="Alice Smith" imageUrl={null} />);
    expect(screen.getByText("AS")).toBeTruthy();
    expect(container.querySelector('[data-slot="avatar-placeholder"]')).toBeNull();
  });

  it("normalises premium image paths to the local image proxy", () => {
    class LoadedImage {
      complete = true;
      naturalWidth = 1;
      src = "";
      addEventListener() {}
      removeEventListener() {}
    }
    vi.stubGlobal("Image", LoadedImage);
    const { container } = render(
      <UserAvatar name="Alice Smith" userId="user-alice" imageUrl="/v1/images/avatar-1" />,
    );
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/api/images/avatar-1");
  });

  it("leaves local proxy and external image URLs unchanged", () => {
    class LoadedImage {
      complete = true;
      naturalWidth = 1;
      src = "";
      addEventListener() {}
      removeEventListener() {}
    }
    vi.stubGlobal("Image", LoadedImage);
    const { container, rerender } = render(
      <UserAvatar name="Alice Smith" imageUrl="/api/images/avatar-1" />,
    );
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/api/images/avatar-1");

    rerender(<UserAvatar name="Alice Smith" imageUrl="https://profiles.example/alice.png" />);
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      "https://profiles.example/alice.png",
    );
  });

  it("treats a blank image URL as absent", () => {
    const { container } = render(<UserAvatar name="Alice Smith" imageUrl="   " />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector('[data-slot="avatar-placeholder"]')).toBeNull();
    expect(screen.getByText("AS")).toBeTruthy();
  });

  it("shows a neutral placeholder instead of initials while an existing image loads", () => {
    stubControllableImages();
    const { container } = render(
      <UserAvatar name="Alice Smith" userId="user-alice" imageUrl="/api/images/avatar-1" />,
    );

    expect(container.querySelector('[data-slot="avatar-placeholder"]')).not.toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.queryByText("AS")).toBeNull();

    act(() => latestImage().emitLoad());

    expect(container.querySelector('[data-slot="avatar-placeholder"]')).toBeNull();
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/api/images/avatar-1");
    expect(screen.queryByText("AS")).toBeNull();
  });

  it("falls back to deterministic initials and colour when an image fails", () => {
    stubControllableImages();
    const { container } = render(
      <UserAvatar name="Alice Smith" userId="user-alice" imageUrl="/api/images/broken" />,
    );

    act(() => latestImage().emitError());

    const fallback = container.querySelector('[data-slot="avatar-fallback"]');
    expect(container.querySelector('[data-slot="avatar-placeholder"]')).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(fallback?.textContent).toBe("AS");
    expect(fallback?.getAttribute("class")).toContain(
      avatarColorForUserId("user-alice").background,
    );
  });

  it("replaces an image without showing the old picture or initials", () => {
    stubControllableImages();
    const { container, rerender } = render(
      <UserAvatar name="Alice Smith" userId="user-alice" imageUrl="/api/images/avatar-1" />,
    );
    act(() => latestImage().emitLoad());

    rerender(<UserAvatar name="Alice Smith" userId="user-alice" imageUrl="/api/images/avatar-2" />);

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector('[data-slot="avatar-placeholder"]')).not.toBeNull();
    expect(screen.queryByText("AS")).toBeNull();

    act(() => latestImage().emitLoad());

    expect(container.querySelector('[data-slot="avatar-placeholder"]')).toBeNull();
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/api/images/avatar-2");
  });

  it("returns immediately to initials when a loaded image is removed", () => {
    stubControllableImages();
    const { container, rerender } = render(
      <UserAvatar name="Alice Smith" userId="user-alice" imageUrl="/api/images/avatar-1" />,
    );
    act(() => latestImage().emitLoad());

    rerender(<UserAvatar name="Alice Smith" userId="user-alice" imageUrl={null} />);

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector('[data-slot="avatar-placeholder"]')).toBeNull();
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
    const fallback = container.querySelector('[data-slot="avatar-fallback"]');
    expect(fallback?.getAttribute("class")).toContain("bg-muted");
    expect(fallback?.getAttribute("class")).not.toContain("text-muted-foreground/80");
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
    expect(background(first)).not.toContain("bg-muted");
    expect(background(second)).toBe(background(first));
  });

  it("gives different user ids different fallback colours", () => {
    const { container: first } = render(<UserAvatar name="Alice" userId="alice" />);
    const { container: second } = render(<UserAvatar name="Bob" userId="bob" />);
    const fallbackClass = (node: HTMLElement) =>
      node.querySelector('[data-slot="avatar-fallback"]')?.getAttribute("class") ?? "";
    expect(fallbackClass(first)).toContain(avatarColorForUserId("alice").background);
    expect(fallbackClass(second)).toContain(avatarColorForUserId("bob").background);
    expect(fallbackClass(first)).not.toBe(fallbackClass(second));
  });

  it("uses the same fallback colour for missing and failed images", () => {
    stubControllableImages();
    const { container: failed } = render(
      <UserAvatar name="Alice Smith" userId="user-alice" imageUrl="/api/images/broken" />,
    );
    act(() => latestImage().emitError());
    const failedClass =
      failed.querySelector('[data-slot="avatar-fallback"]')?.getAttribute("class") ?? "";

    const { container: missing } = render(
      <UserAvatar name="Alice Smith" userId="user-alice" imageUrl={null} />,
    );
    const missingClass =
      missing.querySelector('[data-slot="avatar-fallback"]')?.getAttribute("class") ?? "";
    expect(failedClass).toBe(missingClass);
    expect(failedClass).toContain(avatarColorForUserId("user-alice").background);
  });

  it("keeps the muted fallback when no user id is available", () => {
    for (const value of [undefined, "", "   "]) {
      const { container, unmount } = render(<UserAvatar name="Legacy Commenter" userId={value} />);
      const fallback = container.querySelector('[data-slot="avatar-fallback"]');
      const classes = fallback?.getAttribute("class") ?? "";
      expect(classes).toContain("bg-muted");
      expect(classes).toContain("text-muted-foreground");
      expect(classes).not.toMatch(/bg-\[#/);
      unmount();
    }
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
