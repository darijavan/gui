import { expect, test } from 'bun:test'
import { mkdtemp, readdir, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { historyReferences, settleHistory } from '../src/main/history-record'
import { pageAddress, sweepFolder } from '../src/main/turn-shots'
import { MAX_TURN_SHOTS_BYTES } from '../src/shared/bounded'
import { comparisonShotIds, settleComparison, turnShotUrl } from '../src/shared/turn-shots'

const PROJECT = 'a'.repeat(32)
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const shot = (n: number) => turnShotUrl(PROJECT, id(n))

test('a saved comparison keeps only views with both pictures at Gui’s own addresses', () => {
  expect(
    settleComparison({
      element: {
        before: shot(1),
        after: shot(2),
        fill: 'rgb(1 2 3)',
        size: { width: 4, height: 5 },
      },
      page: { before: shot(3), after: shot(4), width: 1440, height: 900 },
    }),
  ).toEqual({
    element: {
      before: shot(1),
      after: shot(2),
      size: { width: 4, height: 5 },
      frame: null,
      fill: 'rgb(1 2 3)',
    },
    page: { before: shot(3), after: shot(4), width: 1440, height: 900 },
  })
  // Only an "after", a data URL, someone else's address, or a page without its size: gone.
  expect(settleComparison({ element: { before: null, after: shot(2) } })).toBeUndefined()
  expect(
    settleComparison({ element: { before: 'data:image/jpeg;base64,AAAA', after: shot(2) } }),
  ).toBeUndefined()
  expect(
    settleComparison({
      page: { before: 'https://example.com/a.jpg', after: shot(2), width: 1, height: 1 },
    }),
  ).toBeUndefined()
  expect(settleComparison({ page: { before: shot(1), after: shot(2) } })).toBeUndefined()
  // A fill that isn't the color Gui writes doesn't reach the page's style.
  expect(
    settleComparison({ element: { before: shot(1), after: shot(2), fill: 'url(x)' } })?.element
      ?.fill,
  ).toBeNull()
})

test('history keeps a turn’s comparison, drops the old in-memory one, and counts its pictures', () => {
  const turn = (n: number, extra: Record<string, unknown>) => ({
    id: `turn-${n}`,
    index: n,
    prompt: 'Make it blue',
    context: [],
    items: [],
    status: 'done',
    error: null,
    startedAt: 1,
    endedAt: 2,
    changes: [],
    reverted: false,
    ...extra,
  })
  const saved = {
    version: 1,
    agentId: 'claude',
    sessionId: null,
    turns: [
      turn(0, { comparison: { page: { before: shot(1), after: shot(2), width: 8, height: 6 } } }),
      turn(1, { preview: { before: 'data:image/jpeg;base64,AAAA', after: null } }),
    ],
    checkpoints: {},
    redo: null,
  }
  const settled = settleHistory(saved)
  expect(settled.turns[0]?.comparison?.page?.after).toBe(shot(2))
  expect(settled.turns[1]?.comparison).toBeUndefined()
  expect('preview' in (settled.turns[1] ?? {})).toBe(false)
  expect(historyReferences(saved).shots.sort()).toEqual([id(1), id(2)])
  expect(comparisonShotIds(settled.turns[0]?.comparison)).toEqual([id(1), id(2)])
})

test('the sweep removes pictures no chat refers to, unless they’re new, then the oldest past the cap', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'gui-turn-shots-'))
  const now = Date.now()
  const hoursAgo = (hours: number) => new Date(now - hours * 60 * 60 * 1000)
  const write = async (n: number, bytes: number, at: Date) => {
    const file = join(folder, `${id(n)}.jpg`)
    await writeFile(file, Buffer.alloc(bytes))
    await utimes(file, at, at)
  }
  await write(1, 10, hoursAgo(5)) // referenced
  await write(2, 10, hoursAgo(5)) // unreferenced, old: goes
  await write(3, 10, hoursAgo(0)) // unreferenced, new: stays
  await writeFile(join(folder, 'notes.txt'), 'not a picture')
  await sweepFolder(folder, new Set([id(1)]), now)
  expect((await readdir(folder)).sort()).toEqual([`${id(1)}.jpg`, `${id(3)}.jpg`, 'notes.txt'])

  // Unknown references (an unreadable chat) keep every picture, but the cap still holds.
  await write(4, MAX_TURN_SHOTS_BYTES, hoursAgo(1))
  await sweepFolder(folder, null, now)
  // The oldest go first until it's under the cap: the big one is newer than 1, older than 3.
  expect((await readdir(folder)).sort()).toEqual([`${id(3)}.jpg`, 'notes.txt'])
})

test('a page is the same page whatever its query or fragment says', () => {
  expect(pageAddress('http://localhost:5173/about?tab=2#team')).toBe('http://localhost:5173/about')
  expect(pageAddress('not a url')).toBe('')
})
