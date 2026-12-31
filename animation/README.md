# Growth animation

Renders a 30 second, 1920x1080 video of the map filling in over time, from the
daily `data.geojson` snapshots in this repository's git history. The first pass
is worldwide. The second zooms in to the Salish Sea and western Washington, and
its counts and chart cover only what is in view.

There are two versions:

- **tags**: colored by tag, as on the live map
- **user**: features last edited by one OSM user, against everyone else

## Usage

Needs Python 3.9+, Node 18+, ffmpeg and the full git history (`git fetch --unshallow`
if your clone is shallow).

```bash
cd animation
npm install
npx playwright install chromium
python3 build_data.py --user Alan
node render.js tags
node render.js user
```

Videos are written to `out/`. Leave out `--user` if you only want the tags version.
To check single frames instead of rendering everything, list times in seconds:
`node render.js tags --at=0,12,30`.

## How the data is prepared

`build_data.py` writes `data.json`:

- The current query's `!highway` rule is applied to every snapshot, so roads
  named "Totem Pole Lane" don't appear and then vanish in December 2026.
- Two snapshots are skipped: the template's sample data in the first commit, and
  one from April 30, 2026 that is missing ways and relations.
- The last editor comes from `@user` where a snapshot has it. Older snapshots
  don't, so it is looked up in the OSM API's edit history and cached in
  `osm_history.json`.

"Added" means a feature first appeared in the data. Some were already in OSM and
only started matching the query later.

The camera path, crop and colors are at the top of `anim.js`.
