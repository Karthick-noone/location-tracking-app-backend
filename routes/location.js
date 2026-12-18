const router = require('express').Router();
const { query } = require('../config/db');
const { auth, staffOnly } = require('../middleware/auth');
const { toMysqlDate } = require('../utils/helpers');
const admin = require('./admin');

router.use(auth, staffOnly);

router.post('/location/batch', async (req, res) => {
  try {
    const uid = req.user.id;
    const { session_id, points } = req.body || {};
    if (!session_id || !Array.isArray(points) || !points.length) {
      return res.status(400).json({ error: 'session_id and points required' });
    }
    const own = await query('SELECT id FROM sessions WHERE id=? AND user_id=?', [session_id, uid]);
    if (!own.length) return res.status(403).json({ error: 'Not your session' });

    const values = [];
    for (const p of points.slice(0, 500)) {
      const rec = toMysqlDate(p.recorded_at);
      if (!p.id || typeof p.lat !== 'number' || typeof p.lng !== 'number' || !rec) continue;
      values.push([
        p.id, session_id, uid, p.lat, p.lng,
        p.accuracy || null, p.speed || null, p.heading || null,
        p.is_mocked ? 1 : 0, rec,
      ]);
    }
    if (values.length) {
      // INSERT IGNORE: UUID primary key makes retries safe
      await query(
        'INSERT IGNORE INTO location_points (id,session_id,user_id,lat,lng,accuracy,speed,heading,is_mocked,recorded_at) VALUES ?',
        [values]
      );
      const newest = values.reduce((a, b) => (a[9] > b[9] ? a : b));
      await query(
        `INSERT INTO last_location (user_id,lat,lng,heading,recorded_at,last_seen_at,location_enabled)
         VALUES (?,?,?,?,?,UTC_TIMESTAMP(),1)
         ON DUPLICATE KEY UPDATE
           lat=IF(VALUES(recorded_at)>=IFNULL(recorded_at,'1970-01-01'),VALUES(lat),lat),
           lng=IF(VALUES(recorded_at)>=IFNULL(recorded_at,'1970-01-01'),VALUES(lng),lng),
           heading=IF(VALUES(recorded_at)>=IFNULL(recorded_at,'1970-01-01'),VALUES(heading),heading),
           recorded_at=GREATEST(IFNULL(recorded_at,'1970-01-01'),VALUES(recorded_at)),
           last_seen_at=UTC_TIMESTAMP(), location_enabled=1`,
        [uid, newest[3], newest[4], newest[7], newest[9]]
      );
    }
    res.json({ saved: values.length });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/device/heartbeat', async (req, res) => {
  try {
    const uid = req.user.id;
    const { location_enabled, battery } = req.body || {};
    await query(
      `INSERT INTO last_location (user_id,last_seen_at,location_enabled,battery)
       VALUES (?,UTC_TIMESTAMP(),?,?)
       ON DUPLICATE KEY UPDATE last_seen_at=UTC_TIMESTAMP(), location_enabled=VALUES(location_enabled), battery=VALUES(battery)`,
      [uid, location_enabled === false || location_enabled === 0 ? 0 : 1, battery == null ? null : battery]
    );
    const w = admin.watched.get(uid);
    const watchedNow = w && Date.now() - w < 15000;
    res.json({ interval_seconds: watchedNow ? 5 : 30 });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
