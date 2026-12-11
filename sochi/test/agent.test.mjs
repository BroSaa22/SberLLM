import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CATALOG, readPlan, responseSchema, VERSION } from '../shared/contract.mjs';
import { itinerarySchema, money } from '../shared/itinerary.mjs';
import { createSochiAgent } from '../server/agent.mjs';
import { createApp } from '../server/index.mjs';
import { createPlaceSearch } from '../server/place-search.mjs';
import { createTripStore } from '../server/store.mjs';
import { runTool, toolDefinitions } from '../server/tools.mjs';
import { fixtureSearch, fixtureWeather, TEST_DATE } from '../test-support/fixtures.mjs';

const weekend = 'Собери два дня в Эсто-Садке: подъёмник, красивые виды и уютное кафе.';
const holiday = 'Собери отпуск на четыре дня на двоих в Эсто-Садке: отель, питание и досуг. Бюджет 40 000 ₽';
const move = 'Подними бюджет до 50 000 ₽ и перенеси отель в Адлер. Один день в горах оставь';
const alternatives = 'Покажи два других отеля с завтраком';
const selectHotel = 'Выбери второй отель и удешеви третий день';

function setup(options = {}, chatId = randomUUID()) {
  const agent = createSochiAgent({ config: { mode: 'demo' }, findPlaces: fixtureSearch(),
    fetchImpl: fixtureWeather, now: () => TEST_DATE, ...options });
  return (message, extra) => agent({ message, chatId, history: [], supportedCatalogIds: [CATALOG], ...extra });
}
function plan(result) {
  assert.equal(result.format, 'a2ui', JSON.stringify(result.payload));
  const value = readPlan(result.payload);
  assert.ok(itinerarySchema.safeParse(value).success);
  return value;
}
const optionsOf = (result) => result.payload.messages?.[2].updateDataModel.value.options;
const normalized = (value) => value.replace(/[\u00a0\u202f]/gu, ' ');

test('karting and the trip budget are saved together on the first day edit', async () => {
  const ask = setup({
    config: { mode: 'gigachat' }, findPlaces: undefined,
    complete: async () => assert.fail('the catalog edit must work without the provider'),
  });
  const original = plan(await ask('Открой маршрут «Стадионы и скорость»'));
  const updated = plan(await ask('Измени день 1: добавь картинг, бюджет теперь 10000'));
  assert.equal(updated.context.budget, 10000);
  assert.equal(updated.cost, 8700);
  assert.deepEqual(updated.days[0].stops.filter(({ place }) => place?.id !== 'karting').map(({ id }) => id),
    original.days[0].stops.map(({ id }) => id));
  assert.equal(updated.days[0].stops.filter(({ place }) => place?.id === 'karting').length, 1);
  assert.deepEqual(plan(await ask('добавь картинг в маршрут')), updated);
});

test('karting can be added to a route with an existing trip budget', async () => {
  const ask = setup({ findPlaces: undefined });
  await ask('Открой маршрут «Стадионы и скорость»');
  await ask('бюджет на поездку 10000');
  const updated = plan(await ask('добавь картинг в маршрут'));
  assert.equal(updated.context.budget, 10000);
  assert.equal(updated.cost, 8700);
  assert.ok(updated.days[0].stops.some(({ place }) => place?.id === 'karting'));
});

test('a chat stuck in the old confirmation loop can apply its original edit', async () => {
  const store = createTripStore();
  const chatId = randomUUID();
  const ask = setup({
    config: { mode: 'gigachat' }, findPlaces: undefined, store,
    complete: async () => assert.fail('recover the original card instruction from history'),
  }, chatId);
  await ask('Открой маршрут «Стадионы и скорость»');
  const reply = 'Веб-поиск Tavily сейчас недоступен. Актуальные сведения подтвердить не удалось.\n\n' +
    'Изменение общих параметров затронет всю поездку. Применить его ко всему маршруту? Текущая версия сохранена.';
  await store.withChat(chatId, (state, save) => save({ ...state, history: [
    { role: 'user', content: 'Измени день 1: добавь картинг, бюджет теперь 10000' },
    { role: 'assistant', content: reply },
    { role: 'user', content: 'примени ко всему маршруту' },
    { role: 'assistant', content: reply },
  ] }));
  const updated = plan(await ask('примени ко всему маршруту и пришли его'));
  assert.equal(updated.context.budget, 10000);
  assert.equal(updated.cost, 8700);
  assert.ok(updated.days[0].stops.some(({ place }) => place?.id === 'karting'));
  assert.deepEqual(plan(await ask('примени ко всему маршруту')), updated);
});

