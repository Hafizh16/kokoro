import { describe, expect, it } from 'vitest';
import { GestureRecognizer, type GestureEvent } from '../src/input/gestures';

const types = (events: GestureEvent[]) => events.map((e) => e.type);

describe('GestureRecognizer', () => {
  it('recognises a tap and then a double tap', () => {
    const g = new GestureRecognizer();
    expect(types(g.down({ id: 1, x: 100, y: 100, t: 0 }))).toEqual(['press']);
    expect(types(g.up({ id: 1, x: 101, y: 100, t: 120 }))).toEqual(['tap', 'release']);
    g.down({ id: 1, x: 105, y: 102, t: 250 });
    expect(types(g.up({ id: 1, x: 105, y: 102, t: 330 }))).toEqual(['tap', 'doubletap', 'release']);
  });

  it('does not report a double tap for slow or distant second taps', () => {
    const g = new GestureRecognizer();
    g.down({ id: 1, x: 100, y: 100, t: 0 });
    g.up({ id: 1, x: 100, y: 100, t: 100 });
    g.down({ id: 1, x: 300, y: 100, t: 200 });
    expect(types(g.up({ id: 1, x: 300, y: 100, t: 260 }))).toEqual(['tap', 'release']);
    g.down({ id: 1, x: 300, y: 100, t: 900 });
    expect(types(g.up({ id: 1, x: 300, y: 100, t: 950 }))).toEqual(['tap', 'release']);
  });

  it('treats a long stationary press as neither tap nor drag', () => {
    const g = new GestureRecognizer();
    g.down({ id: 1, x: 10, y: 10, t: 0 });
    expect(types(g.up({ id: 1, x: 10, y: 10, t: 800 }))).toEqual(['release']);
  });

  it('fires a long press for a still finger, and then no tap', () => {
    const g = new GestureRecognizer();
    g.down({ id: 1, x: 10, y: 10, t: 0 });
    expect(types(g.longPress(300))).toEqual([]);
    g.move({ id: 1, x: 13, y: 12, t: 400 });
    expect(g.longPress(500)).toEqual([{ type: 'longpress', x: 10, y: 10 }]);
    expect(types(g.up({ id: 1, x: 13, y: 12, t: 700 }))).toEqual(['release']);
  });

  it('does not long-press a drag, a pinch or a lifted finger', () => {
    const drag = new GestureRecognizer();
    drag.down({ id: 1, x: 10, y: 10, t: 0 });
    drag.move({ id: 1, x: 60, y: 10, t: 100 });
    expect(drag.longPress(500)).toEqual([]);
    const pinch = new GestureRecognizer();
    pinch.down({ id: 1, x: 10, y: 10, t: 0 });
    pinch.down({ id: 2, x: 90, y: 10, t: 10 });
    expect(pinch.longPress(500)).toEqual([]);
    const lifted = new GestureRecognizer();
    lifted.down({ id: 1, x: 10, y: 10, t: 0 });
    lifted.up({ id: 1, x: 10, y: 10, t: 100 });
    expect(lifted.longPress(500)).toEqual([]);
  });

  it('starts a drag after the slop distance and reports release velocity', () => {
    const g = new GestureRecognizer();
    g.down({ id: 1, x: 0, y: 0, t: 0 });
    expect(g.move({ id: 1, x: 5, y: 0, t: 16 })).toEqual([]);
    const start = g.move({ id: 1, x: 20, y: 0, t: 32 });
    expect(types(start)).toEqual(['dragstart', 'drag']);
    g.move({ id: 1, x: 40, y: 0, t: 48 });
    g.move({ id: 1, x: 60, y: 0, t: 64 });
    const end = g.up({ id: 1, x: 80, y: 0, t: 80 });
    expect(end).toContainEqual({ type: 'dragend', vx: 1250, vy: 0 });
  });

  it('reports zero velocity when the finger paused before lifting', () => {
    const g = new GestureRecognizer();
    g.down({ id: 1, x: 0, y: 0, t: 0 });
    g.move({ id: 1, x: 50, y: 0, t: 20 });
    const end = g.up({ id: 1, x: 50, y: 0, t: 400 });
    expect(end).toContainEqual({ type: 'dragend', vx: 0, vy: 0 });
  });

  it('turns a second finger into a pinch with relative scale and centre pan', () => {
    const g = new GestureRecognizer();
    g.down({ id: 1, x: 100, y: 100, t: 0 });
    expect(types(g.down({ id: 2, x: 200, y: 100, t: 10 }))).toEqual(['pinchstart']);
    const [pinch] = g.move({ id: 2, x: 300, y: 100, t: 30 });
    expect(pinch).toEqual({ type: 'pinch', scale: 2, dx: 50, dy: 0 });
  });

  it('ends a drag cleanly when a second finger lands', () => {
    const g = new GestureRecognizer();
    g.down({ id: 1, x: 0, y: 0, t: 0 });
    g.move({ id: 1, x: 40, y: 0, t: 16 });
    expect(types(g.down({ id: 2, x: 100, y: 0, t: 30 }))).toEqual(['dragend', 'pinchstart']);
  });

  it('ignores the remaining finger after a pinch until all fingers lift', () => {
    const g = new GestureRecognizer();
    g.down({ id: 1, x: 0, y: 0, t: 0 });
    g.down({ id: 2, x: 100, y: 0, t: 5 });
    expect(types(g.up({ id: 2, x: 100, y: 0, t: 100 }))).toEqual(['pinchend']);
    expect(g.move({ id: 1, x: 80, y: 0, t: 120 })).toEqual([]);
    expect(types(g.up({ id: 1, x: 80, y: 0, t: 130 }))).toEqual(['release']);
    expect(g.active).toBe(false);
  });

  it('cancels gracefully (e.g. the OS takes over the touch)', () => {
    const g = new GestureRecognizer();
    g.down({ id: 1, x: 0, y: 0, t: 0 });
    g.move({ id: 1, x: 40, y: 0, t: 16 });
    expect(types(g.cancel({ id: 1, x: 40, y: 0, t: 20 }))).toEqual(['dragend', 'release']);
  });
});
