'use strict';
const marks = {
  package: 'M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5M12 12v10M7 4.8l9 5',
  receive: 'M12 3v17m-7-7 7 7 7-7',
  send: 'M12 21V4m-7 7 7-7 7 7',
  devices: 'M13 17H3V4h17v4M8 17v3m-3 0h7M16 10h6v11h-6zM19 19h.1',
  cloud: 'M6 19a5 5 0 0 1-.5-10 6.5 6.5 0 0 1 12.7 1.5A4.3 4.3 0 0 1 18 19Z',
  exit: 'M10 4H4v16h6m-1-8h12m-4-4 4 4-4 4',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6',
  more: 'M4 12h.5m7 0h.5m7 0h.5',
  overview: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  sites: 'M9 3h6v5H9zM2 16h7v5H2zM15 16h7v5h-7zM12 8v4m-6 4v-4h12v4',
  users:
    'M14 20v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2M12 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0M16 4a3.6 3.6 0 0 1 0 7M17 14q4 1 4 5',
  access: 'M12 2 3.5 5.5v6q.5 7 8.5 10.5 8-3.5 8.5-10.5v-6zM8.5 12l2.5 2.5 5-5',
  plan: 'M4 6h5m4 0h7M4 17h10m4 0h2M9 3h4v6H9zM14 14h4v6h-4z',
  logs: 'M5 2.5H15L20 8v13H5zM14 3v6h5M9 12h7m-7 4h5',
  bell: 'M4 17c4-5-1-13 8-13s4 8 8 13ZM10 20q2 3 4 0M12 2v2',
  plus: 'M5 12h14M12 5v14',
  refresh: 'M20 10a8 8 0 0 0-14-3L3 10m0-6v6h6M4 14a8 8 0 0 0 14 3l3-3m0 6v-6h-6',
  expand: 'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
  close: 'M5 5l14 14M5 19 19 5',
  activity: 'M2 12h5l3-9 4 18 3-9h5',
  speed: 'M3 18a10 10 0 1 1 18 0M5 18h14M12 14l5-6M5 11l2 .5M12 4v2',
  arrows: 'M8 20V4L3 9m13-5v16l5-5',
  menu: 'M3 5h18M3 12h18M3 19h18',
  chev: 'M10 6l6 6-6 6',
  down: 'M12 3v12M7 10l5 5 5-5M4 16v5h16v-5',
  info: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 11v5M12 7v.5',
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 6v6l4 2',
  link: 'M9 15l6-6M7 12l-2 2a4 4 0 0 0 6 6l3-3M17 12l2-2a4 4 0 0 0-6-6l-3 3',
  panel: 'M3 4h18v16H3zM9 4v16',
  check: 'M4 12l5 5L20 6',
  copy: 'M8 8h12v13H8zM4 16V3h11',
  server: 'M3 4h18v6H3zM3 14h18v6H3zM6 7h1m-1 10h1',
};
const icon = (k, s = 19) =>
  '<svg aria-hidden="true" viewBox="0 0 24 24" width="' +
  s +
  '" height="' +
  s +
  '" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="' +
  marks[k] +
  '"/></svg>';
const logo =
  '<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M3 12 20 2l17 10-9 5-8-5-8 5v10l-9 5Z" fill="#9B0303"/><path d="m37 16-17 10-5-3v10l5 4 17-10Z" fill="#D84D50"/><path d="m15 19 5-3 5 3-5 3z" fill="#EFA4A6"/></svg>';
let artId = 0;
function art(type) {
  const n = 'grad' + ++artId,
    g = 'url(#' + n + ')';
  const slab = (y, c) =>
    `<g transform="translate(0 ${y})"><path d="M12 61h136v12q0 5-7 8L87 102q-7 3-14 0L19 81q-7-3-7-8Z" fill="#A7A6AB"/><path d="m80 87 68-26v12q0 5-7 8l-54 21q-3 2-7 2Z" fill="#72737E"/><path d="M12 59q0-4 8-7l52-20q8-3 16 0l52 20q16 6 0 13L88 86q-8 3-16 0L20 65q-8-3-8-6Z" fill="${c}" stroke="#A7A6AB"/><path d="M18 68l50 20v9L18 77Z" fill="#524C50"/><path d="m25 75 3 1m5 2 3 1m5 2 3 1" stroke="#5bfdd4" stroke-width="3"/><path d="M95 89l42-17" stroke="#524C50" stroke-width="4"/></g>`;
  let shape;
  if (type === 'hub')
    shape = `<ellipse cx="80" cy="114" rx="66" ry="14" fill="#F9EAEB" opacity=".44"/>${slab(21, '#FCFCFD')}${slab(1, '#FCFCFD')}<path d="M59 65a16 16 0 0 1-2-32A24 24 0 0 1 104 31a17 17 0 0 1 1 34Z" fill="#7A0202" transform="translate(-3 4)"/><path d="M59 65a16 16 0 0 1-2-32A24 24 0 0 1 104 31a17 17 0 0 1 1 34Z" fill="${g}" stroke="#9B0303"/><path d="m72 35 9-4 9 4v6q0 7-9 11-9-4-9-11Z" fill="#FFFFFF"/><path d="m77 41 3 3 6-7" stroke="#9B0303" fill="none" stroke-width="2.5"/>`;
  else if (type === 'home')
    shape =
      '<path fill="#FCDFDF" d="M18 53 76 18l62 32v54L80 127 18 97Z"/><path fill="#F6F6F8" d="m18 53 35-35 32 38v69L18 99Z"/><path fill="#D84D50" d="m6 59 47-50 51 8 47 43-62 8-36-44-36 42Z"/><path fill="#D84D50" d="m53 9 51 8 47 43-62 8Z"/><path fill="#524C50" d="m41 71 23 8v37l-23-8zm60 7 24-8v21l-24 8Z"/><path d="M38 54Q52 43 67 57M44 61q9-7 16 1" fill="none" stroke="#524C50" stroke-width="5"/>';
  else if (type === 'users')
    shape =
      '<path d="M17 10h100q6 0 6 6v78H10V17q0-7 7-7" fill="#524C50"/><path d="M17 17h99v69H17z" fill="#FCDFDF"/><path d="M17 75 87 17h29v69H17Z" fill="#F2BEC0"/><path d="M10 94h113l12 13H0Z" fill="#A7A6AB"/><path d="M0 107h135v5H0Z" fill="#72737E"/><rect x="94" y="44" width="50" height="84" rx="8" fill="#524C50"/><rect x="99" y="50" width="40" height="69" rx="4" fill="#EFA4A6"/><path d="M106 50h26" stroke="#524C50" stroke-width="6"/>';
  else
    shape =
      (type === 'studio'
        ? '<path d="M35 65V10M123 65V10" stroke="#524C50" stroke-width="8" stroke-linecap="round"/>'
        : '') +
      slab(12, '#E6E5E8') +
      (type === 'studio' ? '' : slab(-13, '#EFEFF2')) +
      '<path d="M56 48l24-9 24 9-24 10Z" fill="' +
      (type === 'studio' ? '#D84D50' : '#9B0303') +
      '"/>';
  return `<svg class="art" aria-hidden="true" viewBox="0 0 160 134"><defs><linearGradient id="${n}" x2=".4" y2="1"><stop stop-color="#D84D50"/><stop offset="1" stop-color="#9B0303"/></linearGradient></defs>${shape}</svg>`;
}
