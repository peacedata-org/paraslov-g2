export type Brightness = 1 | 2 | 3 | 4;
export type Preferences = {
  layout: "full" | "compact";
  brightness: Brightness;
  frame: boolean;
  marker: boolean;
  speakers: "faces" | "numbers" | "hidden";
  direction: boolean;
  self: boolean;
  dim: 0 | 5 | 12 | 30;
  clear: 0 | 30 | 60 | 300;
  tap: "none" | "pause" | "clear";
};

export const defaults: Readonly<Preferences> = {
  layout: "full",
  brightness: 4,
  frame: true,
  marker: true,
  speakers: "faces",
  direction: true,
  self: true,
  dim: 12,
  clear: 0,
  tap: "none",
};

const choices: { [K in keyof Preferences]: Preferences[K][] } = {
  layout: ["full", "compact"],
  brightness: [1, 2, 3, 4],
  frame: [true, false],
  marker: [true, false],
  speakers: ["faces", "numbers", "hidden"],
  direction: [true, false],
  self: [true, false],
  dim: [0, 5, 12, 30],
  clear: [0, 30, 60, 300],
  tap: ["none", "pause", "clear"],
};

export function preferences(value: unknown): Preferences {
  const result = { ...defaults };
  if (!value || typeof value !== "object") return result;
  function read<K extends keyof Preferences>(key: K) {
    const field = (value as Partial<Preferences>)[key];
    if (field !== undefined && choices[key].includes(field)) result[key] = field;
  }
  (Object.keys(choices) as (keyof Preferences)[]).forEach(read);
  return result;
}

export function brightnessAt(p: Preferences, silenceMs: number): Brightness {
  if (!p.dim || silenceMs < p.dim * 1000) return p.brightness;
  return p.brightness >= 3 ? 2 : 1;
}
