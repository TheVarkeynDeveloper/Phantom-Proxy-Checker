import express from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import pg from "pg";
import { promisify } from "node:util";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const { Pool } = pg;
const scrypt = promisify(crypto.scrypt);
const COOKIE_NAME = "mts_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
let SESSION_SECRET = process.env.SESSION_SECRET || "";
let runtimeAdminSetupToken = process.env.ADMIN_SETUP_TOKEN || "";

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 5,
  connectionTimeoutMillis: 10000,
  idleTimeoutMillis: 30000
});

app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'", "data:", "blob:"],
      connectSrc: ["'self'"],
      fontSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'none'"]
    }
  },
  crossOriginEmbedderPolicy: false
}));
app.use(express.json({ limit: "1mb" }));

const jsonError = (res, status, message) => res.status(status).json({ error: message });

function cookieValue(req, name) {
  const header = req.headers.cookie || "";
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) {
      return decodeURIComponent(part.slice(index + 1).trim());
    }
  }
  return "";
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ""));
  const right = Buffer.from(String(b || ""));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function signSession(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = crypto.createHmac("sha256", SESSION_SECRET).update(body).digest("base64url");
  return body + "." + signature;
}

function verifySession(token) {
  if (!token || typeof token !== "string" || token.length > 2048) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const expected = crypto.createHmac("sha256", process.env.SESSION_SECRET).update(parts[0]).digest("base64url");
  if (!safeEqual(parts[1], expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    if (!payload.sub || !payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

function setSessionCookie(res, userId) {
  const token = signSession({ sub: userId, exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS });
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader("Set-Cookie", `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_TTL_SECONDS}${secure}`);
}

function clearSessionCookie(res) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader("Set-Cookie", `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${secure}`);
}

function publicUser(row) {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    isVip: row.is_vip,
    isAdmin: row.is_admin,
    createdAt: row.created_at
  };
}

async function requireAuth(req, res, next) {
  try {
    const session = verifySession(cookieValue(req, COOKIE_NAME));
    if (!session) return jsonError(res, 401, "Giriş yapman gerekiyor.");
    const result = await pool.query(
      "SELECT id, email, display_name, is_vip, is_admin, created_at FROM users WHERE id = $1",
      [session.sub]
    );
    if (!result.rowCount) {
      clearSessionCookie(res);
      return jsonError(res, 401, "Oturum geçersiz. Yeniden giriş yap.");
    }
    req.user = result.rows[0];
    next();
  } catch (error) {
    next(error);
  }
}

function requireAdmin(req, res, next) {
  if (!req.user?.is_admin) return jsonError(res, 403, "Bu işlem yalnızca yöneticilere açık.");
  next();
}

async function passwordHash(password, salt = crypto.randomBytes(16).toString("hex")) {
  const derived = await scrypt(password, salt, 64);
  return { salt, hash: Buffer.from(derived).toString("hex") };
}

async function passwordMatches(password, stored) {
  const parts = String(stored || "").split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const derived = await scrypt(password, parts[1], 64);
  return safeEqual(Buffer.from(derived).toString("hex"), parts[2]);
}

async function ensureDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id uuid PRIMARY KEY,
      email text NOT NULL UNIQUE,
      display_name text NOT NULL,
      password_hash text NOT NULL,
      is_vip boolean NOT NULL DEFAULT false,
      is_admin boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS users_created_at_idx ON users(created_at DESC);
    CREATE TABLE IF NOT EXISTS site_settings (
      id boolean PRIMARY KEY DEFAULT true CHECK (id = true),
      admin_claimed_at timestamptz,
      session_secret text,
      admin_setup_token text
    );
    ALTER TABLE site_settings ADD COLUMN IF NOT EXISTS session_secret text;
    ALTER TABLE site_settings ADD COLUMN IF NOT EXISTS admin_setup_token text;
    INSERT INTO site_settings (id) VALUES (true) ON CONFLICT (id) DO NOTHING;
  `);
}

async function ensureRuntimeSecrets() {
  const current = await pool.query("SELECT session_secret, admin_setup_token, admin_claimed_at FROM site_settings WHERE id = true");
  const row = current.rows[0];
  if (!SESSION_SECRET) {
    SESSION_SECRET = row?.session_secret || "";
    if (!SESSION_SECRET) {
      const candidate = crypto.randomBytes(48).toString("base64url");
      const saved = await pool.query(
        "UPDATE site_settings SET session_secret = $1 WHERE id = true AND session_secret IS NULL RETURNING session_secret",
        [candidate]
      );
      SESSION_SECRET = saved.rows[0]?.session_secret ||
        (await pool.query("SELECT session_secret FROM site_settings WHERE id = true")).rows[0].session_secret;
    }
  }
  if (!runtimeAdminSetupToken && !row?.admin_claimed_at) {
    runtimeAdminSetupToken = row?.admin_setup_token || "";
    if (!runtimeAdminSetupToken) {
      const candidate = crypto.randomBytes(24).toString("base64url");
      const saved = await pool.query(
        "UPDATE site_settings SET admin_setup_token = $1 WHERE id = true AND admin_setup_token IS NULL RETURNING admin_setup_token",
        [candidate]
      );
      runtimeAdminSetupToken = saved.rows[0]?.admin_setup_token ||
        (await pool.query("SELECT admin_setup_token FROM site_settings WHERE id = true")).rows[0].admin_setup_token;
    }
    if (runtimeAdminSetupToken) console.log("ONE_TIME_ADMIN_SETUP_TOKEN=" + runtimeAdminSetupToken);
  }
}

app.get("/healthz", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true, database: "connected" });
  } catch {
    res.status(503).json({ ok: false, database: "unavailable" });
  }
});

app.get("/api/config", (_req, res) => {
  res.json({ aiConfigured: Boolean(process.env.OPENAI_API_KEY), aiModel: process.env.OPENAI_IMAGE_MODEL || "gpt-image-2.5-flare" });
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Çok fazla deneme yapıldı. Biraz sonra yeniden dene." }
});

app.post("/api/auth/register", authLimiter, async (req, res, next) => {
  try {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const displayName = String(req.body?.displayName || "").trim().slice(0, 32) || email.split("@")[0];
    const password = String(req.body?.password || "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return jsonError(res, 400, "Geçerli bir e-posta adresi gir.");
    if (password.length < 10 || password.length > 128) return jsonError(res, 400, "Şifre 10–128 karakter olmalı.");
    const { salt, hash } = await passwordHash(password);
    const id = crypto.randomUUID();
    const result = await pool.query(
      "INSERT INTO users (id, email, display_name, password_hash) VALUES ($1, $2, $3, $4) RETURNING id, email, display_name, is_vip, is_admin, created_at",
      [id, email, displayName, `scrypt$${salt}$${hash}`]
    );
    setSessionCookie(res, id);
    res.status(201).json({ user: publicUser(result.rows[0]) });
  } catch (error) {
    if (error.code === "23505") return jsonError(res, 409, "Bu e-posta ile daha önce hesap açılmış.");
    next(error);
  }
});

app.post("/api/auth/login", authLimiter, async (req, res, next) => {
  try {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    const result = await pool.query(
      "SELECT id, email, display_name, password_hash, is_vip, is_admin, created_at FROM users WHERE email = $1",
      [email]
    );
    const user = result.rows[0];
    if (!user || !(await passwordMatches(password, user.password_hash))) return jsonError(res, 401, "E-posta veya şifre hatalı.");
    setSessionCookie(res, user.id);
    res.json({ user: publicUser(user) });
  } catch (error) {
    next(error);
  }
});

app.post("/api/auth/logout", (_req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.get("/api/me", requireAuth, (req, res) => {
  res.json({ user: publicUser(req.user) });
});

app.post("/api/admin/claim", requireAuth, async (req, res, next) => {
  const supplied = String(req.body?.token || "");
  const expected = process.env.ADMIN_SETUP_TOKEN || runtimeAdminSetupToken;
  if (!expected || !safeEqual(supplied, expected)) return jsonError(res, 403, "Kurulum anahtarı geçersiz.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const settings = await client.query("SELECT admin_claimed_at FROM site_settings WHERE id = true FOR UPDATE");
    const hasAdmin = await client.query("SELECT 1 FROM users WHERE is_admin = true LIMIT 1");
    if (settings.rows[0]?.admin_claimed_at || hasAdmin.rowCount) {
      await client.query("ROLLBACK");
      return jsonError(res, 409, "Yönetici kurulumu daha önce tamamlanmış.");
    }
    await client.query("UPDATE users SET is_admin = true, is_vip = true WHERE id = $1", [req.user.id]);
    await client.query("UPDATE site_settings SET admin_claimed_at = now(), admin_setup_token = NULL WHERE id = true");
    runtimeAdminSetupToken = "";
    await client.query("COMMIT");
    const updated = await pool.query("SELECT id, email, display_name, is_vip, is_admin, created_at FROM users WHERE id = $1", [req.user.id]);
    res.json({ user: publicUser(updated.rows[0]), message: "Yönetici hesabı oluşturuldu." });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    next(error);
  } finally {
    client.release();
  }
});

app.get("/api/admin/users", requireAuth, requireAdmin, async (_req, res, next) => {
  try {
    const result = await pool.query(
      "SELECT id, email, display_name, is_vip, is_admin, created_at FROM users ORDER BY created_at DESC LIMIT 200"
    );
    res.json({ users: result.rows.map(publicUser) });
  } catch (error) {
    next(error);
  }
});

app.patch("/api/admin/users/:id/vip", requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const isVip = req.body?.isVip;
    if (typeof isVip !== "boolean") return jsonError(res, 400, "isVip true veya false olmalı.");
    const result = await pool.query(
      "UPDATE users SET is_vip = $1 WHERE id = $2 AND is_admin = false RETURNING id, email, display_name, is_vip, is_admin, created_at",
      [isVip, req.params.id]
    );
    if (!result.rowCount) return jsonError(res, 404, "Kullanıcı bulunamadı veya yönetici hesabı değiştirilemez.");
    res.json({ user: publicUser(result.rows[0]) });
  } catch (error) {
    next(error);
  }
});

const aiLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 8,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => req.user.id,
  message: { error: "Saatlik AI üretim sınırına ulaştın. Daha sonra yeniden dene." }
});

app.post("/api/ai/generate", requireAuth, (req, res, next) => {
  if (!req.user.is_vip) return jsonError(res, 403, "AI Texture Generator yalnızca VIP üyeler için açık.");
  next();
}, aiLimiter, async (req, res, next) => {
  try {
    if (!process.env.OPENAI_API_KEY) return jsonError(res, 503, "AI sağlayıcısı henüz bağlanmadı. Site yöneticisi Render ortamına OPENAI_API_KEY eklemeli.");
    const prompt = String(req.body?.prompt || "").trim();
    const kind = String(req.body?.kind || "item");
    if (prompt.length < 4 || prompt.length > 500) return jsonError(res, 400, "Açıklama 4–500 karakter olmalı.");
    const styleHint = kind === "block"
      ? "seamless, tileable Minecraft block texture, top-down texture sheet, no perspective"
      : kind === "crosshair"
        ? "minimal pixel-art game HUD crosshair, transparent background, centered"
        : "single centered Minecraft inventory item sprite, transparent background";
    const finalPrompt = `Create a clean, game-ready Minecraft Java resource-pack pixel-art texture. Subject: ${prompt}. Style: ${styleHint}. Use crisp square pixels, a limited readable palette, hard pixel edges, no anti-aliasing, no text, no watermark, no mockup, no UI screenshot. Output one square PNG texture sheet.`;
    const apiResponse = await fetch("https://api.openai.com/v1/images/generations", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: process.env.OPENAI_IMAGE_MODEL || "gpt-image-2.5-flare",
        prompt: finalPrompt,
        size: "1024x1024",
        quality: "low",
        output_format: "png",
        n: 1
      }),
      signal: AbortSignal.timeout(120000)
    });
    const payload = await apiResponse.json().catch(() => ({}));
    if (!apiResponse.ok) {
      const message = payload?.error?.message || "Görsel sağlayıcısı isteği reddetti.";
      return jsonError(res, apiResponse.status === 429 ? 429 : 502, message.slice(0, 300));
    }
    const imageBase64 = payload?.data?.[0]?.b64_json;
    if (!imageBase64 || typeof imageBase64 !== "string") return jsonError(res, 502, "AI sağlayıcısından kullanılabilir PNG yanıtı gelmedi.");
    res.json({ imageBase64, mimeType: "image/png", model: process.env.OPENAI_IMAGE_MODEL || "gpt-image-2.5-flare" });
  } catch (error) {
    if (error.name === "TimeoutError") return jsonError(res, 504, "AI görsel üretimi zaman aşımına uğradı.");
    next(error);
  }
});

app.use("/vendor/jszip.min.js", express.static(path.join(__dirname, "node_modules/jszip/dist/jszip.min.js"), { maxAge: "1d" }));
app.use(express.static(path.join(__dirname, "public"), { extensions: ["html"] }));

app.use("/api", (_req, res) => jsonError(res, 404, "API yolu bulunamadı."));
app.get(/.*/, (_req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

app.use((error, _req, res, _next) => {
  console.error("Request error:", error?.message || error);
  res.status(500).json({ error: "Sunucu tarafında beklenmeyen bir hata oluştu." });
});

const port = Number(process.env.PORT || 10000);
ensureDatabase()
  .then(ensureRuntimeSecrets)
  .then(() => {
    app.listen(port, "0.0.0.0", () => console.log(`Minecraft Texture Studio listening on ${port}`));
  })
  .catch((error) => {
    console.error("Database initialization failed:", error?.message || error);
    process.exit(1);
  });

export { app, passwordHash, passwordMatches, signSession, verifySession };
