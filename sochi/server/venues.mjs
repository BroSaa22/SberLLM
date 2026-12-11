import { openSync, closeSync, readFileSync, readSync } from 'node:fs';
import { z } from 'zod';
import { placeSchema } from '../shared/itinerary.mjs';
import { templates } from '../shared/templates.mjs';

const catalogSchema = z.array(placeSchema.extend({
  catalog: z.literal(true), photo: placeSchema.shape.photo.unwrap(),
  note: placeSchema.shape.note.unwrap(), rate: placeSchema.shape.rate.unwrap(),
})).min(1);

export const venues = catalogSchema.parse(JSON.parse(readFileSync(new URL('../data/venues.json', import.meta.url), 'utf8')));
export const venuesById = new Map(venues.map((place) => [place.id, place]));
if (venuesById.size !== venues.length) throw new Error('В каталоге повторяются ID мест.');

for (const path of new Set([...venues.map(({ photo }) => photo), ...templates.map(({ photo }) => photo)])) {
  const descriptor = openSync(new URL('../public' + path, import.meta.url), 'r');
  try {
    const header = Buffer.alloc(3);
    if (readSync(descriptor, header, 0, header.length, 0) !== 3 || !header.equals(Buffer.from([0xff, 0xd8, 0xff]))) {
      throw new Error('Ожидалась фотография JPEG: ' + path);
    }
  } finally {
    closeSync(descriptor);
  }
}

for (const template of templates) {
  for (const { stops } of template.days) for (const [id, kind] of stops) {
    const place = venuesById.get(id);
    if (place?.region !== template.region || !place.kinds.includes(kind)) {
      throw new Error('Некорректная остановка ' + id + ' в шаблоне ' + template.id);
    }
  }
}

export const venueKey = (value) => value.toLocaleLowerCase('ru').replaceAll('ё', 'е')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const byRegion = Map.groupBy(venues, ({ region }) => region);
const searchKeys = new Map(venues.map((place) => [place.id, [place.id, place.name, ...place.aliases ?? []].map(venueKey)]));

export async function findCatalogPlaces({ region, kinds, query, expectedName, limit }) {
  const term = venueKey(expectedName ?? query ?? '');
  const places = (byRegion.get(region) ?? []).filter((place) => place.kinds.some((kind) => kinds.includes(kind)))
    .filter((place) => !expectedName && !kinds.includes('activity') || !term ||
      searchKeys.get(place.id).some((value) => (' ' + value + ' ').includes(' ' + term + ' ')));
  const representatives = kinds.map((kind) => places.find((place) => place.kinds.includes(kind))).filter(Boolean);
  const result = [...new Set([...representatives, ...places])].slice(0, limit);
  return { status: result.length ? 'ok' : 'empty', places: result };
}

export function searchVenueCards({ region, query, kind, limit }) {
  const term = venueKey(query ?? '');
  const places = region ? byRegion.get(region) ?? [] : venues;
  return places.filter((place) => !kind || place.kinds.includes(kind))
    .filter((place) => !term || searchKeys.get(place.id).some((key) => key.includes(term)))
    .slice(0, limit)
    .map(({ id, name, region, note, rate, source }) => ({ id, name, region, note, estimate: rate.amount, unit: rate.unit, source }));
}
