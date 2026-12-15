arse(fs.readFileSync(LICENTE_FILE, 'utf-8'))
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

app.listen(PORT, () => {
    // Asigură că reviews.json există
    if (!fs.existsSync(REVIEWS_FILE)) {
        writeReviews([]);
    }
    console.log(`[KRSoptim API] Pornit pe portul ${PORT}`);
    console.log(`[KRSoptim API] Recenzii salvate în: ${REVIEWS_FILE}`);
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
