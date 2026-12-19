/**
 * File icon themes in VS Code's format (an extension's `iconThemes` manifest): which icon a
 * file or folder gets, by its name. Pure, so the tests check it; the source control panel
 * loads the manifest and the icons (renderer/src/source-control/file-icon.tsx).
 */

/** The icon themes Gui has: Material Icon Theme's, its own plain one, or none. */
export type IconThemeId = 'material' | 'minimal' | 'none'

export const ICON_THEMES: { id: IconThemeId; label: string }[] = [
  { id: 'material', label: 'Material Icon Theme' },
  { id: 'minimal', label: 'Minimal' },
  { id: 'none', label: 'None' },
]

export function isIconThemeId(value: unknown): value is IconThemeId {
  return ICON_THEMES.some((theme) => theme.id === value)
}

/** The associations a manifest makes, at its top level or for light themes. */
interface Associations {
  file?: string
  folder?: string
  folderExpanded?: string
  fileExtensions?: Record<string, string>
  fileNames?: Record<string, string>
  folderNames?: Record<string, string>
  folderNamesExpanded?: Record<string, string>
  languageIds?: Record<string, string>
}

export interface IconManifest extends Associations {
  iconDefinitions: Record<string, { iconPath?: string }>
  /** What changes in a light theme; the rest is as above */
  light?: Associations
}

/**
 * VS Code's own languages by extension, for the icons a theme gives by language rather than
 * by extension (a `.tsx` file is `typescriptreact`).
 */
const LANGUAGE_IDS: Record<string, string> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'typescriptreact',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascriptreact',
  json: 'json',
  jsonc: 'jsonc',
  json5: 'json5',
  html: 'html',
  htm: 'html',
  css: 'css',
  scss: 'scss',
  sass: 'sass',
  less: 'less',
  md: 'markdown',
  markdown: 'markdown',
  py: 'python',
  rb: 'ruby',
  go: 'go',
  rs: 'rust',
  java: 'java',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  php: 'php',
  sh: 'shellscript',
  bash: 'shellscript',
  zsh: 'shellscript',
  ps1: 'powershell',
  bat: 'bat',
  cmd: 'bat',
  yml: 'yaml',
  yaml: 'yaml',
  xml: 'xml',
  sql: 'sql',
  swift: 'swift',
  lua: 'lua',
  r: 'r',
  dart: 'dart',
  ini: 'ini',
  diff: 'diff',
  patch: 'diff',
  log: 'log',
  txt: 'plaintext',
  csv: 'csv',
  vue: 'vue',
  svelte: 'svelte',
}

/** What a manifest maps `key` to in `field`, its light variant first in a light theme. */
function look(
  manifest: IconManifest,
  field: keyof Omit<Associations, 'file' | 'folder' | 'folderExpanded'>,
  key: string,
  light: boolean,
): string | undefined {
  return (light ? manifest.light?.[field]?.[key] : undefined) ?? manifest[field]?.[key]
}

function fallback(
  manifest: IconManifest,
  field: 'file' | 'folder' | 'folderExpanded',
  light: boolean,
): string | undefined {
  return (light ? manifest.light?.[field] : undefined) ?? manifest[field]
}

/**
 * The icon definition a file gets, as VS Code picks it: by its whole name, then by its
 * extensions from the longest (`d.ts` before `ts`), then by its language, then the theme's
 * file icon. Names are matched without case.
 */
export function fileIconId(manifest: IconManifest, name: string, light = false): string | null {
  const lower = name.toLowerCase()
  const byName = look(manifest, 'fileNames', lower, light)
  if (byName) return byName
  for (let at = lower.indexOf('.'); at >= 0; at = lower.indexOf('.', at + 1)) {
    const extension = lower.slice(at + 1)
    if (!extension) break
    const byExtension = look(manifest, 'fileExtensions', extension, light)
    if (byExtension) return byExtension
  }
  const extension = lower.slice(lower.lastIndexOf('.') + 1)
  const language = lower.includes('.') ? LANGUAGE_IDS[extension] : undefined
  const byLanguage = language && look(manifest, 'languageIds', language, light)
  return byLanguage || fallback(manifest, 'file', light) || null
}

/** A folder's icon, by its own name (the last of "src/main"), open or closed. */
export function folderIconId(
  manifest: IconManifest,
  name: string,
  open: boolean,
  light = false,
): string | null {
  const own = (name.split('/').pop() ?? name).toLowerCase()
  const byName = look(manifest, open ? 'folderNamesExpanded' : 'folderNames', own, light)
  return byName ?? fallback(manifest, open ? 'folderExpanded' : 'folder', light) ?? null
}

/** The file an icon definition draws, by its name in the theme's icon folder ("ts.svg"). */
export function iconFile(manifest: IconManifest, id: string): string | null {
  const path = manifest.iconDefinitions[id]?.iconPath
  return path ? (path.split('/').pop() ?? null) : null
}
