import * as React from "react";

type ScrollDirection = -1 | 1;

interface ScrollState {
  hasOverflow: boolean;
  canScrollLeft: boolean;
  canScrollRight: boolean;
}

const NO_SCROLL_STATE: ScrollState = {
  hasOverflow: false,
  canScrollLeft: false,
  canScrollRight: false,
};

const NON_PAN_TARGET_SELECTOR = [
  "[data-task-id]",
  "button",
  "a",
  "input",
  "textarea",
  "select",
  "option",
  "label",
  "[contenteditable='true']",
  "[role='button']",
  "[role='menu']",
  "[role='dialog']",
].join(", ");

const PAN_THRESHOLD = 4;

/**
 * Scroll coordinates run from 0 to +max in LTR, but from -max to 0 in RTL.
 * Keeping both bounds explicit lets physical left/right actions and drag
 * panning use the same arithmetic in either direction.
 */
function getScrollBounds(element: HTMLElement): { min: number; max: number; wheelSign: 1 | -1 } {
  const maxScroll = Math.max(0, element.scrollWidth - element.clientWidth);
  const isRtl = window.getComputedStyle(element).direction === "rtl";
  return isRtl
    ? { min: -maxScroll, max: 0, wheelSign: -1 }
    : { min: 0, max: maxScroll, wheelSign: 1 };
}

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Makes the Kanban board easy to move horizontally without relying on the thin
 * bottom scrollbar: wheel translation, mouse drag-to-pan, and column-step
 * scrolling for header controls. Native horizontal/touch scrolling and vertical
 * scrolling inside columns are left untouched.
 */
