import { cn } from '../lib/cn'

/** A diff as git prints it from its first hunk: what source control and the Git Graph draw. */
export interface DiffContent {
  text: string
  binary: boolean
  truncated: boolean
}

/** A file's diff, its lines tinted by what they do; a line for none, or for a binary file. */
export function DiffText({ diff, className }: { diff: DiffContent | null; className?: string }) {
  const note = !diff
    ? 'No diff to show.'
    : diff.binary
      ? 'Binary file.'
      : !diff.text
        ? 'No changes in its text.'
        : null
  if (!diff || note)
    return <p className={cn('px-4 py-1 text-small text-muted', className)}>{note}</p>
  return (
    <div
      className={cn('overflow-x-auto rounded-md border-hairline border-line bg-surface', className)}
    >
      <pre className="min-w-fit py-1 font-mono text-caption leading-4">
        {diff.text.split('\n').map((line, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a diff's lines are fixed for this render.
          <div key={i} className={cn('px-2 whitespace-pre', lineTone(line))}>
            {line || ' '}
          </div>
        ))}
      </pre>
      {diff.truncated && (
        <p className="border-t-hairline border-line px-2 py-1 text-caption text-muted">
          The diff is too long to show in full.
        </p>
      )}
    </div>
  )
}

function lineTone(line: string): string {
  if (line.startsWith('@@')) return 'text-accent-text bg-accent-soft'
  if (line.startsWith('+')) return 'bg-success-soft text-fg'
  if (line.startsWith('-')) return 'bg-danger-soft text-fg'
  if (line.startsWith('\\')) return 'text-subtle'
  return 'text-muted'
}
