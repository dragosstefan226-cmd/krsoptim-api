/**
 * KRSoptim API — MongoDB Edition
 * Node.js + Express
 *
 * Endpoints publice:
 *   GET  /api/reviews
 *   POST /api/reviews
 *   GET  /api/stats
 *   GET  /api/version
 *   GET  /api/health
 *   GET  /api/user/license
 *   GET  /download
 *   POST /api/activate
 *   POST /api/auth/discord
 *
 * Endpoints admin (header x-admin-pass):
 *   GET  /api/admin/licenses
 *   POST /api/admin/generate
 *   POST /api/admin/reset-hwid
 *   POST /api/admin/set-hwid
 *   POST /api/admin/block
 *   POST /api/admin/delete-review
 */

'use strict';

const express    = require('express');
const cors       = require('cors');
const helmet     = require('helmet');
const crypto     = require('crypto');
const { MongoClient, ServerApiVersion } = require('mongodb');

const app  = express();
const PORT = process.env.PORT || 3001;

const ADMIN_PASS = process.env.KRS_ADMIN_PASS || 'KRSoptim1923';
const MONGO_URI  = process.env.MONGODB_URI || '';

// ── MongoDB ──
const mongoClient = new MongoClient(MONGO_URI, {
    serverApi: { version: ServerApiVersion.v1, strict: true, deprecationErrors: true }
});
let db          = null;
let reviewsCol  = null;
let licenteCol  = null;

async function connectMongo() {
    try {
        await mongoClient.connect();
        db         = mongoClient.db('krsoptim');
        reviewsCol = db.collection('reviews');
        licenteCol = db.collection('licente');
        console.log('[MongoDB] Conectat.');
    } catch (e) {
        console.error('[MongoDB] Eroare:', e.message);
    }
}

// ── Pachete valide ──
const VALID_PACKAGES = ['Basic','Mid','Premium','BRONZ','SILVER','DIAMOND','Bronz','Silver','Diamond'];

// ── Middleware ──
app.use(cors({ origin: '*' }));
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '50kb' }));

// ── Helpers reviews ──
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

// ── Helpers licente ──
async function readLicente() {
    try {
        if (!licenteCol) return {};
        const docs = await licenteCol.find({}).toArray();
        const result = {};
        for (const doc of docs) {
            const key = doc.key;
            if (!key) continue;
            result[key] = {
                pachet:       doc.pachet || '',
                lifetime:     doc.lifetime !== undefined ? doc.lifetime : true,
                expires:      doc.expires || null,
                hwid_bound:   doc.hwid_bound || '',
                discord_tag:  doc.discord_tag || '',
                discord_id:   doc.discord_id || '',
                blocked:      doc.blocked || false,
                activated_at: doc.activated_at || null,
                created_at:   doc.created_at || null,
            };
        }
        return result;
    } catch (e) {
        console.error('[Licente] Eroare citire:', e.message);
        return {};
    }
}

async function writeLicentaDoc(key, data) {
    if (!licenteCol) throw new Error('MongoDB nedisponibil.');
    await licenteCol.updateOne(
        { key },
        { $set: { key, ...data } },
        { upsert: true }
    );
}

async function deleteLicentaDoc(key) {
    if (!licenteCol) throw new Error('MongoDB nedisponibil.');
    await licenteCol.deleteOne({ key });
}

