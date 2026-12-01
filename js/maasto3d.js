// Metsästäjä Pron 3D-maastonäkymä: kartta Maanmittauslaitoksen korkeusmallin päällä (MapLibre GL, WebGL).
// Käytössä, kun kompassinapista on valittu 3D ja Maanmittauslaitoksen API-avain on asetettu; ilman avainta 3D on pohjan kallistettu litteä kartta.
// Karttapalat tulevat samasta laitteen varastosta kuin tavallisessa kartassa (laatat), ja katsotut korkeusmallin palat tallentuvat samaan varastoon
// avaimella 'kor/z/x/y', joten kerran katsottu alue toimii myös ilman verkkoa.
// Korkeusmalli: WCS korkeusmalli_2m. Pienennys pyydetään kertoimena (SCALEFACTOR): kokona pyydettynä (SCALESIZE) palvelu suurentaa karkean
// esikatselutason porraskuvioksi, joka näkyy 3D:ssä sahalaitana (mitattu 2026-11-29). Hyvin pienellä kertoimella porrastus palaa, joten tasoilla alle 11
// korkeusmallia ei haeta. Aineisto kattaa vain Suomen (-9999 rajan takana → palan matalin korkeus, ettei rajalle synny kuoppaa).
'use strict';
const M3D = { kartta: null, el: null, lataus: null, merkit: new Map(), oma: null, data: {}, haut: 0, virheet: 0, kt: 0, valmis: false };
const MML_WCS = 'https://avoin-karttakuva.maanmittauslaitos.fi/ortokuvat-ja-korkeusmallit/wcs/v2?service=WCS&version=2.0.1&request=GetCoverage&CoverageId=korkeusmalli_2m&format=image/tiff' +
  '&subsettingCrs=http://www.opengis.net/def/crs/EPSG/0/3857&outputCrs=http://www.opengis.net/def/crs/EPSG/0/3857';
const KOR_LAHDE = 'Korkeusmalli © Maanmittauslaitos, CC BY 4.0';
const maastoKaytossa = () => !!(T && T.as.kartta3d && T.as.mmlAvain && nakyma === 'kartta');
const maastoAuki = () => !!(M3D.kartta && M3D.el && M3D.el.isConnected);

