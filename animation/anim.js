// Draws any moment of the animation: render.js calls seek(seconds) for each frame.

const MAP_W = 850, MAP_H = 720, DAY = 864e5;
const START_VIEW = { lon: -125.5, lat: 48.5, zoom: 2 };   // same as the live map
const GLOBE_END = { lon: -85, lat: 52, zoom: 2.15 };
const REGION = { lon: -123.5, lat: 48.15, zoom: 6.75 };   // second pass; also what its counts cover
const SWITCH_AT = 16.5;                                   // side panel changes from worldwide to in-view

// Groups are listed top to bottom as in the table; the chart stacks them from the last one up
const MODES = {
    tags: {
        column: 3,
        groups: [
            { id: 1, color: '#2ecc71', ripple: '20,120,65', label: () => 'artwork_type=totem_pole' },
            { id: 3, color: '#eeeeee', ripple: '20,120,65', label: () => 'possible (need confirmation)' },
            { id: 2, color: '#ecbc75', ripple: '20,120,65', label: () => 'other totem pole tags' },
        ],
    },
    user: {
        column: 4,
        groups: [
            { id: 2, color: '#d6d6d6', ripple: '90,90,90', label: () => 'last edited by others' },
            { id: 1, color: '#2a78d6', ripple: '28,92,171', label: (user) => `last edited by ${user}` },
        ],
    },
};

const mode = new URLSearchParams(location.search).get('mode') === 'user' ? 'user' : 'tags';
const { column, groups } = MODES[mode];
const groupById = Object.fromEntries(groups.map((g) => [g.id, g]));

const $ = (id) => document.getElementById(id);
const clamp = (x) => Math.max(0, Math.min(1, x));
const ease = (x) => x * x * (3 - 2 * x);
const mix = (a, b, x) => a + (b - a) * x;
const formatDate = (t, options) => new Date(t).toLocaleDateString('en-US', { timeZone: 'UTC', ...options });
const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `\u2212${-n}` : '0');
const total = (counts) => groups.reduce((sum, g) => sum + counts[g.id], 0);

let user, snapshots, start, end;
const firstSeen = new Map();    // feature id -> date it first appeared
const takenOver = new Map();    // feature id -> dates its last editor became the highlighted user

// Web Mercator test for whether a point falls inside the REGION camera's frame
const worldSize = 512 * 2 ** REGION.zoom;
const mercatorY = (lat) => ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * worldSize;
function inRegion(lon, lat) {
    return Math.abs(((lon - REGION.lon) / 360) * worldSize) <= MAP_W / 2
        && Math.abs(mercatorY(lat) - mercatorY(REGION.lat)) <= MAP_H / 2;
}

function prepare(data) {
    user = data.user;
    if (mode === 'user' && !user) throw new Error('data.json has no user: run build_data.py --user NAME');
    snapshots = data.snapshots.map(({ date, points }) => {
        const world = Object.fromEntries(groups.map((g) => [g.id, 0]));
        const region = { ...world };
        const features = points.map((p) => ({ id: p[0], lon: p[1], lat: p[2], group: p[column] }));
        for (const f of features) {
            world[f.group]++;
            if (inRegion(f.lon, f.lat)) region[f.group]++;
        }
        return { t: Date.parse(date), features, world, region };
    });
    start = snapshots[0].t;
    end = snapshots.at(-1).t;

    let previous = new Map();
    for (const { t, features } of snapshots) {
        for (const f of features) {
            if (!firstSeen.has(f.id)) firstSeen.set(f.id, t);
            if (mode === 'user' && f.group === 1 && previous.get(f.id) === 2) {
                takenOver.set(f.id, [...(takenOver.get(f.id) || []), t]);
            }
        }
        previous = new Map(features.map((f) => [f.id, f.group]));
    }

    $('table').innerHTML = `<tr><th></th><th>Count</th><th>Since ${formatDate(start, { month: 'short', day: 'numeric' })}</th></tr>`;
    for (const g of groups) {
        const row = $('table').insertRow();
        const swatch = document.createElement('span');
        swatch.className = 'swatch';
        swatch.style.background = g.color;
        row.insertCell().append(swatch, g.label(user));
        row.insertCell().innerHTML = `<b id="count${g.id}"></b>`;
        row.insertCell().id = `change${g.id}`;
    }
    $('note').textContent = `Larger dots on the map were added after ${formatDate(start, { month: 'long', day: 'numeric', year: 'numeric' })}`;
}