test('a confirmed day edit reuses the saved command and preserves the selected day', async () => {
  const store = createTripStore();
  const chatId = randomUUID();
  let calls = 0;
  const ask = setup({
    config: { mode: 'gigachat' }, findPlaces: undefined, store,
    complete: async () => {
      assert.equal(++calls, 1);
      return { content: JSON.stringify({ action: 'edit', day: 1, addKinds: ['cafe'],
        parameters: { budget: { value: 10000, quote: 'бюджет теперь 10000' } } }) };
    },
  }, chatId);
  const original = plan(await ask('Открой маршрут «Стадионы и скорость»'));
  const prompt = await ask('Добавим ещё одно кафе в первый день, бюджет теперь 10000');
  assert.match(prompt.payload, /Применить его ко всему маршруту\?/u);
  await store.withChat(chatId, (state) => assert.deepEqual(state.active, original));
  const updated = plan(await ask('примени ко всему маршруту'));
  assert.equal(updated.context.budget, 10000);
  assert.equal(updated.days[0].stops.length, original.days[0].stops.length + 1);
  assert.equal(updated.cost, 9700);
  assert.deepEqual(plan(await ask('примени ко всему маршруту')), updated);
});

test('date and guest clarification builds A2UI without another provider call', async () => {
  let calls = 0;
  const ask = setup({
    config: { mode: 'gigachat', model: 'GigaChat-test' },
    findPlaces: undefined,
    now: () => '2026-12-11',
    complete: async () => {
      assert.equal(++calls, 1, 'clarification must not call GigaChat again');
      return { content: 'Сколько человек едет и на какой день (12 или 13 декабря)?' };
    },
  });
  const first = await ask('привет, хочу отдохнуть на выходных, сходить в баню, на массаж и ресторан, бюджет 15000');
  assert.equal(first.format, 'markdown');
  const route = plan(await ask('12 декабря, один человек'));
  assert.equal(route.context.start, '2026-12-12');
  assert.equal(route.context.guests, 1);
  assert.equal(route.context.budget, 15000);
  assert.deepEqual(route.unresolvedActivities, []);
  assert.ok(route.days[0].stops.some(({ kind, place }) => kind === 'spa' && place));
  assert.ok(route.days[0].stops.some(({ activity }) => activity === 'Массаж'));
  assert.ok(route.days[0].stops.some(({ kind, place }) => kind === 'cafe' && place));
  assert.ok(route.days[0].stops.every(({ place }) => place?.id !== 'matsesta'));
  const allocation = await ask('потрать бюджет до конца');
  assert.deepEqual(plan(allocation), route);
  assert.match(normalized(allocation.payload.summary), /Учтённые расходы и резервы — 15 000 ₽/u);
  assert.match(allocation.payload.summary, /Резерв на остальные расходы/u);
  assert.equal(calls, 1);
});

