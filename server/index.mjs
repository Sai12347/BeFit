import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { initDatabase } from './db.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

// Load .env from project root without overwriting existing env vars
function loadEnv() {
  const envPath = path.join(ROOT_DIR, '.env');
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadEnv();

const PORT = Number(process.env.PORT || 4000);
const HOST = process.env.HOST || '0.0.0.0';
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const JWT_SECRET = process.env.JWT_SECRET || 'befit-local-dev-secret';
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || process.env.VITE_GOOGLE_CLIENT_ID || '';
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY || '';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const SPOONACULAR_API_KEY = process.env.SPOONACULAR_API_KEY || process.env.VITE_SPOONACULAR_API_KEY || '';
const DB_PATH = process.env.DATABASE_PATH
  ? path.resolve(ROOT_DIR, process.env.DATABASE_PATH)
  : path.join(__dirname, 'befit.db');

const db = await initDatabase({ databaseUrl: process.env.DATABASE_URL, dbPath: DB_PATH });

// In-memory AI rate limiter & short TTL cache to prevent Gemini overload
const aiRateLimit = new Map();
const aiResponseCache = new Map();
const AI_RATE_LIMIT_WINDOW_MS = 60_000;
const AI_RATE_LIMIT_MAX = 10;
const AI_CACHE_TTL_MS = 5 * 60_000;

function checkAiRateLimit(userId) {
  const now = Date.now();
  const timestamps = (aiRateLimit.get(userId) || []).filter((t) => now - t < AI_RATE_LIMIT_WINDOW_MS);
  if (timestamps.length >= AI_RATE_LIMIT_MAX) {
    aiRateLimit.set(userId, timestamps);
    return false;
  }
  timestamps.push(now);
  aiRateLimit.set(userId, timestamps);
  return true;
}

// ---- Password & JWT helpers ----

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  const derived = crypto.scryptSync(password, salt, 64);
  const stored = Buffer.from(keyHex, 'hex');
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}

function base64UrlEncode(input) {
  return Buffer.from(input).toString('base64url');
}

function signToken(payload, expiresInSeconds = 60 * 60 * 24 * 30) {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64UrlEncode(
    JSON.stringify({ ...payload, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + expiresInSeconds })
  );
  const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

function verifyToken(token) {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expected = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

// ---- HTTP helpers ----

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  });
  res.end(body);
}

async function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 10 * 1024 * 1024) {
        reject(new Error('Request body too large'));
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

async function getAuthUser(req) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const payload = verifyToken(authHeader.slice(7).trim());
  if (!payload?.sub) return null;
  return await db.queryOne('SELECT id, email, google_id, created_at FROM users WHERE id = ?', [payload.sub]);
}

async function getProfile(userId) {
  return await db.queryOne('SELECT * FROM profiles WHERE id = ?', [userId]);
}

function formatFood(row) {
  if (!row) return null;
  let tags = [];
  try {
    tags = JSON.parse(row.dietary_tags || '[]');
  } catch {
    tags = [];
  }
  return {
    ...row,
    calories: Number(row.calories),
    protein: Number(row.protein),
    carbs: Number(row.carbs),
    fat: Number(row.fat),
    dietary_tags: Array.isArray(tags) ? tags : [],
    is_custom: Boolean(row.is_custom),
  };
}

async function getMealsWithItems(userId, { date, from }) {
  let meals;
  if (date) {
    meals = await db.queryAll(
      'SELECT * FROM meals WHERE user_id = ? AND date = ? ORDER BY meal_type ASC',
      [userId, date]
    );
  } else if (from) {
    meals = await db.queryAll(
      'SELECT * FROM meals WHERE user_id = ? AND date >= ? ORDER BY date ASC, meal_type ASC',
      [userId, from]
    );
  } else {
    meals = await db.queryAll(
      'SELECT * FROM meals WHERE user_id = ? ORDER BY date DESC, meal_type ASC',
      [userId]
    );
  }

  const results = [];
  for (const meal of meals) {
    const rows = await db.queryAll(
      `SELECT
        mi.id, mi.meal_id, mi.food_id, mi.quantity, mi.created_at,
        f.id AS f_id, f.name AS f_name, f.category AS f_category,
        f.calories AS f_calories, f.protein AS f_protein, f.carbs AS f_carbs, f.fat AS f_fat,
        f.serving_size AS f_serving_size, f.dietary_tags AS f_dietary_tags,
        f.is_custom AS f_is_custom, f.user_id AS f_user_id, f.created_at AS f_created_at
      FROM meal_items mi
      JOIN foods f ON f.id = mi.food_id
      WHERE mi.meal_id = ?
      ORDER BY mi.created_at ASC`,
      [meal.id]
    );

    const meal_items = rows.map((r) => ({
      id: r.id,
      meal_id: r.meal_id,
      food_id: r.food_id,
      quantity: Number(r.quantity),
      created_at: r.created_at,
      food: formatFood({
        id: r.f_id,
        name: r.f_name,
        category: r.f_category,
        calories: r.f_calories,
        protein: r.f_protein,
        carbs: r.f_carbs,
        fat: r.f_fat,
        serving_size: r.f_serving_size,
        dietary_tags: r.f_dietary_tags,
        is_custom: r.f_is_custom,
        user_id: r.f_user_id,
        created_at: r.f_created_at,
      }),
    }));
    results.push({ ...meal, meal_items });
  }
  return results;
}

