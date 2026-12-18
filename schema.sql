CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  username VARCHAR(50) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('admin','staff') DEFAULT 'staff',
  is_active TINYINT(1) DEFAULT 1,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS staff_login_sessions (
  user_id INT PRIMARY KEY,
  token_id CHAR(32) NOT NULL,
  expires_at DATETIME NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sessions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  clock_in_at DATETIME NOT NULL,
  clock_out_at DATETIME NULL,
  INDEX (user_id, clock_in_at)
);

CREATE TABLE IF NOT EXISTS location_points (
  id CHAR(36) PRIMARY KEY,
  session_id INT NOT NULL,
  user_id INT NOT NULL,
  lat DOUBLE, lng DOUBLE,
  accuracy FLOAT, speed FLOAT, heading FLOAT,
  is_mocked TINYINT(1) DEFAULT 0,
  recorded_at DATETIME NOT NULL,
  INDEX (session_id, recorded_at),
  INDEX (user_id, recorded_at)
);

CREATE TABLE IF NOT EXISTS last_location (
  user_id INT PRIMARY KEY,
  lat DOUBLE, lng DOUBLE, heading FLOAT,
  recorded_at DATETIME,
  last_seen_at DATETIME,
  location_enabled TINYINT(1) DEFAULT 1,
  battery INT NULL
);

-- First admin: run `node scripts/hash.js YourAdminPass`, paste the hash below.
-- INSERT INTO users (name, username, password_hash, role)
-- VALUES ('Admin', 'admin', '<hash>', 'admin');

-- Place-name cache for reverse geocoding (also created automatically by the API on first use).
CREATE TABLE IF NOT EXISTS geocode_cache (
  cache_key VARCHAR(32) PRIMARY KEY,
  label VARCHAR(255) NOT NULL,
  full_address VARCHAR(500) NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
