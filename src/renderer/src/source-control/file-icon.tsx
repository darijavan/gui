import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react'
import {
  fileIconId,
  folderIconId,
  type IconManifest,
  type IconThemeId,
  iconFile,
} from '../../../shared/icon-theme'
import { cn } from '../lib/cn'
import { FileText, Folder, FolderOpen, ImageIcon, KeyRound, Package, Settings } from '../lib/icons'

/** The panel's icon theme, as main says (`ScmPanelState.icons`). */
export const IconThemeContext = createContext<IconThemeId>('material')

/**
 * Material Icon Theme's icons, each loaded the first time a row needs it (most of its 1,200
 * never are). Vite turns each into a URL of its own.
 */
const MATERIAL_ICONS = import.meta.glob<string>(
  '../../../../node_modules/material-icon-theme/icons/*.svg',
  { query: '?url', import: 'default' },
)
const materialIcon = new Map(
  Object.entries(MATERIAL_ICONS).map(([path, load]) => [
    path.slice(path.lastIndexOf('/') + 1),
    load,
  ]),
)

let manifest: Promise<IconManifest> | null = null
const loadManifest = () =>
  (manifest ??= import('material-icon-theme/dist/material-icons.json').then(
    (module) => module.default as IconManifest,
  ))

/** Each icon's URL, once loaded: by its file in the theme's icon folder */
const urls = new Map<string, Promise<string | null>>()
function iconUrl(file: string): Promise<string | null> {
  let url = urls.get(file)
  if (!url) {
    url =
      materialIcon
        .get(file)?.()
        .catch(() => null) ?? Promise.resolve(null)
    urls.set(file, url)
  }
  return url
}

const LIGHT = window.matchMedia('(prefers-color-scheme: light)')
const useLight = () =>
  useSyncExternalStore(
    (changed) => {
      LIGHT.addEventListener('change', changed)
      return () => LIGHT.removeEventListener('change', changed)
    },
    () => LIGHT.matches,
  )

/**
 * The URL of a Material icon for a file, or a folder open or closed (`folder`); null until it
 * loads, or with none.
 */
function useMaterialIcon(name: string, folder?: 'open' | 'closed') {
  const light = useLight()
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void loadManifest()
      .then((loaded) => {
        const id = folder
          ? folderIconId(loaded, name, folder === 'open', light)
          : fileIconId(loaded, name, light)
        const file = id && iconFile(loaded, id)
        return file ? iconUrl(file) : null
      })
      .catch(() => null)
      .then((next) => {
        if (live) setUrl(next)
      })
    return () => {
      live = false
    }
  }, [name, folder, light])
  return url
}

const ICON = 'size-4 shrink-0'

/** An icon from the theme's own files, keeping its place while it loads. */
function ThemeImage({ url }: { url: string | null }) {
  return url ? (
    <img src={url} alt="" aria-hidden="true" draggable={false} className={ICON} />
  ) : (
    <span className={ICON} aria-hidden="true" />
  )
}

function MaterialFile({ name }: { name: string }) {
  const url = useMaterialIcon(name)
  return <ThemeImage url={url} />
}

function MaterialFolder({ name, open }: { name: string; open: boolean }) {
  const url = useMaterialIcon(name, open ? 'open' : 'closed')
  return <ThemeImage url={url} />
}

const IMAGE = /\.(png|jpe?g|gif|webp|avif|svg|ico|bmp)$/i
const PACKAGE = /^(package\.json|bun\.lockb?|package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/i
const SECRET = /^\.env(\..*)?$/i
const CONFIG = /^\.|config\.|rc$|\.(ya?ml|toml|ini)$/i

/** Gui's own plain icons: a few kinds of file, in the panel's quiet color. */
function MinimalFile({ name }: { name: string }) {
  const Icon = PACKAGE.test(name)
    ? Package
    : SECRET.test(name)
      ? KeyRound
      : IMAGE.test(name)
        ? ImageIcon
        : CONFIG.test(name)
          ? Settings
          : FileText
  return <Icon className={cn(ICON, 'text-muted')} aria-hidden="true" />
}

/** A file's icon in the source control panel, by its name, in the panel's icon theme. */
export function FileIcon({ name }: { name: string }) {
  const theme = useContext(IconThemeContext)
  if (theme === 'none') return null
  return theme === 'material' ? <MaterialFile name={name} /> : <MinimalFile name={name} />
}

/** A folder's icon, open while its files show. */
export function FolderIcon({ name, open }: { name: string; open: boolean }) {
  const theme = useContext(IconThemeContext)
  if (theme === 'none') return null
  if (theme === 'material') return <MaterialFolder name={name} open={open} />
  const Icon = open ? FolderOpen : Folder
  return <Icon className={cn(ICON, 'text-muted')} aria-hidden="true" />
}
