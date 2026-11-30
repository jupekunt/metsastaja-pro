// Koko Suomen osoitteet laitteelle: osoitehaku toimii ilman verkkoa ja löytää myös maaseudun talonumerot.
// Aineisto: Suomen ympäristökeskuksen Ryhti-palvelun rakennusten osoitetiedot (CC BY 4.0), koottu osiksi skriptillä osoitteet/rakenna.mjs.
// Lataus tehdään osa kerrallaan (noin 0,5–1 Mt/osa) ja jokainen valmis osa tallentuu heti: latauksen voi keskeyttää milloin tahansa,
// ja Jatka hakee vain puuttuvat osat. Haku toimii jo ladatuilla osilla (osat ovat kunnittain).
// Tallennus: kv-varasto, avaimet 'osoite/tila' ({hak, valmiit}) ja 'osoite/osa-NN.gz' (pakattu osa sellaisenaan).
'use strict';
const OS = { polku: 'osoitteet/valmis/', osat: null, lataus: null };
const OS_AVAIN = 'osoite/';
const OS_KIRJ = '_abcdefghijklmnopqrstuvwxyzåäö';
const OS_LAHDE = 'Osoitteet © Suomen ympäristökeskus (Syke), Ryhti, CC BY 4.0';
const osIso = s => s.toLowerCase().replace(/(^|[\s-])\S/g, c => c.toUpperCase());      // YLÄ-KOLKKI → Ylä-Kolkki
const osTila = async () => (await DB.get('kv', OS_AVAIN + 'tila')) || null;

