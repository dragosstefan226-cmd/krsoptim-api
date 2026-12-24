/**
 * KRSoptim Reviews + Admin API
 * Node.js + Express — port 3001 (sau env PORT)
 *
 * Endpoints publice:
 *   GET  /api/reviews       — toate recenziile
 *   POST /api/reviews       — adaugă recenzie
 *   GET  /api/stats         — statistici recenzii
 *   GET  /api/version       — versiunea aplicatiei
 *   GET  /api/health        — health check
 *   GET  /download          — redirect la cel mai recent release
 *
 * Endpoints admin (cer header x-admin-pass):
 *   GET  /api/admin/licenses         — toate licentele
 *   POST /api/admin/generate         — genereaza cheie noua
 *   POST /api/admin/reset-hwid       — sterge HWID-ul unei chei
 *   POST /api/admin/block            — blocheaza (sterge) o cheie
 *   POST /api/admin/set-hwid         — seteaza manual HWID pentru o cheie
 */

'use strict';

const express = require('express');
const cors    = require('cors');
const helmet  = require('helmet');
const fs      = require('fs');
const path    = require('path');
const crypto  = require('crypto');
const { MongoClient, ServerApiVersion } = require('mongodb');

const app  = express();
const PORT = process.env.PORT || 3001;

const LICENTE_FILE  = path.join(__dirname, '..', '..', 'licente.json');
const ADMIN_PASS    = process.env.KRS_ADMIN_PASS || 'KRSoptim1923';
const MONGO_URI     = process.env.MONGODB_URI || 'mongodb+srv://dragosstefan800_db_user:smpG9I9X291toTFF@krsoptim.kqyk4xc.mongodb.net/';

// ── MongoDB client ──
const mongoClient = new MongoClient(MONGO_URI, {
    serverApi: { version: ServerApiVersion.v1, strict: true, deprecationErrors: true }
});
let db = null;
let reviewsCol = null;

async function connectMongo() {
    try {
        await mongoClient.connect();
        db = mongoClient.db('krsoptim');
        reviewsCol = db.collection('reviews');
        console.log('[MongoDB] Conectat cu succes.');
    } catch (e) {
        console.error('[MongoDB] Eroare conectare:', e.message);
    }
}

// ── Pachete valide ──
const VALID_PACKAGES = ['Basic', 'Mid', 'Premium', 'BRONZ', 'SILVER', 'DIAMOND', 'Bronz', 'Silver', 'Diamond'];

// ── Middleware ──
app.use(cors({ origin: '*' }));
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '50kb' }));

// ── Helpers reviews MongoDB ──
async function readReviews() {
    try {
        if (!reviewsCol) return [];
        return await reviewsCol.find({ approved: { $ne: false } }).toArray();
    } catch (e) {
        console.error('[Reviews] Eroare citire:', e.message);
        return [];
    }
}

async function writeReview(review) {
    if (!reviewsCol) throw new Error('MongoDB nedisponibil.');
    await reviewsCol.insertOne(review);
}

