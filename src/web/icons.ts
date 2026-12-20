/** Stroke icons of the console: 24 grid, 1.75 stroke, round caps. */
export const ICON_PATHS = {
  inbox: "M22 12h-6l-2 3h-4l-2-3H2 M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.7 1.1z",
  layers: "M12 2 2 7l10 5 10-5-10-5z M2 17l10 5 10-5 M2 12l10 5 10-5",
  review: "M18 15a3 3 0 1 0 0 6a3 3 0 1 0 0-6z M6 3a3 3 0 1 0 0 6a3 3 0 1 0 0-6z M6 9v12 M13 6h3a2 2 0 0 1 2 2v7",
  chart: "M4 20V10 M10 20V4 M16 20v-8 M22 20H2",
  sliders: "M4 6h10 M18 6h2 M4 12h4 M12 12h8 M4 18h12 M16 4v4 M10 10v4 M18 16v4",
  question: "M21 12a8 8 0 0 1-11.8 7L4 20l1.1-4.6A8 8 0 1 1 21 12z M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.4 M12 16.5v.01",
  alert: "M12 3 2 20h20L12 3z M12 10v4 M12 17v.01",
  spin: "M21 12a9 9 0 1 1-6.2-8.6",
  retry: "M21 12a9 9 0 1 1-2.6-6.4L21 8 M21 3v5h-5",
  check: "M4 12l5 5L20 6",
  branch: "M6 3v12 M6 15a3 3 0 1 0 0 6a3 3 0 1 0 0-6z M18 3a3 3 0 1 0 0 6a3 3 0 1 0 0-6z M18 9a9 9 0 0 1-9 9",
  clock: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z M12 7v5l3 2",
  terminal: "M4 17l6-5-6-5 M12 19h8",
  eye: "M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6z",
  shield: "M12 3l8 3v6c0 5-3.4 8-8 9-4.6-1-8-4-8-9V6l8-3z M9 12l2 2 4-4",
  flow: "M12 3a2 2 0 1 0 0 4a2 2 0 1 0 0-4z M5 17a2 2 0 1 0 0 4a2 2 0 1 0 0-4z M19 17a2 2 0 1 0 0 4a2 2 0 1 0 0-4z M12 7v4 M5 17v-2a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v2",
  file: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5z M14 3v5h5",
  coin: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z M15 9.5c-.5-1-1.6-1.5-3-1.5-1.7 0-3 .8-3 2s1.3 1.8 3 2 3 .8 3 2-1.3 2-3 2c-1.4 0-2.5-.5-3-1.5 M12 6v2 M12 16v2",
  plus: "M12 5v14 M5 12h14",
  stop: "M8.500 6h7a2.500 2.500 0 0 1 2.500 2.500v7a2.500 2.500 0 0 1-2.500 2.500h-7a2.500 2.500 0 0 1-2.500-2.500v-7a2.500 2.500 0 0 1 2.500-2.500z",
  box: "M21 8 12 3 3 8v8l9 5 9-5V8z M3 8l9 5 9-5 M12 13v8",
  cpu: "M7 7h10v10H7z M10 2v3 M14 2v3 M10 19v3 M14 19v3 M2 10h3 M2 14h3 M19 10h3 M19 14h3",
  gauge: "M4 18a9 9 0 1 1 16 0 M12 13l4-5",
  ban: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z M5.600 5.600l12.800 12.800",
  folder: "M3 6a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6z",
  user: "M12 4a4 4 0 1 0 0 8a4 4 0 1 0 0-8z M4 21a8 8 0 0 1 16 0",
  msg: "M21 12a8 8 0 0 1-11.8 7L4 20l1.1-4.6A8 8 0 1 1 21 12z",
  chevron: "M9 6l6 6-6 6",
} as const;

export type IconName = keyof typeof ICON_PATHS;

/** The mark of each role, the same on every screen. */
export const ROLE_ICONS = { general: "terminal", orchestrator: "flow", reviewer: "eye", auditor: "shield" } as const satisfies Record<string, IconName>;

export function icon(name: IconName, size = 16): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="${ICON_PATHS[name]}"/></svg>`;
}
