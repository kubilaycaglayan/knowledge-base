<script setup lang="ts">
import { computed } from "vue";

const props = defineProps<{ description: string }>();

const parts = computed(() => {
  const result: Array<{ text: string; href?: string }> = [];
  const urlPattern = /https?:\/\/[^\s<>"']+/gi;
  let lastIndex = 0;

  for (const match of props.description.matchAll(urlPattern)) {
    const rawUrl = match[0];
    const trailing = rawUrl.match(/[.,!?;:)]*$/)?.[0] ?? "";
    const url = rawUrl.slice(0, rawUrl.length - trailing.length);
    const index = match.index ?? 0;
    if (index > lastIndex) result.push({ text: props.description.slice(lastIndex, index) });
    if (url) result.push({ text: url, href: url });
    if (trailing) result.push({ text: trailing });
    lastIndex = index + rawUrl.length;
  }

  if (lastIndex < props.description.length) {
    result.push({ text: props.description.slice(lastIndex) });
  }
  return result;
});
</script>

<template>
  <template v-for="(part, index) in parts" :key="index">
    <a
      v-if="part.href"
      :href="part.href"
      target="_blank"
      rel="noopener noreferrer"
      >{{ part.text }}</a
    ><template v-else>{{ part.text }}</template>
  </template>
</template>
