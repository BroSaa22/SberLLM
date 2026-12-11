import { MAX_TRIP_DAYS } from '../shared/catalog.mjs';
import { dayDate } from '../shared/itinerary.mjs';

const months = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const numbers = { один: 1, одну: 1, два: 2, две: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7 };
const regional = {
  esto: /эсто[\s-]*сад|роза хутора?|роз[уеы] хутор/u, adler: /адлер/u, sirius: /сириус/u,
  polyana: /красн\p{L}*\s+полян/u, dagomys: /дагомыс/u, sochi: /сочи|соболевк/u,
};
const kindPatterns = {
  lift: /канат|подъемник/u, view: /смотров|панорам|вид(?:ы|ами|овая|ов)(?!\p{L})|красив\p{L}*\s+вид/u,
  cafe: /кафе|ресторан|кофейн|поесть/u, hotel: /отел|гостиниц|жиль|проживан|апартамент/u,
  spa: /(?:^|[^\p{L}])спа(?!\p{L})|бан[яиюье]|банн|саун|хамм?ам|попариться/u, sea: /мор[еяю]|пляж|набережн/u,
  culture: /музе|выстав|театр|под крышей/u, walk: /прогул|погуля|(?<!\p{L})парк|экотроп/u,
};
export const matchingKinds = (value) => Object.keys(kindPatterns).filter((kind) => kindPatterns[kind].test(value));
const regionOf = (value) => Object.entries(regional).map(([region, expression]) => [region, value.search(expression)])
  .filter(([, index]) => index >= 0).sort((a, b) => a[1] - b[1])[0]?.[0];

const calendar = (year, month, day) => {
  const result = [year, String(month).padStart(2, '0'), String(day).padStart(2, '0')].join('-');
  const timestamp = Date.parse(result);
  return Number.isFinite(timestamp) && dayDate(result, 0) === result ? result : undefined;
};

export function readDates(text, now) {
  const iso = text.match(/\b20\d{2}-\d{2}-\d{2}\b/g);
  if (iso) return { start: calendar(...iso[0].split('-')), end: calendar(...iso.at(-1).split('-')) };
  const names = months.join('|');
  const range = text.match(new RegExp('(\\d{1,2})\\s*(?:(' + names + ')\\s*)?(?:по|до|[-–—])\\s*(\\d{1,2})\\s*(' + names + ')(?:\\s+(20\\d{2}))?', 'u'));
  const single = text.match(new RegExp('(\\d{1,2})\\s*(' + names + ')(?:\\s+(20\\d{2}))?', 'u'));
  if (range || single) {
    const startMonth = months.indexOf(range?.[2] ?? range?.[4] ?? single[2]) + 1;
    const endMonth = range ? months.indexOf(range[4]) + 1 : startMonth;
    const roll = Number(endMonth < startMonth);
    const statedYear = range?.[5] ?? single?.[3];
    let year = Number(statedYear ?? now.slice(0, 4)) - (statedYear ? roll : 0);
    if (!statedYear && calendar(year, startMonth, (range ?? single)[1]) < now) year++;
    return { start: calendar(year, startMonth, (range ?? single)[1]), end: calendar(year + roll, endMonth, range?.[3] ?? single[1]) };
  }
  const offset = /послезавтра/u.test(text) ? 2 : /завтра/u.test(text) ? 1 : /сегодня/u.test(text) ? 0 : undefined;
  if (offset !== undefined) return { start: dayDate(now, offset) };
  const weekdays = [/воскресень[ею]/u, /понедельник/u, /вторник/u, /сред[ау]/u, /четверг/u, /пятниц[ау]/u, /суббот[ау]/u];
  const weekday = weekdays.findIndex((expression) => expression.test(text));
  if (weekday >= 0) return { start: dayDate(now, (weekday - new Date(now).getUTCDay() + 7) % 7) };
}

const dayPatterns = [/перв(?:ый|ого|ом|ому)/u, /втор(?:ой|ого|ом|ому)/u, /трет(?:ий|ьего|ьем|ьему)/u,
  /четверт/u, /пят/u, /шест/u, /седьм/u];
const getDayIndex = (text) => {
  const match = text.match(/день\s+([1-9]\d*)|([1-9]\d*)[-‑ ]?(?:й|ый|м)?\s+д(?:ень|не)|(\p{L}+)\s+д(?:ень|не|ня)/u);
  if (!match) return;
  if (match[1] || match[2]) return Number(match[1] ?? match[2]) - 1;
  const index = dayPatterns.findIndex((pattern) => pattern.test(match[3]));
  return index < 0 ? undefined : index;
};
const getOrdinal = (text) => {
  const index = dayPatterns.findIndex((pattern) => pattern.test(text));
  const digit = text.match(/(?:вариант|отель)\s*№?\s*([1-5])/u)?.[1];
  return digit ? Number(digit) - 1 : index < 0 ? undefined : index;
};

