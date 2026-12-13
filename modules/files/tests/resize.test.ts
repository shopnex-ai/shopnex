// Resized copies of local images: the width steps, WebP output, never enlarged, kept on disk. No database.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, describe, test } from 'node:test'
import sharp from 'sharp'

let root: string
before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'shopnex-resize-'))
  process.env.FILES_DIR = root
  await mkdir(path.join(root, 'default'))
  const png = (width: number, height: number) =>
    sharp({ create: { width, height, channels: 3, background: '#c33' } })
      .png()
      .toBuffer()
  await writeFile(path.join(root, 'default/big.png'), await png(1000, 500))
  await writeFile(path.join(root, 'default/small.png'), await png(100, 50))
  await writeFile(path.join(root, 'default/anim.gif'), await png(100, 50))
  await writeFile(path.join(root, 'default/broken.png'), 'not an image')
})
after(async () => {
  await rm(root, { recursive: true, force: true })
})

const { readResizedFile, snapWidth } = await import('../src/resize')

const bytesOf = async (file: { body: ReadableStream<Uint8Array> }) =>
  Buffer.from(await new Response(file.body).arrayBuffer())

describe('snapWidth', () => {
  test('rounds up to the next step, and stops at the largest', () => {
    assert.equal(snapWidth('600'), 600)
    assert.equal(snapWidth('601'), 800)
    assert.equal(snapWidth('1'), 200)
    assert.equal(snapWidth('99999'), 2400)
  })
  test('is null for anything that is not a positive number', () => {
    for (const raw of [undefined, '', 'abc', '0', '-5', 'Infinity']) assert.equal(snapWidth(raw), null)
  })
})

describe('readResizedFile', () => {
  test('makes a WebP no wider than asked, and keeps it on disk', async () => {
    const file = await readResizedFile('default/big.png', 400)
    assert.ok(file)
    const meta = await sharp(await bytesOf(file)).metadata()
    assert.deepEqual([meta.format, meta.width, meta.height], ['webp', 400, 200])
    const copy = path.join(root, '.resized/default/big-400.webp')
    const first = (await stat(copy)).mtimeMs
    await readResizedFile('default/big.png', 400)
    assert.equal((await stat(copy)).mtimeMs, first, 'the second request reads the copy')
  })

  test('never enlarges', async () => {
    const file = await readResizedFile('default/small.png', 800)
    assert.ok(file)
    assert.equal((await sharp(await bytesOf(file)).metadata()).width, 100)
  })

  test('is null (serve the original) for a GIF, a file sharp cannot read and a missing file', async () => {
    assert.equal(await readResizedFile('default/anim.gif', 400), null)
    assert.equal(await readResizedFile('default/broken.png', 400), null)
    assert.equal(await readResizedFile('default/missing.png', 400), null)
  })
})
