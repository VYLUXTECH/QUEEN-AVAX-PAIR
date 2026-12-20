'use strict';
// QUEEN AVAX — pairing engine
// Pairs a WhatsApp number by pairing code and produces a self-contained session
// string:  QUEEN-AVAX~<base64(zlib.deflate(JSON {v, phone, files}))>
// No third-party uploads — the session is handed straight back to the browser.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const pino = require('pino');
const pn = require('awesome-phonenumber');
const {
    makeWASocket, useMultiFileAuthState, makeCacheableSignalKeyStore,
    Browsers, fetchLatestBaileysVersion, delay, DisconnectReason,
} = require('@whiskeysockets/baileys');

const PREFIX = 'QUEEN-AVAX~';
// Custom 8-char pairing code shown in WhatsApp's "Link with phone number"
const PAIR_CODE = (() => {
    const c = String(process.env.PAIR_CODE || 'PA1RAVAX').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
    return c.length === 8 ? c : 'PA1RAVAX';
})();
const WORK_DIR = path.join(process.cwd(), 'tmp_auth');
const SESSION_TTL_MS = 10 * 60 * 1000;   // session kept after pairing
const PAIR_TIMEOUT_MS = 5 * 60 * 1000;   // time to enter the pairing code
const MAX_RECONNECTS = 3;

const sessions = new Map(); // sid -> entry

const randSid = () => crypto.randomBytes(9).toString('base64url');

function normalizePhone(raw) {
    const num = String(raw || '').replace(/[^0-9]/g, '');
    if (!num) return { error: 'Phone number is required' };
    const p = pn('+' + num);
    if (!p.isValid()) return { error: 'Invalid phone number — include the country code' };
    return { phone: p.getNumber('e164').replace('+', '') };
}

function getStatus(sid) {
    const s = sessions.get(sid);
    if (!s) return { status: 'unknown' };
    if (s.status === 'ready' && Date.now() - s.at > SESSION_TTL_MS) {
        sessions.delete(sid);
        return { status: 'expired' };
    }
    return { status: s.status, code: s.code || undefined, session: s.session || undefined, error: s.error || undefined };
}

async function cleanup(s) {
    try { s.sock?.ev?.removeAllListeners?.(); await s.sock?.end?.(); } catch {}
    s.sock = null;
    try { fs.rmSync(s.dir, { recursive: true, force: true }); } catch {}
}

function encodeSession(dir, phone) {
    const files = {};
    for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.json')) continue;
        try { files[f] = fs.readFileSync(path.join(dir, f), 'utf8'); } catch {}
    }
    const payload = JSON.stringify({ v: 1, phone, files });
    return PREFIX + zlib.deflateSync(Buffer.from(payload), { level: 9 }).toString('base64');
}

