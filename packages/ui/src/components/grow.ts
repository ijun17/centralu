export function growFrom(el: HTMLElement, height: number, stay: 'top' | 'bottom'): void {
  if (el.scrollHeight <= height) return
  el.style.maxHeight = `${height}px`
  el.classList.add('cc-grow')
  if (stay === 'bottom') el.scrollTop = el.scrollHeight
  void el.offsetHeight
  el.style.maxHeight = `${el.scrollHeight}px`
  const settle = (e?: TransitionEvent) => {
    if (e && e.propertyName !== 'max-height') return
    el.classList.remove('cc-grow')
    el.style.maxHeight = ''
    el.removeEventListener('transitionend', settle)
    el.removeEventListener('transitioncancel', settle)
  }
  if (el.getAnimations().length === 0) return settle()
  el.addEventListener('transitionend', settle)
  el.addEventListener('transitioncancel', settle)
}
