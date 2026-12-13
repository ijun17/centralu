const crash = (e: unknown) => {
  console.error(e)
  process.exit(2)
}
process.on('uncaughtException', crash)
process.on('unhandledRejection', crash)

export {}
