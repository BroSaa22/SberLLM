import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, BedDouble, CalendarDays, ChevronDown, Clock3, Map as MapIcon, X } from 'lucide-react';
import { dayDate, estimatedExpenses, estimateLabel, kindLabels, locationLabel, mealNames, money, rateLabel } from '../shared/itinerary.mjs';

const RouteMap = lazy(() => import('./RouteMap.jsx'));
const dateLabel = (date) => new Date(date).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const plural = new Intl.PluralRules('ru');
const count = (value, names) => value + ' ' + names[plural.select(value)];
const daysCount = (value) => count(value, { one: 'день', few: 'дня', many: 'дней' });
const nightsCount = (value) => count(value, { one: 'ночь', few: 'ночи', many: 'ночей' });
const modes = { walk: 'пешком', transit: 'на общественном транспорте', car: 'на машине' };
const signed = (value, format) => (value > 0 ? '+' : value < 0 ? '−' : '') + format(Math.abs(value));
const roadTime = (plan) => plan.days.reduce((total, day) => total + (day.returnLeg?.minutes ?? 0) +
  day.stops.reduce((minutes, stop) => minutes + (stop.leg?.minutes ?? 0), 0), 0);
const unknownItems = (plan) => plan.expenses.filter(({ amount }) => amount === null);

function Source({ href, children }) {
  return href && <a className="fact-source" href={href} target="_blank" rel="noreferrer">{children}<ArrowUpRight size={13} /></a>;
}

function PlaceLink({ href, children }) {
  return href ? <a className="place-link" href={href} target="_blank" rel="noreferrer">{children}</a> : children;
}

function Price({ place, kind }) {
  if (!place) return null;
  if (place.catalog && place.rate) return <small className="catalog-price">
    {place.rate.amount ? '≈ ' + rateLabel(place.rate) : 'Бесплатно'}{kind === 'lift' && ' · прогулочный билет'}
  </small>;
  if (!place.rate && place.publishedRange) {
    const { basis, source } = place.publishedRange;
    const unit = { adult: 'за взрослого', average: 'на человека · средний чек', hourlyFrom: 'за час на одном ПК' }[basis] ?? 'за человека';
    return <small>{estimateLabel({ ...place.publishedRange, minimum: basis === 'hourlyFrom' })} {unit} <Source href={source}>Тарифы</Source></small>;
  }
  if (!place.rate) return <small>Цена уточняется <Source href={place.website ?? place.source}>Проверить цену</Source></small>;
  return <small>{place.rate.orientation ? 'Ориентир ' : ''}{rateLabel(place.rate)}{kind === 'lift' && ' · прогулочный билет'} <Source href={place.rate.source}>Тариф</Source></small>;
}

function Accommodation({ place, context, expense, onChoose }) {
  return <div className="stay-card">
    <div className="stay-main"><span className="trip-icon"><BedDouble size={19} /></span>
      <div className="stay-title"><h3>{place.name}</h3>
        <p>{locationLabel(place.region)} · {nightsCount(context.duration - 1)}{place.address && ' · ' + place.address}</p>
        <p>{place.rate?.includedBreakfast && expense?.amount != null ? 'Завтрак входит в подтверждённый тариф' :
          place.breakfast ? 'Завтрак предлагается. Условия уточняются.' : 'Условия завтрака уточняются'}</p>
        {(place.checkIn || place.checkOut) && <p>{[place.checkIn && 'Заезд с ' + place.checkIn, place.checkOut && 'Выезд до ' + place.checkOut].filter(Boolean).join(' · ')}</p>}
      </div>
    </div>
    <div className="stay-links">
      {expense?.amount != null ? <span>{money(expense.amount)} за весь срок <Source href={expense.source}>Тариф</Source></span> :
        <span>Тариф на весь срок и наличие уточняются{!context.start && ' · даты не указаны'}</span>}
      {expense?.amount == null && place.rate && <Price place={place} kind="hotel" />}
      <Source href={place.booking ?? place.website ?? place.source}>Жильё и условия бронирования</Source>
      {onChoose}
    </div>
  </div>;
}

