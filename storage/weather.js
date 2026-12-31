const moment = require('moment-timezone');

const CONDITIONS = new Map([
  [0, 'cerah'], [1, 'umumnya cerah'], [2, 'berawan sebagian'], [3, 'mendung'], [45, 'berkabut'], [48, 'kabut berembun beku'],
  [51, 'gerimis ringan'], [53, 'gerimis'], [55, 'gerimis lebat'], [56, 'gerimis beku ringan'], [57, 'gerimis beku'],
  [61, 'hujan ringan'], [63, 'hujan'], [65, 'hujan lebat'], [66, 'hujan beku ringan'], [67, 'hujan beku'],
  [71, 'salju ringan'], [73, 'salju'], [75, 'salju lebat'], [77, 'butiran salju'], [80, 'hujan lokal ringan'],
  [81, 'hujan lokal'], [82, 'hujan lokal lebat'], [85, 'salju lokal ringan'], [86, 'salju lokal lebat'],
  [95, 'badai petir'], [96, 'badai petir dan es'], [99, 'badai petir dan es lebat']
]);
const label = (place) => [place.name, place.admin3, place.admin2, place.admin1, place.country].filter(Boolean).join(', ');

function createWeather({ fetchImpl = globalThis.fetch, clock = Date.now } = {}) {
  const cache = new Map();
  async function request(url) {
    const key = url.href;
    const saved = cache.get(key);
    if (saved && saved.expires > clock()) return saved.data;
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(8000), redirect: 'error', headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error('Sumber cuaca sedang tidak tersedia. Coba lagi nanti.');
    const chunks = []; let length = 0;
    for await (const chunk of response.body) {
      length += chunk.length;
      if (length > 256 * 1024) { await response.body.cancel?.().catch(() => {}); throw new Error('Respons sumber cuaca terlalu besar.'); }
      chunks.push(Buffer.from(chunk));
    }
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!data || data.error) throw new Error('Respons sumber cuaca tidak dapat digunakan.');
    for (const [id, value] of cache) if (value.expires <= clock()) cache.delete(id);
    while (cache.size >= 100) cache.delete(cache.keys().next().value);
    cache.set(key, { data, expires: clock() + 5 * 60 * 1000 });
    return data;
  }
  async function find(city) {
    if (typeof city !== 'string' || city.length < 2 || city.length > 80 || !/^[\p{L}\p{M} .,'’\-]+$/u.test(city)) throw new Error('Sebut nama kota, misalnya Bandung atau Paris, France.');
    const url = new URL('https://geocoding-api.open-meteo.com/v1/search');
    url.search = new URLSearchParams({ name: city, count: '5', language: 'id', format: 'json' });
    const data = await request(url);
    const seen = new Set();
    return (Array.isArray(data.results) ? data.results : []).filter((p) => {
      if (!p || typeof p.name !== 'string' || p.name.length > 100 || !Number.isFinite(p.latitude) || !Number.isFinite(p.longitude)
        || [p.admin1, p.admin2, p.admin3, p.country].some((value) => value != null && (typeof value !== 'string' || value.length > 100))
        || Math.abs(p.latitude) > 90 || Math.abs(p.longitude) > 180 || typeof p.timezone !== 'string' || !moment.tz.zone(p.timezone)) return false;
      const key = `${p.latitude},${p.longitude}`;
      if (seen.has(key)) return false;
      seen.add(key); return true;
    }).map(({ name, admin1, admin2, admin3, country, latitude, longitude, timezone }) => ({ name, admin1, admin2, admin3, country, latitude, longitude, timezone }));
  }
  async function forecast(place, day = 0) {
    if (![0, 1, 2].includes(day)) throw new Error('Cuaca mendukung sekarang/hari ini, besok, dan lusa.');
    const url = new URL('https://api.open-meteo.com/v1/forecast');
    url.search = new URLSearchParams({ latitude: String(place.latitude), longitude: String(place.longitude), timezone: place.timezone,
      current: 'temperature_2m,weather_code', daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max', forecast_days: '3' });
    const data = await request(url);
    const expected = moment(clock()).tz(place.timezone).add(day, 'days').format('YYYY-MM-DD');
    const index = data.daily?.time?.indexOf(expected);
    const source = 'Sumber: Open-Meteo · https://open-meteo.com/ · lokasi GeoNames';
    const checked = moment(clock()).tz(place.timezone).format('YYYY-MM-DD HH:mm');
    if (day === 0) {
      const current = data.current;
      const stamp = typeof current?.time === 'string' ? moment.tz(current.time, 'YYYY-MM-DDTHH:mm', true, place.timezone) : null;
      if (!Number.isFinite(current?.temperature_2m) || !Number.isInteger(current?.weather_code) || !stamp?.isValid()
        || Math.abs(stamp.valueOf() - clock()) > 2 * 60 * 60 * 1000) throw new Error('Data cuaca terkini belum tersedia atau sudah kedaluwarsa.');
      return `*Cuaca · ${label(place)}*\n\n${CONDITIONS.get(current.weather_code) || `Kode WMO ${current.weather_code}`} · ${current.temperature_2m} °C\nWaktu data: ${current.time.replace('T', ' ')} (${place.timezone})\n\n${source}\nDiakses: ${checked}. Kondisi berbasis model cuaca, bukan pengamatan langsung dari bot.`;
    }
    const daily = data.daily;
    if (!(index >= 0) || !Number.isFinite(daily?.temperature_2m_min?.[index]) || !Number.isFinite(daily?.temperature_2m_max?.[index])
      || !Number.isInteger(daily?.weather_code?.[index])) throw new Error('Prakiraan tanggal tersebut belum tersedia.');
    const probability = daily.precipitation_probability_max?.[index];
    return `*Prakiraan · ${label(place)}*\n\n${expected} (${place.timezone})\n${CONDITIONS.get(daily.weather_code[index]) || `Kode WMO ${daily.weather_code[index]}`}\nSuhu: ${daily.temperature_2m_min[index]}–${daily.temperature_2m_max[index]} °C`
      + (Number.isFinite(probability) && probability >= 0 && probability <= 100 ? `\nPeluang presipitasi maksimum: ${probability}%` : '')
      + `\n\n${source}\nDiakses: ${checked}. Ini prakiraan, bukan kepastian hujan.`;
  }
  return { find, forecast };
}

module.exports = { createWeather, label };
