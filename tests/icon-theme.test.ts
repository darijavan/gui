import { describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import material from 'material-icon-theme/dist/material-icons.json'
import {
  fileIconId,
  folderIconId,
  type IconManifest,
  iconFile,
  isIconThemeId,
} from '../src/shared/icon-theme'

const manifest: IconManifest = {
  iconDefinitions: { file: { iconPath: './icons/file.svg' } },
  file: 'file',
  folder: 'folder',
  folderExpanded: 'folder-open',
  fileNames: { 'package.json': 'npm' },
  fileExtensions: { 'd.ts': 'typescript-def', ts: 'typescript', 'spec.ts': 'test-ts' },
  languageIds: { typescriptreact: 'react_ts' },
  folderNames: { src: 'folder-src' },
  folderNamesExpanded: { src: 'folder-src-open' },
  light: { fileExtensions: { ts: 'typescript-light' }, folder: 'folder-light' },
}

describe('fileIconId', () => {
  test('by whole name, then the longest extension, then the language, then the file icon', () => {
    expect(fileIconId(manifest, 'Package.JSON')).toBe('npm')
    expect(fileIconId(manifest, 'types.d.ts')).toBe('typescript-def')
    expect(fileIconId(manifest, 'panel.spec.ts')).toBe('test-ts')
    expect(fileIconId(manifest, 'app.ts')).toBe('typescript')
    expect(fileIconId(manifest, 'app.tsx')).toBe('react_ts')
    expect(fileIconId(manifest, 'README')).toBe('file')
    expect(fileIconId(manifest, 'weird.')).toBe('file')
  })

  test('a light theme takes its own associations first, and the rest as they are', () => {
    expect(fileIconId(manifest, 'app.ts', true)).toBe('typescript-light')
    expect(fileIconId(manifest, 'types.d.ts', true)).toBe('typescript-def')
    expect(folderIconId(manifest, 'lib', false, true)).toBe('folder-light')
  })
})

describe('folderIconId', () => {
  test("by the folder's own name, open or closed", () => {
    expect(folderIconId(manifest, 'src', false)).toBe('folder-src')
    expect(folderIconId(manifest, 'src', true)).toBe('folder-src-open')
    // A chain of folders drawn as one row ("app/src") is its last folder's.
    expect(folderIconId(manifest, 'app/src', true)).toBe('folder-src-open')
    expect(folderIconId(manifest, 'lib', true)).toBe('folder-open')
  })
})

describe('Material Icon Theme', () => {
  const theme = material as unknown as IconManifest
  const icons = join(import.meta.dirname, '..', 'node_modules', 'material-icon-theme', 'icons')
  const drawn = (id: string | null) => {
    const file = id && iconFile(theme, id)
    return file && existsSync(join(icons, file)) ? file : null
  }

  test('common files get their own icons, and each is in the package', () => {
    expect(drawn(fileIconId(theme, 'index.ts'))).toBe('typescript.svg')
    expect(drawn(fileIconId(theme, 'panel.tsx'))).toBe('react_ts.svg')
    expect(drawn(fileIconId(theme, 'package.json'))).toBe('nodejs.svg')
    expect(drawn(fileIconId(theme, 'unknown.zzz'))).toBe('file.svg')
    expect(drawn(folderIconId(theme, 'src', false))).toBe('folder-src.svg')
    expect(drawn(folderIconId(theme, 'src', true))).toBe('folder-src-open.svg')
  })

  test('only the themes Gui has are taken from prefs', () => {
    expect(isIconThemeId('material')).toBe(true)
    expect(isIconThemeId('seti')).toBe(false)
  })
})