async function startPairing(rawNumber) {
    const norm = normalizePhone(rawNumber);
    if (norm.error) return { error: norm.error };
    const phone = norm.phone;

    const sid = randSid();
    const dir = path.join(WORK_DIR, 's_' + sid);
    const entry = { status: 'waiting', code: null, session: null, error: null, phone, at: Date.now(), sock: null, dir, reconnects: 0 };
    sessions.set(sid, entry);

    let paired = false;

    const boot = async () => {
        try {
            fs.mkdirSync(dir, { recursive: true });
            const { state, saveCreds } = await useMultiFileAuthState(dir);
            const { version } = await fetchLatestBaileysVersion();
            const sock = makeWASocket({
                version,
                auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' })) },
                logger: pino({ level: 'silent' }),
                browser: Browsers.macOS('Safari'), // same identity as the QUEEN AVAX loader
                printQRInTerminal: false,
                markOnlineOnConnect: false,
                syncFullHistory: false,
                defaultQueryTimeoutMs: 60000,
                connectTimeoutMs: 60000,
                keepAliveIntervalMs: 30000,
            });
            entry.sock = sock;
            sock.ev.on('creds.update', saveCreds);

            sock.ev.on('connection.update', async ({ connection, lastDisconnect }) => {
                if (connection === 'open') {
                    if (paired) return;
                    paired = true;
                    try {
                        await delay(1200);
                        entry.session = encodeSession(dir, phone);
                        entry.status = 'ready';
                        entry.at = Date.now();
                        // polish: drop the royal "session generated" card into the
                        // bot's own chat so the user has it on WhatsApp as well
                        try {
                            const selfJid = sock.user?.id || (phone + '@s.whatsapp.net');
                            await sock.sendMessage(selfJid, { text: successMessage(phone, entry.session) });
                        } catch {}
                    } catch (e) {
                        entry.status = 'error';
                        entry.error = 'Could not build the session — try again';
                    } finally {
                        await cleanup(entry);
                    }
                } else if (connection === 'close' && !paired) {
                    const code = lastDisconnect?.error?.output?.statusCode;
                    if (code === DisconnectReason.loggedOut || code === 401) {
                        entry.status = 'error';
                        entry.error = 'Pairing was cancelled or the code expired';
                        await cleanup(entry);
                    } else if (entry.code && entry.reconnects < MAX_RECONNECTS) {
                        entry.reconnects++;
                        await delay(2000);
                        await boot();
                    } else if (!entry.code) {
                        entry.status = 'error';
                        entry.error = 'Connection closed — try again';
                        await cleanup(entry);
                    }
                }
            });

            if (!sock.authState.creds.registered && !entry.code) {
                await delay(1500);
                try {
                    let code;
                    try { code = await sock.requestPairingCode(phone, PAIR_CODE); }
                    catch { code = await sock.requestPairingCode(phone); }
                    code = code?.match(/.{1,4}/g)?.join('-') || code;
                    entry.code = code;
                } catch (e) {
                    entry.status = 'error';
                    entry.error = 'Could not get a pairing code — WhatsApp may be rate-limiting this number. Try again in a few minutes';
                    await cleanup(entry);
                }
            }
        } catch (e) {
            entry.status = 'error';
            entry.error = 'Pairing service unavailable — try again';
            await cleanup(entry);
        }
    };

    await boot();
    for (let i = 0; i < 40 && entry.status === 'waiting' && !entry.code; i++) await delay(250);
    if (entry.status === 'error') return { error: entry.error };

    setTimeout(async () => {
        if (entry.status === 'waiting') {
            entry.status = 'expired';
            entry.error = 'Pairing code expired — request a new one';
            await cleanup(entry);
        }
    }, PAIR_TIMEOUT_MS).unref();

    return { sid, code: entry.code };
}

setInterval(() => {
    const now = Date.now();
    for (const [sid, s] of sessions) {
        if (['expired', 'error'].includes(s.status) && now - s.at > SESSION_TTL_MS) sessions.delete(sid);
        else if (s.status === 'ready' && now - s.at > SESSION_TTL_MS) sessions.delete(sid);
    }
    try {
        fs.mkdirSync(WORK_DIR, { recursive: true });
        for (const d of fs.readdirSync(WORK_DIR)) {
            const p = path.join(WORK_DIR, d);
            try { if (now - fs.statSync(p).mtimeMs > 30 * 60 * 1000) fs.rmSync(p, { recursive: true, force: true }); } catch {}
        }
    } catch {}
}, 60 * 1000).unref();

function successMessage(phone, session) {
    const stamp = new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
    const body = session.length > 32000 ? session.slice(0, 32000) + '\n…(truncated — copy the full session from the pair page)' : session;
    return [
        '╭┈┈❍ 👑 *QUEEN AVAX* 👑',
        '┊',
        '┊ ✅ *SESSION GENERATED*',
        `┊ 📱 *NUMBER* : +${phone}`,
        `┊ 🕒 *TIME* : ${stamp}`,
        '┊',
        '┊ 🔐 *YOUR SESSION ID*',
        '┊ Copy everything below and paste it into',
        '┊ the *SESSION_ID* variable of your deployment.',
        '┊',
        body,
        '┊',
        '┊ ⚠️ Never share this session with anyone.',
        '┊ Anyone who has it controls your WhatsApp.',
        '╰┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈⭘',
    ].join('\n');
}

module.exports = { startPairing, getStatus, normalizePhone, PREFIX, PAIR_CODE, successMessage };