function readBudget(text) {
  const clause = text.match(/(?:бюджет|лимит)\p{L}*[^,.!?]{0,40}/u)?.[0];
  if (!clause || /оставь прежним|тот же|без изменени/u.test(clause)) return;
  const match = clause.match(/(\d+(?:[ \u00a0\u202f]\d{3})*)(?:[,.](\d{1,2}))?\s*(тыс|[кk](?!\p{L})|руб|₽)?/u);
  if (!match) return;
  return Math.round(Number(match[1].replace(/\s/gu, '') + (match[2] ? '.' + match[2] : '')) * (/тыс|[кk]/u.test(match[3] ?? '') ? 1000 : 1));
}

export function interpret(message, now, plan, focusedDay) {
  const links = [...message.matchAll(/https:\/\/[^\s<>()«»]+/giu)].map(([link]) => link.replace(/[,.!?;]+$/u, ''));
  const text = message.replace(/https:\/\/[^\s<>()«»]+/giu, ' ').toLowerCase().replaceAll('ё', 'е');
  const region = regionOf(text);
  const lodgingPart = text.match(/(?:жить|жиль\p{L}*|отел\p{L}*|гостиниц\p{L}*)\s+(?:поближе\s+)?(?:в|у|возле|рядом)\s+[^.,!]+/u)?.[0]?.split(' вместо ')[0];
  const lodgingRegion = lodgingPart && (regionOf(lodgingPart) ?? (/мор/u.test(lodgingPart) ? 'adler' : undefined));
  const date = readDates(text, now);
  const counter = '(\\d{1,2}|' + Object.keys(numbers).join('|') + ')';
  const nights = text.match(new RegExp(counter + '\\s+ноч(?:ь|и|ей)', 'u'))?.[1];
  const dayCount = text.match(new RegExp(counter + '\\s+д(?:ня|ней|ень)(?!\\p{L})', 'u'))?.[1];
  const extendNights = /добав|продл|еще/u.test(text) && Boolean(nights || dayCount);
  let duration = nights ? (numbers[nights] ?? Number(nights)) + Number(!extendNights) : dayCount ? numbers[dayCount] ?? Number(dayCount) : undefined;
  // «Один день в горах оставь» allocates a day within the saved trip.
  const mountainDay = /(?:один|1)\s+день\s+в\s+гор|день\s+в\s+гор\p{L}*\s+(?:остав|сохран)/u.test(text);
  if (plan && mountainDay && !date && !extendNights) duration = undefined;
  if (date?.start && date.end && date.start !== date.end) duration = Math.round((Date.parse(date.end) - Date.parse(date.start)) / 86400000) + 1;
  const guests = Number(text.match(/(\d{1,2})\s+(?:человек|гост|взросл)/u)?.[1] ??
    text.match(/(?:нас|будем)\s+(\d{1,2})(?!\d|\s*[:.,]\d)/u)?.[1]) ||
    (/вдвоем|двоих|нас\s+(?:все еще\s+)?двое/u.test(text) ? 2 : /втроем|троих|нас трое/u.test(text) ? 3 :
      /вчетвером|четверых|нас четверо/u.test(text) ? 4 : /один (?:гость|человек)(?!\p{L})|еду од(?:ин|на)|соло/u.test(text) ? 1 : undefined);
  const budget = readBudget(text);
  const transport = /только пешком|без транспорта/u.test(text) ? 'walk' : /без машины|без авто|на транспорте|автобус|электричк/u.test(text) ?
    'transit' : /на машине|на авто/u.test(text) ? 'car' : undefined;
  const requested = matchingKinds(text);
  const day = getDayIndex(text) ?? (/(?:этот|этом|выбранный|выбранном)\s+д(?:ень|не)|меньше ход|меньше пеш/u.test(text) ? focusedDay : undefined);
  const quoted = [...message.matchAll(/«([^»]+)»|"([^"]+)"/gu)].map((match) => match[1] ?? match[2]);
  const keepKinds = matchingKinds(text.match(/(?:оставь|сохрани|не меняй)[^,.!?]*/u)?.[0] ?? '');
  const removeKinds = matchingKinds(text.match(/(?:убери|исключи|замени)[^,.!?]*?(?=\s+и\s+добав|\s+на\s+|[,!.?]|$)/u)?.[0] ?? '');
  const addKinds = matchingKinds(text.match(/(?:добавь|включи|замени.{0,50}\sна|хочу)[^,.!?]*/u)?.[0] ?? '');
  const desire = text.match(/(?:хочется|хотим|хочу|добавь|включи)\s+([^.!?]+)/u)?.[1];
  const namedActivities = [
    [/массаж/u, 'Массаж', 'массаж'],
    [/комп(?:ьютерн)?\p{L}*\s*[- ]\s*клуб|пк[ -]+клуб|кибер(?:спортивн\p{L}*\s+клуб|клуб)/u, 'Компьютерный клуб', 'компьютерный клуб'],
    [/чай(?:н\p{L}*\s+(?:клуб|дом|церемон)|ная|ную|ной)|чаепити/u, 'Чайная', 'чайная'],
    [/бильярд/u, 'Бильярд', 'бильярд'],
    [/картинг/u, 'Картинг', 'картинг'],
  ];
  const addedActivities = namedActivities.flatMap(([pattern, label, query]) => pattern.test(text) &&
    !pattern.test(text.match(/(?:убери|исключи)\s+[^,.!?]+/u)?.[0] ?? '') ? [{ label, query, day }] : []);
  const activities = [...addedActivities, ...(desire ?? '').split(/[,;]|\s+и\s+/u).map((part) => part.trim().replace(/^в досуг\s+|^(?:в|на)\s+/u, ''))
    .filter((part) => part.length >= 2 && part.length <= 100 && !matchingKinds(part).length && part !== 'отдохнуть на выходных' && !/\d|^(?:день|ноч|еще|бюджет|меньше|поменьше|больше|подешевле|посчитай|рассчитай|пересчитай|сохрани|оставь|покажи)/u.test(part))
    .filter((part) => !readDates(part, now) && !/^(?:один человек|нас\s|вдвоем|втроем|вчетвером)/u.test(part) &&
      !namedActivities.some(([pattern]) => pattern.test(part)))
    .map((part) => {
      if (/^(?:возможно\s+)?дендрарий$/u.test(part)) {
        return { label: 'Дендрарий', query: 'Дендрарий', name: 'Дендрарий', day };
      }
      const lowerName = part.match(/«([^»]+)»/u)?.[1] ?? part.match(/^аквапарк\s+([^»]+)$/u)?.[1];
      const name = lowerName ? quoted.find((value) => value.toLowerCase().replaceAll('ё', 'е') === lowerName) ??
        lowerName[0].toUpperCase() + lowerName.slice(1) : undefined;
      const title = lowerName ? part.replace(lowerName, name) : part;
      return { label: title[0].toUpperCase() + title.slice(1), query: part, name, day };
    })].slice(0, 8);
  const differences = {
    lessWalking: /меньше ход|меньше пеш|сократи.{0,20}(?:ход|пеш)/u.test(text),
    lessTravel: /меньше переезд|сократи.{0,18}переезд/u.test(text),
    cheaper: /удешев|дешевле|подешевле|снизь.{0,20}бюджет|сократи.{0,18}расход/u.test(text),
    moreSea: /больше моря/u.test(text),
  };
  const common = { region, lodgingRegion, date, duration, extendNights, budget, guests, transport, requested, day, quoted,
    keepKinds, removeKinds, addKinds, mountainDay, ...differences,
    origin: /(?:живем|живу|старт|выезд|начинаем).{0,16}соболевк/u.test(text) ? 'sobolevka' : undefined,
    activities, sourceLink: links.length === 1 && links[0].length <= 220 ? links[0] : undefined,
    recalculate: /посчитай|рассчитай|пересчитай|сколько\s+выйдет/u.test(text),
    breakfast: /завтрак/u.test(text), nearSea: /рядом с морем|ближе к морю|возле моря/u.test(text),
    count: /(?:два|две|2)\s+друг/u.test(text) ? 2 : 3 };
  if (date && !date.start || duration != null && (duration < 1 || duration > MAX_TRIP_DAYS)) return { ...common, action: 'invalid' };
  if (/^(?:верни|восстанови|отмени).{0,30}(?:предыдущ|верси|правк)/u.test(text)) return { ...common, action: 'undo' };
  if (/погод|прогноз|температур/u.test(text) && !/собери|пересобери/u.test(text)) return { ...common, action: 'weather' };
  if (!activities.length && /^(?:а |и )?(?:сколько|какая цена|какая стоимость|почем)|^что по (?:ценам|бюджету)/u.test(text))
    return { ...common, action: /подъем|смотров|канат|билет/u.test(text) ? 'liftPrice' : 'price' };
  if (/смет[ау]|разбивк\p{L}*\s+расход/u.test(text) && /^покажи|^дай|^открой/u.test(text))
    return { ...common, action: 'expenses' };
  if (/^открепи/u.test(text)) return { ...common, action: 'unpin' };
  if (/^закрепи/u.test(text)) return { ...common, action: 'pin' };
  if (/(?:покажи|сравни|предложи).*(?:дешевле|подешевле|бюджетный).*(?:комфорт|удобнее)/u.test(text))
    return { ...common, action: 'compare' };
  if (/(?:выбираю|выбери|примени|беру).*(?:подешевле|дешевый|комфорт)/u.test(text) && !/отел/u.test(text))
    return { ...common, action: 'choosePlan', option: /комфорт/u.test(text) ? 1 : 0 };
  if (requested.includes('hotel') && /(?:выбираю|выбери|возьми|беру|замени)/u.test(text) && !lodgingRegion) {
    const hotelClause = text.split(/\s+и\s+(?:удешеви|измени|поменяй|обнови)/u)[0];
    const option = getOrdinal(hotelClause);
    if (option !== undefined || quoted.length) return { ...common, action: 'chooseHotel', option };
  }
  if (requested.includes('hotel') && /^(?:покажи|найди|подбери|посоветуй|предложи)/u.test(text) && !/отпуск|маршрут|досуг/u.test(text))
    return { ...common, action: 'hotels' };
  if (plan && (/пересобери|перестрой|^переделай[.!]?$/u.test(text) && plan.days.length === 1 ||
      region && /^(?:собери|составь)\s+(?:мне\s+)?день(?!\p{L})/u.test(text) ||
      region && /распредели\s+(?:весь бюджет|бюджет до конца)/u.test(text)) && (day == null || /весь|отпуск/u.test(text)))
    return { ...common, action: 'rebuild' };
  if (plan && (budget !== undefined || guests || transport || lodgingRegion || date || extendNights || activities.length ||
      /убери|добавь|замени|оставь|перенеси|измени|пересобери/u.test(text) || differences.lessWalking || differences.cheaper))
    return { ...common, action: 'edit' };
  if (/собери|составь|придумай|запланируй|спланируй|маршрут|отпуск|куда сходить|выходн(?:ые|ых|ым)/u.test(text) || date && (requested.length || activities.length))
    return { ...common, action: 'create', vacation: /отпуск|проживан|питание/u.test(text) || requested.includes('hotel'),
      lodging: requested.includes('hotel') || /отпуск/u.test(text) && !/без (?:отел|жиль|проживан)/u.test(text) };
  return { ...common, action: 'chat' };
}

