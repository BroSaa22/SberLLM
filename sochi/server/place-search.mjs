import { regions } from '../shared/catalog.mjs';
import { placeSchema, point } from '../shared/itinerary.mjs';
import { searchWeb } from './search.mjs';
import { verifyVenue } from './venue-source.mjs';

const filters = {
  lift: [['aerialway', 'gondola|cable_car|chair_lift']],
  view: [['tourism', 'viewpoint']],
  cafe: [['amenity', 'cafe|restaurant|fast_food']],
  hotel: [['tourism', 'hotel|guest_house|apartment|hostel']],
  spa: [['leisure', 'sauna|spa'], ['amenity', 'spa|public_bath'], ['shop', 'spa|massage']],
  sea: [['natural', 'beach'], ['leisure', 'marina'], ['promenade', 'yes']],
  culture: [['tourism', 'museum|gallery|aquarium'], ['amenity', 'theatre|cinema']],
  walk: [['leisure', 'park|garden'], ['tourism', 'attraction'], ['historic', 'memorial|monument']],
};
const radii = { esto: 5200, polyana: 3300, adler: 4100, sirius: 3100, sochi: 4700, dagomys: 3100 };
const searchTerms = { lift: 'канатная дорога', view: 'смотровая', cafe: 'ресторан', hotel: 'отель',
  spa: 'сауна', sea: 'пляж', culture: 'музей', walk: 'парк' };
const searchHeaders = { Accept: 'application/json', 'User-Agent': 'SOCHI.AI/1.0 (travel itinerary; OpenStreetMap search)' };
const normalize = (value) => value.toLowerCase().replaceAll('ё', 'е').replace(/[^\p{L}\d]+/gu, ' ').trim();
const safeUrl = (value) => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.href : undefined;
  } catch {
    return undefined;
  }
};
export const distance = (a, b) => 111.2 * Math.hypot(a.lat - b.lat,
  (a.lng - b.lng) * Math.cos((a.lat + b.lat) * Math.PI / 360));
const isKind = (tags, kind) => kind === 'activity' ? ['amenity', 'leisure', 'tourism', 'shop', 'sport', 'craft', 'office', 'club']
  .some((key) => tags[key]) : filters[kind].some(([key, values]) => values.split('|').includes(tags[key]));
const nameOf = (tags) => (tags['name:ru'] || tags.name || '').trim().slice(0, 200);

function pointOf(item) {
  const match = point.safeParse({ lat: item.lat ?? item.center?.lat, lng: item.lon ?? item.center?.lon });
  return match.success ? match.data : undefined;
}

function osmPlace(item, region, kinds) {
  const { tags = {}, type, id } = item;
  const name = nameOf(tags);
  if (!name || !['node', 'way', 'relation'].includes(type) || !Number.isSafeInteger(id)) return;
  const located = pointOf(item);
  if (!located) return;
  const placeKinds = kinds.filter((kind) => isKind(tags, kind));
  if (!placeKinds.length) return;
  const osm = 'https://www.openstreetmap.org/' + type + '/' + id;
  const website = safeUrl(tags.website ?? tags['contact:website']);
  const free = tags.fee === 'no' && !placeKinds.some((kind) => ['cafe', 'hotel', 'spa', 'lift'].includes(kind));
  const address = [tags['addr:street'] ?? tags['addr:place'], tags['addr:housenumber']].filter(Boolean).join(', ').slice(0, 180);
  return placeSchema.safeParse({
    id: 'osm-' + type + '-' + id, name, region, kinds: placeKinds, point: located, source: osm,
    website, address: address || undefined, hours: tags.opening_hours?.slice(0, 180),
    hoursSource: tags.opening_hours ? osm : undefined,
    booking: placeKinds.includes('hotel') ? website : undefined,
    breakfast: tags['breakfast:included'] === 'yes' ? 'included' : tags.breakfast === 'yes' ? 'offered' : undefined,
    seasonal: tags.seasonal === 'yes' || placeKinds.includes('lift'), aliases: (tags.alt_name ?? tags.old_name)?.split(';').map((name) => name.trim()).filter(Boolean).slice(0, 5),
    rate: free ? { amount: 0, unit: 'person', source: osm } : undefined,
  }).data;
}