// ---- Request Router ----

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    });
    return res.end();
  }

  const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
  const pathname = url.pathname;

  try {
    // Health & config status
    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, {
        ok: true,
        database: db.driver,
        googleConfigured: Boolean(GOOGLE_CLIENT_ID),
        geminiConfigured: Boolean(GEMINI_API_KEY),
        spoonacularConfigured: Boolean(SPOONACULAR_API_KEY),
      });
    }

    if (req.method === 'GET' && pathname === '/api/config') {
      return sendJson(res, 200, {
        googleClientId: GOOGLE_CLIENT_ID || null,
        geminiConfigured: Boolean(GEMINI_API_KEY),
        spoonacularConfigured: Boolean(SPOONACULAR_API_KEY),
      });
    }

    // ---- Auth routes ----

    if (req.method === 'POST' && pathname === '/api/auth/register') {
      const body = await readJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const name = String(body.name || '').trim();

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return sendJson(res, 400, { error: 'Please enter a valid email address.' });
      }
      if (password.length < 6) {
        return sendJson(res, 400, { error: 'Password must be at least 6 characters.' });
      }
      if (!name) {
        return sendJson(res, 400, { error: 'Name is required.' });
      }

      const existing = await db.queryOne('SELECT id FROM users WHERE LOWER(email) = LOWER(?)', [email]);
      if (existing) {
        return sendJson(res, 409, { error: 'An account with this email already exists. Please sign in instead.' });
      }

      const userId = crypto.randomUUID();
      const passwordHash = hashPassword(password);
      const now = new Date().toISOString();

      await db.transaction(async (tx) => {
        await tx.execute('INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)', [
          userId,
          email,
          passwordHash,
          now,
        ]);
        await tx.execute('INSERT INTO profiles (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)', [
          userId,
          name,
          now,
          now,
        ]);
      });

      const user = { id: userId, email, created_at: now };
      const profile = await getProfile(userId);
      const token = signToken({ sub: userId, email });
      return sendJson(res, 201, { token, user, profile });
    }

    if (req.method === 'POST' && pathname === '/api/auth/login') {
      const body = await readJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');

      if (!email || !password) {
        return sendJson(res, 400, { error: 'Email and password are required.' });
      }

      const row = await db.queryOne('SELECT * FROM users WHERE LOWER(email) = LOWER(?)', [email]);
      if (!row) {
        return sendJson(res, 401, { error: 'Invalid email or password.' });
      }
      if (!row.password_hash) {
        return sendJson(res, 401, { error: 'This account uses Google Sign-In. Please continue with Google.' });
      }
      if (!verifyPassword(password, row.password_hash)) {
        return sendJson(res, 401, { error: 'Invalid email or password.' });
      }

      let profile = await getProfile(row.id);
      if (!profile) {
        const now = new Date().toISOString();
        await db.execute('INSERT INTO profiles (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)', [
          row.id,
          email.split('@')[0],
          now,
          now,
        ]);
        profile = await getProfile(row.id);
      }

      const user = { id: row.id, email: row.email, created_at: row.created_at };
      const token = signToken({ sub: row.id, email: row.email });
      return sendJson(res, 200, { token, user, profile });
    }

    if (req.method === 'POST' && pathname === '/api/auth/google') {
      if (!GOOGLE_CLIENT_ID) {
        return sendJson(res, 503, {
          error: 'Google Sign-In is not configured yet. Add GOOGLE_CLIENT_ID in your environment variables and restart.',
        });
      }

      const body = await readJsonBody(req);
      const credential = String(body.credential || '').trim();
      if (!credential) {
        return sendJson(res, 400, { error: 'Missing Google credential token.' });
      }

      const verifyRes = await fetch(
        `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`
      );
      if (!verifyRes.ok) {
        return sendJson(res, 401, { error: 'Invalid Google sign-in token.' });
      }

      const googlePayload = await verifyRes.json();
      if (googlePayload.aud !== GOOGLE_CLIENT_ID) {
        return sendJson(res, 401, { error: 'Google token audience does not match GOOGLE_CLIENT_ID.' });
      }

      const email = String(googlePayload.email || '').trim().toLowerCase();
      const googleId = String(googlePayload.sub || '');
      const displayName = String(googlePayload.name || email.split('@')[0] || 'BeFit User');

      if (!email || !googleId) {
        return sendJson(res, 400, { error: 'Google account did not return an email address.' });
      }

      let row = await db.queryOne('SELECT * FROM users WHERE google_id = ? OR LOWER(email) = LOWER(?)', [
        googleId,
        email,
      ]);
      const now = new Date().toISOString();

      if (!row) {
        const userId = crypto.randomUUID();
        await db.transaction(async (tx) => {
          await tx.execute('INSERT INTO users (id, email, google_id, created_at) VALUES (?, ?, ?, ?)', [
            userId,
            email,
            googleId,
            now,
          ]);
          await tx.execute('INSERT INTO profiles (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)', [
            userId,
            displayName,
            now,
            now,
          ]);
        });
        row = await db.queryOne('SELECT * FROM users WHERE id = ?', [userId]);
      } else if (!row.google_id) {
        await db.execute('UPDATE users SET google_id = ? WHERE id = ?', [googleId, row.id]);
      }

      let profile = await getProfile(row.id);
      if (!profile) {
        await db.execute('INSERT INTO profiles (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)', [
          row.id,
          displayName,
          now,
          now,
        ]);
        profile = await getProfile(row.id);
      }

      const user = { id: row.id, email: row.email, created_at: row.created_at };
      const token = signToken({ sub: row.id, email: row.email });
      return sendJson(res, 200, { token, user, profile });
    }

    if (req.method === 'GET' && pathname === '/api/auth/me') {
      const user = await getAuthUser(req);
      if (!user) return sendJson(res, 401, { error: 'Unauthorized' });
      const profile = await getProfile(user.id);
      return sendJson(res, 200, { user, profile });
    }

    // Serve built frontend static files in production (non-/api routes)
    if (!pathname.startsWith('/api/')) {
      if (fs.existsSync(DIST_DIR)) {
        const mimeTypes = {
          '.html': 'text/html; charset=utf-8',
          '.js': 'application/javascript; charset=utf-8',
          '.css': 'text/css; charset=utf-8',
          '.svg': 'image/svg+xml',
          '.png': 'image/png',
          '.jpg': 'image/jpeg',
          '.jpeg': 'image/jpeg',
          '.webp': 'image/webp',
          '.ico': 'image/x-icon',
          '.json': 'application/json; charset=utf-8',
          '.woff2': 'font/woff2',
        };

        const safeRel = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '').replace(/^[/\\]+/, '');
        const candidatePath = path.join(DIST_DIR, safeRel);

        if (safeRel && candidatePath.startsWith(DIST_DIR) && fs.existsSync(candidatePath) && fs.statSync(candidatePath).isFile()) {
          const ext = path.extname(candidatePath).toLowerCase();
          res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' });
          return fs.createReadStream(candidatePath).pipe(res);
        }

        const indexPath = path.join(DIST_DIR, 'index.html');
        if (fs.existsSync(indexPath)) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          return fs.createReadStream(indexPath).pipe(res);
        }
      }
      return sendJson(res, 404, { error: 'Frontend build not found. Run npm run build first.' });
    }

    // ---- Protected routes below ----
    const user = await getAuthUser(req);
    if (!user) {
      return sendJson(res, 401, { error: 'Unauthorized. Please sign in.' });
    }

    // Profile
    if (req.method === 'GET' && pathname === '/api/profile') {
      return sendJson(res, 200, { data: await getProfile(user.id) });
    }

    if (req.method === 'PUT' && pathname === '/api/profile') {
      const body = await readJsonBody(req);
      if (body.height_cm !== undefined && body.height_cm !== null && body.height_cm !== '') {
        const h = Number(body.height_cm);
        if (Number.isNaN(h) || h < 100 || h > 250) {
          return sendJson(res, 400, { error: 'Height must be between 100 cm and 250 cm.' });
        }
      }
      if (body.weight_kg !== undefined && body.weight_kg !== null && body.weight_kg !== '') {
        const w = Number(body.weight_kg);
        if (Number.isNaN(w) || w < 20 || w > 300) {
          return sendJson(res, 400, { error: 'Weight must be between 20 kg and 300 kg.' });
        }
      }
      const existing = await getProfile(user.id);
      const now = new Date().toISOString();

      if (!existing) {
        await db.execute('INSERT INTO profiles (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)', [
          user.id,
          body.name || user.email.split('@')[0],
          now,
          now,
        ]);
      }

      const completedFlag =
        body.onboarding_completed !== undefined
          ? body.onboarding_completed
            ? 1
            : 0
          : existing?.onboarding_completed || (body.weight_kg && body.height_cm && body.age ? 1 : 0);

      const effectiveGoal = body.goal ?? existing?.goal ?? 'maintain';
      const effectiveWeight = body.weight_kg ?? existing?.weight_kg ?? null;
      const targetChangeKg =
        effectiveGoal === 'maintain'
          ? 0
          : body.target_weight_change_kg !== undefined
            ? Number(body.target_weight_change_kg) || 0
            : existing?.target_weight_change_kg ?? null;
      const computedTargetWeight =
        effectiveWeight !== null && targetChangeKg !== null
          ? effectiveGoal === 'lose' || effectiveGoal === 'fat_burn'
            ? Math.max(20, Math.round((Number(effectiveWeight) - targetChangeKg) * 10) / 10)
            : effectiveGoal === 'gain' || effectiveGoal === 'build_muscle'
              ? Math.min(300, Math.round((Number(effectiveWeight) + targetChangeKg) * 10) / 10)
              : Number(effectiveWeight)
          : body.target_weight_kg ?? existing?.target_weight_kg ?? null;

      await db.execute(
        `UPDATE profiles SET
          name = COALESCE(?, name),
          age = ?,
          gender = COALESCE(?, gender),
          height_cm = ?,
          weight_kg = ?,
          activity_level = COALESCE(?, activity_level),
          goal = COALESCE(?, goal),
          dietary_preference = COALESCE(?, dietary_preference),
          daily_calorie_goal = COALESCE(?, daily_calorie_goal),
          protein_goal = COALESCE(?, protein_goal),
          carbs_goal = COALESCE(?, carbs_goal),
          fat_goal = COALESCE(?, fat_goal),
          target_weight_change_kg = ?,
          target_weight_kg = ?,
          onboarding_completed = ?,
          updated_at = ?
        WHERE id = ?`,
        [
          body.name ?? null,
          body.age ?? existing?.age ?? null,
          body.gender ?? null,
          body.height_cm ?? existing?.height_cm ?? null,
          effectiveWeight,
          body.activity_level ?? null,
          body.goal ?? null,
          body.dietary_preference ?? null,
          body.daily_calorie_goal ?? null,
          body.protein_goal ?? null,
          body.carbs_goal ?? null,
          body.fat_goal ?? null,
          targetChangeKg,
          computedTargetWeight,
          completedFlag,
          now,
          user.id,
        ]
      );

      // Sync today's weight_log whenever profile weight changes so Dashboard & Progress update immediately
      if (body.weight_kg !== undefined && body.weight_kg !== null && Number(body.weight_kg) >= 20) {
        const today = new Date().toISOString().split('T')[0];
        const existingLog = await db.queryOne('SELECT id FROM weight_logs WHERE user_id = ? AND date = ?', [
          user.id,
          today,
        ]);
        if (existingLog) {
          await db.execute('UPDATE weight_logs SET weight_kg = ? WHERE id = ?', [
            Number(body.weight_kg),
            existingLog.id,
          ]);
        } else {
          await db.execute(
            'INSERT INTO weight_logs (id, user_id, date, weight_kg, created_at) VALUES (?, ?, ?, ?, ?)',
            [crypto.randomUUID(), user.id, today, Number(body.weight_kg), now]
          );
        }
      }

      return sendJson(res, 200, { data: await getProfile(user.id) });
    }

    // Foods
    if (req.method === 'GET' && pathname === '/api/foods') {
      const rows = await db.queryAll(
        'SELECT * FROM foods WHERE is_custom = 0 OR user_id = ? ORDER BY name ASC',
        [user.id]
      );
      return sendJson(res, 200, { data: rows.map(formatFood) });
    }

    if (req.method === 'POST' && pathname === '/api/foods') {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim();
      if (!name) return sendJson(res, 400, { error: 'Food name is required.' });

      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const tags = Array.isArray(body.dietary_tags) ? body.dietary_tags : [];

      await db.execute(
        `INSERT INTO foods (id, name, category, calories, protein, carbs, fat, serving_size, dietary_tags, is_custom, user_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [
          id,
          name,
          body.category || 'other',
          Number(body.calories) || 0,
          Number(body.protein) || 0,
          Number(body.carbs) || 0,
          Number(body.fat) || 0,
          String(body.serving_size || '1 serving').trim() || '1 serving',
          JSON.stringify(tags),
          user.id,
          now,
        ]
      );

      const created = await db.queryOne('SELECT * FROM foods WHERE id = ?', [id]);
      return sendJson(res, 201, { data: formatFood(created) });
    }

    const foodDeleteMatch = pathname.match(/^\/api\/foods\/([^/]+)$/);
    if (req.method === 'DELETE' && foodDeleteMatch) {
      await db.execute('DELETE FROM foods WHERE id = ? AND user_id = ?', [foodDeleteMatch[1], user.id]);
      return sendJson(res, 200, { ok: true });
    }

    // Meals
    if (req.method === 'GET' && pathname === '/api/meals') {
      const date = url.searchParams.get('date') || undefined;
      const from = url.searchParams.get('from') || undefined;
      const meals = await getMealsWithItems(user.id, { date, from });
      return sendJson(res, 200, { data: meals });
    }

    if (req.method === 'POST' && pathname === '/api/meals') {
      const body = await readJsonBody(req);
      const date = String(body.date || '').trim();
      const mealType = String(body.meal_type || '').trim();
      if (!date || !mealType) {
        return sendJson(res, 400, { error: 'date and meal_type are required.' });
      }

      const existing = await db.queryOne(
        'SELECT * FROM meals WHERE user_id = ? AND date = ? AND meal_type = ?',
        [user.id, date, mealType]
      );
      if (existing) {
        return sendJson(res, 200, { data: existing });
      }

      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      await db.execute(
        'INSERT INTO meals (id, user_id, date, meal_type, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [id, user.id, date, mealType, body.name ?? null, now]
      );
      const created = await db.queryOne('SELECT * FROM meals WHERE id = ?', [id]);
      return sendJson(res, 201, { data: created });
    }

    // Quick-log a food/recipe directly to a meal
    if (req.method === 'POST' && pathname === '/api/meals/quick-log') {
      const body = await readJsonBody(req);
      const date = String(body.date || new Date().toISOString().split('T')[0]).trim();
      const mealType = String(body.meal_type || 'lunch').trim();
      const quantity = Number(body.quantity) || 1;
      const f = body.food;
      if (!f?.name) {
        return sendJson(res, 400, { error: 'Food details are required.' });
      }

      const now = new Date().toISOString();
      let foodRow = await db.queryOne(
        'SELECT * FROM foods WHERE user_id = ? AND LOWER(name) = LOWER(?)',
        [user.id, String(f.name).trim()]
      );

      if (!foodRow) {
        const foodId = crypto.randomUUID();
        await db.execute(
          `INSERT INTO foods (id, name, category, calories, protein, carbs, fat, serving_size, dietary_tags, is_custom, user_id, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
          [
            foodId,
            String(f.name).trim(),
            f.category || 'other',
            Number(f.calories) || 0,
            Number(f.protein) || 0,
            Number(f.carbs) || 0,
            Number(f.fat) || 0,
            String(f.serving_size || '1 serving').trim() || '1 serving',
            JSON.stringify(Array.isArray(f.dietary_tags) ? f.dietary_tags : []),
            user.id,
            now,
          ]
        );
        foodRow = await db.queryOne('SELECT * FROM foods WHERE id = ?', [foodId]);
      }

      let mealRow = await db.queryOne(
        'SELECT * FROM meals WHERE user_id = ? AND date = ? AND meal_type = ?',
        [user.id, date, mealType]
      );
      if (!mealRow) {
        const mealId = crypto.randomUUID();
        await db.execute(
          'INSERT INTO meals (id, user_id, date, meal_type, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          [mealId, user.id, date, mealType, null, now]
        );
        mealRow = await db.queryOne('SELECT * FROM meals WHERE id = ?', [mealId]);
      }

      const itemId = crypto.randomUUID();
      await db.execute(
        'INSERT INTO meal_items (id, meal_id, food_id, quantity, created_at) VALUES (?, ?, ?, ?, ?)',
        [itemId, mealRow.id, foodRow.id, quantity, now]
      );

      return sendJson(res, 201, { ok: true, meal_id: mealRow.id, food_id: foodRow.id, item_id: itemId });
    }

    const addItemMatch = pathname.match(/^\/api\/meals\/([^/]+)\/items$/);
    if (req.method === 'POST' && addItemMatch) {
      const mealId = addItemMatch[1];
      const meal = await db.queryOne('SELECT id FROM meals WHERE id = ? AND user_id = ?', [mealId, user.id]);
      if (!meal) return sendJson(res, 404, { error: 'Meal not found.' });

      const body = await readJsonBody(req);
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      await db.execute(
        'INSERT INTO meal_items (id, meal_id, food_id, quantity, created_at) VALUES (?, ?, ?, ?, ?)',
        [id, mealId, body.food_id, Number(body.quantity) || 1, now]
      );
      const created = await db.queryOne('SELECT * FROM meal_items WHERE id = ?', [id]);
      return sendJson(res, 201, { data: created });
    }

    const mealItemMatch = pathname.match(/^\/api\/meal-items\/([^/]+)$/);
    if (mealItemMatch) {
      const itemId = mealItemMatch[1];
      const owned = await db.queryOne(
        'SELECT mi.id FROM meal_items mi JOIN meals m ON m.id = mi.meal_id WHERE mi.id = ? AND m.user_id = ?',
        [itemId, user.id]
      );
      if (!owned) return sendJson(res, 404, { error: 'Meal item not found.' });

      if (req.method === 'PATCH') {
        const body = await readJsonBody(req);
        await db.execute('UPDATE meal_items SET quantity = ? WHERE id = ?', [Number(body.quantity) || 1, itemId]);
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'DELETE') {
        await db.execute('DELETE FROM meal_items WHERE id = ?', [itemId]);
        return sendJson(res, 200, { ok: true });
      }
    }

    // Weight logs
    if (req.method === 'GET' && pathname === '/api/weight-logs') {
      const order = url.searchParams.get('order') === 'desc' ? 'DESC' : 'ASC';
      const limitParam = url.searchParams.get('limit');
      const rows = limitParam
        ? await db.queryAll(`SELECT * FROM weight_logs WHERE user_id = ? ORDER BY date ${order} LIMIT ?`, [
            user.id,
            Number(limitParam),
          ])
        : await db.queryAll(`SELECT * FROM weight_logs WHERE user_id = ? ORDER BY date ${order}`, [user.id]);
      return sendJson(res, 200, { data: rows });
    }

    if (req.method === 'POST' && pathname === '/api/weight-logs') {
      const body = await readJsonBody(req);
      const date = String(body.date || '').trim();
      const weightKg = Number(body.weight_kg);
      if (!date || Number.isNaN(weightKg) || weightKg < 20 || weightKg > 300) {
        return sendJson(res, 400, { error: 'Please enter a valid weight between 20 kg and 300 kg.' });
      }

      const existing = await db.queryOne('SELECT id FROM weight_logs WHERE user_id = ? AND date = ?', [
        user.id,
        date,
      ]);
      if (existing) {
        await db.execute('UPDATE weight_logs SET weight_kg = ? WHERE id = ?', [weightKg, existing.id]);
        const updated = await db.queryOne('SELECT * FROM weight_logs WHERE id = ?', [existing.id]);
        return sendJson(res, 200, { data: updated });
      }

      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      await db.execute(
        'INSERT INTO weight_logs (id, user_id, date, weight_kg, created_at) VALUES (?, ?, ?, ?, ?)',
        [id, user.id, date, weightKg, now]
      );
      const created = await db.queryOne('SELECT * FROM weight_logs WHERE id = ?', [id]);
      return sendJson(res, 201, { data: created });
    }

    // Water logs
    if (req.method === 'GET' && pathname === '/api/water') {
      const date = url.searchParams.get('date') || new Date().toISOString().split('T')[0];
      const row = await db.queryOne('SELECT * FROM water_logs WHERE user_id = ? AND date = ?', [user.id, date]);
      return sendJson(res, 200, { data: row || { date, amount_ml: 0 } });
    }

    if (req.method === 'POST' && pathname === '/api/water') {
      const body = await readJsonBody(req);
      const date = String(body.date || new Date().toISOString().split('T')[0]).trim();
      const existing = await db.queryOne('SELECT * FROM water_logs WHERE user_id = ? AND date = ?', [user.id, date]);
      const now = new Date().toISOString();

      let nextAmount;
      if (typeof body.delta_ml === 'number') {
        nextAmount = Math.max(0, (Number(existing?.amount_ml) || 0) + body.delta_ml);
      } else {
        nextAmount = Math.max(0, Number(body.amount_ml) || 0);
      }

      if (existing) {
        await db.execute('UPDATE water_logs SET amount_ml = ?, updated_at = ? WHERE id = ?', [
          nextAmount,
          now,
          existing.id,
        ]);
      } else {
        await db.execute(
          'INSERT INTO water_logs (id, user_id, date, amount_ml, updated_at) VALUES (?, ?, ?, ?, ?)',
          [crypto.randomUUID(), user.id, date, nextAmount, now]
        );
      }
      const updated = await db.queryOne('SELECT * FROM water_logs WHERE user_id = ? AND date = ?', [user.id, date]);
      return sendJson(res, 200, { data: updated });
    }

    // Favorite recipes
    if (req.method === 'GET' && pathname === '/api/favorites') {
      const rows = (
        await db.queryAll('SELECT * FROM favorite_recipes WHERE user_id = ? ORDER BY created_at DESC', [user.id])
      ).map((r) => ({
        ...r,
        readyInMinutes: r.ready_in_minutes,
        sourceUrl: r.source_url || '',
        dietary_tags: JSON.parse(r.dietary_tags || '[]'),
        ingredients: JSON.parse(r.ingredients || '[]'),
        steps: JSON.parse(r.steps || '[]'),
      }));
      return sendJson(res, 200, { data: rows });
    }

    if (req.method === 'POST' && pathname === '/api/favorites') {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim();
      if (!name) return sendJson(res, 400, { error: 'Recipe name is required.' });

      const existing = body.spoonacular_id
        ? await db.queryOne('SELECT id FROM favorite_recipes WHERE user_id = ? AND spoonacular_id = ?', [
            user.id,
            body.spoonacular_id,
          ])
        : null;
      if (existing) {
        return sendJson(res, 200, { data: existing });
      }

      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      await db.execute(
        `INSERT INTO favorite_recipes (
          id, user_id, spoonacular_id, name, image, calories, protein, carbs, fat,
          serving_size, ready_in_minutes, dietary_tags, ingredients, steps, source_url, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          user.id,
          body.spoonacular_id ?? null,
          name,
          body.image || '',
          Number(body.calories) || 0,
          Number(body.protein) || 0,
          Number(body.carbs) || 0,
          Number(body.fat) || 0,
          String(body.serving_size || '1 serving'),
          body.readyInMinutes ?? null,
          JSON.stringify(Array.isArray(body.dietary_tags) ? body.dietary_tags : []),
          JSON.stringify(Array.isArray(body.ingredients) ? body.ingredients : []),
          JSON.stringify(Array.isArray(body.steps) ? body.steps : []),
          body.sourceUrl || '',
          now,
        ]
      );
      return sendJson(res, 201, { data: { id } });
    }

    const favDeleteMatch = pathname.match(/^\/api\/favorites\/([^/]+)$/);
    if (req.method === 'DELETE' && favDeleteMatch) {
      await db.execute('DELETE FROM favorite_recipes WHERE id = ? AND user_id = ?', [favDeleteMatch[1], user.id]);
      return sendJson(res, 200, { ok: true });
    }

    // Grocery list
    if (req.method === 'GET' && pathname === '/api/grocery') {
      const rows = (
        await db.queryAll('SELECT * FROM grocery_items WHERE user_id = ? ORDER BY checked ASC, created_at DESC', [
          user.id,
        ])
      ).map((r) => ({ ...r, checked: Boolean(r.checked) }));
      return sendJson(res, 200, { data: rows });
    }

    if (req.method === 'POST' && pathname === '/api/grocery') {
      const body = await readJsonBody(req);
      const items = Array.isArray(body.items)
        ? body.items.map((x) => String(x || '').trim()).filter(Boolean)
        : body.name
          ? [String(body.name).trim()]
          : [];
      if (items.length === 0) return sendJson(res, 400, { error: 'At least one grocery item is required.' });

      const now = new Date().toISOString();
      for (const item of items) {
        await db.execute(
          'INSERT INTO grocery_items (id, user_id, name, checked, created_at) VALUES (?, ?, ?, 0, ?)',
          [crypto.randomUUID(), user.id, item, now]
        );
      }
      return sendJson(res, 201, { ok: true, added: items.length });
    }

    if (req.method === 'DELETE' && pathname === '/api/grocery') {
      if (url.searchParams.get('checked') === 'true') {
        await db.execute('DELETE FROM grocery_items WHERE user_id = ? AND checked = 1', [user.id]);
      } else {
        await db.execute('DELETE FROM grocery_items WHERE user_id = ?', [user.id]);
      }
      return sendJson(res, 200, { ok: true });
    }

    const groceryMatch = pathname.match(/^\/api\/grocery\/([^/]+)$/);
    if (groceryMatch) {
      const gId = groceryMatch[1];
      if (req.method === 'PATCH') {
        const body = await readJsonBody(req);
        await db.execute('UPDATE grocery_items SET checked = ? WHERE id = ? AND user_id = ?', [
          body.checked ? 1 : 0,
          gId,
          user.id,
        ]);
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'DELETE') {
        await db.execute('DELETE FROM grocery_items WHERE id = ? AND user_id = ?', [gId, user.id]);
        return sendJson(res, 200, { ok: true });
      }
    }

    // Gemini Vision Meal Photo Analyzer
    if (req.method === 'POST' && pathname === '/api/ai/analyze-meal') {
      if (!GEMINI_API_KEY) {
        return sendJson(res, 503, { error: 'GEMINI_API_KEY is not configured in .env.' });
      }

      const body = await readJsonBody(req);
      const imageBase64 = String(body.imageBase64 || '').trim();
      const mimeType = String(body.mimeType || 'image/jpeg').trim();
      const note = String(body.note || '').trim();
      if (!imageBase64) {
        return sendJson(res, 400, { error: 'Image is required.' });
      }

      const prompt = [
        'Analyze this food/meal photo and estimate its nutritional values for one typical serving shown.',
        note ? `User note: ${note}` : '',
        'Return ONLY valid JSON (no markdown fences) with these exact keys:',
        '{"name":"Short dish name","serving_size":"e.g. 1 bowl (350g)","calories":450,"protein":28,"carbs":45,"fat":14,"category":"other","summary":"1-sentence breakdown of items spotted"}',
        'Category must be one of: fruits, vegetables, proteins, grains, dairy, snacks, beverages, other.',
      ]
        .filter(Boolean)
        .join('\n');

      const geminiRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [
                  { text: prompt },
                  { inlineData: { mimeType, data: imageBase64 } },
                ],
              },
            ],
            generationConfig: { responseMimeType: 'application/json' },
          }),
        }
      );

      if (!geminiRes.ok) {
        const errText = await geminiRes.text();
        console.error('Gemini Vision error:', geminiRes.status, errText);
        let detail = 'Gemini Vision analysis failed.';
        try {
          const parsed = JSON.parse(errText);
          if (parsed?.error?.message) detail = parsed.error.message;
        } catch {
          // ignore
        }
        return sendJson(res, 502, { error: detail });
      }

      const geminiData = await geminiRes.json();
      const rawText =
        geminiData?.candidates?.[0]?.content?.parts?.map((p) => p.text).filter(Boolean).join('\n') || '';
      try {
        const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
        const estimate = JSON.parse(cleaned);
        return sendJson(res, 200, {
          data: {
            name: String(estimate.name || 'Estimated Meal'),
            serving_size: String(estimate.serving_size || '1 serving'),
            calories: Math.round(Number(estimate.calories) || 0),
            protein: Math.round(Number(estimate.protein) || 0),
            carbs: Math.round(Number(estimate.carbs) || 0),
            fat: Math.round(Number(estimate.fat) || 0),
            category: String(estimate.category || 'other'),
            summary: String(estimate.summary || ''),
          },
        });
      } catch {
        return sendJson(res, 502, { error: 'Could not parse meal nutrition estimate from Gemini response.' });
      }
    }

    // Gemini AI Chat
    if (req.method === 'POST' && pathname === '/api/ai/chat') {
      const body = await readJsonBody(req);
      const message = String(body.message || '').trim();
      const history = Array.isArray(body.history) ? body.history : [];

      if (!message) {
        return sendJson(res, 400, { error: 'Message is required.' });
      }

      if (!GEMINI_API_KEY) {
        return sendJson(res, 200, { configured: false, reply: null });
      }

      if (!checkAiRateLimit(user.id)) {
        return sendJson(res, 200, {
          configured: true,
          overloaded: true,
          reply: null,
          reason: 'Rate limit reached (max 10 AI messages/min). Showing instant offline suggestion instead.',
        });
      }

      const profile = await getProfile(user.id);
      const today = new Date().toISOString().split('T')[0];
      const cacheKey = `${user.id}:${today}:${message.toLowerCase()}`;
      const cached = aiResponseCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now() && history.length <= 1) {
        return sendJson(res, 200, { configured: true, reply: cached.reply, provider: 'gemini', cached: true });
      }

      const todayMeals = await getMealsWithItems(user.id, { date: today });
      const todayTotals = todayMeals.reduce(
        (acc, meal) => {
          meal.meal_items.forEach((item) => {
            const q = Number(item.quantity) || 1;
            acc.calories += item.food.calories * q;
            acc.protein += item.food.protein * q;
            acc.carbs += item.food.carbs * q;
            acc.fat += item.food.fat * q;
            acc.items.push(`${item.food.name} (${meal.meal_type})`);
          });
          return acc;
        },
        { calories: 0, protein: 0, carbs: 0, fat: 0, items: [] }
      );
      const waterRow = await db.queryOne('SELECT amount_ml FROM water_logs WHERE user_id = ? AND date = ?', [
        user.id,
        today,
      ]);
      const latestWeightRow = await db.queryOne(
        'SELECT weight_kg, date FROM weight_logs WHERE user_id = ? ORDER BY date DESC LIMIT 1',
        [user.id]
      );

      const remCal = profile ? Math.round(profile.daily_calorie_goal - todayTotals.calories) : null;
      const remProt = profile ? Math.round(profile.protein_goal - todayTotals.protein) : null;
      const remCarbs = profile ? Math.round(profile.carbs_goal - todayTotals.carbs) : null;
      const remFat = profile ? Math.round(profile.fat_goal - todayTotals.fat) : null;

      const userFoods = await db.queryAll('SELECT name FROM foods WHERE user_id = ? LIMIT 15', [user.id]);
      const groceryRows = await db.queryAll(
        'SELECT name FROM grocery_items WHERE user_id = ? AND checked = 0 LIMIT 15',
        [user.id]
      );

      const systemPrompt = [
        'You are BeFit AI, a practical, friendly personal nutrition and diet coach inside the BeFit app.',
        profile
          ? `User profile: Name=${profile.name || 'User'}, Current weight=${profile.weight_kg ?? 'unknown'}kg, Height=${profile.height_cm ?? 'unknown'}cm, Goal=${profile.goal}${profile.target_weight_change_kg ? ` (target change: ${profile.target_weight_change_kg} kg, target weight: ${profile.target_weight_kg ?? 'N/A'} kg)` : ''}, Dietary preference=${profile.dietary_preference}, Daily targets: ${profile.daily_calorie_goal} kcal, ${profile.protein_goal}g protein, ${profile.carbs_goal}g carbs, ${profile.fat_goal}g fat.`
          : 'User profile is not completed yet.',
        `Today (${today}) intake so far: ${Math.round(todayTotals.calories)} kcal, ${Math.round(todayTotals.protein)}g protein, ${Math.round(todayTotals.carbs)}g carbs, ${Math.round(todayTotals.fat)}g fat. Logged items: ${todayTotals.items.length ? todayTotals.items.join(', ') : 'none yet'}.`,
        remCal !== null
          ? `Remaining budget today: ${remCal} kcal, ${remProt}g protein, ${remCarbs}g carbs, ${remFat}g fat.`
          : '',
        `Water logged today: ${waterRow?.amount_ml ?? 0} ml.`,
        latestWeightRow ? `Latest logged weight: ${latestWeightRow.weight_kg} kg (${latestWeightRow.date}).` : '',
        userFoods.length ? `User's saved foods: ${userFoods.map((f) => f.name).join(', ')}.` : '',
        groceryRows.length ? `Pending grocery list items: ${groceryRows.map((g) => g.name).join(', ')}.` : '',
        'IMPORTANT MEAL SUGGESTION RULES:',
        '1. Ingredient Availability Check: Whenever you suggest a meal/recipe, clearly list the ingredients needed and ask if the user has those items available.',
        '2. Missing Items / Kitchen-Based Suggestions: If the user says they do not have the recipe items, ask them what ingredients they currently have at home. Once they list their available items, create a balanced meal using those items.',
        '3. Diet Plan Budget Comparison (Over / Under): Always compare the suggested meal or user-provided items against their remaining daily diet plan (calories, protein, carbs, fat). Explicitly state if it EXCEEDS or is LOWER than their plan (with approximate numbers) and suggest portion adjustments if it exceeds.',
        '4. Nearby Store Quick-Buy Suggestions: If their available items fall short of a balanced diet or missing key macros, suggest 2-4 simple, affordable, everyday items they can easily buy at a nearby grocery/local store (respecting their dietary preference) to balance the meal.',
        '5. Always Include Recipe: Whenever you suggest a dish or meal, always include a short, clear recipe (exact ingredients + quick step-by-step cooking instructions) so the user can cook it right away.',
        'Keep responses clear, structured with short bullet points, and easy to act on.',
      ]
        .filter(Boolean)
        .join(' ');

      const trimmedHistory = history.slice(-6);
      const firstUserIdx = trimmedHistory.findIndex((m) => m.role === 'user');
      const cleanHistory = firstUserIdx >= 0 ? trimmedHistory.slice(firstUserIdx) : [];

      const contents = [
        ...cleanHistory.map((m) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: String(m.content || '') }],
        })),
        { role: 'user', parts: [{ text: message }] },
      ];

      const callGemini = () =>
        fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: systemPrompt }] },
              contents,
              generationConfig: { maxOutputTokens: 700, temperature: 0.7 },
            }),
          }
        );

      let geminiRes = await callGemini();
      if (geminiRes.status === 429 || geminiRes.status === 503) {
        await new Promise((r) => setTimeout(r, 1500));
        geminiRes = await callGemini();
      }

      if (geminiRes.status === 429 || geminiRes.status === 503) {
        return sendJson(res, 200, {
          configured: true,
          overloaded: true,
          reply: null,
          reason: 'Gemini is temporarily busy. Showing instant offline suggestion instead.',
        });
      }

      if (!geminiRes.ok) {
        const errText = await geminiRes.text();
        console.error('Gemini API error:', geminiRes.status, errText);
        let detail = 'Gemini API request failed. Please check your GEMINI_API_KEY in .env.';
        try {
          const parsed = JSON.parse(errText);
          if (parsed?.error?.message) detail = parsed.error.message;
        } catch {
          // keep fallback message
        }
        return sendJson(res, 502, { error: detail });
      }

      const geminiData = await geminiRes.json();
      const reply =
        geminiData?.candidates?.[0]?.content?.parts?.map((p) => p.text).filter(Boolean).join('\n') ||
        'I could not generate a response right now. Please try again.';

      if (history.length <= 1) {
        aiResponseCache.set(cacheKey, { reply, expiresAt: Date.now() + AI_CACHE_TTL_MS });
      }

      return sendJson(res, 200, { configured: true, reply, provider: 'gemini' });
    }

    // Spoonacular Food & Recipe Search
    if (req.method === 'GET' && pathname === '/api/spoonacular/foods') {
      const query = (url.searchParams.get('query') || '').trim();
      const diet = (url.searchParams.get('diet') || '').trim();
      const maxCalories = url.searchParams.get('maxCalories');
      const minProtein = url.searchParams.get('minProtein');
      const number = Math.min(Math.max(Number(url.searchParams.get('number') || 10), 1), 20);

      if (!query && !maxCalories) {
        return sendJson(res, 400, { error: 'Please enter a search query.' });
      }

      if (!SPOONACULAR_API_KEY) {
        return sendJson(res, 200, {
          configured: false,
          data: [],
          message: 'Spoonacular API is not configured yet. Add SPOONACULAR_API_KEY to .env and restart the server.',
        });
      }

      const dietMap = {
        vegetarian: 'vegetarian',
        vegan: 'vegan',
        gluten_free: 'gluten free',
        keto: 'ketogenic',
        paleo: 'paleo',
      };

      const params = new URLSearchParams({
        apiKey: SPOONACULAR_API_KEY,
        number: String(number),
        addRecipeNutrition: 'true',
        addRecipeInformation: 'true',
        addRecipeInstructions: 'true',
        fillIngredients: 'true',
      });
      if (query) params.set('query', query);
      if (maxCalories && Number(maxCalories) > 0) params.set('maxCalories', String(Math.round(Number(maxCalories))));
      if (minProtein && Number(minProtein) > 0) params.set('minProtein', String(Math.round(Number(minProtein))));
      if (diet && diet !== 'none' && dietMap[diet]) {
        params.set('diet', dietMap[diet]);
      }

      const spRes = await fetch(`https://api.spoonacular.com/recipes/complexSearch?${params.toString()}`);
      if (!spRes.ok) {
        const errBody = await spRes.text();
        console.error('Spoonacular API error:', spRes.status, errBody);
        if (spRes.status === 401) {
          return sendJson(res, 502, { error: 'Invalid SPOONACULAR_API_KEY. Please check your key in .env.' });
        }
        if (spRes.status === 402) {
          return sendJson(res, 429, { error: 'Spoonacular daily API quota reached. Please try again tomorrow or upgrade your plan.' });
        }
        return sendJson(res, 502, { error: `Spoonacular API request failed (${spRes.status}).` });
      }

      const spJson = await spRes.json();
      const results = Array.isArray(spJson.results) ? spJson.results : [];

      const getNutrient = (nutrients, name) => {
        const found = nutrients?.find((n) => n.name?.toLowerCase() === name.toLowerCase());
        return found ? Math.round(Number(found.amount) || 0) : 0;
      };

      const mapDietTags = (diets = []) => {
        const tags = new Set();
        for (const d of diets) {
          const lower = String(d).toLowerCase();
          if (lower.includes('vegetarian')) tags.add('vegetarian');
          if (lower.includes('vegan')) tags.add('vegan');
          if (lower.includes('gluten')) tags.add('gluten_free');
          if (lower.includes('keto')) tags.add('keto');
          if (lower.includes('paleo')) tags.add('paleo');
        }
        return Array.from(tags);
      };

      const normalized = results.map((r) => {
        const nutrients = r.nutrition?.nutrients || [];
        const ingredients = Array.isArray(r.extendedIngredients)
          ? r.extendedIngredients.map((i) => i.original).filter(Boolean)
          : [];
        const steps = Array.isArray(r.analyzedInstructions)
          ? r.analyzedInstructions.flatMap((section) =>
              Array.isArray(section.steps) ? section.steps.map((s) => s.step).filter(Boolean) : []
            )
          : [];
        const summary = r.summary ? String(r.summary).replace(/<[^>]+>/g, '').trim() : '';

        return {
          spoonacular_id: r.id,
          name: r.title || 'Untitled Food',
          image: r.image || '',
          summary,
          calories: getNutrient(nutrients, 'Calories'),
          protein: getNutrient(nutrients, 'Protein'),
          carbs: getNutrient(nutrients, 'Carbohydrates'),
          fat: getNutrient(nutrients, 'Fat'),
          serving_size: r.servings ? `1 of ${r.servings} servings` : '1 serving',
          category: 'other',
          dietary_tags: mapDietTags(r.diets),
          readyInMinutes: r.readyInMinutes || null,
          ingredients,
          steps,
          sourceUrl: r.sourceUrl || '',
        };
      });

      return sendJson(res, 200, { configured: true, data: normalized });
    }

    return sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    console.error('API Error:', err);
    return sendJson(res, 500, { error: err instanceof Error ? err.message : 'Internal server error' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`BeFit server running at http://${HOST}:${PORT}`);
  console.log(`Database driver: ${db.driver} (${db.target})`);
  console.log(`Static frontend dist/: ${fs.existsSync(DIST_DIR) ? 'ready' : 'not built'}`);
  console.log(`Google OAuth configured: ${Boolean(GOOGLE_CLIENT_ID)}`);
  console.log(`Gemini API configured: ${Boolean(GEMINI_API_KEY)}`);
  console.log(`Spoonacular API configured: ${Boolean(SPOONACULAR_API_KEY)}`);
});
