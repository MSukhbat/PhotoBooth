const API = "https://photobooth-gmu1.onrender.com";
const WS_URL = "wss://photobooth-gmu1.onrender.com";
const $ = (id) => document.getElementById(id);
let stream = null;
let socket = null;
let joined = false;
let capturing = false;
let generation = 0;
let sessionId = "";
let cameraId = "";


let sensorEnabled = false;
let sensorTimer = null;
let sensorPingTimer = null;
let lastMotionAt = 0;
let latestAcceleration = null;
let latestRotation = null;
let latestOrientation = null;
let latestRttMs = null;
// Save the phone's intentional mounted orientation, not an absolute GPS coordinate.
// beta/gamma are relative tilt angles (degrees), so this detects tilt, not translation.
let orientationBaseline = null;
let cameraPositionChanged = null;
let tiltDeltaDeg = null;
let positionChangedStreak = 0;
let positionStableStreak = 0;
const POSITION_ALERT_DEG = 12;
const POSITION_RECOVER_DEG = 7;
function validAngle(x) { return typeof x === "number" && Number.isFinite(x); }
function calibratePosition() {
  const o = latestOrientation;
  if (!sensorEnabled || !validAngle(o?.beta) || !validAngle(o?.gamma))
    return ($("positionStatus").textContent = "Orientation data байхгүй байна. Утсаа босоогоор байрлуулаад дахин оролдоно уу.");
  orientationBaseline = { alpha: o.alpha, beta: o.beta, gamma: o.gamma };
  cameraPositionChanged = false;
  tiltDeltaDeg = 0;
  positionChangedStreak = 0;
  positionStableStreak = 0;
  renderPositionStatus();
}
function renderPositionStatus() {
  if (!orientationBaseline) {
    $("positionStatus").textContent = "Утсаа зориулалтын байрлалд тавиад Set Initial Position дар.";
  } else if (tiltDeltaDeg === null) {
    $("positionStatus").textContent = "Orientation unavailable";
  } else {
    $("positionStatus").textContent = cameraPositionChanged
      ? `⚠ CAMERA POSITION CHANGED — ${tiltDeltaDeg.toFixed(1)}° (baseline-ээс)`
      : `✓ POSITION OK — ${tiltDeltaDeg.toFixed(1)}° (baseline-ээс)`;
  }
  $("positionStatus").style.color = cameraPositionChanged ? "#ffbd79" : "#7ee5bb";
}
function evaluatePosition() {
  const o = latestOrientation;
  if (!orientationBaseline || !validAngle(o?.beta) || !validAngle(o?.gamma)) {
    tiltDeltaDeg = null;
    cameraPositionChanged = null;
    return;
  }
  // Angular difference in the mounted phone's tilt; alpha/compass drifts on iOS.
  const betaDiff = Math.abs(o.beta - orientationBaseline.beta);
  const gammaDiff = Math.abs(o.gamma - orientationBaseline.gamma);
  tiltDeltaDeg = Math.max(betaDiff, gammaDiff);
  if (tiltDeltaDeg >= POSITION_ALERT_DEG) {
    positionChangedStreak++;
    positionStableStreak = 0;
    if (positionChangedStreak >= 8) cameraPositionChanged = true;
  } else if (tiltDeltaDeg <= POSITION_RECOVER_DEG) {
    positionStableStreak++;
    positionChangedStreak = 0;
    if (positionStableStreak >= 8) cameraPositionChanged = false;
  } else {
    positionChangedStreak = 0;
    positionStableStreak = 0;
  }
}
$("calibratePosition").addEventListener("click", calibratePosition);
function motionEvent(event) {
  const acceleration = event.accelerationIncludingGravity || event.acceleration;
  if (acceleration) latestAcceleration = { x: acceleration.x, y: acceleration.y, z: acceleration.z };
  if (event.rotationRate) latestRotation = {
    alpha: event.rotationRate.alpha, beta: event.rotationRate.beta, gamma: event.rotationRate.gamma
  };
  lastMotionAt = Date.now();
}
function orientationEvent(event) {
  latestOrientation = {alpha:event.alpha, beta:event.beta, gamma:event.gamma};
  lastMotionAt = Date.now();
}
function stopSensors() {
  clearInterval(sensorTimer); clearInterval(sensorPingTimer);
  sensorTimer = null; sensorPingTimer = null; sensorEnabled = false;
  $("calibratePosition").disabled = true;
  orientationBaseline = null; cameraPositionChanged = null; tiltDeltaDeg = null;
  positionChangedStreak = 0; positionStableStreak = 0;
  renderPositionStatus();
  window.removeEventListener("devicemotion", motionEvent);
  window.removeEventListener("deviceorientation", orientationEvent);
  $("enableSensors").disabled = true;
  $("sensorStatus").textContent = "Sensor streaming stopped";
}
async function enableSensors() {
  if (!joined || sensorEnabled) return;
  $("enableSensors").disabled = true;
  try {
    // iOS: request both permissions synchronously from the button gesture.
    const requests = [];
    if (typeof DeviceMotionEvent !== "undefined" && typeof DeviceMotionEvent.requestPermission === "function")
      requests.push(DeviceMotionEvent.requestPermission());
    if (typeof DeviceOrientationEvent !== "undefined" && typeof DeviceOrientationEvent.requestPermission === "function")
      requests.push(DeviceOrientationEvent.requestPermission());
    const decisions = await Promise.all(requests);
    if (decisions.some(p => p !== "granted")) throw Error("Motion sensor permission denied");
    if (!joined) return;
    sensorEnabled = true;
    $("calibratePosition").disabled = false;
    renderPositionStatus();
    window.addEventListener("devicemotion", motionEvent);
    window.addEventListener("deviceorientation", orientationEvent);
    sensorTimer = setInterval(() => {
      if (!joined || socket?.readyState !== WebSocket.OPEN) return;
      if (Date.now() - lastMotionAt > 3000) {
        $("sensorStatus").textContent = "Waiting for motion/orientation sensor events...";
        return;
      }
      evaluatePosition();
      renderPositionStatus();
      send({
        type:"SENSOR_DATA", timestamp:Date.now(), acceleration:latestAcceleration,
        rotation:latestRotation, orientation:latestOrientation, rttMs:latestRttMs,
        baselineOrientation: orientationBaseline,
        tiltDeltaDeg, cameraPositionChanged
      });
      $("sensorStatus").textContent = "LIVE • Sending sensor data (10 Hz)" +
        (latestRttMs === null ? "" : " • RTT " + latestRttMs + " ms");
    }, 100);
    sensorPingTimer = setInterval(() => send({ type:"SENSOR_PING", sentAt:Date.now() }), 3000);
    send({ type:"SENSOR_PING", sentAt:Date.now() });
  } catch (error) {
    $("enableSensors").disabled = false;
    $("sensorStatus").textContent = "Sensor error: " + error.message;
  }
}
$("enableSensors").addEventListener("click", enableSensors);

