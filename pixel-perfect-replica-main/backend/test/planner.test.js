import test from 'node:test';
import assert from 'node:assert/strict';
import { generateInitialPlan, replanTrip } from '../src/services/planner.js';

const originalFetch = globalThis.fetch;
const request = {
  mandatory: { startDate:'2027-01-15', days:2, budgetInr:5000, accessibilityNeeds:[], dailyHours:{start:'09:00',end:'18:00'}, commitments:[] },
  flexible: { interests:['historical','nature','museums'], crowdTolerance:'moderate', weatherPreferences:[] }
};

function mockExternalApis() {
  globalThis.fetch = async (url) => {
    if (String(url).includes('open-meteo')) return new Response(JSON.stringify({daily:{precipitation_probability_max:[10],temperature_2m_max:[29]}}),{status:200,headers:{'content-type':'application/json'}});
    return new Response(JSON.stringify({routes:[{distance:4200,duration:720}]}),{status:200,headers:{'content-type':'application/json'}});
  };
}

test('initial plan returns scheduled days and a cost estimate', async () => {
  mockExternalApis();
  try {
    const result = await generateInitialPlan(request);
    assert.equal(result.itinerary.length,2);
    assert.ok(result.itinerary.every(day=>Array.isArray(day.stops)));
    assert.ok(Number.isFinite(result.estimatedBudgetInr));
    assert.ok(result.itinerary.flatMap(day=>day.stops).some(stop=>!stop.fixed));
  } finally { globalThis.fetch = originalFetch; }
});

test('traveller feedback triggers a new repair revision', async () => {
  mockExternalApis();
  try {
    const initial = await generateInitialPlan(request);
    const trip = { request, itinerary:initial.itinerary, completedActivityIds:[], actualSpendInr:0 };
    const result = await replanTrip(trip,'Start later and add more nature places on Day 2');
    assert.equal(result.itinerary.length,2);
    assert.ok(result.repairLevel?.startsWith('Level 3'));
    assert.equal(result.changeSummary,'Start later and add more nature places on Day 2');
  } finally { globalThis.fetch = originalFetch; }
});

test('completed activities remain in the itinerary after replanning', async () => {
  mockExternalApis();
  try {
    const initial = await generateInitialPlan(request);
    const completed = initial.itinerary.flatMap(day=>day.stops).find(stop=>!stop.fixed);
    const trip = { request, itinerary:initial.itinerary, completedActivityIds:[completed.id], actualSpendInr:300 };
    const result = await replanTrip(trip,'Start later and add more nature places');
    const retained = result.itinerary.flatMap(day=>day.stops).find(stop=>stop.id===completed.id);
    assert.ok(retained, 'completed activity should remain in the revised itinerary');
    assert.equal(retained.completed,true);
    assert.equal(result.actualSpendInr,300);
  } finally { globalThis.fetch = originalFetch; }
});



test('a reported closure triggers a full-trip reschedule and preserves completed stops', async () => {
  mockExternalApis();
  try {
    const initial = await generateInitialPlan(request);
    const originalStops = initial.itinerary.flatMap(day => day.stops);
    const completed = originalStops.find(stop => !stop.fixed);
    const toClose = originalStops.find(stop => !stop.fixed && stop.id !== completed.id);
    const trip = {
      request,
      itinerary: initial.itinerary,
      completedActivityIds: [completed.id],
      actualSpendInr: 250
    };
    const result = await replanTrip(trip, `${toClose.title} is closed`);
    const revisedStops = result.itinerary.flatMap(day => day.stops);
    assert.ok(revisedStops.some(stop => stop.id === completed.id && stop.completed));
    assert.ok(!revisedStops.some(stop => stop.poiId === toClose.poiId));
    assert.equal(result.repairScope, 'all remaining activities across the trip');
    assert.equal(result.escalationLevel, 3);
    assert.equal(result.actualSpendInr, 250);
  } finally { globalThis.fetch = originalFetch; }
});

test('evaluation replay compares baseline, local repair and full replanning', async () => {
  mockExternalApis();
  try {
    const { comparePlanningStrategies } = await import('../src/services/planner.js');
    const result = await comparePlanningStrategies(request,['Heavy rain near Golconda Fort']);
    assert.equal(result.eventResults.length,1);
    assert.ok(result.finalMetrics['Popularity-ranked baseline']);
    assert.ok(result.finalMetrics['Local repair']);
    assert.ok(result.finalMetrics['Full replanning']);
  } finally { globalThis.fetch = originalFetch; }
});
