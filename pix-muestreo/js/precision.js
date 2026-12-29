// Precisión GPS: cálculo puro, sin pantalla ni sensores (se prueba con `node --test`).
(function (raiz) {
  const M_GRADO = 111320;
  const mediana = a => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const aMetros = (o, p) => ({ x: (p.lng - o.lng) * M_GRADO * Math.cos(o.lat * Math.PI / 180), y: (p.lat - o.lat) * M_GRADO });
  const aGrados = (o, m) => ({ lat: o.lat + m.y / M_GRADO, lng: o.lng + m.x / (M_GRADO * Math.cos(o.lat * Math.PI / 180)) });

  /**
   * Posición de un punto a partir de lecturas tomadas quieto.
   * accuracy = la peor entre la precisión que declara el receptor (mediana) y la dispersión.
   * La dispersión sola mide repetibilidad: 10 lecturas seguidas pueden coincidir en 3 cm y
   * estar todas corridas 4 m, porque el error del GPS cambia en minutos, no en segundos.
   */
  function estimar(lecturas) {
    const l = lecturas.filter(r => isFinite(r.lat) && isFinite(r.lng) && r.accuracy > 0);
    if (!l.length) return null;
    const o = { lat: mediana(l.map(r => r.lat)), lng: mediana(l.map(r => r.lng)) };
    const pts = l.map(r => ({ ...aMetros(o, r), r }));
    const d = pts.map(p => Math.hypot(p.x, p.y));
    const md = mediana(d), mad = mediana(d.map(v => Math.abs(v - md)));
    const limite = Math.max(0.5, md + 3 * 1.4826 * mad);
    let ok = pts.filter((p, i) => d[i] <= limite);
    if (ok.length < 3) ok = pts;
    let w = 0, x = 0, y = 0, wa = 0, alt = 0;
    for (const p of ok) {
      const k = 1 / (p.r.accuracy * p.r.accuracy); w += k; x += p.x * k; y += p.y * k;
      if (p.r.altitude != null && isFinite(p.r.altitude)) { wa += k; alt += p.r.altitude * k; }
    }
    x /= w; y /= w;
    const disp = Math.sqrt(ok.reduce((s, p) => s + (p.x - x) ** 2 + (p.y - y) ** 2, 0) / ok.length);
    const decl = mediana(ok.map(p => p.r.accuracy));
    const c2 = v => Math.round(v * 100) / 100;
    return { ...aGrados(o, { x, y }), altitude: wa ? alt / wa : null, accuracy: c2(Math.max(decl, disp)),
      reported: c2(decl), spread: c2(disp), samples: l.length, samplesUsed: ok.length, outliersRejected: l.length - ok.length };
  }

  /** Reúne lecturas quietas. agregar() devuelve 'moviendo' | 'midiendo' | 'listo'. */
  class Captura {
    constructor({ muestras = 15, objetivo = 5, minMs = 10000 } = {}) { Object.assign(this, { muestras, objetivo, minMs }); this.l = []; this.reinicios = 0; }
    _reiniciar() { if (this.l.length) this.reinicios++; this.l = []; return 'moviendo'; }
    agregar(r) {
      if (this.l.length && r.t <= this.l[this.l.length - 1].t) return 'midiendo';       // lectura repetida
      if (r.speed != null && r.speed > 0.7) return this._reiniciar();
      if (this.l.length >= 3) {      // sin velocidad del receptor: el corrimiento delata que camina
        const o = { lat: mediana(this.l.map(q => q.lat)), lng: mediana(this.l.map(q => q.lng)) }, m = aMetros(o, r);
        const lejos = Math.hypot(m.x, m.y) > Math.max(3, r.accuracy);
        this._lejos = lejos ? (this._lejos || 0) + 1 : 0;
        if (this._lejos >= 3) { this._lejos = 0; return this._reiniciar(); }              // uno solo es un salto, no un paso
      }
      this.l.push(r);
      const n = this.l.length, dur = r.t - this.l[0].t;
      if (n < this.muestras || dur < this.minMs) return 'midiendo';
      const acc = q => mediana(q.map(v => v.accuracy)), ult = acc(this.l.slice(-5));
      if (ult <= this.objetivo) return 'listo';
      // Por encima del objetivo se espera solo mientras siga mejorando.
      return n >= this.muestras + 10 && ult > 0.9 * acc(this.l.slice(-15, -10)) ? 'listo' : 'midiendo';
    }
    resultado() {
      // Si la señal mejoró durante la espera, las primeras lecturas (peores) no cuentan.
      const mejor = Math.min(...this.l.map(r => r.accuracy)), buenas = this.l.filter(r => r.accuracy <= mejor * 1.5);
      const u = buenas.length >= 5 ? buenas : this.l, e = estimar(u);
      return e && { ...e, durationMs: this.l[this.l.length - 1].t - this.l[0].t, reinicios: this.reinicios };
    }
  }

  /** Filtro para navegar: posición + velocidad, en metros. El anterior sumaba grados² con metros². */
  class FiltroNav {
    constructor() { this.o = null; }
    reiniciar() { this.o = null; }
    paso(p, acc, tMs, quieto) {
      if (this.o) {
        const m = aMetros(this.o, p), dt = (tMs - this.t) / 1000;
        if (dt > 15 || Math.hypot(m.x - this.e[0].p, m.y - this.e[1].p) > Math.max(30, 5 * acc)) this.o = null;
      }
      if (!this.o) {
        this.o = { lat: p.lat, lng: p.lng }; this.t = tMs;
        this.e = [0, 1].map(() => ({ p: 0, v: 0, a: acc * acc, b: 0, c: 1 }));
        return { lat: p.lat, lng: p.lng };
      }
      const dt = (tMs - this.t) / 1000;
      if (dt <= 0) return aGrados(this.o, { x: this.e[0].p, y: this.e[1].p });
      this.t = tMs;
      const m = aMetros(this.o, p), q = quieto ? 0.0025 : 0.5;
      const r = Math.min(8, Math.max(0.5, acc * 0.35)) ** 2;       // solo el ruido rápido: el corrimiento lento no se filtra
      this.e.forEach((s, i) => {
        if (quieto) s.v *= 0.3;
        s.p += s.v * dt;
        s.a += dt * (2 * s.b + dt * s.c) + q * dt ** 4 / 4; s.b += dt * s.c + q * dt ** 3 / 2; s.c += q * dt * dt;
        const S = s.a + r, k1 = s.a / S, k2 = s.b / S, z = (i ? m.y : m.x) - s.p;
        s.p += k1 * z; s.v += k2 * z;
        s.c -= k2 * s.b; s.b -= k1 * s.b; s.a -= k1 * s.a;
      });
      return aGrados(this.o, { x: this.e[0].p, y: this.e[1].p });
    }
  }

  /** Los promedios anteriores a la v3.20 guardaron la dispersión (≈0,03 m) como precisión: no sirve. */
  const confiable = s => (s && s.accuracy && (s.gpsDetail || !/^averaged/.test(s.gpsMethod || '')) ? s.accuracy : null);
  const texto = s => { const a = confiable(s); return a ? '±' + a.toFixed(a < 1 ? 2 : 1).replace('.', ',') + ' m' : 's/d'; };

  const api = { estimar, Captura, FiltroNav, confiable, texto };
  raiz.PixPrecision = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
