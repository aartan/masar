/**
 * Scroll a scrollable container so `element` is vertically centred inside it,
 * without ever scrolling any other scrollable ancestor (the page behind a
 * modal or sheet must stay put). Only the container's own `scrollTo` is used.
 */
export function scrollElementIntoContainer(element: HTMLElement, container: HTMLElement): void {
  if (!container.contains(element)) return;
  const rect = element.getBoundingClientRect();
  const containerRect = container.getBoundingClientRect();
  const relativeTop = rect.top - containerRect.top + container.scrollTop;
  const target = relativeTop - container.clientHeight / 2 + rect.height / 2;
  container.scrollTo({ top: Math.max(0, target), behavior: "smooth" });
}
