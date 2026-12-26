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
const STRIPE_SECRET = process.env.STRIPE_SECRET_KEY || '';
const GMAIL_USER    = 'dragosstefan800@gmail.com';
const GMAIL_PASS    = process.env.GMAIL_APP_PASS || '';
const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || '';

// ── Stripe ──
const Stripe = require('stripe');
const stripe = STRIPE_SECRET ? Stripe(STRIPE_SECRET) : null;

// ── Nodemailer ──
const nodemailer = require('nodemailer');
function getMailer() {
    return nodemailer.createTransport({
        service: 'gmail',
        auth: { user: GMAIL_USER, pass: GMAIL_PASS }
    });
}

// ── Produse Stripe (Price IDs) ──
// Le creezi din Stripe Dashboard → Products
const STRIPE_PRICES = {
    Bronz:   process.env.STRIPE_PRICE_BRONZ   || '',
    Silver:  process.env.STRIPE_PRICE_SILVER  || '',
    Diamond: process.env.STRIPE_PRICE_DIAMOND || '',
};

// ── MongoDB client ──
const mongoClient = new MongoClient(MONGO_URI, {
    serverApi: { version: ServerApiVersion.v1, strict: true, deprecationErrors: true }
});
let db = null;
let reviewsCol = null;
let licenteCol = null;

