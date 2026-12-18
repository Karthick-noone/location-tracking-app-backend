const router = require('express').Router();
const { query } = require('../config/db');
const { auth, staffOnly } = require('../middleware/auth');

router.use(auth, staffOnly);

router.post('/clock-in', async (req, res) => {
  try {
    const uid = req.user.id; // always from JWT
    const open = await query(
      'SELECT id, clock_in_at FROM sessions WHERE user_id=? AND clock_out_at IS NULL ORDER BY id DESC LIMIT 1',
      [uid]
    );
    if (open.length) {
      return res.json({ session_id: open[0].id, clock_in_at: open[0].clock_in_at, resumed: true });
    }
    const now = new Date();
    const r = await query('INSERT INTO sessions (user_id, clock_in_at) VALUES (?,?)', [uid, now]);
    res.json({ session_id: r.insertId, clock_in_at: now.toISOString(), resumed: false });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/clock-out', async (req, res) => {
  try {
    await query(
      'UPDATE sessions SET clock_out_at=? WHERE user_id=? AND clock_out_at IS NULL',
      [new Date(), req.user.id]
    );
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

// Lets the app restore state after a restart
router.get('/current', async (req, res) => {
  try {
    const open = await query(
      'SELECT id, clock_in_at FROM sessions WHERE user_id=? AND clock_out_at IS NULL ORDER BY id DESC LIMIT 1',
      [req.user.id]
    );
    res.json(open.length ? { session_id: open[0].id, clock_in_at: open[0].clock_in_at } : { session_id: null });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
