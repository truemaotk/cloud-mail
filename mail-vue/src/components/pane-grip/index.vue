<template>
  <div class="pane-grip" role="separator" tabindex="0" aria-orientation="vertical"
       :aria-label="label" :aria-controls="controls" :aria-valuemin="min" :aria-valuemax="max"
       :aria-valuenow="Math.round(value)" :data-tooltip="hint || label"
       @pointerdown="start" @pointermove="move" @pointerup="finish"
       @lostpointercapture="cancel" @pointercancel="cancel" @keydown="onKey"
       @dblclick="!toggleable && $emit('reset')">
    <NavigationIcon name="grip" :size="14" />
  </div>
</template>

<script setup>
import NavigationIcon from '@/components/navigation-icon/index.vue'

const props = defineProps({
  label: String, hint: String, controls: String, value: Number, min: Number, max: Number, toggleable: Boolean,
})
const emit = defineEmits(['resize', 'commit', 'toggle', 'reset', 'dragging'])
let drag

function start(event) {
  if (event.button !== 0 || !event.isPrimary || drag) return
  const width = props.toggleable ? document.getElementById(props.controls)?.getBoundingClientRect().width : props.value
  drag = { id: event.pointerId, x: event.clientX, width: width ?? props.value, moved: false }
  event.currentTarget.setPointerCapture(event.pointerId)
  event.currentTarget.focus({ preventScroll: true })
  event.preventDefault()
}

function move(event) {
  if (drag?.id !== event.pointerId) return
  const delta = event.clientX - drag.x
  if (!drag.moved) {
    if (Math.abs(delta) < 3) return
    drag.moved = true
    emit('dragging', true)
  }
  emit('resize', drag.width + delta)
}

function finish(event) {
  if (drag?.id !== event.pointerId) return
  move(event)
  const moved = drag.moved
  drag = undefined
  if (moved) {
    emit('commit')
    emit('dragging', false)
  } else if (props.toggleable) emit('toggle')
}

function cancel(event) {
  if (drag?.id !== event.pointerId) return
  if (drag.moved) {
    emit('resize', drag.width)
    emit('dragging', false)
  }
  drag = undefined
}

function onKey(event) {
  const widths = { ArrowLeft: props.value - 16, ArrowRight: props.value + 16, Home: props.min, End: props.max }
  if (Object.hasOwn(widths, event.key)) {
    event.preventDefault()
    emit('resize', widths[event.key], true)
    emit('commit')
  } else if (props.toggleable && ['Enter', ' '].includes(event.key)) {
    event.preventDefault()
    emit('toggle')
  }
}
</script>

<style scoped>
.pane-grip {
  position: absolute;
  inset: 50% 0 auto auto;
  translate: 50% -50%;
  z-index: 3;
  display: grid;
  place-items: center;
  width: 14px;
  height: 34px;
  border-radius: var(--r-small);
  corner-shape: var(--mac-corner);
  background: var(--glass-bg-strong);
  box-shadow: inset 0 0 0 1px var(--mac-line-strong);
  color: var(--mac-text-2);
  cursor: pointer;
  touch-action: none;
  user-select: none;
  transition: background-color 120ms ease, color 120ms ease;
}
.pane-grip:is(:hover, :active, :focus-visible) {
  background: var(--glass-light), var(--glass-tint-active);
  box-shadow: var(--glass-rim);
  color: var(--mac-accent-ink);
}
.pane-grip:focus-visible { outline: 2px solid var(--mac-focus); outline-offset: 1px; }
.pane-grip.title-grip {
  top: var(--mail-titlebar-center);
}
.pane-grip::before { content: ''; position: absolute; inset: -3px; border-radius: inherit; }
@media (pointer: coarse) { .pane-grip { width: 24px; height: 44px; } }
@media (max-width: 1024px) { .pane-grip { display: none; } }
</style>
