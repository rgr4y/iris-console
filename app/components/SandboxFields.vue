<script setup lang="ts">
import type { Field, Values } from "~~/shared/lab";
defineProps<{ fields: Field[]; values: Values }>();
const emit = defineEmits<{ change: [field: Field, value: unknown] }>();
</script>
<template>
  <UFormField
    v-for="field in fields"
    :key="field.key"
    :label="field.label"
    :description="field.description"
    ><USelect
      v-if="field.kind === 'select'"
      :model-value="String(values[field.key] ?? '')"
      :items="field.options"
      class="w-full"
      @update:model-value="emit('change', field, $event)" /><USwitch
      v-else-if="field.kind === 'toggle'"
      :model-value="Boolean(values[field.key])"
      @update:model-value="emit('change', field, $event)" /><UTextarea
      v-else-if="field.kind === 'textarea'"
      :model-value="String(values[field.key] ?? '')"
      class="w-full"
      @update:model-value="emit('change', field, $event)" /><UInput
      v-else
      :model-value="String(values[field.key] ?? '')"
      :type="field.kind"
      :min="field.min"
      :max="field.max"
      class="w-full"
      @update:model-value="emit('change', field, $event)"
  /></UFormField>
</template>
