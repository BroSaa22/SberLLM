import { z } from 'zod';
import { MAX_TRIP_DAYS, regionIds, regions } from './catalog.mjs';

export const kinds = ['lift', 'view', 'cafe', 'hotel', 'spa', 'sea', 'culture', 'walk', 'activity'];
export const kindLabels = {
  lift: 'Подъёмник', view: 'Смотровая', cafe: 'Кафе', hotel: 'Отель', spa: 'Баня или спа',
  sea: 'Прогулка у моря', culture: 'Досуг в помещении', walk: 'Прогулка',
  activity: 'Занятие',
};
export const originPoints = { sobolevka: { lat: 43.5791, lng: 39.7512 } };
export const transports = ['walk', 'transit', 'car'];
export const mealNames = { breakfast: 'Завтрак', lunch: 'Обед', dinner: 'Ужин' };
export const regionSchema = z.enum(regionIds);
export const point = z.object({ lat: z.number().min(43.30).max(43.87), lng: z.number().min(39.48).max(40.43) });
const label = z.string().min(1).max(220);
const detail = z.string().min(1).max(650);
const url = z.url({ protocol: /^https$/ });
export const activitySchema = z.object({
  label: z.string().trim().min(2).max(100), query: z.string().trim().min(2).max(150),
  name: z.string().trim().min(2).max(100).optional(),
  day: z.number().int().min(0).max(MAX_TRIP_DAYS - 1).optional(),
});
export const tariff = z.object({
  amount: z.number().int().min(0).max(10000000),
  unit: z.enum(['person', 'group', 'roomNight', 'stay']),
  source: url,
  dates: z.tuple([z.iso.date(), z.iso.date()]).optional(),
  guests: z.number().int().positive().max(30).optional(),
  rooms: z.number().int().positive().max(30).optional(),
  includedBreakfast: z.boolean().optional(),
  available: z.boolean().optional(),
  creditedDeposit: z.number().int().nonnegative().optional(),
  orientation: z.boolean().optional(),
});
export const placeSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,60}$/),
  name: label, region: regionSchema, kinds: z.array(z.enum(kinds)).min(1),
  point: point.optional(), address: label.optional(), source: url,
  hours: label.optional(), hoursSource: url.optional(), exactDate: z.iso.date().optional(),
  website: url.optional(), note: detail.optional(), rate: tariff.optional(),
  visitMinutes: z.number().int().min(15).max(480).optional(),
  catalog: z.literal(true).optional(),
  photo: z.string().regex(/^\/photos\/[a-z0-9-]+\.jpg$/u).optional(),
  breakfast: z.enum(['included', 'offered', 'unknown']).optional(),
  booking: url.optional(), checkIn: label.optional(), checkOut: label.optional(), seasonal: z.boolean().optional(),
  upperStation: label.optional(), viewpoint: label.optional(),
  aliases: z.array(label).max(5).optional(),
  publishedRange: z.object({ from: z.number().int().min(0), to: z.number().int().min(0), source: url,
    basis: z.enum(['adult', 'average', 'hourlyFrom']).optional() })
    .refine(({ from, to }) => from <= to).optional(),
});
export const contextSchema = z.object({
  region: regionSchema,
  catalog: z.literal(true).optional(),
  origin: z.enum(Object.keys(originPoints)).optional(),
  constraints: z.array(z.string().min(1).max(150)).max(12).optional(),
  activities: z.array(activitySchema).max(8).optional(),
  lodgingRegion: regionSchema.optional(),
  start: z.iso.date().optional(),
  duration: z.number().int().min(1).max(MAX_TRIP_DAYS),
  guests: z.number().int().min(1).max(30).optional(),
  budget: z.number().int().min(0).max(10000000).optional(),
  transport: z.enum(transports).optional(),
  vacation: z.boolean(), lodging: z.boolean(),
  required: z.array(z.enum(kinds)).max(kinds.length),
});
const leg = z.object({
  minutes: z.number().int().min(0), distanceKm: z.number().nonnegative(),
  mode: z.enum(transports), approximate: z.literal(true), note: label.optional(),
});
const status = z.object({
  status: z.enum(['forecast', 'outside', 'unavailable', 'missing_date']),
  date: z.iso.date().optional(), temperature: z.number().optional(), precipitation: z.number().optional(),
});
const stop = z.object({
  id: label, kind: z.enum(kinds), place: placeSchema.optional(),
  reason: detail, time: z.iso.time({ precision: -1 }), duration: z.number().int().min(1).max(240),
  meal: z.enum(Object.keys(mealNames)).optional(), leg: leg.optional(),
  breakfastAtHotel: z.boolean().optional(), fallbackPlace: placeSchema.optional(),
  activity: activitySchema.shape.label.optional(),
  period: z.enum(['morning', 'afternoon', 'evening']).optional(),
});
const day = z.object({
  key: z.string().regex(/^day-[1-7]$/), date: z.iso.date().optional(), region: regionSchema, title: label,
  stops: z.array(stop).max(8), weather: status, returnLeg: leg.optional(), note: detail.optional(),
});
const expense = z.object({
  id: label, label, amount: z.number().int().min(0).nullable(), source: url.optional(),
  note: label.optional(),
});

