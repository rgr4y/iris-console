import { useEventListener } from "@vueuse/core";

const storageKey = "iris:interface-sounds";
const notes = {
  inspect: [[659.25, 0, 0.095]],
  success: [
    [523.25, 0, 0.135],
    [783.99, 0.078, 0.165],
  ],
  error: [
    [392, 0, 0.105],
    [329.63, 0.074, 0.145],
  ],
} as const;
type Cue = keyof typeof notes;

function chime(context: AudioContext, cue: Cue) {
  const start = context.currentTime + 0.005;
  for (const [frequency, delay, duration] of notes[cue]) {
    const tone = context.createOscillator();
    const gain = context.createGain();
    const at = start + delay;
    tone.type = "sine";
    tone.frequency.setValueAtTime(frequency, at);
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(
      cue === "inspect" ? 0.027 : 0.038,
      at + 0.006,
    );
    gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    tone.connect(gain);
    gain.connect(context.destination);
    tone.onended = () => {
      tone.disconnect();
      gain.disconnect();
    };
    tone.start(at);
    tone.stop(at + duration + 0.005);
  }
}

export function useFeedback() {
  const sounds = ref(false);
  const audioError = ref("");
  const temporary = ref(false);

  let context: AudioContext | undefined;
  let sequence = 0;
  try {
    sounds.value = localStorage.getItem(storageKey) === "on";
  } catch {
    temporary.value = true;
  }

  function stop() {
    sequence++;
    const last = context;
    context = undefined;
    if (last && last.state !== "closed") void last.close().catch(() => {});
  }
  function remember(value: boolean) {
    sounds.value = value;
    try {
      localStorage.setItem(storageKey, value ? "on" : "off");
      temporary.value = false;
    } catch {
      temporary.value = true;
    }
  }
  function unavailable() {
    stop();
    remember(false);
    audioError.value =
      "Sound is unavailable in this browser. Visual feedback is still on.";
  }
  // Start or resume synchronously in the originating click, even for an asynchronous save.
  function prepare() {
    if (!sounds.value) return;
    try {
      if (!context || context.state === "closed") context = new AudioContext();
      const active = context;
      const ticket = ++sequence;
      const ready =
        active.state === "running" ? Promise.resolve() : active.resume();
      const current = () =>
        active === context && ticket === sequence && sounds.value;
      const started = ready.catch(() => {
        if (current()) unavailable();
      });
      return (cue: Cue) => {
        void started
          .then(() => {
            if (current() && active.state === "running") chime(active, cue);
          })
          .catch(() => {
            if (current()) unavailable();
          });
      };
    } catch {
      unavailable();
    }
  }
  function play(cue: Cue) {
    prepare()?.(cue);
  }
  function setSounds(value: boolean) {
    audioError.value = "";
    remember(value);
    if (value) play("success");
    else stop();
  }
  useEventListener(window, "storage", (event) => {
    if (event.key !== storageKey && event.key !== null) return;
    sounds.value = event.newValue === "on";
    if (!sounds.value) stop();
  });
  onBeforeUnmount(stop);
  return { sounds, audioError, temporary, setSounds, prepare, play };
}
