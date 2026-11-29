# Sensor Analytics (Render WebSocket)

This branch adds motion/orientation telemetry **without changing hosting**.
- Controller: https://photobooth-controller.onrender.com/
- Camera: https://photobooth-gmu1.onrender.com/camera/
- Server: https://photobooth-gmu1.onrender.com

## Demo
1. Create a session in Controller (Sequential, Simultaneous or Hybrid Test).
2. Copy the session ID to each phone, select CAM1–CAM8 as appropriate, and connect camera.
3. On each **real** phone tap **Enable Motion Sensors** and grant iOS Motion & Orientation access.
4. Sensor data is transmitted over the existing WebSocket as SENSOR_DATA at 10 Hz (server rate limits to ~11/s).
5. Controller shows active devices, counts, stable/moving status, WebSocket ping round-trip time and an acceleration-magnitude history.
6. Export CSV or JSON from the Controller to save the sensor logs on your computer.

## APIs
- WebSocket: SENSOR_DATA from joined camera, SENSOR_PING/SENSOR_PONG for RTT, SENSOR_AGGREGATION to controller once per second.
- GET /api/aggregation?sessionId=UUID
- GET /api/sensors?sessionId=UUID (latest 2000 samples)
- GET /api/sensors/export?sessionId=UUID&format=csv
- GET /api/sensors/export?sessionId=UUID&format=json

Logs are NDJSON at server/data/sensors.ndjson with one previous 8-MB rotation file.
Render filesystem is temporary: export before redeploy/restart. This is a **classroom/demo prototype**:
session IDs act as access tokens, HTTP endpoints are not authenticated, and it should
not be used for sensitive telemetry.

Hybrid capture fix: virtual JPEG images are copied from server/test-photo.jpg
after CAPTURE_STARTED; session finishes once both virtual and real images are saved.
Hybrid with 8 real cameras does not require a template.

Sensor limitations: motion and orientation availability varies by browser and OS;
iOS requires secure origin, user gesture and explicit permission. Movement status
is an illustrative heuristic based on gravity magnitude and rotation, not a
calibrated clinical/industrial sensor. RTT measured by WebSocket ping round-trip,
not capture synchronization latency.
