import { useEffect, useState } from 'react'
import type { ProjectInfo } from '../../../shared/types'
import { gui } from '../lib/api'
import { Dialog } from '../lib/dialog'
import { Field, InlineError, Input } from '../lib/field'
import { motionMs, usePresence } from '../lib/motion'
import { Button } from '../lib/ui'
import { useAction } from '../settings/use-action'

/**
 * The dev server menu's Change Start Command: the form the canvas's setup card shows, in a
 * sheet over the window, for an app that runs (or that the user stopped) and so shows no card.
 * Open with main's state, like the Keyboard Shortcuts sheet: main hides the preview and the
 * chat while it's open, and closes it when another tab comes forward.
 */
export function StartCommandSheet({
  open,
  project,
}: {
  open: boolean
  project: ProjectInfo | null
}) {
  // Mounted on through the Dialog's fade out (see ShortcutsSheet).
  const shown = usePresence(open, motionMs('--motion-pop'))
  if (!shown || !project) return null
  return <Sheet open={open} project={project} />
}

function Sheet({ open, project }: { open: boolean; project: ProjectInfo }) {
  const close = () => gui.setSheet(null)
  // Opening the dialog focuses its first control, its Close button: the command is what to type.
  // This runs after the Dialog's own effect has opened it.
  useEffect(() => {
    if (open) document.getElementById(START_FIELDS.command)?.focus()
  }, [open])
  return (
    <Dialog
      open={open}
      onClose={close}
      heading="Start command"
      className="flex flex-col gap-3 px-4 pt-3 pb-4"
    >
      <p className="text-pretty text-small text-muted">
        How Gui starts {project.name}. Saving restarts the app with it, and Gui uses it whenever
        this project opens.
      </p>
      <StartCommandForm project={project} onDone={close} />
    </Dialog>
  )
}

const START_FIELDS = { command: 'start-command', dir: 'start-dir', url: 'start-url' }

/**
 * How Gui starts the app, when what it found isn't right: a command (any, not only a
 * package.json script), the folder it runs in, and the address for a server that doesn't
 * print one. Saving starts the app with it, and Gui uses it whenever the project opens.
 */
export function StartCommandForm({
  project,
  onDone,
}: {
  project: ProjectInfo
  onDone: () => void
}) {
  const [command, setCommand] = useState(project.devCommand ?? '')
  const [dir, setDir] = useState(project.appDir ?? '')
  const [url, setUrl] = useState(project.custom?.url ?? '')
  const save = useAction()
  const apply = (start: Parameters<typeof gui.setStartCommand>[0]) =>
    save.run(async () => {
      await gui.setStartCommand(start)
      onDone()
    })
  const field = {
    mono: true,
    spellCheck: false,
    autoCapitalize: 'off',
    autoCorrect: 'off',
    readOnly: save.pending,
  } as const
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        if (command.trim() && !save.pending) void apply({ command, dir, url })
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !save.pending) onDone()
      }}
    >
      <Field
        label="Dev server command"
        htmlFor={START_FIELDS.command}
        hint="Runs in your shell, like a script in package.json."
      >
        <Input
          {...field}
          id={START_FIELDS.command}
          autoFocus
          placeholder="npm run dev"
          value={command}
          onChange={(event) => setCommand(event.target.value)}
        />
      </Field>
      <Field
        label="Folder"
        htmlFor={START_FIELDS.dir}
        hint="In the project. Empty for its root."
        error={save.error?.includes("isn't a folder") ? save.error : undefined}
      >
        <Input
          {...field}
          id={START_FIELDS.dir}
          placeholder="apps/web"
          value={dir}
          onChange={(event) => setDir(event.target.value)}
        />
      </Field>
      <Field
        label="Address"
        htmlFor={START_FIELDS.url}
        hint="Only if your app doesn’t print its address."
        error={save.error?.includes('address must') ? save.error : undefined}
      >
        <Input
          {...field}
          id={START_FIELDS.url}
          placeholder="http://localhost:3000"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
        />
      </Field>
      {save.error && !/isn't a folder|address must/.test(save.error) && (
        <InlineError>{save.error}</InlineError>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" loading={save.pending} disabled={!command.trim()}>
          Save and start
        </Button>
        <Button variant="ghost" disabled={save.pending} onClick={onDone}>
          Cancel
        </Button>
        {project.custom && (
          <Button variant="ghost" disabled={save.pending} onClick={() => void apply(null)}>
            Use detected
          </Button>
        )}
      </div>
    </form>
  )
}
