import { useMemo, useState } from 'react';
import { ArrowRight, MapPin, Search } from 'lucide-react';
import { kindLabels, locationLabel, money, rateLabel } from '../shared/itinerary.mjs';
import { regions } from '../shared/catalog.mjs';

const fold = (text) => text.toLowerCase().replaceAll('ё', 'е');

export default function Discover({ data, failed, reload, openRoute }) {
  const [region, setRegion] = useState('');
  const [kind, setKind] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const results = useMemo(() => (data?.venues ?? []).filter((place) =>
    (!region || place.region === region) && (!kind || place.kinds.includes(kind)) &&
    fold([place.name, ...place.aliases ?? []].join(' ')).includes(fold(query.trim()))), [data, region, kind, query]);
  if (failed) return <p className="discover-status" role="alert">Каталог не загрузился. <button className="card-action" onClick={reload}>Повторить</button></p>;
  if (!data) return <p className="discover-status" role="status">Загружаю готовые маршруты…</p>;

  return <div className="discover">
    <section aria-labelledby="ready-routes">
      <header className="discover-heading"><h2 id="ready-routes">Готовые маршруты</h2></header>
      <div className="route-grid">
        {data.templates.map(({ id, title, days, area, description, photo, cost }) => (
          <button type="button" className="route-template" key={id} onClick={() => openRoute(title)}>
            <div className="route-template-media"><img src={photo} alt="" decoding="async" />
              <span><MapPin size={13} />{area}</span>
            </div>
            <div className="route-template-body">
              <h3>{title}</h3><p>{description}</p>
              <div><small>{days.length === 1 ? '1 день' : '2 дня'}</small><strong>≈ {money(cost)}</strong><ArrowRight size={17} aria-hidden="true" /></div>
            </div>
          </button>
        ))}
      </div>
    </section>
    <details className="discover-catalog">
      <summary><strong>Каталог мест</strong><span>{data.venues.length} мест</span></summary>
      <div className="catalog-filters">
        <label><Search size={16} /><input type="search" aria-label="Поиск по названию" placeholder="Название места" value={query} onChange={(e) => { setQuery(e.target.value); setPage(1); }} /></label>
        <select aria-label="Район" value={region} onChange={(e) => { setRegion(e.target.value); setPage(1); }}>
          <option value="">Все районы</option>{Object.entries(regions).map(([id, value]) => <option key={id} value={id}>{value.name}</option>)}
        </select>
        <select aria-label="Тип места" value={kind} onChange={(e) => { setKind(e.target.value); setPage(1); }}>
          <option value="">Все типы</option>{Object.entries(kindLabels).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </div>
      <p className="catalog-caption">Цены для планирования. В карточках используются фото мест и районов.</p>
      <ul className="catalog-list">
        {results.slice(0, page * 12).map((place) => <li key={place.id}>
          <img src={place.photo} alt="" loading="lazy" decoding="async" />
          <div><small>{locationLabel(place.region)} · {kindLabels[place.kinds[0]]}</small>
            <a href={place.source} target="_blank" rel="noreferrer">{place.name}</a>
            <p>{place.note}</p>
          </div>
          <strong>{place.rate.amount ? '≈ ' + rateLabel(place.rate) : 'Бесплатно'}</strong>
        </li>)}
      </ul>
      {!results.length && <p className="catalog-caption" role="status">По этому запросу мест нет.</p>}
      {page * 12 < results.length && <button type="button" className="card-action catalog-more" onClick={() => setPage(page + 1)}>Показать ещё · {results.length - page * 12}</button>}
    </details>
  </div>;
}
