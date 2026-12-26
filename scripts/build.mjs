/** 打包成免安装的 Electron 桌面版：dist/CourseAssistant/ 。
 *  用法：npm run build              （生成 dist/CourseAssistant）
 *        npm run build -- --install（复制到 %LOCALAPPDATA%\\Programs\\CourseAssistant 并创建桌面快捷方式）
 *  注意：Electron 不支持中文路径，安装/运行位置必须是纯英文路径。 */
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const DIST = join(ROOT, 'dist', 'CourseAssistant')
const ELECTRON_DIST = join(ROOT, 'node_modules', 'electron', 'dist')
const EXE = 'CourseAssistant.exe'

if (process.platform !== 'win32') { console.error('目前只支持 Windows 打包'); process.exit(1) }

if (!existsSync(join(ELECTRON_DIST, 'electron.exe'))) {
  console.log('未找到 Electron，先下载…')
  const installScript = join(ROOT, 'node_modules', 'electron', 'install.js')
  if (!existsSync(installScript)) { console.error('请先运行 npm install'); process.exit(1) }
  const mirror = process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/'
  const r = spawnSync(process.execPath, [installScript], { stdio: 'inherit', env: { ...process.env, ELECTRON_MIRROR: mirror } })
  if (r.status !== 0 || !existsSync(join(ELECTRON_DIST, 'electron.exe'))) { console.error('Electron 下载失败（可设 ELECTRON_MIRROR 环境变量）'); process.exit(1) }
}

rmSync(DIST, { recursive: true, force: true })
mkdirSync(DIST, { recursive: true })
console.log('复制 Electron…')
cpSync(ELECTRON_DIST, DIST, { recursive: true })
renameSync(join(DIST, 'electron.exe'), join(DIST, EXE))

const appDir = join(DIST, 'resources', 'app')
mkdirSync(appDir, { recursive: true })
for (const item of ['server.mjs', 'app.ico', 'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'lib', 'public', 'electron', 'vendor']) {
  const from = join(ROOT, item)
  if (existsSync(from)) cpSync(from, join(appDir, item), { recursive: true })
}
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const appPkg = { name: pkg.name, productName: pkg.productName, version: pkg.version, private: true, type: 'module', main: 'electron/main.cjs' }
writeFileSync(join(appDir, 'package.json'), JSON.stringify(appPkg, null, 2) + '\n', 'utf8')

for (const dep of ['sherpa-onnx-node', 'sherpa-onnx-win-x64', '@fugood']) {
  const from = join(ROOT, 'node_modules', dep)
  if (existsSync(from)) cpSync(from, join(appDir, 'node_modules', dep), { recursive: true })
}
if (existsSync(join(ROOT, 'bin', 'models'))) {
  cpSync(join(ROOT, 'bin', 'models'), join(appDir, 'bin', 'models'), { recursive: true })
} else {
  console.warn('⚠ 没有 bin/models：请先运行 npm run fetch-models，再重新 npm run build')
}
mkdirSync(join(appDir, 'data'), { recursive: true })
console.log('打包完成：' + join(DIST, EXE))

if (process.argv.includes('--install')) {
  const target = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Programs', 'CourseAssistant')
  rmSync(target, { recursive: true, force: true })
  mkdirSync(dirname(target), { recursive: true })
  cpSync(DIST, target, { recursive: true })
  const exePath = join(target, EXE)
  const iconPath = join(target, 'resources', 'app', 'app.ico')
  const ps1 = join(tmpdir(), 'course-assistant-shortcut.ps1')
  const script = [
    '$sh = New-Object -ComObject WScript.Shell',
    "\$lnk = \$sh.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) '课程助手.lnk'))",
    "\$lnk.TargetPath = '" + exePath + "'",
    "\$lnk.WorkingDirectory = '" + target + "'",
    "\$lnk.IconLocation = '" + iconPath + ",0'",
    "\$lnk.Description = '课程助手 - B站课程图文笔记'",
    '$lnk.Save()',
  ].join('\r\n')
  writeFileSync(ps1, '\ufeff' + script, 'utf8')
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1], { stdio: 'inherit' })
  if (r.status !== 0) console.warn('创建快捷方式失败（不影响使用）：' + exePath)
  console.log('已安装到：' + target)
  console.log('桌面快捷方式：课程助手.lnk')
} else {
  console.log('提示：把 dist/CourseAssistant 整个文件夹移到纯英文路径（如 %LOCALAPPDATA%\\Programs\\CourseAssistant）再运行 ' + EXE)
  console.log('      或运行 npm run build -- --install 自动安装并创建桌面快捷方式')
}
