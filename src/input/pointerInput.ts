import { DEFAULT_GESTURES, GestureRecognizer, type GestureEvent } from './gestures';

export interface PointerHandlers {
  /** Is this canvas point on the character? Asked once per gesture, at press. */
  hitTest(x: number, y: number): boolean;
  onGesture(event: GestureEvent, onCharacter: boolean): void;
  onWheel(deltaY: number): void;
  /** A mouse or pen moving with no button down (desktop hover gaze). */
  onHover?(x: number, y: number): void;
  onHoverEnd?(): void;
}

/**
 * Feeds DOM pointer events into the gesture recogniser and remembers whether each
 * gesture began on the character, which decides between "she reacts" and "the camera
 * moves" (DESIGN §8.1).
 */
export function attachPointerInput(el: HTMLElement, handlers: PointerHandlers): () => void {
  const recognizer = new GestureRecognizer();
  let onCharacter = false;
  let longPressTimer = 0;

  const local = (event: PointerEvent): { x: number; y: number } => {
    const rect = el.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  const dispatch = (events: GestureEvent[]): void => {
    for (const e of events) {
      if (e.type === 'press') {
        onCharacter = handlers.hitTest(e.x, e.y);
        window.clearTimeout(longPressTimer);
        longPressTimer = window.setTimeout(() => {
          dispatch(recognizer.longPress(performance.now()));
        }, DEFAULT_GESTURES.longPressMs);
      }
      if (e.type === 'release') window.clearTimeout(longPressTimer);
      handlers.onGesture(e, onCharacter);
    }
  };

  const down = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    el.setPointerCapture(event.pointerId);
    const p = local(event);
    dispatch(recognizer.down({ id: event.pointerId, x: p.x, y: p.y, t: event.timeStamp }));
  };
  const move = (event: PointerEvent): void => {
    if (!recognizer.active) {
      if (event.pointerType !== 'touch' && event.buttons === 0) {
        const p = local(event);
        handlers.onHover?.(p.x, p.y);
      }
      return;
    }
    const p = local(event);
    dispatch(recognizer.move({ id: event.pointerId, x: p.x, y: p.y, t: event.timeStamp }));
  };
  const up = (event: PointerEvent): void => {
    const p = local(event);
    dispatch(recognizer.up({ id: event.pointerId, x: p.x, y: p.y, t: event.timeStamp }));
  };
  const cancel = (event: PointerEvent): void => {
    const p = local(event);
    dispatch(recognizer.cancel({ id: event.pointerId, x: p.x, y: p.y, t: event.timeStamp }));
  };
  const leave = (event: PointerEvent): void => {
    if (event.pointerType !== 'touch' && !recognizer.active) handlers.onHoverEnd?.();
  };
  const wheel = (event: WheelEvent): void => {
    event.preventDefault();
    const lines = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? 400 : 1;
    handlers.onWheel(event.deltaY * lines);
  };
  // iOS Safari: stop its own pinch-zoom and double-tap zoom from fighting ours.
  const block = (event: Event): void => {
    event.preventDefault();
  };

  el.addEventListener('pointerdown', down);
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', cancel);
  el.addEventListener('lostpointercapture', cancel);
  el.addEventListener('pointerleave', leave);
  el.addEventListener('wheel', wheel, { passive: false });
  el.addEventListener('gesturestart', block);
  el.addEventListener('dblclick', block);
  el.addEventListener('contextmenu', block);
  return () => {
    el.removeEventListener('pointerdown', down);
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', cancel);
    el.removeEventListener('lostpointercapture', cancel);
    el.removeEventListener('pointerleave', leave);
    el.removeEventListener('wheel', wheel);
    el.removeEventListener('gesturestart', block);
    el.removeEventListener('dblclick', block);
    el.removeEventListener('contextmenu', block);
  };
}
