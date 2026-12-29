// GPS Navigation Module for PIX Muestreo
class GPSNavigator {
  constructor() {
    this.watchId = null;
    this.currentPosition = null;
    this.targetPoint = null;
    this.trackPositions = [];
    this.isTracking = false;
    this.onPositionUpdate = null;
    this.onDistanceUpdate = null;
    // v3.18.0: fires with a snapshot of trackPositions every TRACK_FLUSH_EVERY
    // points so the host (app.js) can persist to IndexedDB. Prevents losing a
    // multi-hour track if the app is killed before stopTracking().
    this.onTrackChunkReady = null;
    this.TRACK_FLUSH_EVERY = 500;
    this._trackPointsSinceFlush = 0;
    this.accuracy = null;

    // GPS warm-up detection
    this.warmupReadings = [];
    this.isWarmedUp = false;
    this.warmupThreshold = 2; // need 2 readings under 15m accuracy (fastest warm-up)
    this._warmupStartTime = null; // 2.3: timeout tracking
    this._warmupDegraded = false; // true if warm-up forced by timeout

    // Position stabilization detection
    this.recentPositions = []; // last 10 positions
    this.isStabilized = false;

    // Movement detection
    this.speed = 0;              // m/s estimated from position delta
    this.isMoving = false;
    this._lastPos = null;
    this._lastTime = 0;

    // Native GNSS bridge data (Level 2: real satellite metadata)
    // Populated from Android GNSSBridge via JavascriptInterface
    this.nativeGNSS = null;      // { satellites, dop, quality, available }
    this._gnssPollingId = null;

    // v3.20: lecturas directas del receptor (AndroidGNSS.getFixes). La ubicación del WebView
    // mezcla wifi, antenas y sensores; queda como respaldo si el receptor no responde.
    this.filtro = new PixPrecision.FiltroNav();
    this.filtroActivo = true;
    this._oyentes = new Set();
    this._seqNativo = 0;
    this._ultimoNativo = 0;
    this._fijosId = null;
  }

  _hayNativo() { return typeof window !== 'undefined' && window.AndroidGNSS && typeof window.AndroidGNSS.getFixes === 'function'; }

  _sondearFijos() {
    let l;
    try { l = JSON.parse(window.AndroidGNSS.getFixes(this._seqNativo) || '[]'); } catch (_) { return; }
    for (const f of l) {
      this._seqNativo = f.seq;
      if (f.ageMs > 5000) continue;                       // quedó de antes de apagar la pantalla
      this._ultimoNativo = Date.now();
      this._procesar({ coords: { latitude: f.lat, longitude: f.lng, accuracy: f.acc, altitude: f.alt ?? null,
        speed: f.speed ?? null, heading: f.bearing ?? null }, timestamp: f.t }, f.mock ? 'externo' : 'receptor');
    }
  }

  /** Posición recibida hace poco. Una vieja pondría la muestra donde el técnico estuvo antes. */
  posicionFresca(maxMs = 10000) {
    const p = this.currentPosition;
    return p && isFinite(p.lat) && isFinite(p.lng) && Date.now() - p.recibido <= maxMs ? p : null;
  }

  // Start watching position
  startWatch(callback) {
    if (!navigator.geolocation) {
      throw new Error('GPS no disponible en este dispositivo');
    }

    this.onPositionUpdate = callback;

    // Start native GNSS polling if Android bridge is available
    this._startNativeGNSSPolling();

    if (this._hayNativo() && !this._fijosId) this._fijosId = setInterval(() => this._sondearFijos(), 400);

    this.watchId = navigator.geolocation.watchPosition(
      pos => { if (Date.now() - this._ultimoNativo > 5000) this._procesar(pos, 'navegador'); },
      err => {
        // v3.18.2: log + callback only. DO NOT clearWatch + re-arm — that
        // approach (in v3.18.1) reset the OS GPS warm-up state on every
        // TIMEOUT and made cold-fix impossible with poor sky view. The
        // browser's watchPosition stays alive across TIMEOUT errors and
        // the OS keeps trying in background — we just need to surface the
        // intermediate "still searching" state, not nuke the watch.
        // PERMISSION_DENIED (code 1) is fatal — surface to UI.
        console.warn('[GPS] watchPosition error:', err.code, err.message);
        if (callback) callback(null, err);
        if (err.code === 1 && this.onPermissionError) {
          this.onPermissionError(err);
        }
      },
      {
        enableHighAccuracy: true,
        maximumAge: 0,        // sin lecturas guardadas: atrasaban la flecha
        // v3.18.2: bumped to 60s. Cold-fix on a phone without A-GPS / cell
        // triangulation routinely takes 30-60s. The original 10s was so
        // short it produced an immediate TIMEOUT on every cold start. With
        // 60s we let the OS finish acquiring a fix without bailing.
        timeout: 60000
      }
    );
  }

