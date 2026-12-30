const TOLD = ['session.execution.started', 'session.execution.succeeded', 'session.execution.failed', 'session.execution.interrupted', 'session.inbox.delivered']

export default {
  id: 'centralu',
  async setup(ctx) {
    await ctx.mcp.transform((mcp) => mcp.get('centralu') && mcp.update('centralu', (server) => void (server.codemode = false)))
    await ctx.command.transform((commands) => commands.add({ name: 'centralu-stop', execute: ({ sessionID }) => ctx.session.interrupt({ sessionID }) }))
    void (async () => {
      for await (const { type, data, durable, location } of ctx.event.subscribe({ types: TOLD })) {
        if (location && location.directory !== ctx.location.directory) continue
        process.stderr.write(`centralu-turn ${data.sessionID} ${type.split('.').at(-1)} ${durable.seq}\n`)
      }
    })()
  },
}
