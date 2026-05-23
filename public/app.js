const state = {
  documentNumber: "",
  data: null,
};

const SIDPOL_DENUNCIAS_TARGET = "http://localhost:3000/api/sidpol/denuncias";
const SIDPOL_DENUNCIAS_URL = "/api/sidpol/denuncias";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload.error || "Error inesperado");
  }
  return payload;
}

async function postSidpolDenuncia(payload) {
  const response = await fetch(SIDPOL_DENUNCIAS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const text = await response.text();
  let sidpolData = {};
  if (text) {
    try {
      sidpolData = JSON.parse(text);
    } catch {
      sidpolData = { raw: text };
    }
  }
  if (!response.ok) {
    throw new Error(sidpolData.error || sidpolData.message || `SIDPOL rechazo la denuncia: HTTP ${response.status}`);
  }
  return sidpolData;
}

function setStatus(message, type = "ok") {
  const box = $("#status");
  box.textContent = message;
  box.className = `status ${type}`;
  window.clearTimeout(setStatus.timer);
  setStatus.timer = window.setTimeout(() => {
    box.className = "status";
  }, 4200);
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function statusClass(status) {
  if (status.includes("robado")) return "alert";
  if (status.includes("detectado")) return "warn";
  return "";
}

function setDefaultReportDate() {
  const input = $("#reportForm input[name='hecho_fecha_hora']");
  if (!input || input.value) return;
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  input.value = now.toISOString().slice(0, 16);
}

function sidpolCode(prefix) {
  const year = new Date().getFullYear();
  const suffix = String(Math.floor(Math.random() * 900000) + 100000);
  return `${prefix}-${year}-${suffix}`;
}

function normalizeSidpolDateTime(value) {
  const normalized = String(value || "").trim().replace("T", " ");
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(normalized)) {
    return `${normalized}:00`;
  }
  return normalized;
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

function buildSidpolPayload(formData) {
  const vehicle = state.data.vehicles.find((item) => String(item.id) === String(formData.vehicle_id));
  const owner = splitFullName(state.data.taxpayer.full_name);
  return {
    numero_denuncia: sidpolCode("DEN"),
    comisaria_registro: formData.comisaria_registro.trim(),
    propietario_dni: state.data.taxpayer.document_number,
    propietario_nombres: owner.nombres,
    propietario_apellidos: owner.apellidos,
    vehiculo_placa: vehicle.plate,
    vehiculo_marca: vehicle.brand,
    vehiculo_modelo: vehicle.model,
    vehiculo_color: vehicle.color,
    vehiculo_nro_motor: vehicle.engine_number || vehicle.vin,
    vehiculo_nro_chasis: vehicle.chassis_number || vehicle.vin,
    hecho_fecha_hora: normalizeSidpolDateTime(formData.hecho_fecha_hora),
    hecho_distrito: formData.hecho_distrito.trim(),
    hecho_direccion: formData.hecho_direccion.trim(),
    hecho_relato: formData.hecho_relato.trim(),
    efectivo_responsable: formData.efectivo_responsable.trim(),
  };
}

function render(data) {
  state.data = data;
  $("#app").classList.remove("hidden");
  $("#taxpayerName").textContent = data.taxpayer.full_name;
  $("#taxpayerEmail").textContent = data.taxpayer.email;
  $("#vehicleCount").textContent = `${data.vehicles.length} registrados`;

  $("#vehiclesList").innerHTML =
    data.vehicles
      .map(
        (vehicle) => `
        <article class="vehicle-card">
          <strong>${escapeHtml(vehicle.plate)}</strong>
          <div>${escapeHtml(vehicle.brand)} ${escapeHtml(vehicle.model)} · ${escapeHtml(vehicle.color)}</div>
          <div class="meta">Anio ${escapeHtml(vehicle.year)} · Motor ${escapeHtml(vehicle.engine_number || vehicle.vin)} · Chasis ${escapeHtml(vehicle.chassis_number || vehicle.vin)}</div>
          <span class="pill ${statusClass(vehicle.status)}">${escapeHtml(vehicle.status)}</span>
        </article>`
      )
      .join("") || `<p class="meta">Aun no hay vehiculos registrados.</p>`;

  const vehicleOptions = data.vehicles
    .map((vehicle) => `<option value="${vehicle.id}">${escapeHtml(vehicle.plate)} - ${escapeHtml(vehicle.brand)} ${escapeHtml(vehicle.model)}</option>`)
    .join("");
  $("#reportForm select[name='vehicle_id']").innerHTML = vehicleOptions;

  $("#reportsList").innerHTML =
    data.reports
      .map(
        (report) => `
        <article class="timeline-item">
          <strong>${escapeHtml(report.plate)} · Orden ${escapeHtml(report.capture_order_code)}</strong>
          <p>${escapeHtml(report.details)}</p>
          <div class="meta">Denuncia SIDPOL ${escapeHtml(report.sidpol_report_code)} · ${escapeHtml(report.location)} · ${escapeHtml(report.created_at)}</div>
        </article>`
      )
      .join("") || `<p class="meta">No hay denuncias registradas.</p>`;

  $("#alertsList").innerHTML =
    data.alerts
      .map(
        (alert) => `
        <article class="timeline-item">
          <strong>Alerta activa para ${escapeHtml(alert.plate)}</strong>
          <p>${escapeHtml(alert.message)}</p>
          <div class="meta">${escapeHtml(alert.camera_code)} · ${escapeHtml(alert.location)} · confianza ${Number(alert.confidence).toFixed(2)}</div>
        </article>`
      )
      .join("") || `<p class="meta">No hay alertas de recuperacion.</p>`;

  $("#forensicList").innerHTML =
    data.forensic
      .map(
        (job) => `
        <article class="timeline-item">
          <strong>${escapeHtml(job.plate)}</strong>
          <div>${escapeHtml(job.result)}</div>
          <div class="meta">${escapeHtml(job.created_at)}</div>
        </article>`
      )
      .join("") || `<p class="meta">Sin analisis ejecutados.</p>`;

  $("#detectionsList").innerHTML =
    data.detections
      .map(
        (detection) => `
        <div class="table-row">
          <strong>${escapeHtml(detection.plate)}</strong>
          <span>${escapeHtml(detection.brand)} ${escapeHtml(detection.model)} · ${escapeHtml(detection.color)}</span>
          <span class="pill ${detection.match_status === "coincidencia_sidpol" ? "alert" : ""}">${escapeHtml(detection.match_status)}</span>
          <span class="meta">${escapeHtml(detection.camera_code)}</span>
        </div>`
      )
      .join("") || `<p class="meta">Aun no hay detecciones consumidas.</p>`;

  const stolen = data.vehicles.find((vehicle) => vehicle.status.includes("robado") || vehicle.status.includes("detectado"));
  if (stolen) {
    const form = $("#detectionForm");
    form.plate.value = stolen.plate;
    form.brand.value = stolen.brand;
    form.model.value = stolen.model;
    form.color.value = stolen.color;
  }
  setDefaultReportDate();
}

async function refresh() {
  if (!state.documentNumber) return;
  const data = await api(`/api/dashboard?document=${encodeURIComponent(state.documentNumber)}`);
  render(data);
}

$("#loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  state.documentNumber = form.get("document_number").trim();
  try {
    const data = await api("/api/login", {
      method: "POST",
      body: JSON.stringify({ document_number: state.documentNumber }),
    });
    render(data);
    setStatus("Acceso validado por deuda tributaria municipal.");
  } catch (error) {
    alert(error.message);
  }
});

$("#vehicleForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.currentTarget).entries());
  data.document_number = state.documentNumber;
  try {
    render(
      await api("/api/vehicles", {
        method: "POST",
        body: JSON.stringify(data),
      })
    );
    event.currentTarget.reset();
    $("#vehicleForm input[name='year']").value = "2022";
    setStatus("Vehiculo registrado en SQLite.");
  } catch (error) {
    setStatus(error.message, "error");
  }
});

