import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, BedDouble, CalendarDays, ChevronDown, Clock3, CloudRain, Map as MapIcon, Pin, RotateCcw, Sun, X } from 'lucide-react';
import { mealLabels, readPlan, venueLabels } from '../shared/contract.mjs';
import { conditions, temperature } from '../shared/weather.mjs';

const RouteMap = lazy(() => import('./RouteMap.jsx'));
const rubles = new Intl.NumberFormat('ru-RU');
const dayLabel = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const plural = new Intl.PluralRules('ru');
const nightLabels = { one: 'ночь', few: 'ночи', many: 'ночей', other: 'ночей' };
const transportNames = { transit: 'на транспорте', walk: 'пешком', car: 'на машине' };
const expenseLabels = { lodging: 'Проживание', meals: 'Питание', sights: 'Досуг', transport: 'Переезды', tickets: 'Билеты и трансфер', reserve: 'Резерв' };
export const money = (value) => rubles.format(value) + ' ₽';

const dateLabel = (date) => dayLabel.format(new Date(date));

function price(visit) {
  if (visit.costUnknown) return 'Цена уточняется';
  if (!visit.cost) return 'Бесплатно';
  const approximate = visit.estimate || ['dining', 'hookah'].includes(visit.venueKind);
  return (approximate ? '≈ ' : '') + money(visit.cost);
}

function BudgetSummary({ plan }) {
  const unknown = plan.days.some(({ stops }) => stops.some(({ costUnknown }) => costUnknown));
  const approximate = plan.expenses || plan.days.some(({ stops }) => stops.some((stop) => price(stop).startsWith('≈')));
  const prefix = approximate ? '≈ ' : '';
  return <section className="budget" aria-label="Бюджет поездки">
    <div className="budget-totals">
      <div><small>{unknown ? 'Известные расходы' : 'Итого на всю компанию'}</small><strong>{prefix + money(plan.cost)}</strong></div>
      <div><small>Остаток бюджета</small><strong>{prefix + money(plan.budget - plan.cost)}</strong></div>
    </div>
    {plan.expenses && <dl className="expense-list">
      {Object.entries(plan.expenses).filter(([id, value]) => value || ['lodging', 'meals', 'sights', 'transport'].includes(id))
        .map(([id, value]) => <div key={id}><dt>{expenseLabels[id]}</dt><dd>{money(value)}</dd></div>)}
    </dl>}
    <p className="budget-note">{plan.expenses ? 'Оценка на всю поездку' : 'Переезды оплачиваются отдельно'} · Лимит {money(plan.budget)}</p>
  </section>;
}

function Stay({ plan, actions, pending }) {
  const hotel = plan.accommodation;
  const pinned = plan.pinned?.includes(hotel.id);
  return <section className="stay-card" aria-label="Проживание">
    <div className="stay-main">
      <span className="trip-icon"><BedDouble size={20} /></span>
      <div className="stay-title"><h3>{hotel.name}</h3>
        <p>{hotel.nights} {nightLabels[plural.select(hotel.nights)]} · {hotel.rooms} {hotel.rooms === 1 ? 'номер' : 'номера'}{hotel.address && ' · ' + hotel.address}</p></div>
      <strong className="stay-price">≈ {money(hotel.cost)}</strong>
    </div>
    <div className="stay-links">
      {hotel.source ? <a href={hotel.source} target="_blank" rel="noreferrer">Проверить тариф и наличие <ArrowUpRight size={14} /></a> : <span>Тариф примерный · наличие уточняется</span>}
      {actions && <button className="card-action" type="button" aria-pressed={Boolean(pinned)} disabled={pending} onClick={() => actions('pin', hotel.id, undefined, hotel.name)}>
        <Pin size={14} /> {pinned ? 'Отель закреплён' : 'Закрепить отель'}
      </button>}
    </div>
    {plan.alternatives?.length > 0 && <details className="stay-alternatives">
      <summary>Другие варианты проживания <ChevronDown size={16} /></summary>
      {plan.alternatives.map(({ accommodation, delta, reason }) => <div className="stay-option" key={accommodation.id}>
        <div><strong>{accommodation.name}</strong><small>{reason} · ≈ {money(accommodation.cost)}</small>
          {accommodation.source && <a href={accommodation.source} target="_blank" rel="noreferrer">Проверить тариф и наличие <ArrowUpRight size={13} /></a>}</div>
        <span>{delta === 0 ? 'Без доплаты' : delta > 0 ? '+' + money(delta) : '−' + money(-delta)}</span>
        {actions && <button className="card-action" type="button" disabled={pending || pinned} onClick={() => actions('hotel', accommodation.id, undefined, accommodation.name)}>Выбрать</button>}
      </div>)}
    </details>}
  </section>;
}

