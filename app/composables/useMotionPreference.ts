import {
  createSharedComposable,
  usePreferredReducedMotion,
  useStorage,
} from "@vueuse/core";
export const useMotionPreference = createSharedComposable(() => {
  const system = usePreferredReducedMotion();
  const preference = useStorage("iris:motion", "system", undefined, {
    onError: () => {},
    writeDefaults: false,
  });
  const motion = computed(() =>
    preference.value === "reduce" || preference.value === "standard"
      ? preference.value
      : system.value === "reduce"
        ? "reduce"
        : "standard",
  );
  watchEffect(() => {
    document.documentElement.dataset.motion = motion.value;
  });
  return { motion, preference };
});