// Seconds: 0-2 hold, 2-12 globe pass, 12-14 hold, 14-17 fly in while rewinding,
// 17-18 hold, 18-27 region pass, 27-30 hold. Returns progress through the dates, 0 to 1.
function progress(s) {
    if (s < 14) return clamp((s - 2) / 10);
    if (s < 17) return 1 - ease(clamp((s - 14) / 2));
    return clamp((s - 18) / 9);
}

function camera(s) {
    const turn = ease(clamp((s - 1) / 12));
    const fly = ease(clamp((s - 14) / 3));
    const pan = ease(clamp(fly * 1.6));
    return {
        center: [
            mix(mix(START_VIEW.lon, GLOBE_END.lon, turn), REGION.lon, pan),
            mix(mix(START_VIEW.lat, GLOBE_END.lat, turn), REGION.lat, pan),
        ],
        zoom: mix(mix(START_VIEW.zoom, GLOBE_END.zoom, turn), REGION.zoom, fly),
    };
}

function drawDots(ctx, snapshot, now, s) {
    const rewinding = s >= 14 && s < 18;
    const msPerSecond = (end - start) / (s < 14 ? 10 : 9);
    const afterEnd = s >= 12 && s < 14 ? s - 12 : s >= 27 ? s - 27 : 0;   // lets the last ripples finish
    const secondsSince = (t) => (now - t) / msPerSecond + afterEnd;

    const dots = [];
    for (const f of snapshot.features) {
        if (map.transform.isLocationOccluded(new maplibregl.LngLat(f.lon, f.lat))) continue;
        const { x, y } = map.project([f.lon, f.lat]);
        if (x < -20 || x > MAP_W + 20 || y < -20 || y > MAP_H + 20) continue;

        const added = firstSeen.get(f.id) > start;
        const age = added && !rewinding ? secondsSince(firstSeen.get(f.id)) : Infinity;
        const taken = rewinding ? undefined : takenOver.get(f.id)?.findLast((t) => t <= now);
        let radius = added ? 6 : 4;
        if (age < 0.3) radius *= mix(0.3, 1, age / 0.3) + 0.35 * Math.sin((Math.PI * age) / 0.3);
        dots.push({ x, y, radius, added, group: f.group, rippleAge: taken ? Math.min(age, secondsSince(taken)) : age });
    }
    dots.sort((a, b) => b.group - a.group || a.added - b.added);

    const disc = (d, radius, color) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(d.x, d.y, radius, 0, 7);
        ctx.fill();
    };
    ctx.setTransform(2, 0, 0, 2, 0, 0);
    ctx.clearRect(0, 0, MAP_W, MAP_H);
    // All outlines first, so overlapping dots merge into one shape as on the live map
    for (const d of dots) disc(d, d.radius + 1, '#000');
    for (const d of dots) disc(d, d.radius, groupById[d.group].color);
    ctx.lineWidth = 2.5;
    for (const d of dots) {
        const r = d.rippleAge / 1.1;
        if (r >= 1) continue;
        ctx.strokeStyle = `rgba(${groupById[d.group].ripple},${1 - r})`;
        ctx.beginPath();
        ctx.arc(d.x, d.y, 6 + 30 * (1 - (1 - r) ** 2), 0, 7);
        ctx.stroke();
    }
}

