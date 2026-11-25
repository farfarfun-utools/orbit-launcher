'use strict'

const fs = require('node:fs')

/**
 * Lightweight Electron nativeImage-backed fallback for `utools.sharp`
 * when the optional native `sharp` npm package is not bundled.
 */
function createSharpShim(nativeImage) {
  class OrbitSharpPipeline {
    constructor(input) {
      this._input = input
      this._ops = []
      this._format = 'png'
      this._quality = 85
    }

    _loadImage() {
      if (!nativeImage) throw new Error('Image processing is unavailable in this environment')
      if (Buffer.isBuffer(this._input) || this._input instanceof Uint8Array) {
        return nativeImage.createFromBuffer(Buffer.from(this._input))
      }
      if (typeof this._input === 'string') {
        return nativeImage.createFromPath(this._input)
      }
      throw new TypeError('Unsupported sharp input; expected file path or Buffer')
    }

    resize(widthOrOptions, height) {
      if (widthOrOptions && typeof widthOrOptions === 'object') {
        this._ops.push({ type: 'resize', width: widthOrOptions.width, height: widthOrOptions.height })
      } else {
        this._ops.push({ type: 'resize', width: widthOrOptions, height })
      }
      return this
    }

    extract(region) {
      if (region && typeof region === 'object') {
        this._ops.push({
          type: 'crop',
          x: Math.round(region.left || 0),
          y: Math.round(region.top || 0),
          width: Math.round(region.width || 1),
          height: Math.round(region.height || 1)
        })
      }
      return this
    }

    png() { this._format = 'png'; return this }
    jpeg(opts) { this._format = 'jpeg'; if (opts?.quality) this._quality = opts.quality; return this }
    jpg(opts) { return this.jpeg(opts) }
    webp(opts) { this._format = 'png'; if (opts?.quality) this._quality = opts.quality; return this }

    _render() {
      let img = this._loadImage()
      if (img.isEmpty()) throw new Error('Unable to decode input image')
      for (const op of this._ops) {
        if (op.type === 'crop') {
          img = img.crop({ x: op.x, y: op.y, width: op.width, height: op.height })
        } else if (op.type === 'resize') {
          const opts = {}
          if (Number.isFinite(op.width) && op.width > 0) opts.width = Math.round(op.width)
          if (Number.isFinite(op.height) && op.height > 0) opts.height = Math.round(op.height)
          if (opts.width || opts.height) img = img.resize(opts)
        }
      }
      return img
    }

    async metadata() {
      const img = this._loadImage()
      const size = img.getSize()
      return { width: size.width, height: size.height, format: this._format, channels: 4 }
    }

    async toBuffer() {
      const img = this._render()
      return this._format === 'jpeg' ? img.toJPEG(this._quality) : img.toPNG()
    }

    async toFile(filePath) {
      const buf = await this.toBuffer()
      fs.writeFileSync(filePath, buf)
      const img = this._render()
      const size = img.getSize()
      return { format: this._format, width: size.width, height: size.height, size: buf.length }
    }
  }

  return function sharp(input) {
    return new OrbitSharpPipeline(input)
  }
}

module.exports = { createSharpShim }
