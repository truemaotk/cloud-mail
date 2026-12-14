import { onBeforeUnmount, onMounted, onUpdated, watch } from 'vue'

// Each navigation group paints its selection behind its own children. The same
// surface stays at the destination, including after a transition is interrupted.
export function useSelectionSlide(nav, selection) {
  let group, current, observer
  let left, top
  function clear() {
    if (group) {
      observer?.unobserve(group)
      group.removeAttribute('data-selection')
      group.removeAttribute('data-glide')
    }
    group = current = undefined
  }

  function sync() {
    const row = nav.value?.querySelector('.nav-group-toggle.has-current[aria-expanded="false"], [aria-current="page"]:not([inert] *)')
    if (!row) return clear()
    const parent = row.closest('.nav-children, .mail-navigation-group, .utility-navigation-group')
    const box = row.getBoundingClientRect()
    const origin = parent.getBoundingClientRect()
    const x = box.left - origin.left, y = box.top - origin.top
    if (parent !== group) {
      clear()
      group = parent
      observer?.observe(group)
    }
    if (row !== current || x !== left || y !== top) {
      const glide = current && row !== current && canGlide(current, box, group)
      group.toggleAttribute('data-glide', Boolean(glide))
      group.style.setProperty('--selection-x', x + 'px')
      group.style.setProperty('--selection-y', y + 'px')
    }
    group.style.setProperty('--selection-width', box.width + 'px')
    group.style.setProperty('--selection-height', box.height + 'px')
    group.setAttribute('data-selection', '')
    current = row
    left = x
    top = y
  }

  watch(selection, sync, { flush: 'post' })
  onUpdated(sync)
  onMounted(() => {
    observer = new ResizeObserver(sync)
    observer.observe(nav.value)
    nav.value.addEventListener('transitionend', sync)
    sync()
  })
  onBeforeUnmount(() => {
    nav.value?.removeEventListener('transitionend', sync)
    observer?.disconnect()
  })
}

function canGlide(previous, next, group) {
  if (!previous.isConnected || document.documentElement.dataset.motion === 'reduce') return false
  const old = previous.getBoundingClientRect()
  const viewport = group.closest('.el-scrollbar__wrap').getBoundingClientRect()
  if (Math.min(old.top, next.top) < viewport.top - 1 || Math.max(old.bottom, next.bottom) > viewport.bottom + 1) return false
  return ![...group.querySelectorAll('.nav-disclosure.is-open')].some(section => {
    const rect = section.getBoundingClientRect()
    return rect.top < Math.max(old.top, next.top) && rect.bottom > Math.min(old.bottom, next.bottom)
  })
}
