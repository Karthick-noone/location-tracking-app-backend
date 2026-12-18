const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { query } = require('../config/db');
const { auth, adminOnly } = require('../middleware/auth');
const { computeStatus, toMysqlDate } = require('../utils/helpers');
const geocode = require('../utils/geocode');

router.use(auth, adminOnly);

const LIVE_SQL = `
  SELECT u.id, u.name, u.username, u.is_active,
         ll.lat, ll.lng, ll.heading, ll.recorded_at, ll.last_seen_at,
         ll.location_enabled, ll.battery,
         (SELECT s.id FROM sessions s
            WHERE s.user_id=u.id AND s.clock_out_at IS NULL
            ORDER BY s.id DESC LIMIT 1) AS open_session_id
  FROM users u
  LEFT JOIN last_location ll ON ll.user_id=u.id
  WHERE u.role='staff'`;

function shape(r) {
  return {
    id: r.id,
    name: r.name,
    username: r.username,
    is_active: !!r.is_active,
    lat: r.lat,
    lng: r.lng,
    heading: r.heading,
    recorded_at: r.recorded_at,
    last_seen_at: r.last_seen_at,
    battery: r.battery,
    session_id: r.open_session_id,
    status: r.is_active ? computeStatus(r) : 'disabled',
  };
}

