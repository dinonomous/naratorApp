/**
 * Whether the OS actually accepted a start-at-login request — pure and
 * import-free so tools/checks/backgroundLogin.check.ts runs under plain node.
 * `pending` means the item stays registered and needs the user's approval.
 */
export interface LoginItemOutcome {
  state: 'ok' | 'pending' | 'failed'
  message: string | null
}

export interface LoginItemStatus {
  platform: string
  /** macOS getLoginItemSettings().status (absent on older macOS). */
  status?: string
  openAtLogin: boolean
  /** Windows executableWillLaunchAtLogin (undefined on other platforms). */
  executableWillLaunchAtLogin?: boolean
}

export function loginItemOutcome(input: LoginItemStatus): LoginItemOutcome {
  if (input.platform === 'darwin') {
    if (input.status === 'enabled') return { state: 'ok', message: null }
    if (input.status === 'requires-approval') {
      return {
        state: 'pending',
        message: 'Approve Narrator in System Settings → General → Login Items to finish enabling this.',
      }
    }
    // Older macOS without the SMAppService status field: trust openAtLogin.
    if (!input.status && input.openAtLogin) return { state: 'ok', message: null }
    return { state: 'failed', message: 'macOS did not register Narrator to start at login.' }
  }
  if (input.platform === 'win32') {
    if (input.openAtLogin && input.executableWillLaunchAtLogin !== false) return { state: 'ok', message: null }
    return { state: 'failed', message: 'Windows did not register Narrator to start at login.' }
  }
  return { state: 'ok', message: null }
}
