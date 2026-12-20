# Geographic datasets

`plaza-midwood.json` is an extract of OpenStreetMap data for a small area of Plaza Midwood, Charlotte, NC, produced by `scripts/fetch-osm-area.mjs`.

- Data © OpenStreetMap contributors, available under the Open Database License (ODbL 1.0): https://www.openstreetmap.org/copyright
- This file is a derived database and is distributed under the same ODbL terms. Attribution must stay visible wherever it is displayed; the Geographic 3D view shows it permanently.
- Only physical attributes are kept (footprints, street geometry, parking and landuse areas, mapped trees and lamps). Business names, shop and amenity tags are deliberately not stored.
- Rebuild with `node scripts/fetch-osm-area.mjs plaza-midwood`. The script uses public Overpass servers with mirror fallback; please keep requests infrequent.
