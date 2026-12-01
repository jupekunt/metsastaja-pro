// Metsästäjä Pron käyttöliittymä: jahdin tallennus, karttamerkinnät, metsästysalueet, saaliit ja havainnot.
// Karttamoottori (myös kompassi ja 3D-kallistus), tallennus (IndexedDB), lomake, paikannus, sää ja sadetutka ovat tiedostossa pohja.js. Kaikki tieto pysyy tämän laitteen selaimessa.
'use strict';
const nopeus = ms => ms * 3.6;                                        // näytetään aina km/h
const km = m => m < 1000 ? Math.round(m) + ' m' : n(m / 1000, m < 10000 ? 2 : 1) + ' km';
const uusiId = () => 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const tuuliVari = v => v < 4 ? '#1f8a4c' : v < 8 ? '#0b7a8f' : v < 11 ? '#c77700' : v < 14 ? '#e8590c' : '#c0392b';
// Karttamerkintöjen lajit: [nimi, väri, kirjain]
const MERKIT = { passi: ['Passipaikka', '#c0392b', 'P'], torni: ['Ampumatorni tai -lava', '#8e44ad', 'T'], ruokinta: ['Ruokintapaikka', '#1f8a4c', 'R'], nuolukivi: ['Nuolukivi', '#0b7a8f', 'N'],
  kamera: ['Riistakamera', '#34495e', 'K'], jaljet: ['Jäljet tai makuupaikka', '#b26a00', 'J'], auto: ['Auto tai kokoontumispaikka', '#1565c0', 'A'], muu: ['Muu merkintä', '#6b7780', '•'] };
const merkkiAvain = nimi => Object.keys(MERKIT).find(k => MERKIT[k][0] === nimi) || 'muu';
const LAJIT = ['Hirvi', 'Valkohäntäpeura', 'Metsäkauris', 'Kuusipeura', 'Villisika', 'Karhu', 'Metsäjänis', 'Rusakko', 'Kettu', 'Supikoira', 'Mäyrä', 'Näätä', 'Minkki', 'Majava',
  'Metso', 'Teeri', 'Pyy', 'Riekko', 'Fasaani', 'Sepelkyyhky', 'Sinisorsa', 'Tavi', 'Telkkä', 'Metsähanhi', 'Merihanhi', 'Kanadanhanhi', 'Varis', 'Muu'];
function uusiTila() {
  return { as: { kartta: 'topo', mmlAvain: '', seuranta: false, tuuli: false, tutka: false, keulaYlos: false, kartta3d: false, korostus: 2, rakennukset: true, tiet3d: true, reitit: true, navTapa: '', rajavaroitus: true, merkitKartalla: true, saaliitKartalla: true },
    merkit: [], alueet: [], saaliit: [], paikat: [], saajono: [], kopio: null, sij: null, nav: null };
}

let T, matkat = [], tal, nakyma = 'kartta', valittu = null, vuosi = String(new Date().getFullYear());
let watchId = null, lukko = null, viimeTalletus = 0, saaKaynnissa = false;
let jalki = null, lk = null, kulku = null, kLive = null, kYksi = null, dv = null;
let napautusCb = null, naytetty = null, piirto = null;      // naytetty = pääkartalla näytettävä vanha jälki, piirto = piirrettävä alue
const lv = { lat: 62.5, lon: 26.0, z: 5.5, seuraa: true, alussa: true };     // päänäkymän kartan tila säilyy välilehteä vaihdettaessa
const gps = { viime: null, virhe: '' };
const talletaT = () => DB.put('kv', T, 'tila');
const vuodelta = (lista, f) => vuosi === 'kaikki' ? lista : lista.filter(x => String(new Date(f(x)).getFullYear()) === vuosi);
const paikkaNyt = () => gps.viime && watchId != null ? [gps.viime.lat, gps.viime.lon] : T.sij || null;
const sogNyt = () => { const f = gps.viime; return !f ? 0 : f.sog != null && !isNaN(f.sog) ? f.sog : tal.viime ? tal.viime.sog || 0 : 0; };

// ---------- jahdin tallennus ----------
function fix(f) {
  gps.viime = f; gps.virhe = '';
  alueTarkista(f);
  tal.syota(f);
  if (tal.tila === 'matka' && f.t - viimeTalletus > 30000) { viimeTalletus = f.t; DB.put('kv', tal.vie(), 'kesken'); }
  paivitaLive();
}
async function tallennaJahti(m) {
  const pts = m.pisteet, a = pts[0], b = pts[pts.length - 1], k = pts[Math.floor(pts.length / 2)];
  const j = { id: 'm' + m.alku, alku: m.alku, loppu: m.loppu, matka: Math.round(m.matka), liike: Math.round(m.liike), max: m.max, katkot: m.katkot,
    a: a ? [a[1], a[2]] : null, b: b ? [b[1], b[2]] : null, k: k ? [k[1], k[2]] : null, nimi: '', huom: '', saa: null, mista: '', minne: '' };
  const al = a && T.alueet.find(x => pisteMonikulmiossa(a[1], a[2], x.p)); if (al) j.nimi = al.nimi;      // jahti nimetään alueen mukaan, jos lähtö oli alueella
  await DB.put('matkat', j); await DB.put('jaljet', pts, j.id); await DB.del('kv', 'kesken');
  matkat = matkat.filter(x => x.id !== j.id); matkat.push(j);
  T.saajono.push(j.id); await talletaT();
  paivitaSaat();
  return j;
}
async function poistaJahdit(idt) {
  for (const id of idt) { await DB.del('matkat', id); await DB.del('jaljet', id); }
  matkat = matkat.filter(m => !idt.includes(m.id)); T.saajono = T.saajono.filter(x => !idt.includes(x)); await talletaT();
}
const jahtiNimi = m => m.nimi || (m.a ? koord(m.a[0], m.a[1]) : 'Jahti');

// ---------- metsästysalueen rajavaroitus ----------
// Jokaisella paikannuksella katsotaan, ollaanko jonkin varoittavan alueen sisällä. Hälytys tulee, kun raja on alle 50 m päässä ja kun raja ylitetään.
const raja = { sisalla: null, lahella: false, teksti: '', ok: false };
function alueTarkista(f) {
  raja.teksti = ''; raja.ok = false;
  const lista = T.as.rajavaroitus ? T.alueet.filter(a => a.varoita && a.p.length >= 3) : [];
  if (!lista.length) { raja.sisalla = null; raja.lahella = false; return; }
  if (f.acc != null && f.acc > 60) return;       // epätarkka sijainti: ei tehdä päätelmiä
  const a = lista.find(x => pisteMonikulmiossa(f.lat, f.lon, x.p));
  if (a) {
    const d = etaisyysReunaan(f.lat, f.lon, a.p);
    if (d < 50 && !raja.lahella) halyta('Alueen ' + a.nimi + ' raja on ' + Math.round(d) + ' metrin päässä.');
    raja.lahella = d < 50 ? true : d > 80 ? false : raja.lahella;
    raja.sisalla = a.id; raja.ok = d >= 100; raja.teksti = d < 100 ? 'Raja ' + Math.round(d / 5) * 5 + ' m' : a.nimi;
  } else {
    if (raja.sisalla) { const ed = T.alueet.find(x => x.id === raja.sisalla); halyta('Ylitit alueen' + (ed ? ' ' + ed.nimi : '') + ' rajan.'); }
    raja.sisalla = null; raja.lahella = false; raja.teksti = 'Alueen ulkopuolella';
  }
}

// ---------- näkymät ----------
function vuosiValinta() {
  const v = new Set([String(new Date().getFullYear())]);
  matkat.forEach(m => v.add(String(new Date(m.alku).getFullYear()))); T.saaliit.forEach(x => v.add(String(new Date(x.aika).getFullYear())));
  return '<select data-c="vuosi">' + [...v].sort().reverse().map(y => '<option' + (y === vuosi ? ' selected' : '') + '>' + y + '</option>').join('') + '<option value="kaikki"' + (vuosi === 'kaikki' ? ' selected' : '') + '>Kaikki</option></select>';
}
const PIN = '<svg viewBox="0 0 24 24"><path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0 1 13 0c0 4.8-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/></svg>';
// Päänäkymä: koko ruudun maastokartta. Päällä nopeus ja kulkusuunta, kartan napit ja jahdin tila.
function nKartta() {
  const palkki = piirto ? '<div class="kreitti" id="kPiirto"><div class="v"><b>Piirrä alueen raja</b><span id="pTeksti"></span></div><button data-a="piirtoKumoa" aria-label="Poista viimeisin piste" title="Poista viimeisin piste">↶</button><button data-a="piirtoValmis" class="on" aria-label="Valmis" title="Valmis">✓</button><button data-a="piirtoPeru" aria-label="Peruuta" title="Peruuta">✕</button></div>'
    : T.nav ? '<div class="kreitti knav" id="kNav"><i class="navnuoli" id="nNuoli"><svg viewBox="0 0 24 24"><path d="M12 2.5l6.5 17.5-6.5-3.8-6.5 3.8z"/></svg></i><div class="v"><b id="nNimi">' + e(T.nav.nimi) + '</b><span id="nTieto"></span></div>' + (T.nav.ajo && T.nav.tapa !== 'reitti' ? '<button data-a="ajoUlkoinen" id="nUlkoinen" aria-label="Avaa reitti Google Mapsissa" title="Avaa reitti Google Mapsissa"><svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg></button>' : '') + '<button data-a="navLopeta" aria-label="Lopeta navigointi" title="Lopeta navigointi">✕</button></div>'
    : naytetty ? '<div class="kreitti" id="kJalki"><div class="v"><b>' + e(naytetty.nimi) + '</b><span>Aiemman jahdin jälki · ' + km(naytetty.matka) + '</span></div><button data-a="jalkiPois" aria-label="Poista jälki kartalta" title="Poista jälki kartalta">✕</button></div>' : '';
  return '<div class="kokok' + (palkki ? ' onreitti' : '') + '"><canvas class="kartta taysi" id="lKartta"></canvas><canvas class="kmerkit3d" id="kMerkit3d" hidden></canvas>' +
    '<div class="kyla"><div class="kmittari"><div class="knop"><b id="kNopeus">–</b><span>km/h</span></div><div class="ksuu"><b id="kSuunta">–</b><span id="kIlmans"></span></div><div class="krajat" id="kRaja" hidden></div></div><button class="ktuuli" id="kTuuli" data-a="tuuliAika" hidden title="Vaihda ennusteen ajankohtaa"><b></b><span></span></button></div>' +
    '<div class="knapit"><button data-a="keskita" id="lKarttaK" aria-label="Keskitä omaan sijaintiin" title="Keskitä omaan sijaintiin">' + KESKITA + '</button>' +
    '<button data-a="kompassi" id="kKompassi" aria-label="Käännä kartta kulkusuuntaan" title="Pohjoinen ylös / kulkusuunta ylös / 3D"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9.6"/><path d="M12 3.6l3.1 8.4H8.9z" fill="#e01b24" stroke="none"/><path d="M12 20.4L8.9 12h6.2z" fill="#9aa7b1" stroke="none"/></svg></button>' +
    '<button data-a="zoom" data-id="1" aria-label="Lähennä">+</button><button data-a="zoom" data-id="-1" aria-label="Loitonna">−</button>' +
    '<button data-a="haku" id="kHakuNappi" aria-label="Hae osoite tai paikka" title="Hae osoite tai paikka"><svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5.5 5.5"/></svg></button>' +
    '<button data-a="merkki" aria-label="Lisää merkintä" title="Lisää merkintä">' + PIN + '</button>' +
    '<button data-a="nav" id="kNavNappi" aria-label="Navigoi kohteeseen" title="Navigoi kohteeseen"><svg viewBox="0 0 24 24"><path d="M12 2.5l6.5 17.5-6.5-3.8-6.5 3.8z"/></svg></button>' +
    '<button data-a="kartat" aria-label="Karttapohja ja tasot" title="Karttapohja ja tasot"><svg viewBox="0 0 24 24"><path d="M12 3l9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5"/></svg></button></div>' +
    '<button class="ktutka" id="kTutka" data-a="tutkaAnim" hidden title="Näytä viimeisen tunnin sadekuvat liikkuvana"><b></b><span></span></button>' +
    '<button class="ktila" id="kTila" data-a="jahtiSivu"></button>' + palkki + '<div class="ktekija"><span id="kTekija">' + kartta().tekija + '</span><span id="kTutkaL" hidden></span><span id="kReititL" hidden> · ' + REITIT_LAHDE + '</span></div></div>';
}
function paivitaLive() {
  const f = gps.viime, m = tal.m, jahdissa = tal.tila === 'matka', paalla = watchId != null, sog = sogNyt();
  if ($('#lKartta')) {
    liveKartta();
    const s = f && paalla && f.cog != null && !isNaN(f.cog) && sog > 0.4 ? f.cog : null;
    $('#kNopeus').textContent = f && paalla ? n(nopeus(sog)) : '–';
    $('#kSuunta').textContent = s != null ? Math.round(s) + '°' : '–';
    $('#kIlmans').textContent = s != null ? ilmansuunta(s) : 'suunta';
    const r = $('#kRaja'); r.hidden = !(paalla && raja.teksti); r.textContent = raja.teksti; r.classList.toggle('ok', raja.ok);
    const t = $('#kTila'); t.className = 'ktila' + (jahdissa ? ' rec' : paalla ? ' odota' : '');
    t.textContent = jahdissa ? 'Jahti käynnissä · ' + km(m.matka) + ' · ' + kesto(((f ? f.t : Date.now()) - m.alku) / 1000) : paalla ? 'GPS päällä · aloita jahti' : (gps.virhe ? 'Sijaintia ei saada' : 'GPS ei ole päällä');
    const pt = $('#pTeksti'); if (pt && piirto) pt.textContent = 'Napauta rajan kulmapisteet kartalle · ' + piirto.p.length + (piirto.p.length === 1 ? ' piste' : ' pistettä') + (piirto.p.length >= 3 ? ' · ' + n(alueMitat(piirto.p).ha) + ' ha' : '');
    navPaivita();
    m3dPaivita();      // 3D-maasto (maasto3d.js), kun 3D ja Maanmittauslaitoksen avain ovat käytössä
  }
  if (!$('#lTila')) return;
  $('#lPallo').className = 'pallo' + (jahdissa ? ' rec' : paalla ? ' odota' : '');
  $('#lTila').textContent = jahdissa ? 'Jahti käynnissä' : paalla ? 'GPS päällä' : 'GPS ei ole päällä';
  $('#lSelite').textContent = jahdissa ? 'Alkoi klo ' + klo(m.alku) + '. Jälki tallentuu, kunnes lopetat jahdin. Pidä sovellus auki ja näyttö päällä.' : 'Aloita jahti, niin kuljettu reitti, matka ja aika tallentuvat lokiin.';
  $('#lNopeus').textContent = f && paalla ? n(nopeus(sog)) : '–';
  $('#lMatka').textContent = jahdissa ? n(m.matka / 1000, 2) : '–';
  $('#lAika').textContent = jahdissa ? kesto(((f ? f.t : Date.now()) - m.alku) / 1000) : '–';
  $('#lLiike').textContent = jahdissa ? kesto(m.liike) : '–';
  const tunnus = jahdissa ? 'm' : paalla ? 'p' : 'e';
  if ($('#lNapit').dataset.t !== tunnus) {
    $('#lNapit').dataset.t = tunnus;
    $('#lNapit').innerHTML = jahdissa ? '<button class="nappi paa leva" data-a="lopeta">Lopeta jahti</button>'
      : '<button class="nappi paa" data-a="aloita">Aloita jahti</button>' + (paalla ? '<button class="nappi" data-a="seurantaPois">Sammuta GPS</button>' : '<button class="nappi" data-a="seuranta">Käynnistä GPS</button>');
  }
  $('#lGps').textContent = gps.virhe || (!paalla ? 'Jahdin tallennus käyttää puhelimen GPS:ää ja pitää näytön päällä.' : f ? 'GPS ±' + Math.round(f.acc || 0) + ' m · ' + koord(f.lat, f.lon) : 'Haetaan sijaintia…');
}
function aurinkoKortti() {
  const p = paikkaNyt(); if (!p) return '<div class="kortti"><h2>Aurinko tänään</h2><div class="pieni">Auringon nousu- ja laskuajat näkyvät, kun sijainti on tiedossa. Käynnistä GPS.</div></div>';
  const a = aurinko(p[0], p[1], Date.now()), k = t => t == null ? '–' : klo(t);
  return '<div class="kortti"><h2>Aurinko tänään</h2><div class="aurinko"><div><b>' + k(a.hamaraAlku) + '</b><span>hämärä alkaa</span></div><div><b>' + k(a.nousu) + '</b><span>nousee</span></div><div><b>' + k(a.lasku) + '</b><span>laskee</span></div><div><b>' + k(a.hamaraLoppu) + '</b><span>hämärä päättyy</span></div></div>' +
    '<div class="pieni" style="margin-top:8px">' + (a.nousu == null ? 'Aurinko ei tänään nouse tai laske tällä paikalla. ' : '') + 'Laskettu sijainnille ' + koord(p[0], p[1]) + ', tarkkuus pari minuuttia. Hämärä = aurinko alle 6° horisontin alla. Sallitut metsästysajat ja ampumisen edellytykset tarkistat itse voimassa olevista säädöksistä.</div></div>';
}
function nJahti() {
  return '<div class="kortti"><div class="tila"><span class="pallo" id="lPallo"></span><span id="lTila"></span></div><div class="pieni" id="lSelite"></div>' +
    '<div class="luvut live"><div class="luku nop"><b id="lMatka">–</b><span>km</span></div><div class="luku"><b id="lAika">–</b><span>kesto</span></div><div class="luku"><b id="lLiike">–</b><span>liikkeellä</span></div><div class="luku"><b id="lNopeus">–</b><span>km/h</span></div></div>' +
    '<div class="napit" id="lNapit"></div><div class="pieni" id="lGps" style="margin-top:8px"></div></div>' +
    '<div class="kortti"><h2>Kirjaa</h2><div class="napit isot"><button class="nappi paa" data-a="saalis" data-id="uusi-saalis">Saalis</button><button class="nappi" data-a="saalis" data-id="uusi-havainto">Havainto</button><button class="nappi" data-a="merkki">Merkintä kartalle</button></div>' +
    '<div class="pieni" style="margin-top:8px">Kirjaukseen tallentuu nykyinen sijainti ja kellonaika.</div></div>' + aurinkoKortti();
}
function nLoki() {
  const lista = vuodelta(matkat, m => m.alku).sort((a, b) => b.alku - a.alku);
  const matka = lista.reduce((a, m) => a + m.matka, 0), aika = lista.reduce((a, m) => a + (m.loppu - m.alku) / 1000, 0);
  return '<div class="otsrivi"><h2>Jahdit</h2>' + vuosiValinta() + '</div>' +
    '<div class="kortti"><div class="luvut"><div class="luku"><b>' + lista.length + '</b><span>jahtia</span></div><div class="luku"><b>' + n(matka / 1000) + '</b><span>km</span></div><div class="luku"><b>' + n(aika / 3600) + '</b><span>tuntia</span></div></div></div>' +
    '<div class="kortti">' + (lista.length ? lista.map(m => { const s = T.saaliit.filter(x => x.jahti === m.id && x.tyyppi === 'saalis').reduce((a, x) => a + (x.maara || 1), 0);
      return '<div class="rivi" data-a="avaa" data-id="' + m.id + '"><div class="v"><b>' + e(jahtiNimi(m)) + '</b><span class="pieni">' + pvm(m.alku) + ' klo ' + klo(m.alku) + (s ? ' · saalis ' + s : '') + (m.saa ? ' · ' + e(saaTeksti(m.saa)) : '') + '</span></div><div class="o"><b>' + km(m.matka) + '</b><span class="pieni">' + kesto((m.loppu - m.alku) / 1000) + '</span></div></div>'; }).join('')
      : '<div class="tyhja">Ei vielä jahteja. Aloita jahti Jahti-välilehdeltä.</div>') + '</div>';
}
function nYksi() {
  const m = matkat.find(x => x.id === valittu); if (!m) { nakyma = 'loki'; return nLoki(); }
  const s = m.saa, jonossa = T.saajono.includes(m.id), omat = T.saaliit.filter(x => x.jahti === m.id);
  return '<div class="otsrivi"><button class="nappi pien" data-a="takaisin">‹ Jahdit</button><span class="pieni">' + pvm(m.alku) + '</span></div>' +
    '<div class="kortti"><h2>' + e(jahtiNimi(m)) + '</h2>' +
    '<div class="luvut"><div class="luku"><b>' + n(m.matka / 1000, 2) + '</b><span>km</span></div><div class="luku"><b>' + kesto((m.loppu - m.alku) / 1000) + '</b><span>klo ' + klo(m.alku) + '–' + klo(m.loppu) + '</span></div><div class="luku"><b>' + kesto(m.liike) + '</b><span>liikkeellä</span></div><div class="luku"><b>' + (m.liike ? n(nopeus(m.matka / m.liike)) : '–') + '</b><span>km/h liikkeellä</span></div></div>' +
    (m.katkot ? '<p class="pieni">GPS-seurannassa oli ' + m.katkot + ' katkoa, joten matka voi olla todellista lyhyempi.</p>' : '') +
    (m.huom ? '<p>' + e(m.huom).replace(/\n/g, '<br>') + '</p>' : '') + '</div>' +
    (m.a ? '<div class="kortti"><div class="karttak"><canvas class="kartta" id="kartta"></canvas><div class="knapit"><button data-a="keskita" aria-label="Näytä koko jälki" title="Näytä koko jälki">' + KESKITA + '</button><button data-a="zoom" data-id="1" aria-label="Lähennä">+</button><button data-a="zoom" data-id="-1" aria-label="Loitonna">−</button></div></div><div class="pieni" style="margin-top:6px">' + kartta().tekija + '</div>' +
      '<div class="napit" style="margin-top:8px"><button class="nappi" data-a="jalkiKartalle">Näytä jälki pääkartalla</button></div></div>' +
      '<div class="kortti"><h2>Nopeus jahdin aikana (km/h)</h2><canvas class="kayra" id="kayra"></canvas></div>' : '') +
    '<div class="kortti"><h2>Saaliit ja havainnot (' + omat.length + ')</h2>' + (omat.length ? omat.map(saalisRivi).join('') : '<div class="pieni">Tämän jahdin aikana ei kirjattu saaliita tai havaintoja.</div>') + '</div>' +
    '<div class="kortti"><h2>Sää jahdin aikana</h2>' + (s ? '<div class="luvut"><div class="luku"><b>' + n(s.tuuli) + '</b><span>tuuli m/s ' + ilmansuunta(s.suunta) + '</span></div><div class="luku"><b>' + n(s.puuska) + '</b><span>puuskat m/s</span></div><div class="luku"><b>' + n(s.lampo) + '</b><span>°C</span></div><div class="luku"><b>' + n(s.sade) + '</b><span>sade mm</span></div></div><div class="pieni" style="margin-top:8px">Säämallin arvio jahdin keskikohdasta (Open-Meteo), ei mittaus.</div>'
      : '<div class="pieni">' + (jonossa ? 'Sää haetaan, kun verkkoyhteys on käytössä.' : 'Säätä ei ole haettu.') + '</div>') +
    '<div class="napit"><button class="nappi pien" data-a="saaUudelleen">Hae sää uudelleen</button></div></div>' +
    '<div class="napit"><button class="nappi paa" data-a="muokkaaJahti">Muokkaa</button>' + (m.a ? '<button class="nappi" data-a="gpx">Vie GPX</button>' : '') + '<button class="nappi vaara" data-a="poistaJahti">Poista jahti</button></div>';
}
const saalisRivi = x => '<div class="rivi" data-a="saalis" data-id="' + x.id + '"><span class="lajimerkki" style="background:' + (x.tyyppi === 'saalis' ? '#c0392b' : '#1565c0') + '">' + (x.tyyppi === 'saalis' ? 'S' : 'H') + '</span><div class="v"><b>' + e(x.laji) + (x.maara > 1 ? ' × ' + x.maara : '') + '</b><span class="pieni">' + pvm(x.aika) + ' klo ' + klo(x.aika) +
  [x.sukupuoli, x.ika, x.paino ? n(x.paino) + ' kg' : '', x.huom].filter(v => v && v !== '–').map(v => ' · ' + e(v)).join('') + '</span></div><div class="o"><span class="pieni">' + (x.tyyppi === 'saalis' ? 'saalis' : 'havainto') + (x.lat != null ? '<br>paikka tallessa' : '') + '</span></div></div>';
