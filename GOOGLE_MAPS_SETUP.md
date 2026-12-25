# Google Routes API (optional)
Maps in RescueRelay use OpenStreetMap through Leaflet. They need no key and no setup.

The only Google service left is the **Routes API**, which gives driving routes and traffic-aware ETAs for pickups. It is optional. Without a key the app shows a simulated route that does not follow real roads, labeled as simulated.

## Turn it on
1. In Google Cloud, enable the Routes API and create an API key.
2. Restrict the key to the Routes API (and to your server's IP address if you can).
3. Set `GOOGLE_ROUTES_API_KEY` on the server (an environment variable in Render or `.env`). Never put it in the repository and never send it to browsers.
4. Optional tuning: `ROUTING_PROVIDER` (`google`, `mock`, `none`), `ROUTING_TIMEOUT_MS`, `ROUTING_MAX_REQUESTS_PER_MINUTE`. See `.env.example`.

## Cost and limits
The server limits how often it asks for a route (`ROUTING_MIN_RECALC_INTERVAL_MS`, `ROUTING_MAX_RECALCS_PER_PICKUP`, `ROUTING_MAX_REQUESTS_PER_MINUTE`). Check Google's current pricing before leaving it on for a public demo.