test('solo Saturday route preserves dates, budget and activities when changing district', async () => {
  const ask = setup({
    config: { mode: 'gigachat' }, findPlaces: undefined,
    now: () => '2026-12-11',
    complete: async () => assert.fail('an explicit itinerary can be assembled locally'),
  });
  const original = plan(await ask('Привет, хочу отдохнуть на выходных, сходить в баню, на массаж и ресторан, бюджет 15000, один человек в субботу завтра'));
  assert.equal(original.context.region, 'sochi');
  const allocation = await ask('центр сочи, распредели бюджет до конца');
  assert.match(normalized(allocation.payload.summary), /Учтённые расходы и резервы — 15 000 ₽/u);
  const moved = plan(await ask('собери день дагомыс + ресторан'));
  const revised = plan(await ask('переделай'));
  for (const route of [moved, revised]) {
    assert.equal(route.context.start, '2026-12-12');
    assert.equal(route.context.guests, 1);
    assert.equal(route.context.budget, 15000);
    assert.ok(route.cost <= 15000);
    assert.deepEqual(route.unresolvedActivities, []);
    assert.deepEqual(route.days[0].stops.map(({ activity, kind }) => activity ?? kind), ['spa', 'Массаж', 'cafe']);
    assert.ok(route.days[0].stops.every(({ place }) => place.region === 'dagomys'));
  }
});

test('Dagomys catalog supports gaming, tea and a restaurant in one route', async () => {
  const ask = setup({ findPlaces: undefined, now: () => '2026-12-11' });
  const route = plan(await ask('Собери на завтра в Дагомысе комп-клуб, чайную и ресторан на двоих, бюджет 6000'));
  assert.equal(route.context.guests, 2);
  assert.deepEqual(route.unresolvedActivities, []);
  assert.deepEqual(route.days[0].stops.map(({ activity, kind }) => activity ?? kind), ['Компьютерный клуб', 'Чайная', 'cafe']);
  assert.ok(route.cost <= 6000);
});

test('spa, massage and food can be planned in each catalog district', async () => {
  for (const [region, location] of Object.entries({
    sochi: 'в центре Сочи', adler: 'в Адлере', sirius: 'в Сириусе',
    polyana: 'в Красной Поляне', esto: 'в Эсто-Садке', dagomys: 'в Дагомысе',
  })) {
    const ask = setup({ findPlaces: undefined, now: () => '2026-12-11' });
    const route = plan(await ask('Собери на завтра ' + location + ' спа, массаж и ресторан на двоих, бюджет 50000'));
    assert.equal(route.context.region, region);
    assert.deepEqual(route.unresolvedActivities, [], region);
    assert.deepEqual(route.days[0].stops.map(({ activity, kind }) => activity ?? kind), ['spa', 'Массаж', 'cafe'], region);
    assert.ok(route.days[0].stops.every(({ place }) => place.region === region), region);
  }
});

test('two undated days preserve required activities and unspecified fields in demo mode', async () => {
  const ask = setup();
  const result = await ask(weekend);
  const original = plan(result);
  assert.equal(result.source.mode, 'demo');
  assert.equal(original.context.duration, 2);
  for (const key of ['start', 'budget', 'guests', 'transport']) assert.equal(original.context[key], undefined);
  assert.deepEqual(original.missing, []);
  assert.equal(original.days[0].stops.find((stop) => stop.kind === 'lift').place.viewpoint, 'Верхняя панорама');
  assert.ok(original.days[0].stops.some((stop) => stop.kind === 'cafe'));
  const answer = await ask('И сколько стоит подняться на ту смотровую?');
  assert.equal(answer.format, 'markdown');
  assert.match(normalized(answer.payload), /1 800 ₽.*https:\/\/example.test/u);
  const edited = plan(await ask('На второй день хочу меньше ходить, кафе оставь'));
  assert.deepEqual(edited.days[0], original.days[0]);
  assert.match(edited.days[1].note, /сгруппированы/u);
});

