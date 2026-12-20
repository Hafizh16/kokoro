/**
 * Inline SVG icon set: 24 px grid, 1.75 px strokes, round caps and joins
 * (DESIGN §9.1). Drawn for KOKORO; no emoji anywhere.
 */
const paths = {
  upload: '<path d="M12 15.5V4.5"/><path d="M7.5 9 12 4.5 16.5 9"/><path d="M4.5 14.5v3a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-3"/>',
  folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h3.6l2 2.2h7.4a2 2 0 0 1 2 2v7.8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  person: '<circle cx="12" cy="7.5" r="3.25"/><path d="M5.5 19.5c.6-3.6 3.2-5.75 6.5-5.75s5.9 2.15 6.5 5.75"/>',
  close: '<path d="M6.5 6.5 17.5 17.5"/><path d="M17.5 6.5 6.5 17.5"/>',
  alert: '<path d="M12 8.25v4.75"/><path d="M12 16.4v.1"/><path d="M10.3 4.4 3.2 16.9A2 2 0 0 0 4.9 20h14.2a2 2 0 0 0 1.7-3.1L13.7 4.4a2 2 0 0 0-3.4 0z"/>',
  check: '<path d="M5.5 12.5 10 17l8.5-9.5"/>',
  chevron: '<path d="M9.5 6.5 15 12l-5.5 5.5"/>',
  heart: '<path d="M12 19.25s-7-4.35-7-9.4A3.85 3.85 0 0 1 12 7.6a3.85 3.85 0 0 1 7 2.25c0 5.05-7 9.4-7 9.4z"/>',
  trash: '<path d="M5 7h14"/><path d="M9.5 7V5.5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1V7"/><path d="M6.8 7l.8 11.2a1.5 1.5 0 0 0 1.5 1.3h5.8a1.5 1.5 0 0 0 1.5-1.3L17.2 7"/>',
  info: '<circle cx="12" cy="12" r="8.25"/><path d="M12 11v5"/><path d="M12 7.9v.1"/>',
  sliders:
    '<path d="M4.5 7h8.25"/><path d="M17.25 7h2.25"/><circle cx="15" cy="7" r="2.25"/><path d="M4.5 12h2.75"/><path d="M11.75 12h7.75"/><circle cx="9.5" cy="12" r="2.25"/><path d="M4.5 17h9.25"/><path d="M18.25 17h1.25"/><circle cx="16" cy="17" r="2.25"/>',
  face: '<circle cx="12" cy="12" r="8.25"/><path d="M9.25 10v.6"/><path d="M14.75 10v.6"/><path d="M8.9 14.2c.8 1.15 1.85 1.75 3.1 1.75s2.3-.6 3.1-1.75"/>',
  mic: '<rect x="9" y="3.75" width="6" height="10.5" rx="3"/><path d="M6 11.25a6 6 0 0 0 12 0"/><path d="M12 17.25v3"/>',
  search: '<circle cx="10.75" cy="10.75" r="5.75"/><path d="M15 15l4.5 4.5"/>',
} as const;

export type IconName = keyof typeof paths;

export function icon(name: IconName, size = 24): SVGSVGElement {
  const wrapper = document.createElement('span');
  wrapper.innerHTML =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" ` +
    `stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">` +
    `${paths[name]}</svg>`;
  const svg = wrapper.firstElementChild;
  if (!(svg instanceof SVGSVGElement)) throw new Error(`icon ${name} failed to build`);
  svg.classList.add('icon');
  return svg;
}
