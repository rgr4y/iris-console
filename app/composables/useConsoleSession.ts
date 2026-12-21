import type { ConsoleChange, ConsoleState } from "~~/shared/console";
import { change, ConsoleError, load } from "~/utils/consoleApi";

export function useConsoleSession(
  prepare: ReturnType<typeof useFeedback>["prepare"],
) {
  const state = shallowRef<ConsoleState | null>(null);
  const busy = ref(false);
  const qa = ref(false);
  const locked = ref(false);
  const error = ref("");
  const toast = useToast();
  watch(
    () => state.value?.actor,
    () => toast.clear(),
  );
  const can = (key: string) => Boolean(state.value?.permissions.includes(key));
  const lastActor = useSessionStorageActor();
  let expiry: ReturnType<typeof setTimeout> | undefined;

  function expire() {
    locked.value = true;
    state.value = null;
    qa.value = false;
    lastActor.clearQa();
    error.value = "Your Google session expired. Sign in again.";
  }
  function failed(cause: unknown) {
    if (cause instanceof ConsoleError && [401, 403].includes(cause.status)) {
      if (state.value?.google || qa.value) {
        locked.value = true;
        qa.value = false;
        lastActor.clearQa();
      }
      state.value = null;
    }
    error.value =
      cause instanceof Error ? cause.message : "Could not load the console.";
  }
  async function loadActor(actor: string) {
    if (state.value?.actor !== actor) state.value = null;
    const snapshot = await load(actor, qa.value);
    clearTimeout(expiry);
    if (snapshot.google || qa.value) {
      if (!snapshot.expires || snapshot.expires <= Date.now()) return expire();
      expiry = setTimeout(expire, snapshot.expires - Date.now());
    }
    if (qa.value) lastActor.saveQa(actor);
    else lastActor.save(actor);
    state.value = { ...snapshot, loadedAt: new Date().toISOString() };
  }
  async function perform(work: () => Promise<void>, onFailure?: () => void) {
    if (busy.value) return;
    busy.value = true;
    error.value = "";
    try {
      await work();
    } catch (cause) {
      failed(cause);
      onFailure?.();
    } finally {
      busy.value = false;
    }
  }
  const refresh = (actor: string) => perform(() => loadActor(actor));

  async function submit(input: ConsoleChange) {
    const snapshot = state.value;
    if (!snapshot || busy.value) return;
    const cue = prepare();
    await perform(
      async () => {
        await change(snapshot, input, qa.value);
        await loadActor(snapshot.actor);
        if (state.value) {
          cue?.("success");
          toast.add({
            title: "Simulation saved · " + input.resource,
            color: "success",
            icon: "i-heroicons-check",
          });
        }
      },
      () => cue?.("error"),
    );
  }
  const logout = () =>
    perform(async () => {
      const response = await fetch("/api/google/logout", {
        method: "POST",
        headers: {
          "X-Iris-Login": "explicit",
          "Content-Type": "application/json",
        },
        body: "{}",
      });
      if (!response.ok) throw Error("Could not sign out. Retry.");
      clearTimeout(expiry);
      qa.value = false;
      lastActor.clearQa();
      state.value = null;
      locked.value = true;
      location.hash = "overview";
    });
  const enterQa = () =>
    perform(
      async () => {
        if (!state.value?.google) throw Error("Google sign-in required.");
        qa.value = true;
        await loadActor("admin");
        location.hash = "overview";
      },
      () => {
        qa.value = false;
        lastActor.clearQa();
      },
    );
  const exitQa = () =>
    perform(async () => {
      qa.value = false;
      lastActor.clearQa();
      await loadActor("google");
      location.hash = "overview";
    });
  const start = () =>
    perform(async () => {
      const response = await fetch("/api/google/status");
      if (!response.ok) throw Error("Cannot determine sign-in status.");
      const { signedIn, requiresLogin } = await response.json();
      if (typeof signedIn !== "boolean" || typeof requiresLogin !== "boolean")
        throw Error("Invalid sign-in status.");
      locked.value = requiresLogin && !signedIn;
      if (locked.value) {
        if (new URLSearchParams(location.search).get("auth") === "error") {
          error.value =
            "Google sign-in was canceled or could not be verified. Try again.";
          history.replaceState(
            history.state,
            "",
            location.pathname + location.hash,
          );
        }
        return;
      }
      if (!signedIn && lastActor.read() === "google") return expire();
      // A reload in QA stays in QA, on the same role and route.
      const qaActor = signedIn && lastActor.readQa();
      if (qaActor) {
        qa.value = true;
        return await loadActor(qaActor);
      }
      await loadActor(signedIn ? "google" : (lastActor.read() ?? "admin"));
    });
  onMounted(start);
  onBeforeUnmount(() => clearTimeout(expiry));
  return {
    state,
    qa,
    enterQa,
    exitQa,
    busy,
    locked,
    error,
    can,
    refresh,
    submit,
    logout,
    start,
  };
}

// Remember only the actor ID. Session credentials stay in HTTP-only cookies.
function useSessionStorageActor() {
  return {
    read: () => sessionStorage.getItem("demo"),
    save: (actor: string) => sessionStorage.setItem("demo", actor),
    readQa: () => sessionStorage.getItem("qa"),
    saveQa: (actor: string) => sessionStorage.setItem("qa", actor),
    clearQa: () => sessionStorage.removeItem("qa"),
  };
}
