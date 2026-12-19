import { levels, quarter, type Game, type Pose } from "./game";

// One shared monochrome raster for the browser and the small G2 image container.
export const width = 200;
export const height = 100;
const focal = width / 2;
const horizon = height / 2;

// Traverse cell boundaries. The ray is deliberately not normalized: its parameter
// is depth along the camera axis, not radial distance (no fisheye correction needed).
export function cast(rows: string[], { x, y }: Pose, dx: number, dy: number) {
  let col = Math.floor(x);
  let row = Math.floor(y);
  const sx = dx < 0 ? -1 : 1;
  const sy = dy < 0 ? -1 : 1;
  const strideX = 1 / Math.abs(dx);
  const strideY = 1 / Math.abs(dy);
  let nextX = dx === 0 ? Infinity : (col + (sx > 0 ? 1 : 0) - x) / dx;
  let nextY = dy === 0 ? Infinity : (row + (sy > 0 ? 1 : 0) - y) / dy;
  for (;;) {
    const side = nextY < nextX;
    const depth = side ? nextY : nextX;
    if (side) {
      row += sy;
      nextY += strideY;
    } else {
      col += sx;
      nextX += strideX;
    }
    const cell = rows[row]?.[col] ?? "#";
    if (cell === "#" || cell === "E") {
      const along = side ? x + dx * depth : y + dy * depth;
      return { depth, side, u: along - Math.floor(along), gate: cell === "E" };
    }
  }
}

// 4x4 ordered screen, shades 0..16. Details are in wall-local coordinates.
const screen = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
function wall(hit: ReturnType<typeof cast>, v: number) {
  const u = Math.abs(hit.u - 0.5);
  if (hit.gate) {
    if (u > 0.46 || v < 0.04) return 16;
    if (u > 0.32 || v < 0.18) return (Math.floor((v + hit.u) * 9) & 1) * 16;
    if (u < 0.022) return 16;
    if (Math.abs(v - 0.44 - u) < 0.045 && u < 0.19) return 16;
    return 0;
  }
  if (u > 0.485 || v < 0.025 || v > 0.975) return 0;
  if (v > 0.935 || v < 0.048) return 16;
  if (v > 0.84 || v < 0.11) return 1;
  const light = (hit.side ? 10 : 16) - Math.min(7, Math.floor(hit.depth * 1.65));
  if (u > 0.455) return light - 4;
  // Recessed inspection hatches with chamfered corners and a cut-out rhombus.
  const edge = Math.abs(v - 0.475);
  if (edge < 0.22 && u < 0.36 && edge + u < 0.51) {
    if (u + edge < 0.165) return u + edge > 0.088 ? 16 : 0;
    if (edge > 0.198 || u > 0.338 || edge + u > 0.485) return 0;
    if (u > 0.25 && edge < 0.09 && Math.floor(v * 40) & 1) return 8;
    return 1;
  }
  if (v > 0.735 && v < 0.78 && u < 0.31 && Math.floor((hit.u + v) * 22) & 1) return 0;
  if (u > 0.39 && u < 0.425 && (Math.abs(v - 0.16) < 0.016 || Math.abs(v - 0.79) < 0.016)) return 0;
  return light;
}

function surface(game: Game, x: number, y: number, ceiling: boolean) {
  const col = Math.floor(x);
  const row = Math.floor(y);
  const u = Math.abs(x - col - 0.5);
  const v = Math.abs(y - row - 0.5);
  const outer = Math.max(u, v);
  const inner = Math.min(u, v);
  if (ceiling) {
    if (outer < 0.25 && inner < 0.11) return inner < 0.025 ? 0 : 16;
    if (outer > 0.475) return 4;
    return 0;
  }
  if (outer < 0.11 && game.trail.has(row * game.rows[0].length + col)) {
    return u * u + v * v < 0.01 ? 16 : 0;
  }
  if (outer > 0.49) return 0;
  if (outer > 0.468) return 7;
  if (inner > 0.385 && outer < 0.425) return 14;
  return 2;
}