function Totals({ plan, estimates = estimatedExpenses(plan) }) {
  const unknown = unknownItems(plan);
  const limit = plan.context.budget;
  const estimate = unknown.reduce((total, { id }) => {
    const price = estimates.get(id);
    if (!price) return total;
    return { from: total.from + price.from, to: total.to + price.to };
  }, { from: plan.cost, to: plan.cost });
  const hasEstimates = unknown.some(({ id }) => estimates.has(id));
  const partial = unknown.some(({ id }) => !estimates.has(id)) || plan.unresolvedActivities?.length > 0;
  return <div className="budget-totals">
    <div><small>{plan.context.catalog ? 'Плановая смета' : unknown.length || plan.unresolvedActivities?.length ? 'Предварительная смета' : 'Смета'}{plan.context.guests && ' · ' + plan.context.guests + ' чел.'}</small>
      <strong>{hasEstimates ? estimateLabel(estimate) : plan.expenses.some(({ amount }) => amount !== null) ?
        (plan.context.catalog ? '≈ ' : '') + money(plan.cost) : 'Итог уточняется'}</strong>
      {hasEstimates && partial && <small>По позициям с известной ценой</small>}</div>
    {limit !== undefined && (hasEstimates || partial && !plan.cost ? <div><small>Лимит бюджета</small><strong>{money(limit)}</strong>
      {partial && <small>Часть расходов ещё уточняется</small>}</div> :
      <div><small>{limit < plan.cost ? 'Превышение лимита' : unknown.length ? 'Остаётся на позиции без цены' : 'Остаток бюджета'}</small>
        <strong>{money(Math.abs(limit - plan.cost))}</strong><small>Лимит {money(limit)}</small></div>)}
  </div>;
}

function Budget({ plan, onCommand, pending }) {
  const estimates = estimatedExpenses(plan);
  const unpriced = unknownItems(plan).filter(({ id }) => !estimates.has(id)).length;
  const places = new Map(plan.days.flatMap(({ stops }) => stops.map(({ id, place }) => [id, place])));
  return <section className="budget" aria-label="Смета поездки">
    <Totals plan={plan} estimates={estimates} />
    <details className="cost-details">
      <summary>Подробная смета <ChevronDown size={16} /></summary>
      <dl className="expense-list">
        {plan.expenses.map(({ id, label, amount, source, note }) => {
          const estimate = amount === null ? estimates.get(id) : undefined;
          const place = places.get(id);
          const link = place?.catalog ? place.website ?? place.source : estimate?.source ?? source ?? place?.website ?? place?.source;
          return <div key={id}><dt><PlaceLink href={link}>{label}</PlaceLink>{note && !place?.catalog && <small>{note}</small>}</dt>
            <dd>{estimate ? estimateLabel(estimate) : amount === null ? 'Уточняется' : money(amount)}</dd></div>;
        })}
      </dl>
    </details>
    {unpriced > 0 && <p className="budget-note">Позиции без цены · {unpriced}</p>}
    {plan.context.lodging && (!plan.context.start || !plan.context.guests) && <p className="budget-note">Для тарифа отеля укажите даты поездки и число гостей.</p>}
    {onCommand && unpriced > 0 && <button className="card-action budget-refresh" type="button" disabled={pending}
      onClick={() => onCommand('Обнови цены')}>Обновить цены</button>}
  </section>;
}

function Travel({ leg }) {
  return <small className="travel-leg"><Clock3 size={14} /> ≈ {leg.minutes} мин {modes[leg.mode]} · {leg.distanceKm.toLocaleString('ru-RU')} км
    {leg.note && ' · ' + leg.note}</small>;
}

