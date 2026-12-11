import { randomUUID } from 'node:crypto';
import { regions } from '../shared/catalog.mjs';
import { contextSchema, dayDate, estimatedExpenses, estimateLabel, expenseRows, itinerarySchema, kindLabels, locationLabel, money, originPoints, sumExpenses, totalFor } from '../shared/itinerary.mjs';
import { distance } from './place-search.mjs';
import { venuesById } from './venues.mjs';

const timing = { lift: 120, view: 35, cafe: 55, spa: 95, sea: 65, culture: 75, walk: 55 };
const comma = (items) => items.join(', ');
const unique = (values) => [...new Set(values)];
const cleanName = (value) => value.toLowerCase().replaceAll('ё', 'е').replace(/[^\p{L}\d]+/gu, ' ').trim();
const matchesName = (place, name) => !name || [place.name, ...(place.aliases ?? [])]
  .some((value) => (' ' + cleanName(value) + ' ').includes(' ' + cleanName(name) + ' '));

export class SearchError extends Error {
  constructor(region, kinds) {
    super('Поиск временно недоступен. Не удалось получить сведения для района «' + locationLabel(region) + '»: ' +
      comma(kinds.map((kind) => kindLabels[kind].toLowerCase())) + '. Повторите запрос.');
  }
}
export class EditConflict extends Error {}

export class TripScopeConflict extends EditConflict {
  constructor() {
    super('Изменение общих параметров затронет всю поездку. Применить его ко всему маршруту?');
  }
}

export function budgetText(plan) {
  const unknown = plan.expenses.filter(({ amount }) => amount === null).map(({ label }) => label);
  const limit = plan.context.budget;
  const prices = estimatedExpenses(plan);
  const first = plan.expenses.some(({ amount }) => amount !== null) ?
    (unknown.length ? 'Предварительная смета. Учтено ' : plan.context.catalog ? 'Плановая смета — ' : 'Итого ') + '**' + money(plan.cost) + '**' +
    (plan.context.guests ? ' на ' + plan.context.guests + ' чел.' : '.') : prices.size ? 'Предварительная смета.' : 'Итог пока не определён. Подтверждённых тарифов для расчёта нет.';
  const balance = limit === undefined ? '' : plan.cost > limit ?
    ' Учтённые расходы превышают лимит на **' + money(plan.cost - limit) + '**.' :
    prices.size ? ' Лимит бюджета **' + money(limit) + '**.' :
      ' ' + (unknown.length ? 'На позиции без цены остаётся до ' : 'Остаток бюджета ') + '**' + money(limit - plan.cost) + '**.';
  const pending = plan.unresolvedActivities?.length ? ' Также требуется найти: ' + comma(plan.unresolvedActivities) + '.' : '';
  const estimates = plan.expenses.flatMap(({ id, label, amount }) => {
    const estimate = prices.get(id);
    return amount === null && estimate ? [label + ' · ' + estimateLabel(estimate) + ' [тариф](' + estimate.source + ')'] : [];
  }).slice(0, 4);
  const orientation = estimates.length ? ' Ориентиры на ' + plan.context.guests + ' чел.: ' + estimates.join(', ') + '.' : '';
  const unpriced = plan.expenses.filter(({ id, amount }) => amount === null && !prices.has(id)).map(({ label }) => label);
  const lines = unpriced.length ? ' Уточнить: ' + comma(unpriced).slice(0, 1050) + (comma(unpriced).length > 1050 ? ' и другие позиции в смете' : '') + '.' : '';
  return (first + balance + orientation + lines + pending).slice(0, 1980);
}

export function budgetAllocationText(plan) {
  const { budget } = plan.context;
  if (budget == null) return 'Какой общий бюджет распределить?';
  const remaining = budget - plan.cost;
  if (remaining <= 0) return budgetText(plan);

  const pending = unique([
    ...plan.expenses.filter(({ amount }) => amount === null).map(({ label }) => label),
    ...(plan.unresolvedActivities ?? []),
  ]).slice(0, 5);
  const allowance = Math.floor(remaining / (pending.length + 1));
  const allocations = pending.map((label) => '- ' + label + ' — до **' + money(allowance) + '**');
  allocations.push('- Резерв на остальные расходы — **' + money(remaining - allowance * pending.length) + '**');
  return 'Учтено **' + money(plan.cost) + '**. Оставшиеся **' + money(remaining) +
    '** распределены как плановые лимиты.\n\n' + allocations.join('\n') +
    '\n\n**Учтённые расходы и резервы — ' + money(budget) + '.**';
}

export function dayExpenses(plan, index) {
  const day = plan.days[index];
  const ids = new Set(day.stops.map(({ id }) => id));
  ids.add(day.key + '-transfer');
  return plan.expenses.filter(({ id }) => ids.has(id));
}

export const travelTime = (plan) => plan.days.reduce((sum, day) => sum + (day.returnLeg?.minutes ?? 0) +
  day.stops.reduce((minutes, stop) => minutes + (stop.leg?.minutes ?? 0), 0), 0);

