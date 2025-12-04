const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const crypto = require('crypto');

const app = express();
const PORT = 4000;

// ---- CONFIG ----
const MAX_FILE_SIZE_MB = 5; // maximum per upload
const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024;

// ---- PATHS ----
const DATA_DIR = __dirname;
const MESSAGES_PATH = path.join(DATA_DIR, 'messages.json');
const PHOTOS_PATH = path.join(DATA_DIR, 'photos.json');
const THANKS_PATH = path.join(DATA_DIR, 'thanks.json');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');

// Ensure uploads directory exists
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

// ---------- MIDDLEWARE ----------
app.use(cors());
app.use(express.json());
app.use('/uploads', express.static(UPLOADS_DIR));

// ---------- HELPERS: GENERIC JSON READ/WRITE ----------
function safeReadJSON(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) {
      return fallback;
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw);
  } catch (err) {
    console.error(`Error reading JSON from ${filePath}`, err);
    return fallback;
  }
}

function safeWriteJSON(filePath, data) {
  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  } catch (err) {
    console.error(`Error writing JSON to ${filePath}`, err);
  }
}

// ---------- HELPERS: MESSAGES ----------
function loadMessages() {
  // Frontend expects an array of objects like:
  // { id, name, text, time }
  return safeReadJSON(MESSAGES_PATH, []);
}

function saveMessages(messages) {
  safeWriteJSON(MESSAGES_PATH, messages);
}

// ---------- HELPERS: PHOTOS ----------
function loadPhotos() {
  // Structure like:
  // { schoolMemories: [ { url, hash, uploadedAt } ], bts: [ ... ], ... }
  return safeReadJSON(PHOTOS_PATH, {});
}

function savePhotos(photos) {
  safeWriteJSON(PHOTOS_PATH, photos);
}

function computeFileHash(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// ---------- HELPERS: THANKS ----------
function loadThanks() {
  const data = safeReadJSON(THANKS_PATH, { count: 0 });
  if (typeof data.count !== 'number') data.count = 0;
  return data;
}

function saveThanks(data) {
  if (typeof data.count !== 'number') data.count = 0;
  safeWriteJSON(THANKS_PATH, data);
}

// ---------- MULTER SETUP (PHOTO UPLOADS) ----------
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, UPLOADS_DIR);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    const ext = path.extname(file.originalname || '');
    cb(null, `${uniqueSuffix}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_FILE_SIZE_BYTES },
  fileFilter: (req, file, cb) => {
    if (!file.mimetype.startsWith('image/')) {
      return cb(new Error('Only image uploads are allowed'));
    }
    cb(null, true);
  }
});

// =====================================================
//                       ROUTES
// =====================================================

// ---------- MESSAGES API ----------

// GET /api/messages  -> list of all messages
app.get('/api/messages', (req, res) => {
  const messages = loadMessages();
  res.json(messages);
});

// POST /api/messages  -> add a new message
app.post('/api/messages', (req, res) => {
  try {
    const { name, text } = req.body || {};
    const trimmedText = (text || '').trim();
    let displayName = (name || '').trim();

    if (!trimmedText) {
      return res.status(400).json({ error: 'Message text is required.' });
    }

    if (!displayName) displayName = 'Anonymous';

    const messages = loadMessages();
    const message = {
      id: Date.now(),
      name: displayName,
      text: trimmedText,
      time: new Date().toISOString()
    };

    messages.push(message);
    saveMessages(messages);

    res.status(201).json(message);
  } catch (err) {
    console.error('Error saving message', err);
    res.status(500).json({ error: 'Could not save message' });
  }
});

// ---------- PHOTOS / GALLERIES API ----------

// GET /api/photos?category=food
// If category is given -> return that array, else return full object.
app.get('/api/photos', (req, res) => {
  const category = req.query.category;
  const photos = loadPhotos();

  if (category) {
    const list = photos[category] || [];
    return res.json(list);
  }

  res.json(photos);
});

// POST /api/photos  (multipart/form-data)
// Fields:
//  photo   -> image file
//  category -> gallery category (food, dance, friends, photobooth, decor, games, bts, schoolMemories, bestMoment, edits)
app.post('/api/photos', upload.single('photo'), (req, res) => {
  const file = req.file;
  const category = (req.body.category || '').trim();

  if (!file) {
    return res.status(400).json({ error: 'No photo uploaded' });
  }

  if (!category) {
    // cleanup file if category missing
    fs.unlink(file.path, () => {});
    return res.status(400).json({ error: 'Category is required' });
  }

  // Compute hash for duplicate detection
  let hash;
  try {
    hash = computeFileHash(file.path);
  } catch (err) {
    console.error('Error hashing file', err);
    fs.unlink(file.path, () => {});
    return res.status(500).json({ error: 'Could not process file' });
  }

  const allPhotos = loadPhotos();

  // Check if hash already exists anywhere
  let existingUrl = null;
  for (const items of Object.values(allPhotos)) {
    for (const item of items) {
      if (item.hash && item.hash === hash) {
        existingUrl = item.url;
        break;
      }
    }
    if (existingUrl) break;
  }

  let finalUrl;
  if (existingUrl) {
    // Duplicate image: reuse existing URL and delete the new file
    finalUrl = existingUrl;
    fs.unlink(file.path, () => {});
  } else {
    // New image: keep the file
    finalUrl = `/uploads/${file.filename}`;
  }

  const record = {
    url: finalUrl,
    hash,
    uploadedAt: new Date().toISOString()
  };

  if (!allPhotos[category]) {
    allPhotos[category] = [];
  }
  allPhotos[category].push(record);

  savePhotos(allPhotos);

  res.json(record);
});

// ---------- THANK YOU COUNTER API ----------

// GET /api/thanks -> { count: number }
app.get('/api/thanks', (req, res) => {
  const data = loadThanks();
  res.json({ count: data.count });
});

// POST /api/thanks -> increment and return { count }
app.post('/api/thanks', (req, res) => {
  const data = loadThanks();
  data.count += 1;
  saveThanks(data);
  res.json({ count: data.count });
});

// ---------- START SERVER ----------
app.listen(PORT, () => {
  console.log(`Backend running on http://localhost:${PORT}`);
});