// Admin changing their own password (must know the current one).
router.patch('/me/password', async (req, res) => {
  try {
    const { current_password, new_password } = req.body || {};
    if (!current_password || !new_password || new_password.length < 6) {
      return res.status(400).json({ error: 'Current password and a new 6+ char password required' });
    }
    const rows = await query("SELECT password_hash FROM users WHERE id=? AND role='admin'", [
      req.user.id,
    ]);
    if (!rows.length || !bcrypt.compareSync(current_password, rows[0].password_hash)) {
      return res.status(401).json({ error: 'Current password is incorrect' });
    }
    const hash = bcrypt.hashSync(new_password, 10);
    await query("UPDATE users SET password_hash=? WHERE id=? AND role='admin'", [hash, req.user.id]);
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/staff', async (req, res) => {
  try {
    const { name, username, password } = req.body || {};
    if (!name || !username || !password || password.length < 6) {
      return res.status(400).json({ error: 'Name, username and a 6+ char password required' });
    }
    const exists = await query('SELECT id FROM users WHERE username=?', [username]);
    if (exists.length) return res.status(409).json({ error: 'Username already taken' });
    const hash = bcrypt.hashSync(password, 10);
    const r = await query(
      "INSERT INTO users (name, username, password_hash, role) VALUES (?,?,?, 'staff')",
      [name, username, hash]
    );
    res.json({ id: r.insertId, name, username });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/staff', async (req, res) => {
  try {
    const rows = await query(LIVE_SQL + ' ORDER BY u.name');
    res.json(rows.map(shape));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

router.patch('/staff/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const { is_active, password } = req.body || {};
    if (typeof is_active !== 'undefined') {
      await query("UPDATE users SET is_active=? WHERE id=? AND role='staff'", [is_active ? 1 : 0, id]);
      if (!is_active) {
        await query('DELETE FROM staff_login_sessions WHERE user_id=?', [id]);
      }
    }
    if (password) {
      if (password.length < 6) return res.status(400).json({ error: 'Password too short' });
      await query("UPDATE users SET password_hash=? WHERE id=? AND role='staff'", [
        bcrypt.hashSync(password, 10),
        id,
      ]);
      await query('DELETE FROM staff_login_sessions WHERE user_id=?', [id]);
    }
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

// Permanently removes a staff login and everything recorded for them
// (no foreign-key cascade in this schema, so clean up child tables first).
router.delete('/staff/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const rows = await query("SELECT id FROM users WHERE id=? AND role='staff'", [id]);
    if (!rows.length) return res.status(404).json({ error: 'Staff not found' });

    await query('DELETE FROM location_points WHERE user_id=?', [id]);
    await query('DELETE FROM last_location WHERE user_id=?', [id]);
    await query('DELETE FROM sessions WHERE user_id=?', [id]);
    await query('DELETE FROM staff_login_sessions WHERE user_id=?', [id]);
    await query("DELETE FROM users WHERE id=? AND role='staff'", [id]);

    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

// All staff with last location and status
router.get('/live', async (req, res) => {
  try {
    const rows = await query(LIVE_SQL + ' ORDER BY u.name');
    res.json(rows.map(shape));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

// Newest points for the tracking screen. Also tells the phone to speed up.
router.get('/staff/:id/latest', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const since = req.query.since ? toMysqlDate(req.query.since) : null;
    const sess = await query(
      'SELECT id FROM sessions WHERE user_id=? AND clock_out_at IS NULL ORDER BY id DESC LIMIT 1',
      [id]
    );
    // Mark "watched" so the heartbeat can return the fast interval
    watched.set(id, Date.now());

    let points = [];
    if (sess.length) {
      points = since
        ? await query(
            'SELECT lat,lng,accuracy,speed,heading,recorded_at FROM location_points WHERE user_id=? AND session_id=? AND recorded_at>? ORDER BY recorded_at LIMIT 500',
            [id, sess[0].id, since]
          )
        : await query(
            'SELECT lat,lng,accuracy,speed,heading,recorded_at FROM (SELECT * FROM location_points WHERE user_id=? AND session_id=? ORDER BY recorded_at DESC LIMIT 200) t ORDER BY recorded_at',
            [id, sess[0].id]
          );
    }
    const live = await query(LIVE_SQL + ' AND u.id=?', [id]);

    // Place name of the current position. Cache only here so polling stays fast;
    // on a miss the lookup runs in the background and the next poll gets it.
    let place = null;
    let full = null;
    const cur = points.length ? points[points.length - 1] : live[0];
    if (cur && cur.lat != null && cur.lng != null) {
      const hit = await geocode.getCached(cur.lat, cur.lng);
      if (hit) {
        place = hit.label;
        full = hit.full;
      } else {
        geocode.resolve(cur.lat, cur.lng).catch(() => {});
      }
    }
    res.json({ staff: live[0] ? shape(live[0]) : null, points, place, address: full });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/staff/:id/sessions', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const rows = await query(
      `SELECT s.id, s.clock_in_at, s.clock_out_at,
        (SELECT p.lat FROM location_points p WHERE p.session_id=s.id ORDER BY p.recorded_at ASC  LIMIT 1) AS start_lat,
        (SELECT p.lng FROM location_points p WHERE p.session_id=s.id ORDER BY p.recorded_at ASC  LIMIT 1) AS start_lng,
        (SELECT p.lat FROM location_points p WHERE p.session_id=s.id ORDER BY p.recorded_at DESC LIMIT 1) AS end_lat,
        (SELECT p.lng FROM location_points p WHERE p.session_id=s.id ORDER BY p.recorded_at DESC LIMIT 1) AS end_lng
       FROM sessions s WHERE s.user_id=? ORDER BY s.id DESC LIMIT 60`,
      [id]
    );
    // Names already in the cache are included; the app asks for the rest one by one.
    const out = await Promise.all(
      rows.map(async (r) => {
        const s = await geocode.getCached(r.start_lat, r.start_lng);
        const e = await geocode.getCached(r.end_lat, r.end_lng);
        return { ...r, start_place: s ? s.label : null, end_place: e ? e.label : null };
      })
    );
    res.json(out);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/staff/:id/route', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const sid = parseInt(req.query.session_id, 10);
    if (!sid) return res.status(400).json({ error: 'session_id required' });
    const rows = await query(
      'SELECT lat,lng,accuracy,speed,heading,recorded_at FROM location_points WHERE user_id=? AND session_id=? ORDER BY recorded_at',
      [id, sid]
    );
    res.json(rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

// On-demand place name for any coordinates (used by history screens).
router.get('/geocode', async (req, res) => {
  try {
    const lat = parseFloat(req.query.lat);
    const lng = parseFloat(req.query.lng);
    if (isNaN(lat) || isNaN(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      return res.status(400).json({ error: 'lat and lng required' });
    }
    const v = await geocode.resolve(lat, lng);
    res.json({ place: v ? v.label : null, address: v ? v.full : null });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

// userId -> last time an admin looked at the live map
const watched = new Map();
router.watched = watched;

module.exports = router;
