// A quote inside an OData string literal is escaped by doubling it.
export function escapeODataValue(value: string): string {
  return value.replace(/'/g, "''");
}
