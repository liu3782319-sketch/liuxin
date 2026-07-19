# Cloud Phone Frontend Flow Logic

This project is a Vue 3 frontend for a ScrcpyOverWebRTC-style cloud phone console.
The current implementation includes a runnable frontend and a zero-dependency Node API skeleton.

## Current Assumptions

- Phones are connected through Tailscale, not through public Internet exposure.
- The browser, signaling server, TURN server, and phone-side agent can reach each other inside the same Tailnet.
- `server.mjs` provides the first backend skeleton for device listing and script/ADB execution.
- Without `VITE_API_BASE`, the frontend still falls back to browser-side mock output.
- With `VITE_API_BASE=http://127.0.0.1:8080/api`, the frontend talks to `server.mjs`.

## Product Flow

1. Deployment
   - Page: `src/views/Deploy.vue`
   - User enters a signaling address, usually a Tailscale IP or MagicDNS name.
   - Example: `100.x.y.z:8443` or `signal.tailnet-name.ts.net:8443`.
   - The page generates agent startup commands with:
     - device id
     - signaling URL
     - TURN URL
   - In mock mode, clicking "注册 Tailscale 设备" adds a local demo device to the Pinia store.

2. Device Discovery
   - Page: `src/views/DeviceList.vue`
   - Store: `src/stores/devices.js`
   - The list shows `onlineDevices`.
   - Search filters by device id and model.
   - Clicking "连接" calls `deviceStore.connect(id)` and navigates to `/client/:id`.
   - With `VITE_API_BASE`, the list is loaded from `GET /api/devices`.
   - `server.mjs` currently maps `adb devices -l` into this response and falls back to mock devices if `adb` is not available.

3. Device Connection
   - Page: `src/views/DeviceClient.vue`
   - Route: `/client/:id`
   - On mount, the page calls `deviceStore.connect(id)`.
   - The current mock status sequence is:
     - `idle`
     - `connecting`
     - `connected`
   - In real mode, this should map to the signaling/WebRTC session state.

4. Screen Control
   - Page: `src/views/DeviceClient.vue`
   - The phone screen is currently a mock visual surface.
   - Clicks create local touch feedback.
   - In real mode, pointer coordinates should be normalized against the video element and sent to the backend/agent as touch events.
   - Toolbar actions include screenshot, recording, fullscreen, and disconnect.

5. Runtime Settings
   - Store: `src/stores/settings.js`
   - Page: `src/views/DeviceClient.vue`
   - Settings currently include:
     - bitrate
     - fps
     - latency
     - resolution
     - dynamic bitrate switch
     - audio switch
   - In real mode, setting changes should be sent to the active session endpoint.

6. Monitoring
   - Page: `src/views/Dashboard.vue`
   - Uses ECharts with generated local data.
   - In real mode, replace `genData()` calls with backend time-series data.

7. Advanced Operations
   - Page: `src/views/Advanced.vue`
   - Supports mock entries for:
     - sensor injection
     - GPS injection
     - batch ADB command
     - APK upload queue
     - multi-line phone control scripts
   - Script execution is routed through `runDeviceScript()` in `src/services/control.js`.
   - The API implementation is in `server.mjs` at `POST /api/devices/scripts`.

## Backend Adapter Contract

The frontend already contains one adapter file:

- `src/services/control.js`

Set this environment variable when a backend exists:

```bash
VITE_API_BASE=http://100.x.y.z:8080/api
```

Implemented endpoints:

```http
GET /api/health
GET /api/devices
```

```http
POST /api/devices/:deviceId/adb
Content-Type: application/json

{
  "command": "adb shell input keyevent KEYCODE_HOME"
}
```

```http
POST /api/devices/scripts
Content-Type: application/json

{
  "deviceIds": ["phone_03", "phone_04"],
  "script": "adb shell input keyevent KEYCODE_HOME\nadb shell input tap 540 1200"
}
```

Response shape:

```json
{
  "ok": true,
  "output": "phone_03: ok\nphone_04: ok"
}
```

Adapter endpoints used by the frontend:

```http
GET /api/devices
POST /api/devices/:deviceId/adb
POST /api/devices/scripts
```

Recommended future endpoints:

```http
GET /api/devices
POST /api/devices/:deviceId/connect
POST /api/devices/:deviceId/disconnect
POST /api/devices/:deviceId/input/touch
POST /api/devices/:deviceId/input/key
POST /api/devices/:deviceId/session/settings
GET /api/devices/:deviceId/metrics
POST /api/devices/:deviceId/apk
```

## Tailscale Chain

The intended real chain is:

```text
Browser UI
  -> backend API/signaling on Tailscale IP or MagicDNS
  -> phone-side ScrcpyOverWebRTC agent over Tailscale
  -> Android device via local scrcpy/ADB bridge
```

Notes:

- Prefer MagicDNS or stable Tailscale IPs for command generation.
- Avoid assuming public IP connectivity.
- TURN may be unnecessary inside Tailnet for many cases, but keep it configurable for restrictive networks.
- The frontend should not run ADB directly; it should send commands to a trusted backend/agent.
- For direct ADB-over-Tailscale control, first run `adb connect <phone-tailscale-ip>:5555` on the machine running `server.mjs`.
- Android must allow wireless debugging or the phone-side agent must bridge commands locally.
- `server.mjs` intentionally executes only through `adb`; it does not attempt to SSH into phones or bypass Android permissions.

## Run Modes

Frontend-only mock:

```bash
npm run dev
```

Frontend plus local API during development:

```bash
npm run api
```

In another terminal:

```bash
set VITE_API_BASE=http://127.0.0.1:8080/api
npm run dev
```

Production-style local run:

```bash
npm run build
npm start
```

Then open:

