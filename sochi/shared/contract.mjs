import { z } from 'zod';
import { areaIds, interestIds, MAX_TRIP_DAYS, regionIds } from './catalog.mjs';
import { chatComponent, chatSurfaceData } from './itinerary.mjs';

export const VERSION = 'v0.9.1';
export const CATALOG = 'a2ui://sochi-holidays/itinerary/1';
export const venueKinds = ['sauna', 'dining', 'hookah'];
export const venueLabels = { sauna: 'Баня', dining: 'Кафе / ресторан', hookah: 'Кальянная' };
export const mealLabels = { breakfast: 'Завтрак', lunch: 'Обед', dinner: 'Ужин' };

const text = z.string().min(1).max(2000);
const short = z.string().min(1).max(100);
const date = z.iso.date();
const integer = z.number().int().nonnegative();
const mode = z.enum(['transit', 'walk', 'car']);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,60}$/);
const https = z.url({ protocol: /^https$/ });
const tags = z.enum(interestIds);
const area = z.enum(areaIds);
const leg = z.strictObject({ minutes: integer, walkMinutes: integer, mode });
const visit = z.strictObject({
  id, name: short, lat: z.number().min(43.3).max(43.85), lng: z.number().min(39.5).max(40.4),
  description: text, cost: integer, duration: integer, source: https.optional(),
  schedule: z.boolean().default(false),
  venueKind: z.enum(venueKinds).optional(), address: z.string().max(180).optional(), costUnknown: z.boolean().optional(),
  estimate: z.boolean().optional(), hours: z.string().max(180).optional(),
});

const stop = visit.extend({ start: z.iso.time({ precision: -1 }), leg });
const meal = z.enum(Object.keys(mealLabels));
const plannedStop = stop.extend({ meal: meal.optional() });
const weather = z.discriminatedUnion('status', [
  z.strictObject({ date, status: z.literal('forecast'), temperature: z.number(), minimum: z.number().nullish(),
    precipitation: z.number().min(0).max(100).nullable(), code: integer.nullable() }),
  z.strictObject({ date, status: z.enum(['unavailable', 'outside']) }),
]);
const day = z.strictObject({
  date, title: short, area: short, region: z.enum(regionIds).optional(), regionLocked: z.boolean().optional(),
  stops: z.array(plannedStop).min(1).max(6), rain: visit.nullable(),
  cost: integer, travelMinutes: integer, walkMinutes: integer, weather, returnLeg: leg,
  expenses: z.strictObject({ meals: integer, sights: integer, transport: integer }).optional(),
  rainReplaces: short.optional(),
});

const accommodation = visit.extend({ nights: integer, rooms: integer, nightly: integer, travelMinutes: integer.optional() });
const expenses = z.strictObject({
  lodging: integer, meals: integer, sights: integer, transport: integer, tickets: integer, reserve: integer,
});

export const planSchema = z.strictObject({
  origin: area, base: short, party: z.number().int().min(1).max(8), budget: integer, cost: integer,
  interests: z.array(tags).max(interestIds.length), transport: mode, days: z.array(day).min(1).max(MAX_TRIP_DAYS),
  expenses: expenses.optional(), accommodation: accommodation.optional(),
  alternatives: z.array(z.strictObject({ accommodation, delta: z.number().int(), reason: short })).max(2).optional(),
  id: id.optional(), pinned: z.array(id).max(12).optional(),
}).superRefine((plan, ctx) => {
  const dates = plan.days.map((row) => row.date);
  const fixed = plan.expenses ? plan.expenses.lodging + plan.expenses.tickets + plan.expenses.reserve : 0;
  if (dates.some((value, index) => index > 0 && value <= dates[index - 1]) ||
      plan.cost !== fixed + plan.days.reduce((total, row) => total + row.cost, 0) || plan.cost > plan.budget ||
      plan.days.some((row) => row.weather.date !== row.date ||
        row.cost !== (row.expenses?.transport ?? 0) + row.stops.reduce((total, stop) => total + stop.cost, 0) ||
        new Set(row.stops.map(({ id }) => id)).size !== row.stops.length ||
        row.stops.some((stop, i) => stop.id === row.rain?.id || i > 0 &&
          timeInMinutes(stop.start) < timeInMinutes(row.stops[i - 1].start) + row.stops[i - 1].duration + stop.leg.minutes))) {
    ctx.addIssue({ code: 'custom', message: 'Inconsistent itinerary data' });
  }
  if (plan.expenses && (plan.expenses.lodging !== (plan.accommodation?.cost ?? 0) ||
      (plan.accommodation && plan.accommodation.nights !== plan.days.length - 1) ||
      ['meals', 'sights', 'transport'].some((key) => plan.expenses[key] !== plan.days.reduce((sum, row) => sum + (row.expenses?.[key] ?? 0), 0)) ||
      plan.days.some((row) => !row.expenses || new Set(row.stops.flatMap((stop) => stop.meal ?? [])).size !== 3 ||
        row.expenses.meals !== row.stops.reduce((sum, stop) => sum + (stop.meal ? stop.cost : 0), 0) ||
        row.expenses.sights !== row.stops.reduce((sum, stop) => sum + (stop.meal ? 0 : stop.cost), 0)))) {
    ctx.addIssue({ code: 'custom', message: 'Inconsistent trip expenses' });
  }
});

