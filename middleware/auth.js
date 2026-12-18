const jwt = require('jsonwebtoken');
const { query } = require('../config/db');

exports.auth = async (req, res, next) => {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Missing token' });
  let user;
  try {
    user = jwt.verify(token, process.env.JWT_SECRET);
  } catch (e) {
    return res.status(401).json({ error: 'Invalid token' });
  }

  if (user.role === 'staff') {
    if (user.pending) {
      return res.status(401).json({ error: 'Staff login has not been activated.' });
    }
    try {
      const sessions = await query(
        `SELECT s.user_id FROM staff_login_sessions s
         JOIN users u ON u.id=s.user_id AND u.is_active=1
         WHERE s.user_id=? AND s.token_id=? AND s.expires_at > UTC_TIMESTAMP()`,
        [user.id, user.sid || '']
      );
      if (!sessions.length) {
        return res.status(401).json({ error: 'Staff session is no longer active. Please log in again.' });
      }
    } catch (e) {
      console.error(e);
      return res.status(500).json({ error: 'Server error' });
    }
  }

  req.user = user;
  next();
};

exports.adminOnly = (req, res, next) => {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin only' });
  }
  next();
};

exports.staffOnly = (req, res, next) => {
  if (!req.user || req.user.role !== 'staff') {
    return res.status(403).json({ error: 'Staff only' });
  }
  next();
};