export function completeTripClarification(message, now, history) {
  const [request, reply] = recentTripTurn(history);
  if (!request || !reply.includes('?') ||
      !/день|дат[ауые]|число/u.test(reply) || !/человек|сколько вас|одного|гост/u.test(reply)) return;

  const text = message.toLowerCase().trim();
  const dateAndGuests = new RegExp(
    '^(?:на )?(?:\\d{1,2}\\s+(?:' + months.join('|') + ')(?:\\s+20\\d{2})?|20\\d{2}-\\d{2}-\\d{2})' +
    '[, ]+\\s*(?:нас\\s+)?(?:один человек|[1-9]\\d?\\s+человек(?:а)?|вдвоем|втроем|вчетвером)[.!]?$', 'u');
  if (!dateAndGuests.test(text.replaceAll('ё', 'е'))) return;

  const clarification = interpret(message, now);
  const initial = interpret(request, now);
  if (initial.action !== 'create' || clarification.action === 'invalid' ||
      !clarification.date?.start || !clarification.guests ||
      (!initial.requested.length && !initial.activities.length)) return;

  return { ...initial, date: clarification.date, guests: clarification.guests };
}

function recentTripTurn(history) {
  const [request, reply] = history?.slice(-2) ?? [];
  if (request?.role === 'user' && reply?.role === 'assistant') return [request.content, reply.content.toLowerCase()];
  return [];
}

