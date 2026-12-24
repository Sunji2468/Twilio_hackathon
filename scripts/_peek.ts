import '../server/env';
import fs from 'node:fs';
import { config } from '../server/config';
import { connectDb, disconnectDb, getDb } from '../server/db/connection';
await connectDb({ url: config.database.url, schema: config.database.schema, caCertPath: config.database.caCertPath || undefined });
const rows = await getDb().prepare(`SELECT id, name, contact_name, verification_status FROM rescuerelay_restaurants WHERE LOWER(name) LIKE '%amaru%' OR LOWER(name) LIKE '%test kitchen%'`).all();
fs.writeFileSync(process.env.TEMP + '\\rr-peek.txt', JSON.stringify(rows.map((r) => ({ id: r.id, name: r.name, contactNameLooksLikePhone: /^[\d\s()+-]+$/.test(String(r.contact_name)), contactNameChars: String(r.contact_name).length, status: r.verification_status })), null, 1));
await disconnectDb();
