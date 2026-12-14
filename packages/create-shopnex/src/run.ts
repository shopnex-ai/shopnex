import { spawn, type ChildProcess } from 'node:child_process'
import * as p from '@clack/prompts'
import pc from 'picocolors'
import type { Plan } from './plan'
import { brand } from '@shopnex/cli-core/theme'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function isUp(url: string) {
  try {
    return (await fetch(url, { redirect: 'manual' })).status < 500
  } catch {
    return false
  }
}

/** Where the browser opens: the admin, or (with --from) the page that creates the owner and then imports that store */
export function adminEntry(appUrl: string, from?: string) {
  return from ? `${appUrl}/admin/signup?import=${encodeURIComponent(from)}` : `${appUrl}/admin`
}

function openBrowser(url: string) {
  const [command, args]: [string, string[]] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : ['xdg-open', [url]]
  const child = spawn(command, args, { stdio: 'ignore', detached: true })
  child.on('error', () => {}) // no browser to open (a server, a container): the URL is printed anyway
  child.unref()
}

/**
 * Starts the planned processes, waits until they answer, prints where to open the shop, and stops them all on
 * Ctrl+C or when either exits. Resolves with the exit code.
 */
export function runPlan(plan: Plan, { open, verbose, from }: { open: boolean; verbose: boolean; from?: string }) {
  return new Promise<number>((resolve) => {
    const children: ChildProcess[] = []
    const tails = new Map<string, string[]>() // the last lines of each process, shown if one fails while starting
    let stopping = false
    let ready = false
    const failed = new Set<string>() // optional apps that did not start or stopped
    const spinner = p.spinner()
    const animate = Boolean(process.stdout.isTTY) && !verbose
    if (animate) spinner.start('Starting ShopNex (the first start takes a minute)')
    else p.log.step('Starting ShopNex')

    const stop = (code: number) => {
      if (stopping) return
      stopping = true
      for (const child of children) {
        try {
          if (child.pid) process.kill(-child.pid, 'SIGTERM') // own process group: pnpm, vite and its workers
        } catch {
          // already gone
        }
      }
      setTimeout(() => resolve(code), 300)
    }

    for (const [index, proc] of plan.processes.entries()) {
      const child = spawn(proc.command, proc.args, {
        cwd: proc.cwd,
        env: { ...process.env, ...proc.env },
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      children.push(child)
      const prefix = (index === 0 ? brand : pc.magenta)(`[${proc.name}]`.padEnd(12))
      tails.set(proc.name, [])
      for (const stream of [child.stdout, child.stderr]) {
        let buffer = ''
        stream.on('data', (chunk: Buffer) => {
          buffer += chunk
          const lines = buffer.split('\n')
          buffer = lines.pop() ?? ''
          for (const line of lines) {
            if (verbose) console.log(`${prefix} ${line}`)
            const tail = tails.get(proc.name) ?? []
            tail.push(line)
            if (tail.length > 40) tail.shift()
            tails.set(proc.name, tail)
          }
        })
      }
      child.on('error', (error) => {
        if (stopping) return
        console.error(`Could not start ${proc.name}: ${error.message}`)
        if (proc.optional) return void failed.add(proc.name)
        stop(1)
      })
      child.on('exit', (code, signal) => {
        if (stopping) return
        if (proc.optional) {
          // One app failing is not the shop failing: say why, and keep everything else running
          failed.add(proc.name)
          console.error(`${proc.name} stopped (${signal ?? `exit ${code}`}); the shop keeps running without it.`)
          if (!verbose) for (const line of tails.get(proc.name) ?? []) console.error(pc.dim(`  ${line}`))
          return
        }
        if (animate && !ready) spinner.stop(`${proc.name} stopped`, 1)
        console.error(`${proc.name} stopped (${signal ?? `exit ${code}`}).`)
        if (!verbose) for (const line of tails.get(proc.name) ?? []) console.error(pc.dim(`  ${line}`))
        stop(code || 1)
      })
    }

    process.on('SIGINT', () => stop(0))
    process.on('SIGTERM', () => stop(0))

    void (async () => {
      for (let i = 0; i < 180 && !stopping; i++) {
        const up = await Promise.all(
          plan.processes.map(async (proc) => (proc.optional && failed.has(proc.name)) || (await isUp(proc.readyUrl))),
        )
        if (up.every(Boolean)) break
        await sleep(1000)
      }
      if (stopping) return
      ready = true
      if (animate) spinner.stop('ShopNex is running')
      if (failed.size) p.log.warn(`Not running: ${[...failed].join(', ')} (see above). The rest of the shop is up.`)
      p.note(
        [
          `${pc.bold('Shop ')}  ${brand(plan.storefrontUrl)}`,
          `${pc.bold('Admin')}  ${brand(`${plan.appUrl}/admin`)}  (the first run opens the setup wizard)`,
          ...(from ? [`${pc.bold('Import')} ${from}  (starts once you have created the owner)`] : []),
        ].join('\n'),
        'Open',
      )
      p.log.message(`${pc.dim('Like it? Star us on GitHub:')} ${brand('https://github.com/shopnex-ai/shopnex')}`)
      p.outro('Create the owner account right away. Ctrl+C stops everything.')
      if (open) openBrowser(adminEntry(plan.appUrl, from))
    })()
  })
}
