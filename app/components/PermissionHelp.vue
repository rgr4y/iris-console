<script setup lang="ts">
defineProps<{ permission: string; description?: string }>();
const tooltipUi = { content: "max-w-72 h-auto", text: "whitespace-normal" };
</script>

<template>
  <span class="inline-flex items-center">
    <UTooltip :text="description" :ui="tooltipUi">
      <span
        ><slot>{{ permission }}</slot></span
      >
    </UTooltip>
    <UPopover v-if="description">
      <UTooltip :text="description" :ui="tooltipUi">
        <UButton
          icon="i-heroicons-information-circle"
          color="neutral"
          variant="ghost"
          size="xs"
          :aria-label="`About ${permission}`"
        />
      </UTooltip>
      <template #content
        ><p class="max-w-72 p-3 text-sm">{{ description }}</p></template
      >
    </UPopover>
  </span>
</template>
