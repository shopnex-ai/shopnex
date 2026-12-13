// Resized copies of local images (`/api/files/<key>?width=600`): made on the first request, kept on disk after.
// S3 files are served by the bucket and are not resized.
import { createReadStream } from 'node:fs'
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { localPath, localRoot } from './storage'

// sharp is native code: the packaged npx build (plain JavaScript, one file for every OS) ships no binary for it, so it is
// loaded on first use and without it the original is served
let sharpModule: Promise<typeof import('sharp') | null> | undefined
const loadSharp = () =>
  (sharpModule ??= import('sharp').then(
    (m) => m,
    () => null,
  ))

// Requests snap up to one of these, so a client can't fill the disk with a copy for every width
export const WIDTHS = [200, 400, 600, 800, 1200, 1600, 2400]

/** The width to serve for `?width=`: the smallest step that covers it, or null when it isn't a positive number */
export function snapWidth(raw: unknown) {
  const width = Number(raw)
  if (!Number.isFinite(width) || width <= 0) return null
  return WIDTHS.find((step) => step >= width) ?? WIDTHS[WIDTHS.length - 1]
}

/** A WebP copy at most `width` px wide (never enlarged, rotated as the photo says), or null to serve the original: no such file, an animated GIF, bytes sharp can't read */
export async function readResizedFile(key: string, width: number) {
  if (key.endsWith('.gif')) return null
  const original = localPath(key)
  const copy = path.join(localRoot(), '.resized', key.replace(/\.[a-z0-9]+$/, `-${String(width)}.webp`))
  try {
    const sharp = (await loadSharp())?.default
    if (!sharp) return null
    let info = await stat(copy).catch(() => null)
    if (!info) {
      const bytes = await sharp(original).rotate().resize({ width, withoutEnlargement: true }).webp().toBuffer()
      await mkdir(path.dirname(copy), { recursive: true })
      const temp = `${copy}.${String(process.pid)}.tmp`
      await writeFile(temp, bytes)
      await rename(temp, copy).catch(() => rm(temp, { force: true }))
      info = await stat(copy)
    }
    return { size: info.size, body: Readable.toWeb(createReadStream(copy)) as ReadableStream<Uint8Array> }
  } catch {
    return null
  }
}