// ---------- kirjastot (sovelluksen omat kopiot kansiossa js/ulkoiset, jotta ne tallentuvat laitteelle eivätkä vaadi verkkoa) ----------
function m3dKirjastot() {
  if (M3D.lataus) return M3D.lataus;
  const skripti = src => new Promise((ok, ei) => { const s = document.createElement('script'); s.src = src; s.onload = () => ok(); s.onerror = () => ei(new Error(src + ' ei latautunut')); document.head.appendChild(s); });
  const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'js/ulkoiset/maplibre-gl.css'; document.head.appendChild(l);
  M3D.lataus = Promise.all([skripti('js/ulkoiset/maplibre-gl.js'), skripti('js/ulkoiset/geotiff.js')]).then(() => {
    maplibregl.addProtocol('mpohja', async p => { const [, z, x, y] = p.url.replace('mpohja://', '').split('/').map(Number); return { data: await (await m3dPohjapala(z, x, y)).arrayBuffer() }; });
    maplibregl.addProtocol('mkor', async p => { const [z, x, y] = p.url.replace('mkor://', '').split('/').map(Number); return { data: await (await korkeuspala(z, x, y)).arrayBuffer() }; });
    maplibregl.addProtocol('mrak', async p => { const [z, x, y] = p.url.replace('mrak://', '').split('/').map(Number); return { data: await rakennuspala(z, x, y) }; });
  });
  M3D.lataus.catch(() => { M3D.lataus = null; });
  return M3D.lataus;
}
// Karttapohjan pala: laitteelta, muuten verkosta (ja talteen, jos karttapohjan palat saa tallentaa). Heittää virheen, jos palaa ei saada.
async function m3dPohjapala(z, x, y) {
  const K = kartta(), avain = laattaAvain(K) + z + '/' + x + '/' + y;
  let b = K.talteen ? await laattaLue(avain) : null;
  if (!b && navigator.onLine) { b = await haeKuva(K.url(z, x, y)); if (b && K.talteen) DB.put('laatat', b, avain).catch(() => { }); }
  if (!b) throw new Error('karttapalaa ei saatavilla');
  return b;
}
// Korkeusmallin pala Terrarium-PNG:nä (korkeus = R*256 + G + B/256 - 32768): laitteelta, muuten Maanmittauslaitokselta ja talteen.
const korMuisti = new Map();
function korkeuspala(z, x, y, sitkea) {
  const k = 'kor/' + z + '/' + x + '/' + y; if (korMuisti.has(k)) return korMuisti.get(k);
  const p = (async () => {
    const vanha = await laattaLue(k); if (vanha) return vanha;
    if (!navigator.onLine || !T.as.mmlAvain) throw new Error('korkeusmalli ei saatavilla ilman verkkoa');
    const R = 20037508.342789244, s = 2 * R / 2 ** z, lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + .5) / 2 ** z))) * 180 / Math.PI;
    const natiivi = s * Math.cos(lat * RAD) / 2, kerroin = Math.min(1, (natiivi > 2560 ? 256 : 128) / natiivi);      // natiivi = palan leveys 2 m pisteinä; noin 128 pistettä riittää, tasoitus alla
    M3D.haut++;
    const r = await fetch(MML_WCS + '&subset=E(' + (-R + x * s) + ',' + (-R + (x + 1) * s) + ')&subset=N(' + (R - (y + 1) * s) + ',' + (R - y * s) + ')&SCALEFACTOR=' + kerroin.toFixed(5) + '&api-key=' + encodeURIComponent(T.as.mmlAvain), { signal: AbortSignal.timeout(sitkea ? 30000 : 15000) });
    if (!r.ok) throw new Error('Maanmittauslaitos: HTTP ' + r.status);
    const buf = await r.arrayBuffer(); M3D.kt += buf.byteLength / 1024;
    const im = await (await GeoTIFF.fromArrayBuffer(buf)).getImage(), [d] = await im.readRasters(), W = im.getWidth(), H = im.getHeight();
    let ala = Infinity; for (let i = 0; i < d.length; i++) if (d[i] > -9000 && d[i] < ala) ala = d[i]; if (ala === Infinity) ala = 0;
    for (let i = 0; i < d.length; i++) if (!(d[i] > -9000)) d[i] = ala;
    // tasoitus 256 × 256 pisteeseen (bilineaarinen, pisteiden keskikohdat kohdakkain)
    const S = 256, cv = document.createElement('canvas'); cv.width = cv.height = S; const g = cv.getContext('2d'), kuva = g.createImageData(S, S);
    for (let j = 0; j < S; j++) {
      const fy = Math.max(0, Math.min(H - 1.001, (j + .5) * H / S - .5)), y0 = Math.floor(fy), ty = fy - y0;
      for (let i = 0; i < S; i++) {
        const fx = Math.max(0, Math.min(W - 1.001, (i + .5) * W / S - .5)), x0 = Math.floor(fx), tx = fx - x0, o = y0 * W + x0;
        const v = (d[o] * (1 - tx) + d[o + 1] * tx) * (1 - ty) + (d[o + W] * (1 - tx) + d[o + W + 1] * tx) * ty + 32768, q = (j * S + i) * 4;
        kuva.data[q] = v >> 8; kuva.data[q + 1] = Math.floor(v) & 255; kuva.data[q + 2] = Math.floor((v % 1) * 256); kuva.data[q + 3] = 255;
      }
    }
    g.putImageData(kuva, 0, 0);
    const png = await new Promise(ok => cv.toBlob(ok, 'image/png'));
    DB.put('laatat', png, k).catch(() => { });
    return png;
  })();
  korMuisti.set(k, p); p.catch(() => { korMuisti.delete(k); M3D.virheet++; });
  if (korMuisti.size > 400) korMuisti.delete(korMuisti.keys().next().value);
  return p;
}

