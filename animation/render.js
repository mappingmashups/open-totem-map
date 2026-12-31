// Usage: node render.js [tags|user] [--at=SECONDS,SECONDS,...]
const { chromium } = require('playwright');
const { spawnSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const SECONDS = 30, FPS = 30;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const mode = process.argv[2] === 'user' ? 'user' : 'tags';
const at = process.argv.find((a) => a.startsWith('--at='))?.slice(5).split(',').map(Number);
const out = path.join(__dirname, 'out');
const frames = path.join(out, `frames-${mode}`);

const server = http.createServer((request, response) => {
    const file = path.join(__dirname, path.normalize(new URL(request.url, 'http://localhost').pathname));
    fs.readFile(file, (error, body) => {
        response.writeHead(error ? 404 : 200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
        response.end(body);
    });
});

async function openPage(browser) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.5 });
    page.on('pageerror', (error) => console.error(error.message));
    page.on('requestfailed', (request) => console.error('Failed to load', request.url()));
    await page.goto(`http://localhost:${server.address().port}/index.html?mode=${mode}`);
    await page.evaluate(() => window.ready);
    return page;
}

async function renderRange(from, to) {
    const browser = await chromium.launch();
    const page = await openPage(browser);
    for (let i = from; i < to; i++) {
        await page.evaluate((s) => seek(s), i / FPS);
        await page.screenshot({ path: path.join(frames, `${String(i).padStart(4, '0')}.jpg`), type: 'jpeg', quality: 96 });
    }
    await browser.close();
}

async function main() {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    fs.mkdirSync(out, { recursive: true });

    if (at) {
        const browser = await chromium.launch();
        const page = await openPage(browser);
        for (const s of at) {
            const file = path.join(out, `${mode}-${s}.png`);
            console.log(file, await page.evaluate((x) => seek(x), s));
            await page.screenshot({ path: file });
        }
        await browser.close();
        return;
    }

    fs.rmSync(frames, { recursive: true, force: true });
    fs.mkdirSync(frames);
    const total = SECONDS * FPS, workers = Math.min(4, os.cpus().length);
    console.log(`Rendering ${total} frames with ${workers} browsers...`);
    await Promise.all(Array.from({ length: workers }, (_, w) =>
        renderRange(Math.floor((w * total) / workers), Math.floor(((w + 1) * total) / workers))));

    const video = path.join(out, `open-totem-map-${mode}.mp4`);
    const { status } = spawnSync('ffmpeg', ['-v', 'error', '-y', '-framerate', String(FPS), '-i', path.join(frames, '%04d.jpg'),
        '-c:v', 'libx264', '-crf', '18', '-preset', 'fast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', video], { stdio: 'inherit' });
    if (status !== 0) throw new Error('ffmpeg failed');
    fs.rmSync(frames, { recursive: true });
    console.log(`Wrote ${video}`);
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => server.close());
