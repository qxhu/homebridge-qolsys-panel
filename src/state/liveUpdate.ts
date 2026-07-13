import type { RawTable } from './rawDb.js'

// Every panel push on the iq2meid topic so far observed is a "dbChanged" event mirroring
// Android's ContentProvider CRUD API verbatim (unsurprising - the panel is an Android device):
// insert(uri, contentValues), update(uri, contentValues, selection, selectionArgs), and by
// analogy delete(uri, selection, selectionArgs). contentValues on an update is a partial patch
// (only the changed columns), not the full row.
export interface DbChangedEvent {
  eventName: 'dbChanged'
  dbOperation: 'insert' | 'update' | 'delete'
  uri: string
  contentValues?: Record<string, string>
  selection?: string
  selectionArgs?: string
}

export function isDbChangedEvent(event: Record<string, any>): event is DbChangedEvent {
  return event.eventName === 'dbChanged' && typeof event.uri === 'string'
}

// selectionArgs arrives as a bracket-wrapped literal, e.g. "[28]" or "[aa:bb:cc:dd:ee:ff]" - not
// valid JSON (unquoted, can contain colons), so split it by hand rather than JSON.parse it.
function parseSelectionArgs(selectionArgs: string): string[] {
  const inner = selectionArgs.trim().replace(/^\[/, '').replace(/\]$/, '')
  if (inner === '') return []
  return inner.split(',').map(s => s.trim())
}

// Builds a {column: value} matcher from a "col1=? AND col2=?" selection string paired
// positionally with parseSelectionArgs's output. Only single-predicate selections have been
// observed in practice, but AND-chains are handled since that's standard ContentProvider usage.
function parseSelection(selection: string, selectionArgs: string): Record<string, string> {
  const columns = selection.split(/\s+AND\s+/i).map(clause => clause.split('=')[0].trim())
  const values = parseSelectionArgs(selectionArgs)
  const matcher: Record<string, string> = {}
  columns.forEach((col, i) => {
    if (values[i] !== undefined) matcher[col] = values[i]
  })
  return matcher
}

function tableNameFromUri(uri: string): string {
  return uri.slice(uri.lastIndexOf('/') + 1)
}

// Holds the panel's raw tables (seeded from syncdatabase's fulldbdata) and keeps them current by
// applying dbChanged patches as they arrive - the same raw shape parseFullDbData() consumes, so
// the domain model can be re-derived from live state the same way it is from the initial sync.
//
// The panel starts pushing iq2meid events as soon as we subscribe, which is before syncdatabase's
// response arrives (they're sequential commands over the same session). Any dbChanged events that
// arrive in that window would otherwise be silently dropped (no table to patch yet) - so they're
// buffered here and replayed once loadFullDbData() establishes the baseline.
export class PanelDatabase {
  private readonly tables = new Map<string, Array<Record<string, string>>>()
  private ready = false
  private readonly pendingEvents: DbChangedEvent[] = []

  isReady(): boolean {
    return this.ready
  }

  loadFullDbData(fullDbData: unknown): void {
    if (!Array.isArray(fullDbData)) return
    for (const table of fullDbData as RawTable[]) {
      this.tables.set(tableNameFromUri(table.uri), [...table.resultSet])
    }
    this.ready = true

    const buffered = this.pendingEvents.splice(0, this.pendingEvents.length)
    for (const event of buffered) this.applyDbChanged(event)
  }

  applyDbChanged(event: DbChangedEvent): void {
    if (!this.ready) {
      this.pendingEvents.push(event)
      return
    }

    const tableName = tableNameFromUri(event.uri)
    const rows = this.tables.get(tableName)
    if (!rows) return

    if (event.dbOperation === 'insert') {
      if (event.contentValues) rows.push(event.contentValues)
      return
    }

    const matcher = event.selection && event.selectionArgs
      ? parseSelection(event.selection, event.selectionArgs)
      : null

    const matches = (row: Record<string, string>) =>
      matcher ? Object.entries(matcher).every(([col, val]) => row[col] === val) : false

    if (event.dbOperation === 'update') {
      for (const row of rows) {
        if (matches(row) && event.contentValues) Object.assign(row, event.contentValues)
      }
      return
    }

    if (event.dbOperation === 'delete') {
      this.tables.set(tableName, rows.filter(row => !matches(row)))
    }
  }

  // Reconstructs the fulldbdata array shape so parseFullDbData() can be reused against live state.
  toFullDbData(): RawTable[] {
    return [...this.tables.entries()].map(([name, resultSet]) => ({
      uri: `content://live/${name}`,
      resultSet,
    }))
  }
}