// One stacked bar per week, showing the latest snapshot up to that week's last day (or now)
function drawChart(ctx, now, scope) {
    const left = 26, right = 370, top = 24, bottom = 318, week = 7 * DAY;
    const highest = Math.max(...snapshots.map((x) => total(x[scope])));
    const tick = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000].find((n) => highest / n <= 5);
    const y = (v) => bottom - ((bottom - top) * v) / (highest * 1.04);
    const weeks = Math.floor((end - start) / week) + 1;
    const step = (right - left) / weeks;
    const text = (value, x, yPos) => { ctx.fillStyle = '#555'; ctx.fillText(value, x, yPos); };
    const line = (color, x0, y0, x1, y1) => {
        ctx.strokeStyle = color;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
    };

    ctx.setTransform(2, 0, 0, 2, 0, 0);
    ctx.clearRect(0, 0, 430, 350);
    ctx.font = '12px sans-serif';
    ctx.lineWidth = 1;
    text(scope === 'region' ? 'Features in this view, by week' : 'Features on the map, by week', left, 10);
    for (let v = 0; v <= highest * 1.04; v += tick) {
        line(v ? '#e6e6e6' : '#888', left, y(v) + 0.5, right, y(v) + 0.5);
        text(v, right + 7, y(v) + 4);
    }

    ctx.lineWidth = 0.75;
    for (let i = 0; i < weeks && start + i * week <= now; i++) {
        const until = Math.min(now, start + (i + 1) * week - DAY);
        const counts = snapshots.findLast((x) => x.t <= until)[scope];
        let sum = 0;
        for (const g of [...groups].reverse()) {
            const y0 = y(sum), y1 = y((sum += counts[g.id]));
            ctx.fillStyle = g.color;
            ctx.strokeStyle = '#333';
            ctx.fillRect(left + i * step + 1, y1, step - 2, y0 - y1);
            ctx.strokeRect(left + i * step + 1, y1, step - 2, y0 - y1);
        }
    }

    // Month labels, thinned out if the project runs long enough for them to collide
    const first = new Date(start);
    const every = Math.ceil(28 / ((step * 30) / 7));
    for (let m = 1; ; m++) {
        const t = Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + m, 1);
        if (t > end) break;
        const x = left + ((t - start) / week) * step;
        line('#888', x, bottom, x, bottom + 5);
        if ((m - 1) % every === 0) text(formatDate(t, { month: 'short' }), x, bottom + 18);
    }
}

function drawPanel(snapshot, now, s) {
    const scope = s >= SWITCH_AT ? 'region' : 'world';
    const counts = snapshot[scope], initial = snapshots[0][scope];
    const where = scope === 'region' ? 'in this view' : 'on the map worldwide';
    const added = total(counts) - total(initial);

    $('date').textContent = formatDate(now, { month: 'long', day: 'numeric', year: 'numeric' });
    if (mode === 'user') {
        $('headline').textContent = counts[1];
        $('label').textContent = `last edited by ${user}, of ${total(counts)} ${where}`;
    } else {
        $('headline').textContent = total(counts);
        $('label').textContent = added ? `${where} (${signed(added)} since ${formatDate(start, { month: 'long', day: 'numeric' })})` : where;
    }
    $('scope').style.display = scope === 'region' ? 'block' : 'none';
    for (const g of groups) {
        $(`count${g.id}`).textContent = counts[g.id];
        $(`change${g.id}`).textContent = signed(counts[g.id] - initial[g.id]);
    }
    drawChart($('chart').getContext('2d'), now, scope);

    const opacity = ease(clamp(Math.abs(s - SWITCH_AT) / 0.4));
    for (const id of ['headline', 'label', 'scope', 'chart', 'table']) $(id).style.opacity = opacity;
    return counts;
}

const map = new maplibregl.Map({
    container: 'map',
    style: 'https://tiles.openfreemap.org/styles/positron',
    center: [START_VIEW.lon, START_VIEW.lat],
    zoom: START_VIEW.zoom,
    interactive: false,
    attributionControl: false,
    fadeDuration: 0,
    canvasContextAttributes: { preserveDrawingBuffer: true },
});
map.on('style.load', () => map.setProjection({ type: 'globe' }));

window.ready = Promise.all([
    map.once('load'),
    fetch('data.json').then((response) => response.json()).then(prepare),
]).then(() => true);

window.seek = async (s) => {
    map.jumpTo(camera(s));
    if (!map.loaded() || !map.areTilesLoaded()) {
        await Promise.race([map.once('idle'), new Promise((resolve) => setTimeout(resolve, 20000))]);
    } else {
        await new Promise((resolve) => { map.once('render', resolve); map.triggerRepaint(); });
    }
    const now = Math.round(start + progress(s) * (end - start));
    const snapshot = snapshots.findLast((x) => x.t <= now);
    drawDots($('dots').getContext('2d'), snapshot, now, s);
    return drawPanel(snapshot, now, s);
};