function nSaaliit() {
  const lista = vuodelta(T.saaliit, x => x.aika).sort((a, b) => b.aika - a.aika), til = lajiTilasto(lista), suurin = Math.max(1, ...til.map(t => t.saalis + t.havainto));
  const sa = lista.filter(x => x.tyyppi === 'saalis').reduce((a, x) => a + (x.maara || 1), 0), ha = lista.filter(x => x.tyyppi !== 'saalis').reduce((a, x) => a + (x.maara || 1), 0);
  return '<div class="otsrivi"><h2>Saaliit ja havainnot</h2>' + vuosiValinta() + '</div>' +
    '<div class="kortti"><div class="luvut"><div class="luku"><b>' + sa + '</b><span>saalista</span></div><div class="luku"><b>' + ha + '</b><span>havaittua eläintä</span></div><div class="luku"><b>' + til.length + '</b><span>lajia</span></div></div>' +
    '<div class="napit" style="margin-top:12px"><button class="nappi paa" data-a="saalis" data-id="uusi-saalis">Kirjaa saalis</button><button class="nappi" data-a="saalis" data-id="uusi-havainto">Kirjaa havainto</button></div></div>' +
    (til.length ? '<div class="kortti"><h2>Lajeittain</h2><div class="palkit">' + til.map(t => '<div class="palkki"><b>' + e(t.laji) + '</b><i style="width:' + Math.round((t.saalis + t.havainto) / suurin * 100) + '%"></i><span>' + t.saalis + ' saalista · ' + t.havainto + ' havaittu</span></div>').join('') + '</div></div>' : '') +
    '<div class="kortti">' + (lista.length ? lista.map(saalisRivi).join('') : '<div class="tyhja">Ei kirjauksia tältä vuodelta.</div>') + '</div>' +
    (lista.length ? '<div class="napit"><button class="nappi" data-a="csv">Vie taulukkoon (CSV)</button></div>' : '');
}
const kopioVanha = () => (matkat.length || T.saaliit.length || T.merkit.length || T.alueet.length) && (!T.kopio || Date.now() - T.kopio > 30 * 864e5);
function nLisaa() {
  const vanha = kopioVanha(), K = kartta();
  return '<div class="kortti"><h2>Sijainti (GPS)</h2><div class="pieni" id="gpsTila"></div><div class="napit"><button class="nappi paa" data-a="gpsLupa">Pyydä sijaintilupa ja käynnistä GPS</button></div>' +
    '<div class="pieni">Jos puhelin ei kysy lupaa tai lupa on estetty, salli sijainti puhelimen asetuksista ja paina nappia uudelleen. <b>iPhone ja iPad:</b> Asetukset → Tietosuoja ja suojaus → Sijaintipalvelut päälle → Safari-sivustot → "Kysy" tai "Appia käytettäessä" ja Tarkka sijainti päälle. <b>Android:</b> Asetukset → Sijainti päälle; Chromessa osoiterivin lukko → Käyttöoikeudet → Sijainti → Salli. Valikoiden nimet vaihtelevat hieman laitteen ja version mukaan.</div></div>' +
    '<div class="kortti"><h2>Karttapohja</h2><label class="kytkin"><span>Kartta</span><select data-c="kartta">' + Object.values(KARTAT).map(k => '<option value="' + k.id + '"' + (k === K ? ' selected' : '') + (k.vaatiiAvaimen && !T.as.mmlAvain ? ' disabled' : '') + '>' + k.nimi + (k.vaatiiAvaimen && !T.as.mmlAvain ? ' – vaatii avaimen' : '') + '</option>').join('') + '</select></label>' +
    '<div class="rivi" data-a="mmlAvain"><div class="v"><b>Maanmittauslaitoksen API-avain</b><span class="pieni">' + (T.as.mmlAvain ? 'Avain on tallennettu tälle laitteelle (' + T.as.mmlAvain.length + ' merkkiä).' : 'Ei asetettu. Avaimella saat käyttöön Maanmittauslaitoksen maastokartan ja ilmakuvan, 3D-maaston korkeuserot (kompassinapin 3D) sekä karttojen latauksen talteen.') + '</span></div><span class="pieni">' + (T.as.mmlAvain ? 'Vaihda' : 'Aseta') + '</span></div>' +
    '<div class="pieni">Ilman avainta käytössä on OpenTopoMap-maastokartta ja OpenStreetMap. Maanmittauslaitoksen avain on maksuton: se luodaan Maanmittauslaitoksen OmaTili-palvelussa (kohta API-avain), ja liitetään tähän. Avain tallentuu vain tälle laitteelle ja varmuuskopioon.</div></div>' +
    '<div class="kortti"><h2>Metsästysalueet</h2>' + (T.alueet.length ? T.alueet.map(a => { const mi = alueMitat(a.p); return '<div class="rivi" data-a="alue" data-id="' + a.id + '"><div class="v"><b>' + e(a.nimi) + '</b><span class="pieni">' + n(mi.ha) + ' ha · rajaa ' + km(mi.piiri) + (a.varoita ? ' · rajavaroitus päällä' : '') + '</span></div><span class="pieni">Muokkaa</span></div>'; }).join('') : '<div class="pieni">Ei alueita. Piirrä seuran tai oman metsästysalueen raja kartalle, niin sovellus näyttää sen ja varoittaa rajan lähestyessä.</div>') +
    '<label class="kytkin"><span>Varoita alueen rajasta<br><span class="pieni">Värinä ja äänimerkki, kun raja on alle 50 m päässä ja kun ylität sen.</span></span><input type="checkbox" data-c="rajavaroitus"' + (T.as.rajavaroitus ? ' checked' : '') + '></label>' +
    '<div class="napit"><button class="nappi paa" data-a="alueUusi">Piirrä uusi alue kartalle</button></div>' +
    '<div class="pieni">Raja on itse piirtämäsi, ja GPS:n tarkkuus on metsässä usein 5–20 m. Todellinen raja on maastossa ja sopimuksissa – jätä rajaan reilu väli.</div></div>' +
    '<div class="kortti"><h2>Karttamerkinnät (' + T.merkit.length + ')</h2>' + (T.merkit.length ? '<div class="plista">' + T.merkit.map(m => '<div class="rivi" data-a="merkkiMuokkaa" data-id="' + m.id + '"><span class="lajimerkki" style="background:' + MERKIT[m.laji][1] + '">' + MERKIT[m.laji][2] + '</span><div class="v"><b>' + e(m.nimi || MERKIT[m.laji][0]) + '</b><span class="pieni">' + e(MERKIT[m.laji][0]) + ' · ' + koord(m.lat, m.lon) + '</span></div></div>').join('') + '</div>'
      : '<div class="pieni">Ei merkintöjä. Lisää passipaikat, tornit, ruokintapaikat ja muut kohteet kartan merkintänapista.</div>') + '</div>' +
    '<div class="kortti"><h2>Kartat ilman verkkoa</h2><div class="pieni">Katsomasi kartta-alueet tallentuvat laitteelle itsestään ja näkyvät sen jälkeen ilman verkkoa. Kokonaisen alueen voi ladata talteen etukäteen Maanmittauslaitoksen kartoista (kartan tasonappi → Lataa näkyvä alue). <span id="karttaTila"></span></div><div class="napit"><button class="nappi vaara" data-a="tyhjennaKartat">Poista tallennetut kartat</button></div></div>' +
    osKortti() +
    '<div class="kortti"><h2>Varmuuskopio</h2><div class="pieni">Tiedot ovat vain tämän laitteen selaimessa. Jos selaimen tiedot tyhjennetään tai puhelin vaihtuu, ne häviävät – vie kopio talteen säännöllisesti.' + (T.kopio ? ' Viimeisin kopio ' + pvm(T.kopio) + '.' : ' Kopiota ei ole vielä otettu.') + (vanha ? ' <b>Ota uusi kopio.</b>' : '') + '</div>' +
    '<div class="napit"><button class="nappi paa" data-a="vie">Vie varmuuskopio</button><button class="nappi" data-a="tuo">Palauta kopiosta</button></div><input type="file" id="tuoTiedosto" accept=".json,application/json" hidden></div>' +
    (T.saajono.length ? '<div class="kortti"><h2>Sää</h2><div class="pieni">' + T.saajono.length + ' jahdin sää odottaa verkkoyhteyttä.</div><div class="napit"><button class="nappi" data-a="saaNyt">Hae nyt</button></div></div>' : '') +
    '<div class="kortti"><h2>Hyvä tietää</h2><div class="pieni">Jahdin tallennus toimii vain, kun sovellus on auki ja näyttö päällä; sovellus pitää näytön päällä itse. Karttapohja haetaan valitusta karttapalvelusta ja sää Open-Meteosta noin kilometrin tarkkuuteen pyöristetyllä sijainnilla, jolloin palvelu näkee, mitä aluetta katsot. Osoitehaun hakusana lähtee OpenStreetMapin hakupalveluihin (Nominatim, Photon), paitsi kun osoite löytyy laitteelle ladatuista osoitteista; ajoreittiä laskettaessa oma sijainti ja kohde lähtevät reitityspalveluun (OSRM). Muuta tietoa laitteelta ei lähde. Sovellus on muistiinpanojen ja suunnistuksen apu: se ei korvaa karttaa ja kompassia, eikä se tiedä metsästysaikoja, lupia tai alueiden todellisia rajoja.</div></div>';
}
function merkit() {
  $('#lisaaMerkki').textContent = kopioVanha() ? '!' : '';
  $('#verkko').textContent = navigator.onLine ? '' : 'ei verkkoa';
}
function piirra() {
  const f = { kartta: nKartta, jahti: nJahti, loki: nLoki, yksi: nYksi, saaliit: nSaaliit, lisaa: nLisaa }[nakyma] || nKartta;
  $('#sisalto').classList.toggle('taysi', nakyma === 'kartta');
  document.documentElement.style.setProperty('--ylak', $('#yla').offsetHeight + 'px');
  $('#sisalto').innerHTML = f();
  document.querySelectorAll('#valikko button').forEach(b => b.classList.toggle('on', b.dataset.n === (nakyma === 'yksi' ? 'loki' : nakyma)));
  merkit();
  lk = null; paivitaLive();
  if (nakyma === 'yksi' && $('#kartta')) DB.get('jaljet', valittu).then(p => { if (!p || !p.length || !$('#kartta')) return; jalki = p; const uusi = !dv; if (uusi) dv = { lat: 0, lon: 0, z: 10, seuraa: false }; kYksi = new Kartta($('#kartta'), dv); kYksi.pts = p; if (uusi) kYksi.sovita(p); kYksi.piirra(); if ($('#kayra') && p.length > 1) piirraKayra($('#kayra'), p); });
  if (nakyma === 'lisaa') { paivitaKarttaTila(); paivitaGpsTila(); osKorttiPaivita(); }
}

