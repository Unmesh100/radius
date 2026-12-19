import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createConnection } from 'node:net'

import type {
  RadiusAutomationEvent,
  RadiusAutomationInstanceDescriptor,
  RadiusAutomationRequest,
  RadiusAutomationResponse,
} from './protocol.js'

export class RadiusCliError extends Error {
  readonly code: string
  readonly details?: Record<string, unknown>

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message)
    this.name = 'RadiusCliError'
    this.code = code
    this.details = details
  }
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * A Radius that crashed leaves its descriptor behind, and macOS soon hands its
 * pid to an unrelated process. The socket file goes with the app, so a
 * descriptor without one is not a running instance.
 */
function endpointExists(endpoint: string): boolean {
  return endpoint.startsWith('\\\\.\\pipe\\') || existsSync(endpoint)
}

function envDescriptor(): RadiusAutomationInstanceDescriptor | null {
  const endpoint = process.env.RADIUS_AUTOMATION_ENDPOINT?.trim()
  const token = process.env.RADIUS_AUTOMATION_TOKEN?.trim()
  if (!endpoint || !token) return null
  return {
    appVersion: process.env.RADIUS_APP_VERSION ?? 'unknown',
    channel: process.env.RADIUS_CHANNEL ?? 'unknown',
    endpoint,
    instanceId: process.env.RADIUS_INSTANCE_ID ?? 'injected',
    pid: Number(process.env.RADIUS_APP_PID ?? 0),
    protocol: { min: 1, max: 1 },
    token,
    updatedAt: new Date().toISOString(),
  }
}

export function discoverInstances(): RadiusAutomationInstanceDescriptor[] {
  const injected = envDescriptor()
  if (injected) return [injected]
  const directory = process.env.RADIUS_AUTOMATION_REGISTRY_DIR?.trim() || join(homedir(), '.radius', 'instances')
  if (!existsSync(directory)) return []
  return readdirSync(directory)
    .filter((entry) => entry.endsWith('.json'))
    .flatMap((entry) => {
      try {
        const descriptor = JSON.parse(readFileSync(join(directory, entry), 'utf8')) as RadiusAutomationInstanceDescriptor
        return descriptor.endpoint && descriptor.token && processExists(descriptor.pid) && endpointExists(descriptor.endpoint)
          ? [descriptor]
          : []
      } catch {
        return []
      }
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export function selectInstance(selector?: string): RadiusAutomationInstanceDescriptor {
  const instances = discoverInstances()
  if (instances.length === 0) throw new RadiusCliError('RADIUS_NOT_RUNNING', 'Radius is not running')
  if (selector) {
    const selected = instances.find((instance) =>
      instance.instanceId === selector || instance.channel === selector || String(instance.pid) === selector)
    if (!selected) throw new RadiusCliError('RADIUS_NOT_RUNNING', `No running Radius instance matches ${selector}`)
    return selected
  }
  if (instances.length > 1) {
    throw new RadiusCliError('INSTANCE_AMBIGUOUS', 'Multiple Radius instances are running', {
      instances: instances.map(({ channel, instanceId, pid }) => ({ channel, instanceId, pid })),
    })
  }
  return instances[0]
}

export async function requestInstance(
  instance: RadiusAutomationInstanceDescriptor,
  method: RadiusAutomationRequest['method'],
  params: Record<string, unknown> = {},
  timeoutMs = 25_000,
): Promise<unknown> {
  return await new Promise((resolve, reject) => {
    const id = `cli-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
    const socket = createConnection(instance.endpoint)
    let buffer = ''
    let timer: ReturnType<typeof setTimeout> | undefined
    let settled = false
    const finish = (error?: Error, value?: unknown) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      socket.destroy()
      if (error) reject(error)
      else resolve(value)
    }
    timer = setTimeout(() => {
      finish(new RadiusCliError('COMMAND_TIMEOUT', `Radius command timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    socket.setEncoding('utf8')
    socket.on('error', (error) => finish(new RadiusCliError('RADIUS_NOT_RUNNING', error.message)))
    socket.on('close', () => {
      if (!settled) finish(new RadiusCliError('RADIUS_NOT_RUNNING', 'Radius closed the connection before answering'))
    })
    socket.on('connect', () => {
      const request: RadiusAutomationRequest = { id, method, params, token: instance.token }
      socket.write(`${JSON.stringify(request)}\n`)
    })
    socket.on('data', (chunk) => {
      buffer += chunk
      const newline = buffer.indexOf('\n')
      if (newline < 0) return
      const raw = buffer.slice(0, newline)
      try {
        const response = JSON.parse(raw) as RadiusAutomationResponse
        if (!response.ok) {
          finish(new RadiusCliError(response.error.code, response.error.message, response.error.details))
        } else {
          finish(undefined, response.value)
        }
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)))
      }
    })
  })
}

export async function subscribeInstance(
  instance: RadiusAutomationInstanceDescriptor,
  params: Record<string, unknown>,
  onEvent: (event: RadiusAutomationEvent | Record<string, unknown>) => void,
): Promise<void> {
  return await new Promise((resolve, reject) => {
    const id = `cli-events-${process.pid}-${Date.now()}`
    const socket = createConnection(instance.endpoint)
    let buffer = ''
    let settled = false
    const cleanup = () => {
      process.off('SIGINT', stop)
      process.off('SIGTERM', stop)
    }
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      cleanup()
      socket.destroy()
      if (error) reject(error)
      else resolve()
    }
    const stop = () => finish()
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    socket.setEncoding('utf8')
    socket.on('error', (error) => finish(new RadiusCliError('RADIUS_NOT_RUNNING', error.message)))
    socket.on('close', () => {
      if (!settled) finish(new RadiusCliError('RADIUS_NOT_RUNNING', 'Radius closed the event stream'))
    })
    socket.on('connect', () => {
      socket.write(`${JSON.stringify({ id, method: 'subscribe', params, token: instance.token })}\n`)
    })
    socket.on('data', (chunk) => {
      buffer += chunk
      while (true) {
        const newline = buffer.indexOf('\n')
        if (newline < 0) break
        const raw = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (!raw) continue
        try {
          const value = JSON.parse(raw) as RadiusAutomationResponse | RadiusAutomationEvent | Record<string, unknown>
          if ('ok' in value) {
            const response = value as RadiusAutomationResponse
            if (!response.ok) {
              finish(new RadiusCliError(response.error.code, response.error.message, response.error.details))
            }
            continue
          }
          onEvent(value)
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)))
        }
      }
    })
  })
}