export function createTripPlanner(run, { preserveOnSearchError = false, addPrice } = {}) {
  async function priceStops(stops, refresh = false) {
    if (!addPrice) return stops;
    return Promise.all(stops.map(async (stop) => {
      const place = await addPrice(stop.place, refresh);
      return place === stop.place ? stop : { ...stop, place };
    }));
  }

  async function refreshPrices(plan, { useCatalog = false } = {}) {
    const days = await Promise.all(plan.days.map(async (day) => ({ ...day, stops: await priceStops(day.stops, true) })));
    const context = useCatalog && !plan.context.catalog && days.some(({ stops }) => stops.some(({ place }) => place?.catalog)) ?
      { ...plan.context, catalog: true, guests: plan.context.guests ?? 2 } : plan.context;
    let hotel = plan.hotel;
    if (hotel && totalFor(hotel, context, undefined, true, plan.rooms) == null) {
      const { places } = await run('find_places', { region: hotel.region, kinds: ['hotel'], query: hotel.name,
        expectedName: hotel.name, start: context.start, end: dayDate(context.start, context.duration - 1), guests: context.guests });
      const match = places?.find((place) => place.id === hotel.id);
      if (match && (totalFor(match, context, undefined, true, match.rate?.rooms) != null ||
          !hotel.rate && match.rate?.orientation)) hotel = { ...hotel, rate: match.rate };
    }
    if (context === plan.context && hotel === plan.hotel &&
        days.every(({ stops }, i) => stops.every((stop, j) => stop === plan.days[i].stops[j]))) return plan;
    return finalize(context, days, hotel, plan.pinned, plan.idea);
  }
  async function find(region, kinds, context, query, limit, expectedName, officialUrl) {
    const { status, places } = await run('find_places', { region, kinds, query, start: context.start,
      end: dayDate(context.start, context.duration - 1), guests: context.guests, limit, expectedName, officialUrl });
    if (status === 'unavailable' || status === 'partial' && preserveOnSearchError || !places) throw new SearchError(region, kinds);
    return places;
  }

  function order(places, context, preference, origin) {
    const cost = (place) => totalFor(place, context);
    const score = (place) => (place.upperStation && place.viewpoint ? 35 : 0) +
      (preference.breakfast ? place.breakfast ? 20 : -20 : 0) +
      (place.kinds.includes('hotel') && place.region === 'adler' && preference.nearSea && place.point ?
        -Math.abs(39.917 - place.point.lng) * 600 : 0) +
      (origin ? place.point ? -distance(origin, place.point) * (preference.lessWalking || preference.lessTravel ? 20 : 5) : -40 : 0) +
      (preference.cheaper && cost(place) != null ? 16 - Math.min(cost(place) / 600, 18) : 0) +
      (preference.comfort && place.website ? 20 : 0);
    return [...places].sort((a, b) =>
      (preference.fitBudget ? (cost(a) ?? Infinity) - (cost(b) ?? Infinity) || 0 : 0) || score(b) - score(a));
  }

  async function hotels(context, preference, omit) {
    const region = context.lodgingRegion ?? context.region;
    const searchText = [preference.breakfast && 'с завтраком', preference.nearSea && 'рядом с морем'].filter(Boolean).join(' ');
    const places = (await find(region, ['hotel'], context, searchText || undefined)).filter((place) =>
      place.id !== omit && place.rate?.available !== false && (!preference.breakfast || place.breakfast || place.rate?.includedBreakfast));
    const estimate = (hotel) => totalFor(hotel, context, undefined, true, hotel.rate?.rooms);
    return order(places, context, preference).sort((a, b) => {
      const first = estimate(a);
      const second = estimate(b);
      if (preference.cheaper && first != null && second != null) return first - second;
      if (first != null && second == null) return -1;
      if (first == null && second != null) return 1;
      return 0;
    });
  }

  const fallbackReasons = {
    lift: 'Проверьте, открыт ли прогулочный подъём. При закрытии оставьте прогулку в нижней части курорта.',
    view: 'Подтверждённую смотровую в этом маршруте пока не нашёл. На день с низкой облачностью подойдёт прогулка внизу или уже найденное место в помещении.',
    spa: 'Уточните режим и нужен ли сеанс по записи. Запасной вариант — отдых в помещении.',
    cafe: 'Подберите открытое кафе в районе перед выходом. Меню и цены нужно уточнить.',
    sea: 'Выберите открытый участок берега. При шторме замените прогулку на музей или кафе.',
  };
  function makeStop(dayKey, kind, place, meal, slot) {
    const reason = place?.catalog ? place.note : place ? ({
      lift: [place.note, place.upperStation && 'Подъём до станции «' + place.upperStation + '».',
        place.viewpoint && 'Рядом со станцией смотровая «' + place.viewpoint + '».',
        'Сверьте прогулочный билет, открытые очереди подъёмника и время последнего спуска. Если подъём закрыт, гуляйте внизу.'].filter(Boolean).join(' '),
      view: 'Сделайте паузу для панорамы. При низкой облачности замените её на прогулку внизу или отдых в помещении.',
      cafe: meal ? 'Остановка на еду между соседними точками. Сверьте меню и режим перед визитом.' :
        'Пауза на кофе или обед после прогулки. Сверьте меню и режим перед визитом.',
      spa: 'Оставьте время на отдых в помещении. Уточните длительность сеанса и запись.',
      sea: 'Проведите время на берегу. При шторме держитесь открытых участков набережной.',
      culture: 'Остановка в помещении, которую можно использовать и при плохой погоде.',
      walk: 'Прогуляйтесь в этом районе, оставив время на остановки и фотографии.',
    })[kind] : fallbackReasons[kind] ?? 'Оставьте свободное время в этом районе. Перед выходом проверьте доступные места.';
    return { id: dayKey + '-' + kind + '-' + slot, kind, place, meal, reason: reason ?? 'Проверьте условия посещения.',
      duration: meal === 'breakfast' ? 45 : place?.visitMinutes ?? timing[kind] ?? 55 };
  }

  function select(kind, candidates, context, preference, used, near, retain) {
    if (retain) return retain;
    const options = candidates.filter((place) => place.kinds.includes(kind) && !used.has(place.id));
    const place = order(options, context, preference, near)[0];
    if (place) used.add(place.id);
    return place;
  }

  async function assembleDay({ index, region, context, hotel, previous, keep = [], focus, used, activities, preference = {} }) {
    const key = 'day-' + (index + 1);
    const date = dayDate(context.start, index);
    const scheduled = focus?.filter((kind) => kind !== 'hotel') ?? [];
    const need = unique([...scheduled, ...(context.vacation ? ['cafe'] : [])]);
    const searches = activities.map(async (activity) => {
      const saved = previous?.stops.find((stop) => stop.activity === activity.label && stop.place?.region === region)?.place;
      const source = preference.activities?.length === 1 && preference.activities[0].label === activity.label ? preference.sourceLink : undefined;
      let result;
      try {
        result = source && activity.name ? await find(region, ['activity'], context, activity.query, 8, activity.name, source) :
          saved ? [saved] : await find(region, ['activity'], context, activity.query, 8, activity.name);
      } catch (error) {
        if (!(error instanceof SearchError) || preserveOnSearchError) throw error;
        result = [];
      }
      return [activity.label, result.filter((place) => matchesName(place, activity.name))];
    });
    const [places, activityResults] = await Promise.all([
      need.length ? find(region, unique([...need, 'walk', 'culture']), context, preference.restaurant ? 'ресторан' : undefined)
        .catch((error) => {
          if (!preference.fullDay || !(error instanceof SearchError)) throw error;
          return [];
        }) : [],
      Promise.all(searches),
    ]);
    const carry = previous?.stops.filter((stop) => (stop.place?.region === region || stop.fallbackPlace?.region === region) &&
      (keep.includes(stop.id) || preference.keepKinds?.includes(stop.kind))) ?? [];
    // Keep an exact saved café activity/meal by default while changing walking intensity.
    const retain = (kind, meal) => carry.find((stop) => stop.kind === kind && stop.meal === meal);
    const stops = [];
    let near = hotel?.region === region ? hotel.point : carry.find(({ place }) => place?.point)?.place.point ?? originPoints[context.origin];
    const add = (kind, meal, hint, sourceKinds = [kind]) => {
      const saved = retain(kind, meal);
      const slot = meal ?? stops.length + 1;
      const place = saved?.place ?? sourceKinds.map((type) => select(type, places, context, preference, used, near)).find(Boolean);
      if (!place && !meal) return undefined;
      if (place) used.add(place.id);
      const actual = place && !place.kinds.includes(kind) ? place.kinds.find((type) => sourceKinds.includes(type)) : kind;
      const original = saved ?? makeStop(key, actual, place, meal, slot);
      stops.push(hint && !saved ? { ...original, reason: hint } : original);
      near = place?.point ?? near;
      return place;
    };
    if (context.vacation) add('cafe', 'breakfast');
    const active = scheduled.filter((kind) => kind !== 'cafe' && kind !== 'activity');
    for (const kind of active) {
      if (kind === 'view' && stops.some((stop) => stop.kind === 'lift' && stop.place?.upperStation && stop.place?.viewpoint)) continue;
      add(kind);
    }
    const afternoon = (label) => preference.fullDay && cleanName(label) === 'компьютерный клуб';
    const scheduledActivities = preference.fullDay ? activityResults.toSorted(([a], [b]) => Number(afternoon(a)) - Number(afternoon(b))) : activityResults;
    for (const [activity, candidates] of scheduledActivities) {
      const saved = previous?.stops.find((stop) => stop.activity === activity && candidates.some((place) => place.id === stop.place?.id));
      const choice = saved?.place ?? order(candidates.filter(({ id }) => !used.has(id)), context, preference, near)[0];
      if (!choice) continue;
      stops.push(saved ?? { ...makeStop(key, 'activity', choice, undefined, stops.length + 1), activity, duration: choice.visitMinutes ?? 90,
        ...(afternoon(activity) && { period: 'afternoon' }) });
      near = choice.point ?? near;
      used.add(choice.id);
    }
    if (context.vacation) {
      add('cafe', 'lunch');
      if (!active.length) add('walk', undefined, undefined, ['walk', 'culture']);
      add('cafe', 'dinner');
    } else if (scheduled.includes('cafe')) {
      add('cafe', preference.fullDay ? 'dinner' : undefined);
    } else if (!stops.length && !activities.length && !preference.lessWalking) {
      add('walk', undefined, undefined, ['walk', 'culture']);
    }
    for (const stop of carry) if (!stops.some(({ id }) => id === stop.id)) stops.push(stop);
    const ids = new Set();
    const list = stops.filter((stop) => {
      if (ids.has(stop.id)) return false;
      ids.add(stop.id);
      return true;
    }).slice(0, 8);
    return finishDay({
      key, date, region, title: unique(list.filter((stop) => stop.place && !stop.meal).map(({ kind }) => kindLabels[kind])).slice(0, 3).join(' · ') ||
        (preference.lessWalking ? 'День в спокойном темпе' : 'Свободное время в районе'),
      stops: list,
      note: !list.length ? 'На этот день пока нет подтверждённых остановок.' : preference.lessWalking ? 'Остановки сгруппированы в одной части района. Подъёмы и длинные переходы можно пропустить.' :
        list.some((s) => s.kind === 'lift') ? 'Для горной части проверьте ветровые ограничения и время спуска перед выездом.' : undefined,
    }, context, hotel);
  }

  async function finishDay(day, context, hotel, { refreshWeather = true } = {}) {
    const stops = [];
    const anchor = hotel?.point ?? originPoints[context.origin];
    const included = day.key !== 'day-1' && hotel?.rate?.includedBreakfast && totalFor(hotel, context, undefined, true, hotel.rate.rooms) != null;
    const mealsAdjusted = day.stops.map((stop) => {
      if (stop.meal !== 'breakfast') {
        const point = stop.place?.catalog && !stop.place.point && venuesById.get(stop.place.id)?.point;
        return point ? { ...stop, place: { ...stop.place, point } } : stop;
      }
      const cafe = stop.breakfastAtHotel ? stop.fallbackPlace : stop.place;
      if (included) return { ...stop, place: { ...hotel, kinds: ['cafe'], rate: undefined, hours: undefined, hoursSource: undefined },
        breakfastAtHotel: true, fallbackPlace: cafe, reason: 'Позавтракайте в отеле перед выездом. Завтрак включён в тариф.' };
      return stop.breakfastAtHotel ? { ...stop, place: cafe, breakfastAtHotel: undefined, fallbackPlace: undefined,
        reason: cafe ? 'Завтрак в кафе перед началом программы. Сверьте меню и режим.' : fallbackReasons.cafe } : stop;
    });
    const chain = [anchor, ...mealsAdjusted.map(({ place }) => place?.point), anchor];
    const pairs = chain.slice(1).map((current, i) => current && chain[i] ? [chain[i], current] : undefined);
    const coords = day.stops.find((stop) => stop.place?.point)?.place.point;
    const [lat, lng] = regions[day.region].center;
    const [legs, weather, priced] = await Promise.all([
      Promise.all(pairs.map(async (pair) => pair && (await run('calculate_route', { points: pair, mode: context.transport })).legs?.[0])),
      refreshWeather ? run('get_weather', { location: coords ?? { lat, lng }, date: day.date }) : day.weather,
      priceStops(mealsAdjusted),
    ]);
    const toTime = (minutes) => String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0');
    let next = context.origin || context.catalog ? 10 * 60 : 9 * 60;
    for (const [i, stop] of priced.entries()) {
      // A mountain lift can include intermediate changes of lift, which belong to the visit time.
      const leg = legs[i];
      const earliest = stop.meal === 'lunch' ? 12 * 60 + 30 : stop.meal === 'dinner' || stop.period === 'evening' || context.origin && stop.kind === 'cafe' ? 18 * 60 :
        stop.period === 'afternoon' ? 12 * 60 : 0;
      const begin = Math.max(next + (leg?.minutes ?? 0), earliest);
      if (begin + stop.duration > 22 * 60 + 30) throw new EditConflict('После переездов день заканчивается слишком поздно. Можно сократить число остановок или выбрать другой транспорт.');
      const time = toTime(begin);
      const nextStop = { ...stop, time, leg };
      const window = /^(?:(?:Mo|Tu|We|Th|Fr|Sa|Su)(?:-(?:Mo|Tu|We|Th|Fr|Sa|Su))?\s+)?(\d\d:\d\d)-(\d\d:\d\d)$/u.exec(stop.place?.hours ?? '');
      if (window && (time < window[1] || toTime(begin + stop.duration) > window[2])) {
        nextStop.reason = (stop.reason + ' Плановое время вне указанного окна. Сверьте часы или перенесите посещение.').slice(0, 650);
      }
      stops.push(nextStop);
      next = begin + stop.duration + 15;
    }
    return { ...day, stops, returnLeg: legs.at(-1), weather };
  }

  function finalize(context, days, hotel, pinned, idea) {
    const covered = new Set([...(hotel?.kinds ?? []), ...days.flatMap(({ stops }) => stops.flatMap(({ place, kind }) => place ?
      [kind, ...(kind === 'lift' && place.upperStation && place.viewpoint ? ['view'] : [])] : []))]);
    const missing = context.required.filter((kind) => !covered.has(kind)).map((kind) => ({
      kind, reason: kind === 'hotel' ? 'Подходящее жильё пока не подтверждено. Можно проверить соседний район или уточнить даты.' :
        fallbackReasons[kind] ?? 'Подходящее место пока не подтверждено. Используйте соседнюю остановку или свободное время в этом районе.',
    }));
    const rooms = hotel?.rate?.rooms && hotel.rate.guests === context.guests ? hotel.rate.rooms : undefined;
    const unresolvedActivities = (context.activities ?? []).filter(({ label }) => !days.some(({ stops }) => stops.some(({ activity }) => activity === label)))
      .map(({ label }) => label);
    const draft = { id: randomUUID(), context, days, hotel, rooms, pinned, missing, idea, unresolvedActivities, grounded: true };
    const expenses = expenseRows(draft);
    return itinerarySchema.parse({ ...draft, expenses, cost: sumExpenses(expenses) });
  }

  async function fromTemplate(template, venues) {
    const activities = template.days.flatMap(({ stops }, day) => stops.flatMap(([, , , label]) =>
      label ? [{ label, query: label, day }] : []));
    const context = contextSchema.parse({ region: template.region, duration: template.days.length,
      catalog: true, guests: 2, transport: template.transport, lodging: false, vacation: false, required: [],
      activities: activities.length ? activities : undefined });
    const days = await Promise.all(template.days.map(async ({ title, stops }, index) => {
      const key = 'day-' + (index + 1);
      return finishDay({ key, region: template.region, title,
        stops: stops.map(([id, kind, duration, activity], slot) => {
          const place = venues.get(id);
          if (!place) throw new Error('Missing template venue ' + id);
          const stop = makeStop(key, kind, place, undefined, slot + 1);
          return { ...stop, duration: duration ?? stop.duration, activity };
        }),
        note: stops.some(([, kind]) => kind === 'lift') ? 'Сверьте работу подъёмника и время последнего спуска на день поездки.' : undefined,
      }, context);
    }));
    return finalize(context, days, undefined, [], template.description);
  }

  async function addWithinDayBudget(previous, index, kinds, places, { limit, tripLimit, leisure }) {
    const day = previous.days[index];
    const { context, hotel, pinned, idea } = previous;
    if (day.stops.length >= 8) return;
    const occupied = new Set(day.stops.map(({ place }) => place?.id));
    const candidates = places.flatMap((place) => {
      if (occupied.has(place.id)) return [];
      const kind = kinds.find((candidate) => place.kinds.includes(candidate));
      const price = totalFor(place, context, day.date);
      if (!kind || price == null || price > limit || (!leisure && price === 0)) return [];
      return [{ place, price, kind, stop: makeStop(day.key, kind, place, undefined, randomUUID()) }];
    });
    const combinations = candidates.map((candidate) => [candidate]);
    if (leisure && day.stops.length <= 6) {
      for (const [i, first] of candidates.entries()) {
        for (const second of candidates.slice(i + 1)) {
          if (first.kind !== second.kind) combinations.push([first, second]);
        }
      }
    }

    let best;
    for (const additions of combinations) {
      let updated;
      try {
        updated = await finishDay({ ...day, stops: [...day.stops, ...additions.map(({ stop }) => stop)] },
          context, hotel, { refreshWeather: false });
      } catch (error) {
        if (error instanceof EditConflict) continue;
        throw error;
      }
      const days = previous.days.map((row, i) => i === index ? updated : row);
      const plan = finalize(context, days, hotel, pinned, idea);
      const cost = sumExpenses(dayExpenses(plan, index));
      if (cost > limit || (tripLimit != null && plan.cost > tripLimit)) continue;
      const paid = additions.some(({ price }) => price > 0);
      if (!best || (paid && !best.paid) || (paid === best.paid &&
          (additions.length > best.additions.length || (additions.length === best.additions.length && cost > best.cost)))) {
        best = { plan, additions, cost, paid };
      }
    }
    return best;
  }

  async function editDay(context, preference, previous, { updateBudget = false, updateTrip = false } = {}) {
    const index = preference.day;
    const day = previous.days[index];
    if (!day) throw new EditConflict('В маршруте ' + previous.days.length + ' дн. Укажите день правки.');
    const prior = previous.context;
    const structureFields = ['region', 'lodgingRegion', 'duration', 'vacation', 'lodging'];
    const tripFields = [...structureFields, 'origin', 'start', 'guests', 'transport'];
    if (!updateBudget) tripFields.push('budget');
    const tripChanged = tripFields.some((key) => context[key] !== prior[key]);
    if (!updateTrip && tripChanged) {
      throw new TripScopeConflict();
    }
    const ids = preference.removeStopIds ?? [];
    const removed = day.stops.filter((stop) => ids.includes(stop.id) || preference.removeKinds?.includes(stop.kind) ||
      preference.removeActivities?.includes(stop.activity));
    const requestedActivities = preference.activities ?? [];
    const oldActivityDays = new Map(previous.days.flatMap((row, i) => row.stops.map(({ activity }) => [activity, i])));
    if (ids.some((id) => !day.stops.some((stop) => stop.id === id)) ||
        requestedActivities.some(({ day: target, label }) => target != null && target !== index ||
          oldActivityDays.has(label) && oldActivityDays.get(label) !== index) ||
        preference.removeActivities?.some((label) => oldActivityDays.has(label) && oldActivityDays.get(label) !== index)) {
      throw new EditConflict('Какие остановки изменить в выбранный день?');
    }
    if (removed.some(({ id }) => previous.pinned.includes(id))) {
      throw new EditConflict('Одна из остановок закреплена. Какую позицию можно открепить?');
    }
    if (removed.some(({ meal }) => meal) && prior.vacation) {
      throw new EditConflict('В плане отпуска на этот день предусмотрена остановка на еду. Какое кафе выбрать взамен?');
    }
    if (updateTrip && (structureFields.some((key) => context[key] !== prior[key]) ||
        previous.hotel && context.start !== prior.start ||
        preference.action === 'rebuild' || preference.lessWalking || preference.moreSea || preference.cheaper)) {
      if (index >= context.duration) throw new EditConflict('После изменения длительности выбранный день исчезнет из маршрута.');
      const activities = context.activities?.filter(({ label }) => requestedActivities.some((item) => item.label === label) ||
        !removed.some(({ activity }) => activity === label)).map((activity) =>
        requestedActivities.some(({ label }) => label === activity.label) ? { ...activity, day: index } : activity);
      const plan = await build({ ...context, activities }, {
        ...preference,
        action: context.region !== prior.region ? 'rebuild' : preference.action,
      }, previous);
      if (requestedActivities.some(({ label }) => plan.unresolvedActivities.includes(label))) {
        throw new EditConflict('Часть запрошенных занятий пока не удалось подобрать для выбранного дня.');
      }
      if (context.budget != null && plan.cost > Math.max(context.budget, context.budget === prior.budget ? previous.cost : 0)) {
        throw new EditConflict('Правка превышает лимит на **' + money(plan.cost - context.budget) + '**.');
      }
      return plan;
    }
    const protectedStops = day.stops.filter((stop) => !removed.includes(stop));
    const occupied = new Set(previous.days.flatMap((row) => row.stops.flatMap(({ place }) => place ? [place.id] : [])));
    const added = [];
    const catalogPlace = preference.catalogPlace;
    if (catalogPlace && !protectedStops.some(({ place }) => place?.id === catalogPlace.id)) {
      added.push(makeStop(day.key, catalogPlace.kinds[0], catalogPlace, undefined, randomUUID()));
    }
    const kinds = unique(preference.addKinds ?? []).filter((kind) => !['hotel', 'activity'].includes(kind));
    const region = day.region;
    const candidates = kinds.length ? await find(region, kinds, context) : [];
    const anchor = removed[0]?.place?.point ?? protectedStops[0]?.place?.point;
    for (const kind of kinds) {
      const place = select(kind, candidates, context, preference, occupied, anchor);
      if (!place) throw new EditConflict('Подходящую замену «' + kindLabels[kind] + '» пока не удалось подтвердить.');
      added.push(makeStop(day.key, kind, place, undefined, randomUUID()));
    }
    for (const activity of requestedActivities) {
      if (protectedStops.some((stop) => stop.activity === activity.label)) continue;
      const matches = (await find(region, ['activity'], context, activity.query, 8, activity.name))
        .filter((place) => matchesName(place, activity.name));
      const place = select('activity', matches, context, preference, occupied, anchor);
      if (!place) throw new EditConflict('Место по запросу «' + activity.label + '» пока не подтвердилось.');
      added.push({ ...makeStop(day.key, 'activity', place, undefined, randomUUID()), activity: activity.label,
        ...(place.catalog && activity.query === 'компьютерный клуб' && { duration: 90 }) });
    }
    const budgetChanged = context.budget !== prior.budget;
    if (!removed.length && !added.length && !budgetChanged && !tripChanged && !preference.constraints?.length) {
      if (requestedActivities.length || catalogPlace || preference.recalculate || preference.budget != null) return previous;
      throw new EditConflict('Что именно изменить в этом дне?');
    }
    const at = removed.length ? day.stops.indexOf(removed[0]) : protectedStops.length;
    const stops = [...protectedStops.slice(0, at), ...added, ...protectedStops.slice(at)];
    if (stops.length > 8) throw new EditConflict('В этом дне больше восьми остановок. Какую из них можно пропустить?');
    const labels = new Set(removed.flatMap(({ activity }) => activity ? [activity] : []));
    for (const { label } of requestedActivities) labels.add(label);
    const activities = [...(prior.activities ?? []).filter(({ label }) => !labels.has(label)),
      ...requestedActivities.map((activity) => ({ ...activity, day: index }))];
    const nextContext = contextSchema.parse({ ...(updateTrip ? context : prior), constraints: context.constraints,
      ...(updateBudget && { budget: context.budget, required: context.required }),
      activities: activities.length ? activities : undefined });
    const title = unique(stops.filter(({ place, meal }) => place && !meal).map(({ kind }) => kindLabels[kind]))
      .slice(0, 3).join(' · ') || 'Свободное время в районе';
    const reschedule = ['start', 'origin', 'transport'].some((key) => nextContext[key] !== prior[key]);
    const stopsChanged = removed.length > 0 || added.length > 0;
    const days = await Promise.all(previous.days.map((row, i) => {
      const updated = i === index && stopsChanged ? { ...row, title, stops, note: undefined } : row;
      return updated !== row || reschedule ?
        finishDay({ ...updated, date: dayDate(nextContext.start, i) }, nextContext, previous.hotel) : row;
    }));
    const plan = finalize(nextContext, days, previous.hotel, previous.pinned, previous.idea);
    const budget = nextContext.budget;
    if (catalogPlace && preference.coverCost && budget != null && plan.cost > budget) {
      return finalize({ ...nextContext, budget: plan.cost }, days, previous.hotel, previous.pinned, previous.idea);
    }
    if (budget != null && plan.cost > (updateBudget && budgetChanged ? budget : Math.max(budget, previous.cost))) {
      throw new EditConflict('Правка превышает лимит на **' + money(plan.cost - budget) + '**. Попробуем вариант дешевле?');
    }
    return plan;
  }

  async function build(context, preference, previous, selectedHotel) {
    const pinned = previous?.pinned ?? [];
    const hotelLocked = previous?.hotel && (pinned.includes(previous.hotel.id) || preference.keepKinds?.includes('hotel'));
    const relocate = context.lodgingRegion !== previous?.context.lodgingRegion;
    if (hotelLocked && (relocate || selectedHotel && selectedHotel.id !== previous.hotel?.id)) {
      throw new EditConflict('Отель «' + previous.hotel.name + '» закреплён или его попросили оставить. Сохранить его или сначала открепить отель?');
    }
    const datesChanged = previous && (previous.context.start !== context.start || previous.context.guests !== context.guests ||
      previous.context.duration !== context.duration);
    const availableHotels = context.lodging && !selectedHotel && (!previous?.hotel || relocate || datesChanged && !hotelLocked) ?
      await hotels(context, preference) : [];
    const original = previous?.hotel;
    let hotel = context.lodging ? selectedHotel ?? (hotelLocked || !relocate ? availableHotels.find((item) => item.id === original?.id) ??
      original ?? availableHotels[0] : availableHotels[0]) : undefined;
    if (datesChanged && original && hotel?.id === original.id && !availableHotels.some((item) => item.id === hotel.id)) {
      hotel = { ...hotel, rate: hotel.rate && { ...hotel.rate, orientation: true } };
    }
    if (relocate && previous?.hotel && !hotel) throw new EditConflict('В районе «' + locationLabel(context.lodgingRegion) + '» не нашлось подходящего жилья. Текущий план сохранён.');
    const revision = Boolean(previous);
    const rebuild = preference.action === 'rebuild' || preference.comfort || relocate || Boolean(preference.moreSea);
    const changeTransport = previous?.context.transport !== context.transport;
    const program = context.required.filter((kind) => kind !== 'hotel' && (!context.vacation || kind !== 'cafe'));
    const assigned = new Map((context.activities ?? []).map((activity, index) => {
      const savedIndex = previous?.days.findIndex(({ stops }) => stops.some(({ activity: label }) => label === activity.label));
      const target = activity.day ?? (savedIndex >= 0 ? savedIndex : undefined) ??
        (previous ? preference.day ?? context.duration - 1 : index % context.duration);
      return [activity.label, Math.min(target, context.duration - 1)];
    }));
    const used = new Set(previous?.days.flatMap(({ stops }) => stops.flatMap(({ place }) => place ? [place.id] : [])) ?? []);
    const days = [];
    for (let index = 0; index < context.duration; index++) {
      const old = previous?.days[index];
      const pinnedHere = old?.stops.filter(({ id }) => pinned.includes(id)) ?? [];
      const removed = old?.stops.filter((stop) => (preference.day == null || preference.day === index) &&
        (preference.removeStopIds?.includes(stop.id) || preference.removeKinds?.includes(stop.kind) ||
        stop.activity && !assigned.has(stop.activity) ||
        preference.removeKinds?.length && preference.quoted?.some((name) => stop.place?.name.toLowerCase() === name.toLowerCase()))) ?? [];
      const newActivitiesHere = preference.activities?.some(({ label }) => assigned.get(label) === index);
      const target = preference.day === index || newActivitiesHere || Boolean(removed.some((stop) => stop.activity)) ||
        revision && preference.day == null && (rebuild || preference.cheaper || preference.removeKinds?.length ||
          preference.addKinds?.length && index === context.duration - 1);
      if (target && removed.some(({ id }) => pinned.includes(id))) {
        throw new EditConflict('Остановка «' + removed.find(({ id }) => pinned.includes(id)).place?.name + '» закреплена. Открепить её или сохранить?');
      }
      let region = context.vacation ? context.lodgingRegion ?? context.region : context.region;
      if (pinnedHere.length || preference.mountainDay && index === (context.duration > 2 ? 1 : 0)) region =
        pinnedHere.length ? old.region : ['esto', 'polyana'].includes(previous?.context.region ?? context.region) ? previous?.context.region ?? context.region : 'esto';
      else if (preference.moreSea) region = ['adler', 'sirius', 'sochi', 'dagomys'].includes(region) ? region : 'adler';
      else if (old && !rebuild) region = old.region;
      if (!old) region = preference.dayRegions?.[index] ?? region;
      const dayDateChanged = old && old.date !== dayDate(context.start, index);
      const needsProgram = !old || target || region !== old.region || dayDateChanged;
      if (!needsProgram) {
        const stops = old.stops.filter((stop) => stop.place || stop.meal);
        days.push(changeTransport || original?.id !== hotel?.id || stops.length !== old.stops.length ? await finishDay({ ...old, stops }, context, hotel) : old);
        continue;
      }
      const defaults = region === 'adler' || region === 'sirius' ? ['sea', 'culture', 'walk', 'sea'] :
        region === 'esto' || region === 'polyana' ? (context.vacation ? ['walk', 'lift', 'spa', 'culture'] : ['lift', 'walk', 'culture']) :
          ['sea', 'walk', 'culture', 'sea'];
      const inMountains = ['esto', 'polyana'].includes(region);
      const appropriate = (kind) => !['lift', 'view'].includes(kind) || inMountains || region === context.region && !relocate;
      const regionalProgram = program.filter((kind) => appropriate(kind) && (kind !== 'sea' || !inMountains));
      const split = regionalProgram.filter((_, i) => context.vacation ? i % context.duration === index :
        Math.min(Math.floor(i / 3), context.duration - 1) === index);
      const dailyKinds = (!old || rebuild) ? preference.dayKinds?.find(({ day }) => day === index + 1)?.kinds : undefined;
      const localProgram = !old && context.catalog && !context.vacation && context.duration > 1 ?
        [...split, ...(index > 0 && !split.some((kind) => kind !== 'cafe') ? ['walk'] : []),
          ...(program.includes('cafe') ? ['cafe'] : [])] : split;
      let focus = unique([
        ...(!revision || rebuild || !old ? dailyKinds ?? localProgram : [...old.stops.filter((stop) => stop.place && !stop.meal && !removed.includes(stop)).map(({ kind }) => kind),
          ...(dayDateChanged ? split : [])]),
        ...(target ? preference.addKinds ?? [] : []), ...pinnedHere.filter((stop) => !stop.meal).map(({ kind }) => kind),
      ]).filter((kind) => !(target && preference.removeKinds?.includes(kind)) && appropriate(kind));
      if (preference.lessWalking && focus.length > 1) {
        const keep = preference.keepKinds ?? [];
        focus = focus.filter((kind) => keep.includes(kind) || pinnedHere.some((s) => s.kind === kind));
        if (!focus.length) focus = [context.vacation ? 'culture' : 'walk'];
      }
      const activities = (context.activities ?? []).filter(({ label }) => assigned.get(label) === index);
      focus = focus.filter((kind) => kind !== 'activity');
      if (!focus.length && !activities.length) focus = [preference.moreSea ? 'sea' : defaults[index % defaults.length]];
      if (revision && old && region === old.region) {
        for (const { place } of old.stops) if (place && (!removed.some((s) => s.place?.id === place.id))) used.delete(place.id);
      }
      days.push(await assembleDay({ index, region, context, hotel, used, previous: old, keep: pinned, focus, activities,
        preference: { ...preference, keepKinds: target ? preference.keepKinds : undefined } }));
    }
    if (pinned.some((id) => !days.some((day) => day.stops.some((s) => s.id === id)) && hotel?.id !== id)) {
      throw new EditConflict('Правка удаляет закреплённую остановку. Уточните, какую позицию можно открепить.');
    }
    const idea = !previous ? 'По дням сгруппированы остановки в районе «' + locationLabel(context.region) + '».' :
      preference.moreSea ? 'В программе больше времени у моря. Переезды указаны отдельными участками.' :
        preference.lessWalking ? 'Сократил пешую часть выбранного дня.' : previous.idea;
    const plan = finalize(context, days, hotel, [...pinned], idea);
    if (!previous && context.catalog && !context.lodging && context.duration === 1 &&
        context.budget != null && plan.cost > context.budget && !preference.fitBudget) {
      const cheaper = await build(context, { ...preference, fitBudget: true });
      if (cheaper.cost < plan.cost) return cheaper;
    }
    if (previous && !preference.preview && context.budget != null && plan.cost > context.budget &&
        (relocate || selectedHotel || context.duration > previous.context.duration || context.budget < (previous.context.budget ?? Infinity) ||
          preference.action === 'rebuild' && plan.cost > previous.cost && previous.cost <= context.budget)) {
      const locked = hotelLocked ? ' При сохранении отеля «' + hotel?.name + '» проверьте более дешёвое питание и досуг. Открепить отель или поднять лимит?' :
        ' Можно выбрать жильё дешевле, заменить часть платных остановок прогулками или поднять лимит.';
      throw new EditConflict('Новый вариант превышает лимит на **' + money(plan.cost - context.budget) + '**.' + locked);
    }
    return plan;
  }
  return { find, hotels, build, fromTemplate, editDay, addWithinDayBudget, finalize, refreshPrices };
}

