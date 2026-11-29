# Camera Position Monitoring

The phone's **DeviceOrientation** beta/gamma angles are measured on iPhone after **Enable Motion Sensors**.

1. Mount each phone upright and stable in its intended camera position.
2. Tap **Set Initial Position** on that phone; this calibrates its beta/gamma as the baseline.
3. The camera sends relative tilt differences with the regular 10 Hz SENSOR_DATA WebSocket messages.
4. If the tilt deviation reaches **12° for ~0.8 seconds**, the controller shows **CAMERA POSITION CHANGED**.
5. When the phone returns within **7° for ~0.8 seconds**, it returns to **POSITION OK**.
6. Recalibrate if you intentionally move/reposition the tripod.

This is a *tilt/orientation* monitor, **not** a 3D position tracker. It will not reliably detect moving the phone without rotating it, nor rotation solely around the vertical axis; GPS cannot accurately detect small tripod movements indoors. Alpha/compass is excluded from the comparison to reduce magnetic drift. Sensor availability and angle values vary by browser.

Reconnecting the camera clears calibration; recalibrate each time. Render remains the only backend, and exported sensor JSON/CSV now includes the baseline, relative tilt, and changed flag. No deployment occurs until this feature is merged and Render services build from main.
