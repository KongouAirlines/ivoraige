// SPDX-License-Identifier: MIT
const clamp = (value, min, max) => Math.max(min, Math.min(max, value))
export const openFrame = (width, height) => ({ x: -48, y: -48, width: width + 96, height: height + 96, r: 36 })
export const closedFrame = (width, height) => ({ x: width / 2, y: height / 2, width: 0, height: 0, r: 0 })

// Choose a free side using the space for actual text, not the area of a
// long, narrow strip. The panel can scroll on very short windows.
export function tourPosition(rect, width, height, titlebar = 0) {
  const edge = width < 600 || height < 560 ? 10 : 22
  const top = titlebar + edge
  const x = clamp(rect.left - 9, 3, width)
  const y = clamp(rect.top - 9, titlebar + 3, height)
  const right = clamp(rect.right + 9, 0, width - 3)
  const bottom = clamp(rect.bottom + 9, 0, height - 3)
  if (rect.width <= 0 || rect.height <= 0 || right <= x || bottom <= y ||
      rect.bottom <= titlebar || rect.top >= height || rect.left >= width || rect.right <= 0) return null
  const frame = { x, y, width: right - x, height: bottom - y, r: 13 }
  const w = width - 2 * edge
  const h = height - top - edge
  const margin = edge + 7
  const regions = [
    [right + margin, top, width - right - margin - edge, h],
    [edge, top, x - margin - edge, h],
    [edge, bottom + margin, w, height - bottom - margin - edge],
    [edge, top, w, y - margin - top],
  ]
  const score = ([, , a, b]) => Math.min(480, a) * Math.min(380, b) * (a < 255 ? .25 : 1)
  const [left, start, availableWidth, availableHeight] = regions
    .filter(([, , a, b]) => a >= Math.min(210, w) && b >= 106)
    .sort((a, b) => score(b) - score(a))[0] ?? []
  if (!availableWidth) return null
  const panelWidth = Math.min(480, availableWidth)
  return { frame, panel: { left: left + (availableWidth - panelWidth) / 2,
    top: start + availableHeight / 2, width: panelWidth, maxHeight: availableHeight } }
}

export function interpolateFrame(from, to, t) {
  return Object.fromEntries(Object.entries(to).map(([key, value]) => [key, from[key] + (value - from[key]) * t]))
}

// The SVG path itself is the hit-test surface. Only the rounded aperture
// passes pointer events through to the live workbench underneath.
export function tourMask({ x, y, width, height, r }, w, h) {
  const outside = 'M0 0H' + w + 'V' + h + 'H0Z'
  if (width <= 0 || height <= 0) return outside
  const a = x + width, b = y + height
  const d = Math.min(r, width / 2, height / 2)
  return outside + ' M' + (x + d) + ' ' + y + ' H' + (a - d) + 'Q' + a + ' ' + y + ' ' + a + ' ' + (y + d)
    + 'V' + (b - d) + 'Q' + a + ' ' + b + ' ' + (a - d) + ' ' + b
    + 'H' + (x + d) + 'Q' + x + ' ' + b + ' ' + x + ' ' + (b - d)
    + 'V' + (y + d) + 'Q' + x + ' ' + y + ' ' + (x + d) + ' ' + y + 'Z'
}