function Stop({ stop, included, pinned, openMap }) {
  const [hours] = stop.time.split(':').map(Number);
  const period = hours < 12 ? 'Утро' : hours < 18 ? 'День' : 'Вечер';
  return <li className="trip-stop">
    {stop.leg?.minutes > 0 && <Travel leg={stop.leg} />}
    <div className="trip-stop-head"><time>{period} · {stop.time}</time>{pinned && <small>Закреплено</small>}</div>
    <h4><PlaceLink href={stop.place?.website ?? stop.place?.source}>
      {stop.place?.name ?? mealNames[stop.meal] ?? kindLabels[stop.kind]}
    </PlaceLink></h4>
    <p>{stop.reason}</p>
    <p className="trip-stop-detail">{[stop.meal && mealNames[stop.meal], stop.place?.address, stop.duration + ' мин на месте'].filter(Boolean).join(' · ')}</p>
    <div className="trip-stop-facts">
      {stop.place && !stop.place.rate && !stop.place.publishedRange && !stop.place.hours && !included ?
        <small>Цена и часы уточняются</small> : <>
          {included ? <small>{included.note} <Source href={included.source}>Тариф</Source></small> : <Price place={stop.place} kind={stop.kind} />}
          {stop.place?.hours && <small>{stop.place.exactDate ? 'На дату' : 'Обычные часы'} {stop.place.hours}
            {' '}<Source href={stop.place.hoursSource ?? stop.place.source}>Часы</Source></small>}
        </>}
      {stop.place?.point && <button className="card-action" type="button" onClick={openMap}>На карте</button>}
    </div>
  </li>;
}

function TripMap({ plan, selected, onClose }) {
  const ref = useRef(null);
  const mapPlan = {
    days: plan.days.map((day) => ({
      date: day.key, area: locationLabel(day.region), stops: day.stops.filter((stop) => stop.place?.point)
        .map(({ id, time, place }) => ({ id, start: time, name: place.name, ...place.point })),
    })),
    accommodation: plan.hotel?.point ? { name: plan.hotel.name, ...plan.hotel.point } : undefined,
  };
  const [index, setIndex] = useState(selected.index);
  const [stop, setStop] = useState(selected.stop);
  useEffect(() => { ref.current.showModal(); }, []);
  return <dialog ref={ref} className="plan-map" aria-label="Карта маршрута" onClose={onClose} onClick={(event) => {
    if (event.target === event.currentTarget) ref.current.close();
  }}>
    <div className="plan-map-content">
      <header><h2>Карта маршрута</h2><button className="icon-button" type="button" aria-label="Закрыть карту" onClick={() => ref.current.close()}><X size={21} /></button></header>
      <label className="map-day-select">День маршрута
        <select value={index} onChange={(event) => { setIndex(Number(event.target.value)); setStop(undefined); }}>
          {plan.days.map((day, i) => <option value={i} key={day.key}>День {i + 1}{day.date && ' · ' + dateLabel(day.date)}</option>)}
        </select>
      </label>
      <Suspense fallback={<div className="map-viewport map-loading" role="status">Загружаю карту…</div>}>
        <RouteMap plan={mapPlan} index={index} activeStop={stop} onSelectStop={(day, id) => { setIndex(day); setStop(id); }} />
      </Suspense>
      <p className="budget-note">Линии показывают порядок остановок. Время в пути приблизительное. На карте видны точки с известными координатами.</p>
    </div>
  </dialog>;
}

