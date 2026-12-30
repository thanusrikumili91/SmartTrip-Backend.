import mongoose from 'mongoose';

const tripSchema = new mongoose.Schema({
  tripId: { type: String, unique: true, index: true },
  destination: { type: String, default: 'Hyderabad' },
  request: { type: mongoose.Schema.Types.Mixed, required: true },
  itinerary: { type: mongoose.Schema.Types.Mixed, default: [] },
  actualSpendInr: { type: Number, default: 0 },
  completedActivityIds: { type: [String], default: [] },
  revisions: { type: [mongoose.Schema.Types.Mixed], default: [] },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
}, { minimize: false });

const Trip = mongoose.models.Trip || mongoose.model('Trip', tripSchema);
const memory = new Map();
let mongoReady = false;

export async function connectStore() {
  const uri = process.env.MONGODB_URI;
  if (!uri) return { connected: false, reason: 'MONGODB_URI is not configured; using in-memory storage.' };
  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 6000 });
    mongoReady = true;
    return { connected: true };
  } catch (error) {
    console.error('MongoDB connection failed; using in-memory storage:', error.message);
    return { connected: false, reason: 'MongoDB unavailable; using in-memory storage.' };
  }
}

export async function saveTrip(trip) {
  trip.updatedAt = new Date();
  if (mongoReady) return Trip.findOneAndUpdate({ tripId: trip.tripId }, trip, { upsert: true, new: true, setDefaultsOnInsert: true }).lean();
  memory.set(trip.tripId, structuredClone(trip));
  return structuredClone(trip);
}

export async function getTrip(tripId) {
  if (mongoReady) return Trip.findOne({ tripId }).lean();
  const trip = memory.get(tripId);
  return trip ? structuredClone(trip) : null;
}

export async function updateTrip(tripId, updater) {
  const trip = await getTrip(tripId);
  if (!trip) return null;
  const updated = updater(trip) || trip;
  return saveTrip(updated);
}

export function storageMode() { return mongoReady ? 'mongodb' : 'memory'; }