function makeId() {
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

function normalizePackage(raw) {
    if (typeof raw !== 'string') return null;
    const exact = VALID_PACKAGES.find(p => p.toLowerCase() === raw.trim().toLowerCase());
    if (exact) return exact;
    const lower = raw.trim().toLowerCase();
    if (lower.includes('bronz') || lower.includes('basic'))  return 'BRONZ';
    if (lower.includes('silver') || lower.includes('mid'))   return 'SILVER';
    if (lower.includes('diamond') || lower.includes('prem')) return 'DIAMOND';
    return null;
}

function packageCategory(pachet) {
    const p = (pachet || '').toLowerCase();
    if (p.includes('bronz') || p.includes('basic'))  return 'BRONZ';
    if (p.includes('silver') || p.includes('mid'))   return 'SILVER';
    if (p.includes('diamond') || p.includes('prem')) return 'DIAMOND';
    return 'OTHER';
}

function genKey(tier) {
    const prefixMap = { Bronz:'BRZ', Silver:'SLV', Diamond:'DMD', Basic:'BRZ', Mid:'SLV', Premium:'DMD' };
    const p = prefixMap[tier] || 'BRZ';
    const rnd = () => crypto.randomBytes(2).toString('hex').toUpperCase();
    return `KRS-${p}-${rnd()}-${rnd()}-${rnd()}`;
}

// ══════════════════════════════════════════════════════
//  ENDPOINTS PUBLICE
// ══════════════════════════════════════════════════════

// ── GET /api/health ──
app.get('/api/health', (req, res) => {
    res.json({ ok: true, service: 'krsoptim-api', mongo: !!db });
});

// ── GET /api/reviews ──
app.get('/api/reviews', async (req, res) => {
    const reviews = await readReviews();
    const sorted = reviews.sort((a, b) => {
        const da = new Date(a.data || 0).getTime() || 0;
        const db2 = new Date(b.data || 0).getTime() || 0;
        if (db2 !== da) return db2 - da;
        return String(b.id || '').localeCompare(String(a.id || ''));
    });
    res.json(sorted);
});

// ── POST /api/reviews ──
app.post('/api/reviews', async (req, res) => {
    const { pachet, rating, descriere, data, user, hwid_hash } = req.body || {};

    const ratingNum = Number(rating);
    if (!Number.isInteger(ratingNum) || ratingNum < 1 || ratingNum > 5)
        return res.status(400).json({ success: false, error: 'Rating invalid (1-5).' });

    const desc     = typeof descriere === 'string' ? descriere.trim() : '';
    const descFinal = desc.length > 0 ? desc.slice(0, 500) : '—';

    const userName = typeof user === 'string' ? user.trim() : '';
    if (!userName || userName.length > 40)
        return res.status(400).json({ success: false, error: 'Numele este obligatoriu (max 40 caractere).' });

    const pkg = normalizePackage(pachet);
    if (!pkg)
        return res.status(400).json({ success: false, error: 'Pachet invalid.' });

    const hwid = typeof hwid_hash === 'string' ? hwid_hash.trim().slice(0, 64) : '';
    if (!hwid)
        return res.status(400).json({ success: false, error: 'hwid_hash lipsă.' });

    // Anti-spam: 1 recenzie / 24h per hwid
    try {
        if (reviewsCol) {
            const last = await reviewsCol.findOne({ hwid_hash: hwid }, { sort: { data: -1 } });
            if (last) {
                const lastTime = new Date(last.data || 0).getTime() || 0;
                if ((Date.now() - lastTime) < 24 * 60 * 60 * 1000) {
                    const h = Math.ceil((24 * 60 * 60 * 1000 - (Date.now() - lastTime)) / 3600000);
                    return res.status(429).json({ success: false, error: `Poți posta din nou peste ${h}h.` });
                }
            }
        }
    } catch (_) {}

    const review = {
        id:        makeId(),
        pachet:    pkg,
        rating:    ratingNum,
        descriere: descFinal,
        data:      data || new Date().toISOString().slice(0, 16).replace('T', ' '),
        user:      userName.slice(0, 40),
        hwid_hash: hwid,
        avatar_url: typeof req.body.avatar_url === 'string' ? req.body.avatar_url.slice(0, 300) : '',
        approved:  true,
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
    const by_package = { BRONZ: 0, SILVER: 0, DIAMOND: 0 };
    reviews.forEach(r => {
        sum += Number(r.rating) || 0;
        const cat = packageCategory(r.pachet);
        if (by_package[cat] !== undefined) by_package[cat]++;
    });
    res.json({
        total,
        average: total ? Math.round((sum / total) * 10) / 10 : 0,
        by_package,
    });
});

// ── GET /api/version ──
app.get('/api/version', (req, res) => {
    res.json({
        version: '2.6.0',
        changelog: 'v2.6.0: Game Booster Live, 220+ jocuri, FiveM Cache Cleaner, Timer Resolution 0.5ms.',
        download_url: 'https://github.com/dragosstefan226-cmd/krsoptim-api/releases/download/2.6.0/KRSoptim.exe'
    });
});

// ── GET /download ──
app.get('/download', (req, res) => {
    res.redirect(302, 'https://github.com/dragosstefan226-cmd/krsoptim-api/releases/download/2.6.0/KRSoptim.exe');
});

// ── GET /api/user/license ──
app.get('/api/user/license', async (req, res) => {
    const { discord_id, username } = req.query;
    if (!discord_id && !username)
        return res.status(400).json({ ok: false, error: 'discord_id sau username lipsa.' });

    const licenses = await readLicente();
    for (const [key, lic] of Object.entries(licenses)) {
        const tag = (lic.discord_tag || '').toLowerCase().trim();
        const uid = (lic.discord_id  || '').trim();
        if (discord_id && uid === discord_id.trim())
            return res.json({ ok: true, key, pachet: lic.pachet, lifetime: lic.lifetime });
        if (username && tag === username.toLowerCase().trim())
            return res.json({ ok: true, key, pachet: lic.pachet, lifetime: lic.lifetime });
        if (username && tag.startsWith(username.toLowerCase().trim()))
            return res.json({ ok: true, key, pachet: lic.pachet, lifetime: lic.lifetime });
    }
    res.json({ ok: false });
});

// ── POST /api/activate ──
app.post('/api/activate', async (req, res) => {
    const { key, hwid, pachet_cerut } = req.body || {};
    if (!key)  return res.status(400).json({ success: false, error: 'Cheia lipseste.' });
    if (!hwid) return res.status(400).json({ success: false, error: 'HWID lipseste.' });

    const licenses = await readLicente();
    if (!licenses[key])
        return res.status(404).json({ success: false, error: 'Cheie inexistenta.' });

    const lic = licenses[key];
    if (lic.blocked)
        return res.status(403).json({ success: false, error: 'Aceasta cheie a fost blocata.' });

    if (!lic.lifetime && lic.expires && new Date(lic.expires) < new Date())
        return res.status(403).json({ success: false, error: 'Aceasta cheie a expirat.' });

    if (lic.hwid_bound && lic.hwid_bound !== hwid)
        return res.status(403).json({ success: false, error: 'Cheia este activata pe alt PC. Contacteaza adminul.' });

    if (!lic.hwid_bound) {
        lic.hwid_bound   = hwid;
        lic.activated_at = new Date().toISOString();
        try { await writeLicentaDoc(key, lic); } catch (e) { console.error('[Activate]', e.message); }
    }

    const tierMap = {
        'Basic':'Basic','Mid':'Mid','Premium':'Premium',
        'Bronz':'Basic','Silver':'Mid','Diamond':'Premium',
        'BRONZ':'Basic','SILVER':'Mid','DIAMOND':'Premium'
    };
    const tier = tierMap[lic.pachet] || lic.pachet || 'Basic';
    res.json({ success: true, tier, key });
});

// ── POST /api/auth/discord ──
app.post('/api/auth/discord', async (req, res) => {
    const { code, redirect_uri } = req.body || {};
    if (!code) return res.status(400).json({ ok: false, error: 'Codul OAuth lipseste.' });

    const DISCORD_CLIENT_ID     = '1559623681171394692';
    const DISCORD_CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET || '';

    if (!DISCORD_CLIENT_SECRET)
        return res.status(500).json({ ok: false, error: 'DISCORD_CLIENT_SECRET neset pe server.' });

    try {
        const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
            method:  'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body:    new URLSearchParams({
                client_id:     DISCORD_CLIENT_ID,
                client_secret: DISCORD_CLIENT_SECRET,
                grant_type:    'authorization_code',
                code,
                redirect_uri:  redirect_uri || 'https://www.krsoptim.com/',
            }).toString(),
        });
        const tokenData = await tokenRes.json();
        const token = tokenData.access_token;
        if (!token)
            return res.status(401).json({ ok: false, error: `Discord OAuth error: ${JSON.stringify(tokenData)}` });

        const userRes = await fetch('https://discord.com/api/users/@me', {
            headers: { Authorization: `Bearer ${token}` },
        });
        const u = await userRes.json();
        const uid = u.id || '0';
        const av  = u.avatar || '';
        const avatarUrl = av
            ? `https://cdn.discordapp.com/avatars/${uid}/${av}.png?size=128`
            : `https://cdn.discordapp.com/embed/avatars/${Number(BigInt(uid) % 6n)}.png`;

        // Salveaza discord_id pe licenta daca exista
        if (licenteCol) {
            try {
                await licenteCol.updateOne(
                    { $or: [{ discord_id: uid }, { discord_tag: u.username }] },
                    { $set: { discord_id: uid, discord_avatar_url: avatarUrl } }
                );
            } catch (_) {}
        }

        res.json({ ok: true, username: u.global_name || u.username || '', id: uid, avatar: avatarUrl });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// ══════════════════════════════════════════════════════
//  ADMIN MIDDLEWARE
// ══════════════════════════════════════════════════════
function requireAdmin(req, res, next) {
    const pass = req.headers['x-admin-pass'] || req.query.pass || '';
    if (pass !== ADMIN_PASS)
        return res.status(401).json({ success: false, error: 'Acces neautorizat.' });
    next();
}

const adminRateMap = new Map();
function adminRateLimit(req, res, next) {
    const ip  = req.ip || 'unknown';
    const now = Date.now();
    const e   = adminRateMap.get(ip) || { count: 0, reset: now + 60000 };
    if (now > e.reset) { e.count = 0; e.reset = now + 60000; }
    e.count++;
    adminRateMap.set(ip, e);
    if (e.count > 60) return res.status(429).json({ success: false, error: 'Rate limit.' });
    next();
}

// ── GET /api/admin/licenses ──
app.get('/api/admin/licenses', adminRateLimit, requireAdmin, async (req, res) => {
    const licenses = await readLicente();
    res.json({ success: true, licenses, count: Object.keys(licenses).length });
});

// ── POST /api/admin/generate ──
app.post('/api/admin/generate', adminRateLimit, requireAdmin, async (req, res) => {
    const { tier, duration, discord_tag, hwid_bound, discord_id } = req.body || {};

    const validTiers = ['Bronz','Silver','Diamond','Basic','Mid','Premium'];
    if (!validTiers.includes(tier))
        return res.status(400).json({ success: false, error: `Tier invalid. Valabile: ${validTiers.join(', ')}` });

    const tag = typeof discord_tag === 'string' ? discord_tag.trim().slice(0, 80) : '';
    if (!tag)
        return res.status(400).json({ success: false, error: 'discord_tag este obligatoriu.' });

    const licenses = await readLicente();
    let key, attempts = 0;
    do { key = genKey(tier); attempts++; } while (licenses[key] && attempts < 20);
    if (licenses[key])
        return res.status(500).json({ success: false, error: 'Nu s-a putut genera o cheie unica.' });

    let expires = null, lifetime = false;
    if (duration === 'lifetime' || !duration) {
        lifetime = true;
    } else {
        const days = parseInt(duration, 10);
        if (isNaN(days) || days <= 0)
            return res.status(400).json({ success: false, error: 'Durata invalida.' });
        expires  = new Date(Date.now() + days * 86400000).toISOString();
        lifetime = false;
    }

    const licDoc = {
        pachet:       tier,
        lifetime,
        expires,
        hwid_bound:   hwid_bound || '',
        discord_tag:  tag,
        discord_id:   typeof discord_id === 'string' ? discord_id.trim() : '',
        blocked:      false,
        created_at:   new Date().toISOString(),
        activated_at: hwid_bound ? new Date().toISOString() : null,
    };

    try {
        await writeLicentaDoc(key, licDoc);
    } catch (e) {
        return res.status(500).json({ success: false, error: 'Eroare MongoDB: ' + e.message });
    }

    console.log(`[Admin] Cheie generata: ${key} | ${tier} | ${tag}`);
    res.status(201).json({ success: true, key, license: licDoc });
});

// ── POST /api/admin/reset-hwid ──
app.post('/api/admin/reset-hwid', adminRateLimit, requireAdmin, async (req, res) => {
    const { key } = req.body || {};
    if (!key) return res.status(400).json({ success: false, error: 'Cheia lipseste.' });

    const licenses = await readLicente();
    if (!licenses[key]) return res.status(404).json({ success: false, error: 'Cheie negasita.' });

    const oldHwid = licenses[key].hwid_bound;
    licenses[key].hwid_bound   = '';
    licenses[key].activated_at = null;

    try { await writeLicentaDoc(key, licenses[key]); } catch (e) {
        return res.status(500).json({ success: false, error: 'Eroare MongoDB.' });
    }

    res.json({ success: true, key, old_hwid: oldHwid });
});

// ── POST /api/admin/set-hwid ──
app.post('/api/admin/set-hwid', adminRateLimit, requireAdmin, async (req, res) => {
    const { key, hwid } = req.body || {};
    if (!key)  return res.status(400).json({ success: false, error: 'Cheia lipseste.' });
    if (!hwid) return res.status(400).json({ success: false, error: 'HWID lipseste.' });

    const licenses = await readLicente();
    if (!licenses[key]) return res.status(404).json({ success: false, error: 'Cheie negasita.' });

    licenses[key].hwid_bound   = hwid;
    licenses[key].activated_at = new Date().toISOString();

    try { await writeLicentaDoc(key, licenses[key]); } catch (e) {
        return res.status(500).json({ success: false, error: 'Eroare MongoDB.' });
    }

    res.json({ success: true, key, hwid_bound: hwid });
});

// ── POST /api/admin/block ──
app.post('/api/admin/block', adminRateLimit, requireAdmin, async (req, res) => {
    const { key } = req.body || {};
    if (!key) return res.status(400).json({ success: false, error: 'Cheia lipseste.' });

    const licenses = await readLicente();
    if (!licenses[key]) return res.status(404).json({ success: false, error: 'Cheie negasita.' });

    try { await deleteLicentaDoc(key); } catch (e) {
        return res.status(500).json({ success: false, error: 'Eroare MongoDB.' });
    }

    res.json({ success: true, key, message: 'Cheie stearsa din MongoDB.' });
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

// ══════════════════════════════════════════════════════
//  START
// ══════════════════════════════════════════════════════
connectMongo().then(() => {
    app.listen(PORT, () => {
        console.log(`[KRSoptim API] Pornit pe portul ${PORT}`);
    });
});

// ── 404 ──
app.use((req, res) => {
    res.status(404).json({ success: false, error: 'Endpoint inexistent.' });
});

// ── Error handler ──
app.use((err, req, res, next) => {
    console.error('[KRSoptim API] Eroare:', err.message);
    res.status(500).json({ success: false, error: 'Eroare interna.' });
});
