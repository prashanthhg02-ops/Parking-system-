const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, "public");
const DB_PATH = process.env.PARKING_DB_PATH || path.join(__dirname, "parking.db");
const RATES = { motorcycle: 2, car: 4, van: 6 };
const VEHICLE_TYPES = new Set(Object.keys(RATES));
const SPOT_SIZES = new Set(["Compact", "Standard", "Large"]);
const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS parking_spots (
    id INTEGER PRIMARY KEY,
    number TEXT NOT NULL UNIQUE,
    size TEXT NOT NULL CHECK (size IN ('Compact', 'Standard', 'Large')),
    status TEXT NOT NULL DEFAULT 'available'
      CHECK (status IN ('available', 'occupied', 'maintenance')),
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS parking_sessions (
    id INTEGER PRIMARY KEY,
    plate TEXT NOT NULL,
    driver_name TEXT NOT NULL,
    vehicle_type TEXT NOT NULL CHECK (vehicle_type IN ('motorcycle', 'car', 'van')),
    spot_id INTEGER NOT NULL REFERENCES parking_spots(id),
    checked_in_at TEXT NOT NULL,
    checked_out_at TEXT,
    fee_cents INTEGER,
    CHECK (
      (checked_out_at IS NULL AND fee_cents IS NULL) OR
      (checked_out_at IS NOT NULL AND fee_cents IS NOT NULL)
    )
  );
  CREATE UNIQUE INDEX IF NOT EXISTS one_active_session_per_plate
    ON parking_sessions(plate) WHERE checked_out_at IS NULL;
  CREATE INDEX IF NOT EXISTS sessions_by_checkin
    ON parking_sessions(checked_in_at DESC);
`);

const spotCount = db.prepare("SELECT COUNT(*) AS count FROM parking_spots").get().count;
if (spotCount === 0) {
  const insertSpot = db.prepare(
    "INSERT INTO parking_spots (number, size, created_at) VALUES (?, ?, ?)",
  );
  const sizes = ["Compact", "Standard", "Large"];
  db.exec("BEGIN");
  try {
    for (let row = 0; row < 3; row += 1) {
      for (let number = 1; number <= 8; number += 1) {
        insertSpot.run(`${String.fromCharCode(65 + row)}${String(number).padStart(2, "0")}`, sizes[row], new Date().toISOString());
      }
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

const sendJson = (response, status, payload) => {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(payload));
};

const readJson = (request) =>
  new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > 16_384) {
        reject(Object.assign(new Error("Request body is too large"), { status: 413 }));
        request.destroy();
      }
    });
    request.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(Object.assign(new Error("Request body must be valid JSON"), { status: 400 }));
      }
    });
    request.on("error", reject);
  });

const normalizePlate = (value) => String(value || "").trim().toUpperCase();
const allowedSizes = (vehicleType) =>
  vehicleType === "motorcycle" ? ["Compact", "Standard", "Large"] :
    vehicleType === "car" ? ["Standard", "Large"] : ["Large"];

function dashboardData() {
  const occupancy = db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(CASE WHEN status = 'occupied' THEN 1 ELSE 0 END) AS occupied,
      SUM(CASE WHEN status = 'available' THEN 1 ELSE 0 END) AS available,
      SUM(CASE WHEN status = 'maintenance' THEN 1 ELSE 0 END) AS maintenance
    FROM parking_spots
  `).get();
  const revenue = db.prepare(`
    SELECT COALESCE(SUM(fee_cents), 0) AS total
    FROM parking_sessions
    WHERE date(checked_out_at) = date('now')
  `).get();
  const active = db.prepare(`
    SELECT s.id, s.plate, s.driver_name AS driverName, s.vehicle_type AS vehicleType,
      s.checked_in_at AS checkedInAt, p.number AS spotNumber, p.size AS spotSize
    FROM parking_sessions s JOIN parking_spots p ON p.id = s.spot_id
    WHERE s.checked_out_at IS NULL
    ORDER BY s.checked_in_at DESC
  `).all();
  const recent = db.prepare(`
    SELECT s.id, s.plate, s.driver_name AS driverName, s.vehicle_type AS vehicleType,
      s.checked_in_at AS checkedInAt, s.checked_out_at AS checkedOutAt,
      s.fee_cents AS feeCents, p.number AS spotNumber
    FROM parking_sessions s JOIN parking_spots p ON p.id = s.spot_id
    ORDER BY s.id DESC LIMIT 8
  `).all();
  return { occupancy, revenueTodayCents: revenue.total, active, recent };
}

