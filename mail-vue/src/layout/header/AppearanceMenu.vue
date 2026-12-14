<template>
  <el-popover ref="popover" trigger="click" placement="bottom-end" role="dialog" :aria-label="$t('themeStyle')"
              :width="280" :show-arrow="false" :persistent="false" @show="onShow" @hide="onHide">
    <template #reference>
      <button ref="trigger" type="button" class="glass-square" :aria-label="$t('themeStyle')"
              :aria-expanded="open" :aria-controls="open ? 'mail-appearance-menu' : undefined"
              aria-haspopup="dialog" :data-tooltip="$t('themeStyle')" @keydown.esc.stop="close"
              @keydown.enter="keyboardOpening = true" @keydown.space="keyboardOpening = true" @pointerdown="keyboardOpening = false">
        <NavigationIcon name="appearance" :size="18" />
      </button>
    </template>
    <section ref="panel" id="mail-appearance-menu" class="appearance-menu" :aria-label="$t('themeStyle')" @keydown.esc.stop.prevent="escape">
      <ThemeSelector />
      <div class="palette-field">
        <button ref="paletteTrigger" type="button" class="palette-toggle" :aria-expanded="paletteOpen"
                :aria-controls="paletteOpen ? 'mail-appearance-palettes' : undefined" @click="togglePalettes">
          <span>{{ $t('paletteTitle') }}</span>
          <span class="palette-value"><i aria-hidden="true" :style="{ backgroundColor: current.swatch }" />{{ $t(current.label) }}</span>
          <NavigationIcon name="chevron" :size="13" />
        </button>
        <div v-if="paletteOpen" id="mail-appearance-palettes" ref="palettePanel">
          <PaletteSelector compact />
        </div>
      </div>
    </section>
  </el-popover>
</template>

<script setup>
import { computed, nextTick, ref } from 'vue'
import { useUiStore } from '@/store/ui.js'
import { getPalette } from '@/utils/palettes.js'
import PaletteSelector from '@/components/palette-selector/index.vue'
import ThemeSelector from '@/components/theme-selector/index.vue'
import NavigationIcon from '@/components/navigation-icon/index.vue'

const ui = useUiStore()
const current = computed(() => getPalette(ui.palette))
const paletteOpen = ref(false), paletteTrigger = ref(null), palettePanel = ref(null)
const open = ref(false), popover = ref(null), trigger = ref(null), panel = ref(null)
let keyboardOpening = false
async function onShow() {
  open.value = true
  if (keyboardOpening) {
    keyboardOpening = false
    await nextTick()
    panel.value?.querySelector('input:checked')?.focus()
  }
}
function close() {
  popover.value?.hide()
  trigger.value?.focus()
}
function onHide() {
  open.value = false
  paletteOpen.value = false
}
async function togglePalettes(event) {
  const keyboard = event.detail === 0
  paletteOpen.value = !paletteOpen.value
  if (!paletteOpen.value) return
  await nextTick()
  const selected = palettePanel.value?.querySelector('input:checked')
  selected?.closest('label')?.scrollIntoView({ block: 'nearest' })
  if (keyboard) selected?.focus({ preventScroll: true })
}
function escape() {
  if (!paletteOpen.value) return close()
  paletteOpen.value = false
  paletteTrigger.value?.focus()
}
</script>

<style scoped>
.appearance-menu { display: grid; gap: 12px; max-height: calc(100dvh - 90px); overflow-y: auto; padding: 2px; }
.appearance-menu :deep(.theme-options) { gap: 8px; }
.appearance-menu :deep(.theme-preview) { height: 42px; }
.palette-field { display: grid; gap: 6px; border-top: 1px solid var(--mac-line); padding-top: 8px; }
.palette-toggle {
  display: flex; align-items: center; gap: 7px; min-height: 34px; padding: 4px 7px; border: 0; border-radius: 6px;
  background: transparent; color: var(--mac-text); font: inherit; font-size: var(--mac-fs-chrome); cursor: pointer;
}
.palette-toggle:hover { background: var(--mac-hover); }
.palette-toggle:focus-visible { outline: 2px solid var(--mac-focus); outline-offset: -2px; }
.palette-value { margin-inline-start: auto; display: flex; align-items: center; gap: 6px; color: var(--mac-text-2); }
.palette-value i { width: 12px; height: 12px; border-radius: 50%; box-shadow: inset 0 0 0 1px var(--mac-line); }
.palette-toggle svg { color: var(--mac-text-2); rotate: 90deg; }
.palette-toggle[aria-expanded='true'] svg { rotate: -90deg; }
</style>
