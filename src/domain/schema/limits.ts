/**
 * Size limits of the data file. The schema refuses a file that breaks one, so commands check them
 * before storing anything. Raising one needs a schema version: older apps would refuse the file.
 */
export const LIMITS = {
  /** Names of collections, fields and views. */
  name: 200,
  description: 2000,
  optionName: 100,
  icon: 40,
  locale: 100,
  /** A formula as stored (with field ids). */
  expression: 5000,
  /** One text value. */
  text: 100_000,
  /** A location's place name and address. */
  locationLine: 500,
  /** A location's city, region and country. */
  locationPart: 200,
  /** Text in a filter condition. */
  filterText: 10_000,
  /** "The past N weeks" in a filter. */
  rollingAmount: 10_000,
  /** The key of a collapsed group (longer ones are hashed, see `collapsedKey`). */
  groupKey: 200,
} as const;

/** "Books" + " copy", shortening the name when the result would be too long. */
export function withSuffix(name: string, suffix: string): string {
  return `${name.slice(0, LIMITS.name - suffix.length).trimEnd()}${suffix}`;
}
