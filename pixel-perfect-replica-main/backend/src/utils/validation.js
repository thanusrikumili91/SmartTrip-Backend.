const interests = new Set(['historical','cultural','nature','museums','entertainment','shopping','religious']);
const access = new Set(['step-free','low-walking','wheelchair','accessible-restrooms']);
const weather = new Set(['avoid-rain','prefer-indoors-heat','cooler-hours']);
const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;

export function validatePlanningRequest(body) {
  const errors = [];
  const mandatory = body?.mandatory, flexible = body?.flexible;
  if (!mandatory || !flexible) return ['mandatory and flexible objects are required'];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(mandatory.startDate || '') || Number.isNaN(Date.parse(`${mandatory.startDate}T00:00:00`))) errors.push('startDate must be YYYY-MM-DD');
  if (![2,3].includes(Number(mandatory.days))) errors.push('days must be 2 or 3');
  if (!Number.isFinite(Number(mandatory.budgetInr)) || Number(mandatory.budgetInr) < 0) errors.push('budgetInr must be a non-negative number');
  if (!timePattern.test(mandatory.dailyHours?.start || '') || !timePattern.test(mandatory.dailyHours?.end || '') || mandatory.dailyHours.end <= mandatory.dailyHours.start) errors.push('dailyHours must contain a valid increasing start/end time');
  if (!Array.isArray(mandatory.accessibilityNeeds) || mandatory.accessibilityNeeds.some(x => !access.has(x))) errors.push('accessibilityNeeds contains an unsupported value');
  if (!Array.isArray(flexible.interests) || flexible.interests.some(x => !interests.has(x))) errors.push('interests contains an unsupported value');
  if (!['low','moderate','high'].includes(flexible.crowdTolerance)) errors.push('crowdTolerance must be low, moderate or high');
  if (!Array.isArray(flexible.weatherPreferences) || flexible.weatherPreferences.some(x => !weather.has(x))) errors.push('weatherPreferences contains an unsupported value');
  if (!Array.isArray(mandatory.commitments)) errors.push('commitments must be an array');
  else {
    for (const c of mandatory.commitments) {
      if (!Number.isInteger(Number(c.day)) || c.day < 1 || c.day > Number(mandatory.days) || !c.title?.trim() || !timePattern.test(c.startsAt || '') || !timePattern.test(c.endsAt || '') || c.endsAt <= c.startsAt) errors.push('Each commitment needs a valid day, title, startsAt and endsAt');
      else if (c.startsAt < mandatory.dailyHours.start || c.endsAt > mandatory.dailyHours.end) errors.push('Fixed commitments must fit inside the daily travel window');
    }
    for (let i=0;i<mandatory.commitments.length;i++) for (let j=i+1;j<mandatory.commitments.length;j++) {
      const a=mandatory.commitments[i], b=mandatory.commitments[j];
      if (a.day===b.day && a.startsAt < b.endsAt && b.startsAt < a.endsAt) errors.push('Fixed commitments on the same day cannot overlap');
    }
  }
  return errors;
}
