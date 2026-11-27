/**
 * Offline procedural night-portrait sample generator for instant testing of Spotlight,
 * De-Yellowing, Highlight Roll-Off, Clear Light / Pocket Flash / Street Flash, and Mask Brush
 * with zero external network URLs (100% CSP compliant).
 */
export function createSampleNightPortrait(width = 960, height = 1200): string {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2D canvas unavailable for sample portrait generation')

  // 1. Moody dim indoor/street nightlife background with warm tungsten bokeh
  const bg = ctx.createLinearGradient(0, 0, width, height)
  bg.addColorStop(0, '#0a0d16')
  bg.addColorStop(0.48, '#14111a')
  bg.addColorStop(1, '#09090d')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, width, height)

  // Soft out-of-focus city / cafe bokeh lights
  const bokehs: [number, number, number, string][] = [
    [0.14, 0.18, 86, 'rgba(255, 178, 92, 0.24)'],
    [0.84, 0.22, 110, 'rgba(255, 146, 76, 0.20)'],
    [0.20, 0.44, 62, 'rgba(92, 168, 255, 0.16)'],
    [0.86, 0.52, 74, 'rgba(255, 198, 128, 0.18)'],
    [0.10, 0.68, 92, 'rgba(220, 112, 76, 0.14)'],
    [0.74, 0.12, 48, 'rgba(255, 224, 164, 0.22)'],
    [0.32, 0.11, 52, 'rgba(130, 178, 255, 0.13)']
  ]
  for (const [bx, by, rad, color] of bokehs) {
    const g = ctx.createRadialGradient(bx * width, by * height, 4, bx * width, by * height, rad)
    g.addColorStop(0, color)
    g.addColorStop(0.55, color.replace(/[\d.]+\)$/, '0.07)'))
    g.addColorStop(1, 'rgba(0, 0, 0, 0)')
    ctx.fillStyle = g
    ctx.beginPath()
    ctx.arc(bx * width, by * height, rad, 0, Math.PI * 2)
    ctx.fill()
  }

  const cx = width * 0.5
  const faceY = height * 0.40

  // 2. Hair silhouette behind head & shoulders
  ctx.fillStyle = '#151218'
  ctx.beginPath()
  ctx.ellipse(cx, faceY - 12, width * 0.23, height * 0.23, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.beginPath()
  ctx.moveTo(cx - width * 0.22, faceY)
  ctx.quadraticCurveTo(cx - width * 0.26, height * 0.64, cx - width * 0.16, height * 0.78)
  ctx.lineTo(cx + width * 0.16, height * 0.78)
  ctx.quadraticCurveTo(cx + width * 0.26, height * 0.64, cx + width * 0.22, faceY)
  ctx.closePath()
  ctx.fill()

  // 3. Dark tailored jacket / shoulders
  const jacket = ctx.createLinearGradient(cx, height * 0.62, cx, height)
  jacket.addColorStop(0, '#22242c')
  jacket.addColorStop(0.5, '#171920')
  jacket.addColorStop(1, '#0e1015')
  ctx.fillStyle = jacket
  ctx.beginPath()
  ctx.moveTo(cx - width * 0.40, height)
  ctx.quadraticCurveTo(cx - width * 0.34, height * 0.68, cx - width * 0.13, height * 0.63)
  ctx.lineTo(cx + width * 0.13, height * 0.63)
  ctx.quadraticCurveTo(cx + width * 0.34, height * 0.68, cx + width * 0.40, height)
  ctx.closePath()
  ctx.fill()

  // Inner cream knit top V-neck
  const knit = ctx.createLinearGradient(cx, height * 0.64, cx, height * 0.92)
  knit.addColorStop(0, '#786e60')
  knit.addColorStop(1, '#4c453c')
  ctx.fillStyle = knit
  ctx.beginPath()
  ctx.moveTo(cx - width * 0.11, height * 0.63)
  ctx.lineTo(cx, height * 0.88)
  ctx.lineTo(cx + width * 0.11, height * 0.63)
  ctx.closePath()
  ctx.fill()

  // 4. Neck & collarbone (slightly underexposed warm indoor skin tones)
  const neckGrad = ctx.createLinearGradient(cx, faceY + 120, cx, height * 0.70)
  neckGrad.addColorStop(0, '#7f5e44')
  neckGrad.addColorStop(0.45, '#9d7756')
  neckGrad.addColorStop(1, '#8c694c')
  ctx.fillStyle = neckGrad
  ctx.beginPath()
  ctx.moveTo(cx - 56, faceY + 100)
  ctx.lineTo(cx - 72, height * 0.66)
  ctx.quadraticCurveTo(cx, height * 0.72, cx + 72, height * 0.66)
  ctx.lineTo(cx + 56, faceY + 100)
  ctx.closePath()
  ctx.fill()

  // 5. Face oval with realistic dim warm-yellow indoor lighting cast (great for testing De-Yellow + AI Flash!)
  const faceGrad = ctx.createRadialGradient(cx - 18, faceY - 24, 24, cx, faceY + 12, width * 0.20)
  faceGrad.addColorStop(0, '#c89e72')     // warm indoor lit center with slight yellow-green tint
  faceGrad.addColorStop(0.55, '#a9815a')  // midtone cheek/forehead
  faceGrad.addColorStop(0.88, '#856143')  // sculpted jawline falloff
  faceGrad.addColorStop(1, '#684a32')
  ctx.fillStyle = faceGrad
  ctx.beginPath()
  ctx.ellipse(cx, faceY + 6, width * 0.155, height * 0.165, 0, 0, Math.PI * 2)
  ctx.fill()

  // Subtle realistic specular hotspots on forehead, nose bridge, and cheeks (for testing Highlight Roll-Off!)
  const specularSpots: [number, number, number, number, string][] = [
    [cx - 8, faceY - 82, 58, 28, 'rgba(255, 240, 206, 0.34)'],
    [cx, faceY - 4, 18, 42, 'rgba(255, 244, 218, 0.38)'],
    [cx - 64, faceY + 22, 36, 22, 'rgba(248, 222, 184, 0.24)'],
    [cx + 64, faceY + 22, 36, 22, 'rgba(248, 222, 184, 0.22)']
  ]
  for (const [sx, sy, rx, ry, col] of specularSpots) {
    ctx.save()
    ctx.translate(sx, sy)
    ctx.scale(1, ry / rx)
    const sg = ctx.createRadialGradient(0, 0, 2, 0, 0, rx)
    sg.addColorStop(0, col)
    sg.addColorStop(1, 'rgba(255, 240, 210, 0)')
    ctx.fillStyle = sg
    ctx.beginPath()
    ctx.arc(0, 0, rx, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
  }

  // Facial features (soft editorial illustration)
  // Eyebrows
  ctx.strokeStyle = 'rgba(34, 24, 20, 0.72)'
  ctx.lineWidth = 7
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(cx - 94, faceY - 42)
  ctx.quadraticCurveTo(cx - 58, faceY - 56, cx - 24, faceY - 44)
  ctx.moveTo(cx + 24, faceY - 44)
  ctx.quadraticCurveTo(cx + 58, faceY - 56, cx + 94, faceY - 42)
  ctx.stroke()

  // Eyes with subtle catchlights
  for (const dir of [-1, 1]) {
    const ex = cx + dir * 56
    const ey = faceY - 14
    ctx.fillStyle = '#ddd4ca'
    ctx.beginPath()
    ctx.ellipse(ex, ey, 22, 11, 0, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = '#241b18'
    ctx.beginPath()
    ctx.arc(ex, ey, 10.5, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = 'rgba(255, 250, 242, 0.85)'
    ctx.beginPath()
    ctx.arc(ex - 3.5, ey - 3.5, 2.8, 0, Math.PI * 2)
    ctx.fill()
  }

  // Soft nose contour shadow
  ctx.strokeStyle = 'rgba(92, 62, 42, 0.36)'
  ctx.lineWidth = 4
  ctx.beginPath()
  ctx.moveTo(cx + 12, faceY - 12)
  ctx.quadraticCurveTo(cx + 16, faceY + 34, cx + 10, faceY + 46)
  ctx.quadraticCurveTo(cx, faceY + 54, cx - 10, faceY + 46)
  ctx.stroke()

  // Natural lips
  const lipGrad = ctx.createLinearGradient(cx, faceY + 76, cx, faceY + 106)
  lipGrad.addColorStop(0, '#9a594e')
  lipGrad.addColorStop(1, '#7f443d')
  ctx.fillStyle = lipGrad
  ctx.beginPath()
  ctx.moveTo(cx - 42, faceY + 86)
  ctx.quadraticCurveTo(cx - 16, faceY + 72, cx, faceY + 78)
  ctx.quadraticCurveTo(cx + 16, faceY + 72, cx + 42, faceY + 86)
  ctx.quadraticCurveTo(cx, faceY + 108, cx - 42, faceY + 86)
  ctx.closePath()
  ctx.fill()

  // Soft hair fringe framing forehead
  ctx.fillStyle = '#151218'
  ctx.beginPath()
  ctx.moveTo(cx - width * 0.16, faceY - 90)
  ctx.quadraticCurveTo(cx - width * 0.04, faceY - 155, cx + width * 0.16, faceY - 82)
  ctx.quadraticCurveTo(cx + width * 0.17, faceY - 175, cx, faceY - 210)
  ctx.quadraticCurveTo(cx - width * 0.19, faceY - 175, cx - width * 0.16, faceY - 90)
  ctx.closePath()
  ctx.fill()

  // Subtle hair rim highlight from ambient warm lamp
  ctx.strokeStyle = 'rgba(255, 194, 134, 0.24)'
  ctx.lineWidth = 6
  ctx.beginPath()
  ctx.arc(cx + 22, faceY - 36, width * 0.20, -Math.PI * 0.34, Math.PI * 0.12)
  ctx.stroke()

  return canvas.toDataURL('image/jpeg', 0.94)
}
