import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePlanningRequest } from '../src/utils/validation.js';

const valid = {
  mandatory: { startDate:'2027-01-15', days:2, budgetInr:5000, accessibilityNeeds:[], dailyHours:{start:'09:00',end:'18:00'}, commitments:[] },
  flexible: { interests:['historical','nature'], crowdTolerance:'moderate', weatherPreferences:[] }
};

test('accepts a valid SmartTrip request', () => assert.deepEqual(validatePlanningRequest(valid), []));
test('rejects invalid trip length and time window', () => {
  const bad = structuredClone(valid); bad.mandatory.days = 5; bad.mandatory.dailyHours = {start:'18:00',end:'09:00'};
  const errors = validatePlanningRequest(bad);
  assert.ok(errors.some(x=>x.includes('days')));
  assert.ok(errors.some(x=>x.includes('dailyHours')));
});
test('rejects a commitment outside the trip', () => {
  const bad = structuredClone(valid); bad.mandatory.commitments = [{day:3,title:'Meeting',startsAt:'12:00',endsAt:'13:00'}];
  assert.ok(validatePlanningRequest(bad).some(x=>x.includes('commitment')));
});
