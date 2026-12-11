<script setup lang="ts">
import { useData } from "vitepress";
import { computed, onMounted, ref, useId, watch } from "vue";

const props = defineProps<{ code: string }>();

const { isDark } = useData();
const baseId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
const source = computed(() => decodeURIComponent(props.code));
const svg = ref("");
const error = ref("");
let renderCount = 0;

async function renderDiagram() {
  try {
    const { default: mermaid } = await import("mermaid");
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: isDark.value ? "dark" : "default",
    });
    const id = `mermaid-${baseId}-${++renderCount}`;
    const result = await mermaid.render(id, source.value);
    svg.value = result.svg;
    error.value = "";
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
    svg.value = "";
  }
}

onMounted(renderDiagram);
watch([isDark, source], renderDiagram);
</script>

<template>
  <div v-if="svg" class="mermaid-diagram" v-html="svg" />
  <div v-else class="mermaid-fallback">
    <p v-if="error" class="mermaid-error">Diagram failed to render: {{ error }}</p>
    <pre><code>{{ source }}</code></pre>
  </div>
</template>

<style scoped>
.mermaid-diagram {
  display: flex;
  justify-content: center;
  margin: 1.5rem 0;
  overflow-x: auto;
}

.mermaid-diagram :deep(svg) {
  max-width: 100%;
  height: auto;
}

.mermaid-error {
  color: var(--vp-c-danger-1);
  font-size: 0.9rem;
  margin-bottom: 0.5rem;
}
</style>