const query = new URLSearchParams(location.search);
$("session").value = query.get("sessionId") || "";
if (/^CAM[1-8]$/.test(query.get("cameraId") || ""))
  $("camera").value = query.get("cameraId");

function status(message, kind = "") {
  $("status").textContent = message;
  $("indicator").textContent =
    kind === "ready" ? "READY" : kind === "error" ? "ERROR" : "WAITING";
  $("indicator").className = kind;
}
function send(message) {
  if (socket?.readyState === WebSocket.OPEN)
    socket.send(JSON.stringify(message));
}
function ready() {
  if (!joined || capturing || !stream?.active) return;
  send({ type: "CAMERA_READY" });
  status(`${cameraId} READY — Controller командыг хүлээж байна`, "ready");
}
function stop() {
  stopSensors();
  generation++;
  joined = false;
  capturing = false;
  if (socket) {
    const old = socket;
    socket = null;
    old.close();
  }
  if (stream) {
    stream.getTracks().forEach((track) => track.stop());
    stream = null;
  }
  $("video").srcObject = null;
  $("connect").disabled = false;
  $("disconnect").disabled = true;
  $("session").disabled = false;
  $("camera").disabled = false;
  $("lens").disabled = false;
  status("Disconnected");
}
async function capture(message, token) {
  if (capturing || !joined || !stream?.active) return;
  capturing = true;
  status(`Зураг авч байна: shot ${message.shotNumber}`);
  try {
    const video = $("video");
    if (!video.videoWidth || !video.videoHeight)
      throw Error("Camera preview not ready");
    const canvas = $("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d").drawImage(video, 0, 0);
    const blob = await new Promise((resolve, reject) =>
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(Error("JPEG conversion failed"))),
        "image/jpeg",
        0.9,
      ),
    );
    const form = new FormData();
    form.append("sessionId", sessionId);
    form.append("cameraId", cameraId);
    form.append("requestId", message.requestId);
    form.append("capturedAt", new Date().toISOString());
    form.append("photo", blob, `${cameraId}-${message.shotNumber}.jpg`);
    status("Зураг сервер рүү илгээж байна...");
    const response = await fetch(`${API}/upload`, {
      method: "POST",
      body: form,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok)
      throw Error(data.error || `Upload failed: HTTP ${response.status}`);
    if (token !== generation) return;
    $("details").textContent =
      `Shot ${message.shotNumber} uploaded successfully`;
    status("Зураг хадгалагдлаа");
  } catch (error) {
    if (token !== generation) return;
    send({
      type: "CAPTURE_ERROR",
      requestId: message.requestId,
      message: error.message,
    });
    status(error.message, "error");
  } finally {
    if (token === generation) {
      capturing = false;
      // Backend clears pending only after all uploads; delay READY until STATUS.
    }
  }
}
async function start() {
  const id = $("session").value.trim();
  if (!id) return status("Session ID оруулна уу", "error");
  if (!navigator.mediaDevices?.getUserMedia)
    return status("HTTPS болон camera permission шаардлагатай", "error");
  stop();
  const token = generation;
  sessionId = id;
  cameraId = $("camera").value;
  $("connect").disabled = true;
  $("disconnect").disabled = false;
  $("session").disabled = true;
  $("camera").disabled = true;
  $("lens").disabled = true;
  try {
    status("Camera permission хүсэж байна...");
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: $("lens").value },
        width: { ideal: 1280 },
        height: { ideal: 960 },
      },
    });
    if (token !== generation) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    $("video").srcObject = stream;
    await $("video").play();
    status("WebSocket холбож байна...");
    const ws = new WebSocket(WS_URL);
    socket = ws;
    ws.onopen = () =>
      send({ type: "JOIN", role: "camera", sessionId, cameraId });
    ws.onmessage = async (event) => {
      if (token !== generation) return;
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.type === "JOINED") {
        joined = true;
        $("enableSensors").disabled = false;
        ready();
      }
      if (msg.type === "SENSOR_PONG" && Number.isFinite(msg.sentAt))
        latestRttMs = Math.max(0, Date.now() - msg.sentAt);
      if (msg.type === "CAPTURE") await capture(msg, token);
      if (msg.type === "STATUS" && joined && !msg.busy && !capturing) {
        const me = msg.cameras?.find((c) => c.cameraId === cameraId);
        if (me && !me.ready) ready();
      }
      if (msg.type === "CAPTURE_COMPLETED" && joined && !capturing) ready();
      if (msg.type === "ERROR") {
        status(msg.message || "Server error", "error");
        if (!joined) stop();
      }
    };
    ws.onerror = () => status("WebSocket connection error", "error");
    ws.onclose = () => {
      if (token === generation) {
        joined = false;
        stopSensors();
        status("Connection closed — Reconnect дарна уу", "error");
        $("connect").disabled = false;
      }
    };
  } catch (error) {
    if (token === generation) {
      stop();
      status(error.message, "error");
    }
  }
}
$("connect").addEventListener("click", start);
$("disconnect").addEventListener("click", stop);
window.addEventListener("pagehide", stop);
