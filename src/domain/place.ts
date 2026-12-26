/**
 * Places shared into Ostraca through an add link: `#/add?url=…&city=…&region=…&country=…`.
 * `url` is a full Google Maps link, which has the name and address as one text (`place` can give
 * that text instead), and `collection` can name where it goes. Anyone can write such a link, so what it holds only ever fills in a draft.
 */
import { LOCATION_PARTS } from './fields/types/other';
import type { DocModel } from './model';
import { LIMITS } from './schema/limits';
import type { Collection, Field, FieldOf, Id, LocationPart, LocationValue } from './schema/types';
import { collectionFields } from './views/repair';

/** The name splits off differently by country, so a wrong guess is expected now and then. */
function splitName(text: string): [name: string, address: string] {
  // Japan: "〒164-0001 東京都中野区中野５丁目３６−３ Name": the name follows the block number.
  const japan = /^〒\s*[\d-]+\s+(.*?[\d０-９]+(?![\d０-９]|\s*chome)\S*)\s+(.+)$/iu.exec(text);
  if (japan) return [japan[2] ?? '', japan[1] ?? ''];
  // Taiwan: "811高雄市楠梓區惠民路327號Name".
  const taiwan = /^(\d{3,6}\D.*?\d[號号])\s*(.+)$/u.exec(text);
  if (taiwan) return [taiwan[2] ?? '', taiwan[1] ?? ''];
  // Elsewhere: "Name, Street, City". Some places (Dubai) use dashes instead of commas.
  const separator = /[,،]\s*/u.exec(text) ?? / - /.exec(text);
  if (!separator) return [text, ''];
  return [text.slice(0, separator.index), text.slice(separator.index + separator[0].length)];
}

/** The part of an address before its city: "4523 California Ave SW, Seattle, WA 98116". */
function street(address: string, city: string | undefined): string {
  if (!city) return address;
  const parts = address.split(/,\s*/);
  const isCity = (part: string) =>
    part.replace(/\d+/g, '').trim().toLowerCase() === city.toLowerCase();
  const at = parts.findIndex(isCity);
  return at < 0 ? address : parts.slice(0, at).join(', ');
}

/** City, state and country of a US or Canadian address, which are always written the same way. */
function northAmerica(address: string): LocationValue {
  const match = /([^,]+), ([A-Z]{2}) (?:(\d{5})|[A-Z]\d[A-Z] \d[A-Z]\d)(?!\w)/.exec(address);
  if (!match?.[1] || !match[2]) return {};
  return {
    city: match[1].trim(),
    region: match[2],
    country: match[3] ? 'United States' : 'Canada',
  };
}

function countryName(country: string): string {
  if (!/^[A-Z]{2}$/.test(country)) return country;
  return new Intl.DisplayNames('en', { type: 'region' }).of(country) ?? country;
}

/** The name and address in a full Google Maps link (short ones say nothing until followed). */
function mapsText(link: string): string {
  if (!URL.canParse(link)) return '';
  const url = new URL(link);
  const name = /\/place\/([^/]+)/.exec(url.pathname)?.[1] ?? '';
  try {
    return url.searchParams.get('q') ?? decodeURIComponent(name.replaceAll('+', ' '));
  } catch {
    return ''; // broken escapes
  }
}

/** Reads the query of an add link. Parts it doesn't have are left out. */
export function placeFromLink(query: string): LocationValue {
  const params = new URLSearchParams(query);
  const tidy = (value: string, max: number) => value.replace(/\s+/g, ' ').trim().slice(0, max);
  const read = (key: string) => tidy(params.get(key) ?? '', LIMITS.locationPart);
  const text = tidy(
    params.get('place') ?? mapsText(params.get('url') ?? ''),
    2 * LIMITS.locationLine,
  );

  const place: LocationValue = {};
  // A dropped pin has no name, only coordinates.
  const pin = /^(-?\d+\.\d+),\s*(-?\d+\.\d+)$/.exec(text);
  if (pin && Math.abs(Number(pin[1])) <= 90 && Math.abs(Number(pin[2])) <= 180) {
    place.lat = Number(pin[1]);
    place.lng = Number(pin[2]);
  }
  const [name, address] = pin ? ['', ''] : splitName(text);
  const found = northAmerica(address);
  const city = read('city') || found.city;
  const region = read('region') || found.region;
  const country = read('country') || found.country;
  const line = (value: string) => value.trim().slice(0, LIMITS.locationLine);
  if (line(name)) place.name = line(name);
  if (line(street(address, city))) place.address = line(street(address, city));
  if (city) place.city = city;
  if (region) place.region = region;
  if (country) place.country = countryName(country);
  return place;
}

