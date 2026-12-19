import { act, interpolate, levels, start, type Action } from "./game";
import { connect } from "./glasses";
import type { LatestFrame } from "./output";
import { renderer } from "./render";

const draw = renderer(document.querySelector("canvas")!);
const buttons = document.querySelectorAll<HTMLButtonElement>("button[data-action]");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
let game = start();
let from = game.pose;
let movedAt = -Infinity;
let output: LatestFrame | undefined;
let frames = 0;
let confirmed = 0;
let sampleStart = performance.now();

function show(id: string, value: string) {
  document.getElementById(id)!.textContent = value;
}

function describe() {
  const { index, name, steps, won, blocked } = game;
  const next = index === levels.length - 1 ? "Replay" : "Next";
  show("level", `0${index + 1} / 0${levels.length}`);
  show("name", name);
  show("steps", `${steps} ${steps === 1 ? "step" : "steps"}`);
  show("step-label", won ? next : "Step");
  show(
    "message",
    won
      ? `Gate open. ${next}.`
      : blocked
        ? "Blocked. Turn to continue."
        : `${name}, ${steps} steps`,
  );
  for (const button of buttons) {
    const action = button.dataset.action;
    button.disabled = won && (action === "left" || action === "right");
  }
}

const duration = 155;
function play(action: Action) {
  const previous = game;
  game = act(game, action);
  if (previous === game) return;
  from = action === "restart" || previous.won ? game.pose : previous.pose;
  movedAt = performance.now();
  describe();
  output?.request();
}

for (const button of buttons) {
  button.addEventListener("click", () => play(button.dataset.action as Action));
}

const keys = new Map<string, Action>([
  ["KeyA", "left"],
  ["ArrowLeft", "left"],
  ["KeyD", "right"],
  ["ArrowRight", "right"],
  ["KeyW", "step"],
  ["ArrowUp", "step"],
  ["KeyR", "restart"],
]);
window.addEventListener("keydown", (event) => {
  const action = keys.get(event.code);
  if (!action || event.altKey || event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  if (event.repeat && (action !== "step" || game.won || performance.now() - movedAt < duration))
    return;
  document.querySelector(`[data-action="${action}"]`)?.classList.add("held");
  play(action);
});
window.addEventListener("keyup", (event) => {
  document.querySelector(`[data-action="${keys.get(event.code)}"]`)?.classList.remove("held");
});
window.addEventListener("blur", () => {
  for (const button of buttons) button.classList.remove("held");
});

function frame() {
  const now = performance.now();
  const progress = reducedMotion.matches ? 1 : Math.min(1, (now - movedAt) / duration);
  draw(game, progress === 1 ? game.pose : interpolate(from, game.pose, progress));
  frames++;
  requestAnimationFrame(frame);
}

setInterval(() => {
  const now = performance.now();
  const seconds = (now - sampleStart) / 1000;
  show("fps", String(Math.round(frames / seconds)));
  show("acks", output ? (confirmed / seconds).toFixed(1) : "—");
  sampleStart = now;
  frames = confirmed = 0;
}, 1000);

describe();
frame();
void connect(
  () => game,
  play,
  (message) => show("mode", message),
  () => confirmed++,
)
  .then((sender) => {
    output = sender;
    sender?.request();
  })
  .catch(() => show("mode", "Browser · G2 unavailable"));