async function connectMongo() {
    try {
        await mongoClient.connect();
        db = mongoClient.db('krsoptim');
        reviewsCol = db.collection('reviews');
        licenteCol = db.collection('licente');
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

// ── POST /api/stripe/create-checkout ──
// Clientul trimite { tier, email } => primeste URL de plata Stripe
app.post('/api/stripe/create-checkout', async (req, res) => {
    if (!stripe) return res.status(500).json({ ok: false, error: 'Stripe neconfigurat.' });
    const { tier, email, discord_tag } = req.body || {};

    const tierMap = { Bronz: 'Bronz', Silver: 'Silver', Diamond: 'Diamond',
                      BRONZ: 'Bronz', SILVER: 'Silver', DIAMOND: 'Diamond' };
    const t = tierMap[tier];
    if (!t) return res.status(400).json({ ok: false, error: 'Tier invalid.' });
    if (!email || !email.includes('@')) return res.status(400).json({ ok: false, error: 'Email invalid.' });

    const priceId = STRIPE_PRICES[t];
    if (!priceId) return res.status(500).json({ ok: false, error: `Price ID pentru ${t} neconfigurat.` });

    try {
        const session = await stripe.checkout.sessions.create({
            mode: 'payment',
            payment_method_types: ['card'],
            customer_email: email,
            line_items: [{ price: priceId, quantity: 1 }],
            metadata: { tier: t, discord_tag: discord_tag || '', email },
            success_url: 'https://krsoptim.rf.gd/?payment=success',
            cancel_url:  'https://krsoptim.rf.gd/?payment=cancel',
        });
        res.json({ ok: true, url: session.url });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// ── POST /api/stripe/webhook ──
// Stripe trimite event dupa plata reusita
app.post('/api/stripe/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
    if (!stripe) return res.status(500).send('Stripe neconfigurat.');

    let event;
    try {
        if (STRIPE_WEBHOOK_SECRET) {
            event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], STRIPE_WEBHOOK_SECRET);
        } else {
            event = JSON.parse(req.body);
        }
    } catch (e) {
        console.error('[Stripe Webhook] Eroare:', e.message);
        return res.status(400).send(`Webhook error: ${e.message}`);
    }

    if (event.type === 'checkout.session.completed') {
        const session = event.data.object;
        const { tier, discord_tag, email } = session.metadata || {};

        console.log(`[Stripe] Plata reusita: ${tier} | ${email} | ${discord_tag}`);

        // Genereaza cheie noua
        const tierNorm = { Bronz: 'Bronz', Silver: 'Silver', Diamond: 'Diamond' };
        const t = tierNorm[tier] || 'Bronz';

        try {
            // Genereaza cheie unica
            const crypto = require('crypto');
            const prefixMap = { Bronz: 'BRZ', Silver: 'SLV', Diamond: 'DMD' };
            const p = prefixMap[t];
            const rnd = () => crypto.randomBytes(2).toString('hex').toUpperCase();
            const key = `KRS-${p}-${rnd()}-${rnd()}-${rnd()}`;

            // Salveaza in MongoDB
            const licDoc = {
                pachet: t,
                lifetime: true,
                expires: null,
                hwid_bound: '',
                discord_tag: discord_tag || '',
                discord_id: '',
                blocked: false,
                created_at: new Date().toISOString(),
                activated_at: null,
                stripe_payment: session.id,
                buyer_email: email,
            };
            await writeLicentaDoc(key, licDoc);
            console.log(`[Stripe] Cheie generata: ${key}`);

            // Trimite email cu cheia
            if (GMAIL_PASS && email) {
                const mailer = getMailer();
                await mailer.sendMail({
                    from: `"KRSoptim" <${GMAIL_USER}>`,
                    to: email,
                    subject: `🎮 Cheia ta KRSoptim ${t} — ${key}`,
                    html: `
                        <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;background:#06060e;color:#e2e8f8;padding:32px;border-radius:16px;">
                            <div style="text-align:center;margin-bottom:24px">
                                <h1 style="color:#00aaff;font-size:28px;margin:0">KRS<span style="color:#fff">optim</span></h1>
                                <p style="color:#5a6480;font-size:13px;margin-top:4px">Performance Suite · Gaming Edition</p>
                            </div>
                            <h2 style="color:#fff;font-size:20px">Mulțumim pentru achiziție! 🎉</h2>
                            <p style="color:#8891b0;font-size:14px;line-height:1.7">
                                Ai achiziționat pachetul <strong style="color:#00aaff">${t.toUpperCase()}</strong>.<br>
                                Cheia ta de licență este:
                            </p>
                            <div style="background:#0d0d1a;border:1.5px solid rgba(0,170,255,.3);border-radius:12px;padding:20px;text-align:center;margin:20px 0">
                                <code style="font-size:20px;font-weight:bold;color:#00aaff;letter-spacing:2px">${key}</code>
                            </div>
                            <p style="color:#8891b0;font-size:13px;line-height:1.7">
                                <strong style="color:#fff">Cum activezi:</strong><br>
                                1. Descarcă KRSoptim de pe <a href="https://krsoptim.rf.gd" style="color:#00aaff">krsoptim.rf.gd</a><br>
                                2. Deschide aplicația ca Administrator<br>
                                3. Introdu cheia în câmpul de activare<br>
                                4. Apasă Apply și dă Restart
                            </p>
                            <p style="color:#5a6480;font-size:12px;margin-top:24px">
                                Licența este permanentă și legată de hardware-ul tău (HWID).<br>
                                Support: <a href="https://discord.gg/4n3AafX5XX" style="color:#00aaff">Discord KRSoptim</a>
                            </p>
                        </div>
                    `
                });
                console.log(`[Stripe] Email trimis la ${email}`);
            }
        } catch (e) {
            console.error('[Stripe] Eroare generare cheie/email:', e.message);
        }
    }

    res.json({ received: true });
});

// ── GET /api/stripe/prices ──
app.get('/api/stripe/prices', (req, res) => {
    res.json({
        ok: true,
        publishable_key: 'pk_live_51UqIBfHcReo8sEl5C8bQ5AcAINP7jHxwb9qB3Gm8kvTVPxytDik5XcpbscdTHFhHiabrFCZLiwEsRGTSnkBgcOtw00ECF5Pgx6',
        prices: {
            Bronz:   { lei: 25, price_id: STRIPE_PRICES.Bronz },
            Silver:  { lei: 50, price_id: STRIPE_PRICES.Silver },
            Diamond: { lei: 100, price_id: STRIPE_PRICES.Diamond },
        }
    });
});

// ── POST /api/activate ──
app.post('/api/activate', async (req, res) => {
    const { key, hwid, pachet_cerut } = req.body || {};
    if (!key) return res.status(400).json({ success: false, error: 'Cheia lipseste.' });
    if (!hwid) return res.status(400).json({ success: false, error: 'HWID lipseste.' });

    const licenses = await readLicente();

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
        try { await writeLicentaDoc(key, lic); } catch (e) { console.error('[Activate] Eroare:', e.message); }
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
        version: '2.6.0',
        changelog: 'v2.6.0: Game Booster Live, 220+ jocuri detectate automat, FiveM Cache Cleaner, Timer Resolution 0.5ms, RAM cleanup automat la lansare joc.',
        download_url: 'https://github.com/dragosstefan226-cmd/krsoptim-api/releases/download/v2.6.0/krsoptim.exe'
    });
});

