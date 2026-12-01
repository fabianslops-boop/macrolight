-- Macrolight cloud storage (D1, database "macrolight"). The worker also creates these on first use.
CREATE TABLE IF NOT EXISTS users (sub TEXT PRIMARY KEY, email TEXT, name TEXT, picture TEXT, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, sub TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS sessions_sub ON sessions(sub);
-- updated: when the device changed the day (decides which version wins); stamp: when the server stored it (what "changed since" asks for)
CREATE TABLE IF NOT EXISTS days (sub TEXT NOT NULL, date TEXT NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL, stamp INTEGER NOT NULL, PRIMARY KEY (sub, date));
CREATE INDEX IF NOT EXISTS days_sub_stamp ON days(sub, stamp);
CREATE TABLE IF NOT EXISTS settings (sub TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL, stamp INTEGER NOT NULL);
