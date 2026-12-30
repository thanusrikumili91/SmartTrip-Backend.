import 'dotenv/config';
import { app, initializeApp } from './app.js';
const port = Number(process.env.PORT || 5000);
const store = await initializeApp();
console.log(`SmartTrip storage: ${store.connected ? 'MongoDB Atlas' : 'in-memory fallback'}`);
app.listen(port, () => console.log(`SmartTrip API listening on http://localhost:${port}`));