  _procesar(pos, fuente) {
    if (!isFinite(pos.coords.latitude) || !isFinite(pos.coords.longitude) || !(pos.coords.accuracy > 0)) return;
    for (const f of this._oyentes) f(pos, fuente);
    // Check GPS warm-up status
    this._checkWarmup(pos.coords.accuracy);

    // Estimate speed from position delta (more reliable than GPS speed on WebView)
    // La velocidad del receptor es Doppler (≈0,1 m/s); restar posiciones es mucho más ruidoso.
    if (pos.coords.speed != null && isFinite(pos.coords.speed)) {
      this.speed = this.speed * 0.4 + pos.coords.speed * 0.6;
      this.isMoving = this.speed > 0.5;
    } else {
      this._estimateSpeed(pos.coords.latitude, pos.coords.longitude, pos.timestamp);
    }

    const crudo = { lat: pos.coords.latitude, lng: pos.coords.longitude };
    const smoothed = this.filtroActivo ? this.filtro.paso(crudo, pos.coords.accuracy, pos.timestamp, !this.isMoving) : crudo;

    this.currentPosition = {
      lat: smoothed.lat,
      lng: smoothed.lng,
      accuracy: pos.coords.accuracy, // keep raw accuracy for display
      altitude: pos.coords.altitude,
      speed: this.speed,             // use our computed speed (more reliable)
      gpsSpeed: pos.coords.speed,    // keep raw GPS speed too
      heading: pos.coords.heading,
      timestamp: pos.timestamp,
      recibido: Date.now(),
      fuente,
      raw: { lat: pos.coords.latitude, lng: pos.coords.longitude }
    };
    this.accuracy = pos.coords.accuracy;

    // Check position stabilization
    this._checkStabilization();

    // Record track
    if (this.isTracking) {
      this.trackPositions.push({
        lat: smoothed.lat,
        lng: smoothed.lng,
        accuracy: pos.coords.accuracy,
        timestamp: pos.timestamp
      });
      // v3.18.0: incremental flush. Hand a snapshot to the host every
      // TRACK_FLUSH_EVERY points so a long jornada doesn't lose hours
      // of GPS log on a hard kill. We don't clear the in-memory array
      // (the map needs it for live rendering); the host upserts to
      // IndexedDB under a stable key keyed by the current fieldId.
      this._trackPointsSinceFlush++;
      if (this._trackPointsSinceFlush >= this.TRACK_FLUSH_EVERY) {
        this._trackPointsSinceFlush = 0;
        if (typeof this.onTrackChunkReady === 'function') {
          try { this.onTrackChunkReady(this.trackPositions.slice()); }
          catch (e) { console.warn('[GPS] track flush callback failed:', e.message); }
        }
      }
    }

    // Calculate distance to target
    if (this.targetPoint) {
      const dist = this.distanceTo(
        smoothed.lat, smoothed.lng,
        this.targetPoint.lat, this.targetPoint.lng
      );
      const bearing = this.bearingTo(
        smoothed.lat, smoothed.lng,
        this.targetPoint.lat, this.targetPoint.lng
      );
      if (this.onDistanceUpdate) {
        this.onDistanceUpdate(dist, bearing);
      }
    }

    if (this.onPositionUpdate) {
      this.onPositionUpdate(this.currentPosition);
    }
  }

  // Stop watching
  stopWatch() {
    if (this._fijosId) { clearInterval(this._fijosId); this._fijosId = null; }
    if (this.watchId !== null) {
      navigator.geolocation.clearWatch(this.watchId);
      this.watchId = null;
    }
    this._stopNativeGNSSPolling();
  }

