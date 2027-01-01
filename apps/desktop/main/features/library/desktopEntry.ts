/**
 * Desktop Entry Exec quoting for the Linux autostart file — pure and
 * import-free so tools/checks/backgroundLogin.check.ts pins it. Per the
 * freedesktop spec a quoted argument escapes `"` `` ` `` `$` `\`, and `%` is
 * always a field code so it becomes `%%`.
 */
export function quoteDesktopExecArg(value: string): string {
  // Exec quoting first, then the string-layer rule that unescapes `\\` before Exec sees it,
  // so every backslash the Exec quoting produced must be doubled for the file.
  const execQuoted = value.replace(/%/g, '%%').replace(/([\\"`$])/g, '\\$1')
  return `"${execQuoted.replace(/\\/g, '\\\\')}"`
}
