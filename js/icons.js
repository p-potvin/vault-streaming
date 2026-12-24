// js/icons.js - Centralized SVG Icon Dictionary styled according to VaultWares Revisited standards

window.icons = {
  success: (cls = '', style = '') => `<svg class="${cls}" style="${style}" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--vt-success, #22c55e)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>`,
  error: (cls = '', style = '') => `<svg class="${cls}" style="${style}" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--vt-error, #ef4444)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>`,
  play: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"/></svg>`,
  pause: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="4" width="4" height="16" /><rect x="14" y="4" width="4" height="16" /></svg>`,
  tv: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="15" rx="2" ry="2"></rect><polyline points="17 2 12 7 7 2"></polyline></svg>`,
  movie: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>`,
  globe: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>`,
  plus: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`,
  minus: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"/></svg>`,
  search: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`,
  close: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
  folder: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`,
  lightning: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`,
  cloud: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
  volume: (cls = '', style = '', pathContent = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${pathContent}</svg>`,
  subtitles: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M 21 9 L 21 17 C 21 18.1 20.1 19 19 19 L 5 19 C 3.9 19 3 18.1 3 17 L 3 7 C 3 5.9 3.9 5 5 5 L 15 5" /><line x1="18" y1="5" x2="19" y2="5" /><path d="M 7 10 L 13 10" /><path d="M 7 14 L 17 14" /></svg>`,
  magic: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>`,
  lock: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>`,
  star: (cls = '', style = '', fill = 'none', stroke = 'currentColor') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="${fill}" stroke="${stroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`,
  info: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>`,
  heart: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>`,
  library: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>`,
  checkmark: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`,
  filmRoll: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18"/><line x1="7" y1="2" x2="7" y2="22"/><line x1="17" y1="2" x2="17" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="2" y1="7" x2="7" y2="7"/><line x1="2" y1="17" x2="7" y2="17"/><line x1="17" y1="17" x2="22" y2="17"/><line x1="17" y1="7" x2="22" y2="7"/></svg>`,
  arrowUp: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>`,
  arrowDown: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/></svg>`,
  refresh: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>`,
  musicNote: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`,

  // ============================================================================
  // TYPE-A: PHOTO EDITOR SUBSYSTEM
  // ============================================================================
  layers: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M 12 4 L 20 8 L 12 12 L 4 8 Z" /><path d="M 4 12 L 12 16 L 20 12" /><path d="M 6 15.5 L 12 19 L 18 15.5" /></svg>`,
  crop: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M 6 2 V 18 H 22" /><path d="M 18 22 V 7" /><path d="M 14 6 H 6" /></svg>`,
  exposure: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M 21 12 A 9 9 0 0 1 12 21 A 9 9 0 0 1 3 12 Z" /><path d="M 12 2 V 22" /><line x1="12" y1="6" x2="17" y2="6" /><line x1="12" y1="10" x2="19" y2="10" /><line x1="12" y1="14" x2="18" y2="14" /><line x1="12" y1="18" x2="15" y2="18" /></svg>`,

  // ============================================================================
  // TYPE-B: MUSIC PLAYER SUBSYSTEM
  // ============================================================================
  equalizer: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="20" x2="4" y2="10" /><line x1="4" y1="6" x2="4" y2="4" /><line x1="10" y1="20" x2="10" y2="4" /><line x1="16" y1="20" x2="16" y2="14" /><line x1="16" y1="10" x2="16" y2="8" /><line x1="22" y1="20" x2="22" y2="12" /></svg>`,
  shuffle: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M 16 4 H 20 V 8" /><path d="M 16 20 H 20 V 16" /><path d="M 4 20 L 9 15" /><path d="M 13 11 L 20 4" /><path d="M 4 4 L 20 20" /></svg>`,
  repeat: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M 17 2 H 5 A 3 3 0 0 0 2 5 V 13 A 3 3 0 0 0 5 16 H 19" /><path d="M 7 22 H 19 A 3 3 0 0 0 22 19 V 11" /><path d="M 15 8 L 19 11 L 15 14" /></svg>`,

  // ============================================================================
  // TYPE-C: STREAMING APP SUBSYSTEM
  // ============================================================================
  pip: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M 21 11 V 5 C 21 3.9 20.1 3 19 3 H 5 C 3.9 3 3 3.9 3 5 V 17 C 3 18.1 3.9 19 5 19 H 11" /><rect x="13" y="13" width="8" height="6" rx="1" /></svg>`,
  cast: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M 2 16 A 4 4 0 0 1 6 20" /><path d="M 2 11 A 9 9 0 0 1 11 20" /><path d="M 2 6 A 14 14 0 0 1 16 20" /><path d="M 20 20 H 21 C 22.1 20 23 19.1 23 18 V 6 C 23 4.9 22.1 4 21 4 H 3 C 2.4 4 2 4.4 2 5 V 7" /></svg>`,
  downloadPlayer: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M 12 3 V 15" /><path d="M 8 11 L 12 15 L 16 11" /><path d="M 20 15 V 19 C 20 19.6 19.6 20 19 20 H 5 C 4.4 20 4 19.6 4 19 V 15" /></svg>`,

  // ============================================================================
  // TYPE-D: LIVESTREAMING WIDGET SUBSYSTEM
  // ============================================================================
  broadcast: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="2" /><path d="M 12 7 A 5 5 0 0 1 16.5 9.5" /><path d="M 16.5 14.5 A 5 5 0 0 1 12 17" /><path d="M 7.5 14.5 A 5 5 0 0 1 7.5 9.5" /><path d="M 12 3 A 9 9 0 0 1 20.3 7.5" /><path d="M 21 12 A 9 9 0 0 1 12 21" /><path d="M 3 12 A 9 9 0 0 1 12 3" /></svg>`,
  viewers: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M 16 21 V 19 A 4 4 0 0 0 12 15 H 4 A 4 4 0 0 0 0 19 V 21" /><circle cx="8" cy="7" r="4" /><path d="M 16 11 A 4 4 0 0 1 22 15 V 17" /><circle cx="18" cy="5" r="3" /></svg>`,
  streamChat: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M 21 11.5 A 8.5 8.5 0 0 1 12.5 20 H 4 L 6.5 16.5 A 8.5 8.5 0 0 1 4 11.5 A 8.5 8.5 0 0 1 12.5 3 H 13" /><line x1="8" y1="9" x2="16" y2="9" /><line x1="8" y1="13" x2="14" y2="13" /></svg>`,

  // Clip-editor "Filters" tool — no palette glyph exists in the redesign set,
  // so this is authored to match the house style (24-grid, round caps).
  palette: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/></svg>`,

  // Clip-editor "Trim" tool — likewise absent from the redesign set.
  scissors: (cls = '', style = '') => `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/><line x1="8.12" y1="8.12" x2="12" y2="12"/></svg>`
};

// ── Video player icons — the same drawings as vault-explorer (js/icons.js there, Vaultsqware set) ──────────────────
(function () {
  const make = (body) => (cls = '', style = '') =>
    `<svg class="${cls}" style="${style}" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
  const SPEAKER = '<path d="M8.74 16.11 L7.5 15 L3.5 15 L3.5 9 L7.5 9 L12.5 4.5 L12.5 19.5 L11.26 18.39"/>';
  const icons = window.icons;
  icons.play = make('<path d="M5.5 9.45 L5.5 3.5 L20 12 L5.5 20.5 L5.5 14.55"/>');
  // both bars closed: the shared set's left bar has a gap (michael, Dec 2026: no gap)
  icons.pause = make('<path d="M7 4 H8.5 A1.5 1.5 0 0 1 10 5.5 V18.5 A1.5 1.5 0 0 1 8.5 20 H7 A1.5 1.5 0 0 1 5.5 18.5 V5.5 A1.5 1.5 0 0 1 7 4 Z"/><path d="M15.5 4 H17 A1.5 1.5 0 0 1 18.5 5.5 V18.5 A1.5 1.5 0 0 1 17 20 H15.5 A1.5 1.5 0 0 1 14 18.5 V5.5 A1.5 1.5 0 0 1 15.5 4 Z"/>');
  icons.skipForward = make('<path d="M4 9.75 L4 4.5 L15 12 L4 19.5 L4 14.25"/><path d="M19 4.5 L19 19.5"/>');
  icons.skipBack = make('<path d="M20 9.75 L20 4.5 L9 12 L20 19.5 L20 14.25"/><path d="M5 4.5 L5 19.5"/>');
  icons.fullscreen = make('<path d="M3.5 8.5 L3.5 3.5 L8.5 3.5"/><path d="M15.5 3.5 L20.5 3.5 L20.5 8.5"/><path d="M20.5 15.5 L20.5 20.5 L15.5 20.5"/><path d="M8.5 20.5 L3.5 20.5 L3.5 15.5"/>');
  icons.pip = make('<path d="M2.5 9.6 L2.5 6 A2 2 0 0 1 4.5 4 L19.5 4 A2 2 0 0 1 21.5 6 L21.5 18 A2 2 0 0 1 19.5 20 L4.5 20 A2 2 0 0 1 2.5 18 L2.5 14.4"/><path d="M13 11.5 H18 A1 1 0 0 1 19 12.5 V16.5 A1 1 0 0 1 18 17.5 H13 A1 1 0 0 1 12 16.5 V12.5 A1 1 0 0 1 13 11.5 Z"/>');
  icons.zap = make('<path d="M16.35 14.35 L19.5 10.5 L12.5 10.5 L13 2.5 L4.5 13.5 L11.5 13.5 L10.5 21.5 L13.65 17.65"/>');
  icons.list = make('<path d="M9 6 L15 6 M18.4 6 L20 6"/><path d="M9 12 L20 12"/><path d="M9 18 L20 18"/><circle cx="4.5" cy="6" r="1.15" fill="currentColor" stroke="none"/><circle cx="4.5" cy="12" r="1.15" fill="currentColor" stroke="none"/><circle cx="4.5" cy="18" r="1.15" fill="currentColor" stroke="none"/>');
  icons.volumeLow = make(SPEAKER + '<path d="M16 9a4 4 0 0 1 0 6"/>');
  icons.volumeMute = make(SPEAKER + '<path d="M16 9.5 L21 14.5"/><path d="M21 9.5 L16 14.5"/>');
  const volumeBody = SPEAKER + '<path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11"/>';
  // (cls, style, pathContent): pathContent kept for older callers
  icons.volume = (cls = '', style = '', pathContent = '') =>
    `<svg class="${cls}" style="${style}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${pathContent || volumeBody}</svg>`;
})();