// Rakennukset: OpenStreetMapin rakennukset OpenFreeMapin vektoripaloina (ei avainta, CORS sallittu). Korkeus on aineiston render_height
// (kaupungeissa yleensä annettu; muuten aineiston oletus 5 m). Maaseudulla OpenStreetMapissa on rakennuksia vähän (tarkistettu 2026-11-30).
// Palan osoitteessa on aineiston versio, joten se luetaan palvelun kuvauksesta (TileJSON) kerran käynnistystä kohden. Palat tallentuvat laitteelle avaimella 'rak/z/x/y'.
const RAK_KUVAUS = 'https://tiles.openfreemap.org/planet';
const VEKTORI_LAHDE = ' © OpenStreetMapin tekijät (OpenFreeMap)';      // tiet ja rakennukset
const rakennuksetPaalla = () => !!(T && T.as.rakennukset !== false);
let rakOsoite = null;
async function rakennuspala(z, x, y) {
  const k = 'rak/' + z + '/' + x + '/' + y, vanha = await laattaLue(k);
  if (vanha) return vanha.arrayBuffer();
  if (!navigator.onLine) return new ArrayBuffer(0);      // ei verkkoa eikä tallessa: ei rakennuksia tälle palalle
  if (!rakOsoite) rakOsoite = fetch(RAK_KUVAUS, { signal: AbortSignal.timeout(15000) }).then(r => r.json()).then(j => j.tiles[0]).catch(x => { rakOsoite = null; throw x; });
  const r = await fetch((await rakOsoite).replace('{z}', z).replace('{x}', x).replace('{y}', y), { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error('Rakennukset: HTTP ' + r.status);
  const b = await r.blob(); DB.put('laatat', b, k).catch(() => { });
  return b.arrayBuffer();
}

// Tiet 3D-maastossa vektoriviivoina (OpenStreetMap, samat palat kuin rakennuksilla): karttakuvan tiet venyvät ja sumenevat kallistetussa
// näkymässä, viivat pysyvät terävinä. Leveys kasvaa lähennettäessä; metsäautotiet ja polut katkoviivoina, tunnelit pois.
const tiePaalla = () => !!(T && T.as.tiet3d !== false);
const TIET = [      // luokat, väri, reunaväri, leveys tasolla 12 ja 17 (px)
  { id: 'paa', luokat: ['motorway', 'trunk'], vari: '#f29e4c', reuna: '#9c5a1c', w: [3.5, 22] },
  { id: 'seutu', luokat: ['primary', 'secondary'], vari: '#f7d26a', reuna: '#8f7420', w: [3, 18] },
  { id: 'yhdys', luokat: ['tertiary'], vari: '#fff4c2', reuna: '#8a7a45', w: [2.4, 15] },
  { id: 'pieni', luokat: ['minor', 'service', 'raceway', 'busway'], vari: '#ffffff', reuna: '#5f5a50', w: [1.8, 12] }
];      // leveydet niin, että viiva peittää karttakuvan oman tien (tasolla 14 pieni tie noin 4 px)
function tieTasot() {
  const nak = { visibility: tiePaalla() ? 'visible' : 'none' }, ei = ['!=', ['get', 'brunnel'], 'tunnel'];
  const lev = (w, k) => ['interpolate', ['exponential', 1.6], ['zoom'], 12, w[0] * k, 17, w[1] * k];
  const tasot = [];
  // metsäautotiet ja polut: ruskea katkoviiva vaalealla pohjalla
  tasot.push({ id: 'tieMetsaPohja', type: 'line', source: 'rakennukset', 'source-layer': 'transportation', minzoom: 12, filter: ['all', ei, ['==', ['get', 'class'], 'track']], layout: Object.assign({ 'line-cap': 'round', 'line-join': 'round' }, nak), paint: { 'line-color': 'rgba(255,248,230,.9)', 'line-width': lev([2.6, 11], 1) } });
  tasot.push({ id: 'tieMetsa', type: 'line', source: 'rakennukset', 'source-layer': 'transportation', minzoom: 12, filter: ['all', ei, ['==', ['get', 'class'], 'track']], layout: Object.assign({ 'line-join': 'round' }, nak), paint: { 'line-color': '#8a5a2b', 'line-width': lev([1.6, 5.5], 1), 'line-dasharray': [3, 1.5] } });
  tasot.push({ id: 'tiePolku', type: 'line', source: 'rakennukset', 'source-layer': 'transportation', minzoom: 14, filter: ['all', ei, ['==', ['get', 'class'], 'path']], layout: nak, paint: { 'line-color': '#7a4b2a', 'line-width': lev([1, 3], 1), 'line-dasharray': [1.5, 1.5] } });
  // tiet: ensin kaikkien reunat, sitten täytöt pienimmästä suurimpaan, jotta isompi tie jää risteyksessä päälle
  for (const t of TIET) tasot.push({ id: 'tieReuna_' + t.id, type: 'line', source: 'rakennukset', 'source-layer': 'transportation', filter: ['all', ei, ['in', ['get', 'class'], ['literal', t.luokat]]], layout: Object.assign({ 'line-cap': 'round', 'line-join': 'round' }, nak), paint: { 'line-color': t.reuna, 'line-width': lev(t.w, 1.35) } });
  for (const t of [...TIET].reverse()) tasot.push({ id: 'tie_' + t.id, type: 'line', source: 'rakennukset', 'source-layer': 'transportation', filter: ['all', ei, ['in', ['get', 'class'], ['literal', t.luokat]]], layout: Object.assign({ 'line-cap': 'round', 'line-join': 'round' }, nak), paint: { 'line-color': t.vari, 'line-width': lev(t.w, 1) } });
  return tasot;
}

// Valmiit ulkoilureitit: valkoinen reuna ja lajin väri (REITTI_LAJIT sovellus.js:ssä); pyöräilyreitit katkoviivoina. Kulkeva reitti näkyy ajo-tasolla.
const REITTI_TASOT = ['reititReuna', 'reititYht', 'reititKatko'];
function reittiTasot() {
  const nak = { visibility: reititPaalla() ? 'visible' : 'none' }, vari = ['match', ['get', 't']].concat(...Object.entries(REITTI_LAJIT).map(([k, v]) => [k, v[1]]), ['#3949ab']);
  const lev = k => ['interpolate', ['linear'], ['zoom'], 10, 2 * k, 16, 4.5 * k], katko = ['in', ['get', 't'], ['literal', Object.keys(REITTI_LAJIT).filter(k => REITTI_LAJIT[k][2].length)]];
  return [
    { id: 'reititReuna', type: 'line', source: 'reitit', minzoom: 9, layout: Object.assign({ 'line-cap': 'round', 'line-join': 'round' }, nak), paint: { 'line-color': 'rgba(255,255,255,.8)', 'line-width': lev(1.9) } },
    { id: 'reititYht', type: 'line', source: 'reitit', minzoom: 9, filter: ['!', katko], layout: Object.assign({ 'line-join': 'round' }, nak), paint: { 'line-color': vari, 'line-width': lev(1) } },
    { id: 'reititKatko', type: 'line', source: 'reitit', minzoom: 9, filter: katko, layout: Object.assign({ 'line-join': 'round' }, nak), paint: { 'line-color': vari, 'line-width': lev(1), 'line-dasharray': [2.5, 1.5] } }
  ];
}
// Reittiaineisto 3D-karttaan kerran (ja näkyvyys valinnan mukaan).
function m3dReitit() {
  const m = typeof M3D !== 'undefined' && M3D.kartta; if (!m || !M3D.valmis || !m.getSource('reitit')) return;
  const nak = reititPaalla() ? 'visible' : 'none';
  for (const id of REITTI_TASOT) if (m.getLayer(id) && m.getLayoutProperty(id, 'visibility') !== nak) m.setLayoutProperty(id, 'visibility', nak);
  if (reititPaalla() && RT.data && M3D.data.reitit !== RT.data) {
    M3D.data.reitit = RT.data;
    m.getSource('reitit').setData({ type: 'FeatureCollection', features: RT.data.reitit.map(r => ({ type: 'Feature', properties: { id: r.id, t: r.t },
      geometry: { type: 'MultiLineString', coordinates: r.osat.map(o => { const c = []; for (let i = 0; i < o.length; i += 2) c.push([o[i + 1], o[i]]); return c; }) } })) });
  }
}

// ---------- näkymä ----------
function m3dTyyli() {
  const K = kartta();
  return {
    version: 8,
    sources: {
      pohja: { type: 'raster', tiles: ['mpohja://' + K.id + '/{z}/{x}/{y}'], tileSize: 256, maxzoom: K.maxZ },
      dem: { type: 'raster-dem', tiles: ['mkor://{z}/{x}/{y}'], tileSize: 256, minzoom: 11, maxzoom: 14, encoding: 'terrarium' },
      varjo: { type: 'raster-dem', tiles: ['mkor://{z}/{x}/{y}'], tileSize: 256, minzoom: 11, maxzoom: 14, encoding: 'terrarium' },
      viivat: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
      reitit: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },      // valmiit ulkoilureitit (Lipas), m3dReitit
      rakennukset: { type: 'vector', tiles: ['mrak://{z}/{x}/{y}'], minzoom: 11, maxzoom: 14 }      // OpenMapTiles: rakennukset (taso 13→) ja tiet (pienet tiet 13→)
    },
    layers: [
      { id: 'tausta', type: 'background', paint: { 'background-color': '#dfe6dc' } },
      { id: 'pohja', type: 'raster', source: 'pohja' },
      { id: 'varjo', type: 'hillshade', source: 'varjo', paint: { 'hillshade-exaggeration': .3, 'hillshade-shadow-color': '#26331f' } },
      ...tieTasot(),
      ...reittiTasot(),
      { id: 'alueTayte', type: 'fill', source: 'viivat', filter: ['==', ['get', 'laji'], 'alue'], paint: { 'fill-color': '#b3128f', 'fill-opacity': .07 } },
      { id: 'alueReuna', type: 'line', source: 'viivat', filter: ['==', ['get', 'laji'], 'alue'], paint: { 'line-color': '#b3128f', 'line-width': 2.6, 'line-dasharray': [3, 2] } },
      { id: 'piirto', type: 'line', source: 'viivat', filter: ['==', ['get', 'laji'], 'piirto'], paint: { 'line-color': '#e8590c', 'line-width': 3 } },
      { id: 'vanha', type: 'line', source: 'viivat', filter: ['==', ['get', 'laji'], 'vanha'], layout: { 'line-cap': 'round' }, paint: { 'line-color': '#6a1b9a', 'line-width': 3.5, 'line-dasharray': [.5, 2.5] } },
      { id: 'jalkiReuna', type: 'line', source: 'viivat', filter: ['==', ['get', 'laji'], 'jalki'], layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#fff', 'line-width': 7 } },
      { id: 'jalki', type: 'line', source: 'viivat', filter: ['==', ['get', 'laji'], 'jalki'], layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#e01b24', 'line-width': 4 } },
      { id: 'ajoReuna', type: 'line', source: 'viivat', filter: ['==', ['get', 'laji'], 'ajo'], layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#fff', 'line-width': 10 } },
      { id: 'ajo', type: 'line', source: 'viivat', filter: ['==', ['get', 'laji'], 'ajo'], layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#1565c0', 'line-width': 6 } },
      { id: 'nav', type: 'line', source: 'viivat', filter: ['==', ['get', 'laji'], 'nav'], paint: { 'line-color': '#e8590c', 'line-width': 3.5, 'line-dasharray': [3, 2] } },
      // rakennukset todellisessa korkeudessa (maaston korostus ei koske niitä); hide_3d = rakennuksen ääriviiva, jonka osat on piirretty erikseen
      { id: 'rakennukset', type: 'fill-extrusion', source: 'rakennukset', 'source-layer': 'building', minzoom: 13, filter: ['!', ['to-boolean', ['get', 'hide_3d']]], layout: { visibility: rakennuksetPaalla() ? 'visible' : 'none' },
        paint: { 'fill-extrusion-color': '#d9c7ad', 'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 5], 'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0], 'fill-extrusion-opacity': .92 } }
    ],
    terrain: { source: 'dem', exaggeration: T.as.korostus || 2 },
    sky: { 'sky-color': '#8db8d8', 'horizon-color': '#dbe8f0', 'fog-color': '#dbe8f0', 'sky-horizon-blend': .6, 'horizon-fog-blend': .5, 'fog-ground-blend': .4 }
  };
}
// Kutsutaan jokaisella päänäkymän päivityksellä (paivitaLive): avaa, siirtää, päivittää tai sulkee 3D-maaston.
function m3dPaivita() {
  const kokok = $('.kokok');
  if (!maastoKaytossa() || !kokok) { m3dSulje(!kokok); return; }
  kokok.classList.add('maasto');
  if (!M3D.el) { M3D.el = document.createElement('div'); M3D.el.className = 'kmaasto'; M3D.el.id = 'kMaasto'; }
  if (M3D.el.parentElement !== kokok) { kokok.insertBefore(M3D.el, kokok.firstChild); if (M3D.kartta) M3D.kartta.resize(); }      // näkymä piirrettiin uudelleen: sama kartta siirretään uuteen kehykseen
  const te = $('#kTekija'); if (te) { const t = kartta().tekija + ' · ' + KOR_LAHDE + (rakennuksetPaalla() || tiePaalla() ? ' · ' + (tiePaalla() && rakennuksetPaalla() ? 'Tiet ja rakennukset' : tiePaalla() ? 'Tiet' : 'Rakennukset') + VEKTORI_LAHDE : ''); if (te.textContent !== t) te.textContent = t; }
  if (!M3D.kartta) { m3dAvaa(); return; }
  if (!M3D.valmis) return;
  m3dSeuraa(); m3dTasot();
}
async function m3dAvaa() {
  if (M3D.avataan) return; M3D.avataan = true;
  try { await m3dKirjastot(); } catch (x) { M3D.avataan = false; ilmoita('3D-maastoa ei saatu käyttöön: ' + (x && x.message || x) + '. Näytetään litteä 3D-kartta.'); T.as.kartta3d = false; return; }
  M3D.avataan = false; if (!maastoKaytossa() || !M3D.el.isConnected) return;
  const b = kLive && kLive.vene, k = T.as.keulaYlos && kulku != null ? kulku : 0;
  M3D.valmis = false; M3D.pohja = kartta().id;
  const m = M3D.kartta = new maplibregl.Map({ container: M3D.el, style: m3dTyyli(), center: b && lv.seuraa ? [b.lon, b.lat] : [lv.lon, lv.lat], zoom: Math.max(11, lv.z - 1), pitch: 60, bearing: k, maxPitch: 75, attributionControl: false, fadeDuration: 0 });
  window.M3D = M3D;
  m.on('load', () => { M3D.valmis = true; m3dSeuraa(true); m3dTasot(); m3dReitit(); });
  m.on('dragstart', () => { if (lv.seuraa) { lv.seuraa = false; seuraaMerkki(); } });
  m.on('moveend', () => { const c = m.getCenter(); lv.lat = c.lat; lv.lon = c.lng; lv.z = m.getZoom() + 1; });      // 2D-kartta jatkaa samasta kohdasta
  m.on('click', e => {
    if (napautusCb) { napautusCb(e.lngLat.lat, e.lngLat.lng); return; }
    // reitin napautus: 12 px:n alue sormen ympäriltä
    const tasot = REITTI_TASOT.filter(id => m.getLayer(id)), p = e.point, f = tasot.length && RT.data ? m.queryRenderedFeatures([[p.x - 12, p.y - 12], [p.x + 12, p.y + 12]], { layers: tasot }) : [];
    const r = f.length && RT.data.reitit.find(x => x.id === f[0].properties.id); if (r) reittiIkkuna(r);
  });
  m.on('error', e => { M3D.viimeVirhe = String(e && e.error && e.error.message || e); });
}
function m3dSulje(irrota) {
  const kokok = $('.kokok'); if (kokok) kokok.classList.remove('maasto');
  if (!M3D.kartta) { if (M3D.el && M3D.el.parentElement && !irrota) M3D.el.remove(); return; }
  if (irrota && T && T.as.kartta3d && T.as.mmlAvain) return;      // näkymä vaihtui (esim. Loki-välilehti): kartta jää odottamaan paluuta
  for (const mk of M3D.merkit.values()) mk.remove(); M3D.merkit.clear(); if (M3D.oma) { M3D.oma.remove(); M3D.oma = null; }
  M3D.kartta.remove(); M3D.kartta = null; M3D.valmis = false; M3D.data = {};
  if (M3D.el) M3D.el.remove();
  if (kLive) { lk = null; liveKartta(); }
}
// Kamera seuraa omaa sijaintia (kun keskitys on päällä) ja kääntyy kulkusuuntaan. Oma sijainti on kartan pinnalla makaava sininen piste ja nuoli.
function m3dSeuraa(heti) {
  const m = M3D.kartta, b = kLive && kLive.vene; if (!m) return;
  if (M3D.pohja !== kartta().id) { M3D.pohja = kartta().id; m.setStyle(m3dTyyli()); M3D.data = {}; m.once('styledata', () => { m3dTasot(); m3dReitit(); }); }
  if (+m.getTerrain()?.exaggeration !== (T.as.korostus || 2)) m.setTerrain({ source: 'dem', exaggeration: T.as.korostus || 2 });
  const nakyvyys = rakennuksetPaalla() ? 'visible' : 'none';
  if (m.getLayer('rakennukset') && m.getLayoutProperty('rakennukset', 'visibility') !== nakyvyys) m.setLayoutProperty('rakennukset', 'visibility', nakyvyys);
  const tn = tiePaalla() ? 'visible' : 'none';
  for (const t of tieTasot()) if (m.getLayer(t.id) && m.getLayoutProperty(t.id, 'visibility') !== tn) m.setLayoutProperty(t.id, 'visibility', tn);
  if (b) {
    if (!M3D.oma) { const el = document.createElement('div'); el.className = 'm3doma'; el.innerHTML = '<i></i><b></b>'; M3D.oma = new maplibregl.Marker({ element: el, rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat([b.lon, b.lat]).addTo(m); }
    M3D.oma.setLngLat([b.lon, b.lat]); M3D.oma.setRotation(b.suunta || 0);
    M3D.oma.getElement().classList.toggle('suunta', b.suunta != null && !b.himmea); M3D.oma.getElement().classList.toggle('himmea', !!b.himmea);
  }
  if (lv.seuraa && b) {
    const k = T.as.keulaYlos && kulku != null ? kulku : m.getBearing();
    if (heti) m.jumpTo({ center: [b.lon, b.lat], bearing: k }); else m.easeTo({ center: [b.lon, b.lat], bearing: k, duration: 900, easing: t => t });
  }
}
// Viivat (jahdin jälki, vanha jälki, alueet, piirrettävä alue, navigointiviiva) ja merkit (merkinnät, saaliit, navigoinnin kohde) kartalle.
function m3dTasot() {
  const m = M3D.kartta; if (!m || !m.getSource('viivat')) return;
  const f = [], viiva = (p, laji, lonlat) => { if (p.length > 1) f.push({ type: 'Feature', properties: { laji }, geometry: { type: 'LineString', coordinates: lonlat ? p : p.map(q => [q[1], q[0]]) } }); };
  for (const a of T.alueet) if (a.p.length >= 3) f.push({ type: 'Feature', properties: { laji: 'alue' }, geometry: { type: 'Polygon', coordinates: [a.p.concat([a.p[0]]).map(q => [q[1], q[0]])] } });
  if (piirto) viiva(piirto.p.length > 2 ? piirto.p.concat([piirto.p[0]]) : piirto.p, 'piirto');
  if (naytetty) viiva(naytetty.p, 'vanha');
  if (kLive && kLive.pts && kLive.pts.length > 1) viiva(kLive.pts.map(p => [p[2], p[1]]), 'jalki', true);
  const b = kLive && kLive.vene, r = T.nav && T.nav.ajo && T.nav.ajo.p;
  if (r) { viiva(r, 'ajo'); viiva([r[r.length - 1], [T.nav.lat, T.nav.lon]], 'nav'); }
  else if (T.nav && b) viiva([[b.lat, b.lon], [T.nav.lat, T.nav.lon]], 'nav');
  const data = { type: 'FeatureCollection', features: f }, tunnus = JSON.stringify(data);
  if (M3D.data.viivat !== tunnus) { M3D.data.viivat = tunnus; m.getSource('viivat').setData(data); }
  // merkit: tolppa ja kuvake samoilla kuvilla kuin litteässä 3D-näkymässä (piirraKyltti3d); tehdään uudelleen vain, kun tiedot muuttuvat
  const halutut = new Map();
  if (T.as.merkitKartalla) for (const x of T.merkit) halutut.set('m' + x.id + x.laji + x.nimi + x.lat + x.lon, { lat: x.lat, lon: x.lon, ky: { ikoni: merkkiIkoni, d: x, nimi: x.nimi || (MERKIT[x.laji] || MERKIT.muu)[0], vari: '#12222f' }, avaa: () => A.merkkiMuokkaa(x.id) });
  if (T.as.saaliitKartalla) for (const x of T.saaliit) if (x.lat != null) halutut.set('s' + x.id + x.laji + x.maara + x.lat + x.lon, { lat: x.lat, lon: x.lon, ky: { ikoni: saalisIkoni, d: x, nimi: x.laji + (x.maara > 1 ? ' × ' + x.maara : ''), vari: x.tyyppi === 'saalis' ? '#8f1d12' : '#0d47a1' }, avaa: () => A.saalis(x.id) });
  if (T.nav) halutut.set('n' + T.nav.lat + T.nav.lon + T.nav.nimi, { lat: T.nav.lat, lon: T.nav.lon, ky: { ikoni: navIkoni, d: null, nimi: T.nav.nimi, vari: '#a63c00' }, avaa: () => navIkkuna() });
  if (haku.kohde) { const hk = haku.kohde; halutut.set('h' + hk.lat + hk.lon + hk.nimi, { lat: hk.lat, lon: hk.lon, ky: { ikoni: c => { c.translate(0, 12); hakuIkoni(c); }, d: null, nimi: hk.nimi, vari: '#4a148c' }, avaa: () => hakuValinta(hk) }); }
  for (const [k, mk] of M3D.merkit) if (!halutut.has(k)) { mk.remove(); M3D.merkit.delete(k); }
  for (const [k, h] of halutut) {
    if (M3D.merkit.has(k)) continue;
    const cv = document.createElement('canvas'), dpr = Math.min(window.devicePixelRatio || 1, 2), W = 120, H = 66; cv.width = W * dpr; cv.height = H * dpr; cv.style.width = W + 'px'; cv.style.height = H + 'px';
    const c = cv.getContext('2d'); c.scale(dpr, dpr); piirraKyltti3d(c, W / 2, H - 3, 1, h.ky);
    cv.className = 'm3dkyltti'; cv.dataset.avain = k; cv.title = h.ky.nimi;
    cv.addEventListener('click', ev => { ev.stopPropagation(); h.avaa(); });
    M3D.merkit.set(k, new maplibregl.Marker({ element: cv, anchor: 'bottom', offset: [0, 3] }).setLngLat([h.lon, h.lat]).addTo(m));
  }
}
// Alueen korkeusmalli talteen (Lataa näkyvä alue): lista = [[z, x, y], ...]. Jo tallessa olevat ohitetaan.
async function lataaKorkeudet(lista, edistys, tila) {
  let i = 0, ok = 0, ennestaan = 0, puuttuu = 0;
  const tyo = async () => {
    while (i < lista.length && !tila.peru) {
      const [z, x, y] = lista[i++];
      try { if (await DB.onko('laatat', 'kor/' + z + '/' + x + '/' + y)) ennestaan++; else { await korkeuspala(z, x, y, true); ok++; } }
      catch (x) { puuttuu++; if (x && x.name === 'QuotaExceededError') { tila.taynna = true; tila.peru = true; } }
      edistys(ok + ennestaan + puuttuu, lista.length);
    }
  };
  await Promise.all([tyo(), tyo(), tyo()]);
  return { ok, ennestaan, puuttuu };
}
// Napit: lähennys ja loitonnus 3D-maastossa.
function m3dZoom(d) { if (!maastoAuki()) return false; M3D.kartta.easeTo({ zoom: M3D.kartta.getZoom() + d, duration: 300 }); return true; }
