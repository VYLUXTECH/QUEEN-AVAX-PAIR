'use strict';
// QUEEN AVAX — session pair site (server)
const express = require('express');
const path = require('path');
const { startPairing, getStatus } = require('./pair');

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.disable('x-powered-by');
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// tiny per-IP rate limiter (5 pairing attempts / minute)
const hits = new Map();
function rateLimit(req, res, next) {
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    const now = Date.now();
    const arr = (hits.get(ip) || []).filter((t) => now - t < 60_000);
    if (arr.length >= 5) return res.status(429).json({ error: 'Too many attempts — wait a minute and try again' });
    arr.push(now);
    hits.set(ip, arr);
    next();
}

app.post('/api/pair', rateLimit, async (req, res) => {
    try {
        const out = await startPairing((req.body || {}).number);
        if (out.error) return res.status(400).json({ error: out.error });
        res.json(out);
    } catch (e) {
        res.status(500).json({ error: 'Pairing failed — try again' });
    }
});

app.get('/api/session/:sid', (req, res) => {
    res.json(getStatus(req.params.sid));
});

app.get('/', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.get('/pair', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => {
    console.log(`👑 QUEEN AVAX pair site running on http://localhost:${PORT}`);
});

// keep-alive: ignore known harmless Baileys/socket noise
process.on('uncaughtException', (err) => {
    const e = String(err);
    const ignore = ['conflict', 'not-authorized', 'rate-overlimit', 'Connection Closed', 'Timed Out', 'statusCode: 515', 'statusCode: 431', 'stream errored', 'Connection Terminated'];
    if (!ignore.some((x) => e.toLowerCase().includes(x.toLowerCase()))) console.error('uncaughtException:', err);
});
process.on('unhandledRejection', (err) => {
    const e = String(err);
    if (!e.toLowerCase().includes('connection')) console.error('unhandledRejection:', err);
});