export function Itinerary({ data: plan, onCommand, onDay, pending, initialDay }) {
  const { context } = plan;
  const themes = new Set([...context.required, ...plan.days.flatMap(({ stops }) =>
    stops.filter(({ place, meal }) => place && !meal).map(({ kind }) => kind))]);
  const [map, setMap] = useState(null);
  const [editing, setEditing] = useState(null);
  const [instruction, setInstruction] = useState('');
  const [expanded, setExpanded] = useState(() => new Set(initialDay != null ? [initialDay] : plan.days.length > 1 ? [] : [0]));
  const hasPoints = plan.days.some((day) => day.stops.some((stop) => stop.place?.point)) || plan.hotel?.point;
  const range = context.start ? dateLabel(context.start) + (context.duration > 1 ? ' — ' + dateLabel(dayDate(context.start, context.duration - 1)) : '') : '';
  return <section className="trip chat-trip" aria-label={context.vacation ? 'План отпуска' : 'Маршрут поездки'}>
    <header className="trip-heading">
      <span className="trip-icon"><CalendarDays size={20} /></span>
      <div><h2>{context.vacation ? 'План отпуска' : 'Маршрут'} · {daysCount(context.duration)}</h2>
        <p>{[context.origin === 'sobolevka' ? 'Из Соболевки' : locationLabel(context.lodgingRegion ?? context.region), range, context.lodging && nightsCount(context.duration - 1),
          context.guests && context.guests + ' чел.'].filter(Boolean).join(' · ')}</p></div>
      <div className="trip-controls">
        {hasPoints && <button className="map-trigger" type="button" onClick={() => setMap({ index: 0 })}><MapIcon size={16} /> Карта</button>}
      </div>
    </header>
    {themes.size > 0 && <ul className="trip-themes" aria-label="Темы поездки">
      {[...themes].map((kind) => <li key={kind}>{kindLabels[kind]}</li>)}
    </ul>}
    {plan.hotel && <Accommodation place={plan.hotel} context={context} expense={plan.expenses.find(({ id }) => id === 'lodging')} />}
    {plan.hotel && plan.pinned.includes(plan.hotel.id) && <p className="day-note">Отель закреплён</p>}
    <div className="plan-days">
      {plan.days.map((day, index) => {
        const photos = day.stops.flatMap(({ place }) => place?.photo ? [place] : []);
        const photo = photos.find((place) => place.photo !== '/photos/' + day.region + '.jpg') ?? photos[0];
        const showClubAction = context.catalog && day.region === 'esto' &&
          !plan.days.some(({ stops }) => stops.some(({ place }) => place?.aliases?.includes('компьютерный клуб')));
        return <section key={day.key} className="plan-day">
        <button type="button" className="day-toggle" aria-expanded={expanded.has(index)} aria-controls={plan.id + '-' + day.key}
          onClick={() => {
            const next = new Set(expanded);
            if (next.has(index)) next.delete(index);
            else { next.add(index); onDay?.(index); }
            setExpanded(next);
          }}>
          <span><strong>День {index + 1}{day.date && ' · ' + dateLabel(day.date)}</strong><small>{locationLabel(day.region)} · {day.title}</small></span>
          <ChevronDown size={17} />
        </button>
        <div id={plan.id + '-' + day.key} hidden={!expanded.has(index)}>
          {day.weather.status !== 'missing_date' && <p className="day-note">{day.weather.status === 'forecast' ?
            'До ' + day.weather.temperature + ' °C' + (day.weather.precipitation != null ? ' · осадки до ' + day.weather.precipitation + '%' : '') :
            day.weather.status === 'outside' ? 'Прогноза на эту дату пока нет' : 'Прогноз временно недоступен'}</p>}
          {plan.hotel && (index === 0 || index === plan.days.length - 1) && <p className="day-note">{index === 0 ?
            'Заезд · ' + (plan.hotel.checkIn ? 'с ' + plan.hotel.checkIn : 'время уточняется') :
            'Выезд · ' + (plan.hotel.checkOut ? 'до ' + plan.hotel.checkOut : 'время уточняется')}</p>}
          {day.note && <p className="day-note">{day.note}</p>}
          {photo && <figure className="itinerary-photo">
            <img src={photo.photo} alt="" loading="lazy" decoding="async" />
            <figcaption>{photo.photo === '/photos/' + day.region + '.jpg' ? locationLabel(day.region) + ' · фото района' : photo.name}</figcaption>
          </figure>}
          {onCommand && (editing === index ? <form className="day-edit" onSubmit={(event) => {
            event.preventDefault();
            if (!instruction.trim() || pending) return;
            onCommand('Измени день ' + (index + 1) + ': ' + instruction.trim());
            setInstruction('');
            setEditing(null);
          }}>
            <input aria-label={'Что изменить в дне ' + (index + 1)} placeholder="Например, добавь ПК-клуб и посчитай смету" maxLength={1400}
              value={instruction} onChange={(event) => setInstruction(event.target.value)} />
            <button type="submit" className="card-action" disabled={pending || !instruction.trim()}>Применить</button>
            <button type="button" className="card-action" onClick={() => setEditing(null)}>Отмена</button>
          </form> : <button type="button" className="card-action day-edit" disabled={pending} onClick={() => {
            setInstruction('');
            setEditing(index);
          }}>Изменить день</button>)}
          <ol className="itinerary-stops">{day.stops.filter((stop) => stop.place || stop.meal).map((stop) => {
            const row = plan.expenses.find(({ id }) => id === stop.id);
            return <Stop key={stop.id} stop={stop} included={row?.note === 'Включён в тариф отеля' ? row : undefined}
              pinned={plan.pinned.includes(stop.id)} openMap={() => setMap({ index, stop: stop.id })} />;
          })}</ol>
          {onCommand && showClubAction && <div className="day-footer">
            <button type="button" className="card-action" disabled={pending}
              onClick={() => onCommand('Измени день ' + (index + 1) + ': добавь ПК-клуб и пересчитай смету')}>Добавить ПК-клуб</button>
          </div>}
          {day.returnLeg?.minutes > 0 && <div className="day-footer"><span>{plan.hotel ? 'Обратно к отелю' : 'Возвращение в Соболевку'}</span><Travel leg={day.returnLeg} /></div>}
        </div>
      </section>;
      })}
    </div>
    {plan.missing.length > 0 && <ul className="missing-activities">
      {plan.missing.map(({ kind, reason }) => <li key={kind}><strong>{kindLabels[kind]}</strong> · {reason}</li>)}
    </ul>}
    {plan.unresolvedActivities?.length > 0 && <p className="day-note">Пока не удалось подтвердить место для этих пожеланий: {plan.unresolvedActivities.join(', ')}.</p>}
    <Budget plan={plan} onCommand={onCommand} pending={pending} />
    {map && <TripMap plan={plan} selected={map} onClose={() => setMap(null)} />}
  </section>;
}