const travelPhotos = {
  sochi: { title: 'Морской вокзал Сочи', stop: 'port', file: 'Marine_Station_(Sochi).jpg', author: 'Asostar', version: '4.0' },
  adler: { title: 'Черноморское побережье Адлера', file: 'Адлер_(Сочи),_Черноморское_побережье,_РФ.JPG', author: 'Texmon', version: '4.0' },
  sirius: { title: 'Променад Олимпийского парка', file: 'Promenade_in_Adler.jpg', author: 'SKas', version: '4.0' },
  esto: { title: 'Склоны Розы Хутор', stop: 'esto-rosa-lift', file: 'RosaKhutor2013.jpg', author: 'Sergei Kazantsev', version: '3.0' },
  polyana: { title: 'Мзымта в Красной Поляне', file: 'Krasnaya_Polyana_Mzymta_River_P5020308_2200.jpg', author: 'Alexxx1979', version: '4.0' },
  dagomys: { title: 'Пляж Дагомыса после шторма', file: 'Dagomys_Plyazh_posle_shtorma.jpg', author: 'DmitryVorona', version: '3.0' },
};

function TripPhotos({ days }) {
  const [unavailable, setUnavailable] = useState([]);
  const locations = [...new Set(days.map(({ region }) => region))]
    .filter((region) => travelPhotos[region] && !unavailable.includes(region)).slice(0, 3);
  if (!locations.length) return null;
  return <section className="trip-photos" aria-label="Фотографии поездки">
    {locations.map((region) => {
      const { title, stop, file, author, version } = travelPhotos[region];
      const actual = stop && days.some((day) => day.stops.some(({ id }) => id === stop));
      const source = 'https://commons.wikimedia.org/wiki/File:' + encodeURIComponent(file);
      return <figure key={region}>
        <a href={source} target="_blank" rel="noreferrer" aria-label={'Открыть оригинал фотографии: ' + title}>
          <img src={'/photos/' + region + '.jpg'} alt={title} loading="lazy" decoding="async"
            onError={() => setUnavailable((previous) => [...previous, region])} />
        </a>
        <figcaption><strong>{title}</strong>
          <small>{actual ? 'Точка маршрута' : 'Вид района'} · <a href={source} target="_blank" rel="noreferrer">{author}</a> · <a
            href={'https://creativecommons.org/licenses/by-sa/' + version + '/'} target="_blank" rel="noreferrer">CC BY-SA {version}</a></small>
        </figcaption>
      </figure>;
    })}
  </section>;
}

function Forecast({ weather }) {
  if (weather.status !== 'forecast') return <span><CloudRain size={15} /> {weather.status === 'outside' ? 'Прогноз пока недоступен' : 'Прогноз не загрузился'}</span>;
  const Icon = (weather.precipitation ?? 0) >= 55 || weather.code >= 51 ? CloudRain : Sun;
  return <span><Icon size={15} /> {temperature(weather.temperature)}
    {conditions(weather.code) && ' · ' + conditions(weather.code)}
    {weather.precipitation != null && ' · осадки до ' + weather.precipitation + '%'}</span>;
}

function Stop({ stop, day, onMap, actions, pinned, pending }) {
  const category = stop.meal ? mealLabels[stop.meal] : venueLabels[stop.venueKind];
  return <li className="stop">
    <details>
      <summary>
        <time>{stop.start}</time>
        <span className="stop-name"><strong>{stop.name}</strong>{category && <small>{category}</small>}</span>
        <span className="stop-cost">{price(stop)}</span>
        <ChevronDown size={15} />
      </summary>
      <div className="stop-details">
        <p>{stop.description}</p>
        <p>{[stop.address, stop.duration + ' мин на месте', stop.leg.minutes + ' мин ' + transportNames[stop.leg.mode]].filter(Boolean).join(' · ')}</p>
        <div className="stop-actions">
          <button type="button" className="card-action" onClick={() => onMap(day.date, stop.id)}><MapIcon size={14} /> На карте</button>
          {stop.source && <a href={stop.source} target="_blank" rel="noreferrer">{stop.hours && stop.hours !== 'Уточнить' ? 'Часы ' + stop.hours : 'Проверить часы и условия'} <ArrowUpRight size={13} /></a>}
          {actions && <>
            <button type="button" className="card-action" aria-pressed={Boolean(pinned)} disabled={pending}
              onClick={() => actions('pin', stop.id, day.date, stop.name)}><Pin size={14} /> {pinned ? 'Закреплено' : 'Закрепить'}</button>
            <button type="button" className="card-action" disabled={pending || pinned}
              onClick={() => actions('replace', stop.id, day.date, stop.name)}>Заменить</button>
          </>}
        </div>
      </div>
    </details>
  </li>;
}