// Lataa puuttuvat osat. paivita() kutsutaan edistymisen muuttuessa. Palauttaa, kun valmis, keskeytetty tai virhe (OS.viimeVirhe).
async function osLataa(paivita = () => { }) {
  if (OS.lataus) return;
  const L = OS.lataus = { peru: false, ohj: new AbortController(), tehty: 0, kaikki: 0 };
  OS.viimeVirhe = '';
  try {
    try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (x) { }
    const tila = (await osTila()) || { valmiit: [] };
    const hak = await (await fetch(OS.polku + 'hakemisto.json', { cache: 'no-cache', signal: L.ohj.signal })).json();
    if (tila.hak && tila.hak.versio !== hak.versio) {      // uudempi aineisto: vanhat osat pois (osien rajat voivat muuttua)
      for (const n of tila.valmiit) await DB.del('kv', OS_AVAIN + n);
      tila.valmiit = []; OS.osat = null;
    }
    tila.hak = hak; await DB.put('kv', tila, OS_AVAIN + 'tila');
    L.kaikki = hak.koko; L.tehty = hak.osat.filter(o => tila.valmiit.includes(o.n)).reduce((s, o) => s + o.koko, 0); paivita();
    for (const o of hak.osat) {
      if (L.peru) break;
      if (tila.valmiit.includes(o.n)) continue;
      const r = await fetch(OS.polku + o.n + '?v=' + hak.versio, { signal: L.ohj.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const b = await r.arrayBuffer();
      const u = new Uint8Array(b, 0, 2), pakattu = u[0] === 0x1f && u[1] === 0x8b;      // palvelin voi purkaa gzipin itse matkalla
      if (pakattu && b.byteLength !== o.koko) throw new Error('osa ' + o.n + ' jäi vajaaksi');
      if (L.peru) break;
      await DB.put('kv', b, OS_AVAIN + o.n);
      tila.valmiit.push(o.n); await DB.put('kv', tila, OS_AVAIN + 'tila');
      L.tehty += o.koko; OS.osat = null; paivita();
    }
  } catch (x) {
    if (!L.peru) OS.viimeVirhe = x && x.name === 'QuotaExceededError' ? 'Laitteen tallennustila loppui.' : 'Lataus keskeytyi: ' + (x && x.message || x) + '.';
  } finally { OS.lataus = null; OS.osat = null; paivita(); }
}
// Keskeyttää latauksen heti (myös kesken olevan osan haun). Valmiit osat jäävät talteen.
function osKeskeyta() { if (OS.lataus) { OS.lataus.peru = true; OS.lataus.ohj.abort(); } }
async function osPoista() {
  osKeskeyta();
  const t = await osTila(); if (t) for (const n of t.valmiit) await DB.del('kv', OS_AVAIN + n);
  await DB.del('kv', OS_AVAIN + 'tila'); OS.osat = null;
}

// ---------- purku ja haku ----------
async function osPura(b) {
  let u = new Uint8Array(b);
  if (u[0] === 0x1f && u[1] === 0x8b) u = new Uint8Array(await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  const pit = (u[0] | u[1] << 8 | u[2] << 16 | u[3] << 24) >>> 0, o = JSON.parse(new TextDecoder().decode(u.subarray(4, 4 + pit)));
  o.data = u.subarray(4 + pit); o.alut = new Int32Array(o.s.length);
  let a = 0; o.s.forEach((k, i) => { o.alut[i] = a; a += k[5]; });
  o.pf = o.s.map(k => k[0].toLowerCase()); o.ps = o.s.map(k => k[1].toLowerCase()); o.pt = o.t.map(t => t.toLowerCase());
  return o;
}
// Ladatut osat muistiin (kerran istuntoa kohden; ladattaessa uusia osia puretaan uudelleen)
async function osAvaa() {
  if (OS.osat) return OS.osat;
  const t = await osTila(), l = [];
  if (t) for (const n of t.valmiit) { const b = await DB.get('kv', OS_AVAIN + n); if (b) l.push(await osPura(b)); }
  return OS.osat = l;
}
// Kadun i osoitteet osasta o: [{nro, kirj, nro2, lat, lon}]
function osKatu(o, i) {
  const k = o.s[i], d = o.data, tulos = [];
  let p = o.alut[i], pn = 0, la = Math.round(o.la0 * 1e5), lo = Math.round(o.lo0 * 1e5);
  const lue = () => { let v = 0, m = 1, b; do { b = d[p++]; v += (b & 127) * m; m *= 128; } while (b & 128); return v; };
  const zz = v => v % 2 ? -(v + 1) / 2 : v / 2;
  for (let n = 0; n < k[4]; n++) {
    pn += lue(); const f = lue(), kk = f >> 1, n2 = f & 1 ? pn + lue() : null;
    la += zz(lue()); lo += zz(lue());
    tulos.push({ nro: pn, kirj: kk ? OS_KIRJ[kk] || '?' : '', nro2: n2, lat: la / 1e5, lon: lo / 1e5 });
  }
  return tulos;
}
const osNumero = a => (a.nro || '') + a.kirj + (a.nro2 ? '-' + a.nro2 : '');
// Haku: "Katu 12", "Katu 12 b", "Katu 12 Paikkakunta", "Katu" tai kadun alku (vähintään 3 merkkiä). Tulokset kuten osoiteHae: {nimi, kuvaus, lat, lon}.
async function osHae(q, max = 8) {
  const osat = await osAvaa(); if (!osat.length) return [];
  let t = q.toLowerCase().replace(/,/g, ' ').replace(/\s+/g, ' ').trim(), nro = null, kirj = '';
  const m = t.match(/(^|\s)(\d+)\s?([a-zåäö])?(?:\s?-\s?\d+)?(?=\s|$)/);
  if (m) { nro = +m[2]; kirj = m[3] || ''; t = (t.slice(0, m.index) + ' ' + t.slice(m.index + m[0].length)).replace(/\s+/g, ' ').trim(); }
  if (t.length < 2) return [];
  // kadut, joiden nimi täsmää (4: nimi + paikkakunta, 3: nimi, 1: nimen alku)
  const ehdokkaat = [];
  for (const o of osat) for (let i = 0; i < o.s.length; i++) {
    for (const nimi of [o.pf[i], o.ps[i]]) {
      if (!nimi) continue;
      let pist = 0;
      if (t === nimi) pist = 3;
      else if (t.startsWith(nimi + ' ')) { if (o.pt[o.s[i][2]].startsWith(t.slice(nimi.length + 1))) pist = 4; else continue; }
      else if (t.length >= 3 && nimi.startsWith(t)) pist = 1;
      else continue;
      ehdokkaat.push({ o, i, pist, nimi: nimi === o.pf[i] ? o.s[i][0] : o.s[i][1] }); break;
    }
  }
  if (!ehdokkaat.length) return [];
  const paras = Math.max(...ehdokkaat.map(x => x.pist)), p = navPaikka();
  let valitut = ehdokkaat.filter(x => x.pist === paras);
  if (valitut.length > 400) valitut = valitut.slice(0, 400);      // hyvin yleinen nimen alku: rajataan purettavien katujen määrä
  let tulokset = [];
  for (const x of valitut) {
    const os = osKatu(x.o, x.i), tp = osIso(x.o.t[x.o.s[x.i][2]]);
    if (nro != null) {
      const a = os.find(a => a.nro === nro && a.kirj === kirj) || (!kirj && os.find(a => a.nro === nro)) || os.find(a => a.nro2 && a.nro < nro && nro <= a.nro2);
      if (a) tulokset.push({ nimi: x.nimi + ' ' + osNumero(a), kuvaus: tp, lat: a.lat, lon: a.lon });
      else if (paras >= 3) {      // katu löytyi, numeroa ei: lähin numero
        const l = os.reduce((b, a) => Math.abs(a.nro - nro) < Math.abs(b.nro - nro) ? a : b);
        tulokset.push({ nimi: x.nimi + ' ' + osNumero(l), kuvaus: tp + ' (numeroa ' + nro + kirj + ' ei löytynyt, lähin)', lat: l.lat, lon: l.lon, lahin: true });
      }
    } else {
      const k = os[Math.floor(os.length / 2)];
      tulokset.push({ nimi: x.nimi, kuvaus: tp + ' · ' + os.length + (os.length === 1 ? ' osoite' : ' osoitetta'), lat: k.lat, lon: k.lon });
    }
  }
  const d = k => p ? etaisyys(p[0], p[1], k.lat, k.lon) : 0;
  if (tulokset.some(k => !k.lahin)) tulokset = tulokset.filter(k => !k.lahin);      // tarkka osoite löytyi: ei "lähin numero" -arvauksia muilta kaduilta
  tulokset.sort((a, b) => (a.lahin ? 1 : 0) - (b.lahin ? 1 : 0) || d(a) - d(b));
  return tulokset.slice(0, max).map(k => ({ nimi: k.nimi, kuvaus: k.kuvaus, lat: +k.lat.toFixed(6), lon: +k.lon.toFixed(6) }));
}

// ---------- Lisää-sivun kortti ----------
const osMt = b => (b / 1048576).toFixed(1).replace('.', ',') + ' Mt';
function osKortti() {
  return '<div class="kortti" id="osKortti"><h2>Osoitteet ilman verkkoa</h2><div class="pieni" id="osTeksti">…</div><progress id="osEd" max="1" value="0" hidden></progress><div class="napit" id="osNapit"></div>' +
    '<div class="pieni">' + OS_LAHDE + '.</div></div>';
}
async function osKorttiPaivita() {
  const el = $('#osKortti'); if (!el) return;
  const tx = $('#osTeksti'), ed = $('#osEd'), napit = $('#osNapit'), t = await osTila(), L = OS.lataus;
  if (!$('#osKortti')) return;
  const hak = t && t.hak, valmiina = hak ? hak.osat.filter(o => t.valmiit.includes(o.n)) : [], kaikki = hak && valmiina.length === hak.osat.length;
  ed.hidden = !L;
  if (L) {
    ed.value = L.kaikki ? L.tehty / L.kaikki : 0;
    tx.textContent = L.kaikki ? 'Ladataan: ' + osMt(L.tehty) + ' / ' + osMt(L.kaikki) + '. Voit keskeyttää milloin tahansa – ladatut osat jäävät talteen.' : 'Aloitetaan latausta…';
    napit.innerHTML = '<button class="nappi vaara" data-a="osKeskeyta">Keskeytä lataus</button>';
    return;
  }
  if (kaikki) {
    tx.textContent = 'Koko Suomen osoitteet tallessa: ' + String(hak.osoitteita).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' osoitetta, ' + osMt(hak.koko) + ', aineisto ' + pvm(new Date(hak.versio).getTime()) + '. Osoitehaku toimii ilman verkkoa.';
    napit.innerHTML = '<button class="nappi" data-a="osLataa">Tarkista päivitys</button><button class="nappi vaara" data-a="osPoista">Poista osoitteet</button>';
  } else if (valmiina.length) {
    tx.textContent = 'Ladattu ' + osMt(valmiina.reduce((s, o) => s + o.koko, 0)) + ' / ' + osMt(hak.koko) + ' (' + valmiina.length + ' / ' + hak.osat.length + ' osaa). Haku toimii jo ladatuilla alueilla. ' + (OS.viimeVirhe || '');
    napit.innerHTML = '<button class="nappi paa" data-a="osLataa">Jatka latausta</button><button class="nappi vaara" data-a="osPoista">Poista osoitteet</button>';
  } else {
    tx.textContent = 'Lataa koko Suomen osoitteet laitteelle, niin osoitehaku toimii ilman verkkoa ja löytää myös maaseudun talonumerot' + (OS.koko ? ' (' + osMt(OS.koko) + ')' : '') + '. Lataus kannattaa tehdä wlan-yhteydellä. ' + (OS.viimeVirhe || '');
    napit.innerHTML = '<button class="nappi paa" data-a="osLataa">Lataa osoitteet</button>';
    if (!OS.koko && navigator.onLine) fetch(OS.polku + 'hakemisto.json', { cache: 'no-cache' }).then(r => r.json()).then(h => { OS.koko = h.koko; osKorttiPaivita(); }).catch(() => { });
  }
}
