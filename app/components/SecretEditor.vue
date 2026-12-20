<script setup lang="ts">
import { secretLineEndings } from "../utils/secretLineEndings.mjs";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import {
  syntaxHighlighting,
  defaultHighlightStyle,
} from "@codemirror/language";
import { json } from "@codemirror/lang-json";
import type { ConsoleState } from "~~/shared/console";

const props = defineProps<{ id: string; state: ConsoleState }>();
const emit = defineEmits<{ refresh: [] }>();
type Metadata = {
  id: string;
  version: number;
  bindings: { resource: string; kind: string; version: number | "latest" }[];
  complete: boolean;
  versions: number[];
};
const open = ref(false),
  loading = ref(false),
  reviewing = ref(false),
  saved = ref(false);
const metadata = ref<Metadata | null>(null),
  error = ref("");
const editorHost = ref<HTMLElement | null>(null);
const editorWidth = ref(640);
const modalContent = computed(() => ({
  style: { width: `min(90vw, ${editorWidth.value + 48}px)` },
  onEscapeKeyDown: undefined,
}));
const editorReady = ref(false),
  previousVersion = ref<number | null>(null);
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
let editor: EditorView | null = null;
let lineEndings: ReturnType<typeof secretLineEndings> | null = null;
let generation = 0;
let refreshRequired = false;
const eligible = computed(
  () =>
    !props.state.google &&
    props.state.iamMode === "fixture" &&
    props.state.permissions.includes("secrets.reveal") &&
    props.state.permissions.includes("secrets.edit"),
);
const pinned = computed(
  () =>
    metadata.value?.bindings.filter(
      (b) => b.version === (previousVersion.value ?? metadata.value?.version),
    ) || [],
);
const other = computed(
  () =>
    metadata.value?.bindings.filter(
      (b) => b.version !== (previousVersion.value ?? metadata.value?.version),
    ) || [],
);
async function request<T>(suffix = "", body?: object): Promise<T> {
  const headers: Record<string, string> = {
    "X-Iris-Demo-Actor": props.state.actor,
  };
  if (props.state.preview) headers["X-Iris-Preview"] = "isolated";
  if (body) {
    headers["Content-Type"] = "application/json";
    headers["If-Match"] = String(props.state.version);
  }
  const response = await fetch(
    "/api/secrets/" + encodeURIComponent(props.id) + suffix,
    {
      method: body ? "POST" : "GET",
      headers,
      body: body ? JSON.stringify(body) : undefined,
    },
  );
  if (!response.ok)
    throw new Error(
      response.status === 409 || response.status === 412
        ? "This workspace changed. Close and reload before trying again."
        : "Request denied or unavailable. Close and try again.",
    );
  return response.json();
}
function clear() {
  clearTimeout(expiryTimer);
  editorReady.value = false;
  editorWidth.value = 640;
  previousVersion.value = null;
  generation++;
  editor?.destroy();
  editor = null;
  lineEndings = null;
  metadata.value = null;
  reviewing.value = false;
  saved.value = false;
  error.value = "";
  loading.value = false;
}
watch(open, async (value) => {
  if (!value) {
    const shouldRefresh = refreshRequired;
    refreshRequired = false;
    clear();
    if (shouldRefresh) emit("refresh");
    return;
  }
  if (!eligible.value) {
    open.value = false;
    return;
  }
  const current = ++generation;
  loading.value = true;
  if (props.state.expires) {
    const delay = props.state.expires - Date.now();
    if (delay <= 0) {
      open.value = false;
      return;
    }
    expiryTimer = setTimeout(() => {
      open.value = false;
      clear();
    }, delay);
  }
  try {
    const data = await request<Metadata>();
    if (current === generation) metadata.value = data;
  } catch {
    if (current === generation) error.value = "Could not load secret metadata.";
  } finally {
    if (current === generation) loading.value = false;
  }
});
watch(
  () => [
    props.state.actor,
    props.state.iamMode,
    props.state.google,
    props.state.preview,
    props.state.expires,
    props.state.permissions.join(","),
  ],
  () => {
    open.value = false;
    clear();
  },
);
onBeforeUnmount(clear);
async function reveal() {
  if (!metadata.value || !eligible.value || loading.value) return;
  const current = generation;
  loading.value = true;
  error.value = "";
  try {
    const result = await request<{ value: string; version: number }>(
      "/reveal",
      { version: metadata.value.version },
    );
    if (
      current !== generation ||
      !eligible.value ||
      result.version !== metadata.value?.version
    )
      return;
    lineEndings = secretLineEndings(result.value);
    await nextTick();
    if (!editorHost.value || current !== generation) return;
    editor?.destroy();
    const measure = (doc: string) => {
      editorWidth.value = Math.max(
        640,
        Math.min(
          1600,
          doc
            .split(/\r?\n/)
            .reduce((longest, line) => Math.max(longest, line.length), 0) *
            8 +
            100,
        ),
      );
    };
    measure(lineEndings.doc);
    editor = new EditorView({
      parent: editorHost.value,
      state: EditorState.create({
        doc: lineEndings.doc,
        extensions: [
          EditorView.updateListener.of((update) => {
            if (update.docChanged) measure(update.state.sliceDoc());
          }),
          ...lineEndings.extensions,
          lineNumbers(),
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          syntaxHighlighting(defaultHighlightStyle),
          ...(props.id.endsWith(".json") ? [json()] : []),
          EditorView.contentAttributes.of({
            "aria-label": "Secret test value",
          }),
        ],
      }),
    });
    if (lineEndings.serialize(editor.state) !== result.value)
      throw new Error("Cannot preserve value");
    editorReady.value = true;
  } catch {
    if (current === generation) {
      editor?.destroy();
      editor = null;
      lineEndings = null;
      editorReady.value = false;
      error.value = "Could not load the test value safely.";
    }
  } finally {
    if (current === generation) loading.value = false;
  }
}
function review() {
  if (!editor || !lineEndings) return;
  try {
    lineEndings.serialize(editor.state);
    error.value = "";
  } catch {
    error.value =
      "These line endings cannot be saved safely. Undo or change the adjacent line breaks, then review again.";
    return;
  }
  editor.dom.remove();
  reviewing.value = true;
}
async function back() {
  reviewing.value = false;
  await nextTick();
  if (editor && editorHost.value) editorHost.value.appendChild(editor.dom);
}
async function save() {
  if (
    !editor ||
    !lineEndings ||
    !metadata.value ||
    !eligible.value ||
    loading.value
  )
    return;
  try {
    lineEndings.serialize(editor.state);
  } catch {
    error.value =
      "These line endings cannot be saved safely. Go back and undo or change the adjacent line breaks.";
    return;
  }
  const current = generation;
  const baseVersion = metadata.value.version;
  loading.value = true;
  error.value = "";
  try {
    await request("/versions", {
      baseVersion,
      value: lineEndings.serialize(editor.state),
      confirm: true,
    });
    refreshRequired = true;
    if (current !== generation) return;
    editor?.destroy();
    editor = null;
    lineEndings = null;
    editorReady.value = false;
    reviewing.value = false;
    previousVersion.value = baseVersion;
    const data = await request<Metadata>();
    if (current === generation) {
      metadata.value = data;
      saved.value = true;
    }
  } catch {
    if (current === generation) {
      error.value =
        "Save or readback failed. Reload metadata before trying again.";
      editor?.destroy();
      editor = null;
      editorReady.value = false;
      reviewing.value = false;
    }
  } finally {
    if (current === generation) loading.value = false;
  }
}
</script>
<template>
  <UModal
    v-model:open="open"
    title="Edit secret"
    :content="modalContent"
    :ui="{ content: 'sm:max-w-[min(90vw,100rem)]', body: 'space-y-4' }"
  >
    <UButton v-if="eligible" variant="outline" :aria-label="'Edit secret ' + id"
      >Edit secret</UButton
    >
    <template #body>
      <p class="font-semibold">{{ id }}</p>
      <UAlert v-if="error" color="error" :title="error" />
      <template v-if="metadata">
        <p class="text-sm text-muted">
          Current version:
          <span class="font-semibold text-highlighted"
            >v{{ metadata.version }}</span
          >
        </p>
        <p v-if="saved" role="status">
          Readback complete. Current version: v{{ metadata.version }}.
        </p>
        <p v-if="!metadata.complete">
          Resource binding visibility is incomplete.
        </p>
        <div class="grid gap-4 sm:grid-cols-2">
          <UCard :ui="{ body: 'space-y-2 p-4 sm:p-4' }">
            <p class="font-semibold">
              Pinned to v{{ previousVersion ?? metadata.version }}
            </p>
            <ul v-if="pinned.length">
              <li
                v-for="b in pinned"
                :key="b.kind + b.resource"
                v-text="`${b.kind}: ${b.resource} (v${b.version})`"
              />
            </ul>
            <p v-else>No visible resources pinned to this version.</p>
          </UCard>
          <UCard :ui="{ body: 'space-y-2 p-4 sm:p-4' }">
            <p class="font-semibold">Latest and older bindings</p>
            <ul v-if="other.length">
              <li
                v-for="b in other"
                :key="b.kind + b.resource"
                v-text="
                  `${b.kind}: ${b.resource} (${b.version === 'latest' ? 'latest' : 'v' + b.version})`
                "
              />
            </ul>
            <p v-else>No other visible bindings.</p>
          </UCard>
        </div>
        <template v-if="!saved">
          <UButton
            v-if="!editorReady && !reviewing"
            :disabled="loading"
            @click="reveal"
            >Load test value</UButton
          >
          <div
            ref="editorHost"
            class="secret-editor mt-3"
            style="width: 100%"
          />

          <p
            v-if="reviewing"
            class="mt-3"
            v-text="
              `Create v${metadata.version + 1} from v${metadata.version}? The pinned resources listed above remain on v${metadata.version}.`
            "
          />
        </template>
      </template>
      <div class="flex flex-wrap gap-3">
        <UButton
          v-if="metadata && !saved && editorReady && !reviewing"
          :disabled="loading"
          @click="review"
          >Review new version</UButton
        >
        <template v-if="metadata && !saved && reviewing"
          ><UButton :disabled="loading" @click="save"
            >Create new version</UButton
          ><UButton variant="outline" @click="back">Back</UButton></template
        >
        <UButton color="neutral" variant="outline" @click="open = false"
          >Cancel</UButton
        >
      </div>
    </template>
  </UModal>
</template>
<style scoped>
.secret-editor :deep(.cm-editor) {
  border: 1px solid var(--ui-border);
  min-height: 18rem;
  max-height: 50vh;
  font:
    13px/1.5 "JetBrains Mono",
    monospace;
}
.secret-editor :deep(.cm-scroller) {
  overflow: auto;
  max-height: 50vh;
  font-family: "JetBrains Mono", monospace;
}
.secret-editor :deep(.cm-gutters) {
  background: var(--ui-bg-elevated);
  color: var(--ui-text-muted);
  border-color: var(--ui-border);
}
.secret-editor :deep(.cm-selectionBackground),
.secret-editor :deep(.cm-content ::selection) {
  background: var(--ui-bg-accented) !important;
}
.secret-editor :deep(.cm-content) {
  min-width: max-content;
}
</style>
