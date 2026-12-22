import * as React from "react";

const calm = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/** A short tick in the direction a value moved: 1 for up, -1 for down. */
export function tick(element: Element | null, direction: 1 | -1) {
  if (calm()) return;
  element?.animate([{ transform: `translateY(${direction * 7}px)`, opacity: 0.2 }, { transform: "none", opacity: 1 }], { duration: 190, easing: "cubic-bezier(.2,.8,.2,1)" });
}

/** A small head-shake for input that cannot be accepted. */
export function shake(element: Element | null) {
  if (calm()) return;
  element?.animate([0, -6, 5, -3, 2, 0].map((x) => ({ transform: `translateX(${x}px)` })), { duration: 340, easing: "ease-out" });
}

/** Holds on to a value for a moment after it clears, so its element can animate out. */
export function useExit<T>(value: T | null, ms = 170): { shown: T | null; leaving: boolean } {
  const [last, setLast] = React.useState(value);
  if (value !== null && value !== last) setLast(value);
  const leaving = value === null && last !== null;
  React.useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setLast(null), ms);
    return () => window.clearTimeout(timer);
  }, [leaving, ms]);
  return { shown: value ?? last, leaving };
}

/**
 * Switches the theme like a sunset or a sunrise: the daylight shrinks into the
 * button that was pressed, or spreads out from it.
 */
export function switchDaylight(toDark: boolean, from: Element, apply: () => void) {
  const root = document.documentElement;
  if (!document.startViewTransition || calm()) { apply(); return; }
  const box = from.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const y = box.top + box.height / 2;
  const reach = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
  const circles = [`circle(0px at ${x}px ${y}px)`, `circle(${reach}px at ${x}px ${y}px)`];
  root.classList.add("theme-switching");
  const transition = document.startViewTransition(apply);
  transition.ready.then(() => {
    root.animate({ clipPath: toDark ? circles.reverse() : circles }, { duration: 480, easing: "cubic-bezier(.5,0,.2,1)", fill: "both", pseudoElement: toDark ? "::view-transition-old(root)" : "::view-transition-new(root)" });
  }).catch(() => undefined); // Skipped when the window is hidden; the theme still changes.
  void transition.finished.finally(() => root.classList.remove("theme-switching"));
}
