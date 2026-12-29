// @vitest-environment jsdom
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ListTree } from "lucide-react";

import { SpaceSidePanel } from "@/components/shared/space-side-panel";

afterEach(cleanup);

function renderPanel(onClose = vi.fn(), children?: React.ReactNode) {
  render(
    <SpaceSidePanel
      title="Outline"
      icon={<ListTree />}
      ariaLabel="Note outline"
      closeLabel="Close outline"
      open
      onClose={onClose}
    >
      {children ?? <button type="button">Heading one</button>}
    </SpaceSidePanel>,
  );
  return { onClose };
}

describe("SpaceSidePanel", () => {
  it("renders nothing when closed", () => {
    const onClose = vi.fn();
    render(
      <SpaceSidePanel
        title="Outline"
        icon={<ListTree />}
        ariaLabel="Note outline"
        closeLabel="Close outline"
        open={false}
        onClose={onClose}
      >
        <p>hidden</p>
      </SpaceSidePanel>,
    );
    expect(screen.queryByText("hidden")).toBeNull();
  });

  it("exposes the panel under its accessible name with the close control", () => {
    renderPanel();
    expect(screen.getByRole("complementary", { name: "Note outline" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close outline" })).toBeTruthy();
  });

  it("closes via the close button", () => {
    const { onClose } = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Close outline" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes on Escape when focus is inside the panel", () => {
    const { onClose } = renderPanel();
    const heading = screen.getByRole("button", { name: "Heading one" });
    heading.focus();
    fireEvent.keyDown(heading, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps Escape inside a composer from closing the panel", () => {
    const { onClose } = renderPanel(vi.fn(), <textarea aria-label="Composer" />);
    const composer = screen.getByRole("textbox", { name: "Composer" });
    composer.focus();
    fireEvent.keyDown(composer, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("ignores other keys", () => {
    const { onClose } = renderPanel();
    const heading = screen.getByRole("button", { name: "Heading one" });
    heading.focus();
    fireEvent.keyDown(heading, { key: "Enter" });
    expect(onClose).not.toHaveBeenCalled();
  });
});
