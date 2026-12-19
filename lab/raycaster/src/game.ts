export const levels = [
  {
    name: "Sluice",
    rows: [
      "#########",
      "#...#..E#",
      "###.#.###",
      "#S....#.#",
      "##.####.#",
      "#.......#",
      "#########",
    ],
  },
  {
    name: "Bypass",
    rows: [
      "###########",
      "#S....#...#",
      "#.###.#.#.#",
      "#...#...#.#",
      "###.###.#.#",
      "#...#...#.#",
      "#.#####.#.#",
      "#.....#.#E#",
      "###########",
    ],
  },
  {
    name: "Deep well",
    rows: [
      "#############",
      "#.....#....E#",
      "#.###.###.###",
      "#.#...#...#.#",
      "#.###.#.###.#",
      "#...#...#...#",
      "###.#####.#.#",
      "#S..#.....#.#",
      "#.#.#.#####.#",
      "#.#...#.....#",
      "#############",
    ],
  },
];

export type Action = "left" | "right" | "step" | "restart";
export type Pose = { x: number; y: number; turn: number };
export const quarter = Math.PI / 2;

export function start(index = 0) {
  const { rows, name } = levels[index];
  const y = rows.findIndex((row) => row.includes("S"));
  const x = rows[y].indexOf("S");
  return {
    index,
    rows,
    name,
    pose: { x: x + 0.5, y: y + 0.5, turn: 0 },
    steps: 0,
    trail: new Set<number>(),
    won: false,
    blocked: false,
  };
}

export type Game = ReturnType<typeof start>;

export function act(game: Game, action: Action): Game {
  if (action === "restart") return start(game.index);
  if (game.won) return action === "step" ? start((game.index + 1) % levels.length) : game;

  const { x, y, turn } = game.pose;
  if (action !== "step") {
    // Keep angles continuous across north so interpolation always takes the short turn.
    return { ...game, blocked: false, pose: { x, y, turn: turn + (action === "right" ? 1 : -1) } };
  }
  const nx = x + Math.round(Math.cos(turn * quarter));
  const ny = y + Math.round(Math.sin(turn * quarter));
  const cell = game.rows[Math.floor(ny)][Math.floor(nx)];
  if (cell === "#") return { ...game, blocked: true };
  const trail = new Set(game.trail);
  trail.add(Math.floor(y) * game.rows[0].length + Math.floor(x));
  return {
    ...game,
    pose: { x: nx, y: ny, turn },
    steps: game.steps + 1,
    won: cell === "E",
    blocked: false,
    trail,
  };
}

export function interpolate(from: Pose, to: Pose, progress: number): Pose {
  const t = progress * progress * (3 - 2 * progress);
  return {
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
    turn: from.turn + (to.turn - from.turn) * t,
  };
}