function connectLift(place, item, stations, views) {
  const geometry = item.geometry?.map((row) => ({ lat: row.lat, lng: row.lon }));
  if (!geometry?.length) return place;
  const [first, last] = [geometry[0], geometry.at(-1)];
  const ends = [first, last].map((end) => stations.find((station) => distance(end, station.point) < .16));
  const [a, b] = ends;
  const heights = ends.map((end) => end?.elevation);
  const aUpper = heights.every(Number.isFinite) && heights[0] !== heights[1] ? heights[0] > heights[1] :
    /верхн|upper/u.test(a?.name.toLowerCase() ?? '') ? true : /верхн|upper/u.test(b?.name.toLowerCase() ?? '') ? false : undefined;
  if (aUpper === undefined) return place;
  const [top, bottom, basePoint] = aUpper ? [a, b, last] : [b, a, first];
  const view = top && views.find((v) => distance(top.point, v.point) <= .35);
  return { ...place, point: basePoint, upperStation: top?.name, viewpoint: view?.name,
    note: bottom?.name ? 'Посадка на станции «' + bottom.name + '».' : undefined };
}

function withWeb(place, references) {
  if (!place.website) return place;
  const host = new URL(place.website).hostname.replace(/^www\./u, '');
  const official = references.filter(({ url }) => {
    const domain = new URL(url).hostname.replace(/^www\./u, '');
    return domain === host || domain.endsWith('.' + host);
  });
  const result = { ...place };
  for (const { url, title, description } of official) {
    const passage = title + ' ' + description;
    const samePlace = normalize(passage).includes(normalize(place.name));
    const ordinary = samePlace && passage.match(/ежедневно\s*[:—–]?\s*(\d{1,2}:\d\d)\s*[-–—]\s*(\d{1,2}:\d\d)/iu);
    if (ordinary) {
      result.hours = ordinary[1] + '–' + ordinary[2];
      result.hoursSource = url;
    }
    if (place.kinds.includes('hotel')) {
      if (/бронирован|номер|тариф/iu.test(title)) result.booking = url;
      if (/завтрак включ[её]н|включ[её]н завтрак/iu.test(passage)) result.breakfast = 'offered';
      else if (/завтрак/iu.test(passage)) result.breakfast ??= 'offered';
      result.checkIn ??= passage.match(/заезд\s+с\s+(\d{1,2}:\d\d)/iu)?.[1];
      result.checkOut ??= passage.match(/выезд\s+до\s+(\d{1,2}:\d\d)/iu)?.[1];
      const nightly = samePlace && passage.match(/(\d[\d \u00a0\u202f]*)\s*(?:₽|руб\.?)(?:\s*\/\s*|\s+за\s+)(?:номер\s+в\s+ночь|ночь\s+за\s+номер)/iu);
      if (nightly) {
        const published = placeSchema.shape.rate.safeParse({ amount: Number(nightly[1].replace(/\s/gu, '')), unit: 'roomNight', source: url, orientation: true });
        if (published.success) result.rate = published.data;
      }
    }
    // A public tariff is an orientation. Its dates, visitor category and ticket type may vary.
    const liftPrice = place.kinds.includes('lift') && samePlace &&
      passage.match(/(?:взрослый\s+(?:прогулочный\s+)?билет|билет\s+на\s+подъ[её]мник)\s*[—–:]\s*(\d[\d \u00a0\u202f]*)\s*(?:₽|руб)/iu);
    if (liftPrice) {
      const match = placeSchema.shape.rate.safeParse({ amount: Number(liftPrice[1].replace(/\s/gu, '')), unit: 'person', source: url });
      if (match.success) result.rate = { ...match.data, orientation: true };
    }
  }
  return result;
}