async function handleApi(request, response, url) {
  if (request.method === "GET" && url.pathname === "/api/dashboard") {
    return sendJson(response, 200, dashboardData());
  }
  if (request.method === "GET" && url.pathname === "/api/spots") {
    const spots = db.prepare(`
      SELECT p.id, p.number, p.size, p.status,
        s.plate AS activePlate, s.vehicle_type AS vehicleType
      FROM parking_spots p
      LEFT JOIN parking_sessions s ON s.spot_id = p.id AND s.checked_out_at IS NULL
      ORDER BY p.number
    `).all();
    return sendJson(response, 200, spots);
  }
  if (request.method === "GET" && url.pathname === "/api/sessions") {
    const sessions = db.prepare(`
      SELECT s.id, s.plate, s.driver_name AS driverName, s.vehicle_type AS vehicleType,
        s.checked_in_at AS checkedInAt, s.checked_out_at AS checkedOutAt,
        s.fee_cents AS feeCents, p.number AS spotNumber
      FROM parking_sessions s JOIN parking_spots p ON p.id = s.spot_id
      ORDER BY s.id DESC LIMIT 100
    `).all();
    return sendJson(response, 200, sessions);
  }
  if (request.method === "POST" && url.pathname === "/api/check-in") {
    const input = await readJson(request);
    const plate = normalizePlate(input.plate);
    const driverName = String(input.driverName || "").trim();
    const vehicleType = String(input.vehicleType || "");
    if (!/^[A-Z0-9 -]{2,12}$/.test(plate)) {
      return sendJson(response, 400, { error: "Enter a valid license plate (2–12 letters or numbers)." });
    }
    if (driverName.length < 2 || driverName.length > 60) {
      return sendJson(response, 400, { error: "Driver name must be between 2 and 60 characters." });
    }
    if (!VEHICLE_TYPES.has(vehicleType)) {
      return sendJson(response, 400, { error: "Choose a valid vehicle type." });
    }
    let requestedSpotId = null;
    if (input.spotId !== undefined && input.spotId !== null && input.spotId !== "") {
      requestedSpotId = Number(input.spotId);
      if (!Number.isSafeInteger(requestedSpotId) || requestedSpotId < 1) {
        return sendJson(response, 400, { error: "Choose a valid parking spot." });
      }
    }

    db.exec("BEGIN IMMEDIATE");
    try {
      const activeSession = db.prepare(
        "SELECT id FROM parking_sessions WHERE plate = ? AND checked_out_at IS NULL",
      ).get(plate);
      if (activeSession) {
        db.exec("ROLLBACK");
        return sendJson(response, 409, { error: "This vehicle is already checked in." });
      }
      const spot = requestedSpotId
        ? db.prepare("SELECT id, number, size FROM parking_spots WHERE id = ? AND status = 'available'").get(requestedSpotId)
        : db.prepare(`
            SELECT id, number, size FROM parking_spots
            WHERE status = 'available' AND size IN (${allowedSizes(vehicleType).map(() => "?").join(",")})
            ORDER BY CASE size WHEN 'Compact' THEN 1 WHEN 'Standard' THEN 2 ELSE 3 END, number LIMIT 1
          `).get(...allowedSizes(vehicleType));
      if (!spot) {
        db.exec("ROLLBACK");
        return sendJson(response, 409, { error: "No compatible available parking spots." });
      }
      if (!allowedSizes(vehicleType).includes(spot.size)) {
        db.exec("ROLLBACK");
        return sendJson(response, 400, { error: "This spot is not large enough for the selected vehicle." });
      }
      const checkedInAt = new Date().toISOString();
      const result = db.prepare(`
        INSERT INTO parking_sessions (plate, driver_name, vehicle_type, spot_id, checked_in_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(plate, driverName, vehicleType, spot.id, checkedInAt);
      db.prepare("UPDATE parking_spots SET status = 'occupied' WHERE id = ?").run(spot.id);
      db.exec("COMMIT");
      return sendJson(response, 201, { id: Number(result.lastInsertRowid), plate, driverName, vehicleType, spotNumber: spot.number, checkedInAt });
    } catch (error) {
      db.exec("ROLLBACK");
      if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
        return sendJson(response, 409, { error: "This vehicle is already checked in." });
      }
      throw error;
    }
  }
  if (request.method === "POST" && url.pathname === "/api/check-out") {
    const input = await readJson(request);
    const sessionId = Number(input.sessionId);
    if (!Number.isInteger(sessionId) || sessionId < 1) {
      return sendJson(response, 400, { error: "Select a valid active parking session." });
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      const session = db.prepare(`
        SELECT id, vehicle_type AS vehicleType, spot_id AS spotId, checked_in_at AS checkedInAt
        FROM parking_sessions WHERE id = ? AND checked_out_at IS NULL
      `).get(sessionId);
      if (!session) {
        db.exec("ROLLBACK");
        return sendJson(response, 404, { error: "Active parking session not found." });
      }
      const checkedOutAt = new Date();
      const elapsedMs = Math.max(0, checkedOutAt.getTime() - Date.parse(session.checkedInAt));
      const hours = Math.max(1, Math.ceil(elapsedMs / 3_600_000));
      const feeCents = hours * RATES[session.vehicleType] * 100;
      db.prepare("UPDATE parking_sessions SET checked_out_at = ?, fee_cents = ? WHERE id = ?")
        .run(checkedOutAt.toISOString(), feeCents, sessionId);
      db.prepare("UPDATE parking_spots SET status = 'available' WHERE id = ?").run(session.spotId);
      db.exec("COMMIT");
      return sendJson(response, 200, { sessionId, hours, feeCents });
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  if (request.method === "POST" && url.pathname === "/api/spots") {
    const input = await readJson(request);
    const number = String(input.number || "").trim().toUpperCase();
    const size = String(input.size || "");
    if (!/^[A-Z0-9-]{2,10}$/.test(number)) {
      return sendJson(response, 400, { error: "Spot number must be 2–10 letters, numbers, or hyphens." });
    }
    if (!SPOT_SIZES.has(size)) {
      return sendJson(response, 400, { error: "Choose a valid spot size." });
    }
    try {
      const result = db.prepare(`
        INSERT INTO parking_spots (number, size, created_at) VALUES (?, ?, ?)
      `).run(number, size, new Date().toISOString());
      return sendJson(response, 201, { id: Number(result.lastInsertRowid), number, size, status: "available" });
    } catch (error) {
      if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
        return sendJson(response, 409, { error: "That spot number already exists." });
      }
      throw error;
    }
  }
  const spotStatusMatch = url.pathname.match(/^\/api\/spots\/(\d+)\/status$/);
  if (request.method === "PATCH" && spotStatusMatch) {
    const input = await readJson(request);
    if (!["available", "maintenance"].includes(input.status)) {
      return sendJson(response, 400, { error: "Spot status must be available or maintenance." });
    }
    const spotId = Number(spotStatusMatch[1]);
    const result = db.prepare(`
      UPDATE parking_spots SET status = ?
      WHERE id = ? AND status != 'occupied'
    `).run(input.status, spotId);
    if (Number(result.changes) === 0) {
      const exists = db.prepare("SELECT id FROM parking_spots WHERE id = ?").get(spotId);
      return sendJson(response, exists ? 409 : 404, {
        error: exists ? "Occupied spots cannot be changed." : "Parking spot not found.",
      });
    }
    return sendJson(response, 200, { id: spotId, status: input.status });
  }
  return sendJson(response, 404, { error: "API endpoint not found." });
}

const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
};

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/")) {
      return await handleApi(request, response, url);
    }
    const requestedPath = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1));
    const filePath = path.resolve(PUBLIC_DIR, requestedPath);
    if (!filePath.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
      return sendJson(response, 403, { error: "Forbidden." });
    }
    let file;
    try {
      file = await fs.promises.readFile(filePath);
    } catch {
      return sendJson(response, 404, { error: "Page not found." });
    }
    response.writeHead(200, {
      "Content-Type": contentTypes[path.extname(filePath)] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
    });
    return response.end(file);
  } catch (error) {
    if (!response.headersSent) {
      return sendJson(response, error.status || 500, {
        error: error.status ? error.message : "Something went wrong. Check the server logs.",
      });
    }
    response.destroy(error);
    console.error(error);
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Parking system ready at http://localhost:${PORT}`);
  console.log(`SQLite database: ${DB_PATH}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
  });
}
