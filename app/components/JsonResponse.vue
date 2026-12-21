<script setup lang="ts">
import "@fontsource/jetbrains-mono/latin-400.css";
import hljs from "highlight.js/lib/core";
import json from "highlight.js/lib/languages/json";
hljs.registerLanguage("json", json);
const props = defineProps<{ value: unknown; copy?: boolean }>();
const status = ref("");
let copyGeneration = 0;
watch(
  () => props.value,
  () => {
    copyGeneration++;
    status.value = "";
  },
  { flush: "sync" },
);
onBeforeUnmount(() => {
  copyGeneration++;
});
async function copyJson() {
  const current = ++copyGeneration;
  status.value = "";
  try {
    await navigator.clipboard.writeText(formatted.value);
    if (current === copyGeneration) status.value = "JSON copied";
  } catch {
    if (current === copyGeneration) status.value = "Could not copy JSON";
  }
}
const formatted = computed(
  () => JSON.stringify(props.value, null, 2) ?? "null",
);
type Node = string | { scope?: string; children?: Node[] };
type Token = { text: string; scope: string };
const tokens = computed(() => {
  const result = hljs.highlight(formatted.value, {
    language: "json",
  }) as unknown as { _emitter: { rootNode: Node } };
  const output: Token[] = [];
  function walk(node: Node, scope = "") {
    if (typeof node === "string") output.push({ text: node, scope });
    else
      for (const child of node.children || []) walk(child, node.scope || scope);
  }
  walk(result._emitter.rootNode);
  return output;
});
</script>
<template>
  <div class="relative">
    <template v-if="copy">
      <UButton
        :icon="
          status === 'JSON copied'
            ? 'i-heroicons-clipboard-document-check'
            : 'i-heroicons-clipboard'
        "
        aria-label="Copy JSON"
        :title="status || 'Copy JSON'"
        color="neutral"
        variant="ghost"
        size="sm"
        class="json-copy absolute top-2 right-2"
        @click="copyJson"
      />
      <p role="status" class="sr-only">{{ status }}</p>
    </template>
    <pre
      class="json-response"
      :class="{ 'pe-12': copy }"
      aria-label="Formatted JSON response"
    ><code><span v-for="(token, index) in tokens" :key="index" :class="token.scope ? `hljs-${token.scope}` : undefined">{{ token.text }}</span></code></pre>
  </div>
</template>
<style scoped>
.json-response {
  font:
    400 12px/1.65 "JetBrains Mono",
    monospace;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background: #181322;
  color: #f3edf9;
  border-radius: 0.6rem;
  padding: 1rem;
  max-width: 100%;
  overflow-x: auto;
}
.json-copy {
  color: #cfc6dc;
}
.json-copy:hover,
.json-copy:focus-visible {
  color: #ffffff;
  background: #ffffff1a;
}
.json-response :deep(code),
.json-response :deep(span) {
  font: inherit;
}
.json-response :deep(.hljs-attr) {
  color: #d9b8ff;
}
.json-response :deep(.hljs-string) {
  color: #a7e7c1;
}
.json-response :deep(.hljs-number),
.json-response :deep(.hljs-literal) {
  color: #ffcb91;
}
</style>
