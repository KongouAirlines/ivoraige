// SPDX-License-Identifier: MIT
// Longitudes and latitudes are in radians. Place the default language pair
// on either side of the equator. No random seed or dependence on a session.
const choices = [
  ['en', 'Hello', -.39, -.41], ['zh-CN', '你好', .39, .41],
  ['zh-TW', '您好', 1.17, -.64], ['ja', 'こんにちは', 1.92, .25],
  ['ko', '안녕하세요', -1.85, -.56], ['fr', 'Bonjour', -.91, .46],
  ['de', 'Hallo', 2.95, -.47], ['es', 'Hola', -2.65, .52],
]
const other = [
  ['it', 'Ciao'], ['vi', 'Xin chào'], ['ru', 'Привет'], ['ar', 'مرحبا'],
  ['pt', 'Olá'], ['tr', 'Merhaba'], ['fi', 'Moi'], ['hu', 'Szia'], ['sw', 'Jambo'],
  ['he', 'שלום'], ['hi', 'नमस्ते'], ['tl', 'Kumusta'], ['el', 'Γεια σου'],
  ['th', 'สวัสดี'], ['da', 'Hej'], ['pl', 'Cześć'], ['id', 'Halo'], ['ca', 'Bon dia'],
  ['gd', 'Halò'], ['uk', 'Привіт'], ['fa', 'سلام'], ['eo', 'Saluton'], ['is', 'Halló'],
  ['ga', 'Dia duit'], ['et', 'Tere'], ['cs', 'Ahoj'], ['lv', 'Sveiki'], ['sq', 'Tungjatjeta'],
  ['hr', 'Bok'], ['bg', 'Здравей'], ['af', 'Haai'], ['nl', 'Hoi'], ['eu', 'Kaixo'],
  ['pa', 'ਸਤ ਸ੍ਰੀ ਅਕਾਲ'], ['mi', 'Kia ora'], ['ro', 'Bună'], ['bn', 'নমস্কার'],
  ['sr', 'Здраво'], ['ne', 'नमस्कार'], ['lt', 'Labas'], ['ur', 'آداب'],
  ['ta', 'வணக்கம்'], ['sv', 'Hejsan'], ['hy', 'Բարև'], ['ku', 'Silav'],
  ['haw', 'Aloha'], ['uz', 'Salom'], ['mg', 'Manao ahoana'], ['ms', 'Hai'],
  ['az', 'Salam'], ['cy', 'Helo'], ['sl', 'Živjo'], ['no', 'Hei'], ['mt', 'Bonġu'],
  ['kk', 'Сәлем'], ['ka', 'გამარჯობა'], ['br', 'Demat'], ['mn', 'Сайн уу'],
  ['sk', 'Čau'], ['bs', 'Dobar dan'], ['mr', 'नमस्कार'], ['gu', 'નમસ્તે'],
  ['lb', 'Moien'], ['ms-Arab', 'سلام'], ['yo', 'Báwo'], ['gl', 'Ola'],
]

const tilt = -23.4 * Math.PI / 180
const cos = Math.cos(tilt), sin = Math.sin(tilt)
const goldenAngle = Math.PI * (3 - Math.sqrt(5))
export const greetings = [...choices, ...other.map(([code, text], i) =>
  [code, text, i * goldenAngle, Math.asin(2 * (i + .5) / other.length - 1)])]
  .map(([code, text, longitude, latitude]) => ({
    code, text, longitude, height: Math.sin(latitude), radius: Math.cos(latitude),
  }))

// Aim halfway between the actual word positions on the sphere, including
// pairs that straddle the longitude seam.
export function aimAt(selected) {
  let x = 0, y = 0, z = 0
  for (const word of greetings) {
    if (!selected.includes(word.code)) continue
    x += word.radius * Math.sin(word.longitude)
    y += word.height
    z += word.radius * Math.cos(word.longitude)
  }
  return { yaw: -Math.atan2(x, z), pitch: Math.atan2(y, Math.hypot(x, z)) }
}

export function angleTo(from, to) {
  return Math.atan2(Math.sin(to - from), Math.cos(to - from))
}

// Project to a 540 × 540 viewBox. All text stays upright. The measurements
// are in em, so a resize never needs synchronous per-frame font reads.
export function globeLayout({ yaw, pitch }, selected, widths, compact, selectable = []) {
  const cp = Math.cos(pitch), sp = Math.sin(pitch)
  const points = greetings.map(({ code, longitude, radius, height }, index) => {
    const right = radius * Math.sin(longitude + yaw)
    const forward = radius * Math.cos(longitude + yaw)
    const down = height * cp - forward * sp
    const depth = forward * cp + height * sp
    const role = selected.indexOf(code)
    const active = role >= 0
    const front = Math.max(0, depth)
    const em = widths[index] || 3
    const size = Math.min((active ? (selected.length === 1 ? 57 : 48) :
      15 + 13 * front) * (compact ? 1.2 : 1), (active ? 246 : 156) / em)
    const width = size * em
    const reach = active ? 142 : 218
    const limit = 260 - width / 2
    return { index, role, code, size, width,
      x: Math.max(-limit, Math.min(limit, reach * (right * cos - down * sin))),
      y: reach * (right * sin + down * cos),
      opacity: active ? 1 : depth < -.06 ? 0 : .23 + .48 * front,
      priority: active ? 4 : (selectable.includes(code) ? 2 : 0) + Math.round(depth * 4) / 4,
    }
  })
  // Reserve the selected words first, then visible choices. Adjacent lines
  // may shift a little. Leave crowded decoration out rather than truncate it.
  const placed = []
  for (const item of points.sort((a, b) => b.priority - a.priority)) {
    if (!item.opacity) continue
    const requested = item.y
    const fits = () => placed.every(p => Math.abs(item.x - p.x) >= (item.width + p.width) / 2 + 10 ||
      Math.abs(item.y - p.y) >= (item.size + p.size) * .56 + 6)
    let offset = 0
    const max = item.role >= 0 ? 86 : 18
    while (!fits() && offset < max) {
      offset += 6
      item.y = requested + offset
      if (!fits()) item.y = requested - offset
    }
    if (!fits()) item.opacity = 0
    else placed.push(item)
  }
  return points
}
