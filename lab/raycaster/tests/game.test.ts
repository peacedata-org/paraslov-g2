import { describe, expect, it } from "vite-plus/test";
import { act, levels, start, type Game } from "../src/game";
import { cast, height, width } from "../src/render";

function solve(index: number) {
  const queue = [start(index)];
  const seen = new Set<string>();
  for (const game of queue) {
    if (game.won) return game;
    const { x, y, turn } = game.pose;
    const key = `${x},${y},${((turn % 4) + 4) % 4}`;
    if (seen.has(key)) continue;
    seen.add(key);
    for (const action of ["step", "left", "right"] as const) queue.push(act(game, action));
  }
  throw new Error(`No path in level ${index}`);
}

describe("maze", () => {
  for (const [index, { name, rows }] of levels.entries()) {
    it(`${name}: enclosed with one start and one reachable gate`, () => {
      expect(rows.join("").match(/S/g)).toHaveLength(1);
      expect(rows.join("").match(/E/g)).toHaveLength(1);
      for (const row of rows) {
        expect(row).toHaveLength(rows[0].length);
        expect(row).toMatch(/^#[.#ES]+#$/);
      }
      expect(rows[0] + rows[rows.length - 1]).toMatch(/^#+$/);
      const won: Game = solve(index);
      expect(won.won).toBe(true);
      expect(act(won, "left")).toBe(won);
      expect(act(won, "step")).toEqual(start((index + 1) % levels.length));
    });
  }

  it("keeps walls solid, tracks successful moves, and resets trail", () => {
    const north = act(start(), "left");
    const blocked = act(north, "step");
    expect(blocked.blocked).toBe(true);
    expect(blocked.pose).toEqual(north.pose);
    expect(blocked.steps).toBe(0);
    const east = act(act(blocked, "right"), "step");
    expect(east.steps).toBe(1);
    expect(east.trail.size).toBe(1);
    expect(act(east, "restart")).toEqual(start());
  });
});

describe("projection", () => {
  it("uses bounded G2 image dimensions", () => {
    expect([width, height]).toEqual([200, 100]);
  });
  it("returns perpendicular depths for axial and oblique rays and stops at the gate", () => {
    const rows = ["#####", "#..E#", "#####"];
    const pose = { x: 1.5, y: 1.5, turn: 0 };
    expect(cast(rows, pose, 1, 0)).toMatchObject({ gate: true, depth: 1.5, u: 0.5 });
    expect(cast(rows, pose, 1, 0.2)).toMatchObject({ gate: true, depth: 1.5 });
    expect(cast(rows, pose, 0, -1)).toMatchObject({ gate: false, depth: 0.5, side: true });
    expect(cast(rows, pose, -1, 0)).toMatchObject({ gate: false, depth: 0.5, side: false });
  });
});
