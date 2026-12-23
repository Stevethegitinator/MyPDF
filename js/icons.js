/* Line icons, 24 by 24. */
'use strict';
const ICONS = {
  select: '<path d="M5 3l6 16 2.5-6.5L20 10z"/>',
  text: '<path d="M5 7V5h14v2M12 5v14M9 19h6"/>',
  edit: '<path d="M4 7V5h11v2M9.5 5v13M7 18h4M14 19l5.5-5.5 1.5 1.5-5.5 5.5H14z"/>',
  image: '<rect x="3.5" y="5" width="17" height="14" rx="1.5"/><circle cx="8.5" cy="10" r="1.5"/><path d="M4 17l5-4 3 2 4-4 4.5 4"/>',
  sign: '<path d="M3 16c3 0 6-10 8-10s-3 11-1 11 2.5-5 4-5 0 4 2 4 2-1 5-1M3 20h18"/>',
  table: '<rect x="3.5" y="5" width="17" height="14" rx="1"/><path d="M3.5 10h17M3.5 14.5h17M9.5 5v14M15 5v14"/>',
  ink: '<path d="M4 20l1-4L16 5l3 3L8 19zM14 7l3 3"/>',
  highlight: '<path d="M8 14l7-9 4 3-7 9-4 1zM8 14l-3 4h4M4 21h16"/>',
  rect: '<rect x="4" y="6" width="16" height="12" rx=".5"/>', ellipse: '<ellipse cx="12" cy="12" rx="8.5" ry="6.5"/>',
  line: '<path d="M5 19L19 5"/>', arrow: '<path d="M5 19L19 5M11 5h8v8"/>',
  link: '<path d="M10 14a4 4 0 005.7 0l3-3A4 4 0 0013 5.3l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>',
  whiteout: '<path d="M8 19l-4-4 9-10 6 6-7 8zM9 10l6 6M7 19h13"/>',
  redact: '<path d="M4 6h16M4 18h9"/><rect x="4" y="9.5" width="16" height="5" fill="currentColor"/>',
  undo: '<path d="M8 5L4 9l4 4M4 9h10a5.5 5.5 0 010 11h-3"/>', redo: '<path d="M16 5l4 4-4 4M20 9H10a5.5 5.5 0 000 11h3"/>',
  search: '<circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5"/>', close: '<path d="M6 6l12 12M18 6L6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', minus: '<path d="M5 12h14"/>', menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  rotate: '<path d="M19 12a7 7 0 11-2-5l2 2M19 4v5h-5"/>', copy: '<rect x="8" y="8" width="12" height="12" rx="1.5"/><path d="M16 8V5.5A1.5 1.5 0 0014.5 4h-9A1.5 1.5 0 004 5.5v9A1.5 1.5 0 005.5 16H8"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/>', extract: '<path d="M13 4H6v16h12v-7M14 4h6v6M20 4l-9 9"/>',
  up: '<path d="M6 14l6-6 6 6"/>', down: '<path d="M6 10l6 6 6-6"/>', grid: '<rect x="4" y="4" width="6.5" height="7"/><rect x="13.5" y="4" width="6.5" height="7"/><rect x="4" y="14" width="6.5" height="6"/><rect x="13.5" y="14" width="6.5" height="6"/>',
  pages: '<rect x="4" y="4" width="16" height="16" rx="1.5"/><path d="M9.5 4v16"/>', sliders: '<path d="M4 8h9M17 8h3M4 16h3M11 16h9"/><circle cx="15" cy="8" r="2"/><circle cx="9" cy="16" r="2"/>',
  rotateleft: '<path d="M5 12a7 7 0 102-5L5 9M5 4v5h5"/>', fliph: '<path d="M12 4v16M9 7L4 17h5zM15 7l5 10h-5z"/>', flipv: '<path d="M4 12h16M7 9L17 4v5zM7 15l10 5v-5z"/>', crop: '<path d="M7 3v14h14M3 7h14v14"/>',
  front: '<rect x="8" y="8" width="8" height="8" fill="currentColor"/><path d="M5 12V5h7M12 19h7v-7"/>', back: '<rect x="4" y="4" width="9" height="9"/><rect x="11" y="11" width="9" height="9" fill="currentColor"/>',
  file: '<path d="M6 3h8l4 4v14H6zM14 3v4h4"/>',
};
const icon = (name) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