test('vacation context survives a hotel shortlist, selection, restart and undo', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sochi-test-'));
  const chatId = randomUUID();
  try {
    let ask = setup({ store: createTripStore(directory) }, chatId);
    const original = plan(await ask(holiday));
    assert.equal(original.days.length, 4);
    assert.equal(original.context.budget, 40000);
    assert.equal(original.context.guests, 2);
    const moved = plan(await ask(move));
    assert.equal(moved.hotel.region, 'adler');
    assert.equal(moved.context.budget, 50000);
    assert.equal(moved.days.filter(({ region }) => region === 'esto').length, 1);
    const options = optionsOf(await ask(alternatives));
    assert.equal(options.hotels.length, 2);
    assert.equal(options.context.budget, 50000);
    assert.equal(options.context.guests, 2);
    assert.equal(plan(await ask('Покажи смету')).hotel.id, moved.hotel.id);
    ask = setup({ store: createTripStore(directory) }, chatId);
    const selected = plan(await ask(selectHotel));
    assert.equal(selected.hotel.id, options.hotels[1].id);
    assert.equal(selected.context.budget, 50000);
    assert.notDeepEqual(selected.days[1].stops[0].leg, moved.days[1].stops[0].leg);
    const pricing = await ask('Сколько теперь выходит на двоих?');
    assert.equal(pricing.format, 'markdown');
    assert.match(pricing.payload, /Предварительная смета/u);
    assert.ok(pricing.payload.includes(money(selected.cost)));
    assert.ok(pricing.payload.includes(money(50000 - selected.cost)));
    assert.ok(pricing.payload.includes(selected.hotel.name));
    assert.deepEqual(plan(await ask('Верни предыдущий вариант')), JSON.parse(JSON.stringify(moved)));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('pin, rebuild, budget conflict, unpin, option comparison and undo', async () => {
  const store = createTripStore();
  const ask = setup({ store, findPlaces: fixtureSearch({ quoteHotels: true }) });
  const first = plan(await ask(holiday.replace('40 000', '65 000') + '. Даты 2026-12-20 — 2026-12-23'));
  assert.equal(first.expenses.find(({ id }) => id === 'lodging').amount, 27000);
  const spaDay = first.days.findIndex((day) => day.stops.some((stop) => stop.kind === 'spa' && stop.place));
  assert.ok(spaDay >= 0);
  const pins = plan(await ask('Закрепи отель и баню'));
  assert.equal(pins.pinned.length, 2);
  const rebuild = plan(await ask('Пересобери отпуск: меньше переездов'));
  assert.deepEqual(rebuild.pinned, pins.pinned);
  assert.equal(rebuild.hotel.id, pins.hotel.id);
  const conflict = await ask('Снизь бюджет до 10 000 ₽, но отель оставь');
  assert.equal(conflict.format, 'markdown');
  assert.match(conflict.payload, /превышает лимит.*Текущая версия сохранена/u);
  const released = plan(await ask('Открепи баню'));
  assert.deepEqual(released.pinned, [first.hotel.id]);
  const comparison = optionsOf(await ask('Покажи вариант дешевле и вариант комфортнее'));
  assert.equal(comparison.kind, 'plans');
  assert.deepEqual(comparison.plans[0].context, comparison.plans[1].context);
  assert.equal(plan(await ask('Покажи смету')).id, released.id);
  const comfortable = plan(await ask('Выбираю комфортный'));
  assert.equal(comfortable.id, comparison.plans[1].id);
  assert.deepEqual(plan(await ask('Верни предыдущий вариант')), released);
});

test('search failure is retryable, and duplicate requests do not create an extra version', async () => {
  let fail = false;
  const ask = setup({ findPlaces: fixtureSearch({ fail: () => fail }) });
  const before = plan(await ask(holiday));
  const requestId = randomUUID();
  fail = true;
  await assert.rejects(ask('Пересобери весь отпуск: меньше переездов, больше моря', { requestId }), /Поиск временно недоступен/u);
  assert.equal(plan(await ask('Покажи смету')).id, before.id);
  fail = false;
  const success = await ask('Пересобери весь отпуск: меньше переездов, больше моря', { requestId });
  assert.deepEqual(await ask('Пересобери весь отпуск: меньше переездов, больше моря', { requestId }), success);
  assert.equal(plan(await ask('Верни предыдущий вариант')).id, before.id);
});

test('replacing a stop, retaining an explicit budget and adding a night', async () => {
  const ask = setup();
  const before = plan(await ask(holiday));
  const revised = plan(await ask('Убери канатку во второй день и добавь спа'));
  assert.deepEqual(revised.days[0], before.days[0]);
  assert.ok(revised.days[1].stops.some((stop) => stop.kind === 'spa'));
  assert.ok(!revised.days[1].stops.some((stop) => stop.kind === 'lift'));
  const longer = plan(await ask('Добавь ещё одну ночь, общий бюджет оставь прежним'));
  assert.equal(longer.days.length, 5);
  assert.equal(longer.context.budget, before.context.budget);
});

test('weather status avoids network for absent and distant dates and shows forecast by day', async () => {
  let calls = 0;
  const fetchImpl = (...args) => { calls++; return fixtureWeather(...args); };
  const ask = setup({ fetchImpl });
  await ask(weekend);
  assert.match((await ask('Какая погода во второй день?')).payload, /нет даты/u);
  assert.match((await ask('Какая погода в Адлере 2027-03-01?')).payload, /прогноз пока недоступен/u);
  assert.equal(calls, 0);
  assert.match((await ask('Какая погода в Эсто-Садке 2026-12-12?')).payload, /12 °C/u);
  assert.equal(calls, 1);
  const location = { lat: 43.68, lng: 40.2 };
  assert.deepEqual(await runTool('get_weather', { location, date: TEST_DATE }, { now: TEST_DATE, fetchImpl: () => { throw Error('offline'); } }),
    { status: 'unavailable', date: TEST_DATE });
});

const genericPlace = ({ id, name, region = 'esto', lat = 43.686, lng = 40.264, amount = 1250 }) => ({
  id, name, region, kinds: ['activity'], point: { lat, lng }, source: 'https://example.test/venue/' + id,
  rate: { amount, unit: 'person', source: 'https://example.test/venue/' + id },
});

test('one message updates party and costs and adds a named activity only to the intended day', async () => {
  const search = fixtureSearch();
  const ask = setup({ findPlaces: (args) => args.kinds.includes('activity') ? Promise.resolve({ status: 'ok', places: [
    genericPlace({ id: 'wrong', name: 'Аквапарк «Галактика»' }), genericPlace({ id: 'volna', name: 'Аквапарк «Волна»' }),
  ] }) : search(args) });
  const original = plan(await ask(weekend));
  const answer = await ask('посчитай бюджет на двоих, еще мы хотим в аквапарк волна');
  const next = plan(answer);
  assert.equal(next.context.guests, 2);
  assert.equal(next.context.budget, undefined);
  assert.deepEqual(next.days[0], original.days[0]);
  assert.equal(next.days[1].stops.find(({ activity }) => activity).place.id, 'volna');
  assert.equal(next.expenses.find(({ label }) => label.includes('Волна')).amount, 2500);
  assert.match(answer.payload.summary, /Пересчитал смету.*Добавил/u);
});

test('the planner recovers from an incomplete model reply and resolves a proposal following prose', async () => {
  const search = fixtureSearch();
  const name = 'Ceramics studio';
  let completions = 0;
  const ask = setup({ config: { mode: 'gigachat', model: 'GigaChat-test' },
    findPlaces: (args) => args.kinds.includes('activity') ?
      Promise.resolve({ status: 'ok', places: [genericPlace({ id: 'studio', name })] }) : search(args),
    complete: async () => ({ role: 'assistant', content: ++completions === 1 ? '<search_web>цены</search_web>' :
      '<answer>\nI suggest a ceramics workshop.\n' + JSON.stringify({ action: 'create',
      parameters: { region: { value: 'esto', quote: 'Esto-Sadok' }, guests: { value: 7, quote: 'never said this' } },
      activities: [{ label: 'Ceramics', query: 'ceramics workshop', name }],
    }) + '\n</answer>' }),
  });
  const route = plan(await ask('Plan a ceramics workshop in Esto-Sadok'));
  assert.equal(completions, 2);
  assert.equal(route.context.guests, undefined);
  assert.deepEqual(route.days[0].stops.map(({ place }) => place.name), [name]);
});

test('Sobolevka route keeps activities and budget when a later date replaces Saturday', async () => {
  const first = 'живем в соболевке, придумай отдых на двоих на эту субботу, бюджет 10000, хочется массаж, компьютерный клуб, баня/сауна и ресторан';
  const search = fixtureSearch();
  const findPlaces = (args) => args.kinds.includes('activity') ? Promise.resolve({ status: 'ok', places: [genericPlace({
    id: args.query.includes('массаж') ? 'massage' : 'gaming', name: args.query, region: 'sochi', lat: 43.585, lng: 39.735,
  })] }) : search(args);
  const ask = setup({ findPlaces });
  const saturday = plan(await ask(first));
  assert.equal(saturday.context.start, '2026-12-12');
  assert.equal(saturday.context.origin, 'sobolevka');
  const sunday = plan(await ask('с утра до вечера 13 декабря'));
  assert.equal(sunday.context.start, '2026-12-13');
  assert.equal(sunday.context.guests, 2);
  assert.equal(sunday.context.budget, 10000);
  assert.equal(sunday.days.length, 1);
  assert.deepEqual(sunday.days[0].stops.map(({ activity, kind }) => activity ?? kind).sort(), ['cafe', 'spa', 'Компьютерный клуб', 'Массаж']);
  assert.ok(sunday.days[0].returnLeg);
  const recovered = plan(await setup({ findPlaces })('с утра до вечера 13 декабря', { history: [{ role: 'user', content: first }] }));
  assert.equal(recovered.context.budget, 10000);
  assert.equal(recovered.context.start, '2026-12-13');
});

test('unverified activities have no scheduled time or expense line, and an unknown total is not zero', async () => {
  const ask = setup({ findPlaces: async () => ({ status: 'empty', places: [] }) });
  const original = plan(await ask(weekend));
  assert.ok(original.days.every(({ stops }) => !stops.length));
  assert.deepEqual(original.expenses, []);
  const next = plan(await ask('посчитай бюджет на двоих, еще мы хотим в аквапарк волна'));
  assert.deepEqual(next.unresolvedActivities, ['Аквапарк Волна']);
  assert.ok(next.days.every(({ stops }) => !stops.length));
  const budget = await ask('Сколько выходит?');
  assert.match(budget.payload, /Итог пока не определён/u);
  assert.doesNotMatch(budget.payload, /0 ₽/u);
});

test('Internet adapter turns public source tags and supplied lift endpoints into grounded places', async () => {
  let requests = 0;
  const fetcher = async (url) => {
    requests++;
    assert.match(url.searchParams.get('data'), /aerialway/u);
    return Response.json({ elements: [
      { type: 'way', id: 1, tags: { name: 'Линия', aerialway: 'gondola' },
        geometry: [{ lat: 43.68, lon: 40.26 }, { lat: 43.685, lon: 40.265 }] },
      { type: 'node', id: 2, lat: 43.68, lon: 40.26, tags: { name: 'Нижняя', aerialway: 'station', ele: '500' } },
      { type: 'node', id: 3, lat: 43.685, lon: 40.265, tags: { name: 'Верхняя', aerialway: 'station', ele: '1700' } },
      { type: 'node', id: 4, lat: 43.6851, lon: 40.265, tags: { name: 'Смотровая', tourism: 'viewpoint' } },
      { type: 'node', id: 5, lat: 43.6801, lon: 40.26, tags: { name: 'Кафе', amenity: 'cafe', opening_hours: 'Mo-Su 09:00-20:00' } },
    ] });
  };
  const lookup = createPlaceSearch({ fetcher });
  const args = { region: 'esto', kinds: ['lift', 'view', 'cafe'], limit: 10 };
  const found = await lookup(args);
  assert.equal(found.status, 'ok');
  assert.equal(found.places[0].upperStation, 'Верхняя');
  assert.equal(found.places[0].viewpoint, 'Смотровая');
  assert.equal(found.places[0].point.lat, 43.68);
  assert.equal(found.places[0].source, 'https://www.openstreetmap.org/way/1');
  assert.equal(found.places.find(({ name }) => name === 'Кафе').hours, 'Mo-Su 09:00-20:00');
  await lookup(args);
  assert.equal(requests, 1);
});

test('a venue website suggested by the model must confirm both its name and locality', async () => {
  const search = createPlaceSearch({ fetcher: async () => Response.json({ features: [] }),
    readPage: async () => '<title>Аквапарк Volna — официальный сайт</title><p>Адрес: Эстосадок, Горная улица, 3.</p><p>На 1 человека 1&nbsp;500–4&nbsp;250 ₽</p>',
  });
  const args = { region: 'esto', kinds: ['activity'], query: 'аквапарк Волна', expectedName: 'Волна',
    officialUrl: 'https://example.test/contacts', limit: 8 };
  const result = await search(args);
  assert.equal(result.places[0].name, 'Волна');
  assert.equal(result.places[0].source, args.officialUrl);
  assert.equal(result.places[0].rate, undefined);
  assert.deepEqual(result.places[0].publishedRange, { from: 1500, to: 4250, source: args.officialUrl });
  assert.deepEqual((await search({ ...args, region: 'adler' })).places, []);
  assert.deepEqual((await search({ ...args, officialUrl: 'https://127.0.0.1/' })).places, []);
});

test('public snapshots and the old place route are disabled, and legacy messages still validate', async (t) => {
  const app = createApp({ config: { mode: 'demo' }, findPlaces: fixtureSearch(), now: () => TEST_DATE });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise((resolve) => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const chatId = randomUUID();
  const post = (message) => fetch(base + '/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chatId, message, supportedCatalogIds: [CATALOG] }) }).then((response) => response.json());
  assert.ok(plan(await post(weekend)));
  assert.match((await post('Дай ссылку на этот план')).payload, /Публичные ссылки на маршруты отключены/u);
  assert.equal((await fetch(base + '/api/shared/' + 'a'.repeat(32))).status, 404);
  assert.equal((await fetch(base + '/api/places')).status, 404);
  assert.deepEqual(toolDefinitions.map(({ function: call }) => call.name), ['search_web', 'get_weather', 'search_catalog']);

  const date = '2026-12-12';
  const leg = { minutes: 0, walkMinutes: 0, mode: 'walk' };
  const legacy = { origin: 'esto', base: 'Эсто-Садок', party: 2, budget: 8000, cost: 0, interests: [], transport: 'walk',
    days: [{ date, title: 'Горы', area: 'Эсто-Садок', stops: [{ id: 'place-1', name: 'Старый маршрут', lat: 43.68,
      lng: 40.26, description: 'Сохранённая остановка', cost: 0, duration: 60, start: '10:00', leg }],
    rain: null, cost: 0, travelMinutes: 0, walkMinutes: 0, weather: { date, status: 'outside' }, returnLeg: leg }] };
  const surfaceId = 'legacy';
  assert.ok(responseSchema.safeParse({ format: 'a2ui', source: { mode: 'demo', tools: ['find_places'] }, payload: { summary: 'Старый план', messages: [
    { version: VERSION, createSurface: { surfaceId, catalogId: CATALOG } },
    { version: VERSION, updateComponents: { surfaceId, components: [
      { id: 'root', component: 'TripWorkspace', children: ['map', 'days', 'budget', 'revision'] },
      ...[['map', 'RouteMap'], ['days', 'DayCards'], ['budget', 'BudgetSummary']].map(([id, component]) => ({ id, component, plan: { path: '/plan' } })),
      { id: 'revision', component: 'RebuildDay', action: { event: { name: 'rebuild_day' } } },
    ] } },
    { version: VERSION, updateDataModel: { surfaceId, path: '/', value: { plan: legacy } } },
  ] } }).success);
});

