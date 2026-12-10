import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';

const DEFAULT_DB_PATH = path.resolve(process.cwd(), 'server', 'befit.db');

function toPgSql(sql) {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT,
    google_id TEXT UNIQUE,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS profiles (
    id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    name TEXT,
    age INTEGER,
    gender TEXT DEFAULT 'male' CHECK (gender IN ('male', 'female')),
    height_cm DOUBLE PRECISION,
    weight_kg DOUBLE PRECISION,
    activity_level TEXT NOT NULL DEFAULT 'sedentary' CHECK (activity_level IN ('sedentary', 'light', 'moderate', 'active', 'very_active')),
    goal TEXT NOT NULL DEFAULT 'maintain' CHECK (goal IN ('lose', 'fat_burn', 'maintain', 'build_muscle', 'gain')),
    dietary_preference TEXT NOT NULL DEFAULT 'none' CHECK (dietary_preference IN ('none', 'vegetarian', 'vegan', 'gluten_free', 'keto', 'paleo')),
    daily_calorie_goal INTEGER NOT NULL DEFAULT 2000,
    protein_goal INTEGER NOT NULL DEFAULT 150,
    carbs_goal INTEGER NOT NULL DEFAULT 200,
    fat_goal INTEGER NOT NULL DEFAULT 65,
    target_weight_change_kg DOUBLE PRECISION,
    target_weight_kg DOUBLE PRECISION,
    onboarding_completed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS foods (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'other' CHECK (category IN ('fruits', 'vegetables', 'proteins', 'grains', 'dairy', 'snacks', 'beverages', 'other')),
    calories DOUBLE PRECISION NOT NULL DEFAULT 0,
    protein DOUBLE PRECISION NOT NULL DEFAULT 0,
    carbs DOUBLE PRECISION NOT NULL DEFAULT 0,
    fat DOUBLE PRECISION NOT NULL DEFAULT 0,
    serving_size TEXT NOT NULL DEFAULT '1 serving',
    dietary_tags TEXT NOT NULL DEFAULT '[]',
    is_custom INTEGER NOT NULL DEFAULT 1,
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS meals (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    meal_type TEXT NOT NULL CHECK (meal_type IN ('breakfast', 'lunch', 'dinner', 'snack')),
    name TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS meal_items (
    id TEXT PRIMARY KEY,
    meal_id TEXT NOT NULL REFERENCES meals(id) ON DELETE CASCADE,
    food_id TEXT NOT NULL REFERENCES foods(id) ON DELETE CASCADE,
    quantity DOUBLE PRECISION NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS weight_logs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    weight_kg DOUBLE PRECISION NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (user_id, date)
  )`,
  `CREATE TABLE IF NOT EXISTS water_logs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    amount_ml INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    UNIQUE (user_id, date)
  )`,
  `CREATE TABLE IF NOT EXISTS favorite_recipes (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    spoonacular_id INTEGER,
    name TEXT NOT NULL,
    image TEXT,
    calories DOUBLE PRECISION NOT NULL DEFAULT 0,
    protein DOUBLE PRECISION NOT NULL DEFAULT 0,
    carbs DOUBLE PRECISION NOT NULL DEFAULT 0,
    fat DOUBLE PRECISION NOT NULL DEFAULT 0,
    serving_size TEXT NOT NULL DEFAULT '1 serving',
    ready_in_minutes INTEGER,
    dietary_tags TEXT NOT NULL DEFAULT '[]',
    ingredients TEXT NOT NULL DEFAULT '[]',
    steps TEXT NOT NULL DEFAULT '[]',
    source_url TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS grocery_items (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    checked INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_foods_user ON foods(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_meals_user_date ON meals(user_id, date)`,
  `CREATE INDEX IF NOT EXISTS idx_meal_items_meal ON meal_items(meal_id)`,
  `CREATE INDEX IF NOT EXISTS idx_weight_logs_user_date ON weight_logs(user_id, date)`,
  `CREATE INDEX IF NOT EXISTS idx_water_logs_user_date ON water_logs(user_id, date)`,
  `CREATE INDEX IF NOT EXISTS idx_favorite_recipes_user ON favorite_recipes(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_grocery_items_user ON grocery_items(user_id)`,
];

export async function initDatabase({ databaseUrl = process.env.DATABASE_URL, dbPath = process.env.DATABASE_PATH || DEFAULT_DB_PATH } = {}) {
  if (databaseUrl && databaseUrl.trim()) {
    const isLocal = /localhost|127\.0\.0\.1/.test(databaseUrl);
    const pool = new pg.Pool({
      connectionString: databaseUrl.trim(),
      ssl: isLocal ? false : { rejectUnauthorized: false },
    });

    for (const stmt of SCHEMA_STATEMENTS) {
      await pool.query(stmt);
    }
    try {
      await pool.query('ALTER TABLE profiles ADD COLUMN IF NOT EXISTS onboarding_completed INTEGER NOT NULL DEFAULT 0');
      await pool.query('ALTER TABLE profiles ADD COLUMN IF NOT EXISTS target_weight_change_kg DOUBLE PRECISION');
      await pool.query('ALTER TABLE profiles ADD COLUMN IF NOT EXISTS target_weight_kg DOUBLE PRECISION');
    } catch {
      // already exists
    }

    return {
      driver: 'postgres',
      target: 'PostgreSQL (DATABASE_URL)',
      async queryOne(sql, params = []) {
        const res = await pool.query(toPgSql(sql), params);
        return res.rows[0] || null;
      },
      async queryAll(sql, params = []) {
        const res = await pool.query(toPgSql(sql), params);
        return res.rows;
      },
      async execute(sql, params = []) {
        await pool.query(toPgSql(sql), params);
      },
      async transaction(fn) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const tx = {
            async queryOne(sql, params = []) {
              const res = await client.query(toPgSql(sql), params);
              return res.rows[0] || null;
            },
            async queryAll(sql, params = []) {
              const res = await client.query(toPgSql(sql), params);
              return res.rows;
            },
            async execute(sql, params = []) {
              await client.query(toPgSql(sql), params);
            },
          };
          const result = await fn(tx);
          await client.query('COMMIT');
          return result;
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        } finally {
          client.release();
        }
      },
    };
  }

  const resolvedPath = path.resolve(dbPath);
  fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
  const sqlite = new DatabaseSync(resolvedPath);
  sqlite.exec('PRAGMA foreign_keys = ON;');
  sqlite.exec('PRAGMA journal_mode = WAL;');

  for (const stmt of SCHEMA_STATEMENTS) {
    sqlite.exec(stmt);
  }
  for (const col of [
    'ALTER TABLE profiles ADD COLUMN onboarding_completed INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE profiles ADD COLUMN target_weight_change_kg DOUBLE PRECISION',
    'ALTER TABLE profiles ADD COLUMN target_weight_kg DOUBLE PRECISION',
  ]) {
    try {
      sqlite.exec(col);
    } catch {
      // already exists
    }
  }

  return {
    driver: 'sqlite',
    target: resolvedPath,
    async queryOne(sql, params = []) {
      return sqlite.prepare(sql).get(...params) || null;
    },
    async queryAll(sql, params = []) {
      return sqlite.prepare(sql).all(...params);
    },
    async execute(sql, params = []) {
      sqlite.prepare(sql).run(...params);
    },
    async transaction(fn) {
      sqlite.exec('BEGIN');
      try {
        const tx = {
          async queryOne(sql, params = []) {
            return sqlite.prepare(sql).get(...params) || null;
          },
          async queryAll(sql, params = []) {
            return sqlite.prepare(sql).all(...params);
          },
          async execute(sql, params = []) {
            sqlite.prepare(sql).run(...params);
          },
        };
        const result = await fn(tx);
        sqlite.exec('COMMIT');
        return result;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },
  };
}