  // Start tracking route
  startTracking() {
    this.isTracking = true;
    this.trackPositions = [];
    this._trackPointsSinceFlush = 0;
  }

  // Stop tracking
  stopTracking() {
    this.isTracking = false;
    return [...this.trackPositions];
  }

  // Set navigation target
  setTarget(lat, lng, name) {
    this.targetPoint = { lat, lng, name };
  }

  // Clear target
  clearTarget() {
    this.targetPoint = null;
  }

  // Haversine distance (meters) — null-safe
  distanceTo(lat1, lng1, lat2, lng2) {
    if (lat1 == null || lng1 == null || lat2 == null || lng2 == null) return NaN;
    if (!isFinite(lat1) || !isFinite(lng1) || !isFinite(lat2) || !isFinite(lng2)) return NaN;
    const R = 6371000;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLng = (lng2 - lng1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
      Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  // Bearing to target (degrees)
  bearingTo(lat1, lng1, lat2, lng2) {
    const dLng = (lng2 - lng1) * Math.PI / 180;
    const y = Math.sin(dLng) * Math.cos(lat2 * Math.PI / 180);
    const x = Math.cos(lat1 * Math.PI / 180) * Math.sin(lat2 * Math.PI / 180) -
      Math.sin(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.cos(dLng);
    return ((Math.atan2(y, x) * 180 / Math.PI) + 360) % 360;
  }

  // Format distance
  formatDistance(meters) {
    if (meters < 1) return '< 1 m';
    if (meters < 1000) return Math.round(meters) + ' m';
    return (meters / 1000).toFixed(1) + ' km';
  }

  // B1 FIX: Compass direction (Spanish: O=Oeste, SO=Suroeste, NO=Noroeste)
  compassDirection(bearing) {
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO']; // Spanish cardinals
    const idx = Math.round(((bearing % 360) + 360) % 360 / 45) % 8;
    return dirs[idx];
  }

  // Get current position once
  async getCurrentPosition() {
    return new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(
        pos => resolve({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy
        }),
        reject,
        { enableHighAccuracy: true, timeout: 10000 }
      );
    });
  }

  // ═══════════════════════════════════════════════════════════
  // MOVEMENT DETECTION - Speed estimation from position deltas
  // ═══════════════════════════════════════════════════════════

  _estimateSpeed(lat, lng, timestamp) {
    if (this._lastPos && this._lastTime) {
      const dt = (timestamp - this._lastTime) / 1000; // seconds
      if (dt > 0.5 && dt < 30) { // valid time delta
        const dist = this.distanceTo(this._lastPos.lat, this._lastPos.lng, lat, lng);
        const rawSpeed = dist / dt;

        // Low-pass filter on speed to avoid GPS jitter spikes
        // Standing-still GPS jitter produces 0.3-0.8 m/s phantom speed
        if (rawSpeed < 0.5) {
          this.speed = this.speed * 0.7; // decay slowly to zero (absorbs jitter)
        } else {
          this.speed = this.speed * 0.6 + rawSpeed * 0.4; // smooth response to real movement
        }

        this.isMoving = this.speed > 0.6; // walking threshold ~0.6 m/s ≈ 2 km/h (filters GPS noise)
      }
    }
    this._lastPos = { lat, lng };
    this._lastTime = timestamp;
  }

  // ═══════════════════════════════════════════════════════════
  // CAPTURA DEL PUNTO
  // ═══════════════════════════════════════════════════════════

  /**
   * Mide el punto con el técnico quieto y devuelve posición + precisión honesta.
   * Si se mueve, empieza de nuevo. Termina al llegar a `samples` lecturas con la precisión
   * pedida; si no la alcanza, espera solo mientras mejore y nunca más de `maxWaitMs`.
   */
  averagePosition(samples = 15, _intervalMs = 1000, onProgress = null, opts = {}) {
    return new Promise((resolve, reject) => {
      const cap = new PixPrecision.Captura({ muestras: samples, objetivo: opts.targetAccuracy || 5 });
      const tope = opts.maxAcceptableAccuracy || GPSNavigator.MAX_ACCEPTABLE_ACCURACY_M;
      let fuente = null, reloj = null;
      const fin = () => {
        clearTimeout(reloj); this._oyentes.delete(oir);
        const r = cap.l.length >= 3 ? cap.resultado() : null;
        if (r) resolve({ ...r, source: fuente, external: fuente === 'externo' });
        else reject(new Error(cap.reinicios ? 'Quédate quieto sobre el punto mientras se mide.' : 'GPS: precisión insuficiente'));
      };
      const oir = (pos, f) => {
        const c = pos.coords;
        if (c.accuracy > tope) return;
        if (fuente && f !== fuente) cap._reiniciar();                 // no mezclar receptores
        fuente = f;
        const e = cap.agregar({ lat: c.latitude, lng: c.longitude, accuracy: c.accuracy, altitude: c.altitude, speed: c.speed, t: pos.timestamp });
        if (onProgress) onProgress(cap.l.length, samples, c.accuracy, e);
        if (e === 'listo') fin();
      };
      this._oyentes.add(oir);
      reloj = setTimeout(fin, opts.maxWaitMs || GPSNavigator.AVG_MAX_WAIT_MS);
    });
  }

  // Precisión del GPS actual en texto legible
  getAccuracyLabel() {
    if (!this.accuracy) return 'Sin señal';
    if (this.accuracy <= 2) return `⭐ Excelente (${this.accuracy.toFixed(1)}m)`;
    if (this.accuracy <= 5) return `✅ Buena (${this.accuracy.toFixed(1)}m)`;
    if (this.accuracy <= 10) return `⚠️ Aceptable (${this.accuracy.toFixed(1)}m)`;
    if (this.accuracy <= 20) return `⚠️ Baja (${this.accuracy.toFixed(1)}m)`;
    return `❌ Mala (${this.accuracy.toFixed(0)}m) - espera mejor señal`;
  }

  // Indicador de calidad GPS (0-100)
  getGPSQuality() {
    if (!this.accuracy) return 0;
    if (this.accuracy <= 1) return 100;
    if (this.accuracy <= 3) return 90;
    if (this.accuracy <= 5) return 75;
    if (this.accuracy <= 10) return 50;
    if (this.accuracy <= 20) return 25;
    return 10;
  }

  // Speed in km/h
  getSpeedKmh() {
    return Math.round(this.speed * 3.6 * 10) / 10;
  }

  // ═══════════════════════════════════════════════════════════
  // GPS WARM-UP DETECTION - Detecta cuando el GPS se estabiliza
  // ═══════════════════════════════════════════════════════════

  _checkWarmup(accuracy) {
    this.warmupReadings.push(accuracy);
    if (!this._warmupStartTime) this._warmupStartTime = Date.now();

    // Mantener solo las últimas 10 lecturas
    if (this.warmupReadings.length > 10) {
      this.warmupReadings.shift();
    }

    // If ANY of the last 3 readings are < 15m → GPS warmed up (faster!)
    if (this.warmupReadings.length >= this.warmupThreshold) {
      const lastN = this.warmupReadings.slice(-this.warmupThreshold);
      if (lastN.every(a => a < 15)) {
        this.isWarmedUp = true;
        this._warmupDegraded = false;
        return;
      }
    }

    // 2.3 FIX: After 45s without achieving <15m, force warm-up with degraded flag
    // Prevents technician from being stuck indefinitely under tree cover/valleys
    if (!this.isWarmedUp && this._warmupStartTime) {
      const elapsed = (Date.now() - this._warmupStartTime) / 1000;
      if (elapsed > 45 && accuracy < 50) {
        this.isWarmedUp = true;
        this._warmupDegraded = true;
        console.warn(`[GPS] Warm-up forced after ${Math.round(elapsed)}s (accuracy ${accuracy.toFixed(1)}m)`);
      }
    }
  }

  // ═══════════════════════════════════════════════════════════
  // POSITION STABILIZATION - Detecta posición estable
  // ═══════════════════════════════════════════════════════════

  _checkStabilization() {
    if (!this.currentPosition) return;

    this.recentPositions.push({
      lat: this.currentPosition.lat,
      lng: this.currentPosition.lng,
      timestamp: this.currentPosition.timestamp
    });

    // Mantener solo las últimas 10 posiciones
    if (this.recentPositions.length > 10) {
      this.recentPositions.shift();
    }

    // Verificar si las últimas 5 están dentro de 3m (was 2m — too strict for real field)
    if (this.recentPositions.length >= 5) {
      const last5 = this.recentPositions.slice(-5);
      let maxSpread = 0;
      for (let i = 0; i < last5.length; i++) {
        for (let j = i + 1; j < last5.length; j++) {
          const d = this.distanceTo(last5[i].lat, last5[i].lng, last5[j].lat, last5[j].lng);
          if (d > maxSpread) maxSpread = d;
        }
      }
      this.isStabilized = maxSpread <= 3;
    }
  }

  // ═══════════════════════════════════════════════════════════
  // ACCURACY GATE - Control de calidad para recolección
  // ═══════════════════════════════════════════════════════════

  canCollect(requiredAccuracy = 5) {
    if (!this.isWarmedUp || this.accuracy === null) return false;
    if (this.accuracy <= requiredAccuracy) return true;
    // Allow degraded warmup (forced after 45s timeout) so technician isn't stuck
    return this._warmupDegraded && this.accuracy < 50;
  }

  getCollectionStatus(requiredAccuracy = 5) {
    if (!this.accuracy) return { ok: false, msg: 'Sin señal GPS', color: '#F44336' };
    if (!this.isWarmedUp) return { ok: false, msg: 'GPS calentando...', color: '#FF9800' };
    // 2.3: Allow collection with degraded accuracy warning (timeout forced warm-up)
    if (this._warmupDegraded && this.accuracy > requiredAccuracy) {
      return { ok: true, msg: `Precisión degradada (${this.accuracy.toFixed(1)}m) — cobertura limitada`, color: '#FF9800' };
    }
    if (this.accuracy > requiredAccuracy) return { ok: false, msg: `Precisión insuficiente (${this.accuracy.toFixed(1)}m > ${requiredAccuracy}m)`, color: '#FF9800' };
    return { ok: true, msg: `Listo (${this.accuracy.toFixed(1)}m)`, color: '#4CAF50' };
  }

  // ═══════════════════════════════════════════════════════════
  // HDOP — Real (native) or estimated (fallback)
  // ═══════════════════════════════════════════════════════════

  /**
   * Returns real HDOP from native GNSS bridge if available,
   * otherwise estimates from accuracy (accuracy ≈ HDOP × 5m base error).
   */
  getEstimatedHDOP() {
    // Real HDOP from native bridge (parsed from NMEA GSA)
    if (this.nativeGNSS?.dop?.hdop && this.nativeGNSS.dop.hdop < 50) {
      return this.nativeGNSS.dop.hdop;
    }
    // Fallback: estimate from reported accuracy
    if (!this.accuracy) return null;
    return Math.round(this.accuracy / 5 * 10) / 10;
  }

  /**
   * Returns true if real HDOP is available (not estimated).
   */
  hasRealHDOP() {
    return !!(this.nativeGNSS?.dop?.hdop && this.nativeGNSS.dop.hdop < 50);
  }

  // ═══════════════════════════════════════════════════════════
  // NATIVE GNSS BRIDGE — Polls Android GNSSBridge for satellite data
  // Level 2: Real satellite count, HDOP/PDOP, SNR, L1/L5, constellations
  // ═══════════════════════════════════════════════════════════

  /**
   * Checks if native GNSS bridge is available (running inside PIX Muestreo APK).
   */
  hasNativeGNSS() {
    return typeof window.AndroidGNSS !== 'undefined';
  }

  /**
   * Start polling native GNSS data every 2 seconds.
   * Called automatically from startWatch() if AndroidGNSS bridge exists.
   */
  _startNativeGNSSPolling() {
    if (!this.hasNativeGNSS()) {
      console.log('[GPS] Native GNSS bridge not available (browser/non-APK)');
      return;
    }

    console.log('[GPS] Native GNSS bridge detected — starting satellite polling');

    // Initial poll
    this._pollNativeGNSS();

    // Poll every 2 seconds (GNSS status updates ~1/sec from Android).
    // Battery-aware: skip the JNI round-trip while the document is hidden
    // (screen off / app backgrounded). watchPosition itself keeps running so
    // that ongoing sampling navigation is not interrupted.
    this._gnssPollingId = setInterval(() => {
      if (document.hidden) return;
      this._pollNativeGNSS();
    }, 2000);

    // Fire an immediate poll when the user returns to the app so the UI
    // reflects the latest satellite state without a 2-second delay.
    if (!this._gnssVisibilityBound) {
      this._gnssVisibilityHandler = () => {
        if (!document.hidden && this._gnssPollingId) this._pollNativeGNSS();
      };
      document.addEventListener('visibilitychange', this._gnssVisibilityHandler);
      this._gnssVisibilityBound = true;
    }
  }

  /**
   * Stop native GNSS polling.
   */
  _stopNativeGNSSPolling() {
    if (this._gnssPollingId) {
      clearInterval(this._gnssPollingId);
      this._gnssPollingId = null;
    }
    if (this._gnssVisibilityBound) {
      document.removeEventListener('visibilitychange', this._gnssVisibilityHandler);
      this._gnssVisibilityBound = false;
    }
  }

  /**
   * Single poll of native GNSS data.
   * Updates this.nativeGNSS with satellite info and DOP values.
   */
  _pollNativeGNSS() {
    try {
      if (!window.AndroidGNSS || !window.AndroidGNSS.isAvailable()) return;

      const satRaw = window.AndroidGNSS.getSatelliteInfo();
      const dopRaw = window.AndroidGNSS.getDOPValues();

      const satellites = satRaw ? JSON.parse(satRaw) : {};
      const dop = dopRaw ? JSON.parse(dopRaw) : {};

      this.nativeGNSS = {
        satellites,
        dop,
        available: true,
        timestamp: Date.now()
      };
    } catch (e) {
      // Bridge call failed — don't crash, just log once
      if (!this._gnssErrorLogged) {
        console.warn('[GPS] Native GNSS poll error:', e.message);
        this._gnssErrorLogged = true;
      }
    }
  }

  /**
   * Get formatted satellite summary for display.
   * Returns object with display-ready strings.
   */
  getGNSSDisplayInfo() {
    if (!this.nativeGNSS?.available) {
      return {
        available: false,
        satText: '',
        dopText: '',
        constellationText: '',
        qualityText: '',
        dualFreqText: ''
      };
    }

    const s = this.nativeGNSS.satellites;
    const d = this.nativeGNSS.dop;

    // Satellite count: "12/20 sats"
    const satText = `${s.usedSatellites || 0}/${s.totalSatellites || 0} sats`;

    // DOP: "HDOP 1.2"
    const hdopVal = d.hdop && d.hdop < 50 ? d.hdop : null;
    const dopText = hdopVal ? `HDOP ${hdopVal}` : '';

    // Constellations: "G8 R2 E4" (compact)
    const parts = [];
    if (s.gps > 0) parts.push(`G${s.gps}`);
    if (s.glonass > 0) parts.push(`R${s.glonass}`);
    if (s.galileo > 0) parts.push(`E${s.galileo}`);
    if (s.beidou > 0) parts.push(`C${s.beidou}`);
    if (s.sbas > 0) parts.push(`S${s.sbas}`);
    const constellationText = parts.join(' ');

    // Signal quality: "C/N0 avg 32.5 dB"
    const qualityText = s.avgCn0 > 0 ? `C/N0 ${s.avgCn0}dB` : '';

    // Dual frequency
    const dualFreqText = s.hasDualFreq ? `L1+L5 (${s.l5Count})` : (s.l1Count > 0 ? 'L1' : '');

    return {
      available: true,
      satText,
      dopText,
      constellationText,
      qualityText,
      dualFreqText,
      usedSats: s.usedSatellites || 0,
      totalSats: s.totalSatellites || 0,
      hdop: hdopVal,
      fixType: d.fixType || 0,
      fixLabel: d.fixLabel || '',
      hasDualFreq: !!s.hasDualFreq,
      avgCn0: s.avgCn0 || 0,
      bestCn0: s.bestCn0 || 0
    };
  }
}

// Umbrales compartidos entre averagePosition() y el guardado de muestra en
// app.js (fallback a lectura simple). Un solo lugar para cambiarlos.
GPSNavigator.MAX_ACCEPTABLE_ACCURACY_M = 20; // m
GPSNavigator.AVG_MAX_WAIT_MS = 45000;        // presupuesto total de la medición

const gpsNav = new GPSNavigator();
