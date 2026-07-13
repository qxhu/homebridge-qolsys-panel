// fulldbdata (the syncdatabase command's response) is a raw dump of the panel's Android SQLite
// content providers - one entry per table, each carrying its own content:// URI. Table order/
// count isn't documented as stable across firmware versions, so callers should match by URI
// suffix rather than array index.
export interface RawTable {
  uri: string
  resultSet: Array<Record<string, string>>
}

export function findTable(fullDbData: unknown, tableName: string): Array<Record<string, string>> {
  if (!Array.isArray(fullDbData)) return []
  const table = (fullDbData as RawTable[]).find(t => t.uri?.endsWith(`/${tableName}`))
  return table?.resultSet ?? []
}