const glyphs: Record<string, number[]> = {
  A: [2, 5, 7, 5, 5],
  B: [6, 5, 6, 5, 6],
  C: [7, 4, 4, 4, 7],
  D: [6, 5, 5, 5, 6],
  E: [7, 4, 6, 4, 7],
  F: [7, 4, 6, 4, 4],
  G: [7, 4, 5, 5, 7],
  "<": [1, 2, 4, 2, 1],
  ">": [4, 2, 1, 2, 4],
  K: [5, 5, 6, 5, 5],
  L: [4, 4, 4, 4, 7],
  N: [5, 7, 7, 7, 5],
  O: [7, 5, 5, 5, 7],
  P: [7, 5, 7, 4, 4],
  R: [6, 5, 6, 5, 5],
  S: [7, 4, 7, 1, 7],
  T: [7, 2, 2, 2, 2],
  W: [5, 5, 7, 7, 5],
  X: [5, 5, 2, 5, 5],
  Y: [5, 5, 2, 2, 2],
};

function label(ctx: CanvasRenderingContext2D, text: string, top: number, size: number) {
  let left = focal - Math.floor(((text.length * 4 - 1) * size) / 2);
  ctx.fillStyle = "black";
  ctx.fillRect(left - 5, top - 4, (text.length * 4 - 1) * size + 10, 5 * size + 8);
  ctx.fillStyle = "white";
  for (const char of text) {
    glyphs[char]?.forEach((bits, y) => {
      for (let x = 0; x < 3; x++) {
        if (bits & (4 >> x)) ctx.fillRect(left + x * size, top + y * size, size, size);
      }
    });
    left += 4 * size;
  }
}

export function renderer(canvas: HTMLCanvasElement) {
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { alpha: false })!;
  const frame = ctx.createImageData(width, height);
  const pixels = new Uint32Array(frame.data.buffer);

  return (game: Game, pose = game.pose) => {
    if (game.won) {
      const final = game.index === levels.length - 1;
      ctx.fillStyle = "black";
      ctx.fillRect(0, 0, width, height);
      label(ctx, final ? "ALL CLEAR" : "GATE OPEN", 32, 4);
      label(ctx, final ? "TAP TO REPLAY" : "TAP FOR NEXT", 64, 2);
      return;
    }
    const cos = Math.cos(pose.turn * quarter);
    const sin = Math.sin(pose.turn * quarter);
    for (let x = 0; x < width; x++) {
      const offset = (x + 0.5 - focal) / focal;
      const dx = cos - sin * offset;
      const dy = sin + cos * offset;
      const hit = cast(game.rows, pose, dx, dy);
      for (let y = 0; y < height; y++) {
        const vertical = (y + 0.5 - horizon) / focal;
        const v = 0.5 + vertical * hit.depth;
        let shade;
        if (v >= 0 && v < 1) {
          shade = wall(hit, v);
        } else {
          const distance = 0.5 / Math.abs(vertical);
          shade = surface(game, pose.x + dx * distance, pose.y + dy * distance, y < horizon);
        }
        pixels[y * width + x] = shade > screen[(y % 4) * 4 + (x % 4)] ? 0xffffffff : 0xff000000;
      }
    }
    ctx.putImageData(frame, 0, 0);
    const heading = ((Math.round(pose.turn) % 4) + 4) % 4;
    const open = (dx: number, dy: number) => {
      if (pose !== game.pose) return false;
      const hit = cast(game.rows, pose, dx, dy);
      return hit.depth > 0.5 || hit.gate;
    };
    const left = open(sin, -cos);
    const right = open(-sin, cos);
    label(ctx, (left ? "< " : "  ") + "ESWN"[heading] + (right ? " >" : "  "), 4, 2);
    if (game.blocked) label(ctx, "BLOCKED", 86, 2);
  };
}