export function createPlaceSearch({ endpoint = 'https://overpass.private.coffee/api/interpreter',
  fallbackEndpoint = 'https://photon.komoot.io/api/', fetcher = fetch, searchApiKey, readPage } = {}) {
  const cache = new Map();
  const geocoding = new Map();
  let geocoderQueue = Promise.resolve();
  async function geocode(region, kind, query) {
    const term = query || searchTerms[kind];
    const key = region + ':' + kind + ':' + term;
    let cached = geocoding.get(key);
    if (!cached || Date.now() - cached.at > 20 * 60000) {
      const promise = geocoderQueue.then(async () => {
        const [lat, lng] = regions[region].center;
        const latOffset = radii[region] / 111200;
        const lngOffset = latOffset / Math.cos(lat * Math.PI / 180);
        const url = new URL(fallbackEndpoint);
        url.search = new URLSearchParams({ q: term, limit: '12', lat, lon: lng,
          bbox: [lng - lngOffset, lat - latOffset, lng + lngOffset, lat + latOffset].join(',') });
        const response = await fetcher(url, { signal: AbortSignal.timeout(6000), headers: searchHeaders });
        if (!response.ok) throw new Error('Geocoding HTTP ' + response.status);
        const body = await response.json();
        if (!Array.isArray(body.features)) throw new Error('Incomplete geocoding response');
        return body.features.flatMap(({ geometry, properties: row }) => {
          const type = { N: 'node', W: 'way', R: 'relation' }[row?.osm_type];
          const [lon, lat] = geometry?.type === 'Point' ? geometry.coordinates : [];
          return type && typeof row.name === 'string' && pointOf({ lat, lon }) ? [{ type, id: row.osm_id, lat, lon,
            tags: { [row.osm_key]: row.osm_value, name: row.name, 'addr:street': row.street, 'addr:housenumber': row.housenumber } }] : [];
        });
      });
      // The public geocoder is used only as an occasional fallback and receives at most one active request.
      geocoderQueue = promise.catch(() => {});
      cached = { at: Date.now(), promise };
      if (geocoding.size >= 64) geocoding.delete(geocoding.keys().next().value);
      geocoding.set(key, cached);
    }
    try { return await cached.promise; } catch (error) {
      if (geocoding.get(key) === cached) geocoding.delete(key);
      throw error;
    }
  }
  return async ({ region, kinds, query, expectedName, officialUrl, start, end, guests, limit }) => {
    const [lat, lng] = regions[region].center;
    const restaurant = query === 'ресторан' && kinds.includes('cafe');
    const isRestaurant = (tags) => tags.amenity === 'restaurant' || /ресторан/iu.test(nameOf(tags));
    const tags = [...new Set(kinds.flatMap((kind) => (restaurant && kind === 'cafe' ? [['amenity', 'restaurant']] : filters[kind] ?? [])
      .map(([key, value]) => 'nwr["' + key + '"~"^(' + value + ')$"]["name"]')))];
    const around = '(around:' + radii[region] + ',' + lat + ',' + lng + ');';
    // The booking query is server-side. The evidence still needs to match dates and guests to enter the estimate.
    const computerClub = kinds.includes('activity') && !expectedName && /^компьютерный клуб$/iu.test(query ?? '');
    const webQuery = [regions[region].name, query || kinds.map((kind) => ({ lift: 'канатная дорога тарифы', hotel: 'отель завтрак официальный бронирование' })[kind] ?? kind).join(' '),
      computerClub && 'адрес тарифы', kinds.includes('hotel') && start, kinds.includes('hotel') && end,
      kinds.includes('hotel') && guests && guests + ' гостей'].filter(Boolean).join(' ');
    const key = [region, [...kinds].sort().join(','), restaurant ? query : ''].join(':');
    let cached = cache.get(key);
    if (tags.length && (!cached || Date.now() - cached.at > 15 * 60000)) {
      const geometry = kinds.includes('lift');
      const listing = tags.join(around) + around;
      const statement = '[out:json][timeout:12];(' + listing +
        (geometry ? 'nwr["aerialway"="station"]["name"]' + around + 'nwr["tourism"="viewpoint"]["name"]' + around : '') +
        ');out ' + (geometry ? 'geom' : 'center') + ' 400;';
      cached = { at: Date.now(), promise: Promise.resolve().then(async () => {
        const url = new URL(endpoint);
        url.searchParams.set('data', statement);
        const response = await fetcher(url, { signal: AbortSignal.timeout(10000), headers: searchHeaders });
        if (!response.ok) throw new Error('Search HTTP ' + response.status);
        const body = await response.json();
        if (!Array.isArray(body.elements) || body.remark) throw new Error('Incomplete search');
        return body.elements;
      }) };
      if (cache.size >= 64) cache.delete(cache.keys().next().value);
      cache.set(key, cached);
    }
    try {
      const lookup = kinds.includes('activity') && query
        ? fallbackEndpoint ? geocode(region, 'activity', query).then((items) => ({ items, incomplete: false })) : Promise.resolve({ items: [], incomplete: false })
        : (cached?.promise ?? Promise.resolve([])).then((items) => ({ items, incomplete: false })).catch(async (error) => {
        if (cache.get(key) === cached) cache.delete(key);
        if (!fallbackEndpoint) throw error;
        const fallback = await Promise.allSettled(kinds.map((kind) => geocode(region, kind)));
        const successful = fallback.filter(({ status }) => status === 'fulfilled');
        if (!successful.length) throw error;
        return { items: successful.flatMap(({ value }) => value), incomplete: successful.length !== kinds.length };
      });
      const needsSources = expectedName || computerClub || kinds.some((kind) => kind === 'lift' || kind === 'hotel');
      const [geodata, official] = await Promise.all([lookup.catch(() => null), searchApiKey && needsSources ?
        searchWeb(webQuery.slice(0, 360), { apiKey: searchApiKey, fetcher }).then(({ results }) => results.filter(({ url }) =>
          url.startsWith('https://'))) : []]);
      const sourceHints = kinds.includes('activity') && expectedName ? [officialUrl, ...official
        .filter(({ title }) => normalize(title).includes(normalize(expectedName))).map(({ url }) => url).slice(0, 2)] : [];
      const website = (await Promise.all(sourceHints.filter(Boolean).map((url) => verifyVenue({
        officialUrl: url, expectedName, region,
      }, readPage)))).find(Boolean);
      const clubListings = computerClub ? official.flatMap(({ url, title }) => {
        const page = new URL(url);
        const city = regions[region].name;
        const name = title.match(/^Компьютерный клуб (.+?)\s+Сочи\s+(?:улица|переулок|проспект|шоссе|микрорайон)/iu)?.[1];
        return city === 'Сочи' && name && page.hostname === 'langame.ru' &&
          /^\/\d+_computerniy_club_[a-z\d_]+_sochi$/u.test(page.pathname) ? [{ url, name }] : [];
      }).slice(0, 2) : [];
      const clubs = (await Promise.all(clubListings.map(({ url, name }) =>
        verifyVenue({ officialUrl: url, expectedName: name, region }, readPage)))).filter((place) => place?.address);
      if (!geodata && !website && !clubs.length) throw new Error('Search unavailable');
      const { incomplete } = geodata ?? { incomplete: false };
      let items = geodata?.items ?? [];
      if (restaurant && fallbackEndpoint && !items.some(({ tags }) => tags && isRestaurant(tags))) {
        items = [...items, ...await geocode(region, 'cafe', query).catch(() => [])];
      }
      const referenced = items.flatMap((item) => {
        const tags = item.tags ?? {};
        const location = pointOf(item) ?? (item.geometry?.length ? pointOf({ lat: item.geometry[0].lat, lon: item.geometry[0].lon }) : undefined);
        if (!location) return [];
        const categories = restaurant && !isRestaurant(tags) ? kinds.filter((kind) => kind !== 'cafe') : kinds;
        const record = osmPlace({ ...item, lat: location.lat, lon: location.lng }, region, categories);
        return [{ item, record, point: location, name: nameOf(tags), elevation: tags.ele ? Number(tags.ele) : undefined }];
      });
      const stations = referenced.filter(({ item, name }) => name && item.tags?.aerialway === 'station');
      const views = referenced.filter(({ item, name }) => name && item.tags?.tourism === 'viewpoint');
      const centre = { lat, lng };
      const candidates = [...clubs, ...(website ? [website] : []), ...referenced.flatMap(({ item, record }) => record ? [
        withWeb(record.kinds.includes('lift') ? connectLift(record, item, stations, views) : record, official),
      ] : [])];
      const match = query && normalize(query);
      const scores = (p) => (match && normalize(p.name).includes(match) ? 80 : 0) +
        (p.website ? 3 : 0) + (p.breakfast ? 5 : 0) + (p.upperStation ? 10 : 0) + (p.viewpoint ? 18 : 0) +
        (p.address ? 1 : 0) - (p.point ? distance(centre, p.point) : radii[region] / 1000);
      const seen = new Set();
      const places = candidates.sort((a, b) => scores(b) - scores(a)).filter(({ name, kinds }) => {
        const id = normalize(name) + ':' + kinds.join(',');
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });
      // Give each requested category its own results, including when a district has many cafés.
      const perKind = Math.max(2, Math.ceil(limit / kinds.length));
      const picked = [...new Map(kinds.flatMap((kind) => places.filter((place) => place.kinds.includes(kind))
        .slice(0, perKind)).map((place) => [place.id, place])).values()].slice(0, limit);
      return { status: incomplete ? 'partial' : picked.length ? 'ok' : 'empty', places: picked };
    } catch {
      if (cache.get(key) === cached) cache.delete(key);
      return { status: 'unavailable', places: [] };
    }
  };
}