export const dayDate = (start, offset) => start ? new Date(Date.parse(start) + offset * 86400000).toISOString().slice(0, 10) : undefined;
export const money = (amount) => new Intl.NumberFormat('ru-RU').format(amount) + ' ₽';
export const rateLabel = (rate) => money(rate.amount) + ' ' + {
  person: 'за человека', group: 'за компанию', roomNight: 'за номер в ночь', stay: 'за весь срок',
}[rate.unit];

export function totalFor(place, context, date, isHotel = false, rooms) {
  const rate = place?.rate;
  if (!rate || rate.available === false || rate.orientation) return null;
  if (isHotel) {
    if (place.catalog && rate.unit === 'roomNight' && context.guests) {
      return rate.amount * (context.duration - 1) * Math.ceil(context.guests / 2);
    }
    if (!context.guests || !context.start || !rooms || !rate.dates ||
        rate.available !== true || rate.guests !== context.guests || rate.rooms !== rooms ||
        rate.dates[0] !== context.start || rate.dates[1] !== dayDate(context.start, context.duration - 1)) return null;
    if (rate.unit === 'roomNight') return rate.amount * (context.duration - 1) * rooms;
    return rate.unit === 'stay' ? rate.amount : null;
  }
  if (rate.dates && (!date || date < rate.dates[0] || date > rate.dates[1])) return null;
  if (rate.unit === 'person') return rate.amount === 0 ? 0 : context.guests ? rate.amount * context.guests : null;
  if (rate.unit === 'group') return rate.guests && rate.guests !== context.guests ? null : rate.amount;
  return null;
}

export function expenseRows({ context, days, hotel, rooms, grounded }) {
  const result = [];
  if (context.lodging) result.push({
    id: 'lodging', label: hotel ? 'Отель «' + hotel.name + '»' : 'Отель',
    amount: totalFor(hotel, context, undefined, true, rooms), source: hotel?.rate?.source ?? hotel?.booking ?? hotel?.source,
    note: hotel?.rate?.creditedDeposit ? 'Зачтённый депозит входит в тариф' : undefined,
  });
  const breakfast = hotel?.rate?.includedBreakfast && result[0]?.amount != null;
  for (const [index, day] of days.entries()) {
    for (const stop of day.stops) {
      if (grounded && !stop.place && !stop.meal) continue;
      const included = stop.breakfastAtHotel && index > 0 && breakfast;
      result.push({
        id: stop.id, label: 'День ' + (index + 1) + ' · ' + (stop.place?.name ?? mealNames[stop.meal] ?? kindLabels[stop.kind]),
        amount: included ? 0 : totalFor(stop.place, context, day.date),
        source: included ? hotel.rate.source : stop.place?.rate?.source,
        note: included ? 'Включён в тариф отеля' : stop.place?.catalog ? 'Плановая сумма из каталога' :
          stop.place?.rate?.creditedDeposit ? 'Зачтённый депозит входит в тариф' : undefined,
      });
    }
    const legs = [...day.stops.map(({ leg }) => leg), day.returnLeg].filter(Boolean);
    if (legs.some(({ mode }) => mode !== 'walk') || (context.lodging && hotel && hotel.region !== day.region && !legs.length)) {
      const estimate = context.catalog && context.guests && legs.length ?
        legs.reduce((total, { mode, distanceKm }) => total + (mode === 'transit' ?
          (distanceKm > 12 ? 150 : 70) * context.guests : mode === 'car' ? Math.ceil(distanceKm * 12) : 0), 0) : null;
      result.push({ id: day.key + '-transfer', label: 'День ' + (index + 1) + ' · местные переезды', amount: estimate,
        note: estimate === null ? undefined : 'Плановый резерв на транспорт' });
    }
  }
  return result;
}

export const sumExpenses = (expenses) => expenses.reduce((sum, { amount }) => sum + (amount ?? 0), 0);

export function estimatedExpenses(plan) {
  const estimates = new Map();
  const guests = plan.context.guests;
  if (!guests) return estimates;
  for (const { stops } of plan.days) {
    for (const { id, place, duration } of stops) {
      const range = place?.publishedRange;
      if (!range) {
        const rate = place?.rate;
        if (rate?.orientation && rate.unit === 'person' && rate.available !== false) {
          const amount = rate.amount * guests;
          estimates.set(id, { from: amount, to: amount, minimum: false, source: rate.source });
        }
        continue;
      }
      const minimum = range.basis === 'hourlyFrom';
      const multiplier = guests * (minimum ? duration / 60 : 1);
      estimates.set(id, { from: Math.ceil(range.from * multiplier), to: Math.ceil(range.to * multiplier), minimum, source: range.source });
    }
  }
  return estimates;
}

