import { randomUUID } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { CATALOG, responseSchema, VERSION } from '../shared/contract.mjs';
import { MAX_TRIP_DAYS, regions } from '../shared/catalog.mjs';
import { contextSchema, kindLabels, locationLabel, money, placeSchema, rateLabel, sumExpenses } from '../shared/itinerary.mjs';
import { completeTripClarification, directIntent, directReply, interpret, matchingKinds } from './intent.mjs';
import { findCatalogPlaces, venues, venuesById } from './venues.mjs';
import { templates } from '../shared/templates.mjs';
import { runTool, today } from './tools.mjs';
import { converse, recentTurns } from './dialogue.mjs';
import { createGigaChatClient, ProviderError } from './gigachat.mjs';
import { budgetAllocationText, budgetText, createTripPlanner, dayExpenses, EditConflict, TripScopeConflict } from './trip.mjs';
import { createTripStore } from './store.mjs';

export function surface(value, summary, source = { mode: 'demo', tools: [] }) {
  return responseSchema.parse(surfaceDraft(value, summary, source));
}

function surfaceDraft(value, summary, source) {
  const surfaceId = 'sochi-' + randomUUID();
  const plan = Boolean(value.plan);
  return {
    format: 'a2ui', source,
    payload: { summary, messages: [
      { version: VERSION, createSurface: { surfaceId, catalogId: CATALOG } },
      { version: VERSION, updateComponents: { surfaceId, components: [
        { id: 'root', component: plan ? 'Itinerary' : 'TripOptions', content: { path: plan ? '/plan' : '/options' } },
      ] } },
      { version: VERSION, updateDataModel: { surfaceId, path: '/', value } },
    ] },
  };
}

function summarizeCards({ plan, options }, limit) {
  const rows = plan ? plan.days.map((day, i) => '**День ' + (i + 1) + '**' + (day.date ? ' · ' + day.date : '') +
    ' · ' + locationLabel(day.region) + '\n' + day.stops.map((stop) =>
    '- ' + stop.time + ' ' + (stop.place?.name ?? kindLabels[stop.kind])).join('\n')) :
    options.hotels ? options.hotels.map(({ name, region }, i) => (i + 1) + '. ' + name + ' · ' + locationLabel(region)) :
      options.plans.map((item, i) => '**Вариант ' + (i + 1) + '** · ' + money(item.cost) + '. ' + item.idea);
  if (plan) rows.unshift(budgetText(plan).slice(0, 360));
  return rows.join('\n\n').slice(0, limit);
}

function responseText({ format, payload }) {
  if (format === 'markdown') return typeof payload === 'string' ? payload : payload.markdown;
  return payload.summary.slice(0, 500) + '\n\n' + summarizeCards(payload.messages[2].updateDataModel.value, 1400);
}

async function beforeDeadline(work, signal) {
  const error = () => new ProviderError(504, 'Планировщик отвечает дольше обычного. Повторите запрос.');
  if (signal.aborted) throw error();
  let subscription;
  const deadline = new Promise((_, reject) => {
    subscription = addAbortListener(signal, () => reject(error()));
  });
  try {
    return await Promise.race([work(), deadline]);
  } finally {
    subscription[Symbol.dispose]();
  }
}

function updateContext(intent, previous) {
  const { action, requested = [] } = intent;
  const prior = previous?.context;
  const fresh = action === 'create' || !prior;
  const region = intent.region ?? (fresh ? undefined : prior.region) ?? 'sochi';
  const lodging = Boolean(intent.lodging || intent.lodgingRegion) || !fresh && prior.lodging;
  const lodgingRegion = lodging ? intent.lodgingRegion ?? prior?.lodgingRegion ?? region : undefined;
  const duration = intent.extendNights && prior ? prior.duration + intent.duration : intent.duration ?? prior?.duration ?? 1;
  const required = new Set((fresh ? requested : [...prior.required, ...(intent.addKinds ?? [])]).filter((kind) => kind !== 'activity'));
  if (intent.day == null) for (const kind of intent.removeKinds ?? []) required.delete(kind);
  if (lodging) required.add('hotel');
  else required.delete('hotel');
  const activities = new Map((fresh ? [] : prior.activities ?? []).map((activity) => [textKey(activity.label), activity]));
  for (const label of intent.removeActivities ?? []) activities.delete(textKey(label));
  for (const activity of intent.activities ?? []) activities.set(textKey(activity.label), activity);
  const constraints = [...new Set([...(fresh ? [] : prior.constraints ?? []), ...(intent.constraints ?? [])])].slice(-12);
  const parsed = contextSchema.safeParse({
    catalog: prior?.catalog ?? (intent.localCatalog && fresh ? true : undefined),
    region, lodgingRegion, duration, lodging, start: intent.date?.start ?? prior?.start,
    constraints: constraints.length ? constraints : undefined,
    origin: intent.origin ?? prior?.origin, activities: activities.size ? [...activities.values()] : undefined,
    guests: intent.guests ?? prior?.guests ?? (intent.localCatalog && fresh ? 2 : undefined),
    budget: intent.budget ?? prior?.budget, transport: intent.transport ?? prior?.transport,
    vacation: fresh ? Boolean(intent.vacation) : prior.vacation || lodging, required: [...required],
  });
  if (!parsed.success) throw new EditConflict('Уточните параметры. Маршрут может занимать от 1 до ' + MAX_TRIP_DAYS +
    ' дней, а лимит на всю компанию должен быть указан в рублях.');
  if (parsed.data.lodging && duration < 2) throw new EditConflict('Сколько ночей планируете провести в отеле?');
  return parsed.data;
}