```text
http://127.0.0.1:8080
```

## What Is Done (Previous)

- Repaired corrupted Chinese text and broken Vue syntax.
- Restored all routes:
  - device list
  - client control
  - dashboard
  - deployment
  - advanced operations
- Added Tailscale-first deployment copy.
- Added script-control UI and control adapter.
- Added `server.mjs` API skeleton for ADB device discovery and script execution.

## What Is Done (Current — 2026-07-09)

### Backend — `server.mjs`

**Already done (previous round):**
...session management, input handling, monitoring, APK distribution, health check enrichment...

**New in this round — Authentication:**
- Token-based API auth via `API_TOKEN` env var
- When set, all `/api/*` routes require `Authorization: Bearer <token>`
- When unset, auth is disabled (development mode)
- Health endpoint respects auth but is still accessible

**New — Persistent Device Registry:**
- Devices persisted to `data/devices.json` on every change
- Loaded automatically on server start
- `POST /api/devices/register` and `DELETE /api/devices/register` for programmatic registration
- Merges with mock devices when no persisted devices exist
- Survives server restarts

**New — WebSocket Signaling Server:**
- Attached to the same HTTP server at `ws://host:port/ws`
- Full signaling protocol for ScrcpyOverWebRTC:
  - `register` — Agent announces itself (auto-registers in device registry)
  - `request` — Browser requests a device stream
  - `candidate` — ICE candidate relay between agent and browser
  - `offer` / `answer` — SDP exchange relay
  - `metrics` — Agent sends telemetry data
- `GET /api/signaling` returns live agent/viewer counts
- `GET /api/health` reports signaling agent/viewer status

### Frontend — `src/services/signaling.js` (NEW)

- Full WebSocket signaling client with auto-reconnect (3s interval)
- WebRTC PeerConnection management (browser side)
  - `createViewerConnection()` — RTCPeerConnection with STUN
  - `handleOffer()` / `handleAnswer()` — SDP exchange
  - `handleCandidate()` — ICE candidate buffering + application
  - `onStreamReady` callback — attaches `MediaStream` to video element
- Auto-connects to `VITE_SIGNALING_URL` on module load

### Frontend — `src/views/DeviceClient.vue`

- Integrated WebSocket signaling + WebRTC:
  - Automatically connects signaling when device connects
  - Registers as viewer and requests stream
  - Displays real video when agent starts streaming
  - Disconnects signaling on device disconnect
- Signaling state tracking (connected/disconnected/connecting)
- Video element shows live stream or mock phone surface

### Frontend — `src/views/DeviceList.vue` — Multi-Device Grid Control

- New "网格控制" button toggles between card view and grid control mode
- Grid mode shows all online devices with mini phone screens
- Per-device actions: Home, Back, Multi-task, and full control link
- Batch actions: "全部回到桌面", "全部唤醒", "全部锁定"
- Command output displayed inline on each card (auto-clears after 3s)
- Searches and card size controls apply in both modes

### Config — `.env.example`

Added `SIGNALING_URL=ws://127.0.0.1:8080/ws` and `API_TOKEN=` docs.

## Phone-Side Agent (Node.js)

**File:** `agent.mjs` — runs on the host machine, controls a phone via ADB over Tailscale.

### Architecture

```text
Browser UI (Vue 3)
  ├── HTTP API ──→ server.mjs:8080 ──ADB──→ Android phone
  └── WS frames ─→ server.mjs:8080/ws ←→ agent.mjs ←adb→ Android phone
                     ↑ relay frames     ↑ capture+screencap
```

### Usage

```bash
# Run on the host machine (Windows/Linux/Mac)
node agent.mjs \
  --device phone_03 \
  --signaling ws://127.0.0.1:8080/ws \
  --fps 3 \
  --resolution 1080x2400
```

### How it works

1. **Connects** to the WebSocket signaling server
2. **Registers** as agent for `deviceId` (auto-creates in device registry)
3. **Captures screen** in a loop via `adb exec-out screencap -p`
4. **Sends frames** as binary WebSocket messages to the signaling server
5. **Signaling relays** frames to the browser watching this device
6. **Browser renders** frames in real-time via `<img>` blob URLs
7. **Input forwarding**: touch/key commands from browser → ADB shell

### CLI Options

| Option | Default | Description |
|---|---|---|
| `--device` | `phone_03` | Device ID (must match `adb devices` serial or Tailscale ADB name) |
| `--signaling` | `ws://127.0.0.1:8080/ws` | Signaling server WebSocket URL |
| `--fps` | `3` | Target capture framerate (1-10 recommended via screencap) |
| `--resolution` | `1080x2400` | Device resolution (for coordinate normalization) |
| `--token` | none | API token if server auth is enabled |
| `--adb` | `adb` | Path to ADB executable |

### Interactive Commands

Once running, type in the terminal:
- `stats` — show agent status (frames sent, uptime, connection state)
- `adb shell ...` — run an ADB command directly
- `quit` / `exit` — stop agent

### Prerequisites

- Device connected and authorized via ADB (`adb devices -l` shows `device`)
- For remote phones: `adb connect <phone-tailscale-ip>:5555` first
- Signaling server must be running

## Remaining Work

1. **Agent improvement**: Switch from `screencap -p` (3-5fps JPEG) to scrcpy H.264 stream for smoother video (30+ fps). This requires piping scrcpy's raw H.264 output through a WebRTC or MSE pipeline.
2. **Historical metrics** — Build time-series storage for `GET /api/devices/:id/metrics` queries with range filters.
3. **Auth UX** — Add login page / token input to the frontend.
4. **Multi-device agent** — Allow a single agent process to manage multiple phones (probably via `--device` multiple times or auto-discovery from `adb devices`).
