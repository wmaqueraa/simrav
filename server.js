const http = require("http");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const baseDir = __dirname;
const publicDir = path.join(baseDir, "public");
const dbPath = path.join(baseDir, "simrav.sqlite3");
const sidpolDenunciasUrl = process.env.SIDPOL_DENUNCIAS_URL || "http://localhost:3000/api/sidpol/denuncias";

function q(value) {
  if (value === null || value === undefined) return "NULL";
  return `'${String(value).replaceAll("'", "''")}'`;
}

function sidpolCode(prefix) {
  const year = new Date().getFullYear();
  const suffix = String(Math.floor(Math.random() * 900000) + 100000);
  return `${prefix}-${year}-${suffix}`;
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function run(sql) {
  execFileSync("sqlite3", [dbPath, sql], { encoding: "utf8" });
}

function query(sql) {
  const output = execFileSync("sqlite3", ["-json", dbPath, sql], { encoding: "utf8" });
  return output.trim() ? JSON.parse(output) : [];
}

function one(sql) {
  return query(sql)[0] || null;
}

function initDb() {
  run(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS taxpayers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      document_number TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL,
      taxes_current INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS vehicles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      taxpayer_id INTEGER NOT NULL,
      plate TEXT NOT NULL UNIQUE,
      brand TEXT NOT NULL,
      model TEXT NOT NULL,
      color TEXT NOT NULL,
      year INTEGER NOT NULL,
      vin TEXT NOT NULL,
      engine_number TEXT NOT NULL DEFAULT '',
      chassis_number TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'registrado',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (taxpayer_id) REFERENCES taxpayers(id)
    );
    CREATE TABLE IF NOT EXISTS theft_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_id INTEGER NOT NULL,
      taxpayer_id INTEGER NOT NULL,
      location TEXT NOT NULL,
      details TEXT NOT NULL,
      sidpol_report_code TEXT NOT NULL,
      capture_order_code TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'orden_captura',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (vehicle_id) REFERENCES vehicles(id),
      FOREIGN KEY (taxpayer_id) REFERENCES taxpayers(id)
    );
    CREATE TABLE IF NOT EXISTS detections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plate TEXT NOT NULL,
      brand TEXT NOT NULL,
      model TEXT NOT NULL,
      color TEXT NOT NULL,
      camera_code TEXT NOT NULL,
      location TEXT NOT NULL,
      confidence REAL NOT NULL,
      detected_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      match_status TEXT NOT NULL DEFAULT 'pendiente'
    );
    CREATE TABLE IF NOT EXISTS alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      taxpayer_id INTEGER NOT NULL,
      vehicle_id INTEGER NOT NULL,
      detection_id INTEGER NOT NULL,
      message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'activa',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (taxpayer_id) REFERENCES taxpayers(id),
      FOREIGN KEY (vehicle_id) REFERENCES vehicles(id),
      FOREIGN KEY (detection_id) REFERENCES detections(id)
    );
    CREATE TABLE IF NOT EXISTS forensic_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_id INTEGER NOT NULL,
      result TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (vehicle_id) REFERENCES vehicles(id)
    );
    CREATE TABLE IF NOT EXISTS sidpol_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL,
      reference_code TEXT NOT NULL,
      payload TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    INSERT OR IGNORE INTO taxpayers (document_number, full_name, email, taxes_current) VALUES
      ('10456789', 'Ana Torres Quispe', 'ana.torres@correo.pe', 1),
      ('20604578123', 'Empresa Transporte Andino SAC', 'operaciones@andino.pe', 1),
      ('40221133', 'Luis Ramos Paredes', 'luis.ramos@correo.pe', 0);
  `);
  migrateDb();
}

function migrateDb() {
  const columns = query("PRAGMA table_info(vehicles)").map((column) => column.name);
  if (!columns.includes("engine_number")) {
    run("ALTER TABLE vehicles ADD COLUMN engine_number TEXT NOT NULL DEFAULT ''");
  }
  if (!columns.includes("chassis_number")) {
    run("ALTER TABLE vehicles ADD COLUMN chassis_number TEXT NOT NULL DEFAULT ''");
  }
}

function getTaxpayer(documentNumber) {
  return one(`SELECT * FROM taxpayers WHERE document_number = ${q(documentNumber)}`);
}

function splitFullName(fullName) {
  const parts = String(fullName || "").trim().split(/\s+/);
  if (parts.length <= 1) return { nombres: parts[0] || "", apellidos: "" };
  if (parts.length === 2) return { nombres: parts[0], apellidos: parts[1] };
  return {
    nombres: parts.slice(0, Math.max(1, parts.length - 2)).join(" "),
    apellidos: parts.slice(-2).join(" "),
  };
}

function normalizeSidpolDateTime(value) {
  const normalized = String(value || "").trim().replace("T", " ");
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(normalized)) {
    return `${normalized}:00`;
  }
  return normalized;
}

function firstValue(...values) {
  return values.find((value) => value !== undefined && value !== null && String(value).trim() !== "");
}

async function postSidpolDenuncia(payload) {
  let response;
  try {
    response = await fetch(sidpolDenunciasUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    throw new HttpError(502, `No se pudo conectar con SIDPOL en ${sidpolDenunciasUrl}: ${error.message}`);
  }

  const text = await response.text();
  let data = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
  }

  if (!response.ok) {
    const detail = data.error || data.message || text || `HTTP ${response.status}`;
    throw new HttpError(502, `SIDPOL rechazo la denuncia: ${detail}`);
  }
  return data;
}

function processDetection(detectionId) {
  const detection = one(`SELECT * FROM detections WHERE id = ${Number(detectionId)}`);
  const report = one(`
    SELECT tr.*, v.plate, v.brand, v.model, v.color, v.id AS vehicle_id,
           v.taxpayer_id, tp.full_name
    FROM theft_reports tr
    JOIN vehicles v ON v.id = tr.vehicle_id
    JOIN taxpayers tp ON tp.id = tr.taxpayer_id
    WHERE tr.status = 'orden_captura'
      AND upper(v.plate) = upper(${q(detection.plate)})
      AND lower(v.brand) = lower(${q(detection.brand)})
      AND lower(v.model) = lower(${q(detection.model)})
      AND lower(v.color) = lower(${q(detection.color)})
    ORDER BY tr.created_at DESC
    LIMIT 1
  `);

  if (!report) {
    run(`UPDATE detections SET match_status = 'sin_coincidencia' WHERE id = ${Number(detectionId)}`);
    return null;
  }

  const message = `Vehiculo robado ${report.plate} detectado por ${detection.camera_code} en ${detection.location}. SIDPOL activa plan de recuperacion.`;
  const recoveryCode = sidpolCode("REC");
  run(`
    INSERT INTO alerts (taxpayer_id, vehicle_id, detection_id, message)
    VALUES (${Number(report.taxpayer_id)}, ${Number(report.vehicle_id)}, ${Number(detectionId)}, ${q(message)});
    UPDATE detections SET match_status = 'coincidencia_sidpol' WHERE id = ${Number(detectionId)};
    UPDATE vehicles SET status = 'detectado_en_recuperacion' WHERE id = ${Number(report.vehicle_id)};
    INSERT INTO sidpol_events (event_type, reference_code, payload)
    VALUES ('plan_recuperacion', ${q(recoveryCode)}, ${q(JSON.stringify({
      capture_order: report.capture_order_code,
      plate: report.plate,
      camera: detection.camera_code,
      location: detection.location,
    }))});
  `);
  return { message, sidpol_recovery_code: recoveryCode };
}

function dashboard(documentNumber) {
  const taxpayer = getTaxpayer(documentNumber);
  if (!taxpayer) return { taxpayer: null };
  return {
    taxpayer,
    vehicles: query(`SELECT * FROM vehicles WHERE taxpayer_id = ${Number(taxpayer.id)} ORDER BY created_at DESC`),
    reports: query(`
      SELECT tr.*, v.plate, v.brand, v.model, v.color
      FROM theft_reports tr
      JOIN vehicles v ON v.id = tr.vehicle_id
      WHERE tr.taxpayer_id = ${Number(taxpayer.id)}
      ORDER BY tr.created_at DESC
    `),
    alerts: query(`
      SELECT a.*, v.plate, d.camera_code, d.location, d.confidence
      FROM alerts a
      JOIN vehicles v ON v.id = a.vehicle_id
      JOIN detections d ON d.id = a.detection_id
      WHERE a.taxpayer_id = ${Number(taxpayer.id)}
      ORDER BY a.created_at DESC
    `),
    detections: query("SELECT * FROM detections ORDER BY detected_at DESC LIMIT 20"),
    forensic: query(`
      SELECT fj.*, v.plate
      FROM forensic_jobs fj
      JOIN vehicles v ON v.id = fj.vehicle_id
      WHERE v.taxpayer_id = ${Number(taxpayer.id)}
      ORDER BY fj.created_at DESC
      LIMIT 10
    `),
  };
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) req.destroy();
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (error) {
        reject(error);
      }
    });
  });
}

function serveStatic(req, res, pathname) {
  const filePath = path.join(publicDir, pathname === "/" ? "index.html" : pathname);
  if (!filePath.startsWith(publicDir) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    res.writeHead(404);
    res.end("No encontrado");
    return;
  }
  const ext = path.extname(filePath);
  const types = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
  };
  const data = fs.readFileSync(filePath);
  res.writeHead(200, { "Content-Type": types[ext] || "application/octet-stream" });
  res.end(data);
}

async function router(req, res) {
  const url = new URL(req.url, "http://localhost:8000");
  try {
    if (req.method === "GET" && url.pathname === "/api/health") {
      json(res, 200, { ok: true, database: path.basename(dbPath) });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/dashboard") {
      json(res, 200, dashboard(url.searchParams.get("document") || ""));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/login") {
      const body = await readBody(req);
      const taxpayer = getTaxpayer(String(body.document_number || "").trim());
      if (!taxpayer) return json(res, 404, { error: "Contribuyente no encontrado." });
      if (!taxpayer.taxes_current) return json(res, 403, { error: "Acceso denegado: impuestos municipales pendientes." });
      json(res, 200, dashboard(taxpayer.document_number));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/vehicles") {
      const body = await readBody(req);
      const taxpayer = getTaxpayer(String(body.document_number || "").trim());
      if (!taxpayer || !taxpayer.taxes_current) return json(res, 403, { error: "Contribuyente no validado." });
      run(`
        INSERT INTO vehicles (taxpayer_id, plate, brand, model, color, year, vin, engine_number, chassis_number)
        VALUES (${Number(taxpayer.id)}, ${q(String(body.plate).toUpperCase().trim())}, ${q(String(body.brand).trim())},
                ${q(String(body.model).trim())}, ${q(String(body.color).trim())}, ${Number(body.year)},
                ${q(String(body.vin).toUpperCase().trim())}, ${q(String(body.engine_number || "").toUpperCase().trim())},
                ${q(String(body.chassis_number || body.vin || "").toUpperCase().trim())});
      `);
      json(res, 201, dashboard(taxpayer.document_number));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/sidpol/denuncias") {
      const body = await readBody(req);
      const sidpolResponse = await postSidpolDenuncia(body);
      json(res, 200, sidpolResponse);
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/reports") {
      const body = await readBody(req);
      const taxpayer = getTaxpayer(String(body.document_number || "").trim());
      if (!taxpayer || !taxpayer.taxes_current) return json(res, 403, { error: "Contribuyente no validado." });
      const vehicle = one(`SELECT * FROM vehicles WHERE id = ${Number(body.vehicle_id)} AND taxpayer_id = ${Number(taxpayer.id)}`);
      if (!vehicle) return json(res, 404, { error: "Vehiculo no encontrado." });
      const reportCode = sidpolCode("DEN");
      const owner = splitFullName(taxpayer.full_name);
      const sidpolPayload = {
        numero_denuncia: reportCode,
        comisaria_registro: String(body.comisaria_registro || "").trim(),
        propietario_dni: taxpayer.document_number,
        propietario_nombres: owner.nombres,
        propietario_apellidos: owner.apellidos,
        vehiculo_placa: vehicle.plate,
        vehiculo_marca: vehicle.brand,
        vehiculo_modelo: vehicle.model,
        vehiculo_color: vehicle.color,
        vehiculo_nro_motor: vehicle.engine_number || vehicle.vin,
        vehiculo_nro_chasis: vehicle.chassis_number || vehicle.vin,
        hecho_fecha_hora: normalizeSidpolDateTime(body.hecho_fecha_hora),
        hecho_distrito: String(body.hecho_distrito || "").trim(),
        hecho_direccion: String(body.hecho_direccion || "").trim(),
        hecho_relato: String(body.hecho_relato || "").trim(),
        efectivo_responsable: String(body.efectivo_responsable || "").trim(),
      };
      const sidpolResponse = await postSidpolDenuncia(sidpolPayload);
      const storedReportCode =
        firstValue(
          sidpolResponse.numero_denuncia,
          sidpolResponse.denuncia?.numero_denuncia,
          sidpolResponse.data?.numero_denuncia,
          reportCode
        );
      const orderCode =
        firstValue(
        sidpolResponse.capture_order_code ||
        sidpolResponse.codigo_orden_captura ||
        sidpolResponse.orden_captura ||
          sidpolResponse.denuncia?.capture_order_code ||
          sidpolResponse.denuncia?.codigo_orden_captura ||
          sidpolResponse.denuncia?.orden_captura ||
          sidpolResponse.data?.capture_order_code ||
          sidpolResponse.data?.codigo_orden_captura ||
          sidpolResponse.data?.orden_captura,
          sidpolCode("OCV")
        );
      run(`
        INSERT INTO theft_reports (vehicle_id, taxpayer_id, location, details, sidpol_report_code, capture_order_code)
        VALUES (${Number(vehicle.id)}, ${Number(taxpayer.id)}, ${q(sidpolPayload.hecho_direccion)},
                ${q(sidpolPayload.hecho_relato)}, ${q(storedReportCode)}, ${q(orderCode)});
        UPDATE vehicles SET status = 'robado_orden_captura' WHERE id = ${Number(vehicle.id)};
        INSERT INTO sidpol_events (event_type, reference_code, payload)
        VALUES ('denuncia_express', ${q(storedReportCode)}, ${q(JSON.stringify({
          request: sidpolPayload,
          response: sidpolResponse,
          capture_order: orderCode,
        }))});
      `);
      json(res, 201, dashboard(taxpayer.document_number));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/reports/local") {
      const body = await readBody(req);
      const taxpayer = getTaxpayer(String(body.document_number || "").trim());
      if (!taxpayer || !taxpayer.taxes_current) return json(res, 403, { error: "Contribuyente no validado." });
      const vehicle = one(`SELECT * FROM vehicles WHERE id = ${Number(body.vehicle_id)} AND taxpayer_id = ${Number(taxpayer.id)}`);
      if (!vehicle) return json(res, 404, { error: "Vehiculo no encontrado." });

      const sidpolPayload = body.sidpol_payload || {};
      const sidpolResponse = body.sidpol_response || {};
      const storedReportCode = firstValue(
        sidpolResponse.numero_denuncia,
        sidpolResponse.denuncia?.numero_denuncia,
        sidpolResponse.data?.numero_denuncia,
        sidpolPayload.numero_denuncia,
        sidpolCode("DEN")
      );
      const orderCode = firstValue(
        sidpolResponse.capture_order_code,
        sidpolResponse.codigo_orden_captura,
        sidpolResponse.orden_captura,
        sidpolResponse.denuncia?.capture_order_code,
        sidpolResponse.denuncia?.codigo_orden_captura,
        sidpolResponse.denuncia?.orden_captura,
        sidpolResponse.data?.capture_order_code,
        sidpolResponse.data?.codigo_orden_captura,
        sidpolResponse.data?.orden_captura,
        sidpolCode("OCV")
      );

      run(`
        INSERT INTO theft_reports (vehicle_id, taxpayer_id, location, details, sidpol_report_code, capture_order_code)
        VALUES (${Number(vehicle.id)}, ${Number(taxpayer.id)}, ${q(sidpolPayload.hecho_direccion || "")},
                ${q(sidpolPayload.hecho_relato || "")}, ${q(storedReportCode)}, ${q(orderCode)});
        UPDATE vehicles SET status = 'robado_orden_captura' WHERE id = ${Number(vehicle.id)};
        INSERT INTO sidpol_events (event_type, reference_code, payload)
        VALUES ('denuncia_express', ${q(storedReportCode)}, ${q(JSON.stringify({
          request: sidpolPayload,
          response: sidpolResponse,
          capture_order: orderCode,
          source: "frontend_sidpol_direct",
        }))});
      `);
      json(res, 201, dashboard(taxpayer.document_number));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/kafka/detections") {
      const body = await readBody(req);
      run(`
        INSERT INTO detections (plate, brand, model, color, camera_code, location, confidence)
        VALUES (${q(String(body.plate).toUpperCase().trim())}, ${q(String(body.brand).trim())},
                ${q(String(body.model).trim())}, ${q(String(body.color).trim())},
                ${q(String(body.camera_code).trim())}, ${q(String(body.location).trim())},
                ${Number(body.confidence)});
      `);
      const inserted = one("SELECT last_insert_rowid() AS id");
      const fallback = one("SELECT id FROM detections ORDER BY id DESC LIMIT 1");
      const result = processDetection(inserted?.id || fallback.id);
      json(res, 200, { processed: true, match: result });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/forensic/run") {
      const body = await readBody(req);
      const taxpayer = getTaxpayer(String(body.document_number || "").trim());
      if (!taxpayer) return json(res, 403, { error: "Contribuyente no validado." });
      const vehicle = one(`SELECT * FROM vehicles WHERE id = ${Number(body.vehicle_id)} AND taxpayer_id = ${Number(taxpayer.id)}`);
      if (!vehicle) return json(res, 404, { error: "Vehiculo no encontrado." });
      const matches = one(`
        SELECT COUNT(*) AS total FROM detections
        WHERE upper(plate) = upper(${q(vehicle.plate)})
           OR (lower(brand) = lower(${q(vehicle.brand)}) AND lower(model) = lower(${q(vehicle.model)}))
      `);
      const result = `Analisis forense completado: ${matches.total} detecciones historicas compatibles con ${vehicle.plate}.`;
      run(`INSERT INTO forensic_jobs (vehicle_id, result) VALUES (${Number(vehicle.id)}, ${q(result)})`);
      json(res, 200, dashboard(taxpayer.document_number));
      return;
    }
    if (req.method === "GET") return serveStatic(req, res, url.pathname);
    json(res, 404, { error: "Ruta no encontrada." });
  } catch (error) {
    const message = error.message.includes("UNIQUE") ? "Dato duplicado o invalido." : error.message;
    json(res, error.status || 400, { error: message });
  }
}

initDb();
http.createServer(router).listen(8000, "localhost", () => {
  console.log("SIMRAV disponible en http://localhost:8000");
});
