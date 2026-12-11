import { placeSchema } from '../shared/itinerary.mjs';
import { pageText, readVenuePage } from './venue-source.mjs';
import { searchWeb } from './search.mjs';

const rubles = '(\\d{1,3}(?:[ \\u00a0\\u202f]\\d{3})+|\\d{1,6})';
const average = new RegExp('средний чек\\s*:?\\s*' + rubles + '(?:\\s*[-–—]\\s*' + rubles + ')?', 'iu');
const sources = {
  'osm-node-4271229091': {
    url: 'https://subtropras.ru/botanicheskij-sad-derevo-druzhby/',
    price: new RegExp('без экскурсионного обслуживания\\s*:\\s*взрослые\\s*' + rubles + '\\s*(?:₽|руб)', 'iu'),
    basis: 'adult',
  },
  'osm-way-1517944034': {
    url: 'https://npsochi.ru/mesta/turisticheskie-obekty-natparka/park-dendrariy/',
    price: new RegExp(rubles + '\\s*(?:₽|руб\\.?)\\s*за\\s*1\\s*человека', 'iu'),
    basis: 'adult',
  },
  'osm-node-813760643': {
    url: 'https://www.restoclub.ru/sochi/place/paluba-1/menu',
    price: average,
    basis: 'average',
    query: 'Палуба Сочи Курортный средний чек',
  },
};

const hourly = new RegExp('стоимость аренды\\s*от\\s*' + rubles + '\\s*(?:₽|руб\\.?)?\\s*/\\s*час', 'iu');
const normalize = (text) => text.toLowerCase().replaceAll('ё', 'е').replace(/[^\p{L}\d]+/gu, ' ').trim();

async function findRestaurantPrice(place, options) {
  const address = normalize(place.address ?? '').replace(/(?<!\p{L})(?:ул|улица|проспект|просп|переулок|пер|дом|д)(?!\p{L})/gu, ' ').replace(/\s+/gu, ' ').trim();
  if (!/\p{L}.*\d/u.test(address)) return;
  const name = normalize(place.name).replace(/(?<!\p{L})(?:ресторан|кафе)(?!\p{L})/gu, '').trim();
  if (name.length < 3) return;
  const { results } = await options.search([place.name, place.address, 'Сочи средний чек'].join(' '), options);
  for (const { url, title, description } of results) {
    const listing = new URL(url);
    const menu = listing.hostname === 'www.restoclub.ru' && /^\/sochi\/place\/[\w-]+(?:\/menu)?$/u.test(listing.pathname) ||
      listing.hostname === 'www.afisha.ru' && /^\/sochi\/restaurant\/[\w-]+\/$/u.test(listing.pathname);
    if (!menu || !(' ' + normalize(title) + ' ').includes(' ' + name + ' ') ||
        !(' ' + normalize(description) + ' ').includes(' ' + address + ' ')) continue;
    const amount = description.match(average);
    if (amount) return { url, basis: 'average', match: amount };
  }
}

export async function addVisitPrice(place, { refresh = false, readPage = readVenuePage, search = searchWeb, apiKey, fetcher } = {}) {
  if (!place || place.rate || place.publishedRange && (!refresh || !place.publishedRange.basis)) return place;
  const listing = new URL(place.source);
  let source = sources[place.id] ?? (listing.hostname === 'langame.ru' && place.kinds.includes('activity') ?
    { url: place.source, price: hourly, basis: 'hourlyFrom' } : undefined);
  if (!source && apiKey && place.kinds.includes('cafe')) source = await findRestaurantPrice(place, { search, apiKey, fetcher });
  if (!source) return place;
  let match = source.match;
  if (!match) {
    const body = await readPage(new URL(source.url)).then(pageText).catch(() => '');
    match = body.match(source.price);
  }
  if (!match && source.query && apiKey) {
    const url = new URL(source.url);
    const venuePath = url.pathname.replace(/\/menu$/u, '');
    const { results } = await search('site:' + url.hostname.replace(/^www\./u, '') + venuePath + ' ' + source.query,
      { apiKey, fetcher });
    for (const result of results) {
      if (result.url !== source.url && result.url !== url.origin + venuePath) continue;
      match = result.description.match(source.price);
      if (!match) continue;
      source = { ...source, url: result.url };
      break;
    }
  }
  if (!match) return place;
  const from = Number(match[1].replace(/\s/gu, ''));
  const to = match[2] ? Number(match[2].replace(/\s/gu, '')) : from;
  if (place.publishedRange?.from === from && place.publishedRange?.to === to && place.publishedRange.source === source.url) return place;
  const result = placeSchema.shape.publishedRange.safeParse({ from, to, source: source.url, basis: source.basis });
  return result.success ? { ...place, publishedRange: result.data } : place;
}
