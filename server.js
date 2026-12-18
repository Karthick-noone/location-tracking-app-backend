require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { query } = require('./config/db');

const app = express();
app.use(cors());
app.use(express.json({ limit: '2mb' }));

const healthCheck = async (req, res) => {
  try {
    await query('SELECT 1');
    res.json({
      status: 'ok',
      message: 'Server and database connected',
      database: 'connected',
    });
  } catch (e) {
    console.error('Database health check failed:', e);
    res.status(503).json({
      status: 'error',
      message: 'Server is running but database connection failed',
      database: 'disconnected',
    });
  }
};

app.get('/', healthCheck);
app.get('/health', healthCheck);
app.use('/auth', require('./routes/auth'));
app.use('/admin', require('./routes/admin'));
app.use('/attendance', require('./routes/attendance'));
app.use('/', require('./routes/location'));

const port = process.env.PORT || 3001;

query(`CREATE TABLE IF NOT EXISTS staff_login_sessions (
  user_id INT PRIMARY KEY,
  token_id CHAR(32) NOT NULL,
  expires_at DATETIME NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
)`).then(() => {
  app.listen(port, () => console.log('tracker-api listening on ' + port));
}).catch((e) => {
  console.error('Unable to initialize staff login sessions:', e);
  process.exit(1);
});
