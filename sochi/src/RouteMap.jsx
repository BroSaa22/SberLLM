import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { Crosshair, Layers3, MapPin, Minus, Plus } from 'lucide-react';

const colors = ['#087a65', '#ce5b43', '#89651c', '#416092', '#775890', '#276344', '#797129'];
const coast = [
  [43.66,39.637],[43.627,39.663],[43.619,39.673],[43.603,39.689],[43.591,39.712],
  [43.582,39.712],[43.576,39.719],[43.565,39.735],[43.55,39.764],[43.523,39.806],
  [43.492,39.873],[43.455,39.89],[43.421,39.913],[43.407,39.941],[43.395,39.961],
  [43.383,39.987],[43.372,40.021],[43.349,40.07],[43.34,40.42],[43.85,40.42],[43.85,39.58],
];

function fallbackLayer(map) {
  L.polygon(coast, { color: '#91bfb6', weight: 1.6, fillColor: '#e7ecdc', fillOpacity: 1, interactive: false }).addTo(map);
  const road = coast.slice(0, -2).map(([lat, lng]) => [lat + .011, lng + .009]);
  L.polyline(road, { color: '#fafaf3', opacity: .8, weight: 4, interactive: false }).addTo(map);
  for (const [label, point] of [
    ['Чёрное море',[43.561,39.701]], ['Сочи',[43.589,39.737]], ['Сириус',[43.415,39.972]],
    ['Адлер',[43.432,39.917]], ['Дагомыс',[43.653,39.661]],
    ['Красная Поляна',[43.684,40.194]], ['Эсто-Садок',[43.688,40.255]],
  ]) {
    L.marker(point, { interactive: false, keyboard: false, icon: L.divIcon({ className: 'basemap-label', html: label, iconSize: [100, 18] }) }).addTo(map);
  }
}

function fitMap(map, days, hotel) {
  const points = days.flatMap(({ stops }) => stops.map(({ lat, lng }) => [lat, lng]));
  if (hotel) points.push([hotel.lat, hotel.lng]);
  if (points.length) map.fitBounds(points, { padding: [50, 59], maxZoom: 15, animate: false });
  else map.setView([43.55,39.78], 11, { animate: false });
}

export default function RouteMap({ plan, index, activeStop, onSelectStop }) {
  const element = useRef(null);
  const mapRef = useRef(null);
  const dayLayer = useRef(null);
  const markerByKey = useRef(new Map());
  const [all, setAll] = useState(false);
  const [tileError, setTileError] = useState(false);
  const visible = all ? plan.days : [plan.days[index]];

  useEffect(() => {
    const map = L.map(element.current, { zoomControl: false, minZoom: 9, maxZoom: 19, scrollWheelZoom: false, fadeAnimation: false });
    map.setView([43.55,39.78],11);
    const schematic = L.layerGroup().addTo(map);
    fallbackLayer(schematic);
    map.createPane('baseTiles');
    map.getPane('baseTiles').style.zIndex = '410';
    map.createPane('routeLines');
    map.getPane('routeLines').style.zIndex = '450';
    map.attributionControl.setPrefix(false);
    const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      pane: 'baseTiles', opacity: 0, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>',
    });
    let failed = false;
    tiles.on('loading', () => {
      failed = false;
      tiles.setOpacity(0);
      schematic.addTo(map);
    });
    tiles.on('tileerror', () => { failed = true; });
    tiles.on('load', () => {
      tiles.setOpacity(failed ? 0 : 1);
      if (failed) schematic.addTo(map);
      else schematic.remove();
      setTileError(failed);
    });
    tiles.addTo(map);
    mapRef.current = map;
    dayLayer.current = L.layerGroup().addTo(map);
    const observer = new ResizeObserver(() => map.invalidateSize({ pan: false }));
    observer.observe(element.current);
    return () => {
      observer.disconnect();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const layer = dayLayer.current;
    if (!map || !layer) return;
    layer.clearLayers();
    markerByKey.current.clear();
    const days = all ? plan.days : [plan.days[index]];
    const hotel = plan.accommodation;
    const lodgingPoint = hotel && [hotel.lat, hotel.lng];
    if (lodgingPoint) {
      const label = document.createElement('span');
      label.textContent = hotel.name;
      L.marker(lodgingPoint, { title: hotel.name, alt: hotel.name, icon: L.divIcon({ className: 'map-pin hotel-pin', html: '⌂', iconSize: [32, 32], iconAnchor: [16, 16] }) })
        .bindPopup(label, { offset: [0,-9], closeButton: false }).addTo(layer);
    }
    days.forEach((day) => {
      const dayIndex = plan.days.indexOf(day);
      const points = day.stops.map(({ lat, lng }) => [lat, lng]);
      const path = lodgingPoint ? [lodgingPoint, ...points, lodgingPoint] : points;
      if (path.length > 1) {
        L.polyline(path, { color: 'white', weight: 7, opacity: .9, interactive: false, pane: 'routeLines' }).addTo(layer);
        L.polyline(path, { color: colors[dayIndex], weight: 3.5, dashArray: '5 7', interactive: false, pane: 'routeLines' }).addTo(layer);
      }
      day.stops.forEach((stop, i) => {
        const node = document.createElement('span');
        node.textContent = stop.start + ' · ' + stop.name;
        const marker = L.marker(points[i], {
          title: stop.name, alt: stop.name,
          icon: L.divIcon({ className: 'map-pin pin-' + dayIndex, html: String(i + 1), iconSize: [30, 30], iconAnchor: [15, 15] }),
        }).bindPopup(node, { offset: [0,-9], closeButton: false }).addTo(layer);
        markerByKey.current.set(day.date + '/' + stop.id, marker);
        marker.on('click', () => onSelectStop(dayIndex, stop.id));
      });
    });
    fitMap(map, days, hotel);
  }, [plan, index, all, onSelectStop]);

  useEffect(() => {
    if (activeStop) markerByKey.current.get(plan.days[index].date + '/' + activeStop)?.openPopup();
  }, [activeStop, plan, index]);

  return (
    <section className="map-card" aria-label="Интерактивная карта маршрута">
      <div className="map-viewport">
        <div ref={element} className="map-canvas" />
        <div className="map-top"><MapPin size={15} /> <span>{all ? 'Сочи и Сириус' : plan.days[index].area}</span></div>
        <div className="map-actions">
          <button type="button" aria-label="Приблизить карту" title="Приблизить" onClick={() => mapRef.current?.zoomIn()}><Plus size={19} /></button>
          <button type="button" aria-label="Отдалить карту" title="Отдалить" onClick={() => mapRef.current?.zoomOut()}><Minus size={19} /></button>
          <button type="button" aria-label="Показать все точки на карте" title="К точкам маршрута" onClick={() => fitMap(mapRef.current, visible, plan.accommodation)}><Crosshair size={17} /></button>
        </div>
        {tileError && <span className="map-fallback">Схема побережья</span>}
      </div>
      <div className="map-footer">
        <span><i style={{ background: all ? '#215b50' : colors[index] }} /> Порядок остановок</span>
        {plan.days.length > 1 && <button type="button" aria-pressed={all} onClick={() => setAll((previous) => !previous)}><Layers3 size={15} /> {all ? 'Выбранный день' : 'Все дни'}</button>}
      </div>
    </section>
  );
}
