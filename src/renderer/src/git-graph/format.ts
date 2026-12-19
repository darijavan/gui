const DATE = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

/** A commit's date as the graph lists it: "Dec 19, 2026, 4:03 PM", in the user's own format. */
export const formatDate = (ms: number) => (ms > 0 ? DATE.format(ms) : '')