function makeId() {
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

function normalizePackage(raw) {
    if (typeof raw !== 'string') return null;
    const exact = VALID_PACKAGES.find(p => p.toLowerCase() === raw.trim().toLowerCase());
    if (exact) return exact;

    const lower = raw.trim().toLowerCase();
    if (lower.includes('bronz') || lower.includes('basic'))   return 'BRONZ';
    if (lower.includes('silver') || lower.includes('mid'))    return 'SILVER';
    if (lower.includes('diamond') || lower.includes('prem'))  return 'DIAMOND';
    return null;
}

function packageCategory(pachet) {
    const p = (pachet || '').toLowerCase();
    if (p.includes('bronz') || p.includes('basic'))  return 'BRONZ';
    if (p.includes('silver') || p.includes('mid'))   return 'SILVER';
    if (p.includes('diamond') || p.includes('prem')) return 'DIAMOND';
    return 'OTHER';
}

// ── GET /api/reviews ──
app.get('/api/reviews', async (req, res) => {
    const reviews = await readReviews();
    const sorted = reviews
        .sort((a, b) => {
            const da = new Date(a.data || 0).getTime() || 0;
            const db = new Date(b.data || 0).getTime() || 0;
            if (db !== da) return db - da;
            return String(b.id || '').localeCompare(String(a.id || ''));
        });
    res.json(sorted);
});

// ── POST /api/reviews ──
app.post('/api/reviews', async (req, res) => {
    const { pachet, rating, descriere, data, user, hwid_hash } = req.body || {};

    const ratingNum = Number(rating);
    if (!Number.isInteger(ratingNum) || ratingNum < 1 || ratingNum > 5) {
        return res.status(400).json({ success: false, error: 'Rating invalid (1-5).' });
    }

    const desc = typeof descriere === 'string' ? descriere.trim() : '';
    if (desc.length > 500) {
        return res.status(400).json({ success: false, error: 'Descrierea poate avea maxim 500 de caractere.' });
    }
    const descFinal = desc.length > 0 ? desc : '—';

    const userName = typeof user === 'string' ? user.trim() : '';
    if (!userName || userName.length > 40) {
        return res.status(400).json({ success: false, error: 'Numele utilizatorului este obligatoriu (max 40 caractere).' });
    }

    const pkg = normalizePackage(pachet);
    if (!pkg) {
        return res.status(400).json({ success: false, error: `Pachet invalid. Valabile: ${VALID_PACKAGES.join(', ')}.` });
    }

    const hwid = typeof hwid_hash === 'string' ? hwid_hash.trim().slice(0, 64) : '';
    if (!hwid) {
        return res.status(400).json({ success: false, error: 'hwid_hash lipsă.' });
    }

    // Anti-spam: 1 recenzie / 24h per hwid_hash
    try {
        if (reviewsCol) {
            const now = Date.now();
            const last = await reviewsCol.findOne(
                { hwid_hash: hwid },
                { sort: { data: -1 } }
            );
            if (last) {
                const lastTime = new Date(last.data || 0).getTime() || 0;
                if ((now - lastTime) < 24 * 60 * 60 * 1000) {
                    const hoursLeft = Math.ceil((24 * 60 * 60 * 1000 - (now - lastTime)) / (60 * 60 * 1000));
                    return res.status(429).json({
                        success: false,
                        error: `Ai deja o recenzie în ultimele 24h. Poți posta din nou peste ${hoursLeft}h.`
                    });
                }
            }
        }
    } catch (e) {
        console.error('[Reviews] Eroare anti-spam:', e.message);
    }

    const review = {
        id: makeId(),
        pachet: pkg,
        rating: ratingNum,
        descriere: descFinal.slice(0, 500),
        data: data || new Date().toISOString().slice(0, 16).replace('T', ' '),
        user: userName.slice(0, 40),
        hwid_hash: hwid,
        avatar_url: typeof req.body.avatar_url === 'string' ? req.body.avatar_url.slice(0, 300) : '',
        approved: true,
    };

    try {
        await writeReview(review);
    } catch (e) {
        return res.status(500).json({ success: false, error: 'Eroare salvare recenzie.' });
    }

    res.status(201).json({ success: true, review });
});

// ── GET /api/stats ──
app.get('/api/stats', async (req, res) => {
    const reviews = await readReviews();
    const total = reviews.length;

    let sum = 0;
    const by_package = { BRONZ: 0, SILVER: 0, DIAMOND: 0, OTHER: 0 };
    reviews.forEach(r => {
        sum += Number(r.rating) || 0;
        const cat = packageCategory(r.pachet);
        if (by_package[cat] !== undefined) by_package[cat]++;
        else by_package.OTHER++;
    });

    res.json({
        total,
        average: total ? Math.round((sum / total) * 10) / 10 : 0,
        by_package: {
            BRONZ:   by_package.BRONZ,
            SILVER:  by_package.SILVER,
            DIAMOND: by_package.DIAMOND,
        },
    });
});

// ── GET /api/health ──
app.get('/api/health', (req, res) => {
    res.json({ ok: true, service: 'krsoptim-api' });
});

// ── POST /api/activate ──
app.post('/api/activate', (req, res) => {
    const { key, hwid, pachet_cerut } = req.body || {};
    if (!key) return res.status(400).json({ success: false, error: 'Cheia lipseste.' });
    if (!hwid) return res.status(400).json({ success: false, error: 'HWID lipseste.' });

    const licenses = readLicente();

    if (!licenses[key]) {
        return res.status(404).json({ success: false, error: 'Cheie inexistenta. Contacteaza adminul pe Discord.' });
    }

    const lic = licenses[key];

    if (lic.blocked) {
        return res.status(403).json({ success: false, error: 'Aceasta cheie a fost blocata.' });
    }

    if (!lic.lifetime && lic.expires) {
        if (new Date(lic.expires) < new Date()) {
            return res.status(403).json({ success: false, error: 'Aceasta cheie a expirat.' });
        }
    }

    // ── Validare tier cheie vs pachet cerut ──
    const tierNorm = {
        'Basic':'Basic','Bronz':'Basic','BRONZ':'Basic',
        'Mid':'Mid','Silver':'Mid','SILVER':'Mid',
        'Premium':'Premium','Diamond':'Premium','DIAMOND':'Premium'
    };
    const tierCheie = tierNorm[lic.pachet] || 'Basic';

    if (pachet_cerut) {
        const tierCerut = tierNorm[pachet_cerut] || pachet_cerut;
        if (tierCheie !== tierCerut) {
            const numeMap = { 'Basic': 'BRONZ', 'Mid': 'SILVER', 'Premium': 'DIAMOND' };
            return res.status(403).json({
                success: false,
                error: `Cheia este de tip ${numeMap[tierCheie] || tierCheie}. Foloseste butonul ${numeMap[tierCheie] || tierCheie} din Dashboard.`
            });
        }
    }

    if (lic.hwid_bound && lic.hwid_bound !== hwid) {
        return res.status(403).json({
            success: false,
            error: 'Aceasta cheie este deja activata pe alt PC. Contacteaza adminul pentru transfer.'
        });
    }

    if (!lic.hwid_bound) {
        lic.hwid_bound = hwid;
        lic.activated_at = new Date().toISOString();
        try { writeLicente(licenses); } catch (e) { console.error('[Activate] Eroare:', e.message); }
    }

    const tierMap = {
        'Basic':'Basic','Mid':'Mid','Premium':'Premium',
        'Bronz':'Basic','Silver':'Mid','Diamond':'Premium',
        'BRONZ':'Basic','SILVER':'Mid','DIAMOND':'Premium'
    };
    const tier = tierMap[lic.pachet] || lic.pachet || 'Basic';

    console.log(`[Activate] ${key} | ${tier} | ${hwid.slice(0,8)}...`);
    res.json({ success: true, tier, key });
});

// ── GET /api/version ──
app.get('/api/version', (req, res) => {
    res.json({
        version: '2.5.0',
        changelog: 'Optimizari noi: MPO OFF, USB Suspend OFF, Delivery Optimization OFF, imbunatatiri majore v2.5.0',
        download_url: 'https://github.com/dragosstefan226-cmd/krsoptim-api/releases/download/v2.5.0/KRSoptim.exe'
    });
});

// ── GET /download — redirect la cel mai recent release ──
const LATEST_DOWNLOAD = 'https://github.com/dragosstefan226-cmd/krsoptim-api/releases/download/v2.5.0/KRSoptim.exe';
app.get('/download', (req, res) => {
    res.redirect(302, LATEST_DOWNLOAD);
});

// ── GET /api/user/license?discord_id=XXX ──
app.get('/api/user/license', (req, res) => {
    const { discord_id, username } = req.query;
    if (!discord_id && !username) return res.status(400).json({ ok: false, error: 'discord_id sau username lipsa.' });

    const licenses = readLicente();
    for (const [key, lic] of Object.entries(licenses)) {
        const tag = (lic.discord_tag || '').toLowerCase().trim();
        const uid = (lic.discord_id || '').trim();

        // cauta dupa ID numeric
        if (discord_id && uid === discord_id) {
            return res.json({ ok: true, key, pachet: lic.pachet, lifetime: lic.lifetime });
        }
        // cauta dupa username exact
        if (username && tag === username.toLowerCase().trim()) {
            return res.json({ ok: true, key, pachet: lic.pachet, lifetime: lic.lifetime });
        }
        // cauta daca discord_tag contine username (ex: "drago#1234" contine "drago")
        if (username && tag.startsWith(username.toLowerCase().trim())) {
            return res.json({ ok: true, key, pachet: lic.pachet, lifetime: lic.lifetime });
        }
    }
    res.json({ ok: false });
});

// ── POST /api/auth/discord ──
app.post('/api/auth/discord', async (req, res) => {
    const { code, redirect_uri } = req.body || {};
    if (!code) return res.status(400).json({ ok: false, error: 'Codul OAuth lipseste.' });

    const DISCORD_CLIENT_ID     = '1559623681171394692';
    const DISCORD_CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET || '';

    if (!DISCORD_CLIENT_SECRET) {
        return res.status(500).json({ ok: false, error: 'Server: DISCORD_CLIENT_SECRET neset.' });
    }

    try {
        const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                client_id:     DISCORD_CLIENT_ID,
                client_secret: DISCORD_CLIENT_SECRET,
                grant_type:    'authorization_code',
                code,
                redirect_uri:  redirect_uri || 'http://localhost:3000/callback',
            }).toString(),
        });
        const tokenData = await tokenRes.json();
        const token = tokenData.access_token;
        if (!token) {
            return res.status(401).json({ ok: false, error: `Discord: ${JSON.stringify(tokenData)}` });
        }

        const userRes = await fetch('https://discord.com/api/users/@me', {
            headers: { Authorization: `Bearer ${token}` },
        });
        const u = await userRes.json();
        const av = u.avatar || '';
        const uid = u.id || '0';

        res.json({
            ok:       true,
            username: u.global_name || u.username || '',
            id:       uid,
            avatar:   av
                ? `https://cdn.discordapp.com/avatars/${uid}/${av}.png?size=128`
                : `https://cdn.discordapp.com/embed/avatars/${(BigInt(uid) >> 22n) % 6n}.png`,
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// ══════════════════════════════════════════════════════
//  ADMIN MIDDLEWARE
// ══════════════════════════════════════════════════════
function requireAdmin(req, res, next) {
    const pass = req.headers['x-admin-pass'] || req.query.pass || '';
    if (pass !== ADMIN_PASS) {
        return res.status(401).json({ success: false, error: 'Acces neautorizat.' });
    }
    next();
}

const adminRateMap = new Map();
function adminRateLimit(req, res, next) {
    const ip = req.ip || req.connection.remoteAddress || 'unknown';
    const now = Date.now();
    const entry = adminRateMap.get(ip) || { count: 0, reset: now + 60000 };
    if (now > entry.reset) { entry.count = 0; entry.reset = now + 60000; }
    entry.count++;
    adminRateMap.set(ip, entry);
    if (entry.count > 60) {
        return res.status(429).json({ success: false, error: 'Prea multe cereri. Încearcă din nou peste un minut.' });
    }
    next();
}

// ── Helpers licente ──
function readLicente() {
    try {
        if (!fs.existsSync(LICENTE_FILE)) return {};
        const raw = fs.readFileSync(LICENTE_FILE, 'utf-8');
        const data = JSON.parse(raw);
        const result = {};
        const tierMap = { Basic: 'Bronz', Mid: 'Silver', Premium: 'Diamond', Preview: 'Preview' };
        for (const [k, v] of Object.entries(data)) {
            if (Array.isArray(v)) {
                v.forEach(key => {
                    result[key] = { pachet: tierMap[k] || k, lifetime: true, expires: null, hwid_bound: '', discord_tag: '', blocked: false };
                });
            } else if (typeof v === 'object' && v !== null) {
                result[k] = {
                    pachet:       v.pachet || k,
                    lifetime:     v.lifetime !== undefined ? v.lifetime : true,
                    expires:      v.expires || null,
                    hwid_bound:   v.hwid_bound || '',
                    discord_tag:  v.discord_tag || '',
                    blocked:      v.blocked || false,
                    activated_at: v.activated_at || null,
                };
            }
        }
        return result;
    } catch (e) {
        console.error('[Admin] Eroare citire licente.json:', e.message);
        return {};
    }
}

function writeLicente(normalized) {
    try {
        let raw = {};
        if (fs.existsSync(LICENTE_FILE)) {
            raw = JSON.parse(fs.readFileSync(LICENTE_FILE, 'utf-8'));
        }

        const tierArrayKeys = ['Basic', 'Mid', 'Premium', 'Preview'];
        const output = {};

        tierArrayKeys.forEach(t => {
            if (Array.isArray(raw[t])) {
                const remaining = raw[t].filter(k => !normalized[k]);
                if (remaining.length) output[t] = remaining;
            }
        });

        for (const [key, val] of Object.entries(normalized)) {
            output[key] = val;
        }

        fs.writeFileSync(LICENTE_FILE, JSON.stringify(output, null, 2), 'utf-8');
    } catch (e) {
        console.error('[Admin] Eroare scriere licente.json:', e.message);
        throw e;
    }
}

function genKey(tier) {
    const prefixMap = { Bronz: 'BRZ', Silver: 'SLV', Diamond: 'DMD', Basic: 'BRZ', Mid: 'SLV', Premium: 'DMD' };
    const p = prefixMap[tier] || 'BRZ';
    const rnd = () => crypto.randomBytes(2).toString('hex').toUpperCase();
    return `KRS-${p}-${rnd()}-${rnd()}-${rnd()}`;
}

// ── GET /api/admin/licenses ──
app.get('/api/admin/licenses', adminRateLimit, requireAdmin, (req, res) => {
    const licenses = readLicente();
    res.json({ success: true, licenses, count: Object.keys(licenses).length });
});

// ── POST /api/admin/generate ──
app.post('/api/admin/generate', adminRateLimit, requireAdmin, (req, res) => {
    const { tier, duration, discord_tag, hwid_bound } = req.body || {};

    const validTiers = ['Bronz', 'Silver', 'Diamond', 'Basic', 'Mid', 'Premium'];
    if (!validTiers.includes(tier)) {
        return res.status(400).json({ success: false, error: `Tier invalid. Valabile: ${validTiers.join(', ')}` });
    }

    const tag = typeof discord_tag === 'string' ? discord_tag.trim().slice(0, 80) : '';
    if (!tag) {
        return res.status(400).json({ success: false, error: 'discord_tag este obligatoriu.' });
    }

    const licenses = readLicente();

    let key;
    let attempts = 0;
    do {
        key = genKey(tier);
        attempts++;
    } while (licenses[key] && attempts < 20);

    if (licenses[key]) {
        return res.status(500).json({ success: false, error: 'Nu s-a putut genera o cheie unica.' });
    }

    let expires = null;
    let lifetime = false;
    if (duration === 'lifetime' || !duration) {
        lifetime = true;
        expires = null;
    } else {
        const days = parseInt(duration, 10);
        if (isNaN(days) || days <= 0) {
            return res.status(400).json({ success: false, error: 'Durata invalida.' });
        }
        expires = new Date(Date.now() + days * 24 * 3600 * 1000).toISOString();
        lifetime = false;
    }

    licenses[key] = {
        pachet:       tier,
        lifetime,
        expires,
        hwid_bound:   hwid_bound || '',
        discord_tag:  tag,
        blocked:      false,
        created_at:   new Date().toISOString(),
        activated_at: hwid_bound ? new Date().toISOString() : null,
    };

    try {
        writeLicente(licenses);
    } catch (e) {
        return res.status(500).json({ success: false, error: 'Eroare scriere licente.json: ' + e.message });
    }

    console.log(`[Admin] Cheie generata: ${key} | ${tier} | ${lifetime ? 'Lifetime' : duration + ' zile'} | ${tag || '-'}`);
    res.status(201).json({ success: true, key, license: licenses[key] });
});

// ── POST /api/admin/reset-hwid ──
app.post('/api/admin/reset-hwid', adminRateLimit, requireAdmin, (req, res) => {
    const { key } = req.body || {};
    if (!key) return res.status(400).json({ success: false, error: 'Cheia lipseste.' });

    const licenses = readLicente();
    if (!licenses[key]) return res.status(404).json({ success: false, error: 'Cheie negasita.' });

    const oldHwid = licenses[key].hwid_bound;
    licenses[key].hwid_bound = '';
    licenses[key].activated_at = null;

    try {
        writeLicente(licenses);
    } catch (e) {
        return res.status(500).json({ success: false, error: 'Eroare scriere.' });
    }

    console.log(`[Admin] HWID resetat: ${key} (era: ${oldHwid || 'gol'})`);
    res.json({ success: true, key, old_hwid: oldHwid });
});

// ── POST /api/admin/set-hwid ──
app.post('/api/admin/set-hwid', adminRateLimit, requireAdmin, (req, res) => {
    const { key, hwid } = req.body || {};
    if (!key) return res.status(400).json({ success: false, error: 'Cheia lipseste.' });
    if (!hwid) return res.status(400).json({ success: false, error: 'HWID-ul lipseste.' });

    const licenses = readLicente();
    if (!licenses[key]) return res.status(404).json({ success: false, error: 'Cheie negasita.' });

    licenses[key].hwid_bound = hwid;
    licenses[key].activated_at = new Date().toISOString();

    try {
        writeLicente(licenses);
    } catch (e) {
        return res.status(500).json({ success: false, error: 'Eroare scriere.' });
    }

    console.log(`[Admin] HWID setat manual: ${key} → ${hwid}`);
    res.json({ success: true, key, hwid_bound: hwid });
});

// ── POST /api/admin/delete-review ──
app.post('/api/admin/delete-review', adminRateLimit, requireAdmin, async (req, res) => {
    const { id } = req.body || {};
    if (!id) return res.status(400).json({ success: false, error: 'ID lipseste.' });
    try {
        const result = await reviewsCol.deleteOne({ id });
        res.json({ success: true, deleted: result.deletedCount });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});
app.post('/api/admin/clear-all', adminRateLimit, requireAdmin, (req, res) => {
    try {
        const raw = fs.existsSync(LICENTE_FILE)
            ? JSON.parse(fs.readFileSync(LICENTE_FILE, 'utf-8'))
            : {};
        const output = {};
        ['Basic','Mid','Premium','Preview'].forEach(t => {
            if (Array.isArray(raw[t])) output[t] = [];
        });
        fs.writeFileSync(LICENTE_FILE, JSON.stringify(output, null, 2), 'utf-8');
        console.log('[Admin] Toate cheile sterse.');
        res.json({ success: true });
    } catch(e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

// ── POST /api/admin/block ──
app.post('/api/admin/block', adminRateLimit, requireAdmin, (req, res) => {
    const { key } = req.body || {};
    if (!key) return res.status(400).json({ success: false, error: 'Cheia lipseste.' });

    const licenses = readLicente();
    if (!licenses[key]) return res.status(404).json({ success: false, error: 'Cheie negasita.' });

    delete licenses[key];

    try {
        writeLicente(licenses);
    } catch (e) {
        return res.status(500).json({ success: false, error: 'Eroare scriere.' });
    }

    console.log(`[Admin] Cheie blocata si stearsa: ${key}`);
    res.json({ success: true, key, message: 'Cheie stearsa din licente.json.' });
});

// ── Pornire server — conecteaza MongoDB mai intai ──
connectMongo().then(() => {
    app.listen(PORT, () => {
        console.log(`[KRSoptim API] Pornit pe portul ${PORT}`);
    });
}).catch(e => {
    console.error('[KRSoptim API] Eroare fatala MongoDB:', e.message);
    // Porneste serverul chiar daca MongoDB esueaza — recenziile nu vor merge dar restul da
    app.listen(PORT, () => {
        console.log(`[KRSoptim API] Pornit pe portul ${PORT} (fara MongoDB)`);
    });
});

// ── 404 fallback ──
app.use((req, res) => {
    res.status(404).json({ success: false, error: 'Endpoint inexistent.' });
});

// ── Error handler ──
app.use((err, req, res, next) => {
    console.error('[KRSoptim API] Eroare:', err.message);
    res.status(500).json({ success: false, error: 'Eroare internă a serverului.' });
});
