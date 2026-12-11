import { regions } from '../shared/catalog.mjs';
import { dayDate } from '../shared/itinerary.mjs';

export const TEST_DATE = '2026-12-11';
const labels = {
  lift: 'Тестовый подъёмник', view: 'Тестовая панорама', cafe: 'Тестовое кафе', hotel: 'Тестовый отель',
  spa: 'Тестовая баня', sea: 'Тестовая набережная', culture: 'Тестовый музей', walk: 'Тестовый парк',
};
export function fixtureSearch({ fail = () => false, quoteHotels = false } = {}) {
  return async ({ region, kinds, start, end, guests, limit }) => ({
    status: fail({ region, kinds }) ? 'unavailable' : 'ok',
    places: fail({ region, kinds }) ? [] : kinds.flatMap((kind) => Array.from({ length: kind === 'hotel' ? 4 : kind === 'cafe' ? 14 : 4 }, (_, i) => {
      const [lat, lng] = regions[region].center;
      const source = 'https://example.test/' + region + '/' + kind + '/' + (i + 1);
      const hotelRate = quoteHotels && start && end && guests && { amount: 9000 + i * 450, unit: 'roomNight',
        source, dates: [start, end], guests, rooms: 1, available: true, includedBreakfast: i === 1 };
      return {
        id: region + '-' + kind + '-' + (i + 1), name: labels[kind] + ' ' + regions[region].name + ' ' + (i + 1),
        region, kinds: [kind], point: { lat: lat + i * .00045, lng: lng - i * .00032 }, source, website: source,
        ...(kind === 'lift' && { upperStation: 'Верхняя станция', viewpoint: 'Верхняя панорама', rate: { amount: 1800, unit: 'person', source } }),
        ...(kind === 'hotel' && { breakfast: i === 1 ? 'included' : 'offered', booking: source, rate: hotelRate || undefined }),
        ...(kind === 'cafe' && { rate: { amount: 500 + i * 60, unit: 'person', source } }),
        ...(['sea', 'walk', 'culture', 'view'].includes(kind) && { rate: { amount: 0, unit: 'person', source } }),
      };
    })).slice(0, limit),
  });
}

export const fixtureWeather = async (input) => {
  const date = new URL(input).searchParams.get('start_date') ?? dayDate(TEST_DATE, 0);
  return Response.json({ daily: { time: [date], temperature_2m_max: [12], precipitation_probability_max: [20] } });
};

