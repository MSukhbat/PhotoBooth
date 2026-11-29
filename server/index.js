const express = require("express");

const cors = require("cors");

const http = require("http");

const WebSocket = require("ws");

const multer = require("multer");

const fs = require("fs");

const path = require("path");

const crypto = require("crypto");

const app = express();

const server = http.createServer(app);

const wss = new WebSocket.Server({ server });

app.use(cors());

app.use(express.json());

app.use("/camera", express.static(path.join(__dirname, "camera-web")));

const uploadsDir = path.join(__dirname, "uploads");

const dataDir = path.join(__dirname, "data");

const photosFile = path.join(dataDir, "photos.json");

fs.mkdirSync(uploadsDir, { recursive: true });

fs.mkdirSync(dataDir, { recursive: true });

let photos = [];

if (fs.existsSync(photosFile)) {
  photos = JSON.parse(fs.readFileSync(photosFile, "utf8"));
}

function savePhotos() {
  fs.writeFileSync(photosFile, JSON.stringify(photos, null, 2));
}
// Түр зуурын session-ууд (сервер restart хийхэд арилна)

const sessions = new Map();

const clients = new Map();

function send(ws, message) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

function broadcast(sessionId, message) {
  for (const [ws, client] of clients) {
    if (client.sessionId === sessionId) {
      send(ws, message);
    }
  }
}

function getCameras(sessionId) {
  const result = [];

  for (const [ws, client] of clients) {
    if (
      client.role === "camera" &&
      client.sessionId === sessionId &&
      ws.readyState === WebSocket.OPEN
    ) {
      result.push({ ws, ...client });
    }
  }

  return result;
}

function getSessionPhotos(sessionId) {
  return photos.filter((photo) => photo.sessionId === sessionId);
}

function getVirtualCameras(session) {
  if (session.mode !== "hybrid") return [];

  const result = [];

  for (let i = session.realCount + 1; i <= 8; i++) {
    result.push({
      cameraId: `CAM${i}`,
      ready: true,
      virtual: true,
    });
  }

  return result;
}

function sendStatus(sessionId) {
  const session = sessions.get(sessionId);

  if (!session) return;

  broadcast(sessionId, {
    type: "STATUS",

    mode: session.mode,

    completed: session.completed,

    busy: Boolean(session.pending),

    cameras: [
      ...getCameras(sessionId).map((camera) => ({
        cameraId: camera.cameraId,
        ready: camera.ready,
        virtual: false,
      })),
      ...getVirtualCameras(session),
    ],

    photoCount: getSessionPhotos(sessionId).length,
  });
}

function finishCapture(session, reason = null) {
  const job = session.pending;

  if (!job) return;

  clearTimeout(job.timer);

  const received = job.received.size;

  const expected = job.expected.size;

  session.pending = null;
  // Зөвхөн бүрэн амжилттай capture-г тоолно

  if (received === expected && !reason) {
    session.completed++;

    broadcast(session.id, {
      type: "CAPTURE_COMPLETED",

      requestId: job.requestId,

      shotNumber: job.shotNumber,

      received,

      expected,
    });
  } else {
    broadcast(session.id, {
      type: "CAPTURE_FAILED",

      requestId: job.requestId,

      shotNumber: job.shotNumber,

      received,

      expected,

      message: reason || "Incomplete capture",
    });
  }

  sendStatus(session.id);
}
function saveVirtualPhotos(session, job) {
  if (session.mode !== "hybrid") return;
  const template = path.join(__dirname, "test-photo.jpg");
  for (let i = session.realCount + 1; i <= 8; i++) {
    const cameraId = `CAM${i}`;
    const filename = crypto.randomUUID() + ".jpg";
    fs.copyFileSync(template, path.join(uploadsDir, filename));
    const photo = {
      photoId: crypto.randomUUID(),
      sessionId: session.id,
      cameraId,
      requestId: job.requestId,
      shotNumber: job.shotNumber,
      capturedAt: new Date().toISOString(),
      uploadedAt: new Date().toISOString(),
      url: `/uploads/${filename}`,
      virtual: true,
    };
    photos.push(photo);
    job.received.add(cameraId);
    broadcast(session.id, { type: "PHOTO_SAVED", photo });
  }
  savePhotos();
}