export const estimateLabel = ({ from, to, minimum }) => (minimum ? 'от ' : '≈ ') +
  (from === to ? money(from) : money(from) + ' – ' + money(to));
export const timeInMinutes = (value) => {
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
};
export const locationLabel = (region) => regions[region].name;

export const itinerarySchema = z.object({
  id: z.uuid(), context: contextSchema, days: z.array(day).min(1).max(MAX_TRIP_DAYS),
  hotel: placeSchema.optional(), rooms: z.number().int().positive().max(30).optional(),
  pinned: z.array(label).max(30), missing: z.array(z.object({ kind: z.enum(kinds), reason: detail })).max(kinds.length),
  unresolvedActivities: z.array(activitySchema.shape.label).max(8).optional(),
  grounded: z.literal(true).optional(),
  expenses: z.array(expense), cost: z.number().int().min(0), idea: detail,
}).superRefine((plan, ctx) => {
  const { context, days, hotel, pinned, missing, expenses, cost } = plan;
  const ids = days.flatMap(({ stops }) => stops.map(({ id }) => id));
  const covered = new Set([...(hotel?.kinds ?? []), ...days.flatMap(({ stops }) => stops.flatMap(({ place, kind }) => place ?
    [kind, ...(kind === 'lift' && place.viewpoint && place.upperStation ? ['view'] : [])] : []))]);
  const expectedExpenses = expenseRows(plan);
  const wanted = context.activities?.map(({ label }) => label) ?? [];
  const visited = days.flatMap(({ stops }) => stops.flatMap(({ activity, place }) => activity && place ? [activity] : []));
  const unresolved = plan.unresolvedActivities ?? [];
  const sameExpense = (row, other) => other && ['id', 'label', 'amount', 'source', 'note'].every((key) => row[key] === other[key]);
  if (days.length !== context.duration || (hotel && (!context.lodging || hotel.region !== context.lodgingRegion || !hotel.kinds.includes('hotel'))) ||
      new Set(ids).size !== ids.length || new Set(pinned).size !== pinned.length ||
      pinned.some((id) => !ids.includes(id) && hotel?.id !== id) ||
      visited.some((label) => !wanted.includes(label)) || unresolved.some((label) => !wanted.includes(label) || visited.includes(label)) ||
      wanted.some((label) => !visited.includes(label) && !unresolved.includes(label)) ||
      missing.some(({ kind }) => !context.required.includes(kind) || covered.has(kind)) ||
      context.required.some((kind) => !covered.has(kind) && !missing.some((item) => item.kind === kind)) ||
      cost !== sumExpenses(expectedExpenses) || expenses.length !== expectedExpenses.length ||
      expenses.some((row, i) => !sameExpense(row, expectedExpenses[i])) ||
      days.some((d, index) => d.key !== 'day-' + (index + 1) || d.date !== dayDate(context.start, index) ||
        d.weather.date !== d.date || d.stops.some((s, i) => (
          s.place && (!s.place.kinds.includes(s.kind) || s.place.region !== d.region && !s.breakfastAtHotel) ||
          s.breakfastAtHotel && (index === 0 || s.meal !== 'breakfast' || s.place?.id !== hotel?.id || !hotel?.rate?.includedBreakfast ||
            totalFor(hotel, context, undefined, true, plan.rooms) == null) ||
          s.fallbackPlace && (!s.breakfastAtHotel || s.fallbackPlace.region !== d.region) ||
          s.leg && (!s.place?.point || !(i ? d.stops[i - 1].place?.point : hotel?.point ?? originPoints[context.origin])) ||
          i > 0 && timeInMinutes(s.time) < timeInMinutes(d.stops[i - 1].time) + d.stops[i - 1].duration + (s.leg?.minutes ?? 0)
        )) || d.returnLeg && (!(hotel?.point ?? originPoints[context.origin]) || !d.stops.at(-1)?.place?.point))) {
    ctx.addIssue({ code: 'custom', message: 'Inconsistent itinerary, route or expenses' });
  }
});
export const hotelOptionsSchema = z.object({ kind: z.literal('hotels'), hotels: z.array(placeSchema).min(1).max(5), context: contextSchema });
export const planOptionsSchema = z.object({
  kind: z.literal('plans'),
  plans: z.tuple([itinerarySchema, itinerarySchema]),
});
export const optionsSchema = z.discriminatedUnion('kind', [hotelOptionsSchema, planOptionsSchema]);
export const chatComponent = z.strictObject({
  id: z.literal('root'), component: z.enum(['Itinerary', 'TripOptions']),
  content: z.strictObject({ path: z.enum(['/plan', '/options']) }),
});
export const chatSurfaceData = z.union([
  z.strictObject({ plan: itinerarySchema }),
  z.strictObject({ options: optionsSchema }),
]);

