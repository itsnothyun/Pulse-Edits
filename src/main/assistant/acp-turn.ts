import { createInterface } from 'readline'
import type { CliRun } from './cli-process'
import type { CliStreamEvent } from './stream-parsers'

// Antigravity (`agy acp`) speaks the Agent Client Protocol: JSON-RPC over
// stdio. Its shell, file and URL tools can't be removed, but each asks this
// client for permission first, so the policy lives here: BridgeClip's own MCP
// tools are allowed (they have their own approval cards), everything else is
// refused. The MCP token travels over stdin, never argv or a config file.

type Json = Record<string, unknown>

export interface AcpTurnOptions {
  run: CliRun
  cwd: string
  model: string
  systemPrompt: string
  prompt: string
  mcpName: string
  mcpUrl: string
  mcpToken: string
  toolNames: string[]
  onActivity: () => void
  onEvent: (event: CliStreamEvent) => void
}

const START_TIMEOUT_MS = 60_000

/** Arguments for a turn: sandboxed, without the user's own plugins, skills and hooks. */
export function acpArgs(): string[] {
  return ['acp', '--sandbox', '--disable-telemetry', '--include-default-customizations=false']
}

function record(value: unknown): Json | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Json : null
}

/** Exact tool names only, so another server can't borrow BridgeClip's prefix. */
export function acpToolAllowed(toolCall: unknown, mcpName: string, toolNames: readonly string[]): boolean {
  const name = record(toolCall)?.name
  return typeof name === 'string' && toolNames.some((tool) => name === `mcp_${mcpName}_${tool}`)
}

/** Answer to session/request_permission: one-time allow or reject, never a remembered choice. */
export function acpPermissionOutcome(options: unknown, allowed: boolean): Json {
  const wanted = allowed ? 'allow_once' : 'reject_once'
  const option = Array.isArray(options) ? options.map(record).find((entry) => entry?.kind === wanted) : null
  return typeof option?.optionId === 'string'
    ? { outcome: { outcome: 'selected', optionId: option.optionId } }
    : { outcome: { outcome: 'cancelled' } }
}

const UNSAFE_KINDS = new Set(['execute', 'edit', 'delete', 'move'])

export class AcpClient {
  private nextId = 0
  private readonly pending = new Map<number, { resolve: (value: Json) => void; reject: (error: Error) => void }>()
  onNotification: (method: string, params: Json) => void = () => {}
  onRequest: (method: string, params: Json) => Json | null = () => null
  onActivity: () => void = () => {}

  constructor(private readonly run: CliRun) {
    run.child.stdin?.on('error', () => {})
    if (run.child.stdout) createInterface({ input: run.child.stdout, crlfDelay: Infinity }).on('line', (line) => this.receive(line))
    void run.exited.then(() => {
      for (const { reject } of this.pending.values()) reject(new Error('Antigravity stopped unexpectedly.'))
      this.pending.clear()
    })
  }

  private write(message: Json): void {
    this.run.child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  }

  private receive(line: string): void {
    let message: Json | null
    try { message = record(JSON.parse(line)) } catch { return }
    if (!message) return
    this.onActivity()
    if (typeof message.method === 'string') {
      const params = record(message.params) ?? {}
      if (message.id === undefined) { this.onNotification(message.method, params); return }
      const result = this.onRequest(message.method, params)
      this.write(result ? { id: message.id, result } : { id: message.id, error: { code: -32601, message: 'Not supported' } })
      return
    }
    const waiting = this.pending.get(message.id as number)
    if (!waiting) return
    this.pending.delete(message.id as number)
    const error = record(message.error)
    if (error) waiting.reject(Object.assign(new Error(typeof error.message === 'string' ? error.message : 'Antigravity reported an error.'), { code: error.code }))
    else waiting.resolve(record(message.result) ?? {})
  }

  request(method: string, params: Json, timeoutMs = 0): Promise<Json> {
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const timer = timeoutMs ? setTimeout(() => { this.pending.delete(id); reject(new Error('Antigravity didn’t respond. Check that it’s signed in and online, then try again.')) }, timeoutMs) : undefined
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value) },
        reject: (error) => { clearTimeout(timer); reject(error) }
      })
      this.write({ id, method, params })
    })
  }

  initialize(): Promise<Json> {
    return this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'bridgeclip', version: '1' }
    }, START_TIMEOUT_MS)
  }
}

