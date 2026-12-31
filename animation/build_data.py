#!/usr/bin/env python3
"""Build data.json for the animation from the git history of data.geojson."""

import argparse
import json
import subprocess
import time
import urllib.request
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
CACHE = HERE / "osm_history.json"
API = "https://api.openstreetmap.org/api/0.6/"

# The template's sample data, and a snapshot missing its ways and relations
SKIP_COMMITS = ("322e912", "78503e4")
OTHER_KEYS = ("sculpture_type", "man_made", "monument", "culture")


def git(*args):
    return subprocess.check_output(["git", "-C", str(HERE.parent), *args], text=True)


def tag_group(props):
    """1: artwork_type=totem_pole, 2: other totem pole tags, 3: possible (as in script.js)."""
    if str(props.get("artwork_type", "")).lower() == "totem_pole":
        return 1
    if any(str(props.get(k, "")).lower() == "totem_pole" for k in OTHER_KEYS):
        return 2
    return 3


def matches_current_query(props):
    """Apply the query's later [!"highway"] rule, which only affects name matches."""
    return (
        "highway" not in props
        or tag_group(props) < 3
        or props.get("culture") == "totem pole"
        or "totem pole" in props.get("description", "").lower()
    )


def load_snapshots():
    snapshots = []
    for line in git("log", "--reverse", "--format=%H %cI", "--", "data.geojson").splitlines():
        commit, date = line.split()
        if commit.startswith(SKIP_COMMITS):
            continue
        features = json.loads(git("show", f"{commit}:data.geojson"))["features"]
        time_utc = datetime.fromisoformat(date).astimezone(timezone.utc)
        snapshots.append((
            time_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
            [f for f in features if matches_current_query(f["properties"])],
        ))
    return snapshots


def api_get(path):
    request = urllib.request.Request(API + path, headers={"User-Agent": "osm-history-lookup/1.0"})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                return json.load(response)["elements"]
        except OSError:
            if attempt == 3:
                raise
            time.sleep(5 * (attempt + 1))


def fetch_histories(ids, since):
    """Return {id: [[timestamp, user], ...]}, oldest first.

    Full history is fetched only for features edited after `since`; for the rest
    the current version was already the latest at every snapshot.
    """
    by_type = defaultdict(list)
    for osm_id in ids:
        osm_type, number = osm_id.split("/")
        by_type[osm_type].append(number)

    current = {}
    for osm_type, numbers in by_type.items():
        for i in range(0, len(numbers), 150):
            batch = ",".join(numbers[i:i + 150])
            for e in api_get(f"{osm_type}s.json?{osm_type}s={batch}"):
                current[f"{osm_type}/{e['id']}"] = e

    histories = {}
    for osm_id, element in current.items():
        versions = [element]
        if element["version"] > 1 and element["timestamp"] >= since:
            versions = api_get(f"{osm_id}/history.json")
            time.sleep(0.1)
        histories[osm_id] = [[v["timestamp"], v.get("user")] for v in versions]
    return histories


def last_editor(feature, date, histories):
    props = feature["properties"]
    if "@user" in props:
        return props["@user"]
    versions = histories[props["@id"]]
    return next((user for when, user in reversed(versions) if when <= date), versions[0][1])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--user", help="OSM username to highlight in the 'user' version")
    args = parser.parse_args()

    snapshots = load_snapshots()
    histories = {}
    if args.user:
        ids = {f["properties"]["@id"] for _, fs in snapshots for f in fs if "@user" not in f["properties"]}
        cached = json.loads(CACHE.read_text()) if CACHE.exists() else {}
        # Refetch everything if any is missing, so one cache is from one moment
        histories = cached if ids <= cached.keys() else fetch_histories(ids, snapshots[0][0][:10])
        CACHE.write_text(json.dumps(histories))

    output = {"user": args.user, "snapshots": []}
    for date, features in snapshots:
        points = []
        for f in features:
            props = f["properties"]
            editor = (1 if last_editor(f, date, histories) == args.user else 2) if args.user else None
            points.append([props["@id"], *f["geometry"]["coordinates"], tag_group(props), editor])
        output["snapshots"].append({"date": date[:10], "points": points})
    (HERE / "data.json").write_text(json.dumps(output))

    for s in (output["snapshots"][0], output["snapshots"][-1]):
        print(s["date"], len(s["points"]), "features, tags", dict(sorted(Counter(p[3] for p in s["points"]).items())),
              *([f"last edited by {args.user}: {sum(p[4] == 1 for p in s['points'])}"] if args.user else []))


if __name__ == "__main__":
    main()
