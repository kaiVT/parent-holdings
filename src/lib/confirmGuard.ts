// #12: the sheet closes immediately after confirmation; swallow any follow-up taps.
const EVENTS = ["pointerdown", "pointerup", "mousedown", "mouseup", "touchstart", "touchend", "click", "dblclick", "auxclick"];
let active = false;
let blockedGesture = false;
let installed = false;
let timer = 0;

function handle(e: Event) {
  if (e.type === "pointerdown") {
    blockedGesture = active;
  } else if ((e.type === "touchstart" || e.type === "mousedown") && active) {
    blockedGesture = true;
  }
  const keyboardClick = e.type === "click" && (e as MouseEvent).detail === 0;
  if (active || (blockedGesture && !keyboardClick)) {
    if (e.cancelable) e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  }
}

export function blockFollowupTaps() {
  active = true;
  blockedGesture = false;
  if (!installed) {
    for (const name of EVENTS) window.addEventListener(name, handle, { capture: true, passive: false });
    installed = true;
  }
  window.clearTimeout(timer);
  // Listeners stay installed so a gesture that began during this window is still swallowed
  // when it ends; the next pointerdown after the window clears the block.
  timer = window.setTimeout(() => {
    active = false;
  }, 500);
}
