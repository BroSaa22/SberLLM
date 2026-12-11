export const BRAND = 'SOCHI.AI';
export const MAX_TRIP_DAYS = 7;

export const regions = {
  sochi: { name: 'Сочи', phrase: 'в центре Сочи', center: [43.5866, 39.7219] },
  adler: { name: 'Адлер', phrase: 'в Адлере', center: [43.4291, 39.9231] },
  sirius: { name: 'Сириус', phrase: 'в Сириусе', center: [43.4053, 39.9553] },
  polyana: { name: 'Красная Поляна', phrase: 'в посёлке Красная Поляна', center: [43.6795, 40.2067] },
  esto: { name: 'Эсто-Садок', phrase: 'в Эсто-Садке', center: [43.6871, 40.2649] },
  dagomys: { name: 'Дагомыс', phrase: 'в Дагомысе', center: [43.6533, 39.6567] },
};
export const regionIds = Object.keys(regions);

export const areaNames = {
  sobolevka: 'Соболевка',
  center: 'Центр Сочи',
  harbor: 'Морской вокзал',
  theatre: 'Приморский район',
  riviera: 'Ривьера',
  garden: 'Дендрарий',
  sirius: regions.sirius.name,
  bytkha: 'Бытха',
  adler: regions.adler.name,
  polyana: regions.polyana.name,
  esto: regions.esto.name,
  dagomys: regions.dagomys.name,
};
export const areaIds = Object.keys(areaNames);

export const categories = {
  lodging: 'Отели и жильё',
  sea: 'Море и пляжи',
  nature: 'Парки и природа',
  mountains: 'Горы и подъёмники',
  lifts: 'Канатные дороги',
  viewpoints: 'Видовые места',
  culture: 'Музеи и культура',
  family: 'С детьми',
  active: 'Активный отдых',
  spa: 'Бани и спа',
  food: 'Еда и рестораны',
  coffee: 'Кофе и десерты',
  evening: 'Вечерний отдых',
  shopping: 'Рынки и магазины',
  animals: 'Животные',
  events: 'События',
  indoors: 'Под крышей',
  photo: 'Для фото',
};
export const interestIds = Object.keys(categories);