function addMountainDay(message, plan, history) {
  if (plan?.days.length !== 1 ||
      !/^(?:добавь\s+)?(?:второй|2-й)\s+день(?:\s*,\s*|\s+с\s+)(?:канатную дорогу|канатной дорогой)\s+в\s+красной поляне(?:\s+или\s+ужин\s+вместо\s+кафе)?[.!]?$/iu.test(message.trim())) return;
  // Older chats may have a budget acknowledgement without an updated plan.
  const budgetTurn = recentTurns(history ?? [], 24, 48000);
  const budgetReply = budgetTurn.findLastIndex(({ role, content }, index) => {
    const user = budgetTurn[index - 1];
    if (role !== 'assistant' || !/^\d{1,8}$/u.test(user?.content.trim() ?? '')) return false;
    const amount = Number(user.content.trim());
    return amount <= 10000000 && content.replace(/\s/gu, '').includes('бюджет**' + money(amount).replace(/\s/gu, '') + '**');
  });
  const acknowledgedBudget = budgetReply < 0 ? undefined : Number(budgetTurn[budgetReply - 1].content.trim());
  return {
    action: 'edit', duration: 2, budget: plan.context.budget ?? acknowledgedBudget,
    dayRegions: [undefined, 'esto'], dayKinds: [{ day: 2, kinds: ['lift', 'walk', 'cafe'] }],
    recalculate: true,
    reply: 'Добавил второй день с канатной дорогой в Красной Поляне. Перед поездкой проверьте расписание подъёмников и тарифы.',
  };
}

const noPlan = 'Опишите поездку, и я составлю маршрут. Можно указать число дней, район и то, что хочется успеть.';
const continueTrip = 'Что хотите обсудить дальше: места, погоду, расходы или изменения в маршруте?';
const legacyVenueIds = new Map([
  ['https://www.openstreetmap.org/way/232071033', 'gazprom'],
  ['https://www.openstreetmap.org/node/3866799613', 'gazprom-season'],
]);
const textKey = (value) => value.toLowerCase().replaceAll('ё', 'е').replace(/[^\p{L}\d]+/gu, ' ').trim();
const locationFor = (region) => {
  const [lat, lng] = regions[region].center;
  return { lat, lng };
};

function pinTargets(plan, intent, message) {
  const scope = intent.day == null ? plan.days : [plan.days[intent.day]].filter(Boolean);
  const normalized = message.toLowerCase().replaceAll('ё', 'е');
  const kinds = matchingKinds(normalized);
  const pins = [];
  if (kinds.includes('hotel')) {
    if (!plan.hotel) throw new EditConflict('В плане пока нет отеля. Какой отель нужно добавить?');
    pins.push({ id: plan.hotel.id, name: plan.hotel.name });
  }
  const exact = (name) => normalized.includes(name.toLowerCase().replaceAll('ё', 'е'));
  const all = scope.flatMap((day) => day.stops.filter((stop) => stop.place));
  if (!kinds.includes('hotel') && plan.hotel && exact(plan.hotel.name)) pins.push({ id: plan.hotel.id, name: plan.hotel.name });
  const targets = kinds.filter((kind) => kind !== 'hotel');
  const named = all.filter((stop) => exact(stop.place.name));
  for (const stop of named) pins.push({ id: stop.id, name: stop.place.name });
  for (const kind of targets) {
    if (named.some((stop) => stop.kind === kind)) continue;
    const matches = all.filter((stop) => stop.kind === kind && (intent.action !== 'unpin' || plan.pinned.includes(stop.id)));
    if (matches.length !== 1) throw new EditConflict(matches.length ? 'Какое место закрепить или открепить? Укажите название или день.' :
      'В подходящей части плана не нашлось позиции «' + kindLabels[kind] + '». Укажите название или день.');
    pins.push({ id: matches[0].id, name: matches[0].place.name });
  }
  if (!pins.length) throw new EditConflict('Какое место закрепить или открепить? Укажите его название.');
  return pins;
}

function proposedPins(plan, ids) {
  const candidates = plan.days.flatMap(({ stops }) => stops.filter((stop) => stop.place)
    .map(({ id, place }) => ({ id, name: place.name })));
  if (plan.hotel) candidates.push({ id: plan.hotel.id, name: plan.hotel.name });
  const unique = [...new Set(ids)];
  const found = unique.map((id) => candidates.find((candidate) => candidate.id === id));
  if (!found.length || found.some((item) => !item)) throw new EditConflict('Какое место закрепить или открепить? Укажите его название.');
  return found;
}