export function TripOptions({ data, onCommand, pending }) {
  if (data.kind === 'hotels') return <section className="trip chat-trip" aria-label="Варианты отелей">
    <h2>Варианты отелей</h2>
    <ol className="option-list">{data.hotels.map((hotel, index) => <li key={hotel.id}>
      <Accommodation place={hotel} context={data.context} onChoose={onCommand && <button className="card-action" type="button" disabled={pending}
        onClick={() => onCommand('Выбери отель «' + hotel.name + '»')}>Выбрать вариант {index + 1}</button>} />
    </li>)}</ol>
  </section>;
  const [cheap, comfortable] = data.plans;
  return <section className="trip chat-trip" aria-label="Сравнение маршрутов">
    <h2>Сравнение маршрутов</h2>
    <p className="budget-note">Разница по учтённым расходам {signed(comfortable.cost - cheap.cost, money)} · по оценённым переездам {signed(roadTime(comfortable) - roadTime(cheap), (value) => value + ' мин')}.</p>
    <div className="comparison">{data.plans.map((plan, index) => <section key={plan.id}>
      <h3>{index ? 'Комфортнее' : 'Экономнее'}</h3>
      <Totals plan={plan} />
      <p>Переезды ≈ {roadTime(plan)} мин по участкам с координатами</p>
      {plan.hotel && <p>Отель «{plan.hotel.name}»</p>}
      <ol>{plan.days.map((day) => <li key={day.key}>{locationLabel(day.region)} · {day.stops.filter((stop) => !stop.meal && stop.place).map(({ place }) => place.name).join(', ') || day.title}</li>)}</ol>
      <p>{unknownItems(plan).length ? 'Уточнить: ' + unknownItems(plan).map(({ label }) => label).join(', ') : 'Все позиции учтены в смете'}</p>
      {onCommand && <button type="button" className="card-action" disabled={pending}
        onClick={() => onCommand(index ? 'Выбираю комфортный' : 'Выбираю вариант подешевле')}>Выбрать</button>}
    </section>)}</div>
  </section>;
}

