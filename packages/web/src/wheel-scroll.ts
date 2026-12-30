/** Scrolls the app with the wheel: a phone has none, so the wheel moves a finger of its own. */

/** How long a browser takes wheel events for one gesture (Chromium, mouse_wheel_phase_handler.h, kDefaultMouseWheelLatchingTransaction). */
const GESTURE_TIMEOUT_MS = 500;
/** The points of a line, for a wheel that counts in lines (Chromium's kWheelScrollLines of 3 for 100 pixels, per line). */
const LINE = 100 / 3;

export type WheelPhase = 'began' | 'moved' | 'cancelled';

/**
 * `touch` gets the finger in points of the app, whose window has the size `sizeOf` says. The finger ends
 * by being cancelled: then nothing takes it for a tap, and the list does not glide on by itself.
 */
export function attachWheel(
  canvas: HTMLElement,
  sizeOf: () => { width: number; height: number },
  touch: (phase: WheelPhase, x: number, y: number) => void
): () => void {
  let finger: { x: number; y: number; timer: ReturnType<typeof setTimeout> | undefined } | null = null;
  const end = () => {
    if (!finger) return;
    clearTimeout(finger.timer);
    const { x, y } = finger;
    finger = null;
    touch('cancelled', x, y);
  };
  const onWheel = (event: WheelEvent) => {
    // A pinch on a trackpad comes as a wheel with the control key.
    event.preventDefault();
    if (event.ctrlKey || (event.deltaX === 0 && event.deltaY === 0)) return;
    const box = canvas.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return;
    const size = sizeOf();
    const [across, down] = [size.width / box.width, size.height / box.height];
    if (finger) clearTimeout(finger.timer);
    else {
      const [x, y] = [(event.clientX - box.x) * across, (event.clientY - box.y) * down];
      finger = { x, y, timer: undefined };
      touch('began', x, y);
    }
    const isPages = event.deltaMode === WheelEvent.DOM_DELTA_PAGE;
    const [unitX, unitY] = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? [LINE, LINE] : isPages ? [size.width, size.height] : [across, down];
    finger.x -= event.deltaX * unitX;
    finger.y -= event.deltaY * unitY;
    finger.timer = setTimeout(end, GESTURE_TIMEOUT_MS);
    touch('moved', finger.x, finger.y);
  };
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('pointerdown', end, true);
  return () => {
    end();
    canvas.removeEventListener('wheel', onWheel);
    canvas.removeEventListener('pointerdown', end, true);
  };
}
