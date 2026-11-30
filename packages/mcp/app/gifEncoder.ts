/**
 * Minimal, zero-dependency GIF89a animated encoder for TinyPivot chart exports.
 * Uses a clean 216-color web-safe cube + 40-step grayscale palette (256 colors)
 * with standard variable-width LZW compression and NETSCAPE2.0 infinite loop block.
 */

export interface GifFrame {
  rgba: Uint8ClampedArray
  delayCs: number
}

function buildPalette(): Uint8Array {
  const pal = new Uint8Array(256 * 3)
  let idx = 0
  // 6x6x6 RGB color cube (216 colors)
  for (let r = 0; r < 6; r++) {
    for (let g = 0; g < 6; g++) {
      for (let b = 0; b < 6; b++) {
        pal[idx++] = Math.round((r * 255) / 5)
        pal[idx++] = Math.round((g * 255) / 5)
        pal[idx++] = Math.round((b * 255) / 5)
      }
    }
  }
  // 40-step grayscale ramp (indices 216..255) for crisp antialiased text & hairlines
  for (let i = 0; i < 40; i++) {
    const v = Math.round((i * 255) / 39)
    pal[idx++] = v
    pal[idx++] = v
    pal[idx++] = v
  }
  return pal
}

function quantizeFrame(rgba: Uint8ClampedArray): Uint8Array {
  const pixelCount = rgba.length >>> 2
  const out = new Uint8Array(pixelCount)
  for (let i = 0, p = 0; i < pixelCount; i++, p += 4) {
    const r = rgba[p]
    const g = rgba[p + 1]
    const b = rgba[p + 2]
    // Near-neutral grays map to the 40-step grayscale ramp for sharp typography
    const maxC = Math.max(r, g, b)
    const minC = Math.min(r, g, b)
    if (maxC - minC <= 10) {
      const gray = Math.round(((r + g + b) / 3) * (39 / 255))
      out[i] = 216 + gray
    }
    else {
      const ri = Math.round((r * 5) / 255)
      const gi = Math.round((g * 5) / 255)
      const bi = Math.round((b * 5) / 255)
      out[i] = ri * 36 + gi * 6 + bi
    }
  }
  return out
}

function lzwEncode(indices: Uint8Array, minCodeSize = 8): number[] {
  const clearCode = 1 << minCodeSize
  const eoiCode = clearCode + 1
  const out: number[] = []
  let subBlock: number[] = []

  let bitBuf = 0
  let bitCount = 0
  const flushSubBlock = () => {
    if (subBlock.length > 0) {
      out.push(subBlock.length, ...subBlock)
      subBlock = []
    }
  }
  const writeCode = (code: number, size: number) => {
    bitBuf |= code << bitCount
    bitCount += size
    while (bitCount >= 8) {
      subBlock.push(bitBuf & 0xFF)
      if (subBlock.length === 255)
        flushSubBlock()
      bitBuf >>>= 8
      bitCount -= 8
    }
  }

  let codeSize = minCodeSize + 1
  let nextCode = eoiCode + 1
  let dict = new Map<number, number>()
  const reset = () => {
    dict = new Map<number, number>()
    codeSize = minCodeSize + 1
    nextCode = eoiCode + 1
  }

  writeCode(clearCode, codeSize)
  if (indices.length === 0) {
    writeCode(eoiCode, codeSize)
  }
  else {
    let prefix = indices[0]
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i]
      const key = (prefix << 8) | k
      const found = dict.get(key)
      if (found !== undefined) {
        prefix = found
      }
      else {
        writeCode(prefix, codeSize)
        if (nextCode < 4096) {
          dict.set(key, nextCode++)
          if (nextCode > (1 << codeSize) && codeSize < 12)
            codeSize++
        }
        else {
          writeCode(clearCode, codeSize)
          reset()
        }
        prefix = k
      }
    }
    writeCode(prefix, codeSize)
    writeCode(eoiCode, codeSize)
  }

  if (bitCount > 0)
    subBlock.push(bitBuf & 0xFF)
  flushSubBlock()
  out.push(0) // Block terminator
  return out
}

export function encodeGif89a(width: number, height: number, frames: GifFrame[]): Uint8Array {
  const bytes: number[] = []
  const pushStr = (s: string) => {
    for (let i = 0; i < s.length; i++)
      bytes.push(s.charCodeAt(i))
  }
  const push16 = (n: number) => {
    bytes.push(n & 0xFF, (n >>> 8) & 0xFF)
  }

  // Header + Logical Screen Descriptor
  pushStr('GIF89a')
  push16(width)
  push16(height)
  bytes.push(0xF7, 0x00, 0x00) // Global color table (256 entries), 8-bit color

  // Global Color Table
  const palette = buildPalette()
  for (let i = 0; i < palette.length; i++)
    bytes.push(palette[i])

  // NETSCAPE2.0 Application Extension (loop forever)
  bytes.push(0x21, 0xFF, 0x0B)
  pushStr('NETSCAPE2.0')
  bytes.push(0x03, 0x01, 0x00, 0x00, 0x00)

  for (const frame of frames) {
    // Graphics Control Extension
    bytes.push(0x21, 0xF9, 0x04, 0x00)
    push16(Math.max(2, Math.round(frame.delayCs)))
    bytes.push(0x00, 0x00)

    // Image Descriptor
    bytes.push(0x2C)
    push16(0)
    push16(0)
    push16(width)
    push16(height)
    bytes.push(0x00)

    // LZW Image Data
    bytes.push(8) // LZW minimum code size
    const indices = quantizeFrame(frame.rgba)
    const encoded = lzwEncode(indices, 8)
    for (let i = 0; i < encoded.length; i++)
      bytes.push(encoded[i])
  }

  bytes.push(0x3B) // Trailer
  return new Uint8Array(bytes)
}
