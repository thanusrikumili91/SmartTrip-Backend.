import { POIS } from '../data/pois.js';
import { getTravelLeg, getWeatherForecast } from './external-data.js';

const toMinutes = (time) => { const [h,m] = time.split(':').map(Number); return h * 60 + m; };
const toTime = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2,'0')}:${String(minutes % 60).padStart(2,'0')}`;
const addMinutes = (time, amount) => toTime(toMinutes(time) + amount);
const overlaps = (aStart,aEnd,bStart,bEnd) => aStart < bEnd && bStart < aEnd;
const clamp = (n,min,max) => Math.max(min,Math.min(max,n));

function parseChange(text, request) {
  const t = (text || '').toLowerCase();
  const change = { text, blockedIds: [], preferIndoor: false, preferNature: false, preferCulture: false, startShift: 0, extraBudget: 0, reduceBudget: null, day: null, explicitDay: false, rebuildAffected: false };
  for (const poi of POIS) if (t.includes(poi.name.toLowerCase())) change.blockedIds.push(poi.id);
  if (/rain|storm|flood|wet|bad weather/.test(t)) change.preferIndoor = true;
  if (/heat|hot|temperature|sunny/.test(t)) change.preferIndoor = true;
  if (/more nature|nature places|outdoors|parks|lake/.test(t)) change.preferNature = true;
  if (/more culture|heritage|museum|historical/.test(t)) change.preferCulture = true;
  if (/start later|start at 10|start at 11|late start/.test(t)) change.startShift = 60;
  if (/start earlier|early start/.test(t)) change.startShift = -30;
  const budgetMatch = t.match(/(?:budget|spend|increase by|add)\s*(?:to|by)?\s*₹?\s*(\d{3,7})/);
  if (budgetMatch && /increase|add|raise|more|to/.test(t)) change.extraBudget = Number(budgetMatch[1]);
  const lowerMatch = t.match(/(?:reduce|lower|decrease).{0,20}?₹?\s*(\d{3,7})/);
  if (lowerMatch) change.reduceBudget = Number(lowerMatch[1]);
  const dayMatch = t.match(/day\s*(\d+)/);
  if (dayMatch) { change.day = Number(dayMatch[1]); change.explicitDay = true; }
  if (/closed|closure|unavailable|cancel|traffic|delay|late/.test(t)) change.rebuildAffected = true;
  if (/traffic|delay|late/.test(t) && change.startShift === 0) change.startShift = 30;
  return change;
}

function accessAllowed(poi, needs) {
  if (needs.includes('wheelchair') && !poi.wheelchair) return false;
  if (needs.includes('step-free') && !poi.stepFree) return false;
  if (needs.includes('low-walking') && !poi.stepFree) return false;
  if (needs.includes('accessible-restrooms') && !poi.wheelchair) return false;
  return true;
}

function crowdPenalty(poi, tolerance) {
  const simulated = poi.popularity;
  if (tolerance === 'low') return simulated * 11;
  if (tolerance === 'moderate') return simulated * 4;
  return simulated;
}

function scorePoi(poi, flexible, change, day, used, weather) {
  let score = 0;
  if (flexible.interests.includes(poi.category)) score += 35;
  if (change.preferIndoor && poi.indoor) score += 40;
  if (flexible.weatherPreferences.includes('avoid-rain') && weather?.rainProbability >= 40 && poi.indoor) score += 55;
  if (flexible.weatherPreferences.includes('prefer-indoors-heat') && weather?.maxTempC >= 35 && poi.indoor) score += 55;
  if (flexible.weatherPreferences.includes('cooler-hours') && !poi.indoor && toMinutes(poi.opens) <= 8 * 60) score += 12;
  if (change.preferNature && poi.category === 'nature') score += 45;
  if (change.preferCulture && ['cultural','historical','museums'].includes(poi.category)) score += 35;
  score += poi.popularity * 2;
  score -= crowdPenalty(poi, flexible.crowdTolerance);
  score -= poi.cost / 20;
  if (used.has(poi.id)) score -= 1000;
  return score;
}

function commitmentsForDay(request, day) {
  return request.mandatory.commitments.filter(c => Number(c.day) === day).map((c,i) => ({
    id: c.id || `commitment-${day}-${i+1}`, poiId: null, time: c.startsAt, endTime: c.endsAt,
    title: c.title, area: c.location || 'User-provided location', description: 'Protected fixed commitment.',
    category: 'Fixed commitment', fixed: true, completed: Boolean(c.completed),
    lat: c.lat ?? null, lng: c.lng ?? null, costInr: 0, durationMinutes: toMinutes(c.endsAt)-toMinutes(c.startsAt),
    distanceFromPreviousKm: 0, travelMinutesFromPrevious: 0, routeSource: 'not-applicable'
  }));
}

async function buildPlan(request, options = {}) {
  const { change = {}, previous = [], completedIds = [], level = 'initial', preserve = true } = options;
  const mandatory = request.mandatory, flexible = request.flexible;
  const totalBudget = Math.max(0, Number(mandatory.budgetInr));
  const actualSpend = Math.max(0, Number(options.actualSpendInr || 0));
  const remainingBudget = Math.max(0, totalBudget - actualSpend);
  const used = new Set();
  const allStops = [];
  let estimatedCost = 0;
  let routeSource = 'OSRM with straight-line fallback';
  const startBase = addMinutes(mandatory.dailyHours.start, change.startShift || 0);
  const dailyEnd = mandatory.dailyHours.end;
  const days = [];
  const weatherByDay = await Promise.all(Array.from({length:mandatory.days}, (_, index) => { const date = new Date(`${mandatory.startDate}T12:00:00Z`); date.setDate(date.getDate()+index); return getWeatherForecast(17.3850,78.4867,date.toISOString().slice(0,10)); }));
  const oldById = new Map(previous.flatMap(d => d.stops || []).map(s => [s.id, s]));
  const locked = new Set(completedIds);

  for (let day = 1; day <= mandatory.days; day++) {
    const dayStops = commitmentsForDay(request, day);
    const priorDay = previous.find(d => d.day === day);
    if (preserve && priorDay) {
      const isLocalRepair = String(level).startsWith('Level 1');
      const isSameDayRepair = String(level).startsWith('Level 2');
      const keepFlexible = isLocalRepair || (isSameDayRepair && day !== change.day);
      for (const stop of priorDay.stops || []) {
        const isBlocked = stop.poiId && change.blockedIds?.includes(stop.poiId);
        const weatherAffected = change.preferIndoor && !stop.fixed && !stop.completed && day === change.day && !POIS.find(p => p.id === stop.poiId)?.indoor;
        const shouldKeep = stop.fixed || locked.has(stop.id) || (keepFlexible && !isBlocked && !weatherAffected);
        if (shouldKeep && !dayStops.some(x => x.id === stop.id)) {
          dayStops.push({ ...stop, completed: locked.has(stop.id) || stop.completed });
          if (stop.poiId) used.add(stop.poiId);
        }
      }
    }
    dayStops.sort((a,b) => toMinutes(a.time)-toMinutes(b.time));
    const countTarget = Math.max(0, 3 - dayStops.filter(s => !s.fixed).length);
    let cursor = toMinutes(startBase);
    let lastLocation = null;
    let previousStop = null;
    const dayCost = dayStops.reduce((sum,s)=>sum+(s.costInr||0),0);
    estimatedCost += dayCost;

    // Schedule flexible stops around protected commitments. For prototype data, route legs are fetched per adjacent POI.
    const selected = [];
    while (selected.length < countTarget) {
      const candidates = POIS.filter(p => !used.has(p.id) && !change.blockedIds?.includes(p.id) && accessAllowed(p, mandatory.accessibilityNeeds || []));
      const ranked = candidates.map(p => ({ poi:p, score:scorePoi(p,flexible,change,day,used,weatherByDay[day-1]) })).sort((a,b)=>b.score-a.score);
      let chosen = null, chosenLeg = { distanceKm:0, travelMinutes:0, source:'none' }, chosenStart = cursor;
      for (const item of ranked) {
        const p = item.poi;
        let leg = { distanceKm:0, travelMinutes:0, source:'none' };
        if (lastLocation) leg = await getTravelLeg(lastLocation, p);
        const start = Math.max(cursor + leg.travelMinutes, toMinutes(p.opens));
        const end = start + p.duration;
        if (end > toMinutes(p.closes) || end > toMinutes(dailyEnd)) continue;
        if (dayStops.some(c => overlaps(start,end,toMinutes(c.time),toMinutes(c.endTime)))) continue;
        if (estimatedCost + p.cost + 80 > remainingBudget) continue;
        chosen = p; chosenLeg = leg; chosenStart = start; break;
      }
      if (!chosen) break;
      const stop = {
        id: `stop-${day}-${chosen.id}`, poiId: chosen.id, time: toTime(chosenStart), endTime: toTime(chosenStart+chosen.duration),
        title: chosen.name, area: chosen.area, description: chosen.description, category: chosen.category,
        fixed: false, completed: false, lat: chosen.lat, lng: chosen.lng, costInr: chosen.cost,
        durationMinutes: chosen.duration, distanceFromPreviousKm: chosenLeg.distanceKm,
        travelMinutesFromPrevious: chosenLeg.travelMinutes, routeSource: chosenLeg.source
      };
      selected.push(stop); used.add(chosen.id); estimatedCost += chosen.cost;
      cursor = chosenStart + chosen.duration;
      lastLocation = chosen; previousStop = stop;
      if (chosenLeg.source === 'estimated') routeSource = 'estimated fallback';
    }

    // Keep fixed commitments and selected attractions in chronological order; recalculate travel metadata later.
    const combined = [...dayStops, ...selected].sort((a,b)=>toMinutes(a.time)-toMinutes(b.time));
    let last = null;
    for (const stop of combined) {
      if (stop.lat != null && stop.lng != null && last) {
        const leg = await getTravelLeg(last, {lat:stop.lat,lng:stop.lng});
        stop.distanceFromPreviousKm = leg.distanceKm;
        stop.travelMinutesFromPrevious = leg.travelMinutes;
        stop.routeSource = leg.source;
      } else if (!last) {
        stop.distanceFromPreviousKm = 0; stop.travelMinutesFromPrevious = 0;
      }
      if (stop.lat != null && stop.lng != null) last = {lat:stop.lat,lng:stop.lng};
    }
    const weather = weatherByDay[day-1];
    const dayWeather = { ...weather, note: weather.available ? 'Forecast data; conditions can change.' : 'Live forecast unavailable; no weather assumption applied.' };
    days.push({ day, title:`Day ${day} · ${day === 1 ? 'City highlights' : day === 2 ? 'Culture and local experiences' : 'Explore and unwind'}`, stops:combined, weather:dayWeather });
    allStops.push(...combined);
  }

  const fixedCost = allStops.filter(s=>s.fixed).reduce((sum,s)=>sum+(s.costInr||0),0);
  const activityCost = allStops.filter(s=>!s.fixed).reduce((sum,s)=>sum+(s.costInr||0),0);
  const transportEstimate = Math.round(allStops.reduce((sum,s)=>sum+(s.distanceFromPreviousKm||0),0)*14);
  const finalEstimate = activityCost + transportEstimate;
  const violations = [];
  if (finalEstimate > remainingBudget) violations.push(`Estimated remaining activities and local transport ₹${finalEstimate} exceed the remaining budget ₹${remainingBudget} (total budget ₹${totalBudget}, actual spend ₹${actualSpend}).`);
  if (days.some(d=>d.stops.length===0)) violations.push('At least one day has no feasible scheduled activity.');
  const coverage = allStops.filter(s=>!s.fixed).length;
  if (coverage === 0) violations.push('No flexible attraction could be scheduled within the supplied constraints.');
  return {
    itinerary: days, estimatedBudgetInr: finalEstimate, costBreakdown:{ activitiesInr:activityCost, transportEstimateInr:transportEstimate, fixedCommitmentsInr:fixedCost },
    feasible: violations.length===0 && coverage>0, violations, routeSource, repairLevel:level,
    constraints: { budgetInr:totalBudget, dailyHours:mandatory.dailyHours, accessibilityNeeds:mandatory.accessibilityNeeds },
    summary: { plannedActivities:coverage, fixedCommitments:allStops.filter(s=>s.fixed).length, completedActivities:allStops.filter(s=>s.completed).length }
  };
}

export async function generateInitialPlan(request) {
  const change = {};
  return buildPlan(request,{change,level:'initial',preserve:false});
}

export async function replanTrip(trip, changeText) {
  const change = parseChange(changeText, trip.request);
  const request = structuredClone(trip.request);
  if (change.extraBudget > 0) request.mandatory.budgetInr += change.extraBudget;
  if (change.reduceBudget != null) request.mandatory.budgetInr = Math.max(0, change.reduceBudget);
  if (change.preferNature && !request.flexible.interests.includes('nature')) request.flexible.interests.push('nature');
  if (change.preferCulture) {
    for (const interest of ['cultural', 'historical', 'museums']) {
      if (!request.flexible.interests.includes(interest)) request.flexible.interests.push(interest);
    }
  }

  // Every submitted change now triggers a complete trip reschedule, not just a
  // local replacement. buildPlan protects completed activities and fixed
  // commitments while rebuilding all remaining flexible stops across days.
  const previous = trip.itinerary || [];
  const completedIds = trip.completedActivityIds || [];
  const result = await buildPlan(request, {
    change,
    previous,
    completedIds,
    actualSpendInr: trip.actualSpendInr || 0,
    level: 'Level 3 · Full-trip replanning',
    preserve: true
  });
  result.changeSummary = change.text;
  result.repairScope = 'all remaining activities across the trip';
  result.escalationLevel = 3;
  result.preservedCompletedActivities = completedIds.length;
  result.actualSpendInr = trip.actualSpendInr || 0;
  return { request, ...result };
}


function measurePlan(plan, request, originalPlan, completedIds = [], change = null) {
  const stops = plan.itinerary.flatMap(day => day.stops || []);
  const flexibleStops = stops.filter(stop => !stop.fixed);
  const checks = [];
  const budget = Math.max(0, Number(request.mandatory.budgetInr));
  checks.push({ name:'budget', satisfied:plan.estimatedBudgetInr <= budget });
  checks.push({ name:'daily-time-window', satisfied:stops.every(stop => stop.time >= request.mandatory.dailyHours.start && (stop.endTime || stop.time) <= request.mandatory.dailyHours.end) });
  checks.push({ name:'accessibility', satisfied:flexibleStops.every(stop => { const poi=POIS.find(p=>p.id===stop.poiId); return poi ? accessAllowed(poi,request.mandatory.accessibilityNeeds||[]) : true; }) });
  const commitmentIds = request.mandatory.commitments.map((c,i)=>`commitment-${c.day}-${i+1}`);
  checks.push({ name:'fixed-commitments', satisfied:commitmentIds.every(id=>stops.some(stop=>stop.id===id)) });
  checks.push({ name:'completed-activities', satisfied:completedIds.every(id=>stops.some(stop=>stop.id===id && stop.completed)) });
  if (change) {
    const blockedClear = !(change.blockedIds || []).some(id=>stops.some(stop=>stop.poiId===id));
    const affectedStops = (plan.itinerary.find(day=>day.day===change.day)?.stops || []).filter(stop=>!stop.fixed);
    const indoorFit = !change.preferIndoor || affectedStops.every(stop=>{ const poi=POIS.find(p=>p.id===stop.poiId); return !poi || poi.indoor; });
    checks.push({ name:'disruption-response', satisfied:blockedClear && indoorFit });
  }
  const satisfied = checks.filter(c=>c.satisfied).length;
  const originalIds = new Set((originalPlan?.itinerary || []).flatMap(day=>day.stops||[]).filter(s=>!s.fixed).map(s=>s.id));
  const preserved = flexibleStops.filter(s=>originalIds.has(s.id)).length;
  return {
    constraintSatisfactionRate: Number((satisfied / checks.length * 100).toFixed(1)),
    satisfiedConstraints:satisfied, applicableConstraints:checks.length,
    hardConstraintChecks:checks, hardConstraintViolations:checks.filter(c=>!c.satisfied).map(c=>c.name),
    activityCoverage: Number((flexibleStops.length / Math.max(1,request.mandatory.days*3) * 100).toFixed(1)),
    originalActivityPreservation: originalIds.size ? Number((preserved/originalIds.size*100).toFixed(1)) : 100,
    plannedActivities:flexibleStops.length
  };
}

export async function comparePlanningStrategies(request, disruptions = []) {
  const started = Date.now();
  const baselineRequest = structuredClone(request);
  baselineRequest.flexible.interests = [];
  baselineRequest.flexible.crowdTolerance = 'high';
  const [smartInitial, popularityInitial] = await Promise.all([
    generateInitialPlan(request), generateInitialPlan(baselineRequest)
  ]);
  const methods = {
    'Popularity-ranked baseline': { plan:popularityInitial, initial:popularityInitial, completed:[] },
    'Local repair': { plan:smartInitial, initial:smartInitial, completed:[] },
    'Full replanning': { plan:smartInitial, initial:smartInitial, completed:[] }
  };
  const eventResults = [];
  for (const disruption of disruptions) {
    const row = { disruption, strategies:{} };
    const change = parseChange(disruption,request);
    // Popularity baseline is deliberately not repaired after an event.
    row.strategies['Popularity-ranked baseline'] = measurePlan(methods['Popularity-ranked baseline'].plan, baselineRequest, methods['Popularity-ranked baseline'].initial, [], change);
    const local = await buildPlan(request,{ change, previous:methods['Local repair'].plan.itinerary, completedIds:methods['Local repair'].completed, level:'Level 1 · Local repair', preserve:true });
    if (local.feasible) methods['Local repair'].plan = local;
    row.strategies['Local repair'] = measurePlan(methods['Local repair'].plan,request,methods['Local repair'].initial,[],change);
    const full = await buildPlan(request,{ change, previous:methods['Full replanning'].plan.itinerary, completedIds:methods['Full replanning'].completed, level:'Full replanning', preserve:true });
    methods['Full replanning'].plan = full;
    row.strategies['Full replanning'] = measurePlan(full,request,methods['Full replanning'].initial,[],change);
    eventResults.push(row);
  }
  const final = Object.fromEntries(Object.entries(methods).map(([name,state])=>[name,measurePlan(state.plan,name==='Popularity-ranked baseline'?baselineRequest:request,state.initial,state.completed)]));
  return { destination:'Hyderabad', method:'deterministic prototype replay', disruptions, eventResults, finalMetrics:final, elapsedMs:Date.now()-started, notes:['Popularity-ranked baseline does not repair after disruptions.','Local repair only accepts a feasible local candidate; otherwise it retains the prior plan.','Full replanning rebuilds flexible stops while protecting completed activities and fixed commitments.','Metrics are prototype measurements, not independently validated research results.'] };
}