function DayCards({ plan, onSelectDate, onMap, actions, rebuild, pending }) {
  const [expanded, setExpanded] = useState(null);
  return <div className="plan-days">
    {plan.days.map((day, index) => {
      const single = plan.days.length === 1;
      const open = single || expanded === day.date;
      return <section className="plan-day" key={day.date}>
        {!single && <button type="button" className="day-toggle" aria-expanded={open} aria-controls={plan.id + '-' + day.date}
          onClick={() => {
            setExpanded(open ? null : day.date);
            if (!open) onSelectDate?.(day.date);
          }}>
          <span><strong>День {index + 1} · {dateLabel(day.date)}</strong><small>{day.title}</small></span>
          <span className="day-cost">{plan.expenses ? '≈ ' : ''}{money(day.cost)}</span><ChevronDown size={17} />
        </button>}
        <div id={plan.id + '-' + day.date} hidden={!open}>
          <div className="day-info"><span>{day.area}</span><Forecast weather={day.weather} /></div>
          {plan.accommodation && (index === 0 || index === plan.days.length - 1) &&
            <p className="day-note">{index === 0 ? 'Заезд в отель · уточните время заселения' : 'Выезд из отеля · уточните время освобождения номера'}</p>}
          <ol className="day-stops">{day.stops.map((stop) => <Stop key={stop.id} stop={stop} day={day} onMap={onMap}
            actions={actions} pinned={plan.pinned?.includes(stop.id)} pending={pending} />)}</ol>
          {day.rain && <p className="day-note">На случай дождя · {day.rain.name} · {price(day.rain)}{day.rainReplaces && ' вместо «' + day.rainReplaces + '»'}</p>}
          <div className="day-footer">
            <span><Clock3 size={14} /> Переезды ≈ {day.travelMinutes} мин</span>
            {!single && <button type="button" className="card-action" onClick={() => onMap(day.date)}><MapIcon size={15} /> На карте</button>}
            {rebuild && <button type="button" className="card-action" disabled={pending}
              onClick={() => rebuild(day.date, index)}><RotateCcw size={14} /> Пересобрать день</button>}
          </div>
        </div>
      </section>;
    })}
  </div>;
}

function PlanMap({ plan, initial, onSelectDate, onClose }) {
  const dialog = useRef(null);
  const titleId = 'map-title-' + plan.id;
  const [date, setDate] = useState(initial.date);
  const [stop, setStop] = useState(initial.stop);
  const index = Math.max(0, plan.days.findIndex((day) => day.date === date));
  useEffect(() => {
    dialog.current.showModal();
  }, []);
  const selectStop = useCallback((dayIndex, stopId) => {
    const next = plan.days[dayIndex].date;
    setDate(next);
    setStop(stopId);
    onSelectDate?.(next);
  }, [plan, onSelectDate]);
  return <dialog ref={dialog} className="plan-map" aria-labelledby={titleId} onClose={onClose} onClick={(event) => {
    if (event.target === event.currentTarget) dialog.current.close();
  }}>
    <div className="plan-map-content">
      <header><h2 id={titleId}>Карта маршрута</h2><button className="icon-button" type="button" aria-label="Закрыть карту" onClick={() => dialog.current.close()}><X size={21} /></button></header>
      {plan.days.length > 1 && <label className="map-day-select">День маршрута
        <select value={date} onChange={(event) => {
          setDate(event.target.value);
          setStop(null);
          onSelectDate?.(event.target.value);
        }}>
          {plan.days.map((day, i) => <option value={day.date} key={day.date}>День {i + 1} · {dateLabel(day.date)}</option>)}
        </select>
      </label>}
      <Suspense fallback={<div className="map-viewport map-loading" role="status">Загружаю карту…</div>}>
        <RouteMap plan={plan} index={index} activeStop={stop} onSelectStop={selectStop} />
      </Suspense>
    </div>
  </dialog>;
}

export default function TripSurface({ response, active, selectedDate, setSelectedDate, pending, onRebuild, onPlaceAction }) {
  const [, update] = response.payload.messages;
  const components = new Map(update.updateComponents.components.map((component) => [component.id, component]));
  const plan = readPlan(response.payload);
  const first = plan.days[0];
  const last = plan.days.at(-1);
  const [map, setMap] = useState(null);
  const actions = active && plan.id ? onPlaceAction : null;
  const selectDate = active ? setSelectedDate : undefined;

  function openMap(date = selectedDate ?? first.date, stop) {
    setMap({ date, stop });
    selectDate?.(date);
  }

  return <section className="trip" aria-label={plan.expenses ? 'План отпуска' : 'План выходного'}>
    <header className="trip-heading">
      <span className="trip-icon"><CalendarDays size={20} /></span>
      <div><h2>{plan.expenses ? 'План отпуска' : plan.days.length === 1 ? 'План выходного' : 'План выходных'}</h2>
        <p>{dateLabel(first.date)}{first !== last && ' — ' + dateLabel(last.date)} · {plan.party} чел.</p></div>
      {components.get('map')?.component === 'RouteMap' && <button className="map-trigger" type="button" onClick={() => openMap()}><MapIcon size={16} /> На карте</button>}
    </header>
    {plan.expenses && <TripPhotos days={plan.days} />}
    {plan.accommodation && <Stay plan={plan} actions={actions} pending={pending} />}
    {components.get('budget')?.component === 'BudgetSummary' && <BudgetSummary plan={plan} />}
    {components.get('days')?.component === 'DayCards' && <DayCards plan={plan}
      onSelectDate={selectDate} onMap={openMap} actions={actions} pending={pending}
      rebuild={active && components.get('revision')?.action?.event.name === 'rebuild_day' ? onRebuild : null} />}
    {map && <PlanMap plan={plan} initial={map} onSelectDate={selectDate} onClose={() => setMap(null)} />}
  </section>;
}