export function useBoardHorizontalScroll(contentKey: string | number = 0) {
  const scrollerElementRef = React.useRef<HTMLDivElement | null>(null);
  const [scrollerNode, setScrollerNode] = React.useState<HTMLDivElement | null>(null);
  const scrollStateRef = React.useRef<ScrollState>(NO_SCROLL_STATE);
  const [scrollState, setScrollState] = React.useState<ScrollState>(NO_SCROLL_STATE);
  const [isPanning, setIsPanning] = React.useState(false);

  const scrollerRef = React.useCallback((node: HTMLDivElement | null) => {
    scrollerElementRef.current = node;
    setScrollerNode(node);
  }, []);

  const applyScrollState = React.useCallback((next: ScrollState) => {
    const previous = scrollStateRef.current;
    if (
      previous.hasOverflow === next.hasOverflow &&
      previous.canScrollLeft === next.canScrollLeft &&
      previous.canScrollRight === next.canScrollRight
    ) {
      return;
    }
    scrollStateRef.current = next;
    setScrollState(next);
  }, []);

  const updateScrollState = React.useCallback(() => {
    const element = scrollerElementRef.current;
    if (!element) {
      applyScrollState(NO_SCROLL_STATE);
      return;
    }
    const { min, max } = getScrollBounds(element);
    applyScrollState({
      hasOverflow: max - min > 1,
      canScrollLeft: element.scrollLeft > min + 1,
      canScrollRight: element.scrollLeft < max - 1,
    });
  }, [applyScrollState]);

  React.useEffect(() => {
    if (!scrollerNode) return;
    let cancelled = false;
    // Measuring layout after commit is asynchronous so the initial state sync
    // doesn't cascade a render from inside the effect body.
    queueMicrotask(() => {
      if (!cancelled) updateScrollState();
    });
    return () => {
      cancelled = true;
    };
  }, [scrollerNode, contentKey, updateScrollState]);

  React.useEffect(() => {
    if (!scrollerNode) return;
    const element: HTMLDivElement = scrollerNode;

    function handleScroll() {
      updateScrollState();
    }

    let resizeObserver: ResizeObserver | null = null;
    let windowResizeAttached = false;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(handleScroll);
      resizeObserver.observe(element);
    } else {
      window.addEventListener("resize", handleScroll);
      windowResizeAttached = true;
    }

    function normalizeDelta(delta: number, mode: number) {
      if (mode === 1) return delta * 16;
      if (mode === 2) return delta * element.clientHeight;
      return delta;
    }

    function handleWheel(event: WheelEvent) {
      if (event.defaultPrevented || event.ctrlKey) return;
      if (element.scrollWidth <= element.clientWidth + 1) return;
      const { wheelSign } = getScrollBounds(element);

      if (event.shiftKey) {
        const rawDelta = event.deltaY !== 0 ? event.deltaY : event.deltaX;
        if (rawDelta === 0) return;
        event.preventDefault();
        element.scrollLeft += wheelSign * normalizeDelta(rawDelta, event.deltaMode);
        updateScrollState();
        return;
      }

      // Native horizontal trackpad/tilt-wheel scrolling already works.
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      if (event.deltaY === 0) return;

      const target = event.target;
      const columnScroller =
        target instanceof Element ? target.closest<HTMLElement>("[data-column-scroller]") : null;
      // A column with its own tall task list keeps vertical wheel scrolling.
      if (columnScroller && columnScroller.scrollHeight > columnScroller.clientHeight + 1) {
        return;
      }

      event.preventDefault();
      element.scrollLeft += wheelSign * normalizeDelta(event.deltaY, event.deltaMode);
      updateScrollState();
    }

    let pan: {
      pointerId: number;
      startX: number;
      startScrollLeft: number;
      active: boolean;
    } | null = null;
    let previousUserSelect = "";
    let previousCursor = "";

    function removePanListeners() {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerCancel);
      window.removeEventListener("blur", handleWindowBlur);
    }

    function endPan() {
      if (pan?.active) {
        document.body.style.userSelect = previousUserSelect;
        document.body.style.cursor = previousCursor;
        setIsPanning(false);
      }
      if (pan) {
        try {
          element.releasePointerCapture?.(pan.pointerId);
        } catch {
          /* Pointer capture can already be released by the browser. */
        }
      }
      pan = null;
      removePanListeners();
    }

    function handlePointerMove(event: PointerEvent) {
      if (!pan || event.pointerId !== pan.pointerId) return;
      const dx = event.clientX - pan.startX;
      if (!pan.active) {
        if (Math.abs(dx) < PAN_THRESHOLD) return;
        pan.active = true;
        previousUserSelect = document.body.style.userSelect;
        previousCursor = document.body.style.cursor;
        document.body.style.userSelect = "none";
        document.body.style.cursor = "grabbing";
        setIsPanning(true);
      }
      const nextScrollLeft = pan.startScrollLeft - dx;
      const { min, max } = getScrollBounds(element);
      element.scrollLeft = Math.min(max, Math.max(min, nextScrollLeft));
      updateScrollState();
    }

    function handlePointerUp(event: PointerEvent) {
      if (!pan || event.pointerId !== pan.pointerId) return;
      endPan();
    }

    function handlePointerCancel(event: PointerEvent) {
      if (!pan || event.pointerId !== pan.pointerId) return;
      endPan();
    }

    function handleWindowBlur() {
      if (pan) endPan();
    }

    function handlePointerDown(event: PointerEvent) {
      if (pan) return;
      if (event.pointerType !== "mouse" || event.button !== 0) return;
      if (element.scrollWidth <= element.clientWidth + 1) return;
      const target = event.target;
      if (target instanceof Element && target.closest(NON_PAN_TARGET_SELECTOR)) return;

      const rect = element.getBoundingClientRect();
      if (
        element.clientWidth > 0 &&
        element.clientHeight > 0 &&
        (event.clientX >= rect.left + element.clientWidth ||
          event.clientY >= rect.top + element.clientHeight)
      ) {
        // Let the native horizontal scrollbar handle drags on its track/thumb.
        return;
      }

      event.preventDefault();
      pan = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startScrollLeft: element.scrollLeft,
        active: false,
      };
      try {
        element.setPointerCapture?.(event.pointerId);
      } catch {
        /* Pointer capture is optional; window listeners still track the pan. */
      }
      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", handlePointerUp);
      window.addEventListener("pointercancel", handlePointerCancel);
      window.addEventListener("blur", handleWindowBlur);
    }

    element.addEventListener("scroll", handleScroll, { passive: true });
    element.addEventListener("wheel", handleWheel, { passive: false });
    element.addEventListener("pointerdown", handlePointerDown);

    return () => {
      endPan();
      element.removeEventListener("scroll", handleScroll);
      element.removeEventListener("wheel", handleWheel);
      element.removeEventListener("pointerdown", handlePointerDown);
      resizeObserver?.disconnect();
      if (windowResizeAttached) window.removeEventListener("resize", handleScroll);
    };
  }, [scrollerNode, updateScrollState]);

  const scrollByColumn = React.useCallback(
    (direction: ScrollDirection) => {
      const element = scrollerElementRef.current;
      if (!element) return;
      const firstColumn = element.querySelector<HTMLElement>("[data-column-id]");
      const styles = window.getComputedStyle(element);
      const gap = Number.parseFloat(styles.columnGap || styles.gap || "") || 12;
      const columnWidth = firstColumn?.getBoundingClientRect().width ?? 0;
      const step =
        columnWidth > 0 ? columnWidth + gap : Math.max(240, Math.round(element.clientWidth * 0.8));
      const left = direction * step;
      const behavior: ScrollBehavior = prefersReducedMotion() ? "auto" : "smooth";

      if (typeof element.scrollBy === "function") {
        element.scrollBy({ left, behavior });
      } else {
        element.scrollLeft += left;
        updateScrollState();
      }
    },
    [updateScrollState],
  );

  return {
    scrollerRef,
    hasOverflow: scrollState.hasOverflow,
    canScrollLeft: scrollState.canScrollLeft,
    canScrollRight: scrollState.canScrollRight,
    isPanning,
    scrollByColumn,
  };
}