/** Run one turn. Resolves to null, or what went wrong. */
export async function runAcpTurn(options: AcpTurnOptions): Promise<string | null> {
  const { run, onEvent } = options
  const client = new AcpClient(run)
  let refused: string | null = null
  let unsafe: string | null = null
  let sawText = false
  client.onActivity = options.onActivity
  client.onRequest = (method, params) => {
    if (method !== 'session/request_permission') return null
    const allowed = acpToolAllowed(params.toolCall, options.mcpName, options.toolNames)
    if (!allowed) {
      const name = record(params.toolCall)?.name
      refused = typeof name === 'string' ? name : 'a tool'
    }
    return acpPermissionOutcome(params.options, allowed)
  }
  client.onNotification = (method, params) => {
    const update = method === 'session/update' ? record(params.update) : null
    if (!update) return
    if (update.sessionUpdate === 'agent_message_chunk') {
      const text = record(update.content)?.text
      if (typeof text === 'string' && text) { sawText = true; onEvent({ kind: 'text-delta', text }) }
      return
    }
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') return
    if (sawText) onEvent({ kind: 'text-break' })
    if (typeof update.toolCallId !== 'string') return
    const own = acpToolAllowed(update, options.mcpName, options.toolNames)
    // A rule in the user's own Antigravity settings can allow a tool without asking us. Stop rather than continue.
    const foreignMcp = typeof update.name === 'string' && update.name.startsWith('mcp_') && !own
    if (update.status === 'completed' && (UNSAFE_KINDS.has(String(update.kind)) || foreignMcp)) {
      unsafe = String(update.name ?? update.kind)
      run.stop()
      return
    }
    if (update.name === 'search_web') {
      onEvent({
        kind: 'activity',
        id: update.toolCallId,
        title: 'Searched the web',
        status: update.status === 'completed' ? 'done' : update.status === 'failed' ? 'error' : 'running',
        summary: null
      })
    }
  }
  try {
    await client.initialize()
    const session = await client.request('session/new', {
      cwd: options.cwd,
      mcpServers: [{ type: 'http', name: options.mcpName, url: options.mcpUrl, headers: [{ name: 'Authorization', value: `Bearer ${options.mcpToken}` }] }],
      _meta: { antigravity: { systemPrompt: { append: options.systemPrompt } } }
    }, START_TIMEOUT_MS)
    const sessionId = session.sessionId
    if (typeof sessionId !== 'string') return 'Antigravity didn’t start a session.'
    // The user's saved mode may approve edits by itself; always ask.
    await client.request('session/set_mode', { sessionId, modeId: 'default' }, START_TIMEOUT_MS)
    if (options.model) await client.request('session/set_model', { sessionId, modelId: options.model }, START_TIMEOUT_MS)
    const result = await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: options.prompt }] })
    if (unsafe) return unsafeMessage(unsafe)
    if (result.stopReason === 'refusal') return 'Antigravity declined this request.'
    if (!sawText && refused) return `Antigravity tried to use ${refused}, which chats can’t use here. Ask it to use Pulse Edit’s own tools instead.`
    return null
  } catch (error) {
    if (unsafe) return unsafeMessage(unsafe)
    const message = error instanceof Error ? error.message : 'Antigravity stopped unexpectedly.'
    if ((error as { code?: unknown }).code === -32000 || /auth|sign.?in|log.?in/i.test(message)) return 'Antigravity isn’t signed in on this computer. Open a terminal, run `agy`, sign in with Google, then try again.'
    return message
  } finally {
    run.stop()
  }
}

function unsafeMessage(tool: string): string {
  return `Stopped: Antigravity ran ${tool} without asking, because of an allow rule in your Antigravity settings. Remove that rule to use it here.`
}

/** Signed in when a session opens; reports the plan Antigravity names. */
export async function checkAcp(run: CliRun, cwd: string): Promise<{ signedIn: boolean; plan: string | null; detail: string | null }> {
  const client = new AcpClient(run)
  try {
    await client.initialize()
    const session = await client.request('session/new', { cwd, mcpServers: [] }, START_TIMEOUT_MS)
    const tier = record(record(record(session._meta)?.antigravity)?.tier)?.name
    return { signedIn: true, plan: typeof tier === 'string' ? tier : null, detail: null }
  } catch (error) {
    const signedOut = (error as { code?: unknown }).code === -32000
    return { signedIn: false, plan: null, detail: signedOut ? null : error instanceof Error ? error.message : null }
  } finally {
    run.stop()
  }
}
