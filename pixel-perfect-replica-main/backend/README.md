# SmartTrip backend

Node.js + Express REST API for the SmartTrip 48-hour challenge prototype. The backend implements initial itinerary generation, deterministic three-level repair, constraint validation, trip persistence, completion tracking, actual-spend tracking, and route/weather adapters.

## Requirements

- Node.js 18.18+ (Node 20 LTS recommended)
- npm
- MongoDB Atlas connection string (optional for local demo; without it the API uses in-memory storage)

## Run locally

```bash
cd backend
npm install
cp .env.example .env
# Set MONGODB_URI in .env if you want persistent MongoDB Atlas storage
npm run dev
```

API listens on `http://localhost:5000`.

In the project root, create `.env` with:

```env
VITE_API_BASE_URL=http://localhost:5000
```

Then run the existing frontend in a separate terminal:

```bash
npm install
npm run dev
```

## REST endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/health` | Backend health and storage mode |
| GET | `/api/places` | Curated Hyderabad prototype POIs |
| POST | `/api/trips` | Validate constraints and generate initial itinerary |
| POST | `/api/evaluations/compare` | Replay disruptions and compare popularity-ranked, local-repair and full-replanning strategies |
| GET | `/api/trips/:tripId` | Read saved trip and revision history |
| POST | `/api/trips/:tripId/replan` | Apply traveller feedback or a disruption and regenerate the itinerary |
| POST | `/api/trips/:tripId/activities/:activityId/complete` | Mark a stop complete so future repairs protect it |
| POST | `/api/trips/:tripId/expenses` | Record actual spend so replanning uses the remaining budget |

### Initial plan request

```json
{
  "mandatory": {
    "startDate": "2027-01-15",
    "days": 2,
    "budgetInr": 5000,
    "accessibilityNeeds": [],
    "dailyHours": { "start": "09:00", "end": "18:00" },
    "commitments": []
  },
  "flexible": {
    "interests": ["historical", "nature"],
    "crowdTolerance": "moderate",
    "weatherPreferences": ["avoid-rain"]
  }
}
```

### Strategy comparison request

```json
{
  "request": {
    "mandatory": { "startDate":"2027-01-15", "days":2, "budgetInr":5000, "accessibilityNeeds":[], "dailyHours":{"start":"09:00","end":"18:00"}, "commitments":[] },
    "flexible": { "interests":["historical","nature"], "crowdTolerance":"moderate", "weatherPreferences":[] }
  },
  "disruptions": ["Heavy rain near Golconda Fort", "Shilparamam is closed"]
}
```

The response reports constraint-satisfaction rate (CSR), activity coverage, original-activity preservation, hard-constraint checks and elapsed time for each strategy. These are prototype replay metrics, not claimed research results.

### Replan request

```json
{ "disruption": "Heavy rain near Golconda Fort; replace the outdoor visit." }
```

or

```json
{ "feedback": "Start later, add more nature places, and reduce travel on Day 2." }
```

The response includes the new itinerary, revision number, repair level, repair scope, feasibility and any hard-constraint violations.

## Three-level repair

1. **Local repair:** Keep unaffected activities, completed stops and fixed commitments; replace the named/affected activity where feasible.
2. **Same-day repair:** If local repair fails, rebuild the affected day's remaining flexible schedule while preserving other days.
3. **Cross-day repair:** If same-day repair fails, rebuild future flexible schedules across the trip while retaining completed activities and fixed commitments.

Every candidate is checked against the full remaining itinerary. The solver is deterministic and bounded to a curated Hyderabad POI dataset. It is a prototype heuristic, not a globally optimal solver.

## Data and limitations

- POIs, opening hours, admission estimates and accessibility flags are curated prototype data. Verify with venues before travel.
- Crowd levels are simulated; they are not live crowd measurements.
- Open-Meteo forecast and OSRM road routing are attempted. If either service is unavailable, weather is labelled unavailable and routing falls back to an estimated straight-line-derived distance/time.
- Cost estimates cover listed entry costs and an approximate local transport amount. Meals, accommodation, shopping and booking charges are not included.
- The prototype is Hyderabad-only, matching the supplied frontend and challenge scope.
- MongoDB Atlas is used when `MONGODB_URI` is configured. In-memory fallback is cleared when the backend process restarts.
- The prototype does not book, cancel or modify real reservations.

## Tests

```bash
npm test
npm run check
```
