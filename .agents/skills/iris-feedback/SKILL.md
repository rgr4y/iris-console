---
name: iris-feedback
description: Use when adding or testing motion, interaction sounds, reduced motion or mute preferences in Iris Console.
---

# Give feedback without interrupting work

Reuse the Nuxt UI control and its built-in focus and transition behavior. Check `app/theme.css` and `app/composables/useFeedback.ts` before adding a cue. Keep application motion short. Avoid moving measured endpoints on the stack diagram. Use useMotionPreference for motion. Follow the system by default and honor explicit Standard and Reduced settings.

Sound starts off. Let the user opt in, preview, and mute. Reuse the shared Web Audio context only after a deliberate gesture. Keep cues short and quiet. Do not play audio on hover, navigation, polling or initial load. No external media requests or changes to system volume. Preserve text feedback when audio is blocked.

Verify the action with sound off, on, muted again, storage unavailable, and reduced motion active. Exercise the real browser, including a reload, and assert that muting stops output. Use `node --test tests/feedback.test.js` against the current build.