$("#reportForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.currentTarget).entries());
  data.document_number = state.documentNumber;
  try {
    const sidpolPayload = buildSidpolPayload(data);
    const sidpolResponse = await postSidpolDenuncia(sidpolPayload);
    render(
      await api("/api/reports/local", {
        method: "POST",
        body: JSON.stringify({
          document_number: state.documentNumber,
          vehicle_id: data.vehicle_id,
          sidpol_payload: sidpolPayload,
          sidpol_response: sidpolResponse,
        }),
      })
    );
    event.currentTarget.reset();
    $("#reportForm input[name='comisaria_registro']").value = "Comisaria San Borja";
    $("#reportForm input[name='hecho_distrito']").value = "La Molina";
    $("#reportForm input[name='efectivo_responsable']").value = "Alferez PNP Hurtado M.";
    setDefaultReportDate();
    setStatus("SIDPOL registro la denuncia y emitio orden de captura.");
  } catch (error) {
    setStatus(error.message, "error");
  }
});

$("#detectionForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.currentTarget).entries());
  try {
    const result = await api("/api/kafka/detections", {
      method: "POST",
      body: JSON.stringify(data),
    });
    await refresh();
    setStatus(result.match ? result.match.message : "Deteccion consumida sin coincidencia SIDPOL.");
  } catch (error) {
    setStatus(error.message, "error");
  }
});

$("#runForensic").addEventListener("click", async () => {
  const vehicle = state.data?.vehicles?.[0];
  if (!vehicle) {
    setStatus("Registra un vehiculo antes de ejecutar analisis.", "error");
    return;
  }
  render(
    await api("/api/forensic/run", {
      method: "POST",
      body: JSON.stringify({
        document_number: state.documentNumber,
        vehicle_id: vehicle.id,
      }),
    })
  );
  setStatus("Analisis forense paralelo registrado.");
});

$$("nav button").forEach((button) => {
  button.addEventListener("click", () => {
    $$("nav button").forEach((item) => item.classList.remove("active"));
    $$(".tab").forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    $(`#tab-${button.dataset.tab}`).classList.add("active");
  });
});

setDefaultReportDate();
