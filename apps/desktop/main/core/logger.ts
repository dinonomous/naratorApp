import log from 'electron-log/main'

/**
 * Central logger. Writes to the console AND to a rotating file in the OS logs
 * dir (userData/logs/main.log) so production issues are debuggable without
 * DevTools. `initialize()` also forwards renderer-side logs here.
 *
 * In the renderer, use: import log from 'electron-log/renderer'
 */
log.initialize()
log.transports.file.level = 'info'
// The default 1 MB rolls over in minutes of a pipeline run and keeps one old file, which would eat the start of a
// beta tester's session. 20 MB x (current + one old) holds a long one.
log.transports.file.maxSize = 20 * 1024 * 1024
log.transports.console.level = 'debug'
// initialize() does not capture the main process's own console, and ~60 call
// sites log with console.* — route them through electron-log so they reach
// main.log in a packaged build, where there is no terminal to read them from.
Object.assign(console, log.functions)

export default log