/** The name of the collection an add link asks for, or '' if it leaves that open. */
export function collectionFromLink(query: string): string {
  return (new URLSearchParams(query).get('collection') ?? '').trim().slice(0, LIMITS.name);
}

/** A collection a place can be added to, and the fields it fills. */
export interface PlaceTarget {
  collection: Collection;
  date: FieldOf<'date'> | FieldOf<'dateRange'> | undefined;
  location: FieldOf<'location'> | undefined;
  /** Without a location field: text fields named after parts of one. */
  texts: { part: LocationPart; field: FieldOf<'text'> }[];
}

const TEXT_FIELD_PARTS: ReadonlyMap<string, LocationPart> = new Map([
  ['address', 'address'],
  ['city', 'city'],
  ['state', 'region'],
  ['region', 'region'],
  ['country', 'country'],
]);

function textParts(fields: readonly Field[], primaryId: Id): PlaceTarget['texts'] {
  const texts: PlaceTarget['texts'] = [];
  for (const field of fields) {
    if (field.type !== 'text' || field.id === primaryId) continue;
    const part = TEXT_FIELD_PARTS.get(field.name.trim().toLowerCase());
    if (part && !texts.some((t) => t.part === part)) texts.push({ part, field });
  }
  return texts;
}

/** Every collection whose title can be typed, in their order. */
export function placeTargets(doc: DocModel): PlaceTarget[] {
  return Object.values(doc.collections)
    .filter((c) => doc.fields[c.primaryFieldId]?.type === 'text')
    .sort((a, b) => a.order - b.order)
    .map((collection): PlaceTarget => {
      const fields = collectionFields(doc.fields, collection.id);
      const location = fields.find((f) => f.type === 'location');
      return {
        collection,
        date: fields.find((f) => f.type === 'date' || f.type === 'dateRange'),
        location,
        texts: location ? [] : textParts(fields, collection.primaryFieldId),
      };
    });
}

const hasPlace = (t: PlaceTarget) => t.location !== undefined || t.texts.length > 0;

/** The collection with a name, however it is capitalized. */
export function namedTarget(
  targets: readonly PlaceTarget[],
  name: string,
): PlaceTarget | undefined {
  const wanted = name.toLowerCase();
  return wanted
    ? targets.find((t) => t.collection.name.trim().toLowerCase() === wanted)
    : undefined;
}

/** The collections worth offering: those that record a place (or all, if none do), and `named`. */
export function offeredTargets(
  targets: readonly PlaceTarget[],
  named: PlaceTarget | undefined,
): readonly PlaceTarget[] {
  return targets.some(hasPlace) ? targets.filter((t) => hasPlace(t) || t === named) : targets;
}

/** The collection last added to, or else the first that records both when and where. */
export function preferredTarget(
  targets: readonly PlaceTarget[],
  lastId: string | null,
): PlaceTarget | undefined {
  return (
    targets.find((t) => t.collection.id === lastId) ??
    targets.find((t) => t.date && hasPlace(t)) ??
    targets[0]
  );
}

/** The parts of a place that a location field shows, and its coordinates. */
function placeFor(field: FieldOf<'location'>, place: LocationValue): LocationValue {
  const shown = LOCATION_PARTS.filter((p) => field.config.parts.includes(p) && place[p]);
  return {
    ...Object.fromEntries(shown.map((p) => [p, place[p]])),
    ...(place.lat !== undefined ? { lat: place.lat, lng: place.lng } : {}),
  };
}

/** The parts of a place a target records, in the order to show them. */
export function targetParts(target: PlaceTarget): readonly LocationPart[] {
  return target.location?.config.parts ?? target.texts.map((t) => t.part);
}

/** Field values that record a place in a target. */
export function placeValues(target: PlaceTarget, place: LocationValue): Record<Id, unknown> {
  if (target.location) return { [target.location.id]: placeFor(target.location, place) };
  return Object.fromEntries(target.texts.map(({ part, field }) => [field.id, place[part]]));
}
