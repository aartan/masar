// @vitest-environment jsdom
import * as React from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useBoardHorizontalScroll } from "@/lib/use-board-horizontal-scroll";

function setGeometry(
  element: HTMLElement,
  geometry: {
    clientWidth?: number;
    clientHeight?: number;
    scrollWidth?: number;
    scrollHeight?: number;
    scrollLeft?: number;
  },
) {
  if (geometry.clientWidth !== undefined) {
    Object.defineProperty(element, "clientWidth", {
      configurable: true,
      value: geometry.clientWidth,
    });
  }
  if (geometry.clientHeight !== undefined) {
    Object.defineProperty(element, "clientHeight", {
      configurable: true,
      value: geometry.clientHeight,
    });
  }
  if (geometry.scrollWidth !== undefined) {
    Object.defineProperty(element, "scrollWidth", {
      configurable: true,
      value: geometry.scrollWidth,
    });
  }
  if (geometry.scrollHeight !== undefined) {
    Object.defineProperty(element, "scrollHeight", {
      configurable: true,
      value: geometry.scrollHeight,
    });
  }
  if (geometry.scrollLeft !== undefined) element.scrollLeft = geometry.scrollLeft;
}

function BoardHarness({ contentKey = 0 }: { contentKey?: number }) {
  const { scrollerRef, hasOverflow, canScrollLeft, canScrollRight, isPanning, scrollByColumn } =
    useBoardHorizontalScroll(contentKey);
  return (
    <div>
      <button type="button" onClick={() => scrollByColumn(-1)}>
        Scroll left
      </button>
      <button type="button" onClick={() => scrollByColumn(1)}>
        Scroll right
      </button>
      <div
        ref={scrollerRef}
        data-testid="scroller"
        data-overflow={String(hasOverflow)}
        data-can-left={String(canScrollLeft)}
        data-can-right={String(canScrollRight)}
        data-panning={String(isPanning)}
      >
        <div data-column-id="col-a" />
        <div data-column-id="col-b" />
        <div data-column-scroller="" data-testid="tall-column">
          <div data-task-id="task-a" data-testid="task-card" role="button" />
          <button type="button" data-testid="column-action">
            Action
          </button>
        </div>
      </div>
    </div>
  );
}

function getScroller(): HTMLElement {
  const element = document.querySelector<HTMLElement>("[data-testid='scroller']");
  if (!element) throw new Error("Scroller not rendered");
  return element;
}

