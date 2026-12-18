const router = require('express').Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { query } = require('../config/db');

router.post('/login', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password required' });
    }
    const rows = await query('SELECT * FROM users WHERE username=?', [username]);
    const u = rows[0];
    if (!u || !u.is_active || !bcrypt.compareSync(password, u.password_hash)) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    const sid = u.role === 'staff' ? crypto.randomBytes(16).toString('hex') : undefined;
    if (sid) {
      await query(
        'DELETE FROM staff_login_sessions WHERE user_id=? AND expires_at <= UTC_TIMESTAMP()',
        [u.id]
      );
      const active = await query(
        'SELECT user_id FROM staff_login_sessions WHERE user_id=? AND expires_at > UTC_TIMESTAMP()',
        [u.id]
      );
      if (active.length) {
        return res.status(409).json({ error: 'This user is already logged in on another device.' });
      }
    }
    const token = jwt.sign(
      {
        id: u.id,
        role: u.role,
        name: u.name,
        ...(sid ? { sid, pending: true } : {}),
      },
      process.env.JWT_SECRET,
      { expiresIn: sid ? '30m' : '30d' }
    );

    res.json({
      token,
      user: { id: u.id, name: u.name, username: u.username, role: u.role },
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/activate', async (req, res) => {
  try {
    const header = req.headers.authorization || '';
    const pendingToken = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!pendingToken) return res.status(401).json({ error: 'Missing token' });

    let pending;
    try {
      pending = jwt.verify(pendingToken, process.env.JWT_SECRET);
    } catch (e) {
      return res.status(401).json({ error: 'Login expired. Please sign in again.' });
    }
    if (pending.role !== 'staff' || pending.pending !== true || !pending.sid) {
      return res.status(401).json({ error: 'Invalid pending login' });
    }

    const users = await query(
      "SELECT id, name, username, role FROM users WHERE id=? AND role='staff' AND is_active=1",
      [pending.id]
    );
    if (!users.length) return res.status(401).json({ error: 'Account is disabled' });

    await query(
      'DELETE FROM staff_login_sessions WHERE user_id=? AND expires_at <= UTC_TIMESTAMP()',
      [pending.id]
    );
    try {
      await query(
        `INSERT INTO staff_login_sessions (user_id, token_id, expires_at)
         VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 30 DAY))`,
        [pending.id, pending.sid]
      );
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY') {
        return res.status(409).json({ error: 'This user is already logged in on another device.' });
      }
      throw e;
    }

    const user = users[0];
    const token = jwt.sign(
      { id: user.id, role: user.role, name: user.name, sid: pending.sid },
      process.env.JWT_SECRET,
      { expiresIn: '30d' }
    );
    res.json({
      token,
      user: { id: user.id, name: user.name, username: user.username, role: user.role },
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/logout', async (req, res) => {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return res.status(401).json({ error: 'Missing token' });

    let user;
    try {
      user = jwt.verify(token, process.env.JWT_SECRET);
    } catch (e) {
      return res.status(401).json({ error: 'Invalid token' });
    }

    if (user.role === 'staff' && user.sid) {
      await query('DELETE FROM staff_login_sessions WHERE user_id=? AND token_id=?', [
        user.id,
        user.sid,
      ]);
    }
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
