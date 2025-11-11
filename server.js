const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const Database = require('better-sqlite3');
const { v4: uuidv4 } = require('uuid');
const path = require('path');

const app = express();
app.use(cors());
app.use(bodyParser.json());

// DB
const dbPath = path.join(__dirname,'data','wmu_vacay.db');
const db = new Database(dbPath);

// Initialize tables if not exist
db.exec(`
CREATE TABLE IF NOT EXISTS trips (id TEXT PRIMARY KEY, title TEXT, start_date TEXT, end_date TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, creator_name TEXT);
CREATE TABLE IF NOT EXISTS participants (id TEXT PRIMARY KEY, trip_id TEXT, name TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS destinations (id TEXT PRIMARY KEY, trip_id TEXT, name TEXT, country TEXT, notes TEXT, est_cost INTEGER, url TEXT, image_url TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS votes (id TEXT PRIMARY KEY, trip_id TEXT, participant_id TEXT, destination_id TEXT, value INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS comments (id TEXT PRIMARY KEY, trip_id TEXT, participant_id TEXT, destination_id TEXT, content TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
`);

const run = db.prepare.bind(db);

// Create trip
app.post('/api/trips', (req, res) => {
  const { title, start_date, end_date, creator_name } = req.body;
  const id = uuidv4();
  run(`INSERT INTO trips (id,title,start_date,end_date,creator_name) VALUES (?,?,?,?,?)`)
    .run(id, title, start_date || null, end_date || null, creator_name || null);
  res.json({ tripId: id });
});

// Get trip
app.get('/api/trips/:tripId', (req, res) => {
  const trip = db.prepare(`SELECT * FROM trips WHERE id = ?`).get(req.params.tripId);
  if(!trip) return res.status(404).json({error:'Trip not found'});
  const participantCount = db.prepare(`SELECT COUNT(*) as cnt FROM participants WHERE trip_id = ?`).get(trip.id).cnt;
  const destCount = db.prepare(`SELECT COUNT(*) as cnt FROM destinations WHERE trip_id = ?`).get(trip.id).cnt;
  res.json({ trip, participantCount, destCount });
});

// Add participant
app.post('/api/trips/:tripId/participants', (req, res) => {
  const { name } = req.body;
  const tripId = req.params.tripId;
  const id = uuidv4();
  run(`INSERT INTO participants (id,trip_id,name) VALUES (?,?,?)`).run(id, tripId, name || 'Guest');
  res.json({ participantId: id, name: name || 'Guest' });
});

// Add destination
app.post('/api/trips/:tripId/destinations', (req, res) => {
  const tripId = req.params.tripId;
  const { name, country, notes, est_cost, url, image_url } = req.body;
  const id = uuidv4();
  run(`INSERT INTO destinations (id,trip_id,name,country,notes,est_cost,url,image_url) VALUES (?,?,?,?,?,?,?,?)`)
    .run(id, tripId, name, country || null, notes || null, est_cost || null, url || null, image_url || null);
  res.json({ destinationId: id });
});

// List destinations with vote counts
app.get('/api/trips/:tripId/destinations', (req, res) => {
  const tripId = req.params.tripId;
  const rows = db.prepare(`
    SELECT d.*, 
      IFNULL( (SELECT SUM(value) FROM votes v WHERE v.destination_id = d.id), 0) as score,
      (SELECT COUNT(*) FROM comments c WHERE c.destination_id = d.id) as commentCount
    FROM destinations d WHERE d.trip_id = ? ORDER BY score DESC, created_at ASC
  `).all(tripId);
  res.json(rows);
});

// Vote (upvote / downvote)
app.post('/api/trips/:tripId/vote', (req, res) => {
  const tripId = req.params.tripId;
  const { participantId, destinationId, value } = req.body;
  const existing = db.prepare(`SELECT id FROM votes WHERE participant_id = ? AND destination_id = ?`).get(participantId, destinationId);
  if(existing){
    db.prepare(`UPDATE votes SET value = ?, created_at = CURRENT_TIMESTAMP WHERE id = ?`).run(value, existing.id);
    return res.json({ ok: true });
  } else {
    const id = uuidv4();
    db.prepare(`INSERT INTO votes (id,trip_id,participant_id,destination_id,value) VALUES (?,?,?,?,?)`).run(id, tripId, participantId, destinationId, value);
    return res.json({ ok: true });
  }
});

// Summary
app.get('/api/trips/:tripId/summary', (req, res) => {
  const tripId = req.params.tripId;
  const rows = db.prepare(`
    SELECT d.id, d.name, IFNULL(SUM(v.value),0) as score, COUNT(v.id) as votes
    FROM destinations d LEFT JOIN votes v ON v.destination_id = d.id
    WHERE d.trip_id = ?
    GROUP BY d.id ORDER BY score DESC, votes DESC
  `).all(tripId);
  res.json(rows);
});

// Comments
app.post('/api/trips/:tripId/comments', (req,res) => {
  const tripId = req.params.tripId;
  const { participantId, destinationId, content } = req.body;
  const id = uuidv4();
  db.prepare(`INSERT INTO comments (id,trip_id,participant_id,destination_id,content) VALUES (?,?,?,?,?)`).run(id, tripId, participantId, destinationId || null, content);
  res.json({ ok: true, commentId: id });
});

app.get('/api/trips/:tripId/comments', (req,res) => {
  const tripId = req.params.tripId;
  const destinationId = req.query.destinationId;
  let rows;
  if(destinationId){
    rows = db.prepare(`SELECT c.*, p.name as participantName FROM comments c LEFT JOIN participants p ON p.id = c.participant_id WHERE c.trip_id = ? AND c.destination_id = ? ORDER BY c.created_at ASC`).all(tripId, destinationId);
  } else {
    rows = db.prepare(`SELECT c.*, p.name as participantName FROM comments c LEFT JOIN participants p ON p.id = c.participant_id WHERE c.trip_id = ? ORDER BY c.created_at ASC`).all(tripId);
  }
  res.json(rows);
});

// CSV export
app.get('/api/trips/:tripId/export/csv', (req,res) => {
  const tripId = req.params.tripId;
  const rows = db.prepare(`
    SELECT d.id, d.name, d.country, d.notes, d.est_cost,
      IFNULL((SELECT SUM(value) FROM votes v WHERE v.destination_id = d.id),0) as score
    FROM destinations d WHERE d.trip_id = ?
  `).all(tripId);
  let csv = 'id,name,country,notes,est_cost,score\n';
  for(const r of rows){
    csv += `${r.id},"${(r.name||'').replace(/"/g,'""')}","${(r.country||'').replace(/"/g,'""')}","${(r.notes||'').replace(/"/g,'""')}",${r.est_cost||''},${r.score}\n`;
  }
  res.setHeader('Content-Type','text/csv');
  res.send(csv);
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => console.log(`WMU 2026 backend listening on ${PORT}`));
