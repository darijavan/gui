import { expect, test } from 'bun:test'
import { ROW_HEIGHT } from '../src/renderer/src/git-graph/graph-cell'
import { rowAt, rowTop, tableHeight } from '../src/renderer/src/git-graph/rows'

const H = ROW_HEIGHT
// The details open under row 2, 100px tall.
const gap = { at: 2, height: 100 }

test('with nothing open, rows sit one after another', () => {
  expect(rowTop(3, null)).toBe(3 * H)
  expect(rowAt(3 * H + 1, null)).toBe(3)
  expect(tableHeight(10, null)).toBe(10 * H)
})

test('the rows under the open commit move down by the details’ height', () => {
  expect(rowTop(2, gap)).toBe(2 * H)
  expect(rowTop(3, gap)).toBe(3 * H + 100)
  expect(tableHeight(10, gap)).toBe(10 * H + 100)
})

test('a point finds its row, and a point in the details finds the open commit', () => {
  expect(rowAt(2 * H + 1, gap)).toBe(2)
  expect(rowAt(3 * H + 50, gap)).toBe(2)
  expect(rowAt(3 * H + 100, gap)).toBe(3)
  expect(rowAt(5 * H + 100 + 1, gap)).toBe(5)
})
