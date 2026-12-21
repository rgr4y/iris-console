<script setup lang="ts">
defineProps<{ value: unknown; source?: string }>();
const expanded = ref(false);
</script>

<template>
  <UCollapsible v-model:open="expanded">
    <UButton
      color="neutral"
      variant="outline"
      aria-label="Resource JSON"
      title="Resource JSON"
      :trailing-icon="
        expanded ? 'i-heroicons-chevron-up' : 'i-heroicons-chevron-down'
      "
    >
      <span aria-hidden="true" class="font-mono font-semibold">{}</span>
    </UButton>
    <template #content>
      <div v-if="expanded" class="min-w-0 pt-3">
        <p v-if="source" class="mb-3 break-all font-mono text-xs text-muted">
          {{ source }}
        </p>
        <JsonResponse :value="value" copy />
      </div>
    </template>
  </UCollapsible>
</template>
