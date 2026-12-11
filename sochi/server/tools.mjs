import { z } from 'zod';
import { kinds, point, regionSchema, transports, dayDate } from '../shared/itinerary.mjs';
import { distance } from './place-search.mjs';
import { searchWeb } from './search.mjs';
import { searchVenueCards } from './venues.mjs';

export const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' }).format();

function estimateLeg(from, to, mode) {
  const direct = distance(from, to);
  const actualMode = mode === 'transit' && direct < .65 ? 'walk' : mode;
  const km = Math.round(direct * (actualMode === 'walk' ? 1.28 : 1.38) * 10) / 10;
  const minutes = direct < .03 ? 0 : actualMode === 'walk' ? Math.max(2, Math.ceil(km * 15)) :
    Math.max(6, Math.ceil(km * (actualMode === 'car' ? 1.7 : 2.45) + (actualMode === 'car' ? 5 : 10)));
  return { minutes, distanceKm: km, mode: actualMode, approximate: true,
    ...(direct >= 10 && actualMode === 'walk' && { note: 'Длинный пеший переход. Проверьте другой способ добраться.' }) };
}

async function weather({ location, date }, { now, fetchImpl, signal }) {
  if (!date) return { status: 'missing_date' };
  if (date < now || date > dayDate(now, 15)) return { date, status: 'outside' };
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.search = new URLSearchParams({
    latitude: location.lat, longitude: location.lng, timezone: 'Europe/Moscow',
    start_date: date, end_date: date, daily: 'temperature_2m_max,precipitation_probability_max',
  });
  try {
    const timeout = AbortSignal.timeout(5500);
    const response = await fetchImpl(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!response.ok) throw new Error('Weather HTTP ' + response.status);
    const { daily } = await response.json();
    if (daily.time[0] !== date || !Number.isFinite(daily.temperature_2m_max[0])) throw new Error('Missing forecast');
    const precipitation = daily.precipitation_probability_max?.[0];
    return { date, status: 'forecast', temperature: daily.temperature_2m_max[0],
      ...(Number.isFinite(precipitation) && { precipitation }) };
  } catch {
    return { date, status: 'unavailable' };
  }
}

const specs = {
  search_catalog: {
    description: 'Подбор мест из каталога SOCHI.AI по району, типу и названию. estimate — плановая цена в рублях.',
    schema: z.strictObject({ region: regionSchema.optional(), kind: z.enum(kinds).optional(),
      query: z.string().trim().min(2).max(100).optional(), limit: z.number().int().min(1).max(6).default(4) }),
  },
  search_web: {
    description: 'Поиск сведений о погоде, транспорте, дорожной обстановке и истории мест. Подбор мест и цены берутся из локального каталога.',
    schema: z.strictObject({ query: z.string().trim().min(2).max(360) }),
  },
  find_places: {
    description: 'Поиск в локальном каталоге мест в указанном районе.',
    schema: z.strictObject({
      region: regionSchema, kinds: z.array(z.enum(kinds)).min(1).max(kinds.length), query: z.string().max(150).optional(),
      expectedName: z.string().trim().min(2).max(100).optional(), officialUrl: z.url({ protocol: /^https$/ }).max(220).optional(),
      start: z.iso.date().optional(), end: z.iso.date().optional(), guests: z.number().int().min(1).max(30).optional(),
      limit: z.number().int().min(1).max(20).default(16),
    }),
  },
  get_weather: {
    description: 'Прогноз Open-Meteo для даты и координат. Статусы missing_date, outside и unavailable обозначают отсутствие прогноза.',
    schema: z.strictObject({ location: point, date: z.iso.date().optional() }),
  },
  calculate_route: {
    description: 'Приблизительные расстояния и длительности по координатам в порядке остановок. При отсутствии mode оценивает пешие переходы до 650 м и общественный транспорт для более длинных.',
    schema: z.strictObject({ points: z.array(point).min(1).max(10), mode: z.enum(transports).optional() }),
  },
};
export const toolDefinitions = ['search_web', 'get_weather', 'search_catalog'].map((name) => {
  const { schema, description } = specs[name];
  const { $schema, ...parameters } = z.toJSONSchema(schema, { io: 'input' });
  return { type: 'function', function: { name, description, parameters } };
});

export async function runTool(name, input, options) {
  if (!Object.hasOwn(specs, name)) return { error: 'Неизвестный инструмент.' };
  const parsed = specs[name].schema.safeParse(input);
  if (!parsed.success) return { error: 'Проверьте аргументы инструмента.', fields: parsed.error.issues.map(({ path }) => path.join('.')) };
  const args = parsed.data;
  if (name === 'search_catalog') return { places: searchVenueCards(args) };
  if (name === 'search_web') {
    const historical = /история\s+(?:создания|основания|открытия)|год\s+(?:основания|создания|открытия)|когда\s+(?:был[оиа]?\s+)?(?:основан|создан|открыт)/iu.test(args.query);
    if (options.localCatalog && !historical && (!/погод|метео|температур|осадк|дорог|пробк|автобус|электричк|поезд|транспорт|авиарейс|афиш|концерт|фестивал/iu.test(args.query) ||
      /(?:заведени|ресторан|кафе|отел|гостиниц|музе|клуб|канат|подъёмник|подъемник|спа|меню)/iu.test(args.query))) {
      return { status: 'unavailable', reason: 'Заведения, описания и цены берутся из локального каталога.' };
    }
    return searchWeb(args.query, { apiKey: options.tavilyApiKey, fetcher: options.webFetch, signal: options.signal });
  }
  if (name === 'find_places') {
    const result = await options.findPlaces(args);
    return { ...result, places: result.places.flatMap((item) => {
      const place = options.parsePlace(item);
      return place && place.region === args.region && place.kinds.some((kind) => args.kinds.includes(kind)) ? [place] : [];
    }) };
  }
  if (name === 'get_weather') return weather(args, { ...options, fetchImpl: options.fetchImpl ?? fetch });
  const legs = args.points.slice(1).map((to, i) => estimateLeg(args.points[i], to, args.mode ?? 'transit'));
  return { legs, minutes: legs.reduce((sum, leg) => sum + leg.minutes, 0), approximate: true };
}