// ---------- karttapohjat ----------
// Maanmittauslaitoksen kartat vaativat käyttäjän oman API-avaimen. Ilman avainta käytössä ovat OpenTopoMap ja OpenStreetMap.
// talteen = katsotut palat tallennetaan laitteelle, lataus = kokonaisen alueen saa ladata talteen etukäteen (vain MML: muiden palvelujen käyttöehdot eivät salli massalatausta).
const MML = (taso, paate) => (z, x, y) => 'https://avoin-karttakuva.maanmittauslaitos.fi/avoin/wmts/1.0.0/' + taso + '/default/WGS84_Pseudo-Mercator/' + z + '/' + y + '/' + x + '.' + paate + '?api-key=' + encodeURIComponent(T.as.mmlAvain);
const KARTAT = {
  topo: { id: 'topo', nimi: 'Maastokartta (OpenTopoMap)', maxZ: 17, talteen: true, tekija: 'Kartta © OpenStreetMapin tekijät, SRTM · tyyli © OpenTopoMap (CC BY-SA)', url: (z, x, y) => 'https://tile.opentopomap.org/' + z + '/' + x + '/' + y + '.png' },
  mml: { id: 'mml', nimi: 'Maastokartta (Maanmittauslaitos)', maxZ: 16, talteen: true, lataus: true, vaatiiAvaimen: true, tekija: 'Maastokartta © Maanmittauslaitos, CC BY 4.0', url: MML('maastokartta', 'png') },
  orto: { id: 'orto', nimi: 'Ilmakuva (Maanmittauslaitos)', maxZ: 16, talteen: true, lataus: true, vaatiiAvaimen: true, tekija: 'Ilmakuva © Maanmittauslaitos, CC BY 4.0', url: MML('ortokuva', 'jpg') },
  osm: { id: 'osm', nimi: 'Tiekartta (OpenStreetMap)', maxZ: 18, talteen: false, tekija: 'Kartta © OpenStreetMapin tekijät. Näkyy vain verkossa.', url: (z, x, y) => 'https://tile.openstreetmap.org/' + z + '/' + x + '/' + y + '.png' }
};
const kartta = () => { const K = KARTAT[T.as.kartta] || KARTAT.topo; return K.vaatiiAvaimen && !T.as.mmlAvain ? KARTAT.topo : K; };
const nayttoKartta = () => kartta();      // pohjan karttamoottori kysyy näytettävän kartan tästä (Kippari vaihtaa karttaa alueen mukaan, Metsästäjä ei)
async function lataaLaatat(K, lista, edistys, tila) {
  let i = 0, ok = 0, ennestaan = 0, puuttuu = 0;
  const tyo = async () => {
    while (i < lista.length && !tila.peru) {
      const [z, x, y] = lista[i++], avain = laattaAvain(K) + z + '/' + x + '/' + y;
      try {
        if (await DB.onko('laatat', avain)) ennestaan++;
        else { const b = await haeKuva(K.url(z, x, y), 4, true); if (b) { await DB.put('laatat', b, avain); ok++; } else puuttuu++; }
      } catch (x) { puuttuu++; if (x && x.name === 'QuotaExceededError') { tila.taynna = true; tila.peru = true; } }
      edistys(ok + ennestaan + puuttuu, lista.length);
    }
  };
  await Promise.all([tyo(), tyo(), tyo()]);
  for (const [k, m] of muisti) if (m.ei || m.eiDb) muisti.delete(k);
  return { ok, ennestaan, puuttuu };
}
// Kartta-alueen lataus talteen: päänäkymässä näkyvä alue valitulla tarkkuudella.
const LAATTARAJA = 3000, LAATTAKOKO = 0.04;      // Mt / pala, karkea arvio
function lataaAlueIkkuna() {
  const K = kartta();
  if (!K.lataus) { ilmoita('Alueen voi ladata talteen vain Maanmittauslaitoksen kartoista (vaatii oman avaimen, ks. Lisää). Katsomasi alueet tallentuvat silti itsestään.'); return; }
  if (!kLive) return;
  if (!navigator.onLine) { ilmoita('Lataus vaatii verkkoyhteyden.'); return; }
  const b = nakymaRajat(kLive), d = $('#dlg'), tila = { peru: false };
  // Avaimella ladataan myös 3D-maaston korkeusmalli (tasot 11–13 tai 11–14), jotta 3D-maasto toimii alueella ilman verkkoa.
  const korZ = t => !T.as.mmlAvain ? 0 : t >= 15 ? 14 : 13, korLista = t => korZ(t) ? laattaLista(b, 11, korZ(t)) : [];
  // t = [taso, nimi, kuvaus, palat yhteensä, koko Mt]; korkeusmallin pala on noin 0,1 Mt (mitattu 2026-11-29: 97 kt), karttapala LAATTAKOKO
  const tasot = [[13, 'Yleiskuva', 'tiet, vesistöt ja pellot'], [15, 'Tarkka', 'polut, ojat ja korkeuskäyrät'], [16, 'Tarkin', 'kaikki yksityiskohdat']].map(t => { const p = laattaLista(b, 10, t[0]).length, k = korLista(t[0]).length; return t.concat(p + k, p * LAATTAKOKO + k * 0.1); });
  d.innerHTML = '<form method="dialog"><h3>Lataa kartta talteen</h3><div class="pieni">Talteen ladataan kartalla nyt näkyvä alue (' + e(K.nimi) + (T.as.mmlAvain ? ' ja 3D-maaston korkeusmalli' : '') + '), ja se näkyy sen jälkeen ilman verkkoa. Loitonna tai siirrä karttaa ensin, jos haluat eri alueen. Koot ovat arvioita.</div>' +
    tasot.map(t => '<label class="cb"><input type="radio" name="taso" value="' + t[0] + '"' + (t[3] > LAATTARAJA ? ' disabled' : '') + '><span><b>' + t[1] + '</b> – ' + t[2] + '<br><span class="pieni">' + (t[3] > LAATTARAJA ? 'liian suuri alue (' + t[3] + ' palaa) – lähennä karttaa' : t[3] + ' palaa, noin ' + Math.max(1, Math.round(t[4])) + ' Mt') + '</span></span></label>').join('') +
    '<progress id="lEd" value="0" max="1" hidden></progress><div class="pieni" id="lTeksti"></div>' +
    '<div class="napit"><button type="button" class="nappi" id="lPeru">Sulje</button><button type="button" class="nappi paa" id="lOk">Lataa</button></div></form>';
  const eka = [...d.querySelectorAll('input[name=taso]')].filter(x => !x.disabled); if (eka.length) eka[Math.min(1, eka.length - 1)].checked = true; else d.querySelector('#lOk').disabled = true;
  d.querySelector('#lPeru').onclick = () => { tila.peru = true; d.close(); };
  d.querySelector('#lOk').onclick = async () => {
    const valinta = d.querySelector('input[name=taso]:checked'); if (!valinta) return;
    const lista = laattaLista(b, 10, +valinta.value), ed = d.querySelector('#lEd'), tx = d.querySelector('#lTeksti');
    d.querySelector('#lOk').disabled = true; d.querySelectorAll('input[name=taso]').forEach(x => x.disabled = true); d.querySelector('#lPeru').textContent = 'Keskeytä'; ed.hidden = false;
    try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (x) { }
    const r = await lataaLaatat(K, lista, (k, kaikki) => { ed.value = k / kaikki; tx.textContent = 'Kartta: ' + k + ' / ' + kaikki + ' palaa'; }, tila);
    let rk = null; const kl = korLista(+valinta.value);
    if (kl.length && !tila.peru) {
      try { await m3dKirjastot(); rk = await lataaKorkeudet(kl, (k, kaikki) => { ed.value = k / kaikki; tx.textContent = '3D-maaston korkeusmalli: ' + k + ' / ' + kaikki + ' palaa'; }, tila); } catch (x) { rk = { ok: 0, ennestaan: 0, puuttuu: kl.length }; }
    }
    if (!d.contains(tx)) { karttaUudelleen(); return; }
    tx.textContent = (tila.taynna ? 'Laitteen tallennustila loppui kesken. ' : tila.peru ? 'Keskeytetty. ' : 'Valmis. ') + 'Kartta: ladattu ' + r.ok + ', ennestään tallessa ' + r.ennestaan + (r.puuttuu ? ', ei saatu ' + r.puuttuu + ' (tarkista avain ja yhteys)' : '') + '.' +
      (rk ? ' Korkeusmalli: ladattu ' + rk.ok + ', ennestään tallessa ' + rk.ennestaan + (rk.puuttuu ? ', ei saatu ' + rk.puuttuu : '') + '.' : '');
    d.querySelector('#lPeru').textContent = 'Sulje'; karttaUudelleen();
  };
  d.showModal();
}
async function paivitaKarttaTila() {
  const el = $('#karttaTila'); if (!el) return;
  let teksti = 'Tallessa ' + await DB.maara('laatat') + ' karttapalaa';
  try { const s = await navigator.storage.estimate(); if (s && s.usage) teksti += ' · sovelluksen tiedot yhteensä noin ' + Math.max(1, Math.round(s.usage / 1048576)) + ' Mt'; } catch (x) { }
  if ($('#karttaTila')) $('#karttaTila').textContent = teksti + '.';
}

// ---------- kartan päälle piirrettävät tiedot ----------
function lisatAjasta() { if (!T.as.tuuli && !T.as.tutka) return; clearTimeout(lisa.ajastin); lisa.ajastin = setTimeout(lisatPaivita, 1200); }
function lisatPaivita() {
  if (nakyma !== 'kartta' || !kLive || !kLive.cv.isConnected || !navigator.onLine) return;
  if (T.as.tuuli && (!lisa.tuuli || Date.now() - lisa.tuuli.aika > 30 * 60000 || siirtynyt(lisa.tuuli.nakyma)) && !(lisa.tuuliVirhe && Date.now() - lisa.tuuliVirhe < 30000)) tuuliHae();
  if (T.as.tutka && Date.now() - tutka.aika > 150000 && !(tutka.virhe && Date.now() - tutka.virhe < 30000)) tutkaHae();
}
// Piirtää alueet, jäljet, merkinnät, saaliit ja tuulen sekä kirjaa napautettavat kohteet (lisa.osumat).
// ---------- navigointi kohteeseen ----------
// T.nav = {lat, lon, nimi, perilla}: kohde säilyy, kunnes navigointi lopetetaan (myös sovelluksen uudelleenkäynnistyksen yli).
// Opastus on suora suunta ja etäisyys kohteeseen: maastossa ei ole reititystä, joten viiva kulkee suoraan esteiden yli.
const NAV_PERILLA = 25;            // m: GPS:n tarkkuus on metsässä usein 5–20 m
const NAV_NOPEUS = 3 / 3.6;        // m/s: kävely maastossa, tuloajan karkea arvio
const navPaikka = () => { const f = gps.viime; return f && watchId != null ? [f.lat, f.lon, true] : T.sij ? [T.sij[0], T.sij[1], false] : null; };
// Suunta kulkusuuntaan nähden sanoina, kun liikutaan (kulkusuunta tiedossa), muuten null.
function navSuhde(s) {
  const f = gps.viime; if (kulku == null || !f || watchId == null || sogNyt() < 0.4) return null;
  const ero = ((s - kulku) % 360 + 540) % 360 - 180, a = Math.abs(Math.round(ero));
  return a <= 15 ? 'suoraan edessä' : a >= 150 ? 'takanasi' : (ero > 0 ? 'oikealla ' : 'vasemmalla ') + a + '°';
}
// k.tapa: 'auto' | 'kavely' | 'pyora' = reitti lasketaan OSRM:llä, 'reitti' = valmis reitti (k.reitti = {p, matka, kesto, id}), muuten suora suunta.
// Vanha muoto k.ajo = true tarkoittaa autoa.
function navAloita(k) {
  const tapa = k.tapa || (k.ajo ? 'auto' : null);
  T.nav = { lat: +k.lat.toFixed(6), lon: +k.lon.toFixed(6), nimi: k.nimi || 'Kohde', perilla: false };
  if (tapa) { T.nav.tapa = tapa; T.nav.ajo = tapa === 'reitti' ? Object.assign({ ask: [], aika: Date.now() }, k.reitti) : {}; }
  ajoTila.kum = null; ajoTila.sivuun = 0; ajoTila.yritys = 0; talletaT();
  if (watchId == null) seurantaPaalle(true);
  const p = navPaikka(); nakyma = 'kartta'; if (p) lv.seuraa = true; piirra();
  ilmoita((tapa ? TAPA_NIMI[tapa] + ': ' : 'Navigointi: ') + T.nav.nimi + (p ? ' · ' + km(etaisyys(p[0], p[1], T.nav.lat, T.nav.lon)) + (tapa ? ' linnuntietä' : '') : ' · odotetaan sijaintia'));
  if (tapa && tapa !== 'reitti' && p) ajoLaske(p);
}

