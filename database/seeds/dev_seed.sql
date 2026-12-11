-- Dev only. Password for 'demo' is created via the API, not seeded (hashes are salted).
INSERT OR IGNORE INTO accounts (username, password_hash, role, created_at) VALUES ('system', '!', 'admin', strftime('%s','now'));