export function directReply(message) {
  const text = message.trim().toLowerCase().replaceAll('ё', 'е');
  if (/^(?:а\s+)?(?:кто ты|что (?:ты|вы) (?:можешь|можете|умеешь|умеете)(?: делать)?|какие у тебя возможности)[.!?\s]*$/u.test(text)) {
    return { action: 'chat', reply: 'Я SOCHI.AI, помощник по отдыху в Большом Сочи. Подберу места и досуг, составлю или обновлю маршрут, рассчитаю смету и проверю прогноз погоды.' };
  }
  if (/^(?:а\s+)?(?:кто (?:твой разработчик|разработчик(?: sochi\.ai)?|тебя (?:создал|разработал))|кто разработал sochi\.ai)[.!?\s]*$/u.test(text)) {
    return { action: 'chat', reply: 'Я SOCHI.AI. В чате нет подтверждённых сведений о разработчике сервиса.' };
  }
  if (/^(?:какой\s+|текущий\s+|актуальный\s+)?курс\s+(?:доллара|евро|валют[ы]?)\s*(?:(?:к|в)\s+рубл\p{L}*|(?:сейчас|сегодня))*[?.!\s]*$/u.test(text)) {
    return { action: 'chat', reply: 'Я помогаю с отдыхом в Большом Сочи. Могу рассчитать расходы на поездку в рублях.' };
  }
  if (/^(?:пожалуйста[, ]+)?(?:(?:дай|пришли|создай|сгенерируй)\s+(?:мне\s+)?ссылку\s+на|поделись|как поделиться)\s+(?:(?:этот|этим|текущий|текущим)\s+)?(?:план(?:ом)?|маршрут(?:ом)?)[.!?\s]*$/u.test(text)) {
    return { action: 'chat', reply: 'Публичные ссылки на маршруты отключены.' };
  }
  if (/^(?:а\s+)?(?:когда|в каком году)\s+/u.test(text) &&
      /(?:основан|создан|откры[лт])/u.test(text) &&
      /музей\s+(?:истории\s+)?красной\s+поляны/u.test(text)) {
    return { action: 'chat', reply: 'Музей истории Красной Поляны основан в **1960 году** при школе № 65. [Документ школы](https://65.sochi-schools.ru/wp-content/uploads/2025/02/Programma-vospitaniya-SOSH-65-2024-2025-skan.pdf#page=11)' };
  }
}

