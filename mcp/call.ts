// Calls the MCP server's tools from a shell, the way an assistant does:
//   bun mcp/call.ts                                 list the tools
//   bun mcp/call.ts status find_items '{"text":"iron chest"}'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { join } from 'node:path'

const client = new Client({ name: 'gtnh-assistant-call', version: '0' })
await client.connect(
  new StdioClientTransport({
    command: 'bun',
    args: [join(import.meta.dir, 'src/main.ts')],
    env: process.env as Record<string, string>,
  }),
)
const args = process.argv.slice(2)
if (!args.length)
  for (const { name, description } of (await client.listTools()).tools)
    console.log(`${name}: ${description}\n`)
let failed = false
for (let i = 0; i < args.length; i++) {
  const name = args[i]!
  const input = args[i + 1]?.startsWith('{') ? JSON.parse(args[++i]!) : {}
  const started = performance.now()
  const { content, isError } = (await client.callTool({ name, arguments: input })) as {
    content: { text?: string; data?: string }[]
    isError?: boolean
  }
  console.log(
    `== ${name} ${JSON.stringify(input)} (${Math.round(performance.now() - started)} ms)${isError ? ' FAILED' : ''}\n${content.map((part) => part.text ?? `[a picture, ${Math.round(((part.data?.length ?? 0) * 0.75) / 1024)} KB]`).join('\n')}\n`,
  )
  failed ||= !!isError
}
await client.close()
process.exit(failed ? 1 : 0)