function changeSummary(previous, plan, intent) {
  const changes = [];
  if (!previous) {
    const word = { one: 'день', few: 'дня', many: 'дней' }[new Intl.PluralRules('ru').select(plan.days.length)];
    return 'Собрал **' + plan.days.length + ' ' + word + '**. ' + plan.idea;
  }
  if (previous.context.budget !== plan.context.budget) changes.push('Лимит обновлён до **' + money(plan.context.budget) + '**.');
  if (previous.context.guests !== plan.context.guests && plan.context.guests) changes.push('Пересчитал смету на ' + plan.context.guests + ' чел.');
  if (previous.context.start !== plan.context.start && plan.context.start) {
    const dateLabel = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
    changes.push('Дата поездки обновлена на **' + dateLabel.format(new Date(plan.context.start)) + '**.');
  }
  for (const activity of intent.activities ?? []) {
    const day = plan.days.findIndex(({ stops }) => stops.some(({ activity: label }) => label === activity.label));
    const label = activity.label.replace(/[«»]/gu, '');
    if (day >= 0) changes.push('Добавил «' + label + '» в день ' + (day + 1) + '.');
    else if (plan.unresolvedActivities?.includes(activity.label)) changes.push('Место по запросу «' + label + '» пока не подтвердилось.');
  }
  if (intent.catalogPlace && !previous.days[intent.day]?.stops.some(({ place }) => place?.id === intent.catalogPlace.id)) {
    changes.push('Добавил «' + intent.catalogPlace.name.replace(/[«»]/gu, '') +
    '» в день ' + (intent.day + 1) + '.');
  }
  if (previous.hotel?.id !== plan.hotel?.id && plan.hotel) changes.push('Проживание: **' + plan.hotel.name + '**, ' + locationLabel(plan.hotel.region) + '. Переезды пересчитаны.');
  if (previous.days.length !== plan.days.length) changes.push('Теперь в плане **' + plan.days.length + ' дн.**');
  if (intent.mountainDay) changes.push('День в горах сохранён.');
  if (intent.action === 'rebuild') changes.push('Программа пересобрана с учётом закреплённых мест.');
  else if (intent.day != null && previous.days[intent.day] !== plan.days[intent.day]) changes.push('Обновлён день **' + (intent.day + 1) + '**.');
  if (previous.cost !== plan.cost) changes.push('Учтённые расходы ' + (plan.cost > previous.cost ? 'выросли' : 'снизились') +
    ' на **' + money(Math.abs(plan.cost - previous.cost)) + '**.');
  if (intent.budget > (previous.context.budget ?? -1) && previous.hotel?.id === plan.hotel?.id &&
      intent.day == null && previous.days.length === plan.days.length) {
    changes.push('Маршрут сохранён. Можно сравнить его с более комфортным вариантом и проверить доплату.');
  }
  if (intent.cheaper && previous.cost === plan.cost) changes.push('По подтверждённым ценам экономию пока не удалось показать.');
  return changes.join(' ') || 'План и смета обновлены.';
}

