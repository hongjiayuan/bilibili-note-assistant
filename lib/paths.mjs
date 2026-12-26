/** 路径与常量：所有数据都放在应用目录下，方便整体搬走。 */
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'

export const APP_DIR = join(dirname(fileURLToPath(import.meta.url)), '..')
export const DATA_DIR = join(APP_DIR, 'data')
export const MANUAL_DIR = join(DATA_DIR, 'manuals')
export const STATE_FILE = join(DATA_DIR, 'state.json')
export const SETTINGS_FILE = join(DATA_DIR, 'settings.json')
export const LOG_FILE = join(DATA_DIR, 'app.log')
export const PUBLIC_DIR = join(APP_DIR, 'public')

/** 工作区：应用目录的上一级（即当前 DSH 会话工作区）。 */
export const DEFAULT_WORKSPACE = join(homedir(), 'Documents')

export const DSH_HOME = join(homedir(), '.dsh')
export const DSH_PROFILE_PATCH = join(DSH_HOME, 'profiles', 'web', 'cordis.patch.yml')
export const DSH_CREDENTIALS = join(DSH_HOME, '.credentials.yaml')

export const VERSION = '1.0.0'
