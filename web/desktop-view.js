// @ts-check
// The picture of a shared screen as one surface: the still picture and, over the direct line, a canvas. The hands and
// the keys are bound to the surface, so that the person notices nothing when the line changes.

/** Wraps the still picture. Returns the surface, or the picture itself where there is nothing to wrap it in. */
export function desktopSurface(image, document) {
  const parent = image.parentElement
  if (!parent?.insertBefore) return {surface: image, canvas: undefined}
  const surface = document.createElement('div')
  surface.className = 'desk-screen'
  surface.tabIndex = 0
  surface.setAttribute('role', 'application')
  surface.setAttribute('aria-label', image.getAttribute('aria-label') || image.alt || 'Shared screen')
  const canvas = document.createElement('canvas')
  canvas.setAttribute('aria-hidden', 'true')
  parent.insertBefore(surface, image)
  image.tabIndex = -1
  surface.append(image, canvas)
  return {surface, canvas}
}