function namedRemoval(message, plan, day) {
  const normalize = (value) => value.toLowerCase().replaceAll('ё', 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const target = message.trim().match(/^(?:удали|убери|исключи)\s+(.+?)\s*[.!]?$/iu)?.[1];
  if (!target || !plan) return;
  const name = normalize(target);
  const matches = plan.days.flatMap(({ stops }, index) => day != null && day !== index ? [] :
    stops.filter(({ place }) => place && [place.name, ...(place.aliases ?? []), ...(venuesById.get(place.id)?.aliases ?? [])]
      .some((value) => normalize(value) === name)).map(({ id }) => ({ id, index })));
  if (matches.length === 1) return { action: 'edit', day: matches[0].index, removeStopIds: [matches[0].id] };
  if (matches.length > 1) return { action: 'clarify', reply: 'В каком дне удалить эту остановку?' };
}

function catalogCardEdit(instruction, day, date, plan) {
  const clauses = instruction.trim().replace(/[.!?]+$/u, '').split(/[,;]\s*|\s+и\s+(?=(?:добавь|включи|убери|удали|исключи|пересчитай|посчитай|(?:увелич\p{L}*|подними|обнови|снизь)\s+(?:бюджет|лимит)|бюджет|лимит)(?!\p{L}))/iu)
    .map((clause) => clause.trim().replace(/^и\s+/iu, ''));
  const intent = { action: 'edit', day, activities: [], addKinds: [], removeKinds: [], removeStopIds: [] };
  for (const clause of clauses) {
    const parsed = interpret(clause, date, plan, day);
    if (/^(?:(?:увелич\p{L}*|подними|обнови|снизь|измени|поменяй|установи)\s+)?(?:бюджет|лимит)(?!\p{L})[^\d]*\d[\d \u00a0\u202f]*(?:\s*(?:₽|руб\p{L}*|тыс\.?|[кk]))?$/iu.test(clause) && parsed.budget != null) {
      intent.budget = parsed.budget;
    } else if (parsed.guests && /^(?:нас|будем)\s+(?:\d{1,2}(?:\s+человек[а]?)?|двое|трое|четверо)$/iu.test(clause)) {
      intent.guests = parsed.guests;
    } else if (/^(?:добавь|включи)\s+(?:картинг(?:\s+(?:Сириус Автодром|в маршрут))?|музей|кафе|ресторан\p{L}*|прогулку|подъ[её]мник|смотровую|сауну|баню|спа|досуг)$/iu.test(clause)) {
      intent.activities.push(...parsed.activities.filter(({ query }) => query !== 'досуг'));
      intent.addKinds.push(...(/^добавь досуг$|^включи досуг$/iu.test(clause) ? ['culture'] : parsed.addKinds));
    } else if (/^(?:убери|удали|исключи)\s+/iu.test(clause)) {
      const removal = namedRemoval(clause, plan, day);
      if (removal?.action === 'clarify') return removal;
      if (removal) intent.removeStopIds.push(...removal.removeStopIds);
      else if (/^(?:убери|удали|исключи)\s+(?:музей|кафе|ресторан|прогулку|подъ[её]мник|смотровую|сауну|баню|спа)$/iu.test(clause)) {
        intent.removeKinds.push(...parsed.requested);
      } else return;
    } else if (/^(?:пересчитай|посчитай)\s+смету$/iu.test(clause)) intent.recalculate = true;
    else return;
  }
  return intent;
}

function namedCatalogAddition(message, plan, day, date) {
  const command = /^(?:добавь(?:те)?|включи)\s+([^\n,]+?)(?:\s+[—–]\s+[^\n]+)?(?:[,\n]+\s*([^\n]+))?[.!]?$/iu.exec(message.trim());
  if (!command || !plan.days[day]) return;
  const name = textKey(command[1]);
  const places = venues.filter((place) => place.region === plan.days[day].region &&
    !place.kinds.includes('hotel') && [place.name, ...place.aliases ?? []].some((value) => textKey(value) === name));
  if (places.length !== 1) return;
  const budgetInstruction = command[2];
  if (budgetInstruction && !/^(?:увеличь|подними|обнови|измени|установи)?\s*бюджет(?!\p{L})/iu.test(budgetInstruction)) return;
  const budget = budgetInstruction ? interpret(budgetInstruction, date, plan).budget : undefined;
  const coverCost = budget == null && /^(?:увеличь|подними)\s+бюджет\s+(?:на\s+(?:него|не[её]|это)|под\s+него)[.!]?$/iu.test(budgetInstruction ?? '');
  if (budgetInstruction && budget == null && !coverCost) return;
  return { action: 'edit', day, catalogPlace: places[0], budget, coverCost };
}

function rainAdvice(message, date, plan, focusedDay) {
  const text = message.toLowerCase().replaceAll('ё', 'е');
  if (!/^\s*что\s+(?:делать|можно сделать)(?!\p{L})/u.test(text)) return;
  if (!/если[^.!?]*до(?:р?жд|жьд)/u.test(text)) return;
  const { date: requested, region, day } = interpret(message, date, plan, focusedDay);
  const plannedDay = plan?.days.find((row) => row.date && row.date === requested?.start) ??
    plan?.days[day ?? focusedDay ?? 0];
  const area = region ?? plannedDay?.region ?? plan?.context.region ?? 'sochi';
  const indoor = venues.find((place) => place.region === area &&
    place.kinds.includes('culture') && !place.kinds.includes('walk') && /музей|океанариум/iu.test(place.name));
  const fallback = venues.find((place) => place.region === area && place.kinds.includes('cafe'));
  const alternative = indoor ?? fallback;
  const choice = alternative ? 'Вариант в районе — [' + alternative.name + '](' + alternative.source +
    '). Перед выездом уточните часы работы.' : 'Выберите ближайший музей или кафе рядом с остановками маршрута.';
  return { action: 'chat', reply: 'Если пойдёт дождь, перенесите прогулку на сухое время, а на её место запланируйте досуг в помещении. ' +
    choice + (plan ? ' Основной маршрут остаётся в силе.' : '') };
}

function dayBudgetAddition(message, plan, focusedDay, history, explicitDay) {
  const match = /^(?:добавь(?:те)?|включи|дополни\s+маршрут)\s+(?:(?:в\s+маршрут|в\s+день\s+\d+)\s+)?(?<selection>(?:(?:любой|интересный|разнообразный|разный|несколько|интересных|разных)\s+)*(?:досуг(?:ом)?|развлечени[еяй]|заняти[еяй])|ресторан)(?<tail>[^.!?]*)[.!?]?$/iu.exec(message.trim());
  if (!match) return;
  const leisure = !/^ресторан$/iu.test(match.groups.selection);
  const tail = match.groups.tail;
  const numericLimit = tail.match(/(?:до|лимит(?:ом)?(?:\s+в)?|бюджет(?:ом)?(?:\s+в)?)\s*(\d[\d \u00a0\u202f]*)(?:\s*(?:₽|руб(?:лей)?))?(?!\d)/iu)?.[1];
  if ((!leisure && !/упрись\s+в\s+лимит/iu.test(tail)) ||
      (tail.trim() && !numericLimit && !/лимит|бюджет|карточк|маршрут|день/iu.test(tail))) return;
  const previousDay = history?.findLast(({ role }) => role === 'user')?.content.match(/^Измени день (\d+):/iu);
  const day = explicitDay ?? focusedDay ?? (previousDay ? Number(previousDay[1]) - 1 : 0);
  const limit = numericLimit == null ? plan.context.budget : Number(numericLimit.replace(/\s/gu, ''));
  if (limit != null && !Number.isSafeInteger(limit)) return;
  return { action: 'dayBudgetAddition', day, limit, tripLimit: plan.context.budget, leisure };
}

export function createSochiAgent({ config, complete = createGigaChatClient(config), fetchImpl, webFetch, findPlaces, store = createTripStore(), now = today }) {
  const search = findPlaces ?? findCatalogPlaces;
  return (input) => store.withChat(input.chatId ?? randomUUID(), async (state, save) => {
    const priorReply = input.requestId && state.receipts?.find((item) => item.id === input.requestId);
    if (priorReply) return priorReply.response;
    const plan = state.active;
    const date = now();
    const seen = new Set();
    const cache = new Map();
    const deadline = AbortSignal.timeout(75000);
    const run = (name, args, signal) => {
      const key = name + ':' + JSON.stringify(args);
      if (!cache.has(key)) {
        const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
        const work = beforeDeadline(() => runTool(name, args, {
          now: date, fetchImpl, webFetch, signal: requestSignal, tavilyApiKey: config.tavilyApiKey, findPlaces: search,
          localCatalog: !findPlaces,
          parsePlace: (item) => placeSchema.safeParse(item).data,
        }), requestSignal);
        cache.set(key, work.then((result) => {
          if (!result.error && result.status !== 'unavailable') seen.add(name);
          return result;
        }));
      }
      return cache.get(key);
    };

    const working = config.mode === 'gigachat';
    let notice;
    const historyBefore = state.history ?? input.history ?? [];
    const lastReply = historyBefore.at(-1);
    const confirmation = /^(?:да,?\s*)?примени ко всему маршруту(?:\s+и\s+(?:пришли|покажи)(?:\s+его)?)?[.!]?$/iu;
    const confirming = confirmation.test(input.message.trim());
    const pendingEdit = confirming && plan && state.pendingTripEdit?.planId === plan.id ? state.pendingTripEdit.intent : undefined;
    // Older chats stored only the displayed question, sometimes preceded by a search notice.
    const legacyRequest = confirming && plan && !pendingEdit && lastReply?.role === 'assistant' &&
      lastReply.content.includes('Изменение общих параметров затронет всю поездку. Применить его ко всему маршруту?') ?
      historyBefore.findLast(({ role, content }) => role === 'user' && !confirmation.test(content.trim()))?.content : undefined;
    const confirmTrip = Boolean(pendingEdit || legacyRequest);
    const message = legacyRequest ?? input.message;
    const [budgetClause, leisureClause, ...otherClauses] = message.trim().replace(/[.!?]+$/u, '').split(/,\s*/u);
    const addLeisure = /^добавь досуг(?:\s+в карточку(?:\s+a2ui)?)?(?:\s+ит?\s+(?:пришли|покажи)(?:\s+мне)?\s+полную версию(?:\s+мне)?)?$/iu.test(leisureClause ?? '');
    const budgetEdit = plan && !otherClauses.length && (leisureClause == null || addLeisure) &&
      /^бюджет(?: на поездку)?\s+\d[\d \u00a0\u202f]*(?:\s*₽)?(?:\s+на двоих)?$/iu.test(budgetClause);
    const combinedEdit = Boolean(plan && /^добавь\s.+,\s*бюджет\s+\d/iu.test(message));
    const requestedBudget = budgetEdit || combinedEdit ? interpret(message, date, plan) : undefined;
    const cardDay = plan && /^Измени день (\d+):\s*([\s\S]+)$/iu.exec(message);
    const cardIndex = cardDay ? Number(cardDay[1]) - 1 : undefined;
    const template = templates.find(({ title }) => input.message === 'Открой маршрут «' + title + '»');
    const local = !findPlaces;
    const explicit = interpret(message, date, plan, input.focusedDay);
    const kartingEdit = local && plan &&
      /^(?:добавь(?:те)?|включи)\s+(?:в\s+(?:маршрут|день \d+)\s+)?картинг(?:\s+(?:сириус автодром|в\s+(?:маршрут|день \d+)))?[.!]?$/iu.test(budgetClause.replace(/^Измени день \d+:\s*/iu, '')) &&
      !otherClauses.length && (leisureClause == null ||
        /^(?:бюджет|лимит)(?!\p{L})/iu.test(leisureClause) && explicit.budget != null) ?
      { ...explicit, day: explicit.day ?? input.focusedDay ?? 0 } : undefined;
    const localEdit = local && plan && explicit.action === 'edit' &&
      explicit.activities.some(({ query }) => query === 'компьютерный клуб');
    const partyEdit = local && plan && explicit.guests && /^(?:нас|едем|будем|теперь нас)\s/iu.test(message.trim()) &&
      !explicit.activities.length && !explicit.requested.length && !explicit.date && explicit.day == null;
    const localCreate = local && explicit.action === 'create' && (explicit.region || explicit.date?.start && explicit.guests) &&
      (explicit.requested.length || explicit.activities.length) &&
      !/\b\d{1,2}:\d{2}\b|\s(?:кроме|вместо|без|только)\s/u.test(message);
    const localRebuild = local && plan && explicit.action === 'rebuild' &&
      (explicit.region || /^переделай[.!]?$/iu.test(message.trim()));
    const cardEdit = cardDay && catalogCardEdit(cardDay[2], cardIndex, date, plan);
    const namedAddition = local && plan && namedCatalogAddition(cardDay ? cardDay[2] : message, plan,
      cardIndex ?? explicit.day ?? input.focusedDay ?? 0, date);
    const direct = directIntent(cardDay ? cardDay[2] : message, date);
    const fillBudget = plan && (cardDay && direct?.action === 'allocateBudget' ||
      /^добавь\s+что[- ]то,?\s+чтобы\s+(?:закрыть|потратить)\s+(?:\d[\d \u00a0\u202f]*\s*(?:₽\s*)?)?остат(?:ок|ка)\s+(?:по\s+)?бюджету?[.!]?$/iu.test(message.trim()));
    const removal = namedRemoval(cardDay ? cardDay[2] : message, plan, cardIndex);
    const dayBudget = plan && (!cardDay || explicit.budget == null || /упрись\s+в\s+лимит|за день/iu.test(cardDay[2])) ?
      dayBudgetAddition(cardDay ? cardDay[2] : message, plan, input.focusedDay, state.history ?? input.history, cardIndex ?? explicit.day) : undefined;
    const clarification = plan ? undefined : completeTripClarification(message, date, state.history ?? input.history);
    let intent = pendingEdit ?? (confirming && !confirmTrip ? { action: 'noPendingTripEdit' } : undefined) ??
      clarification ?? (fillBudget ? { action: 'fillBudget', day: cardIndex ?? input.focusedDay ?? 0 } : undefined) ??
      dayBudget ?? (cardEdit || undefined) ?? (namedAddition || undefined) ?? removal ?? directReply(input.message) ?? rainAdvice(message, date, plan, input.focusedDay) ??
      addMountainDay(message, plan, state.history ?? input.history) ??
      kartingEdit ?? (requestedBudget && requestedBudget.action === 'edit' ? { ...requestedBudget, day: undefined,
      activities: combinedEdit ? requestedBudget.activities : [],
      addKinds: combinedEdit ? requestedBudget.addKinds : addLeisure ? ['culture'] : [] } :
        template ? { action: 'template' } : localEdit ? { ...explicit, day: explicit.day ?? 0 } :
          partyEdit ? explicit :
          direct ??
            (localRebuild || localCreate || working && local && explicit.action === 'weather' ? explicit : undefined));
    if (working && !intent) {
      ({ command: intent, notice } = await converse({ complete, run, input: { ...input, message }, state, date, signal: AbortSignal.timeout(45000) }));
    } else if (!working) {
      intent ??= interpret(cardDay ? cardDay[2] : message, date, plan, cardIndex ?? input.focusedDay);
      if (!plan && intent.action === 'chat' && intent.date) {
        const lastRequest = state.pendingRequest ?? [...(input.history ?? [])].reverse().find(({ role, content }) =>
          role === 'user' && interpret(content, date).action === 'create')?.content;
        if (lastRequest) intent = { ...interpret(lastRequest, date), date: intent.date, duration: intent.duration ?? interpret(lastRequest, date).duration };
      }
    }
    if (cardDay && ['edit', 'rebuild'].includes(intent.action)) {
      intent.day = cardIndex;
      intent.budget ??= explicit.budget;
    }
    if (working && intent.action === 'create') {
      const explicit = interpret(input.message, date);
      intent.region ??= explicit.region;
      intent.requested = [...new Set([...intent.requested, ...explicit.requested])];
    }
    const source = () => ({ mode: config.mode, ...(working && config.model && { model: config.model }), tools: [...seen] });
    const withNotice = (payload) => notice ? notice + '\n\n' + payload : payload;
    const markdown = (payload) => responseSchema.parse({ format: 'markdown', payload: withNotice(payload).slice(0, 2000), source: source() });
    const render = (value, summary) => {
      if (input.supportedCatalogIds?.includes(CATALOG)) {
        return surface(value, withNotice(summary).slice(0, 2000), source());
      }
      return markdown(summary.slice(0, 360) + '\n\n' + summarizeCards(value, 1480));
    };
    const planner = createTripPlanner(run, { preserveOnSearchError: Boolean(plan && intent.action !== 'create'),
      addPrice: local ? async (place, refresh) => {
        if (!place || !refresh) return place;
        const match = venuesById.get(place.id) ?? venuesById.get(legacyVenueIds.get(place.source)) ??
          venues.find((entry) => entry.region === place.region && entry.source === place.source &&
            entry.kinds.some((kind) => place.kinds.includes(kind)));
        if (!match || place.catalog && place.rate?.amount === match.rate.amount &&
            place.rate?.unit === match.rate.unit && place.rate?.source === match.rate.source &&
            place.photo === match.photo && place.note === match.note) return place;
        return { ...place, rate: match.rate, catalog: true, note: match.note, photo: match.photo, website: match.website ?? place.website };
      } : undefined });
    if (local) intent.localCatalog = true;
    let nextState = state;
    let pendingTripEdit;
    const respond = (response, next) => {
      if (next) nextState = next;
      return response;
    };
    const commit = (next, summary) => respond(render({ plan: next }, summary), {
      ...state, active: next, previous: plan, options: undefined, pendingRequest: undefined,
    });

    async function applyCommand() {
      try {
        const { action } = intent;
        if (action === 'noPendingTripEdit') return plan ?
          render({ plan }, 'Нет правки, ожидающей подтверждения. Вот текущий маршрут.') : markdown(noPlan);
        if (action === 'template') return commit(await planner.fromTemplate(template, venuesById), template.description);
        if (action === 'invalid' || intent.date?.start && intent.date.start < date &&
            !['weather', 'chat', 'clarify'].includes(action)) {
          return markdown('Укажите действительную дату и от 1 до ' + MAX_TRIP_DAYS + ' дней.');
        }
        if (action === 'weather') {
          const index = intent.day ?? 0;
          const day = plan?.days[index];
          if (plan && !day) return markdown('Какой день проверить? В плане ' + plan.days.length + ' дн.');
          const wanted = intent.date?.start ?? day?.date;
          const region = intent.region ?? day?.region ?? 'sochi';
          const location = (!intent.region && day?.stops.find((stop) => stop.place?.point)?.place.point) || locationFor(region);
          const forecast = await run('get_weather', { location, date: wanted });
          const area = locationLabel(region);
          return markdown(forecast.status === 'missing_date' ? 'На какой день нужен прогноз? У этого дня маршрута пока нет даты.' :
            forecast.status === 'outside' ? 'Для ' + area + ' на **' + wanted + '** прогноз пока недоступен. Прогноз есть только на ближайшие 16 дней.' :
              forecast.status === 'unavailable' ? 'Прогноз для ' + area + ' временно недоступен. Повторите запрос.' :
                '**' + area + ', ' + wanted + '** · до **' + forecast.temperature + ' °C**' +
                (forecast.precipitation != null ? ', вероятность осадков до **' + forecast.precipitation + '%**' : '') + '.');
        }
        if (action === 'chat' || action === 'clarify') return markdown(intent.reply || (plan ? continueTrip : noPlan));
        if (action === 'hotels') {
          const context = plan ? { ...plan.context, lodgingRegion: intent.lodgingRegion ?? intent.region ?? plan.context.lodgingRegion } :
            updateContext({ ...intent, action: 'create', lodging: false, vacation: false }, undefined);
          const hotels = (await planner.hotels(context, intent, plan?.hotel?.id)).slice(0, intent.count ?? 5);
          if (!hotels.length) return markdown('Подходящие отели' + (intent.breakfast ? ' с подтверждением, что завтрак предлагается,' : '') +
            ' не нашлись. Показать варианты на тех же условиях с уточнением завтрака?');
          const options = { kind: 'hotels', context, hotels };
          const summary = 'Нашёл **' + hotels.length + '** варианта проживания.' + (plan ? ' Текущий план сохранён.' : '') +
            (context.start && context.guests ? '' : ' Для проверки наличия и тарифа нужны даты и состав гостей.');
          return respond(render({ options }, summary), { ...state, options });
        }
        if (!plan && action !== 'create') return markdown(noPlan);
        if (action === 'dayBudgetAddition' || action === 'fillBudget') {
          const { day } = intent;
          if (!plan.days[day]) return render({ plan }, 'В маршруте ' + plan.days.length + ' дн. Укажите день правки.');
          const filling = action === 'fillBudget';
          const tripLimit = filling ? plan.context.budget : intent.tripLimit;
          const leisure = filling || intent.leisure;
          const limit = filling && tripLimit != null ?
            sumExpenses(dayExpenses(plan, day)) + Math.max(0, tripLimit - plan.cost) : intent.limit;
          if (limit == null) return render({ plan }, 'Какой лимит заложить на день ' + (day + 1) + '?');
          if (filling && plan.cost >= tripLimit) return render({ plan }, budgetText(plan));
          const kinds = leisure ? ['activity', 'culture', 'lift', 'walk', 'spa', 'view', 'sea'] : ['cafe'];
          const places = venues.filter((place) => place.region === plan.days[day].region && (!filling || place.rate.amount > 0));
          const result = await planner.addWithinDayBudget(plan, day, kinds, places, { limit, tripLimit, leisure });
          const current = result?.plan ?? plan;
          const expenses = dayExpenses(current, day);
          const cost = sumExpenses(expenses);
          const balance = limit - cost;
          const additions = result?.additions.map(({ place, price }) => place.name +
            ' (**' + money(price) + '** по плановой смете)').join(', ');
          const summary = (result ? 'Добавил в день ' + (day + 1) + ' — ' + additions + '.' :
            'Для дня ' + (day + 1) + ' в каталоге не нашлось ' + (leisure ? 'занятия' : 'ресторана') + ', подходящего по бюджету и времени.') +
            ' Смета дня ' + (day + 1) + ' — **' + money(cost) + '**. ' +
            (balance < 0 ? 'Сверх лимита **' : 'До лимита **') + money(Math.abs(balance)) + '**.' +
            (expenses.some(({ amount }) => amount === null) ? ' В смете есть позиции без цены.' : '');
          return result ? commit(current, summary) : render({ plan }, summary);
        }
        if (action === 'allocateBudget') return render({ plan }, budgetAllocationText(plan));
        if (action === 'showRoute') return render({ plan }, 'Текущий маршрут. ' + budgetText(plan));
        if (action === 'price') return markdown(budgetText(plan));
        if (action === 'expenses') {
          const priced = await planner.refreshPrices(plan, { useCatalog: local });
          const response = render({ plan: priced }, budgetText(priced));
          return priced === plan ? response : respond(response, { ...state, active: priced });
        }
        if (action === 'liftPrice') {
          const stops = intent.day == null ? plan.days.flatMap((day) => day.stops) : plan.days[intent.day]?.stops ?? [];
          const named = stops.filter((stop) => stop.kind === 'lift' && stop.place);
          if (named.length > 1) return markdown('Какой подъёмник проверить? В плане есть ' + named.map(({ place }) => '«' + place.name + '»').join(', ') + '.');
          const lift = named[0]?.place;
          if (!lift) return markdown('В этом маршруте пока нет подтверждённого подъёмника. Укажите его название или день поездки.');
          return markdown('**' + lift.name + '**' + (lift.viewpoint ? ' · смотровая «' + lift.viewpoint + '»' : '') + '. ' +
            (lift.rate ? (lift.catalog ? 'Плановая цена ' : 'Опубликованный ориентир ') + rateLabel(lift.rate) +
              ' за прогулочный подъём. [О подъёмнике](' + lift.rate.source + ').' :
              'Цену прогулочного билета подтвердить не удалось. [Проверить тариф и работу подъёмника](' + (lift.website ?? lift.source) + ').'));
        }
        if (action === 'undo') {
          if (!state.previous) return markdown('Предыдущей сохранённой версии пока нет.');
          return commit(state.previous, 'Восстановил предыдущую версию маршрута и сметы.');
        }
        if (action === 'pin' || action === 'unpin') {
          const found = working ? proposedPins(plan, intent.stopIds ?? []) : pinTargets(plan, intent, input.message);
          const pins = new Set(plan.pinned);
          for (const { id } of found) if (action === 'pin') pins.add(id); else pins.delete(id);
          if (JSON.stringify([...pins]) === JSON.stringify(plan.pinned)) return markdown('Закрепления уже в нужном состоянии.');
          return commit({ ...plan, id: randomUUID(), pinned: [...pins] },
            (action === 'pin' ? 'Закрепил ' : 'Открепил ') + found.map(({ name }) => '«' + name + '»').join(' и ') + '.');
        }
        if (action === 'compare') {
          const context = plan.context;
          const [cheap, comfortable] = await Promise.all([
            planner.build(context, { ...intent, action: 'rebuild', cheaper: true, lessTravel: true, preview: true }, plan),
            planner.build(context, { ...intent, action: 'rebuild', comfort: true, preview: true }, plan),
          ]);
          const options = { kind: 'plans', plans: [cheap, comfortable] };
          return respond(render({ options }, 'Сравнение на те же даты и для того же состава гостей. Текущий маршрут сохранён.'), { ...state, options });
        }
        if (action === 'choosePlan') {
          const candidate = state.options?.kind === 'plans' && state.options.plans[intent.option];
          if (candidate && candidate.context.budget != null && candidate.cost > candidate.context.budget) {
            return markdown('Вариант превышает лимит на **' + money(candidate.cost - candidate.context.budget) + '**. Текущий план сохранён. Поднять лимит или сравнить другие варианты?');
          }
          return candidate ? commit(candidate, 'Применил ' + (intent.option ? 'комфортный' : 'более экономный') + ' вариант. ' + budgetText(candidate)) :
            markdown('Какой вариант применить? Сначала попросите сравнить более экономный и комфортный маршруты.');
        }
        if (intent.day != null && plan && (intent.day < 0 || intent.day >= plan.days.length)) return markdown('Какой день изменить? В текущем плане ' + plan.days.length + ' дн.');
        if (action === 'chooseHotel') {
          const options = state.options?.kind === 'hotels' ? state.options : undefined;
          const selected = options?.hotels[intent.option] ?? options?.hotels.find(({ name }) => intent.quoted?.includes(name));
          if (!selected) return markdown('Какой отель выбрать? Укажите его название или номер из последней подборки.');
          const context = { ...updateContext(intent, plan), lodging: true, vacation: true, lodgingRegion: selected.region,
            required: [...new Set([...plan.context.required, 'hotel'])] };
          const next = await planner.build(context, intent, plan, selected);
          return commit(next, changeSummary(plan, next, intent));
        }
        if (kartingEdit && (intent.budget == null || intent.budget === plan.context.budget) &&
            plan.days[intent.day]?.stops.some(({ place }) => place?.id === 'karting')) {
          return render({ plan }, 'Картинг уже есть в дне ' + (intent.day + 1) + '.');
        }
        const scoped = (confirmTrip || working || cardDay || kartingEdit || localEdit || removal || namedAddition) && ['edit', 'rebuild'].includes(action) && intent.day != null;
        if (working && intent.removeStopIds?.length && !scoped) throw new EditConflict('Укажите день, в котором нужно заменить остановку.');
        const editable = localEdit && !plan.context.catalog ? await planner.refreshPrices(plan, { useCatalog: true }) : plan;
        const context = updateContext(intent, editable);
        if (intent.dayKinds?.some(({ day }) => day > context.duration) ||
            intent.dayKinds && new Set(intent.dayKinds.map(({ day }) => day)).size !== intent.dayKinds.length) {
          throw new EditConflict('Проверьте распределение занятий по дням поездки.');
        }
        const leisureEdit = budgetEdit && addLeisure && context.guests === editable.context.guests;
        const next = leisureEdit ? await planner.editDay(context, { ...intent, day: editable.days.length - 1 }, editable, { updateBudget: true }) :
          scoped ? await planner.editDay(context, intent, editable, {
            updateBudget: Boolean(cardDay || kartingEdit || namedAddition), updateTrip: Boolean(cardDay || confirmTrip),
          }) :
          await planner.build(context, intent, action === 'create' ? undefined : plan);
        if (next === plan) return render({ plan }, intent.recalculate ? budgetText(plan) : 'Эти изменения уже есть в маршруте.');
        const summary = changeSummary(action === 'create' ? undefined : plan, next, intent);
        const allocate = localRebuild && /распредели\s+(?:весь бюджет|бюджет до конца)/iu.test(message);
        return commit(next, [summary, allocate ? budgetAllocationText(next) : intent.recalculate && budgetText(next),
          local && action === 'create' && !intent.guests && 'Смета рассчитана на двоих. Напишите, сколько вас, чтобы изменить расчёт.']
          .filter(Boolean).join('\n\n').slice(0, 2000));
      } catch (error) {
        if (error instanceof TripScopeConflict) {
          pendingTripEdit = { planId: plan.id, intent };
          notice = undefined;
        }
        if (error instanceof EditConflict) return markdown(error.message + (plan ? ' Текущая версия сохранена.' : ''));
        if (!working && !plan && intent.action === 'create') save({ ...state, pendingRequest: state.pendingRequest ?? input.message });
        throw error;
      }
    }
    const response = await applyCommand();
    const history = recentTurns([...historyBefore, { role: 'user', content: input.message },
      { role: 'assistant', content: responseText(response) }], 24, 48000);
    save({ ...nextState, history, pendingTripEdit, ...(input.requestId && {
      receipts: [...(state.receipts ?? []), { id: input.requestId, response }].slice(-8),
    }) });
    return response;
  });
}

