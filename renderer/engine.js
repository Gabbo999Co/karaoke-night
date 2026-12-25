// Motore karaoke: lettura del formato UltraStar, rilevamento della nota, punteggio
'use strict';

const Engine = (() => {
  const num = (s, d) => { const v = parseFloat(String(s ?? '').replace(',', '.')); return isFinite(v) ? v : d; };

  // Legge un .txt UltraStar. Restituisce una o due tracce (duetti).
  function parse(text) {
    const h = {};
    const tracks = [{ lines: [] }, { lines: [] }];
    let cur = [new Line(), new Line()];
    let who = [0];          // a quali tracce vanno le note correnti
    let relOff = [0, 0];
    let duet = false;
    function Line() { return { notes: [] }; }
    const isRel = () => /^y/i.test(h.RELATIVE || '');
    for (const raw0 of text.split(/\r?\n/)) {
      const raw = raw0.replace(/^﻿/, '');
      if (raw.startsWith('#')) {
        const i = raw.indexOf(':');
        if (i > 1) h[raw.slice(1, i).trim().toUpperCase()] = raw.slice(i + 1).trim();
        continue;
      }
      const t = raw.trim();
      if (!t) continue;
      const c = t[0];
      if (c === 'E') break;
      if (c === 'P') {
        const n = parseInt(t.slice(1).trim()) || 1;
        duet = true;
        who = n === 1 ? [0] : n === 2 ? [1] : [0, 1];
        continue;
      }
      if (c === '-') {
        const a = t.slice(1).trim().split(/\s+/).map(Number);
        for (const k of who) {
          if (cur[k].notes.length) { tracks[k].lines.push(cur[k]); cur[k] = new Line(); }
          if (isRel()) relOff[k] += (a.length > 1 && isFinite(a[1])) ? a[1] : (a[0] || 0);
        }
        continue;
      }
      const m = raw.match(/^\s*([:*FRG])\s+(-?\d+)\s+(\d+)\s+(-?\d+) ?(.*)$/);
      if (!m) continue;
      for (const k of who) {
        cur[k].notes.push({ type: m[1], b0: +m[2] + relOff[k], len: +m[3], pitch: +m[4], text: m[5] });
      }
    }
    for (const k of [0, 1]) if (cur[k].notes.length) tracks[k].lines.push(cur[k]);

    const bpm = num(h.BPM, 0);
    if (!bpm) throw new Error('Nel file manca il BPM.');
    const gap = num(h.GAP, 0), bm = 60000 / (bpm * 4);
    const used = tracks.filter(tr => tr.lines.length);
    if (!used.length) throw new Error('Nel file non ci sono note.');
    used.forEach((tr, ti) => {
      tr.index = ti;
      tr.notes = [];
      for (const L of tr.lines) {
        L.notes.sort((a, b) => a.b0 - b.b0);
        for (const n of L.notes) {
          n.b1 = n.b0 + n.len; n.t0 = gap + n.b0 * bm; n.t1 = gap + n.b1 * bm;
          n.w = (n.type === '*' || n.type === 'G') ? 2 : n.type === 'F' ? 0 : 1;
          n.display = n.text.replace(/~/g, '');
          tr.notes.push(n);
        }
        L.b0 = L.notes[0].b0; L.b1 = L.notes[L.notes.length - 1].b1;
        L.t0 = gap + L.b0 * bm; L.t1 = gap + L.b1 * bm;
        let lo = Infinity, hi = -Infinity;
        for (const n of L.notes) { lo = Math.min(lo, n.pitch); hi = Math.max(hi, n.pitch); }
        L.lo = lo; L.hi = hi;
      }
      tr.total = tr.notes.reduce((s, n) => s + n.w * n.len, 0);
      tr.lo = Math.min(...tr.lines.map(L => L.lo)); tr.hi = Math.max(...tr.lines.map(L => L.hi));
    });
    return {
      h, tracks: used, duet: duet && used.length > 1, gap, bm, bpm,
      title: h.TITLE || 'Senza titolo', artist: h.ARTIST || '',
      videoGap: num(h.VIDEOGAP, 0), start: num(h.START, 0),
      end: h.END ? num(h.END, 0) / 1000 : null,
      p1: h.P1 || h.DUETSINGERP1 || 'Parte 1', p2: h.P2 || h.DUETSINGERP2 || 'Parte 2'
    };
  }

  // Rilevamento dell'altezza (autocorrelazione). Restituisce i semitoni rispetto al Do centrale, o null.
  function detect(buf, sr) {
    let r = 0;
    for (let i = 0; i < buf.length; i++) r += buf[i] * buf[i];
    r = Math.sqrt(r / buf.length);
    if (r < 0.01) return { p: null, r };
    const N = buf.length, th = 0.2;
    let a = 0, b = N - 1;
    for (let i = 0; i < N / 2; i++) if (Math.abs(buf[i]) < th) { a = i; break; }
    for (let i = 1; i < N / 2; i++) if (Math.abs(buf[N - i]) < th) { b = N - i; break; }
    const x = buf.subarray(a, b), n = x.length;
    const minLag = Math.floor(sr / 1100), maxLag = Math.min(n - 2, Math.floor(sr / 65));
    if (maxLag <= minLag) return { p: null, r };
    const c = new Float32Array(maxLag + 2);
    for (let lag = 0; lag <= maxLag + 1; lag++) { let s = 0; for (let i = 0; i < n - lag; i++) s += x[i] * x[i + lag]; c[lag] = s; }
    let d = 0; while (d < maxLag && c[d] > c[d + 1]) d++;
    let best = -1, bv = -Infinity;
    for (let i = Math.max(d, minLag); i <= maxLag; i++) if (c[i] > bv) { bv = c[i]; best = i; }
    if (best <= 0 || bv < c[0] * 0.3) return { p: null, r };
    const x1 = c[best - 1], x2 = c[best], x3 = c[best + 1], A = (x1 + x3 - 2 * x2) / 2, B = (x3 - x1) / 2;
    let T = A ? best - B / (2 * A) : best;
    if (!isFinite(T) || Math.abs(T - best) > 1) T = best;      // interpolazione impazzita: tengo il valore intero
    const p = 69 + 12 * Math.log2(sr / T / 440) - 60;
    return { p: isFinite(p) ? p : null, r };
  }

  // Filtro anti-sbalzi "dei vicini": una lettura viene scartata solo se non va d'accordo né con quella
  // prima né con quella dopo (entro 2 semitoni, ottave comprese). Toglie i puntini isolati ma segue
  // anche i vocalizzi più veloci, con un ritardo di una sola lettura (circa 17 ms).
  class Stabilizer {
    constructor() { this.a = null; this.b = null; }
    push(c) {
      if (c != null && !isFinite(c)) c = null;
      const near = (x, y) => x != null && y != null && Math.abs((((x - y) % 12) + 18) % 12 - 6) <= 2;
      const a = this.a, b = this.b;
      this.a = b; this.b = c;
      if (b == null) return null;
      return near(b, a) || near(b, c) ? b : null;
    }
    reset() { this.a = this.b = null; }
  }
  const fold = (p, ref) => { let d = p - ref; d -= 12 * Math.round(d / 12); return d; };
  const NAMES = ['Do', 'Do♯', 'Re', 'Re♯', 'Mi', 'Fa', 'Fa♯', 'Sol', 'Sol♯', 'La', 'La♯', 'Si'];
  const noteName = p => NAMES[((Math.round(p) % 12) + 12) % 12];

  // Punteggio di un giocatore su una traccia
  class Scorer {
    constructor(track, tolerance) {
      this.track = track; this.tol = tolerance;
      this.hit = new Map(); this.tot = new Map();
      this.trail = []; this.streak = 0; this.lastHit = 0;
    }
    reset(fromMs = 0) {
      for (const n of this.track.notes) if (n.t0 >= fromMs) { this.hit.delete(n); this.tot.delete(n); }
      this.trail = this.trail.filter(t => t.t < fromMs);
    }
    noteAt(t) {
      for (const L of this.track.lines) {
        if (t < L.t0 - 50) return null;
        if (t > L.t1 + 50) continue;
        for (const n of L.notes) if (t >= n.t0 && t < n.t1) return n;
        // le strofe possono essere attaccate o sovrapporsi: guardo anche la successiva
      }
      return null;
    }
    lineAt(t) { return this.track.lines.find(L => t >= L.t0 - 50 && t <= L.t1 + 50) || null; }
    // t = tempo della canzone già corretto per il ritardo del microfono
    update(t, p, rms) {
      if (p != null && !isFinite(p)) p = null;
      if (!isFinite(rms)) rms = 0;
      const n = this.noteAt(t);
      let good = false;
      if (n && n.w > 0) {
        this.tot.set(n, (this.tot.get(n) || 0) + 1);
        if (n.type === 'R' || n.type === 'G') good = rms > 0.03;
        else good = p != null && Math.abs(fold(p, n.pitch)) <= this.tol;
        if (good) { this.hit.set(n, (this.hit.get(n) || 0) + 1); this.lastHit = t; }
      }
      if (p != null) {
        const L = this.lineAt(t);
        if (L) {
          const ref = n ? n.pitch : (L.notes.find(q => q.t0 > t) || L.notes[L.notes.length - 1]).pitch;
          this.trail.push({ t, p: ref + fold(p, ref), hit: good });
          if (this.trail.length > 6000) this.trail.splice(0, 1000);
        }
      }
      this.streak = good ? this.streak + 1 : (n ? 0 : this.streak);
      return { note: n, good };
    }
    ratio(n) { const tot = this.tot.get(n); return tot ? Math.min(1, (this.hit.get(n) || 0) / tot / 0.75) : 0; }
    score() {
      if (!this.track.total) return 0;
      let got = 0;
      for (const n of this.track.notes) if (n.w) got += n.w * n.len * this.ratio(n);
      return Math.round(got / this.track.total * 10000);
    }
  }

  function rating(s) {
    if (s >= 9000) return 'Superstar';
    if (s >= 8000) return 'Leggenda del palco';
    if (s >= 6500) return 'Voce da applausi';
    if (s >= 5000) return 'Niente male!';
    if (s >= 3000) return 'Ci sei quasi';
    if (s >= 1500) return 'Scaldati la voce';
    return 'Prima prova';
  }

  // ---------- Analisi tecnica di un'esibizione ----------
  // samples: [tempo canzone in ms (non corretto), nota rilevata | null, volume]
  // Restituisce numeri grezzi: i messaggi per l'utente li scrive l'interfaccia.
  function analyze(samples, track, opt = {}) {
    const res = { frames: samples.length, enough: false };
    const sung = track.notes.filter(n => n.w > 0 && n.type !== 'R' && n.type !== 'G');
    const listen = opt.exercise ? track.notes.filter(n => n.type === 'F') : [];
    if (samples.length < 120 || !sung.length) return res;
    const finder = list => t => {
      let lo = 0, hi = list.length - 1, idx = -1;
      while (lo <= hi) { const m = (lo + hi) >> 1; if (list[m].t0 <= t) { idx = m; lo = m + 1; } else hi = m - 1; }
      return idx >= 0 && t < list[idx].t1 ? list[idx] : null;
    };
    const noteAt = finder(sung);
    const near = t => { const n = noteAt(t) || noteAt(t - 250) || noteAt(t + 250); return n; };

    // 1. ritardo: con quale spostamento la voce combacia di più con le note?
    const curve = [];
    for (let d = -150; d <= 700; d += 10) {
      let tot = 0, hit = 0;
      for (const s of samples) {
        const n = noteAt(s[0] - d); if (!n) continue;
        tot++; if (s[1] != null && Math.abs(fold(s[1], n.pitch)) <= 1) hit++;
      }
      curve.push([d, tot ? hit / tot : 0]);
    }
    const peak = Math.max(...curve.map(c => c[1]));
    const plateau = curve.filter(c => c[1] >= peak * 0.97);
    const best = Math.round(plateau.reduce((s, c) => s + c[0], 0) / plateau.length / 10) * 10;
    const sorted = curve.map(c => c[1]).sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    const at = d => { const c = curve.find(x => x[0] === Math.round(d / 10) * 10); return c ? c[1] : 0; };
    res.latency = { best, peak, median, curve, current: opt.currentLatency, atCurrent: at(opt.currentLatency ?? 0),
      reliable: peak >= 0.15 && peak - median >= 0.06 };

    // 2. con il ritardo migliore: volume, rilevamento, intonazione
    const lat = res.latency.reliable ? best : (opt.currentLatency ?? 0);
    let inNote = 0, voiced = 0, pitched = 0, quiet = 0;
    const levels = [], gapLevels = [];
    let gapFrames = 0, gapPitched = 0, peakLevel = 0;
    const perNote = new Map(), octaves = new Map();
    for (const [t, p, r] of samples) {
      peakLevel = Math.max(peakLevel, r);
      const n = noteAt(t - lat);
      if (n) {
        inNote++;
        if (r >= 0.02) { voiced++; levels.push(r); }
        if (r < 0.015) quiet++;
        if (p != null) {
          pitched++;
          const e = fold(p, n.pitch);
          if (!perNote.has(n)) perNote.set(n, []);
          perNote.get(n).push(e);
          const oct = Math.round((p - n.pitch - e) / 12);
          octaves.set(oct, (octaves.get(oct) || 0) + 1);
        }
      } else if (!near(t - lat)) {
        gapFrames++; gapLevels.push(r);
        if (p != null && r >= 0.02) gapPitched++;
      }
    }
    const med = a => { if (!a.length) return 0; const b = [...a].sort((x, y) => x - y); return b[Math.floor(b.length / 2)]; };
    const errs = [];
    let ok = 0;
    for (const [n, list] of perNote) {
      if (list.length < 3) continue;
      const m = med(list);
      errs.push(m);
      if (Math.abs(m) <= (opt.tolerance ?? 1) * 0.5 + 0.25) ok++;
    }
    let octave = 0, octCount = -1;
    for (const [o, c] of octaves) if (c > octCount) { octave = o; octCount = c; }
    res.voice = {
      presence: inNote ? voiced / inNote : 0,          // quanto spesso ti sento durante le note
      detection: voiced ? pitched / voiced : 0,         // quando ti sento, quanto spesso capisco la nota
      quiet: inNote ? quiet / inNote : 0,
      level: med(levels), peak: peakLevel,
      noise: med(gapLevels),
      gapPitched: gapFrames ? gapPitched / gapFrames : 0
    };
    res.pitch = {
      notesTotal: sung.length, notesSung: errs.length, notesOk: ok,
      bias: errs.length ? Math.round(errs.reduce((s, e) => s + e, 0) / errs.length * 100) : 0,           // cent
      error: errs.length ? Math.round(errs.reduce((s, e) => s + Math.abs(e), 0) / errs.length * 100) : 0, // cent
      octave
    };

    // 3. esercizio: mentre dovevi solo ascoltare, il microfono ha sentito la musica delle casse?
    if (listen.length) {
      const lAt = finder(listen);
      let f = 0, m = 0;
      for (const [t, p, r] of samples) {
        const n = lAt(t); if (!n) continue;
        f++; if (p != null && r >= 0.015 && Math.abs(fold(p, n.pitch)) <= 1) m++;
      }
      res.bleed = f ? m / f : 0;
    }

    // 4. telefono: arrivano i dati con regolarità?
    if (opt.arrivals && opt.arrivals.length > 20) {
      const a = opt.arrivals, gaps = [];
      for (let i = 1; i < a.length; i++) gaps.push(a[i] - a[i - 1]);
      gaps.sort((x, y) => x - y);
      res.network = { interval: Math.round(med(gaps)), worst: Math.round(gaps[Math.floor(gaps.length * 0.99)]), longPauses: gaps.filter(g => g > 300).length };
    }
    res.enough = res.pitch.notesSung >= 4;
    return res;
  }

  return { parse, detect, fold, noteName, Scorer, rating, analyze, Stabilizer };
})();
