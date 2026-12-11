export function temperature(value) {
  const rounded = Math.round(value);
  return (rounded > 0 ? '+' : '') + rounded + ' °C';
}

export function conditions(code) {
  if (code === 0) return 'ясно';
  if ([1, 2].includes(code)) return 'переменная облачность';
  if (code === 3) return 'пасмурно';
  if ([45, 48].includes(code)) return 'туман';
  if ([51, 53, 55].includes(code)) return 'морось';
  if ([56, 57, 66, 67].includes(code)) return 'переохлаждённые осадки';
  if ([61, 63, 65].includes(code)) return 'дождь';
  if ([71, 73, 75, 77, 85, 86].includes(code)) return 'снег';
  if ([80, 81, 82].includes(code)) return 'ливни';
  if ([95, 96, 99].includes(code)) return 'гроза';
  return null;
}
