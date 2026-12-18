const OFFLINE_AFTER_MS = 3 * 60 * 1000;

// Calculates status when the admin asks. No background job needed.
exports.computeStatus = (row) => {
  if (!row.open_session_id) return 'off_duty';
  if (!row.last_seen_at) return 'offline';
  const seen = new Date(row.last_seen_at).getTime();
  if (Date.now() - seen > OFFLINE_AFTER_MS) return 'offline';
  if (row.location_enabled === 0) return 'location_off';
  return 'live';
};

exports.toMysqlDate = (d) => {
  const dt = d instanceof Date ? d : new Date(d);
  if (isNaN(dt.getTime())) return null;
  return dt.toISOString().slice(0, 19).replace('T', ' ');
};

// Haversine distance in meters
exports.distanceM = (lat1, lon1, lat2, lon2) => {
  const R = 6371000;
  const toRad = (x) => (x * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
};