export function directIntent(message, now) {
  const text = message.trim().toLowerCase().replaceAll('ё', 'е').replace(/\s+/gu, ' ');
  if (/^(?:потрать (?:весь бюджет|бюджет до конца)|(?:рассчитай|распредели) (?:весь бюджет|бюджет до конца))[.!?\s]*$/u.test(text)) {
    return { action: 'allocateBudget' };
  }
  if (/^(?:обнови цены|пересчитай смету|покажи смету)[.!?\s]*$/u.test(text)) return { action: 'expenses' };
  if (/^(?:пришли|покажи|выведи)\s+(?:(?:это|маршрут|план)\s+)?в\s+(?:формате\s+)?a2ui[.!?]*$/u.test(text)) return { action: 'showRoute' };
  if (/^(?:пришли|покажи)\s+(?:текущий\s+)?маршрут(?:\s+с\s+[^.!?]+\s+в списке)?[.!?]*$/u.test(text)) return { action: 'showRoute' };
  if (/^\/[a-z][\w-]*\s*$/u.test(text)) {
    return { action: 'chat', reply: 'В этом чате можно составить маршрут по Сочи, подобрать места или изменить готовый план.' };
  }
  if (/^(?:собери|составь)\s+маршрут\s+\d{1,2}\s*[-–—]\s*\d{1,2}\s+\p{L}+(?:\s+20\d{2})?\s+на\s+(?:двоих|троих|четверых|\d{1,2}\s+человек)\s+(?:в|на)\s+(?:сочи|адлере|сириусе|дагомысе|эсто[ -]садке|красной поляне),?\s+бюджет\s+\d+(?:[ \u00a0\u202f]\d{3})*(?:\s*(?:₽|рублей))?[.!]?$/u.test(text)) {
    const intent = interpret(message, now);
    if (intent.action === 'invalid' || intent.date?.end && intent.region) return intent;
  }
  if (!/^(?:пожалуйста[, ]+)?(?:спланируй|запланируй|составь|собери)\s/u.test(text) ||
      !/(?<!\p{L})(?:на весь день|на целый день)(?!\p{L})/u.test(text)) return;
  const intent = interpret(message, now);
  if (intent.action !== 'create' || !intent.region || !intent.date?.start ||
      (intent.duration ?? 1) !== 1 || intent.lodging || !intent.requested.length ||
      /(?:не|без|вместо|кроме|только)\s|\d{1,2}:\d{2}/u.test(text)) return;
  return { ...intent, duration: 1, fullDay: true, restaurant: /ресторан/u.test(text) };
}