// ── GET /download — redirect la cel mai recent release ──
const LATEST_DOWNLOAD = 'https://github.com/dragosstefan226-cmd/krsoptim-api/releases/download/v2.6.0/krsoptim.exe';
app.get('/download', (req, res) => {
    res.redirect(302, LATEST_DOWNLOAD);
});

// ── GET /api/user/license?discord_id=XXX ──
app.get('/api/user/license', async (req, res) => {
    const { discord_id, username } = req.query;
    if (!discord_id && !username) return res.status(400).json({ ok: false, error: 'discord_id sau username lipsa.' });

    const licenses = await readLicente();
    for (const [key, lic] of Object.entries(licenses)) {
        const tag = (lic.discord_tag || '').toLowerCase().trim();
        const uid = (lic.discord_id || '').trim();

        if (discord_id && uid === discord_id) {
            return res.json({ ok: true, key, pachet: lic.pachet, lifetime: lic.lifetime });
        }
        if (username && tag === username.toLowerCase().trim()) {
            return res.json({ ok: true, key, pachet: lic.pachet, lifetime: lic.lifetime });
        }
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

        const avatarUrl = av
            ? `https://cdn.discordapp.com/avatars/${uid}/${av}.png?size=128`
            : `https://cdn.discordapp.com/embed/avatars/${(BigInt(uid) >> 22n) % 6n}.png`;

        // Salveaza avatarul la cheia din MongoDB daca exista
        if (licenteCol) {
            try {
                await licenteCol.updateOne(
                    { $or: [{ discord_id: uid }, { discord_tag: u.username }] },
                    { $set: { discord_avatar_url: avatarUrl, discord_id: uid } }
                );
            } catch(_) {}
        }

        res.json({
            ok:       true,
            username: u.global_name || u.username || '',
            id:       uid,
            avatar:   avatarUrl,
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

// ── Helpers licente MongoDB ──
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
        console.error('[Licente] Eroare citire MongoDB:', e.message);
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

function genKey(tier) {
    const prefixMap = { Bronz: 'BRZ', Silver: 'SLV', Diamond: 'DMD', Basic: 'BRZ', Mid: 'SLV', Premium: 'DMD' };
    const p = prefixMap[tier] || 'BRZ';
    const rnd = () => crypto.randomBytes(2).toString('hex').toUpperCase();
    return `KRS-${p}-${rnd()}-${rnd()}-${rnd()}`;
}

// ── GET /api/admin/licenses ──
app.get('/api/admin/licenses', adminRateLimit, requireAdmin, async (req, res) => {
    const licenses = await readLicente();
    res.json({ success: true, licenses, count: Object.keys(licenses).length });
});

// ── POST /api/admin/generate ──
app.post('/api/admin/generate', adminRateLimit, requireAdmin, async (req, res) => {
    const { tier, duration, discord_tag, hwid_bound, discord_id } = req.body || {};

    const validTiers = ['Bronz', 'Silver', 'Diamond', 'Basic', 'Mid', 'Premium'];
    if (!validTiers.includes(tier)) {
        return res.status(400).json({ success: false, error: `Tier invalid. Valabile: ${validTiers.join(', ')}` });
    }

    const tag = typeof discord_tag === 'string' ? discord_tag.trim().slice(0, 80) : '';
    if (!tag) {
        return res.status(400).json({ success: false, error: 'discord_tag este obligatoriu.' });
    }

    const licenses = await readLicente();

    let key;
    let attempts = 0;
    do { key = genKey(tier); attempts++; } while (licenses[key] && attempts < 20);

    if (licenses[key]) {
        return res.status(500).json({ success: false, error: 'Nu s-a putut genera o cheie unica.' });
    }

    let expires = null;
    let lifetime = false;
    if (duration === 'lifetime' || !duration) {
        lifetime = true; expires = null;
    } else {
        const days = parseInt(duration, 10);
        if (isNaN(days) || days <= 0) {
            return res.status(400).json({ success: false, error: 'Durata invalida.' });
        }
        expires = new Date(Date.now() + days * 24 * 3600 * 1000).toISOString();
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
        return res.status(500).json({ success: false, error: 'Eroare scriere MongoDB: ' + e.message });
    }

    console.log(`[Admin] Cheie generata: ${key} | ${tier} | ${lifetime ? 'Lifetime' : duration + ' zile'} | ${tag}`);
    res.status(201).json({ success: true, key, license: licDoc });
});

// ── POST /api/admin/reset-hwid ──
app.post('/api/admin/reset-hwid', adminRateLimit, requireAdmin, async (req, res) => {
    const { key } = req.body || {};
    if (!key) return res.status(400).json({ success: false, error: 'Cheia lipseste.' });

    const licenses = await readLicente();
    if (!licenses[key]) return res.status(404).json({ success: false, error: 'Cheie negasita.' });

    const oldHwid = licenses[key].hwid_bound;
    licenses[key].hwid_bound = '';
    licenses[key].activated_at = null;

    try { await writeLicentaDoc(key, licenses[key]); } catch (e) {
        return res.status(500).json({ success: false, error: 'Eroare scriere.' });
    }

    console.log(`[Admin] HWID resetat: ${key} (era: ${oldHwid || 'gol'})`);
    res.json({ success: true, key, old_hwid: oldHwid });
});

// ── POST /api/admin/set-hwid ──
app.post('/api/admin/set-hwid', adminRateLimit, requireAdmin, async (req, res) => {
    const { key, hwid } = req.body || {};
    if (!key) return res.status(400).json({ success: false, error: 'Cheia lipseste.' });
    if (!hwid) return res.status(400).json({ success: false, error: 'HWID-ul lipseste.' });

    const licenses = await readLicente();
    if (!licenses[key]) return res.status(404).json({ success: false, error: 'Cheie negasita.' });

    licenses[key].hwid_bound = hwid;
    licenses[key].activated_at = new Date().toISOString();

    try { await writeLicentaDoc(key, licenses[key]); } catch (e) {
        return res.status(500).json({ success: false, error: 'Eroare scriere.' });
    }

    console.log(`[Admin] HWID setat manual: ${key} → ${hwid}`);
    res.json({ success: true, key, hwid_bound: hwid });
});

// ── POST /api/admin/block ──
app.post('/api/admin/block', adminRateLimit, requireAdmin, async (req, res) => {
    const { key } = req.body || {};
    if (!key) return res.status(400).json({ success: false, error: 'Cheia lipseste.' });

    const licenses = await readLicente();
    if (!licenses[key]) return res.status(404).json({ success: false, error: 'Cheie negasita.' });

    try { await deleteLicentaDoc(key); } catch (e) {
        return res.status(500).json({ success: false, error: 'Eroare stergere.' });
    }

    console.log(`[Admin] Cheie blocata si stearsa: ${key}`);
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

// ── POST /api/admin/clear-all ──
app.post('/api/admin/clear-all', adminRateLimit, requireAdmin, async (req, res) => {
    try {
        await licenteCol.deleteMany({});
        console.log('[Admin] Toate cheile sterse din MongoDB.');
        res.json({ success: true });
    } catch(e) {
        res.status(500).json({ success: false, error: e.message });
    }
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
