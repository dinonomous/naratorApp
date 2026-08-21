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
log.transports.console.level = 'debug'

export default log
