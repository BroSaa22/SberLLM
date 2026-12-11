export const templates = [
  {
    id: 'sochi-sea', region: 'sochi', area: 'Центральный Сочи', title: 'От пальм до моря',
    description: 'Пальмовая аллея, яхты в морпорту и обед с хинкали после прогулки вдоль воды.',
    photo: '/photos/morport.jpg', transport: 'walk',
    days: [{ title: 'Город и побережье', stops: [['navaginskaya', 'walk'], ['port', 'view'], ['sea-promenade', 'sea'], ['belye', 'cafe']] }],
  },
  {
    id: 'sochi-culture', region: 'sochi', area: 'Центральный Сочи', title: 'Два дня среди садов',
    description: 'Тенистая «Ривьера», живопись в залах художественного музея и субтропический склон Дендрария.',
    photo: '/photos/dendrarium.jpg', transport: 'walk',
    days: [
      { title: 'От «Ривьеры» до площади Искусств', stops: [['riviera', 'walk'], ['syro', 'cafe'], ['art', 'culture']] },
      { title: 'Дендрарий и Приморский парк', stops: [['dendrarium', 'view'], ['belye', 'cafe'], ['primorsky', 'walk']] },
    ],
  },
  {
    id: 'esto-peaks', region: 'esto', area: 'Эсто-Садок', title: 'Роза Пик и Мзымта',
    description: 'Канатная дорога до 2 320 метров, обед у реки и прогулка среди горных фасадов.',
    photo: '/photos/rosa-khutor.jpg', transport: 'walk',
    days: [
      { title: 'Роза Пик и Роза Долина', stops: [['rosa-peak', 'lift', 150], ['ohara', 'cafe'], ['rosa-valley', 'walk']] },
      { title: 'Поляна 540 и игры в Горки Молле', stops: [['gorky-promenade', 'walk'], ['colizeum', 'activity', 90, 'Компьютерный клуб']] },
    ],
  },
  {
    id: 'polyana-slow', region: 'polyana', area: 'Красная Поляна', title: 'Тихая сторона гор',
    description: 'Горный посёлок без спешки. Вид на хребты, кофе в Hygge и прогулка среди местных улиц.',
    photo: '/photos/polyana-view.jpg', transport: 'walk',
    days: [{ title: 'Красная Поляна пешком', stops: [['polyana-green', 'view'], ['hygge', 'cafe'], ['museum-polyana', 'culture']] }],
  },
  {
    id: 'sirius-track', region: 'sirius', area: 'Сириус', title: 'Стадионы и скорость',
    description: 'От олимпийской чаши к редким гоночным машинам, затем к морю на Имеретинскую набережную.',
    photo: '/photos/olympic-park.jpg', transport: 'walk',
    days: [{ title: 'Олимпийский парк и автомузей', stops: [['olympic', 'view'], ['panuli', 'culture'], ['imeretinka', 'sea'], ['la-luna', 'cafe']] }],
  },
  {
    id: 'sirius-family', region: 'sirius', area: 'Сириус', title: 'У моря всей семьёй',
    description: 'Шоу с катушками Теслы, прогулка вдоль берега и отдельный день для аттракционов Сочи Парка.',
    photo: '/photos/sochi-park.jpg', transport: 'transit',
    days: [
      { title: 'Наука и море', stops: [['tesla', 'culture'], ['imeretinka', 'sea'], ['la-luna', 'cafe']] },
      { title: 'День аттракционов', stops: [['sochi-park', 'activity', 240, 'Аттракционы'], ['5642-sirius', 'cafe']] },
    ],
  },
];