// Session үүсгэх

app.post("/sessions", (req, res) => {
  const mode = req.body.mode;
  if (!["sequential", "simultaneous", "hybrid"].includes(mode)) {
    return res.status(400).json({ error: "Invalid mode" });
  }
  const realCount =
    mode === "hybrid" ? req.body.realCount : mode === "sequential" ? 1 : 8;
  if (!Number.isInteger(realCount) || realCount < 1 || realCount > 8) {
    return res
      .status(400)
      .json({ error: "realCount must be an integer from 1 to 8" });
  }
  const id = crypto.randomUUID();
  sessions.set(id, { id, mode, realCount, completed: 0, pending: null });
  console.log("Session created:", id, mode, realCount);
  res.json({ sessionId: id, mode, realCount });
});

// Зургийн жагсаалт

app.get("/sessions/:id/photos", (req, res) => {
  res.json(getSessionPhotos(req.params.id));
});
// Upload тохиргоо

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),

  filename: (req, file, cb) => {
    cb(null, crypto.randomUUID() + ".jpg");
  },
});

const upload = multer({
  storage,

  limits: { fileSize: 20 * 1024 * 1024 },

  fileFilter: (req, file, cb) => {
    if (file.mimetype !== "image/jpeg") {
      return cb(new Error("Only JPEG allowed"));
    }

    cb(null, true);
  },
});

app.use("/uploads", express.static(uploadsDir));

app.post("/upload", upload.single("photo"), (req, res) => {
  const { sessionId, cameraId, requestId, capturedAt } = req.body;

  const session = sessions.get(sessionId);

  const job = session?.pending;

  const valid =
    req.file &&
    job &&
    job.requestId === requestId &&
    job.expected.has(cameraId) &&
    !job.received.has(cameraId);

  if (!valid) {
    if (req.file) fs.unlinkSync(req.file.path);

    return res.status(400).json({
      error: "Invalid or expired capture",
    });
  }

  const photo = {
    photoId: crypto.randomUUID(),

    sessionId,

    cameraId,

    requestId,

    shotNumber: job.shotNumber,

    capturedAt: capturedAt || null,

    uploadedAt: new Date().toISOString(),

    url: `/uploads/${req.file.filename}`,
  };

  photos.push(photo);

  savePhotos();

  job.received.add(cameraId);

  console.log("Photo saved:", cameraId, req.file.filename);

  broadcast(sessionId, {
    type: "PHOTO_SAVED",

    photo,
  });

  res.json({ success: true, photo });

  if (job.received.size === job.expected.size) {
    finishCapture(session);
  }
});

// Sensor telemetry is transmitted over the existing authenticated-by-session WebSocket.
// Render's filesystem is ephemeral; export sensor logs before redeploying/restarting.
const sensorLogFile = path.join(dataDir, "sensors.ndjson");
const sensorPreviousLogFile = path.join(dataDir, "sensors.previous.ndjson");
const MAX_SENSOR_LOG_BYTES = 8 * 1024 * 1024;
const recentSensors = new Map(); // sessionId -> latest 2000 samples
const sensorStats = new Map(); // sessionId -> Map(cameraId -> statistics)

function numberOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) < 100000
    ? value : null;
}
function sanitizeAxes(obj, keys) {
  const result = {};
  for (const key of keys) result[key] = numberOrNull(obj?.[key]);
  return result;
}
function sensorSummary(sessionId) {
  const stats = sensorStats.get(sessionId);
  const devices = stats ? Array.from(stats.entries()).map(([cameraId, state]) => ({
    cameraId,
    samples: state.samples,
    lastSeen: state.lastSeen,
    moving: state.moving,
    motionMagnitude: state.motionMagnitude,
    orientation: state.orientation,
    rttMs: state.rttMs,
    cameraPositionChanged: state.cameraPositionChanged,
    tiltDeltaDeg: state.tiltDeltaDeg,
    baselineOrientation: state.baselineOrientation,
  })) : [];
  const now = Date.now();
  const active = devices.filter(device => now - device.lastSeen < 5000);
  const rtts = active.map(device => device.rttMs).filter(Number.isFinite);
  return {
    type: "SENSOR_AGGREGATION", sessionId,
    totalSamples: devices.reduce((sum, d) => sum + d.samples, 0),
    activeDevices: active.length,
    movingDevices: active.filter(d => d.moving === true).length,
    stableDevices: active.filter(d => d.moving === false).length,
    positionChangedDevices: active.filter(d => d.cameraPositionChanged === true).length,
    averageRttMs: rtts.length ? Math.round(rtts.reduce((a,b)=>a+b,0)/rtts.length) : null,
    devices,
    updatedAt: new Date().toISOString(),
  };
}
function persistSensor(record) {
  try {
    const size = fs.existsSync(sensorLogFile) ? fs.statSync(sensorLogFile).size : 0;
    if (size > MAX_SENSOR_LOG_BYTES) {
      fs.rmSync(sensorPreviousLogFile, { force: true });
      fs.renameSync(sensorLogFile, sensorPreviousLogFile);
    }
    fs.appendFileSync(sensorLogFile, JSON.stringify(record) + "\n");
  } catch (error) {
    console.error("Sensor log write failed:", error.message);
  }
}
function storeSensor(sessionId, cameraId, payload) {
  const receivedAt = Date.now();
  const acceleration = sanitizeAxes(payload.acceleration, ["x","y","z"]);
  const rotation = sanitizeAxes(payload.rotation, ["alpha","beta","gamma"]);
  const orientation = sanitizeAxes(payload.orientation, ["alpha","beta","gamma"]);
  const magnitude = Object.values(acceleration).every(Number.isFinite)
    ? Math.hypot(acceleration.x, acceleration.y, acceleration.z) : null;
  const rotationMagnitude = Object.values(rotation).every(Number.isFinite)
    ? Math.hypot(rotation.alpha, rotation.beta, rotation.gamma) : null;
  const moving = magnitude === null && rotationMagnitude === null ? null
    : (magnitude !== null && Math.abs(magnitude - 9.81) > 1.5)
      || (rotationMagnitude !== null && rotationMagnitude > 20);
  const rttMs = numberOrNull(payload.rttMs);
  const baselineOrientation = payload.baselineOrientation
    ? sanitizeAxes(payload.baselineOrientation, ["alpha","beta","gamma"]) : null;
  const tiltDeltaDeg = numberOrNull(payload.tiltDeltaDeg);
  const cameraPositionChanged = typeof payload.cameraPositionChanged === "boolean"
    ? payload.cameraPositionChanged : null;
  const sample = {
    sessionId, cameraId, timestamp: receivedAt,
    deviceTimestamp: numberOrNull(payload.timestamp),
    acceleration, rotation, orientation,
    motionMagnitude: magnitude === null ? null : Number(magnitude.toFixed(2)),
    moving, rttMs: rttMs === null || rttMs < 0 ? null : Math.round(rttMs),
    baselineOrientation,
    tiltDeltaDeg: tiltDeltaDeg === null || tiltDeltaDeg < 0 ? null : Math.round(tiltDeltaDeg * 10) / 10,
    cameraPositionChanged,
  };
  let recent = recentSensors.get(sessionId);
  if (!recent) { recent = []; recentSensors.set(sessionId, recent); }
  recent.push(sample);
  if (recent.length > 2000) recent.shift();
  let stats = sensorStats.get(sessionId);
  if (!stats) { stats = new Map(); sensorStats.set(sessionId, stats); }
  const prev = stats.get(cameraId);
  stats.set(cameraId, {
    samples: (prev?.samples || 0) + 1, lastSeen: receivedAt, moving,
    motionMagnitude: sample.motionMagnitude, orientation, rttMs: sample.rttMs,
    baselineOrientation: sample.baselineOrientation,
    tiltDeltaDeg: sample.tiltDeltaDeg,
    cameraPositionChanged: sample.cameraPositionChanged,
  });
  persistSensor(sample);
}
function readSensorRecords(sessionId) {
  const results = [];
  for (const file of [sensorPreviousLogFile, sensorLogFile]) {
    if (!fs.existsSync(file)) continue;
    const lines = fs.readFileSync(file, "utf8").split("\n");
    for (const line of lines) {
      if (!line) continue;
      try {
        const record = JSON.parse(line);
        if (record.sessionId === sessionId) results.push(record);
      } catch { /* skip incomplete line */ }
    }
  }
  return results;
}
app.get("/api/aggregation", (req, res) => {
  const sessionId = String(req.query.sessionId || "");
  if (!sessionId) return res.status(400).json({error:"sessionId required"});
  res.json(sensorSummary(sessionId));
});
app.get("/api/sensors", (req, res) => {
  const sessionId = String(req.query.sessionId || "");
  if (!sessionId) return res.status(400).json({error:"sessionId required"});
  res.json(recentSensors.get(sessionId) || []);
});
app.get("/api/sensors/export", (req, res) => {
  const sessionId = String(req.query.sessionId || "");
  if (!sessionId || !/^[a-zA-Z0-9-]{1,100}$/.test(sessionId))
    return res.status(400).json({error:"Valid sessionId required"});
  const records = readSensorRecords(sessionId);
  const format = req.query.format === "csv" ? "csv" : "json";
  res.setHeader("Content-Disposition", 'attachment; filename="sensors-' + sessionId + '.' + format + '"');
  res.setHeader("Cache-Control", "no-store");
  if (format === "json") return res.json(records);
  const cols = ["sessionId","cameraId","timestamp","deviceTimestamp","motionMagnitude","moving","rttMs","tiltDeltaDeg","cameraPositionChanged",
    "baselineOrientation.beta","baselineOrientation.gamma",
    "acceleration.x","acceleration.y","acceleration.z","rotation.alpha","rotation.beta","rotation.gamma",
    "orientation.alpha","orientation.beta","orientation.gamma"];
  function cell(record, key) {
    const val = key.split(".").reduce((obj, part) => obj?.[part], record);
    const str = val === null || val === undefined ? "" : String(val);
    return '"' + str.replace(/"/g, '""') + '"';
  }
  res.type("text/csv; charset=utf-8");
  res.send([cols.join(","), ...records.map(record => cols.map(key => cell(record,key)).join(","))].join("\n"));
});
setInterval(() => {
  for (const sessionId of sensorStats.keys()) {
    if (sessions.has(sessionId)) broadcast(sessionId, sensorSummary(sessionId));
  }
}, 1000).unref();

// WebSocket

wss.on("connection", (ws) => {
  console.log("WebSocket connected");

  ws.on("message", (raw) => {
    let msg;

    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return send(ws, {
        type: "ERROR",

        message: "Invalid JSON",
      });
    }
    // Session-д нэгдэх

    if (msg.type === "JOIN") {
      const session = sessions.get(msg.sessionId);

      if (!session) {
        return send(ws, {
          type: "ERROR",

          message: "Session not found",
        });
      }

      if (!["camera", "controller"].includes(msg.role)) {
        return send(ws, {
          type: "ERROR",

          message: "Invalid role",
        });
      }

      if (msg.role === "camera") {
        if (
          session.mode === "hybrid" &&
          /^CAM[1-8]$/.test(msg.cameraId || "") &&
          Number(msg.cameraId.slice(3)) > session.realCount
        ) {
          return send(ws, {
            type: "ERROR",
            message: `Real cameras must be CAM1 to CAM${session.realCount}`,
          });
        }

        if (!/^CAM[1-8]$/.test(msg.cameraId || "")) {
          return send(ws, {
            type: "ERROR",

            message: "Camera ID must be CAM1 to CAM8",
          });
        }

        if (
          getCameras(msg.sessionId).some(
            (camera) => camera.cameraId === msg.cameraId,
          )
        ) {
          return send(ws, {
            type: "ERROR",

            message: "Camera ID already connected",
          });
        }
      }

      clients.set(ws, {
        role: msg.role,

        sessionId: msg.sessionId,

        cameraId: msg.role === "camera" ? msg.cameraId : null,

        ready: false,
      });

      send(ws, { type: "JOINED" });

      sendStatus(msg.sessionId);

      return;
    }

    const client = clients.get(ws);

    if (!client) return;

    const session = sessions.get(client.sessionId);

    if (!session) return;
    // Sensor packets from camera only (max 10Hz per camera, scoped to JOINed session).
    if (msg.type === "SENSOR_PING" && client.role === "camera") {
      if (Number.isFinite(msg.sentAt)) send(ws, { type: "SENSOR_PONG", sentAt: msg.sentAt });
      return;
    }
    if (msg.type === "SENSOR_DATA" && client.role === "camera") {
      if (raw.length > 8192) return;
      const now = Date.now();
      if (now - (client.lastSensorAt || 0) < 90) return;
      client.lastSensorAt = now;
      if (msg.acceleration && typeof msg.acceleration !== "object") return;
      storeSensor(client.sessionId, client.cameraId, msg);
      return;
    }
    // Утас бэлэн

    if (msg.type === "CAMERA_READY" && client.role === "camera") {
      client.ready = true;

      sendStatus(client.sessionId);

      return;
    }
    // Capture алдаа

    if (msg.type === "CAPTURE_ERROR" && client.role === "camera") {
      if (session.pending && session.pending.requestId === msg.requestId) {
        finishCapture(session, msg.message || "Camera error");
      }

      return;
    }
    // Зураг авах команд

    if (
      ["CAPTURE_ONE", "CAPTURE_ALL"].includes(msg.type) &&
      client.role === "controller"
    ) {
      if (session.pending) {
        return send(ws, {
          type: "ERROR",

          message: "Capture already in progress",
        });
      }

      const isSequential = session.mode === "sequential";

      if (
        (isSequential && msg.type !== "CAPTURE_ONE") ||
        (!isSequential && msg.type !== "CAPTURE_ALL")
      ) {
        return send(ws, {
          type: "ERROR",

          message: "Wrong command for session mode",
        });
      }

      const maxShots = isSequential ? 8 : 1;

      if (session.completed >= maxShots) {
        return send(ws, {
          type: "ERROR",

          message: "Session already completed",
        });
      }

      const connected = getCameras(session.id);
      const expectedCount = isSequential
        ? 1
        : session.mode === "hybrid"
          ? session.realCount
          : 8;
      const expectedIds = Array.from(
        { length: expectedCount },
        (_, i) => `CAM${i + 1}`,
      );
      if (
        connected.length !== expectedCount ||
        !expectedIds.every((id) =>
          connected.some((c) => c.cameraId === id && c.ready),
        )
      ) {
        return send(ws, {
          type: "ERROR",
          message: `Need CAM1 to CAM${expectedCount} ready`,
        });
      }
      if (
        session.mode === "hybrid" && session.realCount < 8 &&
        !fs.existsSync(path.join(__dirname, "test-photo.jpg"))
      ) {
        return send(ws, {
          type: "ERROR",
          message: "Missing server/test-photo.jpg",
        });
      }

      const requestId = crypto.randomUUID();

      const shotNumber = session.completed + 1;

      const job = {
        requestId,

        shotNumber,

        expected: new Set(
          session.mode === "hybrid"
            ? Array.from({ length: 8 }, (_, i) => `CAM${i + 1}`)
            : connected.map((c) => c.cameraId),
        ),

        received: new Set(),

        timer: null,
      };

      session.pending = job;

      job.timer = setTimeout(() => {
        if (session.pending === job) {
          finishCapture(session, "Capture timed out");
        }
      }, 30000);

      for (const camera of connected) {
        const cameraClient = clients.get(camera.ws);

        cameraClient.ready = false;

        send(camera.ws, {
          type: "CAPTURE",

          requestId,

          shotNumber,
        });
      }

      broadcast(session.id, {
        type: "CAPTURE_STARTED",

        requestId,

        shotNumber,

        expected: job.expected.size,
      });

      if (session.mode === "hybrid" && session.realCount < 8) {
        try {
          saveVirtualPhotos(session, job);
        } catch (error) {
          finishCapture(session, "Virtual photo generation failed: " + error.message);
          return;
        }
      }

      sendStatus(session.id);

      return;
    }
  });

  ws.on("close", () => {
    const client = clients.get(ws);

    clients.delete(ws);

    if (!client) return;

    const session = sessions.get(client.sessionId);

    if (
      client.role === "camera" &&
      session?.pending &&
      session.pending.expected.has(client.cameraId) &&
      !session.pending.received.has(client.cameraId)
    ) {
      finishCapture(session, "Camera disconnected");
    }

    sendStatus(client.sessionId);
  });
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Camera server running on port ${PORT}`);
});
