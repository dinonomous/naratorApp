import fs from 'fs'
import os from 'os'
import path from 'path'
import { app } from 'electron'

/**
 * `--smoke`: boot, self-check, exit (core/smoke.ts). main.ts imports this module FIRST, because
 * config.ts reads userData/.env at import time and the DB opens under userData: a smoke run must
 * never touch a real user's data, on a CI runner or on a developer's machine.
 */
export const SMOKE = process.argv.includes('--smoke')

if (SMOKE) app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'narator-smoke-')))
