const OSRM = process.env.OSRM_BASE_URL || 'https://router.project-osrm.org';
const WEATHER = process.env.OPEN_METEO_BASE_URL || 'https://api.open-meteo.com/v1/forecast';

export function haversineKm(a, b) {
  const rad = (v) => (v * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

export async function getTravelLeg(from, to) {
  const fallbackKm = haversineKm(from, to) * 1.25;
  const fallbackMinutes = Math.max(8, Math.round((fallbackKm / 22) * 60));
  try {
    const url = `${OSRM}/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=false&steps=false`;
    const response = await fetch(url, { signal: AbortSignal.timeout(4500) });
    if (!response.ok) throw new Error(`OSRM HTTP ${response.status}`);
    const json = await response.json();
    const route = json.routes?.[0];
    if (!route) throw new Error('No OSRM route');
    return { distanceKm: Number((route.distance / 1000).toFixed(1)), travelMinutes: Math.max(1, Math.ceil(route.duration / 60)), source: 'OSRM' };
  } catch {
    return { distanceKm: Number(fallbackKm.toFixed(1)), travelMinutes: fallbackMinutes, source: 'estimated' };
  }
}

export async function getWeatherForecast(lat, lng, date) {
  try {
    const url = `${WEATHER}?latitude=${lat}&longitude=${lng}&daily=precipitation_probability_max,temperature_2m_max&timezone=Asia%2FKolkata&start_date=${date}&end_date=${date}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(4500) });
    if (!response.ok) throw new Error(`Weather HTTP ${response.status}`);
    const json = await response.json();
    const rainProbability = json.daily?.precipitation_probability_max?.[0] ?? null;
    const maxTempC = json.daily?.temperature_2m_max?.[0] ?? null;
    return { available: rainProbability !== null || maxTempC !== null, rainProbability, maxTempC, source: 'Open-Meteo' };
  } catch {
    return { available: false, rainProbability: null, maxTempC: null, source: 'unavailable' };
  }
}
