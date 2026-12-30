import express from 'express';
import cors from 'cors';
import { randomUUID } from 'node:crypto';
import { POIS } from './data/pois.js';
import { generateInitialPlan, replanTrip, comparePlanningStrategies } from './services/planner.js';
import { connectStore, getTrip, saveTrip, updateTrip, storageMode } from './services/store.js';
import { validatePlanningRequest } from './utils/validation.js';

export const app = express();
app.use(cors({ origin: (process.env.CLIENT_ORIGIN || 'http://localhost:5173').split(',').map(x=>x.trim()), credentials:true }));
app.use(express.json({ limit:'1mb' }));

app.get('/api/health', (_req,res) => res.json({ status:'ok', service:'SmartTrip API', storage:storageMode(), destination:'Hyderabad', dataMode:'curated POIs; crowd levels simulated' }));
app.get('/api/places', (_req,res) => res.json({ destination:'Hyderabad', count:POIS.length, places:POIS.map(({id,name,area,category,lat,lng,cost,duration,indoor,stepFree,wheelchair,opens,closes,description})=>({id,name,area,category,lat,lng,costInr:cost,durationMinutes:duration,indoor,stepFree,wheelchair,opens,closes,description})) }));

app.post('/api/trips', async (req,res,next) => {
  try {
    const errors = validatePlanningRequest(req.body);
    if (errors.length) return res.status(400).json({ error:'Invalid planning request', details:errors });
    const plan = await generateInitialPlan(req.body);
    const tripId = randomUUID();
    const trip = { tripId, destination:'Hyderabad', request:req.body, itinerary:plan.itinerary, actualSpendInr:0, completedActivityIds:[], revisions:[{ revision:1, type:'initial', createdAt:new Date().toISOString(), planSummary:plan.summary }], createdAt:new Date(), updatedAt:new Date() };
    await saveTrip(trip);
    return res.status(201).json({ tripId, status:'accepted', source:'rest', destination:'Hyderabad', ...plan, revision:1 });
  } catch (error) { next(error); }
});

app.post('/api/evaluations/compare', async (req,res,next) => {
  try {
    const errors = validatePlanningRequest(req.body?.request);
    if (errors.length) return res.status(400).json({ error:'Invalid evaluation request', details:errors });
    const disruptions = req.body?.disruptions;
    if (!Array.isArray(disruptions) || disruptions.length === 0 || disruptions.length > 10 || disruptions.some(x=>typeof x!=='string' || !x.trim())) return res.status(400).json({error:'disruptions must contain 1 to 10 non-empty descriptions'});
    const result = await comparePlanningStrategies(req.body.request,disruptions);
    res.json({ evaluationId:randomUUID(), status:'completed', ...result });
  } catch(error) { next(error); }
});

app.get('/api/trips/:tripId', async (req,res,next) => {
  try {
    const trip = await getTrip(req.params.tripId);
    if (!trip) return res.status(404).json({ error:'Trip not found' });
    res.json({ tripId:trip.tripId, destination:trip.destination, request:trip.request, itinerary:trip.itinerary, actualSpendInr:trip.actualSpendInr, completedActivityIds:trip.completedActivityIds, revisions:trip.revisions });
  } catch (error) { next(error); }
});

app.post('/api/trips/:tripId/replan', async (req,res,next) => {
  try {
    const changeText = String(req.body?.feedback || req.body?.disruption || '').trim();
    if (!changeText) return res.status(400).json({ error:'Enter a change or disruption before replanning.' });
    if (changeText.length > 1200) return res.status(400).json({ error:'Change description must be 1,200 characters or fewer.' });
    const trip = await getTrip(req.params.tripId);
    if (!trip) return res.status(404).json({ error:'Trip not found' });
    const result = await replanTrip(trip,changeText);
    const revision = (trip.revisions?.length || 0) + 1;
    const updated = { ...trip, request:result.request, itinerary:result.itinerary, revisions:[...(trip.revisions||[]), { revision, type:'replan', change:changeText, repairLevel:result.repairLevel, feasible:result.feasible, createdAt:new Date().toISOString() }] };
    await saveTrip(updated);
    res.json({ tripId:trip.tripId, status:'replanned', revision, source:'rest', ...result });
  } catch (error) { next(error); }
});

app.post('/api/trips/:tripId/activities/:activityId/complete', async (req,res,next) => {
  try {
    const trip = await updateTrip(req.params.tripId, current => {
      const all = current.itinerary.flatMap(d=>d.stops||[]);
      if (!all.some(s=>s.id===req.params.activityId)) return current;
      if (!current.completedActivityIds.includes(req.params.activityId)) current.completedActivityIds.push(req.params.activityId);
      current.itinerary = current.itinerary.map(d=>({...d,stops:d.stops.map(s=>s.id===req.params.activityId?{...s,completed:true}:s)}));
      return current;
    });
    if (!trip) return res.status(404).json({error:'Trip not found'});
    res.json({status:'ok',completedActivityIds:trip.completedActivityIds});
  } catch(error) { next(error); }
});

app.post('/api/trips/:tripId/expenses', async (req,res,next) => {
  try {
    const amount = Number(req.body?.amountInr);
    if (!Number.isFinite(amount) || amount < 0) return res.status(400).json({error:'amountInr must be a non-negative number'});
    const trip = await updateTrip(req.params.tripId, current => { current.actualSpendInr = (current.actualSpendInr||0)+amount; return current; });
    if (!trip) return res.status(404).json({error:'Trip not found'});
    res.json({status:'ok',actualSpendInr:trip.actualSpendInr,remainingBudgetInr:Math.max(0,trip.request.mandatory.budgetInr-trip.actualSpendInr)});
  } catch(error) { next(error); }
});

app.use((req,res)=>res.status(404).json({error:`Route not found: ${req.method} ${req.path}`}));
app.use((error,_req,res,_next)=>{ console.error(error); res.status(500).json({error:'SmartTrip could not complete the request.',message:process.env.NODE_ENV==='development'?error.message:undefined}); });

export async function initializeApp() { return connectStore(); }
