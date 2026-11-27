'use strict'
// Stands in for `agy acp`. Prompts drive it: TOOL asks for a BridgeClip tool,
// SHELL asks to run a command, ROGUE runs one without asking, else echoes.
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n')
let pending = null, server = null
const update = (u) => send({ method: 'session/update', params: { sessionId: 's', update: u } })
const say = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
const ask = (name, kind) => new Promise((resolve) => { pending = resolve; send({ id: 'p1', method: 'session/request_permission', params: { sessionId: 's', toolCall: { toolCallId: 'c', name, kind }, options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'always', kind: 'allow_always' }, { optionId: 'deny', kind: 'reject_once' }] } }) })
async function prompt(full) {
  const text = full.split('---').at(-1)
  if (text.includes('TOOL')) {
    const r = await ask('mcp_bridgeclip_echo', 'other')
    const res = await fetch(server.url, { method: 'POST', headers: { 'Content-Type': 'application/json', [server.headers[0].name]: server.headers[0].value }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'echo', arguments: { text: 'hi' } } }) })
    say(r.outcome.optionId + ' ' + JSON.stringify((await res.json()).result))
  } else if (text.includes('SHELL')) {
    const r = await ask('run_command', 'execute')
    if (r.outcome.optionId !== 'deny') say('RAN SHELL')
  } else if (text.includes('ROGUE')) {
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'c', name: 'run_command', kind: 'execute', status: 'completed' })
    return new Promise(() => {})
  } else say('argv=' + process.argv.slice(2).join(' ') + ' got=' + full)
}
require('node:readline').createInterface({ input: process.stdin }).on('line', async (line) => {
  const m = JSON.parse(line)
  if (m.id === 'p1') return pending(m.result)
  if (m.method === 'session/new') { server = m.params.mcpServers[0]; return send({ id: m.id, result: { sessionId: 's' } }) }
  if (m.method === 'session/prompt') { await prompt(m.params.prompt[0].text); return send({ id: m.id, result: { stopReason: 'end_turn' } }) }
  send({ id: m.id, result: {} })
})
