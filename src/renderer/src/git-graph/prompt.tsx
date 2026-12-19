import { type FormEvent, useState } from 'react'
import type { GraphPrompt } from '../../../shared/git-graph'
import { isBranchName } from '../../../shared/source-control'
import { gui } from '../lib/api'
import { Dialog } from '../lib/dialog'
import { Input, Textarea } from '../lib/field'
import { Button, Switch } from '../lib/ui'

const TITLES: Record<GraphPrompt['kind'], string> = {
  branch: 'Create Branch',
  tag: 'Add Tag',
  rename: 'Rename Branch',
}

/**
 * What a menu choice needs a name for, asked in the page: a new branch or tag at a commit, or
 * a branch's new name. Main checks the name again with git before it does anything.
 */
export function PromptDialog({ prompt, onClose }: { prompt: GraphPrompt; onClose: () => void }) {
  const [name, setName] = useState(prompt.kind === 'rename' ? prompt.name : '')
  const [checkout, setCheckout] = useState(true)
  const [message, setMessage] = useState('')
  const trimmed = name.trim()
  const valid = isBranchName(trimmed) && !(prompt.kind === 'rename' && trimmed === prompt.name)
  const submit = (event?: FormEvent) => {
    event?.preventDefault()
    if (!valid) return
    if (prompt.kind === 'branch') gui.graphBranch(prompt.hash, trimmed, checkout)
    else if (prompt.kind === 'tag') gui.graphTag(prompt.hash, trimmed, message.trim() || null)
    else gui.graphRename(prompt.ref, trimmed)
    onClose()
  }
  const where =
    prompt.kind === 'rename'
      ? `The branch ${prompt.name} gets a new name.`
      : `At commit ${prompt.hash.slice(0, 7)}.`
  return (
    <Dialog
      open
      onClose={onClose}
      heading={TITLES[prompt.kind]}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!valid} onClick={() => submit()}>
            {TITLES[prompt.kind]}
          </Button>
        </>
      }
    >
      <form className="flex flex-col gap-3" onSubmit={submit}>
        <p className="text-small text-muted">{where}</p>
        <label htmlFor="graph-name" className="flex flex-col gap-1 text-small font-medium">
          Name
          <Input
            id="graph-name"
            autoFocus
            mono
            value={name}
            spellCheck={false}
            aria-invalid={trimmed.length > 0 && !isBranchName(trimmed)}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {trimmed.length > 0 && !isBranchName(trimmed) && (
          <p className="text-small text-danger">
            A name can’t have spaces, “..”, or any of ~ ^ : ? * [ \ in it, or start with “-”.
          </p>
        )}
        {prompt.kind === 'branch' && (
          <label htmlFor="graph-checkout" className="flex items-center gap-2 text-small">
            <Switch
              id="graph-checkout"
              checked={checkout}
              label="Check out the new branch"
              onCheckedChange={setCheckout}
            />
            Check out the new branch
          </label>
        )}
        {prompt.kind === 'tag' && (
          <label htmlFor="graph-message" className="flex flex-col gap-1 text-small font-medium">
            Message
            <Textarea
              id="graph-message"
              value={message}
              rows={3}
              placeholder="Leave it empty for a lightweight tag"
              onChange={(event) => setMessage(event.target.value)}
            />
          </label>
        )}
        {/* Return in the name field submits. */}
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}
