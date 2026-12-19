import { h } from './dom';

export interface DebugSource {
  stats(): Record<string, string | number>;
}

/** `?debug` overlay: frame time, quality tier, draw calls and rig facts, 4 times a second. */
export function mountDebugOverlay(parent: HTMLElement, source: DebugSource): void {
  const pre = h('pre', { class: 'debug', attrs: { 'aria-hidden': 'true' } });
  parent.append(pre);
  const refresh = (): void => {
    pre.textContent = Object.entries(source.stats())
      .map(([k, v]) => `${k.padEnd(10)} ${typeof v === 'number' ? (Number.isInteger(v) ? v : v.toFixed(2)) : v}`)
      .join('\n');
  };
  refresh();
  window.setInterval(refresh, 250);
}