function setColumnWidths(scroller: HTMLElement, width: number) {
  for (const column of scroller.querySelectorAll<HTMLElement>("[data-column-id]")) {
    column.getBoundingClientRect = () =>
      ({
        width,
        height: 400,
        top: 0,
        left: 0,
        right: width,
        bottom: 400,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
  }
}

beforeEach(() => {
  document.body.style.userSelect = "";
  document.body.style.cursor = "";
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useBoardHorizontalScroll", () => {
  it("tracks overflow and both scroll edges as the board scrolls", () => {
    render(<BoardHarness />);
    const scroller = getScroller();
    act(() => {
      setGeometry(scroller, { clientWidth: 500, scrollWidth: 1200, scrollLeft: 0 });
      window.dispatchEvent(new Event("resize"));
    });
    expect(scroller.dataset.overflow).toBe("true");
    expect(scroller.dataset.canLeft).toBe("false");
    expect(scroller.dataset.canRight).toBe("true");

    act(() => {
      scroller.scrollLeft = 400;
      fireEvent.scroll(scroller);
    });
    expect(scroller.dataset.canLeft).toBe("true");
    expect(scroller.dataset.canRight).toBe("true");

    act(() => {
      scroller.scrollLeft = 700;
      fireEvent.scroll(scroller);
    });
    expect(scroller.dataset.canLeft).toBe("true");
    expect(scroller.dataset.canRight).toBe("false");

    act(() => {
      setGeometry(scroller, { clientWidth: 1200, scrollWidth: 1200, scrollLeft: 0 });
      window.dispatchEvent(new Event("resize"));
    });
    expect(scroller.dataset.overflow).toBe("false");
    expect(scroller.dataset.canLeft).toBe("false");
    expect(scroller.dataset.canRight).toBe("false");
  });

  it("tracks RTL scroll edges and drag-pans in the correct direction", () => {
    render(<BoardHarness />);
    const scroller = getScroller();
    scroller.style.direction = "rtl";
    act(() => {
      setGeometry(scroller, { clientWidth: 500, scrollWidth: 1200, scrollLeft: 0 });
      window.dispatchEvent(new Event("resize"));
    });
    expect(scroller.dataset.overflow).toBe("true");
    expect(scroller.dataset.canLeft).toBe("true");
    expect(scroller.dataset.canRight).toBe("false");

    act(() => {
      scroller.scrollLeft = -700;
      fireEvent.scroll(scroller);
    });
    expect(scroller.dataset.canLeft).toBe("false");
    expect(scroller.dataset.canRight).toBe("true");

    act(() => {
      scroller.scrollLeft = 0;
      fireEvent.scroll(scroller);
    });
    fireEvent.pointerDown(scroller, {
      pointerType: "mouse",
      button: 0,
      pointerId: 1,
      clientX: 300,
      clientY: 100,
    });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 460, clientY: 100 });
    expect(scroller.scrollLeft).toBe(-160);
    expect(scroller.dataset.panning).toBe("true");
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 460, clientY: 100 });

    act(() => {
      scroller.scrollLeft = 0;
      fireEvent.scroll(scroller);
    });
    fireEvent.pointerDown(scroller, {
      pointerType: "mouse",
      button: 0,
      pointerId: 2,
      clientX: 300,
      clientY: 100,
    });
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 220, clientY: 100 });
    expect(scroller.scrollLeft).toBe(0);
    fireEvent.pointerUp(window, { pointerId: 2, clientX: 220, clientY: 100 });
  });

  it("scrolls toward logical columns with the wheel in RTL", () => {
    render(<BoardHarness />);
    const scroller = getScroller();
    scroller.style.direction = "rtl";
    setGeometry(scroller, {
      clientWidth: 500,
      clientHeight: 500,
      scrollWidth: 1600,
      scrollLeft: 0,
    });
    const event = new WheelEvent("wheel", { deltaY: 120, bubbles: true, cancelable: true });
    act(() => {
      scroller.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(scroller.scrollLeft).toBe(-120);
  });

  it("re-measures when its content key changes without another scroll event", async () => {
    const { rerender } = render(<BoardHarness contentKey={2} />);
    const scroller = getScroller();
    setGeometry(scroller, { clientWidth: 500, scrollWidth: 900, scrollLeft: 0 });
    await act(async () => {
      rerender(<BoardHarness contentKey={3} />);
      await Promise.resolve();
    });
    expect(scroller.dataset.overflow).toBe("true");
    expect(scroller.dataset.canRight).toBe("true");
  });

  it("scrolls by one column and gap, and skips smooth motion when reduced motion is requested", () => {
    vi.spyOn(window, "matchMedia").mockReturnValue({
      matches: false,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    } as MediaQueryList);
    render(<BoardHarness />);
    const scroller = getScroller();
    setGeometry(scroller, {
      clientWidth: 500,
      clientHeight: 500,
      scrollWidth: 1600,
      scrollLeft: 0,
    });
    setColumnWidths(scroller, 300);
    const scrollBy = vi.fn();
    Object.defineProperty(scroller, "scrollBy", { configurable: true, value: scrollBy });

    fireEvent.click(document.querySelector("button")!);
    expect(scrollBy).toHaveBeenLastCalledWith({ left: -312, behavior: "smooth" });

    scrollBy.mockClear();
    vi.spyOn(window, "matchMedia").mockReturnValue({
      matches: true,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    } as MediaQueryList);
    fireEvent.click(document.querySelectorAll("button")[1]!);
    expect(scrollBy).toHaveBeenLastCalledWith({ left: 312, behavior: "auto" });
  });

  it("falls back to direct scrolling when scrollBy is unavailable", () => {
    render(<BoardHarness />);
    const scroller = getScroller();
    setGeometry(scroller, {
      clientWidth: 500,
      clientHeight: 500,
      scrollWidth: 1600,
      scrollLeft: 400,
    });
    setColumnWidths(scroller, 300);
    Object.defineProperty(scroller, "scrollBy", { configurable: true, value: undefined });

    fireEvent.click(document.querySelectorAll("button")[1]!);
    expect(scroller.scrollLeft).toBe(712);
  });

  it("turns vertical wheel movement over the board into horizontal scrolling", () => {
    render(<BoardHarness />);
    const scroller = getScroller();
    setGeometry(scroller, {
      clientWidth: 500,
      clientHeight: 500,
      scrollWidth: 1600,
      scrollLeft: 0,
    });
    const event = new WheelEvent("wheel", { deltaY: 120, bubbles: true, cancelable: true });
    act(() => {
      scroller.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(scroller.scrollLeft).toBe(120);
  });

  it("leaves wheel scrolling inside a vertically scrollable column to the column", () => {
    render(<BoardHarness />);
    const scroller = getScroller();
    const tallColumn = document.querySelector<HTMLElement>("[data-testid='tall-column']")!;
    setGeometry(scroller, {
      clientWidth: 500,
      clientHeight: 500,
      scrollWidth: 1600,
      scrollLeft: 0,
    });
    setGeometry(tallColumn, { clientHeight: 400, scrollHeight: 1200 });
    const event = new WheelEvent("wheel", { deltaY: 120, bubbles: true, cancelable: true });
    act(() => {
      tallColumn.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(false);
    expect(scroller.scrollLeft).toBe(0);
  });

  it("scrolls horizontally with the wheel when a column does not overflow vertically", () => {
    render(<BoardHarness />);
    const scroller = getScroller();
    const shallowColumn = document.querySelector<HTMLElement>("[data-testid='tall-column']")!;
    setGeometry(scroller, {
      clientWidth: 500,
      clientHeight: 500,
      scrollWidth: 1600,
      scrollLeft: 0,
    });
    setGeometry(shallowColumn, { clientHeight: 400, scrollHeight: 120 });
    const event = new WheelEvent("wheel", { deltaY: 90, bubbles: true, cancelable: true });
    act(() => {
      shallowColumn.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(scroller.scrollLeft).toBe(90);
  });

  it("honours Shift+wheel horizontally even over a tall column, but ignores Ctrl+wheel", () => {
    render(<BoardHarness />);
    const scroller = getScroller();
    const tallColumn = document.querySelector<HTMLElement>("[data-testid='tall-column']")!;
    setGeometry(scroller, {
      clientWidth: 500,
      clientHeight: 500,
      scrollWidth: 1600,
      scrollLeft: 0,
    });
    setGeometry(tallColumn, { clientHeight: 400, scrollHeight: 1200 });

    const shiftEvent = new WheelEvent("wheel", {
      deltaY: 80,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      tallColumn.dispatchEvent(shiftEvent);
    });
    expect(shiftEvent.defaultPrevented).toBe(true);
    expect(scroller.scrollLeft).toBe(80);

    const ctrlEvent = new WheelEvent("wheel", {
      deltaY: 80,
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      tallColumn.dispatchEvent(ctrlEvent);
    });
    expect(ctrlEvent.defaultPrevented).toBe(false);
    expect(scroller.scrollLeft).toBe(80);
  });

  it("does not intercept native horizontal trackpad scrolling", () => {
    render(<BoardHarness />);
    const scroller = getScroller();
    setGeometry(scroller, {
      clientWidth: 500,
      clientHeight: 500,
      scrollWidth: 1600,
      scrollLeft: 0,
    });
    const event = new WheelEvent("wheel", {
      deltaX: 80,
      deltaY: 10,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      scroller.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(false);
    expect(scroller.scrollLeft).toBe(0);
  });

  it("pans the board by dragging non-interactive space with the mouse", () => {
    render(<BoardHarness />);
    const scroller = getScroller();
    setGeometry(scroller, {
      clientWidth: 500,
      clientHeight: 500,
      scrollWidth: 1600,
      scrollLeft: 100,
    });

    fireEvent.pointerDown(scroller, {
      pointerType: "mouse",
      button: 0,
      pointerId: 1,
      clientX: 300,
      clientY: 100,
    });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 290, clientY: 100 });
    expect(scroller.dataset.panning).toBe("true");
    expect(scroller.scrollLeft).toBe(110);

    fireEvent.pointerMove(window, { pointerId: 1, clientX: 220, clientY: 100 });
    expect(scroller.scrollLeft).toBe(180);

    fireEvent.pointerUp(window, { pointerId: 1, clientX: 220, clientY: 100 });
    expect(scroller.dataset.panning).toBe("false");
    expect(document.body.style.userSelect).toBe("");
    expect(document.body.style.cursor).toBe("");

    fireEvent.pointerDown(scroller, {
      pointerType: "mouse",
      button: 0,
      pointerId: 1,
      clientX: 200,
      clientY: 100,
    });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 600, clientY: 100 });
    expect(scroller.scrollLeft).toBe(0);
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 600, clientY: 100 });
  });

  it("does not pan when dragging task cards, buttons, or with touch", () => {
    render(<BoardHarness />);
    const scroller = getScroller();
    setGeometry(scroller, {
      clientWidth: 500,
      clientHeight: 500,
      scrollWidth: 1600,
      scrollLeft: 100,
    });
    const card = document.querySelector<HTMLElement>("[data-testid='task-card']")!;
    const button = document.querySelector<HTMLElement>("[data-testid='column-action']")!;

    for (const target of [card, button]) {
      fireEvent.pointerDown(target, {
        pointerType: "mouse",
        button: 0,
        pointerId: 1,
        clientX: 300,
        clientY: 100,
      });
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 220, clientY: 100 });
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 220, clientY: 100 });
      expect(scroller.scrollLeft).toBe(100);
      expect(scroller.dataset.panning).toBe("false");
    }

    fireEvent.pointerDown(scroller, {
      pointerType: "touch",
      button: 0,
      pointerId: 2,
      clientX: 300,
      clientY: 100,
    });
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 200, clientY: 100 });
    expect(scroller.scrollLeft).toBe(100);
    expect(scroller.dataset.panning).toBe("false");
  });

  it("ignores small pointer movement and stops panning on pointer cancel or unmount", () => {
    const { unmount } = render(<BoardHarness />);
    const scroller = getScroller();
    setGeometry(scroller, {
      clientWidth: 500,
      clientHeight: 500,
      scrollWidth: 1600,
      scrollLeft: 100,
    });

    fireEvent.pointerDown(scroller, {
      pointerType: "mouse",
      button: 0,
      pointerId: 1,
      clientX: 300,
      clientY: 100,
    });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 297, clientY: 100 });
    expect(scroller.scrollLeft).toBe(100);
    expect(scroller.dataset.panning).toBe("false");

    fireEvent.pointerMove(window, { pointerId: 1, clientX: 250, clientY: 100 });
    expect(scroller.dataset.panning).toBe("true");
    fireEvent.pointerCancel(window, { pointerId: 1 });
    expect(scroller.dataset.panning).toBe("false");
    expect(document.body.style.userSelect).toBe("");

    fireEvent.pointerDown(scroller, {
      pointerType: "mouse",
      button: 0,
      pointerId: 3,
      clientX: 300,
      clientY: 100,
    });
    fireEvent.pointerMove(window, { pointerId: 3, clientX: 250, clientY: 100 });
    expect(document.body.style.cursor).toBe("grabbing");
    unmount();
    expect(document.body.style.userSelect).toBe("");
    expect(document.body.style.cursor).toBe("");
  });
});