// ---------- ajoreitti autolla omassa kartassa ----------
// Reitti lasketaan OSRM:n julkisella palvelimella (OpenStreetMapin tiet, ei avainta, kokeilukäyttöön tarkoitettu). T.nav.ajo = {p: [[lat, lon]…], ask: [{i, teksti}], matka, kesto}
// tallentuu laitteelle, joten kerran laskettu reitti näkyy ilman verkkoakin. Kun tie loppuu, opastus jatkuu suorana suuntana kohteeseen (kävely).
// Kävely ja pyöräily: FOSSGIS-yhdistyksen OSRM-palvelin (OpenStreetMapin polut, metsäautotiet ja pyörätiet, ei avainta, CORS *).
const AJO_PALVELUT = { auto: 'https://router.project-osrm.org/route/v1/driving/', kavely: 'https://routing.openstreetmap.de/routed-foot/route/v1/driving/', pyora: 'https://routing.openstreetmap.de/routed-bike/route/v1/driving/' };
const TAPA_NIMI = { auto: 'Ajoreitti', kavely: 'Kävelyreitti', pyora: 'Pyöräreitti', reitti: 'Reitti' };
const navTapa = k => k && k.ajo ? k.tapa || 'auto' : null;
const AJO_SIVUUN = 50;            // m reitistä: sen yli kahdesti peräkkäin → uusi reitti
const AJO_TIEN_PAA = 30;          // m reitin loppuun: siitä eteenpäin kävellen
const ajoTila = { haku: false, yritys: 0, sivuun: 0, kum: null, kumP: null, virhe: '' };
const AJO_SUUNTA = { left: 'vasemmalle', right: 'oikealle', 'slight left': 'loivasti vasemmalle', 'slight right': 'loivasti oikealle', 'sharp left': 'jyrkästi vasemmalle', 'sharp right': 'jyrkästi oikealle', straight: 'suoraan' };
// OSRM:n ajo-ohje suomeksi; null = ei näytetä (lähtö, perillä – jäljellä oleva matka kertoo sen –, tien nimen vaihtuminen, suoraan jatkaminen)
function ajoOhje(st) {
  const m = st.maneuver || {}, t = m.type, mod = m.modifier, s = AJO_SUUNTA[mod] || '', tie = st.name ? ': ' + st.name : '';
  if (t === 'depart' || t === 'arrive' || t === 'exit roundabout' || t === 'exit rotary' || t === 'new name' || t === 'notification' || ((t === 'continue' || t === 'turn') && mod === 'straight')) return null;
  if (mod === 'uturn') return 'Tee U-käännös' + tie;
  if (t === 'roundabout' || t === 'rotary' || t === 'roundabout turn') return 'Liikenneympyrässä ' + (m.exit ? m.exit + '. liittymästä ulos' : 'ulos') + tie;
  if (t === 'fork') return 'Pidä ' + (/left/.test(mod) ? 'vasemmalla' : 'oikealla') + tie;
  if (t === 'merge') return 'Liity tielle' + tie;
  if (t === 'end of road') return 'Tien päässä ' + s + tie;
  if (t === 'off ramp') return 'Liittymästä ' + s + tie;
  if (t === 'on ramp') return 'Rampille ' + s + tie;
  if (t === 'continue') return 'Jatka ' + s + tie;
  return 'Käänny ' + s + tie;
}
// Hakee reitin paikasta p kohteeseen. Liikkeellä annetaan kulkusuunta, ettei reitti ala U-käännöksellä.
async function ajoLaske(p) {
  const k = T.nav, tapa = navTapa(k); if (!tapa || tapa === 'reitti' || ajoTila.haku) return;      // valmista reittiä ei lasketa uudelleen
  if (!navigator.onLine) { ajoTila.virhe = 'Ei verkkoyhteyttä – reittiä ei voi laskea.'; return; }
  ajoTila.haku = true; ajoTila.yritys = Date.now(); ajoTila.virhe = '';
  const suunta = tapa === 'auto' && kulku != null && sogNyt() > 2 ? '&bearings=' + Math.round(kulku) + ',60;' : '';
  const ohj = new AbortController(), ajastin = setTimeout(() => ohj.abort(), 15000);
  try {
    const r = await fetch(AJO_PALVELUT[tapa] + p[1].toFixed(6) + ',' + p[0].toFixed(6) + ';' + k.lon + ',' + k.lat + '?overview=full&geometries=geojson&steps=true' + suunta, { signal: ohj.signal });
    const j = await r.json();
    if (!r.ok || j.code !== 'Ok' || !j.routes || !j.routes.length) throw new Error(j.message || j.code || 'HTTP ' + r.status);
    if (T.nav !== k) return;      // navigointi vaihtui haun aikana
    const ro = j.routes[0], pts = ro.geometry.coordinates.map(c => [+c[1].toFixed(6), +c[0].toFixed(6)]), ask = [];
    let i = 0;
    for (const st of ro.legs[0].steps) {
      const ml = st.maneuver.location; let paras = i, pd = Infinity;
      for (let j2 = i; j2 < pts.length; j2++) { const d = Math.abs(pts[j2][0] - ml[1]) + Math.abs(pts[j2][1] - ml[0]); if (d < pd) { pd = d; paras = j2; } if (d < 1e-6) break; }
      i = paras; const teksti = ajoOhje(st); if (teksti) ask.push({ i, teksti });
    }
    k.ajo = { p: pts, ask, matka: ro.distance, kesto: tapa === 'kavely' ? ro.distance / NAV_NOPEUS : ro.duration, aika: Date.now() };      // kävely maastossa hitaammin kuin palvelun 5 km/h
    ajoTila.kum = null; ajoTila.sivuun = 0; talletaT();
    if (kLive) { kLive.piirra(); } paivitaLive();
  } catch (x) {
    ajoTila.virhe = 'Reittiä ei saatu (' + (x.name === 'AbortError' ? 'aikakatkaisu' : x.message) + ').';
  } finally { clearTimeout(ajastin); ajoTila.haku = false; }
}
// Kertymämatkat reitin pisteisiin (lasketaan kerran reittiä kohden)
function ajoKum(r) {
  if (ajoTila.kumP === r.p && ajoTila.kum) return ajoTila.kum;
  const kum = [0]; for (let i = 1; i < r.p.length; i++) kum.push(kum[i - 1] + etaisyys(r.p[i - 1][0], r.p[i - 1][1], r.p[i][0], r.p[i][1]));
  ajoTila.kum = kum; ajoTila.kumP = r.p; return kum;
}
// Lähin kohta reitillä: {sivu: etäisyys reitistä m, s: matka reitin alusta m}. Tasoprojektio paikallisesti (riittää muutaman km:n janoille).
function ajoKohta(r, la, lo) {
  const kum = ajoKum(r), kx = 111320 * Math.cos(la * RAD), ky = 110540;
  let paras = { sivu: Infinity, s: 0 };
  for (let i = 1; i < r.p.length; i++) {
    const ax = (r.p[i - 1][1] - lo) * kx, ay = (r.p[i - 1][0] - la) * ky, bx = (r.p[i][1] - lo) * kx, by = (r.p[i][0] - la) * ky;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy, t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (d < paras.sivu) paras = { sivu: d, s: kum[i - 1] + t * (kum[i] - kum[i - 1]) };
  }
  return paras;
}
// Piste reitillä matkan s kohdalla (nuolen suunta ajetaan tätä kohti)
function ajoPiste(r, s) {
  const kum = ajoKum(r); let i = 1; while (i < kum.length - 1 && kum[i] < s) i++;
  const t = kum[i] > kum[i - 1] ? Math.max(0, Math.min(1, (s - kum[i - 1]) / (kum[i] - kum[i - 1]))) : 0;
  return [r.p[i - 1][0] + t * (r.p[i][0] - r.p[i - 1][0]), r.p[i - 1][1] + t * (r.p[i][1] - r.p[i - 1][1])];
}
// Palauttaa navigointipalkin tekstin ja nuolen suunnan ajoreitille, tai null kun opastus jatkuu suorana suuntana.
function ajoPaivita(p) {
  const k = T.nav, r = k.ajo, el = $('#kNav'), tapa = navTapa(k), valmis = tapa === 'reitti';
  if (!r.p) {
    if (!ajoTila.haku && Date.now() - ajoTila.yritys > 30000) ajoLaske(p);
    return { teksti: ajoTila.haku ? 'Lasketaan reittiä…' : (ajoTila.virhe || 'Odotetaan reittiä.') + ' Näytetään suora suunta.', suunta: null };
  }
  const kohta = ajoKohta(r, p[0], p[1]), kum = ajoKum(r), loppu = kum[kum.length - 1], jaljella = Math.max(0, loppu - kohta.s);
  // valmis reitti voi olla lenkki (alku = loppu): loppuun on päästy vasta, kun on käyty reitin keskivaiheilla (35–65 % matkasta).
  // Pelkkä "yli puolet" ei riitä: lenkin lähtöpaikka on myös viimeisellä osuudella.
  if (valmis && kohta.sivu < AJO_SIVUUN && kohta.s > loppu * .35 && kohta.s < loppu * .65 && !r.puoli) { r.puoli = true; talletaT(); }
  // reitiltä sivussa: kaksi peräkkäistä paikannusta yli rajan → uusi reitti (enintään 20 s välein); valmista reittiä ei lasketa uudelleen
  const tarkka = p[2] && (!gps.viime || !(gps.viime.acc > AJO_SIVUUN));
  ajoTila.sivuun = tarkka && kohta.sivu > AJO_SIVUUN ? ajoTila.sivuun + 1 : kohta.sivu > AJO_SIVUUN ? ajoTila.sivuun : 0;
  el.classList.toggle('sivussa', ajoTila.sivuun > 0);
  if (!valmis && ajoTila.sivuun >= 2 && !ajoTila.haku && Date.now() - ajoTila.yritys > 20000) ajoLaske(p);
  // reitin pää saavutettu: loppu suorana suuntana
  if (jaljella < AJO_TIEN_PAA && kohta.sivu < AJO_SIVUUN && (!valmis || r.puoli)) {
    const d = etaisyys(p[0], p[1], k.lat, k.lon);
    k.ajo = null; talletaT(); el.classList.remove('sivussa', 'ajo'); const u = $('#nUlkoinen'); if (u) u.remove(); if (kLive) kLive.piirra();
    if (valmis) halyta('Reitin loppu: ' + k.nimi);
    else if (d > NAV_PERILLA) halyta((tapa === 'auto' ? 'Tie päättyy' : 'Reitti päättyy') + '. Kohteeseen ' + km(d) + ' maastossa – opastus jatkuu suorana suuntana.');
    return null;
  }
  if (ajoTila.sivuun > 0) return { teksti: (valmis && kohta.sivu > 300 ? 'Reitille ' : 'Reitiltä sivussa ') + km(kohta.sivu) + (ajoTila.haku ? ' · lasketaan uutta reittiä…' : ajoTila.virhe ? ' · ' + ajoTila.virhe : ''), suunta: valmis && kohta.sivu > 300 ? suuntima(p[0], p[1], ...ajoPiste(r, kohta.s)) : suuntima(p[0], p[1], ...ajoPiste(r, kohta.s + 80)) };
  const seur = r.ask.find(a => kum[a.i] > kohta.s + 5), aika = r.kesto * jaljella / Math.max(1, r.matka);
  const kavely = etaisyys(r.p[r.p.length - 1][0], r.p[r.p.length - 1][1], k.lat, k.lon);
  return {
    teksti: (seur ? km(kum[seur.i] - kohta.s) + ': ' + seur.teksti + ' · ' : '') + km(jaljella) + (valmis ? ' jäljellä' : '') + ' · noin ' + kesto(aika) + (kavely > NAV_PERILLA ? ' · ' + (tapa === 'auto' ? 'tien' : 'reitin') + ' päästä ' + km(kavely) + ' kävellen' : ''),
    suunta: suuntima(p[0], p[1], ...ajoPiste(r, kohta.s + 80))
  };
}
// Päivittää navigointipalkin (nimi, suunta, etäisyys, tuloaika, nuoli) ja hälyttää perille tultaessa. Kutsutaan jokaisella paikannuksella (paivitaLive).
function navPaivita() {
  const el = $('#kNav'); if (!el || !T.nav) return;
  const k = T.nav, p = navPaikka(), nuoli = $('#nNuoli'), tieto = $('#nTieto');
  if (!p) { tieto.textContent = 'Odotetaan sijaintia – käynnistä GPS.'; nuoli.style.transform = ''; el.dataset.d = ''; return; }
  const d = etaisyys(p[0], p[1], k.lat, k.lon), s = suuntima(p[0], p[1], k.lat, k.lon);
  const lenkkiKesken = navTapa(k) === 'reitti' && k.ajo && !k.ajo.puoli;      // valmiin reitin (lenkin) loppu voi olla lähtöpaikassa
  if (p[2] && d < NAV_PERILLA && !k.perilla && !lenkkiKesken) { k.perilla = true; talletaT(); halyta('Perillä: ' + k.nimi); }
  else if (k.perilla && d > 3 * NAV_PERILLA) { k.perilla = false; talletaT(); }
  el.classList.toggle('perilla', !!k.perilla); el.dataset.d = Math.round(d); el.dataset.s = Math.round(s);
  $('#nNimi').textContent = (k.perilla ? 'Perillä: ' : '') + k.nimi;
  const kr = maastoAuki() ? -M3D.kartta.getBearing() : kLive && kLive.kierto ? kLive.kierto / RAD : 0;
  const ajo = k.ajo && !k.perilla ? ajoPaivita(p) : null;
  el.classList.toggle('ajo', !!(k.ajo && k.ajo.p)); if (!k.ajo) el.classList.remove('sivussa');
  if (ajo) { tieto.textContent = ajo.teksti; nuoli.style.transform = 'rotate(' + Math.round((ajo.suunta != null ? ajo.suunta : s) + kr) + 'deg)'; return; }
  const suhde = navSuhde(s), min = Math.max(1, Math.round(d / NAV_NOPEUS / 60));
  tieto.textContent = k.perilla ?'Kohde on GPS:n tarkkuuden rajoissa (' + km(d) + ').' : km(d) + ' · ' + Math.round(s) + '° ' + ilmansuunta(s) + (suhde ? ' · ' + suhde : '') + ' · noin ' + kesto(min * 60) + ' kävellen' + (p[2] ? '' : ' (viimeisin sijainti)');
  // nuoli osoittaa kohteen suuntaan kartalla sellaisena kuin kartta on ruudulla (käännetty kartta huomioituna)
  nuoli.style.transform = 'rotate(' + Math.round(s + kr) + 'deg)';
}
// Valintaikkuna: lähimmät merkinnät, jahdin alkupiste, kohta kartalta tai navigoinnin lopetus.
function navIkkuna() {
  const d = $('#dlg'), p = navPaikka(), ma = p ? k => Object.assign(k, { d: etaisyys(p[0], p[1], k.lat, k.lon) }) : k => k;
  // lähimmät 12 merkintää etäisyyden mukaan; jahdin aikana ensimmäisenä jahdin alkupiste (yleensä auto)
  const lista = T.merkit.map(m => ma({ lat: m.lat, lon: m.lon, nimi: m.nimi || (MERKIT[m.laji] || MERKIT.muu)[0], kuvaus: (MERKIT[m.laji] || MERKIT.muu)[0], laji: m.laji })).sort((a, b) => (a.d || 0) - (b.d || 0)).slice(0, 12);
  if (tal.tila === 'matka' && tal.m && tal.m.pisteet.length) { const q = tal.m.pisteet[0]; lista.unshift(ma({ lat: q[1], lon: q[2], nimi: 'Jahdin alkupiste', kuvaus: 'klo ' + klo(tal.m.alku) })); }
  d.innerHTML = '<form method="dialog"><h3>Navigoi kohteeseen</h3>' +
    (T.nav ? '<div class="pieni">Nyt: <b>' + e(T.nav.nimi) + '</b></div><button type="button" class="nappi vaara" id="nLopeta">Lopeta navigointi</button>' : '') +
    (lista.length ? '<div class="plista">' + lista.map((k, i) => '<div class="rivi" data-nav="' + i + '"><span class="lajimerkki" style="background:' + (k.laji ? (MERKIT[k.laji] || MERKIT.muu)[1] : '#e8590c') + '">' + (k.laji ? (MERKIT[k.laji] || MERKIT.muu)[2] : '⚑') + '</span><div class="v"><b>' + e(k.nimi) + '</b><span class="pieni">' + e(k.kuvaus) + (k.d != null ? ' · ' + km(k.d) : '') + '</span></div></div>').join('') + '</div>'
      : '<div class="pieni">Ei merkintöjä. Lisää kohteita merkintänapista, tai valitse kohta kartalta.</div>') +
    '<button type="button" class="nappi" id="nHaku">Hae osoitteella</button><button type="button" class="nappi" id="nKartta">Valitse kohta kartalta</button>' +
    '<label>Kulkutapa<select id="nTapa">' + [['', 'Suora suunta (maastossa)'], ['kavely', 'Kävellen polkuja ja teitä pitkin'], ['pyora', 'Pyörällä'], ['auto', 'Autolla']].map(t => '<option value="' + t[0] + '"' + (t[0] === (T.as.navTapa || '') ? ' selected' : '') + '>' + t[1] + '</option>').join('') + '</select></label>' +
    '<div class="pieni">Suora suunta näyttää suunnan ja etäisyyden kohteeseen. Viiva ei kierrä soita, vesistöjä eikä muita esteitä – katso maasto kartalta. ' +
    'Muilla kulkutavoilla reitti lasketaan omasta sijainnistasi OpenStreetMapin teitä, polkuja ja pyöräteitä pitkin (OSRM-palvelu) ja tarvitsee verkkoyhteyden; laskettu reitti säilyy ilman verkkoakin. Reitin päästä opastus jatkuu suorana suuntana. Kaikkia metsäpolkuja ei ole OpenStreetMapissa. Reittipalkin ↗-napista reitin saa Google Mapsiin. Valmiit ulkoilureitit löydät napauttamalla reittiä kartalla.</div>' +
    '<div class="napit"><button type="button" class="nappi" id="nPeru">Sulje</button></div></form>';
  const tapa = () => { const t = d.querySelector('#nTapa').value; if (t !== (T.as.navTapa || '')) { T.as.navTapa = t; talletaT(); } return t; }, kohde = (k, t) => t ? Object.assign({}, k, { tapa: t }) : k;
  d.querySelectorAll('[data-nav]').forEach(r => r.onclick = () => { const k = kohde(lista[+r.dataset.nav], tapa()); d.close(); navAloita(k); });
  if (T.nav) d.querySelector('#nLopeta').onclick = () => { d.close(); A.navLopeta(); };
  d.querySelector('#nKartta').onclick = () => { const t = tapa(); d.close(); nakyma = 'kartta'; piirra(); ilmoita('Napauta kohdetta kartalla.'); napautusCb = (la, lo) => { napautusCb = null; navAloita(kohde({ lat: la, lon: lo, nimi: 'Valittu kohta' }, t)); }; };
  d.querySelector('#nPeru').onclick = () => d.close();
  d.querySelector('#nHaku').onclick = () => hakuIkkuna();
  d.showModal();
}
// ---------- ajoreitti Google Mapsiin (reittipalkin ↗-nappi) ----------
// Google Maps -osoite avaa sovelluksen, jos se on asennettu, muuten selaimen.
// Lähtöpaikaksi karttasovellus ottaa oman sijaintinsa.
const ajoOsoite = k => 'https://www.google.com/maps/dir/?api=1&destination=' + k.lat.toFixed(6) + ',' + k.lon.toFixed(6) + '&travelmode=' + ({ kavely: 'walking', pyora: 'bicycling' }[k.tapa] || 'driving');
function ajoAvaa(k) {
  const w = window.open(ajoOsoite(k), '_blank', 'noopener');
  if (!w) location.href = ajoOsoite(k);
  ilmoita('Ajo-ohje: ' + k.nimi);
}
// ---------- valmiit ulkoilureitit (Lipas) ----------
// Lipas = Suomen liikuntapaikkatietokanta (Jyväskylän yliopisto, CC BY 4.0). Tiedosto reitit/reitit.json tehdään komennolla node reitit\rakenna.mjs.
// Ladataan kerran laitteelle (kv 'reitit'), joten reitit näkyvät ilman verkkoa. Muoto: {tehty, lahde, reitit: [{id, n, t, km, paikka, www, kuvaus, osat: [[lat, lon, lat, lon…]]}]}.
const REITTI_LAJIT = { luontopolku: ['Luontopolku', '#00897b', []], retkeily: ['Retkeily- tai ulkoilureitti', '#3949ab', []], maastopyora: ['Maastopyöräilyreitti', '#6d4c41', [9, 5]], pyoraily: ['Pyöräilyreitti', '#0277bd', [9, 5]] };
const REITIT_LAHDE = 'Reitit: Lipas, Jyväskylän yliopisto (CC BY 4.0)';
const RT = { data: null, lataus: null, virhe: '' };
const reititPaalla = () => T.as.reitit !== false;
// rajat (bb = [lat0, lon0, lat1, lon1]) lasketaan muistiin piirron rajausta varten
function reititMuistiin(d) {
  for (const r of d.reitit) {
    let a = 90, b = 180, c = -90, e2 = -180;
    for (const o of r.osat) for (let i = 0; i < o.length; i += 2) { if (o[i] < a) a = o[i]; if (o[i] > c) c = o[i]; if (o[i + 1] < b) b = o[i + 1]; if (o[i + 1] > e2) e2 = o[i + 1]; }
    r.bb = [a, b, c, e2];
  }
  RT.data = d;
}
// Lataa reitit laitteelta tai (verkosta = true, tai laitteella ei vielä ole) verkosta.
function reititLataa(verkosta) {
  if (RT.lataus) return RT.lataus;
  RT.lataus = (async () => {
    try {
      if (!verkosta) { const d = await DB.get('kv', 'reitit'); if (d && d.reitit) { reititMuistiin(d); RT.virhe = ''; return; } }
      if (!navigator.onLine) { RT.virhe = 'Reittejä ei ole vielä ladattu laitteelle – lataus tarvitsee verkkoyhteyden (noin 3 Mt).'; return; }
      const r = await fetch('reitit/reitit.json', { cache: 'no-cache', signal: AbortSignal.timeout(90000) }); if (!r.ok) throw new Error('HTTP ' + r.status);
      const d = await r.json(); if (!d || !Array.isArray(d.reitit)) throw new Error('tiedosto on viallinen');
      await DB.put('kv', d, 'reitit'); reititMuistiin(d); RT.virhe = '';
    } catch (x) { RT.virhe = 'Reittien lataus epäonnistui (' + (x.name === 'TimeoutError' ? 'aikakatkaisu' : x.message) + ').'; }
    finally { RT.lataus = null; if (kLive) kLive.piirra(); m3dReitit(); }
  })();
  return RT.lataus;
}
const reititTila = () => RT.virhe ? RT.virhe : RT.data ? RT.data.reitit.length + ' reittiä laitteella (aineisto ' + pvm(new Date(RT.data.tehty).getTime()) + '). Näkyvät kartalla lähennettäessä; napauta reittiä nähdäksesi tiedot ja kulkeaksesi sen. ' + REITIT_LAHDE + '.' : 'Reittejä ei ole vielä ladattu laitteelle (noin 3 Mt, latautuu itsestään kun valinta on päällä ja verkko on käytössä).';
// Piirto litteälle kartalle (myös kallistettu 3D-näkymä). Näkyvien reittien ruutupisteet talteen napautusta varten (lisa.reitit).
function piirraReitit(c, X, Y, W, H, z) {
  lisa.reitit = [];
  const L = $('#kReititL'); if (L && c.canvas === (kLive && kLive.cv)) L.hidden = !(reititPaalla() && RT.data);
  if (!reititPaalla()) return;
  if (!RT.data) { if (!RT.lataus && !RT.virhe) reititLataa(); return; }
  if (z < 9) return;
  const valittu = T.nav && T.nav.tapa === 'reitti' ? T.nav.reittiId : null;
  for (const r of RT.data.reitit) {
    const x0 = X(r.bb[1]), x1 = X(r.bb[3]), y0 = Y(r.bb[2]), y1 = Y(r.bb[0]);
    if (x1 < -20 || x0 > W + 20 || y1 < -20 || y0 > H + 20 || (x1 - x0 < 3 && y1 - y0 < 3 && z < 11)) continue;
    const laji = REITTI_LAJIT[r.t] || REITTI_LAJIT.retkeily, ruutu = [];
    for (const o of r.osat) {
      const q = new Float32Array(o.length); for (let i = 0; i < o.length; i += 2) { q[i] = X(o[i + 1]); q[i + 1] = Y(o[i]); } ruutu.push(q);
    }
    const viiva = () => { c.beginPath(); for (const q of ruutu) { c.moveTo(q[0], q[1]); for (let i = 2; i < q.length; i += 2) c.lineTo(q[i], q[i + 1]); } };
    const lev = r.id === valittu ? 1.6 : z >= 13 ? 1.15 : 1;
    viiva(); c.setLineDash([]); c.lineWidth = 6 * lev; c.strokeStyle = 'rgba(255,255,255,.8)'; c.stroke();
    c.setLineDash(laji[2]); c.lineWidth = 3.2 * lev; c.strokeStyle = laji[1]; c.stroke(); c.setLineDash([]);
    lisa.reitit.push({ r, ruutu });
  }
  // nimet lähellä: reitin pisimmän osan keskikohtaan
  if (z >= 13) for (const { r, ruutu } of lisa.reitit) {
    let q = ruutu[0]; for (const o of ruutu) if (o.length > q.length) q = o;
    const i = (q.length / 4 | 0) * 2, x = q[i], y = q[i + 1]; if (x < 0 || y < 0 || x > W || y > H) continue;
    pysty(c, x, y); c.font = '600 12px system-ui,sans-serif'; c.textAlign = 'center'; c.textBaseline = 'bottom'; c.lineWidth = 3.5; c.strokeStyle = 'rgba(255,255,255,.92)'; c.strokeText(r.n, x, y - 5); c.fillStyle = (REITTI_LAJIT[r.t] || REITTI_LAJIT.retkeily)[1]; c.fillText(r.n, x, y - 5); c.restore();
  }
}
// Napautus reitin viivan kohdalle (enintään 14 px): lähin reitti
function reittiOsuma(x, y) {
  let paras = null, pd = 14;
  for (const { r, ruutu } of lisa.reitit || []) for (const q of ruutu) for (let i = 2; i < q.length; i += 2) {
    const ax = q[i - 2], ay = q[i - 1], dx = q[i] - ax, dy = q[i + 1] - ay, l2 = dx * dx + dy * dy, t = l2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0, d = Math.hypot(ax + t * dx - x, ay + t * dy - y);
    if (d < pd) { pd = d; paras = r; }
  }
  return paras;
}
// Reitin osat yhdeksi viivaksi [[lat, lon]…]: seuraavaksi aina osa, jonka pää on lähimpänä edellisen loppua (tarvittaessa käännettynä).
function reittiViiva(r) {
  const osat = r.osat.map(o => { const p = []; for (let i = 0; i < o.length; i += 2) p.push([o[i], o[i + 1]]); return p; });
  let viiva = osat.shift();
  while (osat.length) {
    const l = viiva[viiva.length - 1], a = viiva[0]; let paras = 0, pd = Infinity, tapa = 0;
    osat.forEach((o, i) => { const e1 = o[0], e2 = o[o.length - 1];
      [[l, e1, 0], [l, e2, 1], [a, e2, 2], [a, e1, 3]].forEach(([p, q, t]) => { const d = etaisyys(p[0], p[1], q[0], q[1]); if (d < pd) { pd = d; paras = i; tapa = t; } }); });
    const o = osat.splice(paras, 1)[0];
    viiva = tapa === 0 ? viiva.concat(o) : tapa === 1 ? viiva.concat(o.reverse()) : tapa === 2 ? o.concat(viiva) : o.reverse().concat(viiva);
  }
  return viiva.filter((q, i) => !i || etaisyys(viiva[i - 1][0], viiva[i - 1][1], q[0], q[1]) > 1);      // osien saumasta kaksoispiste pois
}
const reittiPituus = p => p.reduce((s, q, i) => i ? s + etaisyys(p[i - 1][0], p[i - 1][1], q[0], q[1]) : 0, 0);
// Reitin seuranta: aloitetaan siitä päästä, joka on lähempänä; lenkillä (päät alle 100 m toisistaan) suunta ennallaan.
function reittiKulje(r) {
  let p = reittiViiva(r); const s = navPaikka(), a = p[0], l = p[p.length - 1];
  if (s && etaisyys(a[0], a[1], l[0], l[1]) > 100 && etaisyys(s[0], s[1], l[0], l[1]) < etaisyys(s[0], s[1], a[0], a[1])) p = p.reverse();
  const matka = reittiPituus(p), loppu = p[p.length - 1], nopeus = r.t === 'pyoraily' ? 15 / 3.6 : r.t === 'maastopyora' ? 10 / 3.6 : 4 / 3.6;
  navAloita({ lat: loppu[0], lon: loppu[1], nimi: r.n, tapa: 'reitti', reitti: { p, matka, kesto: matka / nopeus } });
  T.nav.reittiId = r.id; talletaT();
}
function reittiIkkuna(r) {
  const d = $('#dlg'), laji = REITTI_LAJIT[r.t] || REITTI_LAJIT.retkeily, viiva = reittiViiva(r), pit = reittiPituus(viiva), s = navPaikka();
  const a = viiva[0], l = viiva[viiva.length - 1], lenkki = etaisyys(a[0], a[1], l[0], l[1]) < 100;
  const lahin = s ? Math.min(...viiva.map(q => etaisyys(s[0], s[1], q[0], q[1]))) : null;
  d.innerHTML = '<form method="dialog"><h3>' + e(r.n) + '</h3><div class="pieni"><b style="color:' + laji[1] + '">' + laji[0] + '</b>' + (r.paikka ? ' · ' + e(r.paikka) : '') +
    ' · ' + (r.km ? n(r.km, 1) + ' km (ylläpitäjän ilmoitus), kartalla ' + km(pit) : km(pit)) + (lenkki ? ' · lenkki' : '') + (lahin != null ? ' · lähin kohta ' + km(lahin) + ' linnuntietä' : '') + '</div>' +
    (r.kuvaus ? '<div class="pieni" style="margin-top:6px">' + e(r.kuvaus) + '</div>' : '') +
    (r.www ? '<div class="pieni"><a href="' + e(/^https?:\/\//.test(r.www) ? r.www : 'https://' + r.www) + '" target="_blank" rel="noopener">' + e(r.www) + '</a></div>' : '') +
    '<button type="button" class="nappi paa" id="rKulje">Kulje reitti</button><button type="button" class="nappi" id="rAlkuun">Ajoreitti autolla reitin alkuun</button><button type="button" class="nappi" id="rNayta">Näytä koko reitti</button>' +
    '<div class="pieni">Kulje reitti: opastus seuraa reittiä alusta loppuun (lähempi pää on alku) ja varoittaa, jos poikkeat reitiltä. Reittitiedot: ' + REITIT_LAHDE.replace('Reitit: ', '') + ', reitin ylläpitäjän ilmoittamat; reitin kunto ja merkinnät maastossa voivat poiketa kartasta.</div>' +
    '<div class="napit"><button type="button" class="nappi" id="rSulje">Sulje</button></div></form>';
  d.querySelector('#rKulje').onclick = () => { d.close(); reittiKulje(r); };
  d.querySelector('#rAlkuun').onclick = () => { d.close(); const p = s && etaisyys(s[0], s[1], l[0], l[1]) < etaisyys(s[0], s[1], a[0], a[1]) && !lenkki ? l : a; navAloita({ lat: p[0], lon: p[1], nimi: r.n + ' (alku)', tapa: 'auto' }); };
  d.querySelector('#rNayta').onclick = () => { d.close(); nakyma = 'kartta'; lv.seuraa = false; lv.alussa = false; piirra(); if (kLive) { kLive.sovita(viiva.map(q => [0, q[0], q[1]])); kLive.piirra(); seuraaMerkki(); } if (maastoAuki()) M3D.kartta.jumpTo({ center: [lv.lon, lv.lat] }); };
  d.querySelector('#rSulje').onclick = () => d.close();
  d.showModal();
}

// ---------- osoite- ja paikkahaku ----------
// Ensin Nominatim (OpenStreetMap; osoitteet, kylät, tunturit, järvet, rakennukset), ja jos se ei löydä mitään, Photon (sallii epätarkemman haun,
// löytää esim. tien ilman talonumeroa). Molemmat ilman avainta. Nominatimin käyttöehdot: vain käyttäjän käynnistämä haku (ei haku kirjoittaessa), enintään 1 haku/s.
// Maaseudun talonumero-osoitteita OpenStreetMapissa on vähän (tarkistettu 2026-11-30).
const HAKU_N = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=8&countrycodes=fi&accept-language=fi&addressdetails=1&q=';
const HAKU_P = 'https://photon.komoot.io/api/?limit=8&bbox=19,59.5,32,70.2&q=';
const haku = { kohde: null, tulokset: [], viime: 0 };
// kylä tai kaupunginosa ja kunta, esim. "Kiipu, Jokioinen" (pelkkä kylän nimi ei kerro, missä päin Suomea ollaan)
const hakuPaikkakunta = a => [...new Set([a.village || a.hamlet || a.suburb, a.city || a.town || a.municipality || a.county].filter(Boolean))].join(', ');
// Laitteelle ladatut osoitteet (osoitteet.js) ensin: talonumerollinen osoite, joka löytyy laitteelta, ei lähde verkkoon. Muuten (tai ilman tuloksia)
// verkkohaku, jos yhteys on; laitteen tulokset näytetään ensimmäisinä.
async function osoiteHae(q) {
  let oma = [];
  try { oma = await osHae(q); } catch (x) { }
  if (!navigator.onLine || (oma.length && /\d/.test(q) && !/\(numeroa/.test(oma[0].kuvaus))) return oma;
  let verkko = [];
  try { verkko = await verkkoHae(q); } catch (x) { if (!oma.length) throw x; }
  return oma.concat(verkko.filter(k => !oma.some(m => etaisyys(m.lat, m.lon, k.lat, k.lon) < 30))).slice(0, 10);
}
async function verkkoHae(q) {
  const odota = 1100 - (Date.now() - haku.viime); if (odota > 0) await new Promise(ok => setTimeout(ok, odota));
  haku.viime = Date.now();
  const r = await fetch(HAKU_N + encodeURIComponent(q), { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error('osoitehaku: HTTP ' + r.status);
  let lista = (await r.json()).map(f => {
    const a = f.address || {}, katu = [a.road, a.house_number].filter(Boolean).join(' '), pk = hakuPaikkakunta(a);
    const nimi = f.name || katu || f.display_name.split(',')[0];
    return { nimi, kuvaus: [f.name && katu && katu !== f.name ? katu : '', pk !== nimi ? pk : ''].filter(Boolean).join(', '), lat: +(+f.lat).toFixed(6), lon: +(+f.lon).toFixed(6) };
  });
  if (!lista.length) {
    const r2 = await fetch(HAKU_P + encodeURIComponent(q), { signal: AbortSignal.timeout(15000) });
    if (r2.ok) lista = (await r2.json()).features.map(f => {
      const p = f.properties, katu = [p.street, p.housenumber].filter(Boolean).join(' '), pk = p.city || p.county || '', nimi = p.name || katu || pk;
      return { nimi, kuvaus: [p.name && katu ? katu : '', pk !== nimi ? pk : ''].filter(Boolean).join(', ') + (p.housenumber || !/\d/.test(q) ? '' : ' (talonumeroa ei löytynyt)'), lat: +f.geometry.coordinates[1].toFixed(6), lon: +f.geometry.coordinates[0].toFixed(6) };
    });
  }
  // sama paikka kahdesti (esim. talo ja sen liike): vain ensimmäinen
  return lista.filter((k, i) => k.nimi && !lista.slice(0, i).some(m => etaisyys(m.lat, m.lon, k.lat, k.lon) < 30 && m.nimi === k.nimi));
}
function hakuRivit(lista, etu) {
  const p = navPaikka();
  return lista.map((k, i) => '<div class="rivi" data-' + etu + '="' + i + '"><span class="lajimerkki" style="background:#6a1b9a"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="5.5"/><path d="M15 15l4.5 4.5"/></svg></span><div class="v"><b>' + e(k.nimi) + '</b><span class="pieni">' + e(k.kuvaus || '') + (p ? (k.kuvaus ? ' · ' : '') + km(etaisyys(p[0], p[1], k.lat, k.lon)) : '') + '</span></div></div>').join('');
}
// Hakuikkuna: kirjoita osoite tai paikan nimi ja paina Hae. Tyhjänä näytetään viimeisimmät valinnat.
function hakuIkkuna(alku) {
  const d = $('#dlg');
  d.innerHTML = '<form method="dialog" id="hLomake"><h3>Hae osoite tai paikka</h3><div class="hakurivi"><input id="hTeksti" type="search" enterkeyhint="search" autocomplete="off" placeholder="esim. Kirkkotie 5 Jokioinen tai Iso-Syöte"><button type="submit" class="nappi paa" id="hHae">Hae</button></div>' +
    '<div id="hTila" class="pieni"></div><div class="plista" id="hLista"></div>' +
    '<div class="pieni" id="hOhje">Haku: OpenStreetMap (Nominatim, Photon). Maaseudun talonumeroita puuttuu usein – lataa koko Suomen osoitteet laitteelle Lisää-sivulta, tai kokeile tien tai kylän nimeä.</div>' +
    '<div class="napit"><button type="button" class="nappi" id="hSulje">Sulje</button></div></form>';
  const tila = d.querySelector('#hTila'), lista = d.querySelector('#hLista'), inp = d.querySelector('#hTeksti');
  const nayta = (l, otsikko) => { haku.tulokset = l; tila.textContent = otsikko; lista.innerHTML = hakuRivit(l, 'haku'); lista.querySelectorAll('[data-haku]').forEach(r => r.onclick = () => hakuValinta(haku.tulokset[+r.dataset.haku])); };
  if (T.haut && T.haut.length) nayta(T.haut, 'Viimeisimmät:');
  d.querySelector('#hLomake').onsubmit = async ev => {
    ev.preventDefault(); const q = inp.value.trim(); if (q.length < 2) return;
    if (!navigator.onLine && !(await osTila())) { tila.textContent = 'Ei verkkoyhteyttä. Kun lataat osoitteet laitteelle (Lisää-sivu), osoitehaku toimii ilman verkkoa.'; return; }
    tila.textContent = 'Haetaan…'; lista.innerHTML = ''; d.querySelector('#hHae').disabled = true;
    try { const l = await osoiteHae(q); if (!d.contains(tila)) return; nayta(l, l.length ? l.length + (l.length === 1 ? ' tulos' : ' tulosta') + ':' : 'Ei tuloksia haulla "' + q + '".'); }
    catch (x) { if (d.contains(tila)) tila.textContent = 'Haku epäonnistui (' + (x.name === 'TimeoutError' || x.name === 'AbortError' ? 'aikakatkaisu' : x.message) + ').'; }
    finally { const b = d.querySelector('#hHae'); if (b) b.disabled = false; }
  };
  d.querySelector('#hSulje').onclick = () => d.close();
  if (alku) inp.value = alku;
  osTila().then(t => { const o = d.querySelector('#hOhje'); if (o && t && t.valmiit.length) o.textContent = 'Osoitteet haetaan ensin laitteelta (' + OS_LAHDE + (t.valmiit.length < t.hak.osat.length ? ', osa Suomesta ladattu' : '') + '), paikannimet OpenStreetMapista (vaatii verkon).'; });
  d.showModal(); inp.focus();
}
// Valitun paikan toiminnot: ajoreitti, kävelynavigointi, näyttö kartalla, tallennus merkinnäksi.
function hakuValinta(k) {
  const d = $('#dlg'), p = navPaikka();
  T.haut = [k].concat((T.haut || []).filter(x => !(x.lat === k.lat && x.lon === k.lon))).slice(0, 6); talletaT();
  d.innerHTML = '<form method="dialog"><h3>' + e(k.nimi) + '</h3><div class="pieni">' + e(k.kuvaus || '') + (k.kuvaus ? ' · ' : '') + koord(k.lat, k.lon) + (p ? ' · ' + km(etaisyys(p[0], p[1], k.lat, k.lon)) + ' linnuntietä' : '') + '</div>' +
    '<button type="button" class="nappi paa" id="vAjo">Ajoreitti autolla</button><button type="button" class="nappi" id="vPolku">Kävellen polkuja ja teitä pitkin</button><button type="button" class="nappi" id="vPyora">Pyörällä</button><button type="button" class="nappi" id="vKavele">Navigoi suoraan suuntaan (maastossa)</button>' +
    '<button type="button" class="nappi" id="vKartta">Näytä kartalla</button><button type="button" class="nappi" id="vMerkki">Tallenna merkinnäksi</button>' +
    (haku.kohde ? '<button type="button" class="nappi" id="vPois">Poista hakutulos kartalta</button>' : '') +
    '<div class="napit"><button type="button" class="nappi" id="vTakaisin">Uusi haku</button><button type="button" class="nappi" id="vSulje">Sulje</button></div></form>';
  const q = s => d.querySelector(s);
  q('#vAjo').onclick = () => { d.close(); haku.kohde = null; navAloita(Object.assign({}, k, { tapa: 'auto' })); };
  q('#vPolku').onclick = () => { d.close(); haku.kohde = null; navAloita(Object.assign({}, k, { tapa: 'kavely' })); };
  q('#vPyora').onclick = () => { d.close(); haku.kohde = null; navAloita(Object.assign({}, k, { tapa: 'pyora' })); };
  q('#vKavele').onclick = () => { d.close(); haku.kohde = null; navAloita(k); };
  q('#vKartta').onclick = () => {
    d.close(); haku.kohde = k; nakyma = 'kartta'; lv.seuraa = false; lv.alussa = false; lv.lat = k.lat; lv.lon = k.lon; lv.z = Math.max(lv.z, 14);
    piirra(); if (kLive) { kLive.piirra(); seuraaMerkki(); } if (maastoAuki()) M3D.kartta.jumpTo({ center: [k.lon, k.lat] });
  };
  q('#vMerkki').onclick = async () => { d.close(); const m = { id: uusiId(), laji: 'muu', nimi: k.nimi, huom: k.kuvaus || '', lat: k.lat, lon: k.lon, luotu: Date.now() }; T.merkit.push(m); haku.kohde = null; await talletaT(); ilmoita('Merkintä tallennettu: ' + m.nimi); piirra(); };
  if (q('#vPois')) q('#vPois').onclick = () => { d.close(); haku.kohde = null; piirra(); };
  q('#vTakaisin').onclick = () => hakuIkkuna();
  q('#vSulje').onclick = () => d.close();
  d.showModal();
}
function hakuIkoni(c) {
  c.beginPath(); c.moveTo(0, 0); c.bezierCurveTo(-3, -6, -9, -9, -9, -16); c.arc(0, -16, 9, Math.PI, 0); c.bezierCurveTo(9, -9, 3, -6, 0, 0); c.closePath();
  c.fillStyle = '#6a1b9a'; c.fill(); c.lineWidth = 2; c.strokeStyle = '#fff'; c.stroke(); c.beginPath(); c.arc(0, -16, 3.2, 0, 7); c.fillStyle = '#fff'; c.fill();
}
// Lisää lomakkeeseen (merkintä, saalis, havainto) napin "Navigoi tänne".
function navNappi(k) {
  const n = $('#dlg .napit'); if (!n || k.lat == null) return;
  n.insertAdjacentHTML('afterbegin', '<button type="button" class="nappi" id="fNav">Navigoi tänne</button>');
  $('#fNav').onclick = () => { $('#dlg').close(); navAloita(k); };
}
function navIkoni(c) {
  c.beginPath(); c.arc(0, 0, 12, 0, 7); c.fillStyle = '#e8590c'; c.fill(); c.lineWidth = 2.5; c.strokeStyle = '#fff'; c.stroke();
  c.fillStyle = '#fff'; c.fillRect(-4.5, -7, 1.8, 14); c.beginPath(); c.moveTo(-2.7, -7); c.lineTo(6, -4); c.lineTo(-2.7, -1); c.closePath(); c.fill();
}

// Merkinnän ja kirjauksen kuvakkeet kohdan (0, 0) ympärille: samat litteällä kartalla ja 3D-näkymän pystykylteissä.
function merkkiIkoni(c, m) {
  const L = MERKIT[m.laji] || MERKIT.muu;
  c.beginPath(); c.arc(0, 0, 11, 0, 7); c.fillStyle = L[1]; c.fill(); c.lineWidth = 2.5; c.strokeStyle = '#fff'; c.stroke();
  c.font = '700 12px system-ui,sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = '#fff'; c.fillText(L[2], 0, .5);
}
function saalisIkoni(c, s) {
  c.beginPath(); c.moveTo(0, -9); c.lineTo(9, 0); c.lineTo(0, 9); c.lineTo(-9, 0); c.closePath(); c.fillStyle = s.tyyppi === 'saalis' ? '#c0392b' : '#1565c0'; c.fill(); c.lineWidth = 2; c.strokeStyle = '#fff'; c.stroke();
}
function piirraLisat(c, X, Y, W, H, z) {
  lisa.osumat = []; lisa.kyltit = [];
  piirraTutka(c, X, Y, W, H);
  piirraReitit(c, X, Y, W, H, z);
  // 3D-näkymässä merkinnät ja kirjaukset näytetään pystykyltteinä (merkit3d), muuten litteinä kuvakkeina kartan pinnassa
  const k3d = !!(kLive && kLive.kall && c.canvas === kLive.cv);
  const sisalla = (x, y) => x > -30 && y > -30 && x < W + 30 && y < H + 30;
  // pysty(): kun kartta on käännetty kulkusuuntaan, kuvakkeet ja tekstit käännetään takaisin pystyyn
  const teksti = (s, x, y, koko, vari) => { pysty(c, x, y); c.font = '600 ' + koko + 'px system-ui,sans-serif'; c.textAlign = 'center'; c.textBaseline = 'top'; c.lineWidth = 3.5; c.strokeStyle = 'rgba(255,255,255,.92)'; c.strokeText(s, x, y); c.fillStyle = vari; c.fillText(s, x, y); c.restore(); };
  const ikoni = (f, d, x, y) => { pysty(c, x, y); c.translate(x, y); f(c, d); c.restore(); };
  const viiva = (p, kiinni) => { c.beginPath(); p.forEach((q, i) => i ? c.lineTo(X(q[1]), Y(q[0])) : c.moveTo(X(q[1]), Y(q[0]))); if (kiinni) c.closePath(); };
  c.lineJoin = c.lineCap = 'round';
  for (const a of T.alueet) {
    if (a.p.length < 3) continue;
    viiva(a.p, true); c.fillStyle = 'rgba(179,18,143,.07)'; c.fill(); c.lineWidth = 5; c.strokeStyle = 'rgba(255,255,255,.85)'; c.stroke();
    c.setLineDash([9, 6]); c.lineWidth = 2.6; c.strokeStyle = '#b3128f'; c.stroke(); c.setLineDash([]);
    if (z >= 10.5) { const la = a.p.reduce((s, q) => s + q[0], 0) / a.p.length, lo = a.p.reduce((s, q) => s + q[1], 0) / a.p.length; if (sisalla(X(lo), Y(la))) teksti(a.nimi, X(lo), Y(la), 13, '#8a0f6e'); }
  }
  if (naytetty && naytetty.p.length > 1) { viiva(naytetty.p); c.lineWidth = 6; c.strokeStyle = '#fff'; c.stroke(); c.setLineDash([2, 8]); c.lineWidth = 3.5; c.strokeStyle = '#6a1b9a'; c.stroke(); c.setLineDash([]); }
  if (piirto) {
    if (piirto.p.length > 1) { viiva(piirto.p, piirto.p.length > 2); c.fillStyle = 'rgba(232,89,12,.10)'; if (piirto.p.length > 2) c.fill(); c.lineWidth = 5; c.strokeStyle = '#fff'; c.stroke(); c.lineWidth = 2.6; c.strokeStyle = '#e8590c'; c.stroke(); }
    piirto.p.forEach((q, i) => { c.beginPath(); c.arc(X(q[1]), Y(q[0]), i === piirto.p.length - 1 ? 7 : 5, 0, 7); c.fillStyle = '#e8590c'; c.fill(); c.lineWidth = 2; c.strokeStyle = '#fff'; c.stroke(); });
  }
  // Navigoinnin kohde: oranssi katkoviiva omasta sijainnista (pehmeästi liikkuva merkki, jos on) kohteeseen ja kohteen merkki
  if (T.nav) {
    const b = kLive && c.canvas === kLive.cv && kLive.vene, p = b ? [b.lat, b.lon] : navPaikka(), tx = X(T.nav.lon), ty = Y(T.nav.lat);
    const r = T.nav.ajo && T.nav.ajo.p, katkoviiva = (a, b) => { for (const [w, vari, katko] of [[7, 'rgba(255,255,255,.9)', []], [3.5, '#e8590c', [12, 8]]]) { c.setLineDash(katko); c.lineWidth = w; c.strokeStyle = vari; c.beginPath(); c.moveTo(X(a[1]), Y(a[0])); c.lineTo(X(b[1]), Y(b[0])); c.stroke(); } c.setLineDash([]); };
    // ajoreitti: sininen tieviiva ja tien päästä katkoviiva kohteeseen; muuten suora katkoviiva omasta sijainnista
    if (r) { viiva(r); c.lineWidth = 10; c.strokeStyle = 'rgba(255,255,255,.95)'; c.stroke(); c.lineWidth = 6; c.strokeStyle = '#1565c0'; c.stroke(); katkoviiva(r[r.length - 1], [T.nav.lat, T.nav.lon]); }
    else if (p) katkoviiva(p, [T.nav.lat, T.nav.lon]);
    c.beginPath(); c.arc(tx, ty, NAV_PERILLA * 256 * 2 ** z / (40075016 * Math.cos(T.nav.lat * RAD)), 0, 7); c.fillStyle = 'rgba(232,89,12,.12)'; c.fill();      // perillä-säde kartan mittakaavassa
    if (k3d) lisa.kyltit.push({ x: tx, y: ty, laji: 'nav', d: T.nav, ikoni: navIkoni, nimi: T.nav.nimi, vari: '#a63c00' });
    else { ikoni(navIkoni, null, tx, ty); if (z >= 12) teksti(T.nav.nimi, tx, ty + 14, 12, '#a63c00'); }
  }
  // osoitehaun tulos ("Näytä kartalla"): violetti nuppineula, napautus avaa paikan toiminnot
  if (haku.kohde) {
    const hk = haku.kohde, x = X(hk.lon), y = Y(hk.lat);
    lisa.osumat.push({ x, y: k3d ? y : y - 16, r: 24, laji: 'haku', d: hk });
    if (k3d) lisa.kyltit.push({ x, y, laji: 'haku', d: hk, ikoni: c2 => { c2.translate(0, 12); hakuIkoni(c2); }, nimi: hk.nimi, vari: '#4a148c' });
    else { ikoni(hakuIkoni, null, x, y); if (z >= 9) teksti(hk.nimi, x, y + 4, 12, '#4a148c'); }
  }
  if (T.as.saaliitKartalla && z >= 9) for (const s of T.saaliit) {
    if (s.lat == null) continue; const x = X(s.lon), y = Y(s.lat); if (!sisalla(x, y)) continue; const sa = s.tyyppi === 'saalis', nimi = s.laji + (s.maara > 1 ? ' × ' + s.maara : '');
    lisa.osumat.push({ x, y, r: 22, laji: 'saalis', d: s });
    if (k3d) { lisa.kyltit.push({ x, y, laji: 'saalis', d: s, ikoni: saalisIkoni, nimi, vari: sa ? '#8f1d12' : '#0d47a1' }); continue; }
    ikoni(saalisIkoni, s, x, y);
    if (z >= 14) teksti(nimi, x, y + 11, 11.5, sa ? '#8f1d12' : '#0d47a1');
  }
  if (T.as.merkitKartalla && z >= 8) for (const m of T.merkit) {
    const x = X(m.lon), y = Y(m.lat); if (!sisalla(x, y)) continue;
    lisa.osumat.push({ x, y, r: 24, laji: 'merkki', d: m });
    if (k3d) { lisa.kyltit.push({ x, y, laji: 'merkki', d: m, ikoni: merkkiIkoni, nimi: m.nimi || (MERKIT[m.laji] || MERKIT.muu)[0], vari: '#12222f' }); continue; }
    ikoni(merkkiIkoni, m, x, y);
    if (z >= 13 && m.nimi) teksti(m.nimi, x, y + 13, 12, '#12222f');
  }
  const tuuli = T.as.tuuli && lisa.tuuli, i = TUNNIT[lisa.tunti];
  if (tuuli) for (const p of tuuli.p) {
    const v = p.nop[i], x = X(p.lon), y = Y(p.lat); if (v == null || !sisalla(x, y)) continue;
    const L = 9 + Math.min(v, 20) * 0.8, vari = tuuliVari(v);
    c.save(); c.translate(x, y); c.rotate(((p.suu[i] || 0) + 180) * RAD);      // nuoli osoittaa suuntaan, johon tuuli puhaltaa (minne haju kulkee)
    for (const [w, vv] of [[6.5, 'rgba(255,255,255,.92)'], [3, vari]]) { c.lineWidth = w; c.strokeStyle = vv; c.beginPath(); c.moveTo(0, L); c.lineTo(0, -L); c.moveTo(-6, -L + 8); c.lineTo(0, -L); c.lineTo(6, -L + 8); c.stroke(); }
    c.restore(); teksti(n(v, 0), x, y + L + 3, 13, vari);
  }
  const chip = $('#kTuuli');
  if (chip) {
    chip.hidden = !T.as.tuuli;
    if (T.as.tuuli) {
      let ala = navigator.onLine ? 'Haetaan säätä…' : 'Ei verkkoa';
      if (tuuli) { let pa = null, pd = Infinity; for (const p of tuuli.p) { const d = etaisyys(p.lat, p.lon, lv.lat, lv.lon); if (d < pd && p.nop[i] != null) { pd = d; pa = p; } }
        if (pa) ala = n(pa.nop[i], 0) + ' m/s ' + ilmansuunta(pa.suu[i]) + ' · puuskat ' + n(pa.pus[i], 0) + ' · ' + n(pa.lam[i], 0) + ' °C' + (pa.sade[i] > 0 ? ' · sade ' + n(pa.sade[i]) + ' mm' : ''); }
      chip.querySelector('b').textContent = 'Tuuli ' + (i ? '+' + i + ' h' + (tuuli ? ' · klo ' + klo(tuuli.ajat[i]) : '') : 'nyt');
      chip.querySelector('span').textContent = ala;
    }
  }
}
// Kartan napautus: avaa lähimmän merkinnän tai kirjauksen.
function karttaNapautus(x, y) {
  let paras = null, pd = Infinity; for (const o of lisa.osumat) { const d = Math.hypot(o.x - x, o.y - y); if (d <= o.r && d < pd) { pd = d; paras = o; } }
  if (paras) paras.laji === 'merkki' ? A.merkkiMuokkaa(paras.d.id) : paras.laji === 'nav' ? navIkkuna() : paras.laji === 'haku' ? hakuValinta(paras.d) : A.saalis(paras.d.id);
  else { const r = reittiOsuma(x, y); if (r) reittiIkkuna(r); }
}
// 3D-näkymän pystykyltit: merkinnät ja kirjaukset tolpan päässä kallistetun kartan päällä omalla, kallistamattomalla piirtoalustalla (#kMerkit3d).
// Paikka lasketaan samalla projektiolla kuin pohjan kallistettu kartta (k.kall). Kyltin taulun kohdalle kirjataan napautusalue kartan tasolle.
// Pohjan Kartta.piirra kutsuu tätä jokaisella piirrolla; k = kartta, X/Y = koordinaatit piirtoalueelle, vW/vH = piirtoalueen koko.
function merkit3d(k, X, Y, vW, vH, z) {
  const el = $('#kMerkit3d'); if (!el) return;
  const K = k.kall, kyltit = (K && lisa.kyltit) || [];
  if (!K || !kyltit.length) { el.hidden = true; el.dataset.kyltit = 0; return; }
  const dpr = Math.min(window.devicePixelRatio || 1, 2); el.hidden = false; el.width = K.W * dpr; el.height = K.H * dpr;
  const c = el.getContext('2d'); c.scale(dpr, dpr);
  const a = k.ankkuri(), kr = k.kierto || 0, co = Math.cos(kr), si = Math.sin(kr), sth = Math.sin(K.th), cth = Math.cos(K.th), cw = k.cv.clientWidth / 2;
  let lista = [];
  for (const ky of kyltit) {
    const qx = ky.x - vW / 2, qy = ky.y - vH / 2, px = a[0] + qx * co - qy * si, py = a[1] + qx * si + qy * co, d = a[1] - py, m = K.P / (K.P + d * sth);
    if (!(m > .3 && m < 2.2)) continue;
    const sx = K.bx + (px - cw) * m, sy = K.by - d * cth * m; if (sx < -30 || sx > K.W + 30 || sy < -10 || sy > K.H + 80) continue;
    lista.push([sy, sx, m, ky]);
  }
  if (lista.length > 120) { lista.sort((p, q) => q[2] - p[2]); lista.length = 120; }      // tiheässä vain lähimmät
  lista.sort((p, q) => p[0] - q[0]);                                                       // kaukaisimmat ensin, lähimmät päälle
  for (const [sy, sx, m, ky] of lista) {
    const s = rajaa(m, .5, 1.15), d = 34 * s / (cth * m); ky.n = [sx, sy - 34 * s];      // ky.n = kuvakkeen kohta ruudulla (testi)
    lisa.osumat.push({ x: ky.x - d * si, y: ky.y - d * co, r: 20, laji: ky.laji, d: ky.d });
    c.globalAlpha = rajaa((m - .3) / .22, .25, 1); piirraKyltti3d(c, sx, sy, s, ky);
  }
  c.globalAlpha = 1; tyhjennaPaneelit(c, el); el.dataset.kyltit = lista.length;
}
// Pystykyltti: varjo maassa, puinen tolppa ja sen päässä kohteen kuvake; nimi kuvakkeen alla, kun kohde on lähellä.
function piirraKyltti3d(c, x, y, s, ky) {
  const h = 34 * s;
  c.fillStyle = 'rgba(0,0,0,.25)'; c.beginPath(); c.ellipse(x, y, 6 * s, 2.2 * s, 0, 0, 7); c.fill();
  c.fillStyle = '#5b4632'; c.fillRect(x - 1.3 * s, y - h, 2.6 * s, h);
  c.save(); c.translate(x, y - h); c.scale(s, s); ky.ikoni(c, ky.d); c.restore();
  if (ky.nimi && s >= .9) { c.font = '600 ' + Math.round(11.5 * s) + 'px system-ui,sans-serif'; c.textAlign = 'center'; c.textBaseline = 'top'; c.lineWidth = 3.5; c.strokeStyle = 'rgba(255,255,255,.92)'; c.strokeText(ky.nimi, x, y - h + 13 * s); c.fillStyle = ky.vari; c.fillText(ky.nimi, x, y - h + 13 * s); }
}

// ---------- merkinnät, alueet ja kirjaukset ----------
// Uusi karttamerkintä: laji ja nimi, paikaksi oma sijainti tai kartalta napautettu kohta.
function merkkiIkkuna() {
  const d = $('#dlg'), s = paikkaNyt();
  d.innerHTML = '<form method="dialog"><h3>Uusi merkintä kartalle</h3><label>Laji<select id="mLaji">' + Object.keys(MERKIT).map(k => '<option value="' + k + '">' + MERKIT[k][0] + '</option>').join('') + '</select></label>' +
    '<label>Nimi (ei pakollinen)<input id="mNimi" autocomplete="off" placeholder="esim. Kuusikon passi"></label><label>Muistiinpano<textarea id="mHuom" rows="2"></textarea></label>' +
    '<div class="pieni">' + (s ? 'Oma sijainti: ' + koord(s[0], s[1]) + (gps.viime && watchId != null ? ' (±' + Math.round(gps.viime.acc || 0) + ' m)' : ' (viimeisin tunnettu)') : 'Omaa sijaintia ei ole – valitse paikka kartalta tai käynnistä GPS.') + '</div>' +
    '<button type="button" class="nappi paa" id="mTassa"' + (s ? '' : ' disabled') + '>Tallenna omaan sijaintiin</button><button type="button" class="nappi" id="mKartta">Valitse paikka kartalta</button>' +
    '<div class="napit"><button type="button" class="nappi" id="mPeru">Peruuta</button></div></form>';
  const uusi = async (la, lo) => { const m = { id: uusiId(), laji: d.querySelector('#mLaji').value, nimi: d.querySelector('#mNimi').value.trim(), huom: d.querySelector('#mHuom').value.trim(), lat: +la.toFixed(6), lon: +lo.toFixed(6), luotu: Date.now() }; T.merkit.push(m); await talletaT(); ilmoita('Merkintä tallennettu: ' + (m.nimi || MERKIT[m.laji][0])); return m; };
  d.querySelector('#mPeru').onclick = () => d.close();
  d.querySelector('#mTassa').onclick = async () => { d.close(); await uusi(s[0], s[1]); piirra(); };
  d.querySelector('#mKartta').onclick = () => {
    d.close(); nakyma = 'kartta'; piirra(); ilmoita('Napauta merkinnän paikkaa kartalla.');
    napautusCb = async (la, lo) => { napautusCb = null; await uusi(la, lo); piirra(); };
  };
  d.showModal();
}
// Saaliin tai havainnon kirjaus. id = olemassa olevan tunniste tai 'uusi-saalis' / 'uusi-havainto'.
function saalisIkkuna(id) {
  const x = T.saaliit.find(s => s.id === id), tyyppi = x ? x.tyyppi : id === 'uusi-havainto' ? 'havainto' : 'saalis', s = paikkaNyt(), sa = tyyppi === 'saalis';
  const kentat = [{ k: 'laji', n: 'Laji', t: 'sel', o: LAJIT }, { k: 'maara', n: sa ? 'Määrä (kpl)' : 'Eläinten määrä', t: 'num', req: 1 }, { k: 'sukupuoli', n: 'Sukupuoli', t: 'sel', o: ['–', 'Uros', 'Naaras'] }, { k: 'ika', n: 'Ikä', t: 'sel', o: ['–', 'Aikuinen', 'Nuori tai vasa'] }]
    .concat(sa ? [{ k: 'paino', n: 'Paino (kg)', t: 'num' }] : []).concat([{ k: 'aika', n: 'Aika', t: 'datetime-local', req: 1 }, { k: 'huom', n: 'Muistiinpano', t: 'area' }])
    .concat(x ? (x.lat != null ? [{ k: 'paikka', n: 'Säilytä tallennettu paikka (' + koord(x.lat, x.lon) + ')', t: 'cb' }] : []) : s ? [{ k: 'paikka', n: 'Tallenna paikaksi nykyinen sijainti', t: 'cb' }] : []);
  lomake(x ? (sa ? 'Muokkaa saalista' : 'Muokkaa havaintoa') : sa ? 'Kirjaa saalis' : 'Kirjaa havainto', kentat,
    x ? Object.assign({}, x, { aika: dtl(x.aika), paikka: true }) : { laji: T.viimeLaji || LAJIT[0], maara: 1, sukupuoli: '–', ika: '–', aika: dtl(Date.now()), paikka: true },
    async o => {
      const t = { tyyppi, laji: o.laji, maara: Math.max(1, Math.round(o.maara || 1)), sukupuoli: o.sukupuoli, ika: o.ika, paino: sa ? o.paino : null, aika: new Date(o.aika).getTime() || Date.now(), huom: o.huom };
      if (x) { if (x.lat != null && !o.paikka) { x.lat = x.lon = null; } Object.assign(x, t); }
      else { const uusi = Object.assign({ id: uusiId(), lat: o.paikka && s ? +s[0].toFixed(6) : null, lon: o.paikka && s ? +s[1].toFixed(6) : null, jahti: tal.tila === 'matka' ? 'm' + tal.m.alku : null }, t); T.saaliit.push(uusi); T.viimeLaji = o.laji; ilmoita((sa ? 'Saalis' : 'Havainto') + ' kirjattu: ' + o.laji + (uusi.maara > 1 ? ' × ' + uusi.maara : '')); }
      await talletaT();
    }, x && (async () => { T.saaliit = T.saaliit.filter(q => q !== x); await talletaT(); }));
  if (x && x.lat != null) navNappi({ lat: x.lat, lon: x.lon, nimi: x.laji + (sa ? ' (saalis)' : ' (havainto)') });
}
function piirtoAloita() {
  piirto = { p: [] }; naytetty = null; nakyma = 'kartta'; piirra(); ilmoita('Napauta alueen rajan kulmapisteet kartalle järjestyksessä.');
  napautusCb = (la, lo) => { piirto.p.push([+la.toFixed(6), +lo.toFixed(6)]); if (kLive) kLive.piirra(); paivitaLive(); };
}
function piirtoLopeta() { piirto = null; napautusCb = null; piirra(); }

// ---------- toiminnot ----------
const A = {
  seuranta() { seurantaPaalle(); },
  seurantaPois() { seurantaPois(); piirra(); },
  gpsLupa() { gpsLupa(); },
  aloita() {
    if (watchId == null) seurantaPaalle(true);
    const f = gps.viime, tuore = f && Date.now() - f.t < 60000;
    tal.viime = null; tal.aloita(tuore ? f.t : Date.now(), tuore ? f : null); DB.put('kv', tal.vie(), 'kesken'); ilmoita('Jahti alkoi – jälki tallentuu.'); piirra();
  },
  async lopeta() {
    if (tal.tila !== 'matka') return;
    const m = tal.lopeta(tal.viime ? Math.max(tal.viime.t, tal.m.alku) : Date.now()), j = await tallennaJahti(m);
    ilmoita('Jahti tallennettu: ' + km(j.matka) + ', ' + kesto((j.loppu - j.alku) / 1000) + '.'); A.avaa(j.id);
  },
  jahtiSivu() { nakyma = 'jahti'; piirra(); },
  avaa(id) { valittu = id; nakyma = 'yksi'; dv = null; jalki = null; piirra(); window.scrollTo(0, 0); },
  takaisin() { nakyma = 'loki'; piirra(); },
  zoom(d) { if (nakyma === 'kartta' && m3dZoom(+d)) return; const k = nakyma === 'kartta' ? kLive : kYksi; if (k) k.zoomaa(+d); },
  keskita() {
    if (nakyma === 'yksi') { if (kYksi && jalki) { kYksi.sovita(jalki); kYksi.piirra(); } return; }
    if (!gps.viime && !T.sij) { ilmoita('Sijaintia ei ole vielä. Käynnistä GPS.'); return; }
    lv.seuraa = true; karttaUudelleen(); seuraaMerkki(); if (maastoAuki()) m3dSeuraa(true);
  },
  merkki() { merkkiIkkuna(); },
  merkkiMuokkaa(id) {
    const m = T.merkit.find(x => x.id === id); if (!m) return;
    lomake('Merkintä', [{ k: 'laji', n: 'Laji', t: 'sel', o: Object.keys(MERKIT).map(k => MERKIT[k][0]) }, { k: 'nimi', n: 'Nimi' }, { k: 'huom', n: 'Muistiinpano', t: 'area' }], { laji: MERKIT[m.laji][0], nimi: m.nimi, huom: m.huom },
      async o => { m.laji = merkkiAvain(o.laji); m.nimi = o.nimi; m.huom = o.huom; await talletaT(); }, async () => { T.merkit = T.merkit.filter(x => x !== m); await talletaT(); });
    navNappi({ lat: m.lat, lon: m.lon, nimi: m.nimi || MERKIT[m.laji][0] });
  },
  nav() { navIkkuna(); },
  haku() { hakuIkkuna(); },
  osLataa() {
    if (!navigator.onLine) { ilmoita('Lataus tarvitsee verkkoyhteyden.'); return; }
    osLataa(osKorttiPaivita).then(async () => {
      const t = await osTila(), valmis = t && t.hak && t.valmiit.length === t.hak.osat.length;
      ilmoita(OS.viimeVirhe ? OS.viimeVirhe : valmis ? 'Koko Suomen osoitteet ladattu – osoitehaku toimii ilman verkkoa.' : 'Osoitteiden lataus keskeytetty. Ladatut osat jäivät talteen.');
    });
    osKorttiPaivita();
  },
  osKeskeyta() { osKeskeyta(); },
  async osPoista() { if (!confirm('Poistetaanko laitteelle ladatut osoitteet?')) return; await osPoista(); ilmoita('Osoitteet poistettu.'); osKorttiPaivita(); },
  ajoUlkoinen() { if (T.nav) ajoAvaa(T.nav); },
  navLopeta() { T.nav = null; talletaT(); piirra(); ilmoita('Navigointi lopetettu.'); },
  saalis(id) { saalisIkkuna(id); },
  alueUusi() { piirtoAloita(); },
  piirtoKumoa() { if (piirto && piirto.p.length) { piirto.p.pop(); if (kLive) kLive.piirra(); paivitaLive(); } },
  piirtoPeru() { piirtoLopeta(); },
  piirtoValmis() {
    if (!piirto || piirto.p.length < 3) { ilmoita('Alueeseen tarvitaan vähintään kolme kulmapistettä.'); return; }
    lomake('Uusi metsästysalue', [{ k: 'nimi', n: 'Alueen nimi', req: 1 }, { k: 'varoita', n: 'Varoita, kun lähestyn rajaa tai ylitän sen', t: 'cb' }], { nimi: 'Metsästysalue ' + (T.alueet.length + 1), varoita: true },
      async o => { T.alueet.push({ id: uusiId(), nimi: o.nimi, varoita: o.varoita, p: piirto.p, luotu: Date.now() }); piirto = null; napautusCb = null; await talletaT(); ilmoita('Alue tallennettu: ' + o.nimi); });
  },
  alue(id) {
    const a = T.alueet.find(x => x.id === id); if (!a) return;
    lomake('Metsästysalue', [{ k: 'nimi', n: 'Alueen nimi', req: 1 }, { k: 'varoita', n: 'Varoita, kun lähestyn rajaa tai ylitän sen', t: 'cb' }, { k: 'nayta', n: 'Näytä alue kartalla tallennuksen jälkeen', t: 'cb' }], { nimi: a.nimi, varoita: a.varoita, nayta: false },
      async o => { a.nimi = o.nimi; a.varoita = o.varoita; await talletaT(); if (o.nayta) { nakyma = 'kartta'; lv.seuraa = false; lv.alussa = false; setTimeout(() => { if (kLive) { kLive.sovita(a.p.map(q => [0, q[0], q[1]])); kLive.piirra(); seuraaMerkki(); } }, 0); } },
      async () => { T.alueet = T.alueet.filter(x => x !== a); raja.sisalla = null; await talletaT(); });
  },
  // Vanhan jahdin jälki pääkartalle, esimerkiksi saman reitin kulkemiseen uudelleen.
  async jalkiKartalle() {
    const m = matkat.find(x => x.id === valittu), j = m && await DB.get('jaljet', valittu); if (!j || j.length < 2) { ilmoita('Tällä jahdilla ei ole tallennettua jälkeä.'); return; }
    naytetty = { nimi: jahtiNimi(m) + ' (' + pvm(m.alku) + ')', matka: m.matka, p: yksinkertaista(j.map(q => [q[1], q[2]]), 6) };
    nakyma = 'kartta'; lv.seuraa = false; lv.alussa = false; piirra();
    if (kLive) { kLive.sovita(naytetty.p.map(q => [0, q[0], q[1]])); kLive.piirra(); seuraaMerkki(); }
  },
  jalkiPois() { naytetty = null; piirra(); },
  kartat() {
    const d = $('#dlg'), K = kartta();
    d.innerHTML = '<form method="dialog"><h3>Kartta</h3><label>Karttapohja<select id="kPohja">' + Object.values(KARTAT).map(k => '<option value="' + k.id + '"' + (k === K ? ' selected' : '') + (k.vaatiiAvaimen && !T.as.mmlAvain ? ' disabled' : '') + '>' + k.nimi + (k.vaatiiAvaimen && !T.as.mmlAvain ? ' – vaatii avaimen' : '') + '</option>').join('') + '</select></label>' +
      [['merkitKartalla', 'Karttamerkinnät'], ['saaliitKartalla', 'Saaliit ja havainnot'], ['tuuli', 'Tuulen suunta ja nopeus'], ['tutka', 'Sadetutka (Ilmatieteen laitos)']].map(k => '<label class="cb"><input type="checkbox" data-taso="' + k[0] + '"' + (T.as[k[0]] ? ' checked' : '') + '>' + k[1] + '</label>').join('') +
      '<div class="pieni">Tuulinuoli osoittaa suuntaan, johon tuuli puhaltaa. Tuuli on säämallin ennuste (Open-Meteo) eikä ota huomioon maaston paikallisia pyörteitä. Sadetutka näyttää viimeisimmän tutkakuvan (päivittyy 5 minuutin välein, vaatii verkon); kartalle tuleva nappi näyttää viimeisen tunnin liikkuvana.' + (T.as.mmlAvain ? '' : ' Maanmittauslaitoksen kartat saat käyttöön asettamalla oman avaimen Lisää-sivulla.') + '</div>' +
      (T.as.mmlAvain ? '<label>3D-maaston korostus<select id="kKorostus">' + [1, 1.5, 2, 3].map(v => '<option value="' + v + '"' + (v === (T.as.korostus || 2) ? ' selected' : '') + '>' + String(v).replace('.', ',') + '×' + (v === 1 ? ' (todellinen)' : '') + '</option>').join('') + '</select></label><div class="pieni">Suomen maasto on loivaa: korostus tekee mäistä ja rinteistä selvempiä.</div>' +
        '<label class="cb"><input type="checkbox" data-taso="tiet3d"' + (T.as.tiet3d !== false ? ' checked' : '') + '>Tiet viivoina 3D-maastossa</label>' +
        '<label class="cb"><input type="checkbox" data-taso="rakennukset"' + (T.as.rakennukset !== false ? ' checked' : '') + '>Rakennukset 3D-maastossa</label><div class="pieni">Tiet piirretään 3D-maastoon terävinä viivoina (metsäautotiet ja polut katkoviivoina). Tiet ja rakennukset tulevat OpenStreetMapista. Rakennukset: kaupungeissa kattavasti korkeuksineen, maaseudulla usein puutteellisesti. Rakennus, jonka korkeutta ei tiedetä, näytetään 5 metrin korkuisena.</div>' : '') +
      '<label class="cb"><input type="checkbox" id="kReitit"' + (reititPaalla() ? ' checked' : '') + '>Valmiit ulkoilureitit (luontopolut, retkeily-, maastopyöräily- ja pyöräilyreitit)</label>' +
      '<div class="pieni" id="kReititTila">' + reititTila() + '</div>' +
      '<button type="button" class="nappi" id="kReititPaivita">' + (RT.data ? 'Päivitä reitit' : 'Lataa reitit laitteelle') + '</button>' +
      '<button type="button" class="nappi" id="kAlue">Lataa näkyvä alue talteen</button>' +
      '<div class="napit"><button type="button" class="nappi paa" id="kSulje">Sulje</button></div></form>';
    d.querySelector('#kReitit').onchange = async ev => { T.as.reitit = ev.target.checked; RT.virhe = ''; await talletaT(); if (kLive) kLive.piirra(); m3dReitit(); };
    d.querySelector('#kReititPaivita').onclick = async ev => {
      if (!navigator.onLine) { ilmoita('Lataus tarvitsee verkkoyhteyden.'); return; }
      ev.target.disabled = true; d.querySelector('#kReititTila').textContent = 'Ladataan reittejä (noin 3 Mt)…';
      await reititLataa(true); if (!d.open) return; ev.target.disabled = false; ev.target.textContent = 'Päivitä reitit'; d.querySelector('#kReititTila').textContent = reititTila();
    };
    d.querySelector('#kPohja').onchange = async ev => { T.as.kartta = ev.target.value; await talletaT(); piirra(); };
    d.querySelectorAll('[data-taso]').forEach(el => el.onchange = async () => { T.as[el.dataset.taso] = el.checked; await talletaT(); if (el.dataset.taso === 'tutka' && !el.checked && tutka.anim) tutkaSeis(); if (kLive) kLive.piirra(); lisatPaivita(); m3dPaivita(); });
    if (d.querySelector('#kKorostus')) d.querySelector('#kKorostus').onchange = async ev => { T.as.korostus = +ev.target.value; await talletaT(); m3dPaivita(); };
    d.querySelector('#kAlue').onclick = () => { d.close(); lataaAlueIkkuna(); };
    d.querySelector('#kSulje').onclick = () => d.close();
    d.showModal();
  },
  tuuliAika() { lisa.tunti = (lisa.tunti + 1) % TUNNIT.length; if (kLive) kLive.piirra(); },
  tutkaAnim() { if (tutka.anim) tutkaSeis(); else tutkaKaynnista(); },
  async kompassi() {
    // kolme tilaa vuorotellen: pohjoinen ylhäällä -> kulkusuunta ylhäällä -> kulkusuunta ylhäällä ja kartta kallistettuna (3D)
    if (!T.as.keulaYlos) { T.as.keulaYlos = true; T.as.kartta3d = false; } else if (!T.as.kartta3d) T.as.kartta3d = true; else { T.as.keulaYlos = false; T.as.kartta3d = false; }
    await talletaT();
    if (T.as.keulaYlos) { if (gps.viime || T.sij) lv.seuraa = true; ilmoita(T.as.kartta3d ? (T.as.mmlAvain ? '3D-maasto: kartta Maanmittauslaitoksen korkeusmallin päällä.' : '3D-näkymä: kartta on kallistettu kulkusuuntaan. Maaston korkeuserot saat näkyviin Maanmittauslaitoksen avaimella (Lisää).') : kulku == null ? 'Kartta kääntyy kulkusuuntaan, kun liikut.' : 'Kartta osoittaa kulkusuuntaan.'); } else ilmoita('Pohjoinen ylhäällä.');
    karttaUudelleen(); seuraaMerkki(); m3dPaivita();
  },
  mmlAvain() {
    lomake('Maanmittauslaitoksen API-avain', [{ k: 'avain', n: 'API-avain (tyhjä poistaa avaimen)' }], { avain: T.as.mmlAvain },
      async o => { T.as.mmlAvain = o.avain.replace(/\s/g, ''); if (T.as.mmlAvain && T.as.kartta === 'topo') T.as.kartta = 'mml'; for (const k of [...muisti.keys()]) if (/^(mml|orto)\//.test(k)) muisti.delete(k); await talletaT(); ilmoita(T.as.mmlAvain ? 'Avain tallennettu. Jos kartta ei näy, tarkista avain.' : 'Avain poistettu.'); });
  },
  async tyhjennaKartat() { if (!confirm('Poistetaanko kaikki laitteelle tallennetut kartat?')) return; await DB.tyhjenna('laatat'); muisti.clear(); ilmoita('Tallennetut kartat poistettu.'); piirra(); },
  async poistaJahti() {
    const m = matkat.find(x => x.id === valittu); if (!m) return;
    if (!confirm('Poistetaanko jahti ' + pvm(m.alku) + ' (' + km(m.matka) + ') pysyvästi? Myös jälki poistuu. Jahdin aikana kirjatut saaliit ja havainnot säilyvät.')) return;
    await poistaJahdit([m.id]); nakyma = 'loki'; piirra(); ilmoita('Jahti poistettu.');
  },
  muokkaaJahti() {
    const m = matkat.find(x => x.id === valittu);
    lomake('Muokkaa jahtia', [{ k: 'nimi', n: 'Nimi tai paikka' }, { k: 'huom', n: 'Muistiinpanot (porukka, koira, tapahtumat)', t: 'area' }], { nimi: m.nimi, huom: m.huom },
      async o => { m.nimi = o.nimi; m.huom = o.huom; await DB.put('matkat', m); });
  },
  async gpx() { const m = matkat.find(x => x.id === valittu), p = await DB.get('jaljet', valittu); if (p) lataa('jahti-' + paiva(m.alku) + '.gpx', gpx(jahtiNimi(m), p).replace('creator="Kippari Pro"', 'creator="Metsästäjä Pro"'), 'application/gpx+xml'); },
  async saaUudelleen() { const m = matkat.find(x => x.id === valittu); if (!navigator.onLine) { ilmoita('Ei verkkoyhteyttä.'); return; } const ok = await haeSaa(m); ilmoita(ok && m.saa ? 'Sää päivitetty.' : 'Säätä ei saatu tälle jahdille.'); piirra(); },
  saaNyt() { if (!navigator.onLine) ilmoita('Ei verkkoyhteyttä.'); else paivitaSaat(); },
  csv() {
    const r = [['Päivä', 'Kello', 'Tyyppi', 'Laji', 'Määrä', 'Sukupuoli', 'Ikä', 'Paino kg', 'Leveysaste', 'Pituusaste', 'Muistiinpano']];
    for (const x of [...T.saaliit].sort((a, b) => a.aika - b.aika)) r.push([pvm(x.aika), klo(x.aika), x.tyyppi, x.laji, x.maara, x.sukupuoli === '–' ? '' : x.sukupuoli, x.ika === '–' ? '' : x.ika, x.paino != null ? String(x.paino).replace('.', ',') : '', x.lat != null ? String(x.lat).replace('.', ',') : '', x.lon != null ? String(x.lon).replace('.', ',') : '', x.huom]);
    lataa('metsastaja-pro-saaliit.csv', '﻿' + r.map(x => x.map(v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"').join(';')).join('\r\n'), 'text/csv');
  },
  async vie() {
    const jaljet = {}; for (const m of matkat) { const p = await DB.get('jaljet', m.id); if (p) jaljet[m.id] = p; }
    T.kopio = Date.now(); await talletaT();
    lataa('metsastaja-pro-' + paiva(Date.now()) + '.json', JSON.stringify({ metsastaja: 1, tila: T, matkat, jaljet }), 'application/json'); piirra();
  },
  tuo() { $('#tuoTiedosto').click(); }
};
async function palauta(teksti) {
  let o; try { o = JSON.parse(teksti); } catch (x) { o = null; }
  if (!o || o.metsastaja !== 1 || !o.tila || !Array.isArray(o.matkat)) { ilmoita('Tiedosto ei ole Metsästäjä Pron varmuuskopio.'); return false; }
  if (!confirm('Palautus korvaa kaikki nykyiset tiedot (' + matkat.length + ' jahtia, ' + T.saaliit.length + ' kirjausta) kopion tiedoilla (' + o.matkat.length + ' jahtia, ' + (o.tila.saaliit || []).length + ' kirjausta). Jatketaanko?')) return false;
  await DB.tyhjenna('matkat'); await DB.tyhjenna('jaljet');
  for (const m of o.matkat) await DB.put('matkat', m);
  for (const id in o.jaljet || {}) await DB.put('jaljet', o.jaljet[id], id);
  T = Object.assign(uusiTila(), o.tila); T.as = Object.assign(uusiTila().as, o.tila.as, { seuranta: watchId != null });
  matkat = o.matkat; await talletaT(); piirra(); ilmoita('Tiedot palautettu.'); return true;
}

// ---------- käynnistys ----------
async function alku() {
  await DB.avaa();
  const s = await DB.get('kv', 'tila') || {};
  T = Object.assign(uusiTila(), s); T.as = Object.assign(uusiTila().as, s.as);
  matkat = await DB.all('matkat');
  // Jahti aloitetaan ja lopetetaan aina itse: passissa istuminen ei saa päättää tallennusta. Metsässä GPS on epätarkempi kuin vesillä.
  // Matkaa kertyy vasta 15 m siirtymästä, jotta GPS:n heilunta paikallaan istuessa ei kasvata kuljettua matkaa.
  tal = new Tallennin({ auto: false, tarkkuus: 50, valiM: 15 });
  const k = await DB.get('kv', 'kesken');
  if (k && k.tila === 'matka' && k.m) {          // sovellus suljettiin kesken jahdin
    tal.tuo(k);
    const viim = k.viime ? k.viime.t : k.m.alku;
    if (Date.now() - viim > 6 * 3600000) await tallennaJahti(tal.lopeta(viim));      // yli 6 tuntia vanha: tallennetaan valmiina jahtina
  }
  $('#valikko').addEventListener('click', ev => { const b = ev.target.closest('button[data-n]'); if (b) { if (piirto && b.dataset.n !== 'kartta') piirtoLopeta(); nakyma = b.dataset.n; piirra(); window.scrollTo(0, 0); } });
  $('#sisalto').addEventListener('click', ev => { const el = ev.target.closest('[data-a]'); if (el && A[el.dataset.a]) A[el.dataset.a](el.dataset.id); });
  $('#sisalto').addEventListener('change', async ev => {
    const el = ev.target, c = el.dataset.c;
    if (c === 'vuosi') { vuosi = el.value; piirra(); }
    else if (c === 'kartta') { T.as.kartta = el.value; await talletaT(); piirra(); }
    else if (c === 'rajavaroitus') { T.as.rajavaroitus = el.checked; raja.sisalla = null; raja.teksti = ''; await talletaT(); }
    else if (el.id === 'tuoTiedosto' && el.files[0]) palauta(await el.files[0].text());
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { if (tal.tila === 'matka') DB.put('kv', tal.vie(), 'kesken'); talletaT(); }
    else if (watchId != null) seurantaPaalle(true);      // paikannus ja näytön lukitus käyntiin uudelleen
  });
  window.addEventListener('online', () => { merkit(); paivitaSaat(); for (const [k, m] of muisti) if (m.ei || m.eiDb) muisti.delete(k); karttaUudelleen(); });
  window.addEventListener('offline', merkit);
  window.addEventListener('resize', () => { document.documentElement.style.setProperty('--ylak', $('#yla').offsetHeight + 'px'); karttaUudelleen(); });
  setInterval(() => { if (T && nakyma === 'kartta') lisatPaivita(); if (tal.tila === 'matka') paivitaLive(); }, 60000);
  const testi = /[?&]testi/.test(location.search);
  if ((T.as.seuranta || tal.tila === 'matka') && !testi) seurantaPaalle(true);
  piirra(); paivitaSaat();
  if ('serviceWorker' in navigator && !testi) navigator.serviceWorker.register('sw.js').catch(() => { });
  window.__valmis = true;
}
alku().catch(x => { $('#sisalto').innerHTML = '<div class="kortti">Sovellus ei käynnistynyt: ' + e(x && x.message || x) + '</div>'; window.__virhe = String(x && x.stack || x); });