function timeInMinutes(value) {
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

const binding = z.strictObject({ path: z.literal('/plan') });
const component = z.discriminatedUnion('component', [
  z.strictObject({ id: z.literal('root'), component: z.literal('TripWorkspace'), children: z.tuple([z.literal('map'), z.literal('days'), z.literal('budget'), z.literal('revision')]) }),
  z.strictObject({ id: z.literal('map'), component: z.literal('RouteMap'), plan: binding }),
  z.strictObject({ id: z.literal('days'), component: z.literal('DayCards'), plan: binding }),
  z.strictObject({ id: z.literal('budget'), component: z.literal('BudgetSummary'), plan: binding }),
  z.strictObject({ id: z.literal('revision'), component: z.literal('RebuildDay'), action: z.strictObject({ event: z.strictObject({ name: z.literal('rebuild_day') }) }) }),
  chatComponent,
]);
export const componentSchema = component;
const surfaceStart = z.strictObject({ version: z.literal(VERSION), createSurface: z.strictObject({ surfaceId: id, catalogId: z.literal(CATALOG) }) });
const legacyMessages = z.tuple([
  z.strictObject({ version: z.literal(VERSION), createSurface: z.strictObject({ surfaceId: id, catalogId: z.literal(CATALOG) }) }),
  z.strictObject({ version: z.literal(VERSION), updateComponents: z.strictObject({ surfaceId: id, components: z.array(component).length(5) }) }),
  z.strictObject({ version: z.literal(VERSION), updateDataModel: z.strictObject({ surfaceId: id, path: z.literal('/'), value: z.strictObject({ plan: planSchema }) }) }),
]).superRefine(([start, update, data], ctx) => {
  const { surfaceId } = start.createSurface;
  if (update.updateComponents.surfaceId !== surfaceId || data.updateDataModel.surfaceId !== surfaceId ||
      new Set(update.updateComponents.components.map(({ id }) => id)).size !== 5) {
    ctx.addIssue({ code: 'custom', message: 'Invalid Sochi A2UI surface' });
  }
});
const currentMessages = z.tuple([
  surfaceStart,
  z.strictObject({ version: z.literal(VERSION), updateComponents: z.strictObject({ surfaceId: id, components: z.tuple([chatComponent]) }) }),
  z.strictObject({ version: z.literal(VERSION), updateDataModel: z.strictObject({ surfaceId: id, path: z.literal('/'), value: chatSurfaceData }) }),
]).superRefine(([start, update, data], ctx) => {
  const { surfaceId } = start.createSurface;
  const { component, content } = update.updateComponents.components[0];
  const plan = 'plan' in data.updateDataModel.value;
  if (update.updateComponents.surfaceId !== surfaceId || data.updateDataModel.surfaceId !== surfaceId ||
      (component === 'Itinerary') !== plan || content.path !== (plan ? '/plan' : '/options')) {
    ctx.addIssue({ code: 'custom', message: 'Invalid itinerary surface' });
  }
});

const source = z.strictObject({
  mode: z.enum(['demo', 'gigachat']), model: short.optional(),
  tools: z.array(z.enum(['find_places', 'get_weather', 'calculate_route', 'search_web', 'search_catalog'])).max(5),
});

const messages = z.union([currentMessages, legacyMessages]);
export const responseSchema = z.discriminatedUnion('format', [
  z.strictObject({ format: z.literal('a2ui'), payload: z.strictObject({ summary: text, messages }), source }),
  z.strictObject({ format: z.literal('markdown'), payload: z.union([text, z.strictObject({ markdown: text })]), source }),
]);
export const requestSchema = z.object({
  message: z.string().trim().min(1).max(1500),
  supportedCatalogIds: z.array(short).max(8).default([]),
  history: z.array(z.strictObject({ role: z.enum(['user', 'assistant']), content: text })).max(8).default([]),
  chatId: z.uuid().optional(),
  requestId: z.uuid().optional(),
  focusedDay: z.number().int().min(0).max(MAX_TRIP_DAYS - 1).optional(),
});
export const readPlan = (payload) => payload.messages[2].updateDataModel.value.plan;
